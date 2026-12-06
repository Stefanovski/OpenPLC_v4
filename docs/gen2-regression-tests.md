# GEN2 regression tests

Run commands from the OpenPLC repository root. Tests use disposable projects;
they do not open customer projects or download PLC programs. Build output and
evidence belong in temporary directories, not in Git.

## Compound-array build regression (2026-12-06)

`tests/compound-arrays.integration.spec.ts` exercises the real editor datatype
parser, `PlcBuildService`, XML/ST/C generation and ARM link, without uploading.
It also runs the direct ST fixture build. Both paths cover a one-element array
of structures and negative array bounds; scalar arrays and single structures
are editor controls. Direct ST additionally checks two sibling arrays, two
fields per record, a retained standalone structure copy and the shape and paths
of every exported CSV variable.

```powershell
npx jest --runInBand --ci --no-coverage --runTestsByPath tests/compound-arrays.integration.spec.ts src/main/modules/compiler/eurosonic-build.integration.spec.ts
```

On Windows x64, all six new integration checks and the three existing editor
build checks passed (nine total, no skips). The previous compiler failed the
two selected reproductions before its replacement. The source correction is
in the separate Eurosonic MatIEC fork, based on `84ad0120e7feaa99bd24ad154b5c1f11c100e80d`:

- `stage3/remove_forward_dependencies.{cc,hh}` orders datatypes together with
  their POU dependencies; it no longer places an FB array before its element type.
- `stage4/generate_c/generate_var_list.cc` emits a complete STRUCT descriptor
  before descending into an array element's fields and restores the enclosing
  variable state before the next sibling.
- `tests/test_compound_arrays.py` adds seven compiler regressions, including
  nested records, multidimensional negative bounds, sibling arrays, datatype
  aliases and compilation without pre-parsing. All seven passed with native C
  syntax checking. Existing GREEN and YELLOW debugger checks also passed.

The bundled `resources/bin/win32/x64/iec2c.exe` was rebuilt with the existing
static UCRT64 configuration. The build source copy was compared with the fork
sources (ignoring CRLF/LF differences). Other platform binaries were not rebuilt.
M7/M4 sources and TestLab run results were not changed.

Source revisions for the bundled Windows x64 generators after these corrections:

- MatIEC: `Stefanovski/matiec`, branch `codex/matiec-debugger-gelb`, commit
  `4e0a84633369e693f807f908c876860bce1498b8`.
- xml2st: `Stefanovski/xml2st`, branch `codex/eurosonic-graphical-source-map`, commit
  `67ef5c4d0582f25429c8e6f2e1e717e3ccf2da6e`.
- Bundled `iec2c.exe` SHA-256:
  `2a1ba4b889339f1a6202e3d1a84fce33a1df9c0f89b1a822579bbf46b63acaa5`.
- Bundled `xml2st.exe` SHA-256:
  `39afd5100d4a2a1cc81c25ddb7dfff36d416fd07feaba03227d5b973d2ebff32`.

## Native STRUCT debug/storage regression (2026-12-06)

Native structure fields contain plain IEC values, not individual IEC wrappers.
MatIEC now exports their C paths through the enclosing `.value`, marks leaves
as `VAR_RAW`, and preserves logical IEC names separately. The xml2st debugger
reads/writes those fields directly. RETAIN descriptors can therefore group the
whole structure/array using its enclosing wrapper. MatIEC also initializes the
RETAIN flag for local compound variables; previously retained structures and
arrays could be omitted from storage despite their declaration.

Individual native-field forcing has no backing flag and is explicitly
unsupported by the typed adapter. Legacy force requests are safely ignored;
adjacent fields must never be treated as flags. Ordinary wrapped scalar forcing
continues to work. This does not add native-field force semantics to firmware.

```powershell
python tests/test_native_struct_debug.py
npx jest --runInBand --ci --no-coverage --runTestsByPath tests/native-struct-adapter.spec.ts tests/compound-arrays.integration.spec.ts src/main/modules/compiler/iec-debug.spec.ts src/main/modules/compiler/eurosonic-build.integration.spec.ts
```

The three Python checks execute real generated C at both `-O0` and `-O2`:
field addresses/read/write with neighbor guards, safe rejection of raw-field
forcing, and whole-value RETAIN descriptors/save/restore in host memory.
The typed-adapter test generates, compiles and executes the real adapter too.
All 21 Jest checks in the four suites passed with no skips. Existing storage
checks (7), native IEC semantics (6), MatIEC compound checks (7), xml2st checks
(3), and MatIEC GREEN/YELLOW debugger checks also passed.

