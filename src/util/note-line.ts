export const withNoteLine = (text: string, note: string | undefined): string =>
  note === undefined || text.includes(`⚠ ${note}`) ? text : `${text}\n⚠ ${note}`;
