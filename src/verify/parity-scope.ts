export const comparedScope = (compared: number, anchorCount: number): string =>
  compared === anchorCount ? `on all ${compared} anchor(s)` : `on ${compared} anchor(s) (${anchorCount - compared} not compared)`;

export const nothingCompared = (anchorCount: number): string => `NOTHING COMPARED on any of ${anchorCount} anchor(s).`;
