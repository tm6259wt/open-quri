import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { passageRange, selectedPassage, type PagePassage } from './pageText'
import './passage.css'

export type PassageProps = {
  renderPassageAction?: (selection: PagePassage) => ReactNode
  markedPassage?: PagePassage | null
}

type Anchor = { page: HTMLElement; selection: PagePassage; rect: DOMRect }

function selectionAnchor(root: HTMLElement): Anchor | null {
  const selection = window.getSelection()
  if (!selection?.rangeCount) return null
  const passage = selectedPassage(root, selection.getRangeAt(0))
  if (!passage) return null
  const { pageNumber, text, end } = passage
  const page = root.querySelector<HTMLElement>(`[data-page-number="${pageNumber}"]`)
  if (!page) return null
  const last = document.createRange()
  last.setStart(end.node, end.offset)
  last.setEnd(end.node, end.offset + 1)
  return { page, selection: { pageNumber, text }, rect: last.getBoundingClientRect() }
}

export function PassageOverlay({
  root,
  markedPassage,
  renderPassageAction,
}: PassageProps & { root: RefObject<HTMLDivElement | null> }) {
  const enabled = !!renderPassageAction
  const [anchor, setAnchor] = useState<Anchor | null>(null)
  const action = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const container = root.current
    if (!container || !enabled) return
    let dragging = false
    const update = () => {
      if (!dragging) setAnchor(selectionAnchor(container))
    }
    const start = (event: PointerEvent) => {
      if (action.current?.contains(event.target as Node)) return
      dragging = true
      setAnchor(null)
    }
    const finish = () => {
      dragging = false
      update()
    }
    container.addEventListener('pointerdown', start)
    document.addEventListener('pointerup', finish)
    document.addEventListener('pointercancel', finish)
    document.addEventListener('selectionchange', update)
    return () => {
      container.removeEventListener('pointerdown', start)
      document.removeEventListener('pointerup', finish)
      document.removeEventListener('pointercancel', finish)
      document.removeEventListener('selectionchange', update)
    }
  }, [root, enabled])

  useLayoutEffect(() => {
    const el = action.current
    const container = root.current
    if (!el || !container || !anchor) return
    const bounds = container.getBoundingClientRect()
    const page = anchor.page.getBoundingClientRect()
    const { rect } = anchor
    const x = Math.max(
      bounds.left + 6,
      Math.min(rect.right - el.offsetWidth / 2, bounds.right - el.offsetWidth - 12)
    )
    const y =
      rect.bottom + el.offsetHeight + 12 > bounds.bottom
        ? rect.top - el.offsetHeight - 8
        : rect.bottom + 8
    el.style.left = `${x - page.left}px`
    el.style.top = `${y - page.top}px`
  }, [anchor, root])

  const pageNumber = markedPassage?.pageNumber
  const text = markedPassage?.text
  useEffect(() => {
    if (!pageNumber || !text || !globalThis.CSS?.highlights || !globalThis.Highlight) return
    const page = root.current?.querySelector(`[data-page-number="${pageNumber}"]`)
    if (!page) return
    const update = () => {
      const range = passageRange(page, text)
      if (range) CSS.highlights.set('quri-passage', new Highlight(range))
      else CSS.highlights.delete('quri-passage')
    }
    update()
    // 拡大や幅変更で pdf.js が文字層を作り直す。
    const observer = new MutationObserver(update)
    observer.observe(page, { subtree: true, childList: true })
    return () => {
      observer.disconnect()
      CSS.highlights.delete('quri-passage')
    }
  }, [root, pageNumber, text])

  return anchor && renderPassageAction
    ? createPortal(
        <div
          ref={action}
          className="absolute z-10 select-none"
          onMouseDown={(e) => e.preventDefault()}
        >
          {renderPassageAction(anchor.selection)}
        </div>,
        anchor.page
      )
    : null
}
