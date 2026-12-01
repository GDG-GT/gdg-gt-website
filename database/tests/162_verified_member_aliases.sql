BEGIN;
DO $$ DECLARE a uuid;b uuid;r jsonb;s uuid;BEGIN
 INSERT INTO public.members(name,email,is_core_team)VALUES('Fictional Person','founder-alias@example.test',true)RETURNING id INTO a;
 INSERT INTO public.members(name,email)VALUES('Fictional Person','username-alias@example.test')RETURNING id INTO b;
 INSERT INTO public.reward_profiles(member_id,provider_subject)VALUES(a,'fixture-immutable-subject');
 INSERT INTO public.member_email_aliases(email,member_id)VALUES('username-alias@example.test',a);
 s:=public.reward_open_session('username-alias@example.test','fixture-immutable-subject',repeat('a',64),repeat('b',64));
 IF(SELECT member_id FROM public.reward_member_sessions WHERE id=s)<>a OR public.reward_member_read(repeat('a',64))->>'id'<>a::text THEN RAISE EXCEPTION 'Alias session did not bind canonical record';END IF;
 UPDATE public.members SET is_active=false,deleted_at=now(),merged_into_id=a WHERE id=b;
 BEGIN UPDATE public.members SET is_active=true,deleted_at=NULL,merged_into_id=NULL WHERE id=b;RAISE EXCEPTION 'Alias duplicate restored';EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'DUPLICATE' THEN RAISE;END IF;END;
 BEGIN INSERT INTO public.members(name,email)VALUES('Another name','username-alias@example.test');RAISE EXCEPTION 'Alias recreated';EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'DUPLICATE' THEN RAISE;END IF;END;
 IF gdg_security.member_import_mask('{"rows":[{"email":"username-alias@example.test"}]}')<>'[false]'::jsonb THEN RAISE EXCEPTION 'Import recreates alias';END IF;
 BEGIN PERFORM public.reward_open_session('username-alias@example.test','different-subject',repeat('c',64),repeat('d',64));RAISE EXCEPTION 'Alias subject rebound';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
 IF has_table_privilege('authenticated','public.member_email_aliases','SELECT') THEN RAISE EXCEPTION 'Browser alias disclosure';END IF;
END $$;
ROLLBACK;
