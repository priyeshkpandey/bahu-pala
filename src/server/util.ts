/** Runs after the current handler returns; failures are swallowed (used for metrics/audit). */
export function after(fn: () => void | Promise<void>): void {
  setImmediate(() => {
    try {
      void Promise.resolve(fn()).catch(() => {});
    } catch {
      // never throw
    }
  });
}
