import { decodeIoModule, type IoRescanResult } from '@root/types/PLC/io-inventory'
import { randomBytes } from 'crypto'
import { isIP, Socket } from 'net'

import { scanIoInventory } from './io-inventory'

const statusErrors: Record<number, string> = {
  3: 'Another hardware scan is running. Wait and try again.',
  4: 'A known slot contains a different module. No cards were added; restore the original module or restart the generator.',
  5: 'An unsupported module or register layout was found. No cards were added.',
  6: 'Hardware changed during the scan. Wait until the cards are ready and scan again.',
  7: 'Generator memory allocation failed. No cards were added.',
  8: 'Activation was denied by the generator.',
  9: 'The generator rejected the scan request.',
  10: 'Switch the generator to SafeOp to activate newly detected modules.',
}

const getStatus = 0
const start = 1
const readHardware = 2
const startInSafeOp = 3
const slots = (mask: number) => Array.from({ length: 7 }, (_, i) => i + 1).filter((slot) => mask & (1 << (slot - 1)))

export async function scanLiveIoHardware(host: string, port = 502): Promise<IoRescanResult> {
  const result = await rescanIoHardware(host, port, true)
  if (result.success || !result.error.startsWith('Cannot connect to Modbus TCP')) return result
  await new Promise((resolve) => setTimeout(resolve, 500))
  return rescanIoHardware(host, port, true)
}

