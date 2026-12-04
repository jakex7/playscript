/**
 * Single-line, Node.js `util.inspect`-like value formatter that produces
 * colored tokens for the result column. Runs inside the runner Web Worker:
 * no DOM APIs, no global state.
 *
 * Guarantees:
 * - The output never contains line breaks (\n, \r, U+2028, U+2029) or other
 *   control characters: they are escaped.
 * - It never throws, whatever the input (revoked proxies, throwing traps, ...).
 * - It never invokes accessors: own property descriptors are read and
 *   accessors are shown as `[Getter]`, `[Setter]` or `[Getter/Setter]`.
 *   (Only the explicit `%d`, `%i`, `%f` and `%j` coercions in `formatLogArgs`
 *   run user code, like Node does.)
 * - Adjacent tokens of the same kind are merged.
 */
import type { Token, TokenKind } from './protocol'

const MAX_DEPTH = 2
const MAX_ARRAY_LENGTH = 100
const MAX_OBJECT_KEYS = 100
const MAX_STRING_LENGTH = 10_000
/** Soft cap on the total output length: entries past it are replaced by `...`. */
const MAX_OUTPUT_LENGTH = 100_000
/** (Typed) arrays longer than this skip the O(n) scan for extra non-index keys. */
const MAX_KEY_SCAN_LENGTH = 100_000
const MAX_PROTO_WALK = 1_000

/** Formats a value like `util.inspect(value)`, on a single line. */
export function inspect(value: unknown, structured = false): Token[] {
  try {
    const ctx = createCtx(structured)
    formatValue(ctx, value, 0)
    return finish(ctx.tokens)
  } catch {
    return [{ text: '[object]', kind: 'special' }]
  }
}

/** Formats arguments like `console.log(...args)`, on a single line. */
export function formatLogArgs(args: unknown[], structured = false): Token[] {
  try {
    const ctx = createCtx(structured)
    let a = 0
    let join = false
    const first = args.length > 0 ? args[0] : undefined
    if (typeof first === 'string' && args.length > 1) {
      // printf-style substitution, ported from Node's formatWithOptions().
      let lastPos = 0
      for (let i = 0; i < first.length - 1; i++) {
        if (first.charCodeAt(i) !== 37 /* % */) continue
        const next = first.charCodeAt(++i)
        if (a + 1 !== args.length) {
          if (next === 37) {
            emitRaw(ctx, first.slice(lastPos, i))
            lastPos = i + 1
            continue
          }
          if (!PLACEHOLDERS.includes(next)) continue
          if (lastPos !== i - 1) emitRaw(ctx, first.slice(lastPos, i - 1))
          formatPlaceholder(ctx, next, args[++a])
          lastPos = i + 1
        } else if (next === 37) {
          emitRaw(ctx, first.slice(lastPos, i))
          lastPos = i + 1
        }
      }
      if (lastPos !== 0) {
        a++
        join = true
        if (lastPos < first.length) emitRaw(ctx, first.slice(lastPos))
      }
    }
    for (; a < args.length; a++) {
      if (ctx.length > MAX_OUTPUT_LENGTH) {
        emit(ctx, join ? ' ...' : '...', 'dim')
        break
      }
      if (join) emit(ctx, ' ', 'plain')
      const value = args[a]
      if (typeof value === 'string') emitRaw(ctx, value)
      else formatValue(ctx, value, 0)
      join = true
    }
    return finish(ctx.tokens)
  } catch {
    return [{ text: '[object]', kind: 'special' }]
  }
}

// ---------------------------------------------------------------------------
// Intrinsics, captured at module load so that later patches of globals by
// user code cannot change the formatter.

type Getter = (self: unknown) => unknown

const uncurryThis = Function.prototype.bind.bind(Function.prototype.call) as <A extends unknown[], R>(
  fn: (...args: A) => R,
) => (self: unknown, ...args: A) => R

function getterOf(proto: object, key: PropertyKey): Getter | undefined {
  const get = Object.getOwnPropertyDescriptor(proto, key)?.get
  return get ? uncurryThis(get) : undefined
}

