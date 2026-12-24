// アプリと外のサービスの代わりを動かし続け、cli.ts から届く操作を 1 つずつ行う。cli.ts が裏で起動する
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { _electron as electron, type ElectronApplication, type Locator, type Page } from "playwright-core";
import { AUTHKIT_DOMAIN } from "./fakes/authkit.ts";
import { parseModelReply } from "./fakes/openai.ts";
import { type Fakes, startFakes } from "./fakes/server.ts";
import {
  appLog,
  dataDir,
  desktopDir,
  hooksDir,
  modelRequestsLog,
  screenshotsDir,
  sessionFile,
  temporaryDirFile,
} from "./paths.ts";

const ACTION_TIMEOUT_MS = 10_000;
// 終わらない操作（eval の式など）があっても、次の操作へ進めるようにする
const COMMAND_TIMEOUT_MS = 30_000;
// 初回は、uv がバックエンドの環境を用意するのを待つ
const SETUP_TIMEOUT_MS = 60_000;
const CLOSE_TIMEOUT_MS = 5_000;
const SIGN_IN_HOST = "auth.openai.com";

interface Running {
  app: ElectronApplication;
  page: Page;
  fakes: Fakes;
}

function log(line: string): void {
  fs.appendFileSync(appLog, line.endsWith("\n") ? line : `${line}\n`);
}

async function launch(): Promise<Running> {
  const fakes = await startFakes((body) => fs.appendFileSync(modelRequestsLog, `${JSON.stringify(body)}\n`));
  const inherited = Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined);
  const app = await electron.launch({
    executablePath: createRequire(import.meta.url)("electron") as string,
    args: [
      "-r",
      path.join(desktopDir, "integration/pages/exit-on-uncaught.cjs"),
      "-r",
      path.join(hooksDir, "main.cjs"),
      desktopDir,
      `--user-data-dir=${path.join(dataDir, "electron")}`,
    ],
    env: {
      ...Object.fromEntries(inherited),
      QURI_CLOUD_API_URL: fakes.url,
      QURI_CLOUD_MATERIALS_ORIGIN: fakes.url,
      QURI_CLOUD_AUTHKIT_DOMAIN: AUTHKIT_DOMAIN,
      QURI_CLOUD_AUTHKIT_CLIENT_ID: "client_verify",
      QURI_DESKTOP_DATA_DIR: path.join(dataDir, "backend"),
      QURI_VERIFY_FAKES_URL: fakes.url,
      PYTHONPATH: path.join(hooksDir, "python"),
    },
  });
  const child = app.process();
  child.stdout?.on("data", (chunk: Buffer) => log(chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => log(chunk.toString()));
  const page = await app.firstWindow();
  page.setDefaultTimeout(ACTION_TIMEOUT_MS);
  page.on("console", (message) => log(`[console:${message.type()}] ${message.text()}`));
  page.on("pageerror", (error) => log(`[pageerror] ${error.stack ?? error.message}`));
  // バックエンドが起動して準備画面が状態を出す（か、エラーを出す）まで待ち、すぐに操作できるようにする
  await page.waitForFunction(
    () =>
      !document.querySelector("#chatgpt-status")?.textContent?.startsWith("確認") ||
      document.querySelector("#error")?.textContent,
    undefined,
    { timeout: SETUP_TIMEOUT_MS },
  );
  return { app, page, fakes };
}

const openedUrls = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as { quriVerifyOpenedUrls: string[] }).quriVerifyOpenedUrls);

async function finishChatGptSignIn({ app, fakes }: Running, decision: "approve" | "deny"): Promise<void> {
  const signIn = (await openedUrls(app)).map((url) => new URL(url)).findLast((url) => url.host === SIGN_IN_HOST);
  if (!signIn) throw new Error("ChatGPT のサインイン画面がまだ開かれていません");
  await fakes.openai.finishSignIn(signIn, decision);
}

// 準備画面がエラーを出したら、時間切れを待たずにその文で知らせる
async function waitForStatus(page: Page, selector: string, status: string): Promise<void> {
  const error = page.locator("#error:not(:empty)");
  await page.locator(selector).getByText(status).or(error).first().waitFor();
  if (await error.count()) {
    throw new Error(`準備画面にエラーが出ました: ${await error.textContent()}（詳しくは ${appLog}）`);
  }
}

async function signIn(running: Running): Promise<void> {
  const { app, page, fakes } = running;
  if (page.url().startsWith("app://quri/")) return;
  const quri = page.locator("#quri-status");
  const chatgpt = page.locator("#chatgpt-status");
  if (!(await quri.textContent())?.startsWith("ログイン済み")) {
    await page.locator("#quri-login").click();
    await page.locator("#quri-code").waitFor();
    fakes.authkit.approve();
    await waitForStatus(page, "#quri-status", "ログイン済み");
  }
  if (!(await chatgpt.textContent())?.startsWith("接続済み")) {
    const before = (await openedUrls(app)).length;
    await page.locator("#chatgpt-login").click();
    const deadline = Date.now() + ACTION_TIMEOUT_MS;
    while ((await openedUrls(app)).length === before) {
      if (Date.now() > deadline) throw new Error(`ChatGPT のサインイン画面が開かれませんでした（詳しくは ${appLog}）`);
      await sleep(50);
    }
    await finishChatGptSignIn(running, "approve");
    await waitForStatus(page, "#chatgpt-status", "接続済み");
  }
  await page.locator("#open-app").click();
  await page.waitForURL("app://quri/**");
}

