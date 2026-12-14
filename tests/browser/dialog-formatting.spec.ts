import { test, expect, accessibility, fictionalManagedAccount } from "./public-fixture";

async function reviewAccount(page: import("@playwright/test").Page) {
  await page.goto("/admin/users");
  const row = page.getByRole("row").filter({ hasText: fictionalManagedAccount.email });
  await row.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByLabel(/^Display name/).fill("FictionalAccount".repeat(6));
  await page.getByLabel(/^Account role/).selectOption("blog_editor");
  await page.getByLabel(/^Confirm your own password/).fill("Fictional browser password");
  await page.getByRole("button", { name: "Save account", exact: true }).click();
  return page.getByRole("dialog");
}

test("account review wraps long details and keeps confirmation reachable in a short viewport", async ({ page, fixture }, info) => {
  fixture.authenticated = true;
  fixture.accountReview = true;
  await page.setViewportSize({ width: 320, height: 480 });
  const dialog = await reviewAccount(page);
  const confirm = dialog.getByRole("button", { name: "Confirm account change" });
  await expect(confirm).toBeEnabled();
  await confirm.scrollIntoViewIfNeeded();
  const bounds = await dialog.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(8);
  expect(bounds!.y).toBeGreaterThanOrEqual(8);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(312);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(472);
  expect(await dialog.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  const details = await dialog.locator("dl > div").evaluateAll(rows => rows.map(e => {
    const label = e.querySelector("dt")!.getBoundingClientRect();
    const value = e.querySelector("dd")!.getBoundingClientRect();
    return value.y >= label.bottom;
  }));
  expect(details).toEqual([true, true]);
  expect(await accessibility(page)).toEqual([]);
  expect(fixture.accountWrites).toEqual([]);
  await dialog.screenshot({ path: info.outputPath("account-review-compact.png") });
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(page.getByRole("button", { name: "Save account", exact: true })).toBeFocused();
});

test("account confirmation explains pending work and prevents duplicate submissions", async ({ page, fixture }, info) => {
  fixture.authenticated = true;
  fixture.accountReview = true;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/v1/admin/users/" + fictionalManagedAccount.id, async route => {
    if (route.request().method() === "PATCH") await pending;
    await route.fallback();
  });
  const dialog = await reviewAccount(page);
  await expect(dialog.locator("dl dt").first()).toHaveCSS("font-weight", "500");
  await expect(dialog.locator("dl dd").first()).toHaveCSS("font-weight", "600");
  await dialog.screenshot({ path: info.outputPath("account-review-desktop.png") });
  try {
    await dialog.getByRole("button", { name: "Confirm account change" }).click();
    await expect(dialog.getByRole("status")).toContainText("Saving account changes");
    await expect(dialog.getByRole("button", { name: "Saving account…" })).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Keep editing" })).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeDisabled();
    await expect(dialog).toHaveAttribute("aria-busy", "true");
    await dialog.screenshot({ path: info.outputPath("account-review-saving.png") });
  } finally { release(); }
  await expect(page.getByText(/Account update confirmed by the server/)).toBeVisible();
  expect(fixture.accountWrites).toHaveLength(1);
  expect(fixture.accountCommitted).toBe(1);
});

test("profile campus linking uses account discovery and retains a usable error state", async ({ page, fixture }) => {
  fixture.authenticated = true;
  let attempts = 0;
  await page.route("**/api/v1/sso/options?link=1", route => route.fulfill({ json: { data: { available: true } } }));
  await page.route("**/api/v1/sso/start", route => {
    expect(route.request().postDataJSON()).toEqual({ purpose: "workspace", returnTo: "/admin", link: true });
    expect(route.request().headers()["x-csrf-token"]).toBeTruthy();
    expect(route.request().headers()["x-session-binding"]).toBeTruthy();
    attempts++;
    return route.fulfill({ status: 503, json: { error: { code: "SSO_UNAVAILABLE", message: "Campus sign-in is temporarily unavailable. Try again shortly." } } });
  });
  await page.goto("/admin/profile");
  const connect = page.getByRole("button", { name: "Connect Georgia Tech sign-in" });
  await connect.click();
  await expect(page.getByRole("alert")).toContainText("temporarily unavailable");
  await expect(connect).toBeEnabled();
  expect(attempts).toBe(1);
  expect(fixture.unexpected).toEqual([]);
});
