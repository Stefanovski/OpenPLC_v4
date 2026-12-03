# Reopening projects with embedded and external POUs

## Source precedence

Legacy projects can store POUs in `project.json`. Current projects store them
under `pous/`. If migration was interrupted, both representations can exist.
An external POU already loaded from disk takes precedence over the embedded
copy, including nested folders, changed language/extension, case differences
in the POU name and legacy external JSON files. The existing preference for
text files over parallel JSON files remains unchanged.

Previously, reopening such a project loaded the external file and then replaced
its in-memory value with the embedded POU. The file itself was unchanged, so
the following reopen could display a different program. Migration now adds
only missing POUs instead of replacing already loaded values.

## Failure handling

- Missing POU files are created exclusively; a file appearing between discovery
  and creation is read rather than overwritten.
- A failed POU creation/write returns an error and retains the embedded POUs in
  `project.json`. A partially written file created by that operation is removed
  on the handled write failure. Files completed earlier remain available for retry.
- An existing external POU that cannot be loaded does not silently fall back to
  stale embedded code. The existing draft-preserving parser fallback is retained.
- Once every POU is available externally, metadata without embedded POUs is
  staged in a temporary sibling file and published by rename. Handled metadata
  failures leave the original `project.json` intact. Opening can still succeed
  with the external POUs, including read-only metadata; cleanup is retried later.

No compiler, PLC-address, task-assignment or firmware format change is involved.

## Validation (2026-12-03)

99 tests passed across project reopening, Save, Save As, data-type files and
the renderer Save As workflow. Migration cases cover all combinations of
program/function/function-block and ST, IL, C++, Python, LD and FBD; repeated
reopens; partial migration; incomplete declarations; GVL/RETAIN/IO/task data;
existing-file races; and injected creation, write and metadata-publication
failures. Existing external files are compared byte-for-byte. Tests use owned
temporary projects; user projects and hardware are not modified.
