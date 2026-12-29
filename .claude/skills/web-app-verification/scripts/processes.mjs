// 起動したプロセスだけを止める。番号が別のプロセスに使い回されていても取り違えないよう、始まった時刻も控える
import { spawnSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

const GRACE_MS = 5_000

function startTimeOf(pid) {
  return spawnSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], {
    encoding: 'utf8',
  }).stdout.trim()
}

export const identify = (pid) => ({ pid, started: startTimeOf(pid) })

function signalGroup({ pid, started }, signal) {
  // 先頭のプロセスだけが先に終わっても、組の番号は残りが終わるまで使い回されない
  const now = startTimeOf(pid)
  if (now && now !== started) return false
  try {
    process.kill(-pid, signal)
    return true
  } catch {
    return false
  }
}

export async function stopGroup(detachedLeader) {
  signalGroup(detachedLeader, 'SIGTERM')
  const deadline = Date.now() + GRACE_MS
  while (signalGroup(detachedLeader, 0) && Date.now() < deadline) await sleep(100)
  signalGroup(detachedLeader, 'SIGKILL')
}
