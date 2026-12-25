-- 0004 (Opus nalaz 9): id zapisa jezgra zavisi od klijentovog ključa, pa sme da bude jedinstven samo unutar
-- organizacije. Javni identifikator računa je UUID koji dodeljuje server.

ALTER TABLE receipts DROP CONSTRAINT receipts_pkey;
ALTER TABLE receipts DROP CONSTRAINT receipts_organization_id_id_key;
ALTER TABLE receipts ADD CONSTRAINT receipts_pkey PRIMARY KEY (organization_id, id);

-- Prepisivanje tabele zbog podrazumevane vrednosti ne okida UPDATE okidače, pa prolazi i za izdate račune.
ALTER TABLE receipts ADD COLUMN public_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE receipts ADD CONSTRAINT receipts_public_id_uq UNIQUE (public_id);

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
     OR NEW.request_id IS DISTINCT FROM OLD.request_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'receipts: identitet računa % se ne menja', OLD.id
      USING ERRCODE = 'ES002';
  END IF;
  RETURN NEW;
END
$$;
