import type { components } from '@quri/contracts/types'
import type { MaterialFullViewerProps } from '@quri/material-viewer'
import { Children, Fragment, isValidElement, type ReactNode, useRef, useState } from 'react'
import { Download, ExternalLink, FolderOpen, ZoomIn, ZoomOut } from 'lucide-react'
import { ErrorBoundary } from 'react-error-boundary'
import { PageCount } from '@/components/material/page-count'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { AnnotationViewer, NewNotePageRef } from '@/features/annotations'
import {
  buildColabUrl,
  detectMaterialType,
  MaterialFullViewer,
  MY_DRIVE_URL,
  useColabOpenedStore,
  useMaterialLastPageStore,
  type PdfViewerHandle,
} from '@/features/course'
import { useTranslation } from '@/i18n/messages'
import { trackEvent } from '@/lib/analytics'
import { materialDownloadFileName, type SelectedMaterialDocument } from '@/lib/material-document'
import { useThemeStore } from '@/stores/themeStore'

/** ヘッダーのアイコンリンク（新規タブ、tooltip つき）。導線が複数並ぶときに使う。 */
function HeaderIconLink({
  href,
  label,
  icon,
}: Readonly<{ href: string; label: string; icon: ReactNode }>) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={label}
          className="p-2 text-secondary-foreground transition-colors hover:text-foreground tap-target"
        >
          {icon}
        </a>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/** ヘッダのピル内に、区切り線を挟みながらアクション群を並べる（中身の無いグループは詰める） */
function joinHeaderActions(...groups: ReactNode[]) {
  const present = Children.toArray(groups).filter(isValidElement)
  if (present.length === 0) return undefined
  return (
    <>
      {present.map((group, index) => (
        <Fragment key={group.key}>
          {index > 0 && <div className="mx-1 h-4 w-px bg-secondary-foreground/30" />}
          {group}
        </Fragment>
      ))}
    </>
  )
}

export type MaterialViewerContent = {
  /** 選択後の操作と、質問の対象の印を PDF に渡す。 */
  content: (
    selection: Pick<
      MaterialFullViewerProps,
      'mark' | 'renderPassageAction' | 'drawing' | 'onPickObject'
    >
  ) => ReactNode
  /** 選んだ所を質問できる PDF のページ数。対象外なら null。 */
  focusPages: number | null
  headerActions: ReactNode
  headerStandaloneActions: ReactNode
  annotationViewer: AnnotationViewer | null
  getCurrentPage: () => NewNotePageRef | null
  /** 手で元のページに戻ったときも戻る操作を隠すための表示位置。 */
  currentPage: number | null
  /** 全ページが収まる場合はスクロール通知が来ないので、選択したページを明示する。 */
  onFocusPageChange: (page: number) => void
  pagePicture: PdfViewerHandle['pagePicture']
  goToPage: PdfViewerHandle['goToPage']
}

type MaterialViewerProps = {
  material: components['schemas']['MaterialDetail']
  selected: SelectedMaterialDocument
  materialId: string
  resolvedCourseSlug: string
  children: (viewer: MaterialViewerContent) => ReactNode
}

function MaterialViewerSlot({
  children,
  viewer,
}: Pick<MaterialViewerProps, 'children'> & { viewer: MaterialViewerContent }) {
  return children(viewer)
}

/** 付箋を使えないビューアでは null を返す。Notebook ではページを記録しない。PDF では、表示中のドキュメントを記録できるときだけ付箋を使える */
function annotationViewerOf(
  material: MaterialViewerProps['material'],
  documentId: SelectedMaterialDocument['id'],
  pageCount: number | null
): AnnotationViewer | null {
  if (material.document_type !== 'file' || !material.content_url) return null
  const materialType = detectMaterialType(material.content_url)
  if (materialType === 'notebook') return { kind: 'notebook' }
  if (materialType === 'pdf' && documentId) return { kind: 'pdf', documentId, pageCount }
  return null
}

