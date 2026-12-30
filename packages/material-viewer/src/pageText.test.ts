import { expect, it } from 'vitest'
import { selectedPassage, passageRange } from './pageText'

function pages() {
  const root = document.createElement('div')
  root.innerHTML =
    '<div data-page-number="4"><div class="textLayer"><span>前の文。日本</span><br><span>語と</span><span>two</span><span>words   </span></div></div><div data-page-number="5"><div class="textLayer"><span>次</span></div></div>'
  const spans = root.querySelectorAll('span')
  const range = document.createRange()
  range.setStart(spans[0].firstChild!, 4)
  range.setEnd(spans[4].firstChild!, 1)
  return { range, root, spans }
}

it('ページをまたぐ選択では最初のページの文だけを返す', () => {
  const { range, root } = pages()
  expect(selectedPassage(root, range)?.text).toBe('日本語と two words')
})

it('空白だけの選択とビューアの外の選択を無視する', () => {
  const { range, root, spans } = pages()
  expect(selectedPassage(document.body, range)).toBeNull()
  range.setStart(spans[3].firstChild!, 5)
  range.setEnd(spans[3].firstChild!, 8)
  expect(selectedPassage(root, range)).toBeNull()
})

it('改行や単語の境目をまたぐ選択を描き直したページから探せる', () => {
  const { root } = pages()
  const page = root.firstElementChild!
  expect(passageRange(page, '日本語と two words')?.toString()).toBe('日本語とtwowords')
  expect(passageRange(page, '次')).toBeNull()
})
