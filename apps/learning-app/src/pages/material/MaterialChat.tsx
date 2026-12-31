import { type ReactNode, useCallback, useMemo, useState } from 'react'
import type { MaterialScreenProps } from '@/components/screen/material/material-screen'
import type { CitationSourceItem } from '@/components/ui/citation-sources'
import {
  CitationPreviewDialog,
  hydrateThreadFromServer,
  useChatStream,
  usePassageQuestion,
  useQuestionSettingStore,
  useChatStore,
  useInstructorQuestionFlow,
  useMessageFeedback,
  mergeInstructorQuestionMarkers,
  toChatMessageItemFromServer,
  toChatMessageItemFromStore,
  toOperationError,
  toStreamingStatus,
  useRenameThread,
  useScopeCourseDetail,
  type ChatMessageItem,
  type ContextReference,
  type ScopeRef,
} from '@/features/chat'
import { MaterialPreview } from '@/features/course'
import { trackEvent } from '@/lib/analytics'
import { useApi } from '@/lib/api-context'
import { useMaterialFocus } from './useMaterialFocus'

export type MaterialChatControls = Pick<
  MaterialScreenProps,
  | 'messages'
  | 'passageQuestions'
  | 'questionSetting'
  | 'isLoading'
  | 'error'
  | 'operationError'
  | 'inputValue'
  | 'onInputChange'
  | 'onSubmit'
  | 'onCitationClick'
  | 'onFeedback'
  | 'pendingFeedbackMessageIds'
  | 'instructorQuestion'
  | 'instructorQuestionDetail'
  | 'streamingStatus'
  | 'onNewChat'
  | 'chats'
  | 'allChats'
  | 'onChatClick'
  | 'onRenameChat'
>

// requestToken を捨てると、SSE 確定前の送信中スレッドを再描画できない。
type ActiveThread =
  | { kind: 'provisional'; requestToken: string }
  | { kind: 'confirmed'; id: string }

function threadIdOf(activeThread: ActiveThread | null) {
  if (activeThread === null) return null
  return activeThread.kind === 'provisional' ? activeThread.requestToken : activeThread.id
}

type MaterialChatProps = {
  /** 会話を続けたまま別の教材を開いたときに選択を解除する。 */
  materialId: string
  passageHelpEnabled: boolean
  pageInView: number | null
  courseSlug: string
  lectureSlug?: string | null
  materialTitle: string
  children: (
    chat: MaterialChatControls,
    selection: ReturnType<typeof useMaterialFocus>
  ) => ReactNode
}

