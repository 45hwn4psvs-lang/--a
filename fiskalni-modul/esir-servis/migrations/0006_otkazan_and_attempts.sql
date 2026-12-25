-- 0006: ugovori jezgra posle e12e8f0: stanje OTKAZAN, RequestId po pokušaju, nedovršeni izdati računi.

ALTER TABLE receipts DROP CONSTRAINT receipts_state_check;
ALTER TABLE receipts ADD CONSTRAINT receipts_state_check CHECK (state IN
  ('RECEIVED', 'SUBMITTING', 'FISCALIZED', 'REJECTED', 'NOT_FISCALIZED', 'OUTCOME_UNKNOWN', 'RECONCILING', 'ZA_PREGLED', 'OTKAZAN'));

-- Zapis jezgra nosi organizaciju; ne sme da se razlikuje od reda (stariji zapisi je nemaju).
ALTER TABLE receipts ADD CONSTRAINT receipts_payload_org_check
  CHECK (payload->>'organizationId' IS NULL OR payload->>'organizationId' = organization_id::text);

-- RequestId svakog pokušaja, izveden iz zapisa (ne može da se razmimoiđe sa njim).
ALTER TABLE receipts ADD COLUMN attempt_request_ids jsonb NOT NULL
  GENERATED ALWAYS AS (jsonb_path_query_array(payload, '$.pokusajiSlanja[*].requestId')) STORED;
CREATE INDEX receipts_attempt_request_ids_idx ON receipts USING gin (attempt_request_ids);
CREATE INDEX receipts_request_id_idx ON receipts (organization_id, request_id);

DROP INDEX receipts_work_idx;
CREATE INDEX receipts_work_idx ON receipts (organization_id, state, next_attempt_at)
  WHERE state IN ('RECEIVED', 'SUBMITTING', 'NOT_FISCALIZED', 'OUTCOME_UNKNOWN', 'RECONCILING');

-- `request_id` je RequestId POSLEDNJEG pokušaja, pa više nije deo identiteta reda.
CREATE OR REPLACE FUNCTION receipts_guard_update() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.issued_at IS NOT NULL OR OLD.pfr_number IS NOT NULL THEN
    RAISE EXCEPTION 'receipts: izdat račun % je nepromenljiv (ispravka ide refundacijom)', OLD.id
      USING ERRCODE = 'ES001';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.public_id IS DISTINCT FROM OLD.public_id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.idem_key IS DISTINCT FROM OLD.idem_key
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'receipts: identitet računa % se ne menja', OLD.id
      USING ERRCODE = 'ES002';
  END IF;
  RETURN NEW;
END
$$;

-- Izdati računi kojima posle PFR broja treba dopuna (događaj, lanac). Red nastaje kad račun postane
-- FISCALIZED, a `finished_at` se upisuje uz stavku dnevnika `dovrsen` (Skladiste.nedovrseni).
CREATE TABLE receipt_finalization (
  organization_id uuid NOT NULL REFERENCES organizations (id),
  receipt_id      text NOT NULL,
  finished_at     timestamptz,
  PRIMARY KEY (organization_id, receipt_id)
);
CREATE INDEX receipt_finalization_pending_idx ON receipt_finalization (organization_id) WHERE finished_at IS NULL;

-- Popunjavanje za postojeće račune. FORCE RLS važi i za vlasnika, pa se privremeno skida (ista transakcija).
ALTER TABLE receipts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE receipt_events NO FORCE ROW LEVEL SECURITY;
INSERT INTO receipt_finalization (organization_id, receipt_id, finished_at)
  SELECT r.organization_id, r.id,
         (SELECT min(e.at) FROM receipt_events e
           WHERE e.organization_id = r.organization_id AND e.receipt_id = r.id AND e.event = 'dovrsen')
    FROM receipts r
   WHERE r.state = 'FISCALIZED';
ALTER TABLE receipts FORCE ROW LEVEL SECURITY;
ALTER TABLE receipt_events FORCE ROW LEVEL SECURITY;

ALTER TABLE receipt_finalization ENABLE ROW LEVEL SECURITY;
ALTER TABLE receipt_finalization FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON receipt_finalization
  USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE POLICY system_read ON receipt_finalization FOR SELECT TO esir_system USING (true);
GRANT SELECT ON receipt_finalization TO esir_system;
GRANT SELECT, INSERT, UPDATE ON receipt_finalization TO esir_app;

CREATE FUNCTION receipts_track_finalization() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  INSERT INTO receipt_finalization (organization_id, receipt_id) VALUES (NEW.organization_id, NEW.id)
  ON CONFLICT (organization_id, receipt_id) DO NOTHING;
  RETURN NULL;
END
$$;
CREATE TRIGGER receipts_track_finalization AFTER INSERT OR UPDATE ON receipts
  FOR EACH ROW WHEN (NEW.state = 'FISCALIZED') EXECUTE FUNCTION receipts_track_finalization();

CREATE FUNCTION receipt_events_finish() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE receipt_finalization SET finished_at = NEW.at
   WHERE organization_id = NEW.organization_id AND receipt_id = NEW.receipt_id AND finished_at IS NULL;
  RETURN NULL;
END
$$;
CREATE TRIGGER receipt_events_finish AFTER INSERT ON receipt_events
  FOR EACH ROW WHEN (NEW.event = 'dovrsen') EXECUTE FUNCTION receipt_events_finish();

-- Outbox je trajno idempotentan po ključu događaja: isporučen red ostaje (ni vlasnik ga ne briše).
CREATE TRIGGER outbox_no_delete BEFORE DELETE ON outbox
  FOR EACH ROW EXECUTE FUNCTION esir_forbid_delete();
CREATE TRIGGER outbox_no_truncate BEFORE TRUNCATE ON outbox
  FOR EACH STATEMENT EXECUTE FUNCTION esir_forbid_delete();

-- Pregled posla workera: i zaglavljeni (RECEIVED, SUBMITTING) i nedovršeni, da bi `oporavi()` stigao do njih.
-- Funkcija pripada ulozi esir_system, pa se menja pod njom (pravo CREATE važi samo tokom zamene).
GRANT CREATE ON SCHEMA public TO esir_system;
SET LOCAL ROLE esir_system;
CREATE OR REPLACE FUNCTION esir_orgs_with_work(p_now timestamptz)
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT r.organization_id FROM receipts r
  WHERE (r.state = 'NOT_FISCALIZED' AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= p_now))
     OR r.state IN ('RECEIVED', 'SUBMITTING', 'OUTCOME_UNKNOWN', 'RECONCILING')
  UNION
  SELECT f.organization_id FROM receipt_finalization f WHERE f.finished_at IS NULL
  UNION
  SELECT o.organization_id FROM outbox o
  WHERE o.processed_at IS NULL AND o.available_at <= p_now
$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM esir_system;
