// @vitest-environment jsdom
import React from 'react';
import {act,cleanup,render} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
import SiteAvailability from '../../src/ui/status/SiteAvailability';
const {apiMock}=vi.hoisted(()=>({apiMock:vi.fn()}));
vi.mock('@/lib/api',()=>({api:apiMock}));
const status={revision:1,is_live:true,message:'',redirect_url:'',button_text:'Chapter updates',auto_redirect:false};
let hidden=false,online=true;const saved=new Map<string,string>();
beforeEach(()=>{
 vi.useFakeTimers();hidden=false;online=true;saved.clear();apiMock.mockResolvedValue(status);
 vi.spyOn(document,'hidden','get').mockImplementation(()=>hidden);
 vi.spyOn(navigator,'onLine','get').mockImplementation(()=>online);
 vi.stubGlobal('localStorage',{getItem:(k:string)=>saved.get(k)??null,setItem:(k:string,v:string)=>saved.set(k,v),removeItem:(k:string)=>saved.delete(k)});
});
afterEach(()=>{cleanup();vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();apiMock.mockReset();});
async function mount(){await act(async()=>{render(<MemoryRouter><SiteAvailability><main>Chapter</main></SiteAvailability></MemoryRouter>);});}
describe('availability polling cost and freshness',()=>{
 it('does no background or offline polling, then checks on becoming visible/online',async()=>{
  await mount();expect(apiMock).toHaveBeenCalledTimes(1);
  hidden=true;await act(async()=>{vi.advanceTimersByTime(90000);});expect(apiMock).toHaveBeenCalledTimes(1);
  hidden=false;online=false;await act(async()=>{document.dispatchEvent(new Event('visibilitychange'));vi.advanceTimersByTime(30000);});expect(apiMock).toHaveBeenCalledTimes(1);
  online=true;await act(async()=>{window.dispatchEvent(new Event('online'));});expect(apiMock).toHaveBeenCalledTimes(2);
 });
 it('reuses another tabs fresh public snapshot but forces an administrator availability change',async()=>{
  await mount();await act(async()=>{vi.advanceTimersByTime(20000);});
  saved.set('gdg:public-availability:v1',JSON.stringify({at:Date.now(),status}));
  await act(async()=>{vi.advanceTimersByTime(10000);window.dispatchEvent(new Event('focus'));});expect(apiMock).toHaveBeenCalledTimes(1);
  await act(async()=>{window.dispatchEvent(new Event('gdg:site-status-changed'));});expect(apiMock).toHaveBeenCalledTimes(2);
 });
 it('does not reuse an old snapshot beyond the maintenance freshness window',async()=>{
  await mount();await act(async()=>{vi.advanceTimersByTime(30000);});expect(apiMock).toHaveBeenCalledTimes(2);
 });
});
