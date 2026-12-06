"""Exercise the real fixture builder under a long TestLab-style TEMP path."""
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
NM = Path('C:/sysgcc/arm-eabi/bin/arm-none-eabi-nm.exe')


class LongRetestPath(unittest.TestCase):
    def test_combined_fixture_in_long_retest_workspace(self):
        if os.name != 'nt' or not NM.exists():
            self.skipTest('Windows GEN2 ARM toolchain required')
        with tempfile.TemporaryDirectory(prefix='g2-path-') as name:
            base = Path(name).resolve()
            # The observed TestLab TEMP is 112 characters; include some headroom.
            padding = 128 - len(str(base)) - 1
            self.assertGreater(padding, 0, 'Host TEMP is too long for this regression setup')
            work = base / ('x' * padding)
            work.mkdir()
            self.assertEqual(len(str(work)), 128)
            result = subprocess.run([
                'powershell.exe', '-NoProfile', '-File',
                str(ROOT / 'resources/sources/eurosonic/runtime/tests/build_storage_fixture.ps1'),
                '-Fixture', str(ROOT / 'resources/sources/eurosonic/runtime/tests/iec_semantics_fixture.st'),
            ], cwd=ROOT, env={**os.environ, 'TEMP': str(work), 'TMP': str(work)},
                capture_output=True, text=True, timeout=150)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            match = re.search(r'Fixture retained: (.+)', result.stdout)
            self.assertIsNotNone(match, result.stdout)
            stage = Path(match[1].strip()).resolve()
            self.assertTrue(stage.is_relative_to(work))
            elf = stage / 'build/output/OpenPLC'
            self.assertTrue(elf.is_file())
            self.assertGreater((stage / 'build/output/OPEN_PLC.bin').stat().st_size, 0)
            undefined = subprocess.check_output([str(NM), '--undefined-only', str(elf)], text=True)
            self.assertFalse(undefined.strip(), undefined)
            self.assertIn('Sections:', result.stdout)


if __name__ == '__main__':
    unittest.main(verbosity=2)
