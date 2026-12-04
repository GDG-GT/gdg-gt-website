import { providerConfig } from "./lib/gt-sso.mjs";
import { z } from "zod";
import {
  formDraftDefinitionSchema,
  formDefinitionSchema,
  validateSubmission,
} from "../shared/forms.ts";
import { ApiError, allowMethod, jsonBody, sendJson } from "./lib/http.mjs";
import { requireSession, requireCsrf } from "./auth.mjs";
import {
  databaseResult as checked,
  parse,
  queryValues,
  uuid,
  slug,
  idempotency,
} from "./lib/validation.mjs";
import { token, tokenHash, validToken, riskHash } from "./lib/security.mjs";
import { encryptPayload, decryptPayload } from "./lib/encryption.mjs";
import { mailConfig } from "./delivery.mjs";
import { draftDaysRemaining } from "./lib/form-lifetime.mjs";
import { assertFormIntakeOpen } from "./lib/form-intake.mjs";
import { formRespondentSchema } from "../shared/form-respondent.mjs";
import {
  formLibraryQuerySchema,
  formLibraryOptionsSchema,
  formTemplateSchema,
} from "../shared/form-library.mjs";

const draftSchema = z
  .object({
    slug,
    teamId: uuid.nullable().optional(),
    template: formTemplateSchema.optional(),
    definition: formDraftDefinitionSchema,
  })
  .strict();
const answer = z.union([
  z
    .object({
      kind: z.literal("choice_other"),
      selected: z.union([
        z.string().max(300),
        z.array(z.string().max(300)).max(100),
      ]),
      other: z.string().max(300),
    })
    .strict(),
  z.string().max(20000),
  z.array(z.string().max(300)).max(100),
  z.record(
    z.string().max(300),
    z.union([z.string().max(300), z.array(z.string().max(300)).max(30)]),
  ),
]);
const tokenSchema = z.string().refine(validToken);
const responseSchema = z
  .object({
    versionId: uuid,
    answers: z.record(uuid, answer),
    respondent: formRespondentSchema,
    copyRequested: z.boolean().default(false),
    accessToken: tokenSchema.optional(),
    resumeToken: tokenSchema.optional(),
    uploadToken: tokenSchema.optional(),
    website: z.string().max(200).default(""),
  })
  .strict();
