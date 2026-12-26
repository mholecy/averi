export interface Contributed<T> {
  value: T;
  notes?: string[];
}

export type Contribution<T> = Contributed<T> | { note: string };
