import { useState, type ReactNode } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { ExternalLink, FolderOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  PassageAskButton,
  FocusChip,
  PageInViewChip,
  SelectionActions,
} from '@/components/material/material-focus'
import { MaterialScreen, type MaterialChatProps } from './material-screen'
import type { ChatMessageItem } from '@/features/chat'
import { AnnotationsPanel, type NoteSortOrder, type NoteView } from '@/features/annotations'
import { useTranslation } from '@/i18n/messages'

const meta = {
  title: 'Screens/MaterialScreen',
  component: MaterialScreen,
  tags: ['autodocs'],
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof MaterialScreen>

export default meta
type Story = StoryObj<typeof meta>

const mockMessages: ChatMessageItem[] = [
  {
    id: '1',
    role: 'user',
    content: 'この教材の Attention 機構について質問があります',
  },
  {
    id: '2',
    role: 'assistant',
    content: `はい、Attention機構についてお答えします。

Attentionは入力シーケンスの各要素間の関連度を計算し、重要な情報に焦点を当てる仕組みです。

## ポイント

- **Query**: 何を探しているか
- **Key**: 何が提供できるか
- **Value**: 実際に渡す情報

何について詳しく知りたいですか？`,
  },
]

/** メッセージ付き story で本番同様にフィードバック操作を有効にする。 */
const defaultChatActionProps = {
  onFeedback: () => {},
} satisfies Pick<MaterialChatProps, 'onFeedback'>

function PdfPlaceholder() {
  return (
    <div className="flex h-full items-center justify-center text-muted-foreground">
      <div className="text-center">
        <div className="mb-2 text-4xl">📄</div>
        <p>PDF ビューア領域</p>
        <p className="mt-1 text-xs">attention_mechanism.pdf</p>
      </div>
    </div>
  )
}

/** チャットパネル付き教材閲覧（ページ送りあり） */
function WithChatPanelStory() {
  const [panelOpen, setPanelOpen] = useState(true)
  const [input, setInput] = useState('')
  const [page, setPage] = useState(3)
  return (
    <MaterialScreen
      title="第3回: ニューラルネットワーク入門 / attention_mechanism.pdf"
      onClose={() => {}}
      currentPage={page}
      totalPages={12}
      onPrevPage={() => setPage((p) => Math.max(1, p - 1))}
      onNextPage={() => setPage((p) => Math.min(12, p + 1))}
      onDownload={() => {}}
      chatPanelOpen={panelOpen}
      onToggleChatPanel={() => setPanelOpen(!panelOpen)}
      messages={mockMessages}
      inputValue={input}
      onInputChange={setInput}
      onSubmit={() => setInput('')}
      {...defaultChatActionProps}
      suggestions={['この図を解説して', 'この数式の意味は？', '要約して']}
      onNewChat={() => {}}
      chats={[
        { id: '1', title: 'Transformerの仕組みについて' },
        { id: '2', title: 'Attentionの計算方法' },
      ]}
      allChats={[
        { id: '1', title: 'Transformerの仕組みについて' },
        { id: '2', title: 'Attentionの計算方法' },
        { id: '3', title: 'Self-Attentionの直感的理解' },
        { id: '4', title: 'Multi-Head Attentionとは' },
      ]}
    >
      <PdfPlaceholder />
    </MaterialScreen>
  )
}

export const WithChatPanel: Story = {
  render: () => <WithChatPanelStory />,
}

/** チャットパネル閉じた状態 */
function PanelClosedStory() {
  const [panelOpen, setPanelOpen] = useState(false)
  const [input, setInput] = useState('')
  return (
    <MaterialScreen
      title="第3回: ニューラルネットワーク入門 / attention_mechanism.pdf"
      onClose={() => {}}
      currentPage={1}
      totalPages={12}
      onPrevPage={() => {}}
      onNextPage={() => {}}
      chatPanelOpen={panelOpen}
      onToggleChatPanel={() => setPanelOpen(!panelOpen)}
      messages={[]}
      inputValue={input}
      onInputChange={setInput}
      onSubmit={() => setInput('')}
      suggestions={['この図を解説して', 'この数式の意味は？']}
    >
      <PdfPlaceholder />
    </MaterialScreen>
  )
}

export const PanelClosed: Story = {
  render: () => <PanelClosedStory />,
}

/** 空のチャット（サジェスト表示） */
function EmptyChatStory() {
  const [panelOpen, setPanelOpen] = useState(true)
  const [input, setInput] = useState('')
  return (
    <MaterialScreen
      title="第2回: Transformer アーキテクチャ / lecture_slides.pdf"
      onClose={() => {}}
      currentPage={1}
      totalPages={42}
      onPrevPage={() => {}}
      onNextPage={() => {}}
      chatPanelOpen={panelOpen}
      onToggleChatPanel={() => setPanelOpen(!panelOpen)}
      messages={[]}
      inputValue={input}
      onInputChange={setInput}
      onSubmit={() => setInput('')}
      suggestions={['この講義を要約して', '重要なポイントは？', '演習問題を出して']}
      onNewChat={() => {}}
      chats={[
        { id: '1', title: 'Transformerの仕組みについて' },
        { id: '2', title: 'Attentionの計算方法' },
      ]}
      allChats={[
        { id: '1', title: 'Transformerの仕組みについて' },
        { id: '2', title: 'Attentionの計算方法' },
        { id: '3', title: 'Self-Attentionの直感的理解' },
        { id: '4', title: 'Multi-Head Attentionとは' },
      ]}
    >
      <PdfPlaceholder />
    </MaterialScreen>
  )
}

export const EmptyChat: Story = {
  render: () => <EmptyChatStory />,
}

/** ストリーミング中 */
function LoadingStory() {
  const [panelOpen, setPanelOpen] = useState(true)
  const [input, setInput] = useState('')
  return (
    <MaterialScreen
      title="第3回: ニューラルネットワーク入門 / attention_mechanism.pdf"
      onClose={() => {}}
      currentPage={5}
      totalPages={12}
      chatPanelOpen={panelOpen}
      onToggleChatPanel={() => setPanelOpen(!panelOpen)}
      messages={mockMessages.slice(0, 1)}
      isLoading
      inputValue={input}
      onInputChange={setInput}
      onSubmit={() => setInput('')}
    >
      <PdfPlaceholder />
    </MaterialScreen>
  )
}

export const Loading: Story = {
  render: () => <LoadingStory />,
}

/** エラー表示 */
function WithErrorStory() {
  const [panelOpen, setPanelOpen] = useState(true)
  const [input, setInput] = useState('')
  return (
    <MaterialScreen
      title="第3回: ニューラルネットワーク入門 / attention_mechanism.pdf"
      onClose={() => {}}
      currentPage={3}
      totalPages={12}
      chatPanelOpen={panelOpen}
      onToggleChatPanel={() => setPanelOpen(!panelOpen)}
      messages={mockMessages}
      error="メッセージの送信に失敗しました。もう一度お試しください。"
      inputValue={input}
      onInputChange={setInput}
      onSubmit={() => setInput('')}
      {...defaultChatActionProps}
    >
      <PdfPlaceholder />
    </MaterialScreen>
  )
}

export const WithError: Story = {
  render: () => <WithErrorStory />,
}

/** ページ送りなし（外部リンク等） */
function NoPaginationStory() {
  const [panelOpen, setPanelOpen] = useState(true)
  const [input, setInput] = useState('')
  return (
    <MaterialScreen
      title="Attention Is All You Need"
      onClose={() => {}}
      chatPanelOpen={panelOpen}
      onToggleChatPanel={() => setPanelOpen(!panelOpen)}
      messages={[]}
      inputValue={input}
      onInputChange={setInput}
      onSubmit={() => setInput('')}
    >
      <div className="flex h-full items-center justify-center text-muted-foreground">
        <p>外部コンテンツ埋め込み領域</p>
      </div>
    </MaterialScreen>
  )
}

export const NoPagination: Story = {
  render: () => <NoPaginationStory />,
}

// --- Colab 連携済みノートブック ---

const COLAB_URL = 'https://colab.research.google.com/drive/1ud1Qqea58a_dstGbiPvdOSFh90n2x0IU'
const GOOGLE_DRIVE_URL = 'https://drive.google.com/drive/my-drive'

function NotebookPlaceholder() {
  return (
    <div className="flex h-full items-center justify-center text-muted-foreground">
      <div className="text-center">
        <div className="mb-2 text-4xl">📓</div>
        <p>ノートブックビューア領域</p>
        <p className="mt-1 text-xs">第3回演習_Transformer実装.ipynb</p>
      </div>
    </div>
  )
}

/** ヘッダー操作バーのアイコンリンク。ラベルは tooltip + aria-label で示す */
function HeaderIconLink({ href, label, icon }: { href: string; label: string; icon: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={label}
          className="p-2 text-secondary-foreground transition-colors hover:text-foreground tap-target"
        >
          {icon}
        </a>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function NotebookWithColabStory({ colabOpened }: { colabOpened: boolean }) {
  const [panelOpen, setPanelOpen] = useState(false)
  const [input, setInput] = useState('')
  return (
    <MaterialScreen
      onClose={() => {}}
      headerActions={
        colabOpened ? (
          <>
            <HeaderIconLink
              href={COLAB_URL}
              label="Colab で開く"
              icon={<ExternalLink className="size-4" />}
            />
            <HeaderIconLink
              href={GOOGLE_DRIVE_URL}
              label="マイドライブを開く"
              icon={<FolderOpen className="size-4" />}
            />
          </>
        ) : undefined
      }
      headerStandaloneActions={
        colabOpened ? undefined : (
          <Button variant="outline" size="sm" asChild>
            <a href={COLAB_URL} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="size-4" />
              Colab で開く
            </a>
          </Button>
        )
      }
      chatPanelOpen={panelOpen}
      onToggleChatPanel={() => setPanelOpen(!panelOpen)}
      messages={[]}
      inputValue={input}
      onInputChange={setInput}
      onSubmit={() => setInput('')}
    >
      <NotebookPlaceholder />
    </MaterialScreen>
  )
}

/** 導線が「Colab で開く」1 つの間は、ペイン開閉のピルの左にラベル付きボタンで置いて何ができるか示す */
export const NotebookWithColabAction: Story = {
  render: () => <NotebookWithColabStory colabOpened={false} />,
  play: async ({ canvas }) => {
    const colabLink = canvas.getByRole('link', { name: 'Colab で開く' })
    await expect(colabLink).toHaveAttribute('href', COLAB_URL)
    await expect(colabLink).toHaveAttribute('target', '_blank')
  },
}

/** 一度 Colab を開くと「マイドライブを開く」が加わり、ヘッダーが混まないようどちらもアイコン + tooltip にする */
export const NotebookWithGoogleDriveLink: Story = {
  render: () => <NotebookWithColabStory colabOpened={true} />,
  play: async ({ canvas }) => {
    const colabLink = canvas.getByRole('link', { name: 'Colab で開く' })
    await expect(colabLink).toHaveAttribute('href', COLAB_URL)
    const googleDriveLink = canvas.getByRole('link', { name: 'マイドライブを開く' })
    await expect(googleDriveLink).toHaveAttribute('href', GOOGLE_DRIVE_URL)
    await expect(googleDriveLink).toHaveAttribute('target', '_blank')
    await userEvent.hover(googleDriveLink)
    // tooltip は portal で描画されるため document.body から探す
    await expect(await within(document.body).findByRole('tooltip')).toHaveTextContent(
      'マイドライブを開く'
    )
  },
}

/** モバイル幅（iPhone SE）ではチャットパネルが全高の overlay として教材に重なる */
export const Mobile: Story = {
  // iOS 固有の dvh・safe-area・仮想キーボードは Chromium で再現しないため、実挙動は iOS Simulator で確かめる
  globals: { viewport: { value: 'iphoneSE' } },
  render: () => <WithChatPanelStory />,
}

function RenameChatStory({ saveFails = false }: { saveFails?: boolean }) {
  const [panelOpen, setPanelOpen] = useState(true)
  const [input, setInput] = useState('')
  const [chats, setChats] = useState([
    { id: '1', title: 'Transformerの仕組みについて' },
    { id: '2', title: 'Attentionの計算方法' },
  ])
  return (
    <MaterialScreen
      onClose={() => {}}
      currentPage={1}
      totalPages={42}
      chatPanelOpen={panelOpen}
      onToggleChatPanel={() => setPanelOpen(!panelOpen)}
      messages={[{ id: 'rename-user', role: 'user', content: 'この教材の要点を教えて' }]}
      inputValue={input}
      onInputChange={setInput}
      onSubmit={() => setInput('')}
      onNewChat={() => {}}
      chats={chats}
      allChats={chats}
      onRenameChat={async (chat, title) => {
        if (saveFails) throw new Error('rename failed')
        setChats((prev) => prev.map((c) => (c.id === chat.id ? { ...c, title } : c)))
      }}
    >
      <PdfPlaceholder />
    </MaterialScreen>
  )
}

// --- メッセージアクション（メインチャットと同じ機能一式） ---

const messagesWithActions: ChatMessageItem[] = [
  {
    id: '1',
    role: 'user',
    content: 'この教材の Attention 機構について質問があります',
  },
  {
    id: '2',
    role: 'assistant',
    content:
      'Attention は入力シーケンスの各要素間の関連度を計算し、重要な情報に焦点を当てる仕組みです。',
    feedback: 'good',
    citations: [
      {
        title: 'attention_mechanism.pdf',
        excerpt: 'Attention(Q, K, V) = softmax(QK^T / √d_k)V',
        materialId: 'mat-1',
        documentType: 'file',
        pageNumber: 7,
      },
    ],
  },
  {
    id: 'instructor-question-sent-iq-1',
    role: 'instructor_question_status',
    content: '',
    instructorQuestionStatus: 'sent',
    instructorQuestionId: 'iq-1',
  },
]

/** AI 回答の下にコピー / Good・Bad / 講師にも質問するのアクション行と引用元カードが並ぶ状態。 */
function WithMessageActionsStory() {
  const [panelOpen, setPanelOpen] = useState(true)
  const [input, setInput] = useState('')
  const [feedback, setFeedback] = useState<'good' | 'bad' | null>('good')
  const [openForMessageId, setOpenForMessageId] = useState<string | null>(null)

  return (
    <MaterialScreen
      onClose={() => {}}
      currentPage={7}
      totalPages={12}
      chatPanelOpen={panelOpen}
      onToggleChatPanel={() => setPanelOpen(!panelOpen)}
      messages={messagesWithActions.map((m) => (m.id === '2' ? { ...m, feedback } : m))}
      inputValue={input}
      onInputChange={setInput}
      onSubmit={() => setInput('')}
      onFeedback={(_id, next) => setFeedback(next)}
      onCitationClick={() => {}}
      instructorQuestion={{
        canAskInstructor: true,
        scopeLabel: '第3回: ニューラルネットワーク入門',
        openForMessageId,
        onOpenChange: (messageId, open) => setOpenForMessageId(open ? messageId : null),
        onSubmit: () => setOpenForMessageId(null),
      }}
      instructorQuestionDetail={{
        open: false,
        onOpenChange: () => {},
        detail: null,
        onOpen: () => {},
      }}
    >
      <PdfPlaceholder />
    </MaterialScreen>
  )
}

export const RenameChat: Story = {
  render: () => <RenameChatStory />,
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'チャット履歴' }))
    const page = within(document.body)
    const initialRow = page
      .getByRole('button', { name: 'Transformerの仕組みについて' })
      .closest('.group')
    const initialRowHeight = initialRow?.getBoundingClientRect().height
    await expect(initialRowHeight).toBeGreaterThan(0)
    await userEvent.click(page.getAllByRole('button', { name: /その他の操作/ })[0])
    await userEvent.click(page.getByRole('menuitem', { name: '名前を変更' }))
    const input = page.getByRole('textbox', { name: /の名前を変更$/ })
    await expect(input.closest('.group')?.getBoundingClientRect().height).toBe(initialRowHeight)
    await expect(input).toHaveStyle({ boxShadow: 'none' })
    await expect(input).toHaveClass('selection:bg-muted-foreground/25', 'selection:text-foreground')
    await userEvent.clear(input)
    await userEvent.type(input, 'Attentionの復習{enter}')
    const titleButton = page.getByRole('button', { name: 'Attentionの復習' })
    await waitFor(() => expect(titleButton).toHaveFocus())
    await expect(titleButton).toHaveStyle({ outlineStyle: 'none', textDecorationLine: 'none' })
  },
}

