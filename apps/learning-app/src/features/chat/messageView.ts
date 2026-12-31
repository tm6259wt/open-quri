import type { components } from '@quri/contracts/types'
import type { CitationSourceItem } from '@/components/ui/citation-sources'
import type { ChatMessage as StoreChatMessage, MessageFocus } from './stores/chatStore'
import { mapServerTraceSteps } from './stores/chatStore'
import type { ChatMessageItem } from './types'

type ServerChatMessage = components['schemas']['ChatMessage']
type ServerCitation = components['schemas']['Citation']

/** 表示層は sourceType / mediaType を使わないため、CitationSourceItem の必要フィールドのみに落とす。 */
function storeCitationToItem(
  c: NonNullable<StoreChatMessage['citations']>[number]
): CitationSourceItem {
  return {
    title: c.title,
    excerpt: c.excerpt,
    materialId: c.materialId,
    documentType: c.documentType,
    externalUrl: c.externalUrl,
    pageNumber: c.pageNumber,
    documentId: c.documentId,
    documentLocale: c.documentLocale,
  }
}

export function serverCitationToItem(c: ServerCitation): CitationSourceItem {
  return {
    title: c.title,
    excerpt: c.excerpt,
    materialId: c.material_id,
    documentType: c.document_type,
    externalUrl: c.external_url,
    pageNumber: c.page_number,
    documentId: c.document_id,
    documentLocale: c.document_locale,
  }
}

/** ストアのメッセージ型 → 画面表示用 ChatMessageItem。feedback は store 側が optional のため null 正規化する。 */
export function toChatMessageItemFromStore(m: StoreChatMessage): ChatMessageItem {
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    ...(m.focus && { focus: m.focus }),
    ...(m.passageQuestion && { passageQuestion: m.passageQuestion }),
    feedback: m.feedback ?? null,
    ...(m.sequenceId != null && {
      sequenceId: m.sequenceId,
      parentSequenceId: m.parentSequenceId ?? null,
      siblingIndex: m.siblingIndex ?? 0,
      siblingCount: m.siblingCount ?? 1,
      siblingSequenceIds: m.siblingSequenceIds ?? [],
    }),
    ...(m.citations &&
      m.citations.length > 0 && { citations: m.citations.map(storeCitationToItem) }),
    ...(m.traceSteps?.length && { traceSteps: m.traceSteps }),
  }
}

/** サーバー型 → 画面表示用 ChatMessageItem。サーバー側は feedback が required のため正規化不要。 */
export function toChatMessageItemFromServer(m: ServerChatMessage): ChatMessageItem {
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    ...(m.focus && { focus: m.focus }),
    ...(m.passage_question && { passageQuestion: m.passage_question.text }),
    feedback: m.feedback,
    ...(m.sequence_id != null && {
      sequenceId: m.sequence_id,
      parentSequenceId: m.parent_sequence_id ?? null,
      siblingIndex: m.sibling_index ?? 0,
      siblingCount: m.sibling_count ?? 1,
      siblingSequenceIds: m.sibling_ids ?? [],
    }),
    ...(m.citations.length > 0 && { citations: m.citations.map(serverCitationToItem) }),
    ...(m.trace_steps?.length && { traceSteps: mapServerTraceSteps(m.trace_steps) }),
  }
}

/** 同じ教材の同じページで、同じ文、範囲、またはページ全体についての質問か */
export function isSameFocus(a?: MessageFocus, b?: MessageFocus) {
  if (a?.material_id !== b?.material_id || a?.page_number !== b?.page_number) return false
  if (a?.type === 'material_page') return b?.type === 'material_page'
  if (a?.type === 'material_passage' && b?.type === 'material_passage') return a.text === b.text
  if (a?.type === 'material_region' && b?.type === 'material_region')
    return (['left', 'top', 'width', 'height'] as const).every(
      (side) => a.box[side] === b.box[side]
    )
  return false
}
