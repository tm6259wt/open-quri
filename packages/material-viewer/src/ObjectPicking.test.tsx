import { readFile } from 'node:fs/promises'
import 'pdfjs-dist/legacy/build/pdf.mjs'
import { pdfjs } from 'react-pdf'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { fireEvent, render, waitFor } from '@testing-library/react'
import { ObjectPicking } from './ObjectPicking'
import type { RegionDrawingProps } from './RegionDrawing'

let pdf: pdfjs.PDFDocumentProxy

beforeAll(async () => {
  pdfjs.GlobalWorkerOptions.workerSrc = './pdf.worker.mjs'
  const file = '../../.claude/skills/web-app-verification/fixtures/lru.pdf'
  pdf = await pdfjs.getDocument({ data: new Uint8Array(await readFile(file)), verbosity: 0 })
    .promise
})
afterAll(() => pdf?.destroy())
afterEach(() => {
  window.getSelection()?.removeAllRanges()
  vi.restoreAllMocks()
})

const point = { clientX: 300, clientY: 250, pointerType: 'mouse', isPrimary: true }

function showPage(document: Pick<typeof pdf, 'numPages' | 'getPage'> = pdf) {
  const picture = vi.fn()
  const onPick = vi.fn<RegionDrawingProps['onDraw']>((_, takePicture) => takePicture(picture))
  const view = render(
    <div>
      <canvas width={1000} height={562} />
      <ObjectPicking pdf={document} pageNumber={2} onPick={onPick} />
    </div>
  )
  const page = view.container.firstElementChild!
  vi.spyOn(page, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 562))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png,figure')
  return { page, onPick, picture, view }
}

it('LRU の図を押すと、四辺にページ幅の 0.5% を足した範囲と切り抜きを渡す', async () => {
  const { page, onPick, picture } = showPage()
  fireEvent.pointerDown(page, point)
  fireEvent.pointerUp(page, point)
  fireEvent.click(page, point)
  await waitFor(() => expect(picture).toHaveBeenCalledWith('data:image/png,figure'), {
    timeout: 1500,
  })
  expect(onPick).toHaveBeenCalledExactlyOnceWith(
    {
      pageNumber: 2,
      box: {
        left: expect.closeTo(0.0932, 3),
        top: expect.closeTo(0.1782, 3),
        width: expect.closeTo(0.5314, 3),
        height: expect.closeTo(0.6647, 3),
      },
    },
    expect.any(Function)
  )
})

it('描き直している途中に押すと、押したときにあった図をその場で選び、絵は描き終わってから渡す', async () => {
  const { page, onPick, picture } = showPage()
  fireEvent.pointerMove(page, point)
  await waitFor(() => expect(page.querySelector('.quri-object-hover')).toBeInTheDocument())
  const canvas = page.querySelector('canvas')!
  canvas.style.visibility = 'hidden'
  fireEvent.pointerDown(page, point)
  fireEvent.pointerUp(page, point)
  fireEvent.click(page, point)
  vi.mocked(page.getBoundingClientRect).mockReturnValue(new DOMRect(0, -400, 1000, 562))
  await waitFor(() => expect(onPick).toHaveBeenCalledOnce())
  expect(onPick.mock.calls[0][0].box.top).toBeCloseTo(0.1782, 3)
  expect(picture).not.toHaveBeenCalled()
  canvas.style.visibility = ''
  await waitFor(() => expect(picture).toHaveBeenCalledExactlyOnceWith('data:image/png,figure'))
})

it('図の上では細い枠を見せ、余白に出たら消す', async () => {
  const { page } = showPage()
  fireEvent.pointerMove(page, point)
  await waitFor(() => expect(page.querySelector('.quri-object-hover')).toBeInTheDocument(), {
    timeout: 1500,
  })
  fireEvent.pointerMove(page, { ...point, clientX: 15 })
  expect(page.querySelector('.quri-object-hover')).toBeNull()
})

it('マウスを動かさずに図をスクロールして余白に出ると枠が消え、また図を指すと枠が戻る', async () => {
  const { page, view } = showPage()
  fireEvent.pointerMove(page, point)
  await waitFor(() => expect(page.querySelector('.quri-object-hover')).toBeInTheDocument())
  vi.mocked(page.getBoundingClientRect).mockReturnValue(new DOMRect(0, -250, 1000, 562))
  fireEvent.scroll(view.container)
  expect(page.querySelector('.quri-object-hover')).toBeNull()
  fireEvent.pointerMove(page, { ...point, clientY: 100 })
  expect(page.querySelector('.quri-object-hover')).toBeInTheDocument()
})

function addWord(page: Element) {
  const layer = document.createElement('div')
  layer.className = 'textLayer'
  const word = document.createElement('span')
  word.textContent = 'キャッシュ'
  layer.append(word)
  page.append(layer)
  return word
}

const pageStyles = () => readFile('src/passage.css', 'utf8')

