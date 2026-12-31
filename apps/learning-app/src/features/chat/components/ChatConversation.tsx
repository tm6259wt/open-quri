import { useState, useRef, useCallback, type ReactNode } from 'react'
import {
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Copy,
  MapPin,
  Send,
  SquarePen,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react'
import { ChatMarkdown } from '@/components/ui/chat-markdown'
import { ChatMessage } from '@/components/ui/chat-message'
import { ChatMessageActions, ChatMessageAction } from '@/components/ui/chat-message-actions'
import { CitationSources, type CitationSourceItem } from '@/components/ui/citation-sources'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ChatSuggestions, ChatSuggestion } from '@/components/ui/chat-suggestion'
import {
  PromptInput,
  PromptInputTextarea,
  PromptInputActions,
  PromptInputSubmit,
  PromptInputContextPicker,
  PromptInputContextChips,
} from '@/components/ui/prompt-input'
import type { PromptInputContextItem } from '@/components/ui/prompt-input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { useCopiedFlag } from '@/lib/useCopiedFlag'
import { useTranslation } from '@/i18n/messages'
import { getContentLocaleAttributes } from '@/lib/content-locale'
import { ScrollToBottomButton } from '@/components/ui/scroll-to-bottom-button'
import { useShowSentQuestion } from '../hooks/useShowSentQuestion'
import { InstructorQuestionDetailPanel } from './InstructorQuestionDetailPanel'
import { InstructorQuestionCoachmark } from './InstructorQuestionCoachmark'
import { InstructorQuestionPopover } from './InstructorQuestionPopover'
import { StreamingStatus } from './streaming-status'
import { ThoughtStepCollapsible } from './thought-step-collapsible'
import { shownSteps } from './tool-project'
import { ToolStepCollapsible } from './tool-step-collapsible'
import type {
  ChatInstructorQuestionConfig,
  ChatInstructorQuestionDetailConfig,
  ChatMessageItem,
} from '../types'
import { passageQuestion, type QuestionControls } from '../passageQuestion'
import { PassageQuestionCard } from './passage-question-card'
import { isSameFocus } from '../messageView'
import type { MessageFocus, StreamingState, ToolStep, TraceStepItem } from '../stores/chatStore'

// --- 型定義 ---

export type ScopeLecture = {
  slug: string
  title: string
  /** API が選んだタイトル翻訳の locale。 */
  titleLocale?: string
}

export type ScopeCourse = {
  slug: string
  title: string
  /** API が選んだタイトル翻訳の locale。 */
  titleLocale?: string
  lectures?: ScopeLecture[]
}

