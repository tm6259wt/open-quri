import { useState } from 'react'
import { isSameFocus, type ChatMessageItem, type MaterialPassage } from '@/features/chat'

// 選択で札と印を置き、引用や回答からの移動で印だけを替える。教材を替えると両方消え、会話を替えると未送信の選択だけが残る。
type PassageState =
  | { kind: 'empty'; focus?: never; occurrence?: never; marked?: never }
  | { kind: 'selected'; focus: MaterialPassage; occurrence?: number; marked?: never }
  | { kind: 'visited'; focus?: MaterialPassage; occurrence?: number; marked: MaterialPassage }

export function usePassage(materialId: string, messages: ChatMessageItem[]) {
  const [state, setState] = useState<PassageState>({ kind: 'empty' })
  const { focus, occurrence } = state
  const marked = state.marked ?? focus
  if (marked && marked.material_id !== materialId) setState({ kind: 'empty' })
  const asked = messages.some((message) => isSameFocus(message.focus, focus))
  const clear = () => setState({ kind: 'empty' })
  // 同じ文がページに何度も出るときの何番目かは、送らず、札にある間だけ覚えておく
  const placeOf = (passage: MaterialPassage) => ({
    pageNumber: passage.page_number,
    text: passage.text,
    ...(isSameFocus(passage, focus) && { occurrence }),
  })
  return {
    focus,
    asked,
    clear,
    marked: marked && placeOf(marked),
    placeOf,
    select: (focus: MaterialPassage, occurrence?: number) =>
      setState({ kind: 'selected', focus, occurrence }),
    visit: (origin: MaterialPassage) =>
      setState({ kind: 'visited', focus, occurrence, marked: origin }),
    changeChat: () => {
      if (asked || !focus) clear()
      else setState({ kind: 'selected', focus, occurrence })
    },
  }
}
