BEGIN;
INSERT INTO public.admin_users(id,email,password_hash,role,is_active) VALUES
('a5900000-0000-4000-8000-000000000001','campus-fixture@gatech.edu','test-only','team_member',true),
('a5900000-0000-4000-8000-000000000002','alias-fixture@gatech.edu','test-only','admin',true);
DO $$ DECLARE a uuid:='a5900000-0000-4000-8000-000000000001';b uuid:='a5900000-0000-4000-8000-000000000002';sid uuid;linked uuid;f uuid;v uuid;proof uuid;d jsonb;r jsonb;doc jsonb;BEGIN
 INSERT INTO public.campus_auth_flows(token_hash,context_encrypted)VALUES(repeat('a',64),'fictional-context');
 IF public.consume_campus_auth_flow(repeat('a',64))<>'fictional-context' OR public.consume_campus_auth_flow(repeat('a',64)) IS NOT NULL THEN RAISE EXCEPTION 'Flow replay';END IF;
 INSERT INTO public.security_configuration(id,gate_hash)VALUES(true,'fixture-gate')ON CONFLICT(id)DO NOTHING;
 INSERT INTO public.gate_sessions(token_hash,gate_version)SELECT repeat('b',64),gate_version FROM public.security_configuration WHERE id;
 BEGIN PERFORM public.create_campus_admin_session(repeat('c',64),'campus-fixture@gatech.edu',repeat('d',64),repeat('e',64),repeat('f',64),NULL,NULL,gen_random_uuid());RAISE EXCEPTION 'Missing gate accepted';EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'GATE_REQUIRED' THEN RAISE;END IF;END;
 sid:=public.create_campus_admin_session(repeat('c',64),'campus-fixture@gatech.edu',repeat('d',64),repeat('e',64),repeat('b',64),NULL,NULL,gen_random_uuid());
 IF public.validate_server_session(repeat('d',64))#>>'{user,role}'<>'team_member' THEN RAISE EXCEPTION 'SSO granted a role';END IF;
 BEGIN PERFORM public.create_campus_admin_session(repeat('1',64),'unknown@gatech.edu',repeat('2',64),repeat('3',64),repeat('b',64),NULL,NULL,gen_random_uuid());RAISE EXCEPTION 'Unknown account accepted';EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'FORBIDDEN' THEN RAISE;END IF;END;
 INSERT INTO public.admin_sessions(admin_user_id,token_hash)VALUES(b,repeat('4',64))RETURNING id INTO linked;
 PERFORM public.create_campus_admin_session(repeat('5',64),'different-campus-name@gatech.edu',repeat('6',64),repeat('7',64),repeat('b',64),b,linked,gen_random_uuid());
 IF(SELECT admin_user_id FROM public.admin_campus_identities WHERE subject_hash=repeat('5',64))<>b THEN RAISE EXCEPTION 'Explicit alias link failed';END IF;
 BEGIN PERFORM public.create_campus_admin_session(repeat('c',64),'campus-fixture@gatech.edu',repeat('8',64),repeat('9',64),repeat('b',64),b,linked,gen_random_uuid());RAISE EXCEPTION 'Identity reassigned';EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'FORBIDDEN' THEN RAISE;END IF;END;
 UPDATE public.admin_users SET is_active=false WHERE id=a;
 BEGIN PERFORM public.create_campus_admin_session(repeat('c',64),'campus-fixture@gatech.edu',repeat('8',64),repeat('9',64),repeat('b',64),NULL,NULL,gen_random_uuid());RAISE EXCEPTION 'Disabled account accepted';EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'FORBIDDEN' THEN RAISE;END IF;END;
 d:='{"title":"Campus form fixture","description":"Fictional only","fields":[{"id":"a5900000-0000-4000-8000-000000000010","type":"short","label":"Answer"}],"sections":[],"settings":{"access":"verified","verification":"campus","receipts":false,"limit":0,"resume":true,"editing":true,"retentionDays":365}}';
 r:=public.mutate_form(b,NULL,'create',NULL,jsonb_build_object('slug','campus-form-fixture','definition',d),NULL,gen_random_uuid());f:=(r->>'id')::uuid;
 r:=public.mutate_form(b,f,'publish',1,jsonb_build_object('definition',d),repeat('a',64),gen_random_uuid());v:=(r->>'published_version_id')::uuid;
 proof:=public.create_campus_form_access(f,v,repeat('1',64),repeat('2',64),'fixture-encrypted',repeat('3',64));
 doc:=jsonb_build_object('respondent',jsonb_build_object('name','Fictional Person','email','person@gatech.edu'),'respondentHash',repeat('2',64));
 IF gdg_security.check_form_respondent(doc,f,proof,NULL)<>'campus' THEN RAISE EXCEPTION 'Campus identity missing';END IF;
 BEGIN PERFORM gdg_security.check_form_respondent(doc,f,NULL,NULL);RAISE EXCEPTION 'Missing proof accepted';EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ACCESS_REQUIRED' THEN RAISE;END IF;END;
 BEGIN PERFORM gdg_security.check_form_respondent(doc||jsonb_build_object('respondentHash',repeat('4',64)),f,proof,NULL);RAISE EXCEPTION 'Email mismatch accepted';EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ACCESS_REQUIRED' THEN RAISE;END IF;END;
 PERFORM public.request_form_verification(f,repeat('6',64),'fictional',repeat('7',64),'fictional');
 IF EXISTS(SELECT 1 FROM public.form_access_tokens WHERE form_id=f AND token_hash=repeat('7',64))THEN RAISE EXCEPTION 'Email fallback bypassed campus requirement';END IF;
 BEGIN PERFORM public.inspect_form_upload_preparation(f,v,'a5900000-0000-4000-8000-000000000010',repeat('1',64),repeat('2',64),repeat('3',64),NULL,NULL,repeat('4',64));RAISE EXCEPTION 'Upload bypassed campus proof';EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ACCESS_REQUIRED' THEN RAISE;END IF;END;
 UPDATE public.form_access_tokens SET campus_version_id=NULL WHERE id=proof;
 BEGIN PERFORM gdg_security.check_form_respondent(doc,f,proof,NULL);RAISE EXCEPTION 'Unbound version accepted';EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ACCESS_REQUIRED' THEN RAISE;END IF;END;
 UPDATE public.forms SET access_mode='invited' WHERE id=f;
 BEGIN PERFORM public.create_campus_form_access(f,v,repeat('1',64),repeat('2',64),'fixture-encrypted',repeat('8',64));RAISE EXCEPTION 'Invitation bypassed';EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'NOT_FOUND' THEN RAISE;END IF;END;
 IF has_table_privilege('authenticated','public.campus_auth_flows','SELECT') OR has_function_privilege('anon','public.create_campus_admin_session(text,text,text,text,text,uuid,uuid,uuid)','EXECUTE') THEN RAISE EXCEPTION 'Browser SSO privileges';END IF;
END $$;
ROLLBACK;
