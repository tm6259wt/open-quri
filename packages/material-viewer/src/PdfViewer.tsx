import {
  memo,
  useRef,
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useImperativeHandle,
} from 'react'
import type { MouseEvent, Ref } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import type { DocumentProps } from 'react-pdf'
import { useSuspenseQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, FileX } from 'lucide-react'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import 'react-pdf/dist/Page/TextLayer.css'
import { passageRange, type PagePassage } from './pageText'
import {
  centerPlace,
  centerPoint,
  PageOverlay,
  placeAtCenter,
  type MarkPlace,
  type PagePlace,
  type PageSelectionProps,
} from './PageOverlay'
import { cutOut, RegionDrawing, type PageRegion } from './RegionDrawing'
import { ObjectPicking } from './ObjectPicking'
import { stableCacheKey } from './stableCacheKey'
import { PdfSkeleton } from './PdfSkeleton'

pdfjs.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`

// CMap が無いと日本語など CID-keyed フォントが文字化けする。参照が変わると Document を再読み込みするため定数にする
const PDF_OPTIONS: NonNullable<DocumentProps['options']> = {
  cMapUrl: `https://unpkg.com/pdfjs-dist@${pdfjs.version}/cmaps/`,
  cMapPacked: true,
  standardFontDataUrl: `https://unpkg.com/pdfjs-dist@${pdfjs.version}/standard_fonts/`,
}

async function fetchPdf(url: string): Promise<Blob> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.blob()
}

// 可視ページの前後に先読みする枚数（issue #1227）
const RENDER_OVERSCAN = 2

// ページの scale=1 寸法（PDF ユーザー空間）。プレースホルダ高の算出に使う
type PageDims = { width: number; height: number }

// react-pdf の Page onLoadSuccess が渡す PDFPageProxy のうち、仮想化に使う部分
type PdfPageLike = {
  cleanup: () => boolean
}

type VirtualizedPdfPageProps = {
  pageNumber: number
  renderCanvas: boolean
  width?: number
}

function addPageWindow(target: Set<number>, center: number, totalPages: number) {
  const start = Math.max(1, center - RENDER_OVERSCAN)
  const end = Math.min(totalPages, center + RENDER_OVERSCAN)
  for (let page = start; page <= end; page++) {
    target.add(page)
  }
}

function scrollToPage(root: HTMLElement, wrapper: HTMLElement) {
  const block = wrapper.getBoundingClientRect().height <= root.clientHeight ? 'center' : 'start'
  wrapper.scrollIntoView({ block, behavior: 'auto' })
}

function pageAtCenter(root: HTMLElement, pages: Map<number, HTMLDivElement>) {
  const maxScroll = root.scrollHeight - root.clientHeight
  if (maxScroll > 0) {
    if (root.scrollTop <= 0) return 1
    // 倍率によっては scrollTop が端数になり、いちばん下でも 1px 近く足りない
    if (root.scrollTop > maxScroll - 1) return pages.size
  }
  const center = root.getBoundingClientRect().top + root.clientTop + root.clientHeight / 2
  // ページ間の余白の中点を境に、近い側のページを二分探索する。
  let first = 1
  let last = pages.size
  while (first < last) {
    const page = Math.floor((first + last) / 2)
    const bottom = pages.get(page)!.getBoundingClientRect().bottom
    const top = pages.get(page + 1)!.getBoundingClientRect().top
    if (center <= (bottom + top) / 2) last = page
    else first = page + 1
  }
  return first
}

/** 丸めの分の違いでは、ページを並べ直さない */
const sameLength = (a: number | undefined, b: number | undefined) =>
  a != null && b != null && Math.abs(a - b) < 2

/** 読む人が最後に見ていた所と、そのときのスクロールの位置と枠の高さ */
type ViewedPlace = PagePlace & {
  atTop: boolean
  scrollTop: number
  scrollLeft: number
  clientHeight: number
}

