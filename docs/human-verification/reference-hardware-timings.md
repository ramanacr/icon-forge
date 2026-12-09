# Reference-hardware performance timings

Closes the deferral "performance timings on reference hardware" (`docs/IMPLEMENTATION_STATUS.md`, Phase 8 assessment; `docs/REMAINING_WORK_PLAN.md`, deferrals table). Every budget row already has an automated check that passes in the development container (WU-36, zero waivers); what is missing is a run on the specified machine.

## Reference hardware (from `icon-platform-engineering/implementation/BROWSER_AND_PERFORMANCE_BUDGETS.md`)

> Reference hardware: mainstream 4-core laptop, 8 GB RAM; measured p95 in Chromium, smoke-checked in Firefox/WebKit.

Use a real laptop (not a VM or CI runner) with 4 physical or logical-class cores and 8 GB RAM, a few years old and mid-range. A 4-core/8-thread or 4-core/4-thread machine qualifies. Windows 11 is the project's available test environment. Record the exact model, CPU, RAM, OS and browser versions.

## Budgets under test (do not edit)

Values live in `tests/performance/budgets.ts` (`BUDGET`, `TOLERANCE = 1.1`) and in the table of `BROWSER_AND_PERFORMANCE_BUDGETS.md`; `tests/performance/coverage.test.ts` keeps them in step. The gates are the budget plus 10 percent, enforced in **Chromium only**; Firefox and WebKit run the same scenarios and assert only correctness.

| Row | Budget | Enforcing test |
| --- | --- | --- |
| Cold shell interactive | 2.5 s | `tests/performance/budgets.pw.ts` |
| Open 100-icon project | 1.0 s | `tests/performance/phase0.pw.ts` |
| Transform frames (225-shape scene) | 60 fps, never below 30 | `tests/web/m1.pw.ts` |
| Command apply and undo/redo | 50 ms | `tests/performance/phase0.pw.ts` |
| `set.applyStyle` dry run, 100 icons | 500 ms | `tests/performance/batch.pw.ts` |
| Validate 500 icons | 2 s | `tests/performance/batch.pw.ts` |
| Compile 100 simple SVGs | 2 s | `tests/performance/budgets.pw.ts` |
| Rasterize one 512 px icon | 250 ms | `tests/raster/s04.pw.ts` |
| Outline one stroked icon | 15 ms | `tests/outline/s03.pw.ts` |
| Font build, 200 glyphs | 3 s | `tests/font/s05.pw.ts` |
| Import 2 MB SVG | 300 ms parse | `tests/import/s07.pw.ts` |
| Autosave flush | 30 ms | `tests/performance/budgets.pw.ts` |
| Memory, 500 icons; live thumbnails | 350 MB; 300 | `tests/performance/budgets.pw.ts` |

## Run it (one command after setup)

Setup (once; Node 24 and pnpm 11.19.0 via `corepack enable`):

```bash
git clone <repo> && cd icon-forge && git checkout <commit to confirm>
pnpm install --frozen-lockfile
pnpm exec playwright install chromium firefox webkit
pnpm --filter @iconforge/cli build
pnpm --filter @iconforge/web build
```

Prepare the machine: plugged in, power mode "Best performance", battery saver off, no other heavy applications, browsers other than the test ones closed, antivirus scans idle, room-temperature laptop (let it cool after the build). Do not touch the machine while the suite runs (about 10 to 25 minutes).

Then run:

```bash
pnpm perf:report -- --label "Dell Latitude 5420, i5-1135G7 4C/8T, 8 GB, Windows 11 23H2, plugged in, best performance"
```

`scripts/run-perf-report.mjs` is a thin wrapper over the existing suite (`playwright test --grep @perf --workers=1 --reporter=json`, the same invocation as the CI `perf` job and `pnpm test:perf`) for Chromium, Firefox and WebKit. Options: `--projects chromium` for a Chromium-only run, `--out <dir>` (default `perf-results/`, git-ignored). It writes:

- `perf-results/perf-<timestamp>.json`: machine (OS, CPU model, cores, RAM, Node), commit and dirty flag, Playwright version, every budget and its enforced limit, and for each test the status, duration and `metric` annotations (measured samples and p95 where the test records them);
- `perf-results/perf-<timestamp>.md`: the same as a table;
- `perf-results/raw-<timestamp>.json`: the unprocessed Playwright report.

The exit code is non-zero if any test failed. Run it **three times** (cool-down between runs) and keep all three.

## Pass criteria

- Chromium: every `@perf` test passes in all three runs. A test that fails in one run and passes in the others is recorded as noise and investigated before sign-off; one that fails in more than one run is a real finding.
- Firefox and WebKit: all tests pass (correctness smoke).
- The commit is the release candidate and the working tree is clean (`dirty: false`).

## Submit the result

1. Create `docs/human-verification/results/perf-<date>-<short machine name>/` and copy the three `perf-*.json` and `perf-*.md` files into it (not the `raw-*` files unless asked).
2. Open a pull request (or send the folder to the maintainers) titled "Reference-hardware timings <date>".
3. In `docs/IMPLEMENTATION_STATUS.md` add a dated section "Reference-hardware timings (YYYY-MM-DD)" with the machine, commit, the Chromium numbers for each budget row from the three runs, and a link to the folder. Then remove "performance timings on reference hardware" from the remaining items in the summary and from the Phase 8 verdict, and mention the date in `docs/BLOCKERS.md`.
4. If a budget fails on reference hardware, do not edit `BUDGET` or `TOLERANCE`. File the failing row, the three measurements and the machine description as an issue; a waiver needs a performance-waiver ADR under `docs/adr/` as required by `BROWSER_AND_PERFORMANCE_BUDGETS.md`.
