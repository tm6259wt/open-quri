import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, within } from 'storybook/test'
import type { QuestionChoice } from '../passageQuestion'
import { PassageQuestionCard } from './passage-question-card'

const meta = {
  title: 'Components/chat/PassageQuestionCard',
  component: PassageQuestionCard,
} satisfies Meta<typeof PassageQuestionCard>
export default meta
type Story = StoryObj<typeof meta>

export const Writing: Story = { args: { state: { kind: 'writing' } } }

export const Open: Story = {
  args: {
    state: {
      kind: 'open',
      text: 'D を入れたあと、ほかの物を使わずに E が来ました。A と B のどちらを捨てますか？',
    },
  },
  render: function Interactive({ state }) {
    const [kind, choose] = useState<QuestionChoice>('open')
    return (
      <PassageQuestionCard
        state={'text' in state ? { kind, text: state.text } : state}
        onChoose={choose}
      />
    )
  },
}

export const RightToLeft: Story = {
  ...Open,
  globals: { locale: 'ar' },
  args: {
    state: { kind: 'open', text: 'بعد إدخال D، أيهما ستحذف عند وصول E، العنصر A أم العنصر B؟' },
  },
  play: async ({ canvasElement, userEvent }) => {
    const canvas = within(canvasElement)
    const skip = canvas.getByRole('button', { name: 'تخطّ' })
    await expect(getComputedStyle(skip).direction).toBe('rtl')
    await userEvent.click(skip)
    await expect(canvas.getByRole('button', { name: 'عرض مجددًا' })).toHaveFocus()
  },
}
