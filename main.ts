// Nonogram solver for make.fun's "Build the best nonogram solver, 2 December 2026" bounty.
//
// Approach: exact line solving by forward/backward feasibility DP over each row and
// column, iterated to a fixed point through a dirty queue that only re-checks lines
// crossing a cell that actually changed; on top of that, single-cell probing —
// tentatively setting each unknown cell to filled and to empty and propagating —
// which forces every cell whose one value contradicts. Probing repeats until no
// cell is forced, then depth-first search branches on a cell of the tightest line
// (least slack) and re-probes after every guess. Large puzzles (over 50 a side)
// stall single-cell probing almost completely — on the practice set two probe
// rounds force 1 cell of 4026 — so they get only a cheap attempt and the budget
// goes to the puzzles exact search can finish. All budgets are deterministic
// counts of nodes and trial propagations (never the wall clock), so two executions
// of the program produce byte-identical output.
//
// Input:  /input/<id>/puzzle.txt — "<width> <height>", then one clue line per row,
//         then one per column; an empty clue is "0".
// Output: /output/<id>/solution.txt — one line per row of '#' / '.' characters.
//
// Usage: node main.ts (Node 22; no dependencies)
//   MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override /input and /output.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const EMPTY = 1;
const FILLED = 2;

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
  /** Slack (free cells) of each row and column clue, precomputed for branching. */
  rowSlack: number[];
  colSlack: number[];
}

/** Scratch tables reused across line solves of one puzzle. */
interface Workspace {
  pref: Uint8Array;
  suff: Uint8Array;
  emptyPref: Int32Array;
  stride: number;
}

function makeWorkspace(maxN: number, maxK: number): Workspace {
  const stride = maxK + 1;
  const size = (maxN + 1) * stride;
  return {
    pref: new Uint8Array(size),
    suff: new Uint8Array(size),
    emptyPref: new Int32Array(maxN + 1),
    stride,
  };
}

function slackOf(len: number, clue: number[]): number {
  let sum = 0;
  for (const c of clue) sum += c;
  return len - sum - Math.max(0, clue.length - 1);
}

function parsePuzzle(text: string): Puzzle {
  const lines = text.split('\n');
  const first = lines[0].trim().split(/\s+/);
  const width = Number(first[0]);
  const height = Number(first[1]);
  const clue = (line: string): number[] => {
    const t = line.trim();
    if (t === '' || t === '0') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows: number[][] = [];
  const cols: number[][] = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y] ?? '0'));
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x] ?? '0'));
  return {
    width,
    height,
    rows,
    cols,
    rowSlack: rows.map((c) => slackOf(width, c)),
    colSlack: cols.map((c) => slackOf(height, c)),
  };
}

/**
 * Fill the feasibility tables for one line:
 *   pref[i][j] — the first j blocks fit inside the first i cells;
 *   suff[i][j] — blocks j..k-1 fit inside cells i..n-1.
 * Returns false when no placement of the clue fits the known cells.
 */
function lineTables(cells: Int8Array, clue: number[], ws: Workspace): boolean {
  const n = cells.length;
  const k = clue.length;
  const stride = ws.stride;
  const { pref, suff, emptyPref } = ws;
  for (let i = 0; i < n; i++) emptyPref[i + 1] = emptyPref[i] + (cells[i] === EMPTY ? 1 : 0);
  pref.fill(0, 0, (n + 1) * stride);
  pref[0] = 1;
  for (let i = 1; i <= n; i++) {
    for (let j = 0; j <= k; j++) {
      let ok = 0;
      if (cells[i - 1] !== FILLED && pref[(i - 1) * stride + j]) ok = 1;
      if (j > 0) {
        const c = clue[j - 1];
        if (i >= c && emptyPref[i] - emptyPref[i - c] === 0) {
          if (i - c === 0) {
            if (j - 1 === 0) ok = 1;
          } else if (cells[i - c - 1] !== FILLED && pref[(i - c - 1) * stride + j - 1]) {
            ok = 1;
          }
        }
      }
      pref[i * stride + j] = ok;
    }
  }
  suff.fill(0, 0, (n + 1) * stride);
  suff[n * stride + k] = 1;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = k; j >= 0; j--) {
      let ok = 0;
      if (cells[i] !== FILLED && suff[(i + 1) * stride + j]) ok = 1;
      if (j < k) {
        const c = clue[j];
        if (i + c <= n && emptyPref[i + c] - emptyPref[i] === 0) {
          if (i + c === n) {
            if (j + 1 === k) ok = 1;
          } else if (cells[i + c] !== FILLED && suff[(i + c + 1) * stride + j + 1]) {
            ok = 1;
          }
        }
      }
      suff[i * stride + j] = ok;
    }
  }
  return pref[n * stride + k] === 1;
}

/**
 * Solve one line in place. Returns -1 on contradiction, 0 when nothing changed,
 * 1 when at least one cell was forced. A cell is forced filled when every feasible
 * placement covers it and forced empty when no feasible placement covers it.
 */
