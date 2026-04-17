# autoresearch-cli: Plan

## Goal

Make `/autoresearch` usable from any coding harness (Pi, Claude Code, Codex,
anything that runs bash). Pi's extension stays untouched; this is a parallel
standalone CLI that shares the same on-disk state format.

## Constraint

Do not modify `~/.pi/agent/git/github.com/davebcn87/pi-autoresearch/`.
Pi's experience must remain identical.

## Architecture

Standalone Node/TypeScript CLI at `~/projects/autoresearch-cli/`.
Reads the Pi extension's `index.ts` as the behavior spec. Reproduces the three
tool handlers as subcommands. Shares state via identical file formats.

```
autoresearch-cli/
├── package.json         ← bin: autoresearch
├── tsconfig.json
├── src/
│   ├── cli.ts           ← entry point, argv parsing, subcommand dispatch
│   ├── init.ts          ← init_experiment behavior
│   ├── run.ts           ← run_experiment behavior (spawn, time, parse METRIC)
│   ├── log.ts           ← log_experiment behavior (keep/discard/crash)
│   ├── state.ts         ← autoresearch.jsonl read/write, config header, results
│   ├── metrics.ts       ← METRIC line parsing, median, confidence score
│   └── git.ts           ← commit on keep, revert on discard
└── test/
    └── compat.test.ts   ← format-compat tests against Pi's fixtures
```

## Invocation surface

- `autoresearch init --name X --metric-name Y --metric-unit Z --direction lower|higher`
- `autoresearch run --command "./autoresearch.sh" [--timeout-seconds N]`
- `autoresearch log --action keep|discard|crash|checks_failed --metric VALUE --description "..." [--asi KEY=VAL ...]`

Each writes a line to `autoresearch.jsonl` in the expected format. Output to stdout:
human-readable summary the agent can read and reason about.

## State files (identical to Pi)

Every file lives in cwd (or `workingDir` from `autoresearch.config.json`):

- `autoresearch.jsonl` ← config header + one JSON record per experiment
- `autoresearch.md`    ← session plan (read-only from CLI; user edits)
- `autoresearch.sh`    ← benchmark script (run by `autoresearch run`)
- `autoresearch.checks.sh` ← optional tests/types (run after passing benchmarks)
- `autoresearch.ideas.md`  ← optional ideas backlog
- `autoresearch.config.json` ← optional maxIterations, workingDir

## JSONL record shapes (to mirror exactly)

Need to confirm by reading Pi's handlers line-by-line. Expected:

- Config: `{type: "config", name, metricName, metricUnit, bestDirection}`
- Experiment: `{type: "experiment", runNumber, action, metric, secondaryMetrics, duration, description, asi, timestamp}` (fields to verify)

## Features NOT ported (Pi-specific)

- Dashboard widget (ctrl+x toggle)
- HTTP dashboard server (`autoresearch dashboard` URL)
- Context-window tracking and iteration-token budgeting
- TUI theme rendering
- Pi session manager integration
- `before_agent_start` context injection (that's Pi's agent loop, not ours)

These are Pi UX features. They don't affect the loop's correctness. Other
harnesses that don't have a UI won't miss them.

## Install

`npm link` during development. Later: `~/tools/bin/autoresearch` symlink or
publish to npm under a scoped name.

## Compatibility test (gate function)

Before shipping, a session that produces N experiments via the CLI must be
readable by Pi's extension with no errors. Reciprocally, a session started
in Pi must be resumable from the CLI without corruption. This is the
compat.test.ts suite.

## Phases

1. **Read Pi's three handlers completely.** Extract exact jsonl record shapes,
   git command sequences, METRIC parsing regex, confidence formula, median
   formula. Document in `docs/pi-extension-spec.md` inside this repo.
2. **Scaffold project.** package.json, tsconfig, bin entry. Trivial.
3. **Implement state.ts.** jsonl append/read, config header, experiment records.
   Unit tests against fixture files captured from Pi.
4. **Implement metrics.ts.** METRIC line parser, median, confidence.
5. **Implement git.ts.** keep = stage autoresearch files + commit; discard =
   `git checkout -- <tracked changes outside autoresearch files>`.
6. **Implement init.ts.** Writes config header. Handles re-init (new segment).
7. **Implement run.ts.** Spawns command, times it, captures output with the
   same 10-line / 4KB truncation Pi uses. Parses METRIC lines from stdout.
8. **Implement log.ts.** Appends experiment record. On keep: calls git.ts
   commit. On discard/crash/checks_failed: calls git.ts revert.
9. **Write compat.test.ts.** Generate fixtures from Pi for a tiny session,
   replay with CLI, diff the outputs.
10. **Install globally.** `npm link`, add to PATH.
11. **Port SKILL.md.** Copy from Pi's skills dir to `~/.claude/skills/autoresearch/`,
    rewrite tool invocations to CLI form.
12. **/verify**: run a real optimization loop from Claude Code on a tiny demo
    project, capture the Evaluation Pack.

## /verify plan for this work

- **Surface:** Node CLI
- **Playbook:** `~/.claude/skills/verify/references/python-cli.md` (closest fit;
  adapt for Node terminal pastes)
- **Artifacts:**
  - Terminal paste of `autoresearch init` creating fresh jsonl with config header
  - Terminal paste of `autoresearch run` executing a trivial benchmark
  - Terminal paste of `autoresearch log --action keep` auto-committing
  - `diff` between CLI-produced jsonl and Pi-produced jsonl for an identical
    tiny session, showing byte-for-byte compat
  - Compat test suite passing
- **Evaluation Pack:** `/tmp/verify-autoresearch-cli-mvp.html`

## Estimate

Honest scoping after reading the code:

- Phase 1 (spec extraction): 1 hour
- Phases 2-8 (implementation): 4-6 hours of focused work
- Phase 9 (compat tests): 1-2 hours
- Phases 10-12 (install, skill port, verify): 1 hour

Total: ~8 hours of focused work, probably split across two sessions.

## Open questions

1. Should the CLI match Pi's exact output formatting (emoji-prefixed status
   lines), or use plain CLI conventions? I lean plain; the skill prose
   describes behavior, not output format.
2. Should `autoresearch run` accept a command string (like Pi does via the
   tool param) or always run `./autoresearch.sh`? Latter is simpler and
   matches the skill convention.
3. npm or private? For now local only (`npm link`). Published later if useful.
