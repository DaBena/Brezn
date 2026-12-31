/**
 * SimplePool reports EOSE after every relay EOSEs *or* closes.
 * When every relay closed, `onclose` follows in the same turn and must win.
 */
export function runOnEoseUnlessClosed(isClosed: () => boolean, onEose: () => void): void {
  queueMicrotask(() => {
    if (!isClosed()) onEose()
  })
}
