-- 0003: žurnal je append-only (ADR 0001 (h)). Ispravka izdatog računa ide samo refundacijom.
-- Dva sloja: esir_app nema DELETE/TRUNCATE privilegiju, a okidači važe za svaku ulogu (i za vlasnika).
-- Šifre grešaka: ES001 izdat račun je nepromenljiv, ES002 identitet je nepromenljiv, ES003 brisanje nije dozvoljeno.

CREATE FUNCTION receipts_guard_update() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.issued_at IS NOT NULL OR OLD.pfr_number IS NOT NULL THEN
    RAISE EXCEPTION 'receipts: izdat račun % je nepromenljiv (ispravka ide refundacijom)', OLD.id
      USING ERRCODE = 'ES001';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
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

CREATE FUNCTION esir_forbid_delete() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%: brisanje nije dozvoljeno (append-only)', TG_TABLE_NAME
    USING ERRCODE = 'ES003';
END
$$;

CREATE FUNCTION esir_forbid_update() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%: izmena nije dozvoljena (append-only)', TG_TABLE_NAME
    USING ERRCODE = 'ES001';
END
$$;

CREATE TRIGGER receipts_guard_update BEFORE UPDATE ON receipts
  FOR EACH ROW EXECUTE FUNCTION receipts_guard_update();
CREATE TRIGGER receipts_no_delete BEFORE DELETE ON receipts
  FOR EACH ROW EXECUTE FUNCTION esir_forbid_delete();
CREATE TRIGGER receipts_no_truncate BEFORE TRUNCATE ON receipts
  FOR EACH STATEMENT EXECUTE FUNCTION esir_forbid_delete();

CREATE TRIGGER receipt_events_no_update BEFORE UPDATE ON receipt_events
  FOR EACH ROW EXECUTE FUNCTION esir_forbid_update();
CREATE TRIGGER receipt_events_no_delete BEFORE DELETE ON receipt_events
  FOR EACH ROW EXECUTE FUNCTION esir_forbid_delete();
CREATE TRIGGER receipt_events_no_truncate BEFORE TRUNCATE ON receipt_events
  FOR EACH STATEMENT EXECUTE FUNCTION esir_forbid_delete();
