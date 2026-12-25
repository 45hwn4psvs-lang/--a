-- no-transaction
-- 0018: indeks iz 0015 sada služi dnevnoj naknadnoj proveri (stavka „operater potvrdio ne postoji“ više ne postoji).
-- DROP uklanja i nevažeći indeks koji ostaje posle prekinute izgradnje.
DROP INDEX CONCURRENTLY IF EXISTS receipt_events_late_daily_idx;
CREATE INDEX CONCURRENTLY receipt_events_late_daily_idx ON receipt_events (organization_id, receipt_id)
  WHERE event = 'naknadna_dnevna';
