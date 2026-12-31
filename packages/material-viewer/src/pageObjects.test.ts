// @vitest-environment node
import { expect, it } from 'vitest'
import type { Box, PageParts } from './pageParts'
import { pageObjects } from './pageObjects'

const empty: PageParts = { ratio: 1, images: [], paths: [], texts: [] }

it('隣り合う大きな絵を別々に、小さい順に返す', () => {
  expect(
    pageObjects({
      ...empty,
      images: [
        [0.1, 0.2, 0.5, 0.6],
        [0.505, 0.2, 0.805, 0.6],
      ],
    })
  ).toEqual([
    { left: 0.505, top: 0.2, width: expect.closeTo(0.3), height: expect.closeTo(0.4) },
    { left: 0.1, top: 0.2, width: 0.4, height: expect.closeTo(0.4) },
  ])
})

it('吹き出しが線でつながった絵は、絵だけの枠と全体の枠を小さい順に返す', () => {
  expect(
    pageObjects({
      ...empty,
      images: [[0.625, 0.25, 0.875, 0.5]],
      paths: [
        [0.125, 0.5, 0.375, 0.75],
        [0.375, 0.375, 0.625, 0.625],
      ],
    })
  ).toEqual([
    { left: 0.625, top: 0.25, width: 0.25, height: 0.25 },
    { left: 0.125, top: 0.25, width: 0.75, height: 0.5 },
  ])
})

it('列に並ぶ同じ幅の絵を、各行の枠から切り離さない', () => {
  expect(
    pageObjects({
      ...empty,
      images: [
        [0.25, 0.25, 0.5, 0.5],
        [0.25, 0.525, 0.5, 0.775],
      ],
      paths: [[0.125, 0.25, 0.875, 0.5]],
    })
  ).toEqual([
    { left: 0.25, top: 0.525, width: 0.25, height: 0.25 },
    { left: 0.125, top: 0.25, width: 0.75, height: 0.25 },
  ])
})

it('上下に切り分けられた絵を一枚に戻す', () => {
  expect(
    pageObjects({
      ...empty,
      images: [
        [0.25, 0.25, 0.75, 0.5],
        [0.25, 0.5, 0.75, 0.75],
      ],
    })
  ).toEqual([{ left: 0.25, top: 0.25, width: 0.5, height: 0.5 }])
})

function table(left: number): Box[] {
  const right = left + 0.25
  return [
    [left, 0.25, right, 0.25],
    [left, 0.375, right, 0.375],
    [left, 0.5, right, 0.5],
    [left, 0.25, left, 0.5],
    [right, 0.25, right, 0.5],
  ]
}

it('狭い間隔で並んだ罫線の表を別々に返す', () => {
  const paths = [...table(0.125), ...table(0.38)]
  expect(pageObjects({ ...empty, paths })).toEqual([
    { left: 0.125, top: 0.25, width: 0.25, height: 0.25 },
    { left: 0.38, top: 0.25, width: 0.25, height: 0.25 },
  ])
})

it('何ページにも出てくる罫線の表は残し、どのページにもある線だけを除く', () => {
  const headerLine: Box = [0.05, 0.1, 0.95, 0.1]
  const page = { ...empty, paths: [headerLine, ...table(0.125)] }
  expect(pageObjects(page, [page, { ...page }, { ...page }])).toEqual([
    { left: 0.125, top: 0.25, width: 0.25, height: 0.25 },
  ])
})

it('ページを覆う背景と離れた小さな点を除く', () => {
  expect(
    pageObjects({
      ...empty,
      paths: [
        [0, 0, 1, 1],
        [0, 0, 0.01, 0.01],
      ],
      images: [[0.25, 0.25, 0.75, 0.75]],
    })
  ).toEqual([{ left: 0.25, top: 0.25, width: 0.5, height: 0.5 }])
})

