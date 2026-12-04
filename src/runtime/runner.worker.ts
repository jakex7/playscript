/// <reference lib="webworker" />
/**
 * Runs one compiled program as an ES module and streams line-tagged output back.
 * A new worker is created for every run, so state never leaks between runs.
 */
import { formatLogArgs, inspect } from './inspect'
import type { EntryKind, MainToWorker, Token, WorkerToMain } from './protocol'

declare const self: DedicatedWorkerGlobalScope

const MAX_ENTRIES = 5000
/** Entries per line that are formatted and sent; later ones are only counted. */
const MAX_ENTRIES_PER_LINE = 100
const DROPPED_FLUSH_INTERVAL_MS = 50

let moduleUrl = ''
let total = 0
let truncated = false
const perLine = new Map<number, number>()
/** Lines whose dropped count changed since the last flush → total dropped on that line. */
let dropped = new Map<number, number>()
let lastDroppedFlush = 0
let droppedTimer: ReturnType<typeof setTimeout> | undefined

function post(msg: WorkerToMain) {
  self.postMessage(msg)
}

function flushDropped() {
  clearTimeout(droppedTimer)
  droppedTimer = undefined
  if (dropped.size === 0) return
  post({ type: 'entries', entries: [], dropped: [...dropped] })
  dropped = new Map()
  lastDroppedFlush = performance.now()
}

/**
 * Sends one entry. Every kept entry is posted at once, so nothing is lost if user code then
 * blocks forever. `tokens` is called only for kept entries, so dropped output is never formatted.
 */
function record(line: number, kind: EntryKind, tokens: () => Token[]) {
  if (truncated) return
  const n = (perLine.get(line) ?? 0) + 1
  perLine.set(line, n)
  if (n > MAX_ENTRIES_PER_LINE && kind !== 'uncaught') {
    // Counts are sent at most every 50 ms; if user code then blocks, the last count can be low.
    dropped.set(line, n - MAX_ENTRIES_PER_LINE)
    if (performance.now() - lastDroppedFlush > DROPPED_FLUSH_INTERVAL_MS) flushDropped()
    else droppedTimer ??= setTimeout(flushDropped, 0)
    return
  }
  if (total >= MAX_ENTRIES) {
    truncated = true
    flushDropped()
    post({ type: 'truncated' })
    return
  }
  total++
  post({ type: 'entries', entries: [{ line, kind, tokens: tokens() }], dropped: [] })
}

/** Finds the source line of the first stack frame inside the user module. */
function lineFromStack(stack: unknown, skipFrames = 0): number {
  if (typeof stack !== 'string' || !moduleUrl) return 0
  let seen = 0
  for (const frame of stack.split('\n')) {
    const i = frame.indexOf(moduleUrl)
    if (i < 0) continue
    if (seen++ < skipFrames) continue
    const m = /^:(\d+):\d+/.exec(frame.slice(i + moduleUrl.length))
    if (m) return Number(m[1])
  }
  return 0
}

/** Escapes line breaks and other control characters so output stays on one line. */
function oneLine(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, (c) => {
    const named: Record<string, string> = { '\n': '\\n', '\r': '\\r', '\t': '\\t' }
    return named[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  })
}

function plain(text: string): Token[] {
  return [{ text: oneLine(text), kind: 'plain' }]
}

// ---------------------------------------------------------------------------
// console
// ---------------------------------------------------------------------------

const nativeConsole = globalThis.console
const counts = new Map<string, number>()
const timers = new Map<string, number>()

type ConsoleFn = (...args: unknown[]) => void

