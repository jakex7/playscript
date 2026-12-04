<p align="center">
  <img src="public/favicon.svg" width="96" height="96" alt="PlayScript logo">
</p>

<h1 align="center">PlayScript</h1>

<p align="center">
  A small JavaScript / TypeScript playground.<br>
  Each result shows on the <b>same line</b> as the code that made it.
</p>

<p align="center">
  <a href="https://jakex7.github.io/playscript/"><b>Open the playground →</b></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
    <img alt="PlayScript: TypeScript code on the left, its results on the matching lines on the right" src="docs/screenshot-light.png">
  </picture>
</p>

## Features

- **Line-aligned results.** Values and `console.*` output stay next to their code, also while you edit.
- **TypeScript or JavaScript**, with Monaco type checks, top-level `await` and Node-style value formatting.
- **Isolated runs** in a new Web Worker each time. An infinite loop stops after 3 s.
- **Auto-run** while you type, or press <kbd>⌘/Ctrl</kbd> + <kbd>Enter</kbd>.
- **Dark and light themes** from your system. Your code is saved in the browser.

## Getting started

```sh
pnpm install
pnpm dev      # http://localhost:5173
```

`pnpm test` runs the unit tests. `pnpm build` type-checks and builds into `dist/`.

## How it works

Sucrase removes the types. Then acorn and magic-string wrap each top-level expression and each
`console` call in a hook that knows its line number. No newlines are added, so stack-trace lines
also match source lines. The code runs as an ES module in a Web Worker, and the results pane
mirrors the editor line for line.

<details>
<summary><b>Limits</b></summary>

- No package imports, and no DOM (`document`, `window`), because the code runs in a Web Worker.
- Declarations show nothing. Only expressions and `console.*` calls show output.
- Output is capped at 100 entries per line, 5000 per run and 2000 characters per line.

</details>
