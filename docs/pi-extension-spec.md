# Pi extension behavior spec (extracted for CLI port)

Source: `~/.pi/agent/git/github.com/davebcn87/pi-autoresearch/extensions/pi-autoresearch/index.ts`

This document captures the on-disk state formats and behaviors we need the
CLI to reproduce exactly so Pi and the CLI can interoperate on the same
experiment session.

## File layout

All files live in `resolveWorkDir(cwd)`:

- If `autoresearch.config.json` in cwd has `workingDir`, use that (absolute or
  relative to cwd). The config file itself always stays in cwd.
- Otherwise, cwd.

Files touched:
- `autoresearch.jsonl` — append-only log of config + experiments
- `autoresearch.md` — agent-editable session plan (CLI does not write)
- `autoresearch.sh` — benchmark script (CLI runs it)
- `autoresearch.checks.sh` — optional tests/types (CLI runs after passing)
- `autoresearch.ideas.md` — optional ideas backlog (CLI preserves on revert)
- `autoresearch.config.json` — optional `{workingDir?, maxIterations?}`

## JSONL record shapes

### Config line (from `init_experiment`)

```json
{"type":"config","name":"...","metricName":"...","metricUnit":"...","bestDirection":"lower"}
```

Fields:
- `type`: always `"config"`
- `name`: session name
- `metricName`: primary metric name (e.g., `total_us`)
- `metricUnit`: unit string (`µs`, `ms`, `s`, `kb`, `mb`, or `""`)
- `bestDirection`: `"lower"` or `"higher"`

Written on first init (creates file) or appended on re-init (segment bump).

### Experiment line (from `log_experiment`)

```json
{"run":N,"commit":"abc1234","metric":123.45,"metrics":{"mem_kb":512},"status":"keep","description":"tried X","timestamp":1713456789000,"segment":0,"confidence":2.3,"iterationTokens":4200,"asi":{"hypothesis":"..."}}
```

Fields:
- `run`: 1-indexed total experiment count (across all segments)
- `commit`: short git SHA (7 chars), updated to new SHA after successful commit on keep
- `metric`: primary metric value (number)
- `metrics`: object of secondary metrics `{name: value}`
- `status`: `"keep"` | `"discard"` | `"crash"` | `"checks_failed"`
- `description`: human-readable 1-line summary
- `timestamp`: `Date.now()` (ms epoch)
- `segment`: 0-indexed segment number (bumps on re-init)
- `confidence`: multiplier vs noise floor, null until enough data
- `iterationTokens`: Pi context-window tracking (CLI writes null)
- `asi`: free-form agent diagnostics, OMITTED if empty (not null, omitted)

## Behaviors

### `init`

1. Validate cwd exists.
2. Read `autoresearch.config.json` if present for `maxIterations`.
3. If `autoresearch.jsonl` exists, bump `currentSegment`. Otherwise segment = 0.
4. Append config line to jsonl (create file if missing).
5. Return human-readable summary.

### `run`

1. Validate cwd.
2. If max iterations hit, refuse.
3. If `autoresearch.sh` exists, enforce command is `bash autoresearch.sh` or
   `./autoresearch.sh` (CLI convention: always run `./autoresearch.sh`, no
   flag to customize).
4. Spawn `bash -c "<command>"` in workDir. Detached, stdio ignore/pipe/pipe.
5. Capture stdout+stderr combined. Apply timeout (default 600s).
6. On close:
   - Compute `durationSeconds = (Date.now() - t0) / 1000`
   - `passed = exitCode === 0 && !timedOut`
   - Parse `METRIC name=value` lines from combined output into a map.
7. If passed and `autoresearch.checks.sh` exists, run it with separate timeout
   (default 300s). `checksPass = exitCode === 0`.
8. Output truncation for CLI: last 10 lines or 4KB, whichever hits first.
   Save full to tempfile if overflow.
9. Print summary: command, duration, exitCode, status (passed/failed/timed out),
   parsed METRIC values, checks result.

### `log`

1. Validate cwd.
2. Refuse `keep` if last run's checks failed.
3. Validate secondary-metrics consistency:
   - All previously-tracked names must be present in new run.
   - New names require `--force` flag.
4. Auto-register new secondary metric units from name suffix:
   `_ms→ms`, `_s/_sec→s`, `_kb→kb`, `_mb→mb`, `µs suffix→µs`.
5. Baseline = first run in current segment.
6. Compute confidence score.
7. Append experiment line to jsonl.
8. **On keep:**
   - `git add -A`
   - `git diff --cached --quiet` → if nothing staged, skip.
   - `git commit -m "<description>\n\nResult: <JSON trailer>"`
     - Trailer JSON: `{"status":"keep","<metricName>":value,<secondary>...}`
   - `git rev-parse --short=7 HEAD` → update `experiment.commit` to new SHA.
9. **On discard / crash / checks_failed:**
   - Stage protected files: `git add "<path>"` for each of
     `autoresearch.{jsonl,md,ideas.md,sh,checks.sh}` (with `|| true`).
   - `git checkout -- .`
   - `git clean -fd`
   - This reverts experimental code changes but keeps autoresearch session files.

## Constants to match

```
EXPERIMENT_MAX_LINES = 10
EXPERIMENT_MAX_BYTES = 4 * 1024 = 4096
DEFAULT_TIMEOUT_SECONDS = 600  (run)
DEFAULT_CHECKS_TIMEOUT_SECONDS = 300  (checks)
```

## Confidence score

Formula lives in `computeConfidence` at line 417 of index.ts. Summary from the
skill prose: best improvement as multiple of session noise floor. Needs 3+ runs
to produce a value. Exact formula to be extracted in Phase 4 (metrics.ts).

## What the CLI does NOT reproduce

- Pi widget/dashboard updates (`ctx.ui.*`)
- Context-window tracking (`iterationTokens` is always null in CLI output)
- Interactive dashboard HTTP server
- TUI rendering / color themes
- Session manager / branch history
- `before_agent_start` context injection
- Aborts (CLI exits nonzero; Pi has richer abort semantics)

These are UX features of the Pi harness. The CLI is headless by design. Other
harnesses (Claude Code, Codex) read the output from stdout and reason about it.

## Design note

The CLI is not an adapter or wrapper. It's a parallel implementation that
shares the state format. Pi and the CLI can be used against the same
experiment session in alternation (e.g., start in Pi, continue from Claude Code
via CLI, verify both agree on state).

Format compatibility is the only contract. Both sides write jsonl lines the
other can read. That's the interop surface.
