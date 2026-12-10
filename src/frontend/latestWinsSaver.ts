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
}

export function createLatestWinsSaver<T, R>(
  send: (value: T) => Promise<R>,
  apply: (result: R) => void,
  onError?: (err: unknown) => void,
): LatestWinsSaver<T> {
  let inFlight = false;
  let queued: { value: T } | null = null;

  const run = (value: T): void => {
    inFlight = true;
    send(value)
      .then((result) => {
        if (!queued) apply(result);
      })
      .catch((err) => {
        if (onError) onError(err);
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
      run(value);
    },
    pending() {
      return inFlight || queued !== null;
    },
  };
}
