-- On the live database create these indexes CONCURRENTLY first, verify valid/ready,
-- then apply this transaction. IF NOT EXISTS avoids rebuilding verified indexes.
BEGIN;
CREATE INDEX IF NOT EXISTS scheduled_jobs_completed_recent
 ON public.scheduled_job_runs(job_name,completed_at DESC) WHERE state='completed';
CREATE INDEX IF NOT EXISTS scheduled_jobs_completed_window
 ON public.scheduled_job_runs(completed_at,job_name,occurrence) WHERE state='completed';
CREATE OR REPLACE FUNCTION public.evaluate_operational_alerts(p_run uuid,p_lease uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE installed timestamptz;window_begin timestamptz:=date_trunc('hour',now());item record;observed bigint;raised integer:=0;resolved integer:=0;metrics_deleted integer;alerts_deleted integer;run_deleted integer;
BEGIN
 PERFORM 1 FROM public.scheduled_job_runs WHERE id=p_run AND lease_token=p_lease AND job_name='operations-monitor' AND state='running' AND locked_until>now() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'JOB_LEASE_LOST';END IF;
 SELECT installed_at INTO installed FROM gdg_security.operational_monitor_state WHERE id FOR UPDATE;
 FOR item IN SELECT * FROM(VALUES
  ('auth_failures',20),('server_failures',5),('email_rejections',5),('jobs_missed',1),('jobs_duplicated',1),('event_conflicts',10),
  ('database_failures',3),('database_slow',5),('storage_failures',5),('form_rejections',10),('form_limits',5),('scan_failures',3),('export_failures',3),('push_failures',5),('csp_violations',10)) thresholds(code,threshold) LOOP
  IF item.code='jobs_missed' THEN
   SELECT count(*) INTO observed FROM unnest(ARRAY['form-schedules','form-cleanup','delivery','task-overdue','announcements','newsletter-campaigns','event-push','session-cleanup','notification-cleanup','report-cache-cleanup']) jobs(name)
    WHERE now()>installed+make_interval(secs=>2*gdg_security.job_cadence(name)) AND NOT EXISTS(SELECT 1 FROM public.scheduled_job_runs j WHERE j.job_name=name
     AND j.state='completed' AND j.completed_at>now()-make_interval(secs=>2*gdg_security.job_cadence(name)))
    AND NOT EXISTS(SELECT 1 FROM public.scheduled_job_runs j WHERE j.job_name=name AND j.state='running' AND j.locked_until>now());
  ELSIF item.code='jobs_duplicated' THEN
   SELECT count(*) INTO observed FROM(SELECT job_name,occurrence FROM public.scheduled_job_runs WHERE state='completed' AND completed_at>=now()-interval '15 minutes' GROUP BY job_name,occurrence HAVING count(*)>1) duplicates;
  ELSE SELECT coalesce(sum(count),0) INTO observed FROM gdg_security.operational_metrics WHERE metric=item.code AND minute>=date_trunc('minute',now())-interval '14 minutes';
  END IF;
  IF observed>=item.threshold THEN
   INSERT INTO gdg_security.operational_alerts(code,window_start,count,threshold) VALUES(item.code,window_begin,observed,item.threshold)
    ON CONFLICT(code,window_start) DO UPDATE SET count=excluded.count,last_seen_at=now(),resolved_at=NULL;
   raised:=raised+1;
  ELSE
   UPDATE gdg_security.operational_alerts SET resolved_at=now() WHERE code=item.code AND resolved_at IS NULL;GET DIAGNOSTICS observed=ROW_COUNT;resolved:=resolved+observed;
  END IF;
 END LOOP;
 UPDATE gdg_security.operational_monitor_state SET last_evaluated_at=now() WHERE id;
 DELETE FROM gdg_security.operational_metrics WHERE minute<now()-interval '24 hours';GET DIAGNOSTICS metrics_deleted=ROW_COUNT;
 DELETE FROM gdg_security.operational_alerts WHERE resolved_at<now()-interval '1 year';GET DIAGNOSTICS alerts_deleted=ROW_COUNT;
 DELETE FROM public.scheduled_job_runs WHERE id IN(SELECT id FROM public.scheduled_job_runs WHERE state<>'running' AND completed_at<now()-interval '90 days' ORDER BY completed_at,id LIMIT 1000);GET DIAGNOSTICS run_deleted=ROW_COUNT;
 RETURN jsonb_build_object('conditionsAboveThreshold',raised,'alertsResolved',resolved,'metricBucketsExpired',metrics_deleted,'alertsExpired',alerts_deleted,'jobHistoryExpired',run_deleted);
END $$;
COMMIT;
