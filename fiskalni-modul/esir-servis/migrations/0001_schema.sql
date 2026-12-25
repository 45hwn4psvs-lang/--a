-- 0001: šema ESIR servisa (ADR 0001 (e): organizacija -> obveznik (PIB) -> poslovni prostor -> prodajno mesto).
-- Svaka tabela ima organization_id. Bezbednost (RLS, uloge) je u 0002, append-only okidači u 0003.
-- Migracije pokreće vlasnik šeme (esir_owner), ne aplikacija.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'esir_app') THEN
    RAISE EXCEPTION 'uloga esir_app ne postoji: prvo pokrenuti db/bootstrap-roles.sql kao administrator baze';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'esir_system') THEN
    RAISE EXCEPTION 'uloga esir_system ne postoji: prvo pokrenuti db/bootstrap-roles.sql kao administrator baze';
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)) THEN
    RAISE WARNING 'migracije se pokreću kao % koji zaobilazi RLS: u produkciji koristiti esir_owner', current_user;
  END IF;
END
$$;

-- Tenant iz sesije: SET LOCAL app.organization_id = '<uuid>' na početku svake transakcije.
-- Prazno ili nepostavljeno znači "nijedan tenant" (red nije vidljiv); neispravan uuid je greška (zatvoreno po defaultu).
CREATE FUNCTION app_current_org() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT NULLIF(current_setting('app.organization_id', true), '')::uuid $$;

CREATE TABLE organizations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- isti stub kao svuda: politika uvek poredi organization_id
  organization_id uuid GENERATED ALWAYS AS (id) STORED NOT NULL,
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE taxpayers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id),
  pib             text NOT NULL CHECK (pib ~ '^[0-9]{9}$'),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 300),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, pib)
);

CREATE TABLE premises (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id),
  taxpayer_id     uuid NOT NULL,
  code            text NOT NULL CHECK (length(code) BETWEEN 1 AND 50),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  address         text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, taxpayer_id, code),
  FOREIGN KEY (organization_id, taxpayer_id) REFERENCES taxpayers (organization_id, id)
);

-- Prodajno mesto = fiskalno mesto jezgra: jedan PFR, jedan sertifikat (secret_ref), jedno okruženje.
CREATE TABLE sales_points (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id         uuid NOT NULL REFERENCES organizations (id),
  premises_id             uuid NOT NULL,
  code                    text NOT NULL CHECK (length(code) BETWEEN 1 AND 50),
  name                    text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  environment             text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  pfr_kind                text NOT NULL DEFAULT 'v-pfr' CHECK (pfr_kind IN ('v-pfr', 'l-pfr')),
  pfr_url                 text NOT NULL CHECK (pfr_url ~ '^https://'),
  -- Referenca na tajnu (SecretStore), nikad sam sertifikat ni lozinka.
  secret_ref              text NOT NULL CHECK (length(secret_ref) BETWEEN 1 AND 200),
  jid                     text,
  certificate_valid_until timestamptz,
  -- PIM oznaka -> oznaka poreske stope sa PFR-a, npr. {"S20": "Ђ"}. Nikad zakucano u kodu (E-02).
  tax_map                 jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(tax_map) = 'object'),
  created_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, premises_id, code),
  FOREIGN KEY (organization_id, premises_id) REFERENCES premises (organization_id, id)
);

-- Ključ se čuva samo kao SHA-256 (ključ ima 192 bita entropije, pa je so nepotrebna). Prefiks test_ / live_.
CREATE TABLE api_keys (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  environment     text NOT NULL CHECK (environment IN ('test', 'live')),
  key_prefix      text NOT NULL,
  key_hash        text NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  revoked_at      timestamptz,
  last_used_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (left(key_prefix, length(environment) + 1) = environment || '_')
);

-- scope 'api': Idempotency-Key iz HTTP zaglavlja; scope 'core': ključ jezgra (Skladiste.rezervisiKljuc).
CREATE TABLE idempotency_keys (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations (id),
  scope           text NOT NULL CHECK (scope IN ('api', 'core')),
  idem_key        text NOT NULL CHECK (length(idem_key) BETWEEN 1 AND 600),
  body_hash       text NOT NULL,
  environment     text CHECK (environment IN ('test', 'live')),
  -- Trenutak odluke zadat pri prvom prijemu: ponovljen zahtev gradi isti dokument.
  request_time    timestamptz,
  receipt_id      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz,
  UNIQUE (organization_id, scope, idem_key)
);