function solveLine(cells: Int8Array, clue: number[], ws: Workspace): number {
  const n = cells.length;
  const k = clue.length;
  const stride = ws.stride;
  const { pref, suff, emptyPref } = ws;
  if (!lineTables(cells, clue, ws)) return -1;
  const blockFits = (start: number, len: number): boolean =>
    emptyPref[start + len] - emptyPref[start] === 0;
  let changed = 0;
  for (let i = 0; i < n; i++) {
    if (cells[i] !== UNKNOWN) continue;
    let canEmpty = false;
    for (let j = 0; j <= k; j++) {
      if (pref[i * stride + j] && suff[(i + 1) * stride + j]) {
        canEmpty = true;
        break;
      }
    }
    let canFill = false;
    for (let j = 0; j < k && !canFill; j++) {
      const c = clue[j];
      const lo = Math.max(0, i - c + 1);
      const hi = Math.min(i, n - c);
      for (let s = lo; s <= hi; s++) {
        if (!blockFits(s, c)) continue;
        const beforeOk =
          s === 0 ? j === 0 : cells[s - 1] !== FILLED && pref[(s - 1) * stride + j] === 1;
        if (!beforeOk) continue;
        const afterOk =
          s + c === n
            ? j + 1 === k
            : cells[s + c] !== FILLED && suff[(s + c + 1) * stride + j + 1] === 1;
        if (afterOk) {
          canFill = true;
          break;
        }
      }
    }
    if (!canEmpty && !canFill) return -1;
    if (canFill && !canEmpty) {
      cells[i] = FILLED;
      changed = 1;
    } else if (canEmpty && !canFill) {
      cells[i] = EMPTY;
      changed = 1;
    }
  }
  return changed;
}

interface Scratch {
  rowDirty: Uint8Array;
  colDirty: Uint8Array;
  rowStack: number[];
  colStack: number[];
  colBuf: Int8Array;
  colSnap: Int8Array;
  rowSnap: Int8Array;
  ws: Workspace;
}

/**
 * Propagate line solving over the grid until no line changes. The lines to start
 * from are those flagged in rowDirty / colDirty; every flag is cleared by the end.
 */
function propagate(grid: Int8Array, puzzle: Puzzle, s: Scratch): boolean {
  const { width, height } = puzzle;
  const { rowDirty, colDirty, rowStack, colStack, colBuf, colSnap, rowSnap, ws } = s;
  rowStack.length = 0;
  colStack.length = 0;
  for (let y = 0; y < height; y++) if (rowDirty[y]) rowStack.push(y);
  for (let x = 0; x < width; x++) if (colDirty[x]) colStack.push(x);
  while (rowStack.length > 0 || colStack.length > 0) {
    while (rowStack.length > 0) {
      const y = rowStack.pop() as number;
      rowDirty[y] = 0;
      const line = grid.subarray(y * width, (y + 1) * width);
      rowSnap.set(line);
      const r = solveLine(line, puzzle.rows[y], ws);
      if (r === -1) return false;
      if (r === 1) {
        for (let x = 0; x < width; x++) {
          if (line[x] !== rowSnap[x] && !colDirty[x]) {
            colDirty[x] = 1;
            colStack.push(x);
          }
        }
      }
    }
    while (colStack.length > 0) {
      const x = colStack.pop() as number;
      colDirty[x] = 0;
      for (let y = 0; y < height; y++) colBuf[y] = grid[y * width + x];
      colSnap.set(colBuf);
      const r = solveLine(colBuf, puzzle.cols[x], ws);
      if (r === -1) return false;
      if (r === 1) {
        for (let y = 0; y < height; y++) {
          if (colBuf[y] !== colSnap[y]) {
            grid[y * width + x] = colBuf[y];
            if (!rowDirty[y]) {
              rowDirty[y] = 1;
              rowStack.push(y);
            }
          }
        }
      }
    }
  }
  return true;
}

/** Seed the dirty sets with exactly one row and one column, then propagate. */
function propagateSeeded(grid: Int8Array, puzzle: Puzzle, s: Scratch, y: number, x: number): boolean {
  s.rowDirty.fill(0);
  s.colDirty.fill(0);
  s.rowDirty[y] = 1;
  s.colDirty[x] = 1;
  return propagate(grid, puzzle, s);
}

interface SearchState {
  nodes: number;
  nodeLimit: number;
  trials: number;
  trialLimit: number;
  aborted: boolean;
  probeOff: boolean;
}

/**
 * Does tentatively setting `cell` to `value` contradict the puzzle? The trial
 * runs on a copy, seeded with only the cell's row and column: the grid is at a
 * fixed point apart from the trial cell, so that is all that can be newly dirty.
 */
function trialContradicts(
  grid: Int8Array,
  puzzle: Puzzle,
  s: Scratch,
  cell: number,
  value: number,
): boolean {
  const y = (cell / puzzle.width) | 0;
  const x = cell % puzzle.width;
  const trial = new Int8Array(grid);
  trial[cell] = value;
  return !propagateSeeded(trial, puzzle, s, y, x);
}

/**
 * Single-cell probing to a fixed point: every unknown cell is tried both ways;
 * a value that contradicts forces the other value. Returns false when the grid
 * is contradictory. Probing only ever forces cells, so it is sound: a forced
 * cell holds in every solution of the current grid.
 */
