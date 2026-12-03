/** @jest-environment node */
import { type AddressInfo, createServer, type Socket } from 'net'

import { rescanIoHardware, scanLiveIoHardware } from './io-rescan'

type Mode =
  | 'success'
  | 'legacy'
  | 'legacy-hardware'
  | 'busy'
  | 'denied'
  | 'changed'
  | 'unknown'
  | 'unstable'
  | 'memory'
  | 'wrong-token'
  | 'disconnect'
  | 'bad-frame'
  | 'read-failed'
  | 'empty'
async function fixture(mode: Mode, mutate?: (reply: Buffer, request: Buffer) => Buffer) {
  const requests: Buffer[] = []
  const sockets: Socket[] = []
  let token = 0
  let polls = 0
  const server = createServer((socket) => {
    sockets.push(socket)
    let pending = Buffer.alloc(0)
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk] as unknown as Uint8Array[])
      while (pending.length >= 6 && pending.length >= pending.readUInt16BE(4) + 6) {
        const req = pending.subarray(0, pending.readUInt16BE(4) + 6)
        pending = pending.subarray(req.length)
        requests.push(req)
        const inventory = req[7] === 4
        const exception = mode === 'legacy' || (inventory && mode === 'read-failed')
        const reply = Buffer.alloc(exception ? 9 : inventory ? 11 : 17)
        reply.writeUInt16BE(req.readUInt16BE(0), 0)
        reply.writeUInt16BE(reply.length - 6, 4)
        reply[6] = 1
        reply[7] = req[7] | (exception ? 0x80 : 0)
        reply[8] = inventory && !exception ? 2 : 1
        if (!exception && !inventory) {
          reply[9] = req[9]
          if (req[9] === 1) token = req.readUInt32BE(10)
          if (mode === 'disconnect' && token) {
            socket.destroy()
            return
          }
          reply[10] = token ? (polls++ === 0 ? 1 : 2) : mode === 'busy' ? 1 : 0
          if (token && ['denied', 'changed', 'unknown', 'unstable', 'memory'].includes(mode))
            reply[10] = { denied: 8, changed: 4, unknown: 5, unstable: 6, memory: 7 }[mode as 'denied']
          reply[11] = reply[10] === 2 && mode !== 'empty' ? 2 : 0
          reply[12] = reply[11]
          reply.writeUInt32BE(mode === 'wrong-token' && token ? (token ^ 1) >>> 0 : token, 13)
          if (mode === 'bad-frame') reply[8] = 99
        }
        if (inventory && !exception && mode !== 'empty' && req.readUInt16BE(8) === 1199) reply.writeUInt16BE(1, 9)
        const frame = mutate?.(reply, req) ?? reply
        socket.write(frame.subarray(0, 5) as unknown as Uint8Array)
        setTimeout(() => {
          if (!socket.destroyed) socket.write(frame.subarray(5) as unknown as Uint8Array)
        }, 2)
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const port = (server.address() as AddressInfo).port
    const result = await (mode === 'legacy-hardware' ? scanLiveIoHardware : rescanIoHardware)('127.0.0.1', port)
    return { result, requests }
  } finally {
    sockets.forEach((socket) => socket.destroy())
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

it('probes, activates exactly once, waits for completion and reads all seven slots', async () => {
  const { result, requests } = await fixture('success')
  expect(result.success).toBe(true)
  if (!result.success) throw new Error(result.error)
  expect(result.addedSlots).toEqual([2])
  expect(result.plcOnlySlots).toEqual([2])
  expect(result.inventory.modules[1].type).toBe(1)
  expect(requests[0][9]).toBe(0)
  expect(requests.filter((r) => r[7] === 0x47 && r[9] === 1)).toHaveLength(1)
  expect(requests.filter((r) => r[7] === 4)).toHaveLength(7)
  expect(requests.every((r) => r[7] === 4 || r[7] === 0x47)).toBe(true)
})
it.each(['legacy', 'busy', 'bad-frame'] as const)('never sends activation after a failed %s probe', async (mode) => {
  const { result, requests } = await fixture(mode)
  expect(result.success).toBe(false)
  expect(requests).toHaveLength(1)
  expect(requests[0][9]).toBe(0)
})
it.each(['denied', 'changed', 'unknown', 'unstable', 'memory'] as const)(
  'reports firmware rejection: %s',
  async (mode) => {
    const { result, requests } = await fixture(mode)
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error).not.toContain('may already')
    expect(requests).toHaveLength(2)
  },
)
it.each(['wrong-token', 'disconnect', 'read-failed'] as const)(
  'reports uncertain activation without retrying after %s',
  async (mode) => {
    const { result, requests } = await fixture(mode)
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error).toContain('may already')
    expect(requests.filter((r) => r[7] === 0x47 && r[9] === 1)).toHaveLength(1)
  },
)
it('handles a successful scan without new cards', async () => {
  const { result } = await fixture('empty')
  expect(result.success && result.addedSlots).toEqual([])
  expect(result.success && result.inventory.verified).toBe(true)
})
it('rejects invalid destinations', async () => {
  expect((await rescanIoHardware('invalid')).success).toBe(false)
})

