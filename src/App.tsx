import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { Lang } from './compile/compile'
import { Playground, type Status } from './editor/playground'
import { DEFAULT_CODE } from './sample'
import { storage } from './storage'

const MIN_SPLIT = 0.2
const MAX_SPLIT = 0.8
const SAVE_DELAY_MS = 300

export function App() {
  const codeRef = useRef<HTMLDivElement>(null)
  const outputRef = useRef<HTMLDivElement>(null)
  const mainRef = useRef<HTMLElement>(null)
  const playgroundRef = useRef<Playground | null>(null)

  const [lang, setLang] = useState<Lang>(() => (storage.get('lang') === 'js' ? 'js' : 'ts'))
  const [split, setSplit] = useState(() => clampSplit(Number(storage.get('split') ?? 0.5)))
  const [status, setStatus] = useState<Status>({ kind: 'idle', text: '' })

  useEffect(() => {
    if (!codeRef.current || !outputRef.current) return
    let saveTimer: ReturnType<typeof setTimeout> | undefined
    const playground = new Playground({
      codeElement: codeRef.current,
      outputElement: outputRef.current,
      code: storage.get('code') ?? DEFAULT_CODE,
      lang,
      onStatus: setStatus,
      onCodeChange: (code) => {
        clearTimeout(saveTimer)
        saveTimer = setTimeout(() => storage.set('code', code), SAVE_DELAY_MS)
      },
    })
    playgroundRef.current = playground
    playground.focus()
    return () => {
      clearTimeout(saveTimer)
      playground.dispose()
      playgroundRef.current = null
    }
    // The playground is created once; language changes go through setLang below.
  }, [])

  const changeLang = (next: Lang) => {
    setLang(next)
    storage.set('lang', next)
    playgroundRef.current?.setLang(next)
    playgroundRef.current?.focus()
  }

  const startResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const main = mainRef.current
    if (!main) return
    event.preventDefault()
    const handle = event.currentTarget
    handle.setPointerCapture(event.pointerId)
    const rect = main.getBoundingClientRect()
    const onMove = (e: PointerEvent) => setSplit(clampSplit((e.clientX - rect.left) / rect.width))
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove)
      handle.removeEventListener('pointerup', onUp)
      setSplit((value) => {
        storage.set('split', String(value))
        return value
      })
    }
    handle.addEventListener('pointermove', onMove)
    handle.addEventListener('pointerup', onUp)
  }, [])

  const resetSplit = () => {
    setSplit(0.5)
    storage.set('split', '0.5')
  }

  const isMac = /Mac|iPhone|iPad/.test(navigator.platform)

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            {'{ }'}
          </span>
          Playscript
        </div>
        <div className="segmented" role="radiogroup" aria-label="Language">
          {(['ts', 'js'] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={lang === value}
              className={lang === value ? 'is-active' : undefined}
              onClick={() => changeLang(value)}
            >
              {value === 'ts' ? 'TypeScript' : 'JavaScript'}
            </button>
          ))}
        </div>
        <div className="header-spacer" />
        <button
          type="button"
          className="run-button"
          onClick={() => {
            playgroundRef.current?.run()
            playgroundRef.current?.focus()
          }}
        >
          Run <kbd>{isMac ? '⌘' : 'Ctrl'}</kbd>
          <kbd>↵</kbd>
        </button>
      </header>

      <main
        ref={mainRef}
        className="panes"
        style={{ gridTemplateColumns: `${split}fr 6px ${1 - split}fr` }}
      >
        <div ref={codeRef} className="pane pane-code" aria-label="Code editor" />
        <div
          className="divider"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize panes"
          onPointerDown={startResize}
          onDoubleClick={resetSplit}
        />
        <div ref={outputRef} className="pane pane-output" aria-label="Results" />
      </main>

      <footer className={`status status-${status.kind}`} role="status" aria-live="polite">
        <span className="status-dot" aria-hidden="true" />
        <span className="status-text">{status.text}</span>
        <span className="status-hint">{lang === 'ts' ? 'TypeScript' : 'JavaScript'} · runs in a Web Worker</span>
      </footer>
    </div>
  )
}

function clampSplit(value: number): number {
  return Number.isFinite(value) ? Math.min(MAX_SPLIT, Math.max(MIN_SPLIT, value)) : 0.5
}
