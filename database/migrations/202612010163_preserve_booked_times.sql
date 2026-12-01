BEGIN;
-- A stable ID also keeps its already-booked time label across new versions.
CREATE OR REPLACE FUNCTION gdg_security.validate_booking_publication() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE current_definition jsonb;previous_definition jsonb;f jsonb;BEGIN
 IF NEW.published_version_id IS NOT DISTINCT FROM OLD.published_version_id THEN RETURN NEW;END IF;
 SELECT definition INTO current_definition FROM public.form_versions WHERE id=NEW.published_version_id;
 SELECT definition INTO previous_definition FROM public.form_versions WHERE id=OLD.published_version_id;
 IF EXISTS(SELECT 1 FROM public.form_choice_bookings b WHERE b.form_id=NEW.id AND NOT EXISTS(
 SELECT 1 FROM jsonb_array_elements(current_definition->'fields') x WHERE x->>'id'=b.field_id::text AND x->>'uniqueChoice'='true'
 AND EXISTS(SELECT 1 FROM jsonb_array_elements_text(x->'optionIds') WITH ORDINALITY ids(id,position) JOIN public.form_answers a ON a.response_id=b.response_id AND a.field_id=b.field_id WHERE ids.id=b.option_id::text AND x->'options'->>((ids.position-1)::integer)=a.value#>>'{}'))) THEN RAISE EXCEPTION 'BOOKED_OPTIONS_CHANGED';END IF;
 FOR f IN SELECT x FROM jsonb_array_elements(current_definition->'fields')x WHERE x->>'uniqueChoice'='true' LOOP
 IF f->>'type' NOT IN('dropdown','radio') OR jsonb_array_length(f->'options')<>jsonb_array_length(f->'optionIds') OR NOT coalesce((f->>'required')::boolean,false) THEN RAISE EXCEPTION 'VALIDATION_ERROR';END IF;
 IF EXISTS(SELECT 1 FROM public.form_answers a JOIN public.form_responses r ON r.id=a.response_id WHERE r.form_id=NEW.id AND a.field_id=(f->>'id')::uuid AND r.deleted_at IS NULL AND r.redacted_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(previous_definition->'fields') x WHERE x->>'id'=f->>'id' AND x->>'uniqueChoice'='true') THEN RAISE EXCEPTION 'BOOKING_REQUIRES_EMPTY_FIELD';END IF;
 END LOOP;RETURN NEW;
END $$;
COMMIT;
