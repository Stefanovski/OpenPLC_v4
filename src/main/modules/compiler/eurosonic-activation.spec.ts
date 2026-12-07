import { ModbusTcpClient } from '../modbus/modbus-client'
import {
  getEurosonicProgramMd5,
  readEurosonicDiagnostic,
  requestEurosonicControl,
  verifyEurosonicActivation,
} from './eurosonic-activation'

jest.mock('../modbus/modbus-client')

const expected = 'a'.repeat(32)
const other = 'b'.repeat(32)
const connect = jest.fn()
const disconnect = jest.fn()
const getMd5Hash = jest.fn()
const originalFetch = global.fetch

beforeEach(() => {
  jest.useFakeTimers()
  jest.clearAllMocks()
  connect.mockReset().mockResolvedValue(undefined)
  getMd5Hash.mockReset().mockResolvedValue(expected)
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ mode: 8 }) })
  jest.mocked(ModbusTcpClient).mockImplementation(() => ({ connect, disconnect, getMd5Hash }) as never)
})

afterEach(() => {
  jest.useRealTimers()
  global.fetch = originalFetch
})

test('reads the program identity rather than the different payload checksum', () => {
  const binary = Buffer.alloc(1056)
  binary.writeUInt32LE(0xcafebabe, 8)
  binary.writeUInt32LE(32, 12)
  binary.fill(0xcc, 48, 64)
  binary.write(expected.toUpperCase(), 65, 'ascii')
  expect(getEurosonicProgramMd5(binary)).toBe(expected)
  binary.fill(0, 65, 97)
  expect(() => getEurosonicProgramMd5(binary)).toThrow('program MD5')
  expect(() => getEurosonicProgramMd5(Buffer.alloc(10))).toThrow('header')
})

test('rejects non-ASCII bytes that would alias hexadecimal characters when bit 7 is discarded', () => {
  const binary = Buffer.alloc(1056)
  binary.writeUInt32LE(0xcafebabe, 8)
  binary.writeUInt32LE(32, 12)
  binary.write(expected, 65, 'ascii')
  // The firmware contract is 32 ASCII hex bytes, not a lossy seven-bit decoding.
  // 0xe1 is not ASCII 'a'; accepting it hides a corrupt header before upload.
  binary[65] = 0xe1
  expect(() => getEurosonicProgramMd5(binary)).toThrow('program MD5')
})

test.each([0x00, 0x20, 0x2f, 0x3a, 0x67, 0x7f])('rejects non-hex program-ID byte 0x%s', (byte) => {
  const binary = Buffer.alloc(1056)
  binary.writeUInt32LE(0xcafebabe, 8)
  binary.writeUInt32LE(32, 12)
  binary.write(expected, 65, 'ascii')
  binary[96] = byte
  expect(() => getEurosonicProgramMd5(binary)).toThrow('program MD5')
})

const identityBinary = (identity: string, payloadSize = 32, debug = 0) => {
  const binary = Buffer.alloc(1024 + payloadSize)
  binary.writeUInt32LE(0xcafebabe, 8)
  binary.writeUInt32LE(payloadSize, 12)
  binary[64] = debug
  binary.write(identity, 65, 'ascii')
  return binary
}

test.each(Array.from({ length: 32 }, (_, index) => index))(
  'checks all 256 byte values at program-ID position %i without lossy decoding',
  (position) => {
    const binary = identityBinary(expected)
    // Independent allowlist oracle: exactly ASCII hexadecimal characters.
    const allowed = Buffer.from('0123456789ABCDEFabcdef', 'ascii')
    for (let byte = 0; byte <= 255; byte++) {
      binary[65 + position] = byte
      if (allowed.includes(byte)) {
        const identity =
          expected.slice(0, position) + String.fromCharCode(byte).toLowerCase() + expected.slice(position + 1)
        expect(getEurosonicProgramMd5(binary)).toBe(identity)
      } else {
        expect(() => getEurosonicProgramMd5(binary)).toThrow('PLC binary has no valid program MD5.')
      }
      expect(binary[65 + position]).toBe(byte)
    }
  },
)

