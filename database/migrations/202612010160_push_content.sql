BEGIN;
-- Content comes from the authorized notification row, never a client payload.
CREATE OR REPLACE FUNCTION public.prepare_app_push(p_job uuid,p_lease uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE j public.delivery_jobs;n public.notifications;d public.app_notification_devices;category text;u public.admin_users;
BEGIN
 SELECT * INTO j FROM public.delivery_jobs WHERE id=p_job AND lease_token=p_lease AND kind IN('app_push_ios','app_push_web') AND state='running' AND locked_until>now() AND created_at>now()-interval '24 hours' FOR SHARE;
 IF NOT FOUND THEN RETURN NULL;END IF;
 SELECT * INTO d FROM public.app_notification_devices WHERE id=(j.payload->>'deviceId')::uuid AND revoked_at IS NULL AND last_seen_at>now()-interval '90 days' FOR SHARE;
 IF NOT FOUND OR j.kind<>'app_push_'||d.platform THEN RETURN NULL;END IF;
 SELECT * INTO n FROM public.notifications WHERE id=(j.payload->>'notificationId')::uuid AND user_id=d.user_id AND NOT is_read FOR SHARE;
 IF NOT FOUND THEN RETURN NULL;END IF;
 category:=j.payload->>'category';
 IF NOT coalesce((SELECT(categories->>category)::boolean FROM public.app_notification_preferences WHERE user_id=d.user_id),true) THEN RETURN NULL;END IF;
 SELECT * INTO u FROM public.admin_users WHERE id=d.user_id AND is_active AND deleted_at IS NULL AND NOT must_change_password AND(locked_until IS NULL OR locked_until<=now()) FOR SHARE;
 IF NOT FOUND OR(d.session_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.admin_sessions WHERE id=d.session_id AND revoked_at IS NULL AND admin_user_id=u.id)) THEN RETURN NULL;END IF;
 IF n.delivery_key LIKE 'form-response:%' AND NOT EXISTS(SELECT 1 FROM public.form_responses WHERE id=split_part(n.delivery_key,':',2)::uuid AND deleted_at IS NULL AND redacted_at IS NULL) THEN RETURN NULL;END IF;
 IF n.delivery_key LIKE 'form-response:%' AND NOT public.can_operate_form(u.id,split_part(n.link,'/',4)::uuid,'view_responses') THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('deviceId',d.id,'encrypted',d.address_encrypted,'platform',d.platform,'environment',d.environment,'category',category,'notificationId',n.id,'title',n.title,'message',n.message,'badge',(SELECT count(*) FROM public.notifications WHERE user_id=u.id AND NOT is_read));
END $$;
CREATE OR REPLACE FUNCTION gdg_security.form_submission_app_notice() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE f public.forms;v public.form_versions;p public.form_delivery_policies;recipient uuid;recipients uuid[];
BEGIN
 IF NEW.deleted_at IS NOT NULL OR NEW.redacted_at IS NOT NULL THEN RETURN NEW;END IF;
 SELECT * INTO f FROM public.forms WHERE id=NEW.form_id;
 SELECT * INTO v FROM public.form_versions WHERE id=NEW.version_id;
 SELECT * INTO p FROM public.form_delivery_policies WHERE form_id=f.id;
 recipients:=ARRAY[f.owner_id];
 IF p.form_id IS NOT NULL AND gdg_security.form_delivery_policy_current(f.id,v.schema_hash) THEN recipients:=recipients||p.notification_users;END IF;
 FOREACH recipient IN ARRAY recipients LOOP
  IF public.can_operate_form(recipient,f.id,'view_responses') THEN
   INSERT INTO public.notifications(user_id,type,title,message,link,delivery_key,push_category)
   VALUES(recipient,'system','New response: '||left(f.title,180),CASE WHEN NEW.respondent_name IS NOT NULL THEN left(NEW.respondent_name,100)||' submitted a response.' ELSE 'A response is ready for review.' END,'/admin/forms/'||f.id||'/responses','form-response:'||NEW.id||':'||recipient,'forms') ON CONFLICT(delivery_key) DO NOTHING;
  END IF;
 END LOOP;
 RETURN NEW;
END $$;
COMMIT;
