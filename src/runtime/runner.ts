import RunnerWorker from './runner.worker?worker'
import type { Entry, Hooks, MainToWorker, WorkerToMain } from './protocol'

export const TIMEOUT_MS = 3000
const PING_INTERVAL_MS = 500
/** Clear stale output if user code produces nothing for this long after it starts. */
const RESET_DELAY_MS = 150

export type RunStatus =
  | { kind: 'running' }
  /** The module body finished (timers may still produce output). */
  | { kind: 'done'; durationMs: number }
  | { kind: 'timeout' }
  /** An error that has no source line. */
  | { kind: 'fatal'; message: string }

export interface RunnerEvents {
  /** The new run is about to show output: clear the previous run's results. */
  onReset(): void
  /** `dropped`: [line, total dropped on that line so far]. */
  onEntries(entries: Entry[], dropped: [number, number][]): void
  onStatus(status: RunStatus): void
  onTruncated(): void
}

/** Runs each program in a fresh Web Worker; starting a run stops the previous one. */
export class Runner {
  private worker: Worker | undefined
  private cleanup: (() => void) | undefined
  private readonly events: RunnerEvents

  constructor(events: RunnerEvents) {
    this.events = events
  }

  run(code: string, hooks: Hooks) {
    this.stop()
    const events = this.events
    const worker = new RunnerWorker()
    this.worker = worker

    let didReset = false
    const reset = () => {
      if (didReset) return
      didReset = true
      events.onReset()
    }
    // Started when the worker reports that user code begins (loading a worker can be slow).
    let resetTimer: ReturnType<typeof setTimeout> | undefined

    // A fatal error (no source line) must not be replaced by a later 'done'.
    let fatal = false
    let waitingForPong = false
    let unansweredMs = 0
    let previousTick = performance.now()
    const resetHeartbeat = () => {
      waitingForPong = false
      unansweredMs = 0
      previousTick = performance.now()
    }
    document.addEventListener('visibilitychange', resetHeartbeat)
    const heartbeat = setInterval(() => {
      if (document.hidden) return
      const now = performance.now()
      // A late tick can mean the page itself was suspended. Probe again on wake.
      if (now - previousTick > PING_INTERVAL_MS * 2) resetHeartbeat()
      if (waitingForPong) unansweredMs += now - previousTick
      previousTick = now
      if (unansweredMs >= TIMEOUT_MS) {
        this.stop()
        reset()
        events.onStatus({ kind: 'timeout' })
        return
      }
      if (!waitingForPong) {
        waitingForPong = true
        send({ type: 'ping' })
      }
    }, PING_INTERVAL_MS)

    const send = (msg: MainToWorker) => worker.postMessage(msg)

    worker.onmessage = (event: MessageEvent<WorkerToMain>) => {
      if (this.worker !== worker) return
      const msg = event.data
      switch (msg.type) {
        case 'pong':
          resetHeartbeat()
          return
        case 'started':
          resetTimer = setTimeout(reset, RESET_DELAY_MS)
          return
        case 'entries':
          reset()
          events.onEntries(msg.entries, msg.dropped)
          return
        case 'done':
          reset()
          if (!fatal) events.onStatus({ kind: 'done', durationMs: msg.durationMs })
          return
        case 'fatal':
          reset()
          fatal = true
          events.onStatus({ kind: 'fatal', message: msg.message })
          return
        case 'truncated':
          reset()
          events.onTruncated()
          return
      }
    }
    worker.onerror = (event) => {
      if (this.worker !== worker) return
      event.preventDefault()
      // The worker script itself failed (e.g. it could not load): stop the heartbeat too.
      this.stop()
      reset()
      events.onStatus({ kind: 'fatal', message: event.message || 'The runner failed to start' })
    }

    this.cleanup = () => {
      clearTimeout(resetTimer)
      clearInterval(heartbeat)
      document.removeEventListener('visibilitychange', resetHeartbeat)
      worker.terminate()
    }
    events.onStatus({ kind: 'running' })
    send({ type: 'run', code, hooks })
  }

  /** Stops the current run. Results already shown stay on screen. */
  stop() {
    this.cleanup?.()
    this.cleanup = undefined
    this.worker = undefined
  }
}
