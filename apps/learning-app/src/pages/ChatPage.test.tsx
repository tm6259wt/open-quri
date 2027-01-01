import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useEffect } from 'react'
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import ChatPage from './ChatPage'
import { TestApiProvider } from '@/test/api-test-utils'
import { useChatStream, useChatStore, useInstructorQuestionCoachmarkStore } from '@/features/chat'
import { applyLocale } from '@/lib/i18n'

const mockTrackEvent = vi.fn()
vi.mock('@/lib/analytics', () => ({
  trackEvent: (...args: unknown[]) => mockTrackEvent(...args),
}))

const mockApiGet = vi.fn()

vi.mock('@/lib/api', () => ({
  api: {
    GET: (...args: unknown[]) => mockApiGet(...args),
  },
}))

// MaterialPreview をモック（pdfjs の DOMMatrix 依存を回避）
vi.mock('@/features/course', () => ({
  MaterialPreview: () => <div data-testid="material-preview" />,
}))

// ChatScreen をモック — props を検証可能に
let lastChatScreenProps: Record<string, unknown> = {}
let navigateChatPage: ReturnType<typeof useNavigate> | null = null

function NavigationCapture() {
  const navigate = useNavigate()
  useEffect(() => {
    navigateChatPage = navigate
    return () => {
      navigateChatPage = null
    }
  }, [navigate])
  return null
}
vi.mock('@/components/screen/chat/chat-screen', () => ({
  ChatScreen: (props: Record<string, unknown>) => {
    lastChatScreenProps = props
    const messages = props.messages as Array<{ id: string; role: string; content: string }>
    return (
      <div data-testid="chat-screen">
        {(messages ?? []).map((m) => (
          <div key={m.id} data-testid={`msg-${m.role}`}>
            {m.content}
          </div>
        ))}
        {props.scopeLabel && <div data-testid="scope-label">{String(props.scopeLabel)}</div>}
      </div>
    )
  },
}))

function mockResponse(data: unknown, status = 200) {
  return {
    data,
    error: undefined,
    response: new Response(null, { status, headers: { 'Content-Length': '1' } }),
  }
}

function renderChatPage(threadId: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })

  return render(
    <QueryClientProvider client={queryClient}>
      <TestApiProvider>
        <MemoryRouter initialEntries={[`/chat/${threadId}`]}>
          <NavigationCapture />
          <Routes>
            <Route path="/chat/:threadId" element={<ChatPage />} />
          </Routes>
        </MemoryRouter>
      </TestApiProvider>
    </QueryClientProvider>
  )
}

function setupThreadVersionSwitches() {
  const threadIds = ['thread-version-a', 'thread-version-b']
  for (const threadId of threadIds) {
    useChatStore.getState().setMessages(threadId, [
      {
        id: `${threadId}-u-1`,
        role: 'user',
        content: `${threadId} question`,
        timestamp: 1000,
        sequenceId: `${threadId}-seq-1`,
        siblingIndex: 0,
        siblingCount: 2,
        siblingSequenceIds: [`${threadId}-seq-1`, `${threadId}-seq-2`],
      },
    ])
  }

  const pendingResponses = new Map<string, (response: Response) => void>()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const request = input as Request
    const threadId = threadIds.find((id) => request.url.includes(`/${id}/sequences/`))
    if (threadId) {
      return new Promise<Response>((resolve) => {
        pendingResponses.set(threadId, resolve)
      })
    }
    return new Response(JSON.stringify(null), { status: 200 })
  })

  return (threadId: string, response: Response) => {
    const resolve = pendingResponses.get(threadId)
    if (!resolve) throw new Error(`No pending switch for ${threadId}`)
    pendingResponses.delete(threadId)
    resolve(response)
  }
}

