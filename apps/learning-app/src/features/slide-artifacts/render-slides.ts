import { Marp } from '@marp-team/marp-core'
import cjkFriendly from 'markdown-it-cjk-friendly'
import type { QuriFigure } from '@quri/contracts/figure'
import { parseQuriFigure } from '@/components/ui/chat-figure/parse-quri-figure'
import { meridianTheme } from './meridian-theme'

export type RenderedSlide = {
  /** marpit の section 1 枚分の HTML。図の場所は data-quri-figure（figures の番号）の空の要素にしてある */
  html: string
  figures: QuriFigure[]
  /** 形式に合わず描かなかった図の数（生成したスライドを直させるときに数える） */
  invalidFigureCount: number
}

/** Marp のスライド 1 枚の大きさ（Quri のテーマ） */
export const SLIDE_WIDTH = 1280
export const SLIDE_HEIGHT = 720

export type RenderedDeck = { css: string; slides: RenderedSlide[] }

function createMarp(): Marp {
  // 原稿の生の HTML は描かない（スライドはデータだけの形式で、Quri の画面の中にそのまま置くため）。絵文字は文字のまま描く（Marp の既定では外の画像に置き換わる）
  const marp = new Marp({
    html: false,
    inlineSVG: false,
    math: 'katex',
    emoji: { shortcode: true, unicode: true },
  })
  // CommonMark の強調の規則では「**用語（英語）**を」のような日本語の太字が効かないので、CJK に合わせた規則にする
  marp.use(cjkFriendly)
  // テーマを書き忘れた原稿や、知らないテーマを指した原稿も、同じテーマで描く
  marp.themeSet.default = marp.themeSet.add(meridianTheme)
  return marp
}

let deckCss: string | undefined

/** どの原稿にも同じものを使う CSS。原稿の CSS は、外の画像やフォントを読み込めるので使わない */
function sharedDeckCss(): string {
  // 数式の CSS は数式のある原稿にだけ付くので、数式を 1 つ描いて作る。そのフォントの宣言は外を指すので外し、アプリの katex の CSS が読み込む同じ名前のフォントで描く
  deckCss ??= createMarp()
    .render('$x$')
    .css.replaceAll(/@font-face\s*\{[^}]*\}/g, '')
  return deckCss
}

const DATA_IMAGE = /^data:image\//i

/** 開いただけで外と通信しないよう、外を指す画像を代わりの文字にし、原稿から値を書ける見た目の指定を外す */
function removeOutsideReferences(root: DocumentFragment): void {
  for (const image of root.querySelectorAll('img')) {
    if (!DATA_IMAGE.test(image.getAttribute('src') ?? '')) image.replaceWith(image.alt)
  }
  for (const element of root.querySelectorAll('[style]')) {
    // 残すのは、値を Marp が決めるもの（表の列の揃えと、数式の配置）だけ
    if (!element.matches('th, td, span.katex *')) element.removeAttribute('style')
  }
}

/** Marp の原稿をスライドごとの HTML に分け、quri-figure のコードブロックを図の置き場所に置き換える。形式に合わない図はチャットと同じく出さない */
export function renderSlides(markdown: string): RenderedDeck {
  const { html } = createMarp().render(markdown)
  // template の中では画像が読み込まれないので、外を指すものを読み込む前に外せる
  const template = document.createElement('template')
  template.innerHTML = html
  removeOutsideReferences(template.content)
  const slides = [...template.content.querySelectorAll<HTMLElement>('.marpit > section')].map(
    (section) => {
      const figures: QuriFigure[] = []
      let invalidFigureCount = 0
      for (const code of section.querySelectorAll('pre > code.language-quri-figure')) {
        const pre = code.parentElement as HTMLElement
        const figure = parseQuriFigure(code.textContent ?? '')
        if (!figure) {
          pre.remove()
          invalidFigureCount += 1
          continue
        }
        const slot = document.createElement('div')
        slot.dataset.quriFigure = String(figures.length)
        figures.push(figure)
        pre.replaceWith(slot)
      }
      return { html: section.outerHTML, figures, invalidFigureCount }
    }
  )
  return { css: sharedDeckCss(), slides }
}
