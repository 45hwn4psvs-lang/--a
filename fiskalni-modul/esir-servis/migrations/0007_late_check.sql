-- 0007: naknadna provera kod PU (+15 min i +24 h posle razrešenja). Stanje faza je u dnevniku
-- (`naknadna_15m`, `naknadna_24h`), jer je izdat račun nepromenljiv (0003).

-- Razrešen zapis čiji raniji pokušaj PFR još može da potpiše (isto pravilo kao u jezgru).
CREATE FUNCTION esir_late_check_candidate(p_state text, p_attempts integer, p_payload jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT p_state IN ('FISCALIZED', 'REJECTED', 'OTKAZAN')
     AND p_payload->>'duplikatOd' IS NULL
     AND (p_attempts > 1
       OR (p_state = 'OTKAZAN' AND p_attempts > 0)
       OR jsonb_path_exists(p_payload, '$.pokusajiSlanja[*] ? (@.proveriPreNovog == true)'))
$$;

CREATE INDEX receipts_late_check_idx ON receipts (organization_id, updated_at)
  WHERE esir_late_check_candidate(state, attempts, payload);
CREATE INDEX receipt_events_late_check_idx ON receipt_events (organization_id, receipt_id, event)
  WHERE event IN ('naknadna_15m', 'naknadna_24h');

-- Neka faza je dospela, a nije zapisana. Radi pod RLS-om pozivaoca (SECURITY INVOKER).
CREATE FUNCTION esir_late_check_due(p_org uuid, p_receipt text, p_resolved timestamptz, p_now timestamptz) RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT (p_resolved <= p_now - interval '15 minutes' AND NOT EXISTS (
            SELECT 1 FROM public.receipt_events e
             WHERE e.organization_id = p_org AND e.receipt_id = p_receipt AND e.event IN ('naknadna_15m', 'naknadna_24h')))
      OR (p_resolved <= p_now - interval '24 hours' AND NOT EXISTS (
            SELECT 1 FROM public.receipt_events e
             WHERE e.organization_id = p_org AND e.receipt_id = p_receipt AND e.event = 'naknadna_24h'))
$$;

-- Pregled posla workera vidi i dnevnik (samo čitanje, kao i ostale tabele iz 0002).
GRANT SELECT ON receipt_events TO esir_system;
CREATE POLICY system_read ON receipt_events FOR SELECT TO esir_system USING (true);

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
  SELECT r.organization_id FROM receipts r
  WHERE esir_late_check_candidate(r.state, r.attempts, r.payload)
    AND esir_late_check_due(r.organization_id, r.id, r.updated_at, p_now)
  UNION
  SELECT o.organization_id FROM outbox o
  WHERE o.processed_at IS NULL AND o.available_at <= p_now
$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM esir_system;
