import { test, expect, fictionalBuilderForm } from "./public-fixture";
import type { Page, Locator } from "@playwright/test";

test("returning GT respondent sees the saved booking and edits that response instead of booking twice", async ({
  page,
}) => {
  const form = {
    ...fictionalBuilderForm,
    slug: "returning-fixture",
    status: "Open",
    version: 1,
    versionId: "fbbb0000-0000-4000-8000-000000000019",
    respondentContext: {
      name: "Fictional Respondent",
      email: "person@example.test",
      source: "campus",
    },
    settings: { ...fictionalBuilderForm.settings, editing: true },
    existingResponse: {
      responseId: "fbbb0000-0000-4000-8000-000000000099",
      submittedAt: "2026-12-01T12:00:00Z",
      bookings: [
        {
          label: "Interview time on Friday, December 4",
          value: "5:45–6:00 PM",
        },
      ],
      editToken: "e".repeat(43),
    },
  };
  const writes: string[] = [];
  await page.route("**/api/v1/forms/returning-fixture**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "POST") writes.push(path);
    if (path.endsWith("/edits/load"))
      return route.fulfill({
        json: {
          data: {
            form: { ...form, existingResponse: undefined },
            responseId: form.existingResponse.responseId,
            revision: 0,
            answers: {},
            respondent: {
              name: "Fictional Respondent",
              email: "person@example.test",
            },
          },
        },
      });
    return route.fulfill({ json: { data: { form } } });
  });
  await page.goto("/forms/returning-fixture#access=" + "a".repeat(43));
  await expect(
    page.getByRole("heading", { name: "You’ve already responded." }),
  ).toBeVisible();
  await expect(page.getByText("5:45–6:00 PM")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Submit response", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Your name *")).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: test.info().outputPath("existing-booking.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Review or change your response" })
    .click();
  await expect(page.getByLabel("Your name *")).toHaveValue(
    "Fictional Respondent",
  );
  expect(writes).toEqual(["/api/v1/forms/returning-fixture/edits/load"]);
});

async function contentInset(panel: Locator) {
  await expect(panel).toBeVisible();
  const result = await panel.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return [...element.children]
      .filter((child) => child.getBoundingClientRect().height > 0)
      .map((child) => {
        const r = child.getBoundingClientRect();
        return {
          tag: child.tagName,
          left: r.left - box.left,
          right: box.right - r.right,
          top: r.top - box.top,
          bottom: box.bottom - r.bottom,
        };
      });
  });
  for (const child of result) {
    expect(child.left, child.tag + " left inset").toBeGreaterThanOrEqual(23);
    expect(child.right, child.tag + " right inset").toBeGreaterThanOrEqual(23);
    expect(child.top, child.tag + " top inset").toBeGreaterThanOrEqual(23);
    expect(child.bottom, child.tag + " bottom inset").toBeGreaterThanOrEqual(
      23,
    );
  }
}
async function installForm(page: Page, status = "Open") {
  const form = {
    ...fictionalBuilderForm,
    slug: "layout-fixture",
    status,
    version: 1,
    versionId: "fbbb0000-0000-4000-8000-000000000019",
    fields: [],
    settings: {
      ...fictionalBuilderForm.settings,
      editing: true,
      resume: true,
      review: false,
    },
  };
  await page.route("**/api/v1/forms/layout-fixture**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/submissions"))
      return route.fulfill({
        json: {
          data: {
            responseId: "fbbb0000-0000-4000-8000-000000000099",
            editToken: "e".repeat(43),
            revision: 1,
            copyQueued: false,
          },
        },
      });
    if (path.endsWith("/drafts"))
      return route.fulfill({
        json: {
          data: {
            revision: 1,
            resumeToken: route.request().postDataJSON().resumeToken,
            expiresAt: "2099-12-04T18:00:00Z",
          },
        },
      });
    return route.fulfill({ json: { data: { form } } });
  });
  await page.goto("/forms/layout-fixture");
}

