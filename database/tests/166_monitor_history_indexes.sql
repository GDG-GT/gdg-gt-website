BEGIN;
INSERT INTO public.scheduled_job_runs(job_name,occurrence,attempt,state,request_id,completed_at)
 SELECT 'delivery',-n-80000,1,'completed',gen_random_uuid(),now()-interval '1 day' FROM generate_series(1,70000)n;
ANALYZE public.scheduled_job_runs;
DO $$ DECLARE plan jsonb;BEGIN
 EXECUTE $q$EXPLAIN(ANALYZE,BUFFERS,FORMAT JSON) SELECT 1 FROM public.scheduled_job_runs WHERE job_name='delivery' AND state='completed' AND completed_at>now()-interval '2 minutes'$q$ INTO plan;
 IF plan::text NOT LIKE '%scheduled_jobs_completed_recent%' OR (plan->0->'Plan'->>'Shared Hit Blocks')::integer>100 THEN RAISE EXCEPTION 'Missed-job lookup scans history: %',plan;END IF;
 EXECUTE $q$EXPLAIN(ANALYZE,BUFFERS,FORMAT JSON) SELECT job_name,occurrence FROM public.scheduled_job_runs WHERE state='completed' AND completed_at>=now()-interval '15 minutes' GROUP BY job_name,occurrence HAVING count(*)>1$q$ INTO plan;
 IF plan::text NOT LIKE '%scheduled_jobs_completed_window%' OR (plan->0->'Plan'->>'Temp Written Blocks')::integer>0 THEN RAISE EXCEPTION 'Duplicate-job lookup spills or scans history: %',plan;END IF;
END $$;
ROLLBACK;
