import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  AUTH_CALLBACK_PATH, AUTH_PLANS_INTENT, postLoginDestination, rememberCallbackDestination,
} from "@/lib/auth/post-login-destination";
import { GET } from "@/app/auth/callback/route";

const fixture = vi.hoisted(() => ({
  exchange: vi.fn(),
  writeSessionCookie: vi.fn(),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => [], set: fixture.writeSessionCookie }),
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: (_url: string, _key: string, options: {
    cookies: { setAll: (items: Array<{ name: string; value: string }>) => void };
  }) => ({
    auth: { exchangeCodeForSession: async (code: string) => {
      const result = await fixture.exchange(code);
      if (result.data?.session) options.cookies.setAll([{ name: "sb-session-fixture", value: "session-fixture" }]);
      return result;
    } },
  }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  fixture.exchange.mockResolvedValue({
    data: {
      session: {},
      user: { app_metadata: { provider: "email" }, email_confirmed_at: "2026-11-20" },
      redirectType: null,
    },
    error: null,
  });
});

describe("Start AI Creator plans continuation", () => {
  it.each(["?next=/plans", "?next=%2Fplans"])("accepts a single exact /plans value: %s", (search) => {
    expect(postLoginDestination(search)).toBe("/plans");
  });

  it.each([
    "", "?next=", "?next=/settings", "?next=/plans/", "?next=/plans%3Ffoo%3D1",
    "?next=https://outside.example/plans", "?next=//outside.example/plans",
    "?next=%5C%5Coutside.example", "?next=%252Fplans",
    "?next=/plans&next=/plans", "?next=/plans&next=//outside.example", "?nExt=/plans",
  ])("falls back to dashboard for arbitrary, ambiguous or malformed next: %s", (search) => {
    expect(postLoginDestination(search)).toBe("/dashboard");
  });

  it("uses bounded path-only non-authentication markers and can clear stale intent", () => {
    const browser = { cookie: "" };
    vi.stubGlobal("document", browser);
    vi.stubGlobal("location", { protocol: "https:" });
    try {
      rememberCallbackDestination("signup");
      expect(browser.cookie).toBe(`${AUTH_PLANS_INTENT}=signup; Path=${AUTH_CALLBACK_PATH}; Max-Age=86400; SameSite=Lax; Secure`);
      rememberCallbackDestination("oauth");
      expect(browser.cookie).toBe(`${AUTH_PLANS_INTENT}=oauth; Path=${AUTH_CALLBACK_PATH}; Max-Age=600; SameSite=Lax; Secure`);
      rememberCallbackDestination(null);
      expect(browser.cookie).toBe(`${AUTH_PLANS_INTENT}=; Path=${AUTH_CALLBACK_PATH}; Max-Age=0; SameSite=Lax; Secure`);
    } finally { vi.unstubAllGlobals(); }
  });

  it.each(["signup", "oauth"])("sends a successful marked %s exchange to plans once and retains session cookie writes", async (intent) => {
    const response = await callback(intent);
    expect(response.headers.get("location")).toBe("https://app.example/plans");
    expect(fixture.exchange).toHaveBeenCalledExactlyOnceWith("fixture-code");
    expect(fixture.writeSessionCookie).toHaveBeenCalledWith("sb-session-fixture", "session-fixture", undefined);
    expect(response.cookies.get(AUTH_PLANS_INTENT)).toMatchObject({
      path: AUTH_CALLBACK_PATH, maxAge: 0, sameSite: "lax", secure: true,
    });
  });

  it("uses the dashboard for normal callbacks and ignores forged next parameters", async () => {
    expect((await callback(null, "?code=fixture-code&next=//outside.example")).headers.get("location"))
      .toBe("https://app.example/dashboard");
    expect((await callback("unrecognized")).headers.get("location")).toBe("https://app.example/dashboard");
  });

  it.each(["signup", "oauth"])("does not let stale %s intent divert password recovery", async (intent) => {
    fixture.exchange.mockResolvedValue({ data: { session: {}, redirectType: "recovery" }, error: null });
    expect((await callback(intent)).headers.get("location")).toBe("https://app.example/dashboard");
  });

  it("does not apply signup intent to a Google or unconfirmed user", async () => {
    fixture.exchange.mockResolvedValueOnce({
      data: { session: {}, user: { app_metadata: { provider: "google" }, email_confirmed_at: "2026-11-20" } }, error: null,
    }).mockResolvedValueOnce({
      data: { session: {}, user: { app_metadata: { provider: "email" }, email_confirmed_at: null } }, error: null,
    });
    for (let i = 0; i < 2; i++)
      expect((await callback("signup")).headers.get("location")).toBe("https://app.example/dashboard");
  });

  it("cannot skip failed or cross-browser PKCE exchange, and does not set a session", async () => {
    fixture.exchange.mockResolvedValue({ data: { session: null }, error: { message: "invalid code/verifier fixture" } });
    expect((await callback("signup")).headers.get("location")).toBe("https://app.example/dashboard");
    expect(fixture.writeSessionCookie).not.toHaveBeenCalled();
  });

  it("does not exchange a missing code or consume a delayed signup intent on a direct callback GET", async () => {
    const response = await callback("signup", "");
    expect(response.headers.get("location")).toBe("https://app.example/dashboard");
    expect(fixture.exchange).not.toHaveBeenCalled();
    expect(response.cookies.get(AUTH_PLANS_INTENT)).toBeUndefined();
  });
});

function callback(intent: string | null, search = "?code=fixture-code") {
  return GET(new NextRequest(`https://app.example${AUTH_CALLBACK_PATH}${search}`, {
    headers: intent ? { cookie: `${AUTH_PLANS_INTENT}=${intent}` } : undefined,
  }));
}
