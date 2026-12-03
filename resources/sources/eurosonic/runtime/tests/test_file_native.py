"""Run the actual PLC-side async file API, without a device or host filesystem."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
REPO = ROOT.parents[2]
GCC = REPO / '.tooling/msys64/ucrt64/bin/gcc.exe'


@unittest.skipUnless(GCC.exists(), 'Requires local host GCC')
class FileContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory(prefix='plc-file-contract-')
        cls.addClassCleanup(cls.directory.cleanup)
        cls.binary = Path(cls.directory.name) / 'file-contract.exe'
        cls.env = dict(os.environ, PATH=str(GCC.parent) + os.pathsep + os.environ['PATH'])
        result = subprocess.run([
            str(GCC), '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror',
            '-I' + str(ROOT / 'runtime'),
            str(ROOT / 'runtime/plc_storage.c'),
            str(ROOT / 'runtime/tests/plc_file_contract_test.c'), '-o', str(cls.binary),
        ], env=cls.env, capture_output=True, text=True, timeout=60)
        if result.returncode:
            raise RuntimeError(result.stdout + result.stderr)

    def run_contract(self, case):
        result = subprocess.run([str(self.binary), case], env=self.env,
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('PASS plc_file_contract: ' + case, result.stdout)

    def test_incompatible_or_incomplete_host_fails_closed(self):
        self.run_contract('binding')

    def test_open_modes_keep_one_ticket_across_twenty_scans(self):
        self.run_contract('open_modes')

    def test_invalid_arguments_never_reach_the_host(self):
        self.run_contract('input_guards')

    def test_path_boundaries_and_path_operations(self):
        self.run_contract('paths')

    def test_full_block_write_copies_caller_buffer(self):
        self.run_contract('owned_write')

    def test_every_read_length_zero_through_256_preserves_canaries(self):
        self.run_contract('read_bounds')

    def test_invalid_completion_never_exposes_untrusted_read_data(self):
        self.run_contract('malformed_read')

    def test_changing_operation_cannot_consume_another_ticket(self):
        self.run_contract('operation_mismatch')

    def test_busy_capacity_and_stale_errors_keep_consistent_context(self):
        self.run_contract('errors')


if __name__ == '__main__':
    unittest.main()
