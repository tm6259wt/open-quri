import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'

import { ChatConversation } from './ChatConversation'
import type { ChatMessageItem } from '../types'

const messages: ChatMessageItem[] = [
  { id: 'user-1', role: 'user', content: '質問' },
  { id: 'assistant-1', role: 'assistant', content: '回答' },
]

function renderConversation() {
  return render(
    <ChatConversation
      messages={messages}
      inputValue=""
      onInputChange={() => {}}
      onSubmit={() => {}}
    />
  )
}

describe('ChatConversation の回答コピーボタン', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('押すと回答をコピーしてコピー済みの表示にし、2秒後に戻す', async () => {
    const { container } = renderConversation()
    vi.useFakeTimers()

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'コピー' })))
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('回答')
    expect(container.querySelector('.lucide-check')).not.toBeNull()

    act(() => vi.advanceTimersByTime(2000))
    expect(container.querySelector('.lucide-check')).toBeNull()
  })

  it('コピー済みの表示中に画面から消えたら、表示を戻すためのタイマーを残さない', async () => {
    const { unmount } = renderConversation()
    vi.useFakeTimers()

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'コピー' })))
    unmount()

    expect(vi.getTimerCount()).toBe(0)
  })
})

it('チャットでは以前の問いも本文だけを表示する', () => {
  render(
    <ChatConversation
      messages={[
        { id: 'a', role: 'assistant', content: '説明', passageQuestion: '何が残る？' },
        ...messages,
      ]}
      inputValue=""
      onInputChange={() => {}}
      onSubmit={() => {}}
    />
  )
  expect(screen.getByText('何が残る？')).toBeVisible()
  expect(screen.queryByRole('button', { name: /スキップ|もう一度見る/ })).toBeNull()
})

it('同じページの話が続いても、各質問からそのページに戻れる', () => {
  const focus = { type: 'material_page' as const, material_id: 'lru', page_number: 2 }
  render(
    <ChatConversation
      messages={[
        { id: 'q1', role: 'user', content: 'このページは？', focus },
        { id: 'a', role: 'assistant', content: '説明' },
        { id: 'q2', role: 'user', content: 'この図は？', focus },
      ]}
      focusNavigation={{ materialId: 'lru', count: 3, jump: vi.fn() }}
      inputValue=""
      onInputChange={() => {}}
      onSubmit={() => {}}
    />
  )
  expect(screen.getAllByRole('button', { name: 'p.2' })).toHaveLength(2)
})

it('選んだ所についての質問の上に、ページと選んだ所の札が出て、押すとそのページへ移る', () => {
  const focus = {
    type: 'material_region' as const,
    material_id: 'lru',
    page_number: 2,
    box: { left: 0.1, top: 0.6, width: 0.4, height: 0.2 },
  }
  const jump = vi.fn()
  render(
    <ChatConversation
      messages={[{ id: 'q', role: 'user', content: 'これは何ですか？', focus }]}
      focusNavigation={{ materialId: 'lru', count: 3, jump }}
      inputValue=""
      onInputChange={() => {}}
      onSubmit={() => {}}
    />
  )
  fireEvent.click(screen.getByRole('button', { name: /p\.2.*選んだ所/ }))
  expect(jump).toHaveBeenCalledWith(focus, 2)
})