export const RenameChatSaveFailure: Story = {
  render: () => <RenameChatStory saveFails />,
  play: async ({ canvas }) => {
    const page = within(document.body)
    await userEvent.click(canvas.getByRole('button', { name: 'チャット履歴' }))
    await userEvent.click(page.getAllByRole('button', { name: /その他の操作/ })[0])
    await userEvent.click(page.getByRole('menuitem', { name: '名前を変更' }))
    const input = page.getByRole('textbox', { name: /の名前を変更$/ })
    await userEvent.clear(input)
    await userEvent.type(input, '保存に失敗する名前{enter}')
    const dialog = await page.findByRole('dialog', { name: '操作を完了できませんでした' })
    await userEvent.click(within(dialog).getByRole('button', { name: '閉じる' }))
    await expect(page.getByRole('textbox', { name: /の名前を変更$/ })).toHaveValue(
      '保存に失敗する名前'
    )
  },
}

export const WithMessageActions: Story = {
  render: () => <WithMessageActionsStory />,
  play: async ({ canvas }) => {
    const badButton = canvas.getByRole('button', { name: 'Bad' })
    await userEvent.click(badButton)
    await expect(badButton).toHaveAttribute('aria-pressed', 'true')

    await userEvent.click(canvas.getByRole('button', { name: '講師にも質問する' }))
    await expect(within(document.body).getByText('講師に質問する')).toBeVisible()
  },
}

