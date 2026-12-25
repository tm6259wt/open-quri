import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  type IpcMainInvokeEvent,
  ipcMain,
  net,
  protocol,
  session,
  shell,
} from "electron";
import path from "node:path";
import { Backend, type Reply } from "./backend";
import { ChatgptLogin } from "./chatgpt-login";
import { Checker } from "./checker";
import * as cloudAuth from "./cloud-auth";
import { createCloudGet } from "./cloud-get";
import { cloudApiUrl, materialsOrigin, invalidSettings } from "./config";
import { createHandler } from "./router";
import { keepSubframesInPlace } from "./subframes";
import { isolatedWebPreferences } from "./web-preferences";

const APP_ORIGIN = "app://quri";

protocol.registerSchemesAsPrivileged([
  {
    scheme: "app",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

let mainWindow: BrowserWindow | null = null;
let backend: Backend;
const slideChecker = new Checker(APP_ORIGIN, "slide-check");
const htmlChecker = new Checker(APP_ORIGIN, "html-check");
const chatgptLogin = new ChatgptLogin({
  login: () => backend.call("login"),
  openExternal: (url) => void shell.openExternal(url),
  showUrl: (url) => mainWindow?.webContents.send("setup:chatgpt-url", url),
  writeClipboard: (text) => clipboard.writeText(text),
});

function showSetup(): void {
  // 画面の読み込み中に要求がいくつも 401 になっても、準備画面へ戻すのは一度だけにする
  if (!mainWindow || mainWindow.webContents.getURL().startsWith("file://")) return;
  void mainWindow.loadFile(path.join(__dirname, "..", "renderer", "setup", "setup.html"));
}

// 捨てないと、ローカルの有効期限内は「ログイン済み」と表示され、ログインのボタンが出ない
function rejectCloudLogin(): void {
  void cloudAuth.logout();
  setTimeout(showSetup, 0);
}

const cloudGet = createCloudGet({
  apiUrl: cloudApiUrl,
  accessToken: () => cloudAuth.accessToken(),
  fetch: (url, init) => net.fetch(url, init),
  onLoginRequired: () => setTimeout(showSetup, 0),
  onTokenRejected: rejectCloudLogin,
});

// バックエンドが生成した教材を、learning-app と同じ部品で描いて測り、結果を method で返す
async function runCheck(
  checker: Checker,
  method: string,
  request_id: string,
  source: string,
  reply: Reply,
): Promise<void> {
  try {
    const report = await checker.check(source);
    reply(method, { request_id, ok: true, report });
  } catch (error) {
    console.error(`[${method}]`, error);
    reply(method, { request_id, ok: false });
  }
}

function startBackend(): void {
  backend = new Backend({
    onCloudGet: ({ request_id, path: apiPath }, reply) =>
      void cloudGet(apiPath).then((result) => reply("cloud_result", { request_id, ...result })),
    onSlideCheck: ({ request_id, markdown }, reply) =>
      void runCheck(slideChecker, "slide_check_result", request_id, markdown, reply),
    onHtmlCheck: ({ request_id, html }, reply) =>
      void runCheck(htmlChecker, "html_check_result", request_id, html, reply),
    onOpenUrl: (url) => chatgptLogin.open(url),
  });
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    title: "Quri",
    // macOS ではタイトルバーを隠し、上端の行（learning-app のデスクトップ版のシェルが描く）に信号機のボタンを重ねる
    ...(process.platform === "darwin"
      ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 16, y: 13 } }
      : {}),
    webPreferences: isolatedWebPreferences(path.join(__dirname, "..", "preload", "setup.js")),
  });
  mainWindow = window;
  // 検査用のウィンドウは画面に出していないので、残ると window-all-closed が来ずにアプリが終わらない
  window.on("closed", () => {
    slideChecker.close();
    htmlChecker.close();
  });
  // 外部のリンクは OS のブラウザで開き、アプリの画面は app://quri と準備画面の外へ移動させない
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(`${APP_ORIGIN}/`) && !url.startsWith("file://")) event.preventDefault();
  });
  showSetup();
}

// 読み込み中は frame の URL がまだ空のことがあるので、準備画面であることではなく app:// でないことを確かめる。枠でも preload を読むので、ウィンドウのメインの枠からであることも確かめる（教材の枠の URL は app: で始まらない）
function assertFromSetupPage(event: IpcMainInvokeEvent): void {
  const fromSetup =
    event.sender === mainWindow?.webContents &&
    event.senderFrame === mainWindow.webContents.mainFrame &&
    !event.senderFrame.url.startsWith("app:");
  if (!fromSetup) throw new Error("unexpected sender");
}

