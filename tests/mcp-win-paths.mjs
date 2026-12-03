/** Границы хранилища по правилам путей Windows (path.win32): диски, регистр, «..», обратная косая черта. */
import { win32 } from 'node:path';
import { inside, normPath } from '../mcp/vault-node.mjs';
const root = 'D:\\Prog\\OntoLens_Files';
const cases = [
  ['OntoLensF_TIMSO\\261116-TimsoOnt-KZ-v0.2.1\\Источник\\a.docx', true],
  ['OntoLensF_TIMSO/261116-TimsoOnt-KZ-v0.2.1/../Источник/30051a5f-TKN_RK_TIMSO.docx', true],
  ['d:\\prog\\ontolens_files\\OntoLensF_TIMSO\\x.txt', true],
  ['..\\secret.txt', false],
  ['OntoLensF_TIMSO\\..\\..\\Windows\\win.ini', false],
  ['E:\\data\\x.docx', false],
  ['C:\\Users\\x\\.ssh\\id_rsa', false],
  ['\\\\server\\share\\x.docx', false],
  ['D:\\Prog\\OntoLens_Files_other\\x.docx', false],
];
let bad = 0;
for (const [p, want] of cases) {
  let got;
  try { inside(root, p, win32); got = true; } catch (e) { got = false; }
  if (got !== want) { bad++; console.error('FAIL', p, 'ожидалось', want, 'получено', got); }
}
const n = normPath('..\\Источник\\\\a.docx');
if (n !== '../Источник/a.docx') { bad++; console.error('FAIL normPath', n); }
console.log(JSON.stringify({ passed: cases.length + 1 - bad, failed: bad }));
process.exit(bad ? 1 : 0);