/** サイドバー幅ではチャット本体を潰さないよう、詳細パネルはデスクトップでも overlay で重なる */
function InstructorQuestionDetailStory() {
  const [panelOpen, setPanelOpen] = useState(true)
  const [detailOpen, setDetailOpen] = useState(true)
  const [input, setInput] = useState('')

  return (
    <MaterialScreen
      onClose={() => {}}
      currentPage={7}
      totalPages={12}
      chatPanelOpen={panelOpen}
      onToggleChatPanel={() => setPanelOpen(!panelOpen)}
      messages={messagesWithActions}
      inputValue={input}
      onInputChange={setInput}
      onSubmit={() => setInput('')}
      instructorQuestionDetail={{
        open: detailOpen,
        onOpenChange: setDetailOpen,
        onOpen: () => setDetailOpen(true),
        detail: {
          id: 'iq-1',
          status: 'answered',
          scopeLabel: '第3回: ニューラルネットワーク入門',
          question: 'Attention の計算量が系列長の 2 乗になる理由が分かりません。',
          answer:
            'すべての要素同士の関連度を計算するため、系列長 n に対して n × n の組み合わせが必要になります。',
        },
      }}
    >
      <PdfPlaceholder />
    </MaterialScreen>
  )
}

export const WithInstructorQuestionDetail: Story = {
  render: () => <InstructorQuestionDetailStory />,
  play: async () => {
    const body = within(document.body)
    const dialog = body.getByRole('dialog', { name: '講師への質問' })
    await expect(within(dialog).getByText('講師からの回答')).toBeVisible()
    await userEvent.click(within(dialog).getByRole('button', { name: '閉じる' }))
    await expect(body.queryByRole('dialog', { name: '講師への質問' })).not.toBeInTheDocument()
  },
}