const getOwnDesc = Object.getOwnPropertyDescriptor
const getProto = Object.getPrototypeOf as (obj: object) => object | null
const objectKeys = Object.keys
const ownSymbols = Object.getOwnPropertySymbols
const objectIs = Object.is
const isArray = Array.isArray
const hasOwn = uncurryThis(Object.prototype.hasOwnProperty)
const isEnumerable = uncurryThis(Object.prototype.propertyIsEnumerable)
const isProtoOf = uncurryThis(Object.prototype.isPrototypeOf)
const fnToString = uncurryThis(Function.prototype.toString)
const dateGetTime = uncurryThis(Date.prototype.getTime)
const dateToISOString = uncurryThis(Date.prototype.toISOString)
const mapSize = getterOf(Map.prototype, 'size')
const setSize = getterOf(Set.prototype, 'size')
const mapEntries = uncurryThis(Map.prototype.entries)
const setValues = uncurryThis(Set.prototype.values)
const mapIterNext = uncurryThis(
  (getProto(new Map().entries()) as Iterator<unknown>).next as () => IteratorResult<[unknown, unknown]>,
)
const setIterNext = uncurryThis(
  (getProto(new Set().values()) as Iterator<unknown>).next as () => IteratorResult<unknown>,
)
const weakMapHas = uncurryThis(WeakMap.prototype.has)
const weakSetHas = uncurryThis(WeakSet.prototype.has)
const weakRefDeref = typeof WeakRef === 'function' ? uncurryThis(WeakRef.prototype.deref) : undefined
const TypedArrayProto = getProto(Uint8Array.prototype) as object
const typedArrayName = getterOf(TypedArrayProto, Symbol.toStringTag)
const typedArrayLength = getterOf(TypedArrayProto, 'length')
const arrayBufferByteLength = getterOf(ArrayBuffer.prototype, 'byteLength')
const sharedArrayBufferByteLength =
  typeof SharedArrayBuffer === 'function' ? getterOf(SharedArrayBuffer.prototype, 'byteLength') : undefined
const dataViewByteLength = getterOf(DataView.prototype, 'byteLength')
const dataViewByteOffset = getterOf(DataView.prototype, 'byteOffset')
const dataViewBuffer = getterOf(DataView.prototype, 'buffer')
const RegExpProto = RegExp.prototype
const regexpSource = getterOf(RegExpProto, 'source')
const REGEXP_FLAGS: [string, Getter | undefined][] = [
  ['d', getterOf(RegExpProto, 'hasIndices')],
  ['g', getterOf(RegExpProto, 'global')],
  ['i', getterOf(RegExpProto, 'ignoreCase')],
  ['m', getterOf(RegExpProto, 'multiline')],
  ['s', getterOf(RegExpProto, 'dotAll')],
  ['u', getterOf(RegExpProto, 'unicode')],
  ['v', getterOf(RegExpProto, 'unicodeSets')],
  ['y', getterOf(RegExpProto, 'sticky')],
]
const BOXED: [string, TokenKind, Getter][] = [
  ['Number', 'number', uncurryThis(Number.prototype.valueOf)],
  ['String', 'string', uncurryThis(String.prototype.valueOf)],
  ['Boolean', 'keyword', uncurryThis(Boolean.prototype.valueOf)],
  ['BigInt', 'number', uncurryThis(BigInt.prototype.valueOf)],
  ['Symbol', 'symbol', uncurryThis(Symbol.prototype.valueOf)],
]
const errorIsError = (Error as unknown as { isError?: (value: unknown) => boolean }).isError
const ErrorProto = Error.prototype
const PromiseProto = Promise.prototype
const DOMExceptionProto = typeof DOMException === 'function' ? DOMException.prototype : undefined
const domExceptionName = DOMExceptionProto && getterOf(DOMExceptionProto, 'name')
const domExceptionMessage = DOMExceptionProto && getterOf(DOMExceptionProto, 'message')
const AsyncFunctionProto = getProto(async function () {}) as object
const GeneratorFunctionProto = getProto(function* () {}) as object
const AsyncGeneratorFunctionProto = getProto(async function* () {}) as object

const FAIL: unique symbol = Symbol('fail')

/** Calls a captured native method; returns FAIL when its brand check throws. */
function tryCall<R>(fn: ((self: unknown) => R) | undefined, self: unknown): R | typeof FAIL {
  if (fn === undefined) return FAIL
  try {
    return fn(self)
  } catch {
    return FAIL
  }
}

// ---------------------------------------------------------------------------
// Output

interface Ctx {
  structured: boolean
  tokens: Token[]
  /** Total text length emitted so far. */
  length: number
  /** Objects currently being formatted (ancestors), for cycle detection. */
  seen: object[]
  circular: Map<object, number> | undefined
  depth: number
}

function createCtx(structured: boolean): Ctx {
  return { structured, tokens: [], length: 0, seen: [], circular: undefined, depth: structured ? 12 : MAX_DEPTH }
}

function emit(ctx: Ctx, text: string, kind: TokenKind, structure?: Token['structure']): void {
  if (text === '') return
  ctx.tokens[ctx.tokens.length] = ctx.structured && structure ? { text, kind, structure } : { text, kind }
  ctx.length += text.length
}

/** Escapes leftover control/line-break characters and merges same-kind tokens. */
function finish(tokens: Token[]): Token[] {
  const out: Token[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.text === '') continue
    const text = token.text.replace(UNSAFE_CHARS_RE, escapeChar)
    const last = out.length > 0 ? out[out.length - 1] : undefined
    if (last !== undefined && !last.structure && !token.structure && last.kind === token.kind) last.text += text
    else out[out.length] = { ...token, text }
  }
  return out
}

// ---------------------------------------------------------------------------
// Strings

