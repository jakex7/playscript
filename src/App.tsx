import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import projectLicenseUrl from '../LICENSE.txt?url&no-inline'
import type { Lang } from './compile/compile'
import { Playground, type Status } from './editor/playground'
import { codeForLanguage } from './sample'
import { storage } from './storage'

const licenseFiles = import.meta.glob<string>(
  '../node_modules/{acorn,acorn-walk,magic-string,monaco-editor,react,react-dom,sucrase}/{LICENSE,ThirdPartyNotices.txt}',
  { eager: true, import: 'default', query: '?url&no-inline' },
)

const MIN_SPLIT = 0.2
const MAX_SPLIT = 0.8
const SAVE_DELAY_MS = 300

export function App() {
  const aboutRef = useRef<HTMLDialogElement>(null)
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
      code: codeForLanguage(storage.get('code'), lang),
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
          <img className="brand-mark" src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" />
          PlayScript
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
        <div className={`status status-${status.kind}`} role="status" aria-live="polite">
          <span className="status-dot" aria-hidden="true" />
          <span className="status-text">{status.text}</span>
        </div>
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
        <button type="button" className="info-button" title="About PlayScript" aria-label="About PlayScript"
          aria-haspopup="dialog" onClick={() => aboutRef.current?.showModal()}>
          <span aria-hidden="true">ⓘ</span>
        </button>
      </header>

      <dialog
        ref={aboutRef}
        className="about"
        aria-labelledby="about-title"
        onClick={(event) => {
          const dialog = event.currentTarget
          if (event.target !== dialog) return
          const { left, right, top, bottom } = dialog.getBoundingClientRect()
          if (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) {
            dialog.close()
          }
        }}
      >
        <form method="dialog" className="about-close">
          <button aria-label="Close About PlayScript">×</button>
        </form>
        <header className="about-heading">
          <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" width="22" height="22" />
          <h2 id="about-title">About PlayScript</h2>
        </header>
        <dl>
          <dt>Author</dt>
          <dd><a href="https://github.com/jakex7">jakex7 (Jakub Grzywacz)</a></dd>
          <dt>GitHub</dt>
          <dd><a href="https://github.com/jakex7/playscript" target="_blank" rel="noreferrer">jakex7/playscript</a></dd>
          <dt>License</dt>
          <dd><a href={projectLicenseUrl} target="_blank" rel="noreferrer">MIT License</a></dd>
        </dl>
        <details>
          <summary>Third-party licenses</summary>
          <ul>
            {Object.entries(licenseFiles).map(([path, url]) => {
              const [name, file] = path.split('/').slice(-2)
              return <li key={path}><a href={url} target="_blank" rel="noreferrer">
                {name}{file === 'ThirdPartyNotices.txt' ? ' third-party notices' : ' license'}
              </a></li>
            })}
          </ul>
        </details>
      </dialog>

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
    </div>
  )
}

function clampSplit(value: number): number {
  return Number.isFinite(value) ? Math.min(MAX_SPLIT, Math.max(MIN_SPLIT, value)) : 0.5
}
