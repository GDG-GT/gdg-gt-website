import {test,expect} from './public-fixture';
test('exclusive slots disable booked times and recover a simultaneous booking without discarding identity',async({page})=>{
 const field='a1610000-0000-4000-8000-000000000010', one='a1610000-0000-4000-8000-000000000011', two='a1610000-0000-4000-8000-000000000012';
 let availability:Record<string,string[]>={[field]:[one]},attempts=0;
 await page.route('**/api/v1/forms/booking-fixture**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path.endsWith('/availability'))return route.fulfill({json:{data:{bookedOptions:availability}}});
  if(path.endsWith('/submissions')){attempts++;if(attempts===1){availability={[field]:[one,two]};return route.fulfill({status:409,json:{error:{code:'SLOT_TAKEN',message:'That time was just booked. Choose another available slot.'}}});}return route.fulfill({json:{data:{responseId:'a1610000-0000-4000-8000-000000000020',submittedAt:new Date().toISOString(),copyQueued:false}}});}
  return route.fulfill({json:{data:{form:{id:'a1610000-0000-4000-8000-000000000002',slug:'booking-fixture',status:'Open',versionId:'a1610000-0000-4000-8000-000000000003',version:1,title:'Interview times',description:'Friday, December 4 · Eastern time',sections:[{id:'a1610000-0000-4000-8000-000000000004',title:'Choose a time',description:''}],fields:[{id:field,sectionId:'a1610000-0000-4000-8000-000000000004',type:'dropdown',label:'Interview time',description:'15 minutes',required:true,sensitive:false,uniqueChoice:true,options:['1:30–1:45 PM','1:45–2:00 PM','2:00–2:15 PM'],optionIds:[one,two,'a1610000-0000-4000-8000-000000000013']}],settings:{access:'public',limit:0,resume:false,editing:false,receipts:false,confirmation:'Your interview is booked.',opensAt:'',closesAt:'',review:false},bookedOptions:availability}}}});
 });
 await page.goto('/forms/booking-fixture');
 await expect(page.getByRole('radio',{name:/1:30/})).toBeDisabled();
 await page.screenshot({path:test.info().outputPath('booking.png'),fullPage:true});
 await page.getByLabel('Your name',{exact:false}).fill('Fictional Person');await page.getByLabel('Your email',{exact:false}).fill('person@example.test');
 await page.getByRole('radio',{name:/^1:45–2:00 PM/}).check();await page.getByRole('button',{name:'Submit response',exact:true}).click();
 await expect(page.getByText('That time was just booked. Choose another available slot.',{exact:true})).toBeVisible();
 await expect(page.getByLabel('Your name',{exact:false})).toHaveValue('Fictional Person');
 await expect(page.getByRole('radio',{name:/^1:45–2:00 PM/})).toBeDisabled();await page.getByRole('radio',{name:/2:00–2:15/}).check();
 await page.getByRole('button',{name:'Submit response',exact:true}).click();await expect(page.getByText('Your interview is booked.',{exact:true})).toBeVisible();expect(attempts).toBe(2);
});