function viewedPlace(root: HTMLElement, place: PagePlace, atTop = false): ViewedPlace {
  const { scrollTop, scrollLeft, clientHeight } = root
  return { ...place, atTop, scrollTop, scrollLeft, clientHeight }
}

/** 読む人が動かしていなければ true。中身が縮むと、ブラウザがスクロールの位置を端まで詰める */
function atRest(root: HTMLElement, { scrollTop, scrollLeft }: ViewedPlace) {
  const still = (now: number, before: number, end: number) =>
    now === before || (Math.abs(before) > end && Math.abs(now) > end - 1)
  return (
    still(root.scrollTop, scrollTop, root.scrollHeight - root.clientHeight) &&
    still(root.scrollLeft, scrollLeft, root.scrollWidth - root.clientWidth)
  )
}

function placeInView(root: HTMLElement, pages: Map<number, HTMLDivElement>) {
  const page = pages.get(pageAtCenter(root, pages))!
  return viewedPlace(root, placeAtCenter(root, page), root.scrollTop <= 0)
}

/** スクロールバーへの押下だけは通す */
function stopSelection(event: MouseEvent) {
  const container = event.currentTarget
  const { left, top } = container.getBoundingClientRect()
  const x = event.clientX - left - container.clientLeft
  const y = event.clientY - top - container.clientTop
  const onScrollbar =
    event.target === container &&
    (x < 0 || x >= container.clientWidth || y >= container.clientHeight)
  if (!onScrollbar) event.preventDefault()
}

/** textLayer を残し canvas だけを仮想化する。外れたらページの画像資源を解放する（描画中なら PDF.js が完了後に再試行する）。スクロール中は何度も再レンダーするので、変わらないページは memo で飛ばす */
const VirtualizedPdfPage = memo(function VirtualizedPdfPage({
  pageNumber,
  renderCanvas,
  width,
}: VirtualizedPdfPageProps) {
  const pageRef = useRef<PdfPageLike | null>(null)

  useEffect(() => {
    if (!renderCanvas) return
    return () => {
      pageRef.current?.cleanup()
    }
  }, [renderCanvas])

  return (
    <Page
      pageNumber={pageNumber}
      // canvas を外すと Page ルートが高さ 0 に潰れるため、実寸確定済みのラッパに追随させて textLayer の土台にする
      className="h-full w-full"
      renderMode={renderCanvas ? undefined : 'none'}
      renderTextLayer
      renderAnnotationLayer={renderCanvas}
      width={width}
      onLoadSuccess={(page: PdfPageLike) => {
        pageRef.current = page
      }}
    />
  )
})

// getPage が全滅した場合の寸法（US Letter・pdf.js の既定と同じ）
const FALLBACK_PAGE_DIMS: PageDims = { width: 612, height: 792 }

type PdfViewerCommonProps = {
  url: string
  revisedAt?: string
  /** preview: コントロールストリップの末尾ページ判定に使う。full: 親のヘッダ表示用（viewer は描画に使わない） */
  totalPages?: number
  /** preview: ページ送りボタン操作の通知。full: 表示領域の中央のページの通知 */
  onPageChange: (page: number) => void
  onLoadSuccess?: (numPages: number) => void
  onError?: () => void
}

export type PdfViewerPreviewProps = PdfViewerCommonProps & {
  mode: 'preview'
  /** 描画する現在ページ（preview のみ駆動値） */
  currentPage: number
  /** 開始側半分のタップで前ページ、終了側半分で次ページへ送る */
  tapNavigation?: boolean
}

/** 全ページの縦スクロール表示。canvas は可視ページと前後だけに描き、textLayer は全ページ残す（issue #1227） */
export type PdfViewerFullProps = PdfViewerCommonProps &
  PageSelectionProps & {
    mode: 'full'
    /** コンテナ幅に対する倍率（0.25〜4.0、デフォルト 1.0＝全幅1枚） */
    zoom?: number
    /** 復元先ページ（1-based）。mount 時の値だけを使い、2 未満・非整数は復元しない */
    initialPage?: number
    /** 表示後のページ移動を受け付ける（initialPage と違い範囲外を丸めない） */
    ref?: Ref<PdfViewerHandle>
  }

