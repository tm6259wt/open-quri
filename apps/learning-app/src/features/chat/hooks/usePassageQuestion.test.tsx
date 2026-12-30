import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TestApiProvider } from '@/test/api-test-utils'
import { passageQuestion } from '../passageQuestion'
import { useChatStore } from '../stores/chatStore'
import { usePassageQuestion } from './usePassageQuestion'

afterEach(() => {
  vi.restoreAllMocks()
})

function setup() {
  useChatStore
    .getState()
    .setMessages('thread', [{ id: 'a', role: 'assistant', content: '説明', timestamp: 1 }])
  return renderHook(() => usePassageQuestion('material', 'course'), { wrapper: TestApiProvider })
}
function answer() {
  return useChatStore.getState().threads.get('thread')?.messages[0]
}

it('次の送信で依頼を中断し、遅れて届いた問いを付けない', async () => {
  let resolve!: (response: Response) => void
  const fetch = vi.spyOn(globalThis, 'fetch').mockReturnValue(
    new Promise((done) => {
      resolve = done
    })
  )
  const { result } = setup()
  let pending: Promise<void> | undefined
  act(() => {
    pending = result.current.beginSend(true)?.('thread', 'a')
  })
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce())
  const request = fetch.mock.calls[0][0] as Request
  expect(request.url).toMatch(/messages\/a\/passage-question$/)
  expect(result.current.controls.writing).toBe('a')
  act(() => {
    result.current.beginSend(false)
  })
  expect(request.signal.aborted).toBe(true)
  expect(result.current.controls.writing).toBeUndefined()
  await act(async () => {
    resolve(Response.json({ text: '遅い問い' }))
    await pending
  })
  expect(answer()?.passageQuestion).toBeUndefined()
})

it('配信を終えた説明に問いを付け、次の問いが開いても前のスキップを保つ', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({ text: '何が残る？' })
  )
  const { result } = setup()
  await act(async () => {
    await result.current.beginSend(true)?.('thread', 'a')
  })
  expect(answer()?.passageQuestion).toBe('何が残る？')
  act(() => {
    result.current.controls.choose('a', 'skipped')
  })
  useChatStore
    .getState()
    .appendMessage('thread', { id: 'b', role: 'assistant', content: '次の説明', timestamp: 2 })
  await act(async () => {
    await result.current.beginSend(true)?.('thread', 'b')
  })
  expect(result.current.controls.choices.get('a')).toBe('skipped')
  expect(useChatStore.getState().threads.get('thread')?.messages[1].passageQuestion).toBe(
    '何が残る？'
  )
})

it('届いた問いは、続きを送ってもスキップするまで開いておく', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ text: '何が残る？' }))
  const { result } = setup()
  await act(async () => {
    await result.current.beginSend(true)?.('thread', 'a')
  })
  const stateWhenLastIs = (id: string) =>
    passageQuestion({ id: 'a', passageQuestion: '何が残る？' }, id, result.current.controls).kind
  expect(stateWhenLastIs('b')).toBe('open')
  act(() => result.current.controls.choose('a', 'skipped'))
  expect(stateWhenLastIs('b')).toBe('skipped')
})

it.each([204, 502])('応答が %i のとき進行状況を消し、問いを付けない', async (status) => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status }))
  const { result } = setup()
  await act(async () => {
    await result.current.beginSend(true)?.('thread', 'a')
  })
  expect(result.current.controls.writing).toBeUndefined()
  expect(answer()?.passageQuestion).toBeUndefined()
})

it('通信が途切れても説明を残し、進行状況を消す', async () => {
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'))
  const { result } = setup()
  await act(async () => {
    await result.current.beginSend(true)?.('thread', 'a')
  })
  expect(result.current.controls.writing).toBeUndefined()
  expect(answer()?.content).toBe('説明')
})

it('履歴から開き直すと、最後の問いのスキップは解除される', () => {
  const { result } = setup()
  act(() => result.current.controls.choose('a', 'skipped'))
  act(() => result.current.changeChat())
  expect(result.current.controls.choices.has('a')).toBe(false)
})

it('説明の途中で画面を離れると配信が完了しても問いを頼まない', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch')
  const { result, unmount } = setup()
  const finish = result.current.beginSend(true)
  unmount()
  await finish?.('thread', 'a')
  expect(fetch).not.toHaveBeenCalled()
})
