"""Exercise production build limits with real Cortex-M7 compiler/linker objects.

No device access. Set GEN2_ARM_GUARD_OUTPUT to a fresh directory to retain
commands, objects, unmodified compiler reports and a JSON evidence manifest.
The synthetic linker objects intentionally are not runnable PLC images.
"""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


EUROSONIC = Path(__file__).resolve().parents[2]
GCC = Path(os.environ.get("GEN2_ARM_GCC", "C:/sysgcc/arm-eabi/bin/arm-none-eabi-gcc.exe"))


class ArmBuildGuards(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        configured = os.environ.get("GEN2_ARM_GUARD_OUTPUT")
        cls.root = Path(configured) if configured else Path(tempfile.mkdtemp(prefix="plc-arm-guards-"))
        if configured:
            cls.root.mkdir(parents=True, exist_ok=False)
        if not GCC.is_file():
            raise RuntimeError(f"Required ARM compiler missing: {GCC}")
        cls.records = []
        cls.sources = {
            str(p): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in [Path(__file__), EUROSONIC / "check_cpp_objects.py", EUROSONIC / "openplc.lds"]
        }
        cls.invoke([GCC, "--version"], cls.root)

    @classmethod
    def tearDownClass(cls):
        artifact_hashes = {
            str(p.relative_to(cls.root)): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in cls.root.rglob("*") if p.is_file()
        }
        changed = [p for p, sha in cls.sources.items() if hashlib.sha256(Path(p).read_bytes()).hexdigest() != sha]
        (cls.root / "manifest.json").write_text(json.dumps({
            "sources": cls.sources, "sourceChanges": changed, "commands": cls.records,
            "artifactHashes": artifact_hashes,
            "limits": ["Individual function frame only, not a call-chain or dynamic-stack bound.",
                       "Synthetic linker objects, not a runnable PLC or live RAM measurement.",
                       "No hardware, upload or persistent project changes."],
        }, indent=2), encoding="utf8")
        if changed:
            raise AssertionError(f"Production/test sources changed during run: {changed}")

    @classmethod
    def invoke(cls, command, cwd):
        result = subprocess.run([str(x) for x in command], cwd=cwd, capture_output=True,
                                text=True, encoding="utf8", errors="replace", timeout=60)
        item = {"command": [str(x) for x in command], "cwd": str(cwd),
                "exitCode": result.returncode, "stdout": result.stdout, "stderr": result.stderr}
        cls.records.append(item)
        (cls.root / f"command-{len(cls.records):03d}.json").write_text(json.dumps(item, indent=2), encoding="utf8")
        return result

    def compile(self, label, content, extension="c", stack=False):
        folder = self.root / label
        folder.mkdir()
        source = folder / f"probe.{extension}"
        source.write_text(content, encoding="utf8")
        obj = folder / "probe.o"
        result = self.invoke([GCC, "-mcpu=cortex-m7", "-mthumb", "-O0", "-g",
                              *(["-fstack-usage"] if stack else []),
                              "-c", source, "-o", obj], folder)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(obj.is_file())
        return folder, obj

    def test_stack_frames(self):
        """PLC-HOST-34: actual compiler frames around the fixed 14336-byte guard."""
        # GCC's current ARM -O0 prologue adds 8 bytes to these aligned buffers.
        # Assert the measured values so a changed compiler cannot silently turn
        # this into a non-boundary test. The .su reports are never rewritten.
        for buffer_size, expected_frame in [(14320, 14328), (14328, 14336), (14336, 14344)]:
            with self.subTest(frame=expected_frame):
                folder, _ = self.compile(f"stack-{expected_frame}", f"""
int stack_probe(void) {{
  volatile unsigned char data[{buffer_size}];
  data[0] = 3; data[{buffer_size - 1}] = 7;
  return data[0] + data[{buffer_size - 1}];
}}
""", stack=True)
                reports = list(folder.glob("*.su"))
                self.assertEqual(len(reports), 1)
                fields = reports[0].read_text(encoding="utf8").strip().rsplit("\t", 2)
                self.assertIn("stack_probe", fields[0])
                self.assertEqual(int(fields[1]), expected_frame)
                self.assertEqual(fields[2], "static")
                result = self.invoke([sys.executable, EUROSONIC / "check_cpp_objects.py", folder, "--stack"], folder)
                if expected_frame <= 14336:
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertIn(f"uses {expected_frame} bytes", result.stdout)
                else:
                    self.assertEqual(result.returncode, 1)
                    self.assertIn("stack_probe", result.stderr)
                    self.assertIn(f"require {expected_frame} bytes", result.stderr)
                    self.assertIn("PLC limit 14336", result.stderr)
        empty = self.root / "missing-stack-report"
        empty.mkdir()
        result = self.invoke([sys.executable, EUROSONIC / "check_cpp_objects.py", empty, "--stack"], empty)
        self.assertEqual(result.returncode, 1)
        self.assertIn("No compiler stack usage data was generated", result.stderr)

    def link_probe(self, label, section, size, expected_error=None):
        # KEEP in the production ABI sections is tested directly. For .rodata
        # and .bss, explicit -u prevents --gc-sections from discarding the probe.
        kind = '"aw",%nobits' if section == ".bss" else '"a",%progbits'
        folder, obj = self.compile(label, f"""
.syntax unified
.section {section},{kind}
.global audit_payload
.type audit_payload, %object
audit_payload:
.space {size}
.size audit_payload, .-audit_payload
""", extension="S")
        result = self.invoke([GCC, "-mcpu=cortex-m7", "-mthumb", "-nostdlib",
                              "-Wl,--gc-sections", "-Wl,-u,audit_payload", "-T", EUROSONIC / "openplc.lds",
                              obj, "-Wl,-Map=" + str(folder / "probe.map"), "-o", folder / "probe.elf"], folder)
        if expected_error is None:
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue((folder / "probe.elf").is_file())
        else:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(expected_error, result.stderr)
            self.assertNotIn("undefined reference", result.stderr)

    def test_link_regions(self):
        """PLC-HOST-35: actual linker memory and fixed ABI reservations."""
        self.link_probe("flash-legal", ".rodata", 64 * 1024)
        self.link_probe("flash-overflow", ".rodata", 256 * 1024 + 1, "region `FLASH' overflowed")
        self.link_probe("ram-at-limit", ".bss", 128 * 1024)
        self.link_probe("ram-over-limit", ".bss", 128 * 1024 + 1, "region `RAM_D1' overflowed")
        for section, label in [(".task_interface_section", "task"), (".clock_interface_section", "clock")]:
            self.link_probe(f"{label}-at-limit", section, 256)
            self.link_probe(f"{label}-over-limit", section, 257, f"PLC {label} ABI exceeds reserved space")


if __name__ == "__main__":
    unittest.main()
