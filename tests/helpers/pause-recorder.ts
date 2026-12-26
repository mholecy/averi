/** Not a re-export of lab-device.ts: inside the mock, that import would resolve to the mock itself. */
export const pauses: number[] = [];

export const pause = async (ms: number): Promise<void> => {
  pauses.push(ms);
};

export const resetPauses = (): void => {
  pauses.length = 0;
};
