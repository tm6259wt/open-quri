import { defineConfig } from "vitest/config";

// メインプロセスの部品（Electron は各テストで偽物に置き換える）と、動作確認で使う外のサービスの代わりのテスト
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "verify/**/*.test.ts"],
  },
});