test.each([
  '0123456789abcdef0123456789abcdef',
  '0123456789ABCDEF0123456789ABCDEF',
  '0123456789aBcDeF0123456789AbCdEf',
  '0'.repeat(32),
  'f'.repeat(32),
])('preserves valid hexadecimal identity %s for normal and debug images', (identity) => {
  for (const debug of [0, 1]) {
    for (const payloadSize of [0, 32, 256 * 1024 - 1024]) {
      const binary = identityBinary(identity, payloadSize, debug)
      // Bytes outside the fixed identity field are not part of this check.
      binary.fill(0xff, 48, 64)
      binary[97] = 0xe1
      const original = Buffer.from(binary)
      expect(getEurosonicProgramMd5(binary)).toBe(identity.toLowerCase())
      expect(binary).toEqual(original)
    }
  }
})

test('rejects malformed image headers before accepting an otherwise valid identity', () => {
  const binary = identityBinary(expected)
  expect(() => getEurosonicProgramMd5(binary.subarray(0, 97))).toThrow('header')
  expect(() => getEurosonicProgramMd5(binary.subarray(0, binary.length - 1))).toThrow('does not match')
  binary.writeUInt32LE(0, 8)
  expect(() => getEurosonicProgramMd5(binary)).toThrow('magic')
  binary.writeUInt32LE(0xcafebabe, 8)
  binary.writeUInt32LE(0xffffffff, 12)
  expect(() => getEurosonicProgramMd5(binary)).toThrow('payload limit')
})

test('waits for the new identity and closes every connection', async () => {
  getMd5Hash.mockResolvedValueOnce(other).mockResolvedValueOnce(expected.toUpperCase())
  const result = verifyEurosonicActivation('test-host', expected)
  await jest.advanceTimersByTimeAsync(500)
  await result
  expect(getMd5Hash).toHaveBeenCalledTimes(2)
  expect(disconnect).toHaveBeenCalledTimes(2)
})

test('reports a bounded failure when the old program remains installed', async () => {
  getMd5Hash.mockResolvedValue(other)
  const result = expect(verifyEurosonicActivation('test-host', expected, 1000)).rejects.toThrow(
    'No automatic retry was started',
  )
  await jest.advanceTimersByTimeAsync(1000)
  await result
  expect(getMd5Hash).toHaveBeenCalledTimes(2)
  expect(disconnect).toHaveBeenCalledTimes(2)
})

test('reconnects after a transient connection error during flash programming', async () => {
  connect.mockRejectedValueOnce(new Error('restarting'))
  const result = verifyEurosonicActivation('test-host', expected)
  await jest.advanceTimersByTimeAsync(500)
  await result
  expect(disconnect).toHaveBeenCalledTimes(2)
})

test('disconnects and reports persistent read errors', async () => {
  getMd5Hash.mockRejectedValue(new Error('read timeout'))
  const result = expect(verifyEurosonicActivation('test-host', expected, 1000)).rejects.toThrow('read timeout')
  await jest.advanceTimersByTimeAsync(1000)
  await result
  expect(disconnect).toHaveBeenCalledTimes(2)
})

test('rejects a matching but stopped program and never sends an automatic START', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ mode: 16 }) })
  const result = expect(verifyEurosonicActivation('test-host', expected, 1000)).rejects.toThrow('SafeOp (16)')
  await jest.advanceTimersByTimeAsync(1000)
  await result
  expect(getMd5Hash).not.toHaveBeenCalled()
  for (const [url] of jest.mocked(fetch).mock.calls) expect(url).toEqual(new URL('http://test-host/api/plcdiagnostics'))
})

test('waits for pending STOP/START to reach Op before checking identity', async () => {
  jest.mocked(fetch).mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ mode: 16 }) } as Response)
  const result = verifyEurosonicActivation('test-host', expected)
  await jest.advanceTimersByTimeAsync(500)
  await result
  expect(getMd5Hash).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledTimes(3)
})

