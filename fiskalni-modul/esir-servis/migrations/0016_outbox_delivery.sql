-- 0016: brza isporuka outbox-a (zakup umesto transakcije oko HTTP poziva) i webhook adresa po organizaciji.

-- Zakup: worker preuzme grupu događaja, potvrdi transakciju i isporučuje van nje. Istekao zakup (pad procesa)
-- preuzima drugi. `order_key` je ključ redosleda: događaji iste porudžbine (račun, refundacija, storno, avansi).
ALTER TABLE outbox
  ADD COLUMN lease_token uuid,
  ADD COLUMN lease_until timestamptz,
  ADD COLUMN order_key text GENERATED ALWAYS AS (COALESCE(NULLIF(payload->>'porudzbina', ''), event_key)) STORED;
CREATE INDEX outbox_unsent_idx ON outbox (organization_id, id) WHERE processed_at IS NULL;
CREATE INDEX outbox_order_idx ON outbox (organization_id, order_key, id) WHERE processed_at IS NULL;

-- Kuda idu događaji organizacije. Tajna potpisa nije u bazi, samo njena referenca (kao `sales_points.secret_ref`);
-- jedna referenca pripada jednoj organizaciji. Upisuje samo administrator baze, aplikacija samo čita.
CREATE TABLE webhook_endpoints (
  organization_id uuid PRIMARY KEY REFERENCES organizations (id),
  url             text NOT NULL CHECK (url ~ '^https?://[^/@[:space:]]+([/?][^[:space:]]*)?$'),
  secret_ref      text NOT NULL UNIQUE CHECK (secret_ref ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'),
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_endpoints FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON webhook_endpoints
  USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE POLICY system_read ON webhook_endpoints FOR SELECT TO esir_system USING (true);
GRANT SELECT ON webhook_endpoints TO esir_system, esir_app;

-- Novi događaj budi worker odmah (LISTEN esir_outbox); poruka nosi samo id organizacije.
CREATE FUNCTION outbox_notify() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_notify('esir_outbox', NEW.organization_id::text);
  RETURN NULL;
END
$$;
CREATE TRIGGER outbox_notify AFTER INSERT ON outbox FOR EACH ROW EXECUTE FUNCTION outbox_notify();

-- Organizacije sa događajima za isporuku. Nikad pokušan događaj je uvek dospeo (bez razlike satova baze i workera).
CREATE FUNCTION esir_outbox_orgs(p_now timestamptz, p_require_endpoint boolean)
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT w.organization_id FROM webhook_endpoints w
  WHERE p_require_endpoint AND w.active AND EXISTS (
    SELECT 1 FROM outbox o
    WHERE o.organization_id = w.organization_id AND o.processed_at IS NULL
      AND (o.attempts = 0 OR o.available_at <= p_now) AND (o.lease_until IS NULL OR o.lease_until <= p_now))
  UNION ALL
  SELECT DISTINCT o.organization_id FROM outbox o
  WHERE NOT p_require_endpoint AND o.processed_at IS NULL
    AND (o.attempts = 0 OR o.available_at <= p_now) AND (o.lease_until IS NULL OR o.lease_until <= p_now)
$$;
GRANT CREATE ON SCHEMA public TO esir_system;
ALTER FUNCTION esir_outbox_orgs(timestamptz, boolean) OWNER TO esir_system;
REVOKE CREATE ON SCHEMA public FROM esir_system;
REVOKE ALL ON FUNCTION esir_outbox_orgs(timestamptz, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION esir_outbox_orgs(timestamptz, boolean) TO esir_app;
