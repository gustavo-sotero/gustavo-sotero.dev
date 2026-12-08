# Memory Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use the `implement-spec` skill — delegated mode
> (recommended, one fresh implementer subagent per task plus a task reviewer) or inline mode —
> to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** READY FOR IMPLEMENTATION

**Date:** 2026-12-08

**Scope:** Bound and observe process memory for the `api`, `worker` and `web` containers deployed to the Dokploy VPS, without changing product behavior.

**Goal:** Make every container's memory bounded and attributable, so a 4 GB idle footprint cannot recur silently and can be traced to one service.

**Architecture:** Three independent layers. (1) Telemetry — a shared, dependency-free helper logs `process.memoryUsage()` on an interval and `/health` exposes the current RSS. (2) Runtime — the Next.js standalone server moves from Bun to Node 22 (the supported pairing), keeping Bun for build/dev. (3) Guardrails — cgroup memory limits per service, bounded BullMQ failure retention, and rotating log sinks. An operations runbook documents the measurement and rollback procedure.

**Tech Stack:** Bun (build/dev), Node 22 (web runtime), Hono, BullMQ 6 + ioredis, LogTape 2.3 (`getRotatingFileSink`), Docker Compose v2, Next 16.3 standalone.

**Spec:** Investigation report "Idle 4 GB RAM on Dokploy VPS" (session 2026-12-08, report §5). In scope: paths 2 (limits), 3 (Node runtime), 4 (queue retention), 6 (log rotation), 7 (observability, via Task 1). Path 1 (baseline measurement) is delivered as Task 1 telemetry plus the Task 6 runbook. Path 5 (PDF/OG route caching) is explicitly out of scope — see §2.

## Decisions to veto

- **Web runtime → Node 22.** Chosen because Next 16 standalone is documented for Node. Flip: keep `oven/bun:slim` and `CMD ["bun","run","server.js"]`, applying only Task 3.
- **Limits 1536M web / 512M api / 768M worker, plus `--max-old-space-size=1024` on web.** Flip: change the three numbers in `docker-compose.yml` and the heap size in `docker/web.Dockerfile` after reading `free -m` (Task 6).
- **Failed-job retention 500 (telegram) / 200 (image).** Flip: change the three counts in `apps/api/src/lib/queues.ts`.
- **PDF/OG caching is a separate plan.** Flip: add it as Task 7 before Task 3 ships, if the deployment shows web OOM-restarting.
- **Rotate logs at 10 MiB × 5 instead of disabling file sinks.** Flip: drop the `file`/`jsonl` sinks in production and rely on Docker stdout.
- **Telemetry every 5 minutes, hardcoded.** Flip: raise it to an env var if 288 log lines/day is too noisy.

## Global Constraints

- Tests run with `bun run test` (never `bun test`); lint with `bun run lint`; types with `bun run type-check`.
- Shared code lives in `packages/shared` and is imported by explicit subpath (`@portfolio/shared/lib/*`).
- Commits follow Conventional Commits; Biome formatting is authoritative.
- Hono routes carry no `/api` prefix (the proxy strips it).
- `.env` exists only at the repository root; new env vars would also require `.env.example` and both env schemas. This plan adds none.
- Queue names are frozen (`packages/shared/src/constants/queues.ts`); this plan changes retention only.
- Docker images run as a non-root user and keep `restart: unless-stopped`.
- Do not modify `docker-compose.dev.yml`, `docker-compose.test.yml`, or the CI workflow.

## Review Focus

