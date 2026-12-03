"""Compile and execute RETAIN descriptors made by the production generator."""
import importlib.util
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
REPO = ROOT.parents[2]
GCC = REPO / '.tooling/msys64/ucrt64/bin/gcc.exe'
spec = importlib.util.spec_from_file_location('generate_storage_native', ROOT / 'generate_storage.py')
generator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(generator)


def catalogue(entries):
    return ('static const struct { void *ptr; int type; } debug_vars[] = {\n' +
            ''.join(f'    {{&({name}), {kind}}},\n' for name, kind in entries) +
            '};\n#define VAR_COUNT ' + str(len(entries)) + '\n')


class RetainLayoutTests(unittest.TestCase):
    def test_aggregate_signature_changes_when_type_or_leaf_order_changes(self):
        entries = [('STATE.ARRAY.value.table[0]', 'INT_ENUM'),
                   ('STATE.ARRAY.value.table[1]', 'INT_ENUM')]
        signatures = []
        for variant in (entries, entries[::-1],
                        [(entries[0][0], 'UINT_ENUM'), entries[1]]):
            generated = generator.generate(catalogue(variant))
            signatures.append(re.search(r'pVariable->type = "([^"]+)"', generated)[1])
        self.assertEqual(len(set(signatures)), 3)
        self.assertTrue(all(value.startswith('aggregate:') for value in signatures))

    def test_output_pointer_uses_pointee_size_not_pointer_size(self):
        generated = generator.generate(catalogue([('STATE.OUTPUT', 'DINT_O_ENUM')]))
        self.assertIn('sizeof(*(STATE.OUTPUT).value)', generated)
        self.assertIn('pVariable->data = (void*)((STATE.OUTPUT).value)', generated)

    def test_unknown_entries_and_injected_expression_fail_closed(self):
        for source in (catalogue([('STATE.A + 1', 'INT_ENUM')]),
                       catalogue([('STATE.A', 'INT_ENUM')]).replace('VAR_COUNT 1', 'VAR_COUNT 2'),
                       catalogue([('STATE.A', 'INT_ENUM')]).replace('INT_ENUM', 'unsupported')):
            with self.subTest(source=source), self.assertRaises(ValueError):
                generator.generate(source)

    def test_repeated_generation_never_duplicates_descriptor_function(self):
        first = generator.generate(catalogue([('STATE.A', 'INT_ENUM')]))
        second = generator.generate(first)
        self.assertEqual(second, first)
        self.assertEqual(second.count('int32_t plc_storage_variable('), 1)

    @unittest.skipUnless(GCC.exists(), 'Requires local host GCC')
    def test_generated_scalar_pointer_array_and_string_descriptors_execute(self):
        declarations = r'''
#include <assert.h>
#include <stdint.h>
#include <string.h>
#include "plc_storage.h"
#define __IEC_RETAIN_FLAG 4
enum { INT_ENUM, INT_P_ENUM, STRING_ENUM };
struct Scalar { int16_t value; uint8_t flags; };
struct Pointer { int16_t *value; uint8_t flags; };
struct Array { struct { int16_t table[3]; } value; uint8_t flags; };
struct String { struct { uint8_t len; char body[12]; } value; uint8_t flags; };
static int16_t input = -123;
static struct {
    struct Scalar RETAINED, VOLATILE;
    struct Pointer INPUT;
    struct Array VALUES;
    struct String LABEL;
} STATE = { {17, 4}, {99, 0}, {&input, 4}, {{{1,2,3}},4}, {{3,"abc"},4} };
'''
        entries = [('STATE.RETAINED', 'INT_ENUM'), ('STATE.VOLATILE', 'INT_ENUM'),
                   ('STATE.INPUT', 'INT_P_ENUM'),
                   *[(f'STATE.VALUES.value.table[{i}]', 'INT_ENUM') for i in range(3)],
                   ('STATE.LABEL', 'STRING_ENUM')]
        source = generator.generate(declarations + catalogue(entries))
        source += r'''
int main(void) {
    plc_retain_variable_t var;
    assert(plc_storage_variable(0, NULL) < 0);
    assert(plc_storage_variable(0, &var) == 1);
    assert(!strcmp(var.name, "STATE.RETAINED"));
    assert(var.data == &STATE.RETAINED.value && var.size == sizeof(int16_t));
    *(int16_t *)var.data = 1234;
    assert(STATE.RETAINED.value == 1234);
    assert(plc_storage_variable(1, &var) == 1 && var.size == 0);
    assert(STATE.VOLATILE.value == 99);
    assert(plc_storage_variable(2, &var) == 1);
    assert(var.data == &input && var.size == sizeof(input));
    *(int16_t *)var.data = 321;
    assert(input == 321);
    assert(plc_storage_variable(3, &var) == 1);
    assert(var.data == &STATE.VALUES.value && var.size == 3 * sizeof(int16_t));
    assert(!strncmp(var.type, "aggregate:", 10));
    const int16_t restored[] = {4,5,6};
    memcpy(var.data, restored, var.size);
    assert(STATE.VALUES.value.table[0] == 4 && STATE.VALUES.value.table[2] == 6);
    assert(plc_storage_variable(4, &var) == 1);
    assert(var.data == &STATE.LABEL.value && var.size == sizeof(STATE.LABEL.value));
    assert(plc_storage_variable(5, &var) == 0);
    assert(plc_storage_variable(UINT32_MAX, &var) == 0);
    STATE.RETAINED.flags = 0;
    assert(plc_storage_variable(0, &var) == 1 && var.size == 0);
    return 0;
}
'''
        with tempfile.TemporaryDirectory(prefix='plc-retain-descriptor-') as folder:
            root = Path(folder)
            code, binary = root / 'contract.c', root / 'contract.exe'
            code.write_text(source)
            env = dict(os.environ, PATH=str(GCC.parent) + os.pathsep + os.environ['PATH'])
            compile_result = subprocess.run([str(GCC), '-std=c11', '-O2', '-Wall', '-Wextra',
                                             '-Werror', '-Wno-unused-const-variable',
                                             '-I' + str(ROOT / 'runtime'), str(code), '-o', str(binary)],
                                            capture_output=True, text=True, env=env, timeout=60)
            self.assertEqual(compile_result.returncode, 0, compile_result.stdout + compile_result.stderr)
            executed = subprocess.run([str(binary)], capture_output=True, text=True, env=env, timeout=10)
            self.assertEqual(executed.returncode, 0, executed.stdout + executed.stderr)


if __name__ == '__main__':
    unittest.main()
