// アプリの外のサービスの代わりを、1 つの手元の HTTP サーバーにまとめる
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { FakeAuthKit } from "./authkit.ts";
import { createCloud } from "./cloud.ts";
import { FakeOpenAI } from "./openai.ts";

export interface Fakes {
  url: string;
  authkit: FakeAuthKit;
  openai: FakeOpenAI;
  close(): Promise<void>;
}

async function toRequest(message: http.IncomingMessage, origin: string): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const chunk of message) chunks.push(chunk as Buffer);
  const headers = new Headers();
  for (const [name, value] of Object.entries(message.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return new Request(new URL(message.url ?? "/", origin), {
    method: message.method,
    headers,
    body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
  });
}

export async function startFakes(onModelRequest: (body: unknown) => void): Promise<Fakes> {
  const authkit = new FakeAuthKit();
  const openai = new FakeOpenAI(onModelRequest);
  const cloud = await createCloud();

  const route = (request: Request): Promise<Response> | Response => {
    const { pathname } = new URL(request.url);
    // hooks/ が、本来の宛先をこの 2 つの頭に付け替えて送ってくる
    if (pathname.startsWith("/authkit/")) return authkit.handle(request, pathname.slice("/authkit".length));
    if (pathname.startsWith("/openai/")) return openai.handle(request, pathname.slice("/openai".length));
    if (!authkit.accepts(request.headers.get("authorization"))) {
      return Response.json({ detail: "認証が必要です。" }, { status: 401 });
    }
    return cloud.handle(request);
  };

  let url = "";
  const server = http.createServer((message, reply) => {
    void (async () => {
      const response = await route(await toRequest(message, url));
      reply.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) Readable.fromWeb(response.body as NodeReadableStream).pipe(reply);
      else reply.end();
    })().catch((error: unknown) => {
      console.error("[fakes]", error);
      if (!reply.headersSent) reply.writeHead(500);
      reply.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    authkit,
    openai,
    close: async () => {
      server.closeAllConnections();
      server.close();
      await cloud.close();
    },
  };
}
