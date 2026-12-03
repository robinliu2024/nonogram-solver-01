# Nonogram solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/robinliu2024/nonogram-solver-01/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/robinliu2024/nonogram-solver-01/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram solver in a single TypeScript file, built for the make.fun bounty
[nonogram-solver-01-run-20261202](https://make.fun/bounty/nonogram-solver-01-run-20261202).
One run answers 10 nonogram instances: `main.ts` reads `puzzle.txt` files
from `MAKEFUN_INPUT_DIR` (default `/input`) and writes `solution.txt` files
to `MAKEFUN_OUTPUT_DIR` (default `/output`).

## How it solves

Written from scratch (standard nonogram solving, no dependencies):

- **Exact line solving**: for each row/column, a forward/backward DP over
  the clue blocks computes every cell forced filled or forced empty across
  all placements consistent with the cells known so far.
- **Constraint propagation** to a fixed point over all rows and columns,
  driven by dirty-line worklists.
- **Probing**: at a fixed point, try each unknown cell both ways with
  propagation; a value that contradicts forces the other value. Cells are
  tried most-constrained first (lowest row-plus-column unknown count),
  which matters: on the practice set's 44×43 puzzle it cuts the work from
  ~1.7M to ~240k line solves.
- **Deterministic depth-first search** when probing stalls, branching on a
  single cell of the line with the fewest unknown cells.

All budgets are counted in line solves (never a wall clock), so two runs
write byte-identical output. Node 22, standard library only, no network,
no clock.

## Practice results

On the kit's practice set (10 puzzles, i001 22×17 to i010 65×68) the solver
finishes the 6 smaller puzzles (up to 44×43) and leaves the 4 largest
(60–70 a side) unsolved within its fixed work budget — 600,000 of
1,000,000 points, in about 20 s locally (grade-local: two executions
20.5 s / 20.3 s, byte-identical regrade). The large random puzzles are
barely constrained by line solving alone (propagation fills only a handful
of cells), so exact search cannot finish them in the time allowed.

## Run it

```sh
node main.ts
```

With `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` set to the puzzle and
output directories (defaults `/input` and `/output`). Each puzzle is a
`puzzle.txt` (`<width> <height>`, then row clues, then column clues);
each answer is a `solution.txt` (one line per row, `#` filled, `.` empty).
