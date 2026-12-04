import { describe, it, expect } from 'vitest'
import { formatLogArgs, inspect } from './inspect'
import type { Token } from './protocol'

const text = (tokens: Token[]): string => tokens.map((t) => t.text).join('')
const s = (value: unknown): string => text(inspect(value))
const log = (...args: unknown[]): string => text(formatLogArgs(args))
const kindOf = (tokens: Token[], tokenText: string) => tokens.find((t) => t.text === tokenText)?.kind

const LINE_BREAK_RE = /[\n\r\u2028\u2029]/

describe('inspect: primitives', () => {
  it('formats strings with Node quoting rules', () => {
    expect(s('abc')).toBe("'abc'")
    expect(s('')).toBe("''")
    expect(s("it's")).toBe(`"it's"`)
    expect(s(`it's "x"`)).toBe('`it\'s "x"`')
    expect(s(`it's "x" \`y\``)).toBe(`'it\\'s "x" \`y\`'`)
    expect(s('a\\b')).toBe("'a\\\\b'")
  })

  it('escapes control characters and line separators in strings', () => {
    expect(s('a\nb\tc\rd\x01\x7f\u2028\u2029')).toBe("'a\\nb\\tc\\rd\\x01\\x7F\\u2028\\u2029'")
    expect(s('\ud83d')).toBe("'\\ud83d'")
    expect(s('😀')).toBe("'😀'")
  })

  it('truncates long strings', () => {
    const tokens = inspect('a'.repeat(10_003))
    expect(text(tokens)).toBe(`'${'a'.repeat(10_000)}'... 3 more characters`)
    expect(tokens).toEqual([
      { text: `'${'a'.repeat(10_000)}'`, kind: 'string' },
      { text: '... 3 more characters', kind: 'dim' },
    ])
    expect(s('a'.repeat(10_001))).toMatch(/'\.\.\. 1 more character$/)
  })

  it('formats numbers and bigints', () => {
    expect(s(42)).toBe('42')
    expect(s(1.5)).toBe('1.5')
    expect(s(-0)).toBe('-0')
    expect(s(0)).toBe('0')
    expect(s(NaN)).toBe('NaN')
    expect(s(Infinity)).toBe('Infinity')
    expect(s(-Infinity)).toBe('-Infinity')
    expect(s(10n)).toBe('10n')
    for (const value of [42, -0, NaN, Infinity, 10n]) expect(inspect(value)[0].kind).toBe('number')
  })

  it('formats keywords and symbols', () => {
    expect(s(true)).toBe('true')
    expect(s(false)).toBe('false')
    expect(s(null)).toBe('null')
    expect(s(undefined)).toBe('undefined')
    for (const value of [true, false, null, undefined]) expect(inspect(value)[0].kind).toBe('keyword')
    expect(s(Symbol('desc'))).toBe('Symbol(desc)')
    expect(s(Symbol())).toBe('Symbol()')
    expect(inspect(Symbol('x'))).toEqual([{ text: 'Symbol(x)', kind: 'symbol' }])
  })
})

describe('inspect: functions', () => {
  it('formats functions and classes', () => {
    function foo() {}
    class Foo {}
    class Bar extends Foo {}
    expect(s(foo)).toBe('[Function: foo]')
    expect(s(() => {})).toBe('[Function (anonymous)]')
    expect(s(Foo)).toBe('[class Foo]')
    expect(s(Bar)).toBe('[class Bar extends Foo]')
    expect(s(class {})).toBe('[class (anonymous)]')
    expect(s(async function af() {})).toBe('[AsyncFunction: af]')
    expect(s(async () => {})).toBe('[AsyncFunction (anonymous)]')
    expect(s(function* g() {})).toBe('[GeneratorFunction: g]')
    expect(s(async function* ag() {})).toBe('[AsyncGeneratorFunction: ag]')
    expect(s(foo.bind(null))).toBe('[Function: bound foo]')
    expect(s({ class() {} }.class)).toBe('[Function: class]')
    expect(inspect(foo)).toEqual([{ text: '[Function: foo]', kind: 'special' }])
  })

  it('appends own enumerable properties', () => {
    expect(s(Object.assign(function f() {}, { a: 1 }))).toBe('[Function: f] { a: 1 }')
    class S {
      static x = 1
    }
    expect(s(S)).toBe('[class S] { x: 1 }')
  })

  it('handles null-prototype functions', () => {
    expect(s(Object.setPrototypeOf(function f() {}, null))).toBe('[Function (null prototype): f]')
  })
})

describe('inspect: arrays', () => {
  it('formats arrays', () => {
    expect(s([1, 2, 3])).toBe('[ 1, 2, 3 ]')
    expect(s([])).toBe('[]')
    expect(s(['a', [true, null]])).toBe("[ 'a', [ true, null ] ]")
  })

  it('shows holes', () => {
    expect(s([1, , , 4, ,])).toBe('[ 1, <2 empty items>, 4, <1 empty item> ]')
    const sparse: number[] = []
    sparse[5] = 1
    expect(s(sparse)).toBe('[ <5 empty items>, 1 ]')
    expect(s(new Array(3))).toBe('[ <3 empty items> ]')
    const huge: number[] = []
    huge[1e9] = 1
    expect(s(huge)).toBe('[ <1000000000 empty items>, 1 ]')
    expect(kindOf(inspect(new Array(3)), '<3 empty items>')).toBe('dim')
  })

  it('limits to 100 items', () => {
    const tokens = inspect(Array.from({ length: 102 }, (_, i) => i))
    expect(text(tokens)).toMatch(/^\[ 0, 1, 2, .*, 98, 99, \.\.\. 2 more items \]$/)
    expect(kindOf(tokens, '... 2 more items')).toBe('dim')
    expect(s(Array.from({ length: 101 }, () => 0))).toMatch(/, 0, \.\.\. 1 more item \]$/)
    expect(s(new Array(1_000_000).fill(7))).toMatch(/, 7, \.\.\. 999900 more items \]$/)
  })

  it('appends extra non-index properties', () => {
    expect(s(Object.assign([1, 2], { foo: 'bar' }))).toBe("[ 1, 2, foo: 'bar' ]")
    expect(s(Object.assign([], { foo: 1 }))).toBe('[ foo: 1 ]')
  })

  it('names array subclasses', () => {
    class MyArr extends Array {}
    expect(s(MyArr.from([1, 2]))).toBe('MyArr(2) [ 1, 2 ]')
  })

  it('formats arguments objects', () => {
    const args = (function (..._rest: unknown[]) {
      return arguments
    })(1, 'a')
    expect(s(args)).toBe("[Arguments] [ 1, 'a' ]")
  })
})