const UNSAFE_CHARS_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/g
const LONE_SURROGATE = '[\\ud800-\\udbff](?![\\udc00-\\udfff])|(?<![\\ud800-\\udbff])[\\udc00-\\udfff]'
const ESCAPE_RE = new RegExp(`[\\x00-\\x1f\\x27\\x5c\\x7f-\\x9f\\u2028\\u2029]|${LONE_SURROGATE}`, 'g')
const ESCAPE_NO_QUOTE_RE = new RegExp(`[\\x00-\\x1f\\x5c\\x7f-\\x9f\\u2028\\u2029]|${LONE_SURROGATE}`, 'g')
const IDENTIFIER_RE = /^[a-zA-Z_][a-zA-Z_0-9]*$/
const INDEX_RE = /^(?:0|[1-9][0-9]*)$/

function escapeChar(char: string): string {
  const code = char.charCodeAt(0)
  switch (code) {
    case 0x08:
      return '\\b'
    case 0x09:
      return '\\t'
    case 0x0a:
      return '\\n'
    case 0x0c:
      return '\\f'
    case 0x0d:
      return '\\r'
    case 0x27:
      return "\\'"
    case 0x5c:
      return '\\\\'
  }
  if (code < 0x100) return `\\x${code.toString(16).toUpperCase().padStart(2, '0')}`
  return `\\u${code.toString(16)}`
}

/** Quotes a string like Node: '', or "" / `` to avoid escaping single quotes. */
function quoteString(str: string): string {
  let quote = "'"
  let re = ESCAPE_RE
  if (str.includes("'")) {
    if (!str.includes('"')) quote = '"'
    else if (!str.includes('`') && !str.includes('${')) quote = '`'
    if (quote !== "'") re = ESCAPE_NO_QUOTE_RE
  }
  return quote + str.replace(re, escapeChar) + quote
}

function moreText(count: number, singular: string, plural: string): string {
  return `... ${count} more ${count === 1 ? singular : plural}`
}

/** Splits a string into its shown part and the "... N more characters" trailer. */
function truncate(str: string): [string, string] {
  if (str.length <= MAX_STRING_LENGTH) return [str, '']
  return [str.slice(0, MAX_STRING_LENGTH), moreText(str.length - MAX_STRING_LENGTH, 'character', 'characters')]
}

function formatString(ctx: Ctx, str: string): void {
  const [shown, trailer] = truncate(str)
  emit(ctx, quoteString(shown), 'string')
  emit(ctx, trailer, 'dim')
}

/** A raw (unquoted) console string. Control characters are escaped by finish(). */
function emitRaw(ctx: Ctx, str: string): void {
  const [shown, trailer] = truncate(str)
  emit(ctx, shown, 'plain')
  emit(ctx, trailer, 'dim')
}

// ---------------------------------------------------------------------------
// Primitives

function formatNumber(n: number): string {
  return objectIs(n, -0) ? '-0' : `${n}`
}

function primitiveText(value: unknown): string {
  switch (typeof value) {
    case 'string': {
      const [shown, trailer] = truncate(value)
      return quoteString(shown) + trailer
    }
    case 'number':
      return formatNumber(value)
    case 'bigint':
      return `${value}n`
    case 'object':
    case 'function':
      return value === null ? 'null' : '[object]'
    default:
      return String(value)
  }
}

/** ToString without running user code (objects become `[object]`). */
function safeString(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? formatNumber(value) : primitiveText(value)
}

// ---------------------------------------------------------------------------
// Values

function formatValue(ctx: Ctx, value: unknown, recurseTimes: number): void {
  switch (typeof value) {
    case 'string':
      formatString(ctx, value)
      return
    case 'number':
      emit(ctx, formatNumber(value), 'number')
      return
    case 'bigint':
      emit(ctx, `${value}n`, 'number')
      return
    case 'boolean':
      emit(ctx, value ? 'true' : 'false', 'keyword')
      return
    case 'undefined':
      emit(ctx, 'undefined', 'keyword')
      return
    case 'symbol':
      emit(ctx, String(value), 'symbol')
      return
  }
  if (value === null) {
    emit(ctx, 'null', 'keyword')
    return
  }
  const obj = value as object
  const start = ctx.tokens.length
  try {
    for (let i = 0; i < ctx.seen.length; i++) {
      if (ctx.seen[i] === obj) {
        let index = ctx.circular?.get(obj)
        if (index === undefined) {
          ctx.circular ??= new Map()
          index = ctx.circular.size + 1
          ctx.circular.set(obj, index)
        }
        emit(ctx, `[Circular *${index}]`, 'special')
        return
      }
    }
    formatRaw(ctx, obj, recurseTimes)
    const index = ctx.circular?.get(obj)
    if (index !== undefined) {
      ctx.tokens.splice(start, 0, { text: `<ref *${index}>`, kind: 'special' }, { text: ' ', kind: 'plain' })
    }
  } catch {
    ctx.tokens.length = start
    emit(ctx, typeof value === 'function' ? '[Function]' : '[object]', 'special')
  }
}

/** How a composite value is printed: `base open entries..., keys... close`. */
interface Layout {
  base?: Token
  open: string
  close: string
  keys: PropertyKey[]
  items?: (recurseTimes: number, entry: () => boolean) => void
}

