export const countOf = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

export const charactersText = (n: number): string => countOf(n, 'character');