export type ChatConversationProps = {
  /** メッセージ一覧 */
  messages: ChatMessageItem[]
  passageQuestions?: QuestionControls
  /** 開いている教材の引用と回答中のページ番号から PDF に移動する。 */
  focusNavigation?: {
    materialId: string
    count: number
    pictureOf?: (focus: MessageFocus) => string | undefined
    jump: (focus: MessageFocus, page: number) => void
  }
  /** 引用元カードクリック時のコールバック */
  onCitationClick?: (source: CitationSourceItem) => void
  /** ストリーミング中かどうか */
  isLoading?: boolean
  /** バージョン切替の通信中かどうか */
  isSwitchingVersion?: boolean
  /** エラーメッセージ */
  error?: string | null
  /** 操作失敗を通知するダイアログ */
  operationError?: { message: string; onDismiss: () => void } | null
  /** 入力値 */
  inputValue: string
  /** 入力値変更コールバック */
  onInputChange: (value: string) => void
  /** 送信コールバック */
  onSubmit: (value: string) => void
  /** チャットが属するスコープの表示名（例: コース名、講義名） */
  scopeLabel?: string
  /** API で解決したスコープ名の実際の言語。保存済み旧ラベルでは未指定にする。 */
  scopeLabelLocale?: string
  /** 保存済みスコープ名など、UI 文言ではなくコンテンツ名として表示するか。 */
  scopeLabelIsContent?: boolean
  /** スコープ選択用コースツリー */
  courses?: ScopeCourse[]
  /** 現在選択中のコーススラッグ */
  activeCourseSlug?: string
  /** 現在選択中の講義スラッグ */
  activeLectureSlug?: string
  /** 「すべてのコースを対象に質問」クリック時のコールバック */
  onAllCoursesClick?: () => void
  /** コースクリック時のコールバック */
  onCourseClick?: (slug: string) => void
  /** 講義クリック時のコールバック */
  onLectureClick?: (courseSlug: string, lectureSlug: string) => void
  /** 追加済みコンテキスト */
  attachedContexts?: PromptInputContextItem[]
  /** 追加可能なコンテキスト */
  availableContexts?: PromptInputContextItem[]
  /** コンテキスト追加 */
  onAttachContext?: (item: PromptInputContextItem) => void
  /** コンテキスト削除 */
  onDetachContext?: (id: string) => void
  /** 空状態のサジェスト一覧 */
  suggestions?: string[]
  /** 空状態の案内文。未指定なら講義向けの既定文言。 */
  emptyPrompt?: string
  /** 空状態で案内文・サジェストの下に置く追加コンテンツ（教材ページの「最近のチャット」等）。 */
  emptyStateFooter?: ReactNode
  /** 入力欄プレースホルダ */
  placeholder?: string
  /** 入力欄の上に表示する追加コンテンツ（コンテキスト表示等） */
  inputPrefix?: ReactNode
  /** 空欄で送信したときに使う質問。省略すると空欄では送信できない。 */
  emptyMessage?: string
  /** 文を選んだ画面から質問欄にフォーカスを移すための参照。 */
  inputRef?: React.Ref<HTMLTextAreaElement>
  /** フィードバック変更時のコールバック。next=null は解除。 */
  onFeedback?: (messageId: string, next: 'good' | 'bad' | null) => void
  /** フィードバック保存中のメッセージ ID 集合。連打によるレースを防ぐため、該当メッセージの Good/Bad ボタンは disabled になる。 */
  pendingFeedbackMessageIds?: ReadonlySet<string>
  /** ストリーミング中の処理ステータス */
  streamingStatus?: StreamingState | null
  editingMessageId?: string | null
  editDraft?: string
  onStartEditMessage?: (messageId: string) => void
  onEditDraftChange?: (value: string) => void
  onCancelEdit?: () => void
  onSubmitEdit?: () => void
  onSwitchVersion?: (messageId: string, direction: 'prev' | 'next') => void
  /** 「講師にも質問する」機能。未指定なら AI 回答下にボタンを出さない。 */
  instructorQuestion?: ChatInstructorQuestionConfig
  /** 講師とのやりとり詳細パネル。タイムラインのステータス行クリックで開く。未指定なら出さない。 */
  instructorQuestionDetail?: ChatInstructorQuestionDetailConfig
}

// --- スコープPopover ---

