# Eurosonic IO inventory and manual scan

Configuration > Board Settings includes an IO inventory panel for
Eurosonic_Gen2 targets. **Scan Hardware** reads the live FPGA headers of physical
slots 1..7 over a short-lived Modbus TCP connection (port 502, unit ID 1).
The M7 serves this connection in Op and SafeOp. The
WebApp obtains versions and slot types on request via WebSocket 0x14/0x15. The
original cyclic WebSocket frame 0x01 is dedicated to generator process values.
The inventory read leaves the debugger connection intact and does not change
the PLC mode or output values. The activation path is described below.

## Sources and addressing

The firmware contract is documented in ESSTM_H7_M7 docs/IO_MODULE_REGISTERS.md
and implemented in src/CModuleInventory.h and src/CFieldbusModule.h.
For firmware without a live scan, each fallback FC04 request reads a single word at zero-based PDU address
1099+(s-1)*100 for slot s (Modbus references 31100 through 31700).
Known types are 0 empty, 1 DIO, 2 AI and 3 AO. Unknown types are retained.

This is the former metadata block's sixth word. The fallback shows the registered
type even if a card has lost communication. Live scans use the FPGA header instead
and show non-responding slots as empty. Layout comparison checks module types.
It does not verify physical inputs or outputs.
Older expected-layout metadata remains loadable but is not used for comparison.

Physical channels are displayed as 1..8 (digital) / 1..4 (analog).
DIO channel c maps to %IX/%QX[100+(s-1)*20].[c-1]; analog maps to
%IW/%QW[1000+(s-1)*100+c-1]. AI exposes input words; AO exposes feedback input
and output words. Channel numbers are not terminal-block pin numbers; physical
terminal labels require a separate verified connector map. PROFINET slot
numbers (2..8) and Modbus displayed references must not be confused with these.

## Project versus detected layout

The optional `ioLayout` field in devices/configuration.json stores all seven
expected slots (slot and type). Older projects with ident and registerCount
fields still load, as do projects without ioLayout. It is retained on load, normal Save and Save As.
**Use Layout** updates the device configuration and marks it unsaved. It does not save automatically or rewrite
PLC addresses. The detected snapshot remains transient.

The panel distinguishes match, missing/additional/different modules and
unverified data. Failed or partial reads retain the last snapshot. A snapshot
expires after 30 seconds. **Scan Hardware** updates it on demand. A live result
can verify an empty layout. The fallback shows the firmware's internal list for
reference and leaves **Use Layout** disabled.

Selecting a slot shows the project/detected channel maps and matching located
variables plus possible source/diagram address occurrences. This is preparation
for refactoring, not an exhaustive semantic reference graph: comments may be
included, aliases/computed addresses and pending global code are not resolved.
Automatic slot/channel remapping remains a separate feature with review, type
checks and undo; no regex-based rewriting is performed.

## Acceptance

1. Open an existing Eurosonic project; Configuration must show seven slots.
2. Enter the generator IP and select **Scan Hardware**. Compare installed modules
   against the physical unit / ESAPP. Slot 2 DIO channel 1 is %QX120.0.
3. Select a slot to inspect addresses and affected references.
4. Select **Use Layout**. Only the expected layout changes. Save, reopen and verify it.
5. Open a copy with a different expected layout: missing/additional/different
   modules must be shown. Do not hot-swap hardware as part of this software test.
6. Disconnect the network or use an unreachable IP: no green match based on
   cached data and no adoption. Existing expected configuration remains intact.

Automated tests cover fragmented Modbus frames, exceptions/disconnects,
transaction validation, empty/unsupported metadata, slot/word ordering,
channel addresses, comparison states, optional schema roundtrip and store
loading/adoption. The complete suite passed: 51 suites / 356 tests.
TypeScript, targeted ESLint and the production main/renderer builds passed.
An isolated Electron UI test with a disposable project and simulated inventory
verified missing/additional modules, channel addresses, cancellation/adoption,
and disabled adoption after a failed read. Project files remained byte-identical
through these unsaved operations. The resulting panel was visually inspected.
Actual generator acceptance remains manual; local tests use simulated hardware.

## Manual scan and activation

**Scan Hardware** compares two live readings at least 50 ms apart. If a powered
module is newly detected in an empty slot, the editor asks the M7 to activate it.
OpenPLC activates cards directly in SafeOp. Outside SafeOp, the editor shows the
live slot layout and asks for SafeOp before activation. Only **Use Layout** changes
the project configuration.

Activation is additive for cards powered after boot.
Known slot identities, process addresses, the expected project layout, unsaved
code, PLC mode and debugger sessions are retained. Firmware accepts DIO/AI/AO
payloads of 1/4/5 registers. Different cards in known slots or unsupported payloads
reject the whole addition. The M7 retains the registered identity for its
communication alarm. No compile, save, download, PLC
start/stop or automatic refactoring occurs.

