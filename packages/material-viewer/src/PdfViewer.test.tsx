import React, { Suspense } from 'react'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import { ErrorBoundary } from 'react-error-boundary'
import { PdfViewer } from './PdfViewer'
import type { PdfViewerFullProps, PdfViewerHandle } from './PdfViewer'
import type { RegionDrawingProps } from './RegionDrawing'

// --- IntersectionObserver / ResizeObserver stubs ---

let ioCallback: IntersectionObserverCallback | null = null
const mockObserve = vi.fn()
const mockDisconnect = vi.fn()

function resetIO() {
  ioCallback = null
  mockObserve.mockClear()
  mockDisconnect.mockClear()
  ;(globalThis as Record<string, unknown>).IntersectionObserver = class {
    observe = mockObserve
    disconnect = mockDisconnect
    unobserve = vi.fn()
    takeRecords = vi.fn()
    root = null
    rootMargin = ''
    thresholds = [] as number[]
    constructor(cb: IntersectionObserverCallback) {
      ioCallback = cb
    }
  }
}

const ioEntry = (target: Element, ratio: number) =>
  ({
    target,
    isIntersecting: ratio > 0,
    intersectionRatio: ratio,
    boundingClientRect: {} as DOMRectReadOnly,
    intersectionRect: {} as DOMRectReadOnly,
    rootBounds: null,
    time: 0,
  }) as IntersectionObserverEntry

// jsdom はスクロールを計算しないので、検証できるのは呼び出し対象と引数まで（着地は実機で確認する）
let scrollIntoViewCalls: Array<{ target: Element; arg: unknown }> = []
// 観測中の ResizeObserver。テストの途中でコンテナの幅を変えるときに使う
const observedResizes = new Set<{ observer: ResizeObserver; target: Element }>()

function resizeContainer(width: number, height = 1200) {
  act(() => {
    for (const { observer, target } of [...observedResizes]) {
      const entry = { target, contentRect: { width, height } }
      ;(observer as unknown as { cb: ResizeObserverCallback }).cb(
        [entry as unknown as ResizeObserverEntry],
        observer
      )
    }
  })
}

beforeAll(() => {
  // レイアウト済みコンテナを模擬し、observe 時にサイズを同期配信して pageWidth / previewWidth を確定させる
  ;(globalThis as Record<string, unknown>).ResizeObserver = class {
    cb: ResizeObserverCallback
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb
    }
    observe(el: Element) {
      observedResizes.add({ observer: this as unknown as ResizeObserver, target: el })
      const rect = mockPdfConfig.resizeContentRect
      if (rect) {
        this.cb(
          [{ target: el, contentRect: rect } as unknown as ResizeObserverEntry],
          this as unknown as ResizeObserver
        )
      }
    }
    unobserve() {}
    disconnect() {
      for (const entry of observedResizes) {
        if (entry.observer === (this as unknown as ResizeObserver)) observedResizes.delete(entry)
      }
    }
  }
  // 枠の幅は、はじめから ResizeObserver で配る幅と同じにする（jsdom では 0 になる）
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    get: () => 800,
    configurable: true,
  })
  // 常に IntersectionObserver を提供（特化テスト以外は no-op）。
  resetIO()
  Element.prototype.scrollIntoView = function (
    this: Element,
    arg?: boolean | ScrollIntoViewOptions
  ) {
    scrollIntoViewCalls.push({ target: this, arg })
  }
})

// --- react-pdf mock ---

type MockDocumentProps = {
  onLoadSuccess?: (pdf: {
    numPages: number
    getPage: (pageNumber: number) => Promise<{
      getViewport: (opts: { scale: number }) => { width: number; height: number }
    }>
  }) => void
  onLoadError?: (error: Error) => void
  children?: React.ReactNode
  [key: string]: unknown
}

type MockPageProps = {
  pageNumber?: number
  onLoadSuccess?: (page: {
    getViewport: (opts: { scale: number }) => { width: number; height: number }
    cleanup: () => boolean
  }) => void
  [key: string]: unknown
}

const mockPdfConfig = {
  numPages: 5,
  // 非 null なら onLoadSuccess の代わりに onLoadError(error) を呼ぶ
  loadError: null as Error | null,
  pageLoadSuccessSpy: vi.fn(),
  // load 副作用を処理し終えたページ番号。回数ではなく集合なので StrictMode の二重実行でも動かない
  pageEffectDonePages: new Set<number>(),
  // Page に渡された props を記録する（仮想化ウィンドウ / AnnotationLayer の検証に使う）
  pageProps: [] as Array<{
    pageNumber?: number
    renderMode?: string
    renderAnnotationLayer?: boolean
    renderTextLayer?: boolean
    className?: string
  }>,
  lastOptions: undefined as Record<string, unknown> | undefined,
  // true にすると triggerLoad の手動呼び出しまでロードを保留する
  deferLoad: false,
  // defer の有無に関わらず保持され、再呼び出しで document の再ロードを再現できる
  triggerLoad: null as (() => void) | null,
  // ページ番号ごとの scale=1 寸法。未指定ページは 800x1200（プレースホルダ高の検証用）
  pageDimsFor: new Map<number, { width: number; height: number }>(),
  // Page が保持する PDFPageProxy.cleanup の呼び出しをページ番号ごとに記録する
  pageCleanupSpies: new Map<number, ReturnType<typeof vi.fn>>(),
  // 指定ページ番号の document.getPage() を reject させる（寸法フォールバックの検証用）
  getPageErrorFor: [] as number[],
  // ResizeObserver が配信するコンテナサイズ。null にすると配信せず pageWidth を未確定のままにする
  resizeContentRect: { width: 800, height: 1200 } as { width: number; height: number } | null,
}

function makeDocumentProxy() {
  return {
    numPages: mockPdfConfig.numPages,
    getPage: (pageNumber: number) => {
      if (mockPdfConfig.getPageErrorFor.includes(pageNumber)) {
        return Promise.reject(new Error('getPage failed'))
      }
      const dims = mockPdfConfig.pageDimsFor.get(pageNumber) ?? { width: 800, height: 1200 }
      return Promise.resolve({
        getViewport: ({ scale }: { scale: number }) => ({
          width: dims.width * scale,
          height: dims.height * scale,
        }),
      })
    },
  }
}

vi.mock('react-pdf', () => ({
  Document: ({ onLoadSuccess, onLoadError, children, options, ...props }: MockDocumentProps) => {
    mockPdfConfig.lastOptions = options as Record<string, unknown> | undefined
    React.useEffect(() => {
      const fire = () => {
        if (mockPdfConfig.loadError) {
          onLoadError?.(mockPdfConfig.loadError)
        } else {
          onLoadSuccess?.(makeDocumentProxy())
        }
      }
      mockPdfConfig.triggerLoad = fire
      if (!mockPdfConfig.deferLoad) {
        fire()
      }
    }, []) // eslint-disable-line react-hooks/exhaustive-deps -- react-pdf と同じくマウント時に一度だけロードする
    return (
      <div data-testid="pdf-document" {...(props as Record<string, unknown>)}>
        {children}
      </div>
    )
  },
  Page: ({ pageNumber, onLoadSuccess, ...props }: MockPageProps) => {
    const cleanupSpyRef = React.useRef(vi.fn(() => true))
    if (typeof pageNumber === 'number') {
      mockPdfConfig.pageCleanupSpies.set(pageNumber, cleanupSpyRef.current)
    }
    React.useEffect(() => {
      if (onLoadSuccess) {
        mockPdfConfig.pageLoadSuccessSpy()
        onLoadSuccess({
          getViewport: ({ scale }: { scale: number }) => ({
            width: 800 * scale,
            height: 1200 * scale,
          }),
          cleanup: cleanupSpyRef.current,
        })
      }
      if (typeof pageNumber === 'number') {
        mockPdfConfig.pageEffectDonePages.add(pageNumber)
      }
    }, []) // eslint-disable-line react-hooks/exhaustive-deps -- マウント時の load だけを模擬する
    // Page に渡された props を記録（仮想化ウィンドウ / AnnotationLayer の検証に使う）
    mockPdfConfig.pageProps.push({
      pageNumber,
      renderMode: props.renderMode as string | undefined,
      renderAnnotationLayer: props.renderAnnotationLayer as boolean | undefined,
      renderTextLayer: props.renderTextLayer as boolean | undefined,
      className: props.className as string | undefined,
    })
    return <div data-testid="pdf-page" data-page={pageNumber} />
  },
  pdfjs: { GlobalWorkerOptions: { workerSrc: '' } },
}))

// 再レンダーのたびに pageProps へ追記されるため、検証は「ページ番号ごとの最新の記録」で行う
function latestPagePropsByNumber() {
  const latest = new Map<number, (typeof mockPdfConfig.pageProps)[number]>()
  for (const props of mockPdfConfig.pageProps) {
    if (typeof props.pageNumber === 'number') {
      latest.set(props.pageNumber, props)
    }
  }
  return latest
}

// --- Wrapper ---

