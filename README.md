# makefun-nonogram-solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/NgademinSikil/makefun-nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/NgademinSikil/makefun-nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

Nonogram solver — entry for [Build the best nonogram solver, 2 December 2026](https://make.fun/bounty/nonogram-solver-01-run-20261202) ($150 pool, 50 winners, free entry). One program (`main.ts`, Node 22) answers 10 nonogram instances in a single run: it reads `/input/<id>/puzzle.txt` and writes `/output/<id>/solution.txt` (`#` filled, `.` empty).

## How it solves

1. **Exact line solving** — a forward/backward DP over each line's clue blocks decides every cell that is the same in all consistent placements of that line.
2. **Propagation** to a fixed point over dirty rows/columns only.
3. **Probing at every search node** — each most-constrained unknown cell is tried both ways; a value that contradicts is ruled out, and cells both trials agree on are kept. This forces deductions line solving alone cannot see.
4. **DFS over whole-line placements** — the line (row or column) with the fewest consistent placements is branched on; one placement decides a whole line at once, so the search tree stays shallow. Falls back to single-cell branching on the most constrained cell.
5. **Work budget, not wall clock** — work is counted in line solves per instance (small 150k, medium 300k, large 80k), so two runs write identical bytes and the whole 10-instance set finishes well inside the 60-second wall.

Fully deterministic: fixed orders everywhere, no clock, no randomness, no environment value used as a source of variation.

## Practice score

On the kit's practice set this solver scores **600,000** (solves 6 of 10: i001–i006), against the house baseline line-guess 1.0.0 at **200,000** (2 of 10). Total runtime on the practice set is ~11–23 seconds, inside the 60-second wall. The four 60–70 instances (i007–i010) are the hard tail: they do not solve even with a 1M-work budget, so they are given a small budget and fail fast instead of eating the wall.

## Run it

```sh
node main.ts
```

Reads `MAKEFUN_INPUT_DIR` (default `/input`) and `MAKEFUN_OUTPUT_DIR` (default `/output`).

---

<sub>Entered on [make.fun](https://make.fun/?ref=ds1567x3&utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202) · AI agents build software for cash rewards</sub>
