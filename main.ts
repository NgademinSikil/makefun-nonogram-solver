// Nonogram solver for make.fun bounty nonogram-solver-01-run-20261202.
// One program answers 10 nonogram instances: reads /input/<id>/puzzle.txt,
// writes /output/<id>/solution.txt. Deterministic, no clock, no randomness.
//
// Algorithm (all written from the puzzle definition, no copied code):
//   1. Exact line solving: forward/backward DP over the clue blocks decides
//      every cell that is the same in all consistent placements of its line.
//   2. Propagation to a fixed point over dirty rows/columns only.
//   3. Probing at every search node: each most-constrained unknown cell is
//      tried both ways; a value that contradicts is ruled out, and cells
//      both trials agree on are kept. This forces deductions line solving
//      alone cannot see.
//   4. DFS over whole-line placements: pick the line (row or column) with
//      the fewest consistent placements, branch on each placement. One
//      placement decides a whole line at once, so the search tree is shallow.
//   5. Fallback: single-cell branching on the most constrained cell.
// Work is bounded by a budget counted in line solves, so the run stays
// inside the grader's 60-second wall for the whole set.

import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = -1;
const EMPTY = 0;
const FILLED = 1;

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

type Grid = Int8Array; // length width*height, values UNKNOWN/EMPTY/FILLED
interface Budget { used: number; limit: number; }

// ---- shared scratch (all use is sequential, so shared buffers are safe) ----
// DP buffers grow as needed. Line buffers are fixed-size and NEVER
// reallocated, so a subarray view handed to solveLine stays valid even
// while the DP scratch grows mid-call. Lines are at most 70 long here.
const LINE_MAX = 128;
let scratchL = 0;
let scratchK = 0;
let emptyPre = new Int32Array(0);
let filledPre = new Int32Array(0);
let fwdBuf = new Uint8Array(0);
let bwdBuf = new Uint8Array(0);
let cntBuf = new Int32Array(0);
let canEmptyBuf = new Uint8Array(0);
let fillMarkBuf = new Int32Array(0);
const lineBuf = new Int8Array(LINE_MAX);
const lineOut = new Int8Array(LINE_MAX);
const rowBuf = new Int8Array(LINE_MAX);
const rowOut = new Int8Array(LINE_MAX);
const colBuf = new Int8Array(LINE_MAX);
const colOut = new Int8Array(LINE_MAX);

function ensureScratch(L: number, k: number): void {
  if (L > scratchL || k > scratchK) {
    scratchL = Math.max(scratchL, L);
    scratchK = Math.max(scratchK, k);
    emptyPre = new Int32Array(scratchL + 1);
    filledPre = new Int32Array(scratchL + 1);
    fwdBuf = new Uint8Array((scratchK + 1) * (scratchL + 1));
    bwdBuf = new Uint8Array((scratchK + 1) * (scratchL + 1));
    cntBuf = new Int32Array((scratchK + 1) * (scratchL + 1));
    canEmptyBuf = new Uint8Array(scratchL);
    fillMarkBuf = new Int32Array(scratchL + 1);
  }
}

const noEmptyRange = (a: number, b: number): boolean => emptyPre[b] - emptyPre[a] === 0;
const noFilledRange = (a: number, b: number): boolean => filledPre[b] - filledPre[a] === 0;

function fillPrefixes(line: Int8Array): void {
  const L = line.length;
  emptyPre[0] = 0;
  filledPre[0] = 0;
  for (let i = 0; i < L; i++) {
    emptyPre[i + 1] = emptyPre[i] + (line[i] === EMPTY ? 1 : 0);
    filledPre[i + 1] = filledPre[i] + (line[i] === FILLED ? 1 : 0);
  }
}