Producer changes are in the separate MatIEC fork and xml2st Eurosonic fork
(base `67183884fbe611292ed434a1254766649769ba67`); consumer adaptation is in
`src/main/modules/compiler/iec-debug.ts`. Both bundled Windows x64 generators
were rebuilt. Other platforms and physical FRAM persistence were not tested.

At this intermediate stage, `iec_semantics_fixture.st` compiled all ARM objects,
including debug/storage, and passed the stack guard (largest function: 1168
bytes), but linking still failed at `undefined reference to fmod` in
`iec_std_lib.h:413`. The following fix resolves that remaining build failure.

## GEN2 math-library link regression (2026-12-06)

`REAL_TO_INT` calls MatIEC's `__real_round`, which needs `fmod`. The shared GEN2
`CMakeLists.txt` now links the target with `m` using `target_link_libraries`,
placing the static library after the PLC objects. The compiler selects its
Cortex-M7-compatible `thumb/v7e-m/nofp/libm.a`; no IEC rounding implementation or
M7/M4 firmware source was changed.

```powershell
npx jest --runInBand --ci --no-coverage --runTestsByPath tests/math-link.integration.spec.ts tests/compound-arrays.integration.spec.ts src/main/modules/compiler/eurosonic-build.integration.spec.ts
```

The new regression builds a minimal `REAL_TO_INT` project through the editor
build service and builds both `real_to_int_fixture.st` and the complete
`iec_semantics_fixture.st` through the direct ST pipeline, each with statement
debugging disabled and enabled. It inspects actual ARM ELF/BIN outputs, requires
a defined `fmod` symbol from libm, and rejects unresolved ELF symbols. The
editor path also validates the PLC binary and verifies input preservation and
absence of uploads. Missing toolchains cause skips, which are not acceptance.

Before the fix, the minimal direct build and the new editor regression both
failed at `fmod`. After the fix, the full combined fixture produces ELF/BIN and
passes the stack guard. All 14 checks in the three listed suites passed without
skips, including the five new math-link variants and existing compound-array,
pure IEC, C++ and invalid-source controls. This proves generation, compilation and linking; it is
not an on-device execution or firmware release. Historical TestLab run results
remain unchanged; updated catalog definitions retain their existing IDs.

## Retest journal path regression (2026-12-06)

A subsequent TestLab retest used the corrected generators and libm dependency,
but failed earlier in CMake's C++ compiler probe. The long per-attempt journal
path plus the fixture directory made nested TryCompile object names exceed the
Windows path limits of the ARM tools. The fixture builder now uses a short
`g2-` directory with a random 12-hex suffix. Directory creation remains exclusive;
existing attempts and their artifacts are never reused or overwritten.

`python tests/test_arm_fixture_long_path.py` builds the complete combined fixture
under a 128-character TEMP root, longer than the observed 112-character retest
TEMP root. It failed before the path correction and passed afterwards, checking
ELF/BIN, sections and the absence of unresolved symbols. This is an offline
regression, not an update to an already completed TestLab attempt. The adapter
continues to retain and hash the generated files inside its existing journal.

## Editor workspace path regression (2026-12-06)

The editor build service adds more directories than the direct ST fixture.
It now falls back to `%LOCALAPPDATA%/Temp/OpenPLC/build` when its requested
Windows workspace root exceeds 96 characters, reserving room for generated
sources and CMake compiler probes. It does not derive this fallback from TEMP,
because TestLab deliberately sets TEMP to the long per-attempt journal.
Each build still gets an exclusive `mkdtemp` directory. Only that directory is
removed afterwards; the requested parent and existing user files remain intact.
An unavailable or excessively long fallback produces a configuration error.

```powershell
npx jest --runInBand --ci --no-coverage --runTestsByPath tests/editor-build-long-path.integration.spec.ts src/main/modules/compiler/eurosonic-build.integration.spec.ts
```

The regression supplies a 150-character requested root and exercises real
IEC/GVL and C++/GVL ARM builds plus an intentionally invalid ST program. It
checks binary validation, source-error excerpts, unmodified inputs and a
sentinel file, cleanup of both workspaces, released build lock and no upload.
The existing suite covers the normal workspace with the same three scenarios.
The long-path IEC reproduction failed at CMake before the correction.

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
