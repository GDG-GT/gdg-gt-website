import { describe, it, expect, vi } from "vitest";
import { campusSsoRoutes } from "../../server/campus-sso.mjs";
import { assertFormIntakeOpen } from "../../server/lib/form-intake.mjs";
import { token, tokenHash } from "../../server/lib/security.mjs";
import {
  encryptPayload,
  decryptPayload,
} from "../../server/lib/encryption.mjs";
const config = {
  origin: "https://chapter.example.test",
  secureCookies: true,
  gateCookie: "__Host-gdg_gate",
  sessionCookie: "__Host-gdg_session",
  riskSecret: "fictional-risk-secret-for-tests-only",
  encryptionSecret: "fictional-encryption-key-for-tests-only",
};
const env = {
  GT_MEMBER_SSO_ENABLED: "true",
  GT_MEMBER_SSO_PROVIDER: "custom:gatech",
  SUPABASE_URL: "https://fictional.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "fictional-public-key",
};
function setup() {
  const raw = token(),
    g = token(),
    forms = {
      id: "b2100000-0000-4000-8000-000000000003",
      published_version_id: "b2100000-0000-4000-8000-000000000004",
      access_mode: "verified",
      settings: { verification: "campus" },
      state: "Open",
    };
  const context = {
    purpose: "workspace",
    returnTo: "/admin",
    origin: config.origin,
    provider: "custom:gatech",
    verifier: token() + token(),
    startedAt: Date.now(),
    gateHash: tokenHash(g),
  };
  const headers = {};
  const response = {
    setHeader(k, v) {
      headers[k] = v;
    },
    getHeader(k) {
      return headers[k];
    },
    end: vi.fn(),
  };
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    maybeSingle: vi.fn(async () => ({ data: forms })),
    insert: vi.fn(async () => ({ error: null })),
  };
  const db = {
    from: vi.fn(() => query),
    rpc: vi.fn(async (name) => ({
      data:
        name === "consume_campus_auth_flow"
          ? encryptPayload(context, config.encryptionSecret)
          : "fixture",
    })),
  };
  const store = {
    gateConfiguration: vi.fn(async () => ({ gate_version: 1 })),
    validGate: vi.fn(async () => true),
    createGate: vi.fn(async () => {}),
    rateLimit: vi.fn(async () => ({ allowed: true })),
    audit: vi.fn(async () => {}),
    validateSession: vi.fn(async () => ({
      sessionId: forms.id,
      user: { id: forms.id, is_active: true },
    })),
    csrf: vi.fn(async () => ({
      token_hash: tokenHash(raw),
      expires_at: new Date(Date.now() + 60000).toISOString(),
    })),
  };
  const request = (path, body) => ({
    url: "/api/v1/sso/" + path,
    method: body ? "POST" : "GET",
    headers: {
      origin: config.origin,
      cookie: `__Host-gdg_campus_flow=${raw}; __Host-gdg_gate=${g}`,
      "content-type": "application/json",
    },
    socket: { remoteAddress: "127.0.0.1" },
    body,
  });
  const user = {
    email: "person@gatech.edu",
    email_confirmed_at: new Date().toISOString(),
    last_sign_in_at: new Date().toISOString(),
    identities: [
      {
        provider: "custom:gatech",
        id: "fixture-subject",
        identity_data: {
          email: "person@gatech.edu",
          email_verified: true,
          iat: Math.floor(Date.now() / 1000),
          name: "Fixture User",
        },
      },
    ],
  };
  const fetchImpl = vi.fn(
    async (url) =>
      new Response(
        JSON.stringify(
          url.includes("/token?")
            ? { access_token: "fictional-token" }
            : url.endsWith("/user")
              ? user
              : {},
        ),
      ),
  );
  const run = (r) =>
    campusSsoRoutes(r, response, {
      db,
      store,
      config,
      requestId: forms.id,
      env,
      fetchImpl,
    });
  return {
    raw,
    g,
    forms,
    context,
    headers,
    response,
    query,
    db,
    store,
    request,
    user,
    fetchImpl,
    run,
  };
}
describe("campus sign-in purpose and browser binding", () => {
  it("uses inclusive opening and closing boundaries", () => {
    const now = Date.parse("2026-12-04T18:30:00Z");
    expect(() => assertFormIntakeOpen({ state: "Open", closes_at: new Date(now).toISOString() }, now))
      .toThrow("This form is no longer accepting responses.");
    expect(() => assertFormIntakeOpen({ state: "Scheduled", opens_at: new Date(now).toISOString() }, now))
      .not.toThrow();
  });
  it.each([
    ["Closed", null, null, "FORM_CLOSED"],
    ["Open", null, "2000-01-01T00:00:00Z", "FORM_CLOSED"],
    ["Scheduled", "2199-01-01T00:00:00Z", null, "FORM_NOT_OPEN"],
  ])("rejects intake %s/%s/%s consistently at discovery and start", async (state, opens_at, closes_at, code) => {
    for (const endpoint of ["options?form=fixture-form", "start"]) {
      const f = setup();
      Object.assign(f.forms, { state, opens_at, closes_at });
      await expect(f.run(f.request(endpoint, endpoint === "start" ? { purpose: "form", slug: "fixture-form" } : undefined)))
        .rejects.toMatchObject({ status: 409, code });
      expect(f.query.insert).not.toHaveBeenCalled();
      expect(f.fetchImpl).not.toHaveBeenCalled();
      expect(f.headers.Location).toBeUndefined();
    }
  });
  it("offers campus sign-in once a scheduled form's opening time has passed", async () => {
    const f = setup();
    Object.assign(f.forms, { state: "Scheduled", opens_at: "2000-01-01T00:00:00Z" });
    await f.run(f.request("options?form=fixture-form"));
    expect(JSON.parse(f.response.end.mock.calls[0][0]).data).toEqual({ available: true, method: "campus" });
    await f.run(f.request("start", { purpose: "form", slug: "fixture-form" }));
    expect(f.query.insert).toHaveBeenCalledOnce();
  });
  it("requires chapter gate before starting workspace SSO", async () => {
    const f = setup();
    f.store.validGate.mockResolvedValue(false);
    await expect(
      f.run(f.request("start", { purpose: "workspace" })),
    ).rejects.toMatchObject({ code: "GATE_REQUIRED" });
    expect(f.query.insert).not.toHaveBeenCalled();
  });
  it("encrypts PKCE and binds the exact callback and destination", async () => {
    const f = setup();
    await f.run(
      f.request("start", { purpose: "workspace", returnTo: "/admin/scanner" }),
    );
    const stored = f.query.insert.mock.calls[0][0];
    const context = decryptPayload(
      stored.context_encrypted,
      config.encryptionSecret,
    );
    expect(context.returnTo).toBe("/admin/scanner");
    expect(context.gateHash).toBe(tokenHash(f.g));
    const target = new URL(
      JSON.parse(f.response.end.mock.calls[0][0]).data.url,
    );
    expect(target.searchParams.get("redirect_to")).toBe(
      config.origin + "/api/v1/sso/callback",
    );
    expect(stored.context_encrypted).not.toContain(context.verifier);
    expect(f.headers["Set-Cookie"][0]).toContain("HttpOnly");
  });
  it.each(["https://evil.test", "//evil.test", "/admin?redirect=evil"])(
    "rejects arbitrary return path %s",
    async (returnTo) => {
      const f = setup();
      await expect(
        f.run(f.request("start", { purpose: "workspace", returnTo })),
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    },
  );
  it("requires current session and CSRF for explicit account linking", async () => {
    const f = setup();
    await expect(
      f.run(f.request("start", { purpose: "workspace", link: true })),
    ).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
    const r = f.request("start", { purpose: "workspace", link: true });
    r.headers.cookie += `; __Host-gdg_session=${f.raw}`;
    r.headers["x-csrf-token"] = f.raw;
    await f.run(r);
    expect(
      decryptPayload(
        f.query.insert.mock.calls[0][0].context_encrypted,
        config.encryptionSecret,
      ).linkSession,
    ).toBe(f.forms.id);
  });
  it("offers linking to a current account after its entrance cookie expires", async () => {
    const f = setup(), r = f.request("options?link=1");
    f.store.validGate.mockResolvedValue(false);
    r.headers.cookie = `__Host-gdg_session=${f.raw}`;
    await f.run(r);
    expect(JSON.parse(f.response.end.mock.calls[0][0]).data).toEqual({ available: true });
    expect(f.store.createGate).not.toHaveBeenCalled();
    expect(f.store.validGate).not.toHaveBeenCalled();
  });
  it("never advertises account linking without a current session", async () => {
    const f = setup();
    await expect(f.run(f.request("options?link=1"))).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
    expect(f.store.createGate).not.toHaveBeenCalled();
  });
  it("renews linking gate only after current session and CSRF proof", async () => {
    const f = setup(), r = f.request("start", { purpose: "workspace", link: true });
    f.store.validGate.mockResolvedValue(false);
    r.headers.cookie = `__Host-gdg_session=${f.raw}`;
    await expect(f.run(r)).rejects.toMatchObject({ code: "CSRF_INVALID" });
    expect(f.store.createGate).not.toHaveBeenCalled();
    expect(f.query.insert).not.toHaveBeenCalled();
    r.headers["x-csrf-token"] = f.raw;
    await f.run(r);
    const context = decryptPayload(f.query.insert.mock.calls[0][0].context_encrypted, config.encryptionSecret);
    expect(context).toMatchObject({ purpose: "workspace", linkActor: f.forms.id, linkSession: f.forms.id });
    expect(f.store.createGate).toHaveBeenCalledWith(context.gateHash, 1);
    expect(context.gateHash).not.toBe(tokenHash(f.g));
    expect(f.headers["Set-Cookie"].join(";")).toContain("__Host-gdg_gate=");
  });
  it.each([null, { sessionId: "expired", user: { is_active: false } }])(
    "does not renew the entrance for a revoked or inactive linking session",
    async (session) => {
      const f = setup(), r = f.request("start", { purpose: "workspace", link: true });
      f.store.validateSession.mockResolvedValue(session);
      r.headers.cookie = `__Host-gdg_session=${f.raw}`;
      r.headers["x-csrf-token"] = f.raw;
      await expect(f.run(r)).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
      expect(f.store.createGate).not.toHaveBeenCalled();
      expect(f.query.insert).not.toHaveBeenCalled();
    },
  );
  it.each(["invited", "unlisted"])(
    "cannot use SSO to bypass %s form",
    async (access_mode) => {
      const f = setup();
      f.forms.access_mode = access_mode;
      await expect(
        f.run(f.request("start", { purpose: "form", slug: "fixture-form" })),
      ).rejects.toMatchObject({ code: "ACCESS_REQUIRED" });
    },
  );
  it("rejects cross-site start", async () => {
    const f = setup(),
      r = f.request("start", { purpose: "workspace" });
    r.headers.origin = "https://evil.test";
    await expect(f.run(r)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it.each(["absent", "replayed", "wrong-origin", "expired"])(
    "rejects %s callback before token exchange",
    async (reason) => {
      const f = setup(),
        r = f.request("callback?code=fixture-code");
      delete r.headers.origin;
      r.headers["sec-fetch-site"] = "cross-site";
      if (reason === "absent") r.headers.cookie = "";
      if (reason === "replayed") f.db.rpc.mockResolvedValue({ data: null });
      if (reason === "wrong-origin") f.context.origin = "https://evil.test";
      if (reason === "expired") f.context.startedAt -= 400000;
      await expect(f.run(r)).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(f.fetchImpl).not.toHaveBeenCalled();
    },
  );
  it("opens only an authorized existing workspace session and revokes provider tokens", async () => {
    const f = setup();
    await f.run(f.request("callback?code=fixture-code"));
    expect(f.db.rpc).toHaveBeenCalledWith(
      "create_campus_admin_session",
      expect.objectContaining({
        p_email: "person@gatech.edu",
        p_gate_hash: tokenHash(f.g),
        p_link_actor: null,
      }),
    );
    expect(f.headers.Location).toBe(config.origin + "/admin");
    expect(f.headers["Set-Cookie"].join(";")).toContain("__Host-gdg_session=");
    expect(f.fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining("/logout?scope=local"),
      expect.any(Object),
    );
  });
  it("binds form proof to version and never issues an admin session", async () => {
    const f = setup();
    Object.assign(f.context, {
      purpose: "form",
      slug: "fixture-form",
      formId: f.forms.id,
      versionId: f.forms.published_version_id,
    });
    await f.run(f.request("callback?code=fixture-code"));
    expect(f.db.rpc).toHaveBeenCalledWith(
      "create_campus_form_access",
      expect.objectContaining({
        p_form: f.forms.id,
        p_version: f.forms.published_version_id,
      }),
    );
    expect(f.headers.Location).toMatch(/\/forms\/fixture-form#access=/);
    expect(f.headers["Set-Cookie"].join(";")).not.toContain(
      "__Host-gdg_session=",
    );
  });
  it("fails safely when account access was removed during campus login", async () => {
    const f = setup();
    f.db.rpc.mockImplementation(async (name) =>
      name === "consume_campus_auth_flow"
        ? { data: encryptPayload(f.context, config.encryptionSecret) }
        : { error: { message: "FORBIDDEN" } },
    );
    await f.run(f.request("callback?code=fixture-code"));
    expect(f.headers.Location).toBe(config.origin + "/admin/scanner?signin=failed");
    expect(f.headers["Set-Cookie"].join(";")).not.toContain(
      "__Host-gdg_session=",
    );
  });
  it.each([false, "true", undefined])(
    "rejects unverified provider evidence %s",
    async (email_verified) => {
      const f = setup();
      f.user.identities[0].identity_data.email_verified = email_verified;
      await f.run(f.request("callback?code=fixture-code"));
      expect(
        f.db.rpc.mock.calls.some(
          ([name]) => name === "create_campus_admin_session",
        ),
      ).toBe(false);
    },
  );
});

describe("native GT sign-in handoff", () => {
  it("requires the chapter gate and binds bootstrap to an app-generated challenge", async () => {
    const f = setup();
    await f.run(f.request("native/start", { challenge: "a".repeat(43) }));
    const inserted = f.query.insert.mock.calls[0][0];
    const context = decryptPayload(inserted.context_encrypted, config.encryptionSecret);
    expect(context).toMatchObject({ purpose: "native_bootstrap", nativeChallenge: "a".repeat(43), gateHash: tokenHash(f.g) });
    expect(JSON.parse(f.response.end.mock.calls[0][0]).data.url).toMatch(/^https:\/\/chapter.example.test\/api\/v1\/sso\/native\/authorize\?ticket=/);
    f.store.validGate.mockResolvedValue(false);
    await expect(f.run(f.request("native/start", { challenge: "a".repeat(43) }))).rejects.toMatchObject({ code: "GATE_REQUIRED" });
  });
  it("consumes the native handoff only with the original verifier and rechecks account/gate in the session RPC", async () => {
    const f = setup(), verifier = "v".repeat(64);
    Object.assign(f.context, { purpose: "native_handoff", nativeChallenge: Buffer.from(tokenHash(verifier), "hex").toString("base64url"), identity: { subject: "fixture-subject", email: "person@gatech.edu" } });
    await f.run(f.request("native/exchange", { code: f.raw, verifier }));
    expect(f.db.rpc).toHaveBeenCalledWith("create_campus_admin_session", expect.objectContaining({ p_gate_hash: tokenHash(f.g), p_subject_hash: tokenHash("fixture-subject"), p_link_actor: null }));
    expect(f.headers["Set-Cookie"].join(";")).toContain("__Host-gdg_session=");
  });
  it("rejects a stolen code, expired handoff, wrong-purpose ticket and cross-origin start", async () => {
    const f = setup();
    Object.assign(f.context, { purpose: "native_handoff", nativeChallenge: "a".repeat(43), identity: { subject: "fixture", email: "person@gatech.edu" } });
    await expect(f.run(f.request("native/exchange", { code: f.raw, verifier: "x".repeat(64) }))).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(f.db.rpc).not.toHaveBeenCalledWith("create_campus_admin_session", expect.anything());
    f.db.rpc.mockResolvedValue({ data: null });
    await expect(f.run(f.request("native/exchange", { code: f.raw, verifier: "x".repeat(64) }))).rejects.toMatchObject({ code: "FORBIDDEN" });
    const g = setup();
    await expect(g.run(g.request("native/authorize?ticket=" + g.raw))).rejects.toMatchObject({ code: "FORBIDDEN" });
    const request = g.request("native/start", { challenge: "a".repeat(43) }); request.headers.origin = "https://untrusted.test";
    await expect(g.run(request)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("returns no admin cookie from the browser callback, only a short-lived PKCE-bound native handoff", async () => {
    const f = setup(); Object.assign(f.context, { purpose: "native", nativeChallenge: "a".repeat(43) });
    await f.run(f.request("callback?code=fixture"));
    expect(f.headers.Location).toMatch(/^dev\.gdggt\.scanner:\/\/sso\?code=/);
    expect(f.db.rpc).not.toHaveBeenCalledWith("create_campus_admin_session", expect.anything());
    const handoff = f.query.insert.mock.calls[0][0];
    expect(decryptPayload(handoff.context_encrypted, config.encryptionSecret)).toMatchObject({ purpose: "native_handoff", nativeChallenge: "a".repeat(43) });
    expect(new Date(handoff.expires_at).getTime() - Date.now()).toBeLessThanOrEqual(60000);
  });
});