- A normal `/curriculo.pdf` render or a cold homepage must not exceed the web memory limit and enter a restart loop. **Pinned by:** Task 2 Step 3 (real PDF request) and Task 3 Step 3 (`docker stats` after the request).
- `NODE_OPTIONS=--max-old-space-size` must stay above the largest legitimate heap, or Node dies where Bun merely grew. **Pinned by:** Task 2 Step 3, which fails loudly if the PDF request OOMs, and Task 2 Step 4 (rollback).
- Bounded `removeOnFail` must not hide failures: the DLQ path must still receive them. **Pinned by:** Task 4 Step 4, which re-runs the worker suite that covers the DLQ add.
- Telemetry must not keep the process alive or block graceful shutdown (interval must be `unref`'d and cleared). **Pinned by:** `memory-telemetry.test.ts` ("stops logging after the returned function runs") and the API/worker shutdown calls in Task 1 Step 5.
- `/health` must stay cheap and must not expose secrets; only RSS/heap numbers are added. **Pinned by:** `health.test.ts` in Task 1 Step 7 (payload shape, no dependency mocks needed).
- Rotated logs must be written to a writable, non-root-owned path inside the container. **Pinned by:** Task 5 Step 5 (ownership check); both images already pre-create and chown the directory (`docker/api.Dockerfile:58`, `docker/worker.Dockerfile:67`).

---

## 1. Context

- The three services are built from `docker/api.Dockerfile`, `docker/worker.Dockerfile`, `docker/web.Dockerfile`, and composed by `docker-compose.yml:1-105` with no `deploy`, `mem_limit`, `cpus` or `ulimits` anywhere.
- The web runtime is Bun, not Node: `docker/web.Dockerfile:37` (`FROM oven/bun:slim AS runtime`) and `:62` (`CMD ["bun","run","server.js"]`). Next requires Node ≥ 20.9 (installed `next@16.3.4`, `engines.node`), while `apps/web/package.json:9` and `scripts/build-production.ts:44-47` deliberately use Bun for build/dev.
- BullMQ retains failed telegram and image jobs forever: `apps/api/src/lib/queues.ts:40` and `:58` set `removeOnFail: false`, and `:145` repeats it per job.
- LogTape writes unbounded files: `apps/api/src/config/logger.ts:67-83` creates `api.log` and `api.jsonl` with `getFileSink`; `apps/worker/src/config/logger.ts:24-32` creates `worker.log`.
- `/health` is a pure liveness endpoint with no dependency checks (`apps/api/src/routes/public/health.ts:16-22`), making it the cheapest place to expose process memory.
- The API boot sequence is `setupLogger()` → `runMigrations()` → `Bun.serve()` (`apps/api/src/index.ts:6-23`), with shutdown at `:32-55`. The worker boots workers and intervals, then shuts down at `apps/worker/src/index.ts:215-235`.

## 2. Goal and Non-Goals

**Goal:** bounded memory per container, a cheap continuous record of RSS, bounded Redis and disk growth, and a documented measurement/rollback procedure.

**Non-goals:**

- Caching or pre-rendering `/curriculo.pdf` and `/opengraph-image` (report path 5). Separate plan, because it changes cache invalidation semantics.
- Moving PDF generation to the worker or S3.
- Tuning Redis `maxmemory` itself (Dokploy-managed; the runbook documents it, the plan does not change infrastructure outside the repo).
- Fixing any specific leak the measurements have not yet identified.
- Changing Postgres pools or outbox polling intervals.

## 3. Decisions

| #   | Decision                                                                                    | Source                                                                                                          | Alternatives considered                                     | Rationale                                                                                              |
| --- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 1   | Reuse `/health` to expose `rss`/`heapUsed`/`heapTotal`                                      | `evidence apps/api/src/routes/public/health.ts:16-22`                                                           | New `/metrics` route; worker-only logging                   | No new route surface, no auth concern, already excluded from analytics and access logs                 |
| 2   | Telemetry helper lives in `packages/shared/src/lib/` and accepts a minimal logger interface | `evidence packages/shared/src/lib/*` convention                                                                 | Duplicate 25 lines in both apps; import LogTape into shared | Shared already hosts cross-app utilities and has a Vitest suite; the interface avoids a new dependency |
| 3   | Web runtime image becomes `node:22-slim`; builder stays `oven/bun:slim`                     | `default — vetoable` (evidence `docker/web.Dockerfile:2,37,62`; `next@16.3.4 engines.node >=20.9.0`)            | Keep Bun everywhere; switch build to Node too               | Next standalone is supported on Node; build/dev remain Bun per the existing deliberate choice          |
| 4   | Limits: api 512M, worker 768M, web 1536M                                                    | `default — vetoable`                                                                                            | No limits; lower values                                     | Worker holds libvips caches; web renders PDFs per request; 1536M leaves headroom for a react-pdf spike |
| 5   | `NODE_OPTIONS=--max-old-space-size=1024` on web only                                        | `default — vetoable` (evidence `docker/web.Dockerfile:40-42`)                                                   | No heap cap; cap at 512                                     | 1 GiB heap under a 1536M cgroup leaves room for native/off-heap memory                                 |
| 6   | Telegram failed jobs kept 500, image 200                                                    | `default — vetoable`                                                                                            | Keep unlimited; 50/50                                       | Enough for post-incident inspection without unbounded Redis growth                                     |
| 7   | `getRotatingFileSink` 10 MiB × 5, both apps                                                 | `default — vetoable` (evidence `apps/api/src/config/logger.ts:70-78`; `apps/worker/src/config/logger.ts:27-28`) | Disable file sinks; external logrotate                      | Keeps the `jq`/Loki workflow the jsonl sink exists for, with a hard disk bound (~60 MiB total)         |
| 8   | No new env vars                                                                             | `judgment`                                                                                                      | Env-configurable interval/counts                            | Keeps deploy surface unchanged; values are documented constants                                        |
| 9   | Telemetry logs at `info` every 5 min                                                        | `default — vetoable`                                                                                            | `debug` (invisible in production); 1 min                    | 288 lines/day is negligible and survives the production `info` floor                                   |
| 10  | PDF/OG caching deferred                                                                     | `default — vetoable`                                                                                            | Include now                                                 | It needs cache-tag invalidation design; mixing it in makes the memory plan unreviewable                |

## 4. Architecture

```mermaid
flowchart LR
  subgraph Web["web (node:22, 1536M)"]
    H1["/"] --> API1["API"]
  end
  subgraph API["api (bun, 512M)"]
    HEALTH["/health + memory"] --> TEL1["memory telemetry"]
    ROUTES["routes"] --> PG[(Postgres)]
    ROUTES --> R[(Redis)]
    ROUTES --> Q["BullMQ producers\nbounded retention"]
  end
  subgraph Worker["worker (bun, 768M)"]
    W["7 workers"] --> R
    TEL2["memory telemetry"] --> LOGS
    ROT["rotating log sinks"] --> LOGS[(stdout / container layer)]
  end
  TEL1 --> LOGS
```

New files: `packages/shared/src/lib/memory-telemetry.ts` (+ test), `docs/memory-operations.md`.
Modified: both logger configs, `apps/api/src/index.ts`, `apps/worker/src/index.ts`, `apps/api/src/routes/public/health.ts`, `apps/api/src/lib/queues.ts`, `apps/api/src/config/logger.test.ts`, `docker/web.Dockerfile`, `docker-compose.yml`.

## 5. Contracts

```ts
// packages/shared/src/lib/memory-telemetry.ts
export interface MemoryTelemetryLogger {
  info(message: string, properties?: Record<string, unknown>): void;
}
export interface MemorySnapshot {
  rss: number;
  heapTotal: number;
  heapUsed: number;
  external: number;
  arrayBuffers: number;
}
export const MEMORY_TELEMETRY_INTERVAL_MS = 300_000;
export function readMemorySnapshot(): MemorySnapshot;
export function startMemoryTelemetry(
  logger: MemoryTelemetryLogger,
  intervalMs?: number
): () => void;
```

`GET /health` response `data` gains one field; existing fields are unchanged:

```jsonc
{
  "status": "ok",
  "uptime": 1234.5,
  "timestamp": "2026-12-08T00:00:00.000Z",
  "memory": { "rss": 123456789, "heapUsed": 12345678, "heapTotal": 23456789 }
}
```

## 6. Data Flow

1. On boot, API and worker call `startMemoryTelemetry(logger)`. It logs one snapshot immediately, then one every 5 minutes; the interval is `unref`'d and the returned function clears it.
2. `/health` reads `process.memoryUsage()` per request — no I/O, no allocation beyond one object.
3. A failed telegram/image job is now removed once the queue exceeds its failure count; the worker's DLQ add (`apps/worker/src/lib/outbox-relay.ts:87`, `removeOnFail: { count: 100 }`) is unchanged.
4. Log records are written to rotating files; rotation renames `api.log` → `api.log.1` … `api.log.5`.

## 7. Integrations and Dependencies

- `@logtape/file@2.3.3` (installed) exports `getRotatingFileSink` with `RotatingFileSinkOptions.maxSize` and `.maxFiles` — `apps/api/node_modules/@logtape/file/dist/filesink.node.d.ts:57-58`.
- `node:22-slim` ships `curl` availability via apt in the runtime stage; the healthcheck command is unchanged.
- Compose v2 honors `deploy.resources.limits.memory` outside Swarm; Dokploy uses Compose v2. Verify with `docker inspect`.
- BullMQ 6 accepts `{ count: n }` for `removeOnFail`.

## 8. Business Rules

- `/health` never performs dependency checks; `/ready` remains the dependency gate.
- Telemetry must never throw: wrap the `memoryUsage()` read and the logger call in `try/catch` and swallow (a telemetry failure must not crash a worker).
- Rotation must preserve the jsonl formatter on `api.jsonl`; the two sinks rotate independently.
- Failed-job retention counts are per queue and never zero.

## 9. Error Handling

| Failure                              | Behavior                                                                                                          |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `process.memoryUsage()` throws       | Telemetry logs nothing and continues on the next tick                                                             |
| Rotating sink creation throws        | Existing `try/catch` in both loggers keeps console logging and warns once                                         |
| Log directory not writable           | Same as above; container still starts                                                                             |
| Redis `CONFIG GET maxmemory` blocked | Startup check catches and logs at `debug`; no crash                                                               |
| Container exceeds its memory limit   | cgroup OOM-kills the process; `restart: unless-stopped` restarts it; `RestartCount` and telemetry reveal the loop |
| `NODE_OPTIONS` too small             | Node exits with a heap OOM on the PDF route; rollback is removing the flag (Task 3 step 4)                        |

## 10. Security

- `/health` exposes only byte counts and uptime; no paths, env, versions or request data.
- Limits are defense in depth: a compromised or runaway process cannot starve Postgres/Redis/proxy on the host.
- Rotating sinks stay inside the image's `/app/apps/*/logs` path owned by the existing non-root user; no permissions widen.
- No new secrets, no new network surface, no auth changes.

## 11. Performance

- `/health` stays O(1) and dependency-free; the Docker healthcheck still runs every 30 s.
- Telemetry adds one log line per 5 minutes per process.
- Rotation adds a rename per 10 MiB — negligible.
- The Node runtime trades Bun's startup speed for predictable memory behavior; request throughput is unchanged for this workload.

## 12. Observability

- Every 5 minutes, API and worker log `memory:snapshot` with `rss`, `heapUsed`, `heapTotal`, `external`, `arrayBuffers`.
- `/health` exposes the same numbers for external probes.
- Task 6 runbook defines the alert thresholds: RSS > 70% of the limit for 15 min, `RestartCount` increase, Redis `used_memory` > 70% of `maxmemory`.
- Optional startup warning when Redis `maxmemory` is 0 (Task 4), logged once per worker boot.

## 13. Migrations

None. No schema change, no data migration. Recommended deployment order: ship Task 1 first and observe 24–48 h (`/health`, `docker stats`) to learn which container grows; then ship Tasks 2–3 together because the heap cap only makes sense with the Node runtime; Tasks 4–5 are independent; Task 6 documents the whole sequence.

## 14. Implementation Steps

### Task 1: Memory telemetry and `/health` exposure

**Files:**

- Create: `packages/shared/src/lib/memory-telemetry.ts`
- Create: `packages/shared/src/lib/memory-telemetry.test.ts`
- Modify: `apps/api/src/index.ts` (imports at `:8-12`, shutdown at `:32-55`)
- Modify: `apps/worker/src/index.ts` (shutdown at `:215-235`)
- Modify: `apps/api/src/routes/public/health.ts:16-22`
- Modify: `apps/api/src/routes/public/health.test.ts:38-53`

**Interfaces:**

- Produces: `startMemoryTelemetry(logger: MemoryTelemetryLogger, intervalMs?: number): () => void`, `readMemorySnapshot(): MemorySnapshot`, `MEMORY_TELEMETRY_INTERVAL_MS`.

- [ ] **Step 1: Write the failing test** in `packages/shared/src/lib/memory-telemetry.test.ts`

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MEMORY_TELEMETRY_INTERVAL_MS, startMemoryTelemetry } from './memory-telemetry';

