/** @jest-environment jsdom */
import { act, fireEvent, render, screen, within } from '@testing-library/react'

import { IoInventoryPanel } from './io-inventory-panel'

const mockSetLayout = jest.fn()
const mockState = {
  project: {
    meta: { path: '/unsaved-project' },
    data: { configuration: { resource: { globalVariables: [] } }, pous: [] },
  },
  deviceDefinitions: { configuration: { deviceBoard: 'Eurosonic_Gen2_8KW', runtimeIpAddress: '192.168.200.159' } },
  deviceActions: { setIoLayout: mockSetLayout },
  editors: [],
  editor: { meta: { name: 'unsaved' } },
}
jest.mock('@root/renderer/store', () => ({
  useOpenPLCStore: (select: (state: typeof mockState) => unknown) => select(mockState),
  openPLCStoreBase: { getState: () => mockState },
}))
jest.mock('@root/renderer/utils/io-observation', () => ({
  beginIoObservation: () => 1,
  cancelIoObservation: jest.fn(),
  clearIoObservation: jest.fn(),
  finishIoObservation: jest.fn(),
  getIoObservation: () => undefined,
}))
const read = jest.fn()
const rescan = jest.fn()
const inventory = () => ({
  host: '192.168.200.159',
  readAt: Date.now(),
  verified: true,
  modules: Array.from({ length: 7 }, (_, i) => ({
    slot: i + 1,
    type: i === 1 ? 1 : 0,
  })),
})
beforeEach(() => {
  jest.clearAllMocks()
  Object.defineProperty(window, 'bridge', {
    configurable: true,
    value: { readIoInventory: read, rescanIoHardware: rescan },
  })
  rescan.mockResolvedValue({ success: true, inventory: inventory(), addedSlots: [2], plcOnlySlots: [2] })
})
it('scans from one button and leaves project configuration unchanged', async () => {
  const before = JSON.stringify(mockState)
  render(<IoInventoryPanel />)
  expect(screen.getByText('Use Layout').hasAttribute('disabled')).toBe(true)
  await scanHardware()
  expect(rescan).toHaveBeenCalledWith('192.168.200.159')
  expect(read).not.toHaveBeenCalled()
  expect(mockSetLayout).not.toHaveBeenCalled()
  expect(JSON.stringify(mockState)).toBe(before)
  expect(screen.getByText(/Activated slots/).textContent).toContain('requires a generator restart')
})

it('blocks overlapping actions and invalidates an old snapshot on activation failure', async () => {
  render(<IoInventoryPanel />)
  fireEvent.click(screen.getByText('Scan Hardware'))
  await screen.findByText(/verified inventory/)
  let finish!: (value: unknown) => void
  rescan.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  fireEvent.click(screen.getByText('Scan Hardware'))
  expect(screen.getByText('Scanning…').hasAttribute('disabled')).toBe(true)
  expect(screen.getByLabelText('IO generator IP').hasAttribute('disabled')).toBe(true)
  await act(async () => {
    finish({ success: false, error: 'No scan support' })
    await Promise.resolve()
  })
  await screen.findByText(/No scan support/)
  expect(screen.getByText('Use Layout').hasAttribute('disabled')).toBe(true)
  expect(mockSetLayout).not.toHaveBeenCalled()
})

async function scanHardware() {
  fireEvent.click(screen.getByText('Scan Hardware'))
  await screen.findByText(/verified inventory/)
}

it('shows AO, DIO, AI, empty and unknown slots without inventing channels', async () => {
  const snapshot = inventory()
  snapshot.modules = [3, 1, 2, 0, 42, 0, 0].map((type, i) => ({ slot: i + 1, type }))
  rescan.mockResolvedValue({ success: true, inventory: snapshot, addedSlots: [], plcOnlySlots: [] })
  render(<IoInventoryPanel />)
  await scanHardware()
  const rows = screen.getAllByRole('row').slice(1)
  expect(rows).toHaveLength(7)
  const names = ['ESX_AO4C_01', 'ESX_DIO8C_01', 'ESX_AI4C_01', 'Empty', 'Unknown type 42', 'Empty', 'Empty']
  rows.forEach((row, i) => expect(within(row).getAllByRole('cell')[2].textContent).toBe(names[i]))
  fireEvent.click(screen.getByLabelText('Show slot 2'))
  expect(screen.getByText('Ch 1: %IX120.0 / %QX120.0')).toBeTruthy()
  fireEvent.click(screen.getByLabelText('Show slot 5'))
  expect(screen.queryByText(/Ch 1:/)).toBeNull()
})