-- Žurnal izdatih računa. Posle PFR broja red je nepromenljiv (0003). Ceo zapis jezgra je u payload.
CREATE TABLE receipts (
  id               text PRIMARY KEY CHECK (id ~ '^[0-9]{1,32}$'),
  organization_id  uuid NOT NULL REFERENCES organizations (id),
  idem_key         text NOT NULL,
  request_id       text NOT NULL,
  state            text NOT NULL CHECK (state IN
                     ('RECEIVED', 'SUBMITTING', 'FISCALIZED', 'REJECTED', 'NOT_FISCALIZED', 'OUTCOME_UNKNOWN', 'RECONCILING', 'ZA_PREGLED')),
  invoice_type     text NOT NULL CHECK (invoice_type IN ('Normal', 'Proforma', 'Copy', 'Training', 'Advance')),
  transaction_type text NOT NULL CHECK (transaction_type IN ('Sale', 'Refund')),
  -- zahtev.prodavnica: id prodajnog mesta (tako se računi vezuju za okruženje)
  store            text NOT NULL,
  channel          text NOT NULL,
  location         text,
  order_ref        text NOT NULL,
  cashier          text NOT NULL,
  provider         text NOT NULL,
  signing          text,
  fiscal_place_id  text,
  pfr_number       text,
  total_para       bigint,
  original_id      text,
  chain_id         text,
  attempts         integer NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz,
  issued_at        timestamptz,
  version          integer NOT NULL CHECK (version >= 1),
  payload          jsonb NOT NULL,
  created_at       timestamptz NOT NULL,
  updated_at       timestamptz NOT NULL,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, idem_key),
  CHECK ((pfr_number IS NULL) = (issued_at IS NULL))
);
CREATE UNIQUE INDEX receipts_pfr_number_uq ON receipts (organization_id, pfr_number) WHERE pfr_number IS NOT NULL;
CREATE INDEX receipts_work_idx ON receipts (organization_id, state, next_attempt_at)
  WHERE state IN ('NOT_FISCALIZED', 'OUTCOME_UNKNOWN', 'RECONCILING');
CREATE INDEX receipts_original_idx ON receipts (organization_id, original_id) WHERE original_id IS NOT NULL;
CREATE INDEX receipts_chain_idx ON receipts (organization_id, chain_id) WHERE chain_id IS NOT NULL;
CREATE INDEX receipts_order_idx ON receipts (organization_id, order_ref);

-- Dnevnik prelaza stanja (samo dodavanje).
CREATE TABLE receipt_events (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations (id),
  receipt_id      text NOT NULL,
  at              timestamptz NOT NULL,
  event           text NOT NULL,
  from_state      text,
  to_state        text,
  detail          text
);
CREATE INDEX receipt_events_receipt_idx ON receipt_events (organization_id, receipt_id, id);

-- Umesto SQS-a (ADR (i)): izlazni red događaja. Ključ događaja je jedinstven po organizaciji.
CREATE TABLE outbox (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations (id),
  event_key       text NOT NULL,
  kind            text NOT NULL,
  payload         jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  available_at    timestamptz NOT NULL DEFAULT now(),
  attempts        integer NOT NULL DEFAULT 0,
  processed_at    timestamptz,
  last_error      text,
  UNIQUE (organization_id, event_key)
);
CREATE INDEX outbox_pending_idx ON outbox (organization_id, available_at) WHERE processed_at IS NULL;

-- Avansni lanci porudžbina (Skladiste.sacuvajLanac).
CREATE TABLE advance_chains (
  organization_id uuid NOT NULL REFERENCES organizations (id),
  id              text NOT NULL,
  order_ref       text NOT NULL,
  payload         jsonb NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, order_ref)
);

-- Keš poreskih stopa po prodajnom mestu (Skladiste.stope).
CREATE TABLE tax_rate_snapshots (
  organization_id uuid NOT NULL REFERENCES organizations (id),
  fiscal_place_id text NOT NULL,
  payload         jsonb NOT NULL,
  fetched_at      timestamptz NOT NULL,
  PRIMARY KEY (organization_id, fiscal_place_id)
);
