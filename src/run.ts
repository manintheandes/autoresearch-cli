import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { loadState, resolveWorkDir, currentResults } from "./state.js";
import { parseMetricLines } from "./metrics.js";

const EXPERIMENT_MAX_LINES = 10;
const EXPERIMENT_MAX_BYTES = 4 * 1024;
const DEFAULT_TIMEOUT_SECONDS = 600;
const DEFAULT_CHECKS_TIMEOUT_SECONDS = 300;

export interface RunArgs {
  command?: string;
  timeout_seconds?: number;
  checks_timeout_seconds?: number;
}

export interface RunResult {
  command: string;
  exitCode: number | null;
  durationSeconds: number;
  passed: boolean;
  timedOut: boolean;
  output: string;
  fullOutputPath: string | null;
  parsedMetrics: Record<string, number>;
  checksPass: boolean | null;
  checksTimedOut: boolean;
  checksOutput: string;
  checksDuration: number;
}

interface SpawnResult {
  exitCode: number | null;
  timedOut: boolean;
  output: string;
  fullOutputPath: string | null;
}

function spawnCaptured(
  command: string,
  cwd: string,
  timeoutMs: number
): Promise<SpawnResult> {
  return new Promise((resolve, reject) => {
    let processTimedOut = false;
    const child = spawn("bash", ["-c", command], {
      cwd,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let fullPath: string | null = null;
    let fullStream: fs.WriteStream | null = null;

    const handleData = (data: Buffer) => {
      totalBytes += data.length;
      if (totalBytes > EXPERIMENT_MAX_BYTES && !fullPath) {
        const id = randomBytes(8).toString("hex");
        fullPath = path.join(tmpdir(), `autoresearch-run-${id}.log`);
        fullStream = fs.createWriteStream(fullPath);
        for (const c of chunks) fullStream.write(c);
      }
      if (fullStream) fullStream.write(data);
      chunks.push(data);
    };

    if (child.stdout) child.stdout.on("data", handleData);
    if (child.stderr) child.stderr.on("data", handleData);

    const t = setTimeout(() => {
      processTimedOut = true;
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          try {
            child.kill("SIGKILL");
          } catch {
            // already dead
          }
        }
      }
    }, timeoutMs);

    child.on("error", (err) => {
      clearTimeout(t);
      if (fullStream) fullStream.end();
      reject(err);
    });

    child.on("close", (code) => {
      clearTimeout(t);
      if (fullStream) fullStream.end();
      const buf = Buffer.concat(chunks).toString("utf-8");
      resolve({
        exitCode: code,
        timedOut: processTimedOut,
        output: buf,
        fullOutputPath: fullPath,
      });
    });
  });
}

function truncateTail(text: string): { content: string; truncated: boolean } {
  const lines = text.split("\n");
  let truncated = false;
  let selected = lines;
  if (lines.length > EXPERIMENT_MAX_LINES) {
    selected = lines.slice(-EXPERIMENT_MAX_LINES);
    truncated = true;
  }
  let content = selected.join("\n");
  if (Buffer.byteLength(content, "utf-8") > EXPERIMENT_MAX_BYTES) {
    const buf = Buffer.from(content, "utf-8").subarray(-EXPERIMENT_MAX_BYTES);
    content = buf.toString("utf-8");
    truncated = true;
  }
  return { content, truncated };
}

export async function runExperiment(cwd: string, args: RunArgs): Promise<RunResult> {
  const workDir = resolveWorkDir(cwd);
  if (!fs.existsSync(workDir)) {
    throw new Error(`workDir does not exist: ${workDir}`);
  }

  const state = loadState(cwd);
  if (state.maxIterations !== null) {
    const segCount = currentResults(state).length;
    if (segCount >= state.maxIterations) {
      throw new Error(
        `maximum experiments reached (${state.maxIterations}). call autoresearch init to start a new segment.`
      );
    }
  }

  const autoresearchSh = path.join(workDir, "autoresearch.sh");
  let command = args.command ?? "./autoresearch.sh";
  if (fs.existsSync(autoresearchSh)) {
    const ok =
      /^\s*(bash\s+)?\.?\/?autoresearch\.sh\b/.test(command) ||
      /\bautoresearch\.sh\b/.test(command);
    if (!ok) {
      throw new Error(
        `autoresearch.sh exists; command must invoke it. Try: autoresearch run (default) or --command "bash autoresearch.sh".`
      );
    }
  }

  const timeoutMs = (args.timeout_seconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000;
  const t0 = Date.now();
  const spawned = await spawnCaptured(command, workDir, timeoutMs);
  const durationSeconds = (Date.now() - t0) / 1000;
  const passed = spawned.exitCode === 0 && !spawned.timedOut;
  const parsedMetrics = Object.fromEntries(parseMetricLines(spawned.output));

  let checksPass: boolean | null = null;
  let checksTimedOut = false;
  let checksOutput = "";
  let checksDuration = 0;
  const checksSh = path.join(workDir, "autoresearch.checks.sh");
  if (passed && fs.existsSync(checksSh)) {
    const cTimeoutMs = (args.checks_timeout_seconds ?? DEFAULT_CHECKS_TIMEOUT_SECONDS) * 1000;
    const c0 = Date.now();
    const cResult = await spawnCaptured("bash autoresearch.checks.sh", workDir, cTimeoutMs);
    checksDuration = (Date.now() - c0) / 1000;
    checksTimedOut = cResult.timedOut;
    checksPass = cResult.exitCode === 0 && !cResult.timedOut;
    const ct = truncateTail(cResult.output);
    checksOutput = ct.content;
  }

  const tt = truncateTail(spawned.output);
  return {
    command,
    exitCode: spawned.exitCode,
    durationSeconds,
    passed,
    timedOut: spawned.timedOut,
    output: tt.content,
    fullOutputPath: spawned.fullOutputPath,
    parsedMetrics,
    checksPass,
    checksTimedOut,
    checksOutput,
    checksDuration,
  };
}

export function formatRunResult(r: RunResult): string {
  const lines: string[] = [];
  const status = r.timedOut
    ? "timed out"
    : r.passed
      ? "passed"
      : `failed (exit ${r.exitCode})`;
  lines.push(`command: ${r.command}`);
  lines.push(`duration: ${r.durationSeconds.toFixed(2)}s`);
  lines.push(`status: ${status}`);
  if (r.output.trim().length > 0) {
    lines.push(`--- output ---`);
    lines.push(r.output.trimEnd());
    if (r.fullOutputPath) {
      lines.push(`--- full output: ${r.fullOutputPath} ---`);
    }
  }
  if (Object.keys(r.parsedMetrics).length > 0) {
    lines.push(`metrics: ${JSON.stringify(r.parsedMetrics)}`);
  }
  if (r.checksPass !== null) {
    const cs = r.checksTimedOut
      ? "timed out"
      : r.checksPass
        ? "passed"
        : "failed";
    lines.push(`checks: ${cs} (${r.checksDuration.toFixed(2)}s)`);
    if (!r.checksPass && r.checksOutput.trim().length > 0) {
      lines.push(`--- checks output ---`);
      lines.push(r.checksOutput.trimEnd());
    }
  }
  lines.push(
    r.passed
      ? `ok: run complete. next: autoresearch log --action keep|discard --metric <N> --description "..."`
      : `warn: run failed. log as crash with: autoresearch log --action crash --metric 0 --description "..."`
  );
  return lines.join("\n");
}
