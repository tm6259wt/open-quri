import { Button } from '@/components/ui/button'
import { useTranslation } from '@/i18n/messages'
import type { PassageQuestionState, QuestionChoice } from '../passageQuestion'

export function PassageQuestionCard({
  state,
  onChoose,
}: Readonly<{
  state: PassageQuestionState
  onChoose?: (choice: QuestionChoice) => void
}>) {
  const t = useTranslation()
  if (state.kind === 'none') return null
  if (state.kind === 'writing')
    return (
      <div role="status" className="mt-3 text-sm text-muted-foreground">
        {t('material_example_writing')}
      </div>
    )
  const skipped = state.kind === 'skipped'
  return (
    <div
      className={
        skipped
          ? 'mt-3 flex items-center justify-between gap-1 text-sm text-muted-foreground'
          : 'mt-3 flex flex-col gap-2 rounded-xl border bg-muted/30 p-3 text-sm'
      }
    >
      {skipped ? (
        <span>{t('material_example_skipped')}</span>
      ) : (
        <div>
          <div className="mb-1 font-medium">{t('material_example_title')}</div>
          <div dir="auto" className="whitespace-pre-wrap wrap-anywhere">
            {state.text}
          </div>
        </div>
      )}
      {onChoose && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-end"
          onClick={() => onChoose(skipped ? 'open' : 'skipped')}
        >
          {skipped ? t('material_example_reopen') : t('material_example_skip')}
        </Button>
      )}
    </div>
  )
}
