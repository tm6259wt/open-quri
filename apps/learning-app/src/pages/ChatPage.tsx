import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams, Navigate } from 'react-router-dom'
import { ChatScreen } from '@/components/screen/chat/chat-screen'
import type { CitationSourceItem } from '@/components/ui/citation-sources'
import {
  CitationPreviewDialog,
  type ChatMessageItem,
  hydrateThreadFromServer,
  useChatStream,
  useChatStore,
  mapServerScope,
  mergeInstructorQuestionMarkers,
  toChatMessageItemFromServer,
  toChatMessageItemFromStore,
  toOperationError,
  toStreamingStatus,
  collectKnownReferenceLabels,
  restoreReferenceLabels,
  serverMessageToStore,
  useInstructorQuestionFlow,
  useMessageFeedback,
  toContextItem,
  toMaterialReference,
  type ScopeRef,
} from '@/features/chat'
import { MaterialPreview } from '@/features/course'
import { RecommendedQuestionsCard } from '@/features/recommendations'
import type { PromptInputContextItem } from '@/components/ui/prompt-input'
import { selectedMaterialDocument } from '@/lib/material-document'
import { useApi, useClient } from '@/lib/api-context'
import { useTranslation } from '@/i18n/messages'
import { trackEvent } from '@/lib/analytics'

