// @vitest-environment node
import { readFile } from 'node:fs/promises'
// Node では DOMMatrix などを補ってから react-pdf を読む。
import 'pdfjs-dist/legacy/build/pdf.mjs'
import { pdfjs } from 'react-pdf'
import { expect, it } from 'vitest'
import { pageParts } from './pageParts'
import { pageObjects } from './pageObjects'

// Node でもビューアと同じ版のワーカーを読む。
pdfjs.GlobalWorkerOptions.workerSrc = './pdf.worker.mjs'

it('LRU 教材の 2 ページ目で、図の四辺を表示位置の 0.1% 以内に収める', async () => {
  const file = new URL(
    '../../../.claude/skills/web-app-verification/fixtures/lru.pdf',
    import.meta.url
  )
  const task = pdfjs.getDocument({ data: new Uint8Array(await readFile(file)), verbosity: 0 })
  try {
    const document = await task.promise
    const parts = await pageParts(await document.getPage(2))
    expect(parts.images).toEqual([
      [
        expect.closeTo(0.0982, 3),
        expect.closeTo(0.1871, 3),
        expect.closeTo(0.6196, 3),
        expect.closeTo(0.834, 3),
      ],
    ])
    const samples = [
      await pageParts(await document.getPage(1)),
      parts,
      await pageParts(await document.getPage(3)),
    ]
    expect(pageObjects(parts, samples)).toEqual([
      {
        left: expect.closeTo(0.0982, 3),
        top: expect.closeTo(0.1871, 3),
        width: expect.closeTo(0.5214, 3),
        height: expect.closeTo(0.6469, 3),
      },
    ])
  } finally {
    await task.destroy()
  }
})

// 回転と切り抜きがあるページを、実際の描画命令から読ませる。
async function rotatedPage(commands: string) {
  const body = `%PDF-1.7
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Count 1 /Kids [3 0 R] >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Rotate 90
/Resources << /Shading << /Shade << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 100 100]
/Function << /FunctionType 2 /Domain [0 1] /C0 [0 0 0] /C1 [1 0 0] /N 1 >> >> >>
/XObject << /Piece 6 0 R >> /Font << /F1 5 0 R >> >> /Contents 4 0 R >> endobj
4 0 obj << /Length ${commands.length} >> stream
${commands}
endstream
endobj
5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /CMMI10 >> endobj
6 0 obj << /Type /XObject /Subtype /Form /BBox [0 0 50 25] /Matrix [1 0 0 1 50 25] /Length 15 >> stream
0 0 40 100 re f
endstream
endobj
`
  const offsets = Array.from(
    body.matchAll(/^\d+ 0 obj/gm),
    (m) => String(m.index).padStart(10, '0') + ' 00000 n '
  )
  const pdf = `${body}xref
0 7
0000000000 65535 f\x20
${offsets.join('\n')}
trailer << /Root 1 0 R /Size 7 >>
startxref
${body.length}
%%EOF`
  const task = pdfjs.getDocument({ data: new TextEncoder().encode(pdf), verbosity: 0 })
  try {
    return await pageParts(await (await task.promise).getPage(1))
  } finally {
    await task.destroy()
  }
}

it('回転したページで白い背景を除き、切り抜きの内側の塗りと復元後の線を残す', async () => {
  const parts = await rotatedPage(`
    q 1 g 0 0 200 100 re f Q
    q 50 25 100 50 re W n 0 0 200 100 re f Q
    0 50 m 200 50 l S
  `)
  expect(parts.ratio).toBe(2)
  expect(parts.paths).toEqual([
    [0.25, 0.25, 0.75, 0.75],
    [0.5, 0, 0.5, 1],
  ])
})

it('まとめて描かれる埋め込み画像も、切り抜きに収まる位置を一枚ずつ返す', async () => {
  const image = 'BI /W 1 /H 1 /BPC 8 /CS /RGB ID abc EI'
  const copies = Array.from({ length: 12 }, (_, i) => `q 10 0 0 50 ${i * 10} 0 cm ${image} Q`)
  const parts = await rotatedPage(`0 25 100 50 re W n ${copies.join(' ')}`)
  expect(parts.images[0]).toEqual([0.25, 0, 0.5, 0.05])
  expect(parts.images[9]).toEqual([0.25, 0.45, 0.5, 0.5])
  expect(parts.images.every((box) => box[3] <= 0.5)).toBe(true)
})

it('フォームの位置と切り抜きを外側の描画に持ち越さない', async () => {
  const parts = await rotatedPage('/Piece Do 0 0 50 25 re f')
  expect(parts.paths).toEqual([
    [0.25, 0.25, 0.5, 0.45],
    [0, 0, 0.25, 0.25],
  ])
})

it('ページの回転を反映した文字の位置、大きさと数式用書体を返す', async () => {
  const parts = await rotatedPage('BT /F1 10 Tf 50 25 Td (abcde) Tj ET')
  expect(parts.texts).toEqual([
    {
      text: 'abcde',
      math: true,
      size: 0.05,
      box: [expect.closeTo(0.228, 3), 0.25, expect.closeTo(0.335, 3), expect.any(Number)],
    },
  ])
})

it('グラデーションの塗りを切り抜きの範囲に収める', async () => {
  const parts = await rotatedPage('50 25 100 50 re W n /Shade sh')
  expect(parts.paths).toEqual([[0.25, 0.25, 0.75, 0.75]])
})