const annotationNotes: NoteView[] = [
  {
    id: 'note-attention',
    body: 'Attention のスコアは Q と K の内積。\n√d_k で割るのは、内積の分散を抑えるため。',
    page: { documentId: 'doc-ja', pageNumber: 12 },
    createdAt: '2026-11-26T09:00:00Z',
    saveStatus: 'idle',
  },
  {
    id: 'note-exam',
    body: 'この章は試験に出そう。あとで読み返す。',
    page: { documentId: 'doc-ja', pageNumber: 3 },
    createdAt: '2026-11-24T09:00:00Z',
    saveStatus: 'idle',
  },
]

const notebookNotes: NoteView[] = [
  {
    id: 'note-lr',
    body: '学習率を 0.001 に下げたら収束した。',
    page: null,
    createdAt: '2026-11-26T09:00:00Z',
    saveStatus: 'idle',
  },
]

/** チャットとメモを切り替えられるサイドパネル付きの教材閲覧 */
function WithAnnotationsStory({
  notebook = false,
  messages = mockMessages,
  closePending = false,
}: Readonly<{
  notebook?: boolean
  messages?: ChatMessageItem[]
  closePending?: boolean
}>) {
  const t = useTranslation()
  const [panelOpen, setPanelOpen] = useState(true)
  const [input, setInput] = useState('')
  const [page, setPage] = useState(3)
  const [notes, setNotes] = useState(notebook ? notebookNotes : annotationNotes)
  const [sortOrder, setSortOrder] = useState<NoteSortOrder>('newest')
  return (
    <MaterialScreen
      onClose={() => {}}
      closePendingMessage={closePending ? t('material_close_saving_annotations') : undefined}
      currentPage={notebook ? undefined : page}
      totalPages={notebook ? undefined : 12}
      chatPanelOpen={panelOpen}
      onToggleChatPanel={() => setPanelOpen(!panelOpen)}
      messages={messages}
      inputValue={input}
      onInputChange={setInput}
      onSubmit={() => setInput('')}
      {...defaultChatActionProps}
      onNewChat={() => {}}
      allChats={[{ id: '1', title: 'Transformerの仕組みについて' }]}
      annotationsPanel={
        <AnnotationsPanel
          viewer={
            notebook ? { kind: 'notebook' } : { kind: 'pdf', documentId: 'doc-ja', pageCount: 12 }
          }
          notes={notes}
          sortOrder={sortOrder}
          onSortOrderChange={setSortOrder}
          onCreateNote={() => {
            const id = crypto.randomUUID()
            const note: NoteView = {
              id,
              body: '',
              page: notebook ? null : { documentId: 'doc-ja', pageNumber: page },
              createdAt: new Date().toISOString(),
              saveStatus: 'idle',
            }
            setNotes((prev) => [note, ...prev])
            return id
          }}
          onNoteChange={(id, body) =>
            setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, body } : n)))
          }
          onNoteBlur={(id) => setNotes((prev) => prev.filter((n) => n.id !== id || n.body.trim()))}
          onNoteDelete={(id) => setNotes((prev) => prev.filter((n) => n.id !== id))}
          onPageJump={setPage}
        />
      }
    >
      {notebook ? <NotebookPlaceholder /> : <PdfPlaceholder />}
    </MaterialScreen>
  )
}

