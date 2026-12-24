// デスクトップアプリを、画面のない環境でも起動して操作するためのコマンド。使い方は .claude/skills/desktop-app-verification にある
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { builtSnapshot, changedFiles, type Snapshot, startedSnapshot } from "./freshness.ts";
import {
  appLog,
  builtSnapshotFile,
  daemonLog,
  dataDir,
  desktopDir,
  displayAuthFile,
  modelRequestsLog,
  repositoryDir,
  screenshotsDir,
  sessionFile,
  startedSnapshotFile,
  stateDir,
  temporaryDirFile,
} from "./paths.ts";

const START_TIMEOUT_MS = 120_000;
const LEFTOVER_TIMEOUT_MS = 5_000;
const daemonScript = path.join(import.meta.dirname, "daemon.ts");

// 起動中のアプリに対するコマンドと、要る引数の数の範囲
const COMMANDS = new Map<string, [min: number, max: number]>([
  ["stop", [0, 0]],
  ["status", [0, 0]],
  ["sign-in", [0, 0]],
  ["snapshot", [0, 0]],
  ["screenshot", [0, 1]],
  ["click", [1, 1]],
  ["fill", [2, 2]],
  ["press", [1, 1]],
  ["wait", [1, 1]],
  ["eval", [1, 1]],
  ["eval-main", [1, 1]],
  ["approve", [1, 1]],
  ["deny", [1, 1]],
  ["reply", [1, 1]],
]);

const USAGE = `使い方: pnpm verify <コマンド>
  start [--fresh] [--no-build]   ビルドして起動する（--fresh: 前のデータとログを消す）
  status                         起動中か、いまのコードか、サインイン済みかを確かめる（違えば 0 以外で終わる）
  sign-in                        準備画面の 2 つのログインを済ませ、Quri を開く
  snapshot                       画面の要素を文字で出す
  screenshot [名前]              画面を画像に保存し、パスを出す
  click <selector> / fill <selector> <文字> / press <キー> / wait <selector>
  eval <式> / eval-main <式>     画面 / メインプロセス（electron を使える）で式を動かす
  approve quri|chatgpt           開いたログインの画面で許可する
  deny chatgpt                   開いたサインインの画面で拒む
  reply <JSON> | reply @<ファイル>  AI の次の回答を決める
  stop                           終了する（データは残る）`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

interface Session {
  socket: string;
  startedAt: number;
}

function readSession(): Session | null {
  if (!fs.existsSync(sessionFile)) return null;
  return JSON.parse(fs.readFileSync(sessionFile, "utf8")) as Session;
}

function isListening(socket: string): Promise<boolean> {
  return new Promise((resolve) => {
    const connection = net.connect(socket);
    connection.on("connect", () => {
      connection.destroy();
      resolve(true);
    });
    connection.on("error", () => resolve(false));
  });
}

function send(socketPath: string, command: string, args: string[]): Promise<{ ok: boolean; body: string }> {
  return new Promise((resolve, reject) => {
    const request = http.request({ socketPath, method: "POST" }, (response) => {
      text(response).then((body) => resolve({ ok: response.statusCode === 200, body }), reject);
    });
    request.on("error", reject);
    request.end(JSON.stringify({ command, args }));
  });
}

async function run(script: string): Promise<void> {
  // package.json のスクリプトを、PATH の pnpm を探さずに、いま動いている Node.js で実行する
  const child = spawn(process.execPath, ["--run", script], { cwd: desktopDir, stdio: ["ignore", "pipe", "pipe"] });
  const output = Promise.all([text(child.stdout), text(child.stderr)]);
  const status = await new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  if (status !== 0) throw new Error(`${script} に失敗しました\n${(await output).join("\n")}`);
}

// 片方が失敗しても、もう片方を書きかけで止めないよう、両方が終わるのを待つ
async function build(): Promise<void> {
  fs.rmSync(builtSnapshotFile, { force: true });
  // ビルドの途中の変更は入ったか分からないので、始める前の様子を控える
  const snapshot = builtSnapshot(repositoryDir);
  const results = await Promise.allSettled([run("build"), run("build:web")]);
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
  fs.writeFileSync(builtSnapshotFile, JSON.stringify(snapshot));
}

// このチェックアウトのデーモン・アプリ・バックエンド・仮の画面のうち、まだ動いているもの
function leftovers(): number[] {
  const { stdout } = spawnSync("/bin/ps", ["-A", "-ww", "-o", "pid=,command="], { encoding: "utf8" });
  return stdout.split("\n").flatMap((line) => {
    const entry = line.trim();
    const command = entry.slice(entry.indexOf(" ") + 1).trimStart();
    const ours =
      command.startsWith(`${process.execPath} ${daemonScript}`) ||
      command.includes(` --user-data-dir=${path.join(dataDir, "electron")}`) ||
      command.includes(` -auth ${displayAuthFile}`) ||
      command.includes(` --project ${path.join(desktopDir, "backend")} quri-desktop-backend serve`);
    return ours ? [Number.parseInt(entry, 10)] : [];
  });
}

function kill(pids: number[], signal: NodeJS.Signals): void {
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch {
      // 調べてから止めるまでの間に終わっていた
    }
  }
}

// デーモンだけが落ちると、アプリがデータの場所をつかんだまま残り、次の起動が失敗する
async function clearLeftovers(): Promise<void> {
  kill(leftovers(), "SIGTERM");
  const deadline = Date.now() + LEFTOVER_TIMEOUT_MS;
  while (leftovers().length > 0 && Date.now() < deadline) await sleep(100);
  kill(leftovers(), "SIGKILL");
  if (fs.existsSync(temporaryDirFile)) {
    fs.rmSync(fs.readFileSync(temporaryDirFile, "utf8"), { recursive: true, force: true });
    fs.rmSync(temporaryDirFile);
  }
  fs.rmSync(sessionFile, { force: true });
}

