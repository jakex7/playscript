import { codeForLanguage } from '../sample'
import { compile, type CompileError, type Lang } from '../compile/compile'
import type { Entry } from '../runtime/protocol'
import { Runner, TIMEOUT_MS, type RunStatus } from '../runtime/runner'
import { monaco } from './monaco'
import { inspector } from './inspector'
import { renderOutput, type Results } from './output'

type Editor = monaco.editor.IStandaloneCodeEditor

export type StatusKind = 'idle' | 'running' | 'ok' | 'error'
export interface Status {
  kind: StatusKind
  text: string
}

export interface PlaygroundOptions {
  codeElement: HTMLElement
  outputElement: HTMLElement
  code: string
  lang: Lang
  onStatus(status: Status): void
  onCodeChange(code: string): void
}

const AUTO_RUN_DELAY_MS = 300
const MARKER_OWNER = 'playscript-runtime'
const LINE_HEIGHT = 22
const PADDING = 12

// Both editors share every option that affects line height and vertical layout,
// so line N on the left is always at the same height as line N on the right.
const sharedOptions: monaco.editor.IStandaloneEditorConstructionOptions = {
  fontFamily: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
  fontSize: 14,
  lineHeight: LINE_HEIGHT,
  padding: { top: PADDING, bottom: PADDING },
  wordWrap: 'off',
  folding: false,
  codeLens: false,
  glyphMargin: false,
  stickyScroll: { enabled: false },
  minimap: { enabled: false },
  lineNumbersMinChars: 3,
  scrollBeyondLastLine: true,
  overviewRulerLanes: 0,
  overviewRulerBorder: false,
  hideCursorInOverviewRuler: true,
  automaticLayout: true,
  fixedOverflowWidgets: true,
  scrollbar: { useShadows: false, verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
  renderLineHighlightOnlyWhenFocus: true,
}

export class Playground {
  private readonly code: Editor
  private readonly output: Editor
  private readonly outputModel: monaco.editor.ITextModel
  private readonly outputDecorations: monaco.editor.IEditorDecorationsCollection
  /** The code editor's current line, mirrored in the output. */
  private readonly activeLine: monaco.editor.IEditorDecorationsCollection
  private readonly runner: Runner
  private readonly disposables: monaco.IDisposable[] = []
  private readonly options: PlaygroundOptions

  private lang: Lang
  /** Output of the current run, keyed by the line number the code had when it ran. */
  private results: Results = new Map()
  /**
   * Run-time line → id of a decoration in the code model. Monaco moves decorations with
   * every edit, so they tell where that line is now, until the next run replaces the results.
   */
  private anchors = new Map<number, string>()
  private runStatus: RunStatus | undefined
  private truncated = false
  private compileError: CompileError | undefined
  private autoRunTimer: ReturnType<typeof setTimeout> | undefined
  private renderFrame: number | undefined
  private zoneIds: string[] = []
  private expanded?: monaco.editor.IContentWidget
  private expandable = new Map<number, Entry[]>()
  private expandedLine?: number
  private zoneKey = ''
  private zoneTotal = 0

  constructor(options: PlaygroundOptions) {
    this.options = options
    this.lang = options.lang

    this.code = monaco.editor.create(options.codeElement, {
      ...sharedOptions,
      model: createCodeModel(options.code, options.lang),
      tabSize: 2,
      renderLineHighlight: 'line',
      'semanticHighlighting.enabled': false,
      // JS treats U+2028/U+2029 as line breaks but Monaco does not; remove them so lines match.
      unusualLineTerminators: 'auto',
    })

    this.outputModel = monaco.editor.createModel('', 'plaintext')
    this.output = monaco.editor.create(options.outputElement, {
      ...sharedOptions,
      model: this.outputModel,
      readOnly: true,
      domReadOnly: true,
      readOnlyMessage: { value: 'Output is read-only' },
      renderLineHighlight: 'none',
      contextmenu: false,
      occurrencesHighlight: 'off',
      selectionHighlight: false,
      matchBrackets: 'never',
      renderValidationDecorations: 'off',
      links: false,
      hover: { enabled: 'off' },
      quickSuggestions: false,
      guides: { indentation: false },
      unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false, nonBasicASCII: false },
    })
    this.outputDecorations = this.output.createDecorationsCollection()
    this.activeLine = this.output.createDecorationsCollection()

    this.runner = new Runner({
      onReset: () => {
        this.clearResults()
        this.scheduleRender()
      },
      // Entries only arrive while the run is alive, and any edit stops the run, so the code
      // model still matches the run's code here: anchors are created on the right lines.
      onEntries: (entries, dropped) => {
        for (const entry of entries) this.addEntry(entry)
        for (const [line, count] of dropped) this.setDropped(line, count)
        this.scheduleRender()
      },
      onStatus: (status) => {
        this.runStatus = status
        this.scheduleRender()
      },
      onTruncated: () => {
        this.truncated = true
        this.scheduleRender()
      },
    })

    this.syncScroll(this.code, this.output)
    this.syncScroll(this.output, this.code)

    this.disposables.push(
      this.code.onDidChangeModelContent(() => {
        // A new run starts soon. Until then the old results follow their anchors.
        this.runner.stop()
        this.scheduleRender()
        this.options.onCodeChange(this.code.getValue())
        this.scheduleAutoRun()
      }),
      // Widgets such as F8 error navigation or peek views insert view zones in the code
      // editor. Mirror them in the output editor so lines stay aligned.
      this.code.onDidContentSizeChange(() => this.syncViewZones()),
      this.code.onDidChangeCursorSelection(() => this.syncActiveLine()),
      this.output.onMouseUp(({ event, target }) => {
        const line = target.position?.lineNumber
        if (event.leftButton && line && this.expandable.has(line) &&
            target.type === monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS) {
          this.toggleInspector(line)
          return
        }
        const { CONTENT_TEXT, CONTENT_EMPTY, GUTTER_LINE_NUMBERS } = monaco.editor.MouseTargetType
        if (target.type !== CONTENT_TEXT && target.type !== CONTENT_EMPTY && target.type !== GUTTER_LINE_NUMBERS) return
        if (!event.leftButton || !target.position) return
        if (target.type !== GUTTER_LINE_NUMBERS && !this.output.getSelection()?.isEmpty()) return
        this.code.setPosition({ lineNumber: target.position.lineNumber, column: 1 })
      }),
    )

    const runKey = monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter
    this.code.addCommand(runKey, () => this.run())
    this.output.addCommand(runKey, () => this.run())

    this.run()
  }

  run() {
    clearTimeout(this.autoRunTimer)
    const result = compile(this.code.getValue(), this.lang)
    if (!result.ok) {
      // Keep the last good output (dimmed) so it does not flicker while typing.
      this.runner.stop()
      this.compileError = result.error
      this.scheduleRender()
      return
    }
    this.compileError = undefined
    this.runner.run(result.code, result.hooks)
  }

  setLang(lang: Lang) {
    if (lang === this.lang) return
    this.lang = lang
    const old = this.code.getModel()
    // Anchors live in the old model; results come back from the run below.
    this.runner.stop()
    this.clearResults()
    this.code.setModel(createCodeModel(codeForLanguage(this.code.getValue(), lang), lang))
    old?.dispose()
    this.run()
  }

  focus() {
    this.code.focus()
  }

  dispose() {
    this.closeInspector()
    clearTimeout(this.autoRunTimer)
    if (this.renderFrame !== undefined) cancelAnimationFrame(this.renderFrame)
    this.runner.stop()
    for (const d of this.disposables) d.dispose()
    this.code.getModel()?.dispose()
    this.code.dispose()
    this.output.dispose()
    this.outputModel.dispose()
  }

  private addEntry(entry: Entry) {
    const list = this.results.get(entry.line)
    if (list) list.push(entry)
    else {
      this.results.set(entry.line, [entry])
      this.anchor(entry.line)
    }
  }

  /** Keeps one 'more' entry per line with the number of dropped entries. */
  private setDropped(line: number, count: number) {
    const list = this.results.get(line)
    const more = list?.find((e) => e.kind === 'more')
    if (more) more.count = count
    else this.addEntry({ line, kind: 'more', tokens: [], count })
  }

  private anchor(line: number) {
    const model = this.code.getModel()
    if (!model || line < 1 || line > model.getLineCount()) return
    const start = model.getLineFirstNonWhitespaceColumn(line) || 1
    const [id] = model.deltaDecorations(
      [],
      [
        {
          range: new monaco.Range(line, start, line, model.getLineMaxColumn(line)),
          options: { stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
        },
      ],
    )
    this.anchors.set(line, id)
  }

  private dismissOutside = (event: PointerEvent) => {
    if (!this.expanded || this.expanded.getDomNode().contains(event.target as Node)) return
    const target = this.output.getTargetAtClientPoint(event.clientX, event.clientY)
    if (target?.type === monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS &&
        target.position?.lineNumber === this.expandedLine) return
    this.closeInspector()
    this.scheduleRender()
  }

  private closeInspector() {
    document.removeEventListener('pointerdown', this.dismissOutside, true)
    if (this.expanded) this.output.removeContentWidget(this.expanded)
    this.expanded = undefined
    this.expandedLine = undefined
  }

  private toggleInspector(line: number) {
    const wasOpen = this.expandedLine === line
    this.closeInspector()
    const entries = this.expandable.get(line)
    if (!wasOpen && entries) {
      const node = inspector(entries)
      node.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          this.closeInspector()
          this.output.focus()
          this.scheduleRender()
        }
      })
      this.expanded = {
        getId: () => 'playscript.inspector',
        getDomNode: () => node,
        getPosition: () => ({
          position: { lineNumber: line, column: 1 },
          preference: [monaco.editor.ContentWidgetPositionPreference.BELOW, monaco.editor.ContentWidgetPositionPreference.ABOVE],
        }),
      }
      this.expandedLine = line
      this.output.addContentWidget(this.expanded)
      document.addEventListener('pointerdown', this.dismissOutside, true)
    }
    this.scheduleRender()
  }

  private clearResults() {
    this.closeInspector()
    this.code.getModel()?.deltaDecorations([...this.anchors.values()], [])
    this.anchors.clear()
    this.results = new Map()
    this.truncated = false
  }

  /** Results keyed by where their line is now. Results whose code was deleted are dropped. */
  private currentResults(model: monaco.editor.ITextModel): Results {
    const current: Results = new Map()
    for (const [line, entries] of this.results) {
      const id = this.anchors.get(line)
      const range = id ? model.getDecorationRange(id) : null
      if (!range || range.isEmpty()) continue
      const at = range.startLineNumber
      const existing = current.get(at)
      current.set(at, existing ? [...existing, ...entries] : entries)
    }
    return current
  }

  private scheduleAutoRun() {
    clearTimeout(this.autoRunTimer)
    this.autoRunTimer = setTimeout(() => this.run(), AUTO_RUN_DELAY_MS)
  }

  private syncScroll(from: Editor, to: Editor) {
    this.disposables.push(
      from.onDidScrollChange((event) => {
        if (event.scrollTopChanged && to.getScrollTop() !== event.scrollTop) to.setScrollTop(event.scrollTop)
      }),
    )
  }

  /** Adds empty view zones to the output so every line has the same top as in the code. */
  private syncViewZones(force = false) {
    const model = this.code.getModel()
    if (!model) return
    const n = model.getLineCount()
    const zones: [afterLine: number, height: number][] = []

    const top1 = this.code.getTopForLineNumber(1)
    if (top1 > PADDING) zones.push([0, top1 - PADDING])
    // Fast path: no zones between lines when the last line is where plain lines put it.
    if (this.code.getTopForLineNumber(n) - top1 > (n - 1) * LINE_HEIGHT) {
      let prev = top1
      for (let line = 2; line <= n; line++) {
        const top = this.code.getTopForLineNumber(line)
        if (top - prev > LINE_HEIGHT) zones.push([line - 1, top - prev - LINE_HEIGHT])
        prev = top
      }
    }
    // A zone after the last line only changes the content height.
    const inner = zones.reduce((sum, [, h]) => sum + h, 0)
    const outputBase = this.output.getContentHeight() - this.zoneTotal
    const outputLines = this.outputModel.getLineCount()
    if (outputLines === n) {
      const trailing = this.code.getContentHeight() - outputBase - inner
      if (trailing > 0) zones.push([n, trailing])
    }

    const key = zones.join(';')
    if (!force && key === this.zoneKey) return
    this.zoneKey = key
    this.zoneTotal = zones.reduce((sum, [, h]) => sum + h, 0)
    this.output.changeViewZones((accessor) => {
      for (const id of this.zoneIds) accessor.removeZone(id)
      this.zoneIds = zones.map(([afterLineNumber, heightInPx]) =>
        accessor.addZone({ afterLineNumber, heightInPx, domNode: document.createElement('div') }),
      )
    })
    this.output.setScrollTop(this.code.getScrollTop())
  }

  private scheduleRender() {
    if (this.renderFrame !== undefined) return
    this.renderFrame = requestAnimationFrame(() => {
      this.renderFrame = undefined
      this.render()
    })
  }

  private render() {
    const codeModel = this.code.getModel()
    if (!codeModel) return
    const current = this.currentResults(codeModel)
    const { text, ranges, errorLines } = renderOutput(current, codeModel.getLineCount())

    if (this.outputModel.getValue() !== text) {
      this.outputModel.applyEdits([{ range: this.outputModel.getFullModelRange(), text }])
      // Replacing the text moves existing zones, so place them again.
      this.syncViewZones(this.zoneIds.length > 0)
      this.output.setScrollTop(this.code.getScrollTop())
    }

    this.expandable = new Map([...current].filter(([, entries]) =>
      entries.some(entry => entry.tokens.some(token => token.structure === 'open'))))
    if (this.expandedLine && !this.expandable.has(this.expandedLine)) this.closeInspector()
    this.outputDecorations.set([
      ...[...this.expandable.keys()].map(line => ({
        range: new monaco.Range(line, 1, line, 1),
        options: { linesDecorationsClassName: this.expandedLine === line ? 'ps-fold open' : 'ps-fold' },
      })),
      ...errorLines.map((line) => ({
        range: new monaco.Range(line, 1, line, 1),
        options: { isWholeLine: true, className: 'ps-line-error' },
      })),
      ...ranges.map((r) => ({
        range: new monaco.Range(r.line, r.startColumn, r.line, r.endColumn),
        options: { inlineClassName: `ps-tok ps-tok-${r.kind}` },
      })),
    ])

    const uncaught = findUncaught(current)
    monaco.editor.setModelMarkers(
      codeModel,
      MARKER_OWNER,
      uncaught
        ? [
            {
              severity: monaco.MarkerSeverity.Error,
              message: entryText(uncaught),
              startLineNumber: uncaught.line,
              startColumn: codeModel.getLineFirstNonWhitespaceColumn(uncaught.line) || 1,
              endLineNumber: uncaught.line,
              endColumn: codeModel.getLineMaxColumn(uncaught.line),
            },
          ]
        : [],
    )

    // Replacing the output text drops its decorations, and new lines may now exist.
    this.syncActiveLine()

    this.options.outputElement.classList.toggle('is-stale', this.compileError !== undefined)
    this.options.onStatus(this.status(uncaught))
  }

  /**
   * Makes the output's line number bright on the code cursor's line. The output's own cursor
   * line number is not bright (see styles.css), so a click in the output does not make a
   * second bright line number.
   */
  private syncActiveLine() {
    const line = this.code.getPosition()?.lineNumber
    // Until the next render pads the output, a new code line may not exist there yet.
    if (line === undefined || line > this.outputModel.getLineCount()) {
      this.activeLine.clear()
      return
    }
    this.activeLine.set([
      {
        range: new monaco.Range(line, 1, line, 1),
        options: { lineNumberClassName: 'ps-active-line-number' },
      },
    ])
  }

  private status(uncaught: Entry | undefined): Status {
    if (this.compileError) {
      const { message, line, column } = this.compileError
      return { kind: 'error', text: `SyntaxError: ${message} (line ${line}:${column})` }
    }
    const extra = this.truncated ? ' · output limit reached, later output dropped' : ''
    if (uncaught) return { kind: 'error', text: `${entryText(uncaught)} (line ${uncaught.line})${extra}` }

    const s = this.runStatus
    switch (s?.kind) {
      case undefined:
        return { kind: 'idle', text: '' }
      case 'running':
        return { kind: 'running', text: `Running...${extra}` }
      case 'done':
        return { kind: 'ok', text: `Done in ${formatMs(s.durationMs)}${extra}` }
      case 'timeout':
        return {
          kind: 'error',
          text: `Stopped: no response for ${TIMEOUT_MS / 1000} s. Is there an infinite loop?${extra}`,
        }
      case 'fatal':
        return { kind: 'error', text: `${s.message}${extra}` }
    }
  }
}

function createCodeModel(code: string, lang: Lang) {
  // A unique URI per model avoids clashes when the language is switched.
  const uri = monaco.Uri.parse(`file:///playground-${Date.now()}.${lang}`)
  return monaco.editor.createModel(code, lang === 'ts' ? 'typescript' : 'javascript', uri)
}

/** The first uncaught error, with `line` set to where it is shown now. */
function findUncaught(current: Results): Entry | undefined {
  let first: Entry | undefined
  for (const [line, entries] of current) {
    const e = entries.find((entry) => entry.kind === 'uncaught')
    if (e && (!first || line < first.line)) first = { ...e, line }
  }
  return first
}

function entryText(entry: Entry): string {
  return entry.tokens.map((t) => t.text).join('')
}

function formatMs(ms: number): string {
  return ms < 10 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`
}