test('rejects a transition to SafeOp during the identity read', async () => {
  let calls = 0
  global.fetch = jest
    .fn()
    .mockImplementation(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ mode: ++calls === 1 ? 8 : 16 }) }))
  const result = expect(verifyEurosonicActivation('test-host', expected, 1000)).rejects.toThrow('SafeOp')
  await jest.advanceTimersByTimeAsync(1000)
  await result
  expect(getMd5Hash).toHaveBeenCalledTimes(1)
})

test.each([null, {}, { mode: '8' }, { mode: 8.5 }, { mode: 4 }])(
  'does not accept invalid/non-Op diagnostics %j',
  async (value) => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(value) })
    const result = expect(verifyEurosonicActivation('test-host', expected, 1000)).rejects.toThrow(
      'activation was not confirmed',
    )
    await jest.advanceTimersByTimeAsync(1000)
    await result
    expect(getMd5Hash).not.toHaveBeenCalled()
  },
)

test('fails closed when the diagnostics endpoint is missing', async () => {
  const cancel = jest.fn().mockResolvedValue(undefined)
  global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 404, body: { cancel } })
  const result = expect(verifyEurosonicActivation('test-host', expected, 1000)).rejects.toThrow('HTTP 404')
  await jest.advanceTimersByTimeAsync(1000)
  await result
  expect(cancel).toHaveBeenCalledTimes(2)
})

test.each(['diagnostics timeout', 'invalid JSON'])('reports bounded diagnostics failure: %s', async (message) => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: () => Promise.reject(new Error(message)),
  })
  const result = expect(verifyEurosonicActivation('test-host', expected, 1000)).rejects.toThrow(message)
  await jest.advanceTimersByTimeAsync(1000)
  await result
})

test('does not accept an Op response received after the overall deadline', async () => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => {
      await new Promise((resolve) => setTimeout(resolve, 1100))
      return { mode: 8 }
    },
  })
  const result = expect(verifyEurosonicActivation('test-host', expected, 1000)).rejects.toThrow('deadline exceeded')
  await jest.advanceTimersByTimeAsync(1100)
  await result
  expect(getMd5Hash).not.toHaveBeenCalled()
})

test.each(['plcstop', 'plcstart'] as const)('rejects an HTTP failure from %s', async (command) => {
  const cancel = jest.fn().mockResolvedValue(undefined)
  global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 503, body: { cancel } })
  await expect(requestEurosonicControl('test-host', command, 1000)).rejects.toThrow('HTTP 503')
  expect(cancel).toHaveBeenCalledTimes(1)
})

test('does not wait for the legacy stop response body with incorrect Content-Length', async () => {
  const cancel = jest.fn().mockResolvedValue(undefined)
  const text = jest.fn()
  global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, body: { cancel }, text })
  await requestEurosonicControl('test-host', 'plcstop', 1000)
  expect(text).not.toHaveBeenCalled()
  expect(cancel).toHaveBeenCalledTimes(1)
})

test('reads the last generator fault even when the PLC is in SafeOp', async () => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: () =>
      Promise.resolve({
        mode: 0x10,
        fault: { reason: 2, task: 'BACKEND_TASK', limitMs: 100, build: expected, pending: true },
      }),
  })

  await expect(readEurosonicDiagnostic('192.0.2.1')).resolves.toBe(
    `Generator in SafeOp. Last generator fault: Cycle deadline exceeded (task BACKEND_TASK, cycle limit 100 ms, PLC build ${expected}, saved in RTC, LittleFS archive pending).`,
  )
  expect(global.fetch).toHaveBeenCalledWith(new URL('http://192.0.2.1/api/plcdiagnostics'), expect.anything())
})

test('ignores missing or malformed diagnostics on old controllers', async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: false })
    .mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ mode: 0x08, fault: { reason: 100 } }),
    })
  await expect(readEurosonicDiagnostic('192.0.2.1')).resolves.toBeUndefined()
  await expect(readEurosonicDiagnostic('192.0.2.1')).resolves.toBeUndefined()
})

test('propagates control transport failures', async () => {
  global.fetch = jest.fn().mockRejectedValue(new Error('connection refused'))
  await expect(requestEurosonicControl('test-host', 'plcstop', 1000)).rejects.toThrow('connection refused')
})
