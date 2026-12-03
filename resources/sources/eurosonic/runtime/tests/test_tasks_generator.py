import importlib.util
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('generate_tasks', ROOT / 'generate_tasks.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def project(count=3):
    tasks = '\n'.join(f'TASK task{i}(INTERVAL := T#{10 * (i + 1)}ms, PRIORITY := {i});' for i in range(count))
    programs = '\n'.join(f'PROGRAM instance{i} WITH task{i} : MAIN;' for i in range(count))
    return f'CONFIGURATION Config0\nRESOURCE Res0 ON PLC\n{tasks}\n{programs}\nEND_RESOURCE\nEND_CONFIGURATION'


class TaskGeneratorTests(unittest.TestCase):
    def test_single_task_legacy(self):
        self.assertEqual(module.parse_tasks(project(1)), [])

    def test_two_and_three(self):
        for count in (2, 3):
            self.assertEqual(module.parse_tasks(project(count)), [(f'TASK{i}', 10 * (i + 1), i) for i in range(count)])

    def test_limit_and_invalid_assignments(self):
        for st in (project(4), project().replace('WITH task1', 'WITH unknown'),
                   project().replace('instance1', 'instance0'), project().replace(' WITH task1', ''),
                   project().replace('Res0', 'Other'), project().replace('PRIORITY := 1', 'PRIORITY := 32'),
                   project().replace('INTERVAL := T#20ms', 'SINGLE := enabled')):
            with self.subTest(st=st), self.assertRaises(ValueError):
                module.parse_tasks(st)

    def test_intervals(self):
        for duration, expected in [('T#10ms', 10), ('TIME#0.05s', 50), ('T#1s_10ms', 1010), ('T#1000us', 1), ('T#24h', 86400000)]:
            self.assertEqual(module.interval_ms(duration), expected)
        for invalid in ('T#0ms', 'T#500us', 'T#-10ms', 'T#25h', 'intervalVariable'):
            with self.assertRaises(ValueError):
                module.interval_ms(invalid)

    def test_comments_and_strings_do_not_create_tasks(self):
        self.assertEqual(module.parse_tasks("(* outer (* TASK fake(); *) inner *)\n" + project(1) + "\n// TASK fake();\n'TASK fake();'"), [])

    def test_split_preserves_bodies_and_is_idempotent(self):
        source = '''void RES0_run__(unsigned long tick) {
  TASK0 = !(tick % 1);
  TASK1 = !(tick % 5);
  if (TASK1) { SLOW_body__(&INSTANCE1); }
  if (TASK0) { FAST_body__(&INSTANCE0); }
  if (TASK0) { OTHER_body__(&INSTANCE2); }
}
'''
        tasks = [('TASK0', 10, 0), ('TASK1', 50, 1)]
        generated = module.generate(source, tasks)
        self.assertEqual(module.generate(generated, tasks), generated)
        body = generated.split('switch (index)')[1]
        self.assertIn('case 0: { FAST_body__(&INSTANCE0);  OTHER_body__(&INSTANCE2);', body)
        self.assertIn('case 1: { SLOW_body__(&INSTANCE1);', body)
        self.assertIn('task_times[index]', generated)

    def test_unknown_scheduler_is_rejected_not_silently_dropped(self):
        tasks = [('TASK0', 10, 0), ('TASK1', 50, 1)]
        for body in ('TASK0 = !(tick % 1); unexpected();',
                     'TASK0 = !(tick % 1); TASK1 = !(tick % 5); unassigned_body__();'):
            with self.assertRaises(ValueError):
                module.generate('void RES0_run__(unsigned long tick) {' + body + '}', tasks)

    def test_exact_interval_boundaries_without_float_rounding(self):
        for duration, expected in [('TIME#1ns_999999ns', 1), ('T#0.001s', 1),
                                   ('T#23h_59m_59s_999ms', 86399999),
                                   ('TIME#1d', 86400000), ('t#1MS', 1)]:
            with self.subTest(duration=duration):
                self.assertEqual(module.interval_ms(duration), expected)
        for duration in ('T#999999ns', 'T#1ms_1ns', 'T#24h_1ms',
                         'T#1e3ms', 'T#1ms trailing', 'T#NaNs'):
            with self.subTest(duration=duration), self.assertRaises(ValueError):
                module.interval_ms(duration)

    def test_duplicate_task_names_are_case_insensitive(self):
        with self.assertRaisesRegex(ValueError, 'Duplicate PLC task name'):
            module.parse_tasks(project(2).replace('task1', 'TASK0'))

    def test_task_name_length_and_priority_boundaries(self):
        for length in (1, 31):
            st = project(2).replace('task0', 'a' * length).replace('PRIORITY := 1', 'PRIORITY := 31')
            self.assertEqual(module.parse_tasks(st)[1][2], 31)
        with self.assertRaises(ValueError):
            module.parse_tasks(project(2).replace('task0', 'a' * 32))

    def test_escaped_literals_and_c_pragmas_cannot_add_tasks(self):
        irrelevant = '''
        'quoted $\' TASK ghost(INTERVAL := T#10ms, PRIORITY := 0);'
        { const char *s = "} TASK ghost();"; if (1) { /* nested C */ } }
        (* outer " // (* nested TASK phantom(); *) outer *)
        '''
        self.assertEqual(module.parse_tasks(irrelevant + project(2)),
                         [('TASK0', 10, 0), ('TASK1', 20, 1)])
        for unfinished in ('(* nested (* comment *)', '{ nested { block }'):
            with self.assertRaises(ValueError):
                module.parse_tasks(unfinished + project(2))

    def test_unknown_or_truncated_scheduler_keeps_source_unchanged(self):
        tasks = [('TASK0', 10, 0), ('TASK1', 20, 1)]
        for source in ('void OTHER_run__(unsigned long tick) {}',
                       'void RES0_run__(unsigned long tick) {',
                       'void RES0_run__(unsigned long tick) { TASK0 = !(tick % 1); }',
                       'void RES0_run__(unsigned long tick) { TASK0 = !(tick % 1); TASK1 = !(tick % 2); if (UNKNOWN) {} }'):
            with self.subTest(source=source), self.assertRaises(ValueError):
                module.generate(source, tasks)

    def test_build_directory_can_return_from_multi_to_single_task(self):
        with tempfile.TemporaryDirectory(prefix='plc-task-transition-') as folder:
            root = Path(folder)
            (root / 'src/lib').mkdir(parents=True)
            resource = 'void RES0_run__(unsigned long tick) { TASK0 = !(tick % 1); TASK1 = !(tick % 2); if (TASK0) { run0(); } if (TASK1) { run1(); } }'
            library = 'before\n' + module.TIME_DECL + '\nafter\n'
            glue = 'TIME __CURRENT_TIME;\n'
            (root / 'src/program.st').write_text(project(2))
            (root / 'src/Res0.c').write_text(resource)
            (root / 'src/lib/iec_std_lib.h').write_text(library)
            (root / 'src/glueVars.c').write_text(glue)
            module.update_tasks(root)
            first = (root / 'src/Res0.c').read_text()
            module.update_tasks(root)
            self.assertEqual((root / 'src/Res0.c').read_text(), first)
            self.assertIn('TIME plc_legacy_time;', (root / 'src/glueVars.c').read_text())
            (root / 'src/program.st').write_text(project(1))
            module.update_tasks(root)
            self.assertEqual((root / 'src/Res0.c').read_text(), resource)
            self.assertEqual((root / 'src/lib/iec_std_lib.h').read_text(), library)
            self.assertEqual((root / 'src/glueVars.c').read_text(), glue)

    def test_unknown_time_layout_is_rejected_before_any_file_is_written(self):
        with tempfile.TemporaryDirectory(prefix='plc-task-layout-') as folder:
            root = Path(folder)
            (root / 'src/lib').mkdir(parents=True)
            originals = {'src/program.st': project(2),
                         'src/Res0.c': 'void RES0_run__(unsigned long tick) { TASK0 = !(tick % 1); TASK1 = !(tick % 2); }',
                         'src/lib/iec_std_lib.h': 'extern TIME DIFFERENT;',
                         'src/glueVars.c': 'TIME __CURRENT_TIME;'}
            for path, content in originals.items():
                (root / path).write_text(content)
            with self.assertRaisesRegex(ValueError, 'time storage'):
                module.update_tasks(root)
            for path, content in originals.items():
                self.assertEqual((root / path).read_text(), content)


if __name__ == '__main__':
    unittest.main()