describe('inspect: objects', () => {
  it('formats plain objects', () => {
    expect(s({})).toBe('{}')
    expect(s({ a: 1, 'b-c': 2, [Symbol('s')]: 3 })).toBe("{ a: 1, 'b-c': 2, [Symbol(s)]: 3 }")
    expect(s({ $d: 1, _e: 2, ä: 3, 1: 4 })).toBe("{ '1': 4, '$d': 1, _e: 2, 'ä': 3 }")
    expect(s({ 'it\'s': 1, 'a\nb': 2 })).toBe(`{ "it's": 1, 'a\\nb': 2 }`)
    expect(s(JSON.parse('{"__proto__": 1}'))).toBe("{ ['__proto__']: 1 }")
  })

  it('formats class instances', () => {
    class Foo {
      x = 1
    }
    class Empty {}
    expect(s(new Foo())).toBe('Foo { x: 1 }')
    expect(s(new Empty())).toBe('Empty {}')
  })

  it('formats null-prototype objects', () => {
    expect(s(Object.assign(Object.create(null), { a: 1 }))).toBe('[Object: null prototype] { a: 1 }')
    expect(s(Object.create(null))).toBe('[Object: null prototype] {}')
  })

  it('shows only own enumerable properties', () => {
    const obj = Object.create({ inherited: 1 })
    obj.own = 2
    Object.defineProperty(obj, 'hidden', { value: 3, enumerable: false })
    Object.defineProperty(obj, Symbol('hiddenSym'), { value: 4, enumerable: false })
    expect(s(obj)).toBe('{ own: 2 }')
  })

  it('limits to 100 properties', () => {
    const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, i]))
    expect(s(many(101))).toMatch(/, k99: 99, \.\.\. 1 more property \}$/)
    expect(s(many(102))).toMatch(/, k99: 99, \.\.\. 2 more properties \}$/)
    expect(s(many(100))).toMatch(/, k99: 99 \}$/)
  })

  it('formats Symbol.toStringTag', () => {
    class Foo {}
    Object.defineProperty(Foo.prototype, Symbol.toStringTag, { value: 'Tag' })
    expect(s(new Foo())).toBe('Foo [Tag] {}')
    expect(s((function* () {})())).toBe('Object [Generator] {}')
    expect(s({ [Symbol.toStringTag]: 'T' })).toBe("{ [Symbol(Symbol.toStringTag)]: 'T' }")
  })
})