function ScopePopover({
  label,
  labelLocale,
  labelIsContent,
  courses,
  activeCourseSlug,
  activeLectureSlug,
  onAllCoursesClick,
  onCourseClick,
  onLectureClick,
}: {
  label?: string
  labelLocale?: string
  labelIsContent?: boolean
  courses: ScopeCourse[]
  activeCourseSlug?: string
  activeLectureSlug?: string
  onAllCoursesClick?: () => void
  onCourseClick?: (slug: string) => void
  onLectureClick?: (courseSlug: string, lectureSlug: string) => void
}) {
  const t = useTranslation()
  const [open, setOpen] = useState(false)
  const isAllSelected = !activeCourseSlug

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button className="inline-flex items-center gap-1.5 rounded-full border border-border glass p-2 text-xs text-secondary-foreground transition-colors hover:text-foreground tap-target-y">
          <MapPin className="size-4" />
          {label && (
            <span {...(labelIsContent ? getContentLocaleAttributes(labelLocale) : {})}>
              {label}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-2 text-xs">
        <div className="flex flex-col gap-0.5">
          <button
            onClick={() => {
              onAllCoursesClick?.()
              setOpen(false)
            }}
            className={cn(
              'flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-start transition-colors hover:bg-muted',
              isAllSelected ? 'font-medium text-foreground' : 'text-secondary-foreground'
            )}
          >
            <span>{t('chat_scope_all_courses')}</span>
            {isAllSelected && <Check className="ms-auto size-3.5 shrink-0 text-foreground" />}
          </button>
          {courses.map((course) => (
            <ScopeTreeItem
              key={course.slug}
              course={course}
              activeCourseSlug={activeCourseSlug}
              activeLectureSlug={activeLectureSlug}
              onCourseClick={(slug) => {
                onCourseClick?.(slug)
                setOpen(false)
              }}
              onLectureClick={(cs, ls) => {
                onLectureClick?.(cs, ls)
                setOpen(false)
              }}
            />
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

function ScopeTreeItem({
  course,
  activeCourseSlug,
  activeLectureSlug,
  onCourseClick,
  onLectureClick,
}: {
  course: ScopeCourse
  activeCourseSlug?: string
  activeLectureSlug?: string
  onCourseClick?: (slug: string) => void
  onLectureClick?: (courseSlug: string, lectureSlug: string) => void
}) {
  const isActiveCourse = course.slug === activeCourseSlug
  const isCourseSelected = isActiveCourse && !activeLectureSlug
  const [expanded, setExpanded] = useState(isActiveCourse)
  const hasLectures = course.lectures && course.lectures.length > 0

  return (
    <div>
      <div className="flex items-center">
        {hasLectures ? (
          <button
            onClick={() => setExpanded(!expanded)}
            className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:text-foreground"
          >
            <ChevronRight
              className={cn(
                'size-3 transition-transform',
                expanded ? 'rotate-90' : 'rtl:rotate-180'
              )}
            />
          </button>
        ) : null}
        <button
          onClick={() => onCourseClick?.(course.slug)}
          className={cn(
            'flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2 py-1.5 text-start transition-colors hover:bg-muted',
            isCourseSelected ? 'font-medium text-foreground' : 'text-secondary-foreground'
          )}
        >
          <span className="truncate" {...getContentLocaleAttributes(course.titleLocale)}>
            {course.title}
          </span>
          {isCourseSelected && <Check className="ms-auto size-3.5 shrink-0 text-foreground" />}
        </button>
      </div>
      {expanded && hasLectures && (
        <div className="ms-[9px] flex flex-col gap-0.5 border-s border-border ps-[15px]">
          {course.lectures!.map((lecture) => {
            const isActive = isActiveCourse && lecture.slug === activeLectureSlug
            return (
              <button
                key={lecture.slug}
                onClick={() => onLectureClick?.(course.slug, lecture.slug)}
                className={cn(
                  'flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-start transition-colors hover:bg-muted',
                  isActive ? 'font-medium text-foreground' : 'text-secondary-foreground'
                )}
              >
                <span className="truncate" {...getContentLocaleAttributes(lecture.titleLocale)}>
                  {lecture.title}
                </span>
                {isActive && <Check className="ms-auto size-3.5 shrink-0 text-foreground" />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

// --- メッセージアクション ---

/** 講師への質問の初期値と、回答が参照する教材は、直前の質問から取る。 */
function precedingUser(messages: ChatMessageItem[], idx: number) {
  for (let i = idx - 1; i >= 0; i--) {
    if (messages[i].role === 'user') return messages[i]
  }
  return undefined
}

/** 講師とのやりとり本体は AI チャットに混ぜず、タイムラインにはステータスだけ出す。 */
function InstructorQuestionStatusMarker({
  status,
  onClick,
}: {
  status: 'sent' | 'answered'
  onClick?: (trigger: HTMLButtonElement) => void
}) {
  const t = useTranslation()
  const Icon = status === 'answered' ? CircleCheck : Send
  const label =
    status === 'answered'
      ? t('chat_instructor_question_status_answered')
      : t('chat_instructor_question_status_sent')
  return (
    <div className="flex justify-center">
      <button
        type="button"
        onClick={(event) => onClick?.(event.currentTarget)}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border bg-secondary/40 px-3 py-1 text-xs text-secondary-foreground transition-colors hover:bg-secondary hover:text-foreground"
      >
        <Icon className="size-3.5 shrink-0" aria-hidden="true" />
        <span>{label}</span>
        <ChevronRight className="size-3.5 shrink-0 opacity-60 rtl:rotate-180" aria-hidden="true" />
      </button>
    </div>
  )
}

/** アシスタントメッセージ本文を 2 秒間クリップボードにコピー。内部状態（copied）で完結する。 */
function CopyButton({ content }: { content: string }) {
  const t = useTranslation()
  const [copied, markCopied] = useCopiedFlag()

  const handleCopy = useCallback(async () => {
    await navigator.clipboard.writeText(content)
    markCopied()
  }, [content, markCopied])

  return (
    <ChatMessageAction label={t('chat_copy')} onClick={handleCopy}>
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </ChatMessageAction>
  )
}

/** Good/Bad トグル。完全に props 駆動で状態を持たない presentational。 */
function FeedbackButtons({
  messageId,
  feedback,
  onFeedback,
  disabled,
}: {
  messageId: string
  feedback: 'good' | 'bad' | null
  onFeedback: (messageId: string, next: 'good' | 'bad' | null) => void
  disabled: boolean
}) {
  const t = useTranslation()
  const isGoodSelected = feedback === 'good'
  const isBadSelected = feedback === 'bad'

  const handleClick = (next: 'good' | 'bad') => () => {
    // 同じボタン再押下で解除、逆側押下で上書き
    onFeedback(messageId, feedback === next ? null : next)
  }

  return (
    <>
      <ChatMessageAction
        label={t('chat_feedback_good')}
        active={isGoodSelected}
        aria-pressed={isGoodSelected}
        disabled={disabled}
        onClick={handleClick('good')}
      >
        <ThumbsUp className="size-3.5" fill={isGoodSelected ? 'currentColor' : 'none'} />
      </ChatMessageAction>
      <ChatMessageAction
        label={t('chat_feedback_bad')}
        active={isBadSelected}
        aria-pressed={isBadSelected}
        disabled={disabled}
        onClick={handleClick('bad')}
      >
        <ThumbsDown className="size-3.5" fill={isBadSelected ? 'currentColor' : 'none'} />
      </ChatMessageAction>
    </>
  )
}

function FocusQuote({
  focus,
  navigation,
}: {
  focus: MessageFocus
  navigation?: ChatConversationProps['focusNavigation']
}) {
  const t = useTranslation()
  const page = focus.page_number
  const picture = navigation?.pictureOf?.(focus)
  const quote = (
    <span className="flex min-w-0 items-center gap-2 border-s-2 border-accent ps-2 text-sm text-secondary-foreground">
      <bdi className="shrink-0 font-medium">{t('material_note_page', { page })}</bdi>
      {focus.type === 'material_page' ? null : picture ? (
        <img
          src={picture}
          className="h-8 max-w-28 rounded object-contain"
          alt={t('material_region')}
        />
      ) : (
        <bdi className="truncate">
          {focus.type === 'material_region' ? t('material_region') : focus.text}
        </bdi>
      )}
    </span>
  )
  return navigation?.materialId === focus.material_id && page <= navigation.count ? (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="max-w-[85%] tap-target-y"
      onClick={() => navigation.jump(focus, page)}
    >
      {quote}
    </Button>
  ) : (
    <div className="mb-1 max-w-[85%]">{quote}</div>
  )
}

function UserMessage({
  quote,
  message,
  isEditing,
  editDraft,
  actionsDisabled,
  onStartEdit,
  onEditDraftChange,
  onCancelEdit,
  onSubmitEdit,
  onSwitchVersion,
}: {
  message: ChatMessageItem
  quote?: ReactNode
  isEditing: boolean
  editDraft: string
  actionsDisabled: boolean
  onStartEdit?: (messageId: string) => void
  onEditDraftChange?: (value: string) => void
  onCancelEdit?: () => void
  onSubmitEdit?: () => void
  onSwitchVersion?: (messageId: string, direction: 'prev' | 'next') => void
}) {
  const t = useTranslation()
  const siblingCount = message.siblingCount ?? 1
  const siblingIndex = message.siblingIndex ?? 0
  const hasVersions = siblingCount > 1

  if (isEditing) {
    return (
      <div className="flex w-full justify-end">
        <div className="w-full max-w-[85%] rounded-xl bg-secondary px-3 py-2">
          <textarea
            aria-label={t('chat_edit_input_label')}
            dir="auto"
            lang=""
            value={editDraft}
            onChange={(event) => onEditDraftChange?.(event.target.value)}
            rows={3}
            autoFocus
            className="w-full resize-none bg-transparent text-base text-foreground outline-none"
          />
          <div className="mt-2 flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => onCancelEdit?.()}>
              {t('chat_edit_cancel')}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={actionsDisabled || editDraft.trim().length === 0}
              onClick={() => onSubmitEdit?.()}
            >
              {t('chat_edit_submit')}
            </Button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div data-slot="chat-question" className="group flex w-full flex-col items-end">
      {quote}
      <div className="flex w-full justify-end">
        <div
          dir="auto"
          lang=""
          className="max-w-[85%] break-words rounded-xl bg-secondary px-4 py-3 text-base text-foreground"
        >
          {message.content}
        </div>
      </div>
      {(onStartEdit || hasVersions) && (
        <div
          className={cn(
            'mt-1 flex items-center gap-2 opacity-100 transition-opacity',
            '[@media(hover:hover)]:opacity-0',
            '[@media(hover:hover)]:group-hover:opacity-100',
            '[@media(hover:hover)]:group-focus-within:opacity-100'
          )}
        >
          {onStartEdit && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={t('chat_edit_message')}
                  disabled={actionsDisabled}
                  onClick={() => onStartEdit(message.id)}
                  className="tap-target rounded-md p-1 text-muted-foreground hover:text-foreground disabled:opacity-40"
                >
                  <SquarePen className="size-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{t('chat_edit_message')}</TooltipContent>
            </Tooltip>
          )}
          {hasVersions && (
            <div className="flex items-center gap-1 text-xs text-muted-foreground">
              <button
                type="button"
                aria-label={t('chat_version_previous')}
                disabled={actionsDisabled || siblingIndex <= 0}
                onClick={() => onSwitchVersion?.(message.id, 'prev')}
                className="tap-target rounded p-0.5 transition-colors hover:text-foreground disabled:opacity-40"
              >
                <ChevronLeft className="size-3.5 rtl:rotate-180" />
              </button>
              <span>
                {t('chat_version_position', { current: siblingIndex + 1, total: siblingCount })}
              </span>
              <button
                type="button"
                aria-label={t('chat_version_next')}
                disabled={actionsDisabled || siblingIndex >= siblingCount - 1}
                onClick={() => onSwitchVersion?.(message.id, 'next')}
                className="tap-target rounded p-0.5 transition-colors hover:text-foreground disabled:opacity-40"
              >
                <ChevronRight className="size-3.5 rtl:rotate-180" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** 1 つの質問への回答のステップ。終わったものに、動いている途中のものを続ける */
function AnswerSteps({
  steps,
  className,
}: Readonly<{ steps: readonly TraceStepItem[]; className?: string }>) {
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {shownSteps(steps).map((step, i) =>
        step.type === 'thought' ? (
          <ThoughtStepCollapsible key={`thought-${i}`} content={step.content} />
        ) : (
          <ToolStepCollapsible key={step.toolCallId} step={step} />
        )
      )}
    </div>
  )
}

/** messages[idx] に付いた回答のステップ。live は、まだ付いていない、動いている途中のもの */
function renderAnswerSteps(
  messages: readonly ChatMessageItem[],
  idx: number,
  live: readonly ToolStep[] = []
): ReactNode {
  const { id, role, traceSteps = [] } = messages[idx]
  const steps = [...traceSteps, ...live.map((step) => ({ type: 'tool_call' as const, ...step }))]
  if (steps.length === 0) return null
  // 回答が届く前は質問、届いた後は回答に付く。書きかけの入力を失わないよう、どちらでも質問の ID を key にする
  const previous = messages[idx - 1]
  const belongsToQuestion =
    role === 'assistant' && previous?.role === 'user' && !previous.traceSteps?.length
  return (
    <AnswerSteps
      key={`steps-${belongsToQuestion ? previous.id : id}`}
      steps={steps}
      className={role === 'assistant' ? 'mb-3' : undefined}
    />
  )
}

// --- メインコンポーネント ---

/** メインチャットと教材チャットで共有する会話 UI。 */
export function ChatConversation({
  messages,
  onCitationClick,
  isLoading = false,
  isSwitchingVersion = false,
  error,
  operationError,
  inputValue,
  onInputChange,
  onSubmit,
  scopeLabel,
  scopeLabelLocale,
  scopeLabelIsContent,
  courses = [],
  activeCourseSlug,
  activeLectureSlug,
  onAllCoursesClick,
  onCourseClick,
  onLectureClick,
  attachedContexts = [],
  availableContexts = [],
  onAttachContext,
  onDetachContext,
  suggestions = [],
  emptyPrompt,
  emptyStateFooter,
  placeholder,
  inputPrefix,
  emptyMessage,
  inputRef,
  focusNavigation,
  passageQuestions,
  onFeedback,
  pendingFeedbackMessageIds,
  streamingStatus,
  editingMessageId,
  editDraft = '',
  onStartEditMessage,
  onEditDraftChange,
  onCancelEdit,
  onSubmitEdit,
  onSwitchVersion,
  instructorQuestion,
  instructorQuestionDetail,
}: ChatConversationProps) {
  const t = useTranslation()

  const hasMessages = messages.length > 0
  const instructorQuestionDetailTriggerRef = useRef<HTMLButtonElement>(null)
  const latestConversationMessageIndex = messages.reduce(
    (latest, message, index) => (message.role === 'instructor_question_status' ? latest : index),
    -1
  )

  const { listRef, showSentQuestion } = useShowSentQuestion(
    messages.filter((message) => message.role === 'user').length,
    isLoading
  )

  const lastMessage = messages[latestConversationMessageIndex]
  const inputPlaceholder =
    passageQuestions &&
    lastMessage &&
    passageQuestion(lastMessage, lastMessage.id, passageQuestions).kind === 'open' &&
    !emptyMessage
      ? t('material_example_placeholder')
      : (placeholder ?? t('chat_input_placeholder'))
  // 回答を受け取り終える前にアプリが終了すると、質問だけが保存されて会話の最後に残る
  const isAnswerInterrupted =
    !isLoading &&
    !error &&
    lastMessage?.role === 'user' &&
    lastMessage.sequenceId != null &&
    lastMessage.id !== editingMessageId

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = inputValue.trim() || emptyMessage
    if (!trimmed || isLoading || isSwitchingVersion) return
    showSentQuestion()
    onSubmit(trimmed)
  }

  return (
    <div className="flex h-full">
      {/* スレッド本体（左カラム）。詳細パネルを開くと lg+ では右に並んで幅を分け合う。 */}
      <div className="relative flex h-full min-w-0 flex-1 flex-col bg-background">
        {/* スコープ表示（フロート） */}
        {courses.length > 0 && (
          <div className="absolute end-4 top-3 z-10">
            <ScopePopover
              label={scopeLabel}
              labelLocale={scopeLabelLocale}
              labelIsContent={scopeLabelIsContent}
              courses={courses}
              activeCourseSlug={activeCourseSlug}
              activeLectureSlug={activeLectureSlug}
              onAllCoursesClick={onAllCoursesClick}
              onCourseClick={onCourseClick}
              onLectureClick={onLectureClick}
            />
          </div>
        )}

        {/* スクロールバー出現で本文幅が変わらないよう gutter を先に確保する */}
        <div
          ref={listRef}
          data-slot="chat-screen-messages"
          className="flex-1 overflow-y-auto [scrollbar-gutter:stable]"
        >
          {!hasMessages && !isLoading ? (
            <div className="flex h-full flex-col items-center justify-center gap-8 px-4">
              <div className="flex flex-col items-center gap-4">
                <p className="text-sm text-muted-foreground">
                  {emptyPrompt ?? t('chat_empty_prompt')}
                </p>
                {suggestions.length > 0 && (
                  <ChatSuggestions>
                    {suggestions.map((text) => (
                      <ChatSuggestion key={text} onClick={() => onSubmit(text)}>
                        {text}
                      </ChatSuggestion>
                    ))}
                  </ChatSuggestions>
                )}
              </div>
              {emptyStateFooter}
            </div>
          ) : (
            <div className={cn('px-4', courses.length > 0 ? 'pt-14' : 'pt-6')}>
              <div className="mx-auto max-w-2xl">
                <div className="space-y-4 pb-6">
                  {messages.flatMap((msg, idx) => {
                    const isStreaming = isLoading && idx === latestConversationMessageIndex
                    const coachmark =
                      !isLoading &&
                      idx === latestConversationMessageIndex &&
                      msg.role === 'assistant' &&
                      msg.content.trim().length > 0 &&
                      instructorQuestion?.canAskInstructor
                        ? instructorQuestion.coachmark
                        : undefined
                    const answerSteps = renderAnswerSteps(
                      messages,
                      idx,
                      isStreaming ? streamingStatus?.toolSteps : undefined
                    )
                    if (msg.role === 'instructor_question_status') {
                      const instructorQuestionId = msg.instructorQuestionId
                      return (
                        <InstructorQuestionStatusMarker
                          key={msg.id}
                          status={msg.instructorQuestionStatus ?? 'sent'}
                          onClick={
                            instructorQuestionId && instructorQuestionDetail
                              ? (trigger) => {
                                  instructorQuestionDetailTriggerRef.current = trigger
                                  instructorQuestionDetail.onOpen(instructorQuestionId)
                                }
                              : undefined
                          }
                        />
                      )
                    }
                    const previous = precedingUser(messages, idx)?.focus
                    if (msg.role === 'user') {
                      const focus = msg.focus
                      // 回答が届くまでと、届かずに止まった質問では、ステップを質問の下に出す
                      return [
                        <UserMessage
                          key={msg.id}
                          message={msg}
                          quote={
                            focus &&
                            (focus.type === 'material_page' || !isSameFocus(focus, previous)) ? (
                              <FocusQuote focus={focus} navigation={focusNavigation} />
                            ) : null
                          }
                          isEditing={editingMessageId === msg.id}
                          editDraft={editDraft}
                          actionsDisabled={isLoading || isSwitchingVersion}
                          onStartEdit={msg.sequenceId != null ? onStartEditMessage : undefined}
                          onEditDraftChange={onEditDraftChange}
                          onCancelEdit={onCancelEdit}
                          onSubmitEdit={onSubmitEdit}
                          onSwitchVersion={onSwitchVersion}
                        />,
                        answerSteps,
                      ]
                    }
                    // 回答のステップは本文の前に出す
                    return [
                      answerSteps,
                      <ChatMessage key={msg.id} role={msg.role}>
                        {msg.role === 'assistant' ? (
                          <>
                            <ChatMarkdown
                              dataImagesOnly
                              pages={
                                previous && focusNavigation?.materialId === previous.material_id
                                  ? {
                                      count: focusNavigation.count,
                                      jump: (page) => focusNavigation.jump(previous, page),
                                    }
                                  : undefined
                              }
                            >
                              {msg.content}
                            </ChatMarkdown>
                            {msg.citations && msg.citations.length > 0 && (
                              <CitationSources
                                sources={msg.citations}
                                onSourceClick={onCitationClick}
                              />
                            )}
                            {!isStreaming && (
                              <ChatMessageActions>
                                {onFeedback && (
                                  <FeedbackButtons
                                    messageId={msg.id}
                                    feedback={msg.feedback ?? null}
                                    onFeedback={onFeedback}
                                    disabled={pendingFeedbackMessageIds?.has(msg.id) ?? false}
                                  />
                                )}
                                <CopyButton content={msg.content} />
                                {instructorQuestion && (
                                  <InstructorQuestionPopover
                                    open={instructorQuestion.openForMessageId === msg.id}
                                    onOpenChange={(next) =>
                                      instructorQuestion.onOpenChange(msg.id, next)
                                    }
                                    canAskInstructor={instructorQuestion.canAskInstructor}
                                    disabledReason={instructorQuestion.disabledReason}
                                    scopeLabel={instructorQuestion.scopeLabel}
                                    scopeLabelLocale={instructorQuestion.scopeLabelLocale}
                                    initialQuestion={precedingUser(messages, idx)?.content ?? ''}
                                    onSubmit={(question) =>
                                      instructorQuestion.onSubmit(msg.id, question)
                                    }
                                    isSubmitting={
                                      instructorQuestion.openForMessageId === msg.id &&
                                      instructorQuestion.isSubmitting
                                    }
                                    submitted={
                                      instructorQuestion.openForMessageId === msg.id &&
                                      instructorQuestion.submitted
                                    }
                                    validationError={
                                      instructorQuestion.openForMessageId === msg.id
                                        ? instructorQuestion.validationError
                                        : null
                                    }
                                    highlighted={coachmark !== undefined}
                                  />
                                )}
                              </ChatMessageActions>
                            )}
                            <PassageQuestionCard
                              state={passageQuestion(
                                msg,
                                passageQuestions ? lastMessage?.id : msg.id,
                                passageQuestions
                              )}
                              onChoose={
                                passageQuestions &&
                                ((choice) => passageQuestions.choose(msg.id, choice))
                              }
                            />
                            {coachmark && (
                              <InstructorQuestionCoachmark onDismiss={coachmark.onDismiss} />
                            )}
                          </>
                        ) : (
                          msg.content
                        )}
                      </ChatMessage>,
                    ]
                  })}
                  {isAnswerInterrupted && (
                    <p className="text-sm text-muted-foreground">{t('chat_answer_interrupted')}</p>
                  )}
                  {/* 最初のトークン待ちも phase=null で表示し、応答ターン完了まで進行中表示を途切れさせない */}
                  {isLoading && <StreamingStatus phase={streamingStatus?.phase ?? null} />}
                </div>
                <ScrollToBottomButton scrollContainerRef={listRef} />
              </div>
            </div>
          )}
        </div>

        {/* エラーバナー */}
        {error && (
          <div className="border-t border-destructive/20 bg-destructive/10 px-4 py-2 text-center text-sm text-destructive">
            {error}
          </div>
        )}

        {/* safe-area を確保済みの親（教材パネル）が data-slot 経由で pb を上書きできるようにしてある */}
        <div
          data-slot="chat-screen-footer"
          className="shrink-0 px-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
        >
          <div className="mx-auto max-w-2xl">
            {inputPrefix}
            <PromptInput onSubmit={handleSubmit} disabled={isLoading || isSwitchingVersion}>
              <PromptInputContextChips items={attachedContexts} onRemove={onDetachContext} />
              <PromptInputTextarea
                ref={inputRef}
                placeholder={inputPlaceholder}
                value={inputValue}
                onChange={(e) => onInputChange(e.target.value)}
              />
              <PromptInputActions>
                <PromptInputContextPicker
                  attached={attachedContexts}
                  available={availableContexts}
                  onAttach={onAttachContext}
                  onDetach={onDetachContext}
                />
                <PromptInputSubmit>
                  <ArrowUp className="size-4" />
                  <span className="sr-only">{t('common_send')}</span>
                </PromptInputSubmit>
              </PromptInputActions>
            </PromptInput>
          </div>
        </div>
      </div>

      {/* 講師とのやりとり詳細パネル。lg+ ではスレッドの右に並ぶインライン側パネル、<lg では overlay。 */}
      {instructorQuestionDetail && (
        <InstructorQuestionDetailPanel
          open={instructorQuestionDetail.open}
          onOpenChange={instructorQuestionDetail.onOpenChange}
          detail={instructorQuestionDetail.detail}
          forceOverlay={instructorQuestionDetail.forceOverlay}
          restoreFocusRef={instructorQuestionDetailTriggerRef}
        />
      )}
      <Dialog
        open={operationError != null}
        onOpenChange={(open) => {
          if (!open) operationError?.onDismiss()
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('chat_operation_error_title')}</DialogTitle>
            <DialogDescription>{operationError?.message}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button>{t('common_close')}</Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
