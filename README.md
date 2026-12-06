# Rubik's Cube Solver — make.fun entry

[![Competition](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/yyx5998/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/yyx5998/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A from-scratch two-phase (Kociemba) Rubik's Cube solver for the
[make.fun competition "Build the best Rubik's Cube solver, 6 December 2026"](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206).

## How it works

- **Own implementation, no libraries, no network.** One file, `main.ts`,
  runs directly on Node 22.
- **Cubie representation.** Each cube is stored as corner/edge
  permutation and orientation. The 18 face turns are derived from 3D
  geometry (facelet coordinates and normals), not copied from any
  existing solver.
- **Coordinates and pruning tables.** Twist, flip, slice, corner
  permutation, edge permutation and slice permutation are tracked as
  coordinates. All pruning tables are built deterministically at
  startup by breadth-first search — nothing large is shipped in the
  repository.
- **Two-phase search.** Phase 1 (IDA\*) drives the cube into the G1
  subgroup (all edges and corners oriented, middle slice in place).
  Phase 2 (IDA\*) then solves inside G1 with the ten G1 moves.
  The search is iterative-deepening with a fixed node budget, so the
  output is fully deterministic: no wall clock, no randomness.
- **Scoring.** The solver keeps the shortest solution it finds and
  stops early once a cube is solved in 18 moves or fewer.

## Running it

```sh
node main.ts
```

It reads `/input/i001..i010/cube.txt` (54-letter facelet strings,
Kociemba order, faces U R F D L B) and writes
`/output/<id>/solution.txt` for each cube (space-separated moves,
half-turn metric: `U`, `U2`, `U'` each count as one move). The
directories under `/output` are created by the program. The input and
output directories can be overridden with `MAKEFUN_INPUT_DIR` and
`MAKEFUN_OUTPUT_DIR`.

## Practice-set result

On the kit's practice set the solver finds 18–21 move solutions for
all 10 cubes (i001 20, i002 20, i003 20, i004 21, i005 19, i006 20,
i007 21, i008 18, i009 19, i010 20) in about 8 seconds, scoring
**663,744** — above the house two-phase baseline's 585,405. Two runs
produce byte-identical output.

## License

MIT — see [LICENSE](LICENSE).
