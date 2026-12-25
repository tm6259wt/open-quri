// 準備画面からの ChatGPT へのサインイン（やり直しと URL のコピー）のテスト
import { describe, expect, it } from "vitest";
import { ChatgptLogin } from "./chatgpt-login";

const SIGN_IN = "https://auth.openai.com/oauth/authorize?state=a";
const SIGN_IN_AGAIN = "https://auth.openai.com/oauth/authorize?state=b";

function setup() {
  const logins: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const opened: string[] = [];
  const shown: string[] = [];
  const copied: string[] = [];
  const login = new ChatgptLogin({
    login: () => new Promise<void>((resolve, reject) => logins.push({ resolve, reject })),
    openExternal: (url) => opened.push(url),
    showUrl: (url) => shown.push(url),
    writeClipboard: (text) => copied.push(text),
  });
  return { login, logins, opened, shown, copied };
}

describe("ChatgptLogin", () => {
  it("バックエンドが開くよう頼んだサインインの URL を、ブラウザで開いて準備画面に見せ、コピーできる", () => {
    const { login, opened, shown, copied } = setup();
    void login.start();

    login.open(SIGN_IN);
    login.copyUrl();

    expect(opened).toEqual([SIGN_IN]);
    expect(shown).toEqual([SIGN_IN]);
    expect(copied).toEqual([SIGN_IN]);
  });

  it("ChatGPT のサインインの画面でない URL は、開かず、見せず、コピーもしない", () => {
    const { login, opened, shown, copied } = setup();
    void login.start();

    login.open("https://example.com/oauth/authorize");
    login.open("http://auth.openai.com/oauth/authorize");
    login.copyUrl();

    expect(opened).toEqual([]);
    expect(shown).toEqual([]);
    expect(copied).toEqual([]);
  });

  it("押し直すと、前の URL はコピーせず、新しいサインインの URL をコピーする", () => {
    const { login, copied } = setup();
    void login.start();
    login.open(SIGN_IN);

    void login.start();
    login.copyUrl();
    login.open(SIGN_IN_AGAIN);
    login.copyUrl();

    expect(copied).toEqual([SIGN_IN_AGAIN]);
  });

  it("止められた前のサインインが終わっても、新しいサインインの URL は残る", async () => {
    const { login, logins, copied } = setup();
    const first = login.start();
    login.open(SIGN_IN);
    void login.start();
    login.open(SIGN_IN_AGAIN);

    logins[0].reject(new Error("cancelled"));
    await expect(first).rejects.toThrow("cancelled");
    login.copyUrl();

    expect(copied).toEqual([SIGN_IN_AGAIN]);
  });

  it("サインインが終わったら、URL はもうコピーしない", async () => {
    const { login, logins, copied } = setup();
    const started = login.start();
    login.open(SIGN_IN);

    logins[0].resolve();
    await started;
    login.copyUrl();

    expect(copied).toEqual([]);
  });
});
