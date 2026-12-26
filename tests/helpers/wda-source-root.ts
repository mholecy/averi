export function wdaSourceRoot<T extends { type?: unknown }>(raw: T & { value?: unknown }): T | undefined {
  const root = (typeof raw.type === 'string' ? raw : raw.value) as T | null | undefined;
  return typeof root?.type === 'string' ? root : undefined;
}
