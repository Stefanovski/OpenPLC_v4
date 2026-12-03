"""Build and execute the existing C debugger contracts without device access."""
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
REPO = ROOT.parents[2]
GCC = REPO / '.tooling/msys64/ucrt64/bin/gcc.exe'


def main():
    if not GCC.exists():
        raise SystemExit('BLOCKED: local host GCC is unavailable')
    env = dict(os.environ, PATH=str(GCC.parent) + os.pathsep + os.environ['PATH'])
    with tempfile.TemporaryDirectory(prefix='plc-debug-contract-') as folder:
        for name, extra in [('plc_debug_runtime_test', []),
                            ('plc_debug_runtime_yellow_test', ['-DPLC_DEBUG_HOST_VARIABLE_ADAPTER'])]:
            target = Path(folder) / (name + '.exe')
            subprocess.run([str(GCC), '-std=c11', '-O2', '-Wall', '-Wextra',
                            '-DPLC_DEBUG_HOST_TEST', *extra,
                            str(ROOT / 'runtime/plc_debug_runtime.c'),
                            str(ROOT / 'runtime/tests' / (name + '.c')), '-o', str(target)],
                           env=env, check=True, timeout=60)
            subprocess.run([str(target)], env=env, check=True, timeout=15)


if __name__ == '__main__':
    main()
