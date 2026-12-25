import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { PlatformProvider } from '@/lib/platform'
import type { ToolStep } from '../stores/chatStore'
import { ToolStepCollapsible } from './tool-step-collapsible'

const SLIDE_ID = '11111111-1111-1111-1111-111111111111'
const ARTIFACT_ID = '22222222-2222-2222-2222-222222222222'

/** 書くツールが断ったときの結果（AI が読む文は message にある） */
function refused(message: string, extra: Record<string, unknown> = {}): ToolStep['output'] {
  return { result: JSON.stringify({ status: 'refused', reason: 'not_found', message, ...extra }) }
}

function slideStep(overrides: Partial<ToolStep> = {}): ToolStep {
  return {
    toolCallId: 'call-1',
    toolName: 'write_slide_artifact',
    status: 'completed',
    output: {
      result: JSON.stringify({
        status: 'saved',
        artifact_id: SLIDE_ID,
        title: '第1週',
        checkpoint: 1,
        problems: [],
      }),
    },
    ...overrides,
  }
}

describe('ToolStepCollapsible のスライドのツール', () => {
  it('スライドを書き終えたら、何をしたかを出し、開くボタンでそのスライドを開く', async () => {
    const openSlideArtifact = vi.fn()
    render(
      <PlatformProvider value={{ openSlideArtifact }}>
        <ToolStepCollapsible step={slideStep()} />
      </PlatformProvider>
    )

    expect(screen.getByText('スライドを書きました')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'スライドを開く' }))
    expect(openSlideArtifact).toHaveBeenCalledWith(SLIDE_ID)
  })

  it('スライドを開けない場所（Web 版）では、開くボタンを出さない', () => {
    render(<ToolStepCollapsible step={slideStep()} />)

    expect(screen.queryByRole('button', { name: 'スライドを開く' })).not.toBeInTheDocument()
  })

  it('書いている途中や、スライドが見つからなかったときは、開くボタンを出さない', () => {
    const openSlideArtifact = vi.fn()
    render(
      <PlatformProvider value={{ openSlideArtifact }}>
        <ToolStepCollapsible
          step={slideStep({ toolCallId: 'a', status: 'running', output: undefined })}
        />
        <ToolStepCollapsible
          step={slideStep({
            toolCallId: 'b',
            toolName: 'edit_slide_artifact',
            output: refused('変更していません: そのスライドは見つかりません。'),
          })}
        />
      </PlatformProvider>
    )

    expect(screen.getByText('スライドを書いています...')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'スライドを開く' })).not.toBeInTheDocument()
  })

  it.each([
    [
      '結果の status が saved でない',
      refused('変更していません: 読んだ後に原稿が変わっています。', { artifact_id: SLIDE_ID }),
    ],
    ['結果に status がない', { result: JSON.stringify({ artifact_id: SLIDE_ID, title: '第1週' }) }],
  ])('%sときは、ID があっても開くボタンを出さない', (_, output) => {
    render(
      <PlatformProvider value={{ openSlideArtifact: vi.fn() }}>
        <ToolStepCollapsible step={slideStep({ output })} />
      </PlatformProvider>
    )

    expect(screen.queryByRole('button', { name: 'スライドを開く' })).not.toBeInTheDocument()
  })

  it('スライドのツールでなければ、結果に ID があっても開くボタンを出さない', () => {
    render(
      <PlatformProvider value={{ openSlideArtifact: vi.fn() }}>
        <ToolStepCollapsible step={slideStep({ toolName: 'search_materials' })} />
      </PlatformProvider>
    )

    expect(screen.queryByRole('button', { name: 'スライドを開く' })).not.toBeInTheDocument()
  })
})

function htmlStep(overrides: Partial<ToolStep> = {}): ToolStep {
  return {
    toolCallId: 'call-2',
    toolName: 'write_html_artifact',
    status: 'completed',
    output: {
      result: JSON.stringify({
        status: 'saved',
        artifact_id: ARTIFACT_ID,
        kind: 'html',
        title: '二分探索',
        checkpoint: 1,
        content_hash: 'abc',
        lines: 40,
        reported: true,
        problems: [],
      }),
    },
    ...overrides,
  }
}

