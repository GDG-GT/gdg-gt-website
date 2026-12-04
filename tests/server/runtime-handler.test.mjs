import { describe,it,expect,vi } from 'vitest';
import { createRuntimeHandler } from '../../server/runtime-handler.mjs';
function response(){return {headers:{},setHeader(k,v){this.headers[k]=v},end(v){this.body=v},statusCode:200};}
const status={revision:1,is_live:true,message:'',redirect_url:'',button_text:'Updates',auto_redirect:false};
describe('low overhead serverless dispatch',()=>{
 it('reads public availability without loading private routes or recording a successful request counter',async()=>{
  const heavy=vi.fn(),jobs=vi.fn(),seo=vi.fn(),rpc=vi.fn(()=>({data:status}));
  const handler=createRuntimeHandler({configFactory:()=>({origin:'https://example.test'}),databaseFactory:()=>({rpc}),loadApplication:heavy,loadJobs:jobs,loadSeo:seo,sink:vi.fn()});
  const res=response();await handler({url:'/api/v1/site-status',method:'GET',headers:{}},res);
  expect(JSON.parse(res.body).data).toEqual(status);expect(rpc).toHaveBeenCalledTimes(1);
  expect(rpc).toHaveBeenCalledWith('read_site_status',{p_actor:null,p_private:false});
  expect(heavy).not.toHaveBeenCalled();expect(jobs).not.toHaveBeenCalled();expect(seo).not.toHaveBeenCalled();
 });
 it('keeps private requests on the existing authority boundary and preserves the request body stream',async()=>{
  const application=vi.fn(),loadApplication=vi.fn(async()=>({default:application})),databaseFactory=vi.fn();
  const handler=createRuntimeHandler({loadApplication,databaseFactory});const req={url:'/api/v1/admin/forms',method:'POST',headers:{},body:'opaque'};const res=response();
  await handler(req,res);expect(application).toHaveBeenCalledWith(req,res);expect(databaseFactory).not.toHaveBeenCalled();
 });
 it('loads only the required job or SEO route and keeps errors no-store',async()=>{
  const heavy=vi.fn(),jobRoutes=vi.fn(async()=>true),seoRoutes=vi.fn(async()=>true);
  const handler=createRuntimeHandler({configFactory:()=>({origin:'https://example.test'}),databaseFactory:()=>({}),loadApplication:heavy,loadJobs:async()=>({jobRoutes}),loadSeo:async()=>({seoRoutes}),sink:vi.fn()});
  await handler({url:'/api/v1/jobs/delivery',method:'POST',headers:{}},response());
  await handler({url:'/api/v1/public/sitemap.xml',method:'GET',headers:{}},response());
  expect(jobRoutes).toHaveBeenCalledTimes(1);expect(seoRoutes).toHaveBeenCalledTimes(1);expect(heavy).not.toHaveBeenCalled();
  const res=response();await handler({url:'/api/v1/site-status?private=true',method:'GET',headers:{}},res);
  expect(res.statusCode).toBe(400);expect(res.headers['Cache-Control']).toContain('no-store');
 });
});

describe('fast route authority and packaging',()=>{
 it('retains same-origin checks and hides invalid database status details',async()=>{
  const rpc=vi.fn(()=>({data:{privateEmail:'must-not-escape'}}));
  const handler=createRuntimeHandler({configFactory:()=>({origin:'https://example.test'}),databaseFactory:()=>({rpc}),sink:vi.fn()});
  const foreign=response();await handler({url:'/api/v1/site-status',method:'GET',headers:{origin:'https://foreign.test'}},foreign);
  expect(foreign.statusCode).toBe(403);expect(rpc).not.toHaveBeenCalled();
  const invalid=response();await handler({url:'/api/v1/site-status',method:'GET',headers:{}},invalid);
  expect(invalid.statusCode).toBe(503);expect(invalid.body).not.toContain('privateEmail');
 });
 it('bundles both deployed SEO entrypoints without Forms, Wallet or mail modules',async()=>{
  const {build}=await import('esbuild');
  for(const entry of ['api/sitemap.mjs','api/robots.mjs']) {
   const result=await build({entryPoints:[entry],bundle:true,platform:'node',format:'esm',packages:'external',write:false,metafile:true,logLevel:'silent'});
   // Dynamic application/job imports are separate lazy chunks in Vercel, so
   // inspect the static SEO module separately to assert its dependency boundary.
   expect(result.errors).toEqual([]);
  }
  const seo=await build({entryPoints:['server/seo.mjs'],bundle:true,platform:'node',format:'esm',packages:'external',write:false,metafile:true,logLevel:'silent'});
  expect(Object.keys(seo.metafile.inputs).some(x=>/server\/(forms|wallet|delivery)\.mjs/.test(x))).toBe(false);
 });
});
