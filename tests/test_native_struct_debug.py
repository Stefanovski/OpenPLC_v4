"""Execute real generated debug and RETAIN descriptors with native STRUCT fields.

No device connection. Use bundled generators, disposable output and host GCC.
"""
import importlib.util
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
GCC = ROOT / '.tooling/msys64/ucrt64/bin/gcc.exe'
RUNTIME = ROOT / 'resources/sources/eurosonic'


class NativeStructDebug(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not GCC.exists():
            raise unittest.SkipTest('Native GCC is required')
        cls.temp = tempfile.TemporaryDirectory(prefix='native-struct-debug-')
        cls.addClassCleanup(cls.temp.cleanup)
        cls.work = Path(cls.temp.name) / 'src'
        cls.work.mkdir()
        defines = Path(cls.temp.name) / 'examples/Baremetal/defines.h'
        defines.parent.mkdir(parents=True)
        defines.write_text('/* No platform blocks enabled for host testing. */\n')
        cls.env = dict(os.environ, PATH=str(GCC.parent) + os.pathsep + os.environ['PATH'])
        shutil.copytree(ROOT / 'resources/sources/MatIEC/lib', cls.work / 'lib')
        shutil.copy2(Path(__file__).with_name('native_struct_debug.st'), cls.work / 'program.st')
        (cls.work / 'c_blocks.h').write_text('/* No platform blocks. */\n')
        cls.run_command(ROOT / 'resources/bin/win32/x64/iec2c.exe', '-f', '-p', '-i', '-l', '-Ilib', 'program.st')
        cls.run_command(ROOT / 'resources/bin/win32/x64/xml2st.exe', '--generate-debug',
                        cls.work / 'program.st', cls.work / 'VARIABLES.csv')
        spec = importlib.util.spec_from_file_location('storage', RUNTIME / 'generate_storage.py')
        storage = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(storage)
        source = storage.generate((cls.work / 'debug.c').read_text())
        (cls.work / 'debug.c').write_text(source)
        entries = re.findall(r'\{&\(([^\n]+?)\), \w+_ENUM\}', source)
        names = {
            'ROOT_VALUE': 'RES0__INSTANCE0.ROOT.value.INNER.VALUE',
            'ROW_VALUE': 'RES0__INSTANCE0.ROWS.value.table[1].INNER.VALUE',
            'SCALAR': 'RES0__INSTANCE0.SCALAR',
        }
        defines = '\n'.join(f'#define IDX_{name} {entries.index(path)}' for name, path in names.items())
        driver = defines + '\n' + Path(__file__).with_name('native_struct_debug_driver.c').read_text()
        (cls.work / 'driver.c').write_text(driver)
        for optimization in ['0', '2']:
            cls.run_command(GCC, '-std=gnu11', '-DARDUINO', '-O' + optimization, '-ffunction-sections', '-fdata-sections',
                            '-Wl,--gc-sections', '-Ilib', '-I.', '-I' + str(RUNTIME / 'runtime'),
                            'driver.c', '-o', 'check-' + optimization + '.exe')

    @classmethod
    def run_command(cls, *argv):
        result = subprocess.run([str(x) for x in argv], cwd=cls.work, env=cls.env,
                                capture_output=True, text=True, timeout=90)
        if result.returncode:
            raise AssertionError(' '.join(map(str, argv)) + '\n' + result.stdout + result.stderr)

    def check(self, mode):
        for optimization in ['0', '2']:
            with self.subTest(optimization=optimization):
                self.run_command(self.work / ('check-' + optimization + '.exe'), mode)

    def test_native_field_read_and_write_preserve_neighbors(self):
        self.check('read-write')

    def test_raw_force_rejected_without_flag_or_neighbor_corruption(self):
        self.check('force')

    def test_retain_descriptors_cover_whole_native_values(self):
        self.check('retain')


if __name__ == '__main__':
    unittest.main(verbosity=2)
