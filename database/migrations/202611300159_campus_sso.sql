BEGIN;
CREATE TABLE public.campus_auth_flows (
 token_hash text PRIMARY KEY CHECK(token_hash~'^[a-f0-9]{64}$'),
 context_encrypted text NOT NULL,expires_at timestamptz NOT NULL DEFAULT now()+interval '5 minutes',
 consumed_at timestamptz,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION gdg_security.cleanup_campus_flows() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$ BEGIN
 DELETE FROM public.campus_auth_flows WHERE token_hash IN(SELECT token_hash FROM public.campus_auth_flows WHERE expires_at<now() LIMIT 100);RETURN NEW;END $$;
CREATE TRIGGER cleanup_campus_flows BEFORE INSERT ON public.campus_auth_flows FOR EACH STATEMENT EXECUTE FUNCTION gdg_security.cleanup_campus_flows();
CREATE INDEX campus_auth_flow_expiry ON public.campus_auth_flows(expires_at);
CREATE TABLE public.admin_campus_identities (
 subject_hash text PRIMARY KEY CHECK(subject_hash~'^[a-f0-9]{64}$'),
 admin_user_id uuid NOT NULL UNIQUE REFERENCES public.admin_users(id),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION gdg_security.reset_campus_identity_on_email_change() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$ BEGIN
 IF lower(OLD.email) IS DISTINCT FROM lower(NEW.email) THEN DELETE FROM public.admin_campus_identities WHERE admin_user_id=NEW.id;END IF;RETURN NEW;END $$;
CREATE TRIGGER reset_campus_identity_on_email_change AFTER UPDATE OF email ON public.admin_users FOR EACH ROW EXECUTE FUNCTION gdg_security.reset_campus_identity_on_email_change();
ALTER TABLE public.campus_auth_flows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_campus_identities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.campus_auth_flows,public.admin_campus_identities FROM PUBLIC,anon,authenticated,gdg_realtime;
GRANT ALL ON public.campus_auth_flows,public.admin_campus_identities TO service_role;
CREATE FUNCTION public.consume_campus_auth_flow(p_hash text) RETURNS text
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
 WITH used AS (DELETE FROM public.campus_auth_flows WHERE token_hash=p_hash AND consumed_at IS NULL AND expires_at>now() RETURNING context_encrypted) SELECT context_encrypted FROM used;
$$;
CREATE FUNCTION public.create_campus_admin_session(p_subject_hash text,p_email text,p_token_hash text,p_csrf_hash text,p_gate_hash text,p_link_actor uuid,p_link_session uuid,p_request_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE account public.admin_users;linked uuid;session_id uuid;BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('account-management',0));
 PERFORM 1 FROM public.security_configuration WHERE id FOR SHARE;
 PERFORM 1 FROM public.gate_sessions g JOIN public.security_configuration c ON c.id
 WHERE g.token_hash=p_gate_hash AND g.gate_version=c.gate_version AND g.revoked_at IS NULL AND g.expires_at>now() FOR SHARE OF g;
 IF NOT FOUND THEN RAISE EXCEPTION 'GATE_REQUIRED';END IF;
 IF p_subject_hash IS NULL OR p_subject_hash!~'^[a-f0-9]{64}$' OR p_email IS NULL OR p_email!~'^[^@[:space:]]+@gatech\.edu$'
 OR p_token_hash IS NULL OR p_token_hash!~'^[a-f0-9]{64}$' OR p_csrf_hash IS NULL OR p_csrf_hash!~'^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'VALIDATION_ERROR';END IF;
 SELECT admin_user_id INTO linked FROM public.admin_campus_identities WHERE subject_hash=p_subject_hash;
 IF p_link_actor IS NOT NULL THEN
  IF NOT gdg_security.member_transfer_session(p_link_actor,p_link_session) OR linked IS NOT NULL AND linked<>p_link_actor THEN RAISE EXCEPTION 'FORBIDDEN';END IF;
  SELECT * INTO account FROM public.admin_users WHERE id=p_link_actor FOR UPDATE;
 ELSIF linked IS NOT NULL THEN
  SELECT * INTO account FROM public.admin_users WHERE id=linked FOR UPDATE;
 ELSE
  SELECT * INTO account FROM public.admin_users WHERE lower(email)=p_email FOR UPDATE;
 END IF;
 IF account.id IS NULL OR NOT account.is_active OR account.deleted_at IS NOT NULL OR account.must_change_password
 OR account.temporary_password_expires_at<=now() OR account.locked_until>now() THEN RAISE EXCEPTION 'FORBIDDEN';END IF;
 IF EXISTS(SELECT 1 FROM public.admin_campus_identities WHERE admin_user_id=account.id AND subject_hash<>p_subject_hash) THEN RAISE EXCEPTION 'FORBIDDEN';END IF;
 INSERT INTO public.admin_campus_identities(subject_hash,admin_user_id)VALUES(p_subject_hash,account.id) ON CONFLICT(subject_hash) DO NOTHING;
 INSERT INTO public.admin_sessions(admin_user_id,token_hash)VALUES(account.id,p_token_hash)RETURNING id INTO session_id;
 INSERT INTO public.csrf_tokens(session_id,token_hash,expires_at)VALUES(session_id,p_csrf_hash,now()+interval '8 hours');
 UPDATE public.admin_users SET last_login_at=now(),failed_login_count=0,failed_login_window_at=NULL,locked_until=NULL WHERE id=account.id;
 INSERT INTO public.admin_actions(actor_id,action,target_type,target_id,request_id)VALUES(account.id,'auth.campus_login','admin_session',session_id,p_request_id);
 RETURN session_id;
END $$;
ALTER TABLE public.form_access_tokens ADD COLUMN campus_subject_hash text CHECK(campus_subject_hash~'^[a-f0-9]{64}$'),
 ADD COLUMN campus_version_id uuid REFERENCES public.form_versions(id);
ALTER TABLE public.form_responses DROP CONSTRAINT form_responses_respondent_source_check;
ALTER TABLE public.form_responses ADD CONSTRAINT form_responses_respondent_source_check CHECK(respondent_source IN('legacy_unknown','self_reported','email_verified','account','campus','redacted'));
CREATE FUNCTION public.create_campus_form_access(p_form uuid,p_version uuid,p_subject_hash text,p_email_hash text,p_email_encrypted text,p_token_hash text) RETURNS uuid
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE f public.forms;created uuid;BEGIN
 SELECT * INTO f FROM public.forms WHERE id=p_form FOR UPDATE;
 IF f.id IS NULL OR f.published_version_id IS DISTINCT FROM p_version OR f.permanently_deleted_at IS NOT NULL OR f.state NOT IN('Open','Scheduled')
 OR f.access_mode NOT IN('public','verified') OR f.opens_at>now() OR f.closes_at<=now() THEN RAISE EXCEPTION 'NOT_FOUND';END IF;
 IF p_subject_hash IS NULL OR p_subject_hash!~'^[a-f0-9]{64}$' OR p_email_hash IS NULL OR p_email_hash!~'^[a-f0-9]{64}$' OR p_token_hash IS NULL OR p_token_hash!~'^[a-f0-9]{64}$' OR p_email_encrypted IS NULL THEN RAISE EXCEPTION 'VALIDATION_ERROR';END IF;
 -- Each new login rotates only this form's prior proof for the same address.
 UPDATE public.form_access_tokens SET revoked_at=now() WHERE form_id=f.id AND token_type='verified' AND email_hash=p_email_hash AND revoked_at IS NULL;
 INSERT INTO public.form_access_tokens(form_id,token_type,token_hash,email_hash,intended_email_encrypted,campus_subject_hash,campus_version_id,use_limit,expires_at,delivery_state)
 VALUES(f.id,'verified',p_token_hash,p_email_hash,p_email_encrypted,p_subject_hash,p_version,1000000,least(now()+interval '8 hours',coalesce(f.closes_at,now()+interval '8 hours')),'sent')RETURNING id INTO created;
 RETURN created;
END $$;
CREATE OR REPLACE FUNCTION gdg_security.check_form_respondent(p_document jsonb,p_form uuid,p_access uuid,p_actor uuid) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE f public.forms;a public.form_access_tokens;address text:=p_document->'respondent'->>'email';name text:=p_document->'respondent'->>'name';BEGIN
 IF name IS NULL OR length(btrim(name)) NOT BETWEEN 2 AND 100 OR name~'[[:cntrl:]]' OR address IS NULL OR length(address)>254 OR address<>lower(btrim(address))
 OR address!~'^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR jsonb_typeof(p_document->'respondent')<>'object' THEN RAISE EXCEPTION 'VALIDATION_ERROR';END IF;
 SELECT * INTO f FROM public.forms WHERE id=p_form;
 SELECT * INTO a FROM public.form_access_tokens WHERE id=p_access AND form_id=f.id AND revoked_at IS NULL AND expires_at>now();
 IF f.access_mode IN('public','verified') AND a.campus_subject_hash IS NOT NULL AND a.campus_version_id=f.published_version_id AND a.email_hash=p_document->>'respondentHash' THEN RETURN 'campus';END IF;
 IF f.settings->>'verification'='campus' THEN RAISE EXCEPTION 'ACCESS_REQUIRED';END IF;
 IF f.access_mode IN('verified','invited') THEN
  IF a.id IS NULL OR a.email_hash IS DISTINCT FROM p_document->>'respondentHash' THEN RAISE EXCEPTION 'ACCESS_REQUIRED';END IF;RETURN 'email_verified';
 ELSIF f.access_mode='internal' THEN
  IF NOT EXISTS(SELECT 1 FROM public.admin_users WHERE id=p_actor AND lower(email)=address AND is_active AND deleted_at IS NULL) THEN RAISE EXCEPTION 'ACCESS_REQUIRED';END IF;RETURN 'account';END IF;
 RETURN 'self_reported';
END $$;
-- A GT-only form must not mint ordinary email links or accept one for uploads.
ALTER FUNCTION public.request_form_verification(uuid,text,text,text,text) RENAME TO request_form_email_verification;
CREATE FUNCTION public.request_form_verification(p_form uuid,p_email_hash text,p_email_encrypted text,p_token_hash text,p_secret text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.forms WHERE id=p_form AND settings->>'verification'='campus') THEN RETURN;END IF;
 PERFORM public.request_form_email_verification(p_form,p_email_hash,p_email_encrypted,p_token_hash,p_secret);
END $$;
ALTER FUNCTION public.inspect_form_upload_preparation(uuid,uuid,uuid,text,text,text,uuid,uuid,text) RENAME TO inspect_form_upload_before_campus;
CREATE FUNCTION public.inspect_form_upload_preparation(p_form uuid,p_version uuid,p_field uuid,p_proof text,p_key_hash text,p_request_hash text,p_actor uuid,p_session uuid,p_access_hash text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.forms WHERE id=p_form AND settings->>'verification'='campus') AND NOT EXISTS(
 SELECT 1 FROM public.form_access_tokens WHERE form_id=p_form AND token_hash=p_access_hash AND campus_subject_hash IS NOT NULL AND campus_version_id=p_version AND revoked_at IS NULL AND expires_at>now()) THEN RAISE EXCEPTION 'ACCESS_REQUIRED';END IF;
 RETURN public.inspect_form_upload_before_campus(p_form,p_version,p_field,p_proof,p_key_hash,p_request_hash,p_actor,p_session,p_access_hash);
END $$;
REVOKE ALL ON FUNCTION public.consume_campus_auth_flow(text),public.create_campus_admin_session(text,text,text,text,text,uuid,uuid,uuid),public.create_campus_form_access(uuid,uuid,text,text,text,text),public.request_form_verification(uuid,text,text,text,text),public.inspect_form_upload_preparation(uuid,uuid,uuid,text,text,text,uuid,uuid,text) FROM PUBLIC,anon,authenticated,gdg_realtime;
GRANT EXECUTE ON FUNCTION public.consume_campus_auth_flow(text),public.create_campus_admin_session(text,text,text,text,text,uuid,uuid,uuid),public.create_campus_form_access(uuid,uuid,text,text,text,text),public.request_form_verification(uuid,text,text,text,text),public.inspect_form_upload_preparation(uuid,uuid,uuid,text,text,text,uuid,uuid,text) TO service_role;
COMMIT;