export function MaterialViewer({
  material,
  selected,
  materialId,
  resolvedCourseSlug,
  children,
}: Readonly<MaterialViewerProps>) {
  const t = useTranslation()
  const theme = useThemeStore((s) => s.theme)
  const colabOpened = useColabOpenedStore((s) => s.openedMaterialIds[materialId] === true)
  const markColabOpened = useColabOpenedStore((s) => s.markColabOpened)
  const setLastPage = useMaterialLastPageStore((s) => s.setLastPage)
  const viewerRef = useRef<PdfViewerHandle>(null)
  const [currentPage, setCurrentPage] = useState<number | null>(null)
  const [totalPages, setTotalPages] = useState<number | null>(null)
  const [zoom, setZoom] = useState(1.0)
  // 言語設定で別のドキュメントに変わると、ページ構成も変わる。
  const viewerKey = selected.id ?? materialId
  const [viewedKey, setViewedKey] = useState(viewerKey)
  const initialPage = useMaterialLastPageStore((s) => s.lastPageByMaterialId[viewerKey])

  // 教材・ドキュメントごとの状態。effect でリセットすると前のドキュメントのページ表示・zoom が 1 フレーム残る。
  if (viewerKey !== viewedKey) {
    setViewedKey(viewerKey)
    setCurrentPage(null)
    setTotalPages(null)
    setZoom(1.0)
  }

  const contentUrl = material.content_url ?? null
  const annotationViewer = annotationViewerOf(material, selected.id, totalPages)

  const handlePageChange = (page: number) => {
    setCurrentPage(page)
    setLastPage(viewerKey, page)
  }

  // カードからの DL だけではダウンロード率の分母に使えないため、ここからも同じイベントを送る
  const handleDownloadClick = () => {
    trackEvent('material_download', {
      screen_name: 'material_detail',
      material_id: material.id,
      material_title: selected.title,
      ...(resolvedCourseSlug ? { course_slug: resolvedCourseSlug } : {}),
      ...(material.lecture_slug ? { lecture_slug: material.lecture_slug } : {}),
    })
  }

  const downloadAction =
    material.downloadable && contentUrl ? (
      <a
        href={contentUrl}
        // 保存名は表示中のドキュメントのタイトル由来。content_url は同じドキュメントのファイルを指す
        download={materialDownloadFileName(selected.title, material.file_type ?? null) || true}
        onClick={handleDownloadClick}
        className="p-2 text-secondary-foreground transition-colors hover:text-foreground tap-target"
        aria-label={t('material_download_aria')}
      >
        <Download className="size-4" />
      </a>
    ) : null

  // google_drive_file_id は BE がノートブックにだけ設定するため、有無だけで判定する
  const colabUrl = material.google_drive_file_id
    ? buildColabUrl(material.google_drive_file_id)
    : null

  // 導線が「Colab で開く」1つだけの間はラベル付きの独立ボタン。クリックで遷移を記録する。
  const colabStandaloneAction =
    colabUrl && !colabOpened ? (
      <Button variant="outline" size="sm" asChild>
        <a
          href={colabUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => markColabOpened(materialId)}
        >
          <ExternalLink className="size-4" />
          {t('material_open_in_colab')}
        </a>
      </Button>
    ) : undefined

  // Colab 遷移後は「マイドライブを開く」が加わるので、ヘッダーにアイコン2つ（tooltip）で並べる。
  const colabHeaderLinks =
    colabUrl && colabOpened ? (
      <>
        <HeaderIconLink
          href={colabUrl}
          label={t('material_open_in_colab')}
          icon={<ExternalLink className="size-4" />}
        />
        <HeaderIconLink
          href={MY_DRIVE_URL}
          label={t('material_open_google_drive')}
          icon={<FolderOpen className="size-4" />}
        />
      </>
    ) : null

  // ページ表示（read-only）と zoom は総ページ数を通知する PDF のみ。zoom は 0.25〜4.0 の 0.25 刻み。
  const viewerActions =
    totalPages != null ? (
      <>
        <PageCount
          currentPage={currentPage ?? 1}
          totalPages={totalPages}
          className="whitespace-nowrap"
        />
        <div className="mx-1 h-4 w-px bg-secondary-foreground/30" />
        <button
          onClick={() => setZoom((z) => Math.max(0.25, z - 0.25))}
          disabled={zoom <= 0.25}
          className="p-2 text-secondary-foreground transition-colors hover:text-foreground disabled:opacity-30 tap-target"
          aria-label={t('material_zoom_out')}
        >
          <ZoomOut className="size-4" />
        </button>
        <span className="text-xs tabular-nums text-secondary-foreground">
          {Math.round(zoom * 100)}%
        </span>
        <button
          onClick={() => setZoom((z) => Math.min(4, z + 0.25))}
          disabled={zoom >= 4}
          className="p-2 text-secondary-foreground transition-colors hover:text-foreground disabled:opacity-30 tap-target"
          aria-label={t('material_zoom_in')}
        >
          <ZoomIn className="size-4" />
        </button>
      </>
    ) : null

  const unavailable = (
    <div className="flex h-full items-center justify-center">
      <p className="text-sm text-muted-foreground">{t('material_unavailable_content')}</p>
    </div>
  )

  const content: MaterialViewerContent['content'] = (selection) =>
    contentUrl ? (
      <ErrorBoundary resetKeys={[viewerKey]} fallback={unavailable}>
        <MaterialFullViewer
          {...selection}
          // key を外すと教材・ドキュメントの切替時に initialPage が読み直されない。
          key={viewerKey}
          url={contentUrl}
          revisedAt={selected.revisedAt}
          onPageChange={handlePageChange}
          onLoadSuccess={setTotalPages}
          theme={theme}
          zoom={zoom}
          initialPage={initialPage}
          ref={viewerRef}
        />
      </ErrorBoundary>
    ) : (
      unavailable
    )

  return (
    <MaterialViewerSlot
      viewer={{
        content,
        focusPages:
          material.passage_help_enabled === true &&
          contentUrl &&
          detectMaterialType(contentUrl) === 'pdf'
            ? (totalPages ?? 0)
            : null,
        headerActions: joinHeaderActions(viewerActions, downloadAction, colabHeaderLinks),
        headerStandaloneActions: colabStandaloneAction,
        annotationViewer,
        getCurrentPage: () =>
          annotationViewer?.kind === 'pdf' && currentPage != null
            ? { documentId: annotationViewer.documentId, pageNumber: currentPage }
            : null,
        currentPage,
        onFocusPageChange: setCurrentPage,
        pagePicture: (page, done) => viewerRef.current?.pagePicture(page, done),
        goToPage: (pageNumber, selection) =>
          viewerRef.current?.goToPage(pageNumber, selection) ?? false,
      }}
    >
      {children}
    </MaterialViewerSlot>
  )
}
