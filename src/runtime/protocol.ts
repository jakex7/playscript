/** Shared types between the main thread and the runner worker. */

/** Global hook names that compiled code calls and the runner worker installs. */
export const VALUE_HOOK = '__ps_v'
export const CONSOLE_HOOK = '__ps_c'

/** Actual hook names for one run (the base names plus a suffix if the code uses them). */
export interface Hooks {
  value: string
  console: string
}

export type TokenKind =
  | 'plain' // default text, punctuation, raw console strings
  | 'string' // quoted string literal: 'abc'
  | 'number' // 1, -0, NaN, Infinity, 10n
  | 'keyword' // true, false, null, undefined
  | 'symbol' // Symbol(foo)
  | 'special' // [Function: f], [class A], [Circular], [Getter], <pending>, Date, RegExp
  | 'key' // object property names
  | 'dim' // "... 3 more items", "<2 empty items>"
  | 'error' // uncaught error text
  | 'warn' // console.warn text

export interface Token {
  structure?: 'open' | 'item' | 'close'
  text: string
  kind: TokenKind
}

export type EntryKind = 'value' | 'log' | 'info' | 'debug' | 'warn' | 'error' | 'uncaught' | 'more'

export interface Entry {
  /** 1-based source line. */
  line: number
  kind: EntryKind
  tokens: Token[]
  /** For kind 'more': how many entries of this line were dropped. */
  count?: number
}

export type MainToWorker = { type: 'run'; code: string; hooks: Hooks } | { type: 'ping' }

export type WorkerToMain =
  /** `dropped`: [line, total entries dropped on that line so far] for lines that changed. */
  | { type: 'entries'; entries: Entry[]; dropped: [number, number][] }
  /** The worker has loaded and is about to run the user code. */
  | { type: 'started' }
  /** The module body (including top-level await) finished. */
  | { type: 'done'; durationMs: number }
  /** An error with no known source line. */
  | { type: 'fatal'; message: string }
  /** Output limit reached; further entries are dropped. */
  | { type: 'truncated' }
  | { type: 'pong' }
