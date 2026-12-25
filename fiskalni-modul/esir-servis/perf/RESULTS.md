# ESIR service: load and performance results (2026-12-25)

## Summary

| Question | Result |
|---|---|
| Are receipts duplicated or lost under load and PFR faults? | No. 0 duplicates and 0 lost in every run (burst 2 x 6,000, sustained 12,000, failure mix 3 x 600) |
| Write throughput, one API process | 47-59 receipts/s (CPU-bound on one core). 87/s with the CA passed through `NODE_EXTRA_CA_CERTS` |
| Latency at 20 receipts/s for 10 min, PFR 2.5 s | p50 2.60 s, p95 3.31 s, p99 4.44 s; 12,000 of 12,000 returned 201 |
| Does a large history slow the sale or the read by id? | No. With 1M receipts (400k in one org): POST overhead p50 48 ms, GET p50 7 ms |
| What does not scale | Worker (serial), history list (out of memory at 400k), per-org worker cost, per-tenant fairness |
| Real PURS sandbox (30 Training receipts, concurrency 3) | p50 1.15 s, p95 1.65 s; 30 x 201; no throttling and no errors |

## Setup

- One VM runs the load generator, API, worker, fake PFR and PostgreSQL: 4 vCPU Intel Xeon 2.10 GHz (KVM), 15 GiB RAM, no swap.
- Node 22.23.5, PostgreSQL 16.15, `shared_buffers=2GB`, `fsync=on`, `synchronous_commit=on` (separate cluster, `perf/pg-perf.sh`).
- Real `ApiModule` / `WorkerModule`, real mTLS `NodeHttpsPort`, real `FileSecretStore`, role `esir_app` with RLS. Only the PFR URL is rewritten to the local fake.
- Fake PFR: 2.5 s +/- 0.4 s per POST, 0.3 s per GET. Every POST creates a new invoice, unknown GET returns `200 null`.
- No real customer data. Production PFR was not called.

The code was changed and committed while the tests ran. Commit used by each result:

| Result | Commit |
|---|---|
| Burst (first), 1M seed, TLS A/B | `6adb6ea` |
| Large-data timings, EXPLAIN | `6adb6ea` to `2571056` (changed during the run; an earlier run on `6adb6ea` gave similar numbers) |
| Sandbox probe, fairness, failure mix (first two) | `2571056` |
| Sustained | `710c0ad` |
| Burst and failure mix (repeat) | `8d24195` (HEAD) |

File and line references below are for `8d24195`.

## a. Burst: 1,000 normal sales (5 items)

End-to-end time is the time of the synchronous POST that returns FISCALIZED. Values are `6adb6ea` / `8d24195`.

| PFR | Concurrency | Receipts/s | p50 ms | p95 ms | p99 ms |
|---|---|---|---|---|---|
| 2.5 s | 10 | 3.9 / 3.9 | 2540 / 2571 | 2907 / 2923 | 2944 / 2949 |
| 2.5 s | 50 | 18.6 / 18.8 | 2607 / 2579 | 2986 / 2965 | 3588 / 3508 |
| 2.5 s | 200 | 49.9 / 47.0 | 3487 / 3683 | 5346 / 5717 | 5902 / 6274 |
| 0 | 10 | 52.8 / 57.2 | 163 / 174 | 196 / 202 | 220 / 215 |
| 0 | 50 | 58.9 / 48.6 | 837 / 865 | 960 / 1133 | 989 / 3853 |
| 0 | 200 | 56.7 / 51.4 | 3333 / 3546 | 4484 / 5668 | 5099 / 5723 |

- All 201. One receipt per sale, one invoice per RequestId, distinct PFR numbers.
- Per receipt: API CPU 17-29 ms, PostgreSQL CPU 12-17 ms, DB execution 4-6 ms, 72 SQL statements (`6adb6ea`) and 76-81 (`8d24195`).
- API RSS reaches 1.6-1.8 GB and the event loop stalls for up to 2.9 s (bottleneck 2).

## b. Sustained: 20 receipts/s for 10 minutes, 10 orgs (one with 50 %)

