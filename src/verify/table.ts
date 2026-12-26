export interface Column {
  title: string;
  width: number;
  align?: 'left' | 'right';
}

const cell = (text: string, column: Column): string =>
  column.align === 'left' ? text.padEnd(column.width) : text.padStart(column.width);

export function headerWithRule(columns: Column[], trailing = ''): [header: string, rule: string] {
  const header = columns.map((c) => cell(c.title, c)).join(' ') + trailing;
  return [header, '-'.repeat(header.length)];
}

/** Short `cells` end the row there, without blanks before the marker. */
export function row(columns: Column[], cells: string[], trailing = ''): string {
  return cells.map((text, i) => cell(text, columns[i])).join(' ') + trailing;
}
