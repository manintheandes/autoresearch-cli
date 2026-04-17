#!/usr/bin/env node
import { runInit } from "./init.js";
import { runExperiment, formatRunResult } from "./run.js";
import { runLog } from "./log.js";
import type { Direction, Status } from "./state.js";

const USAGE = `autoresearch — experiment loop CLI

Subcommands:
  init    Configure a new experiment session (writes config to autoresearch.jsonl)
  run     Execute ./autoresearch.sh (or --command), time it, parse METRIC lines
  log     Record an experiment result; auto-commit on keep, auto-revert on discard/crash

Usage:
  autoresearch init --name NAME --metric-name NAME [--metric-unit UNIT] [--direction lower|higher]
  autoresearch run [--command CMD] [--timeout-seconds N] [--checks-timeout-seconds N]
  autoresearch log --action keep|discard|crash|checks_failed --metric N --description "..."
                   [--commit SHA] [--metrics key=value ...] [--asi key=value ...] [--force]

Environment:
  cwd is always the current working directory. If autoresearch.config.json has
  workingDir, files are read/written there. Config file itself stays in cwd.

Compatibility: shares on-disk state format with Pi's /autoresearch extension.
Sessions can be started in Pi and resumed from this CLI and vice versa.
`;

interface ParsedArgs {
  positional: string[];
  options: Record<string, string | boolean>;
  repeated: Record<string, string[]>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const options: Record<string, string | boolean> = {};
  const repeated: Record<string, string[]> = { metrics: [], asi: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      const isFlag = next === undefined || next.startsWith("--");
      if (isFlag) {
        options[key] = true;
      } else {
        if (key === "metrics" || key === "asi") {
          repeated[key].push(next);
        } else {
          options[key] = next;
        }
        i++;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, options, repeated };
}

/**
 * Parse an array of key=value tokens into an object.
 *
 * Each token may be a single `k=v` pair or a comma-separated list of pairs
 * like `"k1=v1,k2=v2,k3=v3"`. Comma-splitting is only applied when every
 * resulting piece contains `=`; otherwise the token is treated as one pair
 * (so a value that legitimately contains commas still works via a single
 * `--metrics` or `--asi` flag).
 */
function parseKeyValuePairs(tokens: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const token of tokens) {
    const pieces = token.split(",");
    const allHaveEquals = pieces.every((p) => p.includes("="));
    const items = allHaveEquals ? pieces : [token];
    for (const item of items) {
      const eq = item.indexOf("=");
      if (eq < 0) continue;
      const k = item.slice(0, eq);
      const v = item.slice(eq + 1);
      const n = Number(v);
      if (v !== "" && Number.isFinite(n)) {
        out[k] = n;
      } else {
        out[k] = v;
      }
    }
  }
  return out;
}

function reqString(args: ParsedArgs, key: string): string {
  const v = args.options[key];
  if (typeof v !== "string") {
    throw new Error(`missing required --${key}`);
  }
  return v;
}

function reqNumber(args: ParsedArgs, key: string): number {
  const v = args.options[key];
  if (typeof v !== "string") {
    throw new Error(`missing required --${key}`);
  }
  const n = Number(v);
  if (!Number.isFinite(n)) {
    throw new Error(`--${key} must be a number`);
  }
  return n;
}

function optString(args: ParsedArgs, key: string): string | undefined {
  const v = args.options[key];
  return typeof v === "string" ? v : undefined;
}

function optNumber(args: ParsedArgs, key: string): number | undefined {
  const v = args.options[key];
  if (typeof v !== "string") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

async function main(argv: string[]): Promise<number> {
  if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help") {
    process.stdout.write(USAGE);
    return 0;
  }

  const cmd = argv[0];
  const args = parseArgs(argv.slice(1));
  const cwd = process.cwd();

  try {
    switch (cmd) {
      case "init": {
        const direction = optString(args, "direction") as Direction | undefined;
        if (direction && direction !== "lower" && direction !== "higher") {
          throw new Error(`--direction must be "lower" or "higher"`);
        }
        const out = runInit(cwd, {
          name: reqString(args, "name"),
          metric_name: reqString(args, "metric-name"),
          metric_unit: optString(args, "metric-unit"),
          direction,
        });
        process.stdout.write(out + "\n");
        return 0;
      }
      case "run": {
        const result = await runExperiment(cwd, {
          command: optString(args, "command"),
          timeout_seconds: optNumber(args, "timeout-seconds"),
          checks_timeout_seconds: optNumber(args, "checks-timeout-seconds"),
        });
        process.stdout.write(formatRunResult(result) + "\n");
        return result.passed ? 0 : 1;
      }
      case "log": {
        const action = reqString(args, "action") as Status;
        if (!["keep", "discard", "crash", "checks_failed"].includes(action)) {
          throw new Error(`--action must be keep|discard|crash|checks_failed`);
        }
        const metrics = parseKeyValuePairs(args.repeated.metrics) as Record<string, number>;
        const asi = parseKeyValuePairs(args.repeated.asi);
        const out = runLog(cwd, {
          action,
          metric: reqNumber(args, "metric"),
          description: reqString(args, "description"),
          commit: optString(args, "commit"),
          metrics,
          asi,
          force: args.options["force"] === true,
        });
        process.stdout.write(out + "\n");
        return 0;
      }
      default:
        process.stderr.write(`error: unknown subcommand: ${cmd}\n\n${USAGE}`);
        return 2;
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    process.stderr.write(`error: ${msg}\n`);
    return 1;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    process.stderr.write(`fatal: ${e instanceof Error ? e.stack ?? e.message : String(e)}\n`);
    process.exit(1);
  }
);