function formatRaw(ctx: Ctx, value: object, recurseTimes: number): void {
  try {
    // Array.isArray() throws only for revoked proxies.
    isArray(value)
  } catch {
    emit(ctx, '<Revoked Proxy>', 'special')
    return
  }
  const constructor = getConstructorName(value)
  const tag = getTag(value)
  const layout = describeObject(ctx, value, recurseTimes, constructor, tag)
  if (layout === null) return // Already printed.

  if (recurseTimes > ctx.depth) {
    const name = getPrefix(constructor, tag, 'Object').slice(0, -1)
    emit(ctx, constructor === null ? name : `[${name}]`, 'special')
    return
  }

  ctx.seen.push(value)
  try {
    if (layout.base !== undefined) {
      emit(ctx, layout.base.text, layout.base.kind)
      emit(ctx, ' ', 'plain')
    }
    emit(ctx, layout.open, 'plain', 'open')
    let count = 0
    let stopped = false
    // Emits the separator before an entry; false once the output budget is spent.
    const entry = (): boolean => {
      if (stopped) return false
      emit(ctx, count === 0 ? ' ' : ', ', 'plain', 'item')
      count++
      if (ctx.length > MAX_OUTPUT_LENGTH) {
        stopped = true
        emit(ctx, '...', 'dim')
        return false
      }
      return true
    }
    const childRecurseTimes = recurseTimes + 1
    layout.items?.(childRecurseTimes, entry)
    const keys = layout.keys
    const shown = keys.length > MAX_OBJECT_KEYS ? MAX_OBJECT_KEYS : keys.length
    for (let i = 0; i < shown && entry(); i++) {
      formatProperty(ctx, value, keys[i], childRecurseTimes, false)
    }
    if (keys.length > shown && entry()) {
      emit(ctx, moreText(keys.length - shown, 'property', 'properties'), 'dim')
    }
    emit(ctx, count === 0 ? layout.close : ` ${layout.close}`, 'plain', 'close')
  } finally {
    ctx.seen.pop()
  }
}

