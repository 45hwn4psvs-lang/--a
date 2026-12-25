-- 0014 (Opus pregled 5).
-- Potvrda operatera „ne postoji kod PU“ (nalaz 1) proverava se bez roka: posao se ne zatvara (ponovo se otvara i
-- ako je ranije zatvoren), a dnevni ritam određuje jezgro.
CREATE OR REPLACE FUNCTION receipts_track_late_check() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  INSERT INTO late_check_pending (organization_id, receipt_id, resolved_at)
  VALUES (NEW.organization_id, NEW.id, NEW.updated_at)
  ON CONFLICT (organization_id, receipt_id) DO UPDATE SET resolved_at = EXCLUDED.resolved_at,
    done_at = CASE WHEN NEW.payload->'odluka'->>'dokazNePostoji' IS NOT NULL THEN NULL ELSE late_check_pending.done_at END;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION esir_late_check_due(p_org uuid, p_receipt text, p_resolved timestamptz, p_now timestamptz) RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT (p_resolved <= p_now - interval '15 minutes' AND NOT EXISTS (
            SELECT 1 FROM public.receipt_events e
             WHERE e.organization_id = p_org AND e.receipt_id = p_receipt AND e.event IN ('naknadna_15m', 'naknadna_24h')))
      OR (p_resolved <= p_now - interval '24 hours' AND NOT EXISTS (
            SELECT 1 FROM public.receipt_events e
             WHERE e.organization_id = p_org AND e.receipt_id = p_receipt AND e.event = 'naknadna_24h'))
      OR (p_resolved <= p_now - interval '15 minutes' AND EXISTS (
            SELECT 1 FROM public.receipt_events e
             WHERE e.organization_id = p_org AND e.receipt_id = p_receipt AND e.event = 'operater_potvrdio_ne_postoji'))
$$;

-- Nalaz 2: zamenu sertifikata više ne koče naknadne provere (idu starim sertifikatom); ostaju stanja iz 0012.
-- Nalaz 7: `pg_temp` na kraju search_path-a svih SECURITY DEFINER funkcija.
GRANT CREATE ON SCHEMA public TO esir_system;
SET LOCAL ROLE esir_system;
CREATE OR REPLACE FUNCTION sales_points_guard_identity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM receipts r
   WHERE r.organization_id = OLD.organization_id AND (r.store = OLD.id::text OR r.fiscal_place_id = OLD.id::text)
     AND (r.state IN ('RECEIVED', 'SUBMITTING', 'NOT_FISCALIZED', 'OUTCOME_UNKNOWN', 'RECONCILING')
       OR (r.state = 'ZA_PREGLED' AND r.attempts > 0));
  IF n > 0 THEN
    RAISE EXCEPTION 'sales_points: % nerazrešenih računa; sertifikat, JID i adresa PFR-a se ne menjaju', n
      USING ERRCODE = 'ES003';
  END IF;
  RETURN NEW;
END
$$;
ALTER FUNCTION esir_auth_api_key(text) SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION esir_orgs_with_work(timestamptz) SET search_path = pg_catalog, public, pg_temp;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM esir_system;
