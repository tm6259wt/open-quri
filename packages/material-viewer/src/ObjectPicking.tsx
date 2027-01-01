import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { pdfjs } from 'react-pdf'
import { pageObjects } from './pageObjects'
import { pageParts } from './pageParts'
import { cutOut, type PageRegion, type RegionDrawingProps } from './RegionDrawing'

type Pdf = Pick<pdfjs.PDFDocumentProxy, 'getPage' | 'numPages'>
type Box = PageRegion['box']
type Found = { boxes: Box[]; ratio: number }

function documentObjects(pdf: Pdf) {
  const displayed = new Set<number>()
  const pages = new Map<number, Promise<Found | undefined>>()
  const read = async (number: number) => {
    const page = await pdf.getPage(number)
    try {
      return await pageParts(page)
    } finally {
      // 描画するページの解放は VirtualizedPdfPage が引き受ける。
      if (!displayed.has(number)) page.cleanup()
    }
  }
  // 同じページを二度見本にすると、そこにだけある図まで共通の飾りと見なしてしまう。
  const count = pdf.numPages < 4 ? 0 : Math.min(10, pdf.numPages)
  const samples = new Map<number, ReturnType<typeof read>>()
  for (let i = 0; i < count; i++) {
    const number = 1 + Math.floor(((i + 0.5) * pdf.numPages) / count)
    samples.set(number, read(number))
  }
  const examples = Promise.allSettled(samples.values()).then((results) =>
    results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
  )
  function find(number: number) {
    const cached = pages.get(number)
    if (cached) return cached
    const found = Promise.all([samples.get(number) ?? read(number), examples])
      .then(([parts, others]) => ({ boxes: pageObjects(parts, others), ratio: parts.ratio }))
      .catch((error: unknown) => {
        console.warn('PDF の図を読み取れませんでした', error)
        return undefined
      })
    pages.set(number, found)
    return found
  }
  return { displayed, find }
}

const documents = new WeakMap<Pdf, ReturnType<typeof documentObjects>>()

function frame(box: Box, ratio: number) {
  const margin = 0.005
  const left = Math.max(0, box.left - margin)
  const top = Math.max(0, box.top - margin / ratio)
  return {
    left,
    top,
    width: Math.min(1, box.left + box.width + margin) - left,
    height: Math.min(1, box.top + box.height + margin / ratio) - top,
  }
}

function control(event: MouseEvent) {
  return event.target instanceof Element && event.target.closest('a, button')
}

function onText(event: MouseEvent) {
  return event.target instanceof Element && event.target.closest('.textLayer span')
}

function gestures(
  page: HTMLElement,
  hit: (event: MouseEvent) => Box | undefined,
  find: (event: MouseEvent) => Box | undefined | Promise<Box | undefined>,
  pick: (object: Box) => void,
  hover: (event: PointerEvent | null) => void
) {
  let down: { event: PointerEvent; rect: DOMRect } | null = null
  // 押してから選ぶまで待つ間だけある。次にどこかを押すか Esc で消え、選ばない。
  let waiting: object | null = null
  const cancel = () => {
    waiting = null
    down = null
  }
  const start = (event: PointerEvent) => {
    hover(null)
    if (
      !event.isPrimary ||
      event.button !== 0 ||
      control(event) ||
      !window.getSelection()?.isCollapsed
    )
      return
    down = { event, rect: page.getBoundingClientRect() }
  }
  const moved = (e: PointerEvent) =>
    down &&
    (down.event.pointerId !== e.pointerId ||
      Math.hypot(e.clientX - down.event.clientX, e.clientY - down.event.clientY) > 5)
  const move = (event: PointerEvent) => {
    if (moved(event)) cancel()
    hover(event.pointerType === 'mouse' && !event.buttons && !control(event) ? event : null)
  }
  const finish = (event: PointerEvent) => {
    if (!down) return
    const rect = page.getBoundingClientRect()
    // ホイールやスクロールバーでページだけが動くこともある。
    if (
      moved(event) ||
      rect.left !== down.rect.left ||
      rect.top !== down.rect.top ||
      (event.pointerType === 'touch' && event.timeStamp - down.event.timeStamp >= 500)
    )
      cancel()
  }
  const click = async (event: MouseEvent) => {
    const press = down
    cancel()
    if (!press || event.button !== 0 || control(event) || !window.getSelection()?.isCollapsed)
      return
    const target = find(event)
    if (!target) return
    const mine = (waiting = {})
    const object = await target
    // 表の文字などをダブルクリックしたとき、最初のクリックで入力欄にフォーカスを移さない。
    if (object && press.event.pointerType === 'mouse' && onText(event))
      await new Promise((resolve) => setTimeout(resolve, 220))
    if (waiting !== mine) return
    waiting = null
    if (object && window.getSelection()?.isCollapsed) pick(object)
  }
  const mouseDown = (event: MouseEvent) => {
    // 図の上での連打で、離れた文字列が選択されるのを防ぐ。
    if (event.detail > 1 && !control(event) && !onText(event) && hit(event)) event.preventDefault()
  }
  const controller = new AbortController()
  const options = { signal: controller.signal }
  document.addEventListener('pointerdown', cancel, { ...options, capture: true })
  page.addEventListener('pointerdown', start, options)
  page.addEventListener('pointermove', move, options)
  page.addEventListener('pointerleave', () => hover(null), options)
  page.addEventListener('pointercancel', cancel, options)
  page.addEventListener('pointerup', finish, options)
  page.addEventListener('contextmenu', cancel, options)
  // 押したまま回したときだけ選ばない。押した後に回すのは、選んだ図を見たまま読み進める操作。
  page.addEventListener('wheel', () => (down = null), { ...options, passive: true })
  page.addEventListener('mousedown', mouseDown, options)
  page.addEventListener('click', click, options)
  document.addEventListener(
    'keydown',
    (event) => {
      if (!waiting || event.key !== 'Escape') return
      event.preventDefault()
      cancel()
    },
    options
  )
  return () => {
    cancel()
    controller.abort()
  }
}

