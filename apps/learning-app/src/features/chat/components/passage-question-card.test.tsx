import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PassageQuestionState } from '../passageQuestion'
import { PassageQuestionCard } from './passage-question-card'

const open: PassageQuestionState = { kind: 'open', text: '何が残る？' }
const scrollIntoView = vi.fn()
let report: (isIntersecting: boolean) => void

beforeEach(() => {
  Element.prototype.scrollIntoView = scrollIntoView
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        report = (isIntersecting) => callback([{ isIntersecting }])
      }
      observe() {}
      disconnect() {}
    }
  )
})
afterEach(() => {
  scrollIntoView.mockReset()
  vi.unstubAllGlobals()
})

it.each([
  ['見えていたら、届いた問いの全体を見せる', true, 1],
  ['見えていなければ、読んでいる所を動かさない', false, 0],
])('「考えています」の行が%s', (_, seen, times) => {
  const { rerender } = render(<PassageQuestionCard state={{ kind: 'writing' }} />)
  act(() => report(seen))
  rerender(<PassageQuestionCard state={open} />)
  expect(scrollIntoView).toHaveBeenCalledTimes(times)
})

it('履歴の問いでは動かさず、「もう一度見る」で開いたときは全体を見せる', () => {
  const props = { onChoose: vi.fn() }
  const { rerender } = render(<PassageQuestionCard {...props} state={open} />)
  rerender(<PassageQuestionCard {...props} state={{ ...open, kind: 'skipped' }} />)
  expect(scrollIntoView).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'もう一度見る' }))
  rerender(<PassageQuestionCard {...props} state={open} />)
  expect(scrollIntoView).toHaveBeenCalledOnce()
})

it('問いの中の数式を、説明と同じように描く', () => {
  const { container } = render(
    <PassageQuestionCard
      state={{ kind: 'open', text: '$\\sqrt{d_k}$ で割ると、どうなりますか？' }}
    />
  )
  expect(container.querySelector('.katex')).not.toBeNull()
  expect(container).toHaveTextContent('で割ると、どうなりますか？')
})
