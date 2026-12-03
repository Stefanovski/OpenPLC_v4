# GEN2 regression tests

Run commands from the OpenPLC repository root. Tests use disposable projects;
they do not open customer projects or download PLC programs. Build output and
evidence belong in temporary directories, not in Git.

## Verified local run (2026-12-03)

Windows x64, Node 22.21.1; base commit
`eb50f9e28d8177b3f99913be14acc0ae29e654a7` on `development`, with the uncommitted
Modbus framing, program-ID, reopen-migration and NaN corrections and test cleanup:

| Check                                                  | Result                                                          |
| ------------------------------------------------------ | --------------------------------------------------------------- |
| Complete Jest run                                      | 94 suites / 974 tests passed; 3 opt-in suites / 4 tests skipped |
| Separate opt-in fixture preparation                    | All 3 preparation tests passed; live device test skipped        |
| Python runtime discovery, with explicit M7 source path | All 44 tests passed, no skips                                   |
| Existing C debugger contracts                          | GREEN and YELLOW executables passed                             |
| Editor production build                                | Main and renderer passed                                        |
| Development DLL build                                  | Passed                                                          |
| Changed TypeScript lint and formatting                 | Passed                                                          |
| Isolated Electron startup, restart and close           | Passed; no bootstrap/unhandled errors                           |
| Git whitespace check                                   | Passed                                                          |

The native suite includes 12,072 debugger comparison/guard checks at `-O0` and
`-O2`, actual ARM stack/link guards, IEC semantics, task generation, clock/file
contracts and RETAIN descriptors. The optional M7 storage test passed 40 empty
layout lifecycles and 800 captures without FRAM access; the previous retained
value was restored and the simulated 8,192-byte FRAM content preserved.
M7 sources were only read and compiled into the host test. No generator access,
PLC download, firmware change, installer packaging, commit or push was performed.
This is local Windows evidence, not a new macOS/Linux CI run. The build still
prints the existing Node `util._extend` deprecation notice.

## Default checks

```powershell
npx jest --runInBand --no-coverage
npm run build
npm run build:dll
py -m unittest discover -s resources/sources/eurosonic/runtime/tests -p 'test_*.py' -v
py resources/sources/eurosonic/runtime/tests/run_debug_contract.py
```

The TypeScript unit tests run on the supported CI operating systems. Full GEN2
compiler and native integration tests additionally require the bundled Windows
MatIEC/xml2st executables, the production ARM/CMake toolchain and local MinGW
GCC under `.tooling/msys64/ucrt64/bin`. Tests which require unavailable optional
toolchains are skipped; the explicit debugger comparison and ARM guard runners
fail with an explanation if their required compiler is missing. A skip is not
hardware or compiler acceptance. ARM guards accept `GEN2_ARM_GCC`; fixture
disassembly accepts `GEN2_ARM_OBJDUMP`. Defaults match the production toolchain
under `C:/sysgcc`, not a developer's user profile.

`test_empty_retain_switch.py` is an optional cross-repository host test. Set
`GEN2_M7_REPO` to an existing M7 source checkout to enable it. It compiles the
unchanged M7 storage sources with the checked-in `storage_host_stubs`, simulated
FRAM and fixed host memory mappings. It requires Windows x64/MinGW and checks
that the M7 source hashes remain unchanged. The sequential mutex adapter does
not establish real-time or concurrent RTOS behavior.

## Isolated Electron smoke/workflow runner

After `npm run build`, run:

```powershell
node e2e/gen2-offline-workflow.cjs commands.json
```

Example command list:

```json
[{ "op": "snapshot" }, { "op": "restart" }, { "op": "snapshot" }, { "op": "close" }]
```

The runner creates a new temporary directory by default. `GEN2_E2E_ROOT` can
select a different **not-yet-existing** directory with an existing parent.
Existing directories are refused. Trace, logs, project files and the isolated
Electron profile remain there for inspection. `gen2-offline-bootstrap.cjs` is
part of this repository; no external bootstrap is required. Native dialogs are
restricted to that session's `projects` folder, windows stay hidden, external
application launches and external Node TCP/UDP and Electron session requests
are blocked. Packaged resources are copied into the session. Arduino core/library
and serial-port discovery return empty test inventories, so the user's installed
packages and connected serial devices are not consulted. Unhandled application
errors fail the runner. Real GEN2 compilation is covered by the separate native
and compiler integration tests. Trusted replay commands may evaluate JavaScript; this is a test
harness, not a sandbox for untrusted command files.

## Explicit fixture preparation and device acceptance

Ordinary Jest runs skip the three opt-in fixture/device suites. To prepare a
fixture, create an empty test root, set `GEN2_TEST_ROOT` to its absolute path,
and select one fresh child directory using:

- `GEN2_SCHEDULING_PREPARE_DIR` for normal two-task counters.
- `GEN2_OVERRUN_PREPARE_DIR` for the bounded overrun fixture.
- `GEN2_DEBUG_PROOF_MODE=prepare` and `GEN2_DEBUG_PROOF_PROJECT` for the debugger fixture.

Run the corresponding `gen2-*.spec.ts` suite with Jest. These preparation modes
compile and validate only; uploads are explicitly disabled. Existing project
directories and paths outside the test root (including junction escapes) are
refused. Fixture preparation does not authorize installing or running it on a PLC.

Live debugger acceptance requires a separately authorized target, a prepared
fixture, `GEN2_DEBUG_PROOF_MODE=fixture` (or `mismatch`), an explicit
`GEN2_DEBUG_PROOF_HOST`, the expected 24-digit hexadecimal
`GEN2_DEBUG_PROOF_UID`, and a fresh `GEN2_DEBUG_PROOF_EVIDENCE` path inside the
test root. Identity is verified before debugger operations. There is no default
device address or identity. Fixture mode sets a breakpoint, steps and resumes
the matching running fixture; mismatch mode checks refusal of a different
program. Neither mode downloads programs. Do not enable live modes as part of
the routine offline regression run.
