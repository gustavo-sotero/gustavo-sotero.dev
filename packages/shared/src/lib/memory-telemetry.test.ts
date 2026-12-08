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
