export const DEFAULT_CODE = `// Results show on the same line as the code that produces them.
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

function greet(name: string): string {
  return \`Hello, \${name}!\`
}
greet('world')

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
await sleep(300)
'done after 300 ms'
`
