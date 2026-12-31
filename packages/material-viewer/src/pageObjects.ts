import type { Box, PageParts, PageText } from './pageParts'
import type { PageRegion } from './RegionDrawing'

type Group = {
  box: Box
  pictures: Box[]
  formula: boolean
  largestMark: number
  marks: number
  longestBlock: number
}

type Line = Omit<PageText, 'math'> & { symbols: PageText[] }
type Block = { box: Box; lines: Line[] }

function group(box: Box, kind: 'picture' | 'path' | 'formula'): Group {
  return {
    box,
    pictures: kind === 'picture' ? [box] : [],
    formula: kind === 'formula',
    largestMark: kind === 'picture' ? 0 : area(box),
    marks: 1,
    longestBlock: 0,
  }
}

const width = (b: Box) => b[2] - b[0]
const height = (b: Box) => b[3] - b[1]
const area = (b: Box) => width(b) * height(b)
const horizontalGap = (a: Box, b: Box) => Math.max(a[0] - b[2], b[0] - a[2])
const horizontalOverlap = (a: Box, b: Box) => Math.min(a[2], b[2]) - Math.max(a[0], b[0])
const verticalGap = (a: Box, b: Box) => Math.max(a[1] - b[3], b[1] - a[3])
const verticalOverlap = (a: Box, b: Box) => Math.min(a[3], b[3]) - Math.max(a[1], b[1])
const shared = (a: Box, b: Box) =>
  Math.max(0, horizontalOverlap(a, b)) * Math.max(0, verticalOverlap(a, b))

// 横と縦の距離をページ幅にそろえる。
function gap(a: Box, b: Box, ratio: number) {
  return Math.max(0, horizontalGap(a, b), verticalGap(a, b) * ratio)
}

function join(a: Box, b: Box): Box {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]
}

// 確定済みの組どうしの距離は変わらない。追加または結合した組だけを比べ直す。
function cluster<T>(items: T[], distance: (a: T, b: T) => number, combine: (a: T, b: T) => T) {
  const groups: T[] = []
  for (let item of items) {
    for (;;) {
      let nearest = -1
      let best = Infinity
      for (let i = 0; i < groups.length; i++) {
        const d = distance(groups[i], item)
        if (d < best) {
          best = d
          nearest = i
        }
      }
      if (nearest < 0) break
      item = combine(groups[nearest], item)
      groups.splice(nearest, 1)
    }
    groups.push(item)
  }
  return groups
}

const symbolSpacing = 1.1
const numberSpacing = 0.9
// 本文に混ざった記号や変数だけでは数式とみなさない。
const minSymbols = 5
const maxOtherPerSymbol = 2
const minFormulaWidth = 0.06

function centeredOnLine(box: Box, line: Box) {
  const center = (box[1] + box[3]) / 2
  return center > line[1] && center < line[3]
}

function formulaLine({ box, symbols, text }: Line, { paths, ratio }: PageParts) {
  if (!symbols.length) return false
  const count = symbols.reduce((sum, t) => sum + t.text.length, 0)
  // 細い数式用の英字も UTF-16 では 2 単位を使うことがあるので、行に占める幅も見る。
  const span = symbols.reduce((sum, t) => sum + width(t.box), 0)
  if (
    text.length - count <= maxOtherPerSymbol * count &&
    width(box) - span <= maxOtherPerSymbol * span
  ) {
    return true
  }
  // 分数線に沿う行は、分子や分母に説明の言葉が多くても式の一部として扱う。
  return paths.some(
    (line) =>
      height(line) * ratio < ruleThickness &&
      verticalGap(line, box) * ratio < formulaGap &&
      horizontalOverlap(line, box) > spanningShare * Math.max(width(box), width(line))
  )
}

function formulas(page: PageParts, lines: Line[]) {
  const { texts, ratio } = page
  const symbols = lines
    .filter((line) => formulaLine(line, page))
    .flatMap((line) => line.symbols)
    .map((t) => ({ box: t.box, size: t.size, count: t.text.length }))
  const expressions = cluster(
    symbols,
    (a, b) => {
      const d = gap(a.box, b.box, ratio)
      return d <= symbolSpacing * Math.max(a.size, b.size) * ratio ? d : Infinity
    },
    (a, b) => ({
      box: join(a.box, b.box),
      size: Math.max(a.size, b.size),
      count: a.count + b.count,
    })
  )
  const remaining = new Set(texts.filter((t) => !t.math))
  const boxes: Box[] = []
  for (const { box, size, count } of expressions) {
    if (count < minSymbols) continue
    let bounds = box
    let other = 0
    let before
    do {
      before = remaining.size
      for (const t of remaining) {
        if (
          !centeredOnLine(t.box, bounds) ||
          horizontalGap(t.box, bounds) > numberSpacing * size * ratio
        ) {
          continue
        }
        bounds = join(bounds, t.box)
        other += t.text.trim().length
        remaining.delete(t)
      }
    } while (before !== remaining.size)
    if (other <= maxOtherPerSymbol * count && width(bounds) > minFormulaWidth) boxes.push(bounds)
  }
  return boxes
}

