# Georgia Tech SSO configuration and remaining scope

## Workspace and Forms integration — 2026-11-30

Owner requested completing GT sign-in anywhere the website needs account login or campus verification. Added a shared provider verifier and an encrypted, short-lived, one-use flow for `/api/v1/sso/callback`. Supabase redirect allowlist now includes the exact `https://gdggt.dev/api/v1/sso/callback` as well as the existing leaderboard callback. No wildcard or client secret was added to browser code.

Workspace initiation still requires the chapter gate. Callback atomically rechecks the current gate, existing active account, lock/setup state and immutable subject binding; it never creates an account, changes email or grants a role. Existing-account email aliases can be connected explicitly from a currently authenticated My profile session with CSRF. Subsequent GT login uses that subject binding. Email changes clear that binding. Password login and password-confirmed sensitive actions remain available.

Forms adds **Georgia Tech sign-in** to Access mode. It stores verified access plus the optional `verification: campus` requirement, leaving existing published forms unchanged. GT proof is restricted to one form and published version, expires in at most eight hours, is revoked on replacement and is labelled Georgia Tech verified. Campus-only forms cannot mint email fallback links; uploads and final submission enforce the proof in the database. Public forms offer optional GT verification before answering; private invitations/unlisted links and chapter team permissions remain required. Original private response editing capabilities retain immutable respondent identity. Public registrations/contact/newsletter continue their existing eligibility and email-consent workflows rather than gaining an unnecessary account requirement.

Forward migration159 applied once through the hosted SQL editor after read-only absence verification; it is recorded as `202611300159_campus_sso`. Full isolated database and concurrency tests, 3,232 unit tests, typecheck/build/changed-file lint/secrets and four desktop/mobile browser cases pass. Combined commit d7e59b2 is deployed Ready in production (C3mVjUdAoqhRAALEn7LCFSFCFY6Y). Live workspace login matched the existing owner Super Admin account through the owner-confirmed GT alias binding; refresh and logout passed (anonymous401). Live public-form verification shows Georgia Tech verified and a read-only campus email, clears the capability from the URL, and does not issue a workspace session when signed out (401). No application or email was submitted/sent. Own test proofs were revoked. See private Deployment/campus-sso-20261130.json for exact evidence. Final acceptance notes remain local for the next source batch to avoid a docs-only deployment. No native iOS binary/source change in this website batch.

## Production activation — 2026-11-30

Jian confirmed the registration is in production and supplied `https://sso.gatech.edu/cas/oidc/.well-known`. Public metadata and RSA signing keys pass the protocol preflight. The exact issuer is `https://sso.gatech.edu/cas/oidc`; endpoints are pinned to that issuer. Updated the existing Supabase `custom:gatech` provider to these production URLs, retaining the saved client credentials, scopes, email requirement and existing callbacks. Reopened the provider and verified the saved URLs, then enabled it for acceptance.

Production authorization used the owner's existing campus browser session. Supabase PKCE code exchange and authenticated user verification both returned200; application verification passed with confirmed verified GT email, immutable subject and fresh account/provider timestamps. Saved client credentials and production callback work. The diagnostic session was revoked204 and its code/verifier/tokens removed. No member row, points or permissions were changed. Production member sign-in is now active in Ready deployment J1uBy7fjnHXDcFfR4rkyJKaJe4Jv (commit4721d9e), with GT_MEMBER_SSO_ENABLED=true. Full live desktop login matched the existing member, refresh preserved the session, and logout cleared both cookies without a navigation warning. Replayed revoked cookies fail403 with no private data; anonymous member access401, missing CSRF/cross-origin writes/unbound callback403. The public API reports ssoAvailable:true. Private test captures were deleted. Exact evidence is recorded privately in Deployment/production-sso-20261130/acceptance.json; installed iPhone/PWA context acceptance remains separate.

`node scripts/check-gt-sso.mjs` now defaults to production. Use `--test` explicitly for the former sso-upgrade instance. Both profiles remain disabled templates; the preflight never changes hosted settings. Automated checks reject mixed test/production endpoints. Admin/Forms SSO remains separate and is not enabled by member SSO.

## Previous test-instance work

GT IAM prepared the test registration under **SCTASK0363981**. Jian Wang supplied the `sso-upgrade` discovery URL; the client ID and secret arrived on 2026-11-21. Jian confirmed the test service ready on 2026-11-23, and real GT login plus the Supabase code exchange/user verification succeeded that day. Google sign-in is excluded.

## Test-instance preparation — 2026-11-18

The live discovery document and public signing keys were checked successfully. The exact public provider settings are in [scripts/lib/gt-oidc.mjs](../../scripts/lib/gt-oidc.mjs). Run `node scripts/check-gt-sso.mjs --test` from the repository root to recheck the pinned issuer, endpoints, code flow, S256 support, scopes, claims and public signing keys. This command is read-only and does not enable authentication.