/** Returns the layout of a composite value, or null after printing a simple one. */
function describeObject(
  ctx: Ctx,
  value: object,
  recurseTimes: number,
  constructor: string | null,
  tag: string,
): Layout | null {
  const simple = (text: string, kind: TokenKind, keys: PropertyKey[]): Layout | null => {
    if (keys.length === 0) {
      emit(ctx, text, kind)
      return null
    }
    return { base: { text, kind }, open: '{', close: '}', keys }
  }
  const withItems = (fallback: string, items: Layout['items']): Layout => ({
    open: `${getPrefix(constructor, tag, fallback)}{`,
    close: '}',
    keys: getKeys(value),
    items,
  })

  if (isArray(value)) {
    const len = lengthOf(value)
    const prefix = constructor !== 'Array' || tag !== '' ? getPrefix(constructor, tag, 'Array', `(${len})`) : ''
    return arrayLayout(ctx, value, len, `${prefix}[`)
  }

  const taName = tryCall(typedArrayName, value)
  if (typeof taName === 'string') {
    const rawLength = tryCall(typedArrayLength, value)
    const len = typeof rawLength === 'number' ? rawLength : 0
    const keys: PropertyKey[] = len <= MAX_KEY_SCAN_LENGTH ? nonIndexKeys(objectKeys(value)) : []
    appendSymbols(value, keys)
    const open = `${getPrefix(constructor, taName, taName, `(${len})`)}[`
    if (len === 0 && keys.length === 0) {
      emit(ctx, `${open}]`, 'plain')
      return null
    }
    const elements = value as unknown as ArrayLike<number | bigint>
    return {
      open,
      close: ']',
      keys,
      items: (_recurseTimes, entry) => {
        const shown = len > MAX_ARRAY_LENGTH ? MAX_ARRAY_LENGTH : len
        for (let i = 0; i < shown; i++) {
          if (!entry()) return
          const element = elements[i]
          emit(ctx, typeof element === 'bigint' ? `${element}n` : formatNumber(element), 'number')
        }
        if (len > shown && entry()) emit(ctx, moreText(len - shown, 'item', 'items'), 'dim')
      },
    }
  }

  const mapSizeValue = tryCall(mapSize, value)
  if (mapSizeValue !== FAIL) {
    const size = mapSizeValue as number
    return collectionLayout(ctx, value, size, getPrefix(constructor, tag, 'Map', `(${size})`), (recurseTimes, entry) => {
      const iterator = mapEntries(value)
      let i = 0
      for (; i < MAX_ARRAY_LENGTH; i++) {
        const result = mapIterNext(iterator)
        if (result.done) break
        if (!entry()) return
        formatValue(ctx, result.value[0], recurseTimes)
        emit(ctx, ' => ', 'plain')
        formatValue(ctx, result.value[1], recurseTimes)
      }
      if (size > i && entry()) emit(ctx, moreText(size - i, 'item', 'items'), 'dim')
    })
  }

  const setSizeValue = tryCall(setSize, value)
  if (setSizeValue !== FAIL) {
    const size = setSizeValue as number
    return collectionLayout(ctx, value, size, getPrefix(constructor, tag, 'Set', `(${size})`), (recurseTimes, entry) => {
      const iterator = setValues(value)
      let i = 0
      for (; i < MAX_ARRAY_LENGTH; i++) {
        const result = setIterNext(iterator)
        if (result.done) break
        if (!entry()) return
        formatValue(ctx, result.value, recurseTimes)
      }
      if (size > i && entry()) emit(ctx, moreText(size - i, 'item', 'items'), 'dim')
    })
  }

  if (typeof value === 'function') {
    return simple(getFunctionBase(value, constructor, tag), 'special', getKeys(value))
  }

  if (value !== RegExpProto) {
    const source = tryCall(regexpSource, value)
    if (source !== FAIL) {
      let text = `/${safeString(source)}/${regexpFlags(value)}`
      const prefix = getPrefix(constructor, tag, 'RegExp')
      if (prefix !== 'RegExp ') text = prefix + text
      return simple(text, 'special', recurseTimes > ctx.depth ? [] : getKeys(value))
    }
  }

  const time = tryCall(dateGetTime, value)
  if (time !== FAIL) {
    return simple(time !== time ? 'Invalid Date' : dateToISOString(value), 'special', getKeys(value))
  }

  if (isError(value)) {
    const keys = getKeys(value)
    const text = errorText(value, constructor, tag, keys)
    return simple(recurseTimes === 0 ? text : `[${text}]`, 'special', keys)
  }

  let byteLength = tryCall(arrayBufferByteLength, value)
  let bufferName = 'ArrayBuffer'
  if (byteLength === FAIL) {
    byteLength = tryCall(sharedArrayBufferByteLength, value)
    bufferName = 'SharedArrayBuffer'
  }
  if (byteLength !== FAIL) {
    const length = byteLength
    return withItems(bufferName, (_recurseTimes, entry) => {
      if (entry()) emitField(ctx, 'byteLength', length)
    })
  }

  const viewLength = tryCall(dataViewByteLength, value)
  if (viewLength !== FAIL) {
    const offset = tryCall(dataViewByteOffset, value)
    const buffer = tryCall(dataViewBuffer, value)
    return withItems('DataView', (recurseTimes, entry) => {
      if (!entry()) return
      emitField(ctx, 'byteLength', viewLength)
      if (!entry()) return
      emitField(ctx, 'byteOffset', offset)
      if (!entry()) return
      emit(ctx, 'buffer', 'key')
      emit(ctx, ': ', 'plain')
      formatValue(ctx, buffer === FAIL ? undefined : buffer, recurseTimes)
    })
  }

  if (isProtoOf(PromiseProto, value)) {
    // The state of a promise cannot be read synchronously.
    return withItems('Promise', (_recurseTimes, entry) => {
      if (entry()) emit(ctx, '<pending>', 'special')
    })
  }

  const weakName = isWeak(weakSetHas, value) ? 'WeakSet' : isWeak(weakMapHas, value) ? 'WeakMap' : ''
  if (weakName !== '') {
    return withItems(weakName, (_recurseTimes, entry) => {
      if (entry()) emit(ctx, '<items unknown>', 'special')
    })
  }

  const target = tryCall(weakRefDeref, value)
  if (target !== FAIL) {
    return withItems('WeakRef', (recurseTimes, entry) => {
      if (entry()) formatValue(ctx, target, recurseTimes)
    })
  }

  for (let i = 0; i < BOXED.length; i++) {
    const [type, kind, valueOf] = BOXED[i]
    const primitive = tryCall(valueOf, value)
    if (primitive === FAIL) continue
    const keys = getKeys(value)
    // Drop the index keys of a String object.
    if (typeof primitive === 'string') keys.splice(0, primitive.length)
    let text = `[${type}`
    if (type !== constructor) text += constructor === null ? ' (null prototype)' : ` (${constructor})`
    text += `: ${primitiveText(primitive)}]`
    if (tag !== '' && tag !== constructor) text += ` [${tag}]`
    return simple(text, kind, keys)
  }

  if (constructor === 'Object' && isArgumentsObject(value)) {
    return arrayLayout(ctx, value, lengthOf(value), '[Arguments] [')
  }

  const keys = getKeys(value)
  const open =
    constructor === 'Object' && tag === ''
      ? '{'
      : `${getPrefix(constructor, tag, tag === 'Module' ? 'Module' : 'Object')}{`
  if (keys.length === 0) {
    emit(ctx, `${open}}`, 'plain')
    return null
  }
  return { open, close: '}', keys }
}

function collectionLayout(
  ctx: Ctx,
  value: object,
  size: number,
  prefix: string,
  items: NonNullable<Layout['items']>,
): Layout | null {
  const keys = getKeys(value)
  if (size === 0 && keys.length === 0) {
    emit(ctx, `${prefix}{}`, 'plain')
    return null
  }
  return { open: `${prefix}{`, close: '}', keys, items }
}

