import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { text } from 'node:stream/consumers'
import { setTimeout as sleep } from 'node:timers/promises'
import { createEvidence, markRecords, recordsSince, saveRecords, saveSummary } from './evidence.mjs'
import {
  appLog,
  chatDb,
  chatRequestsLog,
  demoApiDir,
  repositoryDir,
  screenshotsDir,
  sessionFile,
  tracesLog,
} from './paths.mjs'
import { identify, stopGroup } from './processes.mjs'
import { circle, press } from './circle.mjs'

const requireFromLearningApp = createRequire(
  path.join(repositoryDir, 'apps/learning-app/package.json')
)
const { chromium } = requireFromLearningApp('playwright')

const WEB = 'http://localhost:5173'
const API = 'http://localhost:8001'
const MOCK_FALLBACK = 'MSW モックモードで起動します'

// 初回は、uv が Python の環境を用意し、Vite が依存をまとめるのを待つ
const START_TIMEOUT_MS = 180_000
const ACTION_TIMEOUT_MS = 10_000
const PDF_TIMEOUT_MS = 30_000
// 初めて出る文字のフォントが届くのを待つ
const SCREENSHOT_TIMEOUT_MS = 30_000
const LOCAL_MODEL_ANSWER_TIMEOUT_MS = 180_000

const log = (line) => fs.appendFileSync(appLog, `${line}\n`)

const responds = (url, options) =>
  fetch(url, options).then(
    (response) => response.ok,
    () => false
  )

// Vite は localhost の IPv4 と IPv6 の片方だけで待つ。Node の fetch は localhost のもう片方を試さない
const webResponds = async () =>
  (await responds(WEB.replace('localhost', '127.0.0.1'))) ||
  (await responds(WEB.replace('localhost', '[::1]')))

async function api(pathname) {
  const response = await fetch(`${API}${pathname}`)
  if (!response.ok) throw new Error(`demo-api が ${pathname} に ${response.status} を返しました`)
  return response.json()
}

function startServers() {
  const output = fs.openSync(appLog, 'a')
  return spawn('pnpm', ['dev'], {
    cwd: repositoryDir,
    detached: true,
    env: {
      ...process.env,
      DEMO_API_PORT: new URL(API).port,
      CHAT_DB_PATH: chatDb,
      QURI_TRACE: '1',
      QURI_TRACE_FILE: tracesLog,
    },
    stdio: ['ignore', output, output],
  })
}

async function waitForServers(servers, logOffset) {
  const deadline = Date.now() + START_TIMEOUT_MS
  while (!(await responds(`${API}/health`)) || !(await webResponds())) {
    if (fs.readFileSync(appLog, 'utf8').slice(logOffset).includes(MOCK_FALLBACK)) {
      throw new Error('demo-api の前提がそろっていないため、モックで起動しました')
    }
    if (servers.exitCode !== null) throw new Error('pnpm dev が終了しました')
    if (Date.now() > deadline) throw new Error('pnpm dev が時間内に応答しませんでした')
    await sleep(200)
  }
}

const isChatRequest = (request) => request.method() === 'POST' && request.url() === `${API}/v1/chat`

async function openBrowser() {
  const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH
  const browser = await chromium.launch(executablePath ? { executablePath } : {})
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'ja-JP',
  })
  context.setDefaultTimeout(ACTION_TIMEOUT_MS)
  context.on('request', (request) => {
    if (!isChatRequest(request)) return
    fs.appendFileSync(chatRequestsLog, `${JSON.stringify(request.postDataJSON())}\n`)
  })
  const page = await context.newPage()
  page.on('console', (message) => log(`[console:${message.type()}] ${message.text()}`))
  page.on('pageerror', (error) => log(`[pageerror] ${error.stack ?? error.message}`))
  return { browser, context, page }
}

async function openHome(page, timeout) {
  const [course] = await api('/v1/users/me/courses')
  if (!course) throw new Error('索引にコースが載っていません')
  await page.goto(WEB)
  await page.getByRole('main').getByRole('button', { name: course.title }).waitFor({ timeout })
}

