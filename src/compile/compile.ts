import { transform } from 'sucrase'
import { getLineInfo, parse, type Node } from 'acorn'
import { simple as walkSimple } from 'acorn-walk'
import MagicString from 'magic-string'
import { CONSOLE_HOOK, VALUE_HOOK, type Hooks } from '../runtime/protocol'

export type Lang = 'ts' | 'js'

export interface CompileError {
  /** 1-based line. */
  line: number
  /** 1-based column. */
  column: number
  message: string
}

export type CompileResult = { ok: true; code: string; hooks: Hooks } | { ok: false; error: CompileError }

interface Loc {
  start: { line: number; column: number }
  end: { line: number; column: number }
}
type LocNode = Node & { loc: Loc }

/**
 * Turns playground source into instrumented JavaScript that can run as an ES module.
 *
 * Line numbers are preserved exactly (Sucrase keeps lines, and the instrumentation never
 * adds newlines), so stack-trace line numbers in the output map 1:1 to source lines.
 *
 * - Top-level expression statements are wrapped: `expr` → `__ps_v(line, (expr));`.
 * - `console.x(...)` calls anywhere are rewritten to `__ps_c(line, console).x(...)`. The hook
 *   returns a line-bound console only when `console` is the global one, so a user-defined
 *   `console` in scope keeps working.
 *
 * `line` is the line where the expression ends (including any outer parentheses).
 * The hook names are chosen so they never appear in the user's code.
 */
export function compile(source: string, lang: Lang): CompileResult {
  let js = source
  if (lang === 'ts') {
    try {
      js = transform(source, { transforms: ['typescript'], disableESTransforms: true }).code
    } catch (err) {
      // Sucrase reports 1-based columns.
      return { ok: false, error: toCompileError(err, 1) }
    }
  }

  let program: Node
  try {
    program = parse(js, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      allowAwaitOutsideFunction: true,
      allowHashBang: true,
      locations: true,
    })
  } catch (err) {
    // Acorn reports 0-based columns.
    return { ok: false, error: toCompileError(err, 0) }
  }

  const hooks: Hooks = { value: uniqueName(VALUE_HOOK, js), console: uniqueName(CONSOLE_HOOK, js) }
  const s = new MagicString(js)
  const body = (program as unknown as { body: LocNode[] }).body

  for (const stmt of body) {
    if (stmt.type === 'ImportDeclaration') {
      return {
        ok: false,
        error: {
          line: stmt.loc.start.line,
          column: stmt.loc.start.column + 1,
          message: 'Imports are not supported in this playground',
        },
      }
    }
    if (stmt.type !== 'ExpressionStatement') continue
    const { expression, directive } = stmt as unknown as {
      expression: LocNode
      directive?: string
    }
    // A leading string is a directive in JS, but users expect to see it. Only hide 'use strict'.
    if (directive === 'use strict' || isConsoleCall(expression) || isEnumIife(expression)) continue
    const end = outerParenEnd(js, expression.end, stmt.end)
    const line = end > expression.end ? getLineInfo(js, end - 1).line : expression.loc.end.line
    s.appendLeft(expression.start, `${hooks.value}(${line},(`)
    s.appendLeft(expression.end, '))')
    // The wrapped statement starts with an identifier and ends with `)`. Without a `;` the next
    // line could now continue it (e.g. `x++` then `(1)` would become a call), so end it here.
    if (js[stmt.end - 1] !== ';') s.appendLeft(stmt.end, ';')
  }

  walkSimple(program, {
    CallExpression(node) {
      const call = node as unknown as LocNode & { callee: Node }
      if (!isConsoleCall(call)) return
      const consoleId = (call.callee as unknown as { object: Node }).object
      s.update(consoleId.start, consoleId.end, `${hooks.console}(${call.loc.end.line},console)`)
    },
  })

  return { ok: true, code: s.toString(), hooks }
}

/** `base`, or `base1`, `base2`, ... — the first name that does not occur in `text`. */
function uniqueName(base: string, text: string): string {
  let name = base
  for (let i = 1; text.includes(name); i++) name = `${base}${i}`
  return name
}

/**
 * Acorn locations exclude parentheses around an expression. Returns the offset just after
 * the last `)` that closes them (skipping whitespace and comments), or `exprEnd` if none.
 */
function outerParenEnd(js: string, exprEnd: number, stmtEnd: number): number {
  let end = exprEnd
  let i = exprEnd
  while (i < stmtEnd) {
    const c = js[i]
    if (c === ')') {
      end = ++i
    } else if (c === '/' && js[i + 1] === '/') {
      const nl = js.slice(i).search(/[\n\r\u2028\u2029]/)
      i = nl < 0 ? stmtEnd : i + nl
    } else if (c === '/' && js[i + 1] === '*') {
      const close = js.indexOf('*/', i + 2)
      i = close < 0 ? stmtEnd : close + 2
    } else if (/\s/.test(c)) {
      i++
    } else {
      break
    }
  }
  return end
}

function isConsoleCall(node: Node): boolean {
  if (node.type !== 'CallExpression') return false
  const callee = (node as unknown as { callee: Node }).callee as Node & {
    computed?: boolean
    object?: Node & { name?: string }
  }
  return (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object?.type === 'Identifier' &&
    callee.object.name === 'console'
  )
}

/**
 * Matches the code Sucrase emits for a TS enum, so it does not show as a value:
 * `(function (Color) { ... })(Color || (Color = {}))`.
 */
function isEnumIife(node: Node): boolean {
  const n = node as unknown as {
    type: string
    callee?: { type: string; params?: { type: string; name?: string }[] }
    arguments?: {
      type: string
      operator?: string
      left?: { type: string; name?: string }
      right?: { type: string; left?: { name?: string }; right?: { type: string } }
    }[]
  }
  if (n.type !== 'CallExpression' || n.callee?.type !== 'FunctionExpression') return false
  const name = n.callee.params?.length === 1 ? n.callee.params[0].name : undefined
  const arg = n.arguments?.length === 1 ? n.arguments[0] : undefined
  return (
    name !== undefined &&
    arg?.type === 'LogicalExpression' &&
    arg.operator === '||' &&
    arg.left?.name === name &&
    arg.right?.type === 'AssignmentExpression' &&
    arg.right.left?.name === name &&
    arg.right.right?.type === 'ObjectExpression'
  )
}

function toCompileError(err: unknown, columnBase: 0 | 1): CompileError {
  const e = err as { message?: unknown; loc?: { line?: unknown; column?: unknown } }
  const message = String(e?.message ?? err).replace(/\s*\(\d+:\d+\)\s*$/, '')
  const line = typeof e?.loc?.line === 'number' ? e.loc.line : 1
  const column = typeof e?.loc?.column === 'number' ? e.loc.column + 1 - columnBase : 1
  return { line, column, message }
}
