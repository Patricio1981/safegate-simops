/**
 * Serializes rapid saves of a value that is always sent whole (F-20: checklist ticks clicked
 * about a second apart lost the last tick while the previous save was in flight).
 *
 * - One request at a time, in click order.
 * - While a request is in flight, only the newest pushed value is kept; it is sent next.
 * - A response is applied only when no newer value is waiting, so an older server answer never
 *   overwrites newer ticks on screen.
 */
export interface LatestWinsSaver<T> {
  push(value: T): void;
  pending(): boolean;
  /**
   * Drops the queued value and ignores the answer of the request in flight (review R1: called
   * when the permit scope changes, the panel reloads or the permit is issued, so old ticks are
   * never re-sent or re-applied over the new state).
   */
  cancel(): void;
}

export interface LatestWinsSaverOptions {
  /**
   * Optional debounce (ms) before starting a request when idle, so rapid consecutive clicks
   * batch into one RPC instead of triggering intermediate UI re-renders (F-20).
   */
  debounceMs?: number;
}

export function createLatestWinsSaver<T, R>(
  send: (value: T) => Promise<R>,
  apply: (result: R) => void,
  onError?: (err: unknown) => void,
  options?: LatestWinsSaverOptions,
): LatestWinsSaver<T> {
  const debounceMs = Math.max(0, options?.debounceMs ?? 0);
  let inFlight = false;
  let queued: { value: T } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const run = (value: T): void => {
    inFlight = true;
    const myGeneration = generation;
    send(value)
      .then((result) => {
        if (!queued && timer === null && myGeneration === generation) apply(result);
      })
      .catch((err) => {
        if (onError && myGeneration === generation) onError(err);
      })
      .finally(() => {
        inFlight = false;
        if (queued) {
          const next = queued.value;
          queued = null;
          run(next);
        }
      });
  };

  return {
    push(value: T) {
      if (inFlight) {
        queued = { value };
        return;
      }
      if (debounceMs > 0) {
        clearTimer();
        queued = { value };
        timer = setTimeout(() => {
          timer = null;
          if (!queued) return;
          const next = queued.value;
          queued = null;
          run(next);
        }, debounceMs);
        return;
      }
      run(value);
    },
    pending() {
      return inFlight || queued !== null || timer !== null;
    },
    cancel() {
      clearTimer();
      queued = null;
      generation += 1;
    },
  };
}
