// 検査用のウィンドウ（AI が書いた教材を、画面に出さずに動かして確かめるウィンドウ）を、バックエンドが検査を頼むのと同じ経路で開かせる
import type { Page } from "playwright-core";
import { buildFrameDocument } from "../../../learning-app/src/features/html-artifacts/frame-document";
import type { RunningApp } from "./staged-app";

// 検査のときの先頭のスクリプトは WebRTC の入口を「断る」ものに置き換えるので、メインプロセスが消したのかを見分けられない。学習者に見せるときと同じ文書で動かす
export const checkedDocument = (html: string) => buildFrameDocument(html, { check: false });

/** HTML教材の検査を頼み、開いた検査用のウィンドウを返す。source は親のページ（host.html）がそのまま枠の srcdoc にする */
export async function openHtmlCheckWindow(running: RunningApp, source: string): Promise<Page> {
  const [page] = await Promise.all([
    running.app.waitForEvent("window"),
    running.sendFromBackend({ event: "html_check", request_id: "check-1", html: source }),
  ]);
  page.on("console", (message) =>
    running.consoleMessages.push(`[検査用のウィンドウ ${message.type()}] ${message.text()}`),
  );
  await page.waitForURL("app://quri/?html-check");
  return page;
}

/** メインプロセスが検査の結果をバックエンドへ返したか（検査がウィンドウまで届いて戻ったことの確かめ） */
export const HTML_CHECK_RETURNED = {
  method: "html_check_result",
  params: { request_id: "check-1", ok: true, report: {} },
};