function Wrapper({ children }: { children: React.ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return (
    <QueryClientProvider client={queryClient}>
      <ErrorBoundary fallback={<div>エラーが発生しました</div>}>
        <Suspense fallback={<div>読み込み中...</div>}>{children}</Suspense>
      </ErrorBoundary>
    </QueryClientProvider>
  )
}

const defaultProps = {
  url: 'https://example.com/test.pdf',
  mode: 'preview' as const,
  currentPage: 1,
  onPageChange: vi.fn(),
}

// Page の passive effect はラッパの DOM 出現より後に走るため、ラッパ数だけでなく load 副作用の完了も待つ
async function waitForPagesReady(expected: number) {
  await waitFor(() => {
    expect(document.querySelectorAll('[data-page-number]').length).toBe(expected)
    expect(mockPdfConfig.pageEffectDonePages.size).toBe(expected)
  })
}

describe('PdfViewer', () => {
  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(new ArrayBuffer(8), { status: 200 })
    )
    // mock 設定をデフォルト（5ページ・エラーなし）に戻す
    mockPdfConfig.numPages = 5
    mockPdfConfig.loadError = null
    mockPdfConfig.pageLoadSuccessSpy.mockClear()
    mockPdfConfig.pageEffectDonePages = new Set()
    mockPdfConfig.pageProps = []
    mockPdfConfig.lastOptions = undefined
    mockPdfConfig.deferLoad = false
    mockPdfConfig.triggerLoad = null
    mockPdfConfig.pageDimsFor = new Map()
    mockPdfConfig.pageCleanupSpies = new Map()
    mockPdfConfig.getPageErrorFor = []
    mockPdfConfig.resizeContentRect = { width: 800, height: 1200 }
    scrollIntoViewCalls = []
    // beforeAll の assign が restoreAllMocks や StrictMode の多重マウントで上書きされる場合に備える
    resetIO()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  // --- プレビューモード（従来通り・単一ページサムネイル） ---

  it('プレビューモードでページコントロールとページインジケータを表示する', async () => {
    render(<PdfViewer {...defaultProps} totalPages={5} />, { wrapper: Wrapper })

    await waitFor(() => {
      expect(screen.getByLabelText('前のページ')).toBeInTheDocument()
    })

    expect(screen.getByLabelText('次のページ')).toBeInTheDocument()
    expect(screen.getByText('1 / 5')).toBeInTheDocument()
  })

  it('プレビューモードで前/次ボタンを押すと onPageChange が呼ばれる', async () => {
    const onPageChange = vi.fn()
    render(
      <PdfViewer {...defaultProps} currentPage={3} totalPages={5} onPageChange={onPageChange} />,
      { wrapper: Wrapper }
    )

    await waitFor(() => {
      expect(screen.getByLabelText('前のページ')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByLabelText('前のページ'))
    expect(onPageChange).toHaveBeenCalledWith(2)

    fireEvent.click(screen.getByLabelText('次のページ'))
    expect(onPageChange).toHaveBeenCalledWith(4)
  })

  it('プレビューモードで1ページ目は前へボタンが無効になる', async () => {
    render(<PdfViewer {...defaultProps} currentPage={1} totalPages={5} />, { wrapper: Wrapper })

    await waitFor(() => {
      expect(screen.getByLabelText('前のページ')).toBeInTheDocument()
    })

    expect(screen.getByLabelText('前のページ')).toBeDisabled()
  })

  it('プレビューモードで最終ページは次へボタンが無効になる', async () => {
    render(<PdfViewer {...defaultProps} currentPage={5} totalPages={5} />, { wrapper: Wrapper })

    await waitFor(() => {
      expect(screen.getByLabelText('次のページ')).toBeInTheDocument()
    })

    expect(screen.getByLabelText('次のページ')).toBeDisabled()
  })

  // --- preview タップ送り（tapNavigation・従来通り） ---

  it('プレビューモードで右側タップ領域を押すと次のページに移動する', async () => {
    const onPageChange = vi.fn()
    render(
      <PdfViewer
        {...defaultProps}
        currentPage={3}
        totalPages={5}
        onPageChange={onPageChange}
        tapNavigation
      />,
      { wrapper: Wrapper }
    )

    await waitFor(() => {
      expect(screen.getByLabelText('次のページへ移動')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByLabelText('次のページへ移動'))
    expect(onPageChange).toHaveBeenCalledWith(4)
  })

  it('プレビューモードで左側タップ領域を押すと前のページに移動する', async () => {
    const onPageChange = vi.fn()
    render(
      <PdfViewer
        {...defaultProps}
        currentPage={3}
        totalPages={5}
        onPageChange={onPageChange}
        tapNavigation
      />,
      { wrapper: Wrapper }
    )

    await waitFor(() => {
      expect(screen.getByLabelText('前のページへ移動')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByLabelText('前のページへ移動'))
    expect(onPageChange).toHaveBeenCalledWith(2)
  })

  it('プレビューモードで tapNavigation を渡さない場合はタップ領域を表示しない', async () => {
    render(<PdfViewer {...defaultProps} totalPages={5} />, { wrapper: Wrapper })

    await waitFor(() => {
      expect(screen.getByLabelText('前のページ')).toBeInTheDocument()
    })

    expect(screen.queryByLabelText('前のページへ移動')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('次のページへ移動')).not.toBeInTheDocument()
  })

  // --- CMap / 標準フォント設定（日本語など CID-keyed フォントの文字化け防止） ---

  it('Document に CMap と標準フォントの取得先を options で渡す', async () => {
    render(<PdfViewer {...defaultProps} totalPages={5} />, { wrapper: Wrapper })

    await waitFor(() => {
      expect(screen.getByTestId('pdf-document')).toBeInTheDocument()
    })

    expect(mockPdfConfig.lastOptions).toBeDefined()
    expect(mockPdfConfig.lastOptions?.cMapUrl).toMatch(/\/cmaps\/$/)
    expect(mockPdfConfig.lastOptions?.cMapPacked).toBe(true)
    expect(mockPdfConfig.lastOptions?.standardFontDataUrl).toMatch(/\/standard_fonts\/$/)
  })

  // --- onLoadSuccess ---

  it('ドキュメントロード成功時に onLoadSuccess を numPages と共に呼ぶ', async () => {
    const onLoadSuccess = vi.fn()
    render(<PdfViewer {...defaultProps} onLoadSuccess={onLoadSuccess} />, { wrapper: Wrapper })

    await waitFor(() => {
      expect(onLoadSuccess).toHaveBeenCalledWith(5)
    })
  })

  // --- フルモード（縦スクロール型） ---

  it('フルモードでは全5ページが縦に並んでレンダリングされる', async () => {
    render(<PdfViewer {...defaultProps} mode="full" totalPages={5} />, { wrapper: Wrapper })

    // ページは onLoadSuccess → setNumPages の再レンダー後に描画されるため waitFor で待つ
    await waitFor(() => {
      expect(screen.getAllByTestId('pdf-page')).toHaveLength(5)
    })
  })

  it('フルモードではページ送りボタンが表示されない', async () => {
    render(<PdfViewer {...defaultProps} mode="full" totalPages={5} />, { wrapper: Wrapper })

    await waitFor(() => {
      expect(screen.getByTestId('pdf-document')).toBeInTheDocument()
    })

    expect(screen.queryByLabelText('前のページ')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('次のページ')).not.toBeInTheDocument()
  })

  it('フルモードでは矢印キーを押しても onPageChange が呼ばれない', async () => {
    const onPageChange = vi.fn()
    render(<PdfViewer {...defaultProps} mode="full" totalPages={5} onPageChange={onPageChange} />, {
      wrapper: Wrapper,
    })

    await waitFor(() => {
      expect(screen.getByTestId('pdf-document')).toBeInTheDocument()
    })

    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(onPageChange).not.toHaveBeenCalled()
  })

  it('フルモードではタップ送り領域が表示されない（縦スクロールのため不要・型でも非対応）', async () => {
    render(<PdfViewer {...defaultProps} mode="full" totalPages={5} />, { wrapper: Wrapper })

    await waitFor(() => {
      expect(screen.getByTestId('pdf-document')).toBeInTheDocument()
    })

    expect(screen.queryByLabelText('前のページへ移動')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('次のページへ移動')).not.toBeInTheDocument()
  })

  // jsdom にはレイアウトがないため、高さは描画された枠から取り、ページ間を 16px とする。
  function layoutPages(height: number, scrollTop: number) {
    const doc = screen.getByTestId('pdf-document')
    const root = doc.parentElement!
    const pages = Array.from(doc.querySelectorAll<HTMLElement>('[data-page-number]'))
    const stride = () => parseFloat(pages[0].style.height) + 16
    // ブラウザは、スクロールの位置を中身の端までに収める
    const within = (value: number, size: number, frame: number) =>
      Math.max(0, Math.min(value, (size || Infinity) - frame))
    const offset = { top: 0, left: 0 }
    Object.defineProperties(root, {
      clientHeight: { value: height, configurable: true },
      scrollHeight: { get: () => pages.length * stride(), configurable: true },
      scrollWidth: {
        get: () => Math.max(root.clientWidth, parseFloat(pages[0].style.width)),
        configurable: true,
      },
      scrollTop: {
        get: () => within(offset.top, root.scrollHeight, root.clientHeight),
        set: (value: number) => (offset.top = within(value, root.scrollHeight, root.clientHeight)),
        configurable: true,
      },
      scrollLeft: {
        get: () => within(offset.left, root.scrollWidth, root.clientWidth),
        set: (value: number) => (offset.left = within(value, root.scrollWidth, root.clientWidth)),
        configurable: true,
      },
    })
    root.getBoundingClientRect = () => new DOMRect(0, 0, 800, height)
    pages.forEach((page, i) => {
      vi.spyOn(page, 'getBoundingClientRect').mockImplementation(() => {
        const width = parseFloat(page.style.width)
        const view = root.getBoundingClientRect().width
        const left = Math.max(0, (view - width) / 2) - root.scrollLeft
        return new DOMRect(left, i * stride() - root.scrollTop, width, stride() - 16)
      })
    })
    root.scrollTop = scrollTop
    return root
  }

  /** 表示領域の真ん中が、そのページのどこに当たるか（幅と高さに対する割合） */
  function centerOn(pageNumber: number, root: Element) {
    const view = root.getBoundingClientRect()
    const page = document
      .querySelector(`[data-page-number="${pageNumber}"]`)!
      .getBoundingClientRect()
    return {
      x: (view.width / 2 - page.left) / page.width,
      y: (view.height / 2 - page.top) / page.height,
    }
  }

  it.each([
    [1580, 0],
    [1000, 282],
  ])(
    '高さ %i で複数ページが全部見えているときは中央のページだけを知らせる',
    async (height, scrollTop) => {
      const onPageChange = vi.fn()
      render(<PdfViewer {...defaultProps} mode="full" zoom={0.25} onPageChange={onPageChange} />, {
        wrapper: Wrapper,
      })
      await waitForPagesReady(5)
      const root = layoutPages(height, scrollTop)
      fireEvent.scroll(root)
      fireEvent.scroll(root)
      expect(onPageChange.mock.calls).toEqual([[3]])
    }
  )

  it('ページ間を 2px スクロールすると、中央に近い側に切り替わる', async () => {
    const onPageChange = vi.fn()
    render(<PdfViewer {...defaultProps} mode="full" zoom={0.25} onPageChange={onPageChange} />, {
      wrapper: Wrapper,
    })
    await waitForPagesReady(5)
    const root = layoutPages(1000, 123)
    fireEvent.scroll(root)
    root.scrollTop += 2
    fireEvent.scroll(root)
    expect(onPageChange.mock.calls).toEqual([[2], [3]])
  })

  it('上下端では中央に別のページがあっても先頭と最終ページを知らせる', async () => {
    const onPageChange = vi.fn()
    render(<PdfViewer {...defaultProps} mode="full" zoom={0.25} onPageChange={onPageChange} />, {
      wrapper: Wrapper,
    })
    await waitForPagesReady(5)
    const root = layoutPages(1000, 0)
    fireEvent.scroll(root)
    // 端数の倍率では、いちばん下まで送っても整数の高さに 1px 近く届かない
    root.scrollTop = root.scrollHeight - root.clientHeight - 0.6
    fireEvent.scroll(root)
    expect(onPageChange.mock.calls).toEqual([[1], [5]])
  })

  it.each([
    ['拡大', 0.5, 0.75, 0],
    ['縮小', 1, 0.5, 0],
    ['横にはみ出す倍率での拡大', 2, 3, 600],
  ])(
    '%sをしても、真ん中に見えていた所と見ているページが変わらない',
    async (_, before, after, scrollLeft) => {
      const onPageChange = vi.fn()
      const props = { ...defaultProps, mode: 'full' as const, onPageChange }
      const { rerender } = render(<PdfViewer {...props} zoom={before} />, { wrapper: Wrapper })
      await waitForPagesReady(5)
      const root = layoutPages(400, 0)
      const page = document.querySelector('[data-page-number="4"]')!
      root.scrollTop = page.getBoundingClientRect().top
      root.scrollLeft = scrollLeft
      fireEvent.scroll(root)
      const { x, y } = centerOn(4, root)
      rerender(<PdfViewer {...props} zoom={after} />)
      expect(centerOn(4, root)).toEqual({ x: expect.closeTo(x, 5), y: expect.closeTo(y, 5) })
      expect(onPageChange.mock.calls).toEqual([[4]])
    }
  )

  it.each([
    ['最後のページ', 5, 800],
    ['先頭のページの途中', 1, 800],
    ['小さくした間に枠の幅が 2px 変わったとき', 5, 802],
  ])(
    '真ん中に置けないほど小さくしてから戻しても、見ていた所に戻る（%s）',
    async (_, pageNumber, width) => {
      const props = { ...defaultProps, mode: 'full' as const }
      const { rerender } = render(<PdfViewer {...props} zoom={3} />, { wrapper: Wrapper })
      await waitForPagesReady(5)
      const root = layoutPages(400, 0)
      const page = document.querySelector(`[data-page-number="${pageNumber}"]`)!
      root.scrollTop = page.getBoundingClientRect().top + 2000
      root.scrollLeft = 1200
      fireEvent.scroll(root)
      const { x, y } = centerOn(pageNumber, root)
      rerender(<PdfViewer {...props} zoom={0.25} />)
      fireEvent.scroll(root)
      Object.defineProperty(root, 'clientWidth', { value: width, configurable: true })
      root.getBoundingClientRect = () => new DOMRect(0, 0, width, 400)
      resizeContainer(width, 400)
      rerender(<PdfViewer {...props} zoom={3} />)
      fireEvent.scroll(root)
      expect(centerOn(pageNumber, root)).toEqual({
        x: expect.closeTo(x, 5),
        y: expect.closeTo(y, 5),
      })
    }
  )

  it('枠の幅だけが先に変わった間の位置を、見ている所と取り違えない', async () => {
    render(<PdfViewer {...defaultProps} mode="full" zoom={3} />, { wrapper: Wrapper })
    await waitForPagesReady(5)
    const root = layoutPages(400, 3000)
    root.scrollLeft = 1200
    fireEvent.scroll(root)
    const { x, y } = centerOn(1, root)
    // チャットを閉じると枠が先に広がり、ブラウザが右端に合わせて横の位置を詰める
    Object.defineProperty(root, 'clientWidth', { value: 1200, configurable: true })
    root.getBoundingClientRect = () => new DOMRect(0, 0, 1200, 400)
    root.scrollLeft = 1100
    fireEvent.scroll(root)
    resizeContainer(1200, 400)
    expect(centerOn(1, root)).toEqual({ x: expect.closeTo(x, 5), y: expect.closeTo(y, 5) })
    root.scrollLeft += 300
    fireEvent.scroll(root)
    const moved = centerOn(1, root)
    resizeContainer(1000, 400)
    expect(centerOn(1, root).x).toBeCloseTo(moved.x, 5)
  })

  it('スマホを横にして幅と高さが一緒に変わっても、途中で別のページを知らせない', async () => {
    const onPageChange = vi.fn()
    render(<PdfViewer {...defaultProps} mode="full" onPageChange={onPageChange} />, {
      wrapper: Wrapper,
    })
    await waitForPagesReady(5)
    const root = layoutPages(400, 0)
    const page = document.querySelector('[data-page-number="3"]')!
    root.scrollTop = page.getBoundingClientRect().top + 900
    fireEvent.scroll(root)
    const { x, y } = centerOn(3, root)
    // 枠が先に変わり、ページはまだ前の幅のまま。真ん中には次のページが来ている
    Object.defineProperty(root, 'clientWidth', { value: 1200, configurable: true })
    Object.defineProperty(root, 'clientHeight', { value: 900, configurable: true })
    root.getBoundingClientRect = () => new DOMRect(0, 0, 1200, 900)
    fireEvent.scroll(root)
    resizeContainer(1200, 900)
    expect(onPageChange.mock.calls).toEqual([[3]])
    expect(centerOn(3, root)).toEqual({ x: expect.closeTo(x, 5), y: expect.closeTo(y, 5) })
  })

  it('端に近くて真ん中に置けない倍率に変えても、次に動かすまでは同じページを知らせる', async () => {
    const onPageChange = vi.fn()
    const props = { ...defaultProps, mode: 'full' as const, onPageChange }
    const { rerender } = render(<PdfViewer {...props} zoom={1} />, { wrapper: Wrapper })
    await waitForPagesReady(5)
    const root = layoutPages(1000, 1300)
    fireEvent.scroll(root)
    rerender(<PdfViewer {...props} zoom={0.25} />)
    expect(root.scrollTop).toBe(0)
    fireEvent.scroll(root)
    expect(onPageChange.mock.calls).toEqual([[2]])
    rerender(<PdfViewer {...props} zoom={1} />)
    expect(onPageChange.mock.calls).toEqual([[2]])
    root.scrollTop = 0
    fireEvent.scroll(root)
    expect(onPageChange.mock.calls).toEqual([[2], [1]])
  })

  it('一度たたんだ画面を開き直しても、見ていた所に戻る', async () => {
    render(<PdfViewer {...defaultProps} mode="full" />, { wrapper: Wrapper })
    await waitForPagesReady(5)
    const root = layoutPages(400, 3000)
    fireEvent.scroll(root)
    const { x, y } = centerOn(3, root)
    resizeContainer(0, 0)
    // ブラウザは、縮んだ中身に合わせてスクロールの位置を詰める
    root.scrollTop = 0
    fireEvent.scroll(root)
    resizeContainer(800, 400)
    expect(centerOn(3, root)).toEqual({ x: expect.closeTo(x, 5), y: expect.closeTo(y, 5) })
  })

  it('端まで来た後に中身が少し縮んでスクロールが詰まっても、同じページを知らせる', async () => {
    const onPageChange = vi.fn()
    const props = { ...defaultProps, mode: 'full' as const, onPageChange }
    const { rerender } = render(<PdfViewer {...props} zoom={1} />, { wrapper: Wrapper })
    await waitForPagesReady(5)
    const root = layoutPages(1000, 3700)
    fireEvent.scroll(root)
    const { x, y } = centerOn(4, root)
    rerender(<PdfViewer {...props} zoom={0.25} />)
    // 文字層を描き直すと、はみ出していた分だけ中身が縮む
    const { scrollHeight } = root
    for (const height of [scrollHeight - 10, scrollHeight]) {
      Object.defineProperty(root, 'scrollHeight', { value: height, configurable: true })
      root.scrollTop = Math.min(root.scrollTop, height - 1000)
      fireEvent.scroll(root)
    }
    expect(onPageChange.mock.calls).toEqual([[4]])
    Object.defineProperty(root, 'scrollHeight', { value: 1e6, configurable: true })
    rerender(<PdfViewer {...props} zoom={1} />)
    expect(centerOn(4, root)).toEqual({ x: expect.closeTo(x, 5), y: expect.closeTo(y, 5) })
  })

  it('全ページが収まる短い教材を開いて拡大しても、先頭が見えたままになる', async () => {
    const onPageChange = vi.fn()
    const props = { ...defaultProps, mode: 'full' as const, onPageChange }
    const { rerender } = render(<PdfViewer {...props} zoom={0.25} />, { wrapper: Wrapper })
    await waitForPagesReady(5)
    const root = layoutPages(1600, 0)
    fireEvent.scroll(root)
    expect(onPageChange.mock.calls).toEqual([[3]])
    rerender(<PdfViewer {...props} zoom={2} />)
    expect(root.scrollTop).toBe(0)
    expect(onPageChange.mock.calls).toEqual([[3], [1]])
    root.scrollLeft = 700
    fireEvent.scroll(root)
    const { x } = centerOn(1, root)
    rerender(<PdfViewer {...props} zoom={0.25} />)
    rerender(<PdfViewer {...props} zoom={2} />)
    expect(root.scrollTop).toBe(0)
    expect(centerOn(1, root).x).toBeCloseTo(x, 5)
  })

  it('1px だけ動かしても、見ているページを決め直す', async () => {
    const onPageChange = vi.fn()
    render(<PdfViewer {...defaultProps} mode="full" zoom={0.25} onPageChange={onPageChange} />, {
      wrapper: Wrapper,
    })
    await waitForPagesReady(5)
    const root = layoutPages(1579, 0)
    fireEvent.scroll(root)
    root.scrollTop = 1
    fireEvent.scroll(root)
    expect(onPageChange.mock.calls).toEqual([[1], [5]])
  })

  it('先頭を見ているときは、拡大しても先頭のままで、横の真ん中を保つ', async () => {
    const onPageChange = vi.fn()
    const props = { ...defaultProps, mode: 'full' as const, onPageChange }
    const { rerender } = render(<PdfViewer {...props} zoom={1} />, { wrapper: Wrapper })
    await waitForPagesReady(5)
    const root = layoutPages(1000, 0)
    fireEvent.scroll(root)
    rerender(<PdfViewer {...props} zoom={1.5} />)
    expect(root.scrollTop).toBe(0)
    expect(centerOn(1, root).x).toBeCloseTo(0.5, 5)
    expect(onPageChange.mock.calls).toEqual([[1]])
  })

  it('初回の寸法確定と高さの変更では中央のページを知らせ、倍率と幅の変更では見ているページを保つ', async () => {
    mockPdfConfig.resizeContentRect = null
    const onPageChange = vi.fn()
    const props = { ...defaultProps, mode: 'full' as const, onPageChange }
    const { rerender } = render(<PdfViewer {...props} zoom={0.25} />, { wrapper: Wrapper })
    await waitForPagesReady(5)
    const root = layoutPages(1000, 282)
    resizeContainer(800, 1000)
    expect(onPageChange.mock.calls).toEqual([[3]])
    rerender(<PdfViewer {...props} zoom={0.5} />)
    resizeContainer(400, 1000)
    Object.defineProperty(root, 'clientHeight', { value: 500 })
    // 並び直す前に届いた知らせで、高さの変化を見落とさない
    fireEvent.scroll(root)
    resizeContainer(400, 500)
    expect(onPageChange.mock.calls).toEqual([[3], [2]])
  })

  it('フルモードのアンマウント時に IntersectionObserver が disconnect される', async () => {
    const { unmount } = render(<PdfViewer {...defaultProps} mode="full" totalPages={5} />, {
      wrapper: Wrapper,
    })

    await waitFor(() => {
      expect(document.querySelectorAll('[data-page-number]').length).toBe(5)
    })

    // ページラッパが observe されている
    expect(mockObserve).toHaveBeenCalled()

    unmount()
    // クリーンアップで disconnect が呼ばれる
    expect(mockDisconnect).toHaveBeenCalled()
  })

  // --- 境界条件 ---

  it('フルモードで1ページのみの PDF では1ページだけレンダリングされる', async () => {
    mockPdfConfig.numPages = 1
    const onPageChange = vi.fn()
    render(<PdfViewer {...defaultProps} mode="full" totalPages={1} onPageChange={onPageChange} />, {
      wrapper: Wrapper,
    })

    await waitFor(() => {
      expect(document.querySelectorAll('[data-page-number]').length).toBe(1)
    })

    layoutPages(1000, 0)
    // 唯一のページが見えていれば onPageChange(1) を通知する
    const wrapper = document.querySelector('[data-page-number="1"]')!
    act(() => {
      ioCallback!(
        [
          {
            target: wrapper,
            isIntersecting: true,
            intersectionRatio: 1,
            boundingClientRect: {} as DOMRectReadOnly,
            intersectionRect: {} as DOMRectReadOnly,
            rootBounds: null,
            time: 0,
          } as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver
      )
    })
    expect(onPageChange).toHaveBeenCalledWith(1)
  })

  it('フルモードで読み込み失敗時にエラー表示し onError を呼ぶ', async () => {
    mockPdfConfig.loadError = new Error('PDF decode failed')
    const onError = vi.fn()
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<PdfViewer {...defaultProps} mode="full" totalPages={5} onError={onError} />, {
      wrapper: Wrapper,
    })

    await waitFor(() => {
      expect(screen.getByText('読み込みに失敗しました')).toBeInTheDocument()
    })

    expect(onError).toHaveBeenCalled()
    // 捨てずに console.error で Error を残す
    expect(consoleSpy).toHaveBeenCalledWith('PDF の読み込みに失敗しました', expect.any(Error))
    // エラー時はページを描画しない
    expect(document.querySelectorAll('[data-page-number]').length).toBe(0)
  })

  it('プレビューモードで読み込み失敗時にエラー表示する', async () => {
    mockPdfConfig.loadError = new Error('PDF decode failed')
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<PdfViewer {...defaultProps} totalPages={5} />, { wrapper: Wrapper })

    await waitFor(() => {
      expect(screen.getByText('読み込みに失敗しました')).toBeInTheDocument()
    })

    expect(consoleSpy).toHaveBeenCalledWith('PDF の読み込みに失敗しました', expect.any(Error))
  })

  // --- preview モードの contain 表示（縦長PDFが見切れないようコンテナ内に収める） ---

  it('preview モードでは Page に onLoadSuccess が渡されアスペクト比が取得可能になる', async () => {
    render(<PdfViewer {...defaultProps} currentPage={1} totalPages={5} />, { wrapper: Wrapper })

    await waitFor(() => {
      expect(screen.getByTestId('pdf-page')).toBeInTheDocument()
      expect(mockPdfConfig.pageEffectDonePages.size).toBe(1)
    })

    // Page の onLoadSuccess が呼ばれ、アスペクト比が取得されている
    expect(mockPdfConfig.pageLoadSuccessSpy).toHaveBeenCalled()
  })

  // --- AnnotationLayer（PDF内のリンクアノテーションをクリック可能にするレイヤー） ---

  it('フルモードでは表示ウィンドウ内のページで AnnotationLayer が有効になる', async () => {
    render(<PdfViewer {...defaultProps} mode="full" totalPages={5} />, { wrapper: Wrapper })

    await waitFor(() => {
      expect(screen.getAllByTestId('pdf-page')).toHaveLength(5)
    })

    // 初期アンカーはページ 1 なのでウィンドウ（±2）は 1〜3
    const latest = latestPagePropsByNumber()
    for (const page of [1, 2, 3]) {
      expect(latest.get(page)?.renderAnnotationLayer).toBe(true)
    }
    for (const page of [4, 5]) {
      expect(latest.get(page)?.renderAnnotationLayer).toBe(false)
    }
  })

  it('プレビューモードでは AnnotationLayer が無効（タップナビゲーションとの競合回避のため）', async () => {
    render(<PdfViewer {...defaultProps} currentPage={1} totalPages={5} />, { wrapper: Wrapper })

    await waitFor(() => {
      expect(screen.getByTestId('pdf-page')).toBeInTheDocument()
    })

    // preview モードでは renderAnnotationLayer={false} が渡される
    expect(mockPdfConfig.pageProps.length).toBeGreaterThanOrEqual(1)
    for (const props of mockPdfConfig.pageProps) {
      expect(props.renderAnnotationLayer).toBe(false)
    }
  })

  // --- ページ仮想化（issue #1227: 表示ウィンドウのみ canvas 描画しメモリを定数化する） ---

  describe('フルモードのページ仮想化', () => {
    it('IO 初回配信前は初期アンカー±2だけ canvas 描画し、範囲外は renderMode="none" にする', async () => {
      render(<PdfViewer {...defaultProps} mode="full" totalPages={5} />, { wrapper: Wrapper })

      await waitFor(() => {
        expect(document.querySelectorAll('[data-page-number]').length).toBe(5)
      })

      const latest = latestPagePropsByNumber()
      // 初期アンカー＝ページ 1。ウィンドウは 1〜3
      for (const page of [1, 2, 3]) {
        expect(latest.get(page)?.renderMode).toBeUndefined()
      }
      // 範囲外は canvas を持たない（renderMode="none"）
      for (const page of [4, 5]) {
        expect(latest.get(page)?.renderMode).toBe('none')
      }
    })

    it('IO が複数ページを同時に可視と報告した場合は全可視ページと前後を canvas 描画する', async () => {
      mockPdfConfig.numPages = 8
      render(<PdfViewer {...defaultProps} mode="full" totalPages={8} />, {
        wrapper: Wrapper,
      })

      await waitFor(() => {
        expect(document.querySelectorAll('[data-page-number]').length).toBe(8)
      })

      const visiblePages = [1, 2, 3, 4, 5].map(
        (page) => document.querySelector(`[data-page-number="${page}"]`)!
      )
      act(() => {
        ioCallback!(
          visiblePages.map((page) => ioEntry(page, 1)),
          {} as IntersectionObserver
        )
      })

      await waitFor(() => {
        const latest = latestPagePropsByNumber()
        // 可視ページ1〜5に加え、後方overscanの6〜7も先読みする
        for (const page of [1, 2, 3, 4, 5, 6, 7]) {
          expect(latest.get(page)?.renderMode).toBeUndefined()
        }
        expect(latest.get(8)?.renderMode).toBe('none')
      })
    })

    it('範囲外のページも textLayer を維持する（ブラウザ内検索が資料全体に効くため）', async () => {
      render(<PdfViewer {...defaultProps} mode="full" totalPages={5} />, { wrapper: Wrapper })

      await waitFor(() => {
        expect(document.querySelectorAll('[data-page-number]').length).toBe(5)
      })

      const latest = latestPagePropsByNumber()
      for (const page of [1, 2, 3, 4, 5]) {
        expect(latest.get(page)?.renderTextLayer).toBe(true)
      }
    })

    it('全ページの Page ルートへラッパ実寸に追随する寸法クラスを渡す（canvas なしでも textLayer の土台を保つ）', async () => {
      // jsdom はレイアウトを計算しないため、寸法クラスが外されないことだけを固定する
      render(<PdfViewer {...defaultProps} mode="full" totalPages={5} />, { wrapper: Wrapper })

      await waitFor(() => {
        expect(document.querySelectorAll('[data-page-number]').length).toBe(5)
      })

      const latest = latestPagePropsByNumber()
      for (const page of [1, 2, 3, 4, 5]) {
        expect(latest.get(page)?.className).toContain('h-full')
        expect(latest.get(page)?.className).toContain('w-full')
      }
    })

    it('全ラッパに事前確定した高さを与える（範囲外ページの領域とスクロールバー長の維持）', async () => {
      // ページごとに寸法が異なる資料を模擬し、各ページの getViewport から高さを出すことを固定する
      mockPdfConfig.pageDimsFor = new Map([[2, { width: 800, height: 400 }]])
      render(<PdfViewer {...defaultProps} mode="full" totalPages={5} />, { wrapper: Wrapper })

      await waitFor(() => {
        expect(document.querySelectorAll('[data-page-number]').length).toBe(5)
      })

      // pageWidth=800（コンテナ幅 800 × zoom 1.0）に対し height = width * (h/w)
      const wrapper2 = document.querySelector('[data-page-number="2"]') as HTMLElement
      expect(wrapper2.style.height).toBe('400px')
      const wrapper3 = document.querySelector('[data-page-number="3"]') as HTMLElement
      expect(wrapper3.style.height).toBe('1200px')
    })

    it('IO の観測で現在ページが動くと canvas ウィンドウが追随する', async () => {
      render(<PdfViewer {...defaultProps} mode="full" totalPages={5} />, { wrapper: Wrapper })

      await waitFor(() => {
        expect(document.querySelectorAll('[data-page-number]').length).toBe(5)
      })

      // ページ 5 が最も見えている観測を配信 → アンカーが 5 に移動
      const page5 = document.querySelector('[data-page-number="5"]')!
      act(() => {
        ioCallback!([ioEntry(page5, 0.9)], {} as IntersectionObserver)
      })

      await waitFor(() => {
        const latest = latestPagePropsByNumber()
        // 新ウィンドウは 3〜5。ページ 1〜2 は canvas を落とす
        for (const page of [3, 4, 5]) {
          expect(latest.get(page)?.renderMode).toBeUndefined()
        }
        for (const page of [1, 2]) {
          expect(latest.get(page)?.renderMode).toBe('none')
        }
      })
    })

    it('canvas ウィンドウから外れたページの PDF.js 描画資源を解放する', async () => {
      render(<PdfViewer {...defaultProps} mode="full" totalPages={5} />, { wrapper: Wrapper })

      await waitFor(() => {
        expect(mockPdfConfig.pageCleanupSpies.size).toBe(5)
      })

      const page5 = document.querySelector('[data-page-number="5"]')!
      act(() => {
        ioCallback!([ioEntry(page5, 0.9)], {} as IntersectionObserver)
      })

      await waitFor(() => {
        expect(latestPagePropsByNumber().get(1)?.renderMode).toBe('none')
      })
      // 新ウィンドウ3〜5から外れたページ1〜2だけを解放し、表示中のページ3は維持する
      expect(mockPdfConfig.pageCleanupSpies.get(1)).toHaveBeenCalledTimes(1)
      expect(mockPdfConfig.pageCleanupSpies.get(2)).toHaveBeenCalledTimes(1)
      expect(mockPdfConfig.pageCleanupSpies.get(3)).not.toHaveBeenCalled()
    })

    it('zoom を変えるとラッパ高さが追随する', async () => {
      const { rerender } = render(
        <PdfViewer {...defaultProps} mode="full" totalPages={5} zoom={1.0} />,
        { wrapper: Wrapper }
      )

      await waitFor(() => {
        expect(document.querySelectorAll('[data-page-number]').length).toBe(5)
      })
      const wrapper1 = document.querySelector('[data-page-number="1"]') as HTMLElement
      expect(wrapper1.style.height).toBe('1200px')

      rerender(<PdfViewer {...defaultProps} mode="full" totalPages={5} zoom={2.0} />)
      await waitFor(() => {
        const el = document.querySelector('[data-page-number="1"]') as HTMLElement
        // pageWidth 1600 × (1200/800) = 2400
        expect(el.style.height).toBe('2400px')
      })
    })

    it('getPage が失敗したページは成功ページの寸法で高さを与える（高さ 0 の穴を作らない）', async () => {
      mockPdfConfig.getPageErrorFor = [2]
      render(<PdfViewer {...defaultProps} mode="full" totalPages={5} />, { wrapper: Wrapper })

      await waitFor(() => {
        expect(document.querySelectorAll('[data-page-number]').length).toBe(5)
      })

      // ページ 2 の寸法は取れないが、成功ページ（800x1200）の寸法で代替される
      const wrapper2 = document.querySelector('[data-page-number="2"]') as HTMLElement
      expect(wrapper2.style.height).toBe('1200px')
    })
  })

  // --- initialPage による復元（issue #1211: リロード後も閲覧していたページを保持） ---

  describe('フルモードの initialPage 復元', () => {
    it.each([
      [0.25, 'center'],
      [2, 'start'],
    ] as const)('倍率 %s で収まるページは中央、長いページは先頭に復元する', async (zoom, block) => {
      mockPdfConfig.resizeContentRect = null
      render(
        <PdfViewer {...defaultProps} mode="full" totalPages={5} initialPage={3} zoom={zoom} />,
        {
          wrapper: Wrapper,
        }
      )

      await waitForPagesReady(5)

      layoutPages(1000, 0)
      resizeContainer(800, 1000)
      const target = document.querySelector('[data-page-number="3"]')
      expect(scrollIntoViewCalls).toHaveLength(1)
      expect(scrollIntoViewCalls[0].target).toBe(target)
      // smooth は途中ページの IO を余計に発火させるため instant（auto）を使う
      expect(scrollIntoViewCalls[0].arg).toEqual({ block, behavior: 'auto' })
    })

    it('端に近くて真ん中に置けないページを復元しても、そのページを知らせる', async () => {
      const onPageChange = vi.fn()
      render(
        <PdfViewer
          {...defaultProps}
          mode="full"
          initialPage={2}
          zoom={0.25}
          onPageChange={onPageChange}
        />,
        { wrapper: Wrapper }
      )
      await waitForPagesReady(5)
      layoutPages(1000, 0)
      const page2 = document.querySelector('[data-page-number="2"]')!
      act(() => {
        ioCallback!([ioEntry(page2, 1)], {} as IntersectionObserver)
      })
      expect(onPageChange.mock.calls).toEqual([[2]])
    })

    it('保存値が総ページ数を超える場合は最終ページにクランプして復元する', async () => {
      render(<PdfViewer {...defaultProps} mode="full" totalPages={5} initialPage={99} />, {
        wrapper: Wrapper,
      })

      await waitForPagesReady(5)

      expect(scrollIntoViewCalls).toHaveLength(1)
      expect(scrollIntoViewCalls[0].target).toBe(document.querySelector('[data-page-number="5"]'))
    })

    it('initialPage 未指定では復元スクロールをせず、IO 観測は最初から通知される（非回帰）', async () => {
      const onPageChange = vi.fn()
      render(
        <PdfViewer {...defaultProps} mode="full" totalPages={5} onPageChange={onPageChange} />,
        { wrapper: Wrapper }
      )

      await waitForPagesReady(5)

      expect(scrollIntoViewCalls).toHaveLength(0)
      layoutPages(1000, 0)
      const page1 = document.querySelector('[data-page-number="1"]')!
      act(() => {
        ioCallback!([ioEntry(page1, 1)], {} as IntersectionObserver)
      })
      expect(onPageChange).toHaveBeenCalledWith(1)
    })

    it('initialPage=1 は復元せず、IO 観測の通知も抑止しない', async () => {
      const onPageChange = vi.fn()
      render(
        <PdfViewer
          {...defaultProps}
          mode="full"
          totalPages={5}
          initialPage={1}
          onPageChange={onPageChange}
        />,
        { wrapper: Wrapper }
      )

      await waitForPagesReady(5)

      expect(scrollIntoViewCalls).toHaveLength(0)
      layoutPages(1000, 0)
      const page1 = document.querySelector('[data-page-number="1"]')!
      act(() => {
        ioCallback!([ioEntry(page1, 1)], {} as IntersectionObserver)
      })
      expect(onPageChange).toHaveBeenCalledWith(1)
    })

    it('initialPage が整数でない場合は復元せず、IO 観測の通知も抑止しない', async () => {
      const onPageChange = vi.fn()
      render(
        <PdfViewer
          {...defaultProps}
          mode="full"
          totalPages={5}
          initialPage={2.5}
          onPageChange={onPageChange}
        />,
        { wrapper: Wrapper }
      )

      await waitForPagesReady(5)

      expect(scrollIntoViewCalls).toHaveLength(0)
      layoutPages(1000, 0)
      const page1 = document.querySelector('[data-page-number="1"]')!
      act(() => {
        ioCallback!([ioEntry(page1, 1)], {} as IntersectionObserver)
      })
      expect(onPageChange).toHaveBeenCalledWith(1)
    })

    it('復元先の可視を IO が観測するまで onPageChange に流さず、観測後は流れる', async () => {
      mockPdfConfig.deferLoad = true
      const onPageChange = vi.fn()
      render(
        <PdfViewer
          {...defaultProps}
          mode="full"
          totalPages={5}
          initialPage={3}
          onPageChange={onPageChange}
        />,
        { wrapper: Wrapper }
      )

      // IO は Document ロード前から生成されている（ページラッパはまだ無い）
      await waitFor(() => {
        expect(ioCallback).not.toBeNull()
        // triggerLoad は ioCallback より 1 コミット遅れて設定されるため両方を待つ
        expect(typeof mockPdfConfig.triggerLoad).toBe('function')
      })

      // 復元前に 1 ページ目の観測が届いても、保存済みページを 1 で上書きしない（issue #1211）
      const detached = document.createElement('div')
      detached.dataset.pageNumber = '1'
      act(() => {
        ioCallback!([ioEntry(detached, 1)], {} as IntersectionObserver)
      })
      expect(onPageChange).not.toHaveBeenCalled()

      // ロード完了 → ページ描画 → 復元スクロールが走る
      act(() => {
        mockPdfConfig.triggerLoad!()
      })
      await waitFor(() => {
        expect(scrollIntoViewCalls).toHaveLength(1)
      })
      expect(onPageChange).not.toHaveBeenCalled()

      const root = layoutPages(1000, 1216)
      fireEvent.scroll(root)
      expect(onPageChange).not.toHaveBeenCalled()
      root.scrollTop = 2 * 1216

      // スクロール前の観測が後から届くことがあるため、復元先の可視を含まないバッチは通知しない
      const page1 = document.querySelector('[data-page-number="1"]')!
      act(() => {
        ioCallback!([ioEntry(page1, 1)], {} as IntersectionObserver)
      })
      expect(onPageChange).not.toHaveBeenCalled()

      // 復元先の可視を含むバッチでガードが解除され、そのバッチから通知される
      const page3 = document.querySelector('[data-page-number="3"]')!
      act(() => {
        ioCallback!([ioEntry(page1, 0), ioEntry(page3, 0.9)], {} as IntersectionObserver)
      })
      expect(onPageChange).toHaveBeenCalledWith(3)

      root.scrollTop = 3 * 1216
      // 以降の観測は通常どおり通知される（保存が止まったままにならない）
      const page4 = document.querySelector('[data-page-number="4"]')!
      act(() => {
        ioCallback!([ioEntry(page3, 0), ioEntry(page4, 0.9)], {} as IntersectionObserver)
      })
      expect(onPageChange).toHaveBeenCalledWith(4)
    })

    it('復元先ページは初期描画から canvas ウィンドウの中心になる（復元先の内容が即座に描かれる）', async () => {
      // アンカーが 1 のままだと、IO の観測が届くまで復元先が一瞬白紙で見える
      render(<PdfViewer {...defaultProps} mode="full" totalPages={5} initialPage={4} />, {
        wrapper: Wrapper,
      })

      await waitFor(() => {
        expect(document.querySelectorAll('[data-page-number]').length).toBe(5)
      })

      const latest = latestPagePropsByNumber()
      // アンカー＝4。ウィンドウは 2〜5（±2 を 1..numPages にクランプ）
      for (const page of [2, 3, 4, 5]) {
        expect(latest.get(page)?.renderMode).toBeUndefined()
      }
      expect(latest.get(1)?.renderMode).toBe('none')
    })

    it('復元中も onLoadSuccess（総ページ数の通知）は抑止されない', async () => {
      const onLoadSuccess = vi.fn()
      render(
        <PdfViewer
          {...defaultProps}
          mode="full"
          totalPages={5}
          initialPage={3}
          onLoadSuccess={onLoadSuccess}
        />,
        { wrapper: Wrapper }
      )

      await waitFor(() => {
        expect(onLoadSuccess).toHaveBeenCalledWith(5)
      })
    })

    it('復元先の可視を IO が観測するまではコンテナ幅が変わるたびに復元し直し、観測後は復元しない', async () => {
      render(<PdfViewer {...defaultProps} mode="full" totalPages={5} initialPage={3} />, {
        wrapper: Wrapper,
      })
      await waitForPagesReady(5)
      expect(scrollIntoViewCalls).toHaveLength(1)

      resizeContainer(780)

      const page3 = document.querySelector('[data-page-number="3"]')!
      await waitFor(() => expect(scrollIntoViewCalls).toHaveLength(2))
      expect(scrollIntoViewCalls[1].target).toBe(page3)

      act(() => {
        ioCallback!([ioEntry(page3, 0.9)], {} as IntersectionObserver)
      })
      resizeContainer(760)

      await waitFor(() =>
        expect(document.querySelector('[data-page-number="3"]')).toBeInTheDocument()
      )
      expect(scrollIntoViewCalls).toHaveLength(2)
    })

    it('pageWidth（コンテナ幅）が未確定の間は復元スクロールしない', async () => {
      // 幅が確定すると上のページの高さが変わり着地がずれるため、確定まで保留する
      mockPdfConfig.resizeContentRect = null // ResizeObserver が幅を配信しない＝pageWidth 未確定
      render(<PdfViewer {...defaultProps} mode="full" totalPages={5} initialPage={3} />, {
        wrapper: Wrapper,
      })

      await waitForPagesReady(5)

      // ラッパは描画されるが、pageWidth 未確定なので復元は保留される
      expect(scrollIntoViewCalls).toHaveLength(0)
    })
  })

  describe('フルモードの goToPage（表示後のページ移動）', () => {
    function renderFull(props: Partial<PdfViewerFullProps> = {}) {
      const ref = React.createRef<PdfViewerHandle>()
      const onPageChange = vi.fn()
      render(
        <PdfViewer
          url="https://example.com/test.pdf"
          mode="full"
          onPageChange={onPageChange}
          ref={ref}
          {...props}
        />,
        { wrapper: Wrapper }
      )
      return { ref, onPageChange }
    }

    it('ページ全体を選ぶとそのページだけを枠で囲む', async () => {
      renderFull({ mark: { kind: 'page', pageNumber: 2 } })
      await waitForPagesReady(5)
      const frames = document.querySelectorAll('.quri-region-frame')
      expect(frames).toHaveLength(1)
      expect(frames[0].parentElement).toHaveAttribute('data-page-number', '2')
      expect(frames[0]).toHaveStyle({ inset: '0' })
    })

    it('描き終わったページはその場で、描いている途中なら終わってから、長辺480pxの画像を渡す', async () => {
      const { ref } = renderFull()
      await waitForPagesReady(5)
      const late = vi.fn()
      ref.current!.pagePicture(2, late)
      const page = document.querySelector('[data-page-number="2"]')!
      const canvas = document.createElement('canvas')
      canvas.width = 800
      canvas.height = 1600
      canvas.style.visibility = 'hidden'
      page.append(canvas)
      const drawImage = vi.fn()
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        drawImage,
      } as unknown as CanvasRenderingContext2D)
      vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png,page')
      await act(async () => {})
      expect(drawImage).not.toHaveBeenCalled()
      canvas.style.visibility = ''
      await waitFor(() => expect(late).toHaveBeenCalledExactlyOnceWith('data:image/png,page'))
      const now = vi.fn()
      ref.current!.pagePicture(2, now)
      expect(now).toHaveBeenCalledExactlyOnceWith('data:image/png,page')
      expect(drawImage).toHaveBeenCalledWith(canvas, 0, 0, 800, 1600, 0, 0, 240, 480)
    })

    async function startDrawing(zoom = 1) {
      const picture = vi.fn()
      const onDraw = vi.fn<RegionDrawingProps['onDraw']>((_, takePicture) => takePicture(picture))
      const drawing = { onDraw, onCancel: vi.fn() }
      const props = { ...defaultProps, mode: 'full' as const, zoom }
      const { rerender } = render(<PdfViewer {...props} drawing={drawing} />, { wrapper: Wrapper })
      await waitForPagesReady(5)
      const page = document.querySelector<HTMLElement>('[data-page-number="2"]')!
      const surface = page.querySelector('svg')!
      expect(surface).toBeInTheDocument()
      const canvas = document.createElement('canvas')
      canvas.width = 1600
      canvas.height = 800
      page.append(canvas)
      const drawImage = vi.fn()
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        drawImage,
      } as unknown as CanvasRenderingContext2D)
      vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (
        this: HTMLCanvasElement
      ) {
        return `data:image/png,${this.width}x${this.height}`
      })
      const width = parseFloat(page.style.width)
      const height = width / 2
      const bounds = new DOMRect(30, -height / 2, width, height)
      surface.getBoundingClientRect = page.getBoundingClientRect = () => bounds
      surface.setPointerCapture = vi.fn()
      const point = (x: number, y: number) => ({
        clientX: 30 + width * x,
        clientY: height * (y - 0.5),
        pointerId: 1,
        isPrimary: true,
      })
      return {
        drawing,
        picture,
        surface,
        point,
        drawImage,
        canvas,
        page,
        stop: () => rerender(<PdfViewer {...props} />),
      }
    }

    it.each([0.5, 1, 2])(
      '倍率 %s で半分スクロールした右から左に読む画面でも左端から測って切り抜く',
      async (zoom) => {
        const { drawing, picture, surface, point, drawImage, canvas } = await startDrawing(zoom)
        surface.closest('[data-page-number]')!.setAttribute('dir', 'rtl')
        fireEvent.pointerDown(surface, point(0.25, 0.75))
        fireEvent.pointerMove(surface, point(0.5, 0.625))
        fireEvent.pointerMove(surface, point(0.75, 0.75))
        fireEvent.pointerMove(surface, point(0.5, 0.875))
        fireEvent.pointerUp(surface, point(0.25, 0.75))
        expect(drawing.onDraw).toHaveBeenCalledExactlyOnceWith(
          { pageNumber: 2, box: { left: 0.25, top: 0.625, width: 0.5, height: 0.25 } },
          expect.any(Function)
        )
        expect(picture).toHaveBeenCalledExactlyOnceWith('data:image/png,480x120')
        expect(drawImage).toHaveBeenCalledWith(canvas, 400, 500, 800, 200, 0, 0, 480, 120)
      }
    )

    it('描いている途中に囲むと、その場で選び、描き終わってから切り抜く', async () => {
      const { drawing, picture, surface, point, canvas } = await startDrawing()
      canvas.style.visibility = 'hidden'
      fireEvent.pointerDown(surface, point(0.25, 0.25))
      fireEvent.pointerUp(surface, point(0.75, 0.75))
      expect(drawing.onDraw).toHaveBeenCalledOnce()
      await act(async () => {})
      expect(picture).not.toHaveBeenCalled()
      canvas.style.visibility = ''
      await waitFor(() => expect(picture).toHaveBeenCalledExactlyOnceWith('data:image/png,480x240'))
    })

    it('タップと小さな線は無視し、次の線は描き始めたページの端までに収める', async () => {
      const { surface, point, drawing } = await startDrawing()
      for (const delta of [0, 0.01]) {
        fireEvent.pointerDown(surface, point(0.5, 0.5))
        fireEvent.pointerUp(surface, point(0.5 + delta, 0.5 + delta))
      }
      expect(drawing.onDraw).not.toHaveBeenCalled()
      fireEvent.pointerDown(surface, point(0.25, 0.75))
      fireEvent.pointerUp(surface, point(-0.2, 1.2))
      expect(drawing.onDraw).toHaveBeenCalledWith(
        { pageNumber: 2, box: { left: 0, top: 0.75, width: 0.25, height: 0.25 } },
        expect.any(Function)
      )
    })

    it('囲む間だけ文字選択を止め、Esc で終了を知らせる', async () => {
      const { surface, page, drawing, stop } = await startDrawing()
      // ブラウザは、止められていないマウスの押下から文字の選択を始める
      const startsSelection = () => fireEvent.mouseDown(page)
      expect(startsSelection()).toBe(false)
      const margin = page.closest('.overflow-auto')!
      Object.defineProperties(margin, { clientWidth: { value: 590 }, clientHeight: { value: 400 } })
      expect(fireEvent.mouseDown(margin, { clientX: 5, clientY: 50 })).toBe(false)
      const onScrollbar = { clientX: 595, clientY: 50 }
      expect(fireEvent.mouseDown(margin, onScrollbar)).toBe(true)
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(drawing.onCancel).toHaveBeenCalledOnce()
      stop()
      expect(surface).not.toBeInTheDocument()
      expect(startsSelection()).toBe(true)
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(drawing.onCancel).toHaveBeenCalledOnce()
    })

    it('拡大したページの枠を表示領域の中央に移す', async () => {
      const box = { left: 0.75, top: 0.5, width: 0.25, height: 0.25 }
      const { ref } = renderFull({ zoom: 2, mark: { kind: 'region', pageNumber: 2, box } })
      await waitForPagesReady(5)
      const page = document.querySelector('[data-page-number="2"]')!
      const root = page.closest('.overflow-auto')!
      root.getBoundingClientRect = () => new DOMRect(0, 0, 800, 400)
      page.getBoundingClientRect = () => new DOMRect(0, 900, 1600, 800)
      expect(page.querySelector('[style*="left: 75%"]')).toHaveStyle({
        top: '50%',
        width: '25%',
        height: '25%',
      })
      ref.current!.goToPage(2, { kind: 'region', box })
      expect(root.scrollLeft).toBe(1000)
      expect(root.scrollTop).toBe(1200)
    })

    function mockPassageRect(rect: DOMRect) {
      vi.spyOn(document, 'createRange').mockImplementation(() =>
        Object.assign(new Range(), { getBoundingClientRect: () => rect })
      )
    }

    it('幅が変わると、見えている印を真ん中に置き、印が見えなければ真ん中の所を保つ', async () => {
      const { rerender } = render(<PdfViewer {...defaultProps} mode="full" />, { wrapper: Wrapper })
      await waitForPagesReady(5)
      const page = document.querySelector<HTMLElement>('[data-page-number="3"]')!
      const root = layoutPages(400, 0)
      root.scrollTop = page.getBoundingClientRect().top - 200
      fireEvent.scroll(root)
      mockPassageRect(new DOMRect(350, 290, 100, 20))
      page.insertAdjacentHTML('beforeend', '<div class="textLayer">選択</div>')
      rerender(
        <PdfViewer
          {...defaultProps}
          mode="full"
          mark={{ kind: 'passage', pageNumber: 3, text: '選択' }}
        />
      )
      resizeContainer(600)
      // 印は、上端から 200px 下に置いたページの 100px 目にあった
      expect(centerOn(3, root)).toEqual({ x: 0.5, y: expect.closeTo(100 / 1200, 5) })
      root.scrollTop += 1000
      fireEvent.scroll(root)
      const { x, y } = centerOn(4, root)
      resizeContainer(800)
      expect(centerOn(4, root)).toEqual({ x: expect.closeTo(x, 5), y: expect.closeTo(y, 5) })
    })

    it('枠の幅が変わっている途中に移っても、移った先に留まる', async () => {
      const { ref, onPageChange } = renderFull()
      await waitForPagesReady(5)
      const root = layoutPages(400, 3000)
      fireEvent.scroll(root)
      Object.defineProperty(root, 'clientWidth', { value: 600, configurable: true })
      root.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400)
      const box = { left: 0.4, top: 0.4, width: 0.2, height: 0.2 }
      act(() => {
        expect(ref.current!.goToPage(5, { kind: 'region', box })).toBe(true)
      })
      resizeContainer(600, 400)
      expect(centerOn(5, root)).toEqual({ x: 0.5, y: expect.closeTo(0.5, 5) })
      expect(onPageChange.mock.calls).toEqual([[3], [5]])
      const top = { left: 0, top: 0, width: 1, height: 0.1 }
      act(() => {
        expect(ref.current!.goToPage(1, { kind: 'region', box: top })).toBe(true)
      })
      resizeContainer(800, 400)
      expect(root.scrollTop).toBe(0)
    })

    it('端に近くて真ん中に置けないページへ移っても、次に動かすまではそのページを知らせる', async () => {
      const onPageChange = vi.fn()
      const { ref } = renderFull({ zoom: 0.25, onPageChange })
      await waitForPagesReady(5)
      const root = layoutPages(1000, 0)
      fireEvent.scroll(root)
      act(() => {
        expect(ref.current!.goToPage(2)).toBe(true)
      })
      expect(onPageChange.mock.calls).toEqual([[1], [2]])
      root.scrollTop = 200
      fireEvent.scroll(root)
      root.scrollTop = 0
      fireEvent.scroll(root)
      expect(onPageChange.mock.calls).toEqual([[1], [2], [3], [1]])
    })

    it('文があれば表示範囲の中央へ、見つからなければページ全体を中央に置く', async () => {
      const { ref } = renderFull({ zoom: 0.25 })
      await waitForPagesReady(5)
      layoutPages(400, 0)
      const page = document.querySelector('[data-page-number="3"]')!
      const root = page.closest('.overflow-auto')!
      root.getBoundingClientRect = () => new DOMRect(0, 0, 800, 400)
      page.insertAdjacentHTML('beforeend', '<div class="textLayer">選択</div>')
      mockPassageRect(new DOMRect(200, 900, 100, 20))
      ref.current!.goToPage(3, { kind: 'passage', text: '選択' })
      expect(root.scrollTop).toBe(710)
      ref.current!.goToPage(3, { text: '別の文' })
      expect(scrollIntoViewCalls).toEqual([
        { target: page, arg: { block: 'center', behavior: 'auto' } },
      ])
    })

    it('印のない移動では収まるページを中央に置く', async () => {
      const { ref } = renderFull({ zoom: 0.25 })
      await waitForPagesReady(5)
      layoutPages(1000, 0)

      let moved: boolean | undefined
      act(() => {
        moved = ref.current!.goToPage(3)
      })

      expect(moved).toBe(true)
      expect(scrollIntoViewCalls).toHaveLength(1)
      expect(scrollIntoViewCalls[0].target).toBe(document.querySelector('[data-page-number="3"]'))
      expect(scrollIntoViewCalls[0].arg).toEqual({ block: 'center', behavior: 'auto' })
    })

    it('同じページへ続けて移動を頼むと毎回スクロールする', async () => {
      const { ref } = renderFull()
      await waitForPagesReady(5)

      act(() => {
        expect(ref.current!.goToPage(3)).toBe(true)
        expect(ref.current!.goToPage(3)).toBe(true)
      })

      const page3 = document.querySelector('[data-page-number="3"]')
      expect(scrollIntoViewCalls.map((call) => call.target)).toEqual([page3, page3])
    })

    it.each([1, 5])('先頭・最終のページ %d へも移動して true を返す', async (page) => {
      const { ref } = renderFull()
      await waitForPagesReady(5)

      act(() => {
        expect(ref.current!.goToPage(page)).toBe(true)
      })

      expect(scrollIntoViewCalls.map((call) => call.target)).toEqual([
        document.querySelector(`[data-page-number="${page}"]`),
      ])
    })

    it.each([0, -1, 6, 99])(
      '範囲外のページ %d へは移動せず false を返す（先頭・最終のページへ丸めない）',
      async (page) => {
        const { ref } = renderFull()
        await waitForPagesReady(5)

        act(() => {
          expect(ref.current!.goToPage(page)).toBe(false)
        })

        expect(scrollIntoViewCalls).toHaveLength(0)
      }
    )

    it.each([2.5, Number.NaN, Number.POSITIVE_INFINITY])(
      '整数でないページ %d へは移動せず false を返す',
      async (page) => {
        const { ref } = renderFull()
        await waitForPagesReady(5)

        act(() => {
          expect(ref.current!.goToPage(page)).toBe(false)
        })

        expect(scrollIntoViewCalls).toHaveLength(0)
      }
    )

    it('PDF の読み込み前は移動せず false を返す', async () => {
      mockPdfConfig.deferLoad = true
      const { ref } = renderFull()
      await waitFor(() => {
        expect(typeof mockPdfConfig.triggerLoad).toBe('function')
      })

      act(() => {
        expect(ref.current!.goToPage(3)).toBe(false)
      })

      expect(scrollIntoViewCalls).toHaveLength(0)
    })

    it('onLoadSuccess の直後でも、全ページの寸法を取得し終えるまでは移動せず false を返す', async () => {
      mockPdfConfig.deferLoad = true
      const onLoadSuccess = vi.fn()
      const { ref } = renderFull({ onLoadSuccess })
      await waitFor(() => {
        expect(typeof mockPdfConfig.triggerLoad).toBe('function')
      })

      act(() => {
        mockPdfConfig.triggerLoad!()
      })
      expect(onLoadSuccess).toHaveBeenCalledWith(5)
      act(() => {
        expect(ref.current!.goToPage(3)).toBe(false)
      })
      expect(scrollIntoViewCalls).toHaveLength(0)

      await waitForPagesReady(5)
      act(() => {
        expect(ref.current!.goToPage(3)).toBe(true)
      })
    })

    it('コンテナ幅が未確定の間は移動せず false を返す', async () => {
      mockPdfConfig.resizeContentRect = null
      const { ref } = renderFull()
      await waitForPagesReady(5)

      act(() => {
        expect(ref.current!.goToPage(3)).toBe(false)
      })

      expect(scrollIntoViewCalls).toHaveLength(0)
    })

    it('コンテナ幅が 0（非表示）の間は移動せず false を返す', async () => {
      mockPdfConfig.resizeContentRect = { width: 0, height: 1200 }
      const { ref } = renderFull()
      await waitForPagesReady(5)

      act(() => {
        expect(ref.current!.goToPage(3)).toBe(false)
      })

      expect(scrollIntoViewCalls).toHaveLength(0)
    })

    it('読み込み済みの PDF の再読み込みに失敗した後は移動せず false を返す', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const { ref } = renderFull()
      await waitForPagesReady(5)

      mockPdfConfig.loadError = new Error('PDF decode failed')
      act(() => {
        mockPdfConfig.triggerLoad!()
      })
      await waitFor(() => {
        expect(screen.getByText('読み込みに失敗しました')).toBeInTheDocument()
      })

      act(() => {
        expect(ref.current!.goToPage(3)).toBe(false)
      })
      expect(scrollIntoViewCalls).toHaveLength(0)
    })

    it('移動しただけでは onPageChange を呼ばず、IO が移動先を観測した時点で通知する', async () => {
      const { ref, onPageChange } = renderFull()
      await waitForPagesReady(5)
      const page1 = document.querySelector('[data-page-number="1"]')!
      act(() => {
        ioCallback!([ioEntry(page1, 1)], {} as IntersectionObserver)
      })

      act(() => {
        expect(ref.current!.goToPage(4)).toBe(true)
      })
      expect(onPageChange).not.toHaveBeenCalledWith(4)

      layoutPages(1000, 3 * 1216)
      const page4 = document.querySelector('[data-page-number="4"]')!
      act(() => {
        ioCallback!([ioEntry(page1, 0), ioEntry(page4, 0.9)], {} as IntersectionObserver)
      })

      expect(onPageChange).toHaveBeenLastCalledWith(4)
    })

    it('復元の待機中に移動すると復元を取り消し、以後の観測を通知して幅が変わっても復元先へ戻らない', async () => {
      const { ref, onPageChange } = renderFull({ initialPage: 4 })
      await waitForPagesReady(5)
      expect(scrollIntoViewCalls).toHaveLength(1)

      act(() => {
        expect(ref.current!.goToPage(2)).toBe(true)
      })
      layoutPages(1000, 1216)
      const page2 = document.querySelector('[data-page-number="2"]')!
      act(() => {
        ioCallback!([ioEntry(page2, 0.9)], {} as IntersectionObserver)
      })
      expect(onPageChange).toHaveBeenLastCalledWith(2)

      resizeContainer(780)
      await waitFor(() =>
        expect(document.querySelector('[data-page-number="2"]')).toBeInTheDocument()
      )
      expect(scrollIntoViewCalls.map((call) => call.target)).toEqual([
        document.querySelector('[data-page-number="4"]'),
        page2,
      ])
    })

    it('復元の待機中に移動しなかったときは復元を取り消さず、観測の通知を止めたまま幅が変わると復元先へ戻す', async () => {
      const { ref, onPageChange } = renderFull({ initialPage: 4 })
      await waitForPagesReady(5)
      expect(scrollIntoViewCalls).toHaveLength(1)

      act(() => {
        expect(ref.current!.goToPage(99)).toBe(false)
      })
      const page1 = document.querySelector('[data-page-number="1"]')!
      act(() => {
        ioCallback!([ioEntry(page1, 1)], {} as IntersectionObserver)
      })
      expect(onPageChange).not.toHaveBeenCalled()

      resizeContainer(780)
      await waitFor(() => expect(scrollIntoViewCalls).toHaveLength(2))
      const page4 = document.querySelector('[data-page-number="4"]')
      expect(scrollIntoViewCalls.map((call) => call.target)).toEqual([page4, page4])
    })
  })

  describe('タブ切替（ウィンドウ再フォーカス）', () => {
    it('再フォーカスで PDF を再フェッチしない（document 再ロードでスクロールが先頭へ戻るのを防ぐ）', async () => {
      render(<PdfViewer {...defaultProps} mode="full" totalPages={5} />, { wrapper: Wrapper })

      await waitForPagesReady(5)
      expect(globalThis.fetch).toHaveBeenCalledTimes(1)

      // useSuspenseQuery は staleTime を既定 1 秒に引き上げるため、stale になるまで待つ
      try {
        await new Promise((r) => setTimeout(r, 1100))
        act(() => {
          focusManager.setFocused(false)
          focusManager.setFocused(true)
        })
        // 再フェッチは非同期に始まるため、1 tick 待ってから「起きていない」ことを確認する
        await act(async () => {
          await new Promise((r) => setTimeout(r, 50))
        })
        expect(globalThis.fetch).toHaveBeenCalledTimes(1)
      } finally {
        // focusManager はモジュール横断のシングルトンなので必ず既定（実際の visibility 判定）へ戻す
        focusManager.setFocused(undefined)
      }
    })
  })
})
