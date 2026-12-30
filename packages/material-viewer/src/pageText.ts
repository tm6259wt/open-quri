export type PagePassage = {
  pageNumber: number
  text: string
  /** 同じ文がページに何度も出るとき、その何番目か（0 から）。省略時は最初の物 */
  occurrence?: number
}

type Position = { node: Text; offset: number }
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff01-\uff60・ー]/u

// pdf.js は単語の途中でも要素を分ける。選択と再検索で同じ改行判定になるよう、ページ全体を先に読む。
function pageText(layer: Element) {
  const positions: Position[] = []
  let text = ''
  let space = false
  let lineBreak = false
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof HTMLBRElement) lineBreak = true
    if (!(node instanceof Text)) continue
    for (const match of node.data.matchAll(/\s+|\S+/gu)) {
      const word = match[0]
      if (/^\s/u.test(word)) {
        space = true
        continue
      }
      const joinLine =
        (cjk.test(text.at(-1) ?? '') && cjk.test(word[0])) ||
        (/\p{L}-$/u.test(text) && /^\p{L}/u.test(word))
      if (text && (space || (lineBreak && !joinLine))) {
        text += ' '
        positions.push({ node, offset: match.index })
      }
      space = lineBreak = false
      text += word
      for (let i = 0; i < word.length; i++) positions.push({ node, offset: match.index + i })
    }
  }
  return { text, positions }
}

export function selectedPassage(root: Element, range: Range) {
  const start = range.startContainer
  const layer = (start instanceof Element ? start : start.parentElement)?.closest('.textLayer')
  const page = layer?.closest<HTMLElement>('[data-page-number]')
  if (!layer || !page || !root.contains(page) || range.collapsed) return null
  const { text, positions } = pageText(layer)
  const selected = ({ node, offset }: Position, i: number) =>
    text[i] !== ' ' &&
    range.comparePoint(node, offset) === 0 &&
    range.comparePoint(node, offset + 1) === 0
  const first = positions.findIndex(selected)
  if (first < 0) return null
  let last = positions.length - 1
  while (last > first && !selected(positions[last], last)) last--
  const passage = text.slice(first, last + 1)
  return {
    pageNumber: Number(page.dataset.pageNumber),
    text: passage,
    occurrence: startsOf(text, passage).indexOf(first),
    end: positions[last],
  }
}

function startsOf(text: string, passage: string) {
  const starts: number[] = []
  for (let i = text.indexOf(passage); i >= 0; i = text.indexOf(passage, i + 1)) starts.push(i)
  return starts
}

export function passageRange(
  page: Element,
  { text: passage, occurrence = 0 }: Pick<PagePassage, 'text' | 'occurrence'>
) {
  const layer = page.querySelector('.textLayer')
  if (!layer || !passage) return null
  const { text, positions } = pageText(layer)
  const index = startsOf(text, passage)[occurrence]
  if (index === undefined) return null
  const start = positions[index]
  const end = positions[index + passage.length - 1]
  const range = document.createRange()
  range.setStart(start.node, start.offset)
  range.setEnd(end.node, end.offset + 1)
  return range
}
