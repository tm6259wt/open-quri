async function pageBounds(page, number, x, y) {
  const sheet = page.locator(`main [data-page-number="${number}"]`).first()
  // 拡大時はページの中央に移っても目的の範囲が画面の外に残る。
  await sheet.evaluate(
    (element, { x, y }) => {
      const view = element.closest('.overflow-auto')
      const bounds = element.getBoundingClientRect()
      const rect = view.getBoundingClientRect()
      view.scrollLeft += bounds.left + bounds.width * x - rect.left - rect.width / 2
      view.scrollTop += bounds.top + bounds.height * y - rect.top - rect.height / 2
    },
    { x, y }
  )
  const canvas = sheet.locator('canvas').first()
  await canvas.waitFor({ state: 'visible' })
  return canvas.boundingBox()
}

export async function press(page, coordinates, number) {
  const parts = coordinates.split(',')
  const [x, y] = parts.map(Number)
  if (
    !/^[1-9]\d*$/.test(number) ||
    parts.length !== 2 ||
    parts.some((part) => !part.trim() || !(Number(part) >= 0 && Number(part) <= 1))
  ) {
    throw new Error('左上からの位置をページに対する割合で、ページ番号を 1 から指定してください')
  }
  const bounds = await pageBounds(page, number, x, y)
  await page.mouse.click(bounds.x + bounds.width * x, bounds.y + bounds.height * y)
  await page.locator(`main [data-page-number="${number}"] .quri-region-frame`).waitFor()
  return `p.${number} 選んだ所`
}

export async function circle(page, coordinates, number) {
  const parts = coordinates.split(',')
  const [left, top, width, height] = parts.map(Number)
  if (
    !/^[1-9]\d*$/.test(number) ||
    parts.length !== 4 ||
    parts.some((part) => !part.trim() || !Number.isFinite(Number(part))) ||
    left < 0 ||
    top < 0 ||
    width <= 0 ||
    height <= 0 ||
    left + width > 1 ||
    top + height > 1 ||
    Math.max(width, height) < 0.015
  ) {
    throw new Error(
      '左上からの位置と幅・高さをページに対する割合で、ページ番号を 1 から指定してください'
    )
  }

  const pen = page.getByRole('button', { name: '囲んで聞く', exact: true })
  if ((await pen.getAttribute('aria-pressed')) !== 'true') await pen.click()
  const bounds = await pageBounds(page, number, left + width / 2, top + height / 2)
  const move = (angle) =>
    page.mouse.move(
      bounds.x + bounds.width * (left + (width * (1 + Math.cos(angle))) / 2),
      bounds.y + bounds.height * (top + (height * (1 + Math.sin(angle))) / 2)
    )
  await move(0)
  await page.mouse.down()
  try {
    for (let step = 1; step <= 40; step++) await move((step * 2 * Math.PI) / 40)
  } finally {
    await page.mouse.up()
  }
  await page.getByRole('button', { name: '選んだ所を外す' }).waitFor()
  return `p.${number} 選んだ所`
}
