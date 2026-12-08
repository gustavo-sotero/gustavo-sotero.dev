/**
 * Dependency-free process memory telemetry.
 *
 * Used by long-running processes (API, worker) to emit a bounded, periodic
 * record of `process.memoryUsage()` so a growing container can be attributed
 * to one service instead of being discovered as an idle host total.
 */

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

export function readMemorySnapshot(): MemorySnapshot {
  const usage = process.memoryUsage();

  return {
    rss: usage.rss,
    heapTotal: usage.heapTotal,
    heapUsed: usage.heapUsed,
    external: usage.external,
    arrayBuffers: usage.arrayBuffers,
  };
}

/**
 * Log one memory snapshot immediately, then one every `intervalMs`.
 *
 * The interval is `unref`'d so telemetry never keeps the process alive, and the
 * returned function clears it for graceful shutdown. Telemetry failures are
 * swallowed on purpose: a logging problem must never crash a worker.
 */
export function startMemoryTelemetry(
  logger: MemoryTelemetryLogger,
  intervalMs: number = MEMORY_TELEMETRY_INTERVAL_MS
): () => void {
  const logSnapshot = () => {
    try {
      logger.info('memory:snapshot', { ...readMemorySnapshot() });
    } catch {
      // Telemetry is best-effort — never let it take the process down.
    }
  };

  logSnapshot();

  const timer = setInterval(logSnapshot, intervalMs);
  (timer as { unref?: () => void }).unref?.();

  return () => clearInterval(timer);
}