/** サイドパネルの上端でチャットとメモを切り替える。切り替えても入力は残る。チャット履歴と新規チャットのボタンは、チャットの表示中だけ出る */
export const WithAnnotations: Story = {
  render: () => <WithAnnotationsStory />,
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('tab', { name: 'メモ' }))
    await expect(canvas.queryByRole('button', { name: '新規チャット' })).not.toBeInTheDocument()
  },
}

/** モバイル幅（1024px 未満）では、チャットと同じく、教材に重なるオーバーレイの中でメモに切り替える。2 つのタブは同じ幅にそろえる */
export const WithAnnotationsMobile: Story = {
  globals: { viewport: { value: 'iphoneSE' } },
  render: () => <WithAnnotationsStory />,
  play: async () => {
    // overlay は body 直下に portal されるため body から探す
    const body = within(document.body)
    await userEvent.click(await body.findByRole('tab', { name: 'メモ' }))
    await expect(body.getByRole('button', { name: '付箋を作成' })).toBeVisible()

    const tablist = body.getByRole('tablist', { name: 'パネルの切り替え' })
    const tabs = tablist.getBoundingClientRect()
    const close = body.getByRole('button', { name: 'パネルを閉じる' }).getBoundingClientRect()
    const row = tablist.parentElement!.getBoundingClientRect()
    await expect(tabs.right).toBeLessThanOrEqual(close.left)
    await expect(Math.abs(tabs.left + tabs.right - (row.left + row.right))).toBeLessThan(2)
    const [chatTab, annotationsTab] = within(tablist)
      .getAllByRole('tab')
      .map((tab) => tab.getBoundingClientRect().width)
    await expect(Math.abs(chatTab - annotationsTab)).toBeLessThan(1)
  },
}