describe('inspect: collections', () => {
  it('formats Map and Set', () => {
    expect(
      s(
        new Map<unknown, unknown>([
          ['a', 1],
          ['b', 2],
        ]),
      ),
    ).toBe("Map(2) { 'a' => 1, 'b' => 2 }")
    expect(s(new Set([1, 2]))).toBe('Set(2) { 1, 2 }')
    expect(s(new Map())).toBe('Map(0) {}')
    expect(s(new Set())).toBe('Set(0) {}')
    expect(s(new Map([[{ a: 1 }, [1]]]))).toBe('Map(1) { { a: 1 } => [ 1 ] }')
    expect(s(Object.assign(new Set([1]), { x: 2 }))).toBe('Set(1) { 1, x: 2 }')
    expect(s(new Set(Array.from({ length: 102 }, (_, i) => i)))).toMatch(/, 99, \.\.\. 2 more items \}$/)
  })

  it('names Map and Set subclasses', () => {
    class M extends Map {}
    expect(s(new M())).toBe('M(0) [Map] {}')
  })

  it('formats weak collections', () => {
    expect(s(new WeakMap())).toBe('WeakMap { <items unknown> }')
    expect(s(new WeakSet())).toBe('WeakSet { <items unknown> }')
    expect(s(new WeakRef({ a: 1 }))).toBe('WeakRef { { a: 1 } }')
  })
})

describe('inspect: built-in objects', () => {
  it('formats dates', () => {
    const tokens = inspect(new Date(Date.UTC(2024, 0, 1)))
    expect(tokens).toEqual([{ text: '2024-01-01T00:00:00.000Z', kind: 'special' }])
    expect(s(new Date(NaN))).toBe('Invalid Date')
    expect(s(Object.assign(new Date(0), { a: 1 }))).toBe('1970-01-01T00:00:00.000Z { a: 1 }')
  })

  it('formats regular expressions', () => {
    expect(inspect(/a+/gi)).toEqual([{ text: '/a+/gi', kind: 'special' }])
    expect(s(new RegExp('a/b\n', 'dsuy'))).toBe('/a\\/b\\n/dsuy')
    expect(s(Object.assign(/x/, { y: 1 }))).toBe('/x/ { y: 1 }')
  })

  it('formats promises', () => {
    const tokens = inspect(Promise.resolve(1))
    expect(text(tokens)).toBe('Promise { <pending> }')
    expect(kindOf(tokens, '<pending>')).toBe('special')
  })

  it('formats typed arrays and buffers', () => {
    expect(s(new Uint8Array([1, 2, 3]))).toBe('Uint8Array(3) [ 1, 2, 3 ]')
    expect(s(new Float64Array([-0, 1.5]))).toBe('Float64Array(2) [ -0, 1.5 ]')
    expect(s(new BigInt64Array([1n]))).toBe('BigInt64Array(1) [ 1n ]')
    expect(s(new Float32Array(0))).toBe('Float32Array(0) []')
    expect(s(new Uint8Array(200))).toMatch(/, 0, \.\.\. 100 more items \]$/)
    class B extends Uint8Array {}
    expect(s(new B(2))).toBe('B(2) [Uint8Array] [ 0, 0 ]')
    expect(s(new ArrayBuffer(8))).toBe('ArrayBuffer { byteLength: 8 }')
    expect(s(new DataView(new ArrayBuffer(4), 1))).toBe(
      'DataView { byteLength: 3, byteOffset: 1, buffer: ArrayBuffer { byteLength: 4 } }',
    )
  })

  it('formats boxed primitives', () => {
    expect(s(new Number(3))).toBe('[Number: 3]')
    expect(s(new String('x'))).toBe("[String: 'x']")
    expect(s(new Boolean(true))).toBe('[Boolean: true]')
    expect(s(Object(1n))).toBe('[BigInt: 1n]')
    expect(s(Object(Symbol('q')))).toBe('[Symbol: Symbol(q)]')
    expect(s(Object.assign(new Number(3), { a: 1 }))).toBe('[Number: 3] { a: 1 }')
    expect(s(Object.assign(new String('ab'), { x: 1 }))).toBe("[String: 'ab'] { x: 1 }")
  })
})