function arrayLayout(ctx: Ctx, value: object, len: number, open: string): Layout | null {
  const allKeys = len <= MAX_KEY_SCAN_LENGTH ? objectKeys(value) : undefined
  const keys: PropertyKey[] = allKeys === undefined ? [] : nonIndexKeys(allKeys)
  appendSymbols(value, keys)
  if (len === 0 && keys.length === 0) {
    emit(ctx, `${open}]`, 'plain')
    return null
  }
  return {
    open,
    close: ']',
    keys,
    items: (recurseTimes, entry) => formatArrayItems(ctx, value, len, allKeys, recurseTimes, entry),
  }
}

/** Array elements, with runs of holes shown as `<N empty items>` (see Node's formatSpecialArray). */
function formatArrayItems(
  ctx: Ctx,
  arr: object,
  len: number,
  allKeys: string[] | undefined,
  recurseTimes: number,
  entry: () => boolean,
): void {
  const max = len > MAX_ARRAY_LENGTH ? MAX_ARRAY_LENGTH : len
  let i = 0
  for (; i < max; i++) {
    if (!hasOwn(arr, i)) break
    if (!entry()) return
    formatProperty(ctx, arr, i, recurseTimes, true)
  }
  if (i === max) {
    if (len > max && entry()) emit(ctx, moreText(len - max, 'item', 'items'), 'dim')
    return
  }
  // Sparse array: walk the existing index keys (all indices before `i` exist).
  const keys = allKeys ?? objectKeys(arr)
  let output = i
  let index = i
  for (let k = i; k < keys.length && output < MAX_ARRAY_LENGTH; k++) {
    const key = keys[k]
    if (!isArrayIndex(key)) break
    const n = +key
    if (n !== index) {
      if (!entry()) return
      emit(ctx, emptyItems(n - index), 'dim')
      output++
      index = n
      if (output === MAX_ARRAY_LENGTH) break
    }
    if (!entry()) return
    formatProperty(ctx, arr, key, recurseTimes, true)
    output++
    index++
  }
  const remaining = len - index
  if (remaining > 0 && entry()) {
    emit(ctx, output !== MAX_ARRAY_LENGTH ? emptyItems(remaining) : moreText(remaining, 'item', 'items'), 'dim')
  }
}

function emptyItems(count: number): string {
  return `<${count} empty item${count === 1 ? '' : 's'}>`
}

function emitField(ctx: Ctx, name: string, value: unknown): void {
  emit(ctx, name, 'key')
  emit(ctx, ': ', 'plain')
  emit(ctx, typeof value === 'number' ? formatNumber(value) : 'undefined', typeof value === 'number' ? 'number' : 'keyword')
}

// ---------------------------------------------------------------------------
// Properties

function formatProperty(ctx: Ctx, obj: object, key: PropertyKey, recurseTimes: number, arrayItem: boolean): void {
  const desc = getOwnDesc(obj, key)
  if (!arrayItem) {
    formatKey(ctx, key, desc !== undefined && !desc.enumerable)
    emit(ctx, ': ', 'plain')
  }
  if (desc === undefined) emit(ctx, 'undefined', 'keyword')
  else if (hasOwn(desc, 'value')) formatValue(ctx, desc.value, recurseTimes)
  else if (desc.get !== undefined) emit(ctx, desc.set !== undefined ? '[Getter/Setter]' : '[Getter]', 'special')
  else if (desc.set !== undefined) emit(ctx, '[Setter]', 'special')
  else emit(ctx, 'undefined', 'keyword')
}

function formatKey(ctx: Ctx, key: PropertyKey, hidden: boolean): void {
  if (typeof key === 'symbol') {
    emit(ctx, '[', 'plain')
    emit(ctx, String(key), 'symbol')
    emit(ctx, ']', 'plain')
    return
  }
  const name = String(key)
  if (name === '__proto__') {
    emit(ctx, '[', 'plain')
    emit(ctx, "'__proto__'", 'key')
    emit(ctx, ']', 'plain')
  } else if (hidden) {
    // Non-enumerable keys that are still shown (an error's `cause`).
    emit(ctx, '[', 'plain')
    emit(ctx, name, 'key')
    emit(ctx, ']', 'plain')
  } else {
    emit(ctx, IDENTIFIER_RE.test(name) ? name : quoteString(name), 'key')
  }
}

/** Own enumerable string keys followed by own enumerable symbols. */
function getKeys(obj: object): PropertyKey[] {
  const keys: PropertyKey[] = objectKeys(obj)
  appendSymbols(obj, keys)
  return keys
}

function appendSymbols(obj: object, keys: PropertyKey[]): void {
  const symbols = ownSymbols(obj)
  for (let i = 0; i < symbols.length; i++) {
    if (isEnumerable(obj, symbols[i])) keys[keys.length] = symbols[i]
  }
}

function isArrayIndex(key: string): boolean {
  return INDEX_RE.test(key) && +key < 4294967295
}

