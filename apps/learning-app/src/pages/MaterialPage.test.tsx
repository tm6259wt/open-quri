import type { MaterialFullViewerProps } from '@quri/material-viewer'
import { describe, it, expect, vi, beforeEach, type MockInstance } from 'vitest'
import { render, screen, waitFor, fireEvent, act, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'
import MaterialPage from './MaterialPage'
import { TestApiProvider } from '@/test/api-test-utils'
import { useColabOpenedStore, useMaterialLastPageStore } from '@/features/course'
import { useChatStore, useQuestionSettingStore } from '@/features/chat'
import { useLayoutStore } from '@/stores/layoutStore'
import { stubMatchMedia } from '@/test/matchMedia'
import { useLocaleStore } from '@/stores/localeStore'
import { invalidateLocalizedReads } from '@/lib/i18n'
import userEvent from '@testing-library/user-event'

const mockApiGet = vi.fn()
const mockTrackEvent = vi.fn()

vi.mock('@/lib/api', () => ({
  api: {
    GET: (...args: unknown[]) => mockApiGet(...args),
  },
}))

vi.mock('@/lib/analytics', () => ({
  trackEvent: (...args: unknown[]) => mockTrackEvent(...args),
}))

// confirmedThreadId が null ならサーバーがスレッド ID を確定せず、仮 ID が残る
const chatStream = vi.hoisted(() => ({
  sent: vi.fn(),
  confirmedThreadId: null as string | null,
  // 実物の sendMessage は送信時点のストアで既存 / 新規を判定するため、その時点の在否を控える。
  storeHadThreadOnSend: null as boolean | null,
}))

vi.mock('@/features/chat/hooks/useChatStream', () => ({
  useChatStream: () => ({
    sendMessage: vi.fn(
      (
        _text: string,
        options?: { threadId?: string; onThreadConfirmed?: (id: string) => void }
      ) => {
        chatStream.sent(_text, options)
        chatStream.storeHadThreadOnSend = options?.threadId
          ? useChatStore.getState().threads.has(options.threadId)
          : null
        // 実物は送信呼び出しが返ったあとの data-thread 受信で呼ぶため、同期で呼ぶと仮 ID の設定に上書きされる
        if (chatStream.confirmedThreadId) {
          const confirmed = chatStream.confirmedThreadId
          queueMicrotask(() => options?.onThreadConfirmed?.(confirmed))
        }
        return 'mock-request-token'
      }
    ),
    stop: vi.fn(),
    status: 'idle',
    isLoading: false,
    error: null,
  }),
}))

// ページ表示からの移動（goToPage）を記録し、移動できたかどうかをテストから指定する
const viewerHandle = vi.hoisted(() => ({
  goToPage: (() => true) as (page: number) => boolean,
  calls: [] as number[],
  pagePicture: (() => {}) as (page: number, done: (picture: string) => void) => void,
  cutOut: ((done) => done('data:image/png,cut')) as (done: (picture: string) => void) => void,
}))

vi.mock('@quri/material-viewer', async () => {
  const React = await import('react')
  // パッケージ全体を読み込むと pdf.js が jsdom でエラーになるため、種別の判定だけ実際の実装を使う
  const { detectMaterialType } =
    await import('../../../../packages/material-viewer/src/detectMaterialType')
  // 実物と同じく initialPage を mount 時に確定させ、教材切替テストで key による remount の有無を確かめられるようにする
  const MaterialFullViewer = ({
    url,
    onPageChange,
    onLoadSuccess,
    initialPage,
    renderPassageAction,
    mark,
    drawing,
    onPickObject,
    ref,
  }: MaterialFullViewerProps) => {
    const [mountInitialPage] = React.useState(initialPage)
    const isNotebook = url.endsWith('.ipynb')
    React.useImperativeHandle(isNotebook ? undefined : ref, () => ({
      pagePicture: (page: number, done: (picture: string) => void) =>
        viewerHandle.pagePicture(page, done),
      goToPage: (page: number) => {
        viewerHandle.calls.push(page)
        return viewerHandle.goToPage(page)
      },
    }))
    if (isNotebook) {
      // 実際の Notebook ビューアも、表示中のセルの番号を onPageChange で通知する
      return React.createElement(
        'div',
        { 'data-testid': 'notebook-viewer' },
        React.createElement('button', { onClick: () => onPageChange?.(3) }, 'observe-page-3')
      )
    }
    return React.createElement(
      'div',
      {
        'data-testid': 'pdf-viewer',
        'data-initial-page': String(mountInitialPage),
        'data-marked': JSON.stringify(mark ?? null),
      },
      onPickObject &&
        React.createElement(
          'button',
          {
            onClick: () =>
              onPickObject(
                { pageNumber: 2, box: { left: 0.1, top: 0.2, width: 0.3, height: 0.4 } },
                (done) => done('data:image/png,figure')
              ),
          },
          '図を押す'
        ),
      drawing &&
        React.createElement(
          'button',
          {
            onClick: () =>
              drawing.onDraw(
                { pageNumber: 2, box: { left: 0.1, top: 0.2, width: 0.3, height: 0.4 } },
                (done) => viewerHandle.cutOut(done)
              ),
          },
          '囲む'
        ),
      renderPassageAction?.({ pageNumber: 3, text: '選択した文', occurrence: 1 }),
      // onLoadSuccess(10) を発火し、親の totalPages を 10 に設定させる
      React.createElement('button', { onClick: () => onLoadSuccess?.(10) }, 'load'),
      React.createElement('button', { onClick: () => onPageChange?.(2) }, 'observe-page-2'),
      // IO 観測のシミュレーション: onPageChange(3) を発火させる
      React.createElement('button', { onClick: () => onPageChange?.(3) }, 'observe-page-3')
    )
  }
  const MaterialPreviewViewer = ({ url, initialPage }: { url: string; initialPage?: number }) =>
    React.createElement('div', {
      'data-testid': 'citation-preview-viewer',
      'data-url': url,
      'data-initial-page': String(initialPage),
    })
  return { MaterialFullViewer, MaterialPreviewViewer, detectMaterialType }
})

function mockResponse(data: unknown, status = 200) {
  return {
    data,
    error: undefined,
    response: new Response(null, { status, headers: { 'Content-Length': '1' } }),
  }
}

const mockMaterial = {
  id: 'llm-2026s-lecture-01-mat-1',
  title: '講義スライド',
  document_type: 'file',
  content_url: 'https://mozilla.github.io/pdf.js/web/compressed.tracemonkey-pldi-09.pdf',
  page_count: 38,
  indexing_status: 'completed',
  revised_at: '2026-03-01T10:00:00+09:00',
  course_slug: 'llm-2026s',
  course_title: 'LLM講座 2026 Spring',
  lecture_slug: 'lecture-01',
  lecture_title: '第1回 大規模言語モデルの基礎',
  source_label: null,
  visible: true,
  downloadable: true,
}

function renderMaterialPage(
  courseSlug = 'llm-2026s',
  materialId = 'llm-2026s-lecture-01-mat-1',
  search = ''
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })

  const view = render(
    <QueryClientProvider client={queryClient}>
      <TestApiProvider>
        <MemoryRouter initialEntries={[`/courses/${courseSlug}/materials/${materialId}${search}`]}>
          <Routes>
            <Route path="/courses/:courseSlug/materials/:materialId" element={<MaterialPage />} />
          </Routes>
        </MemoryRouter>
      </TestApiProvider>
    </QueryClientProvider>
  )
  return { ...view, queryClient }
}