it('図の上では文字の上でも指のカーソルになり、図から出るか印が外れると戻る', async () => {
  const styles = document.createElement('style')
  styles.textContent = await pageStyles()
  document.head.append(styles)
  try {
    const { page, view } = showPage()
    page.setAttribute('data-page-number', '2')
    const word = addWord(page)
    const cursors = () => [page, word].map((element) => getComputedStyle(element).cursor)
    const before = cursors()
    fireEvent.pointerMove(page, point)
    await waitFor(() => expect(cursors()).toEqual(['pointer', 'pointer']))
    fireEvent.pointerMove(page, { ...point, clientX: 15 })
    expect(cursors()).toEqual(before)
    fireEvent.pointerMove(page, point)
    expect(cursors()).toEqual(['pointer', 'pointer'])
    view.rerender(<div />)
    expect(cursors()).toEqual(before)
  } finally {
    styles.remove()
  }
})

// jsdom は見た目を計算する時間を測れないので、遅くなる書き方そのものを止める。
it('ページの見た目を :has() で決めない（文字を置くたびに計算し直し、300 ページの PDF が白いままになる）', async () => {
  const rules = (await pageStyles()).replace(/\/\*[\s\S]*?\*\//g, '')
  expect(rules).not.toContain(':has(')
})

it.each([
  '6 px の移動',
  '押したままホイール',
  'スクロールバーで移動',
  '選択を外すクリック',
  'リンク',
  'ボタン',
  '右クリック',
  '指の長押し',
  '単語の選択',
])('%s では選ばず、その次のクリックで選ぶ', async (gesture) => {
  const { page, onPick } = showPage()
  const target = document.createElement(
    gesture === 'リンク' ? 'a' : gesture === 'ボタン' ? 'button' : 'div'
  )
  page.append(target)
  const start = {
    ...point,
    pointerType: gesture === '指の長押し' ? 'touch' : 'mouse',
    button: gesture === '右クリック' ? 2 : 0,
  }
  if (gesture === '選択を外すクリック') window.getSelection()?.selectAllChildren(addWord(page))
  fireEvent.pointerDown(target, start)
  window.getSelection()?.removeAllRanges()
  if (gesture === '押したままホイール') fireEvent.wheel(target, { deltaY: 120 })
  if (gesture === 'スクロールバーで移動')
    vi.mocked(page.getBoundingClientRect).mockReturnValue(new DOMRect(0, -2, 1000, 562))
  if (gesture === '単語の選択') window.getSelection()?.selectAllChildren(addWord(page))
  const end = { ...start, clientX: gesture === '6 px の移動' ? 306 : 300 }
  const up = new PointerEvent('pointerup', { ...end, bubbles: true })
  if (gesture === '指の長押し')
    Object.defineProperty(up, 'timeStamp', { value: up.timeStamp + 800 })
  fireEvent(target, up)
  fireEvent.click(target, end)
  window.getSelection()?.removeAllRanges()
  fireEvent.pointerDown(page, point)
  fireEvent.pointerUp(page, point)
  fireEvent.click(page, point)
  await waitFor(() => expect(onPick).toHaveBeenCalled(), { timeout: 1500 })
  expect(onPick).toHaveBeenCalledTimes(1)
})

it('図のダブルクリックだけが離れた文字を選ぶブラウザの動きを止める', async () => {
  const { page } = showPage()
  fireEvent.pointerMove(page, point)
  await waitFor(() => expect(page.querySelector('.quri-object-hover')).toBeInTheDocument())
  expect(fireEvent.mouseDown(page, { ...point, detail: 2 })).toBe(false)
  expect(fireEvent.mouseDown(page, { ...point, clientX: 800, detail: 2 })).toBe(true)
})

it('リンク、ボタン、ドラッグ中と指の移動では枠を出さない', async () => {
  const { page } = showPage()
  fireEvent.pointerMove(page, point)
  await waitFor(() => expect(page.querySelector('.quri-object-hover')).toBeInTheDocument())
  for (const tag of ['a', 'button']) {
    const target = document.createElement(tag)
    page.append(target)
    fireEvent.pointerMove(target, point)
    expect(page.querySelector('.quri-object-hover')).toBeNull()
  }
  fireEvent.pointerMove(page, { ...point, buttons: 1 })
  expect(page.querySelector('.quri-object-hover')).toBeNull()
  fireEvent.pointerMove(page, { ...point, pointerType: 'touch' })
  expect(page.querySelector('.quri-object-hover')).toBeNull()
})

it('教材を替えると前の図の枠が消え、元の教材に戻ればまた図を指せる', async () => {
  const onPick = vi.fn()
  const other = { numPages: 3, getPage: (n: number) => pdf.getPage(4 - n) }
  const sheet = (document: typeof other) => (
    <div>
      <ObjectPicking pdf={document} pageNumber={1} onPick={onPick} />
    </div>
  )
  const first = { numPages: 3, getPage: () => pdf.getPage(2) }
  const view = render(sheet(first))
  const page = view.container.firstElementChild!
  vi.spyOn(page, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 562))
  fireEvent.pointerMove(page, point)
  await waitFor(() => expect(page.querySelector('.quri-object-hover')).toBeInTheDocument())
  view.rerender(sheet(other))
  expect(page.querySelector('.quri-object-hover')).toBeNull()
  view.rerender(sheet(first))
  fireEvent.pointerMove(page, point)
  await waitFor(() => expect(page.querySelector('.quri-object-hover')).toBeInTheDocument())
})