export function ObjectPicking({
  pdf,
  pageNumber,
  onPick,
}: {
  pdf: Pdf
  pageNumber: number
  onPick: RegionDrawingProps['onDraw']
}) {
  const layer = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<Box | null>(null)
  const select = useEffectEvent(onPick)
  useEffect(() => {
    const page = layer.current?.parentElement
    if (!page) return
    let active = true
    let found: Found | undefined
    let pointer: PointerEvent | null = null
    const spot = (event: MouseEvent) => {
      const rect = page.getBoundingClientRect()
      return {
        x: (event.clientX - rect.left) / rect.width,
        y: (event.clientY - rect.top) / rect.height,
      }
    }
    const at = ({ x, y }: ReturnType<typeof spot>) =>
      found?.boxes.find(
        (b) => x >= b.left && x <= b.left + b.width && y >= b.top && y <= b.top + b.height
      )
    const hit = (event: MouseEvent) => at(spot(event))
    const move = (event: PointerEvent | null) => {
      pointer = event
      setHover(event ? (hit(event) ?? null) : null)
    }
    let index = documents.get(pdf)
    if (!index) {
      index = documentObjects(pdf)
      documents.set(pdf, index)
    }
    index.displayed.add(pageNumber)
    const ready = index.find(pageNumber).then((result) => {
      found = result
      if (active && pointer) move(pointer)
    })
    const find = (event: MouseEvent) => {
      // 選ぶまでの間にページが動いても、押したときにあった図を選ぶ。
      const point = spot(event)
      return found ? at(point) : ready.then(() => at(point))
    }
    const pick = (object: Box) => {
      const box = frame(object, found!.ratio)
      select({ pageNumber, box }, (done) => cutOut(page, box, done))
    }
    const stop = gestures(page, hit, find, pick, move)
    const scroll = (event: Event) => {
      if (pointer && event.target instanceof Node && event.target.contains(page)) move(null)
    }
    document.addEventListener('scroll', scroll, true)
    return () => {
      document.removeEventListener('scroll', scroll, true)
      active = false
      index.displayed.delete(pageNumber)
      setHover(null)
      stop()
    }
  }, [pdf, pageNumber])
  useEffect(() => {
    const page = layer.current?.parentElement
    if (!hover || !page) return
    page.classList.add('quri-object-page')
    return () => page.classList.remove('quri-object-page')
  }, [hover])
  return (
    <div ref={layer} aria-hidden="true" className="pointer-events-none absolute inset-0 z-[5]">
      {hover && (
        <div
          className="quri-object-hover absolute rounded-sm"
          style={{
            top: hover.top * 100 + '%',
            left: hover.left * 100 + '%',
            width: hover.width * 100 + '%',
            height: hover.height * 100 + '%',
          }}
        />
      )}
    </div>
  )
}
