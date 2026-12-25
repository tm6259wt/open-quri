// learning-app のデスクトップ版（--mode desktop）を web-dist/ にビルドする
// 環境変数を `変数=値 コマンド` の形で渡すと Windows のシェル（cmd）で動かないので、Node から渡す
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const learningApp = path.resolve(import.meta.dirname, "../../learning-app");
const vitePackage = createRequire(path.join(learningApp, "package.json")).resolve("vite/package.json");
const viteBin = path.join(path.dirname(vitePackage), JSON.parse(fs.readFileSync(vitePackage, "utf8")).bin.vite);

const result = spawnSync(
  process.execPath,
  [viteBin, "build", "--mode", "desktop", "--outDir", "../desktop/web-dist", "--emptyOutDir"],
  {
    cwd: learningApp,
    env: { ...process.env, VITE_API_BASE_URL: "/", VITE_MATERIAL_CARD_LAYOUT_ENABLED: "true" },
    stdio: "inherit",
  },
);
process.exit(result.status ?? 1);