| Setting | Value |
| --- | --- |
| Supabase custom provider identifier | `custom:gatech` |
| Type | OIDC |
| Issuer | `https://sso-upgrade.a.iam.gatech.edu/cas/oidc` |
| Discovery URL override | `https://sso-upgrade.a.iam.gatech.edu/cas/oidc/.well-known` |
| GT-registered callback | `https://gyzrciokgqwxjrlqrklz.supabase.co/auth/v1/callback` |
| Supabase redirect allowlist entry | `https://leaderboards.gdggt.dev/api/v1/rewards/callback` |
| Scopes | `openid profile email` |
| PKCE / nonce checks | Enabled / required |
| Email optional | No |
| Initial provider state | Disabled |

The discovery override matters: GT uses `.well-known`, rather than the conventional `.well-known/openid-configuration` suffix. Choose **Custom OAuth/OIDC provider** in Supabase Auth, not a Third-Party Auth JWT integration. The latter is a different feature. Do not add GTCustomScope, arbitrary attributes or extra acceptable client IDs for this flow.

Supabase performs the OIDC signature, issuer, audience, expiry and nonce verification. The application exchanges the browser-bound PKCE code on the server and fetches the authenticated Supabase user. It then requires a recent, verified `custom:gatech` identity and an active directory member before creating its separate member session. The explicit scopes are also included when initiating login.

### Hosted activation still required

1. Issued client credentials are now saved in Supabase Auth. Jian confirmed test IDP readiness on 2026-11-23, and authorization succeeded. Never store the secret in Git, browser code or public deployment variables.
2. In the correct Supabase project, create the disabled custom OIDC provider with the settings above and the issued credentials. Preserve existing Auth URL settings and add only the exact application callback to its redirect allowlist. Keep `GT_MEMBER_SSO_ENABLED=false` while preparing it.
3. For a controlled sign-in test, enable the provider and set `GT_MEMBER_SSO_ENABLED=true` with `GT_MEMBER_SSO_PROVIDER=custom:gatech` in the test deployment. Test real GT sign-in, verified email and immutable subject claims, active/nonmember rejection, expired/reused attempts, sign-out and browser/PWA contexts. Revert the flag if testing fails. The mocked route tests and metadata preflight do not establish institutional sign-in acceptance.
4. This test issuer is not a production IAM registration. Obtain and validate the production configuration and repeat real sign-in acceptance before enabling campus-wide access.

After the owner signed in as `gdg@gatech.edu` on 2026-11-18, the exact leaderboard application callback above was added to Supabase's Auth redirect allowlist and verified after navigation. Supabase's provider creation screen also confirmed the provider callback sent to Jian. No custom provider was created and no sign-in flag enabled; IAM credentials remain pending. The existing Site URL and other Auth settings were preserved. Website preparation commit `941e87d` is deployed.