/** Object.keys() lists index keys first, so the extra keys are a suffix. */
function nonIndexKeys(keys: string[]): PropertyKey[] {
  let start = keys.length
  while (start > 0 && !isArrayIndex(keys[start - 1])) start--
  return keys.slice(start)
}

function indexOfKey(keys: PropertyKey[], key: PropertyKey): number {
  for (let i = 0; i < keys.length; i++) if (keys[i] === key) return i
  return -1
}

/** The value of an own data property; undefined for accessors (never invoked). */
function ownValue(obj: object, key: PropertyKey): unknown {
  const desc = getOwnDesc(obj, key)
  return desc !== undefined && hasOwn(desc, 'value') ? desc.value : undefined
}

/** Like `obj[key]`, but resolves through the prototype chain without invoking accessors. */
function safeGet(obj: object, key: PropertyKey): unknown {
  let current: object | null = obj
  for (let i = 0; current !== null && i < MAX_PROTO_WALK; i++) {
    const desc = getOwnDesc(current, key)
    if (desc !== undefined) return hasOwn(desc, 'value') ? desc.value : undefined
    current = getProto(current)
  }
  return undefined
}

function lengthOf(obj: object): number {
  const len = ownValue(obj, 'length')
  return typeof len === 'number' && len > 0 ? Math.floor(len) : 0
}

// ---------------------------------------------------------------------------
// Type information

/** The name of the nearest constructor in the prototype chain; null for a null prototype. */
function getConstructorName(obj: object): string | null {
  let current: object | null = obj
  for (let i = 0; current !== null && i < MAX_PROTO_WALK; i++) {
    const ctor = ownValue(current, 'constructor')
    if (typeof ctor === 'function') {
      const name = functionName(ctor)
      if (name !== '' && isInstance(obj, ctor)) return name
    }
    current = getProto(current)
    if (i === 0 && current === null) return null
  }
  return 'Object <Complex prototype>'
}

function isInstance(obj: object, ctor: object): boolean {
  const proto = ownValue(ctor, 'prototype')
  return (typeof proto === 'object' || typeof proto === 'function') && proto !== null && isProtoOf(proto, obj)
}

/** Symbol.toStringTag when it is a data property (getters are not invoked). */
function getTag(value: object): string {
  const tag = safeGet(value, Symbol.toStringTag)
  if (typeof tag !== 'string' || tag === '') return ''
  // An own enumerable tag is printed as a key already.
  const own = getOwnDesc(value, Symbol.toStringTag)
  return own !== undefined && own.enumerable ? '' : tag
}

function getPrefix(constructor: string | null, tag: string, fallback: string, size = ''): string {
  if (constructor === null) {
    if (tag !== '' && fallback !== tag) return `[${fallback}${size}: null prototype] [${tag}] `
    return `[${fallback}${size}: null prototype] `
  }
  if (tag !== '' && constructor !== tag) return `${constructor}${size} [${tag}] `
  return `${constructor}${size} `
}

function functionName(fn: object): string {
  const name = ownValue(fn, 'name')
  return typeof name === 'string' ? name : ''
}

