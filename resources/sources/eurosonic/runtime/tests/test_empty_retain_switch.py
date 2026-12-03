"""Run unchanged M7 storage lifecycle against host-mapped ABI and simulated FRAM."""
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[5]
M7 = Path(os.environ['GEN2_M7_REPO']) if os.environ.get('GEN2_M7_REPO') else None
BIN = ROOT / '.tooling/msys64/ucrt64/bin'


class EmptyRetainSwitchTest(unittest.TestCase):
    @unittest.skipUnless(os.name == 'nt' and (BIN/'g++.exe').exists() and M7 is not None and (M7/'src/CPlcStorage.cpp').is_file(), 'Windows/M7/MinGW required')
    def test_actual_m7_storage_preserves_original_checkpoint_with_empty_layout(self):
        sources = [M7/'src/CPlcStorage.cpp', M7/'src/CPlcRetain.cpp', M7/'src/CPlcStorage.h', M7/'src/CPlcRetain.h']
        before = {str(p): hashlib.sha256(p.read_bytes()).hexdigest() for p in sources}
        flags = ['-DWIN32','-DLFS_NO_DEBUG','-DLFS_NO_WARN','-DLFS_NO_ERROR',
                 '-I'+str(Path(__file__).with_name('storage_host_stubs')),
                 '-I'+str(M7/'src'), '-I'+str(M7/'src/mbedTLS/include')]
        env = dict(os.environ, PATH=str(BIN)+';'+os.environ['PATH'])
        with tempfile.TemporaryDirectory(prefix='gen2-empty-retain-') as tmp:
            def run(args):
                result = subprocess.run([str(x) for x in args], cwd=tmp, env=env, text=True, capture_output=True, timeout=60)
                self.assertEqual(result.returncode, 0, result.stdout+'\n'+result.stderr)
                return result.stdout
            run([BIN/'gcc.exe', *flags, '-c', M7/'src/littlefs/lfs.c', M7/'src/mbedTLS/library/mbedtls_md5.c', M7/'src/mbedTLS/library/mbedtls_platform_util.c'])
            run([BIN/'g++.exe', *flags, '-std=c++14', Path(__file__).with_name('empty_retain_switch.cpp'),
                 M7/'src/CPlcStorage.cpp', M7/'src/CPlcRetain.cpp', 'lfs.o','mbedtls_md5.o','mbedtls_platform_util.o','-o','proof.exe'])
            output=run([Path(tmp)/'proof.exe'])
            self.assertIn('zero FRAM access', output)
            print(output.strip())
        self.assertEqual(before, {str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in sources})
        print('M7 source SHA256:', before)


if __name__ == '__main__':
    unittest.main(verbosity=2)
