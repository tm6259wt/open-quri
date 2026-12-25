// バックエンドの起動のテスト（Electron と子のプロセスの起動は偽物に置き換える）
import { EventEmitter } from "node:events";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawn = vi.fn(() =>
  Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  }),
);
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("electron", () => ({ app: { isPackaged: true } }));

const { Backend } = await import("./backend");

const RESOURCES = path.join("app", "resources");
const callbacks = {
  onCloudGet: vi.fn(),
  onSlideCheck: vi.fn(),
  onHtmlCheck: vi.fn(),
  onOpenUrl: vi.fn(),
  onExit: vi.fn(),
};

const realPlatform = process.platform;

function startOn(platform: NodeJS.Platform) {
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
  new Backend(callbacks);
  return spawn.mock.lastCall as unknown as [string, string[], { windowsHide?: boolean }];
}

beforeEach(() => {
  Object.defineProperty(process, "resourcesPath", { value: RESOURCES, configurable: true });
});

afterEach(() => {
  Object.defineProperty(process, "platform", { value: realPlatform, configurable: true });
  spawn.mockClear();
});

describe("配布用のアプリのバックエンドの起動", () => {
  it("Windows では、同梱した python.exe をコンソールのウィンドウを開かずに起動する", () => {
    const [command, , options] = startOn("win32");

    expect(command).toBe(path.join(RESOURCES, "python", "python.exe"));
    expect(options.windowsHide).toBe(true);
  });

  it("mac では、同梱した bin/python3 を起動する", () => {
    const [command] = startOn("darwin");

    expect(command).toBe(path.join(RESOURCES, "python", "bin", "python3"));
  });
});
