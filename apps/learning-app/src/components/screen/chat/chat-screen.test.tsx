import { act, render, screen, fireEvent } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import { ChatScreen } from './chat-screen'
import type { ChatInstructorQuestionConfig, ChatMessageItem, ToolStep } from '@/features/chat'
import { applyLocale } from '@/lib/i18n'
import { PlatformProvider } from '@/lib/platform'

afterEach(() => applyLocale('ja'))

const mockWriteText = vi.fn().mockResolvedValue(undefined)

Object.defineProperty(navigator, 'clipboard', {
  value: { writeText: mockWriteText },
  writable: true,
  configurable: true,
})

const mockMessages: ChatMessageItem[] = [
  { id: '1', role: 'user', content: 'ユーザーの質問' },
  { id: '2', role: 'assistant', content: '# 見出し\n\nAIの回答テキスト' },
]

describe('ChatScreen コピーボタン', () => {
  beforeEach(() => {
    mockWriteText.mockClear()
  })

  it('短いユーザーメッセージを表示する', () => {
    render(
      <ChatScreen
        messages={[{ id: 'short-user', role: 'user', content: 'abc' }]}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
      />
    )

    expect(screen.getByText('abc')).toBeInTheDocument()
  })

  it('アシスタントメッセージにコピーボタンが表示される', () => {
    render(
      <ChatScreen
        messages={mockMessages}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
      />
    )
    const copyButtons = screen.getAllByRole('button', { name: 'コピー' })
    expect(copyButtons).toHaveLength(1)
  })

  it('ユーザーメッセージにはコピーボタンが表示されない', () => {
    render(
      <ChatScreen
        messages={[{ id: '1', role: 'user', content: 'テスト' }]}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
      />
    )
    expect(screen.queryByRole('button', { name: 'コピー' })).not.toBeInTheDocument()
  })

  it('コピーボタンクリックでMarkdownテキストがクリップボードにコピーされる', async () => {
    render(
      <ChatScreen
        messages={mockMessages}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
      />
    )
    const copyButton = screen.getByRole('button', { name: 'コピー' })
    fireEvent.click(copyButton)
    expect(mockWriteText).toHaveBeenCalledWith('# 見出し\n\nAIの回答テキスト')
  })

  it('複数のアシスタントメッセージそれぞれにコピーボタンが表示される', () => {
    const multiMessages: ChatMessageItem[] = [
      { id: '1', role: 'assistant', content: '回答1' },
      { id: '2', role: 'assistant', content: '回答2' },
    ]
    render(
      <ChatScreen
        messages={multiMessages}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
      />
    )
    const copyButtons = screen.getAllByRole('button', { name: 'コピー' })
    expect(copyButtons).toHaveLength(2)
  })

  it('ストリーミング中は最後のアシスタントメッセージにコピーボタンが表示されない', () => {
    render(
      <ChatScreen
        messages={mockMessages}
        isLoading
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
      />
    )
    expect(screen.queryByRole('button', { name: 'コピー' })).not.toBeInTheDocument()
  })

  it('ストリーミング中でも過去のアシスタントメッセージにはコピーボタンが表示される', () => {
    const messagesWithStreaming: ChatMessageItem[] = [
      { id: '1', role: 'assistant', content: '過去の回答' },
      { id: '2', role: 'user', content: '次の質問' },
      { id: '3', role: 'assistant', content: '生成中の回答...' },
    ]
    render(
      <ChatScreen
        messages={messagesWithStreaming}
        isLoading
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
      />
    )
    const copyButtons = screen.getAllByRole('button', { name: 'コピー' })
    expect(copyButtons).toHaveLength(1)
  })
})

describe('ChatScreen の混在言語入力', () => {
  it('locale の切替後も draft を保ち、混在テキストをそのまま送信する', () => {
    const onSubmit = vi.fn()
    const mixedText = 'مرحبا English (42) https://example.com'

    function ControlledChat() {
      const [inputValue, setInputValue] = useState('')
      return (
        <ChatScreen
          messages={[]}
          inputValue={inputValue}
          onInputChange={setInputValue}
          onSubmit={onSubmit}
        />
      )
    }

    render(<ControlledChat />)
    const input = screen.getByPlaceholderText('質問を入力…')
    fireEvent.change(input, { target: { value: mixedText } })

    act(() => applyLocale('ar'))
    expect(screen.getByRole('textbox')).toHaveValue(mixedText)
    act(() => applyLocale('ja'))
    expect(screen.getByRole('textbox')).toHaveValue(mixedText)
    fireEvent.submit(input.closest('form')!)

    expect(onSubmit).toHaveBeenCalledWith(mixedText)
  })
})