describe('ChatPage', () => {
  beforeEach(() => {
    applyLocale('ja')
    useChatStore.setState({
      threads: new Map(),
    })
    lastChatScreenProps = {}
    navigateChatPage = null
    vi.clearAllMocks()
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/v1/users/me/courses') {
        return Promise.resolve(
          mockResponse([
            {
              slug: 'llm-2026s',
              title: 'LLM講座',
              lectures: [{ slug: 'lec-01', title: '第1回' }],
            },
          ])
        )
      }
      if (url === '/v1/courses/{course_slug}') {
        return Promise.resolve(
          mockResponse({
            slug: 'llm-2026s',
            title: 'LLM講座',
            start_date: null,
            instructor_question_enabled: true,
          })
        )
      }
      if (url === '/v1/threads') return Promise.resolve(mockResponse({ threads: [] }))
      return Promise.resolve(mockResponse(null))
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('講座からの初回送信が拒否されてもチャット画面で同じ講座に再送できる', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 422 }))
      .mockResolvedValueOnce(new Response(null, { status: 422 }))
    const client = new QueryClient()
    const { result } = renderHook(() => useChatStream(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <TestApiProvider>{children}</TestApiProvider>
        </QueryClientProvider>
      ),
    })
    const token = result.current.sendMessage('初回の質問', {
      scope: { type: 'course', courseSlug: 'llm-2026s', label: 'LLM講座' },
    })
    renderChatPage(token)
    await waitFor(() => expect(lastChatScreenProps.error).toContain('422'))
    expect(mockApiGet).not.toHaveBeenCalledWith('/v1/threads/{thread_id}', expect.anything())
    const submit = lastChatScreenProps.onSubmit as (text: string) => void
    act(() => submit('次の質問'))
    expect(lastChatScreenProps.error).toBeNull()
    expect(screen.getAllByTestId('msg-user').map((m) => m.textContent)).toEqual([
      '初回の質問',
      '次の質問',
    ])
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2))
    const body = await (fetchSpy.mock.calls[1][0] as Request).json()
    expect(body).not.toHaveProperty('thread_id')
    expect(body.scope).toMatchObject({ type: 'course', course_slug: 'llm-2026s' })
  })

  it('既存スレッドをhydrateしてメッセージを表示する', async () => {
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/v1/threads/{thread_id}') {
        return Promise.resolve(
          mockResponse({
            id: 'thread-1',
            title: 'テスト',
            messages: [
              {
                id: 'msg-1',
                role: 'user',
                content: 'テスト質問',
                citations: [],
                references: [],
                sent_at: '2026-01-01T00:00:00Z',
              },
              {
                id: 'msg-2',
                role: 'assistant',
                content: '回答です',
                citations: [],
                references: [],
                sent_at: '2026-01-01T00:00:01Z',
              },
            ],
          })
        )
      }
      if (url === '/v1/users/me/courses') {
        return Promise.resolve(
          mockResponse([
            {
              slug: 'llm-2026s',
              title: 'LLM講座',
              lectures: [{ slug: 'lec-01', title: '第1回' }],
            },
          ])
        )
      }
      if (url === '/v1/threads') return Promise.resolve(mockResponse({ threads: [] }))
      return Promise.resolve(mockResponse(null))
    })

    renderChatPage('thread-1')

    await waitFor(() => {
      expect(screen.getByText('テスト質問')).toBeInTheDocument()
    })
    expect(screen.getByText('回答です')).toBeInTheDocument()
  })

  it('ストアに既にあるスレッドはfetchせずに表示する', async () => {
    useChatStore
      .getState()
      .setMessages('thread-cached', [
        { id: 'msg-1', role: 'user', content: 'キャッシュ済み', timestamp: 1000 },
      ])

    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    renderChatPage('thread-cached')

    await waitFor(() => {
      expect(screen.getByText('キャッシュ済み')).toBeInTheDocument()
    })

    const threadDetailCalls = fetchSpy.mock.calls.filter((call) => {
      const url = (call[0] as Request).url
      return url.includes('/v1/threads/thread-cached')
    })
    expect(threadDetailCalls).toHaveLength(0)
  })

  it('スコープラベルが表示される', async () => {
    useChatStore
      .getState()
      .setMessages('thread-scoped', [
        { id: 'msg-1', role: 'user', content: 'スコープ付き', timestamp: 1000 },
      ])
    useChatStore.getState().setScope('thread-scoped', {
      type: 'course',
      courseSlug: 'llm-2026s',
      label: 'LLM講座',
    })

    renderChatPage('thread-scoped')

    await waitFor(() => {
      expect(screen.getByTestId('scope-label')).toHaveTextContent('LLM講座')
    })
    expect(lastChatScreenProps.scopeLabelLocale).toBeUndefined()
    expect(lastChatScreenProps.scopeLabelIsContent).toBe(true)
  })

  it('選択中のスコープ名と locale を API の同じ翻訳行から表示する', async () => {
    useChatStore
      .getState()
      .setMessages('thread-scoped-api-label', [
        { id: 'msg-1', role: 'user', content: 'スコープ付き', timestamp: 1000 },
      ])
    useChatStore.getState().setScope('thread-scoped-api-label', {
      type: 'course',
      courseSlug: 'llm-2026s',
      label: '古い保存済みコース名',
    })
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/v1/users/me/courses')
        return Promise.resolve(
          mockResponse([
            {
              slug: 'llm-2026s',
              title: 'Quri: مقدمة في النماذج اللغوية',
              title_locale: 'ar',
              lectures: [
                {
                  slug: 'lec-01',
                  title: '2026: أساسيات النماذج اللغوية',
                  title_locale: 'ar',
                },
              ],
            },
          ])
        )
      if (url === '/v1/courses/{course_slug}')
        return Promise.resolve(
          mockResponse({
            slug: 'llm-2026s',
            title: 'Quri: مقدمة في النماذج اللغوية',
            title_locale: 'ar',
            start_date: null,
            instructor_question_enabled: true,
          })
        )
      if (url === '/v1/threads') return Promise.resolve(mockResponse({ threads: [] }))
      return Promise.resolve(mockResponse(null))
    })

    renderChatPage('thread-scoped-api-label')

    await waitFor(() => {
      expect(lastChatScreenProps.courses).toEqual([
        {
          slug: 'llm-2026s',
          title: 'Quri: مقدمة في النماذج اللغوية',
          titleLocale: 'ar',
          lectures: [
            {
              slug: 'lec-01',
              title: '2026: أساسيات النماذج اللغوية',
              titleLocale: 'ar',
            },
          ],
        },
      ])
      expect(lastChatScreenProps.scopeLabel).toBe('Quri: مقدمة في النماذج اللغوية')
      expect(lastChatScreenProps.scopeLabelLocale).toBe('ar')
      expect(lastChatScreenProps.scopeLabelIsContent).toBe(true)
    })
  })

  it('referencesがattachedContextsとしてChatScreenに渡される', async () => {
    useChatStore
      .getState()
      .setMessages('thread-refs', [
        { id: 'msg-1', role: 'user', content: 'hello', timestamp: 1000 },
      ])
    useChatStore.getState().addReference('thread-refs', {
      type: 'material',
      materialId: 'mat-1',
      label: 'スライド',
    })

    renderChatPage('thread-refs')

    await waitFor(() => {
      expect(screen.getByText('hello')).toBeInTheDocument()
    })

    const attached = lastChatScreenProps.attachedContexts as Array<{ id: string; title: string }>
    expect(attached).toHaveLength(1)
    expect(attached[0]).toEqual({ id: 'mat-1', title: 'スライド' })
  })

  it('chat edit props are wired to the store and message metadata', async () => {
    useChatStore.getState().setMessages('thread-edit-props', [
      {
        id: 'u-1',
        role: 'user',
        content: 'original question',
        timestamp: 1000,
        sequenceId: 'seq-1',
        siblingIndex: 0,
        siblingCount: 2,
        siblingSequenceIds: ['seq-1', 'seq-2'],
      },
    ])

    renderChatPage('thread-edit-props')

    await waitFor(() => {
      expect(screen.getByText('original question')).toBeInTheDocument()
    })

    const messages = lastChatScreenProps.messages as Array<{
      sequenceId?: string | null
      siblingCount?: number | null
      siblingSequenceIds?: string[]
    }>
    expect(messages[0]).toMatchObject({
      sequenceId: 'seq-1',
      siblingCount: 2,
      siblingSequenceIds: ['seq-1', 'seq-2'],
    })

    const onEditStart = lastChatScreenProps.onStartEditMessage as (messageId: string) => void
    act(() => {
      onEditStart('u-1')
    })

    await waitFor(() => {
      expect(useChatStore.getState().threads.get('thread-edit-props')!.editingMessageId).toBe('u-1')
    })
    expect(lastChatScreenProps.editDraft).toBe('original question')

    const onEditDraftChange = lastChatScreenProps.onEditDraftChange as (value: string) => void
    act(() => onEditDraftChange('edited draft'))
    act(() => applyLocale('en'))
    await waitFor(() => {
      expect(lastChatScreenProps.editDraft).toBe('edited draft')
    })

    const onEditCancel = lastChatScreenProps.onCancelEdit as () => void
    act(() => {
      onEditCancel()
    })

    expect(useChatStore.getState().threads.get('thread-edit-props')!.editingMessageId).toBeNull()
  })

  it('会話を開き直して質問を編集すると、元の親と添付と選んだ文を送る', async () => {
    const focus = {
      type: 'material_passage',
      material_id: '550e8400-e29b-41d4-a716-446655440000',
      page_number: 3,
      text: '選んだ文',
    }
    mockApiGet.mockImplementation(async (url: string) => {
      if (url !== '/v1/threads/{thread_id}') return mockResponse(null)
      return mockResponse({
        id: 'thread-edit-submit',
        title: 'テスト',
        messages: [
          {
            id: 'u-1',
            role: 'user',
            content: 'original question',
            citations: [],
            sent_at: '2026-01-01T00:00:00Z',
            sequence_id: 'seq-1',
            parent_sequence_id: 'seq-parent',
            references: [{ type: 'material', material_id: 'mat-1' }],
            focus,
          },
          {
            id: 'a-1',
            role: 'assistant',
            content: 'original answer',
            citations: [],
            sent_at: '2026-01-01T00:00:01Z',
            sequence_id: 'seq-1',
            parent_sequence_id: 'seq-parent',
          },
        ],
      })
    })

    let resolveChat!: (response: Response) => void
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      return new Promise<Response>((resolve) => {
        resolveChat = resolve
      })
    })

    renderChatPage('thread-edit-submit')

    await waitFor(() => {
      expect(screen.getByText('original question')).toBeInTheDocument()
    })

    const onEditStart = lastChatScreenProps.onStartEditMessage as (messageId: string) => void
    act(() => {
      onEditStart('u-1')
    })
    await waitFor(() => {
      expect(lastChatScreenProps.editingMessageId).toBe('u-1')
      expect(lastChatScreenProps.editDraft).toBe('original question')
    })

    const onEditDraftChange = lastChatScreenProps.onEditDraftChange as (value: string) => void
    act(() => {
      onEditDraftChange('edited question')
    })
    await waitFor(() => {
      expect(lastChatScreenProps.editDraft).toBe('edited question')
    })

    const onEditSubmit = lastChatScreenProps.onSubmitEdit as () => void
    act(() => {
      onEditSubmit()
    })

    const chatCall = fetchSpy.mock.calls.find((call) => {
      const request = call[0] as Request
      return request.url.includes('/v1/chat')
    })
    expect(chatCall).toBeDefined()
    const body = JSON.parse(await (chatCall![0] as Request).text()) as Record<string, unknown>
    expect(body.thread_id).toBe('thread-edit-submit')
    expect(body.parent).toEqual({ type: 'sequence', sequence_id: 'seq-parent' })
    expect(body.focus).toEqual(focus)
    expect(useChatStore.getState().threads.get('thread-edit-submit')?.messages[0].focus).toEqual(
      focus
    )
    // label は表示用のクライアント状態で、契約（ContextReference）に無いため送らない
    expect(body.references).toEqual([{ type: 'material', material_id: 'mat-1' }])

    const encoder = new TextEncoder()
    resolveChat(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ type: 'start', messageId: 'a-new' })}\n\n`)
            )
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  type: 'data-thread',
                  data: { threadId: 'thread-edit-submit', requestToken: 'req-edit' },
                })}\n\n`
              )
            )
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'finish' })}\n\n`))
            controller.enqueue(encoder.encode('data: [DONE]\n\n'))
            controller.close()
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      )
    )

    await waitFor(() => {
      expect(useChatStore.getState().threads.get('thread-edit-submit')!.status).toBe('idle')
    })

    // 編集送信の計測イベント。sequence_id / message_length / 添付数を送る。
    const editEvent = mockTrackEvent.mock.calls.find(
      (call) => call[0] === 'chat_message_edit_submit'
    )
    expect(editEvent).toBeDefined()
    expect(editEvent![1]).toMatchObject({
      screen_name: 'chat_thread',
      thread_id: 'thread-edit-submit',
      message_id: 'u-1',
      sequence_id: 'seq-1',
      message_length: 'edited question'.length,
      attached_material_count: 1,
    })
  })

  it('onEditSubmit sends parent {type: root} when editing a first-tier message', async () => {
    useChatStore.getState().setMessages('thread-edit-root', [
      {
        id: 'u-1',
        role: 'user',
        content: 'first question',
        timestamp: 1000,
        sequenceId: 'seq-root',
        parentSequenceId: null,
      },
    ])

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      return new Promise<Response>(() => {
        // ストリームは解決しない（送信ボディだけ検証）
      })
    })

    renderChatPage('thread-edit-root')

    await waitFor(() => {
      expect(screen.getByText('first question')).toBeInTheDocument()
    })

    expect(lastChatScreenProps.onStartEditMessage).toBeDefined()

    const onEditStart = lastChatScreenProps.onStartEditMessage as (messageId: string) => void
    act(() => {
      onEditStart('u-1')
    })
    await waitFor(() => {
      expect(lastChatScreenProps.editingMessageId).toBe('u-1')
    })

    const onEditDraftChange = lastChatScreenProps.onEditDraftChange as (value: string) => void
    act(() => {
      onEditDraftChange('edited first question')
    })
    const onEditSubmit = lastChatScreenProps.onSubmitEdit as () => void
    act(() => {
      onEditSubmit()
    })

    const chatCall = fetchSpy.mock.calls.find((call) => {
      const request = call[0] as Request
      return request.url.includes('/v1/chat')
    })
    expect(chatCall).toBeDefined()
    const body = JSON.parse(await (chatCall![0] as Request).text()) as Record<string, unknown>
    expect(body.parent).toEqual({ type: 'root' })
  })

  it('onEditSubmit is a no-op while the thread is streaming', async () => {
    // sendMessage が no-op でも trackEvent だけ飛ぶ不整合を防ぎ、下書きも消さないことを確かめる
    useChatStore.getState().setMessages('thread-edit-streaming', [
      {
        id: 'u-1',
        role: 'user',
        content: 'original question',
        timestamp: 1000,
        sequenceId: 'seq-1',
        parentSequenceId: 'seq-parent',
      },
    ])
    useChatStore.getState().setThreadStatus('thread-edit-streaming', 'streaming')

    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    renderChatPage('thread-edit-streaming')

    await waitFor(() => {
      expect(screen.getByText('original question')).toBeInTheDocument()
    })

    const onEditStart = lastChatScreenProps.onStartEditMessage as (messageId: string) => void
    act(() => {
      onEditStart('u-1')
    })
    const onEditDraftChange = lastChatScreenProps.onEditDraftChange as (value: string) => void
    act(() => {
      onEditDraftChange('edited question')
    })
    await waitFor(() => {
      expect(lastChatScreenProps.editDraft).toBe('edited question')
    })

    const onEditSubmit = lastChatScreenProps.onSubmitEdit as () => void
    act(() => {
      onEditSubmit()
    })

    // /v1/chat は発行されない
    const chatCall = fetchSpy.mock.calls.find((call) => {
      const request = call[0] as Request
      return request.url.includes('/v1/chat')
    })
    expect(chatCall).toBeUndefined()
    // 編集計測イベントも発火しない
    expect(
      mockTrackEvent.mock.calls.find((call) => call[0] === 'chat_message_edit_submit')
    ).toBeUndefined()
    // 下書きはクリアされない（編集欄が空にならない）
    expect(lastChatScreenProps.editDraft).toBe('edited question')
  })

  it('編集送信が失敗したら編集モードと入力中の編集文が戻る', async () => {
    // 枝のロールバックだけでは書いた編集文を失い、書き直しになる
    useChatStore.getState().setMessages('thread-edit-rollback', [
      {
        id: 'u-1',
        role: 'user',
        content: 'original question',
        timestamp: 1000,
        sequenceId: 'seq-1',
        parentSequenceId: 'seq-parent',
      },
      {
        id: 'a-1',
        role: 'assistant',
        content: 'original answer',
        timestamp: 2000,
        sequenceId: 'seq-1',
        parentSequenceId: 'seq-parent',
      },
    ])

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url.includes('/v1/chat')) return Promise.reject(new Error('network down'))
      return Promise.resolve(
        new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
      )
    })

    renderChatPage('thread-edit-rollback')

    await waitFor(() => {
      expect(screen.getByText('original question')).toBeInTheDocument()
    })

    const onEditStart = lastChatScreenProps.onStartEditMessage as (messageId: string) => void
    act(() => {
      onEditStart('u-1')
    })
    const onEditDraftChange = lastChatScreenProps.onEditDraftChange as (value: string) => void
    act(() => {
      onEditDraftChange('edited question')
    })
    await waitFor(() => {
      expect(lastChatScreenProps.editDraft).toBe('edited question')
    })

    const onEditSubmit = lastChatScreenProps.onSubmitEdit as () => void
    act(() => {
      onEditSubmit()
    })

    await waitFor(() => {
      expect(useChatStore.getState().threads.get('thread-edit-rollback')!.status).toBe('idle')
    })

    // 枝は置換前へ戻る
    expect(
      useChatStore
        .getState()
        .threads.get('thread-edit-rollback')!
        .messages.map((m) => m.content)
    ).toEqual(['original question', 'original answer'])
    // 編集モードが復帰し、書いた編集文がそのまま編集欄に残る（書き直しを強いない）
    await waitFor(() => {
      expect(lastChatScreenProps.editingMessageId).toBe('u-1')
    })
    expect(lastChatScreenProps.editDraft).toBe('edited question')
  })

  it('編集モードが開いたままのスレッドを開き直すと編集欄に本文が入る', async () => {
    // 編集モードはストアに残るがローカル state の下書きはスレッド移動で捨てられるため、本文で補う
    useChatStore.getState().setMessages('thread-edit-reopen', [
      {
        id: 'u-1',
        role: 'user',
        content: 'original question',
        timestamp: 1000,
        sequenceId: 'seq-1',
        parentSequenceId: 'seq-parent',
      },
    ])
    useChatStore.getState().startEditing('thread-edit-reopen', 'u-1')

    renderChatPage('thread-edit-reopen')

    await waitFor(() => {
      expect(lastChatScreenProps.editingMessageId).toBe('u-1')
      expect(lastChatScreenProps.editDraft).toBe('original question')
    })
  })

  it('onVersionSwitch puts sequences/{id}/active and replaces the visible thread path', async () => {
    useChatStore.getState().setMessages('thread-version', [
      {
        id: 'u-1',
        role: 'user',
        content: 'old question',
        timestamp: 1000,
        sequenceId: 'seq-1',
        siblingIndex: 0,
        siblingCount: 2,
        siblingSequenceIds: ['seq-1', 'seq-2'],
      },
      {
        id: 'a-1',
        role: 'assistant',
        content: 'old answer',
        timestamp: 2000,
        sequenceId: 'seq-1',
        siblingIndex: 0,
        siblingCount: 2,
        siblingSequenceIds: ['seq-1', 'seq-2'],
      },
    ])

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const request = input as Request
      if (request.url.includes('/sequences/') && request.url.includes('/active')) {
        return new Response(null, { status: 204 })
      }
      if (request.url.includes('/v1/threads/thread-version')) {
        return new Response(
          JSON.stringify({
            id: 'thread-version',
            title: 'versioned',
            current_leaf_sequence_id: 'seq-2',
            messages: [
              {
                id: 'u-2',
                role: 'user',
                content: 'new question',
                citations: [],
                references: [],
                trace_steps: [],
                sent_at: '2026-01-01T00:00:00Z',
                feedback: null,
                sequence_id: 'seq-2',
                parent_sequence_id: null,
                sibling_index: 1,
                sibling_count: 2,
                sibling_ids: ['seq-1', 'seq-2'],
              },
              {
                id: 'a-2',
                role: 'assistant',
                content: 'new answer',
                citations: [],
                references: [],
                trace_steps: [],
                sent_at: '2026-01-01T00:00:01Z',
                feedback: null,
                sequence_id: 'seq-2',
                parent_sequence_id: null,
                sibling_index: 1,
                sibling_count: 2,
                sibling_ids: ['seq-1', 'seq-2'],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      return new Response(JSON.stringify(null), { status: 200 })
    })

    renderChatPage('thread-version')

    await waitFor(() => {
      expect(screen.getByText('old question')).toBeInTheDocument()
    })

    const onVersionSwitch = lastChatScreenProps.onSwitchVersion as (
      messageId: string,
      direction: 'prev' | 'next'
    ) => Promise<void>
    await act(async () => {
      await onVersionSwitch('u-1', 'next')
    })

    const setActiveCall = fetchSpy.mock.calls.find((call) => {
      const request = call[0] as Request
      return request.url.includes('/sequences/') && request.url.includes('/active')
    })
    expect(setActiveCall).toBeDefined()
    const setActiveRequest = setActiveCall![0] as Request
    expect(setActiveRequest.method).toBe('PUT')
    // 切替先 sequence ID は body ではなく path に載る
    expect(setActiveRequest.url).toContain('/v1/threads/thread-version/sequences/seq-2/active')

    await waitFor(() => {
      const entry = useChatStore.getState().threads.get('thread-version')!
      expect(entry.currentLeafSequenceId).toBe('seq-2')
      expect(entry.messages.map((m) => m.content)).toEqual(['new question', 'new answer'])
    })
  })

  it('onVersionSwitch ignores repeat clicks while a switch is in flight', async () => {
    useChatStore.getState().setMessages('thread-version-burst', [
      {
        id: 'u-1',
        role: 'user',
        content: 'old question',
        timestamp: 1000,
        sequenceId: 'seq-1',
        siblingIndex: 0,
        siblingCount: 3,
        siblingSequenceIds: ['seq-1', 'seq-2', 'seq-3'],
      },
    ])

    let releasePut!: () => void
    const putReleased = new Promise<void>((resolve) => {
      releasePut = resolve
    })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const request = input as Request
      if (request.url.includes('/sequences/') && request.url.includes('/active')) {
        await putReleased
        return new Response(null, { status: 204 })
      }
      return new Response(
        JSON.stringify({
          id: 'thread-version-burst',
          title: 'thread',
          current_leaf_sequence_id: 'seq-2',
          messages: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    })

    renderChatPage('thread-version-burst')

    await waitFor(() => {
      expect(screen.getByText('old question')).toBeInTheDocument()
    })

    const onVersionSwitch = lastChatScreenProps.onSwitchVersion as (
      messageId: string,
      direction: 'prev' | 'next'
    ) => Promise<void>

    let switches!: Promise<void[]>
    act(() => {
      switches = Promise.all([onVersionSwitch('u-1', 'next'), onVersionSwitch('u-1', 'next')])
    })

    await waitFor(() => {
      expect(lastChatScreenProps.isSwitchingVersion).toBe(true)
    })

    await act(async () => {
      releasePut()
      await switches
    })

    const putCalls = fetchSpy.mock.calls.filter((call) => {
      const request = call[0] as Request
      return request.url.includes('/sequences/') && request.url.includes('/active')
    })
    expect(putCalls).toHaveLength(1)
    expect(lastChatScreenProps.isSwitchingVersion).toBe(false)
  })

  it('バージョン切替中は通常メッセージを送信しない', async () => {
    useChatStore.getState().setMessages('thread-version-send', [
      {
        id: 'u-1',
        role: 'user',
        content: 'old question',
        timestamp: 1000,
        sequenceId: 'seq-1',
        siblingIndex: 0,
        siblingCount: 2,
        siblingSequenceIds: ['seq-1', 'seq-2'],
      },
    ])

    let releasePut!: () => void
    const putReleased = new Promise<void>((resolve) => {
      releasePut = resolve
    })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const request = input as Request
      if (request.url.includes('/sequences/') && request.url.includes('/active')) {
        await putReleased
        return new Response(null, { status: 204 })
      }
      return new Response(
        JSON.stringify({
          id: 'thread-version-send',
          title: 'thread',
          current_leaf_sequence_id: 'seq-2',
          messages: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    })

    renderChatPage('thread-version-send')
    await waitFor(() => expect(screen.getByText('old question')).toBeInTheDocument())

    const onVersionSwitch = lastChatScreenProps.onSwitchVersion as (
      messageId: string,
      direction: 'prev' | 'next'
    ) => Promise<void>
    let switching!: Promise<void>
    act(() => {
      switching = onVersionSwitch('u-1', 'next')
    })
    await waitFor(() => expect(lastChatScreenProps.isSwitchingVersion).toBe(true))

    act(() => {
      ;(lastChatScreenProps.onInputChange as (value: string) => void)('送信しない下書き')
    })
    act(() => {
      ;(lastChatScreenProps.onSubmit as (text: string) => void)('送信しない下書き')
    })

    expect(fetchSpy.mock.calls.some((call) => (call[0] as Request).url.endsWith('/v1/chat'))).toBe(
      false
    )
    expect(mockTrackEvent).not.toHaveBeenCalledWith('chat_message_send', expect.anything())
    expect(lastChatScreenProps.inputValue).toBe('送信しない下書き')

    await act(async () => {
      releasePut()
      await switching
    })
  })

  it('onVersionSwitch works on the first click even when only serverThread has hydrated the UI', async () => {
    // chatStore が hydrate される前は sibling を解決できず、初回クリックが無反応になっていた
    const threadDetail = (idx: number) => ({
      id: 'thread-server-only',
      title: 'server only',
      current_leaf_sequence_id: idx === 0 ? 'seq-1' : 'seq-2',
      messages: [
        {
          id: 'u-1',
          role: 'user',
          content: idx === 0 ? 'first version' : 'second version',
          citations: [],
          references: [],
          trace_steps: [],
          sent_at: '2026-01-01T00:00:00Z',
          feedback: null,
          sequence_id: idx === 0 ? 'seq-1' : 'seq-2',
          parent_sequence_id: null,
          sibling_index: idx,
          sibling_count: 2,
          sibling_ids: ['seq-1', 'seq-2'],
        },
        {
          id: 'a-1',
          role: 'assistant',
          content: idx === 0 ? 'first answer' : 'second answer',
          citations: [],
          references: [],
          trace_steps: [],
          sent_at: '2026-01-01T00:00:01Z',
          feedback: null,
          sequence_id: idx === 0 ? 'seq-1' : 'seq-2',
          parent_sequence_id: null,
          sibling_index: idx,
          sibling_count: 2,
          sibling_ids: ['seq-1', 'seq-2'],
        },
      ],
    })

    // 初回表示の serverThread は mockApiGet 経由で、現在のバージョンを返す
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/v1/threads/{thread_id}') return Promise.resolve(mockResponse(threadDetail(0)))
      if (url === '/v1/users/me/courses') return Promise.resolve(mockResponse([]))
      if (url === '/v1/threads') return Promise.resolve(mockResponse({ threads: [] }))
      return Promise.resolve(mockResponse(null))
    })

    // バージョン切替の PUT と、切替後の詳細再取得（client.GET）は globalThis.fetch 経由。
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const request = input as Request
      if (request.url.includes('/sequences/') && request.url.includes('/active')) {
        return new Response(null, { status: 204 })
      }
      if (request.url.includes('/v1/threads/thread-server-only')) {
        // 切替後の枝（index 1）を返す
        return new Response(JSON.stringify(threadDetail(1)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify(null), { status: 200 })
    })

    // store は事前投入しない（serverThread のみで UI が描画される状態を作る）
    expect(useChatStore.getState().threads.has('thread-server-only')).toBe(false)

    renderChatPage('thread-server-only')

    await waitFor(() => {
      expect(screen.getByText('first version')).toBeInTheDocument()
    })

    const onVersionSwitch = lastChatScreenProps.onSwitchVersion as (
      messageId: string,
      direction: 'prev' | 'next'
    ) => Promise<void>
    await act(async () => {
      await onVersionSwitch('u-1', 'next')
    })

    // 初回クリックで PUT /sequences/seq-2/active が発行される（no-op にならない）
    const setActiveCall = fetchSpy.mock.calls.find((call) => {
      const request = call[0] as Request
      return request.url.includes('/sequences/') && request.url.includes('/active')
    })
    expect(setActiveCall).toBeDefined()
    expect((setActiveCall![0] as Request).url).toContain(
      '/v1/threads/thread-server-only/sequences/seq-2/active'
    )

    // 切替後の枝に差し替わる
    await waitFor(() => {
      const entry = useChatStore.getState().threads.get('thread-server-only')!
      expect(entry.messages.map((m) => m.content)).toEqual(['second version', 'second answer'])
      expect(entry.currentLeafSequenceId).toBe('seq-2')
    })
  })

  it('onVersionSwitch is rejected while the thread is streaming', async () => {
    // 応答の生成中に差し替えると text-delta が別バージョンへ追記されて壊れる
    useChatStore.getState().setMessages('thread-version-streaming', [
      {
        id: 'u-1',
        role: 'user',
        content: 'question',
        timestamp: 1000,
        sequenceId: 'seq-1',
        siblingIndex: 0,
        siblingCount: 2,
        siblingSequenceIds: ['seq-1', 'seq-2'],
      },
    ])
    useChatStore.getState().setThreadStatus('thread-version-streaming', 'streaming')

    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    renderChatPage('thread-version-streaming')

    await waitFor(() => {
      expect(screen.getByText('question')).toBeInTheDocument()
    })

    const onVersionSwitch = lastChatScreenProps.onSwitchVersion as (
      messageId: string,
      direction: 'prev' | 'next'
    ) => Promise<void>
    await act(async () => {
      await onVersionSwitch('u-1', 'next')
    })

    const setActiveCall = fetchSpy.mock.calls.find((call) => {
      const request = call[0] as Request
      return request.url.includes('/sequences/') && request.url.includes('/active')
    })
    expect(setActiveCall).toBeUndefined()
  })

  it('onVersionSwitch does not call the API when the target index is out of range', async () => {
    // 末尾バージョン（siblingIndex=最後）で next を押しても切替先が無いため PUT を撃たない。
    useChatStore.getState().setMessages('thread-version-boundary', [
      {
        id: 'u-1',
        role: 'user',
        content: 'last version',
        timestamp: 1000,
        sequenceId: 'seq-2',
        siblingIndex: 1,
        siblingCount: 2,
        siblingSequenceIds: ['seq-1', 'seq-2'],
      },
    ])

    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    renderChatPage('thread-version-boundary')

    await waitFor(() => {
      expect(screen.getByText('last version')).toBeInTheDocument()
    })

    const onVersionSwitch = lastChatScreenProps.onSwitchVersion as (
      messageId: string,
      direction: 'prev' | 'next'
    ) => Promise<void>
    await act(async () => {
      await onVersionSwitch('u-1', 'next')
    })

    const setActiveCall = fetchSpy.mock.calls.find((call) => {
      const request = call[0] as Request
      return request.url.includes('/sequences/') && request.url.includes('/active')
    })
    expect(setActiveCall).toBeUndefined()
  })

  it('onVersionSwitch shows an error and keeps the current path when the PUT fails', async () => {
    useChatStore.getState().setMessages('thread-version-fail', [
      {
        id: 'u-1',
        role: 'user',
        content: 'old question',
        timestamp: 1000,
        sequenceId: 'seq-1',
        siblingIndex: 0,
        siblingCount: 2,
        siblingSequenceIds: ['seq-1', 'seq-2'],
      },
    ])

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const request = input as Request
      if (request.url.includes('/sequences/') && request.url.includes('/active')) {
        return new Response(JSON.stringify({ detail: 'error' }), { status: 400 })
      }
      return new Response(JSON.stringify(null), { status: 200 })
    })

    renderChatPage('thread-version-fail')

    await waitFor(() => {
      expect(screen.getByText('old question')).toBeInTheDocument()
    })

    const onVersionSwitch = lastChatScreenProps.onSwitchVersion as (
      messageId: string,
      direction: 'prev' | 'next'
    ) => Promise<void>
    await act(async () => {
      await onVersionSwitch('u-1', 'next')
    })

    await waitFor(() => {
      const operationError = lastChatScreenProps.operationError as { message: string } | null
      expect(operationError?.message).toContain('バージョンの切り替えに失敗しました')
    })
    // 表示中のメッセージは切替前のまま保持される
    const entry = useChatStore.getState().threads.get('thread-version-fail')!
    expect(entry.messages.map((m) => m.content)).toEqual(['old question'])
    expect(entry.versionStateIsStale).toBe(false)
    expect(lastChatScreenProps.isSwitchingVersion).toBe(false)
  })

  it('onVersionSwitch blocks stale-branch actions when the PUT result is unknown', async () => {
    useChatStore.getState().setMessages('thread-version-put-unknown', [
      {
        id: 'u-1',
        role: 'user',
        content: 'old question',
        timestamp: 1000,
        sequenceId: 'seq-1',
        siblingIndex: 0,
        siblingCount: 2,
        siblingSequenceIds: ['seq-1', 'seq-2'],
      },
    ])

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const request = input as Request
      if (request.url.includes('/sequences/') && request.url.includes('/active')) {
        throw new TypeError('connection lost after PUT')
      }
      return new Response(JSON.stringify(null), { status: 200 })
    })

    renderChatPage('thread-version-put-unknown')
    await waitFor(() => {
      expect(screen.getByText('old question')).toBeInTheDocument()
    })

    const onVersionSwitch = lastChatScreenProps.onSwitchVersion as (
      messageId: string,
      direction: 'prev' | 'next'
    ) => Promise<void>
    await act(async () => {
      await onVersionSwitch('u-1', 'next')
    })

    await waitFor(() => {
      const operationError = lastChatScreenProps.operationError as { message: string } | null
      expect(operationError?.message).toContain('ページを再読み込みしてください')
      expect(lastChatScreenProps.isSwitchingVersion).toBe(true)
    })
    expect(
      useChatStore.getState().threads.get('thread-version-put-unknown')?.versionStateIsStale
    ).toBe(true)
  })

  it('onVersionSwitch treats a PUT 5xx response as an unknown result', async () => {
    useChatStore.getState().setMessages('thread-version-put-5xx', [
      {
        id: 'u-1',
        role: 'user',
        content: 'old question',
        timestamp: 1000,
        sequenceId: 'seq-1',
        siblingIndex: 0,
        siblingCount: 2,
        siblingSequenceIds: ['seq-1', 'seq-2'],
      },
    ])

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const request = input as Request
      if (request.url.includes('/sequences/') && request.url.includes('/active')) {
        return new Response(JSON.stringify({ detail: 'gateway timeout' }), { status: 504 })
      }
      return new Response(JSON.stringify(null), { status: 200 })
    })

    renderChatPage('thread-version-put-5xx')
    await waitFor(() => {
      expect(screen.getByText('old question')).toBeInTheDocument()
    })

    const onVersionSwitch = lastChatScreenProps.onSwitchVersion as (
      messageId: string,
      direction: 'prev' | 'next'
    ) => Promise<void>
    await act(async () => {
      await onVersionSwitch('u-1', 'next')
    })

    await waitFor(() => {
      expect(lastChatScreenProps.isSwitchingVersion).toBe(true)
    })
    expect(useChatStore.getState().threads.get('thread-version-put-5xx')?.versionStateIsStale).toBe(
      true
    )
  })

  it('an older thread switch cannot unlock the current thread switch', async () => {
    const resolveSwitch = setupThreadVersionSwitches()

    renderChatPage('thread-version-a')
    await waitFor(() => {
      expect(screen.getByText('thread-version-a question')).toBeInTheDocument()
    })
    const switchA = lastChatScreenProps.onSwitchVersion as (
      messageId: string,
      direction: 'prev' | 'next'
    ) => Promise<void>
    act(() => {
      void switchA('thread-version-a-u-1', 'next')
    })

    act(() => {
      navigateChatPage?.('/chat/thread-version-b')
    })
    await waitFor(() => {
      expect(screen.getByText('thread-version-b question')).toBeInTheDocument()
    })
    const switchB = lastChatScreenProps.onSwitchVersion as (
      messageId: string,
      direction: 'prev' | 'next'
    ) => Promise<void>
    act(() => {
      void switchB('thread-version-b-u-1', 'next')
    })
    await waitFor(() => {
      expect(useChatStore.getState().threads.get('thread-version-b')?.versionSwitchIsPending).toBe(
        true
      )
    })

    await act(async () => {
      resolveSwitch(
        'thread-version-a',
        new Response(JSON.stringify({ detail: 'error' }), { status: 500 })
      )
    })

    expect(useChatStore.getState().threads.get('thread-version-a')?.versionSwitchIsPending).toBe(
      false
    )
    expect(useChatStore.getState().threads.get('thread-version-b')?.versionSwitchIsPending).toBe(
      true
    )
    expect(lastChatScreenProps.isSwitchingVersion).toBe(true)
    expect(lastChatScreenProps.operationError).toBeNull()

    await act(async () => {
      resolveSwitch(
        'thread-version-b',
        new Response(JSON.stringify({ detail: 'error' }), { status: 500 })
      )
    })
    await waitFor(() => {
      expect(useChatStore.getState().threads.get('thread-version-b')?.versionSwitchIsPending).toBe(
        false
      )
    })
  })

  it('releases the current thread lock when its switch finishes after navigating away and back', async () => {
    const resolveSwitch = setupThreadVersionSwitches()

    renderChatPage('thread-version-a')
    await waitFor(() => {
      expect(screen.getByText('thread-version-a question')).toBeInTheDocument()
    })
    const switchA = lastChatScreenProps.onSwitchVersion as (
      messageId: string,
      direction: 'prev' | 'next'
    ) => Promise<void>
    act(() => {
      void switchA('thread-version-a-u-1', 'next')
    })

    act(() => {
      navigateChatPage?.('/chat/thread-version-b')
    })
    await waitFor(() => {
      expect(screen.getByText('thread-version-b question')).toBeInTheDocument()
    })
    act(() => {
      navigateChatPage?.('/chat/thread-version-a')
    })
    await waitFor(() => {
      expect(lastChatScreenProps.isSwitchingVersion).toBe(true)
    })

    await act(async () => {
      resolveSwitch(
        'thread-version-a',
        new Response(JSON.stringify({ detail: 'not found' }), { status: 404 })
      )
    })

    await waitFor(() => {
      expect(useChatStore.getState().threads.get('thread-version-a')?.versionSwitchIsPending).toBe(
        false
      )
      expect(lastChatScreenProps.isSwitchingVersion).toBe(false)
      const operationError = lastChatScreenProps.operationError as { message: string } | null
      expect(operationError?.message).toContain('バージョンの切り替えに失敗しました')
    })

    const switchAAfterReturn = lastChatScreenProps.onSwitchVersion as (
      messageId: string,
      direction: 'prev' | 'next'
    ) => Promise<void>
    act(() => {
      void switchAAfterReturn('thread-version-a-u-1', 'next')
    })
    act(() => {
      navigateChatPage?.('/chat/thread-version-b')
    })
    await waitFor(() => {
      expect(screen.getByText('thread-version-b question')).toBeInTheDocument()
    })
    act(() => {
      navigateChatPage?.('/chat/thread-version-a')
    })
    await waitFor(() => {
      expect(lastChatScreenProps.isSwitchingVersion).toBe(true)
    })

    await act(async () => {
      resolveSwitch(
        'thread-version-a',
        new Response(JSON.stringify({ detail: 'gateway timeout' }), { status: 504 })
      )
    })

    await waitFor(() => {
      expect(useChatStore.getState().threads.get('thread-version-a')?.versionStateIsStale).toBe(
        true
      )
      const operationError = lastChatScreenProps.operationError as { message: string } | null
      expect(operationError?.message).toContain('ページを再読み込みしてください')
    })

    act(() => {
      const operationError = lastChatScreenProps.operationError as {
        onDismiss: () => void
      }
      operationError.onDismiss()
    })
    await waitFor(() => {
      expect(lastChatScreenProps.operationError).toBeNull()
      expect(useChatStore.getState().threads.get('thread-version-a')?.versionStateIsStale).toBe(
        true
      )
      expect(lastChatScreenProps.isSwitchingVersion).toBe(true)
    })
  })

  it('onVersionSwitch explains partial success and blocks stale-branch actions when GET fails after PUT succeeds', async () => {
    useChatStore.getState().setMessages('thread-version-refetch-fail', [
      {
        id: 'u-1',
        role: 'user',
        content: 'old question',
        timestamp: 1000,
        sequenceId: 'seq-1',
        siblingIndex: 0,
        siblingCount: 2,
        siblingSequenceIds: ['seq-1', 'seq-2'],
      },
    ])

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const request = input as Request
      if (request.url.includes('/sequences/') && request.url.includes('/active')) {
        return new Response(null, { status: 204 })
      }
      if (request.url.includes('/v1/threads/thread-version-refetch-fail')) {
        return new Response(JSON.stringify({ detail: 'error' }), { status: 500 })
      }
      return new Response(JSON.stringify(null), { status: 200 })
    })

    const firstView = renderChatPage('thread-version-refetch-fail')

    await waitFor(() => {
      expect(screen.getByText('old question')).toBeInTheDocument()
    })

    const onVersionSwitch = lastChatScreenProps.onSwitchVersion as (
      messageId: string,
      direction: 'prev' | 'next'
    ) => Promise<void>
    await act(async () => {
      await onVersionSwitch('u-1', 'next')
    })

    await waitFor(() => {
      const operationError = lastChatScreenProps.operationError as { message: string } | null
      expect(operationError?.message).toContain('サーバー上のバージョンは切り替わりました')
      expect(operationError?.message).toContain('ページを再読み込みしてください')
      expect(operationError?.message).toContain('再読み込みするまでチャットを操作できません')
    })
    const entry = useChatStore.getState().threads.get('thread-version-refetch-fail')!
    expect(entry.messages.map((m) => m.content)).toEqual(['old question'])
    expect(lastChatScreenProps.isSwitchingVersion).toBe(true)

    act(() => {
      ;(lastChatScreenProps.onSubmit as (text: string) => void)('must not send')
      ;(lastChatScreenProps.onStartEditMessage as (messageId: string) => void)('u-1')
    })
    await act(async () => {
      await onVersionSwitch('u-1', 'next')
    })

    const requests = vi.mocked(globalThis.fetch).mock.calls.map((call) => call[0] as Request)
    expect(requests.filter((request) => request.url.endsWith('/v1/chat'))).toHaveLength(0)
    expect(
      requests.filter(
        (request) => request.url.includes('/sequences/') && request.url.includes('/active')
      )
    ).toHaveLength(1)
    expect(
      useChatStore.getState().threads.get('thread-version-refetch-fail')?.editingMessageId
    ).toBeNull()

    firstView.unmount()
    lastChatScreenProps = {}
    renderChatPage('thread-version-refetch-fail')

    await waitFor(() => {
      expect(screen.getByText('old question')).toBeInTheDocument()
      expect(lastChatScreenProps.isSwitchingVersion).toBe(true)
    })

    const onVersionSwitchAfterRemount = lastChatScreenProps.onSwitchVersion as (
      messageId: string,
      direction: 'prev' | 'next'
    ) => Promise<void>
    act(() => {
      ;(lastChatScreenProps.onSubmit as (text: string) => void)('still must not send')
      ;(lastChatScreenProps.onStartEditMessage as (messageId: string) => void)('u-1')
    })
    await act(async () => {
      await onVersionSwitchAfterRemount('u-1', 'next')
    })

    const requestsAfterRemount = vi
      .mocked(globalThis.fetch)
      .mock.calls.map((call) => call[0] as Request)
    expect(requestsAfterRemount.filter((request) => request.url.endsWith('/v1/chat'))).toHaveLength(
      0
    )
    expect(
      requestsAfterRemount.filter(
        (request) => request.url.includes('/sequences/') && request.url.includes('/active')
      )
    ).toHaveLength(1)
    expect(
      useChatStore.getState().threads.get('thread-version-refetch-fail')?.editingMessageId
    ).toBeNull()
  })

  it('sequenceId がない編集対象ではエラーを表示して送信しない', async () => {
    useChatStore
      .getState()
      .setMessages('thread-edit-no-seq', [
        { id: 'u-1', role: 'user', content: 'question', timestamp: 1000 },
      ])

    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    renderChatPage('thread-edit-no-seq')

    await waitFor(() => {
      expect(screen.getByText('question')).toBeInTheDocument()
    })

    const onEditStart = lastChatScreenProps.onStartEditMessage as (messageId: string) => void
    act(() => {
      onEditStart('u-1')
    })
    await waitFor(() => {
      expect(lastChatScreenProps.editingMessageId).toBe('u-1')
    })

    const onEditDraftChange = lastChatScreenProps.onEditDraftChange as (value: string) => void
    act(() => {
      onEditDraftChange('edited')
    })

    const onEditSubmit = lastChatScreenProps.onSubmitEdit as () => void
    act(() => {
      onEditSubmit()
    })

    const chatCall = fetchSpy.mock.calls.find((call) => {
      const request = call[0] as Request
      return request.url.includes('/v1/chat')
    })
    expect(chatCall).toBeUndefined()
    await waitFor(() => {
      const operationError = lastChatScreenProps.operationError as { message: string } | null
      expect(operationError?.message).toContain('このメッセージは編集できません')
    })
  })

  it('スコープなしの場合「すべてのコース」が表示される', async () => {
    useChatStore
      .getState()
      .setMessages('thread-noscope', [
        { id: 'msg-1', role: 'user', content: 'no scope', timestamp: 1000 },
      ])

    renderChatPage('thread-noscope')

    await waitFor(() => {
      expect(screen.getByTestId('scope-label')).toHaveTextContent('すべてのコース')
    })
  })

  it('スコープ更新中は送信がブロックされる', async () => {
    // PATCH を遅延させる Promise を用意
    let resolvePatch!: () => void
    const patchPromise = new Promise<void>((resolve) => {
      resolvePatch = resolve
    })

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : (input as Request).url
      if (url.includes('/v1/threads/thread-block') && !url.includes('?')) {
        await patchPromise
        return new Response(null, { status: 204 })
      }
      return new Response(JSON.stringify(null), { status: 200 })
    })

    useChatStore
      .getState()
      .setMessages('thread-block', [
        { id: 'msg-1', role: 'user', content: 'test', timestamp: 1000 },
      ])

    renderChatPage('thread-block')

    await waitFor(() => {
      expect(screen.getByText('test')).toBeInTheDocument()
    })

    // スコープ変更を開始（PATCHは未完了）
    const onCourseClick = lastChatScreenProps.onCourseClick as (slug: string) => void
    await act(async () => {
      onCourseClick('llm-2026s')
    })
    // isScopePending が true になるまで待つ
    await waitFor(() => {
      // re-render 後の props を取得するため snapshot を待つ
    })

    // PATCH進行中 → onSubmit を呼んでもガードされることを確認
    const onSubmit = lastChatScreenProps.onSubmit as (text: string) => void
    act(() => {
      onSubmit('送信テスト')
    })

    // PATCH中なので送信されず、fetch に POST /v1/chat が呼ばれていないことを確認
    const chatPostCalls = fetchSpy.mock.calls.filter((call) => {
      const url = typeof call[0] === 'string' ? call[0] : (call[0] as Request).url
      return url.includes('/v1/chat')
    })
    expect(chatPostCalls).toHaveLength(0)

    // PATCHを完了させる
    resolvePatch()
    await waitFor(() => {
      expect(lastChatScreenProps.isLoading).toBe(false)
    })

    fetchSpy.mockRestore()
  })

  it('PATCH失敗時にスコープが元に戻る', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : (input as Request).url
      if (url.includes('/v1/threads/') && !url.includes('/v1/threads?')) {
        // PATCH: 失敗させる
        return new Response('Internal Server Error', { status: 500 })
      }
      return new Response(JSON.stringify(null), { status: 200 })
    })

    useChatStore
      .getState()
      .setMessages('thread-rollback', [
        { id: 'msg-1', role: 'user', content: 'test', timestamp: 1000 },
      ])
    useChatStore.getState().setScope('thread-rollback', {
      type: 'course',
      courseSlug: 'original-course',
      label: '元のコース',
    })

    renderChatPage('thread-rollback')

    await waitFor(() => {
      expect(screen.getByTestId('scope-label')).toHaveTextContent('元のコース')
    })

    // スコープ変更を試みる（PATCH は失敗する）
    const onCourseClick = lastChatScreenProps.onCourseClick as (slug: string) => void
    onCourseClick('llm-2026s')

    // PATCH 失敗後、スコープが元に戻ることを確認
    await waitFor(() => {
      const scope = useChatStore.getState().threads.get('thread-rollback')?.scope
      expect(scope?.courseSlug).toBe('original-course')
    })

    fetchSpy.mockRestore()
  })

  it('ensureStoreThread で citations がストアに引き継がれる', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : (input as Request).url
      if (url.includes('/v1/threads/thread-cite') && !url.includes('?')) {
        // PATCH: 成功
        return new Response(null, { status: 204 })
      }
      return new Response(JSON.stringify(null), { status: 200 })
    })

    mockApiGet.mockImplementation((url: string) => {
      if (url === '/v1/threads/{thread_id}') {
        return Promise.resolve(
          mockResponse({
            id: 'thread-cite',
            title: 'テスト',
            messages: [
              {
                id: 'msg-1',
                role: 'user',
                content: '質問',
                citations: [],
                references: [],
                sent_at: '2026-01-01T00:00:00Z',
              },
              {
                id: 'msg-2',
                role: 'assistant',
                content: '回答',
                citations: [
                  {
                    source_type: 'material',
                    media_type: 'pdf',
                    title: 'スライド1',
                    excerpt: '抜粋テキスト',
                    material_id: 'mat-1',
                    page_number: 3,
                  },
                ],
                references: [],
                sent_at: '2026-01-01T00:00:01Z',
              },
            ],
          })
        )
      }
      if (url === '/v1/users/me/courses') {
        return Promise.resolve(
          mockResponse([
            {
              slug: 'llm-2026s',
              title: 'LLM講座',
              lectures: [{ slug: 'lec-01', title: '第1回' }],
            },
          ])
        )
      }
      if (url === '/v1/threads') return Promise.resolve(mockResponse({ threads: [] }))
      return Promise.resolve(mockResponse(null))
    })

    renderChatPage('thread-cite')

    // サーバーデータが表示されるまで待つ
    await waitFor(() => {
      expect(screen.getByText('回答')).toBeInTheDocument()
    })

    // スコープ変更で ensureStoreThread() を発火
    const onCourseClick = lastChatScreenProps.onCourseClick as (slug: string) => void
    await act(async () => {
      onCourseClick('llm-2026s')
    })

    // ストアに hydrate されたメッセージの citations を検証
    const storeThread = useChatStore.getState().threads.get('thread-cite')
    expect(storeThread).toBeDefined()
    const assistantMsg = storeThread!.messages.find((m) => m.id === 'msg-2')
    expect(assistantMsg?.citations).toHaveLength(1)
    expect(assistantMsg!.citations![0]).toEqual({
      sourceType: 'material',
      mediaType: 'pdf',
      title: 'スライド1',
      excerpt: '抜粋テキスト',
      materialId: 'mat-1',
      pageNumber: 3,
    })

    fetchSpy.mockRestore()
  })

  it('引用元クリックでプレビューモーダルが表示・閉じられる', async () => {
    useChatStore
      .getState()
      .setMessages('thread-preview', [
        { id: 'msg-1', role: 'user', content: 'hello', timestamp: 1000 },
      ])

    renderChatPage('thread-preview')

    await waitFor(() => {
      expect(screen.getByText('hello')).toBeInTheDocument()
    })

    // onCitationClick を呼び出してモーダルを開く
    const onCitationClick = lastChatScreenProps.onCitationClick as (source: {
      title: string
      excerpt: string
      materialId: string
      pageNumber?: number
    }) => void
    act(() => {
      onCitationClick({
        title: 'テスト教材',
        excerpt: '引用テキスト',
        materialId: 'mat-1',
        pageNumber: 5,
      })
    })

    // モーダルにタイトルと excerpt が表示される
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument()
    })
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('テスト教材')).toBeInTheDocument()
    expect(within(dialog).getByText('引用テキスト')).toBeInTheDocument()
    expect(within(dialog).getByTestId('material-preview')).toBeInTheDocument()
  })

  it('初回フィードバック送信: SSE で配信された messageId を用いてフィードバックが成功する', async () => {
    // 初回の 404 の再発を防ぐため、thread の refetch なしで DB と同じ messageId を使うことを確かめる
    const sseMessageId = '11111111-2222-3333-4444-555555555555'
    const serverThreadId = '99999999-aaaa-bbbb-cccc-dddddddddddd'

    function encode(event: unknown) {
      return `data: ${JSON.stringify(event)}\n\n`
    }

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : (input as Request).url
      const method = typeof input === 'string' ? 'GET' : (input as Request).method

      if (url.includes('/v1/chat') && method === 'POST') {
        const encoder = new TextEncoder()
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(encode({ type: 'start', messageId: sseMessageId })))
            controller.enqueue(
              encoder.encode(
                encode({
                  type: 'data-thread',
                  data: { threadId: serverThreadId, requestToken: 'req-initial' },
                })
              )
            )
            controller.enqueue(encoder.encode(encode({ type: 'start-step' })))
            controller.enqueue(encoder.encode(encode({ type: 'text-start', id: 'tp-1' })))
            controller.enqueue(
              encoder.encode(encode({ type: 'text-delta', id: 'tp-1', delta: '回答本文' }))
            )
            controller.enqueue(encoder.encode(encode({ type: 'text-end', id: 'tp-1' })))
            controller.enqueue(encoder.encode(encode({ type: 'finish-step' })))
            controller.enqueue(encoder.encode(encode({ type: 'finish', reason: 'stop' })))
            controller.enqueue(encoder.encode('data: [DONE]\n\n'))
            controller.close()
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        })
      }

      if (url.includes(`/v1/messages/${sseMessageId}/feedback`) && method === 'PUT') {
        return new Response(null, { status: 204 })
      }

      const threadDetailPattern = new RegExp(`/v1/threads/${serverThreadId}(?:[/?].*)?$`)
      if (threadDetailPattern.test(url)) {
        throw new Error(`thread detail refetch は行わずに feedback できるべき: ${url}`)
      }

      return new Response(JSON.stringify(null), { status: 200 })
    })

    useChatStore.setState({ threads: new Map() })
    useChatStore
      .getState()
      .setMessages(serverThreadId, [
        { id: 'user-msg-1', role: 'user', content: '質問文', timestamp: Date.now() },
      ])

    renderChatPage(serverThreadId)

    await waitFor(() => {
      expect(screen.getByText('質問文')).toBeInTheDocument()
    })

    // ChatPage 経由で sendMessage を走らせ、SSE を流す
    const onSubmit = lastChatScreenProps.onSubmit as (text: string) => void
    await act(async () => {
      onSubmit('続けて質問')
    })

    // ストリーム完了 → assistant message.id == sseMessageId であること
    await waitFor(() => {
      const entry = useChatStore.getState().threads.get(serverThreadId)
      const assistant = entry?.messages.find((m) => m.role === 'assistant')
      expect(assistant?.id).toBe(sseMessageId)
    })

    // Good ボタン相当（onFeedback コールバック）を呼ぶ
    const onFeedback = lastChatScreenProps.onFeedback as (
      messageId: string,
      next: 'good' | 'bad' | null
    ) => Promise<void>
    await act(async () => {
      await onFeedback(sseMessageId, 'good')
    })

    // PUT /v1/messages/{sseMessageId}/feedback が呼ばれたこと
    const putCalls = fetchSpy.mock.calls.filter((call) => {
      const url = typeof call[0] === 'string' ? call[0] : (call[0] as Request).url
      const method = typeof call[0] === 'string' ? 'GET' : (call[0] as Request).method
      return url.includes(`/v1/messages/${sseMessageId}/feedback`) && method === 'PUT'
    })
    expect(putCalls.length).toBeGreaterThanOrEqual(1)

    // ストアの feedback が 'good' に更新されている
    const storeEntry = useChatStore.getState().threads.get(serverThreadId)!
    const assistantMsg = storeEntry.messages.find((m) => m.role === 'assistant')
    expect(assistantMsg?.feedback).toBe('good')

    fetchSpy.mockRestore()
  })

  it('onFeedback: PUT 成功時にストアが更新される', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : (input as Request).url
      if (url.includes('/v1/messages/msg-2/feedback')) {
        return new Response(null, { status: 204 })
      }
      return new Response(JSON.stringify(null), { status: 200 })
    })

    useChatStore.getState().setMessages('thread-fb', [
      { id: 'msg-1', role: 'user', content: '質問', timestamp: 1000 },
      { id: 'msg-2', role: 'assistant', content: '回答', timestamp: 2000, feedback: null },
    ])

    renderChatPage('thread-fb')

    await waitFor(() => {
      expect(screen.getByText('回答')).toBeInTheDocument()
    })

    const onFeedback = lastChatScreenProps.onFeedback as (
      messageId: string,
      next: 'good' | 'bad' | null
    ) => Promise<void>

    await act(async () => {
      await onFeedback('msg-2', 'good')
    })

    expect(useChatStore.getState().threads.get('thread-fb')!.messages[1].feedback).toBe('good')

    const putCalls = fetchSpy.mock.calls.filter((call) => {
      const url = typeof call[0] === 'string' ? call[0] : (call[0] as Request).url
      return url.includes('/v1/messages/msg-2/feedback')
    })
    expect(putCalls.length).toBeGreaterThanOrEqual(1)

    fetchSpy.mockRestore()
  })

  it('onFeedback: 失敗時にストアの feedback がロールバックされる', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : (input as Request).url
      if (url.includes('/v1/messages/msg-2/feedback')) {
        return new Response('Internal Server Error', { status: 500 })
      }
      return new Response(JSON.stringify(null), { status: 200 })
    })

    useChatStore.getState().setMessages('thread-fb-rb', [
      { id: 'msg-1', role: 'user', content: '質問', timestamp: 1000 },
      { id: 'msg-2', role: 'assistant', content: '回答', timestamp: 2000, feedback: null },
    ])

    renderChatPage('thread-fb-rb')

    await waitFor(() => {
      expect(screen.getByText('回答')).toBeInTheDocument()
    })

    const onFeedback = lastChatScreenProps.onFeedback as (
      messageId: string,
      next: 'good' | 'bad' | null
    ) => Promise<void>

    await act(async () => {
      await onFeedback('msg-2', 'good')
    })

    // ロールバック後、feedback は null に戻る
    expect(useChatStore.getState().threads.get('thread-fb-rb')!.messages[1].feedback).toBeNull()

    fetchSpy.mockRestore()
  })

  it('onFeedback: DELETE(null) で未指定状態に戻せる', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : (input as Request).url
      const method = typeof input === 'string' ? 'GET' : (input as Request).method
      if (url.includes('/v1/messages/msg-2/feedback') && method === 'DELETE') {
        return new Response(null, { status: 204 })
      }
      return new Response(JSON.stringify(null), { status: 200 })
    })

    useChatStore.getState().setMessages('thread-fb-del', [
      { id: 'msg-1', role: 'user', content: '質問', timestamp: 1000 },
      { id: 'msg-2', role: 'assistant', content: '回答', timestamp: 2000, feedback: 'good' },
    ])

    renderChatPage('thread-fb-del')

    await waitFor(() => {
      expect(screen.getByText('回答')).toBeInTheDocument()
    })

    const onFeedback = lastChatScreenProps.onFeedback as (
      messageId: string,
      next: 'good' | 'bad' | null
    ) => Promise<void>

    await act(async () => {
      await onFeedback('msg-2', null)
    })

    expect(useChatStore.getState().threads.get('thread-fb-del')!.messages[1].feedback).toBeNull()
    fetchSpy.mockRestore()
  })

  it('onFeedback: SSE エラーはバナー、feedback エラーはダイアログへ分ける', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : (input as Request).url
      if (url.includes('/v1/messages/msg-2/feedback')) {
        return new Response('Internal Server Error', { status: 500 })
      }
      return new Response(JSON.stringify(null), { status: 200 })
    })

    useChatStore.getState().setMessages('thread-combined-error', [
      { id: 'msg-1', role: 'user', content: '質問', timestamp: 1000 },
      { id: 'msg-2', role: 'assistant', content: '回答', timestamp: 2000, feedback: null },
    ])
    useChatStore.getState().setThreadError('thread-combined-error', 'SSE エラー')

    renderChatPage('thread-combined-error')

    await waitFor(() => {
      expect(screen.getByText('回答')).toBeInTheDocument()
    })

    const onFeedback = lastChatScreenProps.onFeedback as (
      messageId: string,
      next: 'good' | 'bad' | null
    ) => Promise<void>

    await act(async () => {
      await onFeedback('msg-2', 'good')
    })

    await waitFor(() => {
      expect(lastChatScreenProps.error).toBe('SSE エラー')
      expect(lastChatScreenProps.operationError).toMatchObject({
        message: expect.stringContaining('フィードバックの保存に失敗しました'),
      })
    })

    fetchSpy.mockRestore()
  })

  describe('アナリティクス', () => {
    it('既存スレッドへの送信で chat_message_send イベント(existing)を送信する', async () => {
      useChatStore
        .getState()
        .setMessages('thread-analytics', [
          { id: 'msg-1', role: 'user', content: 'テスト', timestamp: 1000 },
        ])
      useChatStore.getState().setScope('thread-analytics', {
        type: 'course',
        courseSlug: 'llm-2026s',
        label: 'LLM講座',
      })

      renderChatPage('thread-analytics')

      await waitFor(() => {
        expect(screen.getByText('テスト')).toBeInTheDocument()
      })

      const onSubmit = lastChatScreenProps.onSubmit as (text: string) => void
      act(() => {
        onSubmit('こんにちは')
      })

      expect(mockTrackEvent).toHaveBeenCalledWith('chat_message_send', {
        screen_name: 'chat_thread',
        thread_kind: 'existing',
        thread_id: 'thread-analytics',
        scope_type: 'course',
        course_slug: 'llm-2026s',
        attached_material_count: 0,
        message_length: 5,
      })

      // course スコープのため lecture_slug は送信しない
      const call = mockTrackEvent.mock.calls.find(
        ([name]: [string]) => name === 'chat_message_send'
      )!
      const params = call[1] as Record<string, unknown>
      expect(Object.keys(params)).not.toContain('lecture_slug')
    })

    it('スコープなしの既存スレッド送信で scope_type が none になる', async () => {
      useChatStore
        .getState()
        .setMessages('thread-noscope-analytics', [
          { id: 'msg-1', role: 'user', content: 'test', timestamp: 1000 },
        ])

      renderChatPage('thread-noscope-analytics')

      await waitFor(() => {
        expect(screen.getByText('test')).toBeInTheDocument()
      })

      const onSubmit = lastChatScreenProps.onSubmit as (text: string) => void
      act(() => {
        onSubmit('メッセージ')
      })

      const call = mockTrackEvent.mock.calls.find(
        ([name]: [string]) => name === 'chat_message_send'
      )
      expect(call).toBeDefined()
      expect(call[1]).toMatchObject({
        thread_kind: 'existing',
        scope_type: 'none',
      })
    })
  })

  it('coursesデータがスコープPopover用にChatScreenに渡される', async () => {
    useChatStore
      .getState()
      .setMessages('thread-courses', [
        { id: 'msg-1', role: 'user', content: 'test', timestamp: 1000 },
      ])

    renderChatPage('thread-courses')

    await waitFor(() => {
      expect(screen.getByText('test')).toBeInTheDocument()
    })

    // useQuery は非同期なので courses が渡されるまで待つ
    await waitFor(() => {
      const courses = lastChatScreenProps.courses as Array<{
        slug: string
        title: string
        lectures: unknown[]
      }>
      expect(courses).toHaveLength(1)
      expect(courses[0].slug).toBe('llm-2026s')
      expect(courses[0].lectures).toHaveLength(1)
    })
  })

  describe('講師への質問（Story 1）', () => {
    type InstructorQuestionConfig = {
      canAskInstructor: boolean
      disabledReason?: string
      submitted?: boolean
      onSubmit: (messageId: string, questionText: string) => Promise<void>
    }

    it('送信すると確認ビューになり、タイムラインにステータス行が出て再送信できなくなる', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : (input as Request).url
        if (url.includes('/instructor-questions')) {
          return new Response(
            JSON.stringify({
              instructor_question: {
                id: 'iq-1',
                status: 'open',
                scope: { type: 'course', course_slug: 'llm-2026s' },
                question_text: '講師に確認したいです',
                answer_text: null,
                asked_at: '2026-01-01T00:00:05Z',
                answered_at: null,
                answer_read_at: null,
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } }
          )
        }
        return new Response(JSON.stringify(null), { status: 200 })
      })

      useChatStore.getState().setMessages('thread-iq', [
        { id: 'msg-1', role: 'user', content: '質問', timestamp: 1000 },
        { id: 'msg-2', role: 'assistant', content: '回答', timestamp: 2000, feedback: null },
      ])
      useChatStore
        .getState()
        .setScope('thread-iq', { type: 'course', courseSlug: 'llm-2026s', label: 'LLM講座' })

      renderChatPage('thread-iq')
      await waitFor(() => expect(screen.getByText('回答')).toBeInTheDocument())
      // コース詳細が有効と確認できてボタンが出るのを待つ
      await waitFor(() => expect(lastChatScreenProps.instructorQuestion).toBeDefined())

      const before = lastChatScreenProps.instructorQuestion as InstructorQuestionConfig
      expect(before.canAskInstructor).toBe(true)

      await act(async () => {
        await before.onSubmit('msg-2', '講師に確認したいです')
      })

      // ストアに追加され、確認ビュー + 1スレッド1オープンで送信不可になる
      expect(useChatStore.getState().threads.get('thread-iq')!.instructorQuestions).toHaveLength(1)
      const after = lastChatScreenProps.instructorQuestion as InstructorQuestionConfig
      expect(after.submitted).toBe(true)
      expect(after.canAskInstructor).toBe(false)

      // タイムラインに「送りました」ステータス行が差し込まれる
      const messages = lastChatScreenProps.messages as Array<{ role: string }>
      expect(messages.some((m) => m.role === 'instructor_question_status')).toBe(true)

      // 送信 API が呼ばれている
      const postCalls = fetchSpy.mock.calls.filter((call) => {
        const url = typeof call[0] === 'string' ? call[0] : (call[0] as Request).url
        return url.includes('/instructor-questions')
      })
      expect(postCalls.length).toBe(1)

      fetchSpy.mockRestore()
    })

    it('スコープ未設定のスレッドでは送信できず、理由が示される', async () => {
      useChatStore
        .getState()
        .setMessages('thread-noscope', [
          { id: 'msg-2', role: 'assistant', content: '回答', timestamp: 2000, feedback: null },
        ])
      // scope は null のまま

      renderChatPage('thread-noscope')
      await waitFor(() => expect(screen.getByText('回答')).toBeInTheDocument())

      const iq = lastChatScreenProps.instructorQuestion as InstructorQuestionConfig
      expect(iq.canAskInstructor).toBe(false)
      expect(iq.disabledReason).toBeTruthy()
    })

    it('既にオープンな質問があると送信できず、ステータス行が出る', async () => {
      mockApiGet.mockImplementation((url: string) => {
        if (url === '/v1/threads/{thread_id}') {
          return Promise.resolve(
            mockResponse({
              id: 'thread-open',
              title: 'テスト',
              scope: { type: 'course', course_slug: 'llm-2026s' },
              messages: [
                {
                  id: 'msg-2',
                  role: 'assistant',
                  content: '回答です',
                  citations: [],
                  references: [],
                  sent_at: '2026-01-01T00:00:01Z',
                },
              ],
              instructor_questions: [
                {
                  id: 'iq-existing',
                  status: 'open',
                  scope: { type: 'course', course_slug: 'llm-2026s' },
                  question_text: '前の質問',
                  answer_text: null,
                  asked_at: '2026-01-01T00:00:02Z',
                  answered_at: null,
                  answer_read_at: null,
                },
              ],
            })
          )
        }
        if (url === '/v1/courses/{course_slug}') {
          return Promise.resolve(
            mockResponse({
              slug: 'llm-2026s',
              title: 'LLM講座',
              start_date: null,
              instructor_question_enabled: true,
            })
          )
        }
        if (url === '/v1/users/me/courses') {
          return Promise.resolve(
            mockResponse([{ slug: 'llm-2026s', title: 'LLM講座', lectures: [] }])
          )
        }
        if (url === '/v1/threads') return Promise.resolve(mockResponse({ threads: [] }))
        return Promise.resolve(mockResponse(null))
      })

      renderChatPage('thread-open')
      await waitFor(() => expect(screen.getByText('回答です')).toBeInTheDocument())
      // コース詳細が有効と確認できてボタンが出るのを待つ（オープンな質問があるので送信は不可）
      await waitFor(() => expect(lastChatScreenProps.instructorQuestion).toBeDefined())

      const iq = lastChatScreenProps.instructorQuestion as InstructorQuestionConfig
      expect(iq.canAskInstructor).toBe(false)
      expect(iq.disabledReason).toBeTruthy()

      const messages = lastChatScreenProps.messages as Array<{ role: string }>
      expect(messages.some((m) => m.role === 'instructor_question_status')).toBe(true)
    })

    it('講師への質問が無効なコースのスコープではボタンを出さない', async () => {
      mockApiGet.mockImplementation((url: string) => {
        if (url === '/v1/courses/{course_slug}') {
          return Promise.resolve(
            mockResponse({
              slug: 'llm-2026s',
              title: 'LLM講座',
              start_date: null,
              instructor_question_enabled: false,
            })
          )
        }
        if (url === '/v1/users/me/courses') {
          return Promise.resolve(
            mockResponse([{ slug: 'llm-2026s', title: 'LLM講座', lectures: [] }])
          )
        }
        if (url === '/v1/threads') return Promise.resolve(mockResponse({ threads: [] }))
        return Promise.resolve(mockResponse(null))
      })

      useChatStore
        .getState()
        .setMessages('thread-disabled', [
          { id: 'msg-2', role: 'assistant', content: '回答', timestamp: 2000, feedback: null },
        ])
      useChatStore
        .getState()
        .setScope('thread-disabled', { type: 'course', courseSlug: 'llm-2026s', label: 'LLM講座' })

      renderChatPage('thread-disabled')
      await waitFor(() => expect(screen.getByText('回答')).toBeInTheDocument())

      // コースが opt-out なら instructorQuestion config 自体を渡さない（ボタン非表示）
      await waitFor(() => {
        expect(lastChatScreenProps.instructorQuestion).toBeUndefined()
      })
    })

    it('回答済みの質問は「送りました」と「届きました」の両方が時系列で出る', async () => {
      mockApiGet.mockImplementation((url: string) => {
        if (url === '/v1/threads/{thread_id}') {
          return Promise.resolve(
            mockResponse({
              id: 'thread-answered',
              title: 'テスト',
              scope: { type: 'course', course_slug: 'llm-2026s' },
              messages: [
                {
                  id: 'msg-2',
                  role: 'assistant',
                  content: '回答です',
                  citations: [],
                  references: [],
                  sent_at: '2026-01-01T00:00:01Z',
                },
              ],
              instructor_questions: [
                {
                  id: 'iq-closed',
                  status: 'closed',
                  scope: { type: 'course', course_slug: 'llm-2026s' },
                  question_text: '質問',
                  answer_text: '講師の回答',
                  asked_at: '2026-01-01T00:00:02Z',
                  answered_at: '2026-01-01T00:00:09Z',
                  answer_read_at: null,
                },
                {
                  id: 'iq-closed-2',
                  status: 'closed',
                  scope: { type: 'course', course_slug: 'llm-2026s' },
                  question_text: '二つ目の質問',
                  answer_text: '二つ目の回答',
                  asked_at: '2026-01-01T00:00:12Z',
                  answered_at: '2026-01-01T00:00:19Z',
                  answer_read_at: null,
                },
              ],
            })
          )
        }
        if (url === '/v1/courses/{course_slug}') {
          return Promise.resolve(
            mockResponse({
              slug: 'llm-2026s',
              title: 'LLM講座',
              start_date: null,
              instructor_question_enabled: true,
            })
          )
        }
        if (url === '/v1/users/me/courses') {
          return Promise.resolve(
            mockResponse([{ slug: 'llm-2026s', title: 'LLM講座', lectures: [] }])
          )
        }
        if (url === '/v1/threads') return Promise.resolve(mockResponse({ threads: [] }))
        return Promise.resolve(mockResponse(null))
      })

      renderChatPage('thread-answered')
      await waitFor(() => expect(screen.getByText('回答です')).toBeInTheDocument())

      const messages = lastChatScreenProps.messages as Array<{
        role: string
        instructorQuestionStatus?: string
      }>
      const statuses = messages
        .filter((m) => m.role === 'instructor_question_status')
        .map((m) => m.instructorQuestionStatus)
      expect(statuses).toContain('sent')
      expect(statuses).toContain('answered')
    })

    it('コース詳細の取得前は送信ボタンを出さず、取得後に有効なら出す', async () => {
      let resolveCourse!: (value: ReturnType<typeof mockResponse>) => void
      const coursePending = new Promise<ReturnType<typeof mockResponse>>((resolve) => {
        resolveCourse = resolve
      })
      mockApiGet.mockImplementation((url: string) => {
        if (url === '/v1/courses/{course_slug}') return coursePending
        if (url === '/v1/users/me/courses') {
          return Promise.resolve(
            mockResponse([{ slug: 'llm-2026s', title: 'LLM講座', lectures: [] }])
          )
        }
        if (url === '/v1/threads') return Promise.resolve(mockResponse({ threads: [] }))
        return Promise.resolve(mockResponse(null))
      })

      useChatStore
        .getState()
        .setMessages('thread-loading', [
          { id: 'msg-2', role: 'assistant', content: '回答', timestamp: 2000, feedback: null },
        ])
      useChatStore
        .getState()
        .setScope('thread-loading', { type: 'course', courseSlug: 'llm-2026s', label: 'LLM講座' })

      renderChatPage('thread-loading')
      await waitFor(() => expect(screen.getByText('回答')).toBeInTheDocument())

      // コース詳細の取得前は許可が未確認なのでボタンを出さない（取得前に送信できる穴を塞ぐ）
      expect(lastChatScreenProps.instructorQuestion).toBeUndefined()

      // 取得後に有効と分かったらボタンが出て送信可能になる
      await act(async () => {
        resolveCourse(
          mockResponse({
            slug: 'llm-2026s',
            title: 'LLM講座',
            start_date: null,
            instructor_question_enabled: true,
          })
        )
      })
      await waitFor(() => {
        const iq = lastChatScreenProps.instructorQuestion as InstructorQuestionConfig | undefined
        expect(iq).toBeDefined()
        expect(iq!.canAskInstructor).toBe(true)
      })
    })
  })

  describe('講師への質問の初回案内（コーチマーク）', () => {
    type CoachmarkConfig = {
      canAskInstructor: boolean
      coachmark?: { onDismiss: () => void }
      onOpenChange: (messageId: string, open: boolean) => void
    }

    const renderWithAnsweredThread = async (threadId: string) => {
      useChatStore.getState().setMessages(threadId, [
        { id: 'msg-1', role: 'user', content: '質問', timestamp: 1000 },
        { id: 'msg-2', role: 'assistant', content: '回答', timestamp: 2000, feedback: null },
      ])
      useChatStore
        .getState()
        .setScope(threadId, { type: 'course', courseSlug: 'llm-2026s', label: 'LLM講座' })
      renderChatPage(threadId)
      await waitFor(() => expect(lastChatScreenProps.instructorQuestion).toBeDefined())
      return () => lastChatScreenProps.instructorQuestion as CoachmarkConfig
    }

    beforeEach(() => {
      useInstructorQuestionCoachmarkStore.setState({ dismissed: false })
    })

    it('まだ一度も閉じていなければ案内を出す', async () => {
      const iq = await renderWithAnsweredThread('thread-cm-1')
      await waitFor(() => expect(iq().canAskInstructor).toBe(true))
      expect(iq().coachmark).toBeDefined()
    })

    it('表示しただけでは閉じた状態にせず、再読み込み相当でも案内を残す', async () => {
      const iq = await renderWithAnsweredThread('thread-cm-revisit')
      await waitFor(() => expect(iq().coachmark).toBeDefined())

      await act(() => useInstructorQuestionCoachmarkStore.persist.rehydrate())

      expect(useInstructorQuestionCoachmarkStore.getState().dismissed).toBe(false)
      expect(iq().coachmark).toBeDefined()
    })

    it('閉じると案内が出なくなる', async () => {
      const iq = await renderWithAnsweredThread('thread-cm-2')
      await waitFor(() => expect(iq().coachmark).toBeDefined())

      act(() => iq().coachmark!.onDismiss())

      await waitFor(() => expect(iq().coachmark).toBeUndefined())
      expect(useInstructorQuestionCoachmarkStore.getState().dismissed).toBe(true)
    })

    it('ボタンを押して送信フォームを開くと案内が出なくなる', async () => {
      const iq = await renderWithAnsweredThread('thread-cm-3')
      await waitFor(() => expect(iq().coachmark).toBeDefined())

      act(() => iq().onOpenChange('msg-2', true))

      await waitFor(() => expect(iq().coachmark).toBeUndefined())
      expect(useInstructorQuestionCoachmarkStore.getState().dismissed).toBe(true)
    })

    it('すでに閉じたことがあるブラウザでは最初から案内を出さない', async () => {
      useInstructorQuestionCoachmarkStore.setState({ dismissed: true })
      const iq = await renderWithAnsweredThread('thread-cm-4')
      await waitFor(() => expect(iq().canAskInstructor).toBe(true))
      expect(iq().coachmark).toBeUndefined()
    })
  })

  describe('講師からの回答の受領（Story 4）', () => {
    type DetailConfig = {
      open: boolean
      onOpen: (id: string) => void
      detail: { id: string; status: string; question: string; answer?: string } | null
    }

    function mockAnsweredThread() {
      mockApiGet.mockImplementation((url: string) => {
        if (url === '/v1/threads/{thread_id}') {
          return Promise.resolve(
            mockResponse({
              id: 'thread-answered',
              title: 'テスト',
              scope: { type: 'course', course_slug: 'llm-2026s' },
              messages: [
                {
                  id: 'msg-2',
                  role: 'assistant',
                  content: '回答です',
                  citations: [],
                  references: [],
                  sent_at: '2026-01-01T00:00:01Z',
                },
              ],
              instructor_questions: [
                {
                  id: 'iq-closed',
                  status: 'closed',
                  scope: { type: 'course', course_slug: 'llm-2026s' },
                  question_text: '質問',
                  answer_text: '講師の回答',
                  asked_at: '2026-01-01T00:00:02Z',
                  answered_at: '2026-01-01T00:00:09Z',
                  answer_read_at: null,
                },
                {
                  id: 'iq-closed-2',
                  status: 'closed',
                  scope: { type: 'course', course_slug: 'llm-2026s' },
                  question_text: '二つ目の質問',
                  answer_text: '二つ目の回答',
                  asked_at: '2026-01-01T00:00:12Z',
                  answered_at: '2026-01-01T00:00:19Z',
                  answer_read_at: null,
                },
              ],
            })
          )
        }
        if (url === '/v1/courses/{course_slug}') {
          return Promise.resolve(
            mockResponse({
              slug: 'llm-2026s',
              title: 'LLM講座',
              start_date: null,
              instructor_question_enabled: true,
            })
          )
        }
        if (url === '/v1/users/me/courses') {
          return Promise.resolve(
            mockResponse([{ slug: 'llm-2026s', title: 'LLM講座', lectures: [] }])
          )
        }
        if (url === '/v1/threads') return Promise.resolve(mockResponse({ threads: [] }))
        return Promise.resolve(mockResponse(null))
      })
    }

    function readCallCount(fetchSpy: ReturnType<typeof vi.spyOn>): number {
      return fetchSpy.mock.calls.filter((call) => {
        const url = typeof call[0] === 'string' ? call[0] : (call[0] as Request).url
        return url.includes('/instructor-questions/iq-closed/read')
      }).length
    }

    it('回答済みの質問の詳細パネルを開くと回答が表示され、既読化APIが呼ばれる', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : (input as Request).url
        if (url.includes('/read')) return new Response(null, { status: 204 })
        return new Response(JSON.stringify(null), { status: 200 })
      })
      mockAnsweredThread()

      renderChatPage('thread-answered')
      await waitFor(() => expect(screen.getByText('回答です')).toBeInTheDocument())
      await waitFor(() => expect(lastChatScreenProps.instructorQuestionDetail).toBeDefined())

      // パネルは初期状態では閉じている（スレッドを開いただけでは既読化しない）
      expect((lastChatScreenProps.instructorQuestionDetail as DetailConfig).open).toBe(false)
      expect(readCallCount(fetchSpy)).toBe(0)

      // ステータス行クリックで詳細パネルを開く
      await act(async () => {
        ;(lastChatScreenProps.instructorQuestionDetail as DetailConfig).onOpen('iq-closed')
      })

      // 質問と回答がセットで表示される
      await waitFor(() => {
        const d = (lastChatScreenProps.instructorQuestionDetail as DetailConfig).detail
        expect(d?.id).toBe('iq-closed')
        expect(d?.status).toBe('answered')
        expect(d?.answer).toBe('講師の回答')
      })

      // 既読化 API が一度呼ばれる
      await waitFor(() => expect(readCallCount(fetchSpy)).toBe(1))

      fetchSpy.mockRestore()
    })

    it('スレッドを開くだけ（パネル未オープン）では既読化APIは呼ばれない', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : (input as Request).url
        if (url.includes('/read')) return new Response(null, { status: 204 })
        return new Response(JSON.stringify(null), { status: 200 })
      })
      mockAnsweredThread()

      renderChatPage('thread-answered')
      await waitFor(() => expect(screen.getByText('回答です')).toBeInTheDocument())
      await waitFor(() => expect(lastChatScreenProps.instructorQuestionDetail).toBeDefined())

      expect(readCallCount(fetchSpy)).toBe(0)

      fetchSpy.mockRestore()
    })

    it('パネルを開いたまま別の質問を開くと選択が切り替わる（URL が SoT）', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : (input as Request).url
        if (url.includes('/read')) return new Response(null, { status: 204 })
        return new Response(JSON.stringify(null), { status: 200 })
      })
      mockAnsweredThread()

      renderChatPage('thread-answered')
      await waitFor(() => expect(screen.getByText('回答です')).toBeInTheDocument())
      await waitFor(() => expect(lastChatScreenProps.instructorQuestionDetail).toBeDefined())

      // 1つ目の質問を開く
      await act(async () => {
        ;(lastChatScreenProps.instructorQuestionDetail as DetailConfig).onOpen('iq-closed')
      })
      await waitFor(() => {
        expect((lastChatScreenProps.instructorQuestionDetail as DetailConfig).detail?.id).toBe(
          'iq-closed'
        )
      })

      // サイドバーから別の質問を選ぶ操作に相当する
      await act(async () => {
        ;(lastChatScreenProps.instructorQuestionDetail as DetailConfig).onOpen('iq-closed-2')
      })
      await waitFor(() => {
        const d = (lastChatScreenProps.instructorQuestionDetail as DetailConfig).detail
        expect(d?.id).toBe('iq-closed-2')
        expect(d?.answer).toBe('二つ目の回答')
      })

      fetchSpy.mockRestore()
    })

    it('ストアに古い未回答が残っていてもサーバの回答済みを反映し既読化する（リロード不要）', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : (input as Request).url
        if (url.includes('/read')) return new Response(null, { status: 204 })
        return new Response(JSON.stringify(null), { status: 200 })
      })
      mockAnsweredThread() // サーバは iq-closed を回答済み（answer_read_at: null）で返す

      // 送信直後の「未回答（open）・回答なし」状態がストアに残っているケースを再現
      useChatStore.getState().hydrateThread(
        'thread-answered',
        [
          {
            id: 'msg-2',
            role: 'assistant',
            content: '回答です',
            timestamp: 1000,
            feedback: null,
          },
        ],
        { type: 'course', courseSlug: 'llm-2026s', label: 'LLM講座' },
        [
          {
            id: 'iq-closed',
            status: 'open',
            questionText: '質問',
            answerText: null,
            askedAt: 2000,
            answeredAt: null,
            answerReadAt: null,
          },
        ]
      )

      renderChatPage('thread-answered')
      await waitFor(() => expect(screen.getByText('回答です')).toBeInTheDocument())
      await waitFor(() => expect(lastChatScreenProps.instructorQuestionDetail).toBeDefined())

      // サーバ反映後にステータス行を開くと、ストアの古い open ではなくサーバの回答済みが出る
      await act(async () => {
        ;(lastChatScreenProps.instructorQuestionDetail as DetailConfig).onOpen('iq-closed')
      })
      await waitFor(() => {
        const d = (lastChatScreenProps.instructorQuestionDetail as DetailConfig).detail
        expect(d?.status).toBe('answered')
        expect(d?.answer).toBe('講師の回答')
      })
      // 既読化 API も呼ばれる（リロード不要で既読になる）
      await waitFor(() => expect(readCallCount(fetchSpy)).toBe(1))

      fetchSpy.mockRestore()
    })
  })

  describe('講義スコープの受付状態による送信制御（Story 6）', () => {
    type IQProps = { canAskInstructor: boolean; disabledReason?: string }

    /** 講義スコープのスレッドを作り renderChatPage する共通セットアップ */
    function setupLectureScope(threadId: string) {
      useChatStore
        .getState()
        .setMessages(threadId, [
          { id: 'msg-1', role: 'assistant', content: '回答', timestamp: 1000, feedback: null },
        ])
      useChatStore.getState().setScope(threadId, {
        type: 'lecture',
        courseSlug: 'llm-2026s',
        lectureSlug: 'lec-01',
        label: '第1回',
      })
      renderChatPage(threadId)
    }

    it('excluded=true の講義スコープでは送信不可、除外理由が表示される', async () => {
      mockApiGet.mockImplementation((url: string) => {
        if (url === '/v1/courses/{course_slug}') {
          return Promise.resolve(
            mockResponse({
              slug: 'llm-2026s',
              title: 'LLM講座',
              start_date: null,
              instructor_question_enabled: true,
            })
          )
        }
        if (url === '/v1/courses/{course_slug}/lectures/{lecture_slug}') {
          return Promise.resolve(
            mockResponse({
              slug: 'lec-01',
              title: '第1回',
              scheduled_at: '2026-04-08T10:00:00+09:00',
              topics: [],
              is_quiz_available: false,
              instructor_question_excluded: true,
              instructor_question_opens_at: null,
              instructor_question_closes_at: null,
            })
          )
        }
        if (url === '/v1/users/me/courses') {
          return Promise.resolve(
            mockResponse([
              {
                slug: 'llm-2026s',
                title: 'LLM講座',
                lectures: [{ slug: 'lec-01', title: '第1回' }],
              },
            ])
          )
        }
        if (url === '/v1/threads') return Promise.resolve(mockResponse({ threads: [] }))
        return Promise.resolve(mockResponse(null))
      })

      setupLectureScope('thread-excluded')
      await waitFor(() => expect(screen.getByText('回答')).toBeInTheDocument())
      // コース詳細と講義詳細の両方が届いてからボタンが確定するのを待つ
      await waitFor(() => expect(lastChatScreenProps.instructorQuestion).toBeDefined())

      const iq = lastChatScreenProps.instructorQuestion as IQProps
      expect(iq.canAskInstructor).toBe(false)
      expect(iq.disabledReason).toBe('この回は講師への質問を受け付けていません')
    })

    it('closes_at が過去の講義スコープでは送信不可、受付期間外の理由が表示される', async () => {
      mockApiGet.mockImplementation((url: string) => {
        if (url === '/v1/courses/{course_slug}') {
          return Promise.resolve(
            mockResponse({
              slug: 'llm-2026s',
              title: 'LLM講座',
              start_date: null,
              instructor_question_enabled: true,
            })
          )
        }
        if (url === '/v1/courses/{course_slug}/lectures/{lecture_slug}') {
          return Promise.resolve(
            mockResponse({
              slug: 'lec-01',
              title: '第1回',
              scheduled_at: '2020-01-01T10:00:00Z',
              topics: [],
              is_quiz_available: false,
              instructor_question_excluded: false,
              instructor_question_opens_at: null,
              instructor_question_closes_at: '2020-01-08T10:00:00Z', // 過去
            })
          )
        }
        if (url === '/v1/users/me/courses') {
          return Promise.resolve(
            mockResponse([
              {
                slug: 'llm-2026s',
                title: 'LLM講座',
                lectures: [{ slug: 'lec-01', title: '第1回' }],
              },
            ])
          )
        }
        if (url === '/v1/threads') return Promise.resolve(mockResponse({ threads: [] }))
        return Promise.resolve(mockResponse(null))
      })

      setupLectureScope('thread-window-closed')
      await waitFor(() => expect(screen.getByText('回答')).toBeInTheDocument())
      await waitFor(() => expect(lastChatScreenProps.instructorQuestion).toBeDefined())

      const iq = lastChatScreenProps.instructorQuestion as IQProps
      expect(iq.canAskInstructor).toBe(false)
      expect(iq.disabledReason).toBe('現在は講師への質問の受付期間外です')
    })

    it('opens_at/closes_at が null かつ window_days も null → 制限なし → 送信可能', async () => {
      mockApiGet.mockImplementation((url: string) => {
        if (url === '/v1/courses/{course_slug}') {
          return Promise.resolve(
            mockResponse({
              slug: 'llm-2026s',
              title: 'LLM講座',
              start_date: null,
              instructor_question_enabled: true,
              instructor_question_window_days: null,
            })
          )
        }
        if (url === '/v1/courses/{course_slug}/lectures/{lecture_slug}') {
          return Promise.resolve(
            mockResponse({
              slug: 'lec-01',
              title: '第1回',
              scheduled_at: '2026-04-08T10:00:00+09:00',
              topics: [],
              is_quiz_available: false,
              instructor_question_excluded: false,
              instructor_question_opens_at: null,
              instructor_question_closes_at: null,
            })
          )
        }
        if (url === '/v1/users/me/courses') {
          return Promise.resolve(
            mockResponse([
              {
                slug: 'llm-2026s',
                title: 'LLM講座',
                lectures: [{ slug: 'lec-01', title: '第1回' }],
              },
            ])
          )
        }
        if (url === '/v1/threads') return Promise.resolve(mockResponse({ threads: [] }))
        return Promise.resolve(mockResponse(null))
      })

      setupLectureScope('thread-window-open')
      await waitFor(() => expect(screen.getByText('回答')).toBeInTheDocument())
      await waitFor(() => {
        const iq = lastChatScreenProps.instructorQuestion as IQProps | undefined
        expect(iq?.canAskInstructor).toBe(true)
      })
    })

    it('コーススコープでは受付期間判定を受けない（コース有効なら送信可能）', async () => {
      // beforeEach の instructor_question_enabled: true をそのまま使う
      useChatStore
        .getState()
        .setMessages('thread-course-scope-only', [
          { id: 'msg-1', role: 'assistant', content: '回答', timestamp: 1000, feedback: null },
        ])
      useChatStore.getState().setScope('thread-course-scope-only', {
        type: 'course',
        courseSlug: 'llm-2026s',
        label: 'LLM講座',
      })

      renderChatPage('thread-course-scope-only')
      await waitFor(() => expect(screen.getByText('回答')).toBeInTheDocument())
      await waitFor(() => {
        const iq = lastChatScreenProps.instructorQuestion as IQProps | undefined
        expect(iq?.canAskInstructor).toBe(true)
      })
    })
  })
})