it('標本のページに共通するロゴと線は除き、同じページにだけ重なる図は残す', () => {
  const logo: Box = [0, 0, 0.1, 0.1]
  const line: Box = [0, 0.24, 1, 0.245]
  const picture: Box = [0.25, 0.25, 0.75, 0.75]
  const page = { ...empty, images: [logo, picture, picture], paths: [line] }
  const other = { ...empty, images: [logo], paths: [line] }
  expect(pageObjects(page, [page, other])).toEqual([
    { left: 0.25, top: 0.25, width: 0.5, height: 0.5 },
  ])
})

it('区切り線に触れた絵は、影の絵が重なっていても、絵だけでも選べる', () => {
  const picture: Box = [0.61, 0.6, 0.97, 0.75]
  const shadow: Box = [0.612, 0.602, 0.972, 0.752]
  const divider: Box = [0.605, 0.2, 0.605, 0.92]
  expect(pageObjects({ ...empty, images: [shadow, picture], paths: [divider] })).toContainEqual({
    left: 0.61,
    top: 0.6,
    width: expect.closeTo(0.36),
    height: expect.closeTo(0.15),
  })
})

it('大きさの違う切れ端に分かれた絵は、別の線に触れていても、切れ端だけを選ばせない', () => {
  const left: Box = [0.25, 0.25, 0.5, 0.5]
  const right: Box = [0.5, 0.25, 0.75, 0.5]
  const bottom: Box = [0.25, 0.5, 0.75, 0.65]
  const frame: Box = [0.24, 0.52, 0.76, 0.9]
  const boxes = pageObjects({ ...empty, images: [left, right, bottom], paths: [frame] })
  expect(boxes.map((b) => [b.left, b.top])).toEqual([
    [0.25, 0.25],
    [0.24, 0.5],
  ])
})

it('何ページにも出てくる大きな図は、見出しの帯や縦の色の面とちがい、飾りとは見なさずに残す', () => {
  const band: Box = [0.07, 0.05, 0.93, 0.17]
  const panel: Box = [0, 0, 0.2, 1]
  const figure: Box = [0.25, 0.25, 0.75, 0.75]
  const page = { ...empty, images: [figure], paths: [band, panel] }
  expect(pageObjects(page, [page, { ...page }, { ...page }])).toEqual([
    { left: 0.25, top: 0.25, width: 0.5, height: 0.5 },
  ])
})

function text(box: Box, content: string, math = false) {
  return { box, text: content, size: box[3] - box[1], math }
}

it('数式用の文字と隣の数字、下線をまとめ、文の中の記号は選ばない', () => {
  const texts = [
    text([0.25, 0.25, 0.32, 0.3], 'a+b', true),
    text([0.34, 0.25, 0.44, 0.3], '+c=', true),
    text([0.45, 0.25, 0.5, 0.3], '10'),
    text([0.1, 0.6, 0.2, 0.65], '変数'),
    text([0.2, 0.6, 0.24, 0.65], 'x', true),
    text([0.24, 0.6, 0.5, 0.65], 'を求めます。'),
  ]
  expect(pageObjects({ ...empty, texts, paths: [[0.25, 0.315, 0.4, 0.315]] })).toEqual([
    { left: 0.25, top: 0.25, width: 0.25, height: expect.closeTo(0.065, 4) },
  ])
})

it('数式のすぐ上の文にある変数を式の枠に含めない', () => {
  const texts = [
    text([0.125, 0.4, 0.375, 0.45], 'このとき変数'),
    text([0.375, 0.4, 0.4, 0.45], 'x', true),
    text([0.4, 0.4, 0.75, 0.45], 'について考える。'),
    text([0.25, 0.5, 0.5, 0.55], 'x+y=3', true),
  ]
  expect(pageObjects({ ...empty, texts })).toEqual([
    { left: 0.25, top: 0.5, width: 0.25, height: expect.closeTo(0.05) },
  ])
})