test("campus access never flashes an email-link gate while options are loading", async ({
  page,
}) => {
  let resolve!: () => void;
  const waiting = new Promise<void>((done) => {
    resolve = done;
  });
  let requests = 0;
  await page.route("**/api/v1/forms/layout-fixture", (r) =>
    r.fulfill({
      status: 403,
      json: {
        error: { code: "ACCESS_REQUIRED", message: "Sign-in required." },
      },
    }),
  );
  await page.route("**/api/v1/sso/options?form=layout-fixture", async (r) => {
    requests++;
    await waiting;
    return r.fulfill({ json: { data: { available: true, method: "campus" } } });
  });
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(window, { accessScreenHistory: seen });
    new MutationObserver(() => {
      const heading = document.querySelector("#form-access-title");
      if (heading) seen.push(heading.textContent || "");
      if (
        [...document.querySelectorAll("button")].some((e) =>
          e.textContent?.includes("Request verification link"),
        )
      )
        seen.push("email gate");
    }).observe(document, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  await page.goto("/forms/layout-fixture");
  await expect(
    page.getByRole("status", { name: "Loading form" }),
  ).toBeVisible();
  await expect.poll(() => requests).toBe(1);
  await expect(
    page.getByRole("button", { name: "Request verification link" }),
  ).toHaveCount(0);
  resolve();
  await expect(
    page.getByRole("heading", { name: "Sign in with Georgia Tech" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Verify with Georgia Tech" }),
  ).toBeVisible();
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { accessScreenHistory: string[] }
      ).accessScreenHistory.every(
        (text) => text === "Sign in with Georgia Tech",
      ),
    ),
  ).toBe(true);
  expect(requests).toBe(1);
});

test("closed form has consistent padding for every content and action edge", async ({
  page,
}) => {
  await installForm(page, "Closed");
  await contentInset(page.locator(".gt-public-form-content"));
});

