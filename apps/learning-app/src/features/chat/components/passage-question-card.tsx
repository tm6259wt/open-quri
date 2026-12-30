import { useEffect, useLayoutEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { ChatMarkdown } from '@/components/ui/chat-markdown'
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
  const box = useRef<HTMLDivElement>(null)
  // 会話の末尾で待っていた人には、届いた枠が入力欄の後ろに隠れる。ほかの所を読んでいる人の画面は動かさない
  const reveal = useRef(false)

  useEffect(() => {
    if (state.kind !== 'writing' || !box.current) return
    if (typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => {
      reveal.current = entry.isIntersecting
    })
    observer.observe(box.current)
    return () => observer.disconnect()
  }, [state.kind])

  useLayoutEffect(() => {
    if (state.kind !== 'open' || !reveal.current) return
    reveal.current = false
    box.current?.scrollIntoView({ block: 'nearest' })
  }, [state.kind])

  if (state.kind === 'none') return null
  if (state.kind === 'writing')
    return (
      <div ref={box} role="status" className="mt-3 text-sm text-muted-foreground">
        {t('material_example_writing')}
      </div>
    )
  const skipped = state.kind === 'skipped'
  return (
    <div
      ref={box}
      className={
        skipped
          ? 'mt-3 flex items-center justify-between gap-1 text-sm text-muted-foreground'
          : 'mt-3 flex scroll-mb-14 flex-col gap-2 rounded-xl border bg-muted/30 p-3 text-sm'
      }
    >
      {skipped ? (
        <span>{t('material_example_skipped')}</span>
      ) : (
        <div>
          <div className="mb-1 font-medium">{t('material_example_title')}</div>
          <div className="chat-markdown text-sm wrap-anywhere [&_p:last-child]:mb-0">
            <ChatMarkdown dataImagesOnly>{state.text}</ChatMarkdown>
          </div>
        </div>
      )}
      {onChoose && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-end"
          onClick={() => {
            reveal.current = skipped
            onChoose(skipped ? 'open' : 'skipped')
          }}
        >
          {skipped ? t('material_example_reopen') : t('material_example_skip')}
        </Button>
      )}
    </div>
  )
}