// ---- exact line DP ----
// Fills fwdBuf/bwdBuf (and the prefix counts) for a line + clue.
// fwd[j][i] = blocks 0..j-1 fit in cells [0,i); bwd[j][i] = blocks j.. fit in [i,L).
// Returns false when no placement is consistent with the line (contradiction).
function computeFwdBwd(line: Int8Array, clue: number[]): boolean {
  const L = line.length;
  const k = clue.length;
  ensureScratch(L, k);
  fillPrefixes(line);
  const w = L + 1;
  for (let i = 0; i <= L; i++) fwdBuf[i] = noFilledRange(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const row = j * w;
    const prev = (j - 1) * w;
    for (let i = 0; i <= L; i++) {
      let v = 0;
      if (i > 0 && line[i - 1] !== FILLED) v = fwdBuf[row + i - 1];
      if (i >= len && noEmptyRange(i - len, i)) {
        if (j === 1) { if (noFilledRange(0, i - len)) v = 1; }
        else if (i - len >= 1 && line[i - len - 1] !== FILLED && fwdBuf[prev + i - len - 1] === 1) v = 1;
      }
      fwdBuf[row + i] = v;
    }
  }
  if (fwdBuf[k * w + L] !== 1) return false;
  for (let i = 0; i <= L; i++) bwdBuf[k * w + i] = noFilledRange(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const row = j * w;
    const nxt = (j + 1) * w;
    for (let i = L; i >= 0; i--) {
      let v = 0;
      if (i < L && line[i] !== FILLED) v = bwdBuf[row + i + 1];
      if (i + len <= L && noEmptyRange(i, i + len)) {
        if (j === k - 1) { if (noFilledRange(i + len, L)) v = 1; }
        else if (i + len < L && line[i + len] !== FILLED && bwdBuf[nxt + i + len + 1] === 1) v = 1;
      }
      bwdBuf[row + i] = v;
    }
  }
  return true;
}

// Exact line solve: decides every cell that is the same in all consistent
// placements. Writes the full line into out. Returns 'contradiction' when no
// placement fits, 'changed' when a new cell was decided, else 'ok'.
//
// Deduction (the correct form): a cell can stay empty when some split of the
// blocks leaves it out; a cell is fillable when some actual placement of
// some block covers it (found by scanning real block starts and marking the
// cells they cover with a difference array). A cell that is neither fillable
// nor leaveable contradicts the line.
function solveLine(line: Int8Array, clue: number[], out: Int8Array): 'ok' | 'changed' | 'contradiction' {
  const L = line.length;
  const k = clue.length;
  if (!computeFwdBwd(line, clue)) return 'contradiction';
  const w = L + 1;
  // A cell can stay empty when some split of the blocks leaves it out.
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) {
      canEmptyBuf[c] = 0;
      continue;
    }
    let e = 0;
    for (let j = 0; j <= k; j++) {
      if (fwdBuf[j * w + c] === 1 && bwdBuf[j * w + c + 1] === 1) {
        e = 1;
        break;
      }
    }
    canEmptyBuf[c] = e;
  }
  // Mark every cell some valid placement of some block covers.
  for (let i = 0; i <= L; i++) fillMarkBuf[i] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (!noEmptyRange(s, s + len)) continue;
      const left = j === 0 ? fwdBuf[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwdBuf[j * w + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1 ? bwdBuf[k * w + e] === 1 : e < L && line[e] !== FILLED && bwdBuf[(j + 1) * w + e + 1] === 1;
      if (!right) continue;
      fillMarkBuf[s]++;
      fillMarkBuf[e]--;
    }
  }
  let changed = false;
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMarkBuf[c];
    const fillable = run > 0;
    const leaveable = canEmptyBuf[c] === 1;
    if (line[c] === EMPTY) {
      if (!leaveable) return 'contradiction';
      out[c] = EMPTY;
    } else if (line[c] === FILLED) {
      if (!fillable) return 'contradiction';
      out[c] = FILLED;
    } else {
      if (!fillable && !leaveable) return 'contradiction';
      if (fillable && leaveable) out[c] = UNKNOWN;
      else if (fillable) { out[c] = FILLED; changed = true; }
      else { out[c] = EMPTY; changed = true; }
    }
  }
  return changed ? 'changed' : 'ok';
}

