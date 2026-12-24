import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { FakeOpenAI, type ModelReply, parseModelReply, responseEvents } from "./openai.ts";

const ask = (openai: FakeOpenAI) =>
  openai
    .handle(
      new Request("http://fakes/openai/v1/responses", { method: "POST", body: JSON.stringify({ model: "m" }) }),
      "/v1/responses",
    )
    .then((response) => response.text());

describe("モデルの回答の代わり", () => {
  it("足した回答を順に返し、なくなったら固定の文を返す", async () => {
    const openai = new FakeOpenAI(() => undefined);
    openai.enqueue([{ type: "text", text: "一つめ" }]);
    openai.enqueue([{ type: "text", text: "二つめ" }]);

    expect(await ask(openai)).toContain("一つめ");
    expect(await ask(openai)).toContain("二つめ");
    expect(await ask(openai)).toContain("動作確認用の固定の回答です。");
  });

  it("モデルに届いた要求の本文を知らせる", async () => {
    const requests: unknown[] = [];
    await ask(new FakeOpenAI((body) => requests.push(body)));

    expect(requests).toEqual([{ model: "m" }]);
  });

  it("ツールの呼び出しは、引数を JSON の文字にして完了の応答にも載せる", () => {
    const reply: ModelReply = [{ type: "tool_call", name: "write", arguments: { title: "題" } }];
    const events = [...responseEvents(reply, 1, "m")];

    expect(events.at(-1)).toMatchObject({
      type: "response.completed",
      response: { output: [{ type: "function_call", name: "write", arguments: '{"title":"題"}' }] },
    });
  });

  it("文を区切って送った差分をつなぐと、絵文字を壊さず元の文に戻る", () => {
    const text = "あいうえおかきくけこさ🎉しすせそ";
    const deltas = [...responseEvents([{ type: "text", text }], 1, "m")]
      .filter((event) => event.type === "response.output_text.delta")
      .map((event) => event.delta);

    expect(deltas.length).toBeGreaterThan(1);
    expect(deltas.join("")).toBe(text);
  });
});

describe("回答の指定の読み取り", () => {
  it.each(["[]", "{}", "[null]", '[{"type":"text"}]', '[{"type":"tool_call","name":"write"}]'])(
    "形の違う指定 %s を断る",
    (text) => {
      expect(() => parseModelReply(text)).toThrow("の形で渡してください");
    },
  );
});

describe("サインイン画面での許可", () => {
  it("受け口がまだ開いていなければ、開くまで待って通知する", async () => {
    const received: string[] = [];
    const server = http.createServer((request, response) => {
      received.push(request.url ?? "");
      response.end();
    });
    const listen = (port: number) => new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    await listen(0);
    const { port } = server.address() as AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    const signIn = new URL("https://auth.openai.com/api/accounts/authorize");
    signIn.searchParams.set("redirect_uri", `http://127.0.0.1:${port}/auth/callback`);
    signIn.searchParams.set("state", "s1");

    const finished = new FakeOpenAI(() => undefined).finishSignIn(signIn, "approve");
    await new Promise((resolve) => setTimeout(resolve, 150));
    await listen(port);
    await finished;
    server.close();

    expect(received).toHaveLength(1);
    expect(received[0]).toContain("/auth/callback?state=s1&code=");
  });
});
