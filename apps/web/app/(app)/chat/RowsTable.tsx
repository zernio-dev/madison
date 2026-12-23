export type Row = Record<string, unknown>;

export const isPrimitive = (value: unknown) => value === null || ['string', 'number', 'boolean'].includes(typeof value);
const MAX_COLUMNS = 8;
const MAX_ROWS = 50;

function columnsOf(rows: Row[]): string[] {
  const keys = [...new Set(rows.flatMap(Object.keys))];
  return keys.filter((key) => rows.every((row) => row[key] === undefined || isPrimitive(row[key]))).slice(0, MAX_COLUMNS);
}

export const cellText = (value: unknown) => (value === null || value === undefined ? '' : String(value));

export function RowsTable({ rows, label = 'Output' }: { rows: Row[]; label?: string }) {
  const columns = columnsOf(rows);
  const hidden = rows.length - MAX_ROWS;
  return (
    <div className="overflow-x-auto">
      <table aria-label={label} className="w-full text-left text-xs">
        <thead className="text-muted-foreground">
          <tr>
            {columns.map((column) => (
              <th key={column} className="whitespace-nowrap border-b border-border px-2 py-1 font-medium first:pl-0">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, MAX_ROWS).map((row, index) => (
            <tr key={index} className="border-b border-border/60 last:border-0">
              {columns.map((column) => (
                <td key={column} className="max-w-[16rem] truncate px-2 py-1 first:pl-0" title={cellText(row[column])}>
                  {cellText(row[column])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {hidden > 0 ? <p className="pt-1 text-[11px] text-muted-foreground">+{hidden} more rows</p> : null}
    </div>
  );
}
