import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { setupServer } from 'msw/node'
import type { components } from '@quri/contracts/types'

import { getMockResponse } from '../data/sample-responses'
import { chatHandlers, resetChatState } from './chat'

const server = setupServer(...chatHandlers)
const threadId = '550e8400-e29b-41d4-a716-446655440020'
type ServerThread = components['schemas']['ThreadDetail']

async function createThread() {
  const response = await postChat({ message: '変更前', thread_id: threadId })
  await response.text()
}

async function patchThread(body: Record<string, unknown>): Promise<Response> {
  return fetch(`/v1/threads/${threadId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function postChat(body: Record<string, unknown>) {
  const response = await fetch('/v1/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      request_token: crypto.randomUUID(),
      ...body,
    }),
  })
  return response
}

async function completeChat(body: Record<string, unknown>) {
  const response = await postChat(body)
  await response.text()
  return response
}

async function getThread(threadId: string): Promise<ServerThread> {
  const response = await fetch(`/v1/threads/${threadId}`)
  expect(response.status).toBe(200)
  return (await response.json()) as ServerThread
}

type DataSequencePayload = {
  sequenceId: string
  parentSequenceId: string | null
  siblingIndex: number
  siblingCount: number
  siblingIds: string[]
}

/** SSE レスポンスから data-sequence イベントの payload を取り出す */
async function readDataSequence(response: Response): Promise<DataSequencePayload> {
  expect(response.status).toBe(200)
  const body = await response.text()
  const events = body
    .split('\n\n')
    .filter((chunk) => chunk.startsWith('data: '))
    .map((chunk) => chunk.slice('data: '.length))
    .filter((payload) => payload !== '[DONE]')
    .map((payload) => JSON.parse(payload) as { type: string; data?: DataSequencePayload })
  const dataSequences = events.filter((event) => event.type === 'data-sequence')
  expect(dataSequences).toHaveLength(1)
  return dataSequences[0].data!
}

describe('Chat API Handler', () => {
  beforeAll(() => server.listen())
  afterEach(() => {
    server.resetHandlers()
    resetChatState()
  })
  afterAll(() => server.close())
  const material = 'llm-2026s-lecture-01-mat-pdf-3'
  const page = { type: 'material_page', material_id: material, page_number: 2 }
  const location = { segments: [{ type: 'material', id: material, page_number: 2 }] }

  it.each(['このページ', 'この図', 'ここ'])(
    '%s についての質問なら返事と保存した質問にページが付く',
    async (subject) => {
      const sequence = await readDataSequence(
        await postChat({ thread_id: threadId, message: subject + 'は何の話？', location })
      )
      expect(sequence).toMatchObject({ focus: page })
      const [question, answer] = (await getThread(threadId)).messages
      expect(question.focus).toEqual(page)
      expect(answer.content).toContain('5 時間前')
    }
  )

  it('別の話をすると表示中のページは残らない', async () => {
    const sequence = await readDataSequence(
      await postChat({ thread_id: threadId, message: 'トークンとは？', location })
    )
    expect(sequence).not.toHaveProperty('focus')
    expect((await getThread(threadId)).messages[0].focus).toBeUndefined()
  })

  it('ページ全体を選ぶと自動でページが付いたときと同じ説明を返し、最初のページでも問いを出す', async () => {
    await completeChat({ thread_id: threadId, message: '教えて', focus: page })
    const answer = (await getThread(threadId)).messages[1]
    expect(answer.content).toContain('5 時間前')
    await completeChat({
      thread_id: threadId,
      message: '教えて',
      focus: { ...page, page_number: 1 },
    })
    const reply = (await getThread(threadId)).messages[3]
    expect(reply.content).not.toContain('5 時間前')
    const response = await fetch('/v1/messages/' + reply.id + '/passage-question', {
      method: 'POST',
    })
    expect(response.status).toBe(200)
  })

  it.each([2, 3])('LRU の %i ページを囲むと、2 ページ目だけ C の行を説明する', async (page) => {
    await completeChat({
      message: '教えて',
      thread_id: threadId,
      focus: {
        type: 'material_region',
        material_id: 'llm-2026s-lecture-01-mat-pdf-3',
        page_number: page,
        box: { left: 0, top: 0.5, width: 0.6, height: 0.2 },
      },
    })
    const answer = (await getThread(threadId)).messages[1]
    if (page === 2) expect(answer.content).toContain('5 時間前')
    else expect(answer.content).toContain('囲んだ所')
  })
  it.each([
    [1, 204],
    [3, 200],
  ])(
    '教材の %i ページの問いを返すときだけ履歴に残す',
    async (page, status) => {
      await completeChat({
        message: '教えて',
        thread_id: threadId,
        focus: {
          type: 'material_passage',
          material_id: 'lru',
          page_number: page,
          text: 'キャッシュ',
        },
      })
      const id = (await getThread(threadId)).messages[1].id
      const response = await fetch('/v1/messages/' + id + '/passage-question', { method: 'POST' })
      expect(response.status).toBe(status)
      const stored = (await getThread(threadId)).messages[1].passage_question
      if (status === 200) {
        expect(stored).toEqual(await response.json())
        expect(stored?.text).toContain('E')
        await completeChat({ thread_id: threadId, message: 'B ですか？' })
        expect((await getThread(threadId)).messages[3].content).toContain('B を捨てます')
        await completeChat({
          thread_id: threadId,
          message: 'トークンって何ですか？',
          parent: {
            type: 'sequence',
            sequence_id: (await getThread(threadId)).messages[1].sequence_id,
          },
        })
        expect((await getThread(threadId)).messages[3].content).toContain('トークン')
      } else expect(stored).toBeUndefined()
    },
    10000
  )

  it('問いを作っている間に次の質問が続いたら、本物のサーバーと同じように問いを残さない', async () => {
    const focus = {
      type: 'material_passage' as const,
      material_id: 'lru',
      page_number: 3,
      text: 'キャッシュ',
    }
    await completeChat({ message: '教えて', thread_id: threadId, focus })
    const id = (await getThread(threadId)).messages[1].id
    const [response] = await Promise.all([
      fetch('/v1/messages/' + id + '/passage-question', { method: 'POST' }),
      completeChat({ message: 'トークンって何ですか？', thread_id: threadId, focus }),
    ])
    expect(response.status).toBe(204)
    expect((await getThread(threadId)).messages[1].passage_question).toBeUndefined()
  }, 10000)

  it('問いを作っている間に別の会話へ質問が届いても、問いを残す', async () => {
    const focus = {
      type: 'material_passage' as const,
      material_id: 'lru',
      page_number: 3,
      text: 'キャッシュ',
    }
    await completeChat({ message: '教えて', thread_id: threadId, focus })
    const id = (await getThread(threadId)).messages[1].id
    const [response] = await Promise.all([
      fetch('/v1/messages/' + id + '/passage-question', { method: 'POST' }),
      completeChat({ message: 'トークンって何ですか？' }),
    ])
    expect(response.status).toBe(200)
    expect((await getThread(threadId)).messages[1].passage_question).toEqual(await response.json())
  }, 10000)

  it('複合更新の検証に失敗したらどのフィールドも変更しない', async () => {
    await createThread()

    const response = await fetch(`/v1/threads/${threadId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: { type: 'course', course_slug: 'ml-basics' },
        title: '   ',
      }),
    })
    const detailResponse = await fetch(`/v1/threads/${threadId}`)
    const thread = await detailResponse.json()

    expect(response.status).toBe(422)
    expect(thread.scope).toBeNull()
    expect(thread.title).toBe('変更前')
  })

  it('契約にないスコープは保存しない', async () => {
    await createThread()

    const response = await fetch(`/v1/threads/${threadId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: { type: 'invalid' } }),
    })
    const detailResponse = await fetch(`/v1/threads/${threadId}`)
    const thread = await detailResponse.json()

    expect(response.status).toBe(422)
    expect(thread.scope).toBeNull()
  })

  it('有効なスコープとタイトルを一度に更新する', async () => {
    await createThread()

    const response = await patchThread({
      scope: { type: 'course', course_slug: 'ml-basics' },
      title: '変更後',
    })
    const thread = await getThread(threadId)

    expect(response.status).toBe(204)
    expect(thread.scope).toEqual({ type: 'course', course_slug: 'ml-basics' })
    expect(thread.title).toBe('変更後')
  })

  it('生のタイトルが100文字なら保存する', async () => {
    await createThread()

    const response = await patchThread({ title: 'a'.repeat(100) })
    const thread = await getThread(threadId)

    expect(response.status).toBe(204)
    expect(thread.title).toBe('a'.repeat(100))
  })

  it('trim後が100文字でも生のタイトルが100文字を超えれば422を返す', async () => {
    await createThread()

    const response = await patchThread({ title: ` ${'a'.repeat(100)} ` })
    const thread = await getThread(threadId)

    expect(response.status).toBe(422)
    expect(thread.title).toBe('変更前')
  })

  it('スコープを省略した更新では既存スコープを維持する', async () => {
    await createThread()
    await patchThread({ scope: { type: 'course', course_slug: 'ml-basics' } })

    const response = await patchThread({ title: '名前だけ変更' })
    const thread = await getThread(threadId)

    expect(response.status).toBe(204)
    expect(thread.scope).toEqual({ type: 'course', course_slug: 'ml-basics' })
    expect(thread.title).toBe('名前だけ変更')
  })

  it('スコープにnullを指定すると既存スコープを解除する', async () => {
    await createThread()
    await patchThread({ scope: { type: 'course', course_slug: 'ml-basics' } })

    const response = await patchThread({ scope: null })
    const thread = await getThread(threadId)

    expect(response.status).toBe(204)
    expect(thread.scope).toBeNull()
  })

  it('不明なフィールドを含む複合更新ではどのフィールドも変更しない', async () => {
    await createThread()

    const response = await patchThread({
      scope: { type: 'course', course_slug: 'ml-basics' },
      title: '変更後',
      unknown: true,
    })
    const thread = await getThread(threadId)

    expect(response.status).toBe(422)
    expect(thread.scope).toBeNull()
    expect(thread.title).toBe('変更前')
  })

  it('存在しないスレッドでもbodyが不正なら422を返す', async () => {
    const response = await fetch('/v1/threads/550e8400-e29b-41d4-a716-446655440099', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 123 }),
    })

    expect(response.status).toBe(422)
  })

  it('JSONとして壊れたbodyには契約形式の422を返す', async () => {
    const response = await fetch(`/v1/threads/${threadId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: '{',
    })

    expect(response.status).toBe(422)
    await expect(response.json()).resolves.toEqual({
      detail: 'invalid request',
      error_code: null,
    })
  })

  it('UUIDではないthread_idには契約形式の422を返す', async () => {
    const response = await fetch('/v1/threads/not-a-uuid', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '変更後' }),
    })

    expect(response.status).toBe(422)
    await expect(response.json()).resolves.toEqual({
      detail: 'invalid request',
      error_code: null,
    })
  })

  it('図を含む回答では、本物のサーバーと同じく図の前後に data-figure を送り、本文は変えない', async () => {
    const response = await postChat({ message: '畳み込み層と全結合層の違いを図で教えて' })
    const events = (await response.text())
      .split('\n\n')
      .filter((line) => line.startsWith('data: {'))
      .map(
        (line) =>
          JSON.parse(line.slice('data: '.length)) as { type: string; [key: string]: unknown }
      )
    const deltas = events.filter((event) => event.type === 'text-delta')
    const text = deltas.map((event) => event.delta).join('')
    const figureDelta = events.findIndex((event) =>
      String(event.delta ?? '').includes('```quri-figure')
    )

    expect(text).toBe(getMockResponse('畳み込み層と全結合層の違いを図で教えて').response)
    expect(
      events.filter((event) => event.type === 'data-figure').map((event) => event.data)
    ).toEqual([{ drawing: true }, { drawing: false }])
    expect(events[figureDelta - 1]).toEqual({ type: 'data-figure', data: { drawing: false } })
  })

  it('stores sequence metadata and current leaf for a new message', async () => {
    const response = await completeChat({
      thread_id: 'thread-sequence',
      message: 'What is retrieval augmented generation?',
    })
    expect(response.status).toBe(200)

    const thread = await getThread('thread-sequence')

    expect(thread.messages).toHaveLength(2)
    expect(thread.current_leaf_sequence_id).toBe(thread.messages[0].sequence_id)
    expect(thread.messages[0]).toMatchObject({
      role: 'user',
      parent_sequence_id: null,
      sibling_index: 0,
      sibling_count: 1,
    })
    expect(thread.messages[0].sibling_ids).toEqual([thread.messages[0].sequence_id])
    expect(thread.messages[1].sequence_id).toBe(thread.messages[0].sequence_id)
  })

  it('does not save the turn when the stream is cancelled before completion', async () => {
    const response = await postChat({
      thread_id: 'thread-cancelled-stream',
      message: 'This turn must remain unsaved',
    })
    expect(response.body).not.toBeNull()

    void response.body!.cancel()
    await new Promise((resolve) => setTimeout(resolve, 0))

    const thread = await getThread('thread-cancelled-stream')
    expect(thread.messages).toEqual([])
    expect(thread.current_leaf_sequence_id).toBeNull()
  })

  it('streams data-sequence carrying the same metadata the thread detail returns', async () => {
    // クライアントはこのイベントだけで編集・バージョン切替をするため、スレッド詳細と一致することまで確かめる
    const response = await postChat({
      thread_id: 'thread-data-sequence',
      message: 'First prompt',
    })
    const payload = await readDataSequence(response)

    const thread = await getThread('thread-data-sequence')
    const userMessage = thread.messages[0]
    expect(payload).toEqual({
      sequenceId: userMessage.sequence_id,
      parentSequenceId: userMessage.parent_sequence_id,
      siblingIndex: userMessage.sibling_index,
      siblingCount: userMessage.sibling_count,
      siblingIds: userMessage.sibling_ids,
    })
  })

  it('streams data-sequence with the sibling position after an edit', async () => {
    await completeChat({ thread_id: 'thread-data-sequence-edit', message: 'Original prompt' })
    const first = await getThread('thread-data-sequence-edit')
    const rootSequenceId = first.messages[0].sequence_id

    const response = await postChat({
      thread_id: 'thread-data-sequence-edit',
      message: 'Edited prompt',
      parent: { type: 'root' },
    })
    const payload = await readDataSequence(response)

    // 第一階層の編集なので、元の sequence と並ぶ 2 件目の兄弟になる
    expect(payload.parentSequenceId).toBeNull()
    expect(payload.siblingIndex).toBe(1)
    expect(payload.siblingCount).toBe(2)
    expect(payload.siblingIds).toEqual([rootSequenceId, payload.sequenceId])
  })

  it('creates a sibling sequence when parent {type: sequence} points at an existing parent', async () => {
    // 1往復目: sequence A (第一階層, parent_sequence_id=null)
    await completeChat({
      thread_id: 'thread-edit',
      message: 'Original prompt',
    })
    const first = await getThread('thread-edit')
    const rootSequenceId = first.messages[0].sequence_id

    // 2往復目: sequence B (parent=A, 通常送信で current_leaf=A の下に追加), current_leaf=B
    await completeChat({
      thread_id: 'thread-edit',
      message: 'Follow up prompt',
    })
    const second = await getThread('thread-edit')
    const followUpSequenceId = second.messages.find(
      (m) => m.role === 'user' && m.content === 'Follow up prompt'
    )!.sequence_id

    // 編集: B の親（=A）を parent に指定 → A の下に B と同じ親を持つ兄弟 sequence C を作る
    const response = await completeChat({
      thread_id: 'thread-edit',
      message: 'Edited prompt',
      parent: { type: 'sequence', sequence_id: rootSequenceId },
      references: [{ type: 'material', material_id: 'mat-1' }],
    })
    expect(response.status).toBe(200)

    const edited = await getThread('thread-edit')
    const editedUserMessage = edited.messages.find(
      (m) => m.role === 'user' && m.content === 'Edited prompt'
    )!

    expect(editedUserMessage.sequence_id).not.toBe(followUpSequenceId)
    expect(edited.current_leaf_sequence_id).toBe(editedUserMessage.sequence_id)
    expect(editedUserMessage.parent_sequence_id).toBe(rootSequenceId)
    expect(editedUserMessage.sibling_index).toBe(1)
    expect(editedUserMessage.sibling_count).toBe(2)
    expect(editedUserMessage.sibling_ids).toEqual([
      followUpSequenceId,
      editedUserMessage.sequence_id,
    ])
    // 契約（ContextReference）どおり label なしの識別子のみが保存・返却される
    expect(editedUserMessage.references).toEqual([{ type: 'material', material_id: 'mat-1' }])
  })

  it('creates a first-tier sibling when parent is {type: root}', async () => {
    await completeChat({ thread_id: 'thread-edit-root', message: 'Original prompt' })
    const first = await getThread('thread-edit-root')
    const rootSequenceId = first.messages[0].sequence_id

    const response = await completeChat({
      thread_id: 'thread-edit-root',
      message: 'Edited first prompt',
      parent: { type: 'root' },
    })
    expect(response.status).toBe(200)

    const edited = await getThread('thread-edit-root')
    const editedUserMessage = edited.messages.find(
      (m) => m.role === 'user' && m.content === 'Edited first prompt'
    )!
    expect(editedUserMessage.parent_sequence_id).toBeNull()
    expect(editedUserMessage.sibling_ids).toEqual([rootSequenceId, editedUserMessage.sequence_id])
    expect(edited.messages.map((m) => m.content)).not.toContain('Original prompt')
  })

  it('switches the visible path through sequences/{sequence_id}/active', async () => {
    // 1往復目: A, 2往復目: B (parent=A), 編集で C (parent=A, B の兄弟)
    await completeChat({ thread_id: 'thread-version-switch', message: 'Original prompt' })
    const first = await getThread('thread-version-switch')
    const rootSequenceId = first.messages[0].sequence_id

    await completeChat({ thread_id: 'thread-version-switch', message: 'Follow up prompt' })
    const second = await getThread('thread-version-switch')
    const followUpSequenceId = second.messages.find(
      (m) => m.role === 'user' && m.content === 'Follow up prompt'
    )!.sequence_id

    await completeChat({
      thread_id: 'thread-version-switch',
      message: 'Edited prompt',
      parent: { type: 'sequence', sequence_id: rootSequenceId },
    })
    // この時点で current_leaf=C。アクティブパスは A→C（B は経路外）

    // PUT で B に切り替える（body なし、sequence_id は path）
    const response = await fetch(
      `/v1/threads/thread-version-switch/sequences/${followUpSequenceId}/active`,
      { method: 'PUT' }
    )
    expect(response.status).toBe(204)

    const thread = await getThread('thread-version-switch')
    expect(thread.current_leaf_sequence_id).toBe(followUpSequenceId)
    // アクティブパス = A→B。'Follow up' が見え、'Edited' は経路外
    const visibleContents = thread.messages.map((m) => m.content)
    expect(visibleContents).toContain('Follow up prompt')
    expect(visibleContents).not.toContain('Edited prompt')
    const followUp = thread.messages.find((m) => m.content === 'Follow up prompt')!
    expect(followUp.sibling_count).toBe(2)

    const rootResponse = await fetch(
      `/v1/threads/thread-version-switch/sequences/${rootSequenceId}/active`,
      { method: 'PUT' }
    )
    expect(rootResponse.status).toBe(204)
    const restored = await getThread('thread-version-switch')
    expect(restored.current_leaf_sequence_id).toBe(followUpSequenceId)
    expect(restored.messages.map((m) => m.content)).toContain('Follow up prompt')
    expect(restored.messages.map((m) => m.content)).not.toContain('Edited prompt')
  })

  it('descends the active_child chain to the leaf when a non-leaf sequence is activated', async () => {
    // 直線チェーン A→B→C を作る（各送信は current_leaf の下に伸びる）
    await completeChat({ thread_id: 'thread-chain', message: 'A prompt' })
    const afterA = await getThread('thread-chain')
    const seqA = afterA.messages[0].sequence_id

    await completeChat({ thread_id: 'thread-chain', message: 'B prompt' })
    await completeChat({ thread_id: 'thread-chain', message: 'C prompt' })
    const afterC = await getThread('thread-chain')
    const seqC = afterC.messages.find((m) => m.content === 'C prompt')!.sequence_id
    expect(afterC.current_leaf_sequence_id).toBe(seqC)

    // 非葉の A を activate → active_child を辿って葉 C まで降り、current_leaf=C になる
    const response = await fetch(`/v1/threads/thread-chain/sequences/${seqA}/active`, {
      method: 'PUT',
    })
    expect(response.status).toBe(204)

    const thread = await getThread('thread-chain')
    expect(thread.current_leaf_sequence_id).toBe(seqC)
    expect(thread.messages.map((m) => m.content)).toEqual([
      'A prompt',
      expect.any(String),
      'B prompt',
      expect.any(String),
      'C prompt',
      expect.any(String),
    ])
  })

  it('drops descendants of the edited sequence from the active path', async () => {
    // A→B→D から B の兄弟 E を作ると、アクティブパスは A→E になる
    await completeChat({ thread_id: 'thread-edit-drop', message: 'A prompt' })
    const afterA = await getThread('thread-edit-drop')
    const seqA = afterA.messages[0].sequence_id

    await completeChat({ thread_id: 'thread-edit-drop', message: 'B prompt' })
    const afterB = await getThread('thread-edit-drop')
    const seqB = afterB.messages.find((m) => m.content === 'B prompt')!.sequence_id

    await completeChat({ thread_id: 'thread-edit-drop', message: 'D prompt' })

    // B を編集: B の親 A を parent に指定して E を作る
    await completeChat({
      thread_id: 'thread-edit-drop',
      message: 'E prompt',
      parent: { type: 'sequence', sequence_id: seqA },
    })

    const thread = await getThread('thread-edit-drop')
    const visible = thread.messages.map((m) => m.content)
    expect(visible).toContain('E prompt')
    // B とその子孫 D はアクティブパスから外れる
    expect(visible).not.toContain('B prompt')
    expect(visible).not.toContain('D prompt')
    // E は B の兄弟（同じ親 A）として 2 件目
    const editedE = thread.messages.find((m) => m.content === 'E prompt')!
    expect(editedE.sibling_ids).toEqual([seqB, editedE.sequence_id])
  })

  it('returns 404 when the parent sequence does not exist', async () => {
    const response = await postChat({
      thread_id: 'thread-missing-parent',
      message: 'Edited prompt',
      parent: { type: 'sequence', sequence_id: crypto.randomUUID() },
    })
    expect(response.status).toBe(404)
  })

  it('returns 400 when a sequence parent is given while creating a new thread', async () => {
    // 新規スレッドには親にできる sequence が無いので、404 ではなくリクエストの誤りとして返す
    const response = await postChat({
      thread_id: null,
      message: 'New thread prompt',
      parent: { type: 'sequence', sequence_id: crypto.randomUUID() },
    })
    expect(response.status).toBe(400)
  })
})
