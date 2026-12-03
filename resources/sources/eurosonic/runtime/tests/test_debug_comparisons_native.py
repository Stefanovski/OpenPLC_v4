"""Compile actual debugger runtime and verify native scalar comparison oracles."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
REPO = ROOT.parents[2]
GCC = REPO / ".tooling/msys64/ucrt64/bin/gcc.exe"


class DebugComparisons(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not GCC.exists():
            raise RuntimeError("Required native GCC unavailable")
        target = os.environ.get("GEN2_DEBUG_COMPARISON_OUTPUT")
        cls.out = Path(target) if target else Path(tempfile.mkdtemp(prefix="plc-debug-comparisons-"))
        if target:
            cls.out.mkdir(parents=True, exist_ok=False)
        cls.env = {**os.environ, "PATH": str(GCC.parent) + os.pathsep + os.environ["PATH"]}
        cls.records = []
        cls.sources = [Path(__file__), ROOT / "runtime/tests/plc_debug_comparisons_test.c",
                       ROOT / "runtime/plc_debug_runtime.c", ROOT / "runtime/plc_debug_runtime.h"]
        cls.before = {str(p): hashlib.sha256(p.read_bytes()).hexdigest() for p in cls.sources}
        cls.executables = {}
        for optimization in ("O0", "O2"):
            exe = cls.out / ("debug-comparisons-" + optimization + ".exe")
            command = [str(GCC), "-std=c11", "-" + optimization, "-Wall", "-Wextra", "-Werror",
                       "-DPLC_DEBUG_HOST_TEST", "-DPLC_DEBUG_HOST_VARIABLE_ADAPTER",
                       str(ROOT / "runtime/plc_debug_runtime.c"), str(cls.sources[1]), "-o", str(exe)]
            result = cls.run_command(command)
            if result.returncode:
                raise RuntimeError(result.stdout + result.stderr)
            cls.executables[optimization] = exe

    @classmethod
    def run_command(cls, command):
        result = subprocess.run(command, env=cls.env, capture_output=True, text=True,
                                encoding="utf8", errors="replace", timeout=60)
        cls.records.append({"command": command, "exitCode": result.returncode,
                            "stdout": result.stdout, "stderr": result.stderr})
        return result

    @classmethod
    def tearDownClass(cls):
        changed = [p for p, sha in cls.before.items() if hashlib.sha256(Path(p).read_bytes()).hexdigest() != sha]
        (cls.out / "manifest.json").write_text(json.dumps({
            "sources": cls.before, "sourceChanges": changed, "commands": cls.records,
            "binarySha256": {name: hashlib.sha256(exe.read_bytes()).hexdigest()
                             for name, exe in cls.executables.items()},
            "hardwareAccess": False, "oracle": "Independent native typed C operators; real breakpoint halt callback.",
        }, indent=2), encoding="utf8")
        if changed:
            raise AssertionError(changed)

    def check_mode(self, mode):
        for optimization, exe in self.executables.items():
            with self.subTest(optimization=optimization):
                result = self.run_command([str(exe), mode])
                (self.out / (mode + "-" + optimization + ".log")).write_text(
                    result.stdout + result.stderr, encoding="utf8")
                print(optimization + " " + result.stdout, end="")
                self.assertIn("RESULT mode=" + mode, result.stdout)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_integer_conditions(self):
        """PLC-HOST-39: signedness and precision for all supported integer types."""
        self.check_mode("integer")

    def test_floating_conditions(self):
        """PLC-HOST-40: all pairs including NaN, infinities, signed zero and tiny values."""
        self.check_mode("floating")

    def test_invalid_comparisons_do_not_halt(self):
        """Unsupported types and failed/incomplete reads remain distinct from NaN."""
        self.check_mode("guards")


if __name__ == "__main__":
    unittest.main()