export default function ChatPage() {
  const t = useTranslation()
  const { threadId } = useParams<{ threadId: string }>()
  const [inputValue, setInputValue] = useState('')
  const [isScopePending, setIsScopePending] = useState(false)
  const [previewSource, setPreviewSource] = useState<CitationSourceItem | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const [localActionError, setLocalActionError] = useState<string | null>(null)
  const versionSwitchOperationRef = useRef(new Map<string, number>())
  const currentThreadIdRef = useRef(threadId)
  currentThreadIdRef.current = threadId
  const referenceLabelCacheRef = useRef<ReadonlyMap<string, string>>(new Map())
  const $api = useApi()
  const client = useClient()

  // --- データ取得 ---

  // ストアからスレッド状態を取得（ストリーミング中やhydrate済みのスレッド）
  const thread = useChatStore((s) => (threadId ? s.threads.get(threadId) : undefined))

  // requestToken → realThreadId のリダイレクトマップ
  const redirectTo = useChatStore((s) => (threadId ? s.pendingRedirects.get(threadId) : undefined))

  // 画面外で更新される講師の回答を反映するため、スレッド詳細も取得する。
  const { data: serverThread } = $api.useQuery(
    'get',
    '/v1/threads/{thread_id}',
    { params: { path: { thread_id: threadId! } } },
    { enabled: !!threadId && !redirectTo && thread?.confirmed !== false, staleTime: 30_000 }
  )

  // ストリーミング状態（threadId で追跡）
  const { sendMessage, isLoading, error } = useChatStream(threadId)

  const ensureStoreThread = useCallback(() => {
    if (threadId && serverThread) hydrateThreadFromServer(threadId, serverThread)
  }, [threadId, serverThread])

  const { handleFeedback, pendingFeedbackMessageIds, feedbackError, dismissFeedbackError } =
    useMessageFeedback({ threadId, ensureStoreThread })

  // --- 表示データの派生（ストア優先、なければサーバーデータから） ---

  // スコープ: ストア → サーバー → null
  const effectiveScope = useMemo(
    () => thread?.scope ?? (serverThread?.scope ? mapServerScope(serverThread.scope) : null),
    [thread?.scope, serverThread?.scope]
  )

  const activeScopeCourseSlug =
    effectiveScope?.type === 'course' || effectiveScope?.type === 'lecture'
      ? effectiveScope.courseSlug
      : undefined
  const activeScopeLectureSlug =
    effectiveScope?.type === 'lecture' ? effectiveScope.lectureSlug : undefined

  // スコープポップオーバー用コース一覧
  const { data: coursesData } = $api.useQuery('get', '/v1/users/me/courses')

  const scopeDisplay = useMemo(() => {
    if (!effectiveScope) return { label: t('chat_scope_all_courses_label'), isContent: false }
    const course = coursesData?.find((c) => c.slug === effectiveScope.courseSlug)
    if (effectiveScope.type === 'course') {
      return course
        ? { label: course.title, locale: course.title_locale, isContent: true }
        : { label: effectiveScope.label, isContent: true }
    }
    const lecture = course?.lectures.find((l) => l.slug === effectiveScope.lectureSlug)
    if (lecture) {
      return { label: lecture.title, locale: lecture.title_locale, isContent: true }
    }
    return { label: effectiveScope.label, isContent: true }
  }, [effectiveScope, coursesData, t])

  const scopeLabel = scopeDisplay.label

  const scopeCourses = useMemo(() => {
    return (coursesData ?? []).map((c) => ({
      slug: c.slug,
      title: c.title,
      titleLocale: c.title_locale,
      lectures: c.lectures.map((l) => ({
        slug: l.slug,
        title: l.title,
        titleLocale: l.title_locale,
      })),
    }))
  }, [coursesData])

  const attachedContexts = useMemo(
    () => (thread?.references ?? []).map(toContextItem),
    [thread?.references]
  )

  // スコープに応じた教材をコンテキスト候補として取得
  const { data: scopeMaterials } = $api.useQuery(
    'get',
    '/v1/courses/{course_slug}/lectures/{lecture_slug}/materials',
    {
      params: {
        path: {
          course_slug: activeScopeCourseSlug!,
          lecture_slug: activeScopeLectureSlug!,
        },
        query: { visible: true },
      },
    },
    { enabled: !!activeScopeCourseSlug && !!activeScopeLectureSlug }
  )
  const { data: courseScopeMaterials } = $api.useQuery(
    'get',
    '/v1/courses/{course_slug}/materials',
    { params: { path: { course_slug: activeScopeCourseSlug! }, query: { visible: true } } },
    { enabled: !!activeScopeCourseSlug && !activeScopeLectureSlug }
  )

  const availableContexts = useMemo(() => {
    const rawMaterials = scopeMaterials ?? courseScopeMaterials ?? []
    return rawMaterials.map((m) => {
      const parts = [m.course_title, m.lecture_title].filter(Boolean)
      const selected = selectedMaterialDocument(m)
      return {
        id: m.id,
        title: selected.title,
        // 添付した時点のドキュメントを参照へ固定するため、候補にも持たせる
        documentId: selected.id,
        description: parts.length > 0 ? parts.join('/') : undefined,
      }
    })
  }, [scopeMaterials, courseScopeMaterials])

  const {
    instructorQuestions,
    instructorQuestion,
    instructorQuestionDetail,
    errorDialogMessage,
    dismissErrorDialog,
  } = useInstructorQuestionFlow({
    threadId,
    scope: effectiveScope,
    scopeLabel,
    scopeLabelLocale: scopeDisplay.locale,
    serverInstructorQuestions: serverThread?.instructor_questions,
    ensureStoreThread,
  })

  const messages = useMemo<ChatMessageItem[]>(() => {
    const base: { ts: number; item: ChatMessageItem }[] = thread?.messages?.length
      ? thread.messages.map((m) => ({ ts: m.timestamp, item: toChatMessageItemFromStore(m) }))
      : serverThread?.messages?.length
        ? serverThread.messages.map((m) => ({
            ts: new Date(m.sent_at).getTime(),
            item: toChatMessageItemFromServer(m),
          }))
        : []
    return mergeInstructorQuestionMarkers(base, instructorQuestions)
  }, [thread?.messages, serverThread?.messages, instructorQuestions])

  const versionActionsAreBlocked = () =>
    threadId != null &&
    (useChatStore.getState().threads.get(threadId)?.versionStateIsStale === true ||
      useChatStore.getState().threads.get(threadId)?.versionSwitchIsPending === true)

  useEffect(() => {
    setEditDraft('')
    referenceLabelCacheRef.current = new Map()
  }, [threadId])

  useEffect(() => {
    const entry = threadId != null ? useChatStore.getState().threads.get(threadId) : undefined
    setLocalActionError(
      entry?.versionStateIsStale === true ? t('chat_version_switch_reload_error') : null
    )
  }, [threadId, t])

  useEffect(() => {
    if (thread?.versionStateIsStale === true) {
      setLocalActionError(t('chat_version_switch_reload_error'))
    }
  }, [thread?.versionStateIsStale, t])

  useEffect(() => {
    const editingMessageId = thread?.editingMessageId
    if (!threadId || !editingMessageId) return
    setEditDraft((current) => {
      if (current !== '') return current
      return (
        useChatStore
          .getState()
          .threads.get(threadId)
          ?.messages.find((message) => message.id === editingMessageId)?.content ?? current
      )
    })
  }, [thread?.editingMessageId, threadId])

  // --- Hook 集約ここまで ---

  // confirmThread 後のリダイレクト（宣言的ナビゲーション）
  if (redirectTo) {
    return <Navigate to={`/chat/${redirectTo}`} replace />
  }

  // --- イベントハンドラ ---

  const handleAttachContext = (item: PromptInputContextItem) => {
    if (threadId) {
      ensureStoreThread()
      useChatStore.getState().addReference(threadId, toMaterialReference(item))
    }
  }

  const handleDetachContext = (id: string) => {
    if (threadId) {
      ensureStoreThread()
      useChatStore.getState().removeReference(threadId, id)
    }
  }

  const handleSubmit = (text: string) => {
    if (isScopePending || versionActionsAreBlocked()) return
    ensureStoreThread()
    const references = thread?.references ?? []
    sendMessage(text, { threadId, references })
    const scopeType = effectiveScope?.type ?? 'none'
    trackEvent('chat_message_send', {
      screen_name: 'chat_thread',
      thread_kind: 'existing',
      thread_id: threadId!,
      scope_type: scopeType,
      ...(activeScopeCourseSlug ? { course_slug: activeScopeCourseSlug } : {}),
      ...(activeScopeLectureSlug ? { lecture_slug: activeScopeLectureSlug } : {}),
      attached_material_count: references.length,
      message_length: text.length,
    })
    setInputValue('')
  }

  const handleEditStart = (messageId: string) => {
    if (!threadId || versionActionsAreBlocked()) return
    ensureStoreThread()
    const target = useChatStore
      .getState()
      .threads.get(threadId)
      ?.messages.find((message) => message.id === messageId)
    setEditDraft(target?.content ?? '')
    setLocalActionError(null)
    useChatStore.getState().startEditing(threadId, messageId)
  }

  const handleEditCancel = () => {
    if (!threadId) return
    useChatStore.getState().cancelEditing(threadId)
    setEditDraft('')
  }

  const handleEditSubmit = () => {
    if (
      !threadId ||
      versionActionsAreBlocked() ||
      useChatStore.getState().threads.get(threadId)?.status === 'streaming'
    )
      return
    ensureStoreThread()
    const entry = useChatStore.getState().threads.get(threadId)
    const editingMessageId = entry?.editingMessageId
    const text = editDraft.trim()
    if (!entry || !editingMessageId || !text) return
    const target = entry.messages.find((message) => message.id === editingMessageId)
    if (!target?.sequenceId) {
      setLocalActionError(t('chat_edit_missing_sequence_error'))
      return
    }
    setLocalActionError(null)
    sendMessage(text, {
      threadId,
      focus: target.focus,
      references: target.references ?? [],
      parent:
        target.parentSequenceId != null
          ? { type: 'sequence', sequence_id: target.parentSequenceId }
          : { type: 'root' },
      editMessageId: editingMessageId,
    })
    trackEvent('chat_message_edit_submit', {
      screen_name: 'chat_thread',
      thread_id: threadId,
      message_id: editingMessageId,
      sequence_id: target.sequenceId,
      message_length: text.length,
      attached_material_count: target.references?.length ?? 0,
    })
  }

  const handleVersionSwitch = async (messageId: string, direction: 'prev' | 'next') => {
    if (!threadId || versionActionsAreBlocked()) return
    if (useChatStore.getState().threads.get(threadId)?.status === 'streaming') return
    ensureStoreThread()
    const entry = useChatStore.getState().threads.get(threadId)
    const target = entry?.messages.find((message) => message.id === messageId)
    if (!target?.siblingSequenceIds || target.siblingIndex == null) return
    const targetSequenceId =
      target.siblingSequenceIds[target.siblingIndex + (direction === 'prev' ? -1 : 1)]
    if (!targetSequenceId) return

    setLocalActionError(null)
    useChatStore.getState().setVersionSwitchIsPending(threadId, true)
    const operationId = (versionSwitchOperationRef.current.get(threadId) ?? 0) + 1
    versionSwitchOperationRef.current.set(threadId, operationId)
    const isCurrentOperation = () => versionSwitchOperationRef.current.get(threadId) === operationId
    let activeSequenceUpdated = false
    let putResultIsKnown = false
    let versionStateIsStale = false
    try {
      const { error: putError, response: putResponse } = await client.PUT(
        '/v1/threads/{thread_id}/sequences/{sequence_id}/active',
        { params: { path: { thread_id: threadId, sequence_id: targetSequenceId } } }
      )
      putResultIsKnown = putError == null || (putResponse.status >= 400 && putResponse.status < 500)
      if (putError) throw new Error('PUT setActiveSequence failed')
      activeSequenceUpdated = true

      const { data, error: getError } = await client.GET('/v1/threads/{thread_id}', {
        params: { path: { thread_id: threadId } },
      })
      if (getError || !data) throw new Error('GET thread after setActiveSequence failed')

      const previousMessages = useChatStore.getState().threads.get(threadId)?.messages ?? []
      const referenceLabels = collectKnownReferenceLabels(previousMessages)
      if (isCurrentOperation()) referenceLabelCacheRef.current = referenceLabels
      useChatStore
        .getState()
        .setMessages(
          threadId,
          restoreReferenceLabels(data.messages.map(serverMessageToStore), referenceLabels),
          data.current_leaf_sequence_id ?? targetSequenceId
        )
      useChatStore.getState().setVersionStateIsStale(threadId, false)
      useChatStore.getState().setVersionSwitchIsPending(threadId, false)
    } catch (err) {
      console.error('チャットメッセージのバージョン切り替えに失敗しました', err)
      versionStateIsStale = activeSequenceUpdated || !putResultIsKnown
      if (versionStateIsStale) {
        useChatStore.getState().setVersionStateIsStale(threadId, true)
      }
      useChatStore.getState().setVersionSwitchIsPending(threadId, false)
      if (isCurrentOperation() && currentThreadIdRef.current === threadId) {
        setLocalActionError(
          t(versionStateIsStale ? 'chat_version_switch_reload_error' : 'chat_version_switch_error')
        )
      }
    }
  }

  /** スコープをローカルストアとサーバーの両方に反映する（PATCH完了まで送信をブロック） */
  const persistScope = async (scope: ScopeRef | null) => {
    if (!threadId) return
    ensureStoreThread()
    const previousScope = useChatStore.getState().threads.get(threadId)?.scope ?? null
    useChatStore.getState().setScope(threadId, scope)
    // サーバーにもスコープ変更を永続化（完了まで isScopePending で送信をブロック）
    const serverScope = scope
      ? scope.type === 'course'
        ? { type: 'course' as const, course_slug: scope.courseSlug }
        : {
            type: 'lecture' as const,
            course_slug: scope.courseSlug,
            lecture_slug: scope.lectureSlug,
          }
      : null
    setIsScopePending(true)
    try {
      const { error: patchError } = await client.PATCH('/v1/threads/{thread_id}', {
        params: { path: { thread_id: threadId } },
        body: { scope: serverScope },
      })
      if (patchError) {
        console.error('スコープの保存に失敗しました', patchError)
        useChatStore.getState().setScope(threadId, previousScope)
      }
    } catch (err) {
      console.error('スコープの保存に失敗しました', err)
      useChatStore.getState().setScope(threadId, previousScope)
    } finally {
      setIsScopePending(false)
    }
  }

  const handleScopeAllCourses = async () => {
    await persistScope(null)
  }

  const handleScopeCourse = async (slug: string) => {
    const course = coursesData?.find((c) => c.slug === slug)
    await persistScope({
      type: 'course',
      courseSlug: slug,
      label: course?.title ?? slug,
    })
  }

  const handleScopeLecture = async (courseSlug: string, lectureSlug: string) => {
    const course = coursesData?.find((c) => c.slug === courseSlug)
    const lecture = course?.lectures.find((l) => l.slug === lectureSlug)
    await persistScope({
      type: 'lecture',
      courseSlug,
      lectureSlug,
      label: lecture?.title ?? lectureSlug,
    })
  }

  return (
    <>
      <ChatScreen
        messages={messages}
        onCitationClick={setPreviewSource}
        isLoading={isLoading}
        isSwitchingVersion={
          thread?.versionStateIsStale === true || thread?.versionSwitchIsPending === true
        }
        error={error}
        operationError={
          localActionError
            ? { message: localActionError, onDismiss: () => setLocalActionError(null) }
            : toOperationError(
                { message: errorDialogMessage, onDismiss: dismissErrorDialog },
                { message: feedbackError, onDismiss: dismissFeedbackError }
              )
        }
        inputValue={inputValue}
        onInputChange={setInputValue}
        onSubmit={handleSubmit}
        scopeLabel={scopeDisplay.label}
        scopeLabelLocale={scopeDisplay.locale}
        scopeLabelIsContent={scopeDisplay.isContent}
        courses={scopeCourses}
        activeCourseSlug={activeScopeCourseSlug}
        activeLectureSlug={activeScopeLectureSlug}
        onAllCoursesClick={handleScopeAllCourses}
        onCourseClick={handleScopeCourse}
        onLectureClick={handleScopeLecture}
        attachedContexts={attachedContexts}
        availableContexts={availableContexts}
        onAttachContext={handleAttachContext}
        onDetachContext={handleDetachContext}
        onFeedback={handleFeedback}
        pendingFeedbackMessageIds={pendingFeedbackMessageIds}
        editingMessageId={thread?.editingMessageId ?? null}
        editDraft={editDraft}
        onStartEditMessage={handleEditStart}
        onEditDraftChange={setEditDraft}
        onCancelEdit={handleEditCancel}
        onSubmitEdit={handleEditSubmit}
        onSwitchVersion={handleVersionSwitch}
        instructorQuestion={instructorQuestion}
        instructorQuestionDetail={instructorQuestionDetail}
        streamingStatus={toStreamingStatus(thread)}
        inputPrefix={
          <RecommendedQuestionsCard
            onSelectQuestion={setInputValue}
            courseSlug={activeScopeCourseSlug}
            lectureSlug={activeScopeLectureSlug}
          />
        }
      />

      <CitationPreviewDialog
        source={previewSource}
        onClose={() => setPreviewSource(null)}
        renderPreview={(s) => (
          <MaterialPreview
            materialId={s.materialId}
            documentId={s.documentId}
            initialPage={s.pageNumber}
          />
        )}
      />
    </>
  )
}
