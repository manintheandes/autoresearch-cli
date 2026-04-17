import { spawnSync } from "node:child_process";
import * as path from "node:path";

interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

function exec(cmd: string, args: string[], cwd: string, timeoutMs = 10_000): ExecResult {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf-8", timeout: timeoutMs });
  return {
    code: r.status ?? (r.signal ? -1 : 1),
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

function execShell(command: string, cwd: string, timeoutMs = 10_000): ExecResult {
  return exec("bash", ["-c", command], cwd, timeoutMs);
}

export interface CommitResult {
  committed: boolean;
  newSha: string | null;
  firstLine: string;
  error: string | null;
}

export function commitOnKeep(
  workDir: string,
  description: string,
  trailerJson: string
): CommitResult {
  const add = exec("git", ["add", "-A"], workDir);
  if (add.code !== 0) {
    return {
      committed: false,
      newSha: null,
      firstLine: "",
      error: `git add failed (exit ${add.code}): ${(add.stdout + add.stderr).trim().slice(0, 200)}`,
    };
  }

  const diff = exec("git", ["diff", "--cached", "--quiet"], workDir);
  if (diff.code === 0) {
    return { committed: false, newSha: null, firstLine: "nothing to commit (working tree clean)", error: null };
  }

  const msg = `${description}\n\nResult: ${trailerJson}`;
  const commit = exec("git", ["commit", "-m", msg], workDir);
  const out = (commit.stdout + commit.stderr).trim();
  if (commit.code !== 0) {
    return { committed: false, newSha: null, firstLine: "", error: `git commit failed (exit ${commit.code}): ${out.slice(0, 200)}` };
  }

  const firstLine = out.split("\n")[0] || "";
  let newSha: string | null = null;
  const rev = exec("git", ["rev-parse", "--short=7", "HEAD"], workDir, 5_000);
  const sha = rev.stdout.trim();
  if (rev.code === 0 && sha.length >= 7) {
    newSha = sha;
  }
  return { committed: true, newSha, firstLine, error: null };
}

const PROTECTED_FILES = [
  "autoresearch.jsonl",
  "autoresearch.md",
  "autoresearch.ideas.md",
  "autoresearch.sh",
  "autoresearch.checks.sh",
];

export interface RevertResult {
  ok: boolean;
  error: string | null;
}

export function revertOnDiscard(workDir: string): RevertResult {
  const stageCmd = PROTECTED_FILES.map(
    (f) => `git add "${path.join(workDir, f)}" 2>/dev/null || true`
  ).join("; ");
  const r = execShell(
    `${stageCmd}; git checkout -- .; git clean -fd 2>/dev/null`,
    workDir
  );
  if (r.code !== 0) {
    return {
      ok: false,
      error: `git revert failed (exit ${r.code}): ${(r.stdout + r.stderr).trim().slice(0, 200)}`,
    };
  }
  return { ok: true, error: null };
}
