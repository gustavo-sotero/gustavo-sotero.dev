# Outbox, Queues, and Worker

## Queue Catalog

Queue names are the single source of truth in `packages/shared/src/constants/queues.ts` (`QUEUE_NAMES`). Both the API (`apps/api/src/lib/queues.ts`) and the worker (`apps/worker/src/queues.ts`) import from this constant — there is no separate name list in either app.

| Queue                      | Producer                          | Consumer                             |
| -------------------------- | --------------------------------- | ------------------------------------ |
| `telegram-notifications`   | API `enqueueTelegramNotification` | Worker `telegram.ts`                 |
| `analytics-events`         | API `enqueueAnalyticsEvent`       | Worker analytics job                 |
| `image-optimize`           | Outbox relay                      | Worker `image-optimize.ts`           |
| `post-publish`             | Outbox relay                      | Worker `post-publish.ts`             |
| `ai-post-draft-generation` | Outbox relay                      | Worker `ai-post-draft-generation.ts` |
| `ai-post-topic-generation` | Outbox relay                      | Worker `ai-post-topic-generation.ts` |

DLQ queues (`telegram-notifications-dlq`, `image-optimize-dlq`) hold jobs that exhausted all retry attempts.

Redis memory capacity, queue growth signals, and the per-container memory limits are documented in [`memory-operations.md`](./memory-operations.md).

## Transactional Outbox

Image optimization, scheduled post publishing, and AI generation runs use a transactional outbox to guarantee at-least-once delivery. The flow:

1. The API writes the business record and an `outbox` row in the same DB transaction.
2. The outbox relay (`apps/worker/src/lib/outbox-relay.ts`) polls `outbox` for pending rows every `OUTBOX_POLL_INTERVAL_MS` (default 5 000 ms, configurable via env) and publishes up to `OUTBOX_BATCH_SIZE` (default 20, configurable via env) BullMQ jobs per cycle.
3. Each published job has a deterministic `jobId` (from `packages/shared/src/lib/jobIds.ts`) — BullMQ deduplicates replays automatically.
4. On success the relay marks the row as `processed`. On failure it increments `attempts` and logs the failure class.

**Failure classes:**

- `UNSUPPORTED_EVENT_TYPE` — unknown `eventType`; logged as error, retried until `OUTBOX_MAX_ATTEMPTS` (5).
- `INVALID_PAYLOAD` — schema validation failed; logged as error, retried.
- `QUEUE_PUBLISH_FAILURE` — `queue.add()` threw; the job was never enqueued.
- `OUTBOX_STATUS_UPDATE_FAILURE` — `queue.add()` succeeded but the DB update failed; the job is live in BullMQ and will run.

**Upload reconciliation:** if the final relay attempt fails for an `IMAGE_OPTIMIZE` event and the queue publish never succeeded, the relay marks the `uploads` row as `failed` so the admin UI shows a terminal error instead of an indefinite processing state.

## Relay Observability

After each poll cycle the relay emits a structured log entry (`Outbox relay: cycle complete`) with:

- `backlogSize` — pending rows eligible for processing.
- `oldestPendingAgeMs` — age of the oldest pending row.
- `cycleDurationMs` — wall-clock duration of the cycle.
- `processedCount` / `failedCount` — per-cycle outcomes.

These signals are sufficient to detect backlog growth, processing lag, and saturation before tuning `OUTBOX_POLL_INTERVAL_MS` or batch size.

## Retention Job Failure Semantics

The retention worker intentionally keeps its cleanup steps independent, but it no longer reports partial failure as success.

- Contacts cleanup, comment anonymization, and analytics cleanup all run in the same job invocation.
- Each step records counts, not materialized row IDs, and processes cleanup in bounded batches to keep memory use and lock duration bounded.
- Any failed step is accumulated into a summarized `RetentionCleanupError` after all steps finish.
- BullMQ therefore marks the job as failed, which preserves retries, alerts, and dashboards for policy-relevant cleanup failures.

## Retry and Terminal Policy

- **Transient provider failures** (AI jobs): `shouldRetryProviderFailure` allows BullMQ retry while `job.attemptsMade < job.opts.attempts`. Both draft and topic jobs use this shared helper from `apps/worker/src/lib/ai-job-utils.ts`.
- **Terminal failures** (non-retryable errors): both draft and topic jobs persist a terminal DB state (`failed` or `timed_out`) then throw `UnrecoverableError` to prevent further BullMQ retries.

## Telegram Delivery Timeout

Telegram notifications are wrapped in a bounded HTTP timeout.

- `TELEGRAM_TIMEOUT_MS` controls the worker-side timeout (default `10000`).
- Timeout failures propagate to BullMQ so retries and DLQ policy continue to work.
- A slow Telegram API response no longer occupies worker concurrency indefinitely.

## Worker Healthchecks

Production Compose uses a lightweight worker healthcheck instead of a deep queue operation.

- The worker container is considered healthy when the main worker process is present.
- API readiness (`GET /ready`) remains the deeper dependency check for PostgreSQL, Redis, and schema parity.
- This split keeps recurring health probes cheap while still surfacing real dependency failures through startup and API readiness.

## Image Optimization Engine

The `image-optimize` worker job uses two processing paths depending on MIME type:

| MIME Type                               | Engine                             | Output                                               |
| --------------------------------------- | ---------------------------------- | ---------------------------------------------------- |
| `image/jpeg`, `image/png`, `image/webp` | **`Bun.Image`** (native, no addon) | WebP variants at 400 px and 800 px                   |
| `image/gif` (animated, pages > 1)       | **`sharp`**                        | GIF variants at 400 px and 800 px — format preserved |
| `image/gif` (static)                    | **`sharp`**                        | WebP variants at 400 px and 800 px                   |

**Why `sharp` is retained for GIF:** `Bun.Image` does not support GIF encode on Linux (only GIF decode). All GIF paths therefore go through `sharp`. This is a platform limitation, not a preference. The worker Dockerfile keeps `libvips` and native build tools to support the GIF path.

The worker JPEG/PNG/WebP path and the seed cover pipeline both reuse the shared helper `buildPortableWebpVariants` from `packages/shared/src/lib/image-variants.ts`, which wraps `Bun.Image` with the same `fit: inside` and `withoutEnlargement` contract. `sharp` is no longer a `devDependency` of `apps/api`.

| Artifact        | Location                         |
| --------------- | -------------------------------- |
| DB schema       | `packages/shared/src/db/schema/` |
| Drizzle config  | `apps/api/drizzle.config.ts`     |
| Migration files | `drizzle/` (repository root)     |

Migrations are generated from schema changes via `bun run db:generate` (root). They are applied via `bun run db:migrate`. The CI `api-schema-smoke` job runs migrations against a fresh PostgreSQL instance and executes `audit-schema-parity.ts` to confirm schema/DB parity after every merge.