it.each([
  ['transaction ID', 1, 99],
  ['protocol ID', 3, 1],
  ['unit ID', 6, 2],
  ['function', 7, 0x46],
  ['command echo', 9, 1],
  ['out-of-range status', 10, 10],
  ['eighth slot bit', 12, 0x80],
  ['added mask not contained in late mask', 11, 1],
] as const)('rejects a probe with invalid %s before activation', async (_label, offset, value) => {
  const { result, requests } = await fixture('success', (reply) => {
    reply[offset] = value
    return reply
  })
  expect(result.success).toBe(false)
  expect(requests).toHaveLength(1)
  expect(requests[0][9]).toBe(0)
  if (!result.success) expect(result.error).not.toContain('may already')
})

it('rejects an oversized or coalesced response before activation', async () => {
  const { result, requests } = await fixture('success', (reply) =>
    Buffer.concat([reply, reply] as unknown as Uint8Array[]),
  )
  expect(result).toEqual({ success: false, error: 'Invalid Modbus frame' })
  expect(requests).toHaveLength(1)
})

it('reports uncertainty when a newly activated slot cannot be verified', async () => {
  const { result, requests } = await fixture('success', (reply, request) => {
    if (request[7] === 4) reply.writeUInt16BE(0, 9)
    return reply
  })
  expect(result.success).toBe(false)
  if (!result.success) {
    expect(result.error).toContain('newly activated slot could not be verified')
    expect(result.error).toContain('may already')
  }
  expect(requests.filter((r) => r[7] === 0x47 && r[9] === 1)).toHaveLength(1)
})

it('maps the highest supported slot without losing its bit', async () => {
  const { result } = await fixture('success', (reply, request) => {
    if (request[7] === 4) reply.writeUInt16BE(request.readUInt16BE(8) === 1699 ? 3 : 0, 9)
    else if (reply[10] === 2) reply[11] = reply[12] = 0x40
    return reply
  })
  expect(result.success).toBe(true)
  if (!result.success) throw new Error(result.error)
  expect(result.addedSlots).toEqual([7])
  expect(result.plcOnlySlots).toEqual([7])
  expect(result.inventory.modules[6]).toEqual({ slot: 7, type: 3 })
})

it('does not retry a START explicitly rejected by firmware status 9', async () => {
  const { result, requests } = await fixture('success', (reply, request) => {
    if (request[9] === 1) reply[10] = 9
    return reply
  })
  expect(result).toEqual({ success: false, error: 'The generator rejected the scan request.' })
  expect(requests).toHaveLength(2)
})

it('shows old firmware inventory as unverified and never starts activation', async () => {
  const { result, requests } = await fixture('legacy-hardware', (reply, request) => {
    if (request[7] === 0x47 && request[9] === 2) reply[10] = 9
    return reply
  })
  if (!result.success) throw new Error(result.error)
  expect(result.inventory.verified).toBe(false)
  expect(result.inventory.modules[1].type).toBe(1)
  expect(result.notice).toContain('Update it to scan live hardware')
  expect(requests.filter((request) => request[7] === 0x47).map((request) => request[9])).toEqual([2])
})

it.each([
  ['empty', 0x0000, 0, 2, []],
  ['registered', 0x0041, 2, 2, []],
  ['late', 0x0041, 0, 2, [2]],
  ['late on firmware requiring login', 0x0041, 0, 8, []],
  ['late outside SafeOp', 0x0041, 0, 10, []],
] as const)('scans %s hardware from a live snapshot', async (_label, header, registered, startStatus, addedSlots) => {
  const commands: number[] = []
  let token = 0
  let active = registered as number
  let late = 0
  let connections = 0
  const server = createServer((socket) => {
    connections++
    socket.on('data', (request: Buffer) => {
      const command = request[9]
      commands.push(command)
      const reply = Buffer.alloc(command === 2 ? 31 : 17)
      reply.set(request.subarray(0, 10) as unknown as Uint8Array)
      reply.writeUInt16BE(reply.length - 6, 4)
      if (command === 3 && startStatus === 2) {
        token = request.readUInt32BE(10)
        active = late = 2
      }
      reply[10] = command === 2 ? 2 : command === 3 ? startStatus : 0
      reply[11] = command === 2 ? active : late
      reply[12] = late
      reply.writeUInt32BE(token, 13)
      if (command === 2) reply.writeUInt16BE(header, 19)
      socket.write(reply as unknown as Uint8Array)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const result = await scanLiveIoHardware('127.0.0.1', (server.address() as AddressInfo).port)
    if (!result.success) throw new Error(result.error)
    expect(result.inventory.verified).toBe(true)
    expect(result.inventory.modules.map((slot) => slot.type)).toEqual([0, header & 63, 0, 0, 0, 0, 0])
    expect(result.addedSlots).toEqual(addedSlots)
    expect(result.notice).toBe(
      {
        2: undefined,
        8: 'Update the M7 firmware to activate newly detected modules directly from OpenPLC in SafeOp.',
        10: 'Switch the generator to SafeOp to activate newly detected modules.',
      }[startStatus],
    )
    expect(commands.filter((command) => command === 3)).toHaveLength(header && !registered ? 1 : 0)
    expect(commands).not.toContain(1)
    expect(connections).toBe(1)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
