import { useCallback, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { components } from '@quri/contracts/types'
import type { ScopeRef } from '../threadContext'
import { useClient } from '@/lib/api-context'
import { useTranslation } from '@/i18n/messages'
import type { InstructorQuestionDetailItem } from '../components/InstructorQuestionDetailPanel'
import { useChatStore, type InstructorQuestionEntry } from '../stores/chatStore'
import { useInstructorQuestionCoachmarkStore } from '../stores/instructorQuestionCoachmarkStore'
import { mapServerInstructorQuestion } from '../threadHydration'
import type {
  ChatInstructorQuestionConfig,
  ChatInstructorQuestionDetailConfig,
  ChatMessageItem,
} from '../types'
import { useInstructorQuestionAcceptance } from './useInstructorQuestionAcceptance'
import { useMarkInstructorQuestionReadOnOpen } from './useMarkInstructorQuestionReadOnOpen'
import { useScopeCourseDetail } from './useScopeCourseDetail'

type ServerInstructorQuestion = components['schemas']['InstructorQuestionThreadItem']

type InstructorQuestionErrorKey =
  | 'chat_ask_instructor_validation_error'
  | 'chat_ask_instructor_pending_reason'
  | 'chat_ask_instructor_not_allowed_error'
  | 'chat_thread_not_found_error'
  | 'chat_ask_instructor_submit_error'

/** 回答済みで 2 行出るのは意図どおり（送信と受信は別の出来事）。 */
export function mergeInstructorQuestionMarkers(
  base: { ts: number; item: ChatMessageItem }[],
  questions: InstructorQuestionEntry[]
): ChatMessageItem[] {
  if (questions.length === 0) return base.map((b) => b.item)
  const markers: { ts: number; item: ChatMessageItem }[] = questions.flatMap((q) => {
    const items: { ts: number; item: ChatMessageItem }[] = [
      {
        ts: q.askedAt,
        item: {
          id: `instructor-question-sent-${q.id}`,
          role: 'instructor_question_status',
          content: '',
          instructorQuestionStatus: 'sent',
          instructorQuestionId: q.id,
        },
      },
    ]
    if (q.answeredAt != null) {
      items.push({
        ts: q.answeredAt,
        item: {
          id: `instructor-question-answered-${q.id}`,
          role: 'instructor_question_status',
          content: '',
          instructorQuestionStatus: 'answered',
          instructorQuestionId: q.id,
        },
      })
    }
    return items
  })
  return [...base, ...markers].sort((a, b) => a.ts - b.ts).map((x) => x.item)
}

export type UseInstructorQuestionFlowOptions = {
  /** 対象スレッド。未確定（undefined）のあいだは送信しない。 */
  threadId: string | undefined
  /** チャットのスコープ。null は「未設定」で、送信させずスコープ選択を促す。 */
  scope: ScopeRef | null
  /** 送信先スコープの表示名（Popover と詳細パネルに出す）。 */
  scopeLabel: string
  /** 送信先スコープ名の翻訳 locale。不明なら省略する。 */
  scopeLabelLocale?: string
  /** 講師の回答はスレッドの外（lecture-console）で付くため、サーバーを真実として扱う。 */
  serverInstructorQuestions?: ServerInstructorQuestion[]
  /** 送信成功時にストアへ追加する前にスレッドを投入する（useMessageFeedback と同じ役割）。 */
  ensureStoreThread?: () => void
}

export type UseInstructorQuestionFlowResult = {
  /** サーバーとストアを合成した講師への質問一覧（タイムラインの合成に使う）。 */
  instructorQuestions: InstructorQuestionEntry[]
  /** 講師への質問ボタンを出さないときは undefined。 */
  instructorQuestion: ChatInstructorQuestionConfig | undefined
  /** 講師への質問の詳細表示。 */
  instructorQuestionDetail: ChatInstructorQuestionDetailConfig
  errorDialogMessage: string | null
  dismissErrorDialog: () => void
  /** URL に保持した詳細パネルの選択を解除する。 */
  clearDetailSelection: () => void
}

/** 講師への質問の送信可否・送信・詳細表示を管理する。 */
export function useInstructorQuestionFlow({
  threadId,
  scope,
  scopeLabel,
  scopeLabelLocale,
  serverInstructorQuestions,
  ensureStoreThread,
}: UseInstructorQuestionFlowOptions): UseInstructorQuestionFlowResult {
  const t = useTranslation()
  const client = useClient()
  const [searchParams, setSearchParams] = useSearchParams()

  const [openForMessageId, setOpenForMessageId] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [validationErrorKey, setValidationErrorKey] = useState<InstructorQuestionErrorKey | null>(
    null
  )
  const [errorDialogMessageKey, setErrorDialogMessageKey] =
    useState<InstructorQuestionErrorKey | null>(null)
  const validationError = validationErrorKey ? t(validationErrorKey) : null
  const errorDialogMessage = errorDialogMessageKey ? t(errorDialogMessageKey) : null
  const coachmarkDismissed = useInstructorQuestionCoachmarkStore((state) => state.dismissed)
  const dismissCoachmark = useInstructorQuestionCoachmarkStore((state) => state.dismiss)

  const storeInstructorQuestions = useChatStore((s) =>
    threadId ? s.threads.get(threadId)?.instructorQuestions : undefined
  )

  // effect で消すと切替後の 1 描画に前スレッドの送信状態が残るため、描画中に捨てる
  const [resetThreadId, setResetThreadId] = useState(threadId)
  if (resetThreadId !== threadId) {
    setResetThreadId(threadId)
    setOpenForMessageId(null)
    setIsSubmitting(false)
    setSubmitted(false)
    setValidationErrorKey(null)
    setErrorDialogMessageKey(null)
  }

  const courseSlug = scope?.type === 'course' || scope?.type === 'lecture' ? scope.courseSlug : null
  const lectureSlug = scope?.type === 'lecture' ? scope.lectureSlug : null

  // サーバーを真実とし、まだサーバーに載っていない楽観追加分だけを store から補完する
  const instructorQuestions = useMemo<InstructorQuestionEntry[]>(() => {
    const serverList = serverInstructorQuestions?.map(mapServerInstructorQuestion) ?? []
    const storeList = storeInstructorQuestions ?? []
    if (serverList.length === 0) return storeList
    const serverIds = new Set(serverList.map((q) => q.id))
    const storeOnly = storeList.filter((q) => !serverIds.has(q.id))
    return [...serverList, ...storeOnly]
  }, [storeInstructorQuestions, serverInstructorQuestions])

  // 取得前に開いて送れてしまわないよう、取得前（undefined）は未確認として送信させない
  const { data: scopeCourseDetail } = useScopeCourseDetail(courseSlug)
  const courseAllowsInstructorQuestion = scopeCourseDetail?.instructor_question_enabled === true

  const lectureAcceptanceStatus = useInstructorQuestionAcceptance({
    courseSlug,
    lectureSlug,
    windowDays: scopeCourseDetail?.instructor_question_window_days ?? null,
  })

  const hasOpenInstructorQuestion = useMemo(
    () => instructorQuestions.some((q) => q.status === 'open'),
    [instructorQuestions]
  )

  const canAskInstructor =
    scope !== null &&
    courseAllowsInstructorQuestion &&
    !hasOpenInstructorQuestion &&
    (lectureAcceptanceStatus === 'not_lecture_scope' || lectureAcceptanceStatus === 'within_window')
  const disabledReason = !scope
    ? t('chat_ask_instructor_scope_required')
    : hasOpenInstructorQuestion
      ? t('chat_ask_instructor_pending_reason')
      : lectureAcceptanceStatus === 'excluded'
        ? t('chat_ask_instructor_excluded_reason')
        : lectureAcceptanceStatus === 'outside_window'
          ? t('chat_ask_instructor_window_closed_reason')
          : undefined
  // スコープ未設定ではスコープ選択を促すため、無効ボタンとして出す
  const showInstructorQuestion = scope === null || courseAllowsInstructorQuestion

  // Popover の開閉。開き直したら前回の送信済み表示・エラーをリセットする。
  const handleOpenChange = useCallback(
    (messageId: string, open: boolean) => {
      setOpenForMessageId(open ? messageId : null)
      if (open) {
        dismissCoachmark()
        setSubmitted(false)
        setValidationErrorKey(null)
      }
    },
    [dismissCoachmark]
  )

  const handleSubmit = useCallback(
    async (messageId: string, questionText: string) => {
      if (!threadId) return
      setOpenForMessageId(messageId)
      setIsSubmitting(true)
      setValidationErrorKey(null)
      setErrorDialogMessageKey(null)

      // 成功後の例外まで送信失敗に化けると、再送が 409 で弾かれ続けるため try は送信だけに限る
      let created: components['schemas']['CreateInstructorQuestionResponse']
      try {
        // openapi-fetch の error は本文が空だと空文字（falsy）なので、成否は response.ok で見る
        const { data, response } = await client.POST(
          '/v1/threads/{thread_id}/instructor-questions',
          { params: { path: { thread_id: threadId } }, body: { question_text: questionText } }
        )
        if (!response.ok || !data) {
          setIsSubmitting(false)
          if (response.status === 422) {
            setValidationErrorKey('chat_ask_instructor_validation_error')
          } else if (response.status === 409) {
            setErrorDialogMessageKey('chat_ask_instructor_pending_reason')
          } else if (response.status === 403) {
            setErrorDialogMessageKey('chat_ask_instructor_not_allowed_error')
          } else if (response.status === 404) {
            setErrorDialogMessageKey('chat_thread_not_found_error')
          } else {
            setErrorDialogMessageKey('chat_ask_instructor_submit_error')
          }
          return
        }
        created = data
      } catch (err) {
        console.error('講師への質問の送信に失敗しました', err)
        setIsSubmitting(false)
        setErrorDialogMessageKey('chat_ask_instructor_submit_error')
        return
      }

      setIsSubmitting(false)
      // 質問はサーバーに作成済みなので、以降が throw しても画面は「送信済み」のまま止める。
      setSubmitted(true)
      // 以降の例外はアプリのバグなので握り潰さない。AI 対話を続けられるようチャットの状態には触れない
      ensureStoreThread?.()
      useChatStore
        .getState()
        .addInstructorQuestion(threadId, mapServerInstructorQuestion(created.instructor_question))
    },
    [threadId, client, ensureStoreThread]
  )

  // 詳細パネルで開く質問 ID は URL（?instructorQuestion=<id>）が single source of truth。
  const detailQuestionId = searchParams.get('instructorQuestion')

  // 詳細パネルの選択 ID を URL に一元管理する（id 指定で開く / null で閉じる）。
  const setDetailQuestionId = useCallback(
    (questionId: string | null) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          if (questionId === null) next.delete('instructorQuestion')
          else next.set('instructorQuestion', questionId)
          return next
        },
        { replace: true }
      )
    },
    [setSearchParams]
  )

  // 開いている質問エントリを先に派生させ、表示 DTO と既読化フックの入力を一本化する。
  const detailQuestion = useMemo<InstructorQuestionEntry | null>(
    () =>
      detailQuestionId
        ? (instructorQuestions.find((q) => q.id === detailQuestionId) ?? null)
        : null,
    [detailQuestionId, instructorQuestions]
  )

  // 詳細パネルに渡す表示用 DTO（store 状態 'closed' は表示語 'answered' に対応づける）
  const detail = useMemo<InstructorQuestionDetailItem | null>(() => {
    if (!detailQuestion) return null
    return {
      id: detailQuestion.id,
      status: detailQuestion.status === 'closed' ? 'answered' : 'open',
      scopeLabel,
      scopeLabelLocale,
      question: detailQuestion.questionText,
      ...(detailQuestion.answerText != null && { answer: detailQuestion.answerText }),
    }
  }, [detailQuestion, scopeLabel, scopeLabelLocale])

  // 回答済み・未読の質問の詳細パネルを開いた時にサーバへ既読化する（外部同期フック）。
  useMarkInstructorQuestionReadOnOpen(detailQuestion)

  const handleDetailOpenChange = useCallback(
    (open: boolean) => {
      if (!open) setDetailQuestionId(null)
    },
    [setDetailQuestionId]
  )

  const clearDetailSelection = useCallback(() => setDetailQuestionId(null), [setDetailQuestionId])
  const dismissErrorDialog = useCallback(() => setErrorDialogMessageKey(null), [])

  return {
    instructorQuestions,
    instructorQuestion: showInstructorQuestion
      ? {
          canAskInstructor,
          disabledReason,
          scopeLabel,
          scopeLabelLocale,
          openForMessageId,
          onOpenChange: handleOpenChange,
          onSubmit: handleSubmit,
          isSubmitting,
          submitted,
          validationError,
          coachmark: coachmarkDismissed ? undefined : { onDismiss: dismissCoachmark },
        }
      : undefined,
    instructorQuestionDetail: {
      open: detail !== null,
      onOpenChange: handleDetailOpenChange,
      detail,
      onOpen: setDetailQuestionId,
    },
    errorDialogMessage,
    dismissErrorDialog,
    clearDetailSelection,
  }
}
