import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {
  appLog,
  chatRequestsLog,
  evidenceDir,
  promptsDir,
  repositoryDir,
  tracesLog,
} from './paths.mjs'

const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '')
const readRecords = (file) =>
  read(file)
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))

export const markRecords = () => ({
  requests: readRecords(chatRequestsLog).length,
  traces: readRecords(tracesLog).length,
  log: read(appLog).length,
})

export function recordsSince(mark) {
  return {
    request: readRecords(chatRequestsLog).slice(mark.requests).at(-1),
    trace: readRecords(tracesLog)
      .slice(mark.traces)
      .findLast((record) => record.kind !== 'passage_question'),
    log: read(appLog).slice(mark.log),
  }
}

export function createEvidence(name) {
  // 「2026-12-29 21:53:01」の形を、名前の順に並ぶフォルダ名にする
  const stamp = new Date().toLocaleString('sv-SE').replaceAll(/[-:]/g, '').replace(' ', '-')
  const base = path.join(evidenceDir, `${stamp}-${path.basename(name)}`)
  let dir = base
  for (let count = 2; fs.existsSync(dir); count++) dir = `${base}-${count}`
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

const json = (value) => `${JSON.stringify(value, null, 2)}\n`

export function saveRecords(dir, { request, trace, log }) {
  if (request) fs.writeFileSync(path.join(dir, 'request.json'), json(request))
  if (trace) {
    fs.writeFileSync(path.join(dir, 'trace.json'), json(trace))
    const prompt = path.join(promptsDir, `${trace.versions.system_prompt_sha256}.txt`)
    fs.copyFileSync(prompt, path.join(dir, 'system-prompt.txt'))
  }
  fs.writeFileSync(path.join(dir, 'log.txt'), log)
}

const git = (...args) =>
  execFileSync('git', args, { cwd: repositoryDir, encoding: 'utf8' }).trimEnd()

export function saveSummary(dir, lines) {
  const changed = git('status', '--porcelain')
  const text = [
    `- コミット: ${git('rev-parse', '--short', 'HEAD')}`,
    `- 未コミットの変更: ${changed ? `\n${changed.replaceAll(/^/gm, '  - ')}` : 'なし'}`,
    ...lines,
  ]
  fs.writeFileSync(path.join(dir, 'summary.md'), `${text.join('\n')}\n`)
}