describe('ToolStepCollapsible の HTML の教材のツール', () => {
  it('HTML の教材を作り終えたら、何をしたかを出し、開くボタンでその教材を開く', async () => {
    const openHtmlArtifact = vi.fn()
    const openSlideArtifact = vi.fn()
    render(
      <PlatformProvider value={{ openHtmlArtifact, openSlideArtifact }}>
        <ToolStepCollapsible step={htmlStep()} />
      </PlatformProvider>
    )

    expect(screen.getByText('HTML教材を作りました')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'スライドを開く' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'HTML教材を開く' }))
    expect(openHtmlArtifact).toHaveBeenCalledWith(ARTIFACT_ID)
    expect(openSlideArtifact).not.toHaveBeenCalled()
  })

  it('直す・戻すツールも、何をしたかを出す', () => {
    render(
      <PlatformProvider value={{ openHtmlArtifact: vi.fn() }}>
        <ToolStepCollapsible
          step={htmlStep({ toolCallId: 'a', toolName: 'rewrite_html_artifact' })}
        />
        <ToolStepCollapsible
          step={htmlStep({ toolCallId: 'b', toolName: 'edit_html_artifact', status: 'running' })}
        />
        <ToolStepCollapsible
          step={htmlStep({ toolCallId: 'c', toolName: 'restore_html_artifact_checkpoint' })}
        />
      </PlatformProvider>
    )

    expect(screen.getByText('HTML教材を直しました')).toBeInTheDocument()
    expect(screen.getByText('HTML教材を直しています...')).toBeInTheDocument()
    expect(screen.getByText('HTML教材を前の状態に戻しました')).toBeInTheDocument()
  })

  it('断られたときや HTML の教材を開けない場所では、開くボタンを出さない', () => {
    render(
      <>
        <PlatformProvider value={{ openHtmlArtifact: vi.fn() }}>
          <ToolStepCollapsible
            step={htmlStep({
              toolCallId: 'a',
              toolName: 'edit_html_artifact',
              output: refused('変更していません: その教材は見つかりません。'),
            })}
          />
        </PlatformProvider>
        <PlatformProvider value={{ openSlideArtifact: vi.fn() }}>
          <ToolStepCollapsible step={htmlStep({ toolCallId: 'b' })} />
        </PlatformProvider>
      </>
    )

    expect(screen.queryByRole('button', { name: 'HTML教材を開く' })).not.toBeInTheDocument()
  })
})

const TEXT_ID = '33333333-3333-3333-3333-333333333333'

function markdownStep(overrides: Partial<ToolStep> = {}): ToolStep {
  return {
    toolCallId: 'call-3',
    toolName: 'write_markdown_artifact',
    status: 'completed',
    output: {
      result: JSON.stringify({
        status: 'saved',
        artifact_id: TEXT_ID,
        kind: 'markdown',
        title: '二分探索のしくみ',
        checkpoint: 1,
        content_hash: 'abc',
        lines: 30,
        problems: [],
      }),
    },
    ...overrides,
  }
}

