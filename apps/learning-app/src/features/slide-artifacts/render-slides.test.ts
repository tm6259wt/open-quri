import { describe, expect, it } from 'vitest'
import { renderSlides } from './render-slides'

// テーマの見出しの下線の色（Marp の標準テーマにはない）
const MERIDIAN_ACCENT = '#2563eb'

describe('renderSlides のテーマ', () => {
  it('meridian を指した原稿を、そのテーマで描く', () => {
    expect(renderSlides('---\nmarp: true\ntheme: meridian\n---\n\n## 一枚目\n').css).toContain(
      MERIDIAN_ACCENT
    )
  })

  it('テーマを書いていない原稿や、知らないテーマを指した原稿も、meridian で描く', () => {
    expect(renderSlides('---\nmarp: true\n---\n\n## 一枚目\n').css).toContain(MERIDIAN_ACCENT)
    expect(renderSlides('---\nmarp: true\ntheme: quri\n---\n\n## 一枚目\n').css).toContain(
      MERIDIAN_ACCENT
    )
  })
})

const OUTSIDE = 'https://outside.example'
const DATA_IMAGE = 'data:image/png;base64,AAAA'

function parsedSlides(markdown: string): Document {
  const { slides } = renderSlides(markdown)
  return new DOMParser().parseFromString(slides.map((slide) => slide.html).join(''), 'text/html')
}

describe('renderSlides が外を読み込ませないこと', () => {
  it.each([
    ['画像', `![図](${OUTSIDE}/a)`],
    ['背景の画像', `![bg](${OUTSIDE}/a)\n\n## 題`],
    ['スキームを省いた画像', '![図](//outside.example/a)'],
    ['ヘッダーの画像', `<!-- header: "![図](${OUTSIDE}/a)" -->\n\n## 題`],
    ['フッターの画像', `<!-- footer: "![図](${OUTSIDE}/a)" -->\n\n## 題`],
    ['背景の画像の指定', `<!-- _backgroundImage: "url(${OUTSIDE}/a)" -->\n\n## 題`],
    ['画像の見た目の指定', `![blur:url(${OUTSIDE}/a)](${DATA_IMAGE})`],
    ['絵文字', '## 😀 :smile:'],
  ])('%sから、外を指す画像と見た目の指定を残さない', (_name, markdown) => {
    const doc = parsedSlides(markdown)

    const sources = [...doc.querySelectorAll('img')].map((img) => img.getAttribute('src'))
    expect(sources.filter((src) => !src?.startsWith('data:image/'))).toEqual([])
    const styles = [...doc.querySelectorAll('[style]')].map((el) => el.getAttribute('style'))
    expect(styles.filter((style) => /url|outside/i.test(style ?? ''))).toEqual([])
  })

  it.each([
    ['style 要素', `<style>\nsection { background: url(${OUTSIDE}/a) }\n</style>\n\n## 題`],
    [
      'scoped の style 要素',
      `<style scoped>\nh2 { background: url(${OUTSIDE}/a) }\n</style>\n\n## 題`,
    ],
    ['front matter の style', `---\nstyle: "@import '${OUTSIDE}/a';"\n---\n\n## 題`],
    ['外のフォントを読むテーマ', '---\ntheme: gaia\n---\n\n## 題'],
    ['数式', '$x^2$'],
  ])('%sを書いても、CSS はほかの原稿と同じで、外を指さない', (_name, markdown) => {
    const { css } = renderSlides(markdown)

    expect(css).toBe(renderSlides('## 題').css)
    expect(css).not.toContain('@import')
    // data: の中の SVG の名前空間は読み込まれない
    expect(css).not.toMatch(/url\(\s*(?!["']?data:)/)
  })

  it('外の画像の代わりに、代わりの文字を出す', () => {
    const doc = parsedSlides(`![細胞の図](${OUTSIDE}/a)`)

    expect(doc.querySelector('p')?.textContent).toBe('細胞の図')
  })

  it('原稿に埋め込んだ data: の画像は残す', () => {
    expect(parsedSlides(`![図](${DATA_IMAGE})`).querySelector('img')?.getAttribute('src')).toBe(
      DATA_IMAGE
    )
  })

  it('クラス、ページ番号、表の列の揃え、数式の配置は残す', () => {
    const doc = parsedSlides(
      '---\npaginate: true\n---\n\n<!-- _class: lead -->\n\n| a |\n|--:|\n| 1 |\n\n$x^2$'
    )

    const section = doc.querySelector('section')
    expect(section?.className).toBe('lead')
    expect(section?.dataset.marpitPagination).toBe('1')
    expect(doc.querySelector('td')?.style.textAlign).toBe('right')
    expect(doc.querySelectorAll('.katex [style]').length).toBeGreaterThan(0)
  })
})
