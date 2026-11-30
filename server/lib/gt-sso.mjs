import { ApiError } from "./http.mjs";
export const providerConfig = (env) => {
  if (
    env.GT_MEMBER_SSO_ENABLED !== "true" ||
    !/^custom:[a-z0-9-]{2,40}$/.test(env.GT_MEMBER_SSO_PROVIDER || "") ||
    !env.SUPABASE_URL ||
    !env.SUPABASE_PUBLISHABLE_KEY
  )
    return null;
  let u;
  try {
    u = new URL(env.SUPABASE_URL);
  } catch {
    return null;
  }
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.pathname !== "/" ||
    u.search ||
    u.hash
  )
    return null;
  return {
    url: u.origin,
    key: env.SUPABASE_PUBLISHABLE_KEY,
    provider: env.GT_MEMBER_SSO_PROVIDER,
  };
};
export function verifiedGtIdentity(user, provider, startedAt) {
  const identities =
    user?.identities?.filter((i) => i.provider === provider) || [];
  if (
    identities.length !== 1 ||
    !user.email_confirmed_at ||
    !user.email?.toLowerCase().endsWith("@gatech.edu")
  )
    throw new ApiError(
      403,
      "MEMBERSHIP_REQUIRED",
      "Use your verified Georgia Tech account.",
    );
  const i = identities[0],
    d = i.identity_data,
    signedInAt = Date.parse(user.last_sign_in_at || ""),
    issuedAt = typeof d?.iat === "number" ? d.iat * 1000 : NaN,
    latest = Date.now() + 10000;
  // Supabase may retain an identity row's original last_sign_in_at on repeat
  // login. Require both its server-owned account sign-in and the selected
  // provider's verified token issuance to be fresh for this browser-bound flow.
  if (
    d?.email_verified !== true ||
    d.email?.trim().toLowerCase() !== user.email.trim().toLowerCase() ||
    typeof i.id !== "string" ||
    !i.id.trim() ||
    !Number.isFinite(startedAt) ||
    startedAt > latest ||
    !Number.isFinite(signedInAt) ||
    signedInAt < startedAt - 10000 ||
    signedInAt > latest ||
    !Number.isFinite(issuedAt) ||
    issuedAt < startedAt - 10000 ||
    issuedAt > latest
  )
    throw new ApiError(
      403,
      "MEMBERSHIP_REQUIRED",
      "Your campus identity could not be verified.",
    );
  return {
    email: d.email.trim().toLowerCase(),
    subject: provider + ":" + i.id,
  };
}