async function listMaterials() {
  const courses = await api('/v1/users/me/courses')
  const materials = await Promise.all(
    courses.map(async (course) =>
      (await api(`/v1/courses/${course.slug}/materials`))
        .filter((material) => material.visible)
        .map((material) => ({ course, material }))
    )
  )
  return materials.flat()
}

async function describeMaterials() {
  const materials = await listMaterials()
  const missing = []
  for (const { material } of materials) {
    const { content_url: url } = await api(`/v1/materials/${material.id}`)
    if (!(await responds(url, { method: 'HEAD' }))) missing.push(material.title)
  }
  if (missing.length > 0) throw new Error(`ファイルを配れない教材があります: ${missing.join('、')}`)
  return `教材 ${materials.length} 件（${materials.map(({ material }) => material.title).join('、')}）`
}

async function checkScreen(context) {
  const tab = await context.newPage()
  try {
    await openHome(tab)
    return 'demo-api のコースが画面に出ています'
  } finally {
    await tab.close()
  }
}

// verify.mjs ではなくここで動かすと、起動したときと同じ環境変数で確かめられる
async function checkAi() {
  const script = path.join(import.meta.dirname, 'check_ai.py')
  const child = spawn('uv', ['run', '--quiet', 'python', script], {
    cwd: demoApiDir,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const closed = new Promise((resolve) => child.on('close', resolve))
  const [output, errors] = await Promise.all([text(child.stdout), text(child.stderr)])
  if ((await closed) !== 0) throw new Error(`${output}${errors}`.trim())
  return output.trim()
}

async function check(name, run) {
  try {
    return { name, ok: true, detail: await run() }
  } catch (error) {
    return { name, ok: false, detail: error.message }
  }
}

async function openMaterial(page, name) {
  const materials = await listMaterials()
  const target = name ? materials.find(({ material }) => material.title === name) : materials[0]
  if (!target) {
    throw new Error(
      `その名前の教材はありません: ${name}\n${materials.map(({ material }) => `  ${material.title}`).join('\n')}`
    )
  }
  const main = page.getByRole('main')
  await openHome(page)
  await main.getByRole('button', { name: target.course.title }).click()
  const materialCards = main.locator('[data-card-body]')
  const title = page.getByText(target.material.title, { exact: true })
  await materialCards.filter({ has: title }).click()
  await page.waitForURL(`**/materials/${target.material.id}`)
  await page.getByRole('textbox', { name: /質問/ }).waitFor()
  return `教材のページを開きました: ${target.material.title}\n${await describeShownMaterial(page)}`
}

async function describeShownMaterial(page) {
  const main = page.getByRole('main')
  const pdf = main.locator('.react-pdf__Page__canvas')
  const notebook = main.locator('.ipynb-renderer-root')
  const failure = main.getByText(/利用できないコンテンツです|読み込みに失敗しました/)
  await pdf.or(notebook).or(failure).first().waitFor({ timeout: PDF_TIMEOUT_MS })
  if (await failure.isVisible()) {
    throw new Error(
      `教材のページは開きましたが、左側に教材が出ていません: 「${await failure.innerText()}」\n右側のチャットは使えます`
    )
  }
  if (await notebook.isVisible()) return '左側: ノートブック'
  return `左側: PDF（${await main.locator('.react-pdf__Page').count()} ページ）`
}

const takeScreenshot = (page) => page.screenshot({ timeout: SCREENSHOT_TIMEOUT_MS })

async function saveScreen(page, dir) {
  fs.writeFileSync(path.join(dir, 'screen.png'), await takeScreenshot(page))
  fs.writeFileSync(path.join(dir, 'screen.txt'), await page.locator('body').ariaSnapshot())
}

async function selectText(page, text, number) {
  if (!text.trim() || (number && !/^[1-9]\d*$/.test(number)))
    throw new Error('文字列とページ番号を確かめてください')
  const layers = page.locator(
    number ? 'main [data-page-number="' + number + '"] .textLayer' : 'main .textLayer'
  )
  await layers.locator('span').first().waitFor({ state: 'attached', timeout: PDF_TIMEOUT_MS })
  const points = await layers.evaluateAll((layers, text) => {
    const normalize = (s) => s.normalize('NFKC').replace(/\s/g, '')
    const target = normalize(text)
    for (const layer of layers) {
      const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
      const positions = []
      let source = ''
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (let i = 0; i < node.length; i++) {
          const char = normalize(node.data[i])
          source += char
          for (let j = 0; j < char.length; j++) positions.push({ node, i })
        }
      }
      const start = source.indexOf(target)
      if (start < 0) continue
      layer.scrollIntoView({ block: 'center' })
      function point({ node, i }, fraction) {
        const range = document.createRange()
        range.setStart(node, i)
        range.setEnd(node, i + 1)
        const rect = range.getBoundingClientRect()
        return {
          x: rect.left + rect.width * fraction,
          y: rect.top + rect.height / 2,
        }
      }
      return [point(positions[start], 0.15), point(positions[start + target.length - 1], 0.85)]
    }
  }, text)
  if (!points) throw new Error('PDF に指定した文が見つかりません')
  const [start, end] = points
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  try {
    await page.mouse.move(end.x, end.y, { steps: 12 })
  } finally {
    await page.mouse.up()
  }
  const selected = await page.evaluate(() => window.getSelection().toString())
  const normalize = (s) => s.normalize('NFKC').replace(/\s/g, '')
  if (normalize(selected) !== normalize(text)) throw new Error('指定した文を正しく選択できませんでした')
  return selected
}

async function ask(page, question, name) {
  const mark = markRecords()
  const askedOn = page.url()
  await page.locator('[data-slot=prompt-input-textarea]').fill(question)
  const before = await takeScreenshot(page)
  const finishedAnswers = page.locator('[data-slot=chat-message-actions]')
  const errorUnderMessages = page.locator('[data-slot=chat-screen-messages] + :not([data-slot])')
  const answered = await finishedAnswers.count()
  const askedAt = Date.now()
  const sent = page.waitForRequest(isChatRequest).catch(() => {
    throw new Error('画面が質問を送りませんでした。質問が空か、前の返事がまだ終わっていません')
  })
  await Promise.all([sent, page.getByRole('button', { name: '送信', exact: true }).click()])
  const dir = createEvidence(name)
  fs.writeFileSync(path.join(dir, 'before.png'), before)
  const ended = await finishedAnswers
    .nth(answered)
    .or(errorUnderMessages)
    .first()
    .waitFor({ timeout: LOCAL_MODEL_ANSWER_TIMEOUT_MS })
    .then(
      () => true,
      () => false
    )
  const seconds = Math.round((Date.now() - askedAt) / 1000)
  let reason = ended ? null : '時間内に返事が終わりませんでした'
  if (await errorUnderMessages.isVisible()) reason = await errorUnderMessages.innerText()
  const reply = page.locator('[data-slot=chat-message][data-role=assistant]').last()
  if (!reason) await reply.evaluate((element) => element.scrollIntoView({ block: 'start' }))
  await saveScreen(page, dir)

  const records = recordsSince(mark)
  saveRecords(dir, records)
  const { trace } = records
  if (trace) {
    const thread = await api(`/v1/threads/${trace.thread_id}`)
    fs.writeFileSync(path.join(dir, 'thread.json'), `${JSON.stringify(thread, null, 2)}\n`)
  }
  const answer = reason ?? (await reply.innerText())
  saveSummary(dir, [
    `- 質問した画面: ${askedOn}`,
    `- 質問: ${question || '（選んだ文のまま送信）'}`,
    `- ${reason ? '返事を作れなかった理由' : '画面に出た返事'}（${seconds} 秒）: ${answer}`,
    ...(trace ? [`- AI が探した言葉: ${describeSearches(trace)}`] : []),
  ])
  if (reason) {
    throw new Error(`返事が出ませんでした: ${reason}\n${errorLines(records.log)}\n証拠: ${dir}`)
  }
  if (!trace) throw new Error(`返事は出ましたが、AI に渡った内容の記録がありません\n証拠: ${dir}`)
  return `返事が出ました（${seconds} 秒）\n${answer}\n\n質問した画面: ${askedOn}\nAI が探した言葉: ${describeSearches(trace)}\n証拠: ${dir}`
}

const errorLines = (text) =>
  text
    .split('\n')
    .filter((line) => /^\S*(Error|Exception): |エラー/.test(line))
    .join('\n')

const describeSearches = ({ tool_calls: calls }) =>
  calls.map(({ args, results }) => `「${args.query}」→ ${results.length} 件`).join('、') || 'なし'

const commands = {
  state: async ({ context }) =>
    JSON.stringify(
      await Promise.all([
        check('demo-api', describeMaterials),
        check('learning-app', () => checkScreen(context)),
        check('AI', checkAi),
      ])
    ),
  open: async ({ page }, [target]) => {
    await page.goto(new URL(target, WEB).href)
    return page.url()
  },
  'open-material': ({ page }, [name]) => openMaterial(page, name),
  'select-text': ({ page }, [text, number]) => selectText(page, text, number),
  circle: ({ page }, [coordinates, number]) => circle(page, coordinates, number),
  ask: ({ page }, [question, name = 'ask']) => ask(page, question, name),
  keep: async ({ page }, [name]) => {
    const dir = createEvidence(name)
    await saveScreen(page, dir)
    saveSummary(dir, [`- 画面: ${page.url()}`])
    return `証拠: ${dir}`
  },
  snapshot: async ({ page }, [selector = 'body']) =>
    `${page.url()}\n${await page.locator(selector).ariaSnapshot()}`,
  screenshot: async ({ page }, [name = 'screen']) => {
    const file = path.join(screenshotsDir, `${path.basename(name, '.png')}.png`)
    fs.writeFileSync(file, await takeScreenshot(page))
    return file
  },
  click: async ({ page }, [selector]) => {
    await page.locator(selector).click()
    return ''
  },
  fill: async ({ page }, [selector, value]) => {
    await page.locator(selector).fill(value)
    return ''
  },
  press: async ({ page }, [key, number]) => {
    if (number !== undefined) return press(page, key, number)
    await page.keyboard.press(key)
    return ''
  },
  wait: async ({ page }, [selector]) => {
    await page.locator(selector).first().waitFor()
    return ''
  },
  eval: async ({ page }, [expression]) =>
    JSON.stringify(await page.evaluate(expression), null, 2) ?? '',
}

function writeSessionAtomically(session) {
  fs.writeFileSync(`${sessionFile}.tmp`, JSON.stringify(session))
  fs.renameSync(`${sessionFile}.tmp`, sessionFile)
}

async function main() {
  const startedAt = Date.now()
  const logOffset = fs.readFileSync(appLog, 'utf8').length
  const servers = startServers()
  const stoppable = { daemon: identify(process.pid), servers: identify(servers.pid), startedAt }
  writeSessionAtomically(stoppable)

  let browser
  const stop = async (code) => {
    await browser?.close()
    await stopGroup(stoppable.servers)
    process.exit(code)
  }
  process.on('SIGTERM', () => void stop(0))

  let running
  try {
    await waitForServers(servers, logOffset)
    running = await openBrowser()
    browser = running.browser
    await openHome(running.page, START_TIMEOUT_MS)
  } catch (error) {
    log(`[verify] 起動できませんでした: ${error.message}`)
    await stop(1)
  }

  let previousCommand = Promise.resolve()
  const server = http.createServer((request, response) => {
    void text(request).then((body) => {
      const { command, args } = JSON.parse(body)
      previousCommand = previousCommand.then(async () => {
        log(`[verify] ${new Date().toISOString()} ${[command, ...args].join(' ')}`)
        try {
          response.end(await commands[command](running, args))
        } catch (error) {
          response.writeHead(500).end(error.message)
        }
      })
    })
  })
  // TCP のポートは開かない（ほかのプロセスやブラウザのページから操作させない）
  const socket = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'quri-web-verify-')),
    'daemon.sock'
  )
  server.listen(socket, () => writeSessionAtomically({ ...stoppable, socket }))
}

await main()