/** Explicit activation only; never invoked by inventory reads, Codex or MCP. */
export async function rescanIoHardware(host: string, port = 502, readLive = false): Promise<IoRescanResult> {
  if (typeof host !== 'string' || !isIP(host)) return { success: false, error: 'Enter a valid generator IP address.' }
  const socket = new Socket()
  let activationRequested = false
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.destroy()
        reject(new Error(`Cannot connect to Modbus TCP at ${host}:${port}: timeout`))
      }, 2000)
      socket.once('error', (error) => {
        clearTimeout(timer)
        reject(new Error(`Cannot connect to Modbus TCP at ${host}:${port}: ${error.message}`))
      })
      socket.connect(port, host, () => {
        clearTimeout(timer)
        resolve()
      })
    })
    let transaction = 0
    const exchange = async (command: number, token: number) => {
      const request = Buffer.alloc(14)
      request.writeUInt16BE(++transaction, 0)
      request.writeUInt16BE(8, 4)
      request[6] = 1
      request[7] = 0x47
      request[8] = 1
      request[9] = command
      request.writeUInt32BE(token, 10)
      const response = await new Promise<Buffer>((resolve, reject) => {
        let data = Buffer.alloc(0)
        const finish = (error?: Error) => {
          clearTimeout(timer)
          socket.off('data', onData)
          socket.off('error', onError)
          socket.off('close', onClose)
          if (error) reject(error)
          else resolve(data)
        }
        const onError = (error: Error) => finish(error)
        const onClose = () => finish(new Error('Connection closed during scan'))
        const onData = (chunk: Buffer) => {
          data = Buffer.concat([data, chunk] as unknown as Uint8Array[])
          if (data.length < 6) return
          const size = data.readUInt16BE(4) + 6
          if (size < 9 || size > 260 || data.length > size) return finish(new Error('Invalid Modbus frame'))
          if (data.length === size) finish()
        }
        const timer = setTimeout(() => finish(new Error('Scan response timeout')), 2000)
        socket.on('data', onData)
        socket.once('error', onError)
        socket.once('close', onClose)
        socket.write(request as unknown as Uint8Array)
      })
      if (response.readUInt16BE(0) !== transaction || response.readUInt16BE(2) !== 0 || response[6] !== 1)
        throw new Error('Unexpected Modbus response')
      if (command === readHardware) {
        const unsupportedFunction = response.length === 9 && response[7] === 0xc7 && response[8] === 1
        const unsupportedCommand =
          response.length === 17 &&
          response[7] === 0x47 &&
          response[8] === 1 &&
          response[9] === readHardware &&
          response[10] === 9
        if (unsupportedFunction || unsupportedCommand)
          return { status: 9, added: 0, late: 0, token: 0, headers: undefined }
      }
      if (response[7] === 0xc7)
        throw new Error('Manual scan is unavailable. Install M7 firmware with IO rescan support.')
      if (
        response.length !== (command === readHardware ? 31 : 17) ||
        response[7] !== 0x47 ||
        response[8] !== 1 ||
        response[9] !== command ||
        response[10] > (command === startInSafeOp || guardedActivation ? 10 : 9) ||
        response[11] > 127 ||
        response[12] > 127 ||
        (command === readHardware ? (response[12] & ~response[11]) !== 0 : (response[11] & ~response[12]) !== 0)
      )
        throw new Error('Invalid IO scan response')
      return {
        status: response[10],
        added: response[11],
        late: response[12],
        token: response.readUInt32BE(13),
        headers: command === readHardware ? slots(127).map((slot) => response.readUInt16BE(15 + slot * 2)) : undefined,
      }
    }
    let guardedActivation = false
    const readStableHardware = async () => {
      let previous = await exchange(readHardware, 0)
      if (previous.status === 9) return previous
      for (let attempt = 0; attempt < 4; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 50))
        const current = await exchange(readHardware, 0)
        if (
          current.status === 2 &&
          current.headers &&
          current.added === previous.added &&
          current.late === previous.late &&
          current.headers.every((header, i) => header === previous.headers?.[i])
        )
          return current
        previous = current
      }
      throw new Error('IO modules are still changing. Wait until their supply is stable and scan again.')
    }
    const snapshot = readLive ? await readStableHardware() : undefined
    if (snapshot && !snapshot.headers) {
      socket.end()
      const cached = await scanIoInventory(host, port)
      if (!cached.success) return cached
      return {
        success: true,
        inventory: { ...cached.inventory, verified: false },
        addedSlots: [],
        plcOnlySlots: [],
        notice: 'This M7 firmware reports its internal slot list. Update it to scan live hardware.',
      }
    }
    const makeLiveResult = (live: NonNullable<typeof snapshot>, added = 0, notice?: string): IoRescanResult => ({
      success: true,
      inventory: {
        host,
        readAt: Date.now(),
        verified: true,
        modules: live.headers!.map((header, i) => decodeIoModule(i + 1, header & 63)),
      },
      addedSlots: slots(added),
      plcOnlySlots: slots(live.late).filter((slot) => !!live.headers?.[slot - 1]),
      notice,
    })
    if (snapshot && !snapshot.headers?.some((header, i) => header !== 0 && !(snapshot.added & (1 << i))))
      return makeLiveResult(snapshot)

    // Version/capability probe is read-only. Old firmware never receives START.
    const probe = await exchange(getStatus, 0)
    if (probe.status === 1) {
      if (snapshot) return makeLiveResult(snapshot, 0, statusErrors[3])
      throw new Error(statusErrors[3])
    }
    let token: number
    do {
      token = randomBytes(4).readUInt32BE(0)
    } while (token === 0 || token === probe.token)
    activationRequested = true
    guardedActivation = !!snapshot
    const activationError = (status: number) =>
      guardedActivation && status === 8
        ? 'Update the M7 firmware to activate newly detected modules directly from OpenPLC in SafeOp.'
        : statusErrors[status]
    let reply = await exchange(guardedActivation ? startInSafeOp : start, token)
    let rejection = activationError(reply.status)
    if (rejection) {
      activationRequested = false
      if (snapshot) return makeLiveResult(snapshot, 0, rejection)
      throw new Error(rejection)
    }
    const deadline = Date.now() + 5000
    while (true) {
      if (reply.token !== token) throw new Error('Scan result belongs to another request; read hardware again.')
      rejection = activationError(reply.status)
      if (rejection) {
        activationRequested = false // Firmware explicitly rejected the operation.
        if (snapshot) return makeLiveResult(snapshot, 0, rejection)
        throw new Error(rejection)
      }
      if (reply.status === 2) break
      if (reply.status !== 1) throw new Error('Unexpected scan state')
      if (Date.now() >= deadline) throw new Error('Hardware scan timeout')
      await new Promise((resolve) => setTimeout(resolve, 100))
      reply = await exchange(getStatus, token)
    }
    if (snapshot) {
      const live = await readStableHardware()
      if (
        !live.headers ||
        (reply.added & ~live.added) !== 0 ||
        slots(reply.added).some((slot) => !live.headers?.[slot - 1])
      )
        throw new Error('Scan completed, but a newly activated slot could not be verified in the inventory')
      return makeLiveResult(live, reply.added)
    }
    socket.destroy()
    const inventory = await scanIoInventory(host, port)
    if (!inventory.success) throw new Error(`Scan completed, but inventory read failed: ${inventory.error}`)
    if (inventory.inventory.modules.some((module) => reply.added & (1 << (module.slot - 1)) && !module.type))
      throw new Error('Scan completed, but a newly activated slot could not be verified in the inventory')
    return {
      ...inventory,
      inventory: { ...inventory.inventory, verified: true },
      addedSlots: slots(reply.added),
      plcOnlySlots: slots(reply.late),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      success: false,
      error: message + (activationRequested ? ' Activation may already have completed.' : ''),
    }
  } finally {
    socket.destroy()
  }
}
