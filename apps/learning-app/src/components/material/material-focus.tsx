import type { components } from '@quri/contracts/types'
import { Eye, EyeOff, MessageCircleQuestion, PenLine, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslation } from '@/i18n/messages'
import { cn } from '@/lib/utils'

/** PDF の選択範囲から、送る前に質問を補えるよう入力欄へ移す。 */
export function PassageAskButton({ text, onAsk }: { text: string; onAsk: () => void }) {
  const t = useTranslation()
  if (Array.from(text).length > 2000)
    return (
      <span
        role="status"
        className="block w-max max-w-64 rounded-lg border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md"
      >
        {t('material_passage_long')}
      </span>
    )
  return (
    <div className="w-max rounded-full shadow-md">
      <Button variant="accent" size="sm" className="tap-target-y" onClick={onAsk}>
        <MessageCircleQuestion />
        {t('material_passage_ask')}
      </Button>
    </div>
  )
}

export function CircleButton({ drawing, onToggle }: { drawing: boolean; onToggle: () => void }) {
  const t = useTranslation()
  return (
    <span className="inline-flex rounded-full border border-border glass">
      <Button
        type="button"
        variant={drawing ? 'accent' : 'ghost'}
        size="sm"
        className="tap-target-y max-sm:tap-target"
        aria-pressed={drawing}
        aria-label={t('material_region_ask')}
        onClick={onToggle}
      >
        <PenLine />
        <span className="hidden sm:inline">{t('material_region_ask')}</span>
      </Button>
    </span>
  )
}

export function PageInViewChip({
  page,
  sharing,
  onToggle,
  onChoose,
}: {
  page: number
  sharing: boolean
  onToggle: () => void
  onChoose: () => void
}) {
  const t = useTranslation()
  return (
    <div
      className={cn(
        'mb-2 flex w-fit max-w-full flex-wrap items-center text-sm text-secondary-foreground',
        sharing ? 'rounded-2xl border border-dashed' : 'gap-1'
      )}
    >
      {sharing ? (
        <span className="flex items-center gap-1.5 py-1 ps-2 pe-1">
          <Eye className="size-4 shrink-0" />
          <bdi className="tabular-nums">
            {t('material_page_in_view', { page: t('material_note_page', { page }) })}
          </bdi>
        </span>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="max-w-full whitespace-normal tap-target-y"
          onClick={onToggle}
        >
          <EyeOff />
          {t('material_page_share')}
        </Button>
      )}
      <span className="flex max-w-full items-center">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="shrink whitespace-normal tap-target-y"
          onClick={onChoose}
        >
          {t('material_page_choose')}
        </Button>
        {sharing && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="tap-target"
            aria-label={t('material_page_stop_sharing')}
            onClick={onToggle}
          >
            <X />
          </Button>
        )}
      </span>
    </div>
  )
}

export function FocusChip({
  focus,
  picture,
  onRemove,
}: {
  focus: components['schemas']['MessageFocus']
  picture?: string
  onRemove: () => void
}) {
  const t = useTranslation()
  return (
    <div className="mb-2 flex w-fit max-w-full items-center gap-2 rounded-xl border bg-secondary ps-3 text-sm">
      <bdi className="shrink-0 font-medium text-primary">
        {t('material_note_page', { page: focus.page_number })}
      </bdi>
      {focus.type === 'material_passage' ? (
        <bdi className="truncate" title={focus.text}>
          {focus.text}
        </bdi>
      ) : (
        <>
          {picture && (
            <img
              src={picture}
              className="my-1 h-12 max-w-28 rounded object-contain"
              alt={focus.type === 'material_page' ? '' : t('material_region')}
            />
          )}
          {focus.type === 'material_page' && <span>{t('material_page_whole')}</span>}
        </>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="tap-target"
        aria-label={t(`${focus.type}_remove`)}
        onClick={onRemove}
      >
        <X />
      </Button>
    </div>
  )
}

export function SelectionActions({
  region,
  back,
}: {
  region?: { onAsk: () => void; onRemove: () => void }
  back?: { page: number; onReturn: () => void }
}) {
  const t = useTranslation()
  if (!region && !back) return null
  return (
    <div className="absolute inset-x-0 bottom-4 z-10 mx-auto flex w-fit max-w-full flex-wrap items-center justify-center gap-2 px-2">
      {region && (
        <div className="flex max-w-full items-center gap-1 rounded-full border bg-popover p-1 text-popover-foreground shadow-md">
          <Button
            variant="accent"
            className="shrink whitespace-normal tap-target-y"
            onClick={region.onAsk}
          >
            <MessageCircleQuestion />
            {t('material_region_ask_selected')}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            className="tap-target"
            aria-label={t('material_region_remove')}
            onClick={region.onRemove}
          >
            <X />
          </Button>
        </div>
      )}
      {back && (
        <Button className="tap-target-y" onClick={back.onReturn}>
          {t('material_passage_return', { page: t('material_note_page', { page: back.page }) })}
        </Button>
      )}
    </div>
  )
}
