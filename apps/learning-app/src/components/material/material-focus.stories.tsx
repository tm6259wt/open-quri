import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn } from 'storybook/test'
import { FocusChip, PageInViewChip, SelectionActions } from './material-focus'

const meta = {
  title: 'Components/material/MaterialFocus',
  render: () => (
    <div className="relative pb-20">
      <PageInViewChip page={2} sharing onToggle={fn()} onChoose={fn()} />
      <FocusChip
        focus={{ type: 'material_page', material_id: 'lru', page_number: 2 }}
        onRemove={fn()}
      />
      <SelectionActions region={{ onAsk: fn(), onRemove: fn() }} />
    </div>
  ),
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

const labels = ['見ているページを伝えない', 'ページ全体を外す', '選んだ所を外す']

export const Phone: Story = {
  name: 'スマホでページの共有や選択を指で解除する',
  globals: { viewport: { value: 'iphonePro' } },
  play: async ({ canvas }) => {
    for (const name of labels) {
      const { width, height } = canvas.getByRole('button', { name }).getBoundingClientRect()
      await expect(width).toBeGreaterThanOrEqual(44)
      await expect(height).toBeGreaterThanOrEqual(44)
    }
  },
}

export const Desktop: Story = {
  name: 'デスクトップでページの共有や選択を解除する',
  globals: { viewport: { value: 'desktop' } },
  play: async ({ canvas }) => {
    for (const name of labels) {
      const { width, height } = canvas.getByRole('button', { name }).getBoundingClientRect()
      await expect([width, height]).toEqual([32, 32])
    }
  },
}
