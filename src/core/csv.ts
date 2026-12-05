/**
 * CSV export helpers (permit register and audit log).
 *
 * Every cell is quoted. Cells that a spreadsheet could read as a formula (starting with
 * =, +, -, @, tab or carriage return) are prefixed with an apostrophe (OWASP CSV injection
 * guidance), so a permit title such as "=HYPERLINK(...)" is shown as text, not executed.
 */

const FORMULA_TRIGGER = /^[=+\-@\t\r]/;

export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text: string;
  if (Array.isArray(value)) {
    text = value.map((v) => String(v)).join('; ');
  } else if (typeof value === 'boolean') {
    text = value ? 'yes' : 'no';
  } else {
    text = String(value);
  }
  text = text.replace(/\r\n|\r|\n/g, ' ');
  if (FORMULA_TRIGGER.test(text)) {
    text = `'${text}`;
  }
  return text;
}

function quote(cell: string): string {
  return `"${cell.replace(/"/g, '""')}"`;
}

/** Builds an RFC 4180 CSV (CRLF line ends) with a UTF-8 byte order mark for spreadsheet apps. */
export function buildCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map((h) => quote(sanitizeCsvCell(h))).join(',')];
  for (const row of rows) {
    lines.push(headers.map((_, i) => quote(sanitizeCsvCell(row[i]))).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/** File-name safe timestamp, e.g. 2026-12-05T1830Z. */
export function csvFileStamp(date: Date): string {
  return date.toISOString().slice(0, 16).replace(':', '') + 'Z';
}
