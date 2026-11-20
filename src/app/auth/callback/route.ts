import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { AUTH_CALLBACK_PATH, AUTH_PLANS_INTENT, DASHBOARD_PATH, PLANS_PATH, type PostLoginDestination } from "@/lib/auth/post-login-destination";

// OAuth / e-mail-confirm visszahívás: kód cseréje sessionre,
// a session cookie-k createServerClient-en keresztül visszaírva.
export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get("code");
  let destination: PostLoginDestination = DASHBOARD_PATH;
  const plansIntent = req.cookies.get(AUTH_PLANS_INTENT)?.value;

  if (code) {
    const cookieStore = await cookies();
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll: () => cookieStore.getAll(),
          setAll: (toSet) => {
            toSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
          },
        },
      },
    );
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    // auth-js returns its PKCE recovery marker but does not expose it in the public type.
    const redirectType = "redirectType" in data ? data.redirectType : undefined;
    if (!error && data.session && redirectType !== "recovery") {
      const provider = data.user?.app_metadata.provider;
      const verifiedSignup = plansIntent === "signup" && provider === "email" && Boolean(data.user?.email_confirmed_at);
      const plansOAuth = plansIntent === "oauth";
      if (verifiedSignup || plansOAuth) destination = PLANS_PATH;
    }
  }
  const response = NextResponse.redirect(new URL(destination, req.url));
  if (code && plansIntent !== undefined) {
    response.cookies.set(AUTH_PLANS_INTENT, "", {
      path: AUTH_CALLBACK_PATH, maxAge: 0, sameSite: "lax", secure: req.nextUrl.protocol === "https:",
    });
  }
  return response;
}