function probe(grid: Int8Array, puzzle: Puzzle, state: SearchState, s: Scratch): boolean {
  const { width } = puzzle;
  while (true) {
    if (state.probeOff) return true;
    let forced = 0;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (state.trials >= state.trialLimit) {
        state.probeOff = true;
        return true;
      }
      state.trials++;
      if (trialContradicts(grid, puzzle, s, cell, FILLED)) {
        grid[cell] = EMPTY;
        forced++;
        const y = (cell / width) | 0;
        if (!propagateSeeded(grid, puzzle, s, y, cell % width)) return false;
        continue;
      }
      if (state.trials >= state.trialLimit) {
        state.probeOff = true;
        return true;
      }
      state.trials++;
      if (trialContradicts(grid, puzzle, s, cell, EMPTY)) {
        grid[cell] = FILLED;
        forced++;
        const y = (cell / width) | 0;
        if (!propagateSeeded(grid, puzzle, s, y, cell % width)) return false;
      }
    }
    s.rowDirty.fill(1);
    s.colDirty.fill(1);
    if (!propagate(grid, puzzle, s)) return false;
    if (forced === 0) return true;
  }
}

/** First unknown cell of the unsolved line with the least slack, or -1. */
function pickBranchCell(grid: Int8Array, puzzle: Puzzle): number {
  const { width, height } = puzzle;
  let bestCell = -1;
  let bestSlack = Infinity;
  for (let y = 0; y < height; y++) {
    if (puzzle.rowSlack[y] >= bestSlack) continue;
    for (let x = 0; x < width; x++) {
      if (grid[y * width + x] === UNKNOWN) {
        bestSlack = puzzle.rowSlack[y];
        bestCell = y * width + x;
        break;
      }
    }
  }
  for (let x = 0; x < width; x++) {
    if (puzzle.colSlack[x] >= bestSlack) continue;
    for (let y = 0; y < height; y++) {
      if (grid[y * width + x] === UNKNOWN) {
        bestSlack = puzzle.colSlack[x];
        bestCell = y * width + x;
        break;
      }
    }
  }
  return bestCell;
}

function search(grid: Int8Array, puzzle: Puzzle, state: SearchState, s: Scratch): boolean {
  if (state.aborted) return false;
  s.rowDirty.fill(1);
  s.colDirty.fill(1);
  if (!propagate(grid, puzzle, s)) return false;
  if (!probe(grid, puzzle, state, s)) return false;
  const cell = pickBranchCell(grid, puzzle);
  if (cell < 0) return true;
  state.nodes++;
  if (state.nodes > state.nodeLimit) {
    state.aborted = true;
    return false;
  }
  for (const value of [FILLED, EMPTY]) {
    const next = new Int8Array(grid);
    next[cell] = value;
    if (search(next, puzzle, state, s)) {
      grid.set(next);
      return true;
    }
    if (state.aborted) return false;
  }
  return false;
}

function solvePuzzle(puzzle: Puzzle): { grid: Int8Array; solved: boolean; nodes: number; trials: number; aborted: boolean } {
  const { width, height } = puzzle;
  const grid = new Int8Array(width * height);
  let maxK = 0;
  for (const c of puzzle.rows) maxK = Math.max(maxK, c.length);
  for (const c of puzzle.cols) maxK = Math.max(maxK, c.length);
  const maxN = Math.max(width, height);
  // Deterministic work budgets: scale with puzzle size, never with the clock.
  // Large puzzles (over 50 a side) stall single-cell probing almost completely
  // (practice i007: two probe rounds force 1 cell of 4026), so they get only a
  // cheap attempt; the budget goes to the puzzles exact search can finish.
  const large = Math.max(width, height) > 50;
  const state: SearchState = {
    nodes: 0,
    nodeLimit: large ? 60 : 600,
    trials: 0,
    trialLimit: large ? 3000 : 50000,
    aborted: false,
    probeOff: false,
  };
  const s: Scratch = {
    rowDirty: new Uint8Array(height),
    colDirty: new Uint8Array(width),
    rowStack: [] as number[],
    colStack: [] as number[],
    colBuf: new Int8Array(height),
    colSnap: new Int8Array(height),
    rowSnap: new Int8Array(width),
    ws: makeWorkspace(maxN, maxK),
  };
  const solved = search(grid, puzzle, state, s);
  return { grid, solved, nodes: state.nodes, trials: state.trials, aborted: state.aborted };
}

function gridText(grid: Int8Array, width: number, height: number): string {
  const out: string[] = [];
  for (let y = 0; y < height; y++) {
    let row = '';
    for (let x = 0; x < width; x++) row += grid[y * width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(INPUT_DIR).sort()) {
  const puzzle = parsePuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8'));
  const { grid, solved, nodes, trials, aborted } = solvePuzzle(puzzle);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), gridText(grid, puzzle.width, puzzle.height));
  process.stderr.write(`${id}: ${puzzle.width}x${puzzle.height} solved=${solved} nodes=${nodes} trials=${trials} aborted=${aborted}\n`);
}
