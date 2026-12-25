import { describe, expect, it } from "vitest";
import { openForEachTest } from "./helpers/each-test";

describe("バックエンドが落ちたとき", () => {
  const opened = openForEachTest();

  it("準備画面で落ちたら知らせ、「もう一度試す」で、アプリを起動し直さずに続けられる", async () => {
    const { page, crashBackendOnRequest } = opened();
    crashBackendOnRequest(true);
    await page.reload();
    const retry = page.getByRole("button", { name: "もう一度試す" });
    await retry.waitFor();
    expect(await page.getByRole("alert").textContent()).toContain("途中で止まりました");

    crashBackendOnRequest(false);
    await retry.click();

    await page.getByRole("button", { name: "ブラウザで ChatGPT にサインイン" }).waitFor();
    expect(await page.getByRole("alert").textContent()).toBe("");
    expect(await retry.isVisible()).toBe(false);
  });
});
