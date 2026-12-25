import { useState, type ReactNode } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import { ChatScreen } from './chat-screen'
import { applyLocale } from '@/lib/i18n'
import { PlatformProvider } from '@/lib/platform'
import type {
  ChatInstructorQuestionConfig,
  ChatMessageItem,
  InstructorQuestionDetailItem,
} from '@/features/chat'
import { SidebarContent, type SidebarInstructorQuestion } from '@/features/navigation'
import { AppLayout } from '@/shells/web/components/AppLayout'
import { mockSidebarProps } from '@/stories/fixtures/mock-sidebar-data'

const meta = {
  title: 'Screens/ChatScreen',
  component: ChatScreen,
  tags: ['autodocs'],
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ChatScreen>

export default meta
type Story = StoryObj<typeof meta>

/** 講師への質問の一覧をサイドメニューと連動させるため、decorator ではなくハーネス側で組む */
function ChatLayout({
  children,
  defaultSidebarOpen = true,
  instructorQuestions,
  activeInstructorQuestionId,
  onInstructorQuestionClick,
}: {
  children: ReactNode
  defaultSidebarOpen?: boolean
  instructorQuestions?: SidebarInstructorQuestion[]
  activeInstructorQuestionId?: string
  onInstructorQuestionClick?: (id: string) => void
}) {
  const [sidebarOpen, setSidebarOpen] = useState(defaultSidebarOpen)
  return (
    <AppLayout
      sidebarOpen={sidebarOpen}
      onToggleSidebar={() => setSidebarOpen(!sidebarOpen)}
      sidebar={
        <SidebarContent
          {...mockSidebarProps}
          activeChatId="1"
          instructorQuestions={instructorQuestions}
          activeInstructorQuestionId={activeInstructorQuestionId}
          onInstructorQuestionClick={onInstructorQuestionClick}
        />
      }
    >
      {children}
    </AppLayout>
  )
}

/** 押せない状態のバリエーションは Components/ui/ChatMessage 側の story で表現する */
function useAskInstructor(
  scopeLabel?: string,
  withCoachmark = false
): ChatInstructorQuestionConfig {
  const [openId, setOpenId] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [coachmark, setCoachmark] = useState(withCoachmark)
  return {
    canAskInstructor: true,
    scopeLabel,
    openForMessageId: openId,
    isSubmitting: submitting,
    submitted,
    coachmark: coachmark ? { onDismiss: () => setCoachmark(false) } : undefined,
    onOpenChange: (id, open) => {
      setOpenId(open ? id : null)
      if (!open) setSubmitted(false)
      if (open) setCoachmark(false)
    },
    onSubmit: () => {
      // ストーリー上は送信成功をシミュレートする（少し待ってから確認ビューへ）。
      setSubmitting(true)
      window.setTimeout(() => {
        setSubmitting(false)
        setSubmitted(true)
      }, 600)
    },
  }
}

const mockMessages: ChatMessageItem[] = [
  {
    id: '1',
    role: 'user',
    content: 'Attention機構について教えてください',
  },
  {
    id: '2',
    role: 'assistant',
    content: `Attention機構は、入力シーケンスの各要素間の関連度を計算し、重要な情報に焦点を当てる仕組みです。

## 基本的な仕組み

Attention機構では、**Query（Q）**、**Key（K）**、**Value（V）** の3つの行列を使います。

1. **Query**: 「何を探しているか」を表す
2. **Key**: 「何が提供できるか」を表す
3. **Value**: 「実際に渡す情報」を表す

## 計算手順

\`\`\`
Attention(Q, K, V) = softmax(QK^T / √d_k) V
\`\`\`

QとKの内積でスコアを計算し、softmaxで正規化した後、Vに重みとして適用します。`,
    citations: [
      {
        title: 'Transformer アーキテクチャ解説',
        excerpt: 'Attention機構は、入力系列の各位置間の関連度を動的に計算する仕組みである。',
        materialId: '550e8400-e29b-41d4-a716-446655440002',
        pageNumber: 8,
      },
      {
        title: '深層学習の基礎 / スライド資料',
        excerpt: 'Query, Key, Value の3つのベクトルを用いてスケーリング内積注意を計算する。',
        materialId: '660e8400-e29b-41d4-a716-446655440003',
        pageNumber: 15,
      },
    ],
  },
  {
    id: '3',
    role: 'user',
    content: 'Self-Attentionとの違いは何ですか？',
  },
  {
    id: '4',
    role: 'assistant',
    content: `Self-Attentionは、Attention機構の一種で、**同じシーケンス内**の要素間で注意を計算する点が特徴です。

通常のAttention（Cross-Attention）では、QとK/Vが異なるシーケンスから来ますが、Self-Attentionでは**すべて同じ入力**から生成されます。

| | Self-Attention | Cross-Attention |
|---|---|---|
| Q の出所 | 入力自身 | 別のシーケンス |
| K/V の出所 | 入力自身 | 別のシーケンス |
| 用途 | エンコーダ内 | デコーダ（エンコーダ出力を参照） |

Transformerでは、エンコーダ層でSelf-Attentionを使い、デコーダ層ではSelf-AttentionとCross-Attentionの両方を使います。`,
  },
]

const coachmarkMessages: ChatMessageItem[] = [
  {
    id: 'coachmark-user',
    role: 'user',
    content: 'Self-Attentionとの違いは何ですか？',
  },
  {
    id: 'coachmark-assistant',
    role: 'assistant',
    content:
      'Self-Attentionは、同じシーケンス内の要素間で注意を計算します。さらに確認したい点は、担当の講師にも質問できます。',
  },
]

/** 会話中（講義スコープ） */
function WithMessagesStory() {
  const [input, setInput] = useState('')
  return (
    <ChatLayout>
      <ChatScreen
        messages={mockMessages}
        scopeLabel="第2回: Transformer アーキテクチャ"
        courses={mockSidebarProps.courses}
        activeCourseSlug="llm-2026s"
        activeLectureSlug="lecture-02"
        inputValue={input}
        onInputChange={setInput}
        onSubmit={() => setInput('')}
        instructorQuestion={useAskInstructor('LLM講座 2026 Spring / 第2回')}
      />
    </ChatLayout>
  )
}

export const WithMessages: Story = {
  render: () => <WithMessagesStory />,
}

function InstructorQuestionCoachmarkStory() {
  const [input, setInput] = useState('')
  return (
    <ChatLayout defaultSidebarOpen={false}>
      <ChatScreen
        messages={coachmarkMessages}
        scopeLabel="第2回: Transformer アーキテクチャ"
        courses={mockSidebarProps.courses}
        activeCourseSlug="llm-2026s"
        activeLectureSlug="lecture-02"
        inputValue={input}
        onInputChange={setInput}
        onSubmit={() => setInput('')}
        instructorQuestion={useAskInstructor('LLM講座 2026 Spring / 第2回', true)}
      />
    </ChatLayout>
  )
}

export const InstructorQuestionCoachmark: Story = {
  render: () => <InstructorQuestionCoachmarkStory />,
  parameters: {
    docs: {
      description: {
        story: '講師に質問できる最新のAI回答へ初回案内を表示する。×または✋を押すと案内は消える。',
      },
    },
  },
}

/** 会話中（コーススコープ） */
function CourseScopeStory() {
  const [input, setInput] = useState('')
  return (
    <ChatLayout>
      <ChatScreen
        messages={mockMessages}
        scopeLabel="LLM講座 2026 Spring"
        courses={mockSidebarProps.courses}
        activeCourseSlug="llm-2026s"
        inputValue={input}
        onInputChange={setInput}
        onSubmit={() => setInput('')}
        instructorQuestion={useAskInstructor('LLM講座 2026 Spring')}
      />
    </ChatLayout>
  )
}

export const CourseScope: Story = {
  render: () => <CourseScopeStory />,
}

/** UI が英語でも、スコープのアラビア語コース名と講義名は RTL で表示される。 */
function ArabicScopeTitlesStory() {
  const [input, setInput] = useState('')
  return (
    <ChatLayout>
      <ChatScreen
        messages={mockMessages}
        scopeLabel="Quri: مقدمة في النماذج اللغوية"
        scopeLabelLocale="ar"
        scopeLabelIsContent
        courses={[
          {
            slug: 'llm-2026s',
            title: 'Quri: مقدمة في النماذج اللغوية',
            titleLocale: 'ar',
            lectures: [
              {
                slug: 'lecture-01',
                title: '2026: أساسيات النماذج اللغوية',
                titleLocale: 'ar',
              },
            ],
          },
        ]}
        activeCourseSlug="llm-2026s"
        inputValue={input}
        onInputChange={setInput}
        onSubmit={() => setInput('')}
        instructorQuestion={useAskInstructor('Quri: مقدمة في النماذج اللغوية')}
      />
    </ChatLayout>
  )
}

export const ArabicScopeTitles: Story = {
  globals: { locale: 'en' },
  render: () => <ArabicScopeTitlesStory />,
  play: async ({ canvas, canvasElement }) => {
    const scopeButton = canvas.getByRole('button', { name: 'Quri: مقدمة في النماذج اللغوية' })
    const scopeLabel = within(scopeButton).getByText('Quri: مقدمة في النماذج اللغوية')
    await expect(scopeLabel).toHaveAttribute('lang', 'ar')
    await expect(scopeLabel).toHaveAttribute('dir', 'rtl')
    await userEvent.click(scopeButton)
    const portal = within(canvasElement.ownerDocument.body)
    const popover = await portal.findByRole('dialog')
    const courseTitle = within(popover).getByText('Quri: مقدمة في النماذج اللغوية')
    const lectureTitle = within(popover).getByText('2026: أساسيات النماذج اللغوية')
    await expect(courseTitle).toHaveAttribute('lang', 'ar')
    await expect(courseTitle).toHaveAttribute('dir', 'rtl')
    await expect(lectureTitle).toHaveAttribute('lang', 'ar')
    await expect(lectureTitle).toHaveAttribute('dir', 'rtl')
  },
}

/** 会話中（スコープなし — どのコース・講義にも紐づいていない） */
function NoScopeStory() {
  const [input, setInput] = useState('')
  return (
    <ChatLayout>
      <ChatScreen
        messages={mockMessages}
        courses={mockSidebarProps.courses}
        inputValue={input}
        onInputChange={setInput}
        onSubmit={() => setInput('')}
        instructorQuestion={useAskInstructor()}
      />
    </ChatLayout>
  )
}

export const NoScope: Story = {
  render: () => <NoScopeStory />,
}

const mixedLanguageMessages: ChatMessageItem[] = [
  {
    ...mockMessages[0],
    id: 'mixed-user',
    content: 'مرحبا English (42) https://example.com',
  },
  {
    ...mockMessages[1],
    id: 'mixed-assistant',
    content: `هذا نص عربي مع [English link](https://example.com) ورمز \x60value = 42\x60 ومعادلة $x + y$.

Start at https://example.com ثم تابع بالعربية.

[رابط عربي](https://example.com)

## English heading

- فقرة عربية

- فقرة أخرى

- English list item

| عربية | English |
| --- | --- |
| قيمة | value |

\x60\x60\x60javascript
const result = "hello"
\x60\x60\x60`,
    citations: [
      {
        ...mockMessages[1].citations![0],
        title: 'مصدر English',
        excerpt: 'اقتباس بالعربية مع English',
        documentId: 'mixed-document',
        documentLocale: 'ar',
        pageNumber: 2,
      },
    ],
  },
]

function MixedLanguageStory() {
  const [input, setInput] = useState('مرحبا English (42) https://example.com')
  const [submitted, setSubmitted] = useState<string | null>(null)
  const [uiDirection, setUiDirection] = useState<'ltr' | 'rtl'>('ltr')
  const messages = submitted
    ? [...mixedLanguageMessages, { id: 'submitted', role: 'user' as const, content: submitted }]
    : mixedLanguageMessages

  return (
    <div dir={uiDirection}>
      <ChatLayout>
        <ChatScreen
          messages={messages}
          inputValue={input}
          inputPrefix={
            <div className="flex items-center gap-2 py-1">
              <button
                type="button"
                className="rounded border px-2 py-1 text-xs"
                onClick={() => {
                  applyLocale('ar')
                  setUiDirection('rtl')
                }}
              >
                Arabic UI
              </button>
              <button
                type="button"
                className="rounded border px-2 py-1 text-xs"
                onClick={() => {
                  applyLocale('en')
                  setUiDirection('ltr')
                }}
              >
                English UI
              </button>
            </div>
          }
          onInputChange={setInput}
          onSubmit={(value) => {
            setSubmitted(value)
            setInput('')
          }}
        />
      </ChatLayout>
    </div>
  )
}

/** UI の LTR / RTL を切り替え、混在言語のリンク・リスト・コード・数式・表の本文方向を確認する */
export const MixedLanguage: Story = {
  render: () => <MixedLanguageStory />,
  play: async ({ canvas }) => {
    const window = canvas.getByText('فقرة عربية').ownerDocument.defaultView!

    for (const buttonName of ['Arabic UI', 'English UI']) {
      await userEvent.click(canvas.getByRole('button', { name: buttonName }))
      const currentParagraph = canvas.getByText('فقرة عربية')
      const arabicItem = currentParagraph.closest('li')!
      const englishItem = canvas.getByText('English list item').closest('li')!
      const link = canvas.getByRole('link', { name: 'رابط عربي' })
      const linkParagraph = link.closest('p')!

      await expect(window.getComputedStyle(arabicItem).direction).toBe('rtl')
      await expect(window.getComputedStyle(englishItem).direction).toBe('ltr')
      await expect(window.getComputedStyle(currentParagraph).direction).toBe('rtl')
      await expect(
        Number.parseFloat(window.getComputedStyle(arabicItem).marginRight)
      ).toBeGreaterThan(Number.parseFloat(window.getComputedStyle(arabicItem).marginLeft))
      await expect(window.getComputedStyle(linkParagraph).direction).toBe('rtl')
    }
  },
}

/** 空状態（サジェストあり） */
function EmptyStory() {
  const [input, setInput] = useState('')
  return (
    <ChatLayout>
      <ChatScreen
        messages={[]}
        inputValue={input}
        onInputChange={setInput}
        onSubmit={() => setInput('')}
        suggestions={['この講義の要点を教えて', '用語を解説して', '演習問題を出して']}
        instructorQuestion={useAskInstructor()}
      />
    </ChatLayout>
  )
}

export const Empty: Story = {
  render: () => <EmptyStory />,
}

/** ストリーミング中 */
function LoadingStory() {
  const [input, setInput] = useState('')
  return (
    <ChatLayout>
      <ChatScreen
        messages={mockMessages.slice(0, 1)}
        isLoading
        inputValue={input}
        onInputChange={setInput}
        onSubmit={() => setInput('')}
        instructorQuestion={useAskInstructor()}
      />
    </ChatLayout>
  )
}

export const Loading: Story = {
  render: () => <LoadingStory />,
}

/** エラー表示 */
function WithErrorStory() {
  const [input, setInput] = useState('')
  return (
    <ChatLayout>
      <ChatScreen
        messages={mockMessages.slice(0, 2)}
        error="メッセージの送信に失敗しました。もう一度お試しください。"
        inputValue={input}
        onInputChange={setInput}
        onSubmit={() => setInput('')}
        instructorQuestion={useAskInstructor('LLM講座 2026 Spring')}
      />
    </ChatLayout>
  )
}

export const WithError: Story = {
  render: () => <WithErrorStory />,
}

function AnswerInterruptedStory({ traceSteps }: Readonly<Pick<ChatMessageItem, 'traceSteps'>>) {
  const [input, setInput] = useState('')
  return (
    <ChatLayout>
      <ChatScreen
        messages={[
          {
            id: 'question',
            role: 'user',
            content: '勾配降下法を、図を使って説明してください。',
            sequenceId: 'sequence-1',
            traceSteps,
          },
        ]}
        inputValue={input}
        onInputChange={setInput}
        onSubmit={() => setInput('')}
        onStartEditMessage={() => {}}
      />
    </ChatLayout>
  )
}

/** 回答の途中でアプリが終了し、質問だけが保存された会話 */
export const AnswerInterrupted: Story = {
  render: () => <AnswerInterruptedStory />,
}

/** 教材を作り終えたあと、回答の途中でアプリが終了した会話（デスクトップ版） */
export const AnswerInterruptedAfterMaterial: Story = {
  render: () => (
    <PlatformProvider value={{ openHtmlArtifact: () => {} }}>
      <AnswerInterruptedStory
        traceSteps={[
          {
            type: 'tool_call',
            toolCallId: 'call-1',
            toolName: 'write_html_artifact',
            status: 'completed',
            output: { result: JSON.stringify({ status: 'saved', artifact_id: 'material-1' }) },
          },
        ]}
      />
    </PlatformProvider>
  ),
}

function WithOperationErrorStory() {
  const [open, setOpen] = useState(true)
  return (
    <ChatLayout>
      <ChatScreen
        messages={mockMessages.slice(0, 2)}
        operationError={
          open
            ? {
                message: 'フィードバックを保存できませんでした。',
                onDismiss: () => setOpen(false),
              }
            : null
        }
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
      />
    </ChatLayout>
  )
}

export const WithOperationError: Story = {
  render: () => <WithOperationErrorStory />,
  play: async () => {
    const body = within(document.body)
    const dialog = body.getByRole('dialog')
    await expect(dialog).toHaveTextContent('フィードバックを保存できませんでした。')
    await userEvent.click(within(dialog).getByRole('button', { name: '閉じる' }))
    await expect(body.queryByRole('dialog')).not.toBeInTheDocument()
  },
}

// --- 講師への質問 ---

const QUESTION_TEXT = 'Attention機構について教えてください'

const sentStatusRow: ChatMessageItem = {
  id: 'iq-sent',
  role: 'instructor_question_status',
  instructorQuestionStatus: 'sent',
  instructorQuestionId: 'iq-1',
  content: '',
}

const answeredStatusRow: ChatMessageItem = {
  id: 'iq-answered',
  role: 'instructor_question_status',
  instructorQuestionStatus: 'answered',
  instructorQuestionId: 'iq-1',
  content: '',
}

function InstructorQuestionWaitingStory() {
  const [input, setInput] = useState('')
  const [panelOpen, setPanelOpen] = useState(false)

  const detail: InstructorQuestionDetailItem = {
    id: 'iq-1',
    status: 'open',
    scopeLabel: 'LLM講座 2026 Spring / 第3回',
    question: QUESTION_TEXT,
  }
  const sidebarQuestions: SidebarInstructorQuestion[] = [
    { id: 'iq-1', question: QUESTION_TEXT, status: 'open' },
  ]

  return (
    <ChatLayout
      instructorQuestions={sidebarQuestions}
      activeInstructorQuestionId={panelOpen ? 'iq-1' : undefined}
      onInstructorQuestionClick={() => setPanelOpen(true)}
    >
      <ChatScreen
        messages={[...mockMessages, sentStatusRow]}
        scopeLabel="LLM講座 2026 Spring"
        courses={mockSidebarProps.courses}
        activeCourseSlug="llm-2026s"
        inputValue={input}
        onInputChange={setInput}
        onSubmit={() => setInput('')}
        instructorQuestion={useAskInstructor('LLM講座 2026 Spring / 第3回')}
        instructorQuestionDetail={{
          open: panelOpen,
          onOpenChange: setPanelOpen,
          detail,
          onOpen: () => setPanelOpen(true),
        }}
      />
    </ChatLayout>
  )
}

/** 回答待ちの質問はタイムラインとサイドメニューの両方に出て、どちらからも詳細パネルを開ける */
export const InstructorQuestionWaiting: Story = {
  render: () => <InstructorQuestionWaitingStory />,
}

function InstructorQuestionAnsweredStory() {
  const [input, setInput] = useState('')
  const [panelOpen, setPanelOpen] = useState(false)
  const [unread, setUnread] = useState(true)

  const openPanel = () => {
    setPanelOpen(true)
    // 回答を表示した時点で既読化する（実装では POST /v1/instructor-questions/{id}/read）。
    setUnread(false)
  }

  const detail: InstructorQuestionDetailItem = {
    id: 'iq-1',
    status: 'answered',
    scopeLabel: 'LLM講座 2026 Spring / 第3回',
    question: QUESTION_TEXT,
    answer: `良い質問ですね。AI の説明に補足します。

QK^T を √d_k で割るのは、次元 d_k が大きいほど内積の分散が大きくなり、softmax が極端に尖って勾配が消えやすくなるためです。スケーリングで分散を 1 程度に保ち、学習を安定させています。

講義スライド p.12 の数値例も併せて確認してみてください。`,
  }
  const sidebarQuestions: SidebarInstructorQuestion[] = [
    { id: 'iq-1', question: QUESTION_TEXT, status: 'answered', unread },
  ]

  return (
    <ChatLayout
      instructorQuestions={sidebarQuestions}
      activeInstructorQuestionId={panelOpen ? 'iq-1' : undefined}
      onInstructorQuestionClick={openPanel}
    >
      <ChatScreen
        messages={[...mockMessages, sentStatusRow, answeredStatusRow]}
        scopeLabel="LLM講座 2026 Spring"
        courses={mockSidebarProps.courses}
        activeCourseSlug="llm-2026s"
        inputValue={input}
        onInputChange={setInput}
        onSubmit={() => setInput('')}
        instructorQuestion={useAskInstructor('LLM講座 2026 Spring / 第3回')}
        instructorQuestionDetail={{
          open: panelOpen,
          onOpenChange: setPanelOpen,
          detail,
          onOpen: openPanel,
        }}
      />
    </ChatLayout>
  )
}

/** 新着回答は未読ドット付きで出て、詳細パネルを開くと既読になる */
export const InstructorQuestionAnswered: Story = {
  render: () => <InstructorQuestionAnsweredStory />,
}

// --- メッセージ編集とバージョン分岐 ---

const seqVersions = [
  {
    user: 'Reactとは何ですか？',
    assistant: 'React は、ユーザーインターフェースを構築するための JavaScript ライブラリです。',
  },
  {
    user: 'Vueとは何ですか？',
    assistant: 'Vue は、UI を構築するためのプログレッシブな JavaScript フレームワークです。',
  },
  {
    user: 'Svelteとは何ですか？',
    assistant: 'Svelte は、ビルド時に最適化を行うコンパイラ型の UI フレームワークです。',
  },
]

function MessageVersionsStory() {
  const [input, setInput] = useState('')
  const [versionIndex, setVersionIndex] = useState(seqVersions.length - 1)
  const current = seqVersions[versionIndex]

  const messages: ChatMessageItem[] = [
    { id: 'ctx-user', role: 'user', content: 'プログラミングについて教えてください' },
    {
      id: 'ctx-assistant',
      role: 'assistant',
      content: 'もちろんです。どんなことが知りたいですか？',
    },
    {
      id: 'versioned-user',
      role: 'user',
      content: current.user,
      sequenceId: `seq-v${versionIndex}`,
      siblingCount: seqVersions.length,
      siblingIndex: versionIndex,
    },
    { id: 'versioned-assistant', role: 'assistant', content: current.assistant },
  ]

  return (
    <ChatLayout>
      <ChatScreen
        messages={messages}
        scopeLabel="LLM講座 2026 Spring"
        courses={mockSidebarProps.courses}
        activeCourseSlug="llm-2026s"
        inputValue={input}
        onInputChange={setInput}
        onSubmit={() => setInput('')}
        onSwitchVersion={(_messageId, direction) =>
          setVersionIndex((i) =>
            direction === 'prev' ? Math.max(0, i - 1) : Math.min(seqVersions.length - 1, i + 1)
          )
        }
      />
    </ChatLayout>
  )
}

/** 編集は往復を書き換えず新バージョンを足すので、‹ n/m › で質問と AI 応答をまとめて切り替えられる */
export const MessageVersions: Story = {
  render: () => <MessageVersionsStory />,
}

function MessageEditingStory() {
  const [input, setInput] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  // 編集対象の往復の各バージョン（質問文）。送信のたびに末尾へ追加される。
  const [versions, setVersions] = useState<string[]>(['Attention機構について教えてください'])
  const [versionIndex, setVersionIndex] = useState(0)

  const editableUserId = 'editable-user'
  const messages: ChatMessageItem[] = [
    {
      id: editableUserId,
      role: 'user',
      content: versions[versionIndex],
      sequenceId: 'seq-edit',
      parentSequenceId: 'seq-edit-parent',
      siblingCount: versions.length,
      siblingIndex: versionIndex,
    },
    {
      id: 'editable-assistant',
      role: 'assistant',
      content:
        '「' +
        versions[versionIndex] +
        '」という質問ですね。要点をかいつまんで説明します。（デモ用の固定応答）',
    },
  ]

  return (
    <ChatLayout>
      <ChatScreen
        messages={messages}
        scopeLabel="LLM講座 2026 Spring / 第2回"
        courses={mockSidebarProps.courses}
        activeCourseSlug="llm-2026s"
        activeLectureSlug="lecture-02"
        inputValue={input}
        onInputChange={setInput}
        onSubmit={() => setInput('')}
        editingMessageId={editingId}
        editDraft={draft}
        onStartEditMessage={(id) => {
          setDraft(versions[versionIndex])
          setEditingId(id)
        }}
        onEditDraftChange={setDraft}
        onCancelEdit={() => setEditingId(null)}
        onSubmitEdit={() => {
          // 編集 = CREATE: 既存の版は残したまま新しい版を足し、その版を表示する。
          setVersions((prev) => [...prev, draft])
          setVersionIndex(versions.length)
          setEditingId(null)
        }}
        onSwitchVersion={(_messageId, direction) =>
          setVersionIndex((i) =>
            direction === 'prev' ? Math.max(0, i - 1) : Math.min(versions.length - 1, i + 1)
          )
        }
      />
    </ChatLayout>
  )
}

/** 鉛筆 → textarea → 送信で新バージョンが足され、‹ n/m › で元の版に戻れる */
export const MessageEditing: Story = {
  render: () => <MessageEditingStory />,
}
