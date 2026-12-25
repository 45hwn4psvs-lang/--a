-- no-transaction
-- 0019: indeksi za rad nad milionima računa.
-- Dopuna izdatog računa (`receipt_events_finish`) menja red po (organizacija, račun). Parcijalni indeks samo po
-- organizaciji ju je terao da za svaki račun prođe sve otvorene (i mrtve, do VACUUM-a) redove te organizacije.
CREATE INDEX CONCURRENTLY IF NOT EXISTS receipt_finalization_open_idx ON receipt_finalization (organization_id, receipt_id) WHERE finished_at IS NULL;
DROP INDEX CONCURRENTLY IF EXISTS receipt_finalization_pending_idx;
-- Otvoreni zapisi, i ZA_PREGLED (upozorenja i alarmi worker-a su za njega prolazili celu istoriju organizacije).
CREATE INDEX CONCURRENTLY IF NOT EXISTS receipts_open_idx ON receipts (organization_id, state, next_attempt_at)
  WHERE state IN ('RECEIVED', 'SUBMITTING', 'NOT_FISCALIZED', 'OUTCOME_UNKNOWN', 'RECONCILING', 'ZA_PREGLED');
DROP INDEX CONCURRENTLY IF EXISTS receipts_work_idx;
-- Lista računa: najnoviji prvi, sa straničenjem po ključu (vreme, id).
CREATE INDEX CONCURRENTLY IF NOT EXISTS receipts_history_idx ON receipts (organization_id, (coalesce(issued_at, created_at)) DESC, (id COLLATE "C") DESC);
