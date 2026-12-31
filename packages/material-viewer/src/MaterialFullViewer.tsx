import { Suspense } from 'react'
import type { Ref } from 'react'
import type { PageSelectionProps } from './PageOverlay'
import { PdfViewer } from './PdfViewer'
import type { PdfViewerHandle } from './PdfViewer'
import { NotebookViewer } from './NotebookViewer'
import { NotebookSkeleton } from './NotebookSkeleton'
import { PdfSkeleton } from './PdfSkeleton'
import { detectMaterialType } from './detectMaterialType'

export type MaterialFullViewerProps = PageSelectionProps & {
  url: string
  /** キャッシュ無効化用の改訂日時（ファイル差し替え時にキャッシュを破棄する） */
  revisedAt?: string
  /** Notebook のシンタックスハイライトテーマ（省略時は 'light'） */
  theme?: 'light' | 'dark'

  /** 現在位置を通知する。PDF はページ番号、notebook はセル番号（どちらも 1-based） */
  onPageChange: (page: number) => void
  /** PDF ロード完了時にページ総数を通知する（notebook は呼ばない） */
  onLoadSuccess?: (totalPages: number) => void

  /** PDF の表示倍率（0.25〜4.0、デフォルト 1.0 = 全幅1枚表示） */
  zoom?: number
  /** 描画後にスクロールする復元先（onPageChange と同じ単位）。2 未満・非整数は復元しない */
  initialPage?: number
  /** PDF のときだけページ移動を受け付ける（notebook では ref を設定しない） */
  ref?: Ref<PdfViewerHandle>
}

/** 高さは親レイアウトが与え、ビューアは内部の `h-full` で追従する */
export function MaterialFullViewer({
  url,
  revisedAt,
  theme = 'light',
  onPageChange,
  onLoadSuccess,
  zoom,
  initialPage,
  ref,
  renderPassageAction,
  mark,
  drawing,
  onPickObject,
}: MaterialFullViewerProps) {
  const materialType = detectMaterialType(url)

  if (materialType === 'notebook') {
    return (
      <Suspense fallback={<NotebookSkeleton />}>
        <NotebookViewer
          url={url}
          revisedAt={revisedAt}
          theme={theme}
          onCellChange={onPageChange}
          initialCell={initialPage}
        />
      </Suspense>
    )
  }

  if (materialType === 'pdf') {
    return (
      <Suspense fallback={<PdfSkeleton />}>
        <PdfViewer
          url={url}
          mode="full"
          renderPassageAction={renderPassageAction}
          mark={mark}
          drawing={drawing}
          onPickObject={onPickObject}
          revisedAt={revisedAt}
          onPageChange={onPageChange}
          onLoadSuccess={onLoadSuccess}
          zoom={zoom}
          initialPage={initialPage}
          ref={ref}
        />
      </Suspense>
    )
  }

  return (
    <div className="flex h-full items-center justify-center">
      <p className="text-sm text-muted-foreground">利用できないコンテンツです</p>
    </div>
  )
}
