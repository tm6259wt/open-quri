// ChatGPT のサインイン（auth.openai.com）と回答のモデル（api.openai.com の Responses API）の代わり
import { setTimeout as sleep } from "node:timers/promises";

export type ModelOutput =
  | { type: "text"; text: string }
  | { type: "tool_call"; name: string; arguments: Record<string, unknown> };

/** モデルへの 1 回の要求に返すもの */
export type ModelReply = ModelOutput[];

const DEFAULT_REPLY: ModelReply = [{ type: "text", text: "動作確認用の固定の回答です。" }];
const CLIENT_ID = "verify-chatgpt-client";
const PLAN_USAGE_SCOPE = "chatgpt.tokens.use.direct";
const CALLBACK_ATTEMPTS = 50;
const CALLBACK_INTERVAL_MS = 100;
const DELTA_LENGTH = 12;
const DELTA_INTERVAL_MS = 15;

export function parseModelReply(text: string): ModelReply {
  const value: unknown = JSON.parse(text);
  const valid =
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((output: Partial<Record<string, unknown>> | null) => {
      if (output?.type === "text") return typeof output.text === "string";
      if (output?.type !== "tool_call" || typeof output.name !== "string") return false;
      return typeof output.arguments === "object" && output.arguments !== null;
    });
  if (!valid) {
    throw new Error(
      '回答は [{"type":"text","text":"…"}] か [{"type":"tool_call","name":"…","arguments":{…}}] の形で渡してください',
    );
  }
  return value as ModelReply;
}

function idToken(nonce: string): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = {
    iss: "https://auth.openai.com",
    aud: CLIENT_ID,
    sub: "verify-user",
    nonce,
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  return `${encode({ alg: "none" })}.${encode(claims)}.`;
}

function* deltas(text: string): Generator<string> {
  const characters = Array.from(text);
  for (let i = 0; i < characters.length; i += DELTA_LENGTH) {
    yield characters.slice(i, i + DELTA_LENGTH).join("");
  }
}

/** Responses API のストリームのイベントを、届く順に並べる */
export function* responseEvents(
  reply: ModelReply,
  responseNumber: number,
  model: string,
): Generator<{ type: string } & Record<string, unknown>> {
  let sequence = 0;
  const event = (type: string, body: object) => ({ type, sequence_number: sequence++, ...body });
  const response = (status: string, output: object[], usage: object | null) => ({
    id: `resp_${responseNumber}`,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    status,
    model,
    output,
    usage,
    parallel_tool_calls: true,
    tool_choice: "auto",
    tools: [],
  });
  yield event("response.created", { response: response("in_progress", [], null) });
  const items: object[] = [];
  for (const [output_index, output] of reply.entries()) {
    const item_id = `item_${responseNumber}_${output_index}`;
    if (output.type === "text") {
      const position = { item_id, output_index, content_index: 0 };
      const message = { id: item_id, type: "message", role: "assistant" };
      const part = { type: "output_text", text: "", annotations: [] };
      yield event("response.output_item.added", { output_index, item: { ...message, status: "in_progress", content: [] } });
      yield event("response.content_part.added", { ...position, part });
      for (const delta of deltas(output.text)) {
        yield event("response.output_text.delta", { ...position, delta, logprobs: [] });
      }
      const donePart = { ...part, text: output.text };
      yield event("response.output_text.done", { ...position, text: output.text, logprobs: [] });
      yield event("response.content_part.done", { ...position, part: donePart });
      const item = { ...message, status: "completed", content: [donePart] };
      yield event("response.output_item.done", { output_index, item });
      items.push(item);
    } else {
      const args = JSON.stringify(output.arguments);
      const call = { id: item_id, type: "function_call", call_id: `call_${responseNumber}_${output_index}`, name: output.name };
      yield event("response.output_item.added", { output_index, item: { ...call, status: "in_progress", arguments: "" } });
      yield event("response.function_call_arguments.delta", { item_id, output_index, delta: args });
      yield event("response.function_call_arguments.done", { item_id, output_index, name: output.name, arguments: args });
      const item = { ...call, status: "completed", arguments: args };
      yield event("response.output_item.done", { output_index, item });
      items.push(item);
    }
  }
  const usage = {
    input_tokens: 1,
    input_tokens_details: { cached_tokens: 0 },
    output_tokens: 1,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: 2,
  };
  yield event("response.completed", { response: response("completed", items, usage) });
}

export class FakeOpenAI {
  private readonly replies: ModelReply[] = [];
  private readonly nonces = new Map<string, string>();
  private readonly onModelRequest: (body: unknown) => void;
  private count = 0;

  constructor(onModelRequest: (body: unknown) => void) {
    this.onModelRequest = onModelRequest;
  }

  /** モデルへの次の要求に返すものを足す。足したものがなくなったら、固定の文を返す */
  enqueue(reply: ModelReply): void {
    this.replies.push(reply);
  }

  /** 開いたサインイン画面（signIn）で許可した・拒んだときと同じ通知を、バックエンドの受け口へ送る */
  async finishSignIn({ searchParams }: URL, decision: "approve" | "deny"): Promise<void> {
    const callback = new URL(searchParams.get("redirect_uri") ?? "");
    callback.searchParams.set("state", searchParams.get("state") ?? "");
    if (decision === "approve") {
      const code = `code-${++this.count}`;
      this.nonces.set(code, searchParams.get("nonce") ?? "");
      callback.searchParams.set("code", code);
      callback.searchParams.set("client_id", CLIENT_ID);
    } else {
      callback.searchParams.set("error", "access_denied");
    }
    // バックエンドは、サインイン画面を開かせたあとに受け口を開く。人が許可するより早く送るので、開くまで待つ
    for (let attempt = 1; ; attempt++) {
      try {
        await fetch(callback);
        return;
      } catch (error) {
        if (attempt === CALLBACK_ATTEMPTS) {
          throw new Error("バックエンドがサインインの通知を受け取れませんでした", { cause: error });
        }
        await sleep(CALLBACK_INTERVAL_MS);
      }
    }
  }

  async handle(request: Request, pathname: string): Promise<Response> {
    if (pathname === "/api/accounts/oauth/token") return this.token(new URLSearchParams(await request.text()));
    if (pathname === "/v1/responses") return this.respond((await request.json()) as { model: string });
    return Response.json({ error: { message: `動作確認用の OpenAI にない要求です: ${pathname}` } }, { status: 404 });
  }

  private token(params: URLSearchParams): Response {
    const number = ++this.count;
    const nonce = this.nonces.get(params.get("code") ?? "");
    return Response.json({
      access_token: `verify-chatgpt-access-${number}`,
      refresh_token: `verify-chatgpt-refresh-${number}`,
      scope: `openid offline_access ${PLAN_USAGE_SCOPE}`,
      // 更新のときは ID トークンを返さない（nonce はサインインのときだけ確かめられる）
      ...(nonce === undefined ? {} : { id_token: idToken(nonce) }),
    });
  }

  private respond(body: { model: string }): Response {
    this.onModelRequest(body);
    const events = responseEvents(this.replies.shift() ?? DEFAULT_REPLY, ++this.count, body.model);
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = events.next();
        if (next.done) {
          controller.close();
          return;
        }
        controller.enqueue(encoder.encode(`event: ${next.value.type}\ndata: ${JSON.stringify(next.value)}\n\n`));
        await sleep(DELTA_INTERVAL_MS);
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  }
}