describe('MaterialPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllGlobals()
    mockTrackEvent.mockReset()
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/v1/materials/{material_id}') return Promise.resolve(mockResponse(mockMaterial))
      return Promise.resolve(mockResponse(null))
    })
  })

  it('content_url を持つ教材で PDF ビューアを表示する', async () => {
    renderMaterialPage()

    await waitFor(() => {
      expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument()
    })
  })

  it('onLoadSuccess でページ数が設定されるとヘッダに n/total が表示される', async () => {
    renderMaterialPage()

    await waitFor(() => {
      expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument()
    })

    // トリガー: load ボタンで onLoadSuccess を呼び、totalPages を設定する
    fireEvent.click(screen.getByText('load'))

    // 現在ページの通知前は、ヘッダのページ表示に 1 ページ目を出す
    await waitFor(() => {
      const pageCount = screen.getByText('1 / 10')
      expect(pageCount).toBeInTheDocument()
      expect(pageCount.closest('bdi[dir="ltr"]')).toBeInTheDocument()
    })
  })

  it('IO 観測で onPageChange が発火するとヘッダの現在ページが更新される', async () => {
    renderMaterialPage()

    await waitFor(() => {
      expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByText('load'))
    await waitFor(() => {
      expect(screen.getByText('1 / 10')).toBeInTheDocument()
    })

    // スクロールで3ページ目が最も見えている状況をシミュレート
    fireEvent.click(screen.getByText('observe-page-3'))
    await waitFor(() => {
      expect(screen.getByText('3 / 10')).toBeInTheDocument()
    })
  })

  it('downloadable: true の教材でページ読み込み後にダウンロードボタンが表示される', async () => {
    renderMaterialPage()

    await waitFor(() => {
      expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument()
    })

    // ページ数を設定して headerActions を表示させる
    fireEvent.click(screen.getByText('load'))

    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'ダウンロード' })).toBeInTheDocument()
    })
  })

  it('downloadable: false の教材ではダウンロードボタンが表示されない', async () => {
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/v1/materials/{material_id}')
        return Promise.resolve(mockResponse({ ...mockMaterial, downloadable: false }))
      return Promise.resolve(mockResponse(null))
    })

    renderMaterialPage()

    await waitFor(() => {
      expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByText('load'))

    await waitFor(() => {
      // n/total 表示がされていることを確認してからダウンロードボタンの不在を確認
      expect(screen.getByText('1 / 10')).toBeInTheDocument()
    })

    expect(screen.queryByRole('link', { name: 'ダウンロード' })).not.toBeInTheDocument()
  })

  it('ダウンロードボタンの href が content_url を指している', async () => {
    renderMaterialPage()

    await waitFor(() => {
      expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByText('load'))

    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'ダウンロード' })).toBeInTheDocument()
    })

    const downloadLink = screen.getByRole('link', { name: 'ダウンロード' })
    expect(downloadLink).toHaveAttribute('href', mockMaterial.content_url)
  })

  it('ダウンロードボタンを押すと material_download を送る', async () => {
    // ビューアからの DL も計測しないと、ダウンロード率の分母に使えない
    renderMaterialPage()

    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'ダウンロード' })).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('link', { name: 'ダウンロード' }))

    expect(mockTrackEvent).toHaveBeenCalledWith('material_download', {
      screen_name: 'material_detail',
      material_id: mockMaterial.id,
      material_title: mockMaterial.title,
      course_slug: mockMaterial.course_slug,
      lecture_slug: mockMaterial.lecture_slug,
    })
  })

  it('PDF 教材で load 前でも downloadable: true ならダウンロードボタンが表示される', async () => {
    renderMaterialPage()

    await waitFor(() => {
      expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument()
    })

    // load 前: ページ送りUIなし（縦スクロールのため）、DLボタンあり
    expect(screen.queryByLabelText('前のページ')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'ダウンロード' })).toBeInTheDocument()
  })

  it('notebook 教材で downloadable: true のときダウンロードボタンが表示される', async () => {
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/v1/materials/{material_id}')
        return Promise.resolve(
          mockResponse({
            ...mockMaterial,
            content_url: 'https://example.com/notebook.ipynb',
            downloadable: true,
          })
        )
      return Promise.resolve(mockResponse(null))
    })

    renderMaterialPage()

    await waitFor(() => {
      expect(screen.getByTestId('notebook-viewer')).toBeInTheDocument()
    })

    expect(screen.getByRole('link', { name: 'ダウンロード' })).toBeInTheDocument()
    expect(screen.queryByLabelText('前のページ')).not.toBeInTheDocument()
  })

  it('notebook 教材で downloadable: false のときダウンロードボタンが表示されない', async () => {
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/v1/materials/{material_id}')
        return Promise.resolve(
          mockResponse({
            ...mockMaterial,
            content_url: 'https://example.com/notebook.ipynb',
            downloadable: false,
          })
        )
      return Promise.resolve(mockResponse(null))
    })

    renderMaterialPage()

    await waitFor(() => {
      expect(screen.getByTestId('notebook-viewer')).toBeInTheDocument()
    })

    expect(screen.queryByRole('link', { name: 'ダウンロード' })).not.toBeInTheDocument()
  })

  it('downloadable: true でも content_url が null ならダウンロードボタンが表示されない', async () => {
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/v1/materials/{material_id}')
        return Promise.resolve(
          mockResponse({
            ...mockMaterial,
            content_url: null,
            downloadable: true,
          })
        )
      return Promise.resolve(mockResponse(null))
    })

    renderMaterialPage()

    await waitFor(() => {
      expect(screen.getByText('利用できないコンテンツです')).toBeInTheDocument()
    })

    expect(screen.queryByRole('link', { name: 'ダウンロード' })).not.toBeInTheDocument()
  })

  describe('Colab 導線', () => {
    const COLAB_URL = 'https://colab.research.google.com/drive/1ud1Qqea58a_dstGbiPvdOSFh90n2x0IU'
    const MY_DRIVE_URL = 'https://drive.google.com/drive/my-drive'

    const notebookResponse = () =>
      mockResponse({
        ...mockMaterial,
        content_url: 'https://example.com/notebook.ipynb',
        file_type: 'ipynb',
        google_drive_file_id: '1ud1Qqea58a_dstGbiPvdOSFh90n2x0IU',
      })

    beforeEach(() => {
      // localStorage 由来の「Colab 開いた」記録をテスト間でリセットする
      useColabOpenedStore.setState({ openedMaterialIds: {} })
    })

    it('google_drive_file_id を持つノートブック教材で「Colab で開く」が新規タブリンクとして表示される', async () => {
      mockApiGet.mockImplementation((url: string) => {
        if (url === '/v1/materials/{material_id}')
          return Promise.resolve(
            mockResponse({
              ...mockMaterial,
              content_url: 'https://example.com/notebook.ipynb',
              file_type: 'ipynb',
              google_drive_file_id: '1ud1Qqea58a_dstGbiPvdOSFh90n2x0IU',
            })
          )
        return Promise.resolve(mockResponse(null))
      })

      renderMaterialPage()

      await waitFor(() => {
        expect(screen.getByTestId('notebook-viewer')).toBeInTheDocument()
      })

      const colabLink = screen.getByRole('link', { name: 'Colab で開く' })
      expect(colabLink).toHaveAttribute('href', COLAB_URL)
      expect(colabLink).toHaveAttribute('target', '_blank')
    })

    it('google_drive_file_id を持たない教材では「Colab で開く」が表示されない', async () => {
      renderMaterialPage()

      await waitFor(() => {
        expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument()
      })

      expect(screen.queryByRole('link', { name: 'Colab で開く' })).not.toBeInTheDocument()
    })

    it('未オープン時は「マイドライブを開く」導線が出ない', async () => {
      mockApiGet.mockImplementation((url: string) =>
        url === '/v1/materials/{material_id}'
          ? Promise.resolve(notebookResponse())
          : Promise.resolve(mockResponse(null))
      )

      renderMaterialPage()

      await waitFor(() => {
        expect(screen.getByRole('link', { name: 'Colab で開く' })).toBeInTheDocument()
      })
      expect(screen.queryByRole('link', { name: 'マイドライブを開く' })).not.toBeInTheDocument()
    })

    it('「Colab で開く」をクリックすると「マイドライブを開く」導線が現れる', async () => {
      mockApiGet.mockImplementation((url: string) =>
        url === '/v1/materials/{material_id}'
          ? Promise.resolve(notebookResponse())
          : Promise.resolve(mockResponse(null))
      )

      renderMaterialPage()

      const colabLink = await screen.findByRole('link', { name: 'Colab で開く' })
      fireEvent.click(colabLink)

      const myDriveLink = await screen.findByRole('link', { name: 'マイドライブを開く' })
      expect(myDriveLink).toHaveAttribute('href', MY_DRIVE_URL)
      expect(myDriveLink).toHaveAttribute('target', '_blank')
      // Colab 導線も引き続き出る
      expect(screen.getByRole('link', { name: 'Colab で開く' })).toHaveAttribute('href', COLAB_URL)
    })

    it('既に Colab を開いた教材は最初から「マイドライブを開く」導線が出る', async () => {
      useColabOpenedStore.setState({ openedMaterialIds: { [mockMaterial.id]: true } })
      mockApiGet.mockImplementation((url: string) =>
        url === '/v1/materials/{material_id}'
          ? Promise.resolve(notebookResponse())
          : Promise.resolve(mockResponse(null))
      )

      renderMaterialPage()

      await waitFor(() => {
        expect(screen.getByRole('link', { name: 'マイドライブを開く' })).toHaveAttribute(
          'href',
          MY_DRIVE_URL
        )
      })
    })
  })

  describe('zoom コントロール', () => {
    it('load 後に zoom コントロールが表示され、初期 100% では拡大・縮小両方とも有効', async () => {
      renderMaterialPage()

      await waitFor(() => {
        expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument()
      })
      fireEvent.click(screen.getByText('load'))

      await waitFor(() => {
        expect(screen.getByText('100%')).toBeInTheDocument()
      })
      // 初期 zoom=1.0: 拡大・縮小とも有効（範囲 0.25〜4.0）
      expect(screen.getByLabelText('拡大表示')).not.toBeDisabled()
      expect(screen.getByLabelText('全体表示')).not.toBeDisabled()
    })

    it('拡大ボタンで倍率が上がり、上限 400% で拡大ボタンが disabled になる', async () => {
      renderMaterialPage()

      await waitFor(() => {
        expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument()
      })
      fireEvent.click(screen.getByText('load'))
      await waitFor(() => {
        expect(screen.getByText('100%')).toBeInTheDocument()
      })

      const zoomIn = screen.getByLabelText('拡大表示')
      // 1.0 → 4.0 まで 0.25 刻みで 12 クリック（disabled 後の余分なクリックは no-op）
      for (let i = 0; i < 15; i++) {
        fireEvent.click(zoomIn)
      }

      await waitFor(() => {
        expect(screen.getByText('400%')).toBeInTheDocument()
      })
      expect(screen.getByLabelText('拡大表示')).toBeDisabled()
    })

    it('下限 25% まで縮小すると縮小ボタンが disabled になりそれ以上下がらない', async () => {
      renderMaterialPage()

      await waitFor(() => {
        expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument()
      })
      fireEvent.click(screen.getByText('load'))
      await waitFor(() => {
        expect(screen.getByText('100%')).toBeInTheDocument()
      })

      // 1.0 から 0.25 刻みで下限 0.25 まで（disabled 後の余分なクリックは no-op）
      const zoomOut = screen.getByLabelText('全体表示')
      for (let i = 0; i < 6; i++) {
        fireEvent.click(zoomOut)
      }

      await waitFor(() => {
        expect(screen.getByText('25%')).toBeInTheDocument()
      })
      expect(screen.getByLabelText('全体表示')).toBeDisabled()
    })
  })

  describe('教材切替時のビューア状態', () => {
    it('PDF から notebook へ SPA 内で遷移するとページ表示と zoom 操作がヘッダから消える', async () => {
      mockApiGet.mockImplementation(
        (url: string, opts?: { params?: { path?: { material_id?: string } } }) => {
          if (url === '/v1/materials/{material_id}') {
            const id = opts?.params?.path?.material_id ?? mockMaterial.id
            return Promise.resolve(
              mockResponse({
                ...mockMaterial,
                id,
                ...(id === 'mat-notebook'
                  ? { content_url: 'https://example.com/notebook.ipynb' }
                  : {}),
              })
            )
          }
          return Promise.resolve(mockResponse(null))
        }
      )

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
      render(
        <QueryClientProvider client={queryClient}>
          <TestApiProvider>
            <MemoryRouter initialEntries={['/courses/llm-2026s/materials/mat-pdf']}>
              <Link to="/courses/llm-2026s/materials/mat-notebook">go-to-notebook</Link>
              <Routes>
                <Route
                  path="/courses/:courseSlug/materials/:materialId"
                  element={<MaterialPage />}
                />
              </Routes>
            </MemoryRouter>
          </TestApiProvider>
        </QueryClientProvider>
      )

      await waitFor(() => {
        expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument()
      })
      fireEvent.click(screen.getByText('load'))
      await waitFor(() => {
        expect(screen.getByText('1 / 10')).toBeInTheDocument()
      })
      expect(screen.getByLabelText('拡大表示')).toBeInTheDocument()

      fireEvent.click(screen.getByText('go-to-notebook'))

      await waitFor(() => {
        expect(screen.getByTestId('notebook-viewer')).toBeInTheDocument()
      })
      expect(screen.queryByText('1 / 10')).not.toBeInTheDocument()
      expect(screen.queryByLabelText('拡大表示')).not.toBeInTheDocument()
    })

    it('別の PDF に移るとページと倍率と選択がリセットされ、書きかけの質問は残る', async () => {
      mockApiGet.mockImplementation(
        (url: string, opts?: { params?: { path?: { material_id?: string } } }) => {
          if (url === '/v1/materials/{material_id}') {
            return Promise.resolve(
              mockResponse({
                ...mockMaterial,
                passage_help_enabled: true,
                id: opts?.params?.path?.material_id ?? mockMaterial.id,
              })
            )
          }
          return Promise.resolve(mockResponse(null))
        }
      )

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
      render(
        <QueryClientProvider client={queryClient}>
          <TestApiProvider>
            <MemoryRouter initialEntries={['/courses/llm-2026s/materials/mat-pdf-a']}>
              <Link to="/courses/llm-2026s/materials/mat-pdf-b">go-to-pdf-b</Link>
              <Routes>
                <Route
                  path="/courses/:courseSlug/materials/:materialId"
                  element={<MaterialPage />}
                />
              </Routes>
            </MemoryRouter>
          </TestApiProvider>
        </QueryClientProvider>
      )

      await waitFor(() => {
        expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument()
      })
      fireEvent.click(screen.getByText('load'))
      fireEvent.click(screen.getByText('observe-page-3'))
      fireEvent.click(screen.getByLabelText('拡大表示'))
      fireEvent.click(screen.getByLabelText('拡大表示'))
      await waitFor(() => {
        expect(screen.getByText('3 / 10')).toBeInTheDocument()
      })
      expect(screen.getByText('150%')).toBeInTheDocument()

      const { chatOpen } = useLayoutStore.getState()
      fireEvent.click(screen.getByText('この文を聞く'))
      fireEvent.change(
        screen.getByPlaceholderText('何が分からないかを書く（空のままでも送れます）'),
        { target: { value: '書きかけ' } }
      )
      fireEvent.click(screen.getByText('go-to-pdf-b'))

      await waitFor(() => {
        expect(screen.queryByText('3 / 10')).not.toBeInTheDocument()
      })
      fireEvent.click(screen.getByText('load'))
      await waitFor(() => {
        expect(screen.getByText('1 / 10')).toBeInTheDocument()
      })
      expect(screen.getByText('100%')).toBeInTheDocument()
      expect(screen.getByDisplayValue('書きかけ')).toBeVisible()
      expect(screen.queryByText('選択した文')).toBeNull()
      act(() => useLayoutStore.setState({ chatOpen }))
    })
  })

  describe('アナリティクス: material_view', () => {
    it('content_url がある教材表示時に material_view イベントを送信する', async () => {
      renderMaterialPage()

      await waitFor(() => {
        expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument()
      })

      expect(mockTrackEvent).toHaveBeenCalledWith('material_view', {
        screen_name: 'material_detail',
        material_id: mockMaterial.id,
        material_title: mockMaterial.title,
        course_slug: mockMaterial.course_slug,
        lecture_slug: mockMaterial.lecture_slug,
        document_type: 'file',
      })
    })

    it('React 再レンダーが発生しても material_view は1回のみ送信される', async () => {
      renderMaterialPage()

      await waitFor(() => {
        expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument()
      })

      // load ボタンクリックで再レンダーを発生させる
      fireEvent.click(screen.getByText('load'))

      await waitFor(() => {
        expect(screen.getByText('1 / 10')).toBeInTheDocument()
      })

      // material_view が1回だけ呼ばれていることを確認
      const materialViewCalls = mockTrackEvent.mock.calls.filter(
        ([eventName]) => eventName === 'material_view'
      )
      expect(materialViewCalls).toHaveLength(1)
    })

    it('content_url が null の場合は material_view を送信しない', async () => {
      mockApiGet.mockImplementation((url: string) => {
        if (url === '/v1/materials/{material_id}')
          return Promise.resolve(mockResponse({ ...mockMaterial, content_url: null }))
        return Promise.resolve(mockResponse(null))
      })

      renderMaterialPage()

      await waitFor(() => {
        expect(screen.getByText('利用できないコンテンツです')).toBeInTheDocument()
      })

      expect(mockTrackEvent).not.toHaveBeenCalledWith('material_view', expect.anything())
    })
  })

  describe('ページ位置の保存と復元（issue #1211）', () => {
    beforeEach(() => {
      // localStorage 由来の保存ページをテスト間でリセットする
      window.localStorage.clear()
      useMaterialLastPageStore.setState({ lastPageByMaterialId: {} })
    })

    it('保存済みページがあれば viewer に initialPage として渡す', async () => {
      useMaterialLastPageStore.setState({ lastPageByMaterialId: { [mockMaterial.id]: 7 } })

      renderMaterialPage()

      await waitFor(() => {
        expect(screen.getByTestId('pdf-viewer')).toHaveAttribute('data-initial-page', '7')
      })
    })

    it('保存が無ければ initialPage は undefined（1 ページ目から表示・現行どおり）', async () => {
      renderMaterialPage()

      await waitFor(() => {
        expect(screen.getByTestId('pdf-viewer')).toHaveAttribute('data-initial-page', 'undefined')
      })
    })

    it('IO が観測したページを教材キーで保存し、ヘッダ表示も更新する', async () => {
      renderMaterialPage()

      await waitFor(() => {
        expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument()
      })
      fireEvent.click(screen.getByText('load'))
      fireEvent.click(screen.getByText('observe-page-3'))

      await waitFor(() => {
        expect(screen.getByText('3 / 10')).toBeInTheDocument()
      })
      expect(useMaterialLastPageStore.getState().lastPageByMaterialId[mockMaterial.id]).toBe(3)
    })

    it('復元後の観測でも保存が継続する（保存済みの教材で新しいページが上書き保存される）', async () => {
      useMaterialLastPageStore.setState({ lastPageByMaterialId: { [mockMaterial.id]: 7 } })

      renderMaterialPage()

      await waitFor(() => {
        expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument()
      })
      fireEvent.click(screen.getByText('load'))
      fireEvent.click(screen.getByText('observe-page-3'))

      await waitFor(() => {
        expect(useMaterialLastPageStore.getState().lastPageByMaterialId[mockMaterial.id]).toBe(3)
      })
    })

    it('別教材の保存値は適用されない（教材ごとに独立）', async () => {
      useMaterialLastPageStore.setState({ lastPageByMaterialId: { 'other-material': 9 } })

      renderMaterialPage()

      await waitFor(() => {
        expect(screen.getByTestId('pdf-viewer')).toHaveAttribute('data-initial-page', 'undefined')
      })
    })

    it('SPA 内で別教材へ遷移すると viewer が作り直され、遷移先教材の保存値から復元される', async () => {
      // viewer を key={materialId} で remount しない実装だと、data-initial-page が遷移前の値のまま残る
      useMaterialLastPageStore.setState({
        lastPageByMaterialId: { 'mat-A': 5, 'mat-B': 9 },
      })
      mockApiGet.mockImplementation(
        (url: string, opts?: { params?: { path?: { material_id?: string } } }) => {
          if (url === '/v1/materials/{material_id}') {
            const id = opts?.params?.path?.material_id ?? mockMaterial.id
            return Promise.resolve(mockResponse({ ...mockMaterial, id }))
          }
          return Promise.resolve(mockResponse(null))
        }
      )

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
      render(
        <QueryClientProvider client={queryClient}>
          <TestApiProvider>
            <MemoryRouter initialEntries={['/courses/llm-2026s/materials/mat-A']}>
              <Link to="/courses/llm-2026s/materials/mat-B">go-to-mat-B</Link>
              <Routes>
                <Route
                  path="/courses/:courseSlug/materials/:materialId"
                  element={<MaterialPage />}
                />
              </Routes>
            </MemoryRouter>
          </TestApiProvider>
        </QueryClientProvider>
      )

      await waitFor(() => {
        expect(screen.getByTestId('pdf-viewer')).toHaveAttribute('data-initial-page', '5')
      })

      fireEvent.click(screen.getByText('go-to-mat-B'))

      await waitFor(() => {
        expect(screen.getByTestId('pdf-viewer')).toHaveAttribute('data-initial-page', '9')
      })
    })
  })

  describe('document', () => {
    const documentOf = (id: string, locale: string, title: string) => ({
      id,
      locale,
      title,
      indexing_status: 'indexed',
      revised_at: '2026-04-01T10:00:00+09:00',
    })
    const japanese = {
      ...mockMaterial,
      file_type: 'pdf',
      document: documentOf('doc-ja', 'ja', '講義スライド'),
    }
    const english = {
      ...mockMaterial,
      title: 'Lecture slides',
      file_type: 'pdf',
      content_url: 'https://example.com/en.pdf',
      document: documentOf('doc-en', 'en', 'Lecture slides'),
    }
    const respondWith = (material: unknown) =>
      mockApiGet.mockImplementation((url: string) =>
        Promise.resolve(mockResponse(url === '/v1/materials/{material_id}' ? material : null))
      )

    beforeEach(() => {
      window.localStorage.clear()
      useMaterialLastPageStore.setState({ lastPageByMaterialId: {} })
    })

    it('最後に見ていた位置は教材ではなく表示中のドキュメントごとに保存・復元する', async () => {
      // ドキュメントが違えばページ構成も違うため、別の版の位置を引き継がない
      useMaterialLastPageStore.setState({
        lastPageByMaterialId: { [mockMaterial.id]: 4, 'doc-ja': 7 },
      })
      respondWith(japanese)

      renderMaterialPage()

      await waitFor(() => {
        expect(screen.getByTestId('pdf-viewer')).toHaveAttribute('data-initial-page', '7')
      })
      fireEvent.click(screen.getByText('observe-page-3'))
      await waitFor(() => {
        expect(useMaterialLastPageStore.getState().lastPageByMaterialId['doc-ja']).toBe(3)
      })
      expect(useMaterialLastPageStore.getState().lastPageByMaterialId[mockMaterial.id]).toBe(4)
    })

    it('ダウンロードは表示中のドキュメントのファイルと、そのタイトル由来の保存名を使う', async () => {
      respondWith(english)

      renderMaterialPage()

      const link = await screen.findByRole('link', { name: 'ダウンロード' })
      expect(link).toHaveAttribute('href', 'https://example.com/en.pdf')
      expect(link).toHaveAttribute('download', 'Lecture slides.pdf')
    })

    it('教材切替なしに表示中のドキュメントが変わると viewer を作り直し、新しい版の保存位置から復元する', async () => {
      useMaterialLastPageStore.setState({
        lastPageByMaterialId: { 'doc-ja': 5, 'doc-en': 9 },
      })
      respondWith(japanese)
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      render(
        <QueryClientProvider client={queryClient}>
          <TestApiProvider>
            <MemoryRouter initialEntries={[`/courses/llm-2026s/materials/${mockMaterial.id}`]}>
              <Routes>
                <Route
                  path="/courses/:courseSlug/materials/:materialId"
                  element={<MaterialPage />}
                />
              </Routes>
            </MemoryRouter>
          </TestApiProvider>
        </QueryClientProvider>
      )
      await waitFor(() => {
        expect(screen.getByTestId('pdf-viewer')).toHaveAttribute('data-initial-page', '5')
      })

      // 言語設定の変更で再取得された結果（別言語の版）が届いた状況
      act(() => {
        queryClient.setQueryData(
          [
            'get',
            '/v1/materials/{material_id}',
            { params: { path: { material_id: mockMaterial.id } } },
          ],
          english
        )
      })

      await waitFor(() => {
        expect(screen.getByTestId('pdf-viewer')).toHaveAttribute('data-initial-page', '9')
      })
    })

    it('閲覧計測には選択されたドキュメントのタイトルを使う', async () => {
      respondWith(english)

      renderMaterialPage()

      await waitFor(() => {
        expect(mockTrackEvent).toHaveBeenCalledWith(
          'material_view',
          expect.objectContaining({ material_title: 'Lecture slides' })
        )
      })
    })
  })
})

