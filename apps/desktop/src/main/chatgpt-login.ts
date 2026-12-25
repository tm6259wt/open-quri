// 準備画面からの ChatGPT へのサインイン。押し直したらやり直し、違うブラウザで開いたときのために URL を見せてコピーさせる

// バックエンドが開いてよい URL（ChatGPT のサインイン画面だけ）
const CHATGPT_SIGN_IN_HOST = "auth.openai.com";

function signInUrl(url: string): string | null {
  const target = URL.parse(url);
  if (target?.protocol !== "https:" || target.hostname !== CHATGPT_SIGN_IN_HOST) return null;
  return target.toString();
}

export class ChatgptLogin {
  private run = 0;
  // コピーできるのは、待っているサインインの URL だけ（準備画面から任意の文字を書き込ませない）
  private url: string | null = null;

  constructor(
    private readonly deps: {
      login: () => Promise<unknown>;
      openExternal: (url: string) => void;
      showUrl: (url: string) => void;
      writeClipboard: (text: string) => void;
    },
  ) {}

  async start(): Promise<void> {
    const current = ++this.run;
    this.url = null;
    try {
      await this.deps.login();
    } finally {
      // 止められた前のサインインが終わっても、新しいサインインの URL は消さない
      if (current === this.run) this.url = null;
    }
  }

  // バックエンドが開くよう頼んだ URL
  open(url: string): void {
    const target = signInUrl(url);
    if (!target) return;
    this.url = target;
    this.deps.openExternal(target);
    this.deps.showUrl(target);
  }

  copyUrl(): void {
    if (this.url) this.deps.writeClipboard(this.url);
  }
}
