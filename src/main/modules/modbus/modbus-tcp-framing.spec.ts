/** @jest-environment node */
import { type AddressInfo, createServer, type Socket } from 'node:net'

import { ModbusTcpClient } from './modbus-client'

/** Real TCP transport, with deterministic delayed fragments. Never a device. */
async function exchange(options: { splitAt?: number; mutate?: (frame: Buffer) => void } = {}) {
  const sockets = new Set<Socket>()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    let request = Buffer.alloc(0)
    socket.on('data', (chunk: Buffer) => {
      request = Buffer.concat([request, chunk] as unknown as Uint8Array[])
      if (request.length < 6 || request.length < request.readUInt16BE(4) + 6) return
      const reply = Buffer.alloc(15)
      request.copy(reply as unknown as Uint8Array, 0, 0, 10)
      reply.writeUInt16BE(reply.length - 6, 4)
      reply[10] = 0 // IEC_DEBUG_RESULT_OK
      reply.writeUInt32BE(0x1f, 11)
      options.mutate?.(reply)
      if (options.splitAt === undefined) socket.write(reply as unknown as Uint8Array)
      else {
        socket.write(reply.subarray(0, options.splitAt) as unknown as Uint8Array)
        const timer = setTimeout(() => {
          timers.delete(timer)
          if (!socket.destroyed) socket.write(reply.subarray(options.splitAt) as unknown as Uint8Array)
        }, 20)
        timers.add(timer)
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const client = new ModbusTcpClient({
    host: '127.0.0.1',
    port: (server.address() as AddressInfo).port,
    timeout: 500,
  })
  try {
    await client.connect()
    return await client.getIecDebugCapabilities()
  } finally {
    client.disconnect()
    timers.forEach(clearTimeout)
    sockets.forEach((socket) => socket.destroy())
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
}

test('accepts a complete valid capabilities response', async () => {
  await expect(exchange()).resolves.toBe(0x1f)
})

test.each(Array.from({ length: 14 }, (_, i) => i + 1))(
  'reassembles a valid response split after byte %i',
  async (splitAt) => {
    await expect(exchange({ splitAt })).resolves.toBe(0x1f)
  },
)

/** Local TCP peer with real stream framing in both directions. */
async function withPeer(
  respond: (socket: Socket, request: Buffer, number: number) => void | Promise<void>,
  check: (client: ModbusTcpClient, requests: Buffer[]) => Promise<void>,
  timeout = 1000,
) {
  const sockets = new Set<Socket>()
  const requests: Buffer[] = []
  const jobs: Promise<void>[] = []
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.setNoDelay(true)
    socket.on('error', () => {}) // A rejected response can close the peer mid-send.
    socket.once('close', () => sockets.delete(socket))
    let pending = Buffer.alloc(0)
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk] as unknown as Uint8Array[])
      while (pending.length >= 6) {
        const size = pending.readUInt16BE(4) + 6
        if (pending.length < size) break
        const request = Buffer.from(pending.subarray(0, size))
        pending = pending.subarray(size)
        requests.push(request)
        jobs.push(Promise.resolve(respond(socket, request, requests.length)))
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const client = new ModbusTcpClient({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, timeout })
  try {
    await client.connect()
    await check(client, requests)
  } finally {
    client.disconnect()
    sockets.forEach((socket) => socket.destroy())
    await Promise.all(jobs)
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
}

function reply(request: Buffer, payload: Buffer, functionCode = request[7]): Buffer {
  const frame = Buffer.alloc(8 + payload.length)
  frame.writeUInt16BE(request.readUInt16BE(0), 0)
  frame.writeUInt16BE(frame.length - 6, 4)
  frame[6] = request[6]
  frame[7] = functionCode
  payload.copy(frame as unknown as Uint8Array, 8)
  return frame
}

const capabilities = (request: Buffer) => reply(request, Buffer.from([1, 0, 0, 0, 0, 0, 31]))
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
async function fragments(socket: Socket, frame: Buffer, sizes: number[], interval = 3) {
  let offset = 0
  for (const size of sizes) {
    if (socket.destroyed || offset >= frame.length) return
    socket.write(frame.subarray(offset, offset + size) as unknown as Uint8Array)
    offset += size
    await delay(interval)
  }
  if (offset < frame.length && !socket.destroyed) socket.write(frame.subarray(offset) as unknown as Uint8Array)
}

test('accepts a complete response delivered one byte at a time', async () => {
  await withPeer(
    (socket, request) =>
      fragments(
        socket,
        capabilities(request),
        Array.from({ length: 15 }, () => 1),
      ),
    async (client) => {
      await expect(client.getIecDebugCapabilities()).resolves.toBe(31)
      expect(client.isConnected()).toBe(true)
    },
  )
})

test('serializes concurrent requests until their fragmented replies are complete', async () => {
  let sending = false
  let overlap = false
  await withPeer(
    async (socket, request) => {
      if (sending) overlap = true
      sending = true
      const frame = capabilities(request)
      socket.write(frame.subarray(0, 7) as unknown as Uint8Array)
      await delay(15)
      sending = false
      if (!socket.destroyed) socket.write(frame.subarray(7) as unknown as Uint8Array)
    },
    async (client, requests) => {
      await expect(Promise.all(Array.from({ length: 8 }, () => client.getIecDebugCapabilities()))).resolves.toEqual(
        Array(8).fill(31),
      )
      expect(overlap).toBe(false)
      expect(requests.map((frame) => frame.readUInt16BE(0))).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    },
  )
})

test.each([0, 1, 5, 6, 7, 14])(
  'times out a response stopped after %i bytes and rejects queued requests',
  async (size) => {
    await withPeer(
      (socket, request) => {
        socket.write(capabilities(request).subarray(0, size) as unknown as Uint8Array)
      },
      async (client, requests) => {
        const results = await Promise.allSettled([client.getIecDebugCapabilities(), client.getIecDebugCapabilities()])
        expect(results).toEqual([
          { status: 'rejected', reason: new Error('Request timeout') },
          { status: 'rejected', reason: new Error('Not connected to target') },
        ])
        expect(client.isConnected()).toBe(false)
        expect(requests).toHaveLength(1)
      },
      100,
    )
  },
)

test('keeps the original deadline when a peer trickles incomplete bytes', async () => {
  await withPeer(
    (socket, request) =>
      fragments(
        socket,
        capabilities(request),
        Array.from({ length: 15 }, () => 1),
        25,
      ),
    async (client) => {
      await expect(client.getIecDebugCapabilities()).rejects.toThrow('Request timeout')
      expect(client.isConnected()).toBe(false)
    },
    150,
  )
})

test.each([0, 5, 10])('rejects a connection closed after %i response bytes', async (size) => {
  await withPeer(
    (socket, request) => {
      socket.end(capabilities(request).subarray(0, size) as unknown as Uint8Array)
    },
    async (client) => {
      await expect(client.getIecDebugCapabilities()).rejects.toThrow('Connection closed')
      expect(client.isConnected()).toBe(false)
    },
  )
})

test('disconnect cancels an active receive and its queued request', async () => {
  await withPeer(
    () => {},
    async (client) => {
      const result = Promise.allSettled([client.getIecDebugCapabilities(), client.getIecDebugCapabilities()])
      await delay(20)
      client.disconnect()
      expect((await result).every((item) => item.status === 'rejected')).toBe(true)
      expect(client.isConnected()).toBe(false)
    },
  )
})

test('reconnects after an incomplete reply without reusing its bytes', async () => {
  await withPeer(
    (socket, request, number) => {
      const frame = capabilities(request)
      socket.write((number === 1 ? frame.subarray(0, 8) : frame) as unknown as Uint8Array)
    },
    async (client) => {
      await expect(client.getIecDebugCapabilities()).rejects.toThrow('Request timeout')
      await client.connect()
      await expect(client.getIecDebugCapabilities()).resolves.toBe(31)
    },
    100,
  )
})

test.each([0, 1])('rejects impossible MBAP length %i as soon as the header arrives', async (size) => {
  await withPeer(
    (socket, request) => {
      const frame = capabilities(request).subarray(0, 6)
      frame.writeUInt16BE(size, 4)
      socket.write(frame as unknown as Uint8Array)
    },
    async (client) => {
      await expect(client.getIecDebugCapabilities()).rejects.toThrow('Invalid Modbus response length')
      expect(client.isConnected()).toBe(false)
    },
  )
})

test.each(['trailing-byte', 'two-responses'] as const)('rejects %s instead of mixing response frames', async (kind) => {
  await withPeer(
    (socket, request) => {
      const frame = capabilities(request)
      const extra = kind === 'two-responses' ? frame : Buffer.from([0xff])
      socket.write(Buffer.concat([frame, extra] as unknown as Uint8Array[]) as unknown as Uint8Array)
    },
    async (client) => {
      await expect(client.getIecDebugCapabilities()).rejects.toThrow('Invalid Modbus response length')
      expect(client.isConnected()).toBe(false)
    },
  )
})

test('reports a fragmented Modbus exception without parsing it as debugger payload', async () => {
  await withPeer(
    (socket, request) => fragments(socket, reply(request, Buffer.from([2]), request[7] | 0x80), [1, 5, 1, 1]),
    async (client) => {
      await expect(client.getIecDebugCapabilities()).rejects.toThrow('Modbus exception 2')
      expect(client.isConnected()).toBe(false)
    },
  )
})

test('preserves legacy MD5, variable-list and force/unforce operations with split replies', async () => {
  const md5 = '0123456789abcdef0123456789abcdef'
  const values = Buffer.from(Array.from({ length: 2048 }, (_, i) => i % 256))
  await withPeer(
    (socket, request) => {
      let payload = Buffer.from([0x7e])
      if (request[7] === 0x45) payload = Buffer.concat([payload, Buffer.from(md5)] as unknown as Uint8Array[])
      if (request[7] === 0x44) {
        payload = Buffer.alloc(9 + values.length)
        payload[0] = 0x7e
        payload.writeUInt16BE(3, 1)
        payload.writeUInt32BE(0x12345678, 3)
        payload.writeUInt16BE(values.length, 7)
        values.copy(payload as unknown as Uint8Array, 9)
      }
      return fragments(socket, reply(request, payload), [1, 2, 3, 1, 1, 64, 256, 511])
    },
    async (client, requests) => {
      await expect(client.getMd5Hash()).resolves.toBe(md5)
      await expect(client.getVariablesList([0, 3])).resolves.toEqual({
        success: true,
        tick: 0x12345678,
        lastIndex: 3,
        data: values,
      })
      await expect(client.setVariable(3, true, Buffer.from([42, 0]))).resolves.toEqual({ success: true })
      await expect(client.setVariable(3, false)).resolves.toEqual({ success: true })
      expect(requests.map((frame) => frame[7])).toEqual([0x45, 0x44, 0x42, 0x42])
      expect(requests[2].subarray(8)).toEqual(Buffer.from([0, 3, 1, 0, 2, 42, 0]))
      expect(requests[3].subarray(8)).toEqual(Buffer.from([0, 3, 0, 0, 1, 0]))
    },
  )
})

test('preserves a fragmented legacy error response and keeps the connection usable', async () => {
  await withPeer(
    (socket, request, number) => fragments(socket, reply(request, Buffer.from([number === 1 ? 0x81 : 0x7e])), [5, 3]),
    async (client) => {
      await expect(client.getVariablesList([99])).resolves.toEqual({ success: false, error: 'ERROR_OUT_OF_BOUNDS' })
      await expect(client.setVariable(0, false)).resolves.toEqual({ success: true })
    },
  )
})

test.each([
  ['transaction ID', 1, 99],
  ['protocol ID', 3, 1],
  ['unit ID', 6, 7],
] as const)('closes on an incorrect %s even before the whole body arrives', async (_label, offset, value) => {
  await withPeer(
    (socket, request) => {
      const frame = capabilities(request).subarray(0, 7)
      frame[offset] = value
      socket.write(frame as unknown as Uint8Array)
    },
    async (client) => {
      await expect(client.getIecDebugCapabilities()).rejects.toThrow('mismatch')
      expect(client.isConnected()).toBe(false)
    },
  )
})

test.each([0, 2])('rejects exception responses with %i bytes instead of one exception code', async (size) => {
  await withPeer(
    (socket, request) => {
      socket.write(reply(request, Buffer.alloc(size), request[7] | 0x80) as unknown as Uint8Array)
    },
    async (client) => {
      await expect(client.getIecDebugCapabilities()).rejects.toThrow('Invalid Modbus exception response')
      expect(client.isConnected()).toBe(false)
    },
  )
})

test('accepts a legacy reply at the full 16-bit MBAP length limit', async () => {
  const values = Buffer.alloc(0xffff + 6 - 17, 0x5a)
  await withPeer(
    (socket, request) => {
      const payload = Buffer.alloc(9 + values.length)
      payload[0] = 0x7e
      payload.writeUInt16BE(0, 1)
      payload.writeUInt32BE(77, 3)
      payload.writeUInt16BE(values.length, 7)
      values.copy(payload as unknown as Uint8Array, 9)
      return fragments(socket, reply(request, payload), [3, 3, 1, 8192, 16384, 32768])
    },
    async (client) => {
      await expect(client.getVariablesList([0])).resolves.toEqual({
        success: true,
        tick: 77,
        lastIndex: 0,
        data: values,
      })
    },
  )
})

test.each([
  ['transaction ID', 1, 99],
  ['protocol ID', 3, 1],
  ['unit ID', 6, 7],
  ['MBAP length too small', 5, 8],
  ['MBAP length too large', 5, 10],
  ['function code', 7, 0x45],
  ['IEC version', 8, 2],
  ['command echo', 9, 1],
] as const)('rejects a response with incorrect %s', async (_label, offset, value) => {
  await expect(
    exchange({
      mutate: (frame) => {
        frame[offset] = value
      },
    }),
  ).rejects.toThrow()
})
