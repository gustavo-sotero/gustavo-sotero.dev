# Memory Operations Runbook

How to measure, bound, and roll back process memory for the `api`, `worker` and `web`
containers on the Dokploy VPS. Product behavior is not affected by these controls.

## 1. Baseline measurement

Run from the VPS in the directory that holds the deployed `docker-compose.yml`
(the Dokploy application's compose directory):

```bash
# Per-container footprint, no sampling loop
docker stats --no-stream

# Host total: how much is actually free
free -m

# Limit, start time and restart count per container:
# Memory = 0 means no cgroup limit was applied
docker inspect -f '{{.Name}} {{.HostConfig.Memory}} {{.State.StartedAt}} {{.RestartCount}}' $(docker compose ps -q)

# Redis memory (BullMQ job store)
redis-cli info memory
redis-cli dbsize

# Log directory growth inside the API container
docker exec <api-container> du -sh /app/apps/api/logs
```

API and worker also log a `memory:snapshot` record every 5 minutes
(`rss`, `heapUsed`, `heapTotal`, `external`, `arrayBuffers`), and `GET /health` returns the
current `rss`/`heapUsed`/`heapTotal`:

```bash
docker compose logs --tail=50 api | grep 'memory:snapshot'
curl -sf http://localhost:3000/health   # from inside the network, or via the proxy
```

## 2. Reading the numbers

- **Sum of `MEM USAGE / LIMIT` vs `free -m`.** If the containers together account for the
  host's used memory, the footprint is explained; if `free -m` shows much less available than
  the containers use, non-container processes or the page cache are involved.
- **Flat vs stair-step RSS.** A flat `rss` over hours is normal cache/allocator behavior. A
  stair-step that never comes back down between job bursts is a growth signal — correlate it
  with queue depth, upload volume and PDF requests before changing limits.
- **`RestartCount`.** Any increase means the container exited; check `docker inspect` for
  `OOMKilled` and the logs for a heap OOM before touching configuration.
- **`dbsize` and `used_memory`.** A rising `dbsize` with stable traffic points at retained jobs
  (failed jobs, unpaginated queues) rather than request memory.

Expected limits after this plan's deployment (bytes):

| Service  | Limit    | `HostConfig.Memory` |
| -------- | -------- | ------------------- |
| `api`    | 512 MiB  | `536870912`         |
| `worker` | 768 MiB  | `805306368`         |
| `web`    | 1536 MiB | `1610612736`        |

If any value is `0`, the deployed Compose version ignored `deploy.resources`; replace that
service's block with `mem_limit: 512m` (etc.) and redeploy.

## 3. Redis capacity recommendation

Dokploy manages the Redis instance; this repository does not change its configuration.

- Set `maxmemory` to **256 MB** for the queue/cache instance.
- Keep `maxmemory-policy noeviction`. BullMQ requires it: evicting job keys silently loses
  queued jobs. Memory pressure must fail writes loudly instead.
- The worker logs `Redis maxmemory is unset — queues can grow unbounded` once per boot when
  `maxmemory` is `0`, and stays silent when the command is blocked or unavailable.
- Queue failure retention is bounded in `apps/api/src/lib/queues.ts`: telegram keeps 500 failed
  jobs, image optimize keeps 200.
- The DLQs (`telegram-notifications-dlq`, `image-optimize-dlq`) are **not** trimmed: the worker
  copies each exhausted job there with no job options and nothing consumes those queues
  (`apps/worker/src/lib/worker-registry.ts:87`), so `dbsize` grows by one per failed job that
  exhausts its retries. That is expected, and the `dbsize` alert below catches it. After a
  review, drain a DLQ with a one-off BullMQ script (`queue.obliterate()` per queue instance in
  `apps/worker/src/queues.ts`) or delete its keys during a maintenance window.

## 4. Changing the limits

1. Edit `deploy.resources.limits.memory` for the service in `docker-compose.yml`
   (`api` 512M, `worker` 768M, `web` 1536M by default). If Dokploy stores an overridden compose
   in its UI, make the same edit there — otherwise the repository file is the source of truth.
2. Validate locally: `docker compose config` and confirm the rendered `memory` values.
3. Deploy through Dokploy, then confirm Docker applied the change:
   `docker inspect -f '{{.Name}} {{.HostConfig.Memory}}' $(docker compose ps -q)`.
4. Watch `docker stats --no-stream` and `RestartCount` for at least one PDF render and one
   image-optimization burst before considering the new value stable.

The web heap ceiling is `NODE_OPTIONS=--max-old-space-size=1024` in `docker/web.Dockerfile`,
set below the 1536M cgroup limit so Node's GC runs before the kernel OOM killer. Keep the heap
cap at roughly two thirds of the container limit.

## 5. Rollback

Apply these in order; each step is independently sufficient to recover service.

1. **Remove the heap cap first** (symptom: Node exits with a heap OOM on `/curriculo.pdf` or a
   cold page). Delete `ENV NODE_OPTIONS=--max-old-space-size=1024` from
   `docker/web.Dockerfile`, rebuild and redeploy the web image.
2. **Raise the cgroup limit next** (symptom: a legitimate render still exceeds the container
   limit). Increase `web` memory in `docker-compose.yml` (for example 2048M) and redeploy.
3. **Revert the web runtime to Bun last** (symptom: the Next standalone server misbehaves on
   Node). In `docker/web.Dockerfile`, restore the runtime stage that existed before this plan
   (`git show <commit-before-the-web-change>:docker/web.Dockerfile`) and re-add the sharp
   symlink `RUN`. Do not copy only `FROM oven/bun:slim AS runtime` and the `CMD`: the Bun slim
   image has **no `node` user** and **no `curl`**, so the current `--chown=node:node` / `USER
   node` lines fail the build, and the healthcheck loses its binary. The edits that must come
   with the old base image are: install `curl`, create `appuser` (uid 1001), use
   `--chown=appuser:appgroup`, `USER appuser`, and `CMD ["bun", "run", "server.js"]`. Dropping
   the sharp symlink also reverts `/_next/image` to a 500 until sharp resolves again.
4. **Restore unbounded queue failure history only as a last resort.** In
   `apps/api/src/lib/queues.ts`, set `removeOnFail: false` again for telegram/image if the
   bounded history prevents an active investigation; revert once the incident closes.

## 6. Alert thresholds

Alert when any of the following holds for 15 minutes:

- Container RSS (`docker stats`, or `memory:snapshot`/`/health`) is above **70% of its limit**.
- `RestartCount` increases for any service (restart loop, including cgroup OOM kills).
- Redis `used_memory` is above **70% of `maxmemory`**, or `maxmemory` is `0` in production.
- The API log directory exceeds **60 MiB** (rotation is 10 MiB × 5 per sink, two sinks).
- `redis-cli dbsize` grows monotonically while request volume is flat.

For a suspected leak, capture one `docker stats --no-stream`, one 24-hour window of
`memory:snapshot` lines per service, and the matching `RestartCount` before restarting anything —
the restart destroys the evidence.
