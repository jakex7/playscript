import type { Entry } from '../runtime/protocol'

/** Layout boundaries come from the formatter, so punctuation inside values stays literal. */
export function inspector(entries: Entry[]): HTMLElement {
  const panel = document.createElement('div')
  panel.className = 'ps-inspector'
  // Let the browser scroll this panel before Monaco can consume the wheel event.
  panel.addEventListener('wheel', event => event.stopPropagation(), { passive: true })
  for (const entry of entries) {
    const root = document.createElement('div')
    panel.append(root)
    let row: HTMLElement = root
    const stack: { details: HTMLDetailsElement; parent: HTMLElement }[] = []
    for (const token of entry.tokens) {
      const group = stack.at(-1)
      if (token.structure === 'item' && group) {
        if (token.text.startsWith(',')) {
          const last = row.lastElementChild
          const end = last instanceof HTMLDetailsElement ? last.lastElementChild : row
          end?.append(',')
          if (last instanceof HTMLDetailsElement && last.firstElementChild) {
            last.firstElementChild.querySelector('.ps-collapsed')?.append(',')
          }
        }
        row = document.createElement('div')
        group.details.append(row)
        continue
      }
      if (token.structure === 'open') {
        const details = document.createElement('details')
        details.open = true
        const summary = document.createElement('summary')
        if (!row.querySelector('details')) summary.append(...Array.from(row.childNodes))
        summary.append(token.text)
        details.append(summary)
        row.append(details)
        stack.push({ details, parent: row })
        continue
      }
      if (token.structure === 'close' && group) {
        const close = document.createElement('div')
        close.className = 'ps-close'
        const delimiter = token.text.trim()
        close.append(delimiter)
        const preview = document.createElement('span')
        preview.className = 'ps-collapsed'
        preview.textContent = ' ... ' + delimiter
        group.details.firstElementChild?.append(preview)
        group.details.append(close)
        row = group.parent
        stack.pop()
        continue
      }
      const span = document.createElement('span')
      span.className = 'ps-tok-' + token.kind
      span.textContent = token.text
      row.append(span)
    }
  }
  return panel
}