- 12,000 sent, 12,000 x 201, 12,000 FISCALIZED, 0 duplicate invoices. Peak 102 PFR calls in flight.
- p50 2.60 s, p95 3.31 s, p99 4.44 s. Worst minute p95 4.39 s (other work on the VM is a possible cause).
- CPU: API 0.51 core, PostgreSQL 0.34 core, worker 0.02 core.
- Outbox backlog grew to 400 events (oldest 39 s), almost all in the 10/s org: the old worker sent at most 50 events per org per 5 s tick.
- That limit is replaced in `8d24195` by a dispatcher. Another agent's run of `perf/outbox-drain.ts` (`out/outbox.json`) shows 309 events/s against 7.8 before in the matching scenario. I did not rerun this.

## c. 1,000,000 receipts, 100 orgs (largest 400,000)

Seed took 756 s. Database 7.3 GB (about 7.3 KB per receipt): receipts 3.9 GB, idempotency_keys 1.1 GB (3 rows per receipt), receipt_events 1.0 GB, outbox 1.0 GB.

### API (PFR without delay)

| Operation | Concurrency | p50 ms | p95 ms | Notes |
|---|---|---|---|---|
| GET /v1/receipts/:id, 400k org | 1 | 6.7-7.5 | 11-13 | 17 statements |
| GET /v1/receipts/:id, 400k org | 50 | 70-112 | 92-163 | 430-700 req/s (two runs) |
| GET /v1/receipts/:id, small org | 1 / 50 | 5 / 55-60 | 7-8 / 70-79 | 820-910 req/s at 50 |
| POST sale, 400k org / small org | 1 | 48 / 43 | 55 / 55 | 71 statements |
| Idempotent replay | 10 | 16-24 | 23-39 | 18 statements |
| Advance open / close, 400k org | 1 | 58 / 105-114 | 70-87 / 128-156 | 30 chains |

There is **no list or search route** in the API.

### Worker jobs, 400k org

| Job | Time | Notes |
|---|---|---|
| `esir_orgs_with_work` | 16-95 ms | |
| Recovery (`oporavi`), idle retry pass | 4-14 ms | partial indexes are used |
| Late check, 50 due / 222 due (GET 0.3 s) | 32 s / 80 s | one at a time, 0.36-0.63 s each |
| `proveriBrojac` (totalCounter gap) | 252-258 ms | reads 8 days into memory |
| Alarm for receipts without sales point | 84-116 ms | every tick, grows with history |
| Outbox, one batch of 50 (old code) | 19 ms | |
| Full tick, 100 orgs, one due event each | 1.8-2.2 s | 8,901 statements, 1.3 s PostgreSQL CPU |

### Core history list (`lista` / `pretrazi`), measured in a separate process

| Receipts in org | 1.2k | 11.6k | 116k | 400k |
|---|---|---|---|---|
| Time | 0.09-0.10 s | 0.72-0.78 s | 6.2-7.2 s | **out of memory** |
| Peak RSS | 100-110 MB | 246 MB | 1.6 GB | heap limit reached |

`lista` calls this path twice.

### EXPLAIN (ANALYZE, BUFFERS) as `esir_app` with RLS, 400k org (full plans: `perf/out/explain.txt`, local)

| Query | ms | Shared buffers | Plan |
|---|---|---|---|
| by public id / id / idem key / PFR number / order / original | 0.01-0.05 | 2-7 | index |
| API replay lookup | 0.02 | 5 | unique index |
| recovery, retry, unfinished, late-check candidates | 0.04-0.7 | 1-162 | partial indexes |
| outbox claim (old worker) | 0.03 | 5 | `outbox_pending_idx` |
| `esir_orgs_with_work` | 2.7 | 579 | |
| `brojaciOd`, 8 days | 234 | 153,000 | `receipts_issued_idx`, then heap |
| receipts without sales point | 57 | 26,441 | parallel scan of pkey, 133k rows removed per worker |
| `poRequestId` (not called anywhere) | 96 | 26,426 | GIN not used under RLS |

## d. Failure mix: 5 % timeouts and 2 % 503, 600 sales, concurrency 30, 2 workers

