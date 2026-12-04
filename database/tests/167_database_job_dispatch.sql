BEGIN;
DO $$ DECLARE name text;job uuid;outcome boolean;run jsonb;BEGIN
 IF has_function_privilege('service_role','gdg_security.prepare_scheduled_dispatch(text)','EXECUTE') OR has_function_privilege('anon','gdg_security.prepare_scheduled_dispatch(text)','EXECUTE') OR has_function_privilege('authenticated','gdg_security.prepare_scheduled_dispatch(text)','EXECUTE') THEN RAISE EXCEPTION 'Dispatcher exposed';END IF;
 BEGIN PERFORM gdg_security.prepare_scheduled_dispatch('unknown');RAISE EXCEPTION 'Unknown job accepted';EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'NOT_FOUND' THEN RAISE;END IF;END;
 FOREACH name IN ARRAY ARRAY['delivery','newsletter-campaigns','event-push','form-schedules','announcements','task-overdue','operations-monitor'] LOOP
  DELETE FROM public.scheduled_job_runs WHERE job_name=name;
  outcome:=gdg_security.prepare_scheduled_dispatch(name);
  IF outcome OR NOT EXISTS(SELECT 1 FROM public.scheduled_job_runs WHERE job_name=name AND state='completed') THEN RAISE EXCEPTION 'Idle/database-only job called HTTP or missed heartbeat: %',name;END IF;
  PERFORM gdg_security.prepare_scheduled_dispatch(name);
  IF(SELECT count(*) FROM public.scheduled_job_runs WHERE job_name=name)<>1 THEN RAISE EXCEPTION 'Duplicate SQL occurrence: %',name;END IF;
 END LOOP;
 FOREACH name IN ARRAY ARRAY['form-cleanup','session-cleanup','notification-cleanup','report-cache-cleanup'] LOOP
  DELETE FROM public.scheduled_job_runs WHERE job_name=name;
  IF NOT gdg_security.prepare_scheduled_dispatch(name) THEN RAISE EXCEPTION 'Bounded retention worker lost';END IF;
 END LOOP;
 DELETE FROM public.scheduled_job_runs WHERE job_name='delivery';
 INSERT INTO public.delivery_jobs(kind,deduplication_key,next_attempt_at) VALUES('event_confirmation','dispatch-future',now()+interval '1 hour') RETURNING id INTO job;
 IF gdg_security.prepare_scheduled_dispatch('delivery') THEN RAISE EXCEPTION 'Future work woke HTTP';END IF;
 DELETE FROM public.scheduled_job_runs WHERE job_name='delivery';
 UPDATE public.delivery_jobs SET next_attempt_at=now()-interval '1 second' WHERE id=job;
 IF NOT gdg_security.prepare_scheduled_dispatch('delivery') THEN RAISE EXCEPTION 'Due email not dispatched';END IF;
 IF EXISTS(SELECT 1 FROM public.scheduled_job_runs WHERE job_name='delivery') THEN RAISE EXCEPTION 'Dispatch preclaimed worker lease';END IF;
 run:=public.begin_scheduled_job('delivery',gen_random_uuid());
 IF gdg_security.prepare_scheduled_dispatch('delivery') THEN RAISE EXCEPTION 'Busy worker dispatched twice';END IF;
 UPDATE public.scheduled_job_runs SET locked_until=now()-interval '1 second' WHERE id=(run->>'runId')::uuid;
 IF NOT gdg_security.prepare_scheduled_dispatch('delivery') THEN RAISE EXCEPTION 'Expired worker not recoverable';END IF;
 DELETE FROM public.scheduled_job_runs WHERE job_name='delivery';
 UPDATE public.delivery_jobs SET state='running',locked_until=now()-interval '1 second',attempt_count=8 WHERE id=job;
 IF NOT gdg_security.prepare_scheduled_dispatch('delivery') THEN RAISE EXCEPTION 'Exhausted lease terminalization lost';END IF;
 DELETE FROM public.delivery_jobs WHERE id=job;
 FOREACH name IN ARRAY ARRAY['newsletter_campaign','newsletter_test','app_push_ios','app_push_android','event_push_reminder'] LOOP
  DELETE FROM public.scheduled_job_runs WHERE job_name IN('delivery','newsletter-campaigns','event-push');
  INSERT INTO public.delivery_jobs(kind,deduplication_key)VALUES(name,'dispatch-'||name)RETURNING id INTO job;
  IF NOT gdg_security.prepare_scheduled_dispatch(CASE WHEN name LIKE 'newsletter_%' THEN 'newsletter-campaigns' WHEN name LIKE 'app_push_%' THEN 'delivery' ELSE 'event-push' END) THEN RAISE EXCEPTION 'Queue kind not dispatched: %',name;END IF;
  DELETE FROM public.delivery_jobs WHERE id=job;
 END LOOP;
 -- Private scanner queue remains owned by its existing independent dispatcher.
 DELETE FROM public.scheduled_job_runs WHERE job_name='delivery';
 INSERT INTO public.delivery_jobs(kind,deduplication_key)VALUES('media_publish','dispatch-private')RETURNING id INTO job;
 IF gdg_security.prepare_scheduled_dispatch('delivery') THEN RAISE EXCEPTION 'Wrong worker group dispatched';END IF;
 DELETE FROM public.delivery_jobs WHERE id=job;
END $$;
ROLLBACK;