describe('ChatScreen の講師への質問入力', () => {
  it('入力の方向を自動判定し、混在テキストをそのまま送信する', () => {
    const onSubmit = vi.fn()
    const mixedText = 'هل يمكنك شرح attention؟ English 42'

    function InstructorQuestionChat() {
      const [openForMessageId, setOpenForMessageId] = useState<string | null>(null)
      const instructorQuestion: ChatInstructorQuestionConfig = {
        canAskInstructor: true,
        openForMessageId,
        onOpenChange: (messageId, open) => setOpenForMessageId(open ? messageId : null),
        onSubmit,
      }
      return (
        <ChatScreen
          messages={[{ id: 'a1', role: 'assistant', content: '回答' }]}
          inputValue=""
          onInputChange={() => {}}
          onSubmit={() => {}}
          instructorQuestion={instructorQuestion}
        />
      )
    }

    render(<InstructorQuestionChat />)

    fireEvent.click(screen.getByRole('button', { name: '講師にも質問する' }))
    const textarea = screen.getByRole('textbox', { name: '質問文' })
    fireEvent.change(textarea, { target: { value: mixedText } })
    fireEvent.click(screen.getAllByRole('button', { name: '送信' }).at(-1)!)

    expect(onSubmit).toHaveBeenCalledWith('a1', mixedText)
  })
})

