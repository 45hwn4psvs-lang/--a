-- 0013 (Opus pregled 4).
-- Niz `totalCounter` (nalaz 3): upit ide po vremenu izdavanja, samo nad izdatim računima.
CREATE INDEX receipts_issued_idx ON receipts (organization_id, issued_at) WHERE state = 'FISCALIZED';

-- Rupa u brojaču (potpisnik i opseg) upisuje se jednom, i kad je dva procesa nađu istovremeno (nalaz 5).
-- Uslov sa ':' preskače stavke starog oblika (bez potpisnika).
CREATE UNIQUE INDEX receipt_events_gap_uq ON receipt_events (organization_id, detail)
  WHERE event = 'rupa_u_brojacu' AND strpos(detail, ':') > 0;

-- Identitet prodajnog mesta se ne menja ni dok traje naknadna provera (nalaz 1): njeni GET-ovi važe samo pod
-- identitetom kojim je slato. Red se zatvara fazom od 24 h (bez odgovora PFR-a najkasnije posle 7 dana).
GRANT CREATE ON SCHEMA public TO esir_system;
SET LOCAL ROLE esir_system;
CREATE OR REPLACE FUNCTION sales_points_guard_identity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM receipts r
   WHERE r.organization_id = OLD.organization_id AND (r.store = OLD.id::text OR r.fiscal_place_id = OLD.id::text)
     AND (r.state IN ('RECEIVED', 'SUBMITTING', 'NOT_FISCALIZED', 'OUTCOME_UNKNOWN', 'RECONCILING')
       OR (r.state = 'ZA_PREGLED' AND r.attempts > 0)
       OR EXISTS (SELECT 1 FROM late_check_pending p
                   WHERE p.organization_id = r.organization_id AND p.receipt_id = r.id AND p.done_at IS NULL));
  IF n > 0 THEN
    RAISE EXCEPTION 'sales_points: % nerazrešenih ili neproverenih računa; sertifikat, JID i adresa PFR-a se ne menjaju', n
      USING ERRCODE = 'ES003';
  END IF;
  RETURN NEW;
END
$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM esir_system;