/** 会話が長くても、「チャット」タブの入力欄がパネルの下端からはみ出さない */
export const WithAnnotationsLongChat: Story = {
  render: () => (
    <WithAnnotationsStory
      messages={Array.from({ length: 8 }, (_, i) =>
        mockMessages.map((m) => ({ ...m, id: `${m.id}-${i}` }))
      ).flat()}
    />
  ),
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('tab', { name: 'チャット' }))
    const panel = canvas.getByRole('tabpanel', { name: 'チャット' })
    const input = within(panel).getByRole('textbox')
    await expect(input.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      panel.getBoundingClientRect().bottom
    )
  },
}

/** Notebook の教材にはページがないため並び順のプルダウンを表示せず、タブのすぐ下に「付箋を作成」ボタンを置く */
export const WithAnnotationsNotebook: Story = {
  render: () => <WithAnnotationsStory notebook />,
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('tab', { name: 'メモ' }))
    await expect(canvas.getByRole('button', { name: '付箋を作成' })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: /並び順/ })).not.toBeInTheDocument()
  },
}

/** 教材を閉じる前に付箋を保存している間、閉じるボタンの隣に保存中であることを表示する */
export const ClosingWhileSavingAnnotations: Story = {
  render: () => <WithAnnotationsStory closePending />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: '閉じる' })).toBeDisabled()
    await expect(canvas.getByText('メモを保存しています…')).toBeVisible()
  },
}

