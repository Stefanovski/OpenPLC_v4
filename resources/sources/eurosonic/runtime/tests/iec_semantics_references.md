# IEC compiler/runtime reference sequences

These tests compile `iec_semantics_fixture.st` with the repository's actual
MatIEC executable and execute its generated C with the unchanged IEC library.
The host driver supplies an explicit scan clock and independent expected tables.
No device or physical IO is involved. Standard edge/counter FBs have internal
RETAIN members: **do not deploy this combined fixture to a controller**.

The expected ordinary semantics are cross-checked against the primary vendor
documentation below (accessed 2026-12-01), rather than inferred only from the
implementation under test. Vendor input names and types can differ: MatIEC's
counter PV/CV are INT, while CODESYS documents WORD. We test the shared range
0..3, and use MatIEC's R/LD names. Local MatIEC `timer.txt`, `counter.txt`,
`edge_detection.txt`, and `bistable.txt` identify their IEC draft provenance.

- [TON](https://content.helpme-codesys.com/en/libs/Standard/3.5.17.0/Timer/TON.html),
  [TOF](https://content.helpme-codesys.com/en/libs/Standard/3.5.17.0/Timer/TOF.html),
  [TP](https://content.helpme-codesys.com/en/libs/Standard/3.5.17.0/Timer/TP.html):
  three concurrent 100ms timers, exact deadline and 1ns before/after, crossing a
  seconds boundary, reset before deadline, input pulse/retrigger during TP,
  subsequent restart, and independent program instances. Synthetic time proves
  logical timing, not hardware scheduling accuracy. Zero/negative PT, changing
  PT while active, clock discontinuities and long-duration rollover remain open.
- [CTU](https://content.helpme-codesys.com/en/libs/Standard/3.5.17.0/Counter/CTU.html),
  [CTD](https://content.helpme-codesys.com/en/libs/Standard/3.5.17.0/Counter/CTD.html),
  [CTUD](https://content.helpme-codesys.com/en/libs/Standard/3.5.17.0/Counter/CTUD.html):
  24 scans check edge counting, held inputs, saturation at 0/PV, reset/load and
  simultaneous transitions. Simultaneous CU/CD no-change and reset-over-load
  precedence are explicit IEC-draft design expectations also stated in the local
  library specification, not independently certified compliance conclusions.
- [R_TRIG](https://content.helpme-codesys.com/en/libs/Standard/3.5.17.0/Trigger/R_TRIG.html),
  [F_TRIG](https://content.helpme-codesys.com/en/libs/Standard/3.5.17.0/Trigger/F_TRIG.html),
  [SR](https://content.helpme-codesys.com/en/libs/Standard/3.5.17.0/Bistable-Function-Blocks/SR.html),
  [RS](https://content.helpme-codesys.com/en/libs/Standard/3.5.17.0/Bistable-Function-Blocks/RS.html):
  nine scans check one-scan edges, held state, simultaneous S/R dominance and
  independent instances. F_TRIG's cold-start-at-low special case is excluded.
- Arrays/structures: five positive/negative data sets, ARRAY[-2..2] OF STRUCT,
  dynamic in-range indexing, loop/reduction and value-copy independence. Expected
  sums are ordinary arithmetic, independent of emitted C. Out-of-bounds behavior,
  multi-dimensional arrays, nested arrays and editor type creation are not proven.
- [String functions](https://content.helpme-codesys.com/en/libs/Standard/Current/String-Functions/fld-String-Functions.html),
  [INSERT](https://content.helpme-codesys.com/en/libs/Standard/Current/String-Functions/INSERT.html),
  [DELETE](https://content.helpme-codesys.com/en/libs/Standard/Current/String-Functions/DELETE.html):
  LEN/LEFT/RIGHT/MID/CONCAT/INSERT/DELETE/REPLACE/FIND, normal ASCII, empty, short,
  full default capacity. MatIEC's configured STR_MAX_LEN is 126, not the vendor's
  255; truncation at this implementation capacity is an explicit robustness
  expectation. UTF-8 character semantics, WSTRING and STRING[n] remain open.
- [REAL conversion](https://content.helpme-codesys.com/en/CODESYS%20Development%20System/_cds_operator_real_to.html):
  nine rows use representable integer extrema, unsigned high bit, sign extension,
  BOOL conversions, WORD bit preservation and unambiguous fractional rounding
  (+/-1.25, +/-1.75). No claims about out-of-range/NaN/infinity or halfway ties.

Existing `inout-native.test.ts` already executes FBD and LD VAR_IN_OUT for DINT
and BOOL, and is not recounted here. Existing timer/clock tests cover a basic TON
deadline only. SFC remains an open implementation path: the graphical editor is
a placeholder in `src/renderer/components/_features/[workspace]/editor/graphical/SFC/index.tsx`.
This observation is not converted into a fabricated passing SFC test.

The separate ARM build exercises the same combined ST fixture through MatIEC,
the actual GEN2 C runtime, task/storage generation and Cortex-M7 link layout.
Successful link is compile portability evidence, not execution on ARM.
