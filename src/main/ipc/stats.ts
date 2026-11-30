/** Running IPC message counts (read by the dev-only performance harness, src/main/perf.ts). */
export const ipcStats = {
  /** renderer -> main invoke calls handled */
  invokes: 0,
  /** main -> renderer events sent */
  events: 0,
  /** MessagePort stream messages received from / sent to renderers (src/main/ipc/streams.ts) */
  streamIn: 0,
  streamOut: 0
}
