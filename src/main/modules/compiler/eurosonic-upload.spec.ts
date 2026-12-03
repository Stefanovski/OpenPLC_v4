import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Writable } from 'node:stream'

import * as tftp from 'tftp'

import { CompilerModule } from './compiler-module'
import { requestEurosonicControl, verifyEurosonicActivation } from './eurosonic-activation'

jest.mock('electron', () => ({ app: { getPath: () => process.cwd() }, dialog: {} }))
jest.mock('tftp', () => ({ createClient: jest.fn() }))
jest.mock('./eurosonic-activation', () => ({
  ...jest.requireActual<typeof import('./eurosonic-activation')>('./eurosonic-activation'),
  requestEurosonicControl: jest.fn(),
  verifyEurosonicActivation: jest.fn(),
}))

let root: string
let compiler: CompilerModule
let binary: Buffer
const log = jest.fn()

beforeEach(async () => {
  jest.resetAllMocks()
  root = await mkdtemp(path.join(os.tmpdir(), 'plc-upload-test-'))
  await mkdir(path.join(root, 'build/output'), { recursive: true })
  binary = Buffer.alloc(1056)
  binary.writeUInt32LE(0xcafebabe, 8)
  binary.writeUInt32LE(32, 12)
  binary.write('a'.repeat(32), 65)
  await writeFile(path.join(root, 'build/output/OPEN_PLC.bin'), new Uint8Array(binary))
  compiler = new CompilerModule()
  compiler.halsFilePath = path.resolve('resources/sources/boards/hals.json')
  jest.mocked(requestEurosonicControl).mockResolvedValue(undefined)
  jest.mocked(verifyEurosonicActivation).mockResolvedValue(undefined)
  jest.mocked(tftp.createClient).mockImplementation(
    () =>
      ({
        createPutStream: () =>
          new Writable({
            write(_data, _encoding, done) {
              done()
            },
          }),
      }) as never,
  )
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const upload = () =>
  compiler.handleUploadProgram({
    projectPath: root,
    compilationPath: root,
    boardTarget: 'Eurosonic_Gen2_8KW',
    arduinoPlatform: 'stm32',
    runtimeIpAddress: 'test-host',
    handleOutputData: log,
  })

test('does not transfer or start anything when STOP fails', async () => {
  jest.mocked(requestEurosonicControl).mockRejectedValue(new Error('STOP unavailable'))
  await expect(upload()).rejects.toThrow('STOP unavailable')
  expect(tftp.createClient).not.toHaveBeenCalled()
  expect(requestEurosonicControl).toHaveBeenCalledTimes(1)
  expect(verifyEurosonicActivation).not.toHaveBeenCalled()
})

test('rejects missing program identity before changing target state', async () => {
  binary.fill(0, 65, 97)
  await writeFile(path.join(root, 'build/output/OPEN_PLC.bin'), new Uint8Array(binary))
  await expect(upload()).rejects.toThrow('program MD5')
  expect(requestEurosonicControl).not.toHaveBeenCalled()
  expect(tftp.createClient).not.toHaveBeenCalled()
})

test.each([
  [65, 0xe1],
  [80, 0xc1],
  [96, 0xb0],
  [65, 0xff],
  [80, 0x20],
  [96, 0x00],
])('rejects invalid ID byte at offset %i (value %i) before STOP or transfer', async (offset, byte) => {
  binary[offset] = byte
  await writeFile(path.join(root, 'build/output/OPEN_PLC.bin'), new Uint8Array(binary))
  await expect(upload()).rejects.toThrow('program MD5')
  expect(requestEurosonicControl).not.toHaveBeenCalled()
  expect(tftp.createClient).not.toHaveBeenCalled()
  expect(verifyEurosonicActivation).not.toHaveBeenCalled()
  expect(log).not.toHaveBeenCalledWith('Update sequence completed successfully!', 'info')
})

test.each([0, 1])('transfers valid image bytes unchanged and verifies mixed-case ID (debug=%i)', async (debug) => {
  const identity = '0123456789aBcDeF0123456789AbCdEf'
  binary[64] = debug
  binary.write(identity, 65, 'ascii')
  await writeFile(path.join(root, 'build/output/OPEN_PLC.bin'), new Uint8Array(binary))
  const transferred: Buffer[] = []
  jest.mocked(tftp.createClient).mockImplementation(
    () =>
      ({
        createPutStream: () =>
          new Writable({
            write(chunk: Buffer, _encoding, done) {
              transferred.push(Buffer.from(chunk))
              done()
            },
          }),
      }) as never,
  )
  await expect(upload()).resolves.toEqual({ success: true })
  expect(Buffer.concat(transferred as unknown as Uint8Array[])).toEqual(binary)
  expect(requestEurosonicControl).toHaveBeenNthCalledWith(1, 'test-host', 'plcstop', 5000)
  expect(requestEurosonicControl).toHaveBeenNthCalledWith(2, 'test-host', 'plcstart', 5000)
  expect(verifyEurosonicActivation).toHaveBeenCalledWith('test-host', identity.toLowerCase())
})

test('reports a START failure after transfer', async () => {
  jest.mocked(requestEurosonicControl).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('START failed'))
  await expect(upload()).rejects.toThrow('START failed')
  expect(verifyEurosonicActivation).not.toHaveBeenCalled()
  expect(log).not.toHaveBeenCalledWith('Update sequence completed successfully!', 'info')
})

test('does not start or verify a program when the transfer stream fails', async () => {
  jest.mocked(tftp.createClient).mockImplementation(
    () =>
      ({
        createPutStream: () =>
          new Writable({
            write(_data, _encoding, done) {
              done(new Error('TFTP transfer interrupted'))
            },
          }),
      }) as never,
  )
  await expect(upload()).rejects.toThrow('TFTP transfer interrupted')
  expect(requestEurosonicControl).toHaveBeenCalledTimes(1)
  expect(requestEurosonicControl).toHaveBeenCalledWith('test-host', 'plcstop', 5000)
  expect(verifyEurosonicActivation).not.toHaveBeenCalled()
  expect(tftp.createClient).toHaveBeenCalledTimes(1)
  expect(log).not.toHaveBeenCalledWith('Update sequence completed successfully!', 'info')
})

test('rejects a missing binary before STOP or any transfer', async () => {
  await rm(path.join(root, 'build/output/OPEN_PLC.bin'))
  await expect(upload()).rejects.toThrow()
  expect(requestEurosonicControl).not.toHaveBeenCalled()
  expect(tftp.createClient).not.toHaveBeenCalled()
  expect(verifyEurosonicActivation).not.toHaveBeenCalled()
})

test('does not announce success or retry when the old program remains active', async () => {
  jest.mocked(verifyEurosonicActivation).mockRejectedValue(new Error('old program still active'))
  await expect(upload()).rejects.toThrow('old program still active')
  expect(tftp.createClient).toHaveBeenCalledTimes(1)
  expect(requestEurosonicControl).toHaveBeenCalledTimes(2)
  expect(log).not.toHaveBeenCalledWith('Update sequence completed successfully!', 'info')
})

test('announces success only after verification of the transferred program', async () => {
  await expect(upload()).resolves.toEqual({ success: true })
  expect(requestEurosonicControl).toHaveBeenNthCalledWith(1, 'test-host', 'plcstop', 5000)
  expect(requestEurosonicControl).toHaveBeenNthCalledWith(2, 'test-host', 'plcstart', 5000)
  expect(verifyEurosonicActivation).toHaveBeenCalledWith('test-host', 'a'.repeat(32))
  expect(log).toHaveBeenLastCalledWith('Update sequence completed successfully!', 'info')
})
