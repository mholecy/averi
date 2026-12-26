import { CallCancelledError, waitSignal } from './cancellation.js';

/** Rejects as soon as the call it runs in is cancelled. */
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