// 数式の下線や説明は、図の部品より離れて置かれる。
const formulaGap = 0.02
const touchingGap = 0.008
// 罫線の端や分割画像の継ぎ目には座標の丸め誤差がある。
const seam = 0.002
const edgeError = 0.01
const containedShare = 0.7

function samePicture(a: Box, b: Box, ratio: number) {
  if (shared(a, b) > containedShare * Math.min(area(a), area(b))) return true
  const sameWidth = Math.abs(a[0] - b[0]) + Math.abs(a[2] - b[2]) < edgeError
  const sameHeight = Math.abs(a[1] - b[1]) + Math.abs(a[3] - b[3]) < edgeError
  return (sameWidth || sameHeight) && gap(a, b, ratio) < seam
}

function compatible(a: Group, b: Group, ratio: number) {
  return (
    !a.pictures.length ||
    !b.pictures.length ||
    a.pictures.some((p) => b.pictures.some((q) => samePicture(p, q, ratio)))
  )
}

function combine(a: Group, b: Group): Group {
  return {
    box: join(a.box, b.box),
    pictures: a.pictures.concat(b.pictures),
    formula: a.formula || b.formula,
    largestMark: Math.max(a.largestMark, b.largestMark),
    marks: a.marks + b.marks,
    longestBlock: Math.max(a.longestBlock, b.longestBlock),
  }
}

function touching(groups: Group[], ratio: number) {
  return cluster(
    groups,
    (a, b) => {
      const d = gap(a.box, b.box, ratio)
      const formula = (a.formula && !a.pictures.length) || (b.formula && !b.pictures.length)
      if (d > (formula ? formulaGap : touchingGap) || !compatible(a, b, ratio)) return Infinity
      // 複数の候補に触れる場合は、より深く重なる方を優先する。
      const smaller = Math.min(area(a.box), area(b.box))
      return smaller ? d - shared(a.box, b.box) / smaller : d
    },
    combine
  )
}

const gridGap = 0.035
const alignedEdgeError = 0.012
const minRowHeight = 0.03
const minColumnWidth = 0.04
const boxShare = 0.2

function aligned(a: Box, b: Box, ratio: number) {
  const row =
    Math.abs(a[1] - b[1]) < alignedEdgeError &&
    Math.abs(a[3] - b[3]) < alignedEdgeError &&
    height(a) > minRowHeight &&
    horizontalGap(a, b) <= gridGap
  const column =
    Math.abs(a[0] - b[0]) < alignedEdgeError &&
    Math.abs(a[2] - b[2]) < alignedEdgeError &&
    width(a) > minColumnWidth &&
    verticalGap(a, b) * ratio <= gridGap
  return row || column
}

function grid(groups: Group[], ratio: number) {
  const boxed = (g: Group) => g.largestMark > boxShare * area(g.box)
  return cluster(
    groups,
    (a, b) => {
      if (!aligned(a.box, b.box, ratio)) return Infinity
      return compatible(a, b, ratio) || (boxed(a) && boxed(b)) ? 0 : Infinity
    },
    combine
  )
}

const ruleThickness = 0.003
const ruleLength = 0.03
const spanningShare = 0.8
// 表と判定するには、少なくとも上下の枠と行の仕切り、左右の枠が要る。
const minHorizontalRules = 3
const minVerticalRules = 2

function tables(groups: Group[], ratio: number) {
  const rules = groups
    .filter((g) => {
      const w = width(g.box)
      const h = height(g.box) * ratio
      return !g.pictures.length && Math.min(w, h) < ruleThickness && Math.max(w, h) > ruleLength
    })
    .map((g) => g.box)
  const remaining = new Set(rules)
  const found: Box[] = []
  // 外枠が重なるだけの線は別の表かもしれない。実際に接する罫線をたどる。
  for (const first of remaining) {
    remaining.delete(first)
    const connected = [first]
    let box = first
    for (const line of connected) {
      for (const other of remaining) {
        if (gap(line, other, ratio) >= seam) continue
        remaining.delete(other)
        connected.push(other)
        box = join(box, other)
      }
    }
    const wide = connected.filter(
      (line) => height(line) * ratio < ruleThickness && width(line) > spanningShare * width(box)
    )
    const tall = connected.filter(
      (line) => width(line) < ruleThickness && height(line) > spanningShare * height(box)
    )
    if (wide.length >= minHorizontalRules && tall.length >= minVerticalRules) found.push(box)
  }
  return found
}

// 塗りが罫線からわずかにはみ出している場合も同じ表に含める。
const tableCoverage = 0.98

