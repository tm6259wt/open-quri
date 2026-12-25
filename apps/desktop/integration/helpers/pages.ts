// テストが読み込ませる・起動する置き物（../pages）の場所
import path from "node:path";
import { fileURLToPath } from "node:url";

const pagesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../pages");

/** 枠からの知らせを並べるだけのページ。app://quri/ でも file: でも、テストの親のページにする */
export const hostPage = path.join(pagesDir, "host.html");

/** 親のページ（host.html）の `window`。枠から届いた知らせを reports に並べる */
export type HostWindow = Window & { reports: Record<string, unknown>[] };

/** 見えたものを親のページへ知らせるだけのページ。file: の枠にする */
export const fileChildPage = path.join(pagesDir, "file-child.html");

/** Python のバックエンドの代わりに起動するプログラム。手元のフォルダの一覧を覚えるほかは何もしない */
export const stubBackend = path.join(pagesDir, "stub-backend.cjs");

/** メインプロセスに先に読み込ませ、本体が捕まえなかった例外で起動を止めたままにせず終わらせる */
export const exitOnUncaught = path.join(pagesDir, "exit-on-uncaught.cjs");