const pageFocus = { type: 'material_page' as const, material_id: 'lru', page_number: 2 }

function PageStory({ initial }: { initial: 'sharing' | 'private' | 'chosen' }) {
  const [sharing, setSharing] = useState(initial !== 'private')
  const [chosen, setChosen] = useState(initial === 'chosen')
  const [input, setInput] = useState('')
  const t = useTranslation()
  return (
    <MaterialScreen
      onClose={() => {}}
      currentPage={2}
      totalPages={3}
      chatPanelOpen
      inputValue={input}
      onInputChange={setInput}
      selectedFocus={chosen ? pageFocus : undefined}
      placeholder={chosen ? t('material_passage_placeholder') : undefined}
      emptyMessage={chosen ? t('material_page_question') : undefined}
      inputPrefix={
        chosen ? (
          <FocusChip focus={pageFocus} onRemove={() => setChosen(false)} />
        ) : (
          <PageInViewChip
            page={2}
            sharing={sharing}
            onToggle={() => setSharing(!sharing)}
            onChoose={() => setChosen(true)}
          />
        )
      }
    >
      <div className="flex h-full items-center justify-center p-4">
        <div className={chosen ? 'quri-region-frame w-full' : 'w-full'}>
          <PdfPlaceholder />
        </div>
      </div>
    </MaterialScreen>
  )
}

/** 読んでいるページを添えて質問する。 */
export const PageInView: Story = { render: () => <PageStory initial="sharing" /> }

/** 自動でページを伝えない間も、自分で選んで質問できる。 */
export const PageNotShared: Story = { render: () => <PageStory initial="private" /> }

/** 質問を言葉にできないときも、ページ全体を選んで送れる。 */
export const WholePage: Story = { render: () => <PageStory initial="chosen" /> }

/** 右から読むときも選択と解除をキーボードで操作できる。 */
export const PageInViewRtl: Story = {
  ...PageInView,
  globals: { locale: 'ar' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    const choose = await canvas.findByRole('button', { name: 'اختيار الصفحة كاملة' })
    await expect(getComputedStyle(choose).direction).toBe('rtl')
    await expect(canvas.getByText('أنت تشاهد ص. 2')).toBeVisible()
    choose.focus()
    await userEvent.keyboard('{Enter}')
    await expect(canvas.getByRole('textbox')).toHaveFocus()
    await userEvent.tab({ shift: true })
    await expect(canvas.getByRole('button', { name: 'إزالة الصفحة كاملة' })).toHaveFocus()
    await userEvent.keyboard(' ')
    await expect(canvas.getByRole('button', { name: 'إيقاف مشاركة الصفحة الحالية' })).toBeVisible()
  },
}