Accelerated: PFR timeout 8 s (production default 90 s), quiet period 20 s (production minimum 120 s).

| Run | Unknown outcomes (202) | Time to resolve p50 / p95 / max | All resolved after | Invoices | Duplicates / lost |
|---|---|---|---|---|---|
| `2571056` | 35 | 48 / 69 / 70 s | 121 s | 600 | 0 / 0 |
| `8d24195` | 35 | 37 / 66 / 122 s | 181 s | 600 | 0 / 0 |

- A first run on `2571056` also ended 600 of 600 with 0 duplicates (49 unknown).
- A retry with the same Idempotency-Key returned the same receipt every time.
- With production settings, expect resolution to take minutes, not seconds (extrapolation from the 120 s quiet period).

## e. Multi-tenant fairness (`2571056`)

API: org B sends 2 receipts/s while org A bursts.

| Org A load | B p50 alone | B p50 during burst | B p95 during burst | 409 A / B |
|---|---|---|---|---|
| 400 concurrent, PFR 2.5 s | 2.55 s | 8.01 s | 9.50 s | 0 / 0 |
| 400 concurrent, PFR 0 | 51 ms | 7.19 s | 9.08 s | 0 / 0 |
| 1,000 concurrent, PFR 2.5 s | 2.60 s | 13.9 s | 16.2 s | 1,182 of 4,000 / 12 of 120 |

Worker: org A has 100 unresolved receipts (after 503). Draining them took 396 s, one tick lasted 272 s, and org B's event delivery delay was p50 116 s, p95 293 s (normal: up to 5 s). The delivery part is probably removed by the new dispatcher (not rerun). The serial recovery is unchanged.

## f. Real sandbox probe (`2571056`)

30 `training` receipts through the real `src/main-api.ts`, concurrency 3, no warm-up, no extra retries.

| | p50 | p95 | max |
|---|---|---|---|
| End to end | 1,154 ms | 1,649 ms | 1,688 ms |
| PFR call (journal `slanje` to `izdat`) | 1,118 ms | 1,569 ms | 1,651 ms |

30 x 201, all FISCALIZED, 2.4 receipts/s. No throttling, error or warning was seen. The sample is too small to say what the sandbox limit is. The path goes through this container's proxy.

## Bottlenecks, ranked, with recommended fixes (as found before the changes; status in "After")

### 1. The worker does everything one item at a time

`esir-servis/src/worker/worker.service.ts:79-101` (orgs in sequence), `jezgro/src/servis/fiscal-service.ts:1578` (retries), `:1735` (late checks).

- About 4 s per unresolved receipt at 2.5 s PFR. 100 take 6.6 min; 1,000 would take about an hour (extrapolation). One tenant's outage delays everyone's recovery.
- Fix: process orgs with bounded concurrency (for example 8-16) and give each org a budget per tick (N receipts, or T seconds).
- Fix: run recovery/retry and late checks as separate loops.
- Fix: within an org, allow bounded concurrency across **different** sales only. The per-sale lock has to stay. This touches fiscal logic and needs review.

### 2. A TLS context with all root certificates is built on every PFR call

`esir-servis/src/ports/node-https-port.ts:61` (`rootCertificates` + extra CA), `:83-87` (`createSecureContext`), `:95` (`keepAlive: false`).

- Applies when `ESIR_EXTRA_CA_FILES` is set. 7.3 ms against 1.1 ms per context. It was 36-39 % of API CPU.
- A/B, 2,000 receipts at concurrency 50:

| | Receipts/s | API CPU/receipt | p95 | RSS | Max loop stall |
|---|---|---|---|---|---|
| `ca` option per call (today) | 54 | 18.8 ms | 1,175 ms | 1,166 MB | 1.7 s |
| `NODE_EXTRA_CA_CERTS` | 87 | 11.5 ms | 647 ms | 304 MB | 0.1 s |

- Fix now, configuration only: pass the extra CA with `NODE_EXTRA_CA_CERTS`.
- Fix in code: cache the `SecureContext`, keyed by a hash of pfx and passphrase, so certificate rotation still works.
- Keep-alive would also save one mTLS handshake per call (effect over a real network not measured). Change it only with care: a reused socket that fails must not be classified as "not sent".

