import * as fs from "node:fs";
import type { ConfigRecord, Direction } from "./state.js";
import { appendJsonl, jsonlPath, loadState, resolveWorkDir } from "./state.js";

export interface InitArgs {
  name: string;
  metric_name: string;
  metric_unit?: string;
  direction?: Direction;
}

export function runInit(cwd: string, args: InitArgs): string {
  if (!fs.existsSync(cwd)) {
    throw new Error(`cwd does not exist: ${cwd}`);
  }
  const workDir = resolveWorkDir(cwd);
  if (!fs.existsSync(workDir)) {
    throw new Error(`workDir does not exist: ${workDir}`);
  }

  const prior = loadState(cwd);
  const isReinit = prior.results.length > 0;

  const record: ConfigRecord = {
    type: "config",
    name: args.name,
    metricName: args.metric_name,
    metricUnit: args.metric_unit ?? "",
    bestDirection: args.direction ?? "lower",
  };

  appendJsonl(workDir, record);

  const lines: string[] = [];
  lines.push(
    `ok: experiment initialized: "${record.name}"${isReinit ? " (re-initialized; previous results archived, new baseline needed)" : ""}`
  );
  lines.push(
    `metric: ${record.metricName} (${record.metricUnit || "unitless"}, ${record.bestDirection} is better)`
  );
  if (prior.maxIterations !== null) {
    lines.push(`max iterations: ${prior.maxIterations} (from autoresearch.config.json)`);
  }
  if (workDir !== cwd) {
    lines.push(`working directory: ${workDir}`);
  }
  lines.push(`config written to ${jsonlPath(workDir)}. now run the baseline with: autoresearch run`);
  return lines.join("\n");
}
