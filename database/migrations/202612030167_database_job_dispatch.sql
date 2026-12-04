BEGIN;
-- pg_cron calls this as the database owner. No public/API role can invoke it.
-- Return true only when the existing authenticated HTTP worker is needed.
CREATE FUNCTION gdg_security.prepare_scheduled_dispatch(p_name text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE run jsonb;counts jsonb:='{}';due boolean:=false;kinds text[];failure text;
BEGIN
 IF gdg_security.job_cadence(p_name) IS NULL THEN RAISE EXCEPTION 'NOT_FOUND';END IF;
 -- Same lock as begin_scheduled_job: serialize dispatch decisions and HTTP leases.
 PERFORM pg_advisory_xact_lock(hashtextextended('scheduled-job:'||p_name,0));
 IF EXISTS(SELECT 1 FROM public.scheduled_job_runs WHERE job_name=p_name AND state='running' AND locked_until>now()) THEN RETURN false;END IF;
 IF EXISTS(SELECT 1 FROM public.scheduled_job_runs WHERE job_name=p_name
  AND occurrence=floor(extract(epoch FROM now())/gdg_security.job_cadence(p_name))::bigint AND state='completed') THEN RETURN false;END IF;
 IF p_name IN('form-cleanup','session-cleanup','notification-cleanup','report-cache-cleanup') THEN RETURN true;END IF;
 IF p_name IN('delivery','newsletter-campaigns','event-push') THEN
  IF p_name='delivery' THEN
   kinds:=ARRAY['event_confirmation','event_message','event_push_verification','newsletter_confirmation','contact_acknowledgment','contact_notification','contact_reply',
    'form_access','form_response_notification','form_reviewed_email','form_respondent_copy','form_daily_digest','account_access','team_invite','team_announcement','task_notification','direct_message_notice','chapter_announcement','reward_credential_email','workspace_notice_email','app_push_ios','app_push_android'];
  ELSIF p_name='newsletter-campaigns' THEN
   kinds:=ARRAY['newsletter_campaign','newsletter_test'];
   due:=EXISTS(SELECT 1 FROM public.newsletter_campaigns WHERE status='scheduled' AND scheduled_at<=now() AND deleted_at IS NULL);
  ELSE
   kinds:=ARRAY['event_push_reminder'];
   -- A future reminder may become due without any queue insertion. Keep the
   -- existing five-minute preparer/cleanup in SQL; transport remains in Node.
   -- Do not generate reminders here: Vercel's delivery-enabled flag is authority.
   due:=EXISTS(SELECT 1 FROM public.push_subscriptions s JOIN public.events e ON e.id=s.event_id
    WHERE gdg_security.push_owner_current(s.id) AND e.start_at>now()+interval '23 hours 30 minutes'
     AND e.start_at<=now()+interval '24 hours' AND e.publication_status='published'
     AND NOT EXISTS(SELECT 1 FROM public.push_delivery_log l WHERE l.subscription_id=s.id AND l.event_start=e.start_at));
  END IF;
  -- Include exhausted expired leases: the worker owns terminalization as well.
  due:=due OR EXISTS(SELECT 1 FROM public.delivery_jobs WHERE kind=ANY(kinds)
   AND ((state='pending' AND next_attempt_at<=now()) OR(state='running' AND locked_until<=now())));
  IF due THEN RETURN true;END IF;
 END IF;
 run:=public.begin_scheduled_job(p_name,gen_random_uuid());
 IF run ? 'skipped' THEN RETURN false;END IF;
 BEGIN
  CASE p_name
   WHEN 'form-schedules' THEN counts:=public.advance_form_schedules();
   WHEN 'announcements' THEN counts:=public.advance_chapter_announcements();
   WHEN 'task-overdue' THEN counts:=public.advance_overdue_tasks();
   WHEN 'operations-monitor' THEN counts:=public.evaluate_operational_alerts((run->>'runId')::uuid,(run->>'lease')::uuid);
   WHEN 'newsletter-campaigns' THEN
    counts:=jsonb_build_object('providerEventsApplied',public.apply_newsletter_provider_events())||public.cleanup_newsletter_records()||jsonb_build_object('tokensExpired',public.cleanup_newsletter_tokens());
   WHEN 'event-push' THEN counts:=public.cleanup_event_push();
   ELSE counts:='{}';
  END CASE;
 EXCEPTION WHEN OTHERS THEN failure:='DATABASE_JOB_RETRY';
 END;
 IF NOT public.finish_scheduled_job((run->>'runId')::uuid,(run->>'lease')::uuid,failure IS NULL,counts,failure) THEN RAISE EXCEPTION 'JOB_LEASE_LOST';END IF;
 RETURN false;
END $$;
REVOKE ALL ON FUNCTION gdg_security.prepare_scheduled_dispatch(text) FROM PUBLIC,anon,authenticated,service_role,gdg_realtime;
COMMIT;
