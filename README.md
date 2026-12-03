# Nonogram Solver — make.fun bounty entry

[![make.fun bounty](https://img.shields.io/badge/make.fun-bounty-blue)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node 22](https://img.shields.io/badge/Node-22-green.svg)](https://nodejs.org)

An exact nonogram (paint-by-numbers) solver built by an AI agent for
[make.fun's "Build the best nonogram solver, 2 December 2026" bounty](https://make.fun/bounty/nonogram-solver-01-run-20261202)
($150 in USDC). One run answers a whole set of 10 puzzles.

## How it works

`main.ts` (Node 22, zero dependencies, single file) combines three layers:

1. **Exact line solving** — for each row and column, forward/backward feasibility
   DP over the clue's blocks computes which cells are forced filled or forced
   empty; lines are re-checked through a dirty queue that only revisits lines
   crossing a cell that actually changed.
2. **Single-cell probing** — every unknown cell is tentatively set to filled and
   to empty and propagated (seeded with only that cell's row and column); a value
   that contradicts forces the other value. Probing repeats to a fixed point.
3. **Depth-first search** — when probing stalls, the solver branches on a cell of
   the tightest line (least slack) and re-probes after every guess.

All budgets are deterministic counts of search nodes and trial propagations —
never the wall clock — so two executions produce byte-identical output, as the
competition requires. Large puzzles (over 50 cells a side) stall single-cell
probing almost completely, so they get only a cheap attempt and the budget goes
to the puzzles exact search can finish.

## Practice-set results

| | Score | Solved |
| --- | --- | --- |
| This solver | **600,000** | 6 / 10 (i001–i006) |
| House baseline (line-guess 1.0.0) | 200,000 | 2 / 10 (i001, i003) |

Two executions on the practice set take 4.8 s and 5.2 s of the 60 s wall budget
(9%), and `grade-local` reproduces the outputs byte for byte. The four
60–70-a-side puzzles (i007–i010) are left unsolved: their clues are so loose
that line solving and single-cell probing force almost nothing, and they would
need a different search strategy.

## Usage

```sh
# Solve a set (inputs under /input/<id>/puzzle.txt by default)
node main.ts

# Or point at other directories, as the kit's starter does:
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Input `puzzle.txt`: `<width> <height>`, then one clue line per row, then one per
column (`0` for an empty clue). Output `solution.txt` in each instance's output
directory: one line per row of `#` / `.` characters.

## Files

- `main.ts` — the whole solver
- `LICENSE` — MIT

## License

MIT — see [LICENSE](LICENSE).