ipcMain.handle("setup:status", async (event): Promise<SetupStatus> => {
  assertFromSetupPage(event);
  const chatgpt = await backend.call("status");
  const folders = await backend.call("folders");
  return {
    // AuthKit に届かないだけのときは、ログイン済みとして扱う（ログインし直しを求めない）
    quriSignedIn: (await cloudAuth.accessToken()).kind !== "login_required",
    quriLoginUnreadable: cloudAuth.storedLoginUnreadable(),
    chatgpt: {
      signed_in: chatgpt?.signed_in === true,
      model: typeof chatgpt?.model === "string" ? chatgpt.model : "",
    },
    folders: Array.isArray(folders?.folders) ? folders.folders.map(String) : [],
  };
});

let quriLogin: AbortController | null = null;
// コピーできるのは、待っているログインの確認画面の URL だけ（準備画面から任意の文字を書き込ませない）
let quriLoginUrl: string | null = null;

ipcMain.handle("setup:quri-login", async (event) => {
  assertFromSetupPage(event);
  quriLogin?.abort();
  const controller = new AbortController();
  quriLogin = controller;
  try {
    await cloudAuth.login((code, url) => {
      quriLoginUrl = url;
      event.sender.send("setup:quri-code", code, url);
    }, controller.signal);
  } finally {
    if (quriLogin === controller) {
      quriLogin = null;
      quriLoginUrl = null;
    }
  }
});

ipcMain.handle("setup:quri-copy-url", (event) => {
  assertFromSetupPage(event);
  if (quriLoginUrl) clipboard.writeText(quriLoginUrl);
});

ipcMain.handle("setup:chatgpt-login", async (event) => {
  assertFromSetupPage(event);
  await chatgptLogin.start();
});

ipcMain.handle("setup:chatgpt-copy-url", (event) => {
  assertFromSetupPage(event);
  chatgptLogin.copyUrl();
});

// フォルダは OS のダイアログで学ぶ人が選んだものだけを足す（準備画面から任意のパスを渡させない）
ipcMain.handle("setup:add-folder", async (event) => {
  assertFromSetupPage(event);
  if (!mainWindow) return;
  const picked = await dialog.showOpenDialog(mainWindow, {
    title: "AI に読ませるフォルダを選ぶ",
    properties: ["openDirectory"],
  });
  const [folder] = picked.filePaths;
  if (!picked.canceled && folder) await backend.call("add_folder", { path: folder });
});

ipcMain.handle("setup:remove-folder", async (event, folder: unknown) => {
  assertFromSetupPage(event);
  if (typeof folder === "string") await backend.call("remove_folder", { path: folder });
});

ipcMain.handle("setup:open-app", async (event) => {
  assertFromSetupPage(event);
  await mainWindow?.loadURL(`${APP_ORIGIN}/`);
});

// 試作での回避: 教材ファイルの配信元が CORS で app://quri を許可していない（README の「試作での回避」）
function allowMaterialsFromApp(): void {
  session.defaultSession.webRequest.onHeadersReceived(
    { urls: [`${materialsOrigin}/*`] },
    (details, callback) => {
      const responseHeaders = Object.fromEntries(
        Object.entries(details.responseHeaders ?? {}).filter(
          ([name]) => name.toLowerCase() !== "access-control-allow-origin",
        ),
      );
      responseHeaders["Access-Control-Allow-Origin"] = [APP_ORIGIN];
      callback({ responseHeaders });
    },
  );
}

// ウィンドウを足したときに掛け忘れないよう、アプリが作るすべての WebContents（メインのウィンドウ・検査用のウィンドウも）で枠を外へ移らせない
app.on("web-contents-created", (_event, contents) => keepSubframesInPlace(contents));

// 手元のデータ（会話・教材のフォルダ）に書くバックエンドが 2 つ動かないよう、アプリは 1 つだけ起動する
const primaryInstance = app.requestSingleInstanceLock();
if (primaryInstance) {
  app.on("second-instance", () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
} else {
  app.quit();
}

void app.whenReady().then(() => {
  if (!primaryInstance) return;
  if (invalidSettings.length > 0) {
    dialog.showErrorBox(
      "接続先の設定が足りないか、正しくありません",
      `次の環境変数を正しく設定してから起動してください: ${invalidSettings.join(", ")}`,
    );
    app.quit();
    return;
  }
  allowMaterialsFromApp();
  session.defaultSession.registerPreloadScript({
    type: "frame",
    filePath: path.join(__dirname, "..", "preload", "no-webrtc.js"),
  });
  startBackend();
  protocol.handle(
    "app",
    createHandler({
      backend,
      accessToken: () => cloudAuth.accessToken(),
      // ログインしていなければ、準備画面に戻ってログインしてもらう
      onLoginRequired: () => setTimeout(showSetup, 0),
      onTokenRejected: rejectCloudLogin,
    }),
  );
  createWindow();
});

app.on("window-all-closed", () => app.quit());

app.on("before-quit", () => backend?.stop());
