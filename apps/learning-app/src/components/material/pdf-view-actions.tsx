import { ZoomIn, ZoomOut } from 'lucide-react'
import { PageCount } from '@/components/material/page-count'
import { useTranslation } from '@/i18n/messages'

/** 教材の上の列に出す、PDF のページ番号と倍率の操作 */
export function PdfViewActions({
  currentPage,
  totalPages,
  zoom,
  onZoomChange,
}: Readonly<{
  currentPage: number
  totalPages: number
  zoom: number
  onZoomChange: (change: (zoom: number) => number) => void
}>) {
  const t = useTranslation()
  // 狭い画面で上の列に収まらないと、隣のボタンが「閉じる」に重なる。操作を残して、字から隠す（読み上げには残す）
  return (
    <>
      <PageCount
        currentPage={currentPage}
        totalPages={totalPages}
        className="whitespace-nowrap max-[22rem]:sr-only"
      />
      <div className="mx-1 h-4 w-px bg-secondary-foreground/30 max-[22rem]:hidden" />
      <button // ast-grep-ignore: tsx-raw-control -- 上の列に並ぶほかの操作と、見た目をそろえる
        onClick={() => onZoomChange((z) => Math.max(0.25, z - 0.25))}
        disabled={zoom <= 0.25}
        className="p-2 text-secondary-foreground transition-colors hover:text-foreground disabled:opacity-30 tap-target"
        aria-label={t('material_zoom_out')}
      >
        <ZoomOut className="size-4" />
      </button>
      <span className="text-xs tabular-nums text-secondary-foreground max-[24rem]:sr-only">
        {Math.round(zoom * 100)}%
      </span>
      <button // ast-grep-ignore: tsx-raw-control -- 上の列に並ぶほかの操作と、見た目をそろえる
        onClick={() => onZoomChange((z) => Math.min(4, z + 0.25))}
        disabled={zoom >= 4}
        className="p-2 text-secondary-foreground transition-colors hover:text-foreground disabled:opacity-30 tap-target"
        aria-label={t('material_zoom_in')}
      >
        <ZoomIn className="size-4" />
      </button>
    </>
  )
}