// 教材の枠の中は、親のページの要素としては出ないので、枠ごとに番号を付けて並べる
async function describe(page: Page): Promise<string> {
  const parts = await Promise.all(
    page.frames().map(async (frame, index) => {
      const heading = index === 0 ? frame.url() : `[frame=${index}] ${frame.url()}`;
      return `${heading}\n${await frame.locator("body").ariaSnapshot()}`;
    }),
  );
  return parts.join("\n");
}

// 「frame=1 button」のように、snapshot が出した枠の番号を頭に付けると、その枠の中を指す
function locate(page: Page, selector: string): Locator {
  const inFrame = /^frame=(\d+) (.+)$/s.exec(selector);
  if (!inFrame) return page.locator(selector);
  const frame = page.frames()[Number(inFrame[1])];
  if (!frame) throw new Error(`枠 ${inFrame[1]} がありません。snapshot で番号を確かめてください`);
  return frame.locator(inFrame[2]);
}

type Command = (running: Running, args: string[]) => Promise<string>;

const commands: Record<string, Command> = {
  "sign-in": async (running) => {
    await signIn(running);
    return running.page.url();
  },
  state: async ({ page }) => {
    if (page.url().startsWith("app://quri/")) return `サインイン済み: ${page.url()}`;
    const statuses = await page.locator("#quri-status, #chatgpt-status").allTextContents();
    return `準備画面: Quri は「${statuses[0]}」、ChatGPT は「${statuses[1]}」`;
  },
  snapshot: ({ page }) => describe(page),
  screenshot: async ({ page }, [name = "screen"]) => {
    const file = path.join(screenshotsDir, `${path.basename(name, ".png")}.png`);
    await page.screenshot({ path: file });
    return file;
  },
  click: async ({ page }, [selector]) => {
    await locate(page, selector).click();
    return "";
  },
  fill: async ({ page }, [selector, value]) => {
    await locate(page, selector).fill(value);
    return "";
  },
  press: async ({ page }, [key]) => {
    await page.keyboard.press(key);
    return "";
  },
  wait: async ({ page }, [selector]) => {
    await locate(page, selector).first().waitFor();
    return "";
  },
  eval: async ({ page }, [expression]) => JSON.stringify(await page.evaluate(expression), null, 2) ?? "",
  "eval-main": async ({ app }, [expression]) => JSON.stringify(await app.evaluate(expression), null, 2) ?? "",
  approve: async (running, [service]) => {
    if (service === "quri") running.fakes.authkit.approve();
    else await finishChatGptSignIn(running, "approve");
    return "";
  },
  deny: async (running) => {
    await finishChatGptSignIn(running, "deny");
    return "";
  },
  reply: async ({ fakes }, [reply]) => {
    fakes.openai.enqueue(parseModelReply(reply));
    return "";
  },
};

async function runCommand(running: Running, command: string, args: string[]): Promise<string> {
  const timeout = new AbortController();
  // 操作とその結果のログを、同じファイルで時刻の順に追えるようにする
  log(`[verify] ${new Date().toISOString()} ${[command, ...args].join(" ")}`);
  try {
    return await Promise.race([
      commands[command](running, args),
      sleep(COMMAND_TIMEOUT_MS, undefined, { signal: timeout.signal }).then(() => {
        throw new Error(`${command} が ${COMMAND_TIMEOUT_MS / 1000} 秒で終わりませんでした`);
      }),
    ]);
  } finally {
    timeout.abort();
  }
}

async function main(): Promise<void> {
  // cli.ts が TMPDIR に渡したフォルダ。Playwright が作る一時ファイルもここに入る
  const temporaryDir = fs.readFileSync(temporaryDirFile, "utf8");
  process.on("exit", () => fs.rmSync(temporaryDir, { recursive: true, force: true }));
  const socket = path.join(temporaryDir, "daemon.sock");
  const running = await launch();

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    fs.rmSync(sessionFile, { force: true });
    // 閉じるのを待っても終わらなければ、止める
    const child = running.app.process();
    await Promise.race([running.app.close(), sleep(CLOSE_TIMEOUT_MS)]);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await running.fakes.close();
    process.exit(0);
  };
  running.app.on("close", () => void stop());
  process.on("SIGTERM", () => void stop());

  // 操作を同時に受けても、1 つずつ順に行う
  let queue: Promise<unknown> = Promise.resolve();
  const server = http.createServer((request, response) => {
    void text(request).then((body) => {
      const { command, args } = JSON.parse(body) as { command: string; args: string[] };
      // 終わらない操作があっても終了できるよう、順番を待たない
      if (command === "stop") {
        response.end("");
        void stop();
        return;
      }
      queue = queue.then(async () => {
        try {
          response.end(await runCommand(running, command, args));
        } catch (error) {
          response.writeHead(500).end((error as Error).message);
        }
      });
    });
  });
  // TCP のポートは開かない（ほかのプロセスやブラウザのページから操作させない）
  server.listen(socket, () => fs.writeFileSync(sessionFile, JSON.stringify({ socket, startedAt: Date.now() })));
}

await main();
