import { test } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";

const CLI = path.resolve(new URL("..", import.meta.url).pathname, "dist/cli.js");

function mkTempRepo(): string {
  const dir = path.join(tmpdir(), `autoresearch-test-${randomBytes(4).toString("hex")}`);
  fs.mkdirSync(dir, { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: dir });
  spawnSync("git", ["config", "user.email", "t@t"], { cwd: dir });
  spawnSync("git", ["config", "user.name", "t"], { cwd: dir });
  fs.writeFileSync(path.join(dir, "autoresearch.sh"), "#!/bin/bash\necho METRIC x=42\n", { mode: 0o755 });
  spawnSync("git", ["add", "-A"], { cwd: dir });
  spawnSync("git", ["commit", "-qm", "baseline"], { cwd: dir });
  return dir;
}

function cli(cwd: string, ...args: string[]): { code: number; out: string; err: string } {
  const r = spawnSync("node", [CLI, ...args], { cwd, encoding: "utf-8" });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

function readJsonl(dir: string): unknown[] {
  const p = path.join(dir, "autoresearch.jsonl");
  return fs
    .readFileSync(p, "utf-8")
    .split("\n")
    .filter((l) => l)
    .map((l) => JSON.parse(l));
}

test("init writes config record in Pi format", () => {
  const dir = mkTempRepo();
  const r = cli(dir, "init", "--name", "t1", "--metric-name", "x", "--metric-unit", "µs", "--direction", "lower");
  assert.equal(r.code, 0, r.err);
  const records = readJsonl(dir);
  assert.equal(records.length, 1);
  assert.deepEqual(records[0], {
    type: "config",
    name: "t1",
    metricName: "x",
    metricUnit: "µs",
    bestDirection: "lower",
  });
});

test("run executes autoresearch.sh and parses METRIC lines", async () => {
  const dir = mkTempRepo();
  cli(dir, "init", "--name", "t2", "--metric-name", "x", "--direction", "lower");
  const r = cli(dir, "run");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /status: passed/);
  assert.match(r.out, /metrics: {"x":42}/);
});

test("log keep writes experiment record with sha and commits", () => {
  const dir = mkTempRepo();
  cli(dir, "init", "--name", "t3", "--metric-name", "x", "--direction", "lower");
  const r = cli(dir, "log", "--action", "keep", "--metric", "42", "--description", "baseline");
  assert.equal(r.code, 0, r.err);
  const records = readJsonl(dir);
  assert.equal(records.length, 2);
  const exp = records[1] as Record<string, unknown>;
  assert.equal(exp.run, 1);
  assert.equal(exp.status, "keep");
  assert.equal(exp.metric, 42);
  assert.equal(exp.segment, 0);
  assert.equal(typeof exp.commit, "string");
  assert.equal((exp.commit as string).length, 7);
  assert.equal(exp.iterationTokens, null);
  assert.equal("asi" in exp, false, "asi should be omitted when empty");
});

test("re-init bumps segment", () => {
  const dir = mkTempRepo();
  cli(dir, "init", "--name", "t4", "--metric-name", "x", "--direction", "lower");
  cli(dir, "log", "--action", "keep", "--metric", "42", "--description", "r1");
  cli(dir, "init", "--name", "t4-v2", "--metric-name", "y", "--direction", "higher");
  cli(dir, "log", "--action", "keep", "--metric", "100", "--description", "r2");
  const records = readJsonl(dir);
  const experiments = records.filter((r: any) => r.type !== "config") as any[];
  assert.equal(experiments.length, 2);
  assert.equal(experiments[0].segment, 0);
  assert.equal(experiments[1].segment, 1);
});

test("discard reverts non-protected changes", () => {
  const dir = mkTempRepo();
  fs.writeFileSync(path.join(dir, "code.txt"), "baseline\n");
  spawnSync("git", ["add", "-A"], { cwd: dir });
  spawnSync("git", ["commit", "-qm", "add code"], { cwd: dir });
  cli(dir, "init", "--name", "t5", "--metric-name", "x", "--direction", "lower");
  fs.writeFileSync(path.join(dir, "code.txt"), "experimental\n");
  cli(dir, "log", "--action", "discard", "--metric", "99", "--description", "worse");
  assert.equal(fs.readFileSync(path.join(dir, "code.txt"), "utf-8"), "baseline\n");
});

test("protected files preserved on discard", () => {
  const dir = mkTempRepo();
  cli(dir, "init", "--name", "t6", "--metric-name", "x", "--direction", "lower");
  // autoresearch.sh is protected; modifications should survive discard
  fs.appendFileSync(path.join(dir, "autoresearch.sh"), "# new comment\n");
  cli(dir, "log", "--action", "discard", "--metric", "99", "--description", "worse");
  const content = fs.readFileSync(path.join(dir, "autoresearch.sh"), "utf-8");
  assert.match(content, /# new comment/);
});

test("secondary metric consistency enforced", () => {
  const dir = mkTempRepo();
  cli(dir, "init", "--name", "t7", "--metric-name", "x", "--direction", "lower");
  cli(dir, "log", "--action", "keep", "--metric", "42", "--description", "r1", "--metrics", "mem_kb=100");
  // Second run missing mem_kb should fail
  const r = cli(dir, "log", "--action", "keep", "--metric", "40", "--description", "r2");
  assert.notEqual(r.code, 0);
  assert.match(r.err, /missing secondary metrics.*mem_kb/);
});
