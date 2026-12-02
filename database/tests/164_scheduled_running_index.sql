BEGIN;
-- Reproduce the production-sized history that made an idle lease lookup scan
-- tens of thousands of completed jobs. Fixtures are rolled back afterward.
INSERT INTO public.scheduled_job_runs(job_name,occurrence,attempt,state,request_id,completed_at)
 SELECT 'delivery',-n,1,'completed',gen_random_uuid(),now()-interval '1 day'
 FROM generate_series(1,70000) n;
ANALYZE public.scheduled_job_runs;
DO $$ DECLARE plan jsonb;r jsonb;retry jsonb;BEGIN
 EXECUTE $q$EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON)
  SELECT 1 FROM public.scheduled_job_runs
  WHERE job_name='delivery' AND state='running' AND locked_until>now()$q$ INTO plan;
 IF plan::text NOT LIKE '%scheduled_jobs_running%' THEN
  RAISE EXCEPTION 'Lease lookup did not use the running-job index: %',plan;
 END IF;
 IF (plan->0->'Plan'->>'Shared Hit Blocks')::integer>100 THEN
  RAISE EXCEPTION 'Idle lease lookup still reads historical job pages: %',plan;
 END IF;
 r:=public.begin_scheduled_job('delivery',gen_random_uuid());
 IF r->>'runId' IS NULL OR public.begin_scheduled_job('delivery',gen_random_uuid())->>'skipped'<>'busy' THEN
  RAISE EXCEPTION 'Indexed lease lookup lost active-worker exclusion';
 END IF;
 UPDATE public.scheduled_job_runs SET locked_until=now()-interval '1 second' WHERE id=(r->>'runId')::uuid;
 retry:=public.begin_scheduled_job('delivery',gen_random_uuid());
 IF retry->>'runId' IS NULL OR retry->>'runId'=r->>'runId'
  OR (SELECT state FROM public.scheduled_job_runs WHERE id=(r->>'runId')::uuid)<>'failed' THEN
  RAISE EXCEPTION 'Expired indexed lease did not permit a fresh attempt';
 END IF;
 IF NOT public.finish_scheduled_job((retry->>'runId')::uuid,(retry->>'lease')::uuid,true,'{}',NULL)
  OR public.begin_scheduled_job('delivery',gen_random_uuid())->>'skipped'<>'already_completed' THEN
  RAISE EXCEPTION 'Indexed worker completion lost occurrence deduplication';
 END IF;
END $$;
ROLLBACK;
