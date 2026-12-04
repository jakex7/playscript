import type { Entry, TokenKind } from '../runtime/protocol'

/** Results keyed by 1-based source line. */
export type Results = Map<number, Entry[]>

export const SEPARATOR = ' · '
export const MAX_ENTRIES_PER_LINE = 100
export const MAX_LINE_LENGTH = 2000

export interface StyledRange {
  line: number
  /** 1-based, inclusive. */
  startColumn: number
  /** 1-based, exclusive. */
  endColumn: number
  kind: TokenKind
}

export interface RenderedOutput {
  /** Exactly `lineCount` lines. */
  text: string
  ranges: StyledRange[]
  /** Lines that have an uncaught error. */
  errorLines: number[]
}

/** Builds the right-column text so line N of the output faces line N of the code. */
export function renderOutput(results: Results, lineCount: number): RenderedOutput {
  const lines: string[] = []
  const ranges: StyledRange[] = []
  const errorLines: number[] = []

  for (let line = 1; line <= lineCount; line++) {
    const entries = results.get(line)
    if (!entries || entries.length === 0) {
      lines.push('')
      continue
    }
    let text = ''
    const push = (piece: string, kind: TokenKind) => {
      if (piece.length === 0) return
      if (kind !== 'plain') {
        ranges.push({ line, startColumn: text.length + 1, endColumn: text.length + piece.length + 1, kind })
      }
      text += piece
    }

    // 'more' entries hold counts of output the worker dropped for this line.
    const visible = entries.filter((e) => e.kind !== 'more')
    const droppedCount = entries.reduce((sum, e) => sum + (e.kind === 'more' ? (e.count ?? 0) : 0), 0)
    const shown = Math.min(visible.length, MAX_ENTRIES_PER_LINE)
    const hidden = visible.length - shown + droppedCount
    for (let i = 0; i < shown && text.length < MAX_LINE_LENGTH; i++) {
      const entry = visible[i]
      if (i > 0) push(SEPARATOR, 'dim')
      const forced = forcedKind(entry)
      for (const token of entry.tokens) {
        const room = MAX_LINE_LENGTH - text.length
        if (room <= 0) break
        push(oneLine(token.text).slice(0, room), forced ?? token.kind)
      }
    }
    if (text.length >= MAX_LINE_LENGTH) push(' ...', 'dim')
    if (hidden > 0) push(`${SEPARATOR}... +${hidden} more`, 'dim')

    if (entries.some((e) => e.kind === 'uncaught')) errorLines.push(line)
    lines.push(text)
  }

  return { text: lines.join('\n'), ranges, errorLines }
}

function forcedKind(entry: Entry): TokenKind | undefined {
  switch (entry.kind) {
    case 'uncaught':
    case 'error':
      return 'error'
    case 'warn':
      return 'warn'
    default:
      return undefined
  }
}

/**
 * Last line of defence for the alignment invariant: a token must never add an output line.
 * (The formatter and the worker already escape these; this catches anything that slips through.)
 */
function oneLine(text: string): string {
  return /[\r\n\u2028\u2029]/.test(text) ? text.replace(/\r\n|[\r\n\u2028\u2029]/g, '\u21b5') : text
}
