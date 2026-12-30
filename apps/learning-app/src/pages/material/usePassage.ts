import { useState } from 'react'
import type { ChatMessageItem, MessageFocus } from '@/features/chat'

type PassageState =
  | { kind: 'empty'; focus?: never; marked?: never }
  | { kind: 'reading' | 'away'; focus?: MessageFocus; marked: MessageFocus }

export function usePassage(messages: ChatMessageItem[]) {
  const [state, setState] = useState<PassageState>({ kind: 'empty' })
  const { focus } = state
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
    marked: state.marked,
    returnTo: state.kind === 'away' ? state.marked : undefined,
    select: (focus: MessageFocus) => setState({ kind: 'reading', focus, marked: focus }),
    visit: (origin: MessageFocus, page: number) =>
      setState({ kind: page === origin.page_number ? 'reading' : 'away', focus, marked: origin }),
    changeChat: () => {
      if (asked || !focus) clear()
      else setState({ kind: 'reading', focus, marked: focus })
    },
  }
}
