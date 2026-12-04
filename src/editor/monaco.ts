import * as monaco from 'monaco-editor/editor'
import 'monaco-editor/features/register.all'
import 'monaco-editor/languages/definitions/javascript/register'
import 'monaco-editor/languages/definitions/typescript/register'
import * as ts from 'monaco-editor/languages/features/typescript/register'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import TsWorker from 'monaco-editor/languages/features/typescript/ts.worker?worker'

self.MonacoEnvironment = {
  getWorker(_workerId, label) {
    return label === 'typescript' || label === 'javascript' ? new TsWorker() : new EditorWorker()
  },
}

// Match the runtime: an ES module (top-level await) in a Web Worker (no DOM).
const compilerOptions: ts.CompilerOptions = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleDetection: 3, // "force": every file is a module
  lib: ['lib.esnext.d.ts', 'lib.webworker.d.ts'],
  strict: true,
  allowNonTsExtensions: true,
  allowJs: true,
  noEmit: true,
}
ts.typescriptDefaults.setCompilerOptions(compilerOptions)
ts.javascriptDefaults.setCompilerOptions({ ...compilerOptions, checkJs: false })

// Colors close to the Dracula palette (dark) and its Alucard variant (light).
monaco.editor.defineTheme('playscript-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: '', foreground: 'f8f8f2' },
    { token: 'keyword', foreground: 'ff79c6' },
    { token: 'identifier', foreground: '50fa7b' },
    { token: 'type.identifier', foreground: '8be9fd', fontStyle: 'italic' },
    { token: 'number', foreground: 'bd93f9' },
    { token: 'string', foreground: 'f1fa8c' },
    { token: 'string.escape', foreground: 'ff79c6' },
    { token: 'regexp', foreground: 'ff5555' },
    { token: 'comment', foreground: '6272a4', fontStyle: 'italic' },
    { token: 'delimiter', foreground: 'f8f8f2' },
    { token: 'operator', foreground: 'ff79c6' },
  ],
  colors: {
    'editor.background': '#282a36',
    'editor.foreground': '#f8f8f2',
    'editorLineNumber.foreground': '#6272a4',
    'editorLineNumber.activeForeground': '#f8f8f2',
    'editor.lineHighlightBackground': '#44475a55',
    'editor.selectionBackground': '#44475a',
    'editorCursor.foreground': '#f8f8f2',
    'editorWidget.background': '#21222c',
    'editorIndentGuide.background1': '#3b3d4d',
  },
})

monaco.editor.defineTheme('playscript-light', {
  base: 'vs',
  inherit: true,
  rules: [
    { token: '', foreground: '1f1f1f' },
    { token: 'keyword', foreground: 'a3144d' },
    { token: 'identifier', foreground: '14710a' },
    { token: 'type.identifier', foreground: '036a96', fontStyle: 'italic' },
    { token: 'number', foreground: '644ac9' },
    { token: 'string', foreground: '846e15' },
    { token: 'string.escape', foreground: 'a3144d' },
    { token: 'regexp', foreground: 'cb3a2a' },
    { token: 'comment', foreground: '635d97', fontStyle: 'italic' },
    { token: 'delimiter', foreground: '1f1f1f' },
    { token: 'operator', foreground: 'a3144d' },
  ],
  colors: {
    'editor.background': '#fffbeb',
    'editor.foreground': '#1f1f1f',
    'editorLineNumber.foreground': '#9a9781',
    'editorLineNumber.activeForeground': '#1f1f1f',
    'editor.lineHighlightBackground': '#cfcfde55',
    'editor.selectionBackground': '#cfcfde',
    'editorCursor.foreground': '#1f1f1f',
    'editorWidget.background': '#f5f0dc',
    'editorIndentGuide.background1': '#e6e0c8',
  },
})

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)')
const applyTheme = () => monaco.editor.setTheme(darkQuery.matches ? 'playscript-dark' : 'playscript-light')
applyTheme()
darkQuery.addEventListener('change', applyTheme)

export { monaco }

if (import.meta.env.DEV) {
  // Handy for debugging in DevTools.
  ;(window as unknown as { monaco: typeof monaco }).monaco = monaco
}
