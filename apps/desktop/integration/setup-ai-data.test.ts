import { describe, expect, it } from "vitest";
import { openForEachTest } from "./helpers/each-test";

const OPENAI_DATA_USE =
  "https://help.openai.com/en/articles/5722486-how-your-data-is-used-to-improve-model-performance";

describe("準備画面の AI に送られるものの説明", () => {
  const opened = openForEachTest();

  it("OpenAI の公式の説明を、準備画面から移らずに OS のブラウザで開く", async () => {
    const { app, page } = opened();
    const setupUrl = page.url();
    const openedUrls = await app.evaluateHandle(({ shell }) => {
      const urls: string[] = [];
      shell.openExternal = async (url) => void urls.push(url);
      return urls;
    });

    await page
      .getByRole("region", { name: "AI に送られるもの" })
      .getByRole("link", { name: "OpenAI の公式の説明" })
      .click();

    await expect.poll(() => openedUrls.jsonValue()).toEqual([OPENAI_DATA_USE]);
    expect(page.url()).toBe(setupUrl);
  });
});
