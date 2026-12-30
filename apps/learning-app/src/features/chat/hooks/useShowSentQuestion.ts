import { useLayoutEffect, useRef, useState } from 'react'

const MARGIN = 16
const MOVED_BY_READER = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const

/** 会話の途中を読んだまま送っても、最初の質問と同じように、送った質問を上にして返事を読めるようにする。 */
export function useShowSentQuestion(questionCount: number) {
  const listRef = useRef<HTMLDivElement>(null)
  const [countBefore, setCountBefore] = useState<number>()
  const sent = countBefore !== undefined && questionCount > countBefore

  useLayoutEffect(() => {
    const container = listRef.current
    const content = container?.firstElementChild
    if (!sent || !container || !content) return
    const show = () => {
      const question = [...container.querySelectorAll('[data-slot="chat-question"]')].at(-1)
      if (!question) return
      container.scrollTop +=
        question.getBoundingClientRect().top - container.getBoundingClientRect().top - MARGIN
    }
    show()
    // 返事が短い間は上まで送れないので、伸びるのに合わせて送る。学習者が自分で動かしたらやめる
    const observer = new ResizeObserver(show)
    observer.observe(content)
    const stop = () => observer.disconnect()
    MOVED_BY_READER.forEach((type) => container.addEventListener(type, stop, { passive: true }))
    return () => {
      stop()
      MOVED_BY_READER.forEach((type) => container.removeEventListener(type, stop))
    }
  }, [sent])

  return { listRef, showSentQuestion: () => setCountBefore(questionCount) }
}
