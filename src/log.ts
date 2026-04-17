import {
  appendJsonl,
  baselineMetric,
  baselineSecondary,
  currentResults,
  inferUnitFromName,
  loadState,
  type ExperimentRecord,
  type Status,
} from "./state.js";
import { computeConfidence, formatNum } from "./metrics.js";
import { commitOnKeep, revertOnDiscard } from "./git.js";

export interface LogArgs {
  action: Status;
  metric: number;
  description: string;
  commit?: string;
  metrics?: Record<string, number>;
  asi?: Record<string, unknown>;
  force?: boolean;
}

import { spawnSync } from "node:child_process";

function currentGitSha(workDir: string): string {
  const r = spawnSync("git", ["rev-parse", "--short=7", "HEAD"], {
    cwd: workDir,
    encoding: "utf-8",
    timeout: 5000,
  });
  if (r.status !== 0) return "0000000";
  return (r.stdout ?? "").trim().slice(0, 7) || "0000000";
}

export function runLog(cwd: string, args: LogArgs): string {
  const state = loadState(cwd);
  const workDir = state.workDir;
  const secondaryMetrics = args.metrics ?? {};

  // Secondary-metrics consistency check (mirrors Pi exactly)
  if (state.secondaryMetrics.length > 0) {
    const known = new Set(state.secondaryMetrics.map((m) => m.name));
    const provided = new Set(Object.keys(secondaryMetrics));
    const missing = [...known].filter((n) => !provided.has(n));
    if (missing.length > 0) {
      throw new Error(
        `missing secondary metrics: ${missing.join(", ")}. expected: ${[...known].join(", ")}. got: ${[...provided].join(", ") || "(none)"}.`
      );
    }
    const newOnes = [...provided].filter((n) => !known.has(n));
    if (newOnes.length > 0 && !args.force) {
      throw new Error(
        `new secondary metric${newOnes.length > 1 ? "s" : ""} not previously tracked: ${newOnes.join(", ")}. pass --force to add.`
      );
    }
  }

  // Register any new secondary metric names with inferred units
  for (const name of Object.keys(secondaryMetrics)) {
    if (!state.secondaryMetrics.find((m) => m.name === name)) {
      state.secondaryMetrics.push({ name, unit: inferUnitFromName(name) });
    }
  }

  const shortSha = args.commit ? args.commit.slice(0, 7) : currentGitSha(workDir);

  const experiment: ExperimentRecord = {
    run: state.results.length + 1,
    commit: shortSha,
    metric: args.metric,
    metrics: secondaryMetrics,
    status: args.action,
    description: args.description,
    timestamp: Date.now(),
    segment: state.currentSegment,
    confidence: null,
    iterationTokens: null,
  };
  if (args.asi && Object.keys(args.asi).length > 0) {
    experiment.asi = args.asi;
  }

  // Push into in-memory state for confidence calculation
  state.results.push(experiment);
  const conf = computeConfidence(state);
  experiment.confidence = conf;

  const output: string[] = [];
  const segCount = currentResults(state).length;

  output.push(`logged #${experiment.run}: ${experiment.status} — ${experiment.description}`);

  const baseline = baselineMetric(state);
  if (baseline !== null) {
    output.push(`baseline ${state.metricName}: ${formatNum(baseline, state.metricUnit)}`);
    if (segCount > 1 && args.action === "keep" && args.metric > 0) {
      const delta = args.metric - baseline;
      const pct = ((delta / baseline) * 100).toFixed(1);
      const sign = delta > 0 ? "+" : "";
      output.push(
        `this: ${formatNum(args.metric, state.metricUnit)} (${sign}${pct}%)`
      );
    }
  }

  if (Object.keys(secondaryMetrics).length > 0) {
    const bases = baselineSecondary(state);
    const parts: string[] = [];
    for (const [name, value] of Object.entries(secondaryMetrics)) {
      const def = state.secondaryMetrics.find((m) => m.name === name);
      const unit = def?.unit ?? "";
      let part = `${name}: ${formatNum(value, unit)}`;
      const bv = bases[name];
      if (bv !== undefined && state.results.length > 1 && bv !== 0) {
        const d = value - bv;
        const p = ((d / bv) * 100).toFixed(1);
        const s = d > 0 ? "+" : "";
        part += ` (${s}${p}%)`;
      }
      parts.push(part);
    }
    output.push(`secondary: ${parts.join("  ")}`);
  }

  if (conf !== null) {
    const confStr = conf.toFixed(1);
    if (conf >= 2.0) {
      output.push(`confidence: ${confStr}x noise floor (improvement likely real)`);
    } else if (conf >= 1.0) {
      output.push(`confidence: ${confStr}x noise floor (above noise but marginal)`);
    } else {
      output.push(
        `warn: confidence ${confStr}x noise floor (within noise; re-run to confirm before keeping)`
      );
    }
  }

  const limitNote = state.maxIterations !== null ? ` / ${state.maxIterations} max` : "";
  output.push(`(${segCount} experiments${limitNote})`);

  // Auto-commit on keep
  if (args.action === "keep") {
    const trailer: Record<string, unknown> = {
      status: args.action,
      [state.metricName || "metric"]: args.metric,
      ...secondaryMetrics,
    };
    const c = commitOnKeep(workDir, args.description, JSON.stringify(trailer));
    if (c.committed) {
      output.push(`git: committed — ${c.firstLine}`);
      if (c.newSha) {
        experiment.commit = c.newSha;
      }
    } else if (c.error) {
      output.push(`warn: ${c.error}`);
    } else {
      output.push(`git: ${c.firstLine}`);
    }
  }

  // Persist jsonl entry (after potential commit sha update)
  const jsonlEntry: Record<string, unknown> = { ...experiment };
  if (!experiment.asi) delete jsonlEntry.asi;
  appendJsonl(workDir, jsonlEntry);

  // Auto-revert on non-keep
  if (args.action !== "keep") {
    const r = revertOnDiscard(workDir);
    if (r.ok) {
      output.push(`git: reverted changes (${args.action}) — autoresearch files preserved`);
    } else if (r.error) {
      output.push(`warn: ${r.error}`);
    }
  }

  if (state.maxIterations !== null && segCount >= state.maxIterations) {
    output.push(
      `\nstop: maximum experiments reached (${state.maxIterations}). the experiment loop is done.`
    );
  }

  return output.join("\n");
}