it('文の中に細い数式記号がいくつもあっても、直下の式に含めない', () => {
  const texts = [
    text([0.125, 0.4, 0.375, 0.45], 'このとき変数'),
    text([0.375, 0.4, 0.475, 0.45], '𝑥,𝑦,𝑧', true),
    text([0.475, 0.4, 0.75, 0.45], 'を比較する。'),
    text([0.25, 0.5, 0.5, 0.55], 'x+y=z', true),
  ]
  expect(pageObjects({ ...empty, texts })).toEqual([
    { left: 0.25, top: 0.5, width: 0.25, height: expect.closeTo(0.05) },
  ])
})

it('分数の分子と分母は、普通の文字が多くても分数線とまとめる', () => {
  const texts = [
    text([0.25, 0.4, 0.45, 0.45], '当月の合計'),
    text([0.45, 0.4, 0.5, 0.45], 'a+b', true),
    text([0.25, 0.47, 0.45, 0.52], '前月の合計'),
    text([0.45, 0.47, 0.5, 0.52], 'c+d', true),
  ]
  expect(pageObjects({ ...empty, texts, paths: [[0.25, 0.46, 0.5, 0.46]] })).toEqual([
    { left: 0.25, top: 0.4, width: 0.25, height: expect.closeTo(0.12) },
  ])
})

it('軸名と直下の短い説明まで図に含め、続く本文の段落は含めない', () => {
  const texts = [
    text([0.125, 0.35, 0.24, 0.39], '件数'),
    text([0.4, 0.51, 0.6, 0.55], '図 1 売上'),
    text([0.2, 0.58, 0.6, 0.62], 'この表では'),
    text([0.2, 0.63, 0.6, 0.67], '月ごとの売上を'),
    text([0.2, 0.68, 0.6, 0.72], '比較しています。'),
  ]
  expect(pageObjects({ ...empty, images: [[0.25, 0.25, 0.75, 0.5]], texts })).toEqual([
    { left: 0.125, top: 0.25, width: 0.625, height: expect.closeTo(0.3, 4) },
  ])
})

it('短い見出しの下地と飾り線を除く', () => {
  expect(
    pageObjects({
      ...empty,
      paths: [
        [0.1, 0.3, 0.5, 0.36],
        [0.1, 0.36, 0.5, 0.36],
      ],
      texts: [text([0.15, 0.31, 0.4, 0.35], 'この章のまとめ')],
    })
  ).toEqual([])
})

it('高さと幅のそろった箱の行と列は一つの図にする', () => {
  const paths: Box[] = [
    [0.25, 0.25, 0.49, 0.49],
    [0.51, 0.25, 0.75, 0.49],
    [0.25, 0.51, 0.49, 0.75],
    [0.51, 0.51, 0.75, 0.75],
  ]
  expect(pageObjects({ ...empty, paths })).toEqual([
    { left: 0.25, top: 0.25, width: 0.5, height: 0.5 },
  ])
})

it('散布図の 1500 点を、全体を囲む一つの枠に短時間でまとめる', () => {
  let seed = 7
  function coordinate() {
    seed = (seed * 16807) % 2147483647
    return 0.2 + 0.5 * (seed / 2147483647)
  }
  const paths = Array.from({ length: 1500 }, (): Box => {
    const x = coordinate()
    const y = coordinate()
    return [x, y, x + 0.004, y + 0.004]
  })
  const start = performance.now()
  const objects = pageObjects({ ...empty, ratio: 4 / 3, paths })
  const elapsed = performance.now() - start
  expect(objects).toEqual([
    {
      left: Math.min(...paths.map((b) => b[0])),
      top: Math.min(...paths.map((b) => b[1])),
      width: expect.closeTo(0.504, 2),
      height: expect.closeTo(0.504, 2),
    },
  ])
  // CI の負荷による揺れを許し、結合のたびに全組を比べ直す実装への退行を検出する。
  expect(elapsed).toBeLessThan(1000)
})
