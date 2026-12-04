-- Apply after canonical migrations 166/167 and verified matching API deployment.
-- Replaces commands of the existing eleven jobs, preserving ids/cadences/active
-- states and the separate scanner/private-worker schedules. Never print Vault.
BEGIN;
CREATE OR REPLACE FUNCTION gdg_security.dispatch_scheduled_job(p_name text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE credential text;request_id bigint;
BEGIN
 IF NOT gdg_security.prepare_scheduled_dispatch(p_name) THEN RETURN NULL;END IF;
 SELECT decrypted_secret INTO credential FROM vault.decrypted_secrets WHERE name='gdg_gt_cron_secret';
 IF credential IS NULL OR length(credential)<32 THEN RAISE EXCEPTION 'CRON_CONFIGURATION_REQUIRED';END IF;
 SELECT net.http_post(url:='https://gdggt.dev/api/v1/jobs/'||p_name,
  headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||credential),
  body:='{}'::jsonb,timeout_milliseconds:=60000) INTO request_id;
 RETURN request_id;
END $$;
REVOKE ALL ON FUNCTION gdg_security.dispatch_scheduled_job(text) FROM PUBLIC,anon,authenticated,service_role,gdg_realtime;
CREATE TABLE IF NOT EXISTS gdg_security.scheduled_dispatch_rollback(jobid bigint PRIMARY KEY,command text NOT NULL,saved_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE gdg_security.scheduled_dispatch_rollback ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE gdg_security.scheduled_dispatch_rollback FROM PUBLIC,anon,authenticated,service_role,gdg_realtime;
DO $$ DECLARE item record;BEGIN
 IF (SELECT count(*) FROM cron.job WHERE jobname IN('gdg-gt-form-schedules','gdg-gt-form-cleanup','gdg-gt-delivery','gdg-gt-task-overdue','gdg-gt-announcements','gdg-gt-newsletter-campaigns','gdg-gt-event-push','gdg-gt-session-cleanup','gdg-gt-notification-cleanup','gdg-gt-report-cache-cleanup','gdg-gt-operations-monitor'))<>11 THEN RAISE EXCEPTION 'EXPECTED_EXISTING_JOBS';END IF;
 FOR item IN SELECT jobid,substr(jobname,8) AS name FROM cron.job WHERE jobname IN('gdg-gt-form-schedules','gdg-gt-form-cleanup','gdg-gt-delivery','gdg-gt-task-overdue','gdg-gt-announcements','gdg-gt-newsletter-campaigns','gdg-gt-event-push','gdg-gt-session-cleanup','gdg-gt-notification-cleanup','gdg-gt-report-cache-cleanup','gdg-gt-operations-monitor') LOOP
  INSERT INTO gdg_security.scheduled_dispatch_rollback(jobid,command) SELECT jobid,command FROM cron.job WHERE jobid=item.jobid ON CONFLICT DO NOTHING;
  PERFORM cron.alter_job(item.jobid,command:=format('SELECT gdg_security.dispatch_scheduled_job(%L);',item.name));
 END LOOP;
END $$;
COMMIT;
