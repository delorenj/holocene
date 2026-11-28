// Live steward task moves (queued, running, succeeded, failed) from /api/modules/candybar/tasks/stream, which relays
// Candybar's bloodbank.cron.steward_task.* facts out of Holocene's shared event collection. A move makes the page
// re-read the list at once rather than waiting for its 15 s poll. EventSource reconnects on its own and resumes
// from the last frame id, so a dropped stream misses nothing.

export type TaskMove = { taskId: string; candybarId: string; action?: string; status: "queued" | "running" | "succeeded" | "failed"; at?: string };
type Source = { addEventListener(type: string, l: (e: { data: string }) => void): void; close(): void };

/** Calls `onMoves` once per burst (moves within `settleMs` of each other share one call). Returns the cleanup. */
export function watchTaskMoves(
  onMoves: (moves: TaskMove[]) => void,
  open: (url: string) => Source = (url) => new EventSource(url) as unknown as Source,
  settleMs = 250
): () => void {
  const source = open("/api/modules/candybar/tasks/stream");
  let pending: TaskMove[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  source.addEventListener("task", (e) => {
    let move: TaskMove;
    try { move = JSON.parse(e.data) as TaskMove; } catch { return; }
    if (!move || typeof move.taskId !== "string" || typeof move.candybarId !== "string") return;
    pending.push(move);
    timer ??= setTimeout(() => {
      const moves = pending;
      pending = [];
      timer = undefined;
      onMoves(moves);
    }, settleMs);
  });
  return () => {
    if (timer) clearTimeout(timer);
    source.close();
  };
}
