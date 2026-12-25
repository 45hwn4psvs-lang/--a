-- 0010: red posla naknadne provere. Izdat račun je nepromenljiv, pa se „urađeno“ ne može upisati na njega;
-- bez ovoga skup kandidata raste sa celom istorijom računa.
CREATE TABLE late_check_pending (
  organization_id uuid NOT NULL REFERENCES organizations (id),
  receipt_id      text NOT NULL,
  resolved_at     timestamptz NOT NULL,
  done_at         timestamptz,
  PRIMARY KEY (organization_id, receipt_id)
);
CREATE INDEX late_check_pending_open_idx ON late_check_pending (organization_id, resolved_at) WHERE done_at IS NULL;

ALTER TABLE receipts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE receipt_events NO FORCE ROW LEVEL SECURITY;
INSERT INTO late_check_pending (organization_id, receipt_id, resolved_at, done_at)
  SELECT r.organization_id, r.id, r.updated_at,
         (SELECT min(e.at) FROM receipt_events e
           WHERE e.organization_id = r.organization_id AND e.receipt_id = r.id AND e.event = 'naknadna_24h')
    FROM receipts r
   WHERE esir_late_check_candidate(r.state, r.attempts, r.payload);
ALTER TABLE receipts FORCE ROW LEVEL SECURITY;
ALTER TABLE receipt_events FORCE ROW LEVEL SECURITY;

ALTER TABLE late_check_pending ENABLE ROW LEVEL SECURITY;
ALTER TABLE late_check_pending FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON late_check_pending
  USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE POLICY system_read ON late_check_pending FOR SELECT TO esir_system USING (true);
GRANT SELECT ON late_check_pending TO esir_system;
GRANT SELECT, INSERT, UPDATE ON late_check_pending TO esir_app;

CREATE FUNCTION receipts_track_late_check() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  INSERT INTO late_check_pending (organization_id, receipt_id, resolved_at)
  VALUES (NEW.organization_id, NEW.id, NEW.updated_at)
  ON CONFLICT (organization_id, receipt_id) DO UPDATE SET resolved_at = EXCLUDED.resolved_at;
  RETURN NULL;
END
$$;
CREATE TRIGGER receipts_track_late_check AFTER INSERT OR UPDATE ON receipts
  FOR EACH ROW WHEN (esir_late_check_candidate(NEW.state, NEW.attempts, NEW.payload)) EXECUTE FUNCTION receipts_track_late_check();

-- Faza od 24 h je poslednja: njen zapis zatvara posao.
CREATE FUNCTION receipt_events_close_late_check() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE late_check_pending SET done_at = NEW.at
   WHERE organization_id = NEW.organization_id AND receipt_id = NEW.receipt_id AND done_at IS NULL;
  RETURN NULL;
END
$$;
CREATE TRIGGER receipt_events_close_late_check AFTER INSERT ON receipt_events
  FOR EACH ROW WHEN (NEW.event = 'naknadna_24h') EXECUTE FUNCTION receipt_events_close_late_check();

DROP INDEX receipts_late_check_idx;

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
  SELECT p.organization_id FROM late_check_pending p
    JOIN receipts r ON r.organization_id = p.organization_id AND r.id = p.receipt_id
  WHERE p.done_at IS NULL AND p.resolved_at <= p_now - interval '15 minutes'
    AND esir_late_check_candidate(r.state, r.attempts, r.payload)
    AND esir_late_check_due(r.organization_id, r.id, r.updated_at, p_now)
  UNION
  SELECT o.organization_id FROM outbox o
  WHERE o.processed_at IS NULL AND o.available_at <= p_now
$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM esir_system;