describe('inspect: errors', () => {
  it('formats top-level errors as name: message', () => {
    expect(s(new Error('boom'))).toBe('Error: boom')
    expect(s(new TypeError('x'))).toBe('TypeError: x')
    expect(s(new Error(''))).toBe('Error')
    expect(s(new Error('a\nb'))).toBe('Error: a\\nb')
    expect(inspect(new Error('boom'))[0].kind).toBe('special')
  })

  it('wraps nested errors in brackets', () => {
    expect(s([new Error('x')])).toBe('[ [Error: x] ]')
    expect(s({ e: new RangeError('r') })).toBe('{ e: [RangeError: r] }')
  })

  it('respects subclass names', () => {
    class ValidationError extends Error {}
    class MyErr extends Error {}
    class HttpError extends Error {
      constructor(message: string) {
        super(message)
        this.name = 'HttpError'
      }
    }
    expect(s(new ValidationError('q'))).toBe('ValidationError: q')
    expect(s(new MyErr('q'))).toBe('MyErr [Error]: q')
    expect(s(new HttpError('m'))).toBe('HttpError: m')
    expect(s(Object.assign(new Error('m'), { name: 'Custom' }))).toBe('Custom: m')
  })

  it('appends cause and extra properties', () => {
    expect(s(new Error('a', { cause: new Error('b') }))).toBe('Error: a { [cause]: [Error: b] }')
    expect(s(new Error('a', { cause: 'why' }))).toBe("Error: a { [cause]: 'why' }")
    expect(s(Object.assign(new Error('a'), { code: 1 }))).toBe('Error: a { code: 1 }')
    expect(s([Object.assign(new Error('a'), { code: 1 })])).toBe('[ [Error: a] { code: 1 } ]')
    expect(s(new AggregateError([new Error('e1')], 'agg'))).toBe('AggregateError: agg { [errors]: [ [Error: e1] ] }')
  })
})

describe('inspect: depth and cycles', () => {
  it('limits depth to 2 like Node', () => {
    class Foo {
      x = 1
    }
    expect(s({ a: { b: { c: { d: 1 } } } })).toBe('{ a: { b: { c: [Object] } } }')
    expect(s({ a: { b: { c: {} } } })).toBe('{ a: { b: { c: {} } } }')
    expect(s([[[[1]]]])).toBe('[ [ [ [Array] ] ] ]')
    expect(s([[[[]]]])).toBe('[ [ [ [] ] ] ]')
    expect(s({ a: { b: { c: new Map([[1, 2]]) } } })).toBe('{ a: { b: { c: [Map] } } }')
    expect(s({ a: { b: { c: new Foo() } } })).toBe('{ a: { b: { c: [Foo] } } }')
    expect(s({ a: { b: { c: Object.create(null) } } })).toBe('{ a: { b: { c: [Object: null prototype] {} } } }')
    expect(s({ a: { b: { c: function f() {} } } })).toBe('{ a: { b: { c: [Function: f] } } }')
    expect(kindOf(inspect({ a: { b: { c: { d: 1 } } } }), '[Object]')).toBe('special')
  })

  it('marks circular references', () => {
    const obj: Record<string, unknown> = { a: 1 }
    obj.self = obj
    expect(s(obj)).toBe('<ref *1> { a: 1, self: [Circular *1] }')
    expect(kindOf(inspect(obj), '[Circular *1]')).toBe('special')

    const arr: unknown[] = []
    arr.push(arr)
    expect(s(arr)).toBe('<ref *1> [ [Circular *1] ]')

    const a: Record<string, unknown> = {}
    const b = { a }
    a.b = b
    expect(s(a)).toBe('<ref *1> { b: { a: [Circular *1] } }')

    const inner: Record<string, unknown> = { name: 'inner' }
    inner.me = inner
    expect(s({ inner })).toBe("{ inner: <ref *1> { name: 'inner', me: [Circular *1] } }")

    const shared = { x: 1 }
    expect(s({ p: shared, q: shared })).toBe('{ p: { x: 1 }, q: { x: 1 } }')
  })
})