describe('MaterialPage チャットのメッセージアクション結線', () => {
  const THREAD_ID = 'thread-1'

  function seedThread() {
    useChatStore.getState().setMessages(THREAD_ID, [
      { id: 'm1', role: 'user', content: '質問', timestamp: 1000 },
      {
        id: 'm2',
        role: 'assistant',
        content: '回答',
        timestamp: 2000,
        feedback: null,
        citations: [
          {
            sourceType: 'material',
            mediaType: 'application/pdf',
            title: '引用元教材',
            excerpt: '抜粋',
            materialId: 'mat-cited',
            documentId: 'doc-cited',
            documentType: 'file',
            externalUrl: null,
            pageNumber: 2,
          },
        ],
      },
    ])
  }

  /** 空状態の「最近のチャット」から既存スレッドを開いた状態にする */
  async function openStoredThread(threadDetail: unknown = null, enabled = false) {
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/v1/materials/{material_id}')
        return Promise.resolve(mockResponse({ ...mockMaterial, passage_help_enabled: enabled }))
      if (url === '/v1/threads')
        return Promise.resolve(
          mockResponse({
            threads: [
              {
                id: THREAD_ID,
                title: '前のチャット',
                scope: { type: 'lecture', course_slug: 'llm-2026s', lecture_slug: 'lecture-01' },
              },
            ],
          })
        )
      if (url === '/v1/threads/{thread_id}') return Promise.resolve(mockResponse(threadDetail))
      return Promise.resolve(mockResponse(null))
    })

    renderMaterialPage()
    await waitFor(() => expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument())

    fireEvent.click(await screen.findByRole('button', { name: '前のチャット' }))
  }

  beforeEach(() => {
    viewerHandle.pagePicture = () => {}
    viewerHandle.cutOut = (done) => done('data:image/png,cut')
    vi.clearAllMocks()
    vi.unstubAllGlobals()
    chatStream.confirmedThreadId = null
    chatStream.storeHadThreadOnSend = null
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/v1/materials/{material_id}') return Promise.resolve(mockResponse(mockMaterial))
      return Promise.resolve(mockResponse(null))
    })
    useChatStore.setState({ threads: new Map(), pendingRedirects: new Map() })
    useLayoutStore.setState({ chatOpen: true })
    seedThread()
    useQuestionSettingStore.setState({ enabled: true })
  })

  function renderWithQuestions(materialId?: string, desktop = true) {
    stubMatchMedia(desktop)
    mockApiGet.mockImplementation(async (url: string) =>
      mockResponse(
        url === '/v1/materials/{material_id}'
          ? { ...mockMaterial, passage_help_enabled: true }
          : null
      )
    )
    return renderMaterialPage(undefined, materialId)
  }

  it('表示中のページを札に出し、同じ番号を質問に添える', async () => {
    renderWithQuestions()
    fireEvent.click(await screen.findByText('observe-page-2'))
    const chip = screen.getByText('p.2 を見ています')
    expect(chip.closest('[aria-live],[role=status]')).toBeNull()
    fireEvent.click(screen.getByText('observe-page-3'))
    expect(screen.getByText('p.3 を見ています')).toBeVisible()
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'このページは何の話ですか？' },
    })
    fireEvent.click(screen.getByRole('button', { name: '送信' }))
    const options = chatStream.sent.mock.calls[0][1]
    expect(options.location).toEqual({
      segments: [{ type: 'material', id: mockMaterial.id, page_number: 3 }],
    })
    expect(options.focus).toBeUndefined()
    expect(options.onAnswerFinished).toBeUndefined()
    expect(mockTrackEvent).toHaveBeenCalledWith(
      'chat_message_send',
      expect.objectContaining({ has_page: false, has_page_in_view: true })
    )
  })

  it('キーボードでページを伝えないようにすると別の教材でも送らず、再開できる', async () => {
    const user = userEvent.setup()
    const first = renderWithQuestions()
    fireEvent.click(await screen.findByText('observe-page-2'))
    const stop = screen.getByRole('button', { name: '見ているページを伝えない' })
    stop.focus()
    await user.keyboard('{Enter}')
    expect(screen.queryByText('p.2 を見ています')).toBeNull()
    first.unmount()
    renderWithQuestions('another')
    fireEvent.click(await screen.findByText('observe-page-3'))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'このページは？' } })
    fireEvent.click(screen.getByRole('button', { name: '送信' }))
    expect(chatStream.sent.mock.calls[0][1].location).toBeUndefined()
    const share = screen.getByRole('button', { name: '見ているページを伝える' })
    share.focus()
    await user.keyboard(' ')
    expect(screen.getByText('p.3 を見ています')).toBeVisible()
  })

  it('ページ全体を選んでスクロールしても選択が残り、空の質問と説明後の問いは選択につき一度だけ', async () => {
    viewerHandle.pagePicture = (page, done) => done(`data:image/png,page${page}`)
    renderWithQuestions()
    fireEvent.click(await screen.findByText('observe-page-2'))
    const user = userEvent.setup()
    const stop = screen.getByRole('button', { name: '見ているページを伝えない' })
    stop.focus()
    await user.tab({ shift: true })
    expect(screen.getByRole('button', { name: 'ページ全体を選ぶ' })).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(
      screen.getByPlaceholderText('何が分からないかを書く（空のままでも送れます）')
    ).toHaveFocus()
    expect(screen.getByText('ページ全体')).toBeVisible()
    expect(screen.getByRole('presentation')).toHaveAttribute('src', 'data:image/png,page2')
    expect(screen.queryByText('p.2 を見ています')).toBeNull()
    expect(screen.getByTestId('pdf-viewer')).toHaveAttribute(
      'data-marked',
      JSON.stringify({ kind: 'page', pageNumber: 2 })
    )
    fireEvent.click(screen.getByText('observe-page-3'))
    expect(screen.getByText('p.2 に戻る')).toBeVisible()
    const send = screen.getByRole('button', { name: '送信' })
    fireEvent.click(send)
    const focus = { type: 'material_page', material_id: mockMaterial.id, page_number: 2 }
    expect(chatStream.sent).toHaveBeenCalledWith(
      'このページの意味が分からないです。',
      expect.objectContaining({ focus, onAnswerFinished: expect.any(Function) })
    )
    expect(chatStream.sent.mock.calls[0][1].location).toBeUndefined()
    expect(JSON.stringify(chatStream.sent.mock.calls)).not.toContain('data:image')
    expect(mockTrackEvent).toHaveBeenCalledWith(
      'chat_message_send',
      expect.objectContaining({ has_page: true, has_page_in_view: false })
    )
    fireEvent.click(send)
    expect(chatStream.sent).toHaveBeenCalledOnce()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'もう少し' } })
    fireEvent.click(send)
    expect(chatStream.sent.mock.calls[1][1].focus).toEqual(focus)
    expect(chatStream.sent.mock.calls[1][1].onAnswerFinished).toBeUndefined()
    fireEvent.click(screen.getByRole('button', { name: 'ページ全体を外す' }))
    expect(screen.getByText('p.3 を見ています')).toBeVisible()
  })

  it('描いている途中のページを選ぶと、小さい絵だけが後から出る。別の物を選んだ後には出ない', async () => {
    const pictures: ((picture: string) => void)[] = []
    viewerHandle.pagePicture = (_page, done) => pictures.push(done)
    renderWithQuestions()
    fireEvent.click(await screen.findByText('observe-page-2'))
    fireEvent.click(screen.getByRole('button', { name: 'ページ全体を選ぶ' }))
    expect(screen.getByText('ページ全体')).toBeVisible()
    expect(screen.queryByRole('presentation')).toBeNull()
    act(() => pictures[0]('data:image/png,page2'))
    expect(screen.getByRole('presentation')).toHaveAttribute('src', 'data:image/png,page2')

    fireEvent.click(screen.getByRole('button', { name: 'ページ全体を外す' }))
    fireEvent.click(screen.getByRole('button', { name: 'ページ全体を選ぶ' }))
    fireEvent.click(screen.getByText('この文を聞く'))
    act(() => pictures[1]('data:image/png,late'))
    expect(screen.queryByRole('presentation')).toBeNull()
  })

  it('選んだ所の絵が遅れて届いても、あとから選んだページ全体のまま変わらない', async () => {
    const late: ((picture: string) => void)[] = []
    viewerHandle.cutOut = (done) => late.push(done)
    viewerHandle.pagePicture = (page, done) => done(`data:image/png,page${page}`)
    renderWithQuestions()
    fireEvent.click(await screen.findByText('observe-page-2'))
    fireEvent.click(screen.getByRole('button', { name: '囲んで聞く' }))
    fireEvent.click(screen.getByText('囲む'))
    expect(screen.getByRole('button', { name: '選んだ所を外す' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '選んだ所を外す' }))
    fireEvent.click(screen.getByRole('button', { name: 'ページ全体を選ぶ' }))
    act(() => late[0]('data:image/png,late'))
    expect(screen.getByText('ページ全体')).toBeVisible()
    expect(screen.getByRole('presentation')).toHaveAttribute('src', 'data:image/png,page2')
  })

  it('自動でページが付いたあとも、同じページを選ぶたびに空で送れる', async () => {
    renderWithQuestions()
    fireEvent.click(await screen.findByText('observe-page-3'))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ここは？' } })
    const send = screen.getByRole('button', { name: '送信' })
    fireEvent.click(send)
    const focus = { type: 'material_page' as const, material_id: mockMaterial.id, page_number: 3 }
    act(() =>
      useChatStore.getState().setMessages('mock-request-token', [
        { id: 'q', role: 'user', content: 'ここは？', timestamp: 1, focus },
        { id: 'a', role: 'assistant', content: '説明', timestamp: 2 },
      ])
    )
    for (const count of [2, 3]) {
      fireEvent.click(screen.getByRole('button', { name: 'ページ全体を選ぶ' }))
      expect(screen.queryByRole('presentation')).toBeNull()
      fireEvent.click(send)
      expect(chatStream.sent).toHaveBeenCalledTimes(count)
      expect(chatStream.sent).toHaveBeenLastCalledWith(
        'このページの意味が分からないです。',
        expect.objectContaining({ focus, onAnswerFinished: expect.any(Function) })
      )
      fireEvent.click(screen.getByRole('button', { name: 'ページ全体を外す' }))
    }
  })

  it('ページを伝えない間もページ全体を選べ、文を選ぶと入れ替わる', async () => {
    renderWithQuestions()
    fireEvent.click(await screen.findByText('observe-page-2'))
    fireEvent.click(screen.getByRole('button', { name: '見ているページを伝えない' }))
    fireEvent.click(screen.getByRole('button', { name: 'ページ全体を選ぶ' }))
    expect(screen.getByText('ページ全体')).toBeVisible()
    fireEvent.click(screen.getByText('この文を聞く'))
    expect(screen.queryByText('ページ全体')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '選んだ文を外す' }))
    fireEvent.click(screen.getByRole('button', { name: '見ているページを伝える' }))
    expect(screen.getByText('p.3 を見ています')).toBeVisible()
  })

  it('Notebook のセル番号はページとして表示も送信もしない', async () => {
    stubMatchMedia(true)
    mockApiGet.mockImplementation(async (url: string) =>
      mockResponse(
        url === '/v1/materials/{material_id}'
          ? {
              ...mockMaterial,
              content_url: 'https://example.com/a.ipynb',
              passage_help_enabled: true,
            }
          : null
      )
    )
    renderMaterialPage()
    fireEvent.click(await screen.findByText('observe-page-3'))
    expect(screen.queryByText('ページ全体を選ぶ')).toBeNull()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ここは？' } })
    fireEvent.click(screen.getByRole('button', { name: '送信' }))
    expect(chatStream.sent.mock.calls[0][1].location).toBeUndefined()
  })

  const region = {
    type: 'material_region' as const,
    material_id: mockMaterial.id,
    page_number: 2,
    box: { left: 0.1, top: 0.2, width: 0.3, height: 0.4 },
  }

  it.each([
    ['ja', '囲んで聞く'],
    ['en', 'Circle to ask'],
    ['fr', 'Entourer pour demander'],
    ['es', 'Rodear para preguntar'],
    ['hi', 'घेरकर पूछें'],
    ['ar', 'حدّد بدائرة واسأل'],
  ])('%s で囲むボタンを読み上げられ、もう一度押すと囲むのをやめる', async (locale, label) => {
    const original = useLocaleStore.getState().locale
    try {
      useLocaleStore.setState({ locale })
      renderWithQuestions()
      const pen = await screen.findByRole('button', { name: label })
      fireEvent.click(pen)
      expect(screen.getByText('囲む')).toBeVisible()
      fireEvent.click(pen)
      expect(screen.queryByText('囲む')).toBeNull()
    } finally {
      act(() => useLocaleStore.setState({ locale: original }))
    }
  })

  it('同じ図を押し直すたびに、同じ枠について空のまま一度ずつ聞ける', async () => {
    renderWithQuestions()
    fireEvent.click(await screen.findByText('observe-page-2'))
    const send = screen.getByRole('button', { name: '送信' })
    for (let i = 1; i <= 2; i++) {
      fireEvent.click(screen.getByText('図を押す'))
      expect(screen.getByRole('textbox')).toHaveFocus()
      expect(screen.getByTestId('pdf-viewer')).toHaveAttribute(
        'data-marked',
        JSON.stringify({ kind: 'region', pageNumber: 2, box: region.box })
      )
      expect(screen.getByRole('img', { name: '選んだ所' })).toHaveAttribute(
        'src',
        'data:image/png,figure'
      )
      fireEvent.click(send)
      fireEvent.click(send)
      expect(chatStream.sent).toHaveBeenCalledTimes(i)
      expect(chatStream.sent).toHaveBeenLastCalledWith(
        '選んだ所の意味が分からないです。',
        expect.objectContaining({ focus: region })
      )
    }
  })

  it('図を押した直後の Esc は教材を閉じずに枠を外す', async () => {
    renderWithQuestions()
    fireEvent.click(await screen.findByText('図を押す'))
    expect(fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })).toBe(false)
    expect(screen.getByTestId('pdf-viewer')).toHaveAttribute('data-marked', 'null')
    expect(screen.queryByRole('img', { name: '選んだ所' })).toBeNull()
  })

  it.each([false, true])(
    'チャットを閉じたまま図を選び、スクロール後も聞くか外すかを選べる（PC 幅 %s）',
    async (desktop) => {
      useLayoutStore.setState({ chatOpen: false })
      renderWithQuestions(undefined, desktop)
      const figure = await screen.findByText('図を押す')
      fireEvent.click(figure)
      expect(screen.getByRole('button', { name: '選んだ所を聞く' })).toBeVisible()
      expect(screen.queryByRole('textbox')).toBeNull()
      fireEvent.click(screen.getByText('observe-page-3'))
      expect(screen.getByText('p.2 に戻る')).toBeVisible()
      expect(screen.getByRole('button', { name: '選んだ所を聞く' })).toBeVisible()
      fireEvent.click(screen.getByRole('button', { name: '選んだ所を外す' }))
      expect(screen.getByTestId('pdf-viewer')).toHaveAttribute('data-marked', 'null')
      expect(screen.queryByRole('textbox')).toBeNull()
      fireEvent.click(figure)
      fireEvent.click(screen.getByRole('button', { name: '選んだ所を聞く' }))
      expect(await screen.findByRole('img', { name: '選んだ所' })).toBeVisible()
      expect(screen.getByRole('button', { name: '送信' })).toBeEnabled()
    }
  )

  it('選んだ所と選んだ文はあとから選んだ方だけが残る', async () => {
    renderWithQuestions()
    fireEvent.click(await screen.findByText('この文を聞く'))
    fireEvent.click(screen.getByRole('button', { name: '囲んで聞く' }))
    fireEvent.click(screen.getByText('囲む'))
    expect(screen.queryByText('選択した文')).toBeNull()
    expect(screen.getByRole('button', { name: '選んだ所を外す' })).toBeVisible()
    fireEvent.click(screen.getByText('この文を聞く'))
    expect(screen.queryByRole('button', { name: '選んだ所を外す' })).toBeNull()
    expect(screen.getByText('選択した文')).toBeVisible()
  })

  it('履歴のページ番号を押すとそのページに移って全体を枠で囲む', async () => {
    useChatStore.setState({ threads: new Map() })
    await openStoredThread(
      {
        id: THREAD_ID,
        messages: [
          {
            id: '1',
            role: 'user',
            content: '質問',
            focus: { type: 'material_page', material_id: mockMaterial.id, page_number: 2 },
            citations: [],
            sent_at: '2026-08-08T00:00:00Z',
          },
        ],
        instructor_questions: [],
      },
      true
    )
    fireEvent.click(screen.getByText('load'))
    expect(screen.queryByRole('img', { name: '選んだ所' })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'p.2' }))
    expect(viewerHandle.calls.at(-1)).toBe(2)
    expect(screen.getByTestId('pdf-viewer')).toHaveAttribute(
      'data-marked',
      JSON.stringify({ kind: 'page', pageNumber: 2 })
    )
  })

  it('履歴の選んだ所には画像がなく、押すとそのページに枠を付ける', async () => {
    useChatStore.setState({ threads: new Map() })
    await openStoredThread(
      {
        id: THREAD_ID,
        messages: [
          {
            id: '1',
            role: 'user',
            content: '質問',
            focus: region,
            citations: [],
            sent_at: '2026-08-08T00:00:00Z',
          },
        ],
        instructor_questions: [],
      },
      true
    )
    fireEvent.click(screen.getByText('load'))
    expect(screen.queryByRole('img', { name: '選んだ所' })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: /p\.2.*選んだ所/ }))
    expect(viewerHandle.calls.at(-1)).toBe(2)
    expect(JSON.parse(screen.getByTestId('pdf-viewer').dataset.marked!)).toEqual({
      kind: 'region',
      pageNumber: 2,
      box: region.box,
    })
  })

  it('囲んで空のまま送ると、範囲だけを送信して札と引用に切り抜きが残る', async () => {
    renderWithQuestions()
    fireEvent.click(await screen.findByText('load'))
    const pen = screen.getByRole('button', { name: '囲んで聞く', pressed: false })
    fireEvent.click(pen)
    expect(pen).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('聞きたい所を囲んでください')).toBeVisible()
    fireEvent.click(screen.getByText('囲む'))
    expect(pen).toHaveAttribute('aria-pressed', 'false')
    expect(
      screen.getByPlaceholderText('何が分からないかを書く（空のままでも送れます）')
    ).toHaveFocus()
    expect(screen.getByRole('img', { name: '選んだ所' })).toHaveAttribute(
      'src',
      'data:image/png,cut'
    )
    fireEvent.click(screen.getByRole('button', { name: '送信' }))
    expect(chatStream.sent.mock.calls[0][1].location).toBeUndefined()
    expect(screen.queryByText('ページ全体を選ぶ')).toBeNull()
    expect(chatStream.sent).toHaveBeenCalledWith(
      '選んだ所の意味が分からないです。',
      expect.objectContaining({ focus: region })
    )
    expect(mockTrackEvent).toHaveBeenCalledWith(
      'chat_message_send',
      expect.objectContaining({ has_region: true, has_passage: false })
    )
    expect(JSON.stringify(mockTrackEvent.mock.calls)).not.toMatch(/data:image|left|width/)
    act(() =>
      useChatStore.getState().setMessages('mock-request-token', [
        { id: '1', role: 'user', content: '質問', timestamp: 1, focus: region },
        { id: '2', role: 'assistant', content: '答え', timestamp: 2 },
      ])
    )
    expect(screen.getAllByRole('img', { name: '選んだ所' })).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: '選んだ所を外す' }))
    expect(screen.getByRole('button', { name: /p\.2.*選んだ所/ })).toBeVisible()
    expect(screen.getAllByRole('img', { name: '選んだ所' })).toHaveLength(1)
  })

  it('キーボードで問いをオフにしても文を選んで聞けて、説明のあとに問いを頼まない', async () => {
    renderWithQuestions()
    const user = userEvent.setup()
    const settings = await screen.findByRole('button', { name: 'チャットの設定' })
    settings.focus()
    await user.keyboard('{Enter}')
    const item = await screen.findByRole('switch', {
      name: '説明のあとに問いを出す',
      checked: true,
    })
    await user.keyboard(' ')
    expect(item).toBeVisible()
    expect(item).not.toBeChecked()
    await user.keyboard('{Escape}')
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ text: '何が残る？' }))
    fireEvent.click(screen.getByText('この文を聞く'))
    fireEvent.click(screen.getByRole('button', { name: '送信' }))
    const { focus, onAnswerFinished } = chatStream.sent.mock.calls[0][1]
    expect(focus.text).toBe('選択した文')
    await act(async () => {
      await onAnswerFinished?.('mock-request-token', '2')
    })
    expect(request).not.toHaveBeenCalled()
    expect(screen.queryByText('教材の例を使った問いを考えています…')).toBeNull()
  })

  it('問いの作成中にオフにすると通信と表示が止まり、遅れて届いた問いも出ない', async () => {
    renderWithQuestions()
    fireEvent.click(await screen.findByText('この文を聞く'))
    fireEvent.click(screen.getByRole('button', { name: '送信' }))
    const { focus, onAnswerFinished } = chatStream.sent.mock.calls[0][1]
    act(() =>
      useChatStore.getState().setMessages('mock-request-token', [
        { id: '1', role: 'user', content: '質問', timestamp: 1, focus },
        { id: '2', role: 'assistant', content: '説明', timestamp: 2 },
      ])
    )
    const { promise, resolve } = Promise.withResolvers<Response>()
    const request = vi.spyOn(globalThis, 'fetch').mockReturnValue(promise)
    let pending: Promise<void>
    act(() => {
      pending = onAnswerFinished('mock-request-token', '2')
    })
    const writing = await screen.findByText('教材の例を使った問いを考えています…')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'チャットの設定' }))
    await user.click(screen.getByRole('switch'))
    expect((request.mock.calls[0][0] as Request).signal.aborted).toBe(true)
    expect(writing).not.toBeInTheDocument()
    await act(async () => {
      resolve(Response.json({ text: '遅い問い' }))
      await pending
    })
    await user.click(screen.getByRole('switch'))
    await user.keyboard('{Escape}')
    expect(screen.queryByText('遅い問い')).toBeNull()
    expect(request).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: '新規チャット' }))
    fireEvent.click(screen.getByText('この文を聞く'))
    fireEvent.click(screen.getByRole('button', { name: '送信' }))
    request.mockResolvedValue(Response.json({ text: '次の問い' }))
    await act(() => chatStream.sent.mock.calls[1][1].onAnswerFinished('mock-request-token', '4'))
    expect(request).toHaveBeenCalledTimes(2)
  })

  it.each([false, undefined])(
    '文の質問が無効（%s）なら設定も文の質問も出ず、空の質問も送れない',
    async (enabled) => {
      if (enabled === false) {
        mockApiGet.mockImplementation(async (url: string) =>
          mockResponse(
            url === '/v1/materials/{material_id}'
              ? { ...mockMaterial, passage_help_enabled: false }
              : null
          )
        )
      }
      stubMatchMedia(true)
      renderMaterialPage()
      await screen.findByTestId('pdf-viewer')
      expect(screen.queryByRole('button', { name: 'チャットの設定' })).toBeNull()
      expect(screen.queryByText('この文を聞く')).toBeNull()
      expect(screen.queryByText('図を押す')).toBeNull()
      fireEvent.click(screen.getByText('observe-page-2'))
      expect(screen.queryByText('ページ全体を選ぶ')).toBeNull()
      expect(screen.queryByRole('button', { name: '囲んで聞く' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '送信' }))
      expect(chatStream.sent).not.toHaveBeenCalled()
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ここは？' } })
      fireEvent.click(screen.getByRole('button', { name: '送信' }))
      expect(chatStream.sent.mock.calls[0][1].location).toBeUndefined()
    }
  )

  it('別ページを読んでいる間だけ戻るボタンがあり、手で戻っても消える', async () => {
    mockApiGet.mockImplementation(async (url: string) =>
      mockResponse(
        url === '/v1/materials/{material_id}'
          ? { ...mockMaterial, passage_help_enabled: true }
          : null
      )
    )
    renderMaterialPage()
    fireEvent.click(await screen.findByText('この文を聞く'))
    fireEvent.click(screen.getByText('observe-page-2'))
    expect(screen.getByText('p.3 に戻る')).toBeVisible()
    fireEvent.click(screen.getByText('p.3 に戻る'))
    expect(screen.queryByText('p.3 に戻る')).toBeNull()
    fireEvent.click(screen.getByText('observe-page-2'))
    expect(screen.getByText('p.3 に戻る')).toBeVisible()
    fireEvent.click(screen.getByText('observe-page-3'))
    expect(screen.queryByText('p.3 に戻る')).toBeNull()
  })

  it('送る前に新規チャットを押しても入力中の文は残す', async () => {
    mockApiGet.mockImplementation(async (url: string) =>
      mockResponse(
        url === '/v1/materials/{material_id}'
          ? { ...mockMaterial, passage_help_enabled: true }
          : null
      )
    )
    renderMaterialPage()
    fireEvent.click(await screen.findByText('この文を聞く'))
    expect(
      screen.getByPlaceholderText('何が分からないかを書く（空のままでも送れます）')
    ).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: '新規チャット' }))
    expect(screen.getByText('選択した文')).toBeVisible()
  })

  it('同じ文がページに何度も出ても、選んだ所に印を付け、札を外すと消す', async () => {
    mockApiGet.mockImplementation(async (url: string) =>
      mockResponse(
        url === '/v1/materials/{material_id}'
          ? { ...mockMaterial, passage_help_enabled: true }
          : null
      )
    )
    renderMaterialPage()
    fireEvent.click(await screen.findByText('この文を聞く'))
    const marked = () => JSON.parse(screen.getByTestId('pdf-viewer').dataset.marked!)
    expect(marked()).toEqual({ kind: 'passage', pageNumber: 3, text: '選択した文', occurrence: 1 })
    fireEvent.click(screen.getByRole('button', { name: '選んだ文を外す' }))
    expect(marked()).toBeNull()
  })

  it('選んだ文の札を外したら文を送らない', async () => {
    mockApiGet.mockImplementation(async (url: string) =>
      mockResponse(
        url === '/v1/materials/{material_id}'
          ? { ...mockMaterial, passage_help_enabled: true }
          : null
      )
    )
    renderMaterialPage()
    fireEvent.click(await screen.findByText('この文を聞く'))
    fireEvent.click(screen.getByRole('button', { name: '選んだ文を外す' }))
    fireEvent.change(screen.getByPlaceholderText('質問を入力…'), { target: { value: '別の質問' } })
    fireEvent.click(screen.getByRole('button', { name: '送信' }))
    expect(chatStream.sent).toHaveBeenCalledOnce()
    expect(chatStream.sent.mock.calls[0][1].focus).toBeUndefined()
  })

  it('説明の問いをキーボードでスキップして開き直せて、同じ文では一度しか出ない', async () => {
    // jsdom には scrollIntoView がない
    Element.prototype.scrollIntoView = vi.fn()
    mockApiGet.mockImplementation(async (url: string) =>
      mockResponse(
        url === '/v1/materials/{material_id}'
          ? { ...mockMaterial, passage_help_enabled: true }
          : null
      )
    )
    renderMaterialPage()
    fireEvent.click(await screen.findByText('この文を聞く'))
    fireEvent.click(screen.getByRole('button', { name: '送信' }))
    const { focus, onAnswerFinished } = chatStream.sent.mock.calls[0][1]
    act(() =>
      useChatStore.getState().setMessages('mock-request-token', [
        { id: '1', role: 'user', content: '質問', timestamp: 1, focus },
        { id: '2', role: 'assistant', content: '説明', timestamp: 2 },
      ])
    )
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ text: '何が残る？' }))
    await act(() => onAnswerFinished('mock-request-token', '2'))
    expect(screen.getByText('何が残る？')).toBeVisible()
    expect(
      screen.getByPlaceholderText('思ったことを書く（「答えを見せて」でもよい）')
    ).toBeVisible()
    const skip = screen.getByRole('button', { name: 'スキップ' })
    skip.focus()
    const user = userEvent.setup()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('button', { name: 'もう一度見る' })).toHaveFocus()
    expect(screen.queryByText('何が残る？')).toBeNull()
    await user.keyboard(' ')
    expect(screen.getByText('何が残る？')).toBeVisible()
    expect(screen.getByRole('button', { name: 'スキップ' })).toHaveFocus()

    // 選んだ文は次の質問にも付いて送られるので、同じ文の問いを何度も出さないようにする
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'B が残る' } })
    fireEvent.click(screen.getByRole('button', { name: '送信' }))
    const next = chatStream.sent.mock.calls[1][1]
    expect(next.focus).toEqual(focus)
    expect(next.onAnswerFinished).toBeUndefined()
  })
  it('空のまま質問できるのは最初だけで、回答後の札は新規チャットで消える', async () => {
    mockApiGet.mockImplementation(async (url: string) =>
      mockResponse(
        url === '/v1/materials/{material_id}'
          ? { ...mockMaterial, passage_help_enabled: true }
          : null
      )
    )
    renderMaterialPage()
    fireEvent.click(await screen.findByText('この文を聞く'))
    const send = screen.getByRole('button', { name: '送信' })
    fireEvent.click(send)
    const focus = {
      type: 'material_passage',
      material_id: mockMaterial.id,
      page_number: 3,
      text: '選択した文',
    }
    expect(mockTrackEvent).toHaveBeenCalledWith(
      'chat_message_send',
      expect.objectContaining({ has_passage: true })
    )
    expect(JSON.stringify(mockTrackEvent.mock.calls)).not.toContain('選択した文')
    expect(chatStream.sent.mock.calls[0][1].location).toBeUndefined()
    expect(screen.queryByText('ページ全体を選ぶ')).toBeNull()
    expect(chatStream.sent).toHaveBeenCalledWith(
      'この文の意味が分からないです。',
      expect.objectContaining({ focus })
    )
    act(() =>
      useChatStore.getState().setMessages('mock-request-token', [
        { id: '1', role: 'user', content: '質問', timestamp: 1, focus },
        { id: '2', role: 'assistant', content: '答え', timestamp: 2 },
      ])
    )
    expect(await screen.findByText('答え')).toBeVisible()
    expect(screen.getByRole('button', { name: '選んだ文を外す' })).toBeVisible()
    fireEvent.click(send)
    expect(chatStream.sent).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: '新規チャット' }))
    expect(screen.queryByText('選択した文')).toBeNull()
  })

  it('履歴を読み直しても質問の上に選んだ文が一度だけ出る', async () => {
    useChatStore.setState({ threads: new Map() })
    const focus = {
      type: 'material_passage',
      material_id: mockMaterial.id,
      page_number: 3,
      text: '引用する文',
    }
    await openStoredThread({
      id: THREAD_ID,
      messages: ['質問', '回答', '続き'].map((content, i) => ({
        id: String(i),
        role: i === 1 ? 'assistant' : 'user',
        content,
        focus: i === 1 ? null : focus,
        citations: [],
        sent_at: '2026-08-08T00:00:00Z',
      })),
      instructor_questions: [],
    })
    expect(await screen.findByText('続き')).toBeVisible()
    expect(screen.getAllByText('引用する文')).toHaveLength(1)
  })

  it('AI 回答の下にコピー・Good/Bad のアクション行と引用元カードが出る', async () => {
    await openStoredThread()

    expect(await screen.findByRole('button', { name: 'コピー' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Good' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Bad' })).toBeInTheDocument()
    // 引用元は既定で折りたたみ表示なので、件数トリガーの存在で確認する
    expect(screen.getByText('1件の引用元')).toBeInTheDocument()
  })

  it('引用元を開くと記録されたドキュメントの該当ページをプレビューする', async () => {
    await openStoredThread()
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/v1/documents/{document_id}')
        return Promise.resolve(
          mockResponse({ content_url: 'https://example.com/cited.pdf', revised_at: null })
        )
      return Promise.resolve(mockResponse(null))
    })

    fireEvent.click(screen.getByRole('button', { name: '1件の引用元' }))
    fireEvent.click(await screen.findByRole('button', { name: /引用元教材/ }))

    const preview = await screen.findByTestId('citation-preview-viewer')
    expect(preview).toHaveAttribute('data-url', 'https://example.com/cited.pdf')
    expect(preview).toHaveAttribute('data-initial-page', '2')
    expect(mockApiGet).toHaveBeenCalledWith(
      '/v1/documents/{document_id}',
      expect.objectContaining({ params: { path: { document_id: 'doc-cited' } } })
    )
  })

  it('Good を押すとフィードバックが保存され、ストアにも反映される', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 204 }))
    await openStoredThread()

    fireEvent.click(await screen.findByRole('button', { name: 'Good' }))

    await waitFor(() =>
      expect(useChatStore.getState().threads.get(THREAD_ID)?.messages[1].feedback).toBe('good')
    )
    const feedbackCall = fetchSpy.mock.calls.find((call) => {
      const url = typeof call[0] === 'string' ? call[0] : (call[0] as Request).url
      return url.includes('/v1/messages/m2/feedback')
    })
    expect(feedbackCall).toBeDefined()
    expect((feedbackCall![0] as Request).method).toBe('PUT')
  })

  it('サーバー表示へフォールバック中でもストアを復元して Good を反映する', async () => {
    useChatStore.setState({ threads: new Map(), pendingRedirects: new Map() })
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 204 }))
    await openStoredThread({
      id: THREAD_ID,
      title: '前のチャット',
      messages: [
        {
          id: 'm2',
          role: 'assistant',
          content: '回答',
          citations: [],
          references: [],
          trace_steps: [],
          sent_at: '2026-08-08T00:00:00Z',
          feedback: null,
        },
      ],
      scope: { type: 'lecture', course_slug: 'llm-2026s', lecture_slug: 'lecture-01' },
      instructor_questions: [],
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Good' }))

    await waitFor(() =>
      expect(useChatStore.getState().threads.get(THREAD_ID)?.messages[0].feedback).toBe('good')
    )
    expect(fetchSpy).toHaveBeenCalled()
  })

  it('履歴から開いたスレッドへの送信は、ストア復元後に行う（新規スレッドが作られない）', async () => {
    useChatStore.setState({ threads: new Map(), pendingRedirects: new Map() })
    await openStoredThread({
      id: THREAD_ID,
      title: '前のチャット',
      messages: [
        {
          id: 'm2',
          role: 'assistant',
          content: '回答',
          citations: [],
          references: [],
          trace_steps: [],
          sent_at: '2026-08-08T00:00:00Z',
          feedback: null,
        },
      ],
      scope: { type: 'lecture', course_slug: 'llm-2026s', lecture_slug: 'lecture-01' },
      instructor_questions: [],
    })
    // 詳細の到着前に送ると復元自体が起きないため、表示を待ってから送信する。
    expect(await screen.findByText('回答')).toBeInTheDocument()

    const input = screen.getByPlaceholderText('質問を入力…')
    fireEvent.change(input, { target: { value: '追加の質問' } })
    fireEvent.submit(input.closest('form')!)

    expect(chatStream.storeHadThreadOnSend).toBe(true)
  })

  it('スレッド ID が確定したらスレッド詳細を取得する', async () => {
    chatStream.confirmedThreadId = 'thread-confirmed'
    renderMaterialPage()
    await waitFor(() => expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument())

    fireEvent.change(await screen.findByPlaceholderText('質問を入力…'), {
      target: { value: 'こんにちは' },
    })
    fireEvent.submit(screen.getByPlaceholderText('質問を入力…').closest('form')!)

    await waitFor(() =>
      expect(mockApiGet.mock.calls.some((call) => call[0] === '/v1/threads/{thread_id}')).toBe(true)
    )
  })

  it('新規スレッドの仮 ID のあいだはスレッド詳細を取得しない（サーバーに存在しないため）', async () => {
    renderMaterialPage()
    await waitFor(() => expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument())

    fireEvent.change(await screen.findByPlaceholderText('質問を入力…'), {
      target: { value: 'こんにちは' },
    })
    fireEvent.submit(screen.getByPlaceholderText('質問を入力…').closest('form')!)

    await waitFor(() => expect(mockApiGet).toHaveBeenCalled())
    expect(mockApiGet.mock.calls.some((call) => call[0] === '/v1/threads/{thread_id}')).toBe(false)
  })
})

