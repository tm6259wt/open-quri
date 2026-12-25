import type { ElectronApplication, Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { openForEachTest } from "./helpers/each-test";

// 実物の OS のダイアログは操作できないので、メインプロセスの dialog.showOpenDialog の戻り値だけを差し替える
async function answerFolderDialog(
  app: ElectronApplication,
  answer: { canceled: boolean; filePaths: string[] },
): Promise<void> {
  await app.evaluate(({ dialog }, returned) => {
    dialog.showOpenDialog = (() => Promise.resolve(returned)) as typeof dialog.showOpenDialog;
  }, answer);
}

function shownFolders(page: Page): Promise<string[]> {
  return page.locator("#folders li .url").allTextContents();
}

describe("準備画面の手元のフォルダ", () => {
  const opened = openForEachTest();

  it("OS のダイアログで選んだフォルダを足して表示し、外すと一覧から消える", async () => {
    const { app, page } = opened();
    await answerFolderDialog(app, { canceled: false, filePaths: ["/講義/第4回"] });

    await page.click("#add-folder");
    await expect.poll(() => shownFolders(page)).toEqual(["/講義/第4回"]);

    await page.click("#folders li button");
    await expect.poll(() => shownFolders(page)).toEqual([]);
  });

  it("ダイアログを閉じたときと、準備画面からパスを渡したときは、フォルダを足さない", async () => {
    const { app, page } = opened();
    await answerFolderDialog(app, { canceled: true, filePaths: [] });

    await page.click("#add-folder");
    // 公開した addFolder は引数を受け取らず、渡しても OS のダイアログの戻り値だけを足す
    await page.evaluate(() =>
      (window.desktop.addFolder as (path: string) => Promise<void>)("/etc"),
    );

    expect((await page.evaluate(() => window.desktop.status())).folders).toEqual([]);
    expect(await shownFolders(page)).toEqual([]);
  });
});
