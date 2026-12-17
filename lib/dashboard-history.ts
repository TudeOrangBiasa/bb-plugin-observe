/**
 * In-memory dashboard history: per machine ("local" or an enrolled host
 * id), the last HISTORY_LIMIT sample points for the CPU/memory/temperature
 * sparklines. Server memory only (a restart clears it); no DB writes.
 * Appended by server.ts readPressure / readPressureRemote on every fresh
 * sample; the panel polls the `history` RPC, it does not add timers here.
 */
import type { DashboardPoint, MemorySample, MetricPoint, SamplingSource } from "./contract";

export const HISTORY_LIMIT = 120;

/** Project one memory sample onto a dashboard point. */
export function dashboardPointFromSample(sample: MemorySample): DashboardPoint {
  return {
    atMs: sample.atMs,
    cpuUsedPercent: sample.cpu?.usedPercent ?? null,
    memUsedPercent: sample.totalBytes > 0 ? (sample.usedBytes / sample.totalBytes) * 100 : 0,
    load1: sample.cpu?.load1 ?? null,
    tempCelsius: sample.temp?.cpuCelsius ?? null,
    thermalPressure: sample.temp?.thermalPressure ?? null,
    gpuTempCelsius: sample.temp?.gpuCelsius ?? null,
    gpuBusyPercent: sample.temp?.gpuBusyPercent ?? null,
    vcnBusyPercent: sample.temp?.vcnBusyPercent ?? null,
  };
}

/** Project a persisted metric point onto the dashboard sparkline shape. */
export function dashboardPointFromMetricPoint(point: MetricPoint): DashboardPoint {
  return {
    atMs: point.atMs,
    cpuUsedPercent: point.cpuUsedPercent,
    memUsedPercent: point.memUsedPercent ?? 0,
    load1: point.load1,
    tempCelsius: point.cpuCelsius,
    thermalPressure: null,
    gpuTempCelsius: point.gpuCelsius,
    gpuBusyPercent: point.gpuBusyPercent,
    vcnBusyPercent: point.vcnBusyPercent,
    // Phase 5: persisted rates ride along; null on rollup points and on
    // samples whose counter delta was not computable (lib/store.ts).
    diskReadBps: point.diskReadBps ?? null,
    diskWriteBps: point.diskWriteBps ?? null,
    netRxBps: point.netRxBps ?? null,
    netTxBps: point.netTxBps ?? null,
  };
}

export class DashboardHistory {
  private readonly byMachine = new Map<string, DashboardPoint[]>();
  private readonly sources = new Map<string, SamplingSource>();

  /**
   * Append a point for one machine. A sample whose atMs matches the last
   * point (a cached pressure served to a second caller) is not duplicated.
   * Only the newest HISTORY_LIMIT points are kept.
   */
  append(machineKey: string, sample: MemorySample, samplingSource?: SamplingSource): void {
    let points = this.byMachine.get(machineKey);
    if (points === undefined) {
      points = [];
      this.byMachine.set(machineKey, points);
    }
    if (points.length === 0 || points[points.length - 1].atMs !== sample.atMs) {
      points.push(dashboardPointFromSample(sample));
      if (points.length > HISTORY_LIMIT) points.splice(0, points.length - HISTORY_LIMIT);
    }
    if (samplingSource !== undefined) this.sources.set(machineKey, samplingSource);
  }

  points(machineKey: string): DashboardPoint[] {
    return [...(this.byMachine.get(machineKey) ?? [])];
  }

  samplingSource(machineKey: string): SamplingSource | undefined {
    return this.sources.get(machineKey);
  }
}
