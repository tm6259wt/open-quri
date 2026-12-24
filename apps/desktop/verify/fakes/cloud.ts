// クラウドの Quri の API の代わり。learning-app の開発用のモック（MSW）を、そのまま HTTP で返す
import { createRequire } from "node:module";
import path from "node:path";
import { desktopDir } from "../paths.ts";

// vite と msw は learning-app の依存で、desktop からは型を読めない。使うものだけを書く
interface ViteServer {
  ssrLoadModule(id: string): Promise<unknown>;
  close(): Promise<void>;
}
interface Vite {
  createServer(config: object): Promise<ViteServer>;
}
interface Msw {
  getResponse(handlers: unknown[], request: Request, context: { baseUrl: string }): Promise<Response | undefined>;
}

export interface Cloud {
  handle(request: Request): Promise<Response>;
  close(): Promise<void>;
}

export async function createCloud(): Promise<Cloud> {
  const appDir = path.join(desktopDir, "../learning-app");
  // モックと同じ msw を使うよう、learning-app から探す
  const require = createRequire(path.join(appDir, "package.json"));
  const { createServer } = (await import(require.resolve("vite"))) as Vite;
  const vite = await createServer({
    root: appDir,
    configFile: false,
    resolve: { alias: { "@": path.join(appDir, "src") } },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: "custom",
    logLevel: "error",
  });
  const { handlers } = (await vite.ssrLoadModule("/src/mocks/handlers.ts")) as { handlers: unknown[] };
  const { getResponse } = (await vite.ssrLoadModule("msw")) as Msw;
  return {
    handle: async (request) => {
      const response = await getResponse(handlers, request, { baseUrl: new URL(request.url).origin });
      return response ?? Response.json({ detail: "動作確認用のクラウドにない要求です。" }, { status: 404 });
    },
    close: () => vite.close(),
  };
}
