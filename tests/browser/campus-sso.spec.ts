import {test,expect} from './public-fixture';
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
