import path from 'node:path'

export const repositoryDir = path.resolve(import.meta.dirname, '../../../..')
export const demoApiDir = path.join(repositoryDir, 'apps/demo-api')

const ignoredByGit = path.join(demoApiDir, 'data/verify')
export const runDir = path.join(ignoredByGit, 'run')
export const evidenceDir = path.join(ignoredByGit, 'evidence')

export const appLog = path.join(runDir, 'app.log')
export const chatRequestsLog = path.join(runDir, 'chat-requests.jsonl')
export const tracesLog = path.join(runDir, 'traces.jsonl')
export const promptsDir = path.join(path.dirname(tracesLog), 'prompts')
export const chatDb = path.join(runDir, 'chat.sqlite')
export const screenshotsDir = path.join(runDir, 'screenshots')
export const sessionFile = path.join(runDir, 'session.json')
