import {
  gtOidcTest, gtOidcProduction, gtProviderCallback, gtApplicationCallbacks,
  validateGtDiscovery, validateGtSigningKeys,
} from "./lib/gt-oidc.mjs";

// Read-only preflight. Does not create a provider, enable login or print secrets.
async function publicJson(url) {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error(`GT metadata returned HTTP ${response.status}`);
  return response.json();
}
try {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && !["--test", "--production"].includes(args[0]))) {
    throw new Error("Usage: node scripts/check-gt-sso.mjs [--production|--test]");
  }
  const production = args[0] !== "--test";
  const profile = production ? gtOidcProduction : gtOidcTest;
  const discovery = await publicJson(profile.discovery_url);
  validateGtDiscovery(discovery, profile);
  validateGtSigningKeys(await publicJson(discovery.jwks_uri));
  console.log(JSON.stringify({
    metadata: "verified",
    environment: production ? "GT production" : "GT sso-upgrade test instance",
    provider: profile,
    registerAtGt: gtProviderCallback,
    supabaseRedirectAllowlist: gtApplicationCallbacks,
    activation: "Metadata preflight only. Confirm hosted provider configuration and real sign-in acceptance before enabling member login; a metadata check alone does not establish login acceptance.",
  }, null, 2));
} catch (error) {
  console.error("GT SSO preflight failed:", error.message);
  process.exitCode = 1;
}