### 3. No admission control or per-tenant limit in the API

- One org's burst delays all others (section e). Under overload, clients get `409 request_in_progress`, which says the wrong thing. It comes from the 10 s wait for the lock pool (`esir-servis/src/db/db.ts:62`, `:110-111`).
- Fix: cap requests in flight per org and return `429` with `Retry-After` before any DB work.
- Fix: return `503` with `Retry-After` when the pool wait times out, and keep 409 for a real same-sale conflict.
- Fix: run one API process per core. The advisory lock is in the database, so this is expected to be safe (not tested here).

### 4. History reads load everything into memory

`esir-servis/src/ports/pg-skladiste.ts:276-290` (`sviZapisi`, `pretrazi`), `:244` (`brojaciOd`).

- No route exposes the list today. Do not add one before this is fixed: at 400k it kills the process.
- Fix: filter in SQL, use keyset pagination on `(created_at, id)`, compute totals with `SUM` in SQL.
- Fix for `brojaciOd`: store `total_counter` and signer as columns with a covering index, or check only past the last verified counter.

### 5. Idle worker cost grows with the number of orgs and the size of history

`esir-servis/migrations/0010_late_check_pending.sql:77-78` (outbox branch), `worker.service.ts:99-100`, `:162-170`.

- About 89 statements and 20 ms per org per tick, even with nothing to fiscalize. At 500 orgs the tick is about 10 s, longer than the 5 s interval (extrapolation).
- On `8d24195`, an org **without a webhook endpoint** keeps its events pending forever: 0 of 1,000 delivered, by design of the webhook sink. `esir_orgs_with_work` still returns that org on every tick, so sooner or later every such org is visited forever and the outbox only grows.
- Fix: drop the outbox branch from `esir_orgs_with_work` (the dispatcher has `esir_outbox_orgs`), and remove `isporuci` from the tick, or return only orgs with an active endpoint.
- Fix: skip environments with no sales points.
- Fix: run the "no sales point" alarm hourly, or add a partial index that includes `ZA_PREGLED`.

## Smaller findings

- `receipts_attempt_request_ids_idx` (`migrations/0006_otkazan_and_attempts.sql:14`): 88 MB, 0 scans. Its only query, `pg-skladiste.ts:207`, is not called, and under RLS it cannot use the GIN index.
- No retention for delivered outbox rows (1 GB per 1M receipts) or old idempotency keys (1.1 GB).
- 70-80 statements per receipt, and each repository call is its own transaction (`BEGIN`, `SET LOCAL`, query, `COMMIT`). Grouping reads would cut round trips, which matters more when PostgreSQL is on another host.

## After: fixes written, load tests NOT re-run

Work stopped early on the owner's instruction. All numbers above this section are **before** the changes.
No burst, failure-mix, fairness, large-data or sustained run was made on the new code, so there is no before/after
latency, throughput, memory or statement count, and none of the targets is confirmed.

### What was measured

| Check | Result |
|---|---|
| `jezgro` tests | 268 of 268 pass (18 files) |
| `esir-servis` tests | 230 of 230 pass (17 files), 20 of them new |
| Typecheck, build (both), lint (`src test scripts perf`) | pass |
| Extending the 1M seed to 4M (`SEED_EXTEND=4000000`) | done, 912 s; 100 orgs, largest 1,600,000 |
| Database size at 4M | 29 GB: receipts 15 GB, receipt_events 4.6 GB, idempotency_keys 4.6 GB, outbox 4.0 GB, receipt_finalization 0.9 GB |
| Perf cluster data directory | 38 GB; 21 GB free on the disk |
| Seed insert rate before / after replacing `receipt_finalization_pending_idx` | about 800/s / about 7,000/s (bulk SQL load, not the API) |

The last row is a defect found during the 4M load: `receipt_events_finish` picked the index on `(organization_id)`
only, so every issued receipt walked all pending and dead entries of its org. Migration 0019 keys it on
`(organization_id, receipt_id)`.

