import { describe, expect, it } from 'vitest'
import type { Entry } from '../runtime/protocol'
import { MAX_ENTRIES_PER_LINE, renderOutput, type Results } from './output'

const value = (line: number, text: string, kind: Entry['kind'] = 'value'): Entry => ({
  line,
  kind,
  tokens: [{ text, kind: 'number' }],
})

function results(...entries: Entry[]): Results {
  const map: Results = new Map()
  for (const e of entries) map.set(e.line, [...(map.get(e.line) ?? []), e])
  return map
}

describe('renderOutput', () => {
  it('produces exactly lineCount lines with values on their own line', () => {
    const out = renderOutput(results(value(2, '1'), value(4, "'string'")), 7)
    expect(out.text.split('\n')).toEqual(['', '1', '', "'string'", '', '', ''])
  })

  it('joins several values on one line with a dim separator', () => {
    const out = renderOutput(results(value(1, '0', 'log'), value(1, '1', 'log'), value(1, '2', 'log')), 1)
    expect(out.text).toBe('0 · 1 · 2')
    expect(out.ranges.filter((r) => r.kind === 'dim')).toHaveLength(2)
    expect(out.ranges[0]).toEqual({ line: 1, startColumn: 1, endColumn: 2, kind: 'number' })
  })

  it('colors errors and warnings and reports error lines', () => {
    const out = renderOutput(results(value(1, 'boom', 'uncaught'), value(2, 'careful', 'warn')), 2)
    expect(out.ranges.map((r) => r.kind)).toEqual(['error', 'warn'])
    expect(out.errorLines).toEqual([1])
  })

  it('drops results past the last line and ignores line 0', () => {
    const out = renderOutput(results(value(0, 'x'), value(5, 'y')), 2)
    expect(out.text).toBe('\n')
  })

  it('caps the number of entries per line', () => {
    const many = Array.from({ length: MAX_ENTRIES_PER_LINE + 5 }, () => value(1, 'x', 'log'))
    expect(renderOutput(results(...many), 1).text.endsWith('... +5 more')).toBe(true)
  })

  it('never lets a token add an output line', () => {
    const bad: Entry = { line: 1, kind: 'log', tokens: [{ text: 'a\nb\r\nc\u2028d', kind: 'plain' }] }
    const out = renderOutput(results(bad, value(2, '42')), 2)
    expect(out.text.split('\n')).toEqual(['a\u21b5b\u21b5c\u21b5d', '42'])
  })

  it('adds entries the worker dropped to the "more" count', () => {
    const more: Entry = { line: 1, kind: 'more', tokens: [], count: 900 }
    const out = renderOutput(results(value(1, '0', 'log'), value(1, '1', 'log'), more), 1)
    expect(out.text).toBe('0 · 1 · ... +900 more')
  })
})