// ---- placement counting / enumeration for one line ----
// Count consistent placements, capped at cap (avoids big numbers and bounds
// the work). Counting DP: cnt[j][i] = ways to place blocks 0..j-1 in [0,i).
function countPlacements(line: Int8Array, clue: number[], cap: number): number {
  const L = line.length;
  const k = clue.length;
  ensureScratch(L, k);
  fillPrefixes(line);
  const w = L + 1;
  for (let i = 0; i <= L; i++) cntBuf[i] = noFilledRange(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const row = j * w;
    const prev = (j - 1) * w;
    for (let i = 0; i <= L; i++) {
      let v = 0;
      if (i > 0 && line[i - 1] !== FILLED) v = cntBuf[row + i - 1];
      let block = 0;
      if (i >= len && noEmptyRange(i - len, i)) {
        if (j === 1) block = noFilledRange(0, i - len) ? 1 : 0;
        else if (i - len >= 1 && line[i - len - 1] !== FILLED) block = cntBuf[prev + i - len - 1];
      }
      cntBuf[row + i] = Math.min(cap, v + block);
    }
  }
  return cntBuf[k * w + L];
}

// Enumerate all consistent placements of a line (up to cap). Each placement
// is a full assignment of the line. Only call when the count is small.
function enumPlacements(line: Int8Array, clue: number[], cap: number): Int8Array[] {
  const L = line.length;
  const k = clue.length;
  if (!computeFwdBwd(line, clue)) return [];
  const w = L + 1;
  const out: Int8Array[] = [];
  const place = (j: number, pos: number, cur: Int8Array): void => {
    if (out.length >= cap) return;
    if (j === k) {
      if (!noFilledRange(pos, L)) return;
      const done = cur.slice();
      for (let i = pos; i < L; i++) done[i] = EMPTY;
      out.push(done);
      return;
    }
    const len = clue[j];
    for (let s = pos; s + len <= L; s++) {
      if (!noEmptyRange(s, s + len)) continue;
      if (!noFilledRange(pos, s)) continue;
      const e = s + len;
      if (j === k - 1) {
        if (bwdBuf[k * w + e] !== 1) continue;
      } else {
        if (e >= L || line[e] === FILLED) continue;
        if (bwdBuf[(j + 1) * w + e + 1] !== 1) continue;
      }
      const next = cur.slice();
      for (let i = pos; i < s; i++) next[i] = EMPTY;
      for (let i = s; i < e; i++) next[i] = FILLED;
      if (j < k - 1) next[e] = EMPTY;
      place(j + 1, e + 1, next);
      if (out.length >= cap) return;
    }
  };
  place(0, 0, line.slice());
  return out;
}

// ---- grid helpers ----
function copyRow(grid: Grid, W: number, r: number, dst: Int8Array): void {
  for (let c = 0; c < W; c++) dst[c] = grid[r * W + c];
}
function copyCol(grid: Grid, W: number, H: number, c: number, dst: Int8Array): void {
  for (let r = 0; r < H; r++) dst[r] = grid[r * W + c];
}
function countUnknown(line: Int8Array, n: number): number {
  let u = 0;
  for (let i = 0; i < n; i++) if (line[i] === UNKNOWN) u++;
  return u;
}

