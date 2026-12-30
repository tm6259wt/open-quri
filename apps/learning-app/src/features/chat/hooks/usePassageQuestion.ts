import { useEffect, useRef, useState } from 'react'
import { trackEvent } from '@/lib/analytics'
import { useClient } from '@/lib/api-context'
import { useChatStore } from '../stores/chatStore'
import type { QuestionChoice, QuestionControls } from '../passageQuestion'

export function usePassageQuestion(materialId: string, courseSlug: string) {
  const context = { material_id: materialId, course_slug: courseSlug }
  const client = useClient()
  const active = useRef<AbortController | null>(null)
  const [writing, setWriting] = useState<string>()
  const [choices, setChoices] = useState(new Map<string, QuestionChoice>())

  function cancel() {
    active.current?.abort()
    active.current = null
    setWriting(undefined)
  }
  useEffect(() => cancel, [materialId])

  function beginSend(enabled: boolean) {
    cancel()
    if (!enabled) return
    // 説明の配信中に画面を離れた場合も、終了通知から新しい依頼を始めない。
    const controller = new AbortController()
    active.current = controller
    return async (threadId: string, id: string) => {
      if (controller.signal.aborted) return
      setWriting(id)
      const timeout = setTimeout(() => {
        if (active.current === controller) cancel()
      }, 180_000)
      try {
        const { data } = await client.POST('/v1/messages/{message_id}/passage-question', {
          params: { path: { message_id: id } },
          signal: controller.signal,
        })
        if (controller.signal.aborted || !data?.text) return
        useChatStore.getState().setPassageQuestion(threadId, id, data.text)
        // 履歴から開いた問いは後ろにやりとりがあればたたむが、いま届いた問いは、答えを送っても開いておく
        choose(id, 'open')
        trackEvent('passage_question_shown', context)
      } catch {
        // 問いがなくても説明を読み続けられるため、通信失敗や中断は表示しない。
      } finally {
        clearTimeout(timeout)
        if (active.current === controller) cancel()
      }
    }
  }

  function choose(id: string, choice: QuestionChoice) {
    setChoices((prev) => new Map(prev).set(id, choice))
  }
  const controls: QuestionControls = {
    writing,
    choices,
    choose: (id, choice) => {
      if (choice === 'skipped') trackEvent('passage_question_skipped', context)
      choose(id, choice)
    },
  }

  function changeChat() {
    cancel()
    setChoices(new Map())
  }
  return { controls, beginSend, cancel, changeChat }
}
