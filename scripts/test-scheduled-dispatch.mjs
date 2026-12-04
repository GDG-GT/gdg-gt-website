import {readFile,readdir} from 'node:fs/promises';
import {disposablePostgres} from './lib/disposable-postgres.mjs';
const db=await disposablePostgres('dispatch-test');
async function sql(text){const r=await db.sql(text);if(r.code!==0)throw Error(r.stderr);return r.stdout;}
try{
 await sql('CREATE ROLE anon NOLOGIN;CREATE ROLE authenticated NOLOGIN;CREATE ROLE service_role NOLOGIN BYPASSRLS;');
 for(const file of (await readdir('database/migrations')).filter(x=>x.endsWith('.sql')).sort())await sql(await readFile('database/migrations/'+file,'utf8'));
 await sql(`CREATE SCHEMA cron;CREATE SCHEMA vault;CREATE SCHEMA net;
 CREATE TABLE cron.job(jobid bigint PRIMARY KEY,jobname text,command text,active boolean,schedule text);
 INSERT INTO cron.job SELECT row_number()OVER(), 'gdg-gt-'||name,'original-'||name,true,'saved-cadence' FROM unnest(ARRAY['form-schedules','form-cleanup','delivery','task-overdue','announcements','newsletter-campaigns','event-push','session-cleanup','notification-cleanup','report-cache-cleanup','operations-monitor','private-workers','scanner-definitions'])name;
 CREATE FUNCTION cron.alter_job(job_id bigint,command text) RETURNS void LANGUAGE sql AS $$UPDATE cron.job SET command=$2 WHERE jobid=$1$$;
 CREATE TABLE vault.decrypted_secrets(name text,decrypted_secret text);INSERT INTO vault.decrypted_secrets VALUES('gdg_gt_cron_secret',repeat('fixture-only-',4));
 CREATE TABLE net.captured(id bigserial,url text,headers jsonb,body jsonb,timeout_milliseconds integer);
 CREATE FUNCTION net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer) RETURNS bigint LANGUAGE sql AS $$INSERT INTO net.captured(url,headers,body,timeout_milliseconds) VALUES($1,$2,$3,$4)RETURNING id$$;`);
 const script=await readFile('infra/production/scheduled-dispatch.sql','utf8');await sql(script);
 await sql(`DO $$DECLARE dispatched bigint;BEGIN
 IF(SELECT count(*) FROM cron.job WHERE command LIKE '%dispatch_scheduled_job%')<>11 OR(SELECT count(*) FROM cron.job WHERE command LIKE 'original-%')<>2 OR EXISTS(SELECT 1 FROM cron.job WHERE NOT active OR schedule<>'saved-cadence')THEN RAISE EXCEPTION 'Scheduler identity, cadence or unrelated worker changed';END IF;
 IF(SELECT count(*) FROM gdg_security.scheduled_dispatch_rollback)<>11 THEN RAISE EXCEPTION 'Rollback snapshot missing';END IF;
 dispatched:=gdg_security.dispatch_scheduled_job('delivery');
 IF dispatched IS NOT NULL OR EXISTS(SELECT 1 FROM net.captured) THEN RAISE EXCEPTION 'Idle HTTP call';END IF;
 DELETE FROM public.scheduled_job_runs WHERE job_name='delivery';
 INSERT INTO public.delivery_jobs(kind,deduplication_key)VALUES('event_confirmation','hosted-due');
 dispatched:=gdg_security.dispatch_scheduled_job('delivery');
 IF dispatched IS NULL OR(SELECT count(*) FROM net.captured)<>1 THEN RAISE EXCEPTION 'Due HTTP missing';END IF;
 IF NOT EXISTS(SELECT 1 FROM net.captured WHERE url='https://gdggt.dev/api/v1/jobs/delivery' AND timeout_milliseconds=60000 AND headers->>'Authorization'='Bearer '||repeat('fixture-only-',4))THEN RAISE EXCEPTION 'Dispatch endpoint or credential boundary wrong';END IF;
 END $$;`);
 await sql(script);
 await sql(`DO $$BEGIN IF EXISTS(SELECT 1 FROM gdg_security.scheduled_dispatch_rollback WHERE command NOT LIKE 'original-%')THEN RAISE EXCEPTION 'Idempotent install overwrote rollback';END IF;END $$;`);
 console.log('PASS hosted scheduler: idle/due HTTP, preserved11jobs+2workers, Vault boundary and idempotent rollback');
}finally{await db.stop({remove:true});}