export function MaterialChat({
  passageHelpEnabled,
  pageInView,
  materialId,
  courseSlug,
  lectureSlug,
  materialTitle,
  children,
}: Readonly<MaterialChatProps>) {
  const $api = useApi()
  const [inputValue, setInputValue] = useState('')
  const [activeThread, setActiveThread] = useState<ActiveThread | null>(null)
  // 仮 ID と実 ID を別の変数へ分けると、ストアと SSE の参照先が一致しない。
  const threadId = threadIdOf(activeThread)
  const confirmedThreadId = activeThread?.kind === 'confirmed' ? activeThread.id : null
  const [previewSource, setPreviewSource] = useState<CitationSourceItem | null>(null)
  const { sendMessage, isLoading, error } = useChatStream(threadId ?? undefined)
  const renameThread = useRenameThread()

  // スレッド一覧（同じ講義スコープでフィルタ）。全件は不要なため、API上限のlimit=50を指定する。
  const { data: threadsData } = $api.useQuery('get', '/v1/threads', {
    params: { query: { limit: 50 } },
  })

  const scopedChats = useMemo(() => {
    const threads = threadsData?.threads ?? []
    return threads
      .filter((t) => {
        const scope = t.scope
        if (
          typeof scope !== 'object' ||
          scope === null ||
          !('type' in scope) ||
          !('course_slug' in scope)
        )
          return false
        if (scope.course_slug !== courseSlug) return false
        if (lectureSlug) {
          return 'lecture_slug' in scope && scope.lecture_slug === lectureSlug
        }
        return scope.type === 'course'
      })
      .map((t) => ({ id: t.id, title: t.title }))
  }, [threadsData, courseSlug, lectureSlug])

  // ローカルで選択中のスレッドのメッセージを取得
  const thread = useChatStore((s) => (threadId ? s.threads.get(threadId) : undefined))

  // サーバー再取得を外すと、画面外で追加された講師回答が反映されない。
  const { data: serverThread } = $api.useQuery(
    'get',
    '/v1/threads/{thread_id}',
    { params: { path: { thread_id: confirmedThreadId! } } },
    { enabled: !!confirmedThreadId, staleTime: 30_000 }
  )

  // slug のままだと、講師への質問の送信先がユーザー向けのコース・講義名で表示されない。
  const { data: courseDetail } = useScopeCourseDetail(courseSlug)
  const { data: lectureDetail } = $api.useQuery(
    'get',
    '/v1/courses/{course_slug}/lectures/{lecture_slug}',
    { params: { path: { course_slug: courseSlug, lecture_slug: lectureSlug! } } },
    { enabled: !!lectureSlug }
  )

  // 教材の所属先以外を scope にすると、教材ページのチャットが別の履歴へ混ざる。
  const scope = useMemo<ScopeRef>(
    () =>
      lectureSlug
        ? {
            type: 'lecture',
            courseSlug,
            lectureSlug,
            label: lectureDetail?.title ?? lectureSlug,
          }
        : { type: 'course', courseSlug, label: courseDetail?.title ?? courseSlug },
    [courseSlug, lectureSlug, lectureDetail?.title, courseDetail?.title]
  )

  const ensureStoreThread = useCallback(() => {
    if (threadId && serverThread) hydrateThreadFromServer(threadId, serverThread)
  }, [threadId, serverThread])

  const { handleFeedback, pendingFeedbackMessageIds, feedbackError, dismissFeedbackError } =
    useMessageFeedback({ threadId: threadId ?? undefined, ensureStoreThread })

  const {
    instructorQuestions,
    instructorQuestion,
    instructorQuestionDetail,
    clearDetailSelection,
    errorDialogMessage,
    dismissErrorDialog,
  } = useInstructorQuestionFlow({
    threadId: threadId ?? undefined,
    scope,
    scopeLabel: scope.label,
    scopeLabelLocale: lectureSlug ? lectureDetail?.title_locale : courseDetail?.title_locale,
    serverInstructorQuestions: serverThread?.instructor_questions,
    ensureStoreThread,
  })

  const messages = useMemo<ChatMessageItem[]>(() => {
    // serverThread を使わないと、ストア復元前のメッセージが空になる。
    const base: { ts: number; item: ChatMessageItem }[] = thread?.messages?.length
      ? thread.messages.map((m) => ({ ts: m.timestamp, item: toChatMessageItemFromStore(m) }))
      : (serverThread?.messages ?? []).map((m) => ({
          ts: new Date(m.sent_at).getTime(),
          item: toChatMessageItemFromServer(m),
        }))
    return mergeInstructorQuestionMarkers(base, instructorQuestions)
  }, [thread?.messages, serverThread?.messages, instructorQuestions])

  const selection = useMaterialFocus(materialId, pageInView)
  const { enabled, setEnabled } = useQuestionSettingStore()
  const questions = usePassageQuestion(materialId, courseSlug)
  const handleSubmit = (text: string) => {
    // ストア未復元のまま送信すると既存スレッドへの追記が新規作成になる。
    ensureStoreThread()
    // scope.type を送ると教材ページ起点の analytics 集計が壊れる。
    const scopeType = 'material' as const
    // references を別々に作ると、送信内容と analytics の添付数がずれる。
    const references: ContextReference[] = []
    const location =
      !selection.sharing || selection.pageInView === null
        ? undefined
        : {
            segments: [
              { type: 'material' as const, id: materialId, page_number: selection.pageInView },
            ],
          }
    const requestToken = sendMessage(text, {
      threadId: threadId ?? undefined,
      scope: lectureSlug
        ? {
            type: 'lecture',
            courseSlug,
            lectureSlug,
            label: materialTitle,
          }
        : {
            type: 'course',
            courseSlug,
            label: materialTitle,
          },
      references,
      ...(location ? { location } : { focus: selection.focus }),
      // 札は次の質問にも付いたままなので、同じ対象への問いは一度だけ頼む
      onAnswerFinished: questions.beginSend(
        passageHelpEnabled && enabled && !!selection.focus && !selection.asked
      ),
      onThreadConfirmed: (realThreadId) => setActiveThread({ kind: 'confirmed', id: realThreadId }),
    })
    selection.markAsked()
    const targets = {
      has_passage: selection.focus?.type === 'material_passage',
      has_region: selection.focus?.type === 'material_region',
      has_page: selection.focus?.type === 'material_page',
      has_page_in_view: !!location,
    }
    // chat_message_send: クリック時即送信（SSE 確定前）
    if (threadId) {
      trackEvent('chat_message_send', {
        screen_name: 'material_detail',
        thread_kind: 'existing',
        thread_id: threadId,
        scope_type: scopeType,
        course_slug: courseSlug,
        ...(lectureSlug ? { lecture_slug: lectureSlug } : {}),
        attached_material_count: references.length,
        ...targets,
        message_length: text.length,
      })
    } else {
      trackEvent('chat_message_send', {
        screen_name: 'material_detail',
        thread_kind: 'new',
        thread_correlation_id: requestToken,
        scope_type: scopeType,
        course_slug: courseSlug,
        ...(lectureSlug ? { lecture_slug: lectureSlug } : {}),
        attached_material_count: references.length,
        ...targets,
        message_length: text.length,
      })
    }
    if (!threadId) setActiveThread({ kind: 'provisional', requestToken })
    setInputValue('')
  }

  const chat: MaterialChatControls = {
    messages,
    passageQuestions: questions.controls,
    questionSetting: passageHelpEnabled
      ? {
          enabled,
          onChange: (next) => {
            if (!next) questions.cancel()
            setEnabled(next)
          },
        }
      : undefined,
    isLoading,
    error,
    operationError: toOperationError(
      { message: errorDialogMessage, onDismiss: dismissErrorDialog },
      { message: feedbackError, onDismiss: dismissFeedbackError }
    ),
    inputValue,
    onInputChange: setInputValue,
    onSubmit: handleSubmit,
    onCitationClick: setPreviewSource,
    onFeedback: handleFeedback,
    pendingFeedbackMessageIds,
    // 仮 ID のスレッドはサーバーに無いので、講師への質問を渡さない。
    instructorQuestion: activeThread?.kind === 'provisional' ? undefined : instructorQuestion,
    instructorQuestionDetail,
    streamingStatus: toStreamingStatus(thread),
    // 詳細選択を残すとチャット切替後も前の詳細パネルが開き続ける。
    onNewChat: () => {
      setActiveThread(null)
      questions.changeChat()
      selection.changeChat()
      clearDetailSelection()
    },
    chats: scopedChats.slice(0, 5),
    allChats: scopedChats,
    onChatClick: (thread) => {
      setActiveThread({ kind: 'confirmed', id: thread.id })
      questions.changeChat()
      selection.changeChat()
      clearDetailSelection()
    },
    onRenameChat: (thread, title) => renameThread(thread.id, title),
  }

  return (
    <>
      {children(chat, selection)}
      <CitationPreviewDialog
        source={previewSource}
        onClose={() => setPreviewSource(null)}
        renderPreview={(source) => (
          <MaterialPreview
            materialId={source.materialId}
            documentId={source.documentId}
            initialPage={source.pageNumber}
          />
        )}
      />
    </>
  )
}