Reference: [Supabase custom OAuth/OIDC providers](https://supabase.com/docs/guides/auth/custom-oauth-providers). No reply to the IAM ticket was sent.

## Issued credentials configured — 2026-11-21

Created `custom:gatech` in the chapter Supabase project using the credentials Jian supplied, then disabled the provider pending IAM readiness. Reopened the saved provider after reloading and verified its OIDC type, exact test issuer/discovery override, `openid profile email` scopes and required email. The creation UI initially enables new providers; the provider was immediately disabled, and the website flag stayed off throughout. The live leaderboard API still reports `ssoAvailable: false`. No campus authentication was attempted, and no website push or iOS build was triggered. No client secret or client ID is retained in repository documentation. Include these operational notes with the next real change rather than deploying only documentation.

## Controlled authorization attempt — 2026-11-21

At the owner's request, briefly enabled the saved test provider and initiated one authorization-code flow through Supabase with S256 PKCE and the existing callback. GT's authorization endpoint returned **Application Login Failure: The application you attempted to authenticate to is not authorized to use CAS.** This occurred before the user login form. Verified that the outgoing client ID matched Jian's issued ID, `redirect_uri` was the Supabase callback above, and scopes were `openid profile email`. This does not test the client secret/token exchange or establish the exact missing IDP-side setting. Restored the provider to disabled; the website flag remained off. Wait for IAM to authorize this client/callback on `sso-upgrade`, then repeat the real sign-in test. No deployment or iOS build.

## Real GT login accepted — 2026-11-23

Jian confirmed `sso-upgrade` ready. Enabled the saved provider for a controlled PKCE authorization attempt. The owner completed GT login and returned to the configured leaderboard callback with a code. The server-side Supabase PKCE exchange and authenticated `/auth/v1/user` request both returned200. The campus provider returned a confirmed GT email, `email_verified:true`, immutable subject and current sign-in timestamp. The live member record already uses that verified campus email, so no member change, duplicate or alias mapping is needed. The owner explicitly confirmed that the username address and named email alias belong to the same GT account; do not ask them to reconfirm this. Exact identifiers are in the private operational acceptance record, not this public repository.

Corrected the application identity check to read Supabase's provider subject from identity `id`, not its database column name `provider_id` or the separate identity row UUID `identity_id`. Mocked callback and negative subject tests cover the actual wire format. Full 280-file /3,191-test suite passes, alongside typecheck, changed-file lint, production build and secret scan. No authorization or verified-email checks were weakened.

This was provider/token acceptance, not a full deployed website member-session test: public `GT_MEMBER_SSO_ENABLED` stayed off throughout. Restored the hosted provider to disabled, revoked the temporary Supabase test session and deleted temporary verifier/tokens. No member data or permissions changed. Obtain the production IAM configuration and complete real website/PWA session testing before campus-wide activation.

## Full website-session investigation — 2026-11-23

The owner requested the deployed member-session test. Temporarily enabled the test provider and the website flag on the existing production host. The first full return failed the application's freshness check: a direct authenticated Supabase user response showed fresh server `user.last_sign_in_at` and provider-verified `identity_data.iat`, but the identity row's `last_sign_in_at` remained at its original creation sign-in. The separate diagnostic session was revoked (204) and its verifier/tokens deleted.

The callback now requires both the server-owned account sign-in and selected provider's verified token issuance to be current for the PKCE flow, within ten seconds of allowed clock skew. Missing, stale, malformed and future timestamps are rejected; mutable user metadata is not trusted. The unchanged exact-provider, confirmed-email, immutable-subject and active-member checks still apply. Returning-identity and negative timestamp tests cover the real wire behavior. The sign-in button also avoids registering its intentional redirect as an unsaved member write; authenticated writes retain navigation protection.

Deployed the fixes and completed real GT member login twice without the sign-in warning. Both used the same existing active member; no duplicate or membership edit. Refresh preserved the session, authenticated member reads returned200/no-store, and both member cookies were Secure/HttpOnly/SameSite=Lax. Missing CSRF and cross-origin writes failed403. Logout revoked the session; replayed old cookies failed403 with no private data. The logout document redirect showed the same beforeunload race, so it now shows the sign-in panel in place after confirmed revocation; the focused UI/server tests pass. Final deployment acceptance and restored-disabled settings are recorded privately in Deployment/gt-full-session-test-20261123.json. Physical iPhone/PWA storage is not covered by this desktop browser run. Production IAM registration remains separate; no native app source changed.

## Current implementation

- Member rewards implement the Supabase custom OIDC provider flow behind `GT_MEMBER_SSO_ENABLED`, with campus identity validation, PKCE/browser binding, active community membership matching and separate opaque member sessions. The provider remains disabled until configured and tested.
- Member account: `https://leaderboards.gdggt.dev/member`. The application return callback is `https://leaderboards.gdggt.dev/api/v1/rewards/callback`; the GT provider registration itself uses the Supabase provider callback. These are separate hops. See [member rewards operations](../operations/MEMBER_REWARDS_OPERATIONS.md).
- Workspace GT SSO and respondent Forms GT verification are now separately implemented and live; see the 2026-11-30 integration acceptance above. Existing admin email/password access remains operational.
- The separate-event linking API verifies an event site's existing authenticated account and a code from the member's chapter session. It does not create another sign-in provider. See [event integration](../operations/EVENT_MEMBERSHIP_INTEGRATION.md).

The earlier pre-member-rewards statement that no SSO routes existed is superseded. The following activation requirements apply to the relevant workflow; they are not a claim that institutional acceptance is complete.

## Required before activation

1. Obtain approved institutional integration details: supported protocol,
   issuer/metadata, client registration, allowed callbacks, released attributes,
   environments, permitted audiences and any required review. Do not assume a
   generic Microsoft/Google login is equivalent to approved Georgia Tech SSO.
2. Implement the selected protocol through a reviewed server-side integration.
   Validate its signatures, issuer, audience, expiry and request binding; protect
   initiation/callback correlation and replay. Keep all credentials server-only.
3. Admin SSO remains behind the chapter gate. Verify an active gate at initiation
   and callback. Bind the verified institutional identity to an explicitly allowed
   chapter account; institutional affiliation or an email domain alone must never
   create an admin role, revive an archived account, or change permissions.
4. Issue the normal opaque HttpOnly application session after authorized login.
   Preserve CSRF, session rotation/revocation, current account/role checks, safe
   return paths, rate limits and redacted auditing. Keep the existing password
   path available while rollout and recovery behavior are verified.
5. Form verification is a separate respondent workflow, not an admin session.
   Bind verification to the intended form/version and approved institutional
   identity. Define eligibility and one-response rules explicitly; do not grant
   chapter/admin access. Only a validated server-issued proof may unlock a form.
6. Add consent/privacy copy, minimal attribute retention, identity-link/recovery
   procedures and negative tests for replay, wrong issuer/audience, denied campus
   identities, disabled chapter accounts, account-link collisions and forged form
   verification. Verify the production-like integration before enabling the UI.

Test-instance GT authentication, token/identity verification and the full deployed desktop member-session test passed on 2026-11-23. Final logout stays on the member page without a navigation warning; old session cookies are rejected. Website flag and test provider are restored disabled and private captures deleted. This is a historical test acceptance record; see the production activation section above for current status. Physical iPhone/PWA context testing remains separate.
