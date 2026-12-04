import { afterEach, describe, expect, it } from 'vitest'
import { compile, type Lang } from './compile'

type Recorded = { line: number; kind: string; value: unknown }

const installed: string[] = []

/** Compiles and runs `source` as an ES module, recording hook calls. */
async function run(source: string, lang: Lang = 'ts'): Promise<Recorded[]> {
  const result = compile(source, lang)
  if (!result.ok) throw new Error(`compile failed: ${result.error.message}`)
  const out: Recorded[] = []
  const g = globalThis as Record<string, unknown>
  g[result.hooks.value] = (line: number, value: unknown) => {
    out.push({ line, kind: 'value', value })
    return value
  }
  g[result.hooks.console] = (line: number, target: unknown) =>
    target === globalThis.console
      ? {
          log: (...args: unknown[]) => out.push({ line, kind: 'log', value: args }),
          warn: (...args: unknown[]) => out.push({ line, kind: 'warn', value: args }),
        }
      : target
  installed.push(result.hooks.value, result.hooks.console)
  await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(result.code)}`)
  return out
}

afterEach(() => {
  const g = globalThis as Record<string, unknown>
  for (const name of installed.splice(0)) delete g[name]
})

describe('compile', () => {
  it('maps top-level expressions to their own line', async () => {
    const out = await run('const a = 1\na\n\ntypeof eval("\\"sada\\"")\n')
    expect(out).toEqual([
      { line: 2, kind: 'value', value: 1 },
      { line: 4, kind: 'value', value: 'string' },
    ])
  })

  it('does not show declarations', async () => {
    expect(await run('const a = 1\nlet b = 2\nfunction f() { return 3 }')).toEqual([])
  })

  it('reports console calls on the line of the call, including in loops and functions', async () => {
    const src = ['for (let i = 0; i < 3; i++) {', '  console.log(i)', '}', 'function f() {', "  console.warn('w')", '}', 'f()'].join('\n')
    expect(await run(src)).toEqual([
      { line: 2, kind: 'log', value: [0] },
      { line: 2, kind: 'log', value: [1] },
      { line: 2, kind: 'log', value: [2] },
      { line: 5, kind: 'warn', value: ['w'] },
      { line: 7, kind: 'value', value: undefined },
    ])
  })

  it('does not wrap a top-level console call as a value', async () => {
    expect(await run("console.log('hi')")).toEqual([{ line: 1, kind: 'log', value: ['hi'] }])
  })

  it('uses the end line of multi-line expressions', async () => {
    const out = await run('[1, 2, 3]\n  .map((n) => n * 2)\n  .length')
    expect(out).toEqual([{ line: 3, kind: 'value', value: 3 }])
  })

  it('strips TypeScript and keeps line numbers', async () => {
    const src = [
      'interface User {',
      '  name: string',
      '}',
      'type T =',
      "  | 'a'",
      "  | 'b'",
      "const u: User = { name: 'Ada' }",
      'u.name',
      'enum Color {',
      '  Red,',
      '  Green,',
      '}',
      'Color.Green',
    ].join('\n')
    const result = compile(src, 'ts')
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.code.split('\n')).toHaveLength(src.split('\n').length)
    expect(await run(src)).toEqual([
      { line: 8, kind: 'value', value: 'Ada' },
      { line: 13, kind: 'value', value: 1 },
    ])
  })

  it('supports top-level await', async () => {
    expect(await run('const x = await Promise.resolve(5)\nawait x')).toEqual([
      { line: 2, kind: 'value', value: 5 },
    ])
  })

  it('handles sequence and object-literal expressions', async () => {
    expect(await run('1, 2;\n({ a: 1 })')).toEqual([
      { line: 1, kind: 'value', value: 2 },
      { line: 2, kind: 'value', value: { a: 1 } },
    ])
  })

  it('handles a console call at the start of a wrapped expression', async () => {
    expect(await run('console.log(1), 2')).toEqual([
      { line: 1, kind: 'log', value: [1] },
      { line: 1, kind: 'value', value: 2 },
    ])
  })

  it("skips 'use strict' but shows other leading strings", async () => {
    expect(await run("'use strict'\n1", 'js')).toEqual([{ line: 2, kind: 'value', value: 1 }])
    expect(await run("'hello'\n'world'")).toEqual([
      { line: 1, kind: 'value', value: 'hello' },
      { line: 2, kind: 'value', value: 'world' },
    ])
  })

  it('reports syntax errors with 1-based line and column', () => {
    for (const lang of ['ts', 'js'] as const) {
      const result = compile('const a = 1\nconst = 2', lang)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.error.line).toBe(2)
        expect(result.error.column).toBe(7)
        expect(result.error.message).not.toMatch(/\(\d+:\d+\)/)
      }
    }
  })

  it('keeps statement boundaries that relied on ASI', async () => {
    // `x++` cannot be called, so JS ends the statement before `(1)`. The wrap must keep that.
    expect(await run('let x = 0;\nx++\n(1)')).toEqual([
      { line: 2, kind: 'value', value: 0 },
      { line: 3, kind: 'value', value: 1 },
    ])
  })

  it('uses the line of the closing outer parenthesis', async () => {
    expect(await run('(\n1\n)')).toEqual([{ line: 3, kind: 'value', value: 1 }])
    expect(await run('(\n  2 /* ) */\n) // )\n;')).toEqual([{ line: 3, kind: 'value', value: 2 }])
  })

  it('leaves a user-defined console alone', async () => {
    const src = 'let n = 0\nconst console = { log: () => ++n }\nconsole.log()\nn'
    // n === 1 proves the user's own log() ran instead of the playground console.
    expect(await run(src)).toEqual([{ line: 4, kind: 'value', value: 1 }])
  })

  it('picks hook names that do not collide with user code', async () => {
    const result = compile('const __ps_v = 42\nconst __ps_c = 1\n__ps_v', 'js')
    expect(result.ok && result.hooks).toEqual({ value: '__ps_v1', console: '__ps_c1' })
    expect(await run('const __ps_v = 42\n__ps_v')).toEqual([{ line: 2, kind: 'value', value: 42 }])
  })

  it('rejects imports with a clear message', () => {
    const result = compile("const a = 1\nimport x from 'lodash'", 'js')
    expect(result).toEqual({
      ok: false,
      error: { line: 2, column: 1, message: 'Imports are not supported in this playground' },
    })
  })
})