test("submitted response keeps its private edit link inset and separated from the confirmation", async ({
  page,
}, info) => {
  await installForm(page);
  await page.getByLabel("Your name *").fill("Fictional Respondent");
  await page.getByLabel("Your email *").fill("fictional@example.test");
  await page
    .getByRole("button", { name: "Submit response", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Response submitted." }),
  ).toBeVisible();
  const panel = page.getByRole("region", { name: "Your private edit link" });
  await contentInset(panel);
  const box = await panel.boundingBox(),
    above = await page.locator(".gt-public-form-sheet").first().boundingBox();
  expect(box!.y - (above!.y + above!.height)).toBeGreaterThanOrEqual(23);
  const action = page.getByRole("link", { name: "Explore upcoming events" });
  const positions = await action.evaluate((e) => {
    const r = e.getBoundingClientRect(),
      icon = e.querySelector("svg")!.getBoundingClientRect();
    return {
      height: r.height,
      iconTop: icon.top - r.top,
      iconBottom: icon.bottom - r.top,
    };
  });
  expect(positions.iconTop).toBeGreaterThanOrEqual(0);
  expect(positions.iconBottom).toBeLessThanOrEqual(positions.height);
  await page.screenshot({
    path: info.outputPath("submitted-private-link.png"),
    fullPage: true,
  });
});

test("saved draft keeps its private resume link inset and offline notice readable", async ({
  page,
}) => {
  await installForm(page);
  await page.getByLabel("Your name *").fill("Fictional Respondent");
  await page.getByLabel("Your email *").fill("fictional@example.test");
  await page.getByRole("button", { name: "Save and resume later" }).click();
  await contentInset(
    page.getByRole("region", { name: "Your private resume link" }),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  const notice = page.locator(".gt-public-form-content[role=status]");
  await expect(notice).toContainText("You’re offline.");
  await contentInset(notice);
});

// Review each root workspace, including empty/error panels. Populated detail
// states are covered by the existing composition suites.
test('every workspace root keeps direct panel headings and actions inside its surface', async ({ page, fixture }) => {
  test.setTimeout(90000);
  fixture.authenticated = true;
  let release!: () => void;
  let backgroundReads = 0;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/v1/layout-background-read', async route => {
    backgroundReads++;
    await pending;
    await route.fulfill({ status: 204, body: '' }).catch(() => {});
  });
  // A long-lived background read must not prevent checking the rendered UI.
  await page.addInitScript(() => {
    void fetch('/api/v1/layout-background-read').catch(() => {});
  });
  // These roots deliberately exercise their retryable unavailable states;
  // populated finance/content/communications states use composition fixtures.
  const unavailable = new Set([
    '/admin/members/capabilities', '/admin/members', '/admin/rewards',
    '/admin/communications/tasks', '/admin/communications/tasks/capabilities',
    '/admin/channels', '/admin/channels/capabilities', '/admin/whiteboards', '/admin/whiteboards/capabilities',
    '/admin/finances/capabilities', '/admin/finances', '/admin/budgets', '/admin/finances/report',
    '/admin/newsletter/capabilities', '/admin/newsletter/campaigns',
    '/admin/content-records/sponsors/capabilities', '/admin/content-records/sponsors',
    '/admin/linktree/capabilities', '/admin/linktree/profiles',
    '/admin/site-content/pages', '/admin/site-content/pages/capabilities',
    '/admin/content-records/resources/capabilities', '/admin/content-records/resources',
    '/admin/media', '/admin/blog/capabilities', '/admin/blog/posts', '/admin/blog/categories',
    '/admin/projects/capabilities', '/admin/projects', '/admin/site-status', '/admin/privacy',
    '/admin/operations', '/admin/app-notifications',
  ]);
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.slice('/api/v1'.length);
    if (route.request().method() === 'GET' && unavailable.has(path)) return route.fulfill({status:503,json:{error:{code:'TEMPORARILY_UNAVAILABLE',message:'Fictional service temporarily unavailable.'}}});
    return route.fallback();
  });
  const paths = [
    '/admin', '/admin/events', '/admin/forms', '/admin/members', '/admin/rewards',
    '/admin/teams', '/admin/communications', '/admin/channels', '/admin/whiteboard',
    '/admin/finances', '/admin/newsletter', '/admin/sponsors', '/admin/linktree',
    '/admin/content', '/admin/resources', '/admin/gallery', '/admin/media', '/admin/blog',
    '/admin/projects', '/admin/users', '/admin/site-status', '/admin/audit-log',
    '/admin/privacy', '/admin/operations', '/admin/guide', '/admin/profile', '/admin/notifications',
  ];
  try {
    for (const path of paths) {
      await test.step(path, async () => {
        const previousReads = backgroundReads;
        await page.goto(path);
        await expect(page.locator('#workspace-content h1').first()).toBeVisible();
        await expect(page.getByRole('status', { name: 'Loading workspace', exact: true })).toHaveCount(0);
        await expect.poll(() => backgroundReads).toBeGreaterThan(previousReads);
        // Measure the rendered layout after its fonts and paint settle. A
        // background connection is intentionally still open on every page.
        await page.evaluate(async () => {
          await document.fonts.ready;
          await new Promise<void>(resolve => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          });
        });
        const issues = await page.evaluate(() => {
          const findings: string[] = [];
          for (const panel of document.querySelectorAll('#workspace-content .gt-panel')) {
            const box = panel.getBoundingClientRect();
            if (!box.width || !box.height || getComputedStyle(panel).visibility === 'hidden') continue;
            for (const child of panel.children) {
              if (!child.matches('h1,h2,h3,p,button,a')) continue;
              const r = child.getBoundingClientRect();
              if (!r.width || !r.height || getComputedStyle(child).position === 'absolute') continue;
              if (r.left - box.left < 12 || box.right - r.right < 12) findings.push(child.tagName + ': ' + child.textContent?.slice(0,80));
            }
          }
          return findings;
        });
        expect(issues, path).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), path).toBe(true);
      });
    }
    expect(fixture.writes).toEqual([]);
    expect(fixture.unexpected).toEqual([]);
  } finally {
    release();
  }
});
