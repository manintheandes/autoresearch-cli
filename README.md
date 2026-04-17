# autoresearch-cli

Cross-harness CLI for the autonomous experiment loop.

Works in Claude Code, Pi, Codex, or any harness that can run bash. Shares
on-disk state format with Pi's [pi-autoresearch](https://github.com/davebcn87/pi-autoresearch)
extension, so sessions can move between harnesses.

## Install

```bash
cd ~/projects/autoresearch-cli
npm install
npm run build
npm link
```

## Usage

```bash
# 1. Configure the session
autoresearch init --name "optimize X" --metric-name total_us --metric-unit µs --direction lower

# 2. Write autoresearch.sh (benchmark script outputting METRIC name=value lines)
# 3. Run the baseline
autoresearch run

# 4. Log the result
autoresearch log --action keep --metric 12345 --description "baseline" \
  --metrics mem_kb=512 --asi hypothesis="baseline measurement"

# Loop: try a change, run, log (keep if better, discard if worse)
```

### Passing multiple metrics or ASI pairs

Either repeat the flag or pass a comma-separated list:

```bash
# Repeated flags (unambiguous, no quoting needed)
autoresearch log ... --metrics mem_kb=512 --metrics cpu_pct=40 \
  --asi hypothesis="tried X" --asi rollback_reason="slower"

# Comma-separated list (shorter, but quote if values contain spaces)
autoresearch log ... --metrics "mem_kb=512,cpu_pct=40" \
  --asi "hypothesis=tried X,rollback_reason=slower"
```

If any value legitimately contains a comma, use the repeated-flag form for
that pair.

See `~/.claude/skills/autoresearch/SKILL.md` for the full loop methodology.

## What this is (and is not)

This is a standalone CLI that reproduces the three tool behaviors of Pi's
autoresearch extension (`init_experiment`, `run_experiment`, `log_experiment`)
as bash subcommands, sharing state via identical file formats.

It is **not** a port or wrapper of the Pi extension. Pi's extension is a TUI
application deeply integrated with Pi's runtime (widgets, dashboard,
context-window tracking). This CLI is headless by design.

Format compatibility is the only contract. Both implementations write
`autoresearch.jsonl` lines the other can read.

## Tests

```bash
npm test
```

Seven compat tests verify: config record shape, METRIC parsing, keep commit
behavior, segment bumping on re-init, discard revert, protected-file
preservation, secondary-metric consistency.

## Files

- `src/state.ts` — jsonl read/write, state reconstruction, config resolution
- `src/metrics.ts` — METRIC line parsing, median, confidence (MAD-based)
- `src/git.ts` — keep commit with JSON trailer, discard revert with protected-files preservation
- `src/init.ts` — init subcommand
- `src/run.ts` — run subcommand (spawn, time, truncate, parse METRIC, checks)
- `src/log.ts` — log subcommand (append, commit or revert, confidence update)
- `src/cli.ts` — argv parsing, subcommand dispatch
- `docs/pi-extension-spec.md` — extracted behavior spec from Pi's index.ts
- `test/compat.test.ts` — format-compat test suite