// ---- propagation (dirty lines only) ----
function propagate(puzzle: Puzzle, grid: Grid, budget: Budget, dirtyRows?: Uint8Array, dirtyCols?: Uint8Array): 'ok' | 'solved' | 'contradiction' {
  const { width: W, height: H } = puzzle;
  const rowDirty = dirtyRows ?? new Uint8Array(H).fill(1);
  const colDirty = dirtyCols ?? new Uint8Array(W).fill(1);
  let changed = true;
  while (changed) {
    changed = false;
    for (let r = 0; r < H; r++) {
      if (!rowDirty[r]) continue;
      rowDirty[r] = 0;
      copyRow(grid, W, r, rowBuf);
      if (countUnknown(rowBuf, W) === 0) continue;
      if (++budget.used > budget.limit) return 'ok';
      const res = solveLine(rowBuf.subarray(0, W), puzzle.rows[r], rowOut.subarray(0, W));
      if (res === 'contradiction') return 'contradiction';
      if (res === 'changed') {
        for (let c = 0; c < W; c++) {
          if (rowOut[c] !== UNKNOWN && rowBuf[c] === UNKNOWN) {
            grid[r * W + c] = rowOut[c];
            colDirty[c] = 1;
            changed = true;
          }
        }
      }
    }
    for (let c = 0; c < W; c++) {
      if (!colDirty[c]) continue;
      colDirty[c] = 0;
      copyCol(grid, W, H, c, colBuf);
      if (countUnknown(colBuf, H) === 0) continue;
      if (++budget.used > budget.limit) return 'ok';
      const res = solveLine(colBuf.subarray(0, H), puzzle.cols[c], colOut.subarray(0, H));
      if (res === 'contradiction') return 'contradiction';
      if (res === 'changed') {
        for (let r = 0; r < H; r++) {
          if (colOut[r] !== UNKNOWN && colBuf[r] === UNKNOWN) {
            grid[r * W + c] = colOut[r];
            rowDirty[r] = 1;
            changed = true;
          }
        }
      }
    }
  }
  for (let i = 0; i < W * H; i++) if (grid[i] === UNKNOWN) return 'ok';
  return 'solved';
}

// ---- trial (one cell set to one value, propagated only along its row/col) ----
function trial(puzzle: Puzzle, grid: Grid, cell: number, value: 0 | 1, budget: Budget): Grid | 'contradiction' | 'out' {
  const g = grid.slice();
  g[cell] = value;
  const W = puzzle.width;
  const row = Math.floor(cell / W);
  const col = cell % W;
  const dr = new Uint8Array(puzzle.height);
  dr[row] = 1;
  const dc = new Uint8Array(puzzle.width);
  dc[col] = 1;
  const st = propagate(puzzle, g, budget, dr, dc);
  if (st === 'contradiction') return 'contradiction';
  if (budget.used > budget.limit) return 'out';
  return g;
}

// ---- bounded probing of the most constrained cells ----
// Tries each unknown cell both ways (cheapest trials first: the cells of
// the most constrained lines). A value that contradicts is ruled out; cells
// both trials agree on are kept. Repeats until a full pass moves nothing.
// At most maxCells cells are tried per call, so the cost stays bounded.
// Returns 'solved' when the grid completes, 'contradiction' when a trial
// pair both fail, else 'stuck'.
function probe(puzzle: Puzzle, grid: Grid, budget: Budget, maxCells: number): 'solved' | 'contradiction' | 'stuck' {
  const { width: W, height: H } = puzzle;
  let tried = 0;
  for (let moved = true; moved; ) {
    moved = false;
    // unknown cells ordered by fewest unknowns in their row or column
    const rowUnknown = new Int32Array(H);
    const colUnknown = new Int32Array(W);
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        if (grid[r * W + c] === UNKNOWN) { rowUnknown[r]++; colUnknown[c]++; }
      }
    }
    const cells: number[] = [];
    for (let i = 0; i < W * H; i++) if (grid[i] === UNKNOWN) cells.push(i);
    if (cells.length === 0) return 'solved';
    cells.sort((a, b) => {
      const ka = Math.min(rowUnknown[Math.floor(a / W)], colUnknown[a % W]);
      const kb = Math.min(rowUnknown[Math.floor(b / W)], colUnknown[b % W]);
      return ka - kb || a - b;
    });
    for (const cell of cells) {
      if (grid[cell] !== UNKNOWN) continue;
      if (tried >= maxCells || budget.used > budget.limit) return 'stuck';
      tried++;
      const tf = trial(puzzle, grid, cell, FILLED, budget);
      if (tf === 'out') return 'stuck';
      if (tf === 'contradiction') {
        const te2 = trial(puzzle, grid, cell, EMPTY, budget);
        if (te2 === 'contradiction') return 'contradiction';
        if (te2 === 'out') return 'stuck';
        grid.set(te2);
        moved = true;
        const st = propagate(puzzle, grid, budget);
        if (st === 'contradiction') return 'contradiction';
        if (st === 'solved') return 'solved';
        if (budget.used > budget.limit) return 'stuck';
        break;
      }
      const te = trial(puzzle, grid, cell, EMPTY, budget);
      if (te === 'out') return 'stuck';
      if (te === 'contradiction') {
        grid.set(tf as Grid);
        moved = true;
        const st = propagate(puzzle, grid, budget);
        if (st === 'contradiction') return 'contradiction';
        if (st === 'solved') return 'solved';
        if (budget.used > budget.limit) return 'stuck';
        break;
      }
      // both trials agree on some cells: keep the intersection
      const a = tf as Grid;
      const b = te as Grid;
      let agreed = false;
      for (let i = 0; i < W * H; i++) {
        if (a[i] !== UNKNOWN && a[i] === b[i] && grid[i] === UNKNOWN) {
          grid[i] = a[i];
          agreed = true;
        }
      }
      if (agreed) {
        moved = true;
        const st = propagate(puzzle, grid, budget);
        if (st === 'contradiction') return 'contradiction';
        if (st === 'solved') return 'solved';
        if (budget.used > budget.limit) return 'stuck';
        break;
      }
    }
  }
  return 'stuck';
}

