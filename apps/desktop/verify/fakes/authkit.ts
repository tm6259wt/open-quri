// WorkOS AuthKit の代わり（Device Authorization Flow・更新・取り消し）。承認は人の代わりに approve で行う
export const AUTHKIT_DOMAIN = "auth.quri.invalid";
const ACCESS_TOKEN_PREFIX = "verify-access-";

interface Device {
  deviceCode: string;
  approved: boolean;
}

const json = (body: unknown, status = 200) => Response.json(body, { status });

export class FakeAuthKit {
  // 押し直すと新しいコードになる。承認できるのは、最後に始めたログインだけ
  private device: Device | null = null;
  private issued = 0;

  approve(): void {
    if (!this.device) throw new Error("待っている Quri のログインがありません");
    this.device.approved = true;
  }

  accepts(authorization: string | null): boolean {
    return authorization?.startsWith(`Bearer ${ACCESS_TOKEN_PREFIX}`) ?? false;
  }

  async handle(request: Request, pathname: string): Promise<Response> {
    const params = new URLSearchParams(await request.text());
    switch (pathname) {
      case "/oauth2/device_authorization": {
        const number = ++this.issued;
        const userCode = `TEST-${String(number).padStart(4, "0")}`;
        this.device = { deviceCode: `device-${number}`, approved: false };
        return json({
          device_code: this.device.deviceCode,
          user_code: userCode,
          verification_uri_complete: `https://${AUTHKIT_DOMAIN}/device?user_code=${userCode}`,
          interval: 1,
          expires_in: 300,
        });
      }
      case "/oauth2/token":
        if (params.get("grant_type") === "refresh_token") return this.tokens();
        if (params.get("device_code") !== this.device?.deviceCode) return json({ error: "expired_token" }, 400);
        if (!this.device?.approved) return json({ error: "authorization_pending" }, 400);
        this.device = null;
        return this.tokens();
      case "/oauth2/revoke":
        return new Response(null, { status: 200 });
      default:
        return json({ error: "not_found" }, 404);
    }
  }

  private tokens(): Response {
    const number = ++this.issued;
    return json({
      access_token: `${ACCESS_TOKEN_PREFIX}${number}`,
      refresh_token: `verify-refresh-${number}`,
      expires_in: 300,
    });
  }
}
