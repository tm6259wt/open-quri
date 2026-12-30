import { act, render, screen, fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChatConversation } from '../components/ChatConversation'
import type { ChatMessageItem } from '../types'

const history: ChatMessageItem[] = [
  { id: 'q1', role: 'user', content: '一つ目の質問' },
  { id: 'a1', role: 'assistant', content: '長い返事' },
]
const next: ChatMessageItem = { id: 'q2', role: 'user', content: '二つ目の質問' }

let grow: () => void
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        grow = callback
      }
      observe() {}
      disconnect() {
        grow = () => {}
      }
    }
  )
})
afterEach(() => vi.unstubAllGlobals())

function conversation(messages: ChatMessageItem[]) {
  return (
    <ChatConversation
      messages={messages}
      inputValue="送る文"
      onInputChange={() => {}}
      onSubmit={() => {}}
    />
  )
}

/** jsdom は配置を計算しない。質問の位置を、会話の先頭からの距離で決める */
function place(id: string, top: number) {
  const list = document.querySelector<HTMLElement>('[data-slot="chat-screen-messages"]')!
  const question = screen.getByText(id).closest<HTMLElement>('[data-slot="chat-question"]')!
  question.getBoundingClientRect = () => new DOMRect(0, top - list.scrollTop, 300, 40)
  return list
}

it('会話の上を読んだまま送っても、送った質問が画面の上に来て、返事が伸びても上に留まる', () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 900))
  const { rerender } = render(conversation(history))
  fireEvent.click(screen.getByRole('button', { name: '送信' }))
  rerender(conversation([...history, next]))
  const list = place('二つ目の質問', 900)
  list.getBoundingClientRect = () => new DOMRect(0, 0, 300, 600)
  act(() => grow())
  expect(list.scrollTop).toBe(900 - 16)

  list.scrollTop = 300
  fireEvent.wheel(list)
  act(() => grow())
  expect(list.scrollTop).toBe(300)
})

it('会話を開いただけのときや、返事だけが届いたときは画面を動かさない', () => {
  const { rerender } = render(conversation(history))
  const list = document.querySelector<HTMLElement>('[data-slot="chat-screen-messages"]')!
  list.scrollTop = 120
  rerender(conversation([...history, next, { id: 'a2', role: 'assistant', content: '返事' }]))
  expect(list.scrollTop).toBe(120)
})
