import { describe, it, expect, vi, afterEach } from 'vitest'
import { StrictMode } from 'react'
import { render, screen, waitFor } from '@testing-library/react'

import { ChatMarkdown } from './chat-markdown'

afterEach(() => {
  vi.restoreAllMocks()
})

const HIGHLIGHT_TIMEOUT = 15000

describe('ChatMarkdown — コードブロックとインラインコードの振り分け', () => {
  it('ストリーミングで本文が更新されても既存段落要素を維持する', () => {
    const { container, rerender } = render(<ChatMarkdown>{'عربي'}</ChatMarkdown>)
    const paragraph = container.querySelector('p')

    rerender(<ChatMarkdown>{'عربي English'}</ChatMarkdown>)

    expect(container.querySelector('p')).toBe(paragraph)
  })

  it('数式を KaTeX としてレンダリングする', () => {
    const { container } = render(<ChatMarkdown>{'عربي $x + y$ عربي'}</ChatMarkdown>)

    expect(container.querySelector('.katex')).toBeInTheDocument()
  })

  describe('ブロックコード（fenced code block）', () => {
    it(
      '言語指定付きコードブロックが CodeBlock 要素として描画される',
      { timeout: HIGHLIGHT_TIMEOUT },
      async () => {
        const { container } = render(<ChatMarkdown>{'```python\nprint(1)\n```'}</ChatMarkdown>)

        await waitFor(() => expect(container.textContent).toContain('print(1)'), { timeout: 10000 })
        // コピーボタンが存在する（CodeBlock 由来）
        const copyButton = screen.getByRole('button')
        expect(copyButton).toHaveAttribute('aria-label')
      }
    )

    it(
      '言語指定なしコードブロックでも CodeBlock として描画される',
      { timeout: HIGHLIGHT_TIMEOUT },
      async () => {
        const { container } = render(
          <ChatMarkdown>{'```\nplain text\nno language\n```'}</ChatMarkdown>
        )

        await waitFor(() => expect(container.textContent).toContain('plain text'), {
          timeout: 10000,
        })
      }
    )

    it('複数行のコードブロックが全行表示される', { timeout: HIGHLIGHT_TIMEOUT }, async () => {
      const { container } = render(
        <ChatMarkdown>{'```javascript\nline1\nline2\nline3\n```'}</ChatMarkdown>
      )

      await waitFor(
        () => {
          expect(container.textContent).toContain('line1')
          expect(container.textContent).toContain('line2')
          expect(container.textContent).toContain('line3')
        },
        { timeout: 10000 }
      )
    })
  })

  describe('インラインコード', () => {
    it('インラインコードは <code> 要素として描画され、コピーボタンは存在しない', () => {
      render(<ChatMarkdown>{'テキスト中に `inlineCode` があります'}</ChatMarkdown>)

      const inlineCode = screen.getByText('inlineCode')
      expect(inlineCode.tagName).toBe('CODE')
      expect(screen.queryByRole('button')).toBeNull()
    })

    it('複数のインラインコードが混在するテキスト', () => {
      render(<ChatMarkdown>{'`foo` と `bar` と `baz`'}</ChatMarkdown>)

      const codeElements = screen.getAllByText(/foo|bar|baz/)
      expect(codeElements).toHaveLength(3)
      codeElements.forEach((el) => {
        expect(el.tagName).toBe('CODE')
      })
    })
  })

  describe('既存 Markdown 機能の回帰', () => {
    it('同じリスト項目の各段落がそれぞれの本文から方向を判定する', () => {
      const markdown = '- English paragraph\n\n  فقرة عربية لاحقة'
      const { container } = render(<ChatMarkdown>{markdown}</ChatMarkdown>)
      const item = container.querySelector('li')!
      const paragraphs = item.querySelectorAll(':scope > p')

      expect(paragraphs).toHaveLength(2)
      expect(item).toHaveAttribute('dir', 'auto')
      expect(paragraphs[0]).not.toHaveAttribute('dir')
      expect(paragraphs[1]).toHaveAttribute('dir', 'auto')
    })

    it('アラビア語の見出しだけを含む項目も自動方向判定の対象にする', () => {
      const { container } = render(<ChatMarkdown>{'-\n  ### عنوان عربي'}</ChatMarkdown>)
      const item = container.querySelector('li')!
      const heading = item.querySelector(':scope > h3')

      expect(heading).toHaveTextContent('عنوان عربي')
      expect(item).toHaveAttribute('dir', 'auto')
      expect(heading).not.toHaveAttribute('dir')
    })

    it('先行する英語項目があっても見出しだけのアラビア語項目を方向判定する', () => {
      const { container } = render(<ChatMarkdown>{'- English item\n- ## عنوان عربي'}</ChatMarkdown>)
      const items = container.querySelectorAll('li')
      const heading = items[1].querySelector(':scope > h2')

      expect(items).toHaveLength(2)
      expect(heading).toHaveTextContent('عنوان عربي')
      expect(items[1]).toHaveAttribute('dir', 'auto')
      expect(heading).not.toHaveAttribute('dir')
    })

    it('StrictMode の再描画後も最初の見出しを項目の方向判定に使う', () => {
      const { container } = render(
        <StrictMode>
          <ChatMarkdown>{'- English item\n- ## عنوان عربي'}</ChatMarkdown>
        </StrictMode>
      )
      const items = container.querySelectorAll('li')
      const heading = items[1].querySelector(':scope > h2')

      expect(heading).toHaveTextContent('عنوان عربي')
      expect(items[1]).toHaveAttribute('dir', 'auto')
      expect(heading).not.toHaveAttribute('dir')
    })

    it('太字と斜体が正しくレンダリングされる', () => {
      render(<ChatMarkdown>{'**太字** と *斜体*'}</ChatMarkdown>)

      expect(screen.getByText('太字').tagName).toBe('STRONG')
      expect(screen.getByText('斜体').tagName).toBe('EM')
    })

    it('リンクが正しくレンダリングされる', () => {
      render(<ChatMarkdown>{'[リンク](https://example.com)'}</ChatMarkdown>)

      const link = screen.getByRole('link', { name: 'リンク' })
      expect(link).toHaveAttribute('href', 'https://example.com')
    })

    it.each(['https://example.com/a', 'http://example.com/a', 'HTTPS://example.com/a'])(
      '外部のリンク %s は、いまの画面を移らずに別のタブで開く',
      (url) => {
        render(<ChatMarkdown>{`[リンク](${url})`}</ChatMarkdown>)

        const link = screen.getByRole('link', { name: 'リンク' })
        expect(link).toHaveAttribute('target', '_blank')
        expect(link).toHaveAttribute('rel', 'noopener noreferrer')
      }
    )

    it('アプリの中へのリンクと脚注のリンクは、いまの画面で開く', () => {
      render(<ChatMarkdown>{'[チャット](/chat/1) 本文[^1]\n\n[^1]: 脚注'}</ChatMarkdown>)

      const links = screen.getAllByRole('link')
      expect(links.map((link) => link.getAttribute('href'))).toEqual([
        '/chat/1',
        '#user-content-fn-1',
        '#user-content-fnref-1',
      ])
      for (const link of links) expect(link).not.toHaveAttribute('target')
    })

    it.each([
      { name: '箇条書き', marker: '-', tag: 'ul' },
      { name: '番号付きリスト', marker: '1.', tag: 'ol' },
    ])('$name の各段落と項目に方向の自動判定を設定する', ({ marker, tag }) => {
      const markdown = `${marker} فقرة عربية\n\n${marker} فقرة أخرى\n\n${marker} English item`
      const { container } = render(<ChatMarkdown>{markdown}</ChatMarkdown>)
      const list = container.querySelector(tag)!
      const paragraphs = list.querySelectorAll('li > p')
      const items = list.querySelectorAll(':scope > li')

      expect(list).toHaveTextContent('فقرة عربية فقرة أخرى English item')
      expect(paragraphs).toHaveLength(3)
      expect(items).toHaveLength(3)
      expect([...items].every((item) => item.getAttribute('dir') === 'auto')).toBe(true)
      expect(paragraphs[0]).not.toHaveAttribute('dir')
      expect(paragraphs[1]).not.toHaveAttribute('dir')
      expect(paragraphs[2]).not.toHaveAttribute('dir')
      expect([...paragraphs].every((paragraph) => paragraph.getAttribute('lang') === '')).toBe(true)
    })

    it(
      'コードブロックと通常テキストが混在するメッセージ',
      { timeout: HIGHLIGHT_TIMEOUT },
      async () => {
        const mixed = `説明文です。

\`\`\`python
print("hello")
\`\`\`

続きのテキスト。`
        const { container } = render(<ChatMarkdown>{mixed}</ChatMarkdown>)

        expect(screen.getByText('説明文です。')).toBeInTheDocument()
        expect(screen.getByText('続きのテキスト。')).toBeInTheDocument()

        await waitFor(() => expect(container.textContent).toContain('print("hello")'), {
          timeout: 10000,
        })
      }
    )

    it(
      'HTML 特殊文字を含むコードブロックが正しくエスケープされる',
      { timeout: HIGHLIGHT_TIMEOUT },
      async () => {
        const htmlCode = '```html\n<div class="container">\n  <span>text</span>\n</div>\n```'
        const { container } = render(<ChatMarkdown>{htmlCode}</ChatMarkdown>)

        await waitFor(
          () => {
            // コードブロック内の HTML 文字がそのまま表示される（エスケープされている）
            expect(container.textContent).toContain('<div')
            expect(container.textContent).toContain('<span>text</span>')
          },
          { timeout: 10000 }
        )
      }
    )
  })
})

