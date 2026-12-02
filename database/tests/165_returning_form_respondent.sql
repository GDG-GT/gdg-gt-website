BEGIN;
DO $$ DECLARE f uuid;v uuid;a uuid;b uuid;response uuid;d jsonb;receipt jsonb;BEGIN
 INSERT INTO public.admin_users(id,email,password_hash,role,is_active)VALUES('a1650000-0000-4000-8000-000000000001','returning-owner@example.test','fixture','super_admin',true);
 d:='{"title":"Returning booking fixture","fields":[{"id":"a1650000-0000-4000-8000-000000000010","type":"radio","label":"Interview time","required":true,"uniqueChoice":true,"options":["1:30 PM","1:45 PM"],"optionIds":["a1650000-0000-4000-8000-000000000011","a1650000-0000-4000-8000-000000000012"]}],"sections":[],"settings":{"access":"verified","verification":"campus","oneResponse":true,"editing":true,"receipts":false}}';
 INSERT INTO public.forms(slug,title,owner_id,draft_definition,access_mode,one_response,settings)
 VALUES('returning-booking-fixture','Returning booking fixture','a1650000-0000-4000-8000-000000000001',d,'verified',true,d->'settings')RETURNING id INTO f;
 INSERT INTO public.form_versions(form_id,version,definition,schema_hash,published_by)VALUES(f,1,d,repeat('a',64),'a1650000-0000-4000-8000-000000000001')RETURNING id INTO v;
 UPDATE public.forms SET state='Open',published_version_id=v WHERE id=f;
 a:=public.create_campus_form_access(f,v,repeat('1',64),repeat('2',64),'fixture',repeat('3',64));
 INSERT INTO public.form_responses(form_id,version_id,identity_hash,access_token_id,idempotency_key_hash,request_hash,edit_secret_encrypted,respondent_source)
 VALUES(f,v,repeat('2',64),a,repeat('4',64),repeat('5',64),'fixture-encrypted-edit','campus')RETURNING id INTO response;
 INSERT INTO public.form_answers(response_id,field_id,value)VALUES(response,'a1650000-0000-4000-8000-000000000010','"1:30 PM"');
 -- Fresh login rotates the original proof. The reservation and edit capability
 -- must still be recoverable, while an anonymous or unrelated proof learns nothing.
 b:=public.create_campus_form_access(f,v,repeat('1',64),repeat('2',64),'fixture',repeat('6',64));
 receipt:=public.read_existing_form_response(f,repeat('6',64),NULL,NULL);
 IF receipt->>'responseId'<>response::text OR receipt#>>'{bookings,0,value}'<>'1:30 PM' OR receipt->>'editSecret'<>'fixture-encrypted-edit' THEN RAISE EXCEPTION 'Fresh login lost own receipt';END IF;
 IF public.read_existing_form_response(f,repeat('3',64),NULL,NULL) IS NOT NULL OR public.read_existing_form_response(f,NULL,NULL,repeat('2',64)) IS NOT NULL THEN RAISE EXCEPTION 'Revoked/anonymous proof learned receipt';END IF;
 PERFORM public.create_campus_form_access(f,v,repeat('7',64),repeat('2',64),'fixture',repeat('9',64));
 IF public.read_existing_form_response(f,repeat('9',64),NULL,NULL) IS NOT NULL THEN RAISE EXCEPTION 'Other identity learned receipt';END IF;
 -- Even a different verified email alias cannot obtain a second reservation for
 -- the same immutable GT subject, including a direct server submission.
 b:=public.create_campus_form_access(f,v,repeat('1',64),repeat('a',64),'fixture',repeat('b',64));
 IF public.read_existing_form_response(f,repeat('b',64),NULL,NULL)->>'responseId'<>response::text THEN RAISE EXCEPTION 'Email alias lost own receipt';END IF;
 BEGIN
  INSERT INTO public.form_responses(form_id,version_id,identity_hash,access_token_id,idempotency_key_hash,request_hash)
  VALUES(f,v,repeat('a',64),b,repeat('c',64),repeat('d',64));
  RAISE EXCEPTION 'Second campus reservation accepted';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'DUPLICATE' THEN RAISE;END IF;END;
 UPDATE public.forms SET settings=settings||'{"editing":false}' WHERE id=f;
 IF public.read_existing_form_response(f,repeat('b',64),NULL,NULL)->>'editSecret' IS NOT NULL THEN RAISE EXCEPTION 'Disabled editing exposed capability';END IF;
 UPDATE public.form_access_tokens SET expires_at=now()-interval '1 second' WHERE id=b;
 IF public.read_existing_form_response(f,repeat('b',64),NULL,NULL) IS NOT NULL THEN RAISE EXCEPTION 'Expired proof learned receipt';END IF;
 UPDATE public.form_access_tokens SET expires_at=now()+interval '1 hour',campus_version_id=NULL WHERE id=b;
 IF public.read_existing_form_response(f,repeat('b',64),NULL,NULL) IS NOT NULL THEN RAISE EXCEPTION 'Stale version learned receipt';END IF;
 UPDATE public.form_access_tokens SET campus_version_id=v WHERE id=b;
 UPDATE public.form_responses SET redacted_at=now() WHERE id=response;
 IF public.read_existing_form_response(f,repeat('b',64),NULL,NULL) IS NOT NULL THEN RAISE EXCEPTION 'Redacted response recovered';END IF;
 IF has_function_privilege('anon','public.read_existing_form_response(uuid,text,uuid,text)','EXECUTE') OR has_function_privilege('authenticated','public.read_existing_form_response(uuid,text,uuid,text)','EXECUTE') THEN RAISE EXCEPTION 'Receipt lookup exposed';END IF;
END $$;
ROLLBACK;