function makeConsole(fixedLine: number | null): Record<string, ConsoleFn> {
  // Calls that were not rewritten by the compiler (e.g. `const log = console.log`)
  // find their line from the call stack instead.
  const line = () => fixedLine ?? lineFromStack(new Error().stack)
  const emit = (kind: EntryKind, tokens: () => Token[]) => record(line(), kind, tokens)
  const label = (v: unknown) => (v === undefined ? 'default' : String(v))
  const elapsed = (name: string) => {
    const start = timers.get(name)
    return start === undefined ? undefined : `${name}: ${(performance.now() - start).toFixed(3)}ms`
  }

  const methods: Record<string, ConsoleFn> = {
    log: (...args) => emit('log', () => formatLogArgs(args, true)),
    info: (...args) => emit('info', () => formatLogArgs(args, true)),
    debug: (...args) => emit('debug', () => formatLogArgs(args, true)),
    trace: (...args) => emit('log', () => [...plain('Trace: '), ...formatLogArgs(args, true)]),
    warn: (...args) => emit('warn', () => formatLogArgs(args, true)),
    error: (...args) => emit('error', () => formatLogArgs(args, true)),
    dir: (value) => emit('log', () => inspect(value, true)),
    dirxml: (...args) => emit('log', () => formatLogArgs(args, true)),
    table: (value) => emit('log', () => inspect(value, true)),
    group: (...args) => args.length > 0 && emit('log', () => formatLogArgs(args, true)),
    groupCollapsed: (...args) => args.length > 0 && emit('log', () => formatLogArgs(args, true)),
    assert: (condition, ...args) => {
      if (condition) return
      emit('error', () => [
        ...plain('Assertion failed'),
        ...(args.length > 0 ? [...plain(': '), ...formatLogArgs(args, true)] : []),
      ])
    },
    count: (name) => {
      const key = label(name)
      const n = (counts.get(key) ?? 0) + 1
      counts.set(key, n)
      emit('log', () => plain(`${key}: ${n}`))
    },
    countReset: (name) => void counts.delete(label(name)),
    time: (name) => void timers.set(label(name), performance.now()),
    timeLog: (name, ...args) => {
      const text = elapsed(label(name))
      if (text) emit('log', () => [...plain(text), ...(args.length ? [...plain(' '), ...formatLogArgs(args, true)] : [])])
    },
    timeEnd: (name) => {
      const text = elapsed(label(name))
      timers.delete(label(name))
      if (text) emit('log', () => plain(text))
    },
  }
  const noop: ConsoleFn = () => {}
  return new Proxy(methods, {
    get: (target, prop) => {
      if (typeof prop !== 'string') return undefined
      const fn = Object.hasOwn(target, prop) ? target[prop] : noop
      if (fixedLine !== null) return fn
      // Not called from user code (e.g. the Vite dev client): send it to DevTools instead.
      return (...args: unknown[]) => {
        if (lineFromStack(new Error().stack) > 0) fn(...args)
        else (nativeConsole as unknown as Record<string, ConsoleFn | undefined>)[prop]?.(...args)
      }
    },
  })
}

const consoles = new Map<number, Record<string, ConsoleFn>>()
const globalConsole = makeConsole(null)
Object.defineProperty(self, 'console', { value: globalConsole, configurable: true, writable: true })

function installHooks(names: { value: string; console: string }) {
  const g = self as unknown as Record<string, unknown>
  g[names.value] = (line: number, value: unknown) => {
    record(line, 'value', () => inspect(value, true))
    return value
  }
  // `target` is whatever `console` means at the call site: only the global one gets a line.
  g[names.console] = (line: number, target: unknown) => {
    if (target !== globalConsole) return target
    let c = consoles.get(line)
    if (!c) consoles.set(line, (c = makeConsole(line)))
    return c
  }
}

// ---------------------------------------------------------------------------
// errors
// ---------------------------------------------------------------------------

function reportUncaught(error: unknown, fallbackLine = 0) {
  const stack = error !== null && typeof error === 'object' ? (error as { stack?: unknown }).stack : undefined
  const line = lineFromStack(stack) || fallbackLine
  const tokens: Token[] =
    error instanceof Error
      ? plain(`${error.name}: ${error.message}`)
      : [...plain('Uncaught '), ...inspect(error)]
  if (line > 0) {
    record(line, 'uncaught', () => tokens)
  } else {
    flushDropped()
    post({ type: 'fatal', message: tokens.map((t) => t.text).join('') })
  }
}

self.addEventListener('error', (event) => {
  event.preventDefault()
  const fromModule = event.filename === moduleUrl ? event.lineno : 0
  reportUncaught(event.error ?? event.message, fromModule)
})

self.addEventListener('unhandledrejection', (event) => {
  event.preventDefault()
  reportUncaught(event.reason)
})

// ---------------------------------------------------------------------------
// messages
// ---------------------------------------------------------------------------

self.addEventListener('message', async (event: MessageEvent<MainToWorker>) => {
  const msg = event.data
  if (msg.type === 'ping') {
    post({ type: 'pong' })
    return
  }
  if (msg.type !== 'run' || moduleUrl) return

  installHooks(msg.hooks)
  moduleUrl = URL.createObjectURL(new Blob([msg.code], { type: 'text/javascript' }))
  post({ type: 'started' })
  const start = performance.now()
  try {
    await import(/* @vite-ignore */ moduleUrl)
  } catch (error) {
    reportUncaught(error)
  }
  flushDropped()
  post({ type: 'done', durationMs: performance.now() - start })
})
