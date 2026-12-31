import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { passageRange, selectedPassage, type PagePassage } from './pageText'
import type { PageRegion, RegionDrawingProps } from './RegionDrawing'
import './passage.css'

export type PageMark =
  | { kind: 'page'; pageNumber: number }
  | ({ kind: 'passage' } & PagePassage)
  | ({ kind: 'region' } & PageRegion)

export type PageSelectionProps = {
  /** 選択範囲の末尾に出す操作。省略時は文字選択を監視しない。 */
  renderPassageAction?: (selection: PagePassage) => ReactNode
  /** 選択解除後も印を付け、拡大時に画面に残す位置。 */
  mark?: PageMark | null
  drawing?: RegionDrawingProps
  onPickObject?: RegionDrawingProps['onDraw']
}

export function centerPoint(container: HTMLElement, x: number, y: number) {
  const view = container.getBoundingClientRect()
  container.scrollTop += y - view.top - view.height / 2
  container.scrollLeft += x - view.left - view.width / 2
}

/** ページの幅と高さに対する割合で表した所。文字層の描き直しを待たずに、大きさの変わったページでも同じ所を指せる */
export type PagePlace = { page: HTMLElement; x: number; y: number }
export type MarkPlace = PagePlace & { visible: boolean }

export function centerPlace(container: HTMLElement, { page, x, y }: PagePlace) {
  const bounds = page.getBoundingClientRect()
  centerPoint(container, bounds.left + bounds.width * x, bounds.top + bounds.height * y)
}

/** 表示領域の真ん中が、ページのどこに当たるか。ページの外なら、いちばん近い端 */
export function placeAtCenter(container: HTMLElement, page: HTMLElement): PagePlace {
  const view = container.getBoundingClientRect()
  const bounds = page.getBoundingClientRect()
  const ratio = (length: number, whole: number) => Math.min(1, Math.max(0, length / whole))
  return {
    page,
    x: ratio(view.left + view.width / 2 - bounds.left, bounds.width),
    y: ratio(view.top + view.height / 2 - bounds.top, bounds.height),
  }
}

type Anchor = { page: HTMLElement; selection: PagePassage; rect: DOMRect }

function selectionAnchor(root: HTMLElement): Anchor | null {
  const selection = window.getSelection()
  if (!selection?.rangeCount) return null
  const passage = selectedPassage(root, selection.getRangeAt(0))
  if (!passage) return null
  const { end, ...selected } = passage
  const page = root.querySelector<HTMLElement>(`[data-page-number="${selected.pageNumber}"]`)
  if (!page) return null
  const last = document.createRange()
  last.setStart(end.node, end.offset)
  last.setEnd(end.node, end.offset + 1)
  return { page, selection: selected, rect: last.getBoundingClientRect() }
}

export function PageOverlay({
  root,
  mark,
  markPlaceRef,
  renderPassageAction,
}: PageSelectionProps & {
  root: RefObject<HTMLDivElement | null>
  /** 印のある所。印がなければ null */
  markPlaceRef: RefObject<MarkPlace | null>
}) {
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

  const pageNumber = mark?.pageNumber
  const passage = mark?.kind === 'passage' ? mark : null
  const text = passage?.text
  const occurrence = passage?.occurrence
  const box = mark?.kind === 'region' ? mark.box : null
  useLayoutEffect(() => {
    const container = root.current
    if (!container || !pageNumber || (!box && !text)) return
    const page = container.querySelector<HTMLElement>(`[data-page-number="${pageNumber}"]`)
    if (!page) return
    const checkVisibility = () => {
      const point = markPlaceRef.current
      if (!point) return
      const bounds = page.getBoundingClientRect()
      const view = container.getBoundingClientRect()
      const x = bounds.left + bounds.width * point.x
      const y = bounds.top + bounds.height * point.y
      point.visible = x >= view.left && x <= view.right && y >= view.top && y <= view.bottom
    }
    const update = () => {
      if (box) {
        markPlaceRef.current = {
          page,
          x: box.left + box.width / 2,
          y: box.top + box.height / 2,
          visible: false,
        }
        checkVisibility()
        return
      }
      if (!text) return
      page.classList.add('quri-marked-page')
      const range = passageRange(page, { text, occurrence })
      if (!range) return
      if (globalThis.CSS?.highlights && globalThis.Highlight)
        CSS.highlights.set('quri-passage', new Highlight(range))
      const bounds = page.getBoundingClientRect()
      if (!bounds.height || !bounds.width) return
      const rect = range.getBoundingClientRect()
      if (!rect.height) return
      markPlaceRef.current = {
        page,
        x: (rect.left + rect.width / 2 - bounds.left) / bounds.width,
        y: (rect.top + rect.height / 2 - bounds.top) / bounds.height,
        visible: false,
      }
      checkVisibility()
    }
    update()
    const observer = new MutationObserver(update)
    if (!box) observer.observe(page, { subtree: true, childList: true })
    container.addEventListener('scroll', checkVisibility)
    return () => {
      page.classList.remove('quri-marked-page')
      markPlaceRef.current = null
      container.removeEventListener('scroll', checkVisibility)
      observer.disconnect()
      globalThis.CSS?.highlights?.delete('quri-passage')
    }
  }, [root, pageNumber, text, occurrence, box, markPlaceRef])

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
