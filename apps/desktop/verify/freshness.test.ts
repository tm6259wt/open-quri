import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { builtSnapshot, changedFiles, startedSnapshot } from "./freshness.ts";

describe("読み込んだあとに変わったファイル", () => {
  let root: string;
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "freshness-"));
    write("packages/ui/package.json", "{}");
    write("packages/chat-core/pyproject.toml", "");
    write("apps/learning-app/src/App.tsx", "a");
    write("apps/learning-app/src/Old.tsx", "a");
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("変わった・増えた・消えたファイルを返す", () => {
    const before = builtSnapshot(root);
    write("apps/learning-app/src/App.tsx", "変更");
    write("apps/learning-app/src/New.tsx", "a");
    fs.rmSync(path.join(root, "apps/learning-app/src/Old.tsx"));

    expect(changedFiles(before, builtSnapshot(root))).toEqual([
      "apps/learning-app/src/App.tsx",
      "apps/learning-app/src/New.tsx",
      "apps/learning-app/src/Old.tsx",
    ]);
  });

  it("Vite が名前で探す設定ファイルと環境変数のファイルが増えたら、変わったことにする", () => {
    const before = builtSnapshot(root);
    write("apps/learning-app/postcss.config.js", "a");
    write("apps/learning-app/.env.local", "a");

    expect(changedFiles(before, builtSnapshot(root))).toEqual([
      "apps/learning-app/.env.local",
      "apps/learning-app/postcss.config.js",
    ]);
  });

  it("テスト・文書・依存・lint の設定では変わったことにしない", () => {
    const before = builtSnapshot(root);
    write("apps/learning-app/src/App.test.tsx", "a");
    write("packages/ui/README.md", "a");
    write("packages/ui/node_modules/a/index.js", "a");
    write("packages/eslint-config/index.js", "a");
    write("apps/learning-app/eslint.config.js", "a");

    expect(changedFiles(before, builtSnapshot(root))).toEqual([]);
  });

  it("画面の部品はビルド、Python のパッケージは起動のときに読むものとして分ける", () => {
    const built = builtSnapshot(root);
    const started = startedSnapshot(root);
    write("packages/ui/button.tsx", "a");
    write("packages/chat-core/figure_schema.json", "a");

    expect(changedFiles(built, builtSnapshot(root))).toEqual(["packages/ui/button.tsx"]);
    expect(changedFiles(started, startedSnapshot(root))).toEqual(["packages/chat-core/figure_schema.json"]);
  });
});
