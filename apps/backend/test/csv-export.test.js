import { csvCell, toCsv } from '../src/modules/reports/reports.service.js';

test('cells that a spreadsheet would run as formulas are neutralised; numbers stay numbers', () => {
  expect(csvCell('=HYPERLINK("http://x","y")')).toBe('"\'=HYPERLINK(""http://x"",""y"")"');
  expect(csvCell('+1 555')).toBe("'+1 555");
  expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
  expect(csvCell('-12.50')).toBe('-12.50');
  expect(csvCell('a,b')).toBe('"a,b"');
  expect(csvCell(null)).toBe('');
});

test('a file starts with the watermark line, then the header', () => {
  const out = toCsv(['A', 'B'], [[1, 'x']], 'Exported by Asha');
  expect(out.startsWith('\uFEFFExported by Asha\r\nA,B\r\n1,x\r\n')).toBe(true);
});
