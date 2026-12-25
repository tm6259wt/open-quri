import type { ElectronApplication, Page } from "playwright-core";
import { beforeEach, describe, expect, it } from "vitest";
import { openForEachTest } from "./helpers/each-test";
import type { RunningApp } from "./helpers/staged-app";

const SIGN_IN = "https://auth.openai.com/oauth/authorize?state=first";
const SIGN_IN_AGAIN = "https://auth.openai.com/oauth/authorize?state=second";
const PORT_IN_USE =
  "ChatGPT のサインインの戻り先（ポート 1455）を、ほかのアプリが使っています。Codex など ChatGPT にサインインするほかのアプリを閉じてから、もう一度お試しください。";

interface LoginRequest {
  id: string;
  method: "login";
}

function loginRequests(running: RunningApp): LoginRequest[] {
  return (running.receivedByBackend() as LoginRequest[]).filter(({ method }) => method === "login");
}

/** サインインのボタンを押し、バックエンドに届いた要求の ID を返す */
async function pressSignIn(running: RunningApp): Promise<string> {
  const before = loginRequests(running).length;
  await running.page.click("#chatgpt-login");
  await expect.poll(() => loginRequests(running).length).toBe(before + 1);
  return loginRequests(running)[before].id;
}

/** 実際のブラウザは開かず、開こうとした URL を記録する */
async function recordOpenedUrls(app: ElectronApplication) {
  return app.evaluateHandle(({ shell }) => {
    const urls: string[] = [];
    shell.openExternal = async (url) => void urls.push(url);
    return urls;
  });
}

async function copiedBy(running: RunningApp): Promise<string> {
  await running.app.evaluate(({ clipboard }) => clipboard.clear());
  await running.page.click("#chatgpt-copy");
  await running.page.waitForSelector("#chatgpt-copy.copied");
  return running.app.evaluate(({ clipboard }) => clipboard.readText());
}

const shownUrl = (page: Page) => page.locator("#chatgpt-url:visible").allTextContents();

describe("準備画面の ChatGPT へのサインイン", () => {
  const opened = openForEachTest();
  let openedUrls: Awaited<ReturnType<typeof recordOpenedUrls>>;

  beforeEach(async () => {
    openedUrls = await recordOpenedUrls(opened().app);
  });

  it("待っているサインインの URL を、ブラウザで開き、画面に見せ、コピーできる", async () => {
    const running = opened();
    const id = await pressSignIn(running);

    await running.sendFromBackend({ id, event: "open_url", url: SIGN_IN });

    await expect.poll(() => shownUrl(running.page)).toEqual([SIGN_IN]);
    expect(await copiedBy(running)).toBe(SIGN_IN);
    expect(await openedUrls.jsonValue()).toEqual([SIGN_IN]);
  });

  it("待つ間に押し直すと新しい URL に替わり、前の要求が後から終わっても、新しい URL を見せてコピーできる", async () => {
    const running = opened();
    const { page } = running;
    const first = await pressSignIn(running);
    await running.sendFromBackend({ id: first, event: "open_url", url: SIGN_IN });
    await expect.poll(() => shownUrl(page)).toEqual([SIGN_IN]);

    const second = await pressSignIn(running);
    expect(await shownUrl(page)).toEqual([]);
    await running.sendFromBackend({ id: second, event: "open_url", url: SIGN_IN_AGAIN });
    await expect.poll(() => shownUrl(page)).toEqual([SIGN_IN_AGAIN]);

    await running.sendFromBackend({ id: first, event: "cancelled" });
    // 後から送った要求の返事が画面に届けば、その前の「止めた」も画面に届いている
    await page.evaluate(() => window.desktop.status());
    expect(await shownUrl(page)).toEqual([SIGN_IN_AGAIN]);
    expect(await page.textContent("#error")).toBe("");
    expect(await copiedBy(running)).toBe(SIGN_IN_AGAIN);
  });

  it("戻り先のポートをほかのアプリが使っていれば、そのことを見せ、もう一度押せる", async () => {
    const running = opened();
    const id = await pressSignIn(running);

    await running.sendFromBackend({ id, event: "error", message: PORT_IN_USE });

    await expect.poll(() => running.page.textContent("#error")).toBe(PORT_IN_USE);
    expect(await shownUrl(running.page)).toEqual([]);
    expect(await openedUrls.jsonValue()).toEqual([]);
    await pressSignIn(running);
    expect(await running.page.textContent("#error")).toBe("");
  });
});
