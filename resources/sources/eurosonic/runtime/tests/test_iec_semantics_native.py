"""Compile real IEC ST once, then execute six independent native reference cases.

No device connection; generated code is run only in a temporary host process.
"""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[4]
GCC = REPO / '.tooling/msys64/ucrt64/bin/gcc.exe'
IEC = REPO / 'resources/bin/win32/x64/iec2c.exe'


@unittest.skipUnless(GCC.exists() and IEC.exists(), 'Requires MatIEC and native GCC')
class IecSemanticsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix='gen2-iec-semantics-')
        cls.addClassCleanup(cls.temp.cleanup)
        cls.root = Path(cls.temp.name)
        cls.env = dict(os.environ, PATH=str(GCC.parent) + os.pathsep + os.environ['PATH'])
        shutil.copytree(REPO / 'resources/sources/MatIEC/lib', cls.root / 'lib')
        shutil.copy(HERE / 'iec_semantics_fixture.st', cls.root / 'program.st')
        shutil.copy(HERE / 'iec_semantics_native.c', cls.root / 'driver.c')
        (cls.root / 'c_blocks.h').write_text('/* No platform extensions in this fixture. */\n')
        cls.run_command(IEC, '-f', '-p', '-i', '-l', '-Ilib', 'program.st')
        cls.run_command(GCC, '-std=gnu11', '-DARDUINO', '-O2', '-ffunction-sections',
                        '-fdata-sections', '-Wl,--gc-sections', '-Ilib', '-I.',
                        'driver.c', '-o', 'semantic-test.exe')

    @classmethod
    def run_command(cls, *args):
        result = subprocess.run([str(x) for x in args], cwd=cls.root, env=cls.env,
                                capture_output=True, text=True, timeout=90)
        print('$', ' '.join(map(str, args)), flush=True)
        print(result.stdout, end='', flush=True)
        if result.stderr:
            print(result.stderr, end='', flush=True)
        if result.returncode:
            raise AssertionError(f'Command failed with exit {result.returncode}')

    def test_20_timers_exact_deadline_reset_and_retrigger(self):
        self.run_command(self.root / 'semantic-test.exe', 1)

    def test_21_counters_edges_limits_and_priority(self):
        self.run_command(self.root / 'semantic-test.exe', 2)

    def test_22_edges_and_latch_dominance(self):
        self.run_command(self.root / 'semantic-test.exe', 3)

    def test_23_negative_index_array_struct_and_copy(self):
        self.run_command(self.root / 'semantic-test.exe', 4)

    def test_24_strings_empty_short_full_and_operations(self):
        self.run_command(self.root / 'semantic-test.exe', 5)

    def test_25_conversions_boundaries_and_rounding(self):
        self.run_command(self.root / 'semantic-test.exe', 6)


if __name__ == '__main__':
    unittest.main(verbosity=2)