describe('ToolStepCollapsible のテキスト教材のツール', () => {
  it('テキスト教材を作り終えたら、何をしたかを出し、開くボタンでその教材を開く', async () => {
    const openMarkdownArtifact = vi.fn()
    const openHtmlArtifact = vi.fn()
    render(
      <PlatformProvider value={{ openMarkdownArtifact, openHtmlArtifact }}>
        <ToolStepCollapsible step={markdownStep()} />
      </PlatformProvider>
    )

    expect(screen.getByText('テキスト教材を作りました')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'HTML教材を開く' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'テキスト教材を開く' }))
    expect(openMarkdownArtifact).toHaveBeenCalledWith(TEXT_ID)
    expect(openHtmlArtifact).not.toHaveBeenCalled()
  })

  it('書き直す・直す・戻すツールも、何をしたかを出す', () => {
    render(
      <PlatformProvider value={{ openMarkdownArtifact: vi.fn() }}>
        <ToolStepCollapsible
          step={markdownStep({ toolCallId: 'a', toolName: 'rewrite_markdown_artifact' })}
        />
        <ToolStepCollapsible
          step={markdownStep({
            toolCallId: 'b',
            toolName: 'edit_markdown_artifact',
            status: 'running',
          })}
        />
        <ToolStepCollapsible
          step={markdownStep({ toolCallId: 'c', toolName: 'restore_markdown_artifact_checkpoint' })}
        />
      </PlatformProvider>
    )

    expect(screen.getByText('テキスト教材を直しました')).toBeInTheDocument()
    expect(screen.getByText('テキスト教材を直しています...')).toBeInTheDocument()
    expect(screen.getByText('テキスト教材を前の状態に戻しました')).toBeInTheDocument()
  })

  it('断られたときやテキスト教材を開けない場所では、開くボタンを出さない', () => {
    render(
      <>
        <PlatformProvider value={{ openMarkdownArtifact: vi.fn() }}>
          <ToolStepCollapsible
            step={markdownStep({
              toolCallId: 'a',
              toolName: 'edit_markdown_artifact',
              output: refused('変更していません: そのテキスト教材は見つかりません。'),
            })}
          />
        </PlatformProvider>
        <PlatformProvider value={{ openHtmlArtifact: vi.fn() }}>
          <ToolStepCollapsible step={markdownStep({ toolCallId: 'b' })} />
        </PlatformProvider>
      </>
    )

    expect(screen.queryByRole('button', { name: 'テキスト教材を開く' })).not.toBeInTheDocument()
  })
})

describe('ToolStepCollapsible の、教材を書くツールが引数の誤りで受け付けなかったとき', () => {
  const invalidArguments = {
    result: "[{'type': 'missing', 'loc': ['html'], 'msg': 'Field required', 'input': {}}]",
  }

  it.each([
    ['write_slide_artifact', 'スライドを書きました'],
    ['write_html_artifact', 'HTML教材を作りました'],
    ['edit_markdown_artifact', 'テキスト教材を直しました'],
  ])(
    '%s の結果が引数のエラーなら、したことの文ではなく、変更しなかったことを出す',
    (toolName, done) => {
      render(
        <ToolStepCollapsible
          step={{ toolCallId: 'call-1', toolName, status: 'completed', output: invalidArguments }}
        />
      )

      expect(screen.getByText('変更しませんでした')).toBeInTheDocument()
      expect(screen.queryByText(done)).not.toBeInTheDocument()
    }
  )

  it('教材のツールでなければ、結果に status がなくても、したことの文を出す', () => {
    render(
      <ToolStepCollapsible
        step={{
          toolCallId: 'call-1',
          toolName: 'search_materials',
          status: 'completed',
          output: { result: '該当する教材が 1 件あります' },
        }}
      />
    )

    expect(screen.getByText('教材を検索しました')).toBeInTheDocument()
  })
})

describe('ToolStepCollapsible の、教材を書くツールが断ったとき', () => {
  it.each([
    ['restore_markdown_artifact_checkpoint', 'テキスト教材を前の状態に戻しました'],
    ['edit_html_artifact', 'HTML教材を直しました'],
    ['write_slide_artifact', 'スライドを書きました'],
  ])('%s が断ったら、したことの文ではなく、変更しなかったことを出す', (toolName, done) => {
    render(
      <ToolStepCollapsible
        step={{
          toolCallId: 'call-1',
          toolName,
          status: 'completed',
          output: refused('変更していません: チェックポイント 7 はありません。今は 1〜2 です。'),
        }}
      />
    )

    expect(screen.getByText('変更しませんでした')).toBeInTheDocument()
    expect(screen.queryByText(done)).not.toBeInTheDocument()
  })
})
