import type { ChatMessageItem } from './types'

export type QuestionChoice = 'open' | 'skipped'
export type PassageQuestionState =
  | { kind: 'none' }
  | { kind: 'writing' }
  | { kind: QuestionChoice; text: string }

export type QuestionControls = {
  writing?: string
  choices: ReadonlyMap<string, QuestionChoice>
  choose: (id: string, choice: QuestionChoice) => void
}

export function passageQuestion(
  message: Pick<ChatMessageItem, 'id' | 'passageQuestion'>,
  lastId: string | undefined,
  controls?: Pick<QuestionControls, 'choices' | 'writing'>
): PassageQuestionState {
  if (controls?.writing === message.id) return { kind: 'writing' }
  if (!message.passageQuestion) return { kind: 'none' }
  const kind = controls?.choices.get(message.id) ?? (message.id === lastId ? 'open' : 'skipped')
  return { kind, text: message.passageQuestion }
}
