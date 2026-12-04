import { ApiError } from "./http.mjs";

// This status is safe before respondent authentication: it carries no title,
// questions, recipient information, counts or private form settings.
export function assertFormIntakeOpen(form, now = Date.now()) {
  if (
    form.state === "Closed" ||
    (form.closes_at && Date.parse(form.closes_at) <= now)
  )
    throw new ApiError(409, "FORM_CLOSED", "This form is no longer accepting responses.");
  if (form.opens_at && Date.parse(form.opens_at) > now)
    throw new ApiError(409, "FORM_NOT_OPEN", "This form is not open yet.");
}