### Done (code, covered only by the tests above)

| Bottleneck | Change |
|---|---|
| 1. Serial worker | Different sales run in parallel, one sale stays in order (`uporedo` in the core, `src/worker/uporedo.ts`). Round-robin over orgs; caps: 32 total, 8 per org, 8 per PFR host, 16 orgs on the database. A tick no longer waits for slow orgs |
| 2. TLS context per call | One `SecureContext` and keep-alive agent per certificate hash; only a GET is retried on a reused socket, never a POST. Certificate URL cached by hash |
| 3. No per-org limit | 64 requests in flight per org, then 429 with `Retry-After`; pool acquisition timeout is 503 `service_busy`, not 409 |
| 4. History in memory | Filter and totals run in SQL; keyset cursor (`posle` / `sledeca`); index `receipts_history_idx` |
| 5. Worker tick cost | Migration 0020: no outbox branch, `EXISTS` per org; one query per org skips idle environments; `receipts_open_idx` includes `ZA_PREGLED` |
| Round trips | `BEGIN; SET LOCAL` in one trip, receipt and events in one statement, lock checked by the `COMMIT` result, tax rates and public ids cached, hot statements prepared, two redundant reads removed |

Points for review:

- Text search needs the ICU collation `und-x-icu` in the database.
- In production all orgs share one V-PFR host, so `ESIR_WORKER_PER_PFR_HOST=8` acts as a global cap on worker PFR calls.
- Migration 0019 drops `receipts_work_idx` and `receipt_finalization_pending_idx` (`CONCURRENTLY`).

### Not done

- The whole 4M scenario: POST/GET p50/p95/p99, idempotent replay, history list, worker ticks, outbox drain,
  advance close, index sizes, VACUUM/autovacuum, 10-minute 20/s run, capacity projection, partition/archive advice.
  Only the data is loaded. `esir_big` has just the finalization index from 0019; the migrator still has to apply
  the rest of 0019 and 0020. `big.json` now lists the 4M counts (1M copy: `/var/tmp/esir-perf/big-1m.json`).
- Re-runs of burst c10/c50/c200, failure mix (0 lost / 0 duplicates), fairness and the 1M timings.
- Before re-running burst and fairness: make the perf clients honour `Retry-After`, or raise `ESIR_ORG_MAX_INFLIGHT`;
  otherwise the new 429 distorts single-org bursts.
- API memory (1.6 GB) and event-loop stall: the TLS cache addresses the cause the A/B test showed; not verified.
- No dedicated tests for keep-alive reuse and the GET retry, the 429 and 503 HTTP responses, or the scheduler caps
  and shutdown.
- Sandbox smoke (`npm run sandbox:smoke`).
- Unused GIN index and retention of outbox and idempotency rows.

## Limits of these numbers

- Everything shares 4 vCPUs, so throughput on separate hosts should differ.
- Other agents were editing and testing on the same VM during parts of the run.
- Each configuration was run once or twice. Treat differences under about 20 % as noise.
- Sustained load was tested at 20/s only, on one API process.
- The 1M data set is synthetic and freshly vacuumed. Long-term bloat was not tested.
- `seed.ts` and `big.ts` were run on the schema up to migration 0013, not on HEAD (0018).

## How to rerun

From `esir-servis/`:

```
perf/pg-perf.sh start
npx tsx perf/burst.ts          # out/burst.json
npx tsx perf/sustained.ts      # RATE, DURATION_S
npx tsx perf/seed.ts           # SEED_TOTAL; then perf/big.ts
npx tsx perf/failure.ts
npx tsx perf/fairness.ts
npx tsx perf/ab-ca.ts
npx tsx perf/micro.ts
perf/pg-perf.sh stop
```

`perf/sandbox-probe.ts` calls PURS's shared sandbox. It needs `ESIR_SANDBOX_ENV`, `NODE_USE_ENV_PROXY=1`, `ESIR_EXTRA_CA_FILES`, `ESIR_IB`, `ESIR_VERZIJA`. Do not raise its 30 receipts or concurrency 3.

Raw output is in `perf/out/` (git-ignored).
