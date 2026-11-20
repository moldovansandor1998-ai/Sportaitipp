export const PLANS_PATH = "/plans";
export const DASHBOARD_PATH = "/dashboard";
export const AUTH_CALLBACK_PATH = "/auth/callback";
export const AUTH_PLANS_INTENT = "start-ai-auth-plans";
const SIGNUP_INTENT_MAX_AGE = 24 * 60 * 60;
const OAUTH_INTENT_MAX_AGE = 10 * 60;

export type PostLoginDestination = typeof PLANS_PATH | typeof DASHBOARD_PATH;

/** Only the exact plan page can override the established dashboard default. */
export function postLoginDestination(search: string | URLSearchParams): PostLoginDestination {
  const next = new URLSearchParams(search).getAll("next");
  return next.length === 1 && next[0] === PLANS_PATH ? PLANS_PATH : DASHBOARD_PATH;
}

/** Non-authentication marker, scoped to the existing provider callback URL. */
export function rememberCallbackDestination(intent: "signup" | "oauth" | null) {
  const maxAge = intent === "signup" ? SIGNUP_INTENT_MAX_AGE : intent === "oauth" ? OAUTH_INTENT_MAX_AGE : 0;
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${AUTH_PLANS_INTENT}=${intent ?? ""}; Path=${AUTH_CALLBACK_PATH}; Max-Age=${maxAge}; SameSite=Lax${secure}`;
}
