-- no-transaction
-- 0015: indeks za uslov „operater potvrdio ne postoji“ iz esir_late_check_due, bez zaključavanja upisa u dnevnik.
-- DROP uklanja nevažeći indeks koji ostaje posle prekinute izgradnje.
DROP INDEX CONCURRENTLY IF EXISTS receipt_events_late_daily_idx;
CREATE INDEX CONCURRENTLY receipt_events_late_daily_idx ON receipt_events (organization_id, receipt_id)
  WHERE event = 'operater_potvrdio_ne_postoji';
