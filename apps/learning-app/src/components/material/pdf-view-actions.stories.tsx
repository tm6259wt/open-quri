import type { Meta, StoryObj } from '@storybook/react-vite'
import { Download } from 'lucide-react'
import { expect, fn } from 'storybook/test'
import { ImmersiveLayout } from '@/components/layout/ImmersiveLayout'
import { CircleButton } from './material-focus'
import { PdfViewActions } from './pdf-view-actions'

const meta = {
  title: 'Components/material/PdfViewActions',
  component: PdfViewActions,
  args: { currentPage: 2, totalPages: 3, zoom: 1, onZoomChange: fn() },
  parameters: { layout: 'fullscreen' },
  render: (args) => (
    <ImmersiveLayout
      onClose={fn()}
      headerStandaloneActions={<CircleButton drawing={false} onToggle={fn()} />}
      headerActions={
        <>
          <PdfViewActions {...args} />
          <div className="mx-1 h-4 w-px bg-secondary-foreground/30" />
          <button className="tap-target p-2" aria-label="ダウンロード">
            <Download className="size-4" />
          </button>
        </>
      }
      sidePanel={<p>チャット</p>}
      onToggleSidePanel={fn()}
    >
      <p>教材</p>
    </ImmersiveLayout>
  ),
  play: async ({ canvas }) => {
    const close = canvas.getByRole('button', { name: '閉じる' }).getBoundingClientRect()
    const ask = canvas.getByRole('button', { name: '囲んで聞く' }).getBoundingClientRect()
    await expect(ask.left).toBeGreaterThanOrEqual(close.right)
    await expect(ask.top).toBeLessThan(close.bottom)
  },
} satisfies Meta<typeof PdfViewActions>

export default meta
type Story = StoryObj<typeof meta>

export const SmallPhone: Story = {
  name: '幅 320px でも「閉じる」に重ならない',
  globals: { viewport: { value: 'smallPhone' } },
}

export const Phone: Story = {
  name: '幅 375px でも「閉じる」に重ならない',
  globals: { viewport: { value: 'iphoneSE' } },
}

export const Desktop: Story = {
  name: 'デスクトップではページ番号と倍率も見える',
  globals: { viewport: { value: 'desktop' } },
  play: async (context) => {
    await meta.play(context)
    await expect(context.canvas.getByText('2 / 3')).toBeVisible()
    await expect(context.canvas.getByText('100%')).toBeVisible()
  },
}