New cards participate in the same FPGA/PLC IO synchronization as boot-detected
cards. Anybus/PROFINET mappings remain immutable until the next generator boot;
the result lists these PLC-only slots. The scan is not exposed to Codex/MCP.

Transport: independent Modbus TCP connection, unit 1, custom FC 0x47, protocol v1.
Command 2 reads the live headers. Activation uses command 3 with a random nonzero
request ID. Bounded polling waits for that ID, then the live headers are verified
again on the same connection. Old firmware receives only read requests.
If the connection fails after START, activation may have completed; the UI marks
old data stale. The next scan reads hardware before requesting activation again.
Earlier M7 builds that require a service session for command 3 are flagged for a
firmware update. General Modbus register permissions are independent of this scan.
Protocol details and firmware tests: companion M7 `docs/IO_RESCAN.md`.

### Earlier hardware acceptance with the activation dialog

1. Use a safe test setup with the ESDIO supply off at generator boot. Keep the
   existing PLC project; use a known blink output in that card's slot.
2. Open Read hardware… > Read inventory only: the slot must be empty.
3. Supply the ESDIO and wait for card startup. A read alone still shows the cached
   inventory. Choose Read hardware… > Scan and activate and confirm the target.
4. Verify the slot type and channel addresses. Check communication separately
   through generator diagnostics. The PLC blink must
   reach the real LED/output without another PLC download. Check other modules,
   all configured PLC task periods and debugger observation remain functional.
5. Repeat the scan: no new modules, no duplicated mapping or changed addresses.
6. Remove only the test card's supply: generator diagnostics must report
   communication loss; OpenPLC's type-only inventory retains the module type.
   Restore it: the existing module recovers without a new object/scan.
7. Confirm reading/cancelling does not change project files or unsaved code.

Automated rescan validation uses simulated devices. Subsequent physical
late-power recovery was verified on 2026-11-21 as summarized below; worst-case
production cycle timing remains a separate measurement.

Local validation for manual rescan: the existing 70 suites (584 tests) passed;
the two new suites (18 tests) passed after fixing their test setup. TypeScript
with skipLibCheck, targeted ESLint and production main/renderer builds passed.
The companion M7 native handler test and Debug build also passed. These automated checks did not flash firmware or activate real outputs.
Subsequent ST-Link device testing is recorded in the companion M7
`docs/IO_RESCAN.md`. The real cold-start/late-power test passed for AO slot 1
and AI slot 3 while DIO slot 2 remained active. ESAPP authentication worked
without an OLED; analog input/feedback data reached the process image, repeated
scans added nothing, and the operator confirmed unchanged DIO blinking. The
actual TypeScript rescan service also passed against the device. The PLC flash
region remained byte-identical. No nonzero analog output command or calibrated
analog measurement was performed.

## Inventory contract verification (2026-11-29)

The targeted checks passed 99 tests across seven suites. They covered the
single-word FC04 requests, fragmented and invalid responses, legacy project
layouts, explicit activation, the inventory panel and its editor context.

The OpenPLC inventory service read the generator over Modbus TCP port 502 and
reported the same slot types as the embedded WebApp:

| Physical slot | Module type |
| --- | --- |
| 1 | 3 / AO |
| 2 | 1 / DIO |
| 3 | 2 / AI |
| 4–7 | 0 / Empty |

The hardware check exercised the read-only inventory path.

### Extended regression of the single-register implementation

Rechecked commit `4063bfc25` with additional inventory and panel regression
tests (18 new cases). The full Jest run passed all 86 suites / 782 tests using
`node node_modules/jest/bin/jest.js --runInBand --no-coverage`.
TypeScript (`--noEmit --skipLibCheck --incremental false`), targeted ESLint,
test-file Prettier checks and `git diff --check` also passed. No production
code was changed for this verification.

The service tests validate transaction/protocol IDs, unit 1, FC04,
quantity 1 and every slot address. They also cover mixed DIO/AI/AO/empty/unknown
types, malformed lengths and payloads, an out-of-range or wrong-endian type,
a timeout without retry, and rejection of a six-word reply to a one-word request.
A failure at slot 4 must not expose a partial snapshot of slots 1–3.

Automated React UI tests additionally verify all seven rows, unchanged DIO
addresses, unknown types without invented channels, confirmation/cancellation
of adoption, ambiguous all-zero inventories, target-IP changes, failed refreshes,
30-second expiry with no polling, and late responses after a project switch.

Three consecutive calls of the actual TypeScript service against the generator
returned the same AO/DIO/AI/empty layout shown above. Outgoing requests were
recorded and checked before sending: each call issued exactly seven FC04 reads
with unit 1 at PDU addresses 1099, 1199, 1299, 1399, 1499, 1599 and 1699,
quantity 1. The observed durations were 23, 27 and 13 ms, respectively; these
are measurements of this setup, not a timing guarantee.

No activation, output write, firmware flash, PLC download or debugger command
was issued. Card communication status and physical outputs were not tested by
these reads; they are not contained in the single type register. The UI checks
were automated component tests, not an interactive desktop acceptance test.