function SelectedFigureStory() {
  const [selected, setSelected] = useState(true)
  const [open, setOpen] = useState(false)
  const focus = {
    type: 'material_region' as const,
    material_id: 'lru',
    page_number: 2,
    box: { left: 0.1, top: 0.2, width: 0.52, height: 0.65 },
  }
  const remove = () => setSelected(false)
  return (
    <MaterialScreen
      onClose={() => {}}
      currentPage={2}
      totalPages={3}
      chatPanelOpen={open}
      onToggleChatPanel={() => setOpen(!open)}
      selectedFocus={selected ? focus : undefined}
      inputPrefix={selected && <FocusChip focus={focus} onRemove={remove} />}
    >
      <div className="relative flex h-full items-center justify-center">
        <button
          className={selected ? 'quri-region-frame p-4' : 'p-4'}
          onClick={() => setSelected(true)}
        >
          <span className="grid grid-cols-2 gap-3 text-start text-xl">
            <span>A</span>
            <span>1 分前</span>
            <span>B</span>
            <span>20 分前</span>
            <span>C</span>
            <span>5 時間前</span>
          </span>
        </button>
        {selected && !open && (
          <SelectionActions region={{ onAsk: () => setOpen(true), onRemove: remove }} />
        )}
      </div>
    </MaterialScreen>
  )
}

/** チャットを閉じたまま表を選び、枠を確かめてから質問する。 */
export const SelectedFigure: Story = {
  render: () => <SelectedFigureStory />,
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: '選んだ所を外す' }))
    await expect(canvas.queryByRole('button', { name: '選んだ所を聞く' })).not.toBeInTheDocument()
    await userEvent.click(canvas.getByRole('button', { name: /5 時間前/ }))
    await expect(canvas.getByRole('button', { name: '選んだ所を聞く' })).toBeVisible()
  },
}

function PassageStory({
  text = '同様の流れで、E が来たときに捨てる物を決める。',
}: {
  text?: string
}) {
  const [selected, setSelected] = useState(true)
  const [page, setPage] = useState(3)
  const focus = { type: 'material_passage' as const, material_id: 'lru', page_number: 3, text }
  return (
    <MaterialScreen
      onClose={() => {}}
      currentPage={page}
      totalPages={3}
      chatPanelOpen
      messages={[
        { id: 'question', role: 'user', content: 'この文の意味が分からないです。', focus },
        {
          id: 'reply',
          role: 'assistant',
          content: 'p.2 の図では、最後に使ったのがいちばん前なのは C です。',
        },
      ]}
      focusNavigation={{ materialId: 'lru', count: 3, jump: (_, page) => setPage(page) }}
      inputPrefix={selected && <FocusChip focus={focus} onRemove={() => setSelected(false)} />}
    >
      <div className="mx-auto flex h-full max-w-xl flex-col items-start justify-center gap-3 px-6">
        {page === 3 ? (
          <>
            <p className="line-clamp-4" dir="auto">
              {text}
            </p>
            <PassageAskButton text={text} onAsk={() => setSelected(true)} />
          </>
        ) : (
          <p>満杯の所に D が届く。</p>
        )}
      </div>
    </MaterialScreen>
  )
}

/** 元の文を見ながら、同じ箇所について質問を続ける。 */
export const Passage: Story = {
  render: () => <PassageStory />,
  play: async ({ canvasElement }) => {
    const button = await within(canvasElement).findByRole('button', { name: 'p.2' })
    const lineHeight = parseFloat(getComputedStyle(button.closest('p')!).lineHeight)
    await expect(button.getBoundingClientRect().height).toBeLessThanOrEqual(lineHeight)
  },
}
export const PassageDark: Story = { ...Passage, globals: { theme: 'dark' } }
/** 長い引用も入力欄の幅に収める。 */
export const LongPassage: Story = {
  render: () => (
    <PassageStory text={'最後に使った時刻がいちばん古い物を捨てて、空きを作ります。'.repeat(20)} />
  ),
}
/** 右から読む文でもページ番号と本文を区別できる。 */
export const PassageRtl: Story = {
  globals: { locale: 'ar' },
  render: () => <PassageStory text="نحذف العنصر الذي مرّ أطول وقت على آخر استخدام له." />,
}