function insideTable(box: Box, table: Box) {
  return (
    shared(box, table) >= tableCoverage * area(box) &&
    box[0] >= table[0] - ruleThickness &&
    box[1] >= table[1] - ruleThickness &&
    box[2] <= table[2] + ruleThickness &&
    box[3] <= table[3] + ruleThickness
  )
}

function groupTables(groups: Group[], ratio: number) {
  for (const table of tables(groups, ratio)) {
    groups = groups.filter((g) => g.pictures.length || !insideTable(g.box, table))
    groups.push(group(table, 'picture'))
  }
  return groups
}

const lineSizeRatio = 0.45
const wordGap = 1.3
const paragraphSizeRatio = 0.7
const lineGap = 0.7
const lineOverlap = 0.3

function similarSize(a: number, b: number, minimum: number) {
  return Math.min(a, b) > minimum * Math.max(a, b)
}

function textLines(texts: readonly PageText[]) {
  const lines: Line[] = []
  const ordered = [...texts].sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0])
  for (const part of ordered) {
    const { box, text, size, math } = part
    const line = lines.find(
      (l) =>
        centeredOnLine(box, l.box) &&
        similarSize(l.size, size, lineSizeRatio) &&
        horizontalGap(box, l.box) < wordGap * size
    )
    if (line) {
      line.box = join(line.box, box)
      line.size = Math.max(line.size, size)
      line.text += text
      if (math) line.symbols.push(part)
    } else lines.push({ box, size, text, symbols: math ? [part] : [] })
  }
  return lines
}

function continues(block: Block, line: Line) {
  const last = block.lines[block.lines.length - 1]
  const overlap = horizontalOverlap(block.box, line.box)
  return (
    similarSize(last.size, line.size, paragraphSizeRatio) &&
    line.box[1] - last.box[3] < lineGap * line.size &&
    overlap > lineOverlap * Math.min(width(block.box), width(line.box))
  )
}

const titleBottom = 0.17
const titleScale = 1.15
const maxLabelWidth = 0.45
const maxLabelLines = 2

function textBlocks(lines: Line[]) {
  const blocks: Block[] = []
  for (const line of lines) {
    const block = blocks.find((b) => continues(b, line))
    if (block) {
      block.box = join(block.box, line.box)
      block.lines.push(line)
    } else blocks.push({ box: line.box, lines: [line] })
  }
  const sizes = lines.map((l) => l.size).sort((a, b) => a - b)
  const usual = sizes[Math.floor(sizes.length / 2)]
  return blocks.filter((b) => b.box[1] >= titleBottom || b.lines[0].size <= titleScale * usual)
}

function isParagraph({ lines }: Block) {
  return (
    lines.length > maxLabelLines ||
    lines.some((l) => width(l.box) > maxLabelWidth) ||
    /^[•■・-]|^\[\d+\]|©/.test(lines[0].text.trim())
  )
}

const insideShare = 0.6
const minLabeledArea = 0.004
// 文字サイズを基準にして、図から約 1 文字分の距離までを説明の候補にする。
const labelGap = 1.1

function labelOwner(groups: Group[], block: Block, ratio: number) {
  const besideAllowed = !isParagraph(block)
  const maxGap = labelGap * block.lines[0].size * ratio
  let inside: Group | undefined
  let beside: Group | undefined
  let closest = Infinity
  for (const group of groups) {
    if (shared(group.box, block.box) > insideShare * area(block.box)) {
      if (!inside || area(group.box) < area(inside.box)) inside = group
    } else if (besideAllowed && area(group.box) > minLabeledArea) {
      const d = gap(group.box, block.box, ratio)
      if (d <= maxGap && d < closest) {
        beside = group
        closest = d
      }
    }
  }
  return inside ?? beside
}

function includeLabels(groups: Group[], lines: Line[], ratio: number) {
  const remaining = new Set(textBlocks(lines))
  while (remaining.size) {
    const before = remaining.size
    for (const block of remaining) {
      const owner = labelOwner(groups, block, ratio)
      if (!owner) continue
      owner.box = join(owner.box, block.box)
      owner.longestBlock = Math.max(owner.longestBlock, block.lines.length)
      remaining.delete(block)
    }
    if (before === remaining.size) break
    groups = touching(groups, ratio)
  }
  return groups
}

const positionError = 0.004
// 標本が少ないときも、1 ページだけでは共通の飾りと判断しない。
const minRepeatedPages = 2
const repeatedShare = 0.3
// 左右の隣の区画も調べるので、行の両端を 1 区画ずつ空ける。
const cellsPerRow = Math.ceil(1 / positionError) + 2

