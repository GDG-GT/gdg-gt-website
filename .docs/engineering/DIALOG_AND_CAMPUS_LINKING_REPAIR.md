# Workspace dialogs and campus account linking - December 14, 2026

A signed-in officer could receive `GATE_REQUIRED` while connecting Georgia Tech
sign-in in My profile. The entrance cookie lasts 15 minutes, while an authorized
workspace session can live longer. Linking discovery and start incorrectly used
the anonymous-login gate path.

Linking discovery now verifies the current account session. Linking start verifies
the current session binding and CSRF proof before issuing a fresh, versioned,
15-minute gate through the existing gate issuer. The encrypted five-minute PKCE
flow retains the original actor/session. The unchanged SQL callback still requires
a current gate version, active original session, active account and an unclaimed
campus identity. Anonymous workspace/native sign-in and internal Forms retain their
existing entrance requirement. No provider settings, schema or credentials change.

## Formatting audit and repairs

Reviewed all 41 workspace `DialogContent` call sites, the shared dialog primitive,
portal/style loading, account/recovery details and action-row conventions. The
issues shared a common cause: styles scoped under `.gt-admin-body` cannot reach
Radix content portaled beside the app.

- Shared dialogs now wrap long content, have a viewport-bounded scroll area and
  retain side gutters on narrow screens. Record panels, the mobile sidebar and
  gallery lightbox preserve their own width/layout rules.
- Visible titles leave space for Close; descriptions use readable line spacing.
  Screen-reader-only record titles keep their existing hidden geometry.
- Review detail lists distinguish labels and values, wrap long values and stack
  on small screens. Account recovery details use the same layout.
- The app-wide confirmation action row previously had no stylesheet rule. It now
  wraps and spaces controls, with full-width actions on narrow screens.
- Account confirmations show pending status and disable Close without removing it.
  Offline, failed-access and access-recheck states explain why confirmation is
  unavailable. Existing idempotency, uncertain-result recovery, typed confirmation,
  password proof, focus restoration and no-auto-retry behavior remain intact.
- Team permission reviews show current/proposed groups with readable tool/action
  labels and structured rows. Reviewed grants are snapshotted with the intent;
  no permission payload or grant semantics change.

## Verification scope

Server tests cover missing/expired entrance cookies, valid linking session and
CSRF, inactive/revoked sessions and anonymous gate enforcement. Browser regressions
exercise short 320x480 screens, long account names, reachable confirmation,
pending-write feedback, duplicate prevention and protected profile-link requests.
The surrounding browser sweep covers accounts, teams/invitations/announcements,
Forms access/publication/response/history/retention/export, finance/content,
newsletter imports, native shell and navigation across six browser profiles.

Tests use fictional fixtures and do not connect a real campus identity, create a
production account or send a production setup link. Automated accessibility and
layout checks do not establish human screen-reader or physical-device acceptance.
Run-specific acceptance is recorded in the local checkpoint after verification.
