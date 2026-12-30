import type { CitationSourceItem } from '@/components/ui/citation-sources'
import type { InstructorQuestionDetailItem } from './components/InstructorQuestionDetailPanel'
import type { MessageFocus, TraceStepItem } from './stores/chatStore'

/** 共通チャットのタイムラインに並べる表示モデル。 */
export type ChatMessageItem = {
  id: string
  role: 'user' | 'assistant' | 'instructor_question_status'
  content: string
  focus?: MessageFocus
  passageQuestion?: string
  citations?: CitationSourceItem[]
  /** 当該ユーザーが付けたフィードバック。null/未定義は未選択。 */
  feedback?: 'good' | 'bad' | null
  sequenceId?: string | null
  parentSequenceId?: string | null
  siblingIndex?: number | null
  siblingCount?: number | null
  siblingSequenceIds?: string[]
  traceSteps?: TraceStepItem[]
  /** role='instructor_question_status' のとき: ステータス種別と、開く対象の講師への質問の ID。 */
  instructorQuestionStatus?: 'sent' | 'answered'
  instructorQuestionId?: string
}

/** 「講師にも質問する」機能の状態とハンドラ。未指定ならボタンを表示しない。 */
export type ChatInstructorQuestionConfig = {
  /** 送信可能か（スコープ有・オープンな講師への質問無）。 */
  canAskInstructor: boolean
  /** 押せない理由（canAskInstructor=false のとき tooltip に表示）。 */
  disabledReason?: string
  /** 送信先スコープの表示名。 */
  scopeLabel?: string
  /** 送信先スコープ名の翻訳 locale。 */
  scopeLabelLocale?: string
  /** Popover を開いている assistant メッセージ ID（null/未指定なら全て閉じ）。 */
  openForMessageId?: string | null
  /** 開閉。対象メッセージ ID と open を受け取る。 */
  onOpenChange: (messageId: string, open: boolean) => void
  /** 送信。対象メッセージ ID と question_text を受け取る。 */
  onSubmit: (messageId: string, questionText: string) => void
  /** 送信中。 */
  isSubmitting?: boolean
  /** 送信成功後（確認ビュー表示）。 */
  submitted?: boolean
  /** バリデーションエラー（422）。 */
  validationError?: string | null
  coachmark?: { onDismiss: () => void }
}

/** 講師とのやりとり詳細パネルの状態とハンドラ。未指定ならパネルを出さない。 */
export type ChatInstructorQuestionDetailConfig = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 表示中の講師への質問の詳細（null なら空）。 */
  detail: InstructorQuestionDetailItem | null
  /** ステータス行クリックで、その instructorQuestionId の詳細を開く。 */
  onOpen: (instructorQuestionId: string) => void
  /** 画面幅に関わらず詳細パネルを overlay で開く。 */
  forceOverlay?: boolean
}

export type ChatHistoryItem = {
  id: string
  title: string
}
