/** ADS-02 .. ADS-04: every provider call ends within this (the job's lease is far longer). */
export const ADS_PROVIDER_TIMEOUT_MS = 10_000;

/** Runs `work` with an abort signal; past `ms` the signal aborts and the answer is null. A throw is a rejection. */
export function withAbortTimeout<T>(work: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, ms);
  });
  const running = Promise.resolve()
    .then(() => work(controller.signal))
    .catch((error: unknown) => {
      if (controller.signal.aborted) return null;
      throw error;
    });
  return Promise.race([running, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
