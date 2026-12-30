import { useLayoutEffect, useRef } from 'react'

/** 教材の横の会話の上の余白（pt-6）と同じにして、最初の質問を動かさない */
const MARGIN = 24
const MOVED_BY_READER = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const

/** 会話の途中を読んだまま送っても、最初の質問と同じように、送った質問を上にして返事を読めるようにする。 */
export function useShowSentQuestion(questionCount: number, answering: boolean) {
  const listRef = useRef<HTMLDivElement>(null)
  // 送ってから、返事が終わるか学習者が自分で動かすまで true。それ以外で会話が変わっても動かさない
  const showing = useRef(false)

  useLayoutEffect(() => {
    const container = listRef.current
    const content = container?.firstElementChild
    if (!showing.current || !container || !content) return
    const show = () => {
      const question = [...container.querySelectorAll('[data-slot="chat-question"]')].at(-1)
      if (!question) return
      container.scrollTop +=
        question.getBoundingClientRect().top - container.getBoundingClientRect().top - MARGIN
    }
    show()
    showing.current = answering
    if (!answering) return
    // 返事が短い間は上まで送れないので、伸びるのに合わせて送る
    const observer = new ResizeObserver(show)
    observer.observe(content)
    const stop = () => {
      showing.current = false
      observer.disconnect()
    }
    MOVED_BY_READER.forEach((type) => container.addEventListener(type, stop, { passive: true }))
    return () => {
      observer.disconnect()
      MOVED_BY_READER.forEach((type) => container.removeEventListener(type, stop))
    }
  }, [questionCount, answering])

  return {
    listRef,
    showSentQuestion: () => {
      showing.current = true
    },
  }
}
