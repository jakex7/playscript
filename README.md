# Playscript

A small JavaScript / TypeScript playground. Code is on the left; results are on the right,
**on the same line number** as the code that produced them.

```
1  const a = 1                 1
2  a                           2  1
3                              3
4  typeof eval('"sada"')       4  'string'
```

## Run

```sh
pnpm install
pnpm dev        # http://localhost:5173
pnpm test       # unit tests (compiler, formatter, output)
pnpm build      # type-check + production build into dist/
```

## How it works

- **Editor:** two Monaco editors with the same font, line height and padding. Folding and word
  wrap are off and vertical scroll is synced, so line N always faces line N. If a widget adds
  space between code lines (for example F8 error navigation), the output gets the same space.
- **TypeScript:** Monaco shows type errors (types match the runtime: ES module + Web Worker, no DOM).
  Before a run, [Sucrase](https://github.com/alangpierce/sucrase) removes the types. Sucrase keeps
  line numbers unchanged.
- **Instrumentation** (`src/compile/compile.ts`): acorn parses the JS. Each top-level expression
  statement `expr` becomes `__ps_v(line, (expr));`. Each `console.x(...)` call becomes
  `__ps_c(line, console).x(...)`, so a user-defined `console` still works. The hook names get a
  suffix if the code already uses them. No newlines are added, so stack-trace lines equal source
  lines. A value shows on the line where its expression (with outer parentheses) ends.
- **Runtime** (`src/runtime/runner.worker.ts`): every run uses a new module Web Worker (clean state).
  The code is imported from a blob URL, so top-level `await` works. Each output entry is sent at
  once, so output before an infinite loop is kept.
  Uncaught errors show in red on the line from their stack trace. If the worker stops responding
  for 3 s (for example an infinite loop), it is terminated.
- **Formatting** (`src/runtime/inspect.ts`): a Node `util.inspect`-style, single-line formatter.
  Promises always show as `Promise { <pending> }`.
- **While you type**, old results follow their code (Monaco decorations track each line) until
  the next run replaces them. With a syntax error, the old results stay, dimmed.
- **Auto-run** 300 ms after you stop typing, or press <kbd>⌘/Ctrl</kbd>+<kbd>Enter</kbd>.
  Code, language and pane size are saved in `localStorage`.

## Limits

- No `import` of packages.
- No DOM (`document`, `window`): the code runs in a Web Worker.
- Only top-level expression statements show a value; declarations do not.
- At most 5000 output entries per run, 100 per line (then `… +N more`), 2000 characters per line.
  If code blocks forever right after heavy output, the `+N more` count can be lower than the real one.
- U+2028/U+2029 characters are removed from the code, because JS and Monaco count lines differently
  with them. Use the `\u2028` escape in strings instead.