function getFunctionBase(fn: object, constructor: string | null, tag: string): string {
  let source = ''
  try {
    source = fnToString(fn)
  } catch {
    // Not inspectable; treat as a plain function.
  }
  if (/^class(?![\w$])(?!\s*\()/.test(source)) return getClassBase(fn, constructor, tag)
  let type = 'Function'
  if (isProtoOf(GeneratorFunctionProto, fn)) type = 'GeneratorFunction'
  else if (isProtoOf(AsyncGeneratorFunctionProto, fn)) type = 'AsyncGeneratorFunction'
  else if (isProtoOf(AsyncFunctionProto, fn)) type = 'AsyncFunction'
  let base = `[${type}`
  if (constructor === null) base += ' (null prototype)'
  const name = functionName(fn)
  base += name === '' ? ' (anonymous)' : `: ${name}`
  base += ']'
  if (constructor !== type && constructor !== null) base += ` ${constructor}`
  if (tag !== '' && constructor !== tag) base += ` [${tag}]`
  return base
}

function getClassBase(fn: object, constructor: string | null, tag: string): string {
  let base = `class ${functionName(fn) || '(anonymous)'}`
  if (constructor !== 'Function' && constructor !== null) base += ` [${constructor}]`
  if (tag !== '' && constructor !== tag) base += ` [${tag}]`
  if (constructor === null) {
    base += ' extends [null prototype]'
  } else {
    const parent = getProto(fn)
    const parentName = typeof parent === 'function' ? functionName(parent) : ''
    if (parentName !== '') base += ` extends ${parentName}`
  }
  return `[${base}]`
}

function regexpFlags(re: object): string {
  let flags = ''
  for (let i = 0; i < REGEXP_FLAGS.length; i++) {
    if (tryCall(REGEXP_FLAGS[i][1], re) === true) flags += REGEXP_FLAGS[i][0]
  }
  return flags
}

function isError(value: object): boolean {
  if (errorIsError !== undefined && errorIsError(value)) return true
  return isProtoOf(ErrorProto, value)
}

function isWeak(has: (self: unknown, key: WeakKey) => boolean, value: object): boolean {
  try {
    has(value, ErrorProto)
    return true
  } catch {
    return false
  }
}

function isArgumentsObject(value: object): boolean {
  const length = getOwnDesc(value, 'length')
  return (
    length !== undefined &&
    !length.enumerable &&
    hasOwn(value, 'callee') &&
    hasOwn(value, Symbol.iterator)
  )
}

/**
 * `Name: message` like Error.prototype.toString(), with the constructor added
 * like Node's improveStack(). Removes keys already shown in the header and adds
 * `cause` / `errors`, which Node always shows.
 */
function errorText(err: object, constructor: string | null, tag: string, keys: PropertyKey[]): string {
  let rawName: unknown
  let rawMessage: unknown
  if (DOMExceptionProto !== undefined && isProtoOf(DOMExceptionProto, err)) {
    // Native getters; safe to call.
    rawName = tryCall(domExceptionName, err)
    rawMessage = tryCall(domExceptionMessage, err)
  } else {
    rawName = safeGet(err, 'name')
    rawMessage = safeGet(err, 'message')
  }
  const name = rawName === undefined || rawName === FAIL ? 'Error' : safeString(rawName)
  const message = rawMessage === undefined || rawMessage === FAIL ? '' : safeString(rawMessage)
  let text = name === '' ? message : message === '' ? name : `${name}: ${message}`

  const len = name.length
  if (constructor === null || (name.endsWith('Error') && (text.length === len || text[len] === ':'))) {
    const prefix = getPrefix(constructor, tag, 'Error').slice(0, -1)
    if (name !== prefix) {
      if (prefix.includes(name)) text = len === 0 ? `${prefix}: ${text}` : prefix + text.slice(len)
      else text = `${prefix} [${name}]${text.slice(len)}`
    }
  }

  const stackIndex = indexOfKey(keys, 'stack')
  if (stackIndex !== -1) keys.splice(stackIndex, 1)
  const names: PropertyKey[] = ['name', 'message']
  for (let i = 0; i < names.length; i++) {
    const index = indexOfKey(keys, names[i])
    const own = ownValue(err, names[i])
    if (index !== -1 && typeof own === 'string' && text.includes(own)) keys.splice(index, 1)
  }
  if (getOwnDesc(err, 'cause') !== undefined && indexOfKey(keys, 'cause') === -1) keys.push('cause')
  const errors = ownValue(err, 'errors')
  if (isArray(errors) && indexOfKey(keys, 'errors') === -1) keys.push('errors')
  return text
}

// ---------------------------------------------------------------------------
// console.log placeholders

const PLACEHOLDERS = [115, 100, 105, 102, 106, 111, 79, 99] // s d i f j o O c

function formatPlaceholder(ctx: Ctx, code: number, arg: unknown): void {
  switch (code) {
    case 115: // %s
      if (typeof arg === 'string') emitRaw(ctx, arg)
      else if ((typeof arg === 'object' && arg !== null) || typeof arg === 'function') {
        const depth = ctx.depth
        ctx.depth = 0
        try {
          formatValue(ctx, arg, 0)
        } finally {
          ctx.depth = depth
        }
      } else emit(ctx, primitiveText(arg), 'plain')
      return
    case 100: // %d
      emit(ctx, typeof arg === 'bigint' ? `${arg}n` : formatNumber(coerce(arg, Number)), 'number')
      return
    case 105: // %i
      emit(ctx, typeof arg === 'bigint' ? `${arg}n` : formatNumber(coerce(arg, parseInt)), 'number')
      return
    case 102: // %f
      emit(ctx, formatNumber(coerce(arg, parseFloat)), 'number')
      return
    case 106: // %j
      formatJson(ctx, arg)
      return
    case 111: // %o
    case 79: // %O
      formatValue(ctx, arg, 0)
      return
    // %c (CSS) consumes its argument and prints nothing.
  }
}

function coerce(arg: unknown, fn: (value: never) => number): number {
  if (typeof arg === 'symbol') return NaN
  try {
    return fn(arg as never)
  } catch {
    return NaN
  }
}

let circularJsonMessage: string | undefined

function formatJson(ctx: Ctx, arg: unknown): void {
  try {
    const json = JSON.stringify(arg)
    emit(ctx, json === undefined ? 'undefined' : json, 'plain')
  } catch (err) {
    if (circularJsonMessage === undefined) {
      try {
        const circular: Record<string, unknown> = {}
        circular.self = circular
        JSON.stringify(circular)
      } catch (circularErr) {
        circularJsonMessage = firstLine(circularErr)
      }
    }
    if (firstLine(err) === circularJsonMessage) emit(ctx, '[Circular]', 'plain')
    else formatValue(ctx, arg, 0)
  }
}

function firstLine(err: unknown): string {
  if (typeof err !== 'object' || err === null) return ''
  const message = safeGet(err, 'message')
  return typeof message === 'string' ? message.split('\n', 1)[0] : ''
}
