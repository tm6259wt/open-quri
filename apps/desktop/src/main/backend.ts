// Python のバックエンド（apps/desktop/backend）を子プロセスとして動かし、標準入出力の JSON 行でやり取りする
import { app } from "electron";
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";

// バックエンドからの 1 行。どの要求への応答かを id で示す（cloud_get・slide_check・html_check・open_url は id を持たない）
export interface BackendEvent {
  id?: string;
  event: string;
  [key: string]: unknown;
}

export interface CloudGetRequest {
  request_id: string;
  path: string;
}

export interface SlideCheckRequest {
  request_id: string;
  markdown: string;
}

export interface HtmlCheckRequest {
  request_id: string;
  html: string;
}

type EventHandler = (message: BackendEvent) => void;

interface BackendCommand {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

function backendCommand(): BackendCommand {
  if (app.isPackaged) {
    const resources = process.resourcesPath;
    return {
      // 同梱した Python の配置は OS ごとに違う（scripts/build-backend.sh が、取得した Python の配置のまま写す）
      command:
        process.platform === "win32"
          ? path.join(resources, "python", "python.exe")
          : path.join(resources, "python", "bin", "python3"),
      args: ["-m", "quri_desktop_backend.cli", "serve"],
      cwd: resources,
      // アプリの中に .pyc を書き込まない（署名した中身を変えないため）
      env: { PYTHONDONTWRITEBYTECODE: "1" },
    };
  }
  const backendDir = path.resolve(__dirname, "../../backend");
  return {
    command: "uv",
    args: ["run", "--quiet", "--project", backendDir, "quri-desktop-backend", "serve"],
    cwd: backendDir,
    env: {},
  };
}

const TERMINAL_EVENTS = new Set(["done", "error", "cancelled"]);
const STOPPED_MESSAGE = "Quri の処理が途中で止まりました。もう一度お試しください。";

// 頼まれたことの結果を、頼んだプロセスに返す
export type Reply = (method: string, params: object) => void;

export interface BackendCallbacks {
  onCloudGet: (request: CloudGetRequest, reply: Reply) => void;
  onSlideCheck: (request: SlideCheckRequest, reply: Reply) => void;
  onHtmlCheck: (request: HtmlCheckRequest, reply: Reply) => void;
  onOpenUrl: (url: string) => void;
}

// 起動した 1 つの子プロセスと、その応答を待つ要求
class BackendProcess {
  private readonly handlers = new Map<string, EventHandler>();
  private readonly child: ChildProcessWithoutNullStreams;

  constructor(callbacks: BackendCallbacks, onClose: () => void) {
    const { command, args, cwd, env } = backendCommand();
    this.child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env, PYTHONUNBUFFERED: "1" },
      stdio: ["pipe", "pipe", "pipe"],
      // Windows でコンソールのウィンドウを開かない
      windowsHide: true,
    });
    readline
      .createInterface({ input: this.child.stdout })
      .on("line", (line) => this.receive(line, callbacks));
    this.child.stderr.on("data", (chunk: Buffer) => process.stderr.write(`[backend] ${chunk}`));
    this.child.on("error", (error) => console.error("[backend] 起動できませんでした:", error));
    // 落ちたプロセスへの書き込みは失敗する。待っている要求は close で終わらせるので、ここでは何もしない
    this.child.stdin.on("error", () => undefined);
    this.child.on("exit", (code, signal) => {
      console.error(`[backend] 終了しました (code=${code}, signal=${signal})`);
      // 開発中は uv が Python を起動する。uv だけが落ちたときに Python を残さない
      this.child.stdin.destroy();
    });
    // exit のあとにも応答が届くことがあるので、出力をすべて読み終えてから終わりとする
    this.child.on("close", () => {
      onClose();
      const handlers = [...this.handlers.values()];
      this.handlers.clear();
      for (const handler of handlers) handler({ event: "error", message: STOPPED_MESSAGE });
    });
  }

  private receive(line: string, callbacks: BackendCallbacks): void {
    let message: BackendEvent;
    try {
      message = JSON.parse(line) as BackendEvent;
    } catch {
      console.error("[backend] 応答を読めませんでした:", line);
      return;
    }
    const reply: Reply = (method, params) => this.write({ method, params });
    if (message.event === "cloud_get") {
      callbacks.onCloudGet(message as unknown as CloudGetRequest, reply);
      return;
    }
    if (message.event === "slide_check") {
      callbacks.onSlideCheck(message as unknown as SlideCheckRequest, reply);
      return;
    }
    if (message.event === "html_check") {
      callbacks.onHtmlCheck(message as unknown as HtmlCheckRequest, reply);
      return;
    }
    if (message.event === "open_url") {
      callbacks.onOpenUrl(String(message.url));
      return;
    }
    const handler = message.id ? this.handlers.get(message.id) : undefined;
    if (!handler || !message.id) return;
    handler(message);
    if (TERMINAL_EVENTS.has(message.event)) this.handlers.delete(message.id);
  }

  request(id: string, method: string, params: object, onEvent?: EventHandler): void {
    if (onEvent) this.handlers.set(id, onEvent);
    this.write({ id, method, params });
  }

  write(message: object): void {
    if (this.child.stdin.writable) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  stop(): void {
    // 標準入力を閉じると、バックエンドは実行中の処理を止めて終わる
    this.child.stdin.end();
  }
}

export class Backend {
  private nextId = 1;
  private stopped = false;
  // 落ちている間は null
  private current: BackendProcess | null;

  constructor(private readonly callbacks: BackendCallbacks) {
    this.current = this.start();
  }

  private start(): BackendProcess {
    return new BackendProcess(this.callbacks, () => {
      this.current = null;
    });
  }

  // 要求を送り、イベントを onEvent で受け取る。要求の ID を返す。起動のたびに落ちても繰り返し続けないよう、落ちたときではなく次の要求で起動し直す
  request(method: string, params: object, onEvent?: EventHandler): string {
    const id = String(this.nextId++);
    if (this.stopped) {
      onEvent?.({ event: "error", message: STOPPED_MESSAGE });
      return id;
    }
    this.current ??= this.start();
    this.current.request(id, method, params, onEvent);
    return id;
  }

  // 1 つの結果だけを待つ要求（status など）。最後に受け取った done 以外のイベントを返す。止められたら失敗にする
  call(method: string, params: object = {}): Promise<BackendEvent | null> {
    return new Promise((resolve, reject) => {
      let result: BackendEvent | null = null;
      this.request(method, params, (message) => {
        if (message.event === "error") reject(new Error(String(message.message)));
        else if (message.event === "cancelled") reject(new Error("cancelled"));
        else if (message.event === "done") resolve(result);
        else result = message;
      });
    });
  }

  cancel(id: string): void {
    this.current?.write({ id: `cancel-${id}`, method: "cancel", params: { target: id } });
  }

  stop(): void {
    this.stopped = true;
    this.current?.stop();
  }
}
