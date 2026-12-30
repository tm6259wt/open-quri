import { useState } from 'react'
import type { ChatMessageItem, MessageFocus } from '@/features/chat'

// 選択で札と印を置き、引用や回答からの移動で印だけを替える。教材を替えると両方消え、会話を替えると未送信の選択だけが残る。
type PassageState =
  | { kind: 'empty'; focus?: never; marked?: never }
  | { kind: 'selected'; focus: MessageFocus; marked?: never }
  | { kind: 'visited'; focus?: MessageFocus; marked: MessageFocus }

export function usePassage(materialId: string, messages: ChatMessageItem[]) {
  const [state, setState] = useState<PassageState>({ kind: 'empty' })
  const { focus } = state
  const marked = state.marked ?? focus
  if (marked && marked.material_id !== materialId) setState({ kind: 'empty' })
  const asked =
    focus &&
    messages.some(
      ({ focus: other }) =>
        other?.material_id === focus.material_id &&
        other.page_number === focus.page_number &&
        other.text === focus.text
    )
  const clear = () => setState({ kind: 'empty' })
  return {
    focus,
    asked,
    clear,
    marked,
    select: (focus: MessageFocus) => setState({ kind: 'selected', focus }),
    visit: (origin: MessageFocus) => setState({ kind: 'visited', focus, marked: origin }),
    changeChat: () => {
      if (asked || !focus) clear()
      else setState({ kind: 'selected', focus })
    },
  }
}