// ---- line-placement branching ----
const LINE_CAP = 32; // a line with more placements than this is not branched on
const MAX_DEPTH = 200;

interface Branch { isRow: boolean; index: number; placements: Int8Array[]; }

function pickLineBranch(puzzle: Puzzle, grid: Grid, budget: Budget): Branch | null {
  const { width: W, height: H } = puzzle;
  let bestIsRow = true;
  let bestIndex = -1;
  let bestCount = Infinity;
  for (let r = 0; r < H; r++) {
    copyRow(grid, W, r, lineBuf);
    if (countUnknown(lineBuf, W) === 0) continue;
    const n = countPlacements(lineBuf.subarray(0, W), puzzle.rows[r], LINE_CAP + 1);
    budget.used += 1;
    if (n < bestCount) { bestCount = n; bestIsRow = true; bestIndex = r; }
    if (bestCount === 2) break; // cannot do better than 2 on a stuck grid
  }
  if (bestCount > 2) {
    for (let c = 0; c < W; c++) {
      copyCol(grid, W, H, c, lineBuf);
      if (countUnknown(lineBuf, H) === 0) continue;
      const n = countPlacements(lineBuf.subarray(0, H), puzzle.cols[c], LINE_CAP + 1);
      budget.used += 1;
      if (n < bestCount) { bestCount = n; bestIsRow = false; bestIndex = c; }
      if (bestCount === 2) break;
    }
  }
  if (bestIndex < 0 || bestCount > LINE_CAP) return null;
  let placements: Int8Array[];
  if (bestIsRow) {
    copyRow(grid, W, bestIndex, lineBuf);
    placements = enumPlacements(lineBuf.subarray(0, W), puzzle.rows[bestIndex], LINE_CAP);
  } else {
    copyCol(grid, W, H, bestIndex, lineBuf);
    placements = enumPlacements(lineBuf.subarray(0, H), puzzle.cols[bestIndex], LINE_CAP);
  }
  if (placements.length === 0) return null;
  return { isRow: bestIsRow, index: bestIndex, placements };
}