describe('inspect: tokens', () => {
  it('merges adjacent tokens of the same kind', () => {
    expect(inspect({ a: 1 })).toEqual([
      { text: '{ ', kind: 'plain' },
      { text: 'a', kind: 'key' },
      { text: ': ', kind: 'plain' },
      { text: '1', kind: 'number' },
      { text: ' }', kind: 'plain' },
    ])
    expect(inspect([[]])).toEqual([{ text: '[ [] ]', kind: 'plain' }])
    const tokens = inspect({ a: [1, 'x', { b: null }], m: new Map([[1, 2]]), e: new Error('x') })
    for (let i = 1; i < tokens.length; i++) expect(tokens[i].kind).not.toBe(tokens[i - 1].kind)
    expect(tokens.every((t) => t.text !== '')).toBe(true)
  })

  it('assigns kinds', () => {
    expect(inspect('a')).toEqual([{ text: "'a'", kind: 'string' }])
    const tokens = inspect({ key: 'v', 'q-k': true, [Symbol('s')]: undefined, f() {} })
    expect(kindOf(tokens, 'key')).toBe('key')
    expect(kindOf(tokens, "'q-k'")).toBe('key')
    expect(kindOf(tokens, "'v'")).toBe('string')
    expect(kindOf(tokens, 'true')).toBe('keyword')
    expect(kindOf(tokens, 'Symbol(s)')).toBe('symbol')
    expect(kindOf(tokens, '[Function: f]')).toBe('special')
  })
})

describe('inspect: robustness', () => {
  it('never invokes accessors', () => {
    let calls = 0
    const obj = {
      get a() {
        calls++
        return 1
      },
      set b(_v: unknown) {
        calls++
      },
      get c() {
        calls++
        return 1
      },
      set c(_v: unknown) {
        calls++
      },
    }
    expect(s(obj)).toBe('{ a: [Getter], b: [Setter], c: [Getter/Setter] }')
    expect(kindOf(inspect(obj), '[Getter]')).toBe('special')

    const arr = [1]
    Object.defineProperty(arr, 1, { get: () => calls++, enumerable: true })
    expect(s(arr)).toBe('[ 1, [Getter] ]')

    class Tagged {
      get [Symbol.toStringTag]() {
        calls++
        return 'Tag'
      }
    }
    expect(s(new Tagged())).toBe('Tagged {}')

    const err = new Error('x')
    Object.defineProperty(err, 'message', {
      get() {
        calls++
        return 'y'
      },
    })
    expect(s(err)).toBe('Error')

    class NamedByGetter {
      static get name() {
        calls++
        return 'X'
      }
    }
    s(new NamedByGetter())
    s(NamedByGetter)
    formatLogArgs([obj, '%s', obj])
    expect(calls).toBe(0)
  })

  it('never throws on hostile values', () => {
    const throwing = {
      get boom() {
        throw new Error('getter')
      },
    }
    expect(s(throwing)).toBe('{ boom: [Getter] }')

    const { proxy, revoke } = Proxy.revocable({}, {})
    revoke()
    expect(s(proxy)).toBe('<Revoked Proxy>')
    expect(s({ p: proxy })).toBe('{ p: <Revoked Proxy> }')
    const fnProxy = Proxy.revocable(function f() {}, {})
    fnProxy.revoke()
    expect(() => s(fnProxy.proxy)).not.toThrow()

    const badToString = {
      toString() {
        throw new Error('toString')
      },
      valueOf() {
        throw new Error('valueOf')
      },
      [Symbol.toPrimitive]() {
        throw new Error('toPrimitive')
      },
    }
    expect(s(badToString)).toBe(
      '{ toString: [Function: toString], valueOf: [Function: valueOf], [Symbol(Symbol.toPrimitive)]: [Function: [Symbol.toPrimitive]] }',
    )

    const trap = () => {
      throw new Error('trap')
    }
    const hostile = new Proxy(
      {},
      { get: trap, has: trap, ownKeys: trap, getOwnPropertyDescriptor: trap, getPrototypeOf: trap },
    )
    expect(text(inspect(hostile))).toBe('[object]')
    expect(s([hostile])).toBe('[ [object] ]')

    const badError = new Error('x')
    Object.defineProperty(badError, 'name', {
      get() {
        throw new Error('name')
      },
    })
    expect(() => s(badError)).not.toThrow()

    const values = [throwing, proxy, fnProxy.proxy, badToString, hostile, badError]
    for (const value of values) {
      expect(() => inspect(value)).not.toThrow()
      expect(() => formatLogArgs([value])).not.toThrow()
      expect(() => formatLogArgs(['%s %d %i %f %j %o %O %c', value, value, value, value, value, value, value, value])).not.toThrow()
    }
  })

  it('never outputs line breaks', () => {
    const fn = function () {}
    Object.defineProperty(fn, 'name', { value: 'a\nb' })
    class Multi {
      method() {
        return 1
      }
    }
    Object.defineProperty(Multi, 'name', { value: 'M\r\nN' })
    const err = new Error('line1\nline2\u2028line3')
    err.name = 'Bad\nName'
    const nasty: unknown[] = [
      'a\nb\rc\u2028d\u2029e',
      Symbol('x\ny'),
      { 'k\ny': 'v\u2028', [Symbol('s\n')]: 1 },
      new Map([['a\n', 'b\r']]),
      new Set(['\u2029']),
      new RegExp('\n\u2028'),
      err,
      [err],
      fn,
      Multi,
      new Multi(),
      { [Symbol.toStringTag]: 'T\nT' },
      new Error('m', { cause: '\n' }),
      new String('\n'),
      '\x85\x00',
    ]
    for (const value of nasty) {
      expect(text(inspect(value))).not.toMatch(LINE_BREAK_RE)
      expect(log(value)).not.toMatch(LINE_BREAK_RE)
      expect(log('%s|%o|%j', value, value, value)).not.toMatch(LINE_BREAK_RE)
    }
    expect(s(fn)).toBe('[Function: a\\nb]')
    expect(log('%j', '\u2028')).toBe('"\\u2028"')
  })

  it('caps very large output', () => {
    const big = Array.from({ length: 100 }, () => 'x'.repeat(10_000))
    const out = s(big)
    expect(out.length).toBeLessThan(150_000)
    expect(out).toMatch(/, \.\.\. \]$/)
  })
})

