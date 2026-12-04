import { afterEach, expect, it, vi } from 'vitest'
import { Runner, TIMEOUT_MS } from './runner'

vi.mock('./runner.worker?worker', () => ({
  default: class {
    postMessage() {}
    terminate() {}
  },
}))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('gives an unresponsive worker a fresh timeout after returning to the tab', () => {
  vi.useFakeTimers()
  const page = Object.assign(new EventTarget(), { hidden: false })
  vi.stubGlobal('document', page)
  const onStatus = vi.fn()
  const runner = new Runner({ onStatus, onReset: vi.fn(), onEntries: vi.fn(), onTruncated: vi.fn() })
  runner.run('', { value: 'value', console: 'console' })
  vi.advanceTimersByTime(2000)
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  vi.advanceTimersByTime(60_000)
  page.hidden = false
  page.dispatchEvent(new Event('visibilitychange'))
  vi.advanceTimersByTime(TIMEOUT_MS)
  expect(onStatus).toHaveBeenLastCalledWith({ kind: 'running' })
  vi.advanceTimersByTime(500)
  expect(onStatus).toHaveBeenLastCalledWith({ kind: 'timeout' })
})
