export type Unchecked = 'color' | 'rendered text' | 'ink height' | 'geometry' | 'baseline match';

/** The reason may be another component's sentence: its one full stop is dropped, an ellipsis kept. */
export const failClosed = (reason: string, unchecked: Unchecked): string =>
  `${reason.replace(/(?<!\.)\.$/, '')}; failing closed, ${unchecked} unchecked`;