describe('MaterialPage 講師への質問の詳細パネル', () => {
  const THREAD_ID = 'thread-iq'

  const serverThreadWithQuestion = {
    id: THREAD_ID,
    title: '前のチャット',
    messages: [],
    scope: { type: 'lecture', course_slug: 'llm-2026s', lecture_slug: 'lecture-01' },
    instructor_questions: [
      {
        id: 'iq-1',
        status: 'closed',
        question_text: '講師への質問',
        answer_text: 'これは講師の回答本文です',
        asked_at: '2026-08-07T00:00:00Z',
        answered_at: '2026-08-07T01:00:00Z',
        answer_read_at: '2026-08-07T02:00:00Z',
      },
    ],
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllGlobals()
    useChatStore.setState({ threads: new Map(), pendingRedirects: new Map() })
    useLayoutStore.setState({ chatOpen: true })
    useChatStore.getState().setMessages(THREAD_ID, [
      { id: 'm1', role: 'user', content: '質問', timestamp: 1000 },
      { id: 'm2', role: 'assistant', content: '回答', timestamp: 2000, feedback: null },
    ])
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/v1/materials/{material_id}') return Promise.resolve(mockResponse(mockMaterial))
      if (url === '/v1/threads')
        return Promise.resolve(
          mockResponse({
            threads: [
              {
                id: THREAD_ID,
                title: '前のチャット',
                scope: { type: 'lecture', course_slug: 'llm-2026s', lecture_slug: 'lecture-01' },
              },
            ],
          })
        )
      if (url === '/v1/threads/{thread_id}')
        return Promise.resolve(mockResponse(serverThreadWithQuestion))
      return Promise.resolve(mockResponse(null))
    })
  })

  async function openThreadFromRecent() {
    fireEvent.click(await screen.findByRole('button', { name: '前のチャット' }))
  }

  it('タイムラインのステータス行をクリックすると詳細パネルが開き、講師の回答が読める', async () => {
    renderMaterialPage()
    await waitFor(() => expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument())

    await openThreadFromRecent()

    fireEvent.click(await screen.findByText('講師から回答が届きました'))

    expect(await screen.findByText('これは講師の回答本文です')).toBeInTheDocument()
  })

  it('新規チャットに切り替えると詳細パネルの選択が URL ごと落ち、スレッドを開き直しても勝手に開かない', async () => {
    renderMaterialPage('llm-2026s', 'llm-2026s-lecture-01-mat-1', '?instructorQuestion=iq-1')
    await waitFor(() => expect(screen.getByTestId('pdf-viewer')).toBeInTheDocument())

    fireEvent.click(await screen.findByRole('button', { name: '新規チャット' }))

    await openThreadFromRecent()

    expect(await screen.findByText('講師から回答が届きました')).toBeInTheDocument()
    expect(screen.queryByText('これは講師の回答本文です')).toBeNull()
  })
})

