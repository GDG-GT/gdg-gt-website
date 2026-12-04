import { ApiError, apiBoundary, allowMethod, checkOrigin, sendJson } from './lib/http.mjs';
import { serverConfig } from './config.mjs';
import { serverDatabase } from './db/client.mjs';
import { databaseResult } from './lib/validation.mjs';
import { publicSiteStatus } from '../shared/site-status.mjs';
import { createTelemetryLogger } from './lib/telemetry.mjs';

// Frequent public reads/jobs must not import Forms, Wallet, mail or media until
// that route needs them. Private requests retain the original authority boundary.
export function createRuntimeHandler({ configFactory=serverConfig, databaseFactory=serverDatabase,
 loadApplication=()=>import('./handler.mjs'), loadJobs=()=>import('./jobs.mjs'), loadSeo=()=>import('./seo.mjs'), sink=console.info }={}) {
 let context;
 return async function runtimeHandler(request,response) {
  const path=new URL(request.url,'https://runtime.invalid').pathname;
  if(!['/api/v1/site-status','/api/v1/health','/api/v1/public/sitemap.xml','/api/v1/public/robots.txt'].includes(path) && !path.startsWith('/api/v1/jobs/')) {
   const application=await loadApplication();
   return application.default(request,response);
  }
  let log=createTelemetryLogger({sink});
  return apiBoundary(request,response,async requestId=>{
   context||={config:configFactory(),db:databaseFactory()};
   log=createTelemetryLogger({db:context.db,sink,metrics:'signals'});
   if(path==='/api/v1/site-status'||path==='/api/v1/health') {
    checkOrigin(request,context.config.origin);
    allowMethod(request,response,['GET']);
    if(new URL(request.url,context.config.origin).search)throw new ApiError(400,'VALIDATION_ERROR','Unexpected query controls.');
    let result={ok:true};
    if(!path.endsWith('/health')) {
     const safe=publicSiteStatus.safeParse(databaseResult(await context.db.rpc('read_site_status',{p_actor:null,p_private:false})));
     if(!safe.success) throw new ApiError(503,'TEMPORARILY_UNAVAILABLE','Site availability could not be checked.');
     result=safe.data;
    }
    return sendJson(response,200,result,requestId);
   }
   if(!path.startsWith('/api/v1/jobs/')) checkOrigin(request,context.config.origin);
   const routes=path.startsWith('/api/v1/jobs/')?(await loadJobs()).jobRoutes:(await loadSeo()).seoRoutes;
   if(!await routes(request,response,{...context,requestId}))throw new ApiError(404,'NOT_FOUND','This endpoint was not found.');
  },{log:record=>log(record)});
 };
}
export default createRuntimeHandler();
