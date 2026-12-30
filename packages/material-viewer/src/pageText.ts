export type PagePassage = { pageNumber: number; text: string }

type Position = { node: Text; offset: number }
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}、。！？「」ー]/u

// pdf.js の行・単語の境目を補い、正規化後の各文字から DOM の位置に戻れるようにする。
function pageText(layer: Element, selection?: Range) {
  const positions: Position[] = []
  let text = ''
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (selection && !selection.intersectsNode(node)) continue
    const start = selection?.startContainer === node ? selection.startOffset : 0
    const end = selection?.endContainer === node ? selection.endOffset : node.length
    for (const match of node.data.slice(start, end).matchAll(/\S+/gu)) {
      const word = match[0]
      const offset = start + match.index
      if (text && !(cjk.test(text.at(-1)!) && cjk.test(word[0]))) {
        text += ' '
        positions.push({ node, offset })
      }
      text += word
      for (let i = 0; i < word.length; i++) positions.push({ node, offset: offset + i })
    }
  }
  return { text, positions }
}

export function selectedPassage(root: Element, range: Range) {
  const start = range.startContainer
  const layer = (start instanceof Element ? start : start.parentElement)?.closest('.textLayer')
  const page = layer?.closest<HTMLElement>('[data-page-number]')
  if (!layer || !page || !root.contains(page) || range.collapsed) return null
  const { text, positions } = pageText(layer, range)
  if (!text) return null
  return { pageNumber: Number(page.dataset.pageNumber), text, end: positions.at(-1)! }
}

export function passageRange(page: Element, passage: string) {
  const layer = page.querySelector('.textLayer')
  if (!layer || !passage) return null
  const { text, positions } = pageText(layer)
  const index = text.indexOf(passage)
  if (index < 0) return null
  const start = positions[index]
  const end = positions[index + passage.length - 1]
  const range = document.createRange()
  range.setStart(start.node, start.offset)
  range.setEnd(end.node, end.offset + 1)
  return range
}
