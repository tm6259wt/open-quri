import { useRef, type PointerEvent } from 'react'

type PageBox = { left: number; top: number; width: number; height: number }
export type PageRegion = { pageNumber: number; box: PageBox }
/** 切り抜きを、描き終わっていればその場で、描いている途中なら終わってから渡す。 */
export type TakePicture = (done: (picture: string) => void) => void
export type RegionDrawingProps = {
  onDraw: (region: PageRegion, takePicture: TakePicture) => void
  onCancel: () => void
}

function crop(canvas: HTMLCanvasElement, box: PageBox) {
  const width = box.width * canvas.width
  const height = box.height * canvas.height
  const scale = Math.min(1, 480 / Math.max(width, height))
  const picture = document.createElement('canvas')
  picture.width = Math.max(1, Math.round(width * scale))
  picture.height = Math.max(1, Math.round(height * scale))
  picture
    .getContext('2d')!
    .drawImage(
      canvas,
      box.left * canvas.width,
      box.top * canvas.height,
      width,
      height,
      0,
      0,
      picture.width,
      picture.height
    )
  return picture.toDataURL()
}

export function cutOut(page: Element, box: PageBox, done: (picture: string) => void) {
  const check = () => {
    const canvas = page.querySelector('canvas')
    // react-pdf は描くたびに canvas を隠し、終わると見せる。
    if (!canvas?.width || canvas.style.visibility === 'hidden') return
    observer.disconnect()
    done(crop(canvas, box))
  }
  const observer = new MutationObserver(check)
  observer.observe(page, { subtree: true, childList: true, attributeFilter: ['style'] })
  check()
}

type Stroke = {
  id: number
  left: number
  right: number
  top: number
  bottom: number
  points: string
}

function clamp(value: number) {
  return Math.min(1, Math.max(0, value))
}

function point(event: PointerEvent<SVGSVGElement>) {
  const rect = event.currentTarget.getBoundingClientRect()
  return {
    x: clamp((event.clientX - rect.left) / rect.width),
    y: clamp((event.clientY - rect.top) / rect.height),
  }
}

export function RegionDrawing({
  pageNumber,
  onDraw,
}: {
  pageNumber: number
  onDraw: RegionDrawingProps['onDraw']
}) {
  const stroke = useRef<Stroke | null>(null)
  const line = useRef<SVGPolylineElement>(null)
  const move = (event: PointerEvent<SVGSVGElement>) => {
    const path = stroke.current
    if (!path || path.id !== event.pointerId) return
    const { x, y } = point(event)
    path.left = Math.min(path.left, x)
    path.right = Math.max(path.right, x)
    path.top = Math.min(path.top, y)
    path.bottom = Math.max(path.bottom, y)
    path.points += ` ${x},${y}`
    line.current?.setAttribute('points', path.points)
    return path
  }
  const reset = () => {
    stroke.current = null
    line.current?.removeAttribute('points')
  }
  return (
    <svg
      aria-hidden="true"
      className="absolute inset-0 z-10 size-full cursor-crosshair touch-none select-none"
      viewBox="0 0 1 1"
      preserveAspectRatio="none"
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        const { x, y } = point(event)
        stroke.current = {
          id: event.pointerId,
          left: x,
          right: x,
          top: y,
          bottom: y,
          points: `${x},${y}`,
        }
      }}
      onPointerMove={move}
      onPointerUp={(event) => {
        const path = move(event)
        if (!path) return
        reset()
        const page = event.currentTarget.parentElement
        const canvas = page?.querySelector('canvas')
        if (!page || !canvas?.width || !canvas.height) return
        const box = {
          left: path.left,
          top: path.top,
          width: path.right - path.left,
          height: path.bottom - path.top,
        }
        if (Math.max(box.width, box.height) < 0.015) return
        // 水平・垂直の線も画像として切り抜けるよう、少なくとも 1 画素分を取る。
        if (!box.width) {
          box.width = 1 / canvas.width
          box.left = Math.min(box.left, 1 - box.width)
        }
        if (!box.height) {
          box.height = 1 / canvas.height
          box.top = Math.min(box.top, 1 - box.height)
        }
        onDraw({ pageNumber, box }, (done) => cutOut(page, box, done))
      }}
      onLostPointerCapture={reset}
    >
      <polyline
        ref={line}
        fill="none"
        className="quri-region-line"
        strokeWidth="3"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}
