BEGIN;
CREATE TABLE public.form_choice_bookings(
 form_id uuid NOT NULL REFERENCES public.forms(id),field_id uuid NOT NULL,option_id uuid NOT NULL,
 response_id uuid NOT NULL REFERENCES public.form_responses(id) ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(form_id,field_id,option_id),UNIQUE(response_id,field_id)
);
ALTER TABLE public.form_choice_bookings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.form_choice_bookings FROM PUBLIC,anon,authenticated,gdg_realtime;
GRANT ALL ON public.form_choice_bookings TO service_role;
CREATE FUNCTION gdg_security.sync_form_booking() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE r public.form_responses;f jsonb;choice uuid;BEGIN
 IF TG_OP='DELETE' THEN DELETE FROM public.form_choice_bookings WHERE response_id=OLD.response_id AND field_id=OLD.field_id;RETURN OLD;END IF;
 SELECT * INTO r FROM public.form_responses WHERE id=NEW.response_id FOR UPDATE;
 SELECT x INTO f FROM public.form_versions v,LATERAL jsonb_array_elements(v.definition->'fields') x WHERE v.id=r.version_id AND x->>'id'=NEW.field_id::text;
 IF NOT coalesce((f->>'uniqueChoice')::boolean,false) OR r.deleted_at IS NOT NULL OR r.redacted_at IS NOT NULL THEN RETURN NEW;END IF;
 IF f->>'type' NOT IN('dropdown','radio') OR jsonb_typeof(NEW.value)<>'string' THEN RAISE EXCEPTION 'VALIDATION_ERROR';END IF;
 SELECT (f->'optionIds'->>(ordinal-1)::integer)::uuid INTO choice FROM jsonb_array_elements_text(f->'options') WITH ORDINALITY x(label,ordinal) WHERE label=NEW.value#>>'{}';
 IF choice IS NULL THEN RAISE EXCEPTION 'VALIDATION_ERROR';END IF;
 -- Remove the old selection in this transaction. A conflict rolls the entire edit back.
 DELETE FROM public.form_choice_bookings WHERE response_id=r.id AND field_id=NEW.field_id AND option_id<>choice;
 BEGIN
 INSERT INTO public.form_choice_bookings(form_id,field_id,option_id,response_id) VALUES(r.form_id,NEW.field_id,choice,r.id)
 ON CONFLICT(response_id,field_id) DO UPDATE SET option_id=excluded.option_id;
 EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'SLOT_TAKEN';END;
 RETURN NEW;
END $$;
CREATE TRIGGER sync_form_booking AFTER INSERT OR UPDATE OF value ON public.form_answers FOR EACH ROW EXECUTE FUNCTION gdg_security.sync_form_booking();
CREATE TRIGGER delete_form_booking AFTER DELETE ON public.form_answers FOR EACH ROW EXECUTE FUNCTION gdg_security.sync_form_booking();
CREATE FUNCTION gdg_security.release_form_bookings() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$ BEGIN
 IF NEW.deleted_at IS NOT NULL OR NEW.redacted_at IS NOT NULL THEN DELETE FROM public.form_choice_bookings WHERE response_id=NEW.id;
 ELSIF OLD.deleted_at IS NOT NULL OR OLD.redacted_at IS NOT NULL THEN UPDATE public.form_answers SET value=value WHERE response_id=NEW.id;END IF;RETURN NEW;END $$;
CREATE TRIGGER release_form_bookings AFTER UPDATE OF deleted_at,redacted_at ON public.form_responses FOR EACH ROW EXECUTE FUNCTION gdg_security.release_form_bookings();
CREATE FUNCTION gdg_security.validate_booking_publication() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE current_definition jsonb;previous_definition jsonb;f jsonb;BEGIN
 IF NEW.published_version_id IS NOT DISTINCT FROM OLD.published_version_id THEN RETURN NEW;END IF;
 SELECT definition INTO current_definition FROM public.form_versions WHERE id=NEW.published_version_id;
 SELECT definition INTO previous_definition FROM public.form_versions WHERE id=OLD.published_version_id;
 IF EXISTS(SELECT 1 FROM public.form_choice_bookings b WHERE b.form_id=NEW.id AND NOT EXISTS(
 SELECT 1 FROM jsonb_array_elements(current_definition->'fields') x WHERE x->>'id'=b.field_id::text AND x->>'uniqueChoice'='true'
 AND x->'optionIds' @> jsonb_build_array(b.option_id::text))) THEN RAISE EXCEPTION 'BOOKED_OPTIONS_CHANGED';END IF;
 FOR f IN SELECT x FROM jsonb_array_elements(current_definition->'fields')x WHERE x->>'uniqueChoice'='true' LOOP
 IF f->>'type' NOT IN('dropdown','radio') OR jsonb_array_length(f->'options')<>jsonb_array_length(f->'optionIds') OR NOT coalesce((f->>'required')::boolean,false) THEN RAISE EXCEPTION 'VALIDATION_ERROR';END IF;
 IF EXISTS(SELECT 1 FROM public.form_answers a JOIN public.form_responses r ON r.id=a.response_id WHERE r.form_id=NEW.id AND a.field_id=(f->>'id')::uuid AND r.deleted_at IS NULL AND r.redacted_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(previous_definition->'fields') x WHERE x->>'id'=f->>'id' AND x->>'uniqueChoice'='true') THEN RAISE EXCEPTION 'BOOKING_REQUIRES_EMPTY_FIELD';END IF;
 END LOOP;RETURN NEW;
END $$;
CREATE TRIGGER validate_booking_publication BEFORE UPDATE OF published_version_id ON public.forms FOR EACH ROW EXECUTE FUNCTION gdg_security.validate_booking_publication();
CREATE FUNCTION public.form_booking_availability(p_form uuid,p_response uuid DEFAULT NULL) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT coalesce(jsonb_object_agg(field_id,ids),'{}') FROM(SELECT field_id::text,jsonb_agg(option_id ORDER BY option_id) ids FROM public.form_choice_bookings WHERE form_id=p_form AND response_id IS DISTINCT FROM p_response GROUP BY field_id)x;
$$;
REVOKE ALL ON FUNCTION public.form_booking_availability(uuid,uuid) FROM PUBLIC,anon,authenticated,gdg_realtime;
GRANT EXECUTE ON FUNCTION public.form_booking_availability(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION gdg_security.sync_form_booking(),gdg_security.release_form_bookings(),gdg_security.validate_booking_publication() FROM PUBLIC,anon,authenticated,gdg_realtime;
GRANT EXECUTE ON FUNCTION gdg_security.sync_form_booking(),gdg_security.release_form_bookings(),gdg_security.validate_booking_publication() TO service_role;
COMMIT;
