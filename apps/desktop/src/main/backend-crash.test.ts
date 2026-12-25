// バックエンドの子プロセスが落ちたときのテスト。Python の代わりのプログラムを、本物の子プロセスとして動かす
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { isPackaged: true } }));

const { Backend } = await import("./backend");

const FAKE_BACKEND = `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync("starts", "x");
if (fs.existsSync("fail-to-start")) process.exit(1);
const send = (message) => console.log(JSON.stringify(message));
const run = {
  pid: (id) => { send({ id, event: "status", pid: process.pid }); send({ id, event: "done" }); },
  wait: (id) => send({ id, event: "waiting" }),
  crash: () => process.exit(1),
  check: () => send({ event: "slide_check", request_id: "s1", markdown: "# 題" }),
  slide_check_result: () => fs.appendFileSync("results", String(process.pid)),
};
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  run[method](id);
});
`;

describe("Backend", () => {
  let dir: string;
  let command: string;
  let backend: InstanceType<typeof Backend>;
  const onSlideCheck = vi.fn();
  const starts = () => fs.readFileSync(path.join(dir, "starts"), "utf8").length;
  const pid = async () => (await backend.call("pid"))?.pid;

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    onSlideCheck.mockReset();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "quri-backend-"));
    command = path.join(dir, "python", "bin", "python3");
    fs.mkdirSync(path.dirname(command), { recursive: true });
    fs.writeFileSync(command, FAKE_BACKEND, { mode: 0o700 });
    Object.defineProperty(process, "resourcesPath", { value: dir, configurable: true });
  });

  afterEach(() => {
    backend.stop();
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function start(): void {
    backend = new Backend({
      onCloudGet: vi.fn(),
      onSlideCheck,
      onHtmlCheck: vi.fn(),
      onOpenUrl: vi.fn(),
    });
  }

  it("落ちたら、待っている要求をすべてエラーで終わらせる", async () => {
    start();
    const waiting = [backend.call("wait"), backend.call("wait")];

    backend.request("crash", {});

    for (const call of waiting) await expect(call).rejects.toThrow("もう一度お試しください");
  });

  it("落ちたあとの次の要求で起動し直し、応答を返す", async () => {
    start();
    const before = await pid();
    await expect(backend.call("crash")).rejects.toThrow();

    const after = await pid();

    expect(after).toEqual(expect.any(Number));
    expect(after).not.toBe(before);
    expect(starts()).toBe(2);
  });

  it("起動のたびに落ちるときは、要求のたびに 1 回だけ起動し、要求がなければ起動し直さない", async () => {
    fs.writeFileSync(path.join(dir, "fail-to-start"), "");
    start();
    await expect(backend.call("pid")).rejects.toThrow();
    await expect(backend.call("pid")).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(starts()).toBe(2);

    fs.rmSync(path.join(dir, "fail-to-start"));

    await expect(pid()).resolves.toEqual(expect.any(Number));
  });

  it("実行ファイルを起動できないときも、要求をエラーで終わらせる", async () => {
    fs.rmSync(command);
    start();

    await expect(backend.call("pid")).rejects.toThrow("もう一度お試しください");
  });

  it("落ちる前に頼まれた検査の結果を、起動し直したバックエンドには渡さない", async () => {
    start();
    backend.request("check", {});
    await vi.waitFor(() => expect(onSlideCheck).toHaveBeenCalledOnce());
    const [, reply] = onSlideCheck.mock.calls[0] as [unknown, (method: string, params: object) => void];
    await expect(backend.call("crash")).rejects.toThrow();
    await pid();

    reply("slide_check_result", { request_id: "s1", ok: true });
    await pid();

    expect(fs.existsSync(path.join(dir, "results"))).toBe(false);
  });

  it("検査の結果を、頼んだバックエンドに渡す", async () => {
    start();
    backend.request("check", {});
    await vi.waitFor(() => expect(onSlideCheck).toHaveBeenCalledOnce());
    const [, reply] = onSlideCheck.mock.calls[0] as [unknown, (method: string, params: object) => void];

    reply("slide_check_result", { request_id: "s1", ok: true });
    const current = await pid();

    expect(fs.readFileSync(path.join(dir, "results"), "utf8")).toBe(String(current));
  });

  it("アプリの終了で止めたあとの要求では、起動し直さない", async () => {
    start();
    await pid();
    backend.stop();

    await expect(backend.call("pid")).rejects.toThrow();

    expect(starts()).toBe(1);
  });
});
