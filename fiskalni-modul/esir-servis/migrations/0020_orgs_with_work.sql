-- 0020: pregled posla worker-a bez grane outbox-a (isporučuje ga `esir_outbox_orgs`; neisporučen događaj organizacije
-- bez adrese je nju zauvek držao u obilasku) i po organizaciji: `EXISTS` staje na prvom redu, umesto da prolazi sve.
GRANT SELECT (id) ON organizations TO esir_system;
CREATE POLICY system_read ON organizations FOR SELECT TO esir_system USING (true);

GRANT CREATE ON SCHEMA public TO esir_system;
SET LOCAL ROLE esir_system;
CREATE OR REPLACE FUNCTION esir_orgs_with_work(p_now timestamptz)
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT o.id FROM organizations o
  WHERE EXISTS (SELECT 1 FROM receipts r WHERE r.organization_id = o.id
                  AND r.state IN ('RECEIVED', 'SUBMITTING', 'OUTCOME_UNKNOWN', 'RECONCILING'))
     OR EXISTS (SELECT 1 FROM receipts r WHERE r.organization_id = o.id AND r.state = 'NOT_FISCALIZED'
                  AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= p_now))
     OR EXISTS (SELECT 1 FROM receipt_finalization f WHERE f.organization_id = o.id AND f.finished_at IS NULL)
     OR EXISTS (SELECT 1 FROM late_check_pending p
                  JOIN receipts r ON r.organization_id = p.organization_id AND r.id = p.receipt_id
                 WHERE p.organization_id = o.id AND p.done_at IS NULL AND p.resolved_at <= p_now - interval '15 minutes'
                   AND esir_late_check_candidate(r.state, r.attempts, r.payload)
                   AND esir_late_check_due(r.organization_id, r.id, r.updated_at, p_now))
$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM esir_system;