describe('ChatScreen フィードバックボタン', () => {
  it('onFeedback が指定されるとアシスタントメッセージに Good/Bad ボタンが表示される', () => {
    render(
      <ChatScreen
        messages={mockMessages}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        onFeedback={() => {}}
      />
    )
    expect(screen.getByRole('button', { name: 'Good' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Bad' })).toBeInTheDocument()
  })

  it('onFeedback が未指定なら Good/Bad ボタンは表示されない', () => {
    render(
      <ChatScreen
        messages={mockMessages}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
      />
    )
    expect(screen.queryByRole('button', { name: 'Good' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Bad' })).not.toBeInTheDocument()
  })

  it('ユーザーメッセージには Good/Bad ボタンが表示されない', () => {
    render(
      <ChatScreen
        messages={[{ id: '1', role: 'user', content: 'テスト' }]}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        onFeedback={() => {}}
      />
    )
    expect(screen.queryByRole('button', { name: 'Good' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Bad' })).not.toBeInTheDocument()
  })

  it('Good ボタンクリックで onFeedback(messageId, "good") が呼ばれる', () => {
    const onFeedback = vi.fn()
    render(
      <ChatScreen
        messages={mockMessages}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        onFeedback={onFeedback}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Good' }))
    expect(onFeedback).toHaveBeenCalledWith('2', 'good')
  })

  it('Bad ボタンクリックで onFeedback(messageId, "bad") が呼ばれる', () => {
    const onFeedback = vi.fn()
    render(
      <ChatScreen
        messages={mockMessages}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        onFeedback={onFeedback}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Bad' }))
    expect(onFeedback).toHaveBeenCalledWith('2', 'bad')
  })

  it('既に Good が選択中の場合に Good 再押下で解除(null)される', () => {
    const onFeedback = vi.fn()
    render(
      <ChatScreen
        messages={[{ id: '2', role: 'assistant', content: '回答', feedback: 'good' }]}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        onFeedback={onFeedback}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Good' }))
    expect(onFeedback).toHaveBeenCalledWith('2', null)
  })

  it('pendingFeedbackMessageIds に含まれるメッセージのボタンは disabled になる', () => {
    render(
      <ChatScreen
        messages={mockMessages}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        onFeedback={() => {}}
        pendingFeedbackMessageIds={new Set(['2'])}
      />
    )
    expect(screen.getByRole('button', { name: 'Good' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Bad' })).toBeDisabled()
  })

  it('ストリーミング中は最後のアシスタントメッセージに Good/Bad が表示されない', () => {
    render(
      <ChatScreen
        messages={mockMessages}
        isLoading
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        onFeedback={() => {}}
      />
    )
    expect(screen.queryByRole('button', { name: 'Good' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Bad' })).not.toBeInTheDocument()
  })

  it('feedback=null の場合は Good/Bad ボタンの aria-pressed がどちらも false', () => {
    render(
      <ChatScreen
        messages={[{ id: '2', role: 'assistant', content: '回答', feedback: null }]}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        onFeedback={() => {}}
      />
    )
    expect(screen.getByRole('button', { name: 'Good' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'Bad' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('feedback=good の場合は Good の aria-pressed=true、Bad は false', () => {
    render(
      <ChatScreen
        messages={[{ id: '2', role: 'assistant', content: '回答', feedback: 'good' }]}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        onFeedback={() => {}}
      />
    )
    expect(screen.getByRole('button', { name: 'Good' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Bad' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('feedback=bad の場合は Bad の aria-pressed=true、Good は false', () => {
    render(
      <ChatScreen
        messages={[{ id: '2', role: 'assistant', content: '回答', feedback: 'bad' }]}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        onFeedback={() => {}}
      />
    )
    expect(screen.getByRole('button', { name: 'Good' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'Bad' })).toHaveAttribute('aria-pressed', 'true')
  })
})

describe('ChatScreen message editing', () => {
  it('shows an edit action for user messages that have a sequence and calls onEditStart', () => {
    const onEditStart = vi.fn()

    render(
      <ChatScreen
        messages={[
          {
            id: 'u-1',
            role: 'user',
            content: 'original question',
            sequenceId: 'seq-1',
            parentSequenceId: 'seq-parent',
          },
        ]}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        onStartEditMessage={onEditStart}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'メッセージを編集' }))

    expect(onEditStart).toHaveBeenCalledWith('u-1')
  })

  it('shows an edit action for first-tier user messages (no parent sequence)', () => {
    const onEditStart = vi.fn()

    render(
      <ChatScreen
        messages={[
          {
            id: 'u-root',
            role: 'user',
            content: 'first message',
            sequenceId: 'seq-root',
            parentSequenceId: null,
          },
        ]}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        onStartEditMessage={onEditStart}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'メッセージを編集' }))

    expect(onEditStart).toHaveBeenCalledWith('u-root')
  })

  it('sequence ID がない未保存メッセージには編集操作を表示しない', () => {
    render(
      <ChatScreen
        messages={[{ id: 'u-without-sequence', role: 'user', content: 'first message' }]}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        onStartEditMessage={() => {}}
      />
    )

    expect(screen.queryByRole('button', { name: 'メッセージを編集' })).not.toBeInTheDocument()
  })

  it('renders an edit textarea and submits the edited text', () => {
    const onEditSubmit = vi.fn()
    const onEditCancel = vi.fn()
    const onEditDraftChange = vi.fn()

    render(
      <ChatScreen
        messages={[
          {
            id: 'u-1',
            role: 'user',
            content: 'original question',
            sequenceId: 'seq-1',
            parentSequenceId: 'seq-parent',
          },
        ]}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        editingMessageId="u-1"
        editDraft="original question"
        onEditDraftChange={onEditDraftChange}
        onSubmitEdit={onEditSubmit}
        onCancelEdit={onEditCancel}
      />
    )

    const textarea = screen.getByRole('textbox', { name: '編集内容' })
    expect(textarea).toHaveValue('original question')
    fireEvent.change(textarea, { target: { value: 'edited question' } })
    expect(onEditDraftChange).toHaveBeenCalledWith('edited question')
    fireEvent.click(screen.getByRole('button', { name: '編集を送信' }))

    expect(onEditSubmit).toHaveBeenCalledWith()

    fireEvent.click(screen.getByRole('button', { name: '編集をキャンセル' }))
    expect(onEditCancel).toHaveBeenCalled()
  })

  it('locale の切替と編集保存失敗の後も混在言語の draft を保つ', () => {
    const mixedDraft = 'سؤال English (42)'

    function FailedEditChat() {
      const [editDraft, setEditDraft] = useState('original question')
      const [showError, setShowError] = useState(false)
      return (
        <ChatScreen
          messages={[
            { id: 'u-error', role: 'user', content: 'original question', sequenceId: 'seq-error' },
          ]}
          inputValue=""
          onInputChange={() => {}}
          onSubmit={() => {}}
          editingMessageId="u-error"
          editDraft={editDraft}
          onEditDraftChange={setEditDraft}
          onSubmitEdit={() => setShowError(true)}
          operationError={
            showError
              ? { message: '保存に失敗しました', onDismiss: () => setShowError(false) }
              : null
          }
        />
      )
    }

    render(<FailedEditChat />)
    const textarea = screen.getByRole('textbox', { name: '編集内容' })
    fireEvent.change(textarea, { target: { value: mixedDraft } })
    act(() => applyLocale('ar'))
    act(() => applyLocale('ja'))
    expect(screen.getByRole('textbox', { name: '編集内容' })).toHaveValue(mixedDraft)
    fireEvent.click(screen.getByRole('button', { name: '編集を送信' }))

    const errorDialog = screen.getByRole('dialog')
    expect(errorDialog).toHaveTextContent('保存に失敗しました')
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
    expect(screen.getByRole('textbox', { name: '編集内容' })).toHaveValue(mixedDraft)
  })

  it('renders version navigation at the end of a versioned sequence', () => {
    const onVersionSwitch = vi.fn()
    const messages: ChatMessageItem[] = [
      {
        id: 'u-2',
        role: 'user',
        content: 'edited question',
        sequenceId: 'seq-2',
        siblingIndex: 1,
        siblingCount: 3,
        siblingSequenceIds: ['seq-1', 'seq-2', 'seq-3'],
      },
      {
        id: 'a-2',
        role: 'assistant',
        content: 'edited answer',
        sequenceId: 'seq-2',
        siblingIndex: 1,
        siblingCount: 3,
        siblingSequenceIds: ['seq-1', 'seq-2', 'seq-3'],
      },
    ]

    render(
      <ChatScreen
        messages={messages}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        onSwitchVersion={onVersionSwitch}
      />
    )

    expect(screen.getByText('2 / 3')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '前のバージョン' }))
    fireEvent.click(screen.getByRole('button', { name: '次のバージョン' }))

    expect(onVersionSwitch).toHaveBeenNthCalledWith(1, 'u-2', 'prev')
    expect(onVersionSwitch).toHaveBeenNthCalledWith(2, 'u-2', 'next')
  })

  it('disables the previous button on the first version and the next button on the last', () => {
    const renderAt = (siblingIndex: number) =>
      render(
        <ChatScreen
          messages={[
            {
              id: 'u-1',
              role: 'user',
              content: 'question',
              sequenceId: `seq-${siblingIndex}`,
              siblingIndex,
              siblingCount: 2,
              siblingSequenceIds: ['seq-0', 'seq-1'],
            },
          ]}
          inputValue=""
          onInputChange={() => {}}
          onSubmit={() => {}}
          onSwitchVersion={() => {}}
        />
      )

    const first = renderAt(0)
    expect(screen.getByRole('button', { name: '前のバージョン' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '次のバージョン' })).toBeEnabled()
    first.unmount()

    renderAt(1)
    expect(screen.getByRole('button', { name: '前のバージョン' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '次のバージョン' })).toBeDisabled()
  })

  it('disables edit and version actions while the assistant is streaming (isLoading)', () => {
    // appendDelta は最後の assistant メッセージへ追記するため、途中で切り替えると別バージョンへ混ざる
    const onEditStart = vi.fn()
    const onVersionSwitch = vi.fn()

    render(
      <ChatScreen
        messages={[
          {
            id: 'u-1',
            role: 'user',
            content: 'question',
            parentSequenceId: 'seq-parent',
            sequenceId: 'seq-1',
            siblingIndex: 1,
            siblingCount: 2,
            siblingSequenceIds: ['seq-0', 'seq-1'],
          },
          { id: 'a-1', role: 'assistant', content: 'streaming…' },
        ]}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        isLoading
        onStartEditMessage={onEditStart}
        onSwitchVersion={onVersionSwitch}
      />
    )

    const editButton = screen.getByRole('button', { name: 'メッセージを編集' })
    const prevButton = screen.getByRole('button', { name: '前のバージョン' })
    expect(editButton).toBeDisabled()
    expect(prevButton).toBeDisabled()

    fireEvent.click(editButton)
    fireEvent.click(prevButton)
    expect(onEditStart).not.toHaveBeenCalled()
    expect(onVersionSwitch).not.toHaveBeenCalled()
  })

  it('disables the actions while a version switch request is in flight', () => {
    const onEditStart = vi.fn()
    const onVersionSwitch = vi.fn()

    render(
      <ChatScreen
        messages={[
          {
            id: 'u-1',
            role: 'user',
            content: 'question',
            sequenceId: 'seq-1',
            parentSequenceId: 'seq-parent',
            siblingIndex: 1,
            siblingCount: 2,
            siblingSequenceIds: ['seq-0', 'seq-1'],
          },
        ]}
        inputValue="切替中の下書き"
        onInputChange={() => {}}
        onSubmit={() => {}}
        isSwitchingVersion
        onStartEditMessage={onEditStart}
        onSwitchVersion={onVersionSwitch}
      />
    )

    const prevButton = screen.getByRole('button', { name: '前のバージョン' })
    expect(prevButton).toBeDisabled()
    expect(screen.getByRole('button', { name: 'メッセージを編集' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '送信' })).toBeDisabled()

    fireEvent.click(prevButton)
    expect(onVersionSwitch).not.toHaveBeenCalled()
  })

  it('disables the edit submit button while the assistant is streaming (isLoading)', () => {
    // 送信できると sendMessage は no-op なのに編集欄だけ空になる
    const onEditSubmit = vi.fn()

    render(
      <ChatScreen
        messages={[
          {
            id: 'u-1',
            role: 'user',
            content: 'original question',
            parentSequenceId: 'seq-parent',
          },
        ]}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        isLoading
        editingMessageId="u-1"
        editDraft="edited question"
        onSubmitEdit={onEditSubmit}
      />
    )

    const submitButton = screen.getByRole('button', { name: '編集を送信' })
    expect(submitButton).toBeDisabled()
    // キャンセルは streaming 中も押せる（編集破棄は破壊が無い）
    expect(screen.getByRole('button', { name: '編集をキャンセル' })).toBeEnabled()

    fireEvent.click(submitButton)
    expect(onEditSubmit).not.toHaveBeenCalled()
  })
})

describe('ChatScreen ツールステップの描画位置', () => {
  const completedToolStep: ToolStep = {
    toolCallId: 'call_1',
    toolName: 'search_materials',
    status: 'completed',
    input: { query: 'テスト' },
    output: { results: [] },
  }
  const runningToolStep: ToolStep = {
    toolCallId: 'call_2',
    toolName: 'search_materials',
    status: 'running',
  }

  it('ストリーミング中: ツールステップは最後のアシスタントメッセージ本文の前に表示される', () => {
    const messages: ChatMessageItem[] = [
      { id: '1', role: 'user', content: '質問' },
      { id: '2', role: 'assistant', content: '回答テキスト' },
    ]
    render(
      <ChatScreen
        messages={messages}
        isLoading
        streamingStatus={{ phase: 'generating', toolSteps: [completedToolStep] }}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
      />
    )
    const toolLabel = screen.getByText('教材を検索しました')
    const answerText = screen.getByText('回答テキスト')
    expect(
      toolLabel.compareDocumentPosition(answerText) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it('ストリーミング中: アシスタントメッセージ未開始ならツールステップはユーザーメッセージの後に表示される', () => {
    const messages: ChatMessageItem[] = [{ id: '1', role: 'user', content: '質問' }]
    render(
      <ChatScreen
        messages={messages}
        isLoading
        streamingStatus={{ phase: 'tool', toolSteps: [runningToolStep] }}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
      />
    )
    expect(screen.getAllByText('教材を検索中...')).toHaveLength(1)
  })

  it('復元時: traceSteps はアシスタントメッセージ本文の前に表示される', () => {
    const messages: ChatMessageItem[] = [
      { id: '1', role: 'user', content: '質問' },
      {
        id: '2',
        role: 'assistant',
        content: '回答テキスト',
        traceSteps: [
          {
            type: 'tool_call',
            toolCallId: 'call_1',
            toolName: 'search_materials',
            status: 'completed',
            input: { query: 'テスト' },
            output: { results: [] },
          },
        ],
      },
    ]
    render(
      <ChatScreen messages={messages} inputValue="" onInputChange={() => {}} onSubmit={() => {}} />
    )
    const toolLabel = screen.getByText('教材を検索しました')
    const answerText = screen.getByText('回答テキスト')
    expect(
      toolLabel.compareDocumentPosition(answerText) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })
})

describe('ChatScreen 講師への質問の初回案内', () => {
  const createInstructorQuestion = (
    overrides: Partial<ChatInstructorQuestionConfig> = {}
  ): ChatInstructorQuestionConfig => ({
    canAskInstructor: true,
    onOpenChange: vi.fn(),
    onSubmit: vi.fn(),
    coachmark: { onDismiss: vi.fn() },
    ...overrides,
  })

  it('後続のステータス行があっても最新のAI回答にだけ表示する', () => {
    const messages: ChatMessageItem[] = [
      { id: 'assistant-old', role: 'assistant', content: '以前の回答' },
      { id: 'user-latest', role: 'user', content: '追加の質問' },
      { id: 'assistant-latest', role: 'assistant', content: '最新の回答' },
      {
        id: 'status-answered',
        role: 'instructor_question_status',
        content: '',
        instructorQuestionStatus: 'answered',
        instructorQuestionId: 'iq-1',
      },
    ]

    render(
      <ChatScreen
        messages={messages}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        instructorQuestion={createInstructorQuestion()}
      />
    )

    const note = screen.getByRole('note')
    expect(note.closest('[data-role="assistant"]')).toHaveTextContent('最新の回答')
    expect(screen.getAllByRole('note')).toHaveLength(1)
  })

  it('最新のユーザーメッセージにAI回答がない間は以前の回答へ表示しない', () => {
    const messages: ChatMessageItem[] = [
      { id: 'assistant-old', role: 'assistant', content: '以前の回答' },
      { id: 'user-unanswered', role: 'user', content: 'まだ回答されていない質問' },
    ]

    render(
      <ChatScreen
        messages={messages}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        instructorQuestion={createInstructorQuestion()}
      />
    )

    expect(screen.queryByRole('note')).not.toBeInTheDocument()
  })

  it('通信例外で空のAI回答だけが残っても表示しない', () => {
    const messages: ChatMessageItem[] = [
      { id: 'user-latest', role: 'user', content: '質問' },
      { id: 'assistant-empty', role: 'assistant', content: '' },
    ]

    render(
      <ChatScreen
        messages={messages}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        instructorQuestion={createInstructorQuestion()}
      />
    )

    expect(screen.queryByRole('note')).not.toBeInTheDocument()
  })

  it('回答の生成中は非表示にし、完了すると表示する', () => {
    const instructorQuestion = createInstructorQuestion()
    const { rerender } = render(
      <ChatScreen
        messages={mockMessages}
        isLoading
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        instructorQuestion={instructorQuestion}
      />
    )
    expect(screen.queryByRole('note')).not.toBeInTheDocument()

    rerender(
      <ChatScreen
        messages={mockMessages}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        instructorQuestion={instructorQuestion}
      />
    )

    expect(screen.getByRole('note')).toBeInTheDocument()
  })

  it('×を押すと非表示の永続化を呼び出す', () => {
    const onDismiss = vi.fn()
    render(
      <ChatScreen
        messages={mockMessages}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        instructorQuestion={createInstructorQuestion({ coachmark: { onDismiss } })}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'この案内を閉じる' }))

    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('送信できない状態では案内を表示しない', () => {
    render(
      <ChatScreen
        messages={mockMessages}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        instructorQuestion={createInstructorQuestion({ canAskInstructor: false })}
      />
    )

    expect(screen.queryByRole('note')).not.toBeInTheDocument()
  })
})

describe('ChatScreen 空状態のカスタマイズ', () => {
  it('既定では講義向けの案内文を出す', () => {
    render(<ChatScreen messages={[]} inputValue="" onInputChange={() => {}} onSubmit={() => {}} />)

    expect(screen.getByText('講義について質問してみましょう')).toBeInTheDocument()
  })

  it('emptyPrompt を渡すと案内文を差し替える', () => {
    render(
      <ChatScreen
        messages={[]}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        emptyPrompt="この教材について質問してみましょう"
      />
    )

    expect(screen.getByText('この教材について質問してみましょう')).toBeInTheDocument()
    expect(screen.queryByText('講義について質問してみましょう')).toBeNull()
  })

  it('emptyStateFooter を渡すと案内文の下に追加表示する', () => {
    render(
      <ChatScreen
        messages={[]}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        emptyStateFooter={<button>最近のチャット</button>}
      />
    )

    expect(screen.getByRole('button', { name: '最近のチャット' })).toBeInTheDocument()
  })

  it('メッセージがあるときは空状態の追加表示を出さない', () => {
    render(
      <ChatScreen
        messages={[{ id: '1', role: 'user', content: '質問' }]}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        emptyPrompt="この教材について質問してみましょう"
        emptyStateFooter={<button>最近のチャット</button>}
      />
    )

    expect(screen.queryByText('この教材について質問してみましょう')).toBeNull()
    expect(screen.queryByRole('button', { name: '最近のチャット' })).toBeNull()
  })
})

describe('ChatScreen 送信ボタン', () => {
  it('アイコンだけの送信ボタンに「送信」のアクセシブルネームがある', () => {
    render(<ChatScreen messages={[]} inputValue="" onInputChange={() => {}} onSubmit={() => {}} />)

    expect(screen.getByRole('button', { name: '送信' })).toBeInTheDocument()
  })
})
describe('ChatScreen 操作エラー', () => {
  it('ダイアログを閉じるとエラー解除を通知する', () => {
    const onDismiss = vi.fn()
    render(
      <ChatScreen
        messages={mockMessages}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        operationError={{ message: '保存できませんでした', onDismiss }}
      />
    )

    expect(screen.getByRole('dialog')).toHaveTextContent('保存できませんでした')
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})

describe('ChatScreen 進行中表示の継続性', () => {
  const completedToolStep: ToolStep = {
    toolCallId: 'call_1',
    toolName: 'search_materials',
    status: 'completed',
    input: { query: 'テスト' },
    output: { results: [] },
  }

  it('ツール実行完了〜次のイベントまでの間（phase=null）も「考え中...」を表示し続ける', () => {
    const messages: ChatMessageItem[] = [{ id: '1', role: 'user', content: '質問' }]
    render(
      <ChatScreen
        messages={messages}
        isLoading
        streamingStatus={{ phase: null, toolSteps: [completedToolStep] }}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
      />
    )
    expect(screen.getByText('考え中...')).toBeInTheDocument()
  })

  it('最初のトークン待ち（streamingStatus 未着手）も「考え中...」を表示する', () => {
    const messages: ChatMessageItem[] = [{ id: '1', role: 'user', content: '質問' }]
    render(
      <ChatScreen
        messages={messages}
        isLoading
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
      />
    )
    expect(screen.getByText('考え中...')).toBeInTheDocument()
  })
})

describe('ChatScreen 回答のない質問', () => {
  const NOTICE = '回答は途中で止まりました。もう一度聞くには、質問を編集から送信し直してください。'
  const savedQuestion: ChatMessageItem = {
    id: 'q',
    role: 'user',
    content: '質問',
    sequenceId: 'sequence-1',
  }
  const renderChat = (
    messages: ChatMessageItem[],
    props: Partial<Parameters<typeof ChatScreen>[0]> = {}
  ) =>
    render(
      <ChatScreen
        messages={messages}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        {...props}
      />
    )

  it('保存された会話が質問で終わっていれば、回答が止まったことを伝える', () => {
    renderChat([savedQuestion])
    expect(screen.getByText(NOTICE)).toBeInTheDocument()
  })

  const writtenMaterial: ChatMessageItem = {
    ...savedQuestion,
    traceSteps: [
      {
        type: 'tool_call',
        toolCallId: 'call-1',
        toolName: 'write_html_artifact',
        status: 'completed',
        output: { result: JSON.stringify({ status: 'saved', artifact_id: 'material-1' }) },
      },
    ],
  }

  it('回答が止まる前に作り終えた教材を開ける', () => {
    const openHtmlArtifact = vi.fn()
    render(
      <PlatformProvider value={{ openHtmlArtifact }}>
        <ChatScreen
          messages={[writtenMaterial]}
          inputValue=""
          onInputChange={() => {}}
          onSubmit={() => {}}
        />
      </PlatformProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: 'HTML教材を開く' }))

    expect(openHtmlArtifact).toHaveBeenCalledWith('material-1')
    expect(screen.getByText(NOTICE)).toBeInTheDocument()
  })

  it.each([
    ['回答を待っている間', [savedQuestion], { isLoading: true }],
    ['エラーを表示している間', [savedQuestion], { error: '回答を作れませんでした' }],
    ['質問を編集している間', [savedQuestion], { editingMessageId: 'q' }],
    ['まだ保存されていない質問', [{ ...savedQuestion, sequenceId: undefined }], {}],
    [
      '回答がある質問',
      [savedQuestion, { id: 'a', role: 'assistant' as const, content: '回答' }],
      {},
    ],
  ])('%sには出さない', (_case, messages, props) => {
    renderChat(messages, props)
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument()
  })
})