function prepareFiles(fresh: boolean): void {
  // ログは、再起動の前と後を続けて追えるよう、--fresh のときだけ消す
  if (fresh) {
    for (const target of [dataDir, appLog, modelRequestsLog]) fs.rmSync(target, { recursive: true, force: true });
  }
  fs.mkdirSync(screenshotsDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  for (const file of [appLog, modelRequestsLog]) fs.appendFileSync(file, "");
  fs.writeFileSync(startedSnapshotFile, JSON.stringify(startedSnapshot(repositoryDir)));
  fs.writeFileSync(displayAuthFile, "");
}

function spawnDaemon(): ChildProcess {
  // デーモンとアプリが作る一時ファイルをここに集め、終わるときにまとめて消す
  const temporaryDir = fs.mkdtempSync(path.join(os.tmpdir(), "quri-verify-"));
  fs.writeFileSync(temporaryDirFile, temporaryDir);
  const daemon = [process.execPath, daemonScript];
  // 画面のない Linux では、仮の画面の中で動かす
  const headless = process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
  const [command, ...args] = headless
    ? ["xvfb-run", "--auto-servernum", `--auth-file=${displayAuthFile}`, "--server-args=-screen 0 1600x1000x24", ...daemon]
    : daemon;
  const out = fs.openSync(daemonLog, "w");
  return spawn(command, args, {
    cwd: desktopDir,
    detached: true,
    env: { ...process.env, TMPDIR: temporaryDir },
    stdio: ["ignore", out, out],
  });
}

async function waitUntilStarted(daemon: ChildProcess): Promise<void> {
  const logOffset = fs.statSync(appLog).size;
  let ended = false;
  daemon.on("error", (error) => {
    fs.appendFileSync(daemonLog, String(error));
    ended = true;
  });
  daemon.on("exit", () => (ended = true));
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!readSession()) {
    if (ended || Date.now() > deadline) {
      if (!ended) daemon.kill();
      fail(`起動できませんでした\n${fs.readFileSync(daemonLog, "utf8")}\n${fs.readFileSync(appLog).subarray(logOffset).toString()}`);
    }
    await sleep(100);
  }
}

async function start(flags: string[]): Promise<void> {
  const unknown = flags.filter((flag) => !["--fresh", "--no-build"].includes(flag));
  if (unknown.length > 0) fail(USAGE);
  const running = readSession();
  if (running && (await isListening(running.socket))) {
    fail("すでに起動しています。先に pnpm verify stop を実行してください");
  }
  await clearLeftovers();
  fs.mkdirSync(stateDir, { recursive: true });
  if (!flags.includes("--no-build")) await build();
  else if (!fs.existsSync(builtSnapshotFile)) fail("ビルドがありません。--no-build を付けずに起動してください");
  prepareFiles(flags.includes("--fresh"));
  const daemon = spawnDaemon();
  await waitUntilStarted(daemon);
  daemon.unref();
  console.log(`起動しました。ログとスクリーンショットは ${path.relative(process.cwd(), stateDir) || "."} にあります`);
}

async function stop(socket: string): Promise<void> {
  if (await isListening(socket)) {
    await send(socket, "stop", []);
    const deadline = Date.now() + 2 * LEFTOVER_TIMEOUT_MS;
    while (fs.existsSync(path.dirname(socket)) && Date.now() < deadline) await sleep(50);
  }
  await clearLeftovers();
}

async function status(socket: string, startedAt: number): Promise<void> {
  const { ok, body } = await send(socket, "state", []);
  if (!ok) fail(body);
  console.log(`起動中（${new Date(startedAt).toISOString()} から）\n${body}`);
  const read = (file: string) => JSON.parse(fs.readFileSync(file, "utf8")) as Snapshot;
  const changed = [
    ...changedFiles(read(builtSnapshotFile), builtSnapshot(repositoryDir)),
    ...changedFiles(read(startedSnapshotFile), startedSnapshot(repositoryDir)),
  ];
  if (changed.length > 0) {
    fail(`次のファイルの変更は、動いているアプリに入っていません。stop して start し直してください\n${changed.join("\n")}`);
  }
  console.log("いまのコードで動いています");
}

function isUsable(command: string, args: string[]): boolean {
  const range = COMMANDS.get(command);
  if (!range || args.length < range[0] || args.length > range[1]) return false;
  if (command === "approve") return ["quri", "chatgpt"].includes(args[0]);
  if (command === "deny") return args[0] === "chatgpt";
  return true;
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (command === "start") return start(args);
  if (!isUsable(command, args)) fail(USAGE);
  const session = readSession();
  if (command === "stop" && !session) await clearLeftovers();
  if (!session) fail("起動していません。先に pnpm verify start を実行してください");
  const { socket, startedAt } = session;
  if (command === "stop") return stop(socket);
  if (!(await isListening(socket))) fail("前の起動が途中で落ちています。pnpm verify stop で片付けてから、起動し直してください");
  if (command === "status") return status(socket, startedAt);
  if (command === "reply" && args[0].startsWith("@")) args[0] = fs.readFileSync(args[0].slice(1), "utf8");
  const { ok, body } = await send(socket, command, args);
  if (!ok) fail(body);
  if (body) console.log(body);
}

await main().catch((error: Error) => fail(error.message));
