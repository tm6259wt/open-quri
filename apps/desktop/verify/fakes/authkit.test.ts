import { describe, expect, it } from "vitest";
import { FakeAuthKit } from "./authkit.ts";

async function post(authkit: FakeAuthKit, pathname: string, params: Record<string, string> = {}) {
  const request = new Request("http://fakes", { method: "POST", body: new URLSearchParams(params) });
  const response = await authkit.handle(request, pathname);
  return (await response.json()) as Record<string, string>;
}

const token = (authkit: FakeAuthKit, device_code: string) => post(authkit, "/oauth2/token", { device_code });

describe("AuthKit の代わり", () => {
  it("承認するまでは待たせ、承認したら API が受け付けるトークンを返す", async () => {
    const authkit = new FakeAuthKit();
    const { device_code } = await post(authkit, "/oauth2/device_authorization");
    expect(await token(authkit, device_code)).toEqual({ error: "authorization_pending" });

    authkit.approve();
    const { access_token } = await token(authkit, device_code);

    expect(authkit.accepts(`Bearer ${access_token}`)).toBe(true);
  });

  it("押し直したら、前のコードではログインできない", async () => {
    const authkit = new FakeAuthKit();
    const first = await post(authkit, "/oauth2/device_authorization");
    await post(authkit, "/oauth2/device_authorization");
    authkit.approve();

    expect(await token(authkit, first.device_code)).toEqual({ error: "expired_token" });
  });

  it("ログインを始めていなければ承認できない", () => {
    expect(() => new FakeAuthKit().approve()).toThrow("待っている Quri のログインがありません");
  });

  it("ほかで発行されたトークンや、トークンのない要求は受け付けない", () => {
    const authkit = new FakeAuthKit();
    expect(authkit.accepts("Bearer other")).toBe(false);
    expect(authkit.accepts(null)).toBe(false);
  });
});
