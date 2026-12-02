BEGIN;
-- A fresh campus proof identifies the same person even if GT changes which
-- verified email alias it returns. The form lock serializes concurrent submits.
CREATE FUNCTION gdg_security.prevent_duplicate_campus_response() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE subject text;single_response boolean;BEGIN
 SELECT one_response INTO single_response FROM public.forms WHERE id=NEW.form_id FOR UPDATE;
 IF NOT single_response THEN RETURN NEW;END IF;
 SELECT campus_subject_hash INTO subject FROM public.form_access_tokens WHERE id=NEW.access_token_id AND form_id=NEW.form_id;
 IF subject IS NOT NULL AND EXISTS(SELECT 1 FROM public.form_responses r
  JOIN public.form_access_tokens a ON a.id=r.access_token_id
  WHERE r.form_id=NEW.form_id AND r.deleted_at IS NULL AND a.campus_subject_hash=subject) THEN
  RAISE EXCEPTION 'DUPLICATE';
 END IF;RETURN NEW;
END $$;
CREATE TRIGGER prevent_duplicate_campus_response BEFORE INSERT ON public.form_responses
 FOR EACH ROW EXECUTE FUNCTION gdg_security.prevent_duplicate_campus_response();

-- Service-only lookup after the HTTP access checks. Never look up a response
-- using a client-supplied email or name. Return only the caller's receipt.
CREATE FUNCTION public.read_existing_form_response(p_form uuid,p_access_hash text,p_actor uuid,p_identity_hash text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE f public.forms;a public.form_access_tokens;r public.form_responses;identity text;bookings jsonb;can_edit boolean;BEGIN
 SELECT * INTO f FROM public.forms WHERE id=p_form;
 IF NOT FOUND OR NOT f.one_response OR f.permanently_deleted_at IS NOT NULL OR f.state NOT IN('Open','Scheduled','Closed') THEN RETURN NULL;END IF;
 IF f.access_mode='internal' THEN
  IF NOT EXISTS(SELECT 1 FROM public.admin_users u WHERE u.id=p_actor AND u.is_active AND u.deleted_at IS NULL
   AND(f.team_id IS NULL OR u.role IN('admin','super_admin') OR EXISTS(SELECT 1 FROM public.team_memberships m
    JOIN public.admin_teams t ON t.id=m.team_id AND t.is_active WHERE m.admin_user_id=u.id AND m.team_id=f.team_id AND m.is_active))) THEN RETURN NULL;END IF;
  identity:=p_identity_hash;
 ELSE
  SELECT * INTO a FROM public.form_access_tokens WHERE form_id=f.id AND token_hash=p_access_hash
   AND token_type=CASE WHEN f.access_mode='public' THEN 'verified' ELSE f.access_mode END
   AND revoked_at IS NULL AND expires_at>now() AND used_count<use_limit;
  IF a.id IS NULL OR(a.campus_subject_hash IS NOT NULL AND a.campus_version_id IS DISTINCT FROM f.published_version_id)
   OR(f.settings->>'verification'='campus' AND a.campus_subject_hash IS NULL) THEN RETURN NULL;END IF;
  -- Public forms permit campus verification but do not permit one_response in
  -- the current schema. Keep identity consistent if that rule changes later.
  identity:=CASE WHEN f.access_mode='public' THEN p_identity_hash ELSE a.email_hash END;
 END IF;
 IF identity IS NULL THEN RETURN NULL;END IF;
 SELECT x.* INTO r FROM public.form_responses x LEFT JOIN public.form_access_tokens original ON original.id=x.access_token_id
 WHERE x.form_id=f.id AND x.deleted_at IS NULL AND x.redacted_at IS NULL
  AND CASE WHEN a.campus_subject_hash IS NOT NULL THEN original.campus_subject_hash=a.campus_subject_hash ELSE x.identity_hash=identity END
 ORDER BY x.submitted_at,x.id LIMIT 1;
 IF r.id IS NULL THEN RETURN NULL;END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('label',field->>'label','value',answer.value) ORDER BY b.field_id),'[]') INTO bookings
 FROM public.form_choice_bookings b JOIN public.form_answers answer ON answer.response_id=b.response_id AND answer.field_id=b.field_id
 JOIN public.form_versions v ON v.id=r.version_id
 CROSS JOIN LATERAL jsonb_array_elements(v.definition->'fields') field
 WHERE b.response_id=r.id AND field->>'id'=b.field_id::text;
 can_edit:=coalesce((f.settings->>'editing')::boolean,false) AND f.state IN('Open','Scheduled') AND(f.closes_at IS NULL OR f.closes_at>now())
  AND(r.access_token_id IS NULL OR EXISTS(SELECT 1 FROM public.form_access_tokens original WHERE original.id=r.access_token_id
   AND(original.revoked_at IS NULL OR(a.campus_subject_hash IS NOT NULL AND original.campus_subject_hash=a.campus_subject_hash))));
 RETURN jsonb_build_object('responseId',r.id,'submittedAt',r.submitted_at,'bookings',bookings,
  'editSecret',CASE WHEN can_edit THEN r.edit_secret_encrypted ELSE NULL END);
END $$;
REVOKE ALL ON FUNCTION gdg_security.prevent_duplicate_campus_response(),public.read_existing_form_response(uuid,text,uuid,text) FROM PUBLIC,anon,authenticated,gdg_realtime;
GRANT EXECUTE ON FUNCTION gdg_security.prevent_duplicate_campus_response(),public.read_existing_form_response(uuid,text,uuid,text) TO service_role;
COMMIT;
