import {test,expect,accessibility,fictionalBuilderForm} from './public-fixture';
test('GT-only form offers campus sign-in and no email fallback',async({page})=>{
 await page.route('**/api/v1/forms/campus-fixture',r=>r.fulfill({status:403,json:{error:{code:'ACCESS_REQUIRED',message:'Georgia Tech sign-in required.'}}}));
 await page.route('**/api/v1/sso/options?form=campus-fixture',r=>r.fulfill({json:{data:{available:true,method:'campus'}}}));
 await page.route('**/api/v1/sso/start',r=>{expect(r.request().postDataJSON()).toEqual({purpose:'form',slug:'campus-fixture'});return r.fulfill({status:503,json:{error:{code:'SSO_UNAVAILABLE',message:'Sign-in could not start. Try again.'}}});});
 await page.goto('/forms/campus-fixture');
 await expect(page.getByRole('heading',{name:'Sign in with Georgia Tech'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Request verification link'})).toHaveCount(0);
 const bounds=await page.locator('.gt-form-access').boundingBox();expect(bounds?.width).toBeLessThanOrEqual(480);
 await page.screenshot({path:test.info().outputPath('campus-sign-in.png'),fullPage:true});
 await page.getByRole('button',{name:'Verify with Georgia Tech'}).click();
 await expect(page.getByRole('alert')).toContainText('Sign-in could not start. Try again.');
 await expect(page.getByRole('button',{name:'Verify with Georgia Tech'})).toBeEnabled();
});
test('scanner web sign-in retains gate and offers GT sign-in after it',async({page,fixture})=>{
 fixture.authenticated=false;
 await page.route('**/api/v1/auth/gate',r=>r.fulfill({json:{data:{gateValid:true}}}));
 await page.route('**/api/v1/sso/options',r=>r.fulfill({json:{data:{available:true}}}));
 await page.goto('/admin/scanner');
 await expect(page.getByRole('button',{name:'Sign in with Georgia Tech'})).toHaveCount(0);
 await page.getByLabel('Access code').fill('fictional-gate');await page.getByRole('button',{name:'Continue',exact:true}).click();
 await expect(page.getByRole('button',{name:'Sign in with Georgia Tech'})).toBeVisible();
 await expect(page.getByLabel('Password',{exact:true})).toBeVisible();
});

for (const stage of ["initial", "options", "start"] as const) {
  test(`closed campus form replaces sign-in at ${stage}`, async ({page}) => {
    const requests: string[] = [];
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/api/v1/sso/")) requests.push(path);
    });
    const closed = {status:409,json:{error:{code:"FORM_CLOSED",message:"This form is no longer accepting responses."}}};
    await page.route("**/api/v1/forms/closed-campus-fixture", route => route.fulfill(stage === "initial" ? closed : {status:403,json:{error:{code:"ACCESS_REQUIRED",message:"Georgia Tech sign-in required."}}}));
    await page.route("**/api/v1/sso/options?form=closed-campus-fixture", route => route.fulfill(stage === "options" ? closed : {json:{data:{available:true,method:"campus"}}}));
    await page.route("**/api/v1/sso/start", route => route.fulfill(closed));
    await page.goto("/forms/closed-campus-fixture");
    if (stage === "start") {
      await expect(page.getByRole("heading", {name:"Sign in with Georgia Tech"})).toBeVisible();
      await page.getByRole("button", {name:"Verify with Georgia Tech"}).click();
    }
    const heading = page.getByRole("heading", {name:"This form is closed"});
    await expect(heading).toBeVisible();
    if (stage === "start") await expect(heading).toBeFocused();
    await expect(page.getByText("This form is no longer accepting responses.")).toBeVisible();
    await expect(page.getByRole("button", {name:/Verify with Georgia Tech|Request verification link/})).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    if (stage === "initial") expect(requests).toEqual([]);
    else expect(requests).toEqual(stage === "options" ? ["/api/v1/sso/options"] : ["/api/v1/sso/options", "/api/v1/sso/start"]);
    expect(await accessibility(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({path:test.info().outputPath(`closed-campus-${stage}.png`),fullPage:true});
  });
}

test("future campus form explains that it is not open without asking for sign-in", async ({page}) => {
  await page.route("**/api/v1/forms/future-campus-fixture", route => route.fulfill({status:409,json:{error:{code:"FORM_NOT_OPEN",message:"This form is not open yet."}}}));
  await page.goto("/forms/future-campus-fixture");
  await expect(page.getByRole("heading", {name:"This form is not open yet"})).toBeVisible();
  await expect(page.getByRole("button", {name:"Verify with Georgia Tech"})).toHaveCount(0);
  expect(await accessibility(page)).toEqual([]);
});

test("a scheduled form whose opening time has passed displays its fields", async ({page}) => {
  await page.route("**/api/v1/forms/started-campus-fixture", route => route.fulfill({json:{data:{form:{...fictionalBuilderForm,status:"Scheduled",version:1,versionId:"fbbb0000-0000-4000-8000-000000000019",settings:{...fictionalBuilderForm.settings,opensAt:"2000-01-01T00:00:00Z"}}}}}));
  await page.goto("/forms/started-campus-fixture");
  await expect(page.getByLabel("Your name *")).toBeVisible();
  await expect(page.getByText("Not accepting responses",{exact:true})).toHaveCount(0);
});
