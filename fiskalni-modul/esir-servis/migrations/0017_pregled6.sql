-- 0017 (Opus pregled 6).
-- Ručnog razrešavanja nepoznatog ishoda više nema, pa ni posebnog ritma za potvrdu „ne postoji kod PU“ (0014).
-- Posao naknadne provere zatvara jezgro stavkom `naknadna_zatvorena`: izdat račun posle faze od 24 h; otkazan ili
-- odbijen bez mogućeg potpisa posle tri jasna „ne postoji“ (nalaz 5); sa mogućim potpisom ostaje otvoren (dnevno).
CREATE OR REPLACE FUNCTION receipts_track_late_check() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  INSERT INTO late_check_pending (organization_id, receipt_id, resolved_at)
  VALUES (NEW.organization_id, NEW.id, NEW.updated_at)
  ON CONFLICT (organization_id, receipt_id) DO UPDATE SET resolved_at = EXCLUDED.resolved_at;
  RETURN NULL;
END
$$;

DROP TRIGGER receipt_events_close_late_check ON receipt_events;
CREATE TRIGGER receipt_events_close_late_check AFTER INSERT ON receipt_events
  FOR EACH ROW WHEN (NEW.event = 'naknadna_zatvorena') EXECUTE FUNCTION receipt_events_close_late_check();

-- Dospelo: faza od 15 min, faza od 24 h, a posle nje (dok posao nije zatvoren) jednom dnevno. Ređi ritam posle
-- neuspelih provera određuje jezgro.
CREATE OR REPLACE FUNCTION esir_late_check_due(p_org uuid, p_receipt text, p_resolved timestamptz, p_now timestamptz) RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT (p_resolved <= p_now - interval '15 minutes' AND NOT EXISTS (
            SELECT 1 FROM public.receipt_events e
             WHERE e.organization_id = p_org AND e.receipt_id = p_receipt AND e.event IN ('naknadna_15m', 'naknadna_24h')))
      OR (p_resolved <= p_now - interval '24 hours'
          AND NOT EXISTS (
            SELECT 1 FROM public.receipt_events e
             WHERE e.organization_id = p_org AND e.receipt_id = p_receipt AND e.event = 'naknadna_24h'
               AND e.at > p_now - interval '24 hours')
          AND NOT EXISTS (
            SELECT 1 FROM public.receipt_events e
             WHERE e.organization_id = p_org AND e.receipt_id = p_receipt AND e.event = 'naknadna_dnevna'
               AND e.at > p_now - interval '24 hours'))
$$;