describe('ChatMarkdown — 図の形式（quri-figure）', () => {
  const figure = {
    kind: 'bars',
    title: '重みのメモリ',
    caption: 'INT8 にすると、重みのメモリは FP32 の 4 分の 1 になる。',
    items: [
      { label: 'FP32', value: 28, emphasis: true },
      { label: 'INT8', value: 7 },
    ],
  }
  const block = (code: string) =>
    `説明の本文。\n\n\`\`\`quri-figure\n${code}\n\`\`\`\n\n続きの本文。`

  it('図の形式のコードブロックを図として描く', async () => {
    render(<ChatMarkdown>{block(JSON.stringify(figure))}</ChatMarkdown>)

    expect(await screen.findByRole('img', { name: figure.caption })).toBeInTheDocument()
    expect(screen.getByText('説明の本文。')).toBeInTheDocument()
    expect(screen.getByText('続きの本文。')).toBeInTheDocument()
  })

  // 図のコードは遅延読み込みなので、正しい図が出るのを待ってから「出ないもの」を確かめる
  const withValidFigure = (rest: string) =>
    `\`\`\`quri-figure\n${JSON.stringify(figure)}\n\`\`\`\n\n${rest}`

  it('図の形式に合わないときは、コードも図も出さずに本文だけを表示する', async () => {
    const invalid = block(JSON.stringify({ ...figure, color: '#ff0000' }))
    const { container } = render(<ChatMarkdown>{withValidFigure(invalid)}</ChatMarkdown>)

    await screen.findByRole('img', { name: figure.caption })
    expect(screen.getAllByRole('figure')).toHaveLength(1)
    expect(screen.getByText('続きの本文。')).toBeInTheDocument()
    expect(container.textContent).not.toContain('#ff0000')
  })

  it('ストリーミングで閉じていない図の形式は、JSON を表示しない', async () => {
    const partial = `説明の本文。\n\n\`\`\`quri-figure\n${JSON.stringify(figure).slice(0, 40)}`
    const { container } = render(<ChatMarkdown>{withValidFigure(partial)}</ChatMarkdown>)

    await screen.findByRole('img', { name: figure.caption })
    expect(screen.getAllByRole('figure')).toHaveLength(1)
    expect(container.textContent).not.toContain('"kind"')
  })

  // chat-core が見直すのはルート直下の図だけなので、引用やリストの中の図は見直していない
  it.each([
    ['引用', (code: string) => `> \`\`\`quri-figure\n> ${code}\n> \`\`\`\n\n続きの本文。`],
    [
      '入れ子のリスト',
      (code: string) =>
        `- 手順\n\n     \`\`\`quri-figure\n     ${code}\n     \`\`\`\n\n続きの本文。`,
    ],
  ])('%s の中の図の形式は、図にせずコードのまま出す', async (_, nested) => {
    const { container } = render(
      <ChatMarkdown>{withValidFigure(nested(JSON.stringify(figure)))}</ChatMarkdown>
    )

    await screen.findByRole('img', { name: figure.caption })
    expect(screen.getAllByRole('figure')).toHaveLength(1)
    expect(screen.getByText('続きの本文。')).toBeInTheDocument()
    expect(container.textContent).toContain('"kind"')
  })
})

it('実在するページだけに移動でき、リンク・数式・コードの番号はそのまま読む', () => {
  const jump = vi.fn()
  render(
    <ChatMarkdown pages={{ count: 44, jump }}>
      {'p.42、p.43〜44 p.45 [p.3](/) `p.4` $p.5$'}
    </ChatMarkdown>
  )
  const buttons = screen.queryAllByRole('button')
  expect(buttons.map((button) => button.textContent)).toEqual(['p.42', 'p.43'])
  buttons[0].click()
  expect(jump).toHaveBeenCalledWith(42)
  expect(screen.getByText(/〜44 p.45/)).toBeVisible()
})
