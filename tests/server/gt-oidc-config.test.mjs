import { describe, it, expect } from "vitest";
import { gtOidcTest, gtOidcProduction, validateGtDiscovery, validateGtSigningKeys } from "../../scripts/lib/gt-oidc.mjs";
const discovery = (profile = gtOidcTest) => ({
  issuer: profile.issuer,
  authorization_endpoint: profile.issuer + "/oidcAuthorize",
  token_endpoint: profile.issuer + "/oidcAccessToken",
  userinfo_endpoint: profile.issuer + "/oidcProfile",
  jwks_uri: profile.issuer + "/jwks",
  scopes_supported: ["openid", "profile", "email"],
  response_types_supported: ["code"], grant_types_supported: ["authorization_code"],
  code_challenge_methods_supported: ["S256"],
  id_token_signing_alg_values_supported: ["RS256"],
  token_endpoint_auth_methods_supported: ["client_secret_basic"],
  claims_supported: ["sub", "email", "email_verified"],
});
describe("GT metadata preflight", () => {
  it("accepts the pinned test issuer and required protocol support", () => {
    expect(validateGtDiscovery(discovery())).toBe(true);
  });
  it("pins production separately and rejects cross-environment metadata", () => {
    expect(validateGtDiscovery(discovery(gtOidcProduction), gtOidcProduction)).toBe(true);
    expect(() => validateGtDiscovery(discovery(), gtOidcProduction)).toThrow();
    expect(() => validateGtDiscovery(discovery(gtOidcProduction), gtOidcTest)).toThrow();
    expect(() => validateGtDiscovery(discovery(), { ...gtOidcTest })).toThrow();
    expect(() => validateGtDiscovery({ ...discovery(gtOidcProduction), token_endpoint: gtOidcTest.issuer + "/oidcAccessToken" }, gtOidcProduction)).toThrow();
    expect(gtOidcProduction).toMatchObject({ enabled: false, pkce_enabled: true, skip_nonce_check: false, email_optional: false });
  });
  it.each([
    { issuer: "https://other.test" }, { jwks_uri: "https://other.test/jwks" },
    { token_endpoint: "http://sso-upgrade.a.iam.gatech.edu/token" },
    { code_challenge_methods_supported: ["plain"] },
    { id_token_signing_alg_values_supported: ["none"] },
    { claims_supported: ["sub", "email"] }, { scopes_supported: ["openid"] },
    { response_types_supported: ["token"] },
  ])("rejects changed or insufficient metadata %j", (override) => {
    expect(() => validateGtDiscovery({ ...discovery(), ...override })).toThrow();
  });
  it("rejects empty and private signing-key documents", () => {
    expect(() => validateGtSigningKeys({ keys: [] })).toThrow();
    expect(() => validateGtSigningKeys({ keys: [{ kty: "RSA", use: "sig", kid: "test", n: "test", e: "AQAB", d: "private" }] })).toThrow();
  });
  it("keeps the provider disabled with nonce, PKCE and email verification required", () => {
    expect(gtOidcTest).toMatchObject({ enabled: false, pkce_enabled: true, skip_nonce_check: false, email_optional: false });
    expect(gtOidcTest).not.toHaveProperty("client_secret");
  });
});