it('applies the observed layout only when requested, without changing project code', async () => {
  const before = JSON.stringify(mockState)
  render(<IoInventoryPanel />)
  await scanHardware()
  expect(mockSetLayout).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Use Layout'))
  expect(mockSetLayout).toHaveBeenCalledTimes(1)
  expect(mockSetLayout).toHaveBeenCalledWith(inventory().modules)
  expect(JSON.stringify(mockState)).toBe(before)
  expect(rescan).toHaveBeenCalledTimes(1)
  expect(read).not.toHaveBeenCalled()
})

it('invalidates inventory when the target IP changes without starting another read', async () => {
  render(<IoInventoryPanel />)
  await scanHardware()
  fireEvent.change(screen.getByLabelText('IO generator IP'), { target: { value: '192.168.200.240' } })
  expect(screen.getByText('Use Layout').hasAttribute('disabled')).toBe(true)
  expect(screen.getByText(/Scan to detect the modules/)).toBeTruthy()
  expect(rescan).toHaveBeenCalledTimes(1)
  expect(read).not.toHaveBeenCalled()
})

it('does not allow adopting an ambiguous all-zero read', async () => {
  rescan.mockResolvedValue({
    success: true,
    addedSlots: [],
    plcOnlySlots: [],
    inventory: {
      ...inventory(),
      verified: false,
      modules: Array.from({ length: 7 }, (_, i) => ({ slot: i + 1, type: 0 })),
    },
  })
  render(<IoInventoryPanel />)
  fireEvent.click(screen.getByText('Scan Hardware'))
  await screen.findByText(/live hardware not verified/)
  expect(screen.getByText('Use Layout').hasAttribute('disabled')).toBe(true)
})

it('expires snapshots after 30 seconds without polling or allowing a pending adoption', async () => {
  jest.useFakeTimers()
  try {
    const view = render(<IoInventoryPanel />)
    await scanHardware()
    act(() => jest.advanceTimersByTime(31000))
    expect(screen.getByText(/scan expired/)).toBeTruthy()
    expect(screen.getByText('Use Layout').hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByText('Use Layout'))
    expect(mockSetLayout).not.toHaveBeenCalled()
    expect(rescan).toHaveBeenCalledTimes(1)
    expect(read).not.toHaveBeenCalled()
    view.unmount()
  } finally {
    jest.useRealTimers()
  }
})

it('keeps old rows but disables adoption after a failed hardware refresh', async () => {
  render(<IoInventoryPanel />)
  await scanHardware()
  rescan.mockResolvedValue({ success: false, error: 'Inventory read timeout' })
  fireEvent.click(screen.getByText('Scan Hardware'))
  await screen.findByText(/IO operation failed: Inventory read timeout/)
  expect(screen.getByText('ESX_DIO8C_01')).toBeTruthy()
  expect(screen.getAllByText('Not verified')).toHaveLength(7)
  expect(screen.getByText('Use Layout').hasAttribute('disabled')).toBe(true)
  expect(mockSetLayout).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
})

it('ignores a late inventory response after switching projects', async () => {
  let finish!: (value: unknown) => void
  rescan.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const originalPath = mockState.project.meta.path
  const view = render(<IoInventoryPanel />)
  try {
    fireEvent.click(screen.getByText('Scan Hardware'))
    expect(rescan).toHaveBeenCalledTimes(1)
    mockState.project.meta.path = '/other-project'
    view.rerender(<IoInventoryPanel />)
    await act(async () => {
      finish({ success: true, inventory: inventory(), addedSlots: [], plcOnlySlots: [] })
      await Promise.resolve()
    })
    expect(screen.getByText(/Scan to detect the modules/)).toBeTruthy()
    expect(screen.getByText('Use Layout').hasAttribute('disabled')).toBe(true)
    expect(mockSetLayout).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
  } finally {
    view.unmount()
    mockState.project.meta.path = originalPath
  }
})
