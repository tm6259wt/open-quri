import { expect, it } from 'vitest'
import { selectedPassage, passageRange } from './pageText'

function pages() {
  const root = document.createElement('div')
  root.innerHTML =
    '<div data-page-number="4"><div class="textLayer"><span>前の文。日本</span><br><span>語と </span><span>two</span><br role="presentation"><span>words   </span></div></div><div data-page-number="5"><div class="textLayer"><span>次</span></div></div>'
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
  expect(passageRange(page, { text: '日本語と two words' })?.toString()).toBe('日本語と twowords')
  expect(passageRange(page, { text: '次' })).toBeNull()
})

it('文字層の空白と改行だけを区切りにし、途中から選んだ文を再び探せる', () => {
  const { root, range, spans } = pages()
  const layer = spans[0].parentElement!
  layer.innerHTML =
    '<span>前abc</span><span>123</span><span> 年  月</span><br><span>（例・</span><br><span>文）：</span><br><span>語</span><br><span>well-</span><br><span>known 後</span>'
  range.setStart(layer.firstChild!.firstChild!, 1)
  range.setEnd(layer.lastChild!.firstChild!, 5)
  const text = 'abc123 年 月（例・文）：語 well-known'
  expect(selectedPassage(root, range)?.text).toBe(text)
  expect(passageRange(root, { text })?.toString()).toBe(range.toString())
})

it('同じ文がページに何度も出るとき、選んだ所の文を探せる', () => {
  const { root, range, spans } = pages()
  const layer = spans[0].parentElement!
  layer.innerHTML = '<span>次に入れるのは E</span><br><span>同様に、E が来たとき</span>'
  range.selectNodeContents(layer.lastChild!.firstChild!)
  range.setStart(layer.lastChild!.firstChild!, 4)
  range.setEnd(layer.lastChild!.firstChild!, 5)
  const selected = selectedPassage(root, range)!
  expect(selected).toMatchObject({ text: 'E', occurrence: 1 })
  const found = passageRange(root, selected)!
  expect(found.startContainer).toBe(range.startContainer)
  expect(found.startOffset).toBe(4)
  // 会話を開き直した後は何番目かが分からないので、最初の物にする
  expect(passageRange(root, { text: 'E' })?.startContainer).toBe(layer.firstChild!.firstChild!)
})