describe('startMemoryTelemetry', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('logs immediately and then once per interval', () => {
    const info = vi.fn();
    const stop = startMemoryTelemetry({ info });
    expect(info).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(MEMORY_TELEMETRY_INTERVAL_MS);
    expect(info).toHaveBeenCalledTimes(2);
    const props = info.mock.calls[0]?.[1] as Record<string, number>;
    expect(typeof props.rss).toBe('number');
    stop();
  });

  it('stops logging after the returned function runs', () => {
    const info = vi.fn();
    const stop = startMemoryTelemetry({ info });
    stop();
    vi.advanceTimersByTime(MEMORY_TELEMETRY_INTERVAL_MS * 3);
    expect(info).toHaveBeenCalledTimes(1);
  });

  it('never throws when the logger throws', () => {
    const info = vi.fn(() => {
      throw new Error('boom');
    });
    expect(() => startMemoryTelemetry({ info }, 1000)).not.toThrow();
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `bun run --filter @portfolio/shared test -- memory-telemetry`
Expected: FAIL — module `./memory-telemetry` not found.

- [ ] **Step 3: Implement the helper** with `readMemorySnapshot()` returning `process.memoryUsage()` fields, `startMemoryTelemetry` logging `{ rss, heapUsed, heapTotal, external, arrayBuffers }` under message `memory:snapshot`, and `(timer as { unref?: () => void }).unref?.()`.

- [ ] **Step 4: Run the test**

Run: `bun run --filter @portfolio/shared test -- memory-telemetry`
Expected: PASS (3 tests).

- [ ] **Step 5: Wire API and worker.** In `apps/api/src/index.ts`, after `Bun.serve(...)`, call `const stopMemoryTelemetry = startMemoryTelemetry(logger);` and invoke it first inside `shutdown()`. In `apps/worker/src/index.ts`, call `const stopMemoryTelemetry = startMemoryTelemetry(logger);` beside the other intervals (`:200-213`) and call it first in `shutdown()` (`:216-232`).

- [ ] **Step 6: Add memory to `/health`.** Read `process.memoryUsage()` in the handler and return `memory: { rss, heapUsed, heapTotal }` alongside the existing three fields.

- [ ] **Step 7: Extend the health test** (`:51-52`) with `expect(typeof (body.data as { memory?: { rss?: number } }).memory?.rss).toBe('number');` and widen the inline type at `:45`.

- [ ] **Step 8: Validate**

Run: `bun run --filter @portfolio/api test -- health && bun run type-check`
Expected: PASS; no type errors.

- [ ] **Step 9: Commit**

```bash
git add packages/shared/src/lib/memory-telemetry.ts packages/shared/src/lib/memory-telemetry.test.ts apps/api/src/index.ts apps/worker/src/index.ts apps/api/src/routes/public/health.ts apps/api/src/routes/public/health.test.ts
git commit -m "feat(observability): log process memory and expose rss on /health"
```

### Task 2: Run the Next.js standalone server on Node 22

**Files:**

- Modify: `docker/web.Dockerfile:36-62`

**Interfaces:**

- Consumes: nothing from other tasks.
- Produces: a web image whose runtime stage is `node:22-slim`; container contract unchanged (`PORT=3001`, `HOSTNAME=0.0.0.0`, non-root, `EXPOSE 3001`).

- [ ] **Step 1: Replace the runtime stage.** Keep the builder stage (`:1-34`) and `oven/bun:slim` there. Runtime becomes:

```dockerfile
FROM node:22-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3001
ENV HOSTNAME=0.0.0.0
ENV NODE_OPTIONS=--max-old-space-size=1024

RUN apt-get update && apt-get install -y --no-install-recommends curl \
  && rm -rf /var/lib/apt/lists/*

COPY --from=builder --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=builder --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder --chown=node:node /app/apps/web/public ./apps/web/public

WORKDIR /app/apps/web
USER node
EXPOSE 3001
CMD ["node", "server.js"]
```

- [ ] **Step 2: Build the image**

Run: `docker build -f docker/web.Dockerfile -t portfolio-web:memory-plan .`
Expected: build succeeds; no `bun` in the runtime stage.

- [ ] **Step 3: Smoke-test the standalone server on Node.** Start the container on a spare port with the same env the compose file injects (`REVALIDATE_SECRET`, `API_INTERNAL_URL`), then request `/`, `/curriculo.pdf`, one `/_next/static/*` asset, and one `/_next/image?url=<remote-s3-image>&w=640&q=75` URL.
      Expected: 200 for `/`, the asset and the optimized image; 200 (or 304 with a matching `If-None-Match`) for the PDF; logs show `next start` on Node. If the optimized image returns 500, `sharp`'s native binary was not traced into the standalone output — add `outputFileTracingIncludes` for `node_modules/@img/**` before continuing.

- [ ] **Step 4: Rollback check.** If the server fails to boot, revert only `CMD` to `bun run server.js` and keep the rest; record the failure in the PR description.

- [ ] **Step 5: Commit**

```bash
git add docker/web.Dockerfile
git commit -m "build(web): run next standalone server on node 22"
```

### Task 3: Per-service memory limits

**Files:**

- Modify: `docker-compose.yml` (add `deploy` under each of `api` at `:2`, `worker` at `:42`, `web` at `:75`)

**Interfaces:**

- Consumes: the Node runtime from Task 2 for the web heap cap.
- Produces: cgroup `memory.max` = 512M (api), 768M (worker), 1536M (web).

- [ ] **Step 1: Add the limits.** If the Dokploy application's compose was overridden in its UI (Dokploy can store the compose outside the repo), make the same edit there; otherwise the repository file is the source of truth.

```yaml
api:
  deploy:
    resources:
      limits:
        memory: 512M
worker:
  deploy:
    resources:
      limits:
        memory: 768M
web:
  deploy:
    resources:
      limits:
        memory: 1536M
```

- [ ] **Step 2: Validate the compose file**

Run: `docker compose config`
Expected: exits 0; the rendered file contains the three `memory` values.

- [ ] **Step 3: Confirm Docker applied them**

Run: `docker compose up -d && docker inspect -f '{{.Name}} {{.HostConfig.Memory}}' $(docker compose ps -q)`
Expected: `536870912`, `805306368`, `1610612736` bytes respectively. If any is `0`, the Compose version ignored `deploy` — replace that service's block with `mem_limit: 512m` (etc.) and re-check.

- [ ] **Step 4: Commit**

```bash
git add docker-compose.yml
git commit -m "build(deploy): cap container memory per service"
```

### Task 4: Bound failed-job retention and surface Redis `maxmemory`

**Files:**

- Modify: `apps/api/src/lib/queues.ts:40`, `:58`, `:145`
- Create: `apps/api/src/lib/queues.retention.test.ts`
- Modify: `apps/worker/src/lib/cache.ts` (new `getRedisMaxMemory`)
- Modify: `apps/worker/src/index.ts` (startup warning)

**Interfaces:**

- Produces: `getRedisMaxMemory(): Promise<number | null>` in `apps/worker/src/lib/cache.ts`.

- [ ] **Step 1: Write the failing retention test** in `apps/api/src/lib/queues.retention.test.ts`, mocking `bullmq` with a constructor that records `(name, options)` and mocking `../config/logger` as in `queues.scheduled-publish.test.ts:13-30`:

```ts
type Recorded = { name: string; opts: { defaultJobOptions?: { removeOnFail?: unknown } } };
const { calls } = vi.hoisted(() => ({ calls: [] as Recorded[] }));
vi.mock('bullmq', () => ({
  Queue: class {
    constructor(name: string, opts: Recorded['opts']) {
      calls.push({ name, opts });
    }
  },
  QueueEvents: class {},
  Worker: class {},
}));
```

`vi.hoisted` is required: `vi.mock` is hoisted above the `const`, so a plain `const calls` would hit the temporal dead zone when the factory runs.

```ts
it('bounds failed telegram and image jobs', () => {
  const opts = calls.find((c) => c.name === QUEUE_NAMES.TELEGRAM_NOTIFICATIONS)?.opts;
  expect(opts?.defaultJobOptions?.removeOnFail).toEqual({ count: 500 });
  const image = calls.find((c) => c.name === QUEUE_NAMES.IMAGE_OPTIMIZE)?.opts;
  expect(image?.defaultJobOptions?.removeOnFail).toEqual({ count: 200 });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `bun run --filter @portfolio/api test -- queues.retention`
Expected: FAIL — received `false`.

- [ ] **Step 3: Change the three `removeOnFail: false` occurrences** to `{ count: 500 }` (telegram), `{ count: 200 }` (image defaults) and `{ count: 200 }` (the per-job option in `enqueueImageOptimize`).

- [ ] **Step 4: Run the test**

Run: `bun run --filter @portfolio/api test -- queues.retention`
Expected: PASS; existing `queues.scheduled-publish` tests still pass.

- [ ] **Step 5: Add the Redis check.** Implement `getRedisMaxMemory()` in `apps/worker/src/lib/cache.ts` using `redis.config('GET', 'maxmemory')`, returning `Number(value)` or `null` on error. Call it once after logger setup in `apps/worker/src/index.ts`; if the value is `0`, log `warn('Redis maxmemory is unset — queues can grow unbounded')`.

- [ ] **Step 6: Validate**

Run: `bun run --filter @portfolio/api test && bun run --filter @portfolio/worker test && bun run type-check`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/lib/queues.ts apps/api/src/lib/queues.retention.test.ts apps/worker/src/lib/cache.ts apps/worker/src/index.ts
git commit -m "fix(queues): cap failed job retention and warn on unbounded redis"
```

### Task 5: Rotating log sinks

**Files:**

- Modify: `apps/api/src/config/logger.ts:22,67-83`
- Modify: `apps/api/src/config/logger.test.ts:41-43` (and add an assertion)
- Modify: `apps/worker/src/config/logger.ts:24-32`

**Interfaces:**

- Consumes: nothing from other tasks.
- Produces: `LOG_ROTATION_MAX_SIZE_BYTES = 10 * 1024 * 1024` and `LOG_ROTATION_MAX_FILES = 5` constants in each logger module.

- [ ] **Step 1: Update the logger test double** so `loadFileSinkModule` returns both mocks and capture the calls:

```ts
const rotatingMock = vi.fn(() => (() => {}) as never);
const loadFileSinkModule = async () => ({
  getFileSink: (_p: string, _o?: unknown) => (() => {}) as never,
  getRotatingFileSink: rotatingMock,
});
```

Add a test asserting `rotatingMock` was called with `api.log`/`api.jsonl` and options `{ maxSize: 10 * 1024 * 1024, maxFiles: 5 }` (plus `formatter` on the jsonl call).

- [ ] **Step 2: Run it and confirm it fails**

Run: `bun run --filter @portfolio/api test -- logger`
Expected: FAIL — `getRotatingFileSink` never called.

- [ ] **Step 3: Switch both loggers** from `getFileSink` to `getRotatingFileSink` with the constants; widen `SetupLoggerOptions.loadFileSinkModule`'s return type to include `getRotatingFileSink`.

- [ ] **Step 4: Run the logger tests**

Run: `bun run --filter @portfolio/api test -- logger`
Expected: PASS; the existing "adds a file sink" tests still pass because the sink key names are unchanged.

- [ ] **Step 5: Validate**

Run: `bun run type-check && bun run lint`
Expected: clean. Then confirm the writable path: `docker run --rm --entrypoint sh portfolio-api:memory-plan -c 'ls -ld /app/apps/api/logs'` (and the worker equivalent) shows the runtime user as owner. Both images already create and chown the directory (`docker/api.Dockerfile:58`, `docker/worker.Dockerfile:67`).

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/config/logger.ts apps/api/src/config/logger.test.ts apps/worker/src/config/logger.ts
git commit -m "fix(logging): rotate file sinks at 10 MiB with 5 backups"
```

### Task 6: Operations runbook

**Files:**

- Create: `docs/memory-operations.md`

- [ ] **Step 1: Write the runbook** containing, in this order: (a) the baseline commands `docker stats --no-stream`, `free -m`, `docker inspect -f '{{.Name}} {{.HostConfig.Memory}} {{.State.StartedAt}} {{.RestartCount}}' $(docker compose ps -q)`, `redis-cli info memory`, `redis-cli dbsize`, `docker exec <api> du -sh /app/apps/api/logs`; (b) how to read them (sum of `MEM USAGE` vs `free -m`, flat vs stair-step RSS); (c) the Redis `maxmemory` recommendation (256 MB, `maxmemory-policy noeviction`, which BullMQ requires); (d) how to change the limits in `docker-compose.yml` and redeploy; (e) rollback: remove `NODE_OPTIONS` first, then raise the limit, then revert to Bun; (f) the alert thresholds from §12.

- [ ] **Step 2: Cross-link** from `docs/outbox-queues-worker.md` (one line pointing at the runbook for Redis capacity) — no other doc changes.

- [ ] **Step 3: Commit**

```bash
git add docs/memory-operations.md docs/outbox-queues-worker.md
git commit -m "docs(ops): add memory baseline and rollback runbook"
```

## 15. Risks and Impacts

| Risk                                                        | Likelihood | Impact                     | Mitigation                                                                                                            |
| ----------------------------------------------------------- | ---------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Web exceeds 1536M on a PDF render                           | Medium     | OOM restart loop           | Verify in Task 2 step 3 with a real PDF; if RSS > 1.2 GiB, apply the deferred PDF-caching plan before shipping Task 3 |
| Node runtime breaks a Next 16 feature (cacheComponents/PPR) | Low        | Pages render empty         | Smoke-test `/`, a blog post, a project, and the resume PDF; rollback is one `CMD` line                                |
| `deploy.resources` ignored by the deploy Compose version    | Low        | No limit applied           | Verified by `HostConfig.Memory`; `mem_limit` fallback documented                                                      |
| Bounded `removeOnFail` hides a failure pattern              | Low        | Fewer forensic jobs        | DLQ still receives final failures (`removeOnFail: {count:100}`), counts kept at 200–500                               |
| Rotation loses recent lines on hard kill                    | Low        | Minor log gap              | LogTape flushes every 5 s by default; acceptable for this app                                                         |
| Heap cap too aggressive                                     | Low        | Node OOM instead of growth | 1 GiB heap under a 1.5 GiB cgroup                                                                                     |

Blast radius: web container behavior (Task 2) is the only user-visible change; Tasks 1, 4, 5 are additive; Task 3 changes only failure behavior under pressure.

## 16. Test Strategy

- **Unit (shared):** telemetry interval, stop function, logger-throw safety (`memory-telemetry.test.ts`).
- **Unit (api):** `/health` includes numeric memory; logger uses rotating sinks with exact options; queue retention options.
- **Type/lint:** full `bun run type-check` and `bun run lint`.
- **Build:** `bun run build` (web build path unchanged) and `docker build -f docker/web.Dockerfile`.
- **Manual/integration (documented, not automated):** standalone web smoke test on Node; `docker inspect` memory assertion; 72-hour observation after deploy.
- No new test infrastructure, no new services.

## 17. Acceptance Criteria

- [ ] `bun run test`, `bun run lint`, `bun run type-check` pass.
- [ ] `GET /health` returns numeric `data.memory.rss`, `heapUsed`, `heapTotal` and remains dependency-free.
- [ ] API and worker emit one `memory:snapshot` log every 5 minutes.
- [ ] Web image runs `node server.js`; `/`, `/curriculo.pdf`, static assets and `/_next/image` return 200.
- [ ] `docker inspect` shows 512/768/1536 MiB limits on api/worker/web.
- [ ] After 72 h: no container exceeds 70% of its limit at idle, `RestartCount` unchanged, logs directory under 60 MiB, `redis-cli dbsize` stable.
- [ ] `docs/memory-operations.md` exists and covers baseline, thresholds, and rollback.

## 18. Final Checklist

- [ ] All tasks executed and validated
- [ ] Tests added/updated and passing
- [ ] Lint/type-check/build clean
- [ ] Docs updated (`docs/memory-operations.md`)
- [ ] No project convention violated
- [ ] No change to queue names, routes, or product behavior
