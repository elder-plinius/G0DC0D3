# G0DC0D3 Harness Benchmarks

Deterministic offline suites measuring controller durability, fault recovery, tool/sandbox isolation, and overseer self-optimization using scripted providers, real file operations, SQLite persistence, and independent fixture probes.

> Scripted repairs are known implementations used to verify controller mechanics. Their success does **not** measure live model coding quality.

## Commands

```sh
# Full test suite (includes adversarial harness cases)
npm test

# Scripted adversarial benchmark (JSON on stdout, progress on stderr)
npm run bench -- --output /tmp/g0dc0d3-bench-out

# Self-optimization & Overseer eval scoreboard (10/10)
npm run bench:self-opt

# End-to-end offline smoke suite
npm run smoke
```

## Long-form grading

For a reviewed suite and configured providers, use `npm run bench:godmode -- --suite cases.json --providers candidate-id --grader judge-id`. The suite's verification commands execute locally. Only run suites whose commands and inputs you trust.

Use distinct provider IDs for candidates and the judge. With automatic selection the runner reserves the last fallback as judge when possible. When you specify `--providers`, pass `--grader` to opt in to a separate judge. With no independent judge it records checks only. Two IDs can still refer to the same underlying model. Use `--skip-grade` for a checks-only run.

Give each criterion a unique name. The judge sees the original prompt, required files, check results and bounded excerpts. The runner requires one integer from 1 to 5 per criterion and computes the mean. A pass requires a mean of at least 4, a finished turn, every exact relative path and every verification command exiting successfully. Owner-review handoffs count as finished only for `UNREGISTERED_ACCEPTANCE`. Invalid or unavailable grades have null scores and verdicts. Count these separately when comparing runs. The report records `requirementsMet`, missing files, candidate `durationMs` and `gradingMs`.