const allActions = [
  "view",
  "edit",
  "publish",
  "manage_access",
  "view_responses",
  "view_sensitive_responses",
  "export_responses",
  "delete",
];
function definitionBody(form) {
  return {
    title: form.title,
    description: form.description,
    fields: form.fields,
    sections: form.sections,
    settings: form.settings,
  };
}
export async function formRoutes(
  request,
  response,
  { db, store, config, requestId },
) {
  const url = new URL(request.url, config.origin),
    path = url.pathname;
  // Responses/analytics/views belong to formResponseRoutes, dispatched before
  // this handler. Keep one scoped reader rather than a shadowed legacy path.
  const admin = path.match(
    /^\/api\/v1\/admin\/forms(?:\/([^/]+)(?:\/(draft|validate|versions|publish|state|duplicate|restore))?)?$/,
  );
  const publicRoute = path.match(
    /^\/api\/v1\/forms\/([^/]+)(?:\/(submissions|preview|drafts|edits|availability)(?:\/(load|recovery))?)?$/,
  );
  if (!admin && !publicRoute) return false;
  const can = async (actor, id, action, team = null) =>
    checked(
      await db.rpc("can_operate_form", {
        p_actor: actor,
        p_form: id,
        p_action: action,
        p_team: team,
      }),
    );
  const versions = async (id) =>
    checked(
      await db
        .from("form_versions")
        .select("id,version,definition,published_at")
        .eq("form_id", id)
        .order("version"),
    );
  const project = async (row, actor) => ({
    ...row.draft_definition,
    id: row.id,
    slug: row.slug,
    status: row.state,
    updatedAt: row.updated_at,
    team: row.team_label || (row.team_id ? "Team-scoped" : "Chapter"),
    teamId: row.team_id,
    ownerId: row.owner_id,
    ownerLabel: row.owner_label || undefined,
    templateKey: row.template_key ?? null,
    canDuplicate: row.can_duplicate === true,
    revision: row.draft_revision,
    responseCount: Object.hasOwn(row, "response_count")
      ? row.response_count
      : (await can(actor, row.id, "view_responses"))
        ? (
            await db
              .from("form_responses")
              .select("id", { head: true, count: "exact" })
              .eq("form_id", row.id)
              .is("deleted_at", null)
          ).count
        : null,
    versions: (await versions(row.id)).map((v) => ({
      ...v.definition,
      version: v.version,
      publishedAt: v.published_at,
      versionId: v.id,
    })),
    actions:
      row.actions ||
      (
        await Promise.all(
          allActions.map(async (action) =>
            (await can(actor, row.id, action)) ? action : null,
          ),
        )
      ).filter(Boolean),
  });
  const mutate = async (session, id, action, revision, document, hash = null) =>
    checked(
      await db.rpc("mutate_form_authoring", {
        p_actor: session.user.id,
        p_session: session.sessionId,
        p_key_hash: tokenHash(idempotency(request)),
        p_request_hash: authoringHash,
        p_id: id,
        p_action: action,
        p_revision: revision,
        p_document: document,
        p_schema_hash: hash,
        p_request_id: requestId,
      }),
    );
  let authoringHash;
  const libraryMutate = async (
    session,
    id,
    action,
    revision,
    document,
    template,
    body,
  ) =>
    checked(
      await db.rpc("mutate_form_library", {
        p_actor: session.user.id,
        p_session: session.sessionId,
        p_source: id,
        p_action: action,
        p_revision: revision,
        p_document: document,
        p_template: template,
        p_key_hash: tokenHash(idempotency(request)),
        p_request_hash: tokenHash(JSON.stringify({ id, action, body })),
        p_request_id: requestId,
      }),
    );
  const rate = async (scope, key, limit, seconds = 900) => {
    const r = await store.rateLimit(
      scope,
      riskHash(key, config.riskSecret),
      limit,
      seconds,
    );
    if (!r.allowed) {
      response.setHeader("Retry-After", String(r.retryAfter));
      throw new ApiError(
        429,
        "RATE_LIMITED",
        "Please wait before trying again.",
      );
    }
  };
  if (publicRoute) {
    const formSlug = parse(slug, publicRoute[1]),
      operation = publicRoute[2],
      loading = publicRoute[3] === "load",
      recovering = publicRoute[3] === "recovery";
    if (
      (loading && !["drafts", "edits"].includes(operation)) ||
      (recovering && !["drafts", "edits", "submissions"].includes(operation))
    )
      throw new ApiError(
        404,
        "NOT_FOUND",
        "This form operation is not available.",
      );
    allowMethod(
      request,
      response,
      operation && !["preview", "availability"].includes(operation)
        ? ["POST"]
        : ["GET"],
    );
    await rate(
      "forms." +
        (operation === "submissions" && !recovering ? "submit" : "read"),
      request.socket?.remoteAddress || "unknown",
      operation === "submissions" && !recovering ? 30 : 120,
    );
    const form = checked(
      await db.from("forms").select("*").eq("slug", formSlug).maybeSingle(),
    );
    if (!form)
      throw new ApiError(404, "NOT_FOUND", "This form is not available.");
    if (operation === "preview") {
      const session = await requireSession(request, store, config);
      if (!(await can(session.user.id, form.id, "view")))
        throw new ApiError(404, "NOT_FOUND", "This form is not available.");
      sendJson(
        response,
        200,
        {
          form: {
            id: form.id,
            slug: form.slug,
            status: "Draft",
            ...form.draft_definition,
          },
          preview: true,
        },
        requestId,
      );
      return true;
    }
    let body, key, hash, editResponse;
    if (operation === "submissions") {
      body = await jsonBody(request, responseSchema, 512 * 1024);
      key = idempotency(request);
      hash = tokenHash(JSON.stringify(body));
      if (body.website)
        throw new ApiError(
          400,
          "VALIDATION_ERROR",
          "This submission could not be accepted.",
        );
      if (!recovering)
        await rate(
          "forms.submit.form",
          form.id + ":" + (request.socket?.remoteAddress || "unknown"),
          20,
        );
      const existing = checked(
        await db
          .from("form_responses")
          .select(
            "id,request_hash,submitted_at,edit_secret_encrypted,access_token_id",
          )
          .eq("form_id", form.id)
          .eq("idempotency_key_hash", tokenHash(key))
          .maybeSingle(),
      );
      if (existing) {
        // A receipt is not a substitute for current chapter/private access.
        // A consumed invitation can reconcile its own accepted response, without
        // becoming eligible to submit another one.
        if (
          !form.published_version_id ||
          ["Draft", "Archived"].includes(form.state) ||
          form.permanently_deleted_at
        )
          throw new ApiError(404, "NOT_FOUND", "This form is not available.");
        if (form.access_mode === "internal") {
          const current = await requireSession(request, store, config);
          await requireCsrf(request, current, store);
          if (
            form.team_id &&
            !["admin", "super_admin"].includes(current.user.role) &&
            !(await store.memberships(current.user.id)).some(
              (m) => m.team_id === form.team_id && m.team?.is_active,
            )
          )
            throw new ApiError(
              403,
              "ACCESS_REQUIRED",
              "This form requires chapter access.",
            );
        } else if (form.access_mode !== "public") {
          if (!validToken(body.accessToken))
            throw new ApiError(
              403,
              "ACCESS_REQUIRED",
              "This form requires a valid access link.",
            );
          const current = checked(
            await db
              .from("form_access_tokens")
              .select("id,campus_subject_hash,campus_version_id")
              .eq("id", existing.access_token_id)
              .eq("form_id", form.id)
              .eq("token_type", form.access_mode)
              .eq("token_hash", tokenHash(body.accessToken))
              .is("revoked_at", null)
              .gt("expires_at", new Date().toISOString())
              .maybeSingle(),
          );
          if (
            !current ||
            (form.settings?.verification === "campus" &&
              (!current.campus_subject_hash ||
                current.campus_version_id !== form.published_version_id))
          )
            throw new ApiError(
              403,
              "ACCESS_REQUIRED",
              "This form requires a valid access link.",
            );
        }
        if (existing.request_hash !== hash)
          throw new ApiError(
            409,
            "INVALID_STATE",
            "Use a new submission key after changing your answers.",
          );
        const receipt = {
          responseId: existing.id,
          submittedAt: existing.submitted_at,
          copyQueued: !!checked(
            await db
              .from("form_respondent_copies")
              .select("id")
              .eq("response_id", existing.id)
              .eq("revision", 0)
              .maybeSingle(),
          ),
          ...(existing.edit_secret_encrypted
            ? {
                editToken: decryptPayload(
                  existing.edit_secret_encrypted,
                  config.encryptionSecret,
                ).token,
              }
            : {}),
        };
        sendJson(
          response,
          200,
          recovering ? { committed: true, canRetry: false, receipt } : receipt,
          requestId,
        );
        return true;
      }
    }
    if (operation === "drafts")
      body = await jsonBody(
        request,
        loading
          ? z
              .object({
                resumeToken: tokenSchema,
                accessToken: tokenSchema.optional(),
              })
              .strict()
          : z
              .object({
                versionId: uuid,
                answers: z.record(uuid, answer),
                respondent: formRespondentSchema,
                copyRequested: z.boolean().default(false),
                resumeToken: tokenSchema.optional(),
                accessToken: tokenSchema.optional(),
                uploadToken: tokenSchema.optional(),
                draftRevision: z
                  .number()
                  .int()
                  .min(0)
                  .max(2147483647)
                  .optional(),
              })
              .strict(),
        512 * 1024,
      );
    if (
      operation === "drafts" &&
      !loading &&
      (recovering || body.draftRevision !== undefined) &&
      (!body.resumeToken || body.draftRevision === undefined)
    )
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        "Preserve the original draft token and revision before saving or recovering.",
      );
    if (operation === "edits") {
      body = await jsonBody(
        request,
        loading
          ? z
              .object({
                editToken: tokenSchema,
                accessToken: tokenSchema.optional(),
              })
              .strict()
          : z
              .object({
                editToken: tokenSchema,
                versionId: uuid,
                revision: z.number().int().min(0),
                answers: z.record(uuid, answer),
                respondent: formRespondentSchema,
                copyRequested: z.boolean().default(false),
                accessToken: tokenSchema.optional(),
              })
              .strict(),
        512 * 1024,
      );
      editResponse = checked(
        await db
          .from("form_responses")
          .select(
            "id,version_id,revision,access_token_id,respondent_name,respondent_email,respondent_source",
          )
          .eq("form_id", form.id)
          .eq("edit_token_hash", tokenHash(body.editToken))
          .is("deleted_at", null)
          .is("redacted_at", null)
          .maybeSingle(),
      );
      if (
        !editResponse ||
        !form.settings.editing ||
        !["Open", "Scheduled"].includes(form.state)
      )
        throw new ApiError(
          404,
          "NOT_FOUND",
          "This response is not available for editing.",
        );
      if (editResponse.access_token_id) {
        const originalAccess = checked(
          await db
            .from("form_access_tokens")
            .select("revoked_at,campus_subject_hash")
            .eq("id", editResponse.access_token_id)
            .single(),
        );
        // A fresh, version-bound GT proof may replace the original proof that
        // was rotated by signing in again. The edit capability is still needed.
        const freshCampus =
          originalAccess.revoked_at &&
          originalAccess.campus_subject_hash &&
          ["public", "verified"].includes(form.access_mode) &&
          validToken(body.accessToken)
            ? checked(
                await db
                  .from("form_access_tokens")
                  .select("id,used_count,use_limit")
                  .eq("form_id", form.id)
                  .eq("token_type", "verified")
                  .eq("token_hash", tokenHash(body.accessToken))
                  .eq("campus_subject_hash", originalAccess.campus_subject_hash)
                  .eq("campus_version_id", form.published_version_id)
                  .is("revoked_at", null)
                  .gt("expires_at", new Date().toISOString())
                  .maybeSingle(),
              )
            : null;
        if (
          originalAccess.revoked_at &&
          (!freshCampus || freshCampus.used_count >= freshCampus.use_limit)
        )
          throw new ApiError(
            403,
            "ACCESS_REQUIRED",
            "This access link has been revoked.",
          );
      }
    }
    if (
      !form.published_version_id ||
      ["Draft", "Archived"].includes(form.state) ||
      form.permanently_deleted_at
    )
      throw new ApiError(404, "NOT_FOUND", "This form is not available.");
    if (
      !operation &&
      (form.access_mode !== "public" || form.settings?.verification === "campus")
    )
      assertFormIntakeOpen(form);
    let session = null,
      access = null;
    const rawAccess = body?.accessToken || request.headers["x-form-access"];
    if (form.access_mode === "internal") {
      session = await requireSession(request, store, config);
      if (request.method !== "GET") await requireCsrf(request, session, store);
      if (
        form.team_id &&
        !["super_admin", "admin"].includes(session.user.role) &&
        !(await store.memberships(session.user.id)).some(
          (m) => m.team_id === form.team_id && m.team?.is_active,
        )
      )
        throw new ApiError(
          403,
          "ACCESS_REQUIRED",
          "This form requires chapter access.",
        );
    } else if (
      (form.access_mode !== "public" && !editResponse) ||
      (validToken(rawAccess) && form.access_mode === "public")
    ) {
      if (!validToken(rawAccess))
        throw new ApiError(
          403,
          "ACCESS_REQUIRED",
          "This form requires a valid access link.",
        );
      access = checked(
        await db
          .from("form_access_tokens")
          .select(
            "id,email_hash,used_count,use_limit,intended_email_encrypted,campus_subject_hash,campus_version_id",
          )
          .eq("form_id", form.id)
          .eq(
            "token_type",
            form.access_mode === "public" ? "verified" : form.access_mode,
          )
          .eq("token_hash", tokenHash(rawAccess))
          .is("revoked_at", null)
          .gt("expires_at", new Date().toISOString())
          .maybeSingle(),
      );
      if (
        !access ||
        access.used_count >= access.use_limit ||
        (access.campus_subject_hash &&
          access.campus_version_id !== form.published_version_id) ||
        (form.settings?.verification === "campus" &&
          !access.campus_subject_hash)
      )
        throw new ApiError(
          403,
          "ACCESS_REQUIRED",
          "This form requires a valid access link.",
        );
    }
    const published = checked(
      await db
        .from("form_versions")
        .select("id,version,definition,schema_hash")
        .eq("id", editResponse?.version_id || form.published_version_id)
        .single(),
    );
    const definition = parse(formDefinitionSchema, published.definition);
    const campus = access?.campus_subject_hash
      ? decryptPayload(access.intended_email_encrypted, config.encryptionSecret)
      : null;
    if (form.settings?.verification === "campus" && !editResponse && !campus)
      throw new ApiError(
        403,
        "ACCESS_REQUIRED",
        "Sign in with Georgia Tech to open this form.",
      );
    const email =
      editResponse?.respondent_email ||
      (campus
        ? campus.email
        : session
          ? session.user.email
          : ["verified", "invited"].includes(form.access_mode) &&
              access?.intended_email_encrypted
            ? decryptPayload(
                access.intended_email_encrypted,
                config.encryptionSecret,
              ).email
            : undefined);
    const respondentContext = {
      ...(email ? { email } : {}),
      ...(campus?.name ? { name: campus.name } : {}),
      ...(editResponse?.respondent_name
        ? { name: editResponse.respondent_name, locked: true }
        : {}),
      source:
        editResponse?.respondent_source ||
        (campus
          ? "campus"
          : session
            ? "account"
            : ["verified", "invited"].includes(form.access_mode) &&
                access?.intended_email_encrypted
              ? "email_verified"
              : "self_reported"),
    };
    let copyAvailable = false;
    try {
      copyAvailable = !!mailConfig(process.env);
    } catch {
      /* Submission remains available without SMTP. */
    }
    if (
      body?.respondent &&
      email &&
      body.respondent.email !== email.toLowerCase()
    )
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        "Use the email address associated with this form's access or original response.",
      );
    const identityDocument = body?.respondent
      ? {
          respondent: body.respondent,
          respondentHash: riskHash(
            "form-recipient:" + form.id + ":" + body.respondent.email,
            config.riskSecret,
          ),
          copyRequested: body.copyRequested && copyAvailable,
        }
      : {};
    if (recovering && operation === "submissions") {
      const current =
        form.published_version_id === body.versionId &&
        ["Open", "Scheduled"].includes(form.state) &&
        (!form.opens_at || new Date(form.opens_at) <= new Date()) &&
        (!form.closes_at || new Date(form.closes_at) > new Date());
      sendJson(
        response,
        200,
        { committed: false, canRetry: !!current, receipt: null },
        requestId,
      );
      return true;
    }
    if (recovering && operation === "edits") {
      const original = checked(
        await db
          .from("idempotency_keys")
          .select("request_hash,result,expires_at")
          .eq("scope", "forms.edit:" + editResponse.id)
          .eq("key_hash", tokenHash(idempotency(request)))
          .maybeSingle(),
      );
      if (original && original.request_hash !== tokenHash(JSON.stringify(body)))
        throw new ApiError(
          409,
          "CONFLICT",
          "The original response edit does not match this request.",
        );
      if (original && new Date(original.expires_at) <= new Date())
        throw new ApiError(
          409,
          "INVALID_STATE",
          "The original edit recovery window has ended.",
        );
      const revision = original?.result?.revision;
      const receipt = original
        ? {
            responseId: editResponse.id,
            revision,
            copyQueued: !!checked(
              await db
                .from("form_respondent_copies")
                .select("id")
                .eq("response_id", editResponse.id)
                .eq("revision", revision)
                .maybeSingle(),
            ),
          }
        : null;
      sendJson(
        response,
        200,
        {
          committed: !!original,
          canRetry:
            !original &&
            body.versionId === published.id &&
            body.revision === editResponse.revision &&
            (!form.closes_at || new Date(form.closes_at) > new Date()),
          currentRevision: editResponse.revision,
          receipt,
        },
        requestId,
      );
      return true;
    }
    const bookedOptions = definition.fields.some((f) => f.uniqueChoice)
      ? checked(
          await db.rpc("form_booking_availability", {
            p_form: form.id,
            p_response: editResponse?.id || null,
          }),
        )
      : {};
    if (operation === "availability") {
      allowMethod(request, response, ["GET"]);
      sendJson(response, 200, { bookedOptions }, requestId);
      return true;
    }
    if (!operation) {
      const previous =
        form.one_response && (session || access)
          ? checked(
              await db.rpc("read_existing_form_response", {
                p_form: form.id,
                p_access_hash: rawAccess ? tokenHash(rawAccess) : null,
                p_actor: session?.user.id || null,
                p_identity_hash: campus
                  ? riskHash(
                      "form-campus:" + access.campus_subject_hash,
                      config.riskSecret,
                    )
                  : session
                    ? riskHash(
                        "form-identity:" + session.user.id,
                        config.riskSecret,
                      )
                    : null,
              }),
            )
          : null;
      const existingResponse = previous
        ? {
            responseId: previous.responseId,
            submittedAt: previous.submittedAt,
            bookings: previous.bookings,
            ...(previous.editSecret
              ? {
                  editToken: decryptPayload(
                    previous.editSecret,
                    config.encryptionSecret,
                  ).token,
                }
              : {}),
          }
        : undefined;
      // No owner, collaborator, token, private rule, or response-count projection.
      const settings = { ...definition.settings, access: "public" };
      // Availability can change without republishing the immutable questions.
      if (form.opens_at !== undefined) settings.opensAt = form.opens_at || "";
      if (form.closes_at !== undefined) settings.closesAt = form.closes_at || "";
      delete settings.hold;
      delete settings.retentionDays;
      delete settings.oneResponse;
      sendJson(
        response,
        200,
        {
          form: {
            id: form.id,
            slug: form.slug,
            status: form.state,
            ...definition,
            settings,
            versionId: published.id,
            version: published.version,
            respondentContext,
            bookedOptions,
            ...(existingResponse ? { existingResponse } : {}),
            ssoAvailable:
              !!providerConfig(process.env) &&
              ["public", "verified"].includes(form.access_mode),
            copyAvailable,
          },
        },
        requestId,
      );
      return true;
    }
    if (operation === "drafts") {
      if (!definition.settings.resume)
        throw new ApiError(
          409,
          "INVALID_STATE",
          "Save and resume is not enabled for this form.",
        );
      if (loading) {
        const draft = checked(
          await db
            .from("form_response_drafts")
            .select(
              "answers,version_id,respondent_name,respondent_email,copy_requested,revision",
            )
            .eq("form_id", form.id)
            .eq("resume_token_hash", tokenHash(body.resumeToken))
            .is("completed_at", null)
            .gt("expires_at", new Date().toISOString())
            .maybeSingle(),
        );
        if (!draft)
          throw new ApiError(
            404,
            "NOT_FOUND",
            "This saved draft is no longer available.",
          );
        if (draft.version_id !== published.id)
          throw new ApiError(
            409,
            "CONFLICT",
            "This form changed. Start a new response using the current questions.",
          );
        sendJson(
          response,
          200,
          {
            answers: draft.answers,
            versionId: draft.version_id,
            respondent: {
              name: draft.respondent_name || "",
              email: draft.respondent_email || email || "",
            },
            copyRequested: draft.copy_requested,
            revision: draft.revision || 1,
          },
          requestId,
        );
        return true;
      }
      if (body.draftRevision !== undefined) {
        const resume = body.resumeToken;
        const args = {
          p_document: {
            ...identityDocument,
            form: form.id,
            version: body.versionId,
            hash: tokenHash(resume),
            revision: body.draftRevision,
            answers: body.answers,
            access: access?.id || null,
            actor: session?.user.id || null,
            uploadHash: body.uploadToken ? tokenHash(body.uploadToken) : null,
          },
          p_session: session?.sessionId || null,
          p_key_hash: tokenHash(idempotency(request)),
          p_request_hash: tokenHash(JSON.stringify(body)),
        };
        if (recovering) {
          const value = checked(
            await db.rpc("inspect_identified_form_draft", args),
          );
          const receipt = value.receipt
            ? {
                revision: value.receipt.revision,
                expiresAt: value.receipt.expiresAt,
                createdAt: value.receipt.createdAt,
              }
            : null;
          sendJson(
            response,
            200,
            {
              committed: value.committed,
              canRetry: value.canRetry,
              currentRevision: value.currentRevision,
              receipt,
            },
            requestId,
          );
          return true;
        }
        if (body.versionId !== published.id)
          throw new ApiError(
            409,
            "CONFLICT",
            "This form changed. Reload before saving a draft.",
          );
        const errors = validateSubmission(definition, body.answers, true);
        if (Object.keys(errors).length)
          throw new ApiError(
            400,
            "VALIDATION_ERROR",
            "Check the draft answers.",
            errors,
          );
        const result = checked(
          await db.rpc("save_versioned_identified_form_draft", args),
        );
        sendJson(
          response,
          200,
          {
            resumeToken: resume,
            revision: result.revision,
            expiresAt: result.expiresAt,
            expiresInDays: draftDaysRemaining(
              result.createdAt,
              result.expiresAt,
            ),
          },
          requestId,
        );
        return true;
      }
      if (body.versionId !== published.id)
        throw new ApiError(
          409,
          "CONFLICT",
          "This form changed. Reload before saving a draft.",
        );
      const errors = validateSubmission(definition, body.answers, true);
      if (Object.keys(errors).length)
        throw new ApiError(
          400,
          "VALIDATION_ERROR",
          "Check the draft answers.",
          errors,
        );
      const resume = body.resumeToken || token();
      checked(
        await db.rpc("save_identified_form_draft", {
          p_document: {
            ...identityDocument,
            form: form.id,
            version: published.id,
            hash: tokenHash(resume),
            answers: body.answers,
            access: access?.id || null,
            actor: session?.user.id || null,
            uploadHash: body.uploadToken ? tokenHash(body.uploadToken) : null,
          },
        }),
      );
      const lifetime = checked(
        await db
          .from("form_response_drafts")
          .select("expires_at,created_at")
          .eq("form_id", form.id)
          .eq("resume_token_hash", tokenHash(resume))
          .single(),
      );
      sendJson(
        response,
        200,
        {
          resumeToken: resume,
          expiresAt: lifetime.expires_at,
          expiresInDays: draftDaysRemaining(
            lifetime.created_at,
            lifetime.expires_at,
          ),
        },
        requestId,
      );
      return true;
    }
    if (operation === "edits") {
      if (loading) {
        const answers = checked(
          await db
            .from("form_answers")
            .select("field_id,value")
            .eq("response_id", editResponse.id),
        );
        sendJson(
          response,
          200,
          {
            responseId: editResponse.id,
            revision: editResponse.revision,
            answers: Object.fromEntries(
              answers.map((a) => [a.field_id, a.value]),
            ),
            respondent: {
              name: editResponse.respondent_name || "",
              email: editResponse.respondent_email || email || "",
            },
            form: {
              id: form.id,
              slug: form.slug,
              status: form.state,
              ...definition,
              versionId: published.id,
              version: published.version,
              respondentContext,
              bookedOptions,
              copyAvailable,
            },
          },
          requestId,
        );
        return true;
      }
      const errors = validateSubmission(definition, body.answers);
      if (Object.keys(errors).length)
        throw new ApiError(
          400,
          "VALIDATION_ERROR",
          "Check the updated answers.",
          errors,
        );
      const result = checked(
        await db.rpc("edit_identified_form_response", {
          p_document: {
            ...identityDocument,
            form: form.id,
            response: editResponse.id,
            version: body.versionId,
            schemaHash: published.schema_hash,
            tokenHash: tokenHash(body.editToken),
            revision: body.revision,
            answers: body.answers,
            keyHash: tokenHash(idempotency(request)),
            requestHash: tokenHash(JSON.stringify(body)),
            actor: session?.user.id || null,
          },
        }),
      );
      sendJson(response, 200, result, requestId);
      return true;
    }
    if (body.versionId !== published.id)
      throw new ApiError(
        409,
        "CONFLICT",
        "This form changed. Reload it before submitting.",
      );
    const errors = validateSubmission(definition, body.answers);
    if (Object.keys(errors).length)
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        "Check your answers before submitting.",
        errors,
      );
    const edit = definition.settings.editing ? token() : null;
    const result = checked(
      await db.rpc("submit_identified_form_response", {
        p_document: {
          ...identityDocument,
          form: form.id,
          version: published.id,
          schemaHash: published.schema_hash,
          answers: body.answers,
          keyHash: tokenHash(key),
          requestHash: hash,
          accessHash: rawAccess ? tokenHash(rawAccess) : null,
          identityHash: campus
            ? riskHash(
                "form-campus:" + access.campus_subject_hash,
                config.riskSecret,
              )
            : session
              ? riskHash("form-identity:" + session.user.id, config.riskSecret)
              : access?.email_hash || null,
          actor: session?.user.id || null,
          editHash: edit ? tokenHash(edit) : null,
          editSecret: edit
            ? encryptPayload({ token: edit }, config.encryptionSecret)
            : null,
          resumeHash: body.resumeToken ? tokenHash(body.resumeToken) : null,
          uploadHash: body.uploadToken ? tokenHash(body.uploadToken) : null,
        },
      }),
    );
    sendJson(
      response,
      200,
      {
        responseId: result.responseId,
        submittedAt: result.submittedAt,
        copyQueued: result.copyQueued,
        ...(result.editSecret
          ? {
              editToken: decryptPayload(
                result.editSecret,
                config.encryptionSecret,
              ).token,
            }
          : {}),
      },
      requestId,
    );
    return true;
  }
  if (admin[1] === "recovery" && !admin[2]) {
    allowMethod(request, response, ["GET"]);
    const session = await requireSession(request, store, config),
      query = queryValues(
        url.searchParams,
        z
          .object({
            action: z.enum([
              "create",
              "duplicate",
              "archive",
              "restore",
              "state",
            ]),
            source: uuid.optional(),
            team: uuid.optional(),
          })
          .strict(),
      );
    if (
      (query.action === "create") === !!query.source ||
      (query.action !== "create" && query.team)
    )
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        "Recheck the exact original form action and source.",
      );
    const result = checked(
      await db.rpc("inspect_form_library_write", {
        p_actor: session.user.id,
        p_session: session.sessionId,
        p_source: query.source || null,
        p_action: query.action,
        p_key_hash: tokenHash(idempotency(request)),
        p_request_hash: null,
        p_team: query.team || null,
      }),
    );
    sendJson(
      response,
      200,
      {
        ...result,
        form: result.form ? await project(result.form, session.user.id) : null,
      },
      requestId,
    );
    return true;
  }
  if (admin[1] === "filters" && !admin[2]) {
    allowMethod(request, response, ["GET"]);
    const session = await requireSession(request, store, config);
    const p = queryValues(url.searchParams, formLibraryOptionsSchema);
    const result = checked(
      await db.rpc("list_form_library_options", {
        p_actor: session.user.id,
        p_kind: p.kind,
        p_page: p.page,
        p_size: p.pageSize,
        p_query: p.q || null,
      }),
    );
    sendJson(response, 200, result, requestId);
    return true;
  }
  const [, rawId, operation] = admin,
    id = rawId ? parse(uuid, rawId) : null;
  allowMethod(
    request,
    response,
    operation === "draft"
      ? ["GET", "PATCH"]
      : operation === "validate" ||
          operation === "publish" ||
          operation === "state" ||
          operation === "duplicate" ||
          operation === "restore"
        ? ["POST"]
        : operation === "versions"
          ? ["GET"]
          : id
            ? ["GET", "PATCH", "DELETE"]
            : ["GET", "POST"],
  );
  const session = await requireSession(request, store, config);
  if (request.method !== "GET") await requireCsrf(request, session, store);
  if (!id) {
    if (request.method === "GET") {
      const p = queryValues(url.searchParams, formLibraryQuerySchema),
        data = checked(
          await db.rpc("list_form_library", {
            p_actor: session.user.id,
            p_page: p.page,
            p_size: p.pageSize,
            p_query: p.q || null,
            p_team: p.team && p.team !== "chapter" ? p.team : null,
            p_chapter: p.team === "chapter",
            p_owner: p.owner || null,
            p_state: p.state || null,
            p_from: p.updatedFrom || null,
            p_to: p.updatedTo || null,
            p_template: p.template || null,
          }),
        );
      data.items = await Promise.all(
        data.items.map((row) => project(row, session.user.id)),
      );
      sendJson(response, 200, data, requestId);
      return true;
    }
    const body = await jsonBody(request, draftSchema, 512 * 1024),
      row = await libraryMutate(
        session,
        null,
        "create",
        null,
        {
          slug: body.slug,
          team_id: body.teamId || null,
          definition: body.definition,
        },
        body.template || null,
        body,
      );
    sendJson(
      response,
      200,
      { form: await project(row, session.user.id) },
      requestId,
    );
    return true;
  }
  if (!(await can(session.user.id, id, "view")))
    throw new ApiError(404, "NOT_FOUND", "This form is not available.");
  const row = checked(await db.from("forms").select("*").eq("id", id).single());
  if (request.method === "GET") {
    if (url.searchParams.has("mutation")) {
      if (operation)
        throw new ApiError(
          400,
          "VALIDATION_ERROR",
          "Use the selected form to recheck a write.",
        );
      const query = queryValues(
        url.searchParams,
        z.object({ mutation: z.enum(["draft", "publish"]) }).strict(),
      );
      const result = checked(
        await db.rpc("inspect_form_authoring_write", {
          p_actor: session.user.id,
          p_session: session.sessionId,
          p_id: id,
          p_action: query.mutation,
          p_key_hash: tokenHash(idempotency(request)),
          p_request_hash: null,
        }),
      );
      sendJson(
        response,
        200,
        { ...result, form: await project(result.form, session.user.id) },
        requestId,
      );
      return true;
    }
    if (operation === "versions") {
      sendJson(response, 200, { items: await versions(id) }, requestId);
      return true;
    }
    sendJson(
      response,
      200,
      { form: await project(row, session.user.id) },
      requestId,
    );
    return true;
  }
  if (operation === "validate") {
    const body = await jsonBody(
        request,
        z.object({ definition: formDraftDefinitionSchema }).strict(),
        512 * 1024,
      ),
      valid = formDefinitionSchema.safeParse(body.definition);
    sendJson(
      response,
      200,
      {
        valid: valid.success,
        issues: valid.success
          ? []
          : valid.error.issues.map((i) => ({
              path: i.path.join("."),
              message: i.message,
            })),
      },
      requestId,
    );
    return true;
  }
  if (operation === "duplicate") {
    const body = await jsonBody(
        request,
        z.object({ slug, revision: z.number().int().min(1) }).strict(),
        1024,
      ),
      copy = await libraryMutate(
        session,
        id,
        "duplicate",
        body.revision,
        { slug: body.slug },
        null,
        body,
      );
    sendJson(
      response,
      200,
      { form: await project(copy, session.user.id) },
      requestId,
    );
    return true;
  }
  const body = await jsonBody(
    request,
    z
      .object({
        revision: z.number().int().min(1),
        slug: slug.optional(),
        teamId: uuid.nullable().optional(),
        definition: formDraftDefinitionSchema.optional(),
        state: z.enum(["Open", "Closed", "Scheduled"]).optional(),
      })
      .strict(),
    512 * 1024,
  );
  let action =
    operation === "publish"
      ? "publish"
      : operation === "state"
        ? "state"
        : operation === "restore"
          ? "restore"
          : request.method === "DELETE"
            ? "archive"
            : "draft";
  if (action === "state" && !body.state)
    throw new ApiError(
      400,
      "VALIDATION_ERROR",
      "Choose the intended form availability state.",
    );
  if (["draft", "publish"].includes(action)) {
    const key = idempotency(request);
    // Fingerprint the original validated intent, including its expected
    // revision, before deriving publication data from a potentially newer row.
    authoringHash = tokenHash(JSON.stringify({ id, action, body }));
    const existing = checked(
      await db.rpc("inspect_form_authoring_write", {
        p_actor: session.user.id,
        p_session: session.sessionId,
        p_id: id,
        p_action: action,
        p_key_hash: tokenHash(key),
        p_request_hash: authoringHash,
      }),
    );
    if (existing.committed) {
      sendJson(
        response,
        200,
        { form: await project(existing.form, session.user.id) },
        requestId,
      );
      return true;
    }
  }
  const definition =
    action === "publish"
      ? parse(formDefinitionSchema, row.draft_definition)
      : body.definition;
  if (action === "draft" && !definition)
    throw new ApiError(
      400,
      "VALIDATION_ERROR",
      "A draft definition is required.",
    );
  if (
    action === "publish" &&
    definition.fields.some((f) => f.type === "file") &&
    process.env.UPLOADS_ENABLED !== "true"
  )
    throw new ApiError(
      409,
      "UPLOADS_NOT_READY",
      "File fields can be published after the private upload scanner is configured.",
    );
  if (action === "publish" && definition.settings.receipts) {
    mailConfig(process.env);
    if (
      !["verified", "invited", "internal"].includes(definition.settings.access)
    )
      throw new ApiError(
        409,
        "FORM_RECEIPT_IDENTITY",
        "Receipts require verified email, an individual invitation, or a signed-in chapter account.",
      );
    if (
      !checked(
        await db.rpc("form_receipt_ready", {
          p_form: id,
          p_hash: tokenHash(JSON.stringify(definition)),
        }),
      )
    )
      throw new ApiError(
        409,
        "FORM_DELIVERY_REVIEW_REQUIRED",
        "Save this draft, then review its delivery settings before publishing receipts.",
      );
  }
  const document = {
    ...(definition ? { definition: definitionBody(definition) } : {}),
    ...(body.slug ? { slug: body.slug } : {}),
    ...(body.teamId !== undefined ? { team_id: body.teamId } : {}),
    ...(body.state ? { state: body.state } : {}),
  };
  const changed = ["draft", "publish"].includes(action)
    ? await mutate(
        session,
        id,
        action,
        body.revision,
        document,
        action === "publish" ? tokenHash(JSON.stringify(definition)) : null,
      )
    : await libraryMutate(
        session,
        id,
        action,
        body.revision,
        document,
        null,
        body,
      );
  sendJson(
    response,
    200,
    { form: await project(changed, session.user.id) },
    requestId,
  );
  return true;
}
