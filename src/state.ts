import * as fs from "node:fs";
import * as path from "node:path";

export type Status = "keep" | "discard" | "crash" | "checks_failed";
export type Direction = "lower" | "higher";

export interface ConfigRecord {
  type: "config";
  name: string;
  metricName: string;
  metricUnit: string;
  bestDirection: Direction;
}

export interface ExperimentRecord {
  run: number;
  commit: string;
  metric: number;
  metrics: Record<string, number>;
  status: Status;
  description: string;
  timestamp: number;
  segment: number;
  confidence: number | null;
  iterationTokens: number | null;
  asi?: Record<string, unknown>;
}

export type JsonlRecord = ConfigRecord | (ExperimentRecord & { type?: undefined });

export interface AutoresearchConfig {
  maxIterations?: number;
  workingDir?: string;
}

export interface SecondaryMetricDef {
  name: string;
  unit: string;
}

export interface SessionState {
  workDir: string;
  name: string;
  metricName: string;
  metricUnit: string;
  bestDirection: Direction;
  currentSegment: number;
  maxIterations: number | null;
  results: ExperimentRecord[];
  secondaryMetrics: SecondaryMetricDef[];
}

export function readConfig(cwd: string): AutoresearchConfig {
  const p = path.join(cwd, "autoresearch.config.json");
  if (!fs.existsSync(p)) return {};
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8")) as AutoresearchConfig;
  } catch {
    return {};
  }
}

export function resolveWorkDir(cwd: string): string {
  const cfg = readConfig(cwd);
  if (!cfg.workingDir) return cwd;
  const abs = path.isAbsolute(cfg.workingDir)
    ? cfg.workingDir
    : path.resolve(cwd, cfg.workingDir);
  if (!fs.existsSync(abs)) {
    throw new Error(`workingDir does not exist: ${abs}`);
  }
  return abs;
}

export function jsonlPath(workDir: string): string {
  return path.join(workDir, "autoresearch.jsonl");
}

export function readJsonl(workDir: string): JsonlRecord[] {
  const p = jsonlPath(workDir);
  if (!fs.existsSync(p)) return [];
  const lines = fs.readFileSync(p, "utf-8").split("\n").filter((l) => l.length > 0);
  const records: JsonlRecord[] = [];
  for (const line of lines) {
    try {
      records.push(JSON.parse(line) as JsonlRecord);
    } catch {
      // Skip malformed lines; Pi writes append-only so partial writes are rare.
    }
  }
  return records;
}

export function appendJsonl(workDir: string, record: unknown): void {
  const p = jsonlPath(workDir);
  fs.appendFileSync(p, JSON.stringify(record) + "\n");
}

/**
 * Reconstruct session state from autoresearch.jsonl.
 *
 * Config headers in jsonl define segments (each new config = new segment,
 * latest config wins for metadata). Experiment records with segment index
 * are filtered per segment in computations.
 */
export function loadState(cwd: string): SessionState {
  const workDir = resolveWorkDir(cwd);
  const cfg = readConfig(cwd);
  const records = readJsonl(workDir);

  let latestConfig: ConfigRecord | null = null;
  let configCount = 0;
  const results: ExperimentRecord[] = [];

  for (const rec of records) {
    if ("type" in rec && rec.type === "config") {
      latestConfig = rec;
      configCount++;
    } else {
      results.push(rec as ExperimentRecord);
    }
  }

  const secondaryMetrics: SecondaryMetricDef[] = [];
  for (const r of results) {
    for (const name of Object.keys(r.metrics ?? {})) {
      if (!secondaryMetrics.find((m) => m.name === name)) {
        secondaryMetrics.push({ name, unit: inferUnitFromName(name) });
      }
    }
  }

  return {
    workDir,
    name: latestConfig?.name ?? "",
    metricName: latestConfig?.metricName ?? "",
    metricUnit: latestConfig?.metricUnit ?? "",
    bestDirection: latestConfig?.bestDirection ?? "lower",
    currentSegment: Math.max(0, configCount - 1),
    maxIterations: cfg.maxIterations ?? null,
    results,
    secondaryMetrics,
  };
}

export function inferUnitFromName(name: string): string {
  if (name.endsWith("µs")) return "µs";
  if (name.endsWith("_ms")) return "ms";
  if (name.endsWith("_s") || name.endsWith("_sec")) return "s";
  if (name.endsWith("_kb")) return "kb";
  if (name.endsWith("_mb")) return "mb";
  return "";
}

export function currentResults(state: SessionState): ExperimentRecord[] {
  return state.results.filter((r) => r.segment === state.currentSegment);
}

/** Baseline = first run in current segment (regardless of status) */
export function baselineMetric(state: SessionState): number | null {
  const cur = currentResults(state);
  if (cur.length === 0) return null;
  const first = cur[0];
  return first.metric > 0 ? first.metric : null;
}

export function baselineSecondary(
  state: SessionState
): Record<string, number> {
  const cur = currentResults(state);
  const out: Record<string, number> = {};
  if (cur.length === 0) return out;
  const first = cur[0];
  for (const [name, value] of Object.entries(first.metrics ?? {})) {
    out[name] = value;
  }
  return out;
}
