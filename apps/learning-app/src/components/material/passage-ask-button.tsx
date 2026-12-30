import { MessageCircleQuestion, X } from 'lucide-react'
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

export function PassageChip({
  text,
  page,
  onRemove,
}: {
  text: string
  page: number
  onRemove: () => void
}) {
  const t = useTranslation()
  return (
    <div className="mb-2 flex w-fit max-w-full items-center gap-2 rounded-xl border bg-secondary ps-3 text-sm">
      <bdi className="shrink-0 font-medium text-primary">{t('material_note_page', { page })}</bdi>
      <bdi className="truncate" title={text}>
        {text}
      </bdi>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="tap-target"
        aria-label={t('material_passage_remove')}
        onClick={onRemove}
      >
        <X />
      </Button>
    </div>
  )
}
