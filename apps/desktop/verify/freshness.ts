// 動いているアプリが、いまのコードのものかを確かめる。読み込む前のファイルの様子を控えておき、いまの様子と比べる
import fs from "node:fs";
import path from "node:path";

/** ファイルのパス（リポジトリのルートから）と、更新時刻・大きさ */
export type Snapshot = Record<string, string>;

// アプリの動きに関わらないもの。依存とビルドの結果は、もとのファイルかロックファイルが変わらないかぎり見なくてよい
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  "coverage",
  "test",
  "tests",
  "mocks",
  "eslint-config",
  "ast-grep-rules",
  "ruff-config",
]);
const SKIPPED_NAMES = new Set(["eslint.config.js", "eslint.config.mjs", "eslint-suppressions.json", "vitest.config.ts"]);
const SKIPPED_SUFFIX = /\.(md|pyc|(test|stories|fixtures)\.[jt]sx?)$/;

// ビルドのときに読む場所と、起動のときに読む場所
const BUILT = [
  "pnpm-lock.yaml",
  "apps/desktop/package.json",
  "apps/desktop/scripts/copy-static.mjs",
  "apps/desktop/src",
  "apps/desktop/tsconfig.base.json",
  "apps/desktop/tsconfig.main.json",
  "apps/desktop/tsconfig.renderer.json",
  // Vite は設定や環境変数のファイルを名前で探して読む。あとから増えた分にも気づけるよう、フォルダごと見る
  "apps/learning-app",
  "packages",
];
const STARTED = [
  "pyproject.toml",
  "uv.lock",
  "apps/demo-api/src",
  "apps/desktop/backend/pyproject.toml",
  "apps/desktop/backend/src",
  "apps/desktop/integration/pages/exit-on-uncaught.cjs",
  "apps/desktop/verify",
  "apps/learning-app/src/mocks",
  "packages",
];

function isSkippedFile(file: string): boolean {
  return SKIPPED_NAMES.has(path.basename(file)) || SKIPPED_SUFFIX.test(file);
}

function isSkippedEntry(name: string): boolean {
  return SKIPPED_DIRECTORIES.has(name) || (name.startsWith(".") && !name.startsWith(".env"));
}

function filesUnder(root: string, target: string): string[] {
  const stat = fs.statSync(path.join(root, target), { throwIfNoEntry: false });
  if (!stat) return [];
  if (stat.isFile()) return isSkippedFile(target) ? [] : [target];
  return fs
    .readdirSync(path.join(root, target))
    .filter((name) => !isSkippedEntry(name))
    .flatMap((name) => filesUnder(root, path.join(target, name)));
}

// packages/ には、画面の部品と Python のパッケージが並んでいる
function isPython(root: string, file: string): boolean {
  if (file.endsWith(".py")) return true;
  const [directory, name] = file.split(path.sep);
  return directory === "packages" && !fs.existsSync(path.join(root, directory, name, "package.json"));
}

function take(root: string, files: string[]): Snapshot {
  return Object.fromEntries(
    files.map((file) => {
      const { mtimeMs, size } = fs.statSync(path.join(root, file));
      return [file, `${mtimeMs}:${size}`];
    }),
  );
}

export function builtSnapshot(root: string): Snapshot {
  return take(root, BUILT.flatMap((target) => filesUnder(root, target)).filter((file) => !isPython(root, file)));
}

export function startedSnapshot(root: string): Snapshot {
  const files = STARTED.flatMap((target) => filesUnder(root, target));
  return take(root, files.filter((file) => !file.startsWith("packages") || isPython(root, file)));
}

/** 変わった・増えた・消えたファイル */
export function changedFiles(before: Snapshot, now: Snapshot): string[] {
  const all = new Set([...Object.keys(before), ...Object.keys(now)]);
  return [...all].filter((file) => before[file] !== now[file]).sort((a, b) => a.localeCompare(b));
}