describe('MaterialPage の付箋', () => {
  const NOTE_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
  const notesMaterial = {
    ...mockMaterial,
    document: {
      id: 'doc-ja',
      locale: 'ja',
      title: '講義スライド',
      indexing_status: 'completed',
      revised_at: '2026-03-01T10:00:00+09:00',
    },
  }
  const savedNote = {
    id: NOTE_ID,
    kind: 'note',
    body: '3 ページの気づき',
    page: { document_id: 'doc-ja', page_number: 3 },
    created_at: '2026-11-26T00:00:00Z',
  }

  function routeGet(material: object, notes: object[]) {
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/v1/materials/{material_id}') return Promise.resolve(mockResponse(material))
      if (url === '/v1/materials/{material_id}/annotations') {
        return Promise.resolve(mockResponse(notes))
      }
      return Promise.resolve(mockResponse(null))
    })
  }

  const jsonResponse = (body: unknown, status = 201) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

  /** 戻り先（コースのページ）を履歴に入れてから開く */
  function renderWithHistory() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
      <QueryClientProvider client={queryClient}>
        <TestApiProvider>
          <MemoryRouter
            initialEntries={['/courses/llm-2026s', '/courses/llm-2026s/materials/mat-1']}
            initialIndex={1}
          >
            <Routes>
              <Route path="/courses/:courseSlug" element={<p>コースのページ</p>} />
              <Route path="/courses/:courseSlug/materials/:materialId" element={<MaterialPage />} />
            </Routes>
          </MemoryRouter>
        </TestApiProvider>
      </QueryClientProvider>
    )
  }

  // jsdom では要素の座標がすべて 0 なので、どこを押してもリサイズの境界を押したと判定され、タブに mousedown が届かない。そのためキーボードで切り替える
  async function openNotesTab() {
    const user = userEvent.setup()
    const chatTab = await screen.findByRole('tab', { name: 'チャット' })
    chatTab.focus()
    await user.keyboard('{ArrowRight}')
    return user
  }

  // 同じ理由で、欄はクリックせず、フォーカスしてから入力する
  async function typeInto(
    user: ReturnType<typeof userEvent.setup>,
    field: HTMLTextAreaElement,
    text: string
  ) {
    field.focus()
    field.setSelectionRange(field.value.length, field.value.length)
    await user.keyboard(text)
  }

  async function createNote(user: ReturnType<typeof userEvent.setup>) {
    ;(await screen.findByRole('button', { name: '付箋を作成' })).focus()
    await user.keyboard('{Enter}')
    return document.activeElement as HTMLTextAreaElement
  }

  async function expectCreatedWithoutPage(
    fetchSpy: MockInstance<typeof fetch>,
    materialType: 'pdf' | 'notebook'
  ) {
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
    const request = fetchSpy.mock.calls[0][0] as Request
    expect(request.method).toBe('POST')
    expect(await request.json()).not.toHaveProperty('page')
    await waitFor(() =>
      expect(mockTrackEvent).toHaveBeenCalledWith(
        'note_create',
        expect.objectContaining({ material_type: materialType, has_page: false })
      )
    )
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    mockTrackEvent.mockReset()
    stubMatchMedia(true)
    useLayoutStore.setState({ chatOpen: true })
    viewerHandle.calls = []
    viewerHandle.goToPage = () => true
    routeGet(notesMaterial, [savedNote])
  })

  it('PDF の教材ではサイドパネルを「メモ」に切り替えると、自分の付箋を読める', async () => {
    renderMaterialPage()

    await openNotesTab()

    expect(await screen.findByRole('textbox', { name: '付箋' })).toHaveValue('3 ページの気づき')
  })

  it('メモの一覧はタブを初めて開くときだけ取得し、タブを切り替えても書きかけを残す', async () => {
    const save = Promise.withResolvers<Response>()
    vi.spyOn(globalThis, 'fetch').mockReturnValue(save.promise)
    renderMaterialPage()
    const requests = () =>
      mockApiGet.mock.calls.filter(([url]) => url === '/v1/materials/{material_id}/annotations')
    await screen.findByRole('tab', { name: 'メモ' })
    expect(requests()).toHaveLength(0)

    const user = await openNotesTab()
    await typeInto(user, await createNote(user), '書きかけ')
    const notesTab = screen.getByRole('tab', { name: 'メモ' })
    notesTab.focus()
    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('tab', { name: 'チャット' })).toHaveAttribute('aria-selected', 'true')
    await openNotesTab()

    const fields = await screen.findAllByRole<HTMLTextAreaElement>('textbox', { name: '付箋' })
    expect(fields.map((field) => field.value)).toContain('書きかけ')
    expect(requests()).toHaveLength(1)
    await act(async () => {
      save.resolve(
        jsonResponse({
          ...savedNote,
          id: 'ca6af2ad-977d-42b5-8178-6cdefb744325',
          page: null,
          body: '書きかけ',
        })
      )
    })
  })

  it('ドキュメントがわからない教材（古いサーバー）では「メモ」タブを表示せず、メモの一覧も取得しない', async () => {
    routeGet(mockMaterial, [])
    renderMaterialPage()

    await screen.findByTestId('pdf-viewer')

    expect(screen.queryByRole('tab', { name: 'メモ' })).toBeNull()
    expect(mockApiGet).not.toHaveBeenCalledWith(
      '/v1/materials/{material_id}/annotations',
      expect.anything()
    )
  })

  it('非公開の教材（エラー表示）では、メモの一覧を取得しない', async () => {
    routeGet({ ...notesMaterial, visible: false }, [savedNote])
    renderMaterialPage()

    expect(await screen.findByText('教材が見つかりませんでした。')).toBeInTheDocument()

    expect(mockApiGet).not.toHaveBeenCalledWith(
      '/v1/materials/{material_id}/annotations',
      expect.anything()
    )
  })

  it('URL が .pdf で終わる外部リンクでも、「メモ」タブを表示せず、一覧も取得しない', async () => {
    const url = 'https://example.com/external.pdf'
    routeGet(
      {
        ...notesMaterial,
        document_type: 'link',
        content_url: url,
        source_uri: url,
        file_type: null,
      },
      []
    )
    renderMaterialPage()

    await screen.findByTestId('pdf-viewer')

    expect(screen.queryByRole('tab', { name: 'メモ' })).toBeNull()
    expect(mockApiGet).not.toHaveBeenCalledWith(
      '/v1/materials/{material_id}/annotations',
      expect.anything()
    )
  })

  it('ページ表示を押すとビューアがそのページへ移動し、note_page_jump を送る', async () => {
    renderMaterialPage()
    fireEvent.click(await screen.findByText('load'))
    const user = await openNotesTab()

    await user.click(await screen.findByRole('button', { name: 'p.3 へ移動' }))

    expect(viewerHandle.calls).toEqual([3])
    expect(mockTrackEvent).toHaveBeenCalledWith('note_page_jump', {
      screen_name: 'material_detail',
      material_id: notesMaterial.id,
      course_slug: 'llm-2026s',
      page_number: 3,
    })
  })

  it('ビューアが移動できなかったときは note_page_jump を送らない', async () => {
    viewerHandle.goToPage = () => false
    renderMaterialPage()
    fireEvent.click(await screen.findByText('load'))
    const user = await openNotesTab()

    await user.click(await screen.findByRole('button', { name: 'p.3 へ移動' }))

    expect(viewerHandle.calls).toEqual([3])
    expect(mockTrackEvent).not.toHaveBeenCalledWith('note_page_jump', expect.anything())
  })

  it('幅 1024px 未満では、ページ表示で移動するとメモの一覧を閉じて、移動先のページを表示する', async () => {
    stubMatchMedia(false)
    renderMaterialPage()
    fireEvent.click(await screen.findByText('load'))
    const user = await openNotesTab()

    await user.click(await screen.findByRole('button', { name: 'p.3 へ移動' }))

    expect(viewerHandle.calls).toEqual([3])
    expect(useLayoutStore.getState().chatOpen).toBe(false)
  })

  it('付箋を作成できたら note_create を送り、本文は送らない', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ ...savedNote, body: '新しい気づき' })
    )
    renderMaterialPage()
    const user = await openNotesTab()
    fireEvent.click(screen.getByText('observe-page-3'))

    await typeInto(user, await createNote(user), '新しい気づき')
    await user.tab()

    await waitFor(() =>
      expect(mockTrackEvent).toHaveBeenCalledWith('note_create', {
        screen_name: 'material_detail',
        material_id: notesMaterial.id,
        course_slug: 'llm-2026s',
        material_type: 'pdf',
        has_page: true,
      })
    )
  })

  it('教材画面を離れるときに送った付箋も、作成に成功したら note_create を送る', async () => {
    const post = Promise.withResolvers<Response>()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockReturnValue(post.promise)
    const { unmount } = renderMaterialPage()
    const user = await openNotesTab()
    fireEvent.change(await createNote(user), { target: { value: '移動前の気づき' } })
    expect(fetchSpy).not.toHaveBeenCalled()

    unmount()
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
    expect((fetchSpy.mock.calls[0][0] as Request).method).toBe('POST')
    expect(mockTrackEvent).not.toHaveBeenCalledWith('note_create', expect.anything())
    post.resolve(jsonResponse({ ...savedNote, page: null, body: '移動前の気づき' }))

    await waitFor(() => {
      expect(mockTrackEvent.mock.calls.filter(([name]) => name === 'note_create')).toEqual([
        [
          'note_create',
          {
            screen_name: 'material_detail',
            material_id: notesMaterial.id,
            course_slug: 'llm-2026s',
            material_type: 'pdf',
            has_page: false,
          },
        ],
      ])
    })
  })

  it('空にした付箋は、DELETE の送信中だけ書き換えられず、失敗した後は書き直せる', async () => {
    const deletion = Promise.withResolvers<Response>()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockReturnValue(deletion.promise)
    renderMaterialPage()
    const user = await openNotesTab()
    const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: '付箋' })
    expect(field).not.toHaveAttribute('readonly')
    field.focus()
    fireEvent.change(field, { target: { value: '' } })
    await user.tab()
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
    expect((fetchSpy.mock.calls[0][0] as Request).method).toBe('DELETE')

    expect(field).toHaveAttribute('readonly')
    await typeInto(user, field, '消える前の入力')
    expect(field).toHaveValue('')
    deletion.resolve(mockResponse(null, 403).response)

    expect(await screen.findByText('付箋を保存する権限がありません')).toBeInTheDocument()
    expect(field).not.toHaveAttribute('readonly')
    await typeInto(user, field, '書き直し')
    expect(field).toHaveValue('書き直し')
  })

  it.each([
    ['デスクトップ', true, { isComposing: true }],
    ['モバイル', false, { keyCode: 229 }],
  ] as const)(
    '%sで IME の変換中に Esc を押しても、付箋の欄を離れない',
    async (_device, desktop, ime) => {
      stubMatchMedia(desktop)
      renderWithHistory()
      await openNotesTab()
      const field = await screen.findByRole('textbox', { name: '付箋' })
      field.focus()

      const canCancelComposition = fireEvent.keyDown(field, { key: 'Escape', ...ime })

      expect(canCancelComposition).toBe(true)
      expect(field).toHaveFocus()
      expect(screen.getByRole('textbox', { name: '付箋' })).toBe(field)
      expect(screen.queryByText('コースのページ')).not.toBeInTheDocument()
    }
  )

  it('PDF の現在ページが通知される前に作った付箋は、ページなしで保存する', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ ...savedNote, page: null, body: '開いた直後の気づき' }))
    renderMaterialPage()
    const user = await openNotesTab()
    const field = await createNote(user)
    fireEvent.click(screen.getByText('observe-page-3'))

    await typeInto(user, field, '開いた直後の気づき')
    await user.tab()

    await expectCreatedWithoutPage(fetchSpy, 'pdf')
  })

  it('Notebook の教材は、ドキュメントがなく、ビューアがセルの番号を通知しても、ページなしで付箋を保存する', async () => {
    routeGet({ ...mockMaterial, content_url: 'https://example.com/lecture.ipynb' }, [])
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ ...savedNote, page: null, body: 'セルの気づき' }))
    renderMaterialPage()
    const user = await openNotesTab()
    fireEvent.click(await screen.findByText('observe-page-3'))

    await typeInto(user, await createNote(user), 'セルの気づき')
    await user.tab()

    await expectCreatedWithoutPage(fetchSpy, 'notebook')
  })

  it('パネルを閉じると、入力が止まるのを待たずに、未送信の変更をすぐに送る', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 204 }))
    renderMaterialPage()
    const user = await openNotesTab()
    await typeInto(
      user,
      await screen.findByRole<HTMLTextAreaElement>('textbox', { name: '付箋' }),
      'に追記'
    )
    expect(fetchSpy).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'パネルを閉じる' }))

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
    const request = fetchSpy.mock.calls[0][0] as Request
    expect(request.method).toBe('PATCH')
    expect(await request.json()).toEqual({ body: '3 ページの気づきに追記' })
  })

  it('保存できていればそのまま前の画面へ戻る', async () => {
    renderWithHistory()
    await screen.findByTestId('pdf-viewer')

    fireEvent.click(screen.getByRole('button', { name: '閉じる' }))

    expect(await screen.findByText('コースのページ')).toBeInTheDocument()
  })

  it('教材を閉じるときは保存中であることを表示し、連打と Esc を受け付けない', async () => {
    const save = Promise.withResolvers<Response>()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockReturnValue(save.promise)
    renderWithHistory()
    const user = await openNotesTab()
    const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: '付箋' })
    await typeInto(user, field, 'に追記')

    const closeButton = screen.getByRole('button', { name: '閉じる' })
    fireEvent.click(closeButton)
    expect(closeButton).toBeDisabled()
    expect(screen.getAllByRole('status')).toContain(screen.getByText('メモを保存しています…'))
    fireEvent.click(closeButton)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByText('コースのページ')).not.toBeInTheDocument()
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))

    save.resolve(new Response(null, { status: 204 }))
    expect(await screen.findByText('コースのページ')).toBeInTheDocument()
  })

  it('保存できていない変更があると、戻る前に確認を表示し、「とどまる」なら戻らない', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ detail: 'invalid' }, 422))
    renderWithHistory()
    const user = await openNotesTab()
    await typeInto(
      user,
      await screen.findByRole<HTMLTextAreaElement>('textbox', { name: '付箋' }),
      'に追記'
    )

    await user.click(screen.getByRole('button', { name: '閉じる' }))
    const dialog = await screen.findByRole('dialog', { name: '保存できていない付箋があります' })
    await user.click(within(dialog).getByRole('button', { name: 'とどまる' }))

    expect(screen.queryByText('コースのページ')).toBeNull()
    expect(screen.queryByText('メモを保存しています…')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '閉じる' })).toBeEnabled()
    expect(screen.getByRole('textbox', { name: '付箋' })).toHaveValue('3 ページの気づきに追記')

    await user.click(screen.getByRole('button', { name: '閉じる' }))
    await user.click(
      within(
        await screen.findByRole('dialog', { name: '保存できていない付箋があります' })
      ).getByRole('button', { name: '移動する' })
    )

    expect(await screen.findByText('コースのページ')).toBeInTheDocument()
  })

  it('表示言語を切り替えて教材を読み直しても、書きかけの付箋は残る', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ ...savedNote, body: '書きかけ' })
    )
    const { queryClient } = renderMaterialPage()
    const user = await openNotesTab()
    await typeInto(user, await createNote(user), '書きかけ')

    try {
      await act(async () => {
        useLocaleStore.setState({ locale: 'en' })
        invalidateLocalizedReads(queryClient)
      })

      const fields = await screen.findAllByRole<HTMLTextAreaElement>('textbox', { name: 'Note' })
      expect(fields.map((field) => field.value)).toContain('書きかけ')
    } finally {
      useLocaleStore.setState({ locale: 'ja' })
    }
  })
})
