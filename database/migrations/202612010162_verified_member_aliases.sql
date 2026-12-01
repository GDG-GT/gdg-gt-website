BEGIN;
-- Only previously verified aliases are recorded here. No name/domain inference.
CREATE TABLE public.member_email_aliases(email text PRIMARY KEY CHECK(email=lower(btrim(email)) AND email LIKE '%@%'),member_id uuid NOT NULL REFERENCES public.members(id),created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.member_email_aliases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.member_email_aliases FROM PUBLIC,anon,authenticated,gdg_realtime;
GRANT ALL ON public.member_email_aliases TO service_role;
CREATE FUNCTION gdg_security.prevent_duplicate_member_alias() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.member_email_aliases WHERE email=lower(btrim(NEW.email)) AND member_id<>NEW.id) AND (TG_OP='INSERT' OR NEW.is_active OR NEW.deleted_at IS NULL AND NEW.merged_into_id IS NULL) THEN RAISE EXCEPTION 'DUPLICATE';END IF;RETURN NEW;END $$;
CREATE TRIGGER prevent_duplicate_member_alias BEFORE INSERT OR UPDATE ON public.members FOR EACH ROW EXECUTE FUNCTION gdg_security.prevent_duplicate_member_alias();
CREATE OR REPLACE FUNCTION gdg_security.reward_merge_guard() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$ BEGIN
 IF NEW.merged_into_id IS DISTINCT FROM OLD.merged_into_id AND NEW.merged_into_id IS NOT NULL AND NOT (EXISTS(SELECT 1 FROM public.member_email_aliases WHERE email=lower(btrim(OLD.email)) AND member_id=NEW.merged_into_id) AND NOT EXISTS(SELECT 1 FROM public.reward_ledger WHERE member_id=NEW.id) AND NOT EXISTS(SELECT 1 FROM public.reward_claims WHERE member_id=NEW.id)) AND(EXISTS(SELECT 1 FROM public.reward_ledger WHERE member_id IN(NEW.id,NEW.merged_into_id)) OR EXISTS(SELECT 1 FROM public.reward_claims WHERE member_id IN(NEW.id,NEW.merged_into_id))) THEN RAISE EXCEPTION 'REWARD_MERGE_REVIEW_REQUIRED';END IF;
 IF (OLD.is_active AND NOT NEW.is_active) OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at OR NEW.merged_into_id IS DISTINCT FROM OLD.merged_into_id OR lower(NEW.email) IS DISTINCT FROM lower(OLD.email) THEN
  UPDATE public.reward_credentials SET revoked_at=now() WHERE member_id=NEW.id AND revoked_at IS NULL;
  UPDATE public.reward_member_sessions SET revoked_at=now() WHERE member_id=NEW.id AND revoked_at IS NULL;
 END IF;RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION public.reward_open_session(p_email text,p_subject text,p_token text,p_csrf text) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$ DECLARE mid uuid;linked text;sid uuid;BEGIN
 SELECT id INTO mid FROM public.members WHERE id=coalesce((SELECT member_id FROM public.member_email_aliases WHERE email=lower(btrim(p_email))),(SELECT id FROM public.members WHERE lower(btrim(email))=lower(btrim(p_email)))) AND is_active AND deleted_at IS NULL AND merged_into_id IS NULL FOR SHARE;
 IF mid IS NULL OR p_subject IS NULL OR length(p_subject) NOT BETWEEN 1 AND 500 OR p_token!~'^[a-f0-9]{64}$' OR p_csrf!~'^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='42501';END IF;
 INSERT INTO public.reward_profiles(member_id,provider_subject) VALUES(mid,p_subject) ON CONFLICT(member_id) DO NOTHING;
 SELECT provider_subject INTO linked FROM public.reward_profiles WHERE member_id=mid FOR UPDATE;
 IF linked IS NULL THEN UPDATE public.reward_profiles SET provider_subject=p_subject WHERE member_id=mid;ELSIF linked<>p_subject THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='42501';END IF;
 INSERT INTO public.reward_member_sessions(member_id,email,subject,token_hash,csrf_hash) VALUES(mid,lower(btrim(p_email)),p_subject,p_token,p_csrf) RETURNING id INTO sid;RETURN sid;
END $$;
CREATE OR REPLACE FUNCTION public.reward_member_read(p_hash text) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$ DECLARE s public.reward_member_sessions;r jsonb;BEGIN
 SELECT * INTO s FROM public.reward_member_sessions WHERE token_hash=p_hash AND revoked_at IS NULL AND expires_at>now();IF NOT FOUND THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='42501';END IF;
 PERFORM gdg_security.reward_active_member(s.member_id);
 IF NOT EXISTS(SELECT 1 FROM public.members WHERE id=s.member_id AND (lower(btrim(email))=s.email OR id=(SELECT member_id FROM public.member_email_aliases WHERE email=s.email))) OR NOT EXISTS(SELECT 1 FROM public.reward_profiles WHERE member_id=s.member_id AND provider_subject=s.subject) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='42501';END IF;
 SELECT jsonb_build_object('id',m.id,'name',m.name,'points',gdg_security.reward_balance(m.id),'alias',p.alias,'isPublic',p.is_public,'sessionId',s.id,'csrfHash',s.csrf_hash,'ledger',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM(SELECT id,points,reason,created_at FROM public.reward_ledger WHERE member_id=m.id ORDER BY created_at DESC,id LIMIT 100)x),'claims',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',c.id,'perkId',c.perk_id,'status',c.status,'title',p.title)),'[]') FROM public.reward_claims c JOIN public.reward_perks p ON p.id=c.perk_id WHERE c.member_id=m.id)) INTO r FROM public.members m JOIN public.reward_profiles p ON p.member_id=m.id WHERE m.id=s.member_id;
 RETURN r;
END $$;
REVOKE ALL ON FUNCTION gdg_security.prevent_duplicate_member_alias() FROM PUBLIC,anon,authenticated,gdg_realtime;
GRANT EXECUTE ON FUNCTION gdg_security.prevent_duplicate_member_alias() TO service_role;
COMMIT;
