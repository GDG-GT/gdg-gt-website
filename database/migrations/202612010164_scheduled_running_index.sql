-- Worker lease checks must not read every historical run for the job.
-- Build without blocking normal job inserts/updates on the live database.
-- CONCURRENTLY deliberately runs outside a transaction block.
CREATE INDEX CONCURRENTLY scheduled_jobs_running
 ON public.scheduled_job_runs(job_name,locked_until)
 WHERE state='running';