describe('formatLogArgs', () => {
  it('joins arguments with spaces and prints strings raw', () => {
    expect(formatLogArgs(['hello', 'world'])).toEqual([{ text: 'hello world', kind: 'plain' }])
    expect(log('x', 1, { a: 'b' })).toBe("x 1 { a: 'b' }")
    expect(log(1, 'two')).toBe('1 two')
    expect(log()).toBe('')
    expect(formatLogArgs([])).toEqual([])
    expect(log(new Error('e'))).toBe('Error: e')
    expect(kindOf(formatLogArgs(['x', 1]), '1')).toBe('number')
  })

  it('escapes line breaks and control characters in raw strings', () => {
    expect(log('a\nb\tc\rd')).toBe('a\\nb\\tc\\rd')
    expect(log('a\u2028b')).toBe('a\\u2028b')
    expect(log("it's \\ fine")).toBe("it's \\ fine")
  })

  it('supports printf-style substitution', () => {
    expect(log('%s is %d years', 'Bob', 42)).toBe('Bob is 42 years')
    expect(log('%s', -0)).toBe('-0')
    expect(log('%s', 5n)).toBe('5n')
    expect(log('%s', Symbol('x'))).toBe('Symbol(x)')
    expect(log('%s', null)).toBe('null')
    expect(log('%s', { a: { b: 1 } })).toBe('{ a: [Object] }')
    expect(log('%s', [1, [2, [3]]])).toBe('[ 1, [Array] ]')
    expect(log('%d', '42')).toBe('42')
    expect(log('%d', {})).toBe('NaN')
    expect(log('%d', 3n)).toBe('3n')
    expect(log('%i', 42.9)).toBe('42')
    expect(log('%f', '1.5')).toBe('1.5')
    expect(log('%j', { a: 1 })).toBe('{"a":1}')
    expect(log('%j', undefined)).toBe('undefined')
    const circ: Record<string, unknown> = {}
    circ.self = circ
    expect(log('%j', circ)).toBe('[Circular]')
    expect(log('%j', 1n)).toBe('1n')
    expect(log('%o', { a: [1] })).toBe('{ a: [ 1 ] }')
    expect(log('%O', { a: { b: { c: { d: 1 } } } })).toBe('{ a: { b: { c: [Object] } } }')
    expect(log('%c styled', 'color: red')).toBe(' styled')
    expect(log('100%%')).toBe('100%%')
    expect(log('100%% %s', 'x')).toBe('100% x')
    expect(log('%s:%s', 'x')).toBe('x:%s')
    expect(log('a %s', 'b', 'c', 4)).toBe('a b c 4')
    expect(log('%x', 1)).toBe('%x 1')
    expect(log('%s', 'a\nb')).toBe('a\\nb')
  })

  it('assigns kinds to substitutions', () => {
    const tokens = formatLogArgs(['n=%d s=%s o=%o', 5, 'str', { k: 1 }])
    expect(text(tokens)).toBe('n=5 s=str o={ k: 1 }')
    expect(kindOf(tokens, '5')).toBe('number')
    expect(kindOf(tokens, 'k')).toBe('key')
  })
})
