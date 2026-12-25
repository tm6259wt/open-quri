// ビルドした本体（out/）を一時のフォルダに写し、実物の Electron でそのまま動かす。設定を写した別のメインプロセスを持たないので、本体の守りを外すとテストが落ちる
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { type ElectronApplication, type Page, _electron as electron } from "playwright-core";
import { exitOnUncaught, hostPage, stubBackend } from "./pages";

const builtDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../out");

export interface RunningApp {
  app: ElectronApplication;
  /** メインのウィンドウ。起動した直後は準備画面 */
  page: Page;
  /** ウィンドウ（枠も含む）のコンソールに出たもの。CSP や sandbox が止めたことはここに出る */
  consoleMessages: string[];
  /** バックエンドの代わりのプログラムから、メインプロセスへ 1 行送らせる（バックエンドが検査を頼むのと同じ経路）。プログラムが読み取るまで待つ */
  sendFromBackend(message: object): Promise<void>;
  /** メインプロセスがバックエンドへ返した結果と、サインインの要求を、届いた順に並べたもの */
  receivedByBackend(): unknown[];
  /** true の間、バックエンドの代わりのプログラムは、要求を受け取るたびに落ちる */
  crashBackendOnRequest(crash: boolean): void;
  close(): Promise<void>;
}

// 接続先には届かない名前（.invalid）を渡す。テストは接続先を呼ばない
const SETTINGS = {
  QURI_CLOUD_API_URL: "https://api.quri.invalid",
  QURI_CLOUD_MATERIALS_ORIGIN: "https://materials.quri.invalid",
  QURI_CLOUD_AUTHKIT_DOMAIN: "auth.quri.invalid",
  QURI_CLOUD_AUTHKIT_CLIENT_ID: "client_test",
};

// stage が写す本体の配置。本体の配置が変わると起動や画面の移動が失敗するので、何を前提にしていたかを失敗に添える
const LAYOUT =
  "テストは、本体（out/main/main.js）が out/ の隣の web-dist を app://quri で配り、out/ の隣の backend を作業フォルダにして PATH の uv を起動することを前提に、一時のフォルダへ配置を写しています（integration/helpers/staged-app.ts の stage）。本体の配置を変えたときは、写し方も合わせてください";

// 元の失敗は cause に残す
function withLayout(what: string): (cause: unknown) => never {
  return (cause) => {
    throw new Error(`${what}。${LAYOUT}`, { cause });
  };
}

function stage(root: string): { appDir: string; binDir: string } {
  if (!fs.existsSync(path.join(builtDir, "main", "main.js"))) {
    throw new Error("out/ がありません。先に pnpm build を実行してください");
  }
  const appDir = path.join(root, "app");
  fs.cpSync(builtDir, path.join(appDir, "out"), { recursive: true });
  fs.writeFileSync(
    path.join(appDir, "package.json"),
    JSON.stringify({ name: "quri-desktop-test", main: "out/main/main.js" }),
  );
  fs.mkdirSync(path.join(appDir, "web-dist"));
  fs.copyFileSync(hostPage, path.join(appDir, "web-dist", "index.html"));
  fs.mkdirSync(path.join(appDir, "backend"));
  const binDir = path.join(root, "bin");
  fs.mkdirSync(binDir);
  fs.copyFileSync(stubBackend, path.join(binDir, "uv"));
  fs.chmodSync(path.join(binDir, "uv"), 0o700);
  return { appDir, binDir };
}

// アプリを閉じるのに失敗しても、一時のフォルダは残さない
async function dispose(app: ElectronApplication | undefined, root: string): Promise<void> {
  try {
    await app?.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

export async function launchApp(): Promise<RunningApp> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quri-desktop-"));
  let app: ElectronApplication | undefined;
  try {
    const { appDir, binDir } = stage(root);
    const inherited = Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    );
    const launched = await electron
      .launch({
        // Node から require すると、Electron 本体の実行ファイルのパスが返る（なければここで取得する）
        executablePath: createRequire(import.meta.url)("electron") as string,
        // 本体より先に exit-on-uncaught.cjs を読み込ませる（-r）。起動中のアプリや保存したログインと混ざらないよう、データの場所を分ける
        args: ["-r", exitOnUncaught, appDir, `--user-data-dir=${path.join(root, "user-data")}`],
        env: {
          ...Object.fromEntries(inherited),
          ...SETTINGS,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
        },
      })
      .catch(withLayout("本体を起動できませんでした"));
    app = launched;
    const page = await launched.firstWindow().catch(withLayout("本体のウィンドウが開きませんでした"));
    const consoleMessages: string[] = [];
    page.on("console", (message) => consoleMessages.push(`[${message.type()}] ${message.text()}`));
    await page.waitForLoadState();
    const backendDir = path.join(appDir, "backend");
    return {
      app: launched,
      page,
      consoleMessages,
      // 書きかけを読ませないよう、別の名前で書いてから名前を変える
      sendFromBackend: async (message) => {
        fs.writeFileSync(path.join(backendDir, "to-main.tmp"), JSON.stringify(message));
        fs.renameSync(path.join(backendDir, "to-main.tmp"), path.join(backendDir, "to-main.json"));
        while (fs.existsSync(path.join(backendDir, "to-main.json"))) await sleep(10);
      },
      receivedByBackend: () => {
        const file = path.join(backendDir, "from-main.jsonl");
        if (!fs.existsSync(file)) return [];
        return fs
          .readFileSync(file, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as unknown);
      },
      crashBackendOnRequest: (crash) => {
        const file = path.join(backendDir, "crash-on-request");
        if (crash) fs.writeFileSync(file, "");
        else fs.rmSync(file, { force: true });
      },
      close: () => dispose(launched, root),
    };
  } catch (error) {
    // ウィンドウが開く前に失敗すると呼び出し側は close を呼べないので、ここで片付ける（片付けの失敗で元の失敗を隠さない）
    await dispose(app, root).catch(() => undefined);
    throw error;
  }
}

/** 準備画面の「Quri を開く」と同じ操作で、learning-app の画面（app://quri）へ移る */
export async function openLearningApp(page: Page): Promise<void> {
  await Promise.all([
    page.waitForURL("app://quri/"),
    page.evaluate(() => void window.desktop.openApp()),
  ]).catch(withLayout("app://quri/ へ移れませんでした"));
}
