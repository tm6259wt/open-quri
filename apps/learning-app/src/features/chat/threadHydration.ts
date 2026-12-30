import type { components } from '@quri/contracts/types'
import type { ScopeRef } from './threadContext'
import { serverMessageToStore } from './lib/server-mappers'
import { useChatStore, type InstructorQuestionEntry } from './stores/chatStore'

type ServerThread = components['schemas']['ThreadDetail']
type ServerScope = NonNullable<ServerThread['scope']>
type ServerInstructorQuestion = components['schemas']['InstructorQuestionThreadItem']

export function mapServerScope(scope: ServerScope): ScopeRef {
  if (scope.type === 'course') {
    return { type: 'course', courseSlug: scope.course_slug, label: scope.course_slug }
  }
  return {
    type: 'lecture',
    courseSlug: scope.course_slug,
    lectureSlug: scope.lecture_slug,
    label: scope.lecture_slug,
  }
}

export function mapServerInstructorQuestion(
  question: ServerInstructorQuestion
): InstructorQuestionEntry {
  return {
    id: question.id,
    status: question.status,
    questionText: question.question_text,
    answerText: question.answer_text,
    askedAt: new Date(question.asked_at).getTime(),
    answeredAt: question.answered_at ? new Date(question.answered_at).getTime() : null,
    answerReadAt: question.answer_read_at ? new Date(question.answer_read_at).getTime() : null,
  }
}

export function hydrateThreadFromServer(threadId: string, thread: ServerThread): void {
  const store = useChatStore.getState()
  if (store.threads.has(threadId)) return

  store.hydrateThread(
    threadId,
    thread.messages.map(serverMessageToStore),
    thread.scope ? mapServerScope(thread.scope) : null,
    (thread.instructor_questions ?? []).map(mapServerInstructorQuestion),
    thread.current_leaf_sequence_id ?? null
  )
}
