-- 0002: izolacija tenanta (ADR 0001 (e)). RLS je ENABLE + FORCE na svim tabelama tenanta, pa važi i za vlasnika.
-- Aplikacija (esir_app) nije vlasnik i nema BYPASSRLS; kontekst je SET LOCAL app.organization_id.

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'organizations', 'taxpayers', 'premises', 'sales_points', 'api_keys', 'idempotency_keys',
    'receipts', 'receipt_events', 'outbox', 'advance_chains', 'tax_rate_snapshots'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())',
      t
    );
  END LOOP;
END
$$;

-- Pregledi koje aplikacija radi pre nego što zna tenanta (prijava API ključa) ili preko svih tenanata (worker)
-- idu kroz dve SECURITY DEFINER funkcije. Njihov vlasnik je esir_system (bez prijave, bez BYPASSRLS), i samo na
-- njega važi politika "system_read". Ni esir_app ni vlasnik šeme nemaju taj pogled, a funkcije vraćaju samo ono
-- što moraju (organizaciju i okruženje ključa, odnosno id-jeve organizacija sa poslom).
GRANT USAGE ON SCHEMA public TO esir_system;
GRANT SELECT ON api_keys, receipts, outbox TO esir_system;
CREATE POLICY system_read ON api_keys FOR SELECT TO esir_system USING (true);
CREATE POLICY system_read ON receipts FOR SELECT TO esir_system USING (true);
CREATE POLICY system_read ON outbox FOR SELECT TO esir_system USING (true);

CREATE FUNCTION esir_auth_api_key(p_hash text)
RETURNS TABLE (organization_id uuid, api_key_id uuid, environment text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT k.organization_id, k.id, k.environment
  FROM api_keys k
  WHERE k.key_hash = p_hash AND k.revoked_at IS NULL
$$;

CREATE FUNCTION esir_orgs_with_work(p_now timestamptz)
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT r.organization_id FROM receipts r
  WHERE (r.state = 'NOT_FISCALIZED' AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= p_now))
     OR r.state IN ('OUTCOME_UNKNOWN', 'RECONCILING')
  UNION
  SELECT o.organization_id FROM outbox o
  WHERE o.processed_at IS NULL AND o.available_at <= p_now
$$;

-- Promena vlasnika funkcije traži da novi vlasnik ima CREATE na šemi; pravo važi samo tokom ove dve naredbe.
GRANT CREATE ON SCHEMA public TO esir_system;
ALTER FUNCTION esir_auth_api_key(text) OWNER TO esir_system;
ALTER FUNCTION esir_orgs_with_work(timestamptz) OWNER TO esir_system;
REVOKE CREATE ON SCHEMA public FROM esir_system;

REVOKE ALL ON FUNCTION esir_auth_api_key(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION esir_orgs_with_work(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION esir_auth_api_key(text) TO esir_app;
GRANT EXECUTE ON FUNCTION esir_orgs_with_work(timestamptz) TO esir_app;

-- Privilegije aplikacije: najmanje potrebno. Nigde nema DELETE nad podacima koji se čuvaju (ADR (h)),
-- osim nad radnim tabelama (ključevi idempotentnosti, avansni lanci).
GRANT USAGE ON SCHEMA public TO esir_app;
GRANT SELECT, INSERT, UPDATE ON organizations, taxpayers, premises, sales_points, api_keys TO esir_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON idempotency_keys, advance_chains TO esir_app;
GRANT SELECT, INSERT, UPDATE ON receipts, outbox, tax_rate_snapshots TO esir_app;
GRANT SELECT, INSERT ON receipt_events TO esir_app;

-- Provera invarijante: svaka tabela sa organization_id mora imati RLS ENABLE + FORCE.
DO $$
DECLARE
  bad text;
BEGIN
  SELECT string_agg(c.relname, ', ') INTO bad
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
  WHERE c.relkind = 'r'
    AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'organization_id' AND NOT a.attisdropped)
    AND NOT (c.relrowsecurity AND c.relforcerowsecurity);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'RLS nije ENABLE+FORCE na: %', bad;
  END IF;
END
$$;
