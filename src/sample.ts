import type { Lang } from './compile/compile'

function sample(lang: Lang) {
  const stringType = lang === 'ts' ? ': string' : ''
  const numberType = lang === 'ts' ? ': number' : ''
  return `// Results show on the same line as the code that produces them.
const a = 1
a

typeof eval('"sada"')

const user = { name: 'Ada', langs: ['ts', 'js'] }
user

const nums = [1, 2, 3]
nums.map((n) => n * 2)

for (const n of nums) {
  console.log('n =', n)
}

function greet(name${stringType})${stringType} {
  return \`Hello, \${name}!\`
}
greet('world')

const sleep = (ms${numberType}) => new Promise((resolve) => setTimeout(resolve, ms))
await sleep(300)
'done after 300 ms'
`
}

const samples = { ts: sample('ts'), js: sample('js') }

export function codeForLanguage(code: string | null, lang: Lang) {
  if (code === null || code === samples.ts || code === samples.js) return samples[lang]
  return code
}
