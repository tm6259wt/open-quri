import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(new URL('../../../../apps/learning-app/package.json', import.meta.url))
const { chromium } = require('playwright')
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  await page.goto(new URL('lru.html', import.meta.url).href)
  await page.pdf({
    path: fileURLToPath(new URL('lru.pdf', import.meta.url)),
    preferCSSPageSize: true,
    printBackground: true,
    tagged: false,
  })
} finally {
  await browser.close()
}