export type PdfViewerHandle = {
  pagePicture: (page: number, done: (picture: string) => void) => void
  /** 指定ページ（1-based）の印を中央に表示し、印がない場合はページ全体を中央に置く（収まらなければ先頭にそろえる）。ページ枠の描画前（onLoadSuccess の直後を含む）・非表示（幅 0）・範囲外・非整数は移動せず false を返す */
  goToPage: (
    page: number,
    target?:
      | (Pick<PagePassage, 'text' | 'occurrence'> & { kind?: 'passage' })
      | { kind: 'region'; box: PageRegion['box'] }
      | { kind: 'page' }
  ) => boolean
}

export type PdfViewerProps = PdfViewerPreviewProps | PdfViewerFullProps

/** 外枠は `h-full` で親に追従するため、親が明示的な高さを与える（高さ 0 では preview が描画されない） */
export function PdfViewer(props: PdfViewerProps) {
  const { url, mode, revisedAt, totalPages, onPageChange, onLoadSuccess, onError } = props
  // フルモード用 zoom: コンテナ幅に対する倍率（デフォルト 1.0 = 全幅＝1枚表示）
  const zoom = props.mode === 'full' ? (props.zoom ?? 1.0) : 1

  const cancelDrawing = props.mode === 'full' ? props.drawing?.onCancel : undefined
  useEffect(() => {
    if (!cancelDrawing) return
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // 教材全体を閉じる Esc には伝えない。
      event.preventDefault()
      cancelDrawing()
    }
    document.addEventListener('keydown', cancel)
    return () => document.removeEventListener('keydown', cancel)
  }, [cancelDrawing])

  // ref にして prop が変わっても再スクロールしない。null は復元不要／復元済み（issue #1211）
  const rawInitialPage = props.mode === 'full' ? props.initialPage : undefined
  const pendingRestorePageRef = useRef<number | null>(
    typeof rawInitialPage === 'number' && Number.isInteger(rawInitialPage) && rawInitialPage >= 2
      ? rawInitialPage
      : null
  )
  // 低倍率で複数ページが同時に見えても、可視ページを白紙にしないために描画対象へ含める
  const [visiblePages, setVisiblePages] = useState<Set<number>>(() => new Set())

  const { data: pdfBlob } = useSuspenseQuery({
    queryKey: ['pdf', stableCacheKey(url), revisedAt],
    queryFn: () => fetchPdf(url),
    retry: false,
    // 差し替えは revisedAt で queryKey が変わる。タブ復帰の再フェッチは document を再ロードし閲覧位置を失う
    staleTime: Infinity,
  })

  // StrictMode の再マウントでも安全なよう、Object URL の生成と破棄を effect 内で対にする
  const [blobUrl, setBlobUrl] = useState<string | null>(null)
  useEffect(() => {
    const url = URL.createObjectURL(pdfBlob)
    setBlobUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [pdfBlob])

  const [parsed, setParsed] = useState(false)
  const [error, setError] = useState(false)
  const [containerSize, setContainerSize] = useState<{ width: number; height: number } | undefined>(
    undefined
  )
  const [previewSize, setPreviewSize] = useState<{ width: number; height: number } | undefined>(
    undefined
  )
  const [pdf, setPdf] = useState<pdfjs.PDFDocumentProxy | null>(null)
  const numPages = pdf?.numPages ?? null
  const [pageAspect, setPageAspect] = useState<number | null>(null)
  // 描画前に全ラッパへ高さを与え、範囲外ページの offsetTop を canvas なしで正しくする
  const [pageDims, setPageDims] = useState<Map<number, PageDims> | null>(null)
  // document 差し替え時に旧 document の寸法応答（非同期）が新 document を上書きしないための世代番号
  const dimsRequestIdRef = useRef(0)
  const ioRootRef = useRef<HTMLDivElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const ioRef = useRef<IntersectionObserver | null>(null)
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const frameWidth = containerSize?.width
  const pageWidth = frameWidth != null ? Math.floor(frameWidth * zoom) : undefined
  // ブラウザが最後に知らせた枠の幅。ページを並べた幅（frameWidth）に届くまで、少し遅れる
  const frameRef = useRef<{ width: number; clientWidth: number } | null>(null)
  // 重複通知を避け、IO の可視ページが空の間はこのページの周囲を描く。
  const lastReportedPage = useRef<number | null>(null)
  const markPlaceRef = useRef<MarkPlace | null>(null)
  // 端に近い所は真ん中に置けない。移動した先や、大きさを変える前に見ていた所を、次に動かすまで見ていることにする
  const viewedRef = useRef<ViewedPlace | null>(null)
  const reportPage = useCallback(() => {
    const root = ioRootRef.current
    if (!root?.clientHeight || !pageWidth || !pageDims || pendingRestorePageRef.current != null)
      return
    // 枠の幅が変わってからページが並び直すまでは、見ている所がずれて見える。並び直すと、また呼ばれる
    const frame = frameRef.current
    if (frame && (frame.clientWidth !== root.clientWidth || !sameLength(frame.width, frameWidth)))
      return
    const viewed = viewedRef.current
    const place = viewed && atRest(root, viewed) ? viewed : placeInView(root, pageRefs.current)
    const { scrollTop, scrollLeft } = root
    viewedRef.current = { ...place, scrollTop, scrollLeft }
    const page = Number(place.page.dataset.pageNumber)
    if (page === lastReportedPage.current) return
    lastReportedPage.current = page
    onPageChange(page)
  }, [onPageChange, pageDims, pageWidth, frameWidth])

  const shownWidthRef = useRef(pageWidth)
  // 幅が変わると同じスクロール位置に別の所が来るので、見えていた印か、真ん中に見えていた所を真ん中に戻す
  useLayoutEffect(() => {
    const root = ioRootRef.current
    const resized = shownWidthRef.current !== pageWidth
    shownWidthRef.current = pageWidth
    if (!root || !pageWidth) return
    const viewed = viewedRef.current
    if (!resized) {
      // 高さが変わると真ん中が動くので、見ている所を覚え直す
      if (viewed?.clientHeight !== root.clientHeight) viewedRef.current = null
      return
    }
    const mark = markPlaceRef.current?.visible ? markPlaceRef.current : null
    const place = mark ?? viewed
    if (!place) return
    // 先頭を見ていた人には、はじめの行を見せたままにする
    const atTop = !mark && !!viewed?.atTop
    centerPlace(root, place)
    if (atTop) {
      root.scrollTop = 0
      viewedRef.current = { ...placeInView(root, pageRefs.current), x: place.x }
    } else viewedRef.current = viewedPlace(root, place)
  }, [pageWidth, containerSize])

  useLayoutEffect(reportPage, [reportPage, containerSize])

  const ioCallbackRef = useRef<((entries: IntersectionObserverEntry[]) => void) | null>(null)
  const latestRatio = useRef<Map<number, number>>(new Map())

  // ref callback pattern: IO 再生成せずに最新の state を IO callback から参照するため render 中に更新する

  ioCallbackRef.current = (entries: IntersectionObserverEntry[]) => {
    for (const entry of entries) {
      const pageNum = Number((entry.target as HTMLElement).dataset.pageNumber)
      if (!Number.isNaN(pageNum)) {
        latestRatio.current.set(pageNum, entry.intersectionRatio)
      }
    }
    const nextVisiblePages = new Set<number>()
    for (const [page, ratio] of latestRatio.current) {
      if (ratio > 0) nextVisiblePages.add(page)
    }
    setVisiblePages((previous) => {
      if (
        previous.size === nextVisiblePages.size &&
        [...previous].every((page) => nextVisiblePages.has(page))
      ) {
        return previous
      }
      return nextVisiblePages
    })
    // 復元前に先頭ページ 1 を通知すると保存値が上書きされる。IO は跨いだ要素しか再通知しないので蓄積は続ける
    const pendingTarget = pendingRestorePageRef.current
    if (pendingTarget != null) {
      const clamped = numPages != null ? Math.min(pendingTarget, numPages) : pendingTarget
      const targetSeen = entries.some(
        (entry) =>
          Number((entry.target as HTMLElement).dataset.pageNumber) === clamped &&
          entry.intersectionRatio > 0
      )
      // スクロール時に解除すると、スクロール前の観測が後から届いて 1 を通知してしまう
      if (!targetSeen) return
      pendingRestorePageRef.current = null
    }
    reportPage()
  }

  // フルモード: ResizeObserver でスクロールコンテナ幅を計測 → pageWidth を算出。
  useEffect(() => {
    if (mode !== 'full') return
    const el = ioRootRef.current
    if (!el) return

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) {
        const w = Math.floor(entry.contentRect.width)
        const h = Math.floor(entry.contentRect.height)
        frameRef.current = { width: w, clientWidth: el.clientWidth }
        setContainerSize((prev) => {
          if (prev && sameLength(prev.width, w) && sameLength(prev.height, h)) {
            return prev
          }
          return { width: w, height: h }
        })
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [mode])

  useEffect(() => {
    if (mode !== 'full') return
    if (typeof IntersectionObserver === 'undefined') return
    const root = ioRootRef.current
    if (!root) return

    // PDF の再読み込みで numPages が変わったとき古いページ番号を残さない
    latestRatio.current.clear()

    const io = new IntersectionObserver((entries) => ioCallbackRef.current?.(entries), {
      root,
      threshold: [0, 0.25, 0.5, 0.75, 1],
    })
    ioRef.current = io

    // 既に DOM にあるページラッパを observe
    pageRefs.current.forEach((el) => io.observe(el))

    return () => {
      io.disconnect()
      ioRef.current = null
    }
  }, [mode, numPages])

  // 先頭ページが一瞬見えるのを防ぐため描画前に復元し、IO が復元先を観測するまでは幅変更の着地も補正する（issue #1211）
  useLayoutEffect(() => {
    const target = pendingRestorePageRef.current
    const root = ioRootRef.current
    if (target == null || !root || !pageWidth || !pageDims || numPages == null) return
    const clamped = Math.min(target, numPages)
    const wrapper = pageRefs.current.get(clamped)
    if (wrapper == null) {
      // IO の解除条件も満たされなくなるため、ここで解除してページ保存を止めない
      pendingRestorePageRef.current = null
      return
    }
    // smooth は途中ページの IO を余計に発火させるため使わない
    scrollToPage(root, wrapper)
    viewedRef.current = viewedPlace(root, placeAtCenter(root, wrapper))
  }, [numPages, pageDims, pageWidth, containerSize])

  useImperativeHandle(
    props.mode === 'full' ? props.ref : undefined,
    () => ({
      pagePicture: (page, done) => {
        const wrapper = pageRefs.current.get(page)
        if (wrapper) cutOut(wrapper, { left: 0, top: 0, width: 1, height: 1 }, done)
      },
      goToPage: (page, target) => {
        // 寸法と幅の確定前は着地がずれ、幅 0（非表示）では動かないまま復元の待機だけが消える
        if (numPages == null || pageDims == null || !pageWidth) return false
        if (!Number.isInteger(page) || page < 1 || page > numPages) return false
        const wrapper = pageRefs.current.get(page)
        const root = ioRootRef.current
        if (!wrapper || !root) return false
        // 復元の待機を残すと、IO の通知の抑止と幅変更時の再スクロールが移動を打ち消す
        pendingRestorePageRef.current = null
        if (target?.kind === 'region') {
          const { box } = target
          const bounds = wrapper.getBoundingClientRect()
          centerPoint(
            root,
            bounds.left + bounds.width * (box.left + box.width / 2),
            bounds.top + bounds.height * (box.top + box.height / 2)
          )
        } else {
          const rect =
            target && target.kind !== 'page'
              ? passageRange(wrapper, target)?.getBoundingClientRect()
              : undefined
          if (rect?.height) {
            centerPoint(root, rect.left + rect.width / 2, rect.top + rect.height / 2)
          } else {
            scrollToPage(root, wrapper)
          }
        }
        const atTop = page === 1 && root.scrollTop <= 0
        viewedRef.current = viewedPlace(root, placeAtCenter(root, wrapper), atTop)
        // 端に近いページへの移動では、スクロールの位置が変わらず通知も来ないことがある
        reportPage()
        return true
      },
    }),
    [numPages, pageDims, pageWidth, reportPage]
  )

  // プレビューモード: コンテナに収まるように計測。
  useEffect(() => {
    if (mode !== 'preview') return
    const el = previewRef.current
    if (!el) return

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) {
        const w = Math.floor(entry.contentRect.width)
        const h = Math.floor(entry.contentRect.height)
        setPreviewSize((prev) => {
          if (prev && Math.abs(prev.width - w) < 2 && Math.abs(prev.height - h) < 2) {
            return prev
          }
          return { width: w, height: h }
        })
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [mode])

  // 縦長 PDF がコンテナ高さを超えて見切れないよう、アスペクト比を考慮して収める
  const previewWidth =
    pageAspect != null && previewSize
      ? Math.min(previewSize.width, previewSize.height * pageAspect)
      : previewSize?.width

  const handleLoadSuccess = (pdf: pdfjs.PDFDocumentProxy) => {
    const count = pdf.numPages
    setParsed(true)
    setPdf(pdf)
    setError(false)
    onLoadSuccess?.(count)
    if (mode === 'full') {
      lastReportedPage.current = null
      viewedRef.current = null
      latestRatio.current.clear()
      setVisiblePages(new Set())
      // getViewport は画像デコードや canvas 描画を伴わないので全ページ分を一括で取る（issue #1227）
      const requestId = ++dimsRequestIdRef.current
      setPageDims(null)
      void (async () => {
        const results = await Promise.allSettled(
          Array.from({ length: count }, (_, i) =>
            pdf.getPage(i + 1).then((page) => page.getViewport({ scale: 1 }))
          )
        )
        if (dimsRequestIdRef.current !== requestId) return
        const dims = new Map<number, PageDims>()
        let fallback: PageDims | null = null
        results.forEach((result, i) => {
          if (result.status === 'fulfilled' && result.value.width > 0 && result.value.height > 0) {
            const value = { width: result.value.width, height: result.value.height }
            dims.set(i + 1, value)
            fallback ??= value
          }
        })
        // 高さ 0 の穴でスクロールが破綻しないよう、取得に失敗したページは成功ページの寸法で近似する
        const fallbackDims = fallback ?? FALLBACK_PAGE_DIMS
        for (let page = 1; page <= count; page++) {
          if (!dims.has(page)) dims.set(page, fallbackDims)
        }
        setPageDims(dims)
      })()
    }
  }

  // ページの実寸アスペクト比を取得。preview モードで contain 表示に使う。
  const handlePageLoadSuccess = (page: {
    getViewport: (opt: { scale: number }) => { width: number; height: number }
  }) => {
    const viewport = page.getViewport({ scale: 1 })
    if (viewport.width > 0 && viewport.height > 0) {
      setPageAspect(viewport.width / viewport.height)
    }
  }

  // react-pdf が渡す Error を捨てず、診断のため console に残す（プロジェクトにログ基盤が無いため）。
  const handleLoadError = (loadError: Error) => {
    console.error('PDF の読み込みに失敗しました', loadError)
    setError(true)
    onError?.()
  }

  // ページラッパの ref を登録し、IO が有効なら observe する
  const registerPageRef = useCallback(
    (pageNumber: number) => (el: HTMLDivElement | null) => {
      if (el) {
        pageRefs.current.set(pageNumber, el)
        ioRef.current?.observe(el)
      } else {
        pageRefs.current.delete(pageNumber)
      }
    },
    []
  )

  if (props.mode === 'preview') {
    const { currentPage, tapNavigation = false } = props
    return (
      <div className="relative flex h-full flex-col">
        {!parsed && !error && (
          <div className="absolute inset-0 z-10">
            <PdfSkeleton />
          </div>
        )}
        {/* キャンバス領域 */}
        <div
          ref={previewRef}
          className="flex flex-1 items-center justify-center overflow-hidden bg-muted/30"
        >
          {error && (
            <div className="flex flex-col items-center gap-2 text-muted-foreground">
              <FileX className="size-6" />
              <p className="text-xs">読み込みに失敗しました</p>
            </div>
          )}
          {!error && blobUrl && (
            <Document
              file={blobUrl}
              options={PDF_OPTIONS}
              onLoadSuccess={handleLoadSuccess}
              onLoadError={handleLoadError}
              className={`transition-opacity duration-300 ease-out ${parsed ? 'opacity-100' : 'opacity-0'}`}
            >
              {/* タップ送り領域をページ範囲に限定するため、ページ実寸に一致させる */}
              <div className="relative w-fit">
                <Page
                  pageNumber={currentPage}
                  renderTextLayer={false}
                  renderAnnotationLayer={false}
                  width={previewWidth}
                  onLoadSuccess={handlePageLoadSuccess}
                />

                {/* 正規導線はコントロールストリップなので、タッチ専用の補助として a11y ツリーから外す */}
                {tapNavigation && parsed && (
                  <>
                    <button
                      type="button"
                      aria-label="前のページへ移動"
                      aria-hidden="true"
                      tabIndex={-1}
                      onClick={() => {
                        if (currentPage > 1) onPageChange(currentPage - 1)
                      }}
                      disabled={currentPage <= 1}
                      className="absolute inset-y-0 start-0 w-1/2 disabled:pointer-events-none"
                    />
                    <button
                      type="button"
                      aria-label="次のページへ移動"
                      aria-hidden="true"
                      tabIndex={-1}
                      onClick={() => {
                        if (totalPages == null || currentPage < totalPages) {
                          onPageChange(currentPage + 1)
                        }
                      }}
                      disabled={totalPages != null && currentPage >= totalPages}
                      className="absolute inset-y-0 end-0 w-1/2 disabled:pointer-events-none"
                    />
                  </>
                )}
              </div>
            </Document>
          )}
        </div>

        {/* コントロールストリップ */}
        <div className="flex h-8 items-center justify-between border-t border-border bg-background/50 px-2">
          <button
            onClick={() => onPageChange(currentPage - 1)}
            disabled={currentPage <= 1}
            className="p-1 text-muted-foreground transition-colors hover:text-foreground disabled:opacity-30"
            aria-label="前のページ"
          >
            <ChevronLeft className="size-4 rtl:-scale-x-100" />
          </button>
          <span className="text-xs text-muted-foreground">
            <bdi dir="ltr">
              {currentPage} / {totalPages ?? '?'}
            </bdi>
          </span>
          <button
            onClick={() => onPageChange(currentPage + 1)}
            disabled={totalPages != null && currentPage >= totalPages}
            className="p-1 text-muted-foreground transition-colors hover:text-foreground disabled:opacity-30"
            aria-label="次のページ"
          >
            <ChevronRight className="size-4 rtl:-scale-x-100" />
          </button>
        </div>
      </div>
    )
  }

  const canvasPages = new Set<number>()
  if (numPages != null) {
    for (const visiblePage of visiblePages) {
      addPageWindow(canvasPages, visiblePage, numPages)
    }
    // IO の初回配信前と復元中は anchor 周辺も描画し、初期ページを白紙にしない。
    if (visiblePages.size === 0 || pendingRestorePageRef.current != null) {
      const anchorPage = pendingRestorePageRef.current ?? lastReportedPage.current ?? 1
      addPageWindow(canvasPages, Math.min(anchorPage, numPages), numPages)
    }
  }

  // full モード: 全ページ fit-width 縦スクロール
  return (
    <div className="relative flex h-full flex-col items-center bg-background">
      {!parsed && !error && (
        <div className="absolute inset-0 z-10">
          <PdfSkeleton />
        </div>
      )}
      {/* overflow-auto: zoom >100% 時に横スクロールを有効にする */}
      {/* スクロールバーの出現で幅が縮み復元の着地がずれないよう、ガターを最初から確保する */}
      <div
        ref={ioRootRef}
        onScroll={reportPage}
        // user-select で止めると全ページの文字のスタイルを計算し直し、148 ページの教材で 0.2 秒遅れる
        onMouseDown={props.drawing ? stopSelection : undefined}
        className="flex w-full flex-1 overflow-auto px-4 py-4 [scrollbar-gutter:stable]"
      >
        {error && (
          <div className="m-auto flex flex-col items-center justify-center gap-3 text-muted-foreground">
            <FileX className="size-10" />
            <p className="text-sm">読み込みに失敗しました</p>
          </div>
        )}
        {!error && blobUrl && (
          <Document
            file={blobUrl}
            options={PDF_OPTIONS}
            onLoadSuccess={handleLoadSuccess}
            onLoadError={handleLoadError}
            className={`mx-auto transition-opacity duration-800 ease-out ${parsed ? 'opacity-100' : 'opacity-0'}`}
          >
            {numPages != null &&
              pageDims != null &&
              Array.from({ length: numPages }, (_, i) => i + 1).map((pageNumber) => {
                const mark = props.mark?.pageNumber === pageNumber ? props.mark : null
                const box = mark?.kind === 'region' ? mark.box : null
                const dims = pageDims.get(pageNumber)
                // react-pdf の canvas 高さと計算順まで同じ式にして 1px のズレも作らない
                const wrapperHeight =
                  pageWidth != null && dims != null
                    ? Math.floor(dims.height * (pageWidth / dims.width))
                    : undefined
                return (
                  <div
                    key={pageNumber}
                    data-page-number={pageNumber}
                    ref={registerPageRef(pageNumber)}
                    // PDF のページ地色は dark テーマでも白なので、範囲外のプレースホルダを白紙に見せる
                    className="relative mx-auto mb-4 bg-white"
                    style={{ width: pageWidth, height: wrapperHeight }}
                  >
                    {/* 範囲外は canvas と AnnotationLayer を外し、textLayer だけを残す */}
                    <VirtualizedPdfPage
                      pageNumber={pageNumber}
                      renderCanvas={canvasPages.has(pageNumber)}
                      width={pageWidth}
                    />
                    {(box || mark?.kind === 'page') && (
                      <div
                        aria-hidden="true"
                        className="quri-region-frame pointer-events-none absolute z-10 rounded-sm"
                        style={
                          box
                            ? {
                                left: box.left * 100 + '%',
                                top: box.top * 100 + '%',
                                width: box.width * 100 + '%',
                                height: box.height * 100 + '%',
                              }
                            : { inset: 0 }
                        }
                      />
                    )}
                    {pdf && props.onPickObject && !props.drawing && canvasPages.has(pageNumber) && (
                      <ObjectPicking
                        pdf={pdf}
                        pageNumber={pageNumber}
                        onPick={props.onPickObject}
                      />
                    )}
                    {props.drawing && canvasPages.has(pageNumber) && (
                      <RegionDrawing pageNumber={pageNumber} onDraw={props.drawing.onDraw} />
                    )}
                  </div>
                )
              })}
          </Document>
        )}
        {pageDims && !props.drawing && (props.renderPassageAction || props.mark) && (
          <PageOverlay
            root={ioRootRef}
            markPlaceRef={markPlaceRef}
            renderPassageAction={props.renderPassageAction}
            mark={props.mark}
          />
        )}
      </div>
    </div>
  )
}
