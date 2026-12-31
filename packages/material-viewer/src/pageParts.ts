import { pdfjs } from 'react-pdf'

const { OPS, Util } = pdfjs

// 表示したページの左上を原点に、横は幅、縦は高さを 1 とする。
export type Box = readonly [left: number, top: number, right: number, bottom: number]
export type PageText = { box: Box; text: string; size: number; math: boolean }
export type PageParts = {
  /** 表示したページの高さを幅で割った値。 */
  ratio: number
  images: readonly Box[]
  paths: readonly Box[]
  texts: readonly PageText[]
}

const unit: Box = [0, 0, 1, 1]

function bounds(matrix: number[], rect: Box) {
  const result = [Infinity, Infinity, -Infinity, -Infinity]
  Util.axialAlignedBoundingBox(rect, matrix, result)
  return result
}

function visible(clip: Box | null, rect: number[]): Box | null {
  const box = clip && Util.intersect(clip, rect)
  return box && [box[0], box[1], box[2], box[3]]
}

export async function pageParts(page: pdfjs.PDFPageProxy): Promise<PageParts> {
  const view = page.getViewport({ scale: 1 })
  const matrix = Util.transform([1 / view.width, 0, 0, 1 / view.height, 0, 0], view.transform)
  const { fnArray, argsArray } = await page.getOperatorList()
  const images: Box[] = []
  const paths: Box[] = []
  let clipping = false
  let state: { matrix: number[]; clip: Box | null; white: boolean } = {
    matrix,
    clip: unit,
    white: false,
  }
  const stack: (typeof state)[] = []
  function image(transform: number[]) {
    const box = visible(state.clip, bounds(transform, unit))
    if (box && box[0] < box[2] && box[1] < box[3]) images.push(box)
  }
  for (const [i, op] of fnArray.entries()) {
    const args = argsArray[i]
    switch (op) {
      case OPS.paintFormXObjectBegin:
      case OPS.beginGroup: {
        stack.push({ ...state })
        const [transform, rect] = op === OPS.beginGroup ? [args[0].matrix, args[0].bbox] : args
        const local = transform ? Util.transform(state.matrix, transform) : state.matrix
        if (rect) state.clip = visible(state.clip, bounds(local, rect))
        // グループの変換は、直後に始まるフォームにも同じものが付く。
        if (op === OPS.paintFormXObjectBegin) state.matrix = local
        break
      }
      case OPS.setFillRGBColor:
        state.white = /^#f[c-f]f[c-f]f[c-f]$/i.test(args[0])
        break
      case OPS.setFillColor:
      case OPS.setFillColorN:
        state.white = false
        break
      case OPS.clip:
      case OPS.eoClip:
        clipping = true
        break
      case OPS.shadingFill:
        if (state.clip) paths.push(state.clip)
        break
      case OPS.constructPath: {
        const [paint, , rect] = args
        const box = rect ? visible(state.clip, bounds(state.matrix, rect)) : null
        if (clipping) {
          state.clip = box
          clipping = false
        }
        const background = state.white && (paint === OPS.fill || paint === OPS.eoFill)
        if (box && paint !== OPS.endPath && !background) paths.push(box)
        break
      }
      case OPS.save:
        stack.push({ ...state })
        break
      case OPS.endGroup:
      case OPS.paintFormXObjectEnd:
      case OPS.restore:
        state = stack.pop() ?? state
        break
      case OPS.transform:
        state.matrix = Util.transform(state.matrix, args)
        break
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject:
      case OPS.paintSolidColorImageMask:
        image(state.matrix)
        break
      case OPS.paintImageXObjectRepeat:
      case OPS.paintImageMaskXObjectRepeat: {
        const [, sx, kx, ky, sy, positions] =
          op === OPS.paintImageXObjectRepeat ? [args[0], args[1], 0, 0, args[2], args[3]] : args
        for (let j = 0; j < positions.length; j += 2) {
          image(Util.transform(state.matrix, [sx, kx, ky, sy, positions[j], positions[j + 1]]))
        }
        break
      }
      case OPS.paintInlineImageXObjectGroup:
      case OPS.paintImageMaskXObjectGroup:
        for (const item of op === OPS.paintImageMaskXObjectGroup ? args[0] : args[1]) {
          image(Util.transform(state.matrix, item.transform))
        }
        break
    }
  }
  const texts = await readTexts(page, matrix, view.height)
  return { ratio: view.height / view.width, images, paths, texts }
}

// フォントごとの実寸がないため、ベースラインからの上下の長さを文字サイズに対する比で近似する。
const ascent = 0.85
const descent = 0.22
const formulaFont = /math|cmmi|cmsy|cmex|msam|msbm|euler|stix|mtmi|mtsy/i

async function readTexts(page: pdfjs.PDFPageProxy, matrix: number[], height: number) {
  const { items } = await page.getTextContent()
  const texts: PageText[] = []
  for (const item of items) {
    if (!('str' in item) || !item.str.trim()) continue
    const [a, b, c, d] = item.transform
    const width = item.width / (Math.hypot(a, b) || 1)
    const rect = bounds(Util.transform(matrix, item.transform), [0, -descent, width, ascent])
    const box = visible(unit, rect)
    if (!box) continue
    const math =
      page.commonObjs.has(item.fontName) &&
      formulaFont.test(page.commonObjs.get(item.fontName)?.name ?? '')
    texts.push({ box, text: item.str, size: (Math.hypot(c, d) * page.userUnit) / height, math })
  }
  return texts
}
