# Rubik's Cube Solver

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/hitomiinaraa/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/hitomiinaraa/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

Entry for the make.fun bounty [Build the best Rubik's Cube solver, 6 December 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206).

The solver builds its cube model from 3D geometry: cubie positions are coordinate triples, face turns are layer rotations, and the move tables come from rotating labelled cubies and reading back where each piece lands. Search runs in two phases over cubie coordinates (corner twist, edge flip, UD-slice placement, then the three permutations), with pruning tables generated at startup by breadth-first search. Phase-1 solutions are enumerated in order of growing length and each one gets a bounded phase-2 search, so the kept answer is the shortest total found within a fixed node budget. The budget counts search nodes only, never time, which keeps the output byte-identical between runs.

## Run it

Node 22 runs `main.ts` directly. With the default mounts it reads `/input/<id>/cube.txt` and writes `/output/<id>/solution.txt`:

```sh
node main.ts
```

For a local run against another directory pair, point the environment variables at them:

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```