it.each([3, 6, 21])(
  '%i ページの教材で、再表示でも同じページを二度調べず、画面外の見本の画像を解放する',
  async (numPages) => {
    const figure = await pdf.getPage(2)
    const sample = await pdf.getPage(1)
    const cleanup = vi.spyOn(sample, 'cleanup')
    const getPage = vi.fn(async (n: number) => (n === 2 ? figure : sample))
    const doc = { numPages, getPage }
    for (let i = 0; i < 2; i++) {
      const view = render(
        <div>
          <ObjectPicking pdf={doc} pageNumber={2} onPick={vi.fn()} />
        </div>
      )
      const page = view.container.firstElementChild!
      vi.spyOn(page, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 562))
      fireEvent.pointerMove(page, point)
      await waitFor(() => expect(page.querySelector('.quri-object-hover')).toBeInTheDocument())
      view.unmount()
    }
    const pages = getPage.mock.calls.map(([n]) => n)
    expect(pages).toHaveLength(new Set(pages).size)
    expect(pages).toHaveLength(numPages < 4 ? 1 : Math.min(10, numPages))
    expect(cleanup).toHaveBeenCalledTimes(pages.length - 1)
  }
)

it('図の中の単語をダブルクリックで選ぶと、最初のクリックでも図を選ばない', async () => {
  const { page, onPick } = showPage()
  const word = addWord(page)
  fireEvent.pointerMove(word, point)
  await waitFor(() => expect(page.querySelector('.quri-object-hover')).toBeInTheDocument())
  const clickWord = (detail: number) => {
    fireEvent.pointerDown(word, point)
    fireEvent.mouseDown(word, { ...point, detail })
    if (detail === 2) window.getSelection()?.selectAllChildren(word)
    fireEvent.pointerUp(word, point)
    fireEvent.click(word, { ...point, detail })
  }
  clickWord(1)
  clickWord(2)
  expect(window.getSelection()?.toString()).toBe('キャッシュ')
  window.getSelection()?.removeAllRanges()
  clickWord(1)
  await waitFor(() => expect(onPick).toHaveBeenCalled())
  expect(onPick).toHaveBeenCalledTimes(1)
})

it('図の中の文字を押した直後にページが動いても、押した図を選ぶ', async () => {
  const { page, onPick } = showPage()
  fireEvent.pointerMove(page, point)
  await waitFor(() => expect(page.querySelector('.quri-object-hover')).toBeInTheDocument())
  const word = addWord(page)
  fireEvent.pointerDown(word, point)
  fireEvent.pointerUp(word, point)
  fireEvent.click(word, point)
  fireEvent.wheel(word, { deltaY: 300 })
  vi.mocked(page.getBoundingClientRect).mockReturnValue(new DOMRect(0, -300, 1000, 562))
  await waitFor(() => expect(onPick).toHaveBeenCalledOnce())
  expect(onPick.mock.calls[0][0].box.top).toBeCloseTo(0.1782, 3)
})

it('図の位置を調べ終わる前に押しても選べて、その間の Esc と次の押下で取り消せる', async () => {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  const slow = { numPages: 3, getPage: (n: number) => held.then(() => pdf.getPage(n)) }
  const { page, onPick } = showPage(slow)
  const press = () => {
    fireEvent.pointerDown(page, point)
    fireEvent.pointerUp(page, point)
    fireEvent.click(page, point)
  }
  press()
  expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false)
  expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(true)
  press()
  fireEvent.pointerDown(document.body, point)
  press()
  release()
  await waitFor(() => expect(onPick).toHaveBeenCalled(), { timeout: 1500 })
  expect(onPick).toHaveBeenCalledTimes(1)
})

it('図の外の文字を押した直後は Esc を教材に渡す', async () => {
  const { page } = showPage()
  fireEvent.pointerMove(page, point)
  await waitFor(() => expect(page.querySelector('.quri-object-hover')).toBeInTheDocument())
  const word = addWord(page)
  const caption = { ...point, clientX: 780 }
  fireEvent.pointerDown(word, caption)
  fireEvent.pointerUp(word, caption)
  fireEvent.click(word, caption)
  expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(true)
})

it('表の文字を押してすぐ別のページを押したら、前のページの選択が遅れて届かない', async () => {
  const { page, onPick } = showPage()
  fireEvent.pointerMove(page, point)
  await waitFor(() => expect(page.querySelector('.quri-object-hover')).toBeInTheDocument())
  const word = addWord(page)
  vi.useFakeTimers()
  try {
    fireEvent.pointerDown(word, point)
    fireEvent.pointerUp(word, point)
    fireEvent.click(word, point)
    fireEvent.pointerDown(document.body, point)
    await vi.runAllTimersAsync()
    expect(onPick).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})
