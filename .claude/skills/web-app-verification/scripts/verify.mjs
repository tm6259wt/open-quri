#!/usr/bin/env node
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { text } from 'node:stream/consumers'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  appLog,
  evidenceDir,
  repositoryDir,
  runDir,
  screenshotsDir,
  sessionFile,
} from './paths.mjs'
import { stopGroup } from './processes.mjs'

const PORTS = [5173, 8001]

const ARGUMENT_COUNTS = new Map([
  ['status', [0, 0]],
  ['stop', [0, 0]],
  ['open', [1, 1]],
  ['open-material', [0, 1]],
  ['select-text', [1, 2]],
  ['circle', [2, 2]],
  ['ask', [1, 2]],
  ['keep', [1, 1]],
  ['snapshot', [0, 1]],
  ['screenshot', [0, 1]],
  ['click', [1, 1]],
  ['fill', [2, 2]],
  ['press', [1, 2]],
  ['wait', [1, 1]],
  ['eval', [1, 1]],
])

const USAGE = `使い方: verify.mjs <コマンド>
  start [--fresh]              demo-api・learning-app・ブラウザを起動する（--fresh: 前の会話と記録を消す。証拠は消さない）
  status                       使える状態かを確かめる（使えなければ 0 以外で終わる）
  open-material [教材の名前]    ホームから順に押して、教材のページを開く（省くと 1 つ目の教材）
  select-text <文字列> [ページ]   PDF の文字をマウスでなぞる
  press '<x>,<y>' <page>       PDF の図を押す（左上からの位置をページに対する割合で指定）
  circle '<left,top,width,height>' <page>  PDF を囲む（左上からの位置と大きさをページに対する割合で指定）
  ask <質問> [証拠の名前]        いまの画面のチャットで質問し、返事が終わるまで待って、証拠を残す
  keep <証拠の名前>             いまの画面を証拠に残す
  open <パス>                   画面を開く（例: /）
  snapshot [selector]          画面の要素を文字で出す
  screenshot [名前]             画面を画像に保存し、パスを出す（start --fresh で消える）
  click <selector> / fill <selector> <文字> / press <キー> / wait <selector> / eval <式>
  stop                         終了する（会話・記録・証拠は残る）`

function fail(message) {
  console.error(message)
  process.exit(1)
}

const readSession = () =>
  fs.existsSync(sessionFile) ? JSON.parse(fs.readFileSync(sessionFile, 'utf8')) : null

const isListening = (address) =>
  new Promise((resolve) => {
    const connection = net.connect(address)
    connection.on('connect', () => {
      connection.destroy()
      resolve(true)
    })
    connection.on('error', () => resolve(false))
  })

const isPortTaken = async (port) =>
  (await isListening({ port, host: '127.0.0.1' })) || (await isListening({ port, host: '::1' }))

function send(socketPath, command, args) {
  return new Promise((resolve, reject) => {
    const request = http.request({ socketPath, method: 'POST' }, (response) => {
      text(response).then((body) => resolve({ ok: response.statusCode === 200, body }), reject)
    })
    request.on('error', reject)
    request.end(JSON.stringify({ command, args }))
  })
}

async function clearSession(session) {
  await stopGroup(session.daemon)
  await stopGroup(session.servers)
  if (session.socket) fs.rmSync(path.dirname(session.socket), { recursive: true, force: true })
  fs.rmSync(sessionFile)
}

async function start(flags) {
  if (flags.some((flag) => flag !== '--fresh')) fail(USAGE)
  const previous = readSession()
  if (previous?.socket && (await isListening(previous.socket))) {
    fail('すでに起動しています。先に verify.mjs stop を実行してください')
  }
  if (previous) await clearSession(previous)
  for (const port of PORTS) {
    if (await isPortTaken(port)) {
      fail(
        `${port} 番のポートを、別のプロセスが使っています。その pnpm dev を止めてから起動してください`
      )
    }
  }
  if (flags.includes('--fresh')) fs.rmSync(runDir, { recursive: true, force: true })
  fs.mkdirSync(screenshotsDir, { recursive: true })

  const output = fs.openSync(appLog, 'a')
  const logOffset = fs.statSync(appLog).size
  const daemon = spawn(process.execPath, [path.join(import.meta.dirname, 'daemon.mjs')], {
    detached: true,
    stdio: ['ignore', output, output],
  })
  while (!readSession()?.socket) {
    if (daemon.exitCode !== null) {
      fs.rmSync(sessionFile, { force: true })
      fail(`起動できませんでした\n${fs.readFileSync(appLog).subarray(logOffset).toString()}`)
    }
    await sleep(100)
  }
  daemon.unref()
  console.log(
    '起動しました: http://localhost:5173（learning-app）、http://localhost:8001（demo-api）'
  )
}

function changedWithoutReload(startedAt) {
  const reloadedByDemoApi = path.join('packages', 'chat-core', 'src')
  return fs
    .globSync(
      ['apps/demo-api/.env', 'uv.lock', 'pnpm-lock.yaml', 'packages/*/{src,py_models}/**/*.py'],
      { cwd: repositoryDir }
    )
    .filter((file) => !file.startsWith(reloadedByDemoApi))
    .filter((file) => fs.statSync(path.join(repositoryDir, file)).mtimeMs > startedAt)
}

function checkCode({ startedAt }) {
  const stale = changedWithoutReload(startedAt)
  const ok = stale.length === 0
  const detail = ok
    ? 'いまのコードで動いています'
    : `起動した後の変更が入っていません。stop して start し直してください: ${stale.join('、')}`
  return { name: 'コード', ok, detail }
}

async function status(session) {
  const { ok, body } = await send(session.socket, 'state', [])
  if (!ok) fail(body)
  const checks = [...JSON.parse(body), checkCode(session)]
  for (const { name, ok: passed, detail } of checks) {
    console.log(`${passed ? 'OK' : 'NG'}  ${name}: ${detail}`)
  }
  if (checks.some((check) => !check.ok)) fail('使えません')
  console.log('使えます')
}

async function stop(session) {
  await clearSession(session)
  console.log(`終了しました。証拠は ${evidenceDir} に残っています`)
}

async function main() {
  const [command, ...args] = process.argv.slice(2)
  if (command === 'start') return start(args)
  if (!ARGUMENT_COUNTS.has(command)) fail(USAGE)
  const [min, max] = ARGUMENT_COUNTS.get(command)
  if (args.length < min || args.length > max) fail(USAGE)
  const session = readSession()
  if (!session) fail('起動していません。先に verify.mjs start を実行してください')
  if (command === 'stop') return stop(session)
  if (!session.socket || !(await isListening(session.socket))) {
    fail('前の起動が途中で落ちています。verify.mjs stop で片付けてから、起動し直してください')
  }
  if (command === 'status') return status(session)
  const { ok, body } = await send(session.socket, command, args)
  if (!ok) fail(body)
  if (body) console.log(body)
}

await main().catch((error) => fail(error.message))
