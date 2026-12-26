import { CallCancelledError, waitSignal } from './cancellation.js';

/** Inside a unit it runs to its end, cancelled or not (docs/adr/0052). */
export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve, reject) => {
    const signal = waitSignal();
    if (signal?.aborted === true) return reject(new CallCancelledError());
    const cancelled = (): void => {
      clearTimeout(timer);
      reject(new CallCancelledError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancelled);
      resolve();
    }, ms);
    signal?.addEventListener('abort', cancelled, { once: true });
  });
