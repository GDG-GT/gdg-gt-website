import { z } from "zod";
import {
  ApiError,
  allowMethod,
  checkOrigin,
  jsonBody,
  sendJson,
} from "./lib/http.mjs";
import {
  token,
  tokenHash,
  equalHashes,
  riskHash,
  validToken,
  readCookie,
  authCookie,
  appendCookie,
} from "./lib/security.mjs";
import { encryptPayload, decryptPayload } from "./lib/encryption.mjs";
import { databaseResult as checked, slug } from "./lib/validation.mjs";
import { providerConfig, verifiedGtIdentity } from "./lib/gt-sso.mjs";
import { assertFormIntakeOpen } from "./lib/form-intake.mjs";
import { createGateAccess, requireSession, requireCsrf } from "./auth.mjs";
const flowCookie = (config) =>
  config.secureCookies ? "__Host-gdg_campus_flow" : "gdg_dev_campus_flow";
const unavailable = () =>
  new ApiError(
    503,
    "SSO_UNAVAILABLE",
    "Georgia Tech sign-in is temporarily unavailable. Try again shortly.",
  );
const gate = async (request, store, config) => {
  const raw = readCookie(request.headers.cookie, config.gateCookie);
  const settings = await store.gateConfiguration(config.initialGateHash);
  if (!raw || !(await store.validGate(tokenHash(raw), settings.gate_version)))
    throw new ApiError(
      403,
      "GATE_REQUIRED",
      "Open the chapter access entry before signing in.",
    );
  return tokenHash(raw);
};
const destination = z.enum(["/admin", "/admin/scanner"]);
const startSchema = z.discriminatedUnion("purpose", [
  z
    .object({
      purpose: z.literal("workspace"),
      returnTo: destination.default("/admin"),
      link: z.boolean().default(false),
    })
    .strict(),
  z.object({ purpose: z.literal("form"), slug }).strict(),
]);
export async function campusSsoRoutes(
  request,
  response,
  { db, store, config, requestId, env = process.env, fetchImpl = fetch },
) {
  const url = new URL(request.url, config.origin);
  if (!url.pathname.startsWith("/api/v1/sso/")) return false;
  const callback = url.pathname === "/api/v1/sso/callback";
  // Only the exact provider callback may arrive from a cross-site navigation.
  if (!callback)
    checkOrigin(request, config.origin, {
      mutation: !["GET", "HEAD"].includes(request.method),
    });
  const provider = providerConfig(env);
  const reply = (data) => {
    sendJson(response, 200, data, requestId);
    return true;
  };
  if (url.pathname === "/api/v1/sso/options") {
    allowMethod(request, response, ["GET"]);
    const formSlug = url.searchParams.get("form");
    if (!formSlug) {
      if (url.searchParams.get("link") === "1") {
        await requireSession(request, store, config);
        return reply({ available: !!provider });
      }
      let valid = false;
      try {
        await gate(request, store, config);
        valid = true;
      } catch (error) {
        if (error.code !== "GATE_REQUIRED") throw error;
      }
      return reply({ available: !!provider && valid });
    }
    const parsed = slug.safeParse(formSlug);
    if (!parsed.success)
      throw new ApiError(404, "NOT_FOUND", "This form is not available.");
    const form = checked(
      await db
        .from("forms")
        .select(
          "id,access_mode,settings,state,opens_at,closes_at,published_version_id,permanently_deleted_at",
        )
        .eq("slug", parsed.data)
        .maybeSingle(),
    );
    if (
      !form?.published_version_id ||
      !["Open", "Scheduled", "Closed"].includes(form.state) ||
      form.permanently_deleted_at
    )
      return reply({ available: false, method: "link" });
    assertFormIntakeOpen(form);
    return reply({
      available:
        !!provider &&
        ["public", "verified", "internal"].includes(form.access_mode),
      method:
        form.access_mode === "internal"
          ? "workspace"
          : form.settings.verification === "campus"
            ? "campus"
            : form.access_mode === "verified"
              ? "email"
              : "link",
    });
  }
  if (!provider) throw unavailable();
  const challenge = value => Buffer.from(tokenHash(value), "hex").toString("base64url");
  const saveFlow = async (context, lifetime = 300) => {
    const raw = token();
    checked(await db.from("campus_auth_flows").insert({ token_hash: tokenHash(raw), context_encrypted: encryptPayload(context, config.encryptionSecret), expires_at: new Date(Date.now() + lifetime * 1000).toISOString() }));
    return raw;
  };
  const consumeFlow = async raw => {
    if (!validToken(raw)) throw new ApiError(403, "FORBIDDEN", "Start Georgia Tech sign-in again.");
    const encrypted = checked(await db.rpc("consume_campus_auth_flow", { p_hash: tokenHash(raw) }));
    if (!encrypted) throw new ApiError(403, "FORBIDDEN", "This sign-in attempt expired. Start again.");
    const context = decryptPayload(encrypted, config.encryptionSecret);
    if (context.origin !== config.origin || context.provider !== provider.provider || !Number.isFinite(context.startedAt) || Date.now() - context.startedAt > 300000)
      throw new ApiError(403, "FORBIDDEN", "Start Georgia Tech sign-in again.");
    return context;
  };
  const redirectNative = value => {
    response.statusCode = 303;
    response.setHeader("Location", "dev.gdggt.scanner://sso?" + new URLSearchParams(value));
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.end();
    return true;
  };
  if (url.pathname === "/api/v1/sso/native/start") {
    allowMethod(request, response, ["POST"]);
    const input = await jsonBody(request, z.object({ challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict(), 1024);
    const gateHash = await gate(request, store, config);
    const quota = await store.rateLimit("campus.native", riskHash(request.socket?.remoteAddress || "unknown", config.riskSecret), 10, 900);
    if (!quota.allowed) throw new ApiError(429, "RATE_LIMITED", "Please wait before trying again.");
    const ticket = await saveFlow({ purpose: "native_bootstrap", nativeChallenge: input.challenge, gateHash, startedAt: Date.now(), origin: config.origin, provider: provider.provider });
    return reply({ url: config.origin + "/api/v1/sso/native/authorize?ticket=" + ticket });
  }
  if (url.pathname === "/api/v1/sso/native/authorize") {
    allowMethod(request, response, ["GET"]);
    const context = await consumeFlow(url.searchParams.get("ticket"));
    if (context.purpose !== "native_bootstrap") throw new ApiError(403, "FORBIDDEN", "Invalid sign-in request.");
    context.purpose = "native";
    context.verifier = token() + token();
    const raw = await saveFlow(context);
    appendCookie(response, authCookie(flowCookie(config), raw, { secure: config.secureCookies, maxAge: 300 }));
    const target = new URL(provider.url + "/auth/v1/authorize");
    target.search = new URLSearchParams({ provider: provider.provider, redirect_to: config.origin + "/api/v1/sso/callback", scopes: "openid profile email", code_challenge: challenge(context.verifier), code_challenge_method: "s256" }).toString();
    response.statusCode = 303; response.setHeader("Location", target.href); response.setHeader("Cache-Control", "no-store"); response.setHeader("Referrer-Policy", "no-referrer"); response.end(); return true;
  }
  if (url.pathname === "/api/v1/sso/native/exchange") {
    allowMethod(request, response, ["POST"]);
    const input = await jsonBody(request, z.object({ code: z.string().refine(validToken), verifier: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/) }).strict(), 1024);
    const context = await consumeFlow(input.code);
    if (context.purpose !== "native_handoff" || !equalHashes(tokenHash(challenge(input.verifier)), tokenHash(context.nativeChallenge))) throw new ApiError(403, "FORBIDDEN", "This sign-in could not be verified.");
    const session = token(), csrf = token();
    checked(await db.rpc("create_campus_admin_session", { p_subject_hash: tokenHash(context.identity.subject), p_email: context.identity.email, p_token_hash: tokenHash(session), p_csrf_hash: tokenHash(csrf), p_gate_hash: context.gateHash, p_link_actor: null, p_link_session: null, p_request_id: requestId }));
    appendCookie(response, authCookie(config.sessionCookie, session, { secure: config.secureCookies, maxAge: 7 * 86400 }));
    return reply({ signedIn: true });
  }
  if (url.pathname === "/api/v1/sso/start") {
    allowMethod(request, response, ["POST"]);
    const quota = await store.rateLimit(
      "campus.start",
      riskHash(request.socket?.remoteAddress || "unknown", config.riskSecret),
      10,
      900,
    );
    if (!quota.allowed)
      throw new ApiError(
        429,
        "RATE_LIMITED",
        "Please wait before trying again.",
      );
    const input = await jsonBody(request, startSchema, 2048);
    const context = {
      ...input,
      startedAt: Date.now(),
      origin: config.origin,
      verifier: token() + token(),
      provider: provider.provider,
    };
    if (input.purpose === "workspace") {
      if (input.link) {
        const current = await requireSession(request, store, config);
        await requireCsrf(request, current, store);
        context.linkActor = current.user.id;
        context.linkSession = current.sessionId;
        // A signed-in account can outlive the 15-minute entrance cookie.
        // Renew only after current session + CSRF proof; callback still checks
        // the gate version and the same live linking actor/session in SQL.
        const settings = await store.gateConfiguration(config.initialGateHash);
        context.gateHash = await createGateAccess({ store, config, response, settings });
      } else context.gateHash = await gate(request, store, config);
    } else {
      const form = checked(
        await db
          .from("forms")
          .select(
            "id,published_version_id,access_mode,state,opens_at,closes_at,permanently_deleted_at",
          )
          .eq("slug", input.slug)
          .maybeSingle(),
      );
      if (
        !form?.published_version_id ||
        !["Open", "Scheduled", "Closed"].includes(form.state) ||
        form.permanently_deleted_at ||
        !["public", "verified", "internal"].includes(form.access_mode)
      )
        throw new ApiError(
          403,
          "ACCESS_REQUIRED",
          "Use this form's invitation or current access link.",
        );
      assertFormIntakeOpen(form);
      context.formId = form.id;
      context.versionId = form.published_version_id;
      if (form.access_mode === "internal") {
        context.purpose = "workspace";
        context.returnTo = "/forms/" + input.slug;
        context.gateHash = await gate(request, store, config);
      }
    }
    const raw = token();
    checked(
      await db
        .from("campus_auth_flows")
        .insert({
          token_hash: tokenHash(raw),
          context_encrypted: encryptPayload(context, config.encryptionSecret),
        }),
    );
    appendCookie(
      response,
      authCookie(flowCookie(config), raw, {
        secure: config.secureCookies,
        maxAge: 300,
      }),
    );
    const target = new URL(provider.url + "/auth/v1/authorize");
    target.search = new URLSearchParams({
      provider: provider.provider,
      redirect_to: config.origin + "/api/v1/sso/callback",
      scopes: "openid profile email",
      code_challenge: Buffer.from(tokenHash(context.verifier), "hex").toString(
        "base64url",
      ),
      code_challenge_method: "s256",
    }).toString();
    return reply({ url: target.href });
  }
  if (!callback)
    throw new ApiError(
      404,
      "NOT_FOUND",
      "This sign-in action is not available.",
    );
  allowMethod(request, response, ["GET"]);
  const raw = readCookie(request.headers.cookie, flowCookie(config));
  appendCookie(
    response,
    authCookie(flowCookie(config), "", {
      secure: config.secureCookies,
      maxAge: 0,
    }),
  );
  if (!validToken(raw))
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Start Georgia Tech sign-in again in this browser.",
    );
  const encrypted = checked(
    await db.rpc("consume_campus_auth_flow", { p_hash: tokenHash(raw) }),
  );
  if (!encrypted)
    throw new ApiError(
      403,
      "FORBIDDEN",
      "This sign-in attempt expired. Start again.",
    );
  const context = decryptPayload(encrypted, config.encryptionSecret);
  if (
    context.origin !== config.origin ||
    context.provider !== provider.provider ||
    !Number.isFinite(context.startedAt) ||
    Date.now() - context.startedAt > 300000
  )
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Start Georgia Tech sign-in again in this browser.",
    );
  const code = url.searchParams.get("code");
  const redirect = (path) => {
    response.statusCode = 303;
    response.setHeader("Location", config.origin + path);
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.end();
    return true;
  };
  try {
    if (!code || code.length > 1000 || url.searchParams.has("error"))
      throw new ApiError(403, "FORBIDDEN", "Sign-in was not completed.");
    const exchange = await fetchImpl(
      provider.url + "/auth/v1/token?grant_type=pkce",
      {
        method: "POST",
        headers: { apikey: provider.key, "Content-Type": "application/json" },
        body: JSON.stringify({
          auth_code: code,
          code_verifier: context.verifier,
        }),
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!exchange.ok)
      throw new ApiError(403, "FORBIDDEN", "Sign-in was not completed.");
    const auth = await exchange.json();
    if (typeof auth.access_token !== "string") throw unavailable();
    let user;
    try {
      const verify = await fetchImpl(provider.url + "/auth/v1/user", {
        headers: {
          apikey: provider.key,
          Authorization: "Bearer " + auth.access_token,
        },
        signal: AbortSignal.timeout(10000),
      });
      if (!verify.ok)
        throw new ApiError(
          403,
          "FORBIDDEN",
          "Your campus identity could not be verified.",
        );
      user = await verify.json();
    } finally {
      // Provider tokens are not the application session and are never persisted.
      await fetchImpl(provider.url + "/auth/v1/logout?scope=local", {
        method: "POST",
        headers: {
          apikey: provider.key,
          Authorization: "Bearer " + auth.access_token,
        },
        signal: AbortSignal.timeout(5000),
      }).catch(() => {});
    }
    const identity = verifiedGtIdentity(
        user,
        provider.provider,
        context.startedAt,
      ),
      session = token(),
      csrf = token();
    if (context.purpose === "native") {
      const handoff = await saveFlow({ purpose: "native_handoff", nativeChallenge: context.nativeChallenge, identity, gateHash: context.gateHash, origin: config.origin, provider: provider.provider, startedAt: Date.now() }, 60);
      return redirectNative({ code: handoff });
    }
    if (context.purpose === "workspace") {
      const path = context.returnTo;
      if (
        !["/admin", "/admin/scanner"].includes(path) &&
        path !== "/forms/" + context.slug
      )
        throw new ApiError(403, "FORBIDDEN", "Invalid sign-in destination.");
      checked(
        await db.rpc("create_campus_admin_session", {
          p_subject_hash: tokenHash(identity.subject),
          p_email: identity.email,
          p_token_hash: tokenHash(session),
          p_csrf_hash: tokenHash(csrf),
          p_gate_hash: context.gateHash,
          p_link_actor: context.linkActor || null,
          p_link_session: context.linkSession || null,
          p_request_id: requestId,
        }),
      );
      appendCookie(
        response,
        authCookie(config.sessionCookie, session, {
          secure: config.secureCookies,
          maxAge: 7 * 86400,
        }),
      );
      return redirect(path);
    }
    if (context.purpose !== "form")
      throw new ApiError(403, "FORBIDDEN", "Invalid sign-in purpose.");
    checked(
      await db.rpc("create_campus_form_access", {
        p_form: context.formId,
        p_version: context.versionId,
        p_subject_hash: tokenHash(identity.subject),
        p_email_hash: riskHash(
          "form-recipient:" + context.formId + ":" + identity.email,
          config.riskSecret,
        ),
        p_email_encrypted: encryptPayload(
          {
            email: identity.email,
            name:
              typeof user.identities?.find(
                (i) => i.provider === provider.provider,
              )?.identity_data?.name === "string"
                ? user.identities
                    .find((i) => i.provider === provider.provider)
                    .identity_data.name.slice(0, 100)
                : "",
          },
          config.encryptionSecret,
        ),
        p_token_hash: tokenHash(session),
      }),
    );
    return redirect("/forms/" + context.slug + "#access=" + session);
  } catch {
    await store.audit({
      action: "auth.campus_denied",
      requestId,
      result: "denied",
    });
    if (context.purpose === "native") return redirectNative({ error: "denied" });
    if (context.purpose === "form")
      return redirect("/forms/" + context.slug + "#sso_error=denied");
    return redirect("/admin/scanner?signin=failed");
  }
}
