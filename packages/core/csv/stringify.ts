const NEEDS_QUOTES = /[",\r\n]/;
/**
 * Where a spreadsheet can start a cell: at the start, and after a `;`, a tab or a line break, which some of them split at also inside a
 * cell of this file. Quotes before the sign do not stop it, and its full-width form counts too. A space does: the cell is a text then.
 */
const FORMULA_STARTS = /(?<=^|[;\t\r\n])(?="*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20])|^(?=[\t\r])/g;

/**
 * Records as RFC 4180 text with CRLF line ends. With `guardFormulas`, a text that a spreadsheet would run as a formula (it starts with
 * `=`, `+`, `-` or `@`) gets a leading apostrophe, so text typed by someone else cannot execute when the file is opened. A number stays
 * a number. Leave it off for files a machine reads back.
 */
export function stringifyCsvRecords(records: (string | number)[][], { guardFormulas = false }: { guardFormulas?: boolean } = {}): string {
  const cell = (value: string | number) => {
    const safe = guardFormulas && typeof value === 'string' ? value.replace(FORMULA_STARTS, "'") : String(value);
    return NEEDS_QUOTES.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return records.map((record) => `${record.map(cell).join(',')}\r\n`).join('');
}
