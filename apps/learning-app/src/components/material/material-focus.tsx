import type { components } from '@quri/contracts/types'
import { MessageCircleQuestion, PenLine, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslation } from '@/i18n/messages'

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
        <img
          src={picture}
          className="my-1 h-12 max-w-28 rounded object-contain"
          alt={t('material_region')}
        />
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="tap-target"
        aria-label={t(
          focus.type === 'material_passage' ? 'material_passage_remove' : 'material_region_remove'
        )}
        onClick={onRemove}
      >
        <X />
      </Button>
    </div>
  )
}