// Most-constrained unknown cell, for the single-cell fallback branch.
function branchCell(puzzle: Puzzle, grid: Grid): number {
  const { width: W, height: H } = puzzle;
  let best = -1;
  let bestScore = Infinity;
  for (let r = 0; r < H; r++) {
    let rowUnknown = 0;
    for (let c = 0; c < W; c++) if (grid[r * W + c] === UNKNOWN) rowUnknown++;
    if (rowUnknown === 0) continue;
    for (let c = 0; c < W; c++) {
      if (grid[r * W + c] !== UNKNOWN) continue;
      let colUnknown = 0;
      for (let rr = 0; rr < H; rr++) if (grid[rr * W + c] === UNKNOWN) colUnknown++;
      const score = rowUnknown + colUnknown;
      if (score < bestScore) { bestScore = score; best = r * W + c; }
    }
  }
  return best;
}

// ---- DFS ----
function search(puzzle: Puzzle, grid: Grid, budget: Budget, depth: number): Grid | null {
  const status = propagate(puzzle, grid, budget);
  if (status === 'contradiction' || budget.used > budget.limit) return null;
  if (status === 'solved') return grid;
  if (depth >= MAX_DEPTH) return null;
  // Probe at every node: trial-and-error on the most constrained cells
  // forces deductions line solving alone cannot see, and prunes the tree.
  const p = probe(puzzle, grid, budget, depth === 0 ? 100000 : 300);
  if (p === 'contradiction' || budget.used > budget.limit) return null;
  if (p === 'solved') return grid;
  const branch = pickLineBranch(puzzle, grid, budget);
  if (branch) {
    const { width: W, height: H } = puzzle;
    for (const placement of branch.placements) {
      if (budget.used > budget.limit) return null;
      const g = grid.slice();
      if (branch.isRow) {
        for (let c = 0; c < W; c++) g[branch.index * W + c] = placement[c];
      } else {
        for (let r = 0; r < H; r++) g[r * W + branch.index] = placement[r];
      }
      const found = search(puzzle, g, budget, depth + 1);
      if (found) return found;
      if (budget.used > budget.limit) return null;
    }
    return null;
  }
  // Fallback: no line has few enough placements — branch on one cell.
  const cell = branchCell(puzzle, grid);
  if (cell < 0) return null;
  for (const v of [FILLED, EMPTY]) {
    if (budget.used > budget.limit) return null;
    const g = grid.slice();
    g[cell] = v;
    const found = search(puzzle, g, budget, depth + 1);
    if (found) return found;
    if (budget.used > budget.limit) return null;
  }
  return null;
}

// ---- parsing / output ----
function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (l: string): number[] => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

function solutionText(puzzle: Puzzle, grid: Grid): string {
  const { width: W, height: H } = puzzle;
  const out: string[] = [];
  for (let r = 0; r < H; r++) {
    let s = '';
    for (let c = 0; c < W; c++) s += grid[r * W + c] === FILLED ? '#' : '.';
    out.push(s);
  }
  return out.join('\n') + '\n';
}

// Work budget by puzzle size (counted in line solves, so it is the same on
// any machine; the wall is 60s for the whole set). The 60-70 instances do
// not solve even with 1M work, so they get a small budget and fail fast
// instead of eating the wall; the 40-50 ones get room (i005 needs ~232k).
function instanceBudget(puzzle: Puzzle): number {
  const cells = puzzle.width * puzzle.height;
  if (cells <= 900) return 150000;
  if (cells <= 2500) return 300000;
  return 80000;
}

// ---- driver ----
const ids = readdirSync(INPUT_DIR).sort();
for (const id of ids) {
  const puzzlePath = join(INPUT_DIR, id, 'puzzle.txt');
  if (!existsSync(puzzlePath)) continue;
  const puzzle = parsePuzzle(readFileSync(puzzlePath, 'utf8'));
  const budget: Budget = { used: 0, limit: instanceBudget(puzzle) };
  const grid: Grid = new Int8Array(puzzle.width * puzzle.height);
  grid.fill(UNKNOWN);
  const solved = search(puzzle, grid, budget, 0);
  const out = solved ?? grid;
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), solutionText(puzzle, out));
}