function sampleIndex(page: PageParts) {
  const cells = new Map<number, Box[]>()
  for (const box of [...page.images, ...page.paths]) {
    const key =
      Math.floor(box[1] / positionError) * cellsPerRow + Math.floor(box[0] / positionError)
    const cell = cells.get(key)
    if (cell) cell.push(box)
    else cells.set(key, [box])
  }
  return (box: Box) => {
    const x = Math.floor(box[0] / positionError)
    const y = Math.floor(box[1] / positionError)
    // 同じ位置の線が区画の境界をまたぐ場合も拾う。
    for (let row = y - 1; row <= y + 1; row++) {
      for (let col = x - 1; col <= x + 1; col++) {
        const cell = cells.get(row * cellsPerRow + col)
        if (cell?.some((other) => box.every((v, i) => Math.abs(v - other[i]) < positionError))) {
          return true
        }
      }
    }
    return false
  }
}

function repeatedOnPages(samples: readonly PageParts[]) {
  const pages = samples.map(sampleIndex)
  const required = Math.max(minRepeatedPages, repeatedShare * pages.length)
  return (box: Box) => {
    let matches = 0
    for (const contains of pages) {
      if (contains(box)) matches++
      if (matches >= required) return true
    }
    return false
  }
}

const maxHeadingMarks = 6
const maxHeadingHeight = 0.1

function heading(g: Group, ratio: number) {
  return (
    !g.pictures.length &&
    !g.formula &&
    g.marks <= maxHeadingMarks &&
    g.longestBlock > 0 &&
    g.longestBlock <= maxLabelLines &&
    height(g.box) * ratio < maxHeadingHeight
  )
}

// 小さい画像は図を構成する部品として、近くの画像や線とまとめる。
const pictureArea = 0.03
// どのページにもある飾りは、ロゴのように小さいか、見出しの帯のように細長いか、色の面のように端から端まである。
const bandThickness = 0.15
const edgeToEdge = 0.9
// 組の半分程度までなら、吹き出しなどを含まない絵だけでも選べるようにする。
const separatePictureShare = 0.52
const backgroundArea = 0.9
// 小さな部品や、結合後にページ全体を覆う枠を選択対象にしない。
const minArea = 0.006
const maxArea = 0.97

// 切れ端の短いほうの辺は、ほぼ全体が隣の切れ端に接している。すき間なく並べた別々の絵もあるので、まとめる根拠にはしない。
const edgeShare = 0.9

function cutFromOne(a: Box, b: Box, ratio: number) {
  const beside =
    Math.abs(horizontalGap(a, b)) < seam &&
    verticalOverlap(a, b) > edgeShare * Math.min(height(a), height(b))
  const stacked =
    Math.abs(verticalGap(a, b)) * ratio < seam &&
    horizontalOverlap(a, b) > edgeShare * Math.min(width(a), width(b))
  return beside || stacked
}

function selectableBoxes({ box, pictures }: Group, page: PageParts) {
  // 同じ行や列に並ぶ絵と、分割画像の切れ端は個別に選ばせない。影のように重ねて置いた絵は、並んだ絵ではない。
  const neighbors = (a: Box, b: Box) =>
    shared(a, b) <= containedShare * Math.min(area(a), area(b)) &&
    (aligned(a, b, page.ratio) || cutFromOne(a, b, page.ratio))
  const separate = pictures.filter(
    (picture) =>
      area(picture) < separatePictureShare * area(box) &&
      !page.images.some((other) => neighbors(picture, other))
  )
  return [box, ...separate]
}

export function pageObjects(
  page: PageParts,
  samples: readonly PageParts[] = []
): PageRegion['box'][] {
  const repeated = repeatedOnPages(samples)
  const drawn = page.images.map((box) => group(box, area(box) >= pictureArea ? 'picture' : 'path'))
  for (const box of page.paths) drawn.push(group(box, 'path'))
  const lines = textLines(page.texts)
  for (const box of formulas(page, lines)) drawn.push(group(box, 'formula'))
  const figureLike = (box: Box) =>
    area(box) >= pictureArea &&
    Math.min(width(box), height(box) * page.ratio) >= bandThickness &&
    Math.max(width(box), height(box)) <= edgeToEdge
  // 罫線を 1 本ずつ飾りとして除く前に、表にまとめる。
  const content = groupTables(drawn, page.ratio).filter(
    (g) => area(g.box) < backgroundArea && (figureLike(g.box) || !repeated(g.box))
  )
  const groups = touching(content, page.ratio)
  const alignedGroups = touching(grid(groups, page.ratio), page.ratio)
  return includeLabels(alignedGroups, lines, page.ratio)
    .filter((g) => !heading(g, page.ratio) && area(g.box) >= minArea && area(g.box) < maxArea)
    .flatMap((g) => selectableBoxes(g, page))
    .map(([left, top, right, bottom]) => ({
      left,
      top,
      width: right - left,
      height: bottom - top,
    }))
    .sort((a, b) => a.width * a.height - b.width * b.height)
}
