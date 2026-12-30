import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChatConversation } from '../components/ChatConversation'
import type { ChatMessageItem } from '../types'

const question = (n: number): ChatMessageItem => ({
  id: `q${n}`,
  role: 'user',
  content: `質問${n}`,
})
const answer = (n: number): ChatMessageItem => ({
  id: `a${n}`,
  role: 'assistant',
  content: `返事${n}`,
})
const HEIGHT = 900

let observers: (() => void)[]
/** 返事が伸びたり、問いが届いたりして、会話の中身の高さが変わる */
const grow = () => act(() => observers.forEach((notify) => notify()))

beforeEach(() => {
  observers = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private notify: () => void) {}
      observe() {
        observers.push(this.notify)
      }
      disconnect() {
        observers = observers.filter((notify) => notify !== this.notify)
      }
    }
  )
  // jsdom は配置を計算しない。n 番目の質問が、会話の先頭から n × 900 px の所にあることにする
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    const n = /質問(\d)/.exec(this.textContent ?? '')?.[1]
    const isQuestion = this.dataset.slot === 'chat-question'
    return new DOMRect(0, isQuestion ? Number(n) * HEIGHT - list().scrollTop : 0, 300, 40)
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const list = () => document.querySelector<HTMLElement>('[data-slot="chat-screen-messages"]')!
/** 質問の上に、教材の横の会話の上の余白（pt-6）と同じ 24 px を残す */
const topOf = (n: number) => n * HEIGHT - 24

function open(messages: ChatMessageItem[]) {
  const conversation = (messages: ChatMessageItem[], isLoading = false) => (
    <ChatConversation
      messages={messages}
      isLoading={isLoading}
      inputValue="送る文"
      onInputChange={() => {}}
      onSubmit={() => {}}
    />
  )
  const { rerender } = render(conversation(messages))
  const show = (messages: ChatMessageItem[], isLoading?: boolean) =>
    rerender(conversation(messages, isLoading))
  return {
    show,
    /** 本物と同じく、送った記録と質問の追加が 1 回の描画にまとまる */
    send: (messages: ChatMessageItem[]) =>
      act(() => {
        fireEvent.click(screen.getByRole('button', { name: '送信' }))
        show(messages, true)
      }),
  }
}

it('会話の上を読んだまま送っても、送った質問が画面の上に来て、返事が伸びても留まる', () => {
  const chat = open([question(1), answer(1)])
  chat.send([question(1), answer(1), question(2)])
  expect(list().scrollTop).toBe(topOf(2))
  grow()
  expect(list().scrollTop).toBe(topOf(2))
})

it('返事の途中で自分で動かしたらその所に留まり、次に送った質問はまた見せる', () => {
  const chat = open([question(1), answer(1)])
  const second = [question(1), answer(1), question(2)]
  chat.send(second)
  list().scrollTop = 300
  fireEvent.wheel(list())
  grow()
  expect(list().scrollTop).toBe(300)

  chat.show([...second, answer(2)])
  chat.send([...second, answer(2), question(3)])
  expect(list().scrollTop).toBe(topOf(3))
})

it('返事が終わった後は、問いが届いても動かさない', () => {
  const chat = open([question(1), answer(1)])
  const second = [question(1), answer(1), question(2)]
  chat.send(second)
  chat.show([...second, answer(2)])
  list().scrollTop = 500
  grow()
  expect(list().scrollTop).toBe(500)
})

it('会話を開いたときと、質問の版を切り替えたときは動かさない', () => {
  const chat = open([question(1), answer(1)])
  const second = [question(1), answer(1), question(2)]
  chat.send(second)
  chat.show([...second, answer(2)])
  list().scrollTop = 0
  chat.show([question(1), answer(1)])
  chat.show([...second, answer(2)])
  grow()
  expect(list().scrollTop).toBe(0)
})
