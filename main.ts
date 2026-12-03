// Nonogram solver for make.fun nonogram-solver-01.
// One program answers 10 nonogram instances in a single run.
// Method (written from scratch, standard nonogram solving):
//   - exact line solving: for each row/column, a forward/backward DP over the
//     clue blocks computes every cell that is forced filled or forced empty
//     across all placements consistent with the cells known so far.
//   - constraint propagation to a fixed point over all rows and columns,
//     driven by dirty-line worklists.
//   - probing: at a fixed point, try each unknown cell both ways with
//     propagation; a value that contradicts forces the other value.
//   - deterministic depth-first search when probing stalls, branching on a
//     single cell of the line with the fewest unknown cells.
//   All budgets are counted in line solves (never a wall clock), so two
//   executions write the same bytes.
// Node 22, standard library only, no dependencies, no network, no clock.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Fixed work budget, counted in line solves (one lineSolve call = one unit).
// Counted, never timed: the same input always takes the same path, so the
// outputs are byte-identical across runs.
const WORK_BUDGET_TOTAL = 900000;
const WORK_BUDGET_PER_PUZZLE = 300000;

let work = 0;

// ------------------------------------------------------------------ parsing

// puzzle.txt: "<width> <height>", then height row-clue lines, then width
// column-clue lines (space-separated, "0" = empty clue).
function parsePuzzle(text) {
  const lines = text.trim().split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
  const [width, height] = lines[0].split(/\s+/).map(Number);
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) {
    const parts = lines[1 + y].split(/\s+/).map(Number);
    rows.push(parts.length === 1 && parts[0] === 0 ? [] : parts);
  }
  for (let x = 0; x < width; x++) {
    const parts = lines[1 + height + x].split(/\s+/).map(Number);
    cols.push(parts.length === 1 && parts[0] === 0 ? [] : parts);
  }
  return { width, height, rows, cols };
}

// ---------------------------------------------------------------- line solve

// Scratch buffers for one puzzle, sized by its largest line / clue.
function makeScratch(width, height, rows, cols) {
  const maxLen = Math.max(width, height);
  let maxBlocks = 0;
  for (const c of rows) maxBlocks = Math.max(maxBlocks, c.length);
  for (const c of cols) maxBlocks = Math.max(maxBlocks, c.length);
  const W = maxLen + 1;
  return {
    W,
    F: new Uint8Array((maxBlocks + 1) * W),
    B: new Uint8Array((maxBlocks + 1) * W),
    noFill: new Int32Array(maxLen + 1), // prefix count of cells that cannot be filled (value 0)
    diff: new Int32Array(maxLen + 1),
    chg: new Int32Array(maxLen), // indices newly assigned by lineSolve
    line: new Int8Array(maxLen), // scratch copy of a line
  };
}

// Solve one line exactly.
// line: Int8Array (subarray view), values -1 unknown / 0 empty / 1 filled.
// clue: number[] block lengths.
// On success, writes forced values into `line` in place and returns the
// number of cells newly assigned (recorded in S.chg). Returns -1 on
// contradiction (no placement is consistent with the known cells).
// One call = one unit of work.
function lineSolve(line, clue, S) {
  work++;
  const n = line.length;
  const k = clue.length;
  const { W, F, B, noFill, diff, chg } = S;
  // prefix count of cells that cannot be filled
  noFill[0] = 0;
  for (let i = 0; i < n; i++) noFill[i + 1] = noFill[i] + (line[i] === 0 ? 1 : 0);

  // Forward DP: F[j][i] = first j blocks fit in cells [0..i).
  for (let i = 0; i <= n; i++) F[i] = i === 0 ? 1 : (F[i - 1] && line[i - 1] !== 1 ? 1 : 0);
  for (let j = 1; j <= k; j++) {
    const base = j * W;
    const prev = (j - 1) * W;
    F[base] = 0;
    const c = clue[j - 1];
    for (let i = 1; i <= n; i++) {
      let v = 0;
      if (line[i - 1] !== 1 && F[base + i - 1]) v = 1; // cell i-1 empty
      if (i >= c && noFill[i] - noFill[i - c] === 0) {
        const s = i - c;
        if (s === 0) { if (j === 1) v = 1; }
        else if (line[s - 1] !== 1 && F[prev + s - 1]) v = 1; // separator empty
      }
      F[base + i] = v;
    }
  }
  if (!F[k * W + n]) return -1;

  // Backward DP: B[j][i] = blocks j..k-1 fit in cells [i..n).
  for (let i = n; i >= 0; i--) B[k * W + i] = i === n ? 1 : (B[k * W + i + 1] && line[i] !== 1 ? 1 : 0);
  for (let j = k - 1; j >= 0; j--) {
    const base = j * W;
    const next = (j + 1) * W;
    B[base + n] = 0;
    const c = clue[j];
    for (let i = n - 1; i >= 0; i--) {
      let v = 0;
      if (line[i] !== 1 && B[base + i + 1]) v = 1; // cell i empty
      if (i + c <= n && noFill[i + c] - noFill[i] === 0) {
        const e = i + c;
        if (e === n) { if (j === k - 1) v = 1; }
        else if (line[e] !== 1 && B[next + e + 1]) v = 1; // separator empty
      }
      B[base + i] = v;
    }
  }

  // canEmpty[p]: some placement has cell p empty.
  // canFill[p]: some placement has cell p filled (via diff array over blocks).
  for (let i = 0; i <= n; i++) diff[i] = 0;
  for (let j = 0; j < k; j++) {
    const c = clue[j];
    const base = j * W;
    const next = (j + 1) * W;
    for (let s = 0; s + c <= n; s++) {
      const e = s + c;
      if (noFill[e] - noFill[s] !== 0) continue;
      const pre = s === 0 ? j === 0 : (line[s - 1] !== 1 && F[base + s - 1]);
      if (!pre) continue;
      const suf = e === n ? j + 1 === k : (line[e] !== 1 && B[next + e + 1]);
      if (!suf) continue;
      diff[s]++;
      diff[e]--;
    }
  }
  let cnt = 0;
  let run = 0;
  for (let p = 0; p < n; p++) {
    run += diff[p];
    const canFill = run > 0;
    let canEmpty = false;
    if (line[p] !== 1) {
      for (let j = 0; j <= k; j++) {
        if (F[j * W + p] && B[j * W + p + 1]) { canEmpty = true; break; }
      }
    }
    if (!canFill && !canEmpty) return -1;
    if (line[p] === -1) {
      if (canFill && !canEmpty) { line[p] = 1; chg[cnt++] = p; }
      else if (canEmpty && !canFill) { line[p] = 0; chg[cnt++] = p; }
    }
  }
  return cnt;
}

// ---------------------------------------------------------------- propagate

// Propagate dirty rows/columns to a fixed point.
// grid: Int8Array width*height, -1/0/1. ctx: {scratch, unknown}.
// dirtyR/dirtyC: Uint8Array flags, consumed (zeroed) as lines are processed.
// Returns -1 contradiction, 0 fixpoint with no change, 1 fixpoint with change.
function propagate(grid, width, height, rows, cols, ctx, dirtyR, dirtyC) {
  const S = ctx.scratch;
  let changed = false;
  for (;;) {
    let any = false;
    for (let y = 0; y < height; y++) {
      if (!dirtyR[y]) continue;
      dirtyR[y] = 0;
      const off = y * width;
      for (let x = 0; x < width; x++) S.line[x] = grid[off + x];
      const r = lineSolve(S.line.subarray(0, width), rows[y], S);
      if (r === -1) return -1;
      if (r > 0) {
        any = true;
        changed = true;
        for (let i = 0; i < r; i++) {
          const x = S.chg[i];
          grid[off + x] = S.line[x];
          dirtyC[x] = 1;
          ctx.unknown--;
        }
      }
    }
    for (let x = 0; x < width; x++) {
      if (!dirtyC[x]) continue;
      dirtyC[x] = 0;
      for (let y = 0; y < height; y++) S.line[y] = grid[y * width + x];
      const r = lineSolve(S.line.subarray(0, height), cols[x], S);
      if (r === -1) return -1;
      if (r > 0) {
        any = true;
        changed = true;
        for (let i = 0; i < r; i++) {
          const y = S.chg[i];
          grid[y * width + x] = S.line[y];
          dirtyR[y] = 1;
          ctx.unknown--;
        }
      }
    }
    if (!any) break;
  }
  return changed ? 1 : 0;
}

function allDirty(width, height) {
  const dirtyR = new Uint8Array(height).fill(1);
  const dirtyC = new Uint8Array(width).fill(1);
  return [dirtyR, dirtyC];
}

function freshDirty(width, height, x, y) {
  const dirtyR = new Uint8Array(height);
  const dirtyC = new Uint8Array(width);
  dirtyR[y] = 1;
  dirtyC[x] = 1;
  return [dirtyR, dirtyC];
}

// -------------------------------------------------------------------- probe

// Try each unknown cell both ways; a contradicting value forces the other.
// Applies each deduction immediately and restarts the scan (later trials
// then see the more constrained grid). Returns 1 solved, -1 the puzzle is
// unsatisfiable, 0 stalled (or budget hit).
function probe(grid, width, height, rows, cols, ctx, budget) {
  for (;;) {
    let deduced = false;
    // try the most constrained cells first: lowest (row unknowns + col unknowns)
    const rowU = new Int32Array(height);
    const colU = new Int32Array(width);
    for (let y = 0; y < height; y++) { let c = 0; const off = y * width; for (let x = 0; x < width; x++) if (grid[off + x] === -1) c++; rowU[y] = c; }
    for (let x = 0; x < width; x++) { let c = 0; for (let y = 0; y < height; y++) if (grid[y * width + x] === -1) c++; colU[x] = c; }
    const cells = [];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (grid[y * width + x] === -1) cells.push([rowU[y] + colU[x], x, y]);
    cells.sort((a, b) => a[0] - b[0]);
    for (const [, x, y] of cells) {
      if (deduced) break;
      {
        if (grid[y * width + x] !== -1) continue;
        let contradictionFilled = false;
        let contradictionEmpty = false;
        let solvedValue = -1;
        for (let v = 1; v >= 0; v--) {
          if (work > budget) return 0;
          const g2 = grid.slice();
          g2[y * width + x] = v;
          const [rd, cd] = freshDirty(width, height, x, y);
          const ctx2 = { scratch: ctx.scratch, unknown: ctx.unknown - 1 };
          const r = propagate(g2, width, height, rows, cols, ctx2, rd, cd);
          if (r === -1) {
            if (v === 1) contradictionFilled = true; else contradictionEmpty = true;
          } else if (ctx2.unknown === 0) {
            solvedValue = v;
            break;
          }
        }
        if (contradictionFilled && contradictionEmpty) return -1;
        if (contradictionFilled || contradictionEmpty || solvedValue !== -1) {
          const v = solvedValue !== -1 ? solvedValue : (contradictionFilled ? 0 : 1);
          grid[y * width + x] = v;
          ctx.unknown--;
          const [rd, cd] = freshDirty(width, height, x, y);
          const r = propagate(grid, width, height, rows, cols, ctx, rd, cd);
          if (r === -1) return -1;
          if (ctx.unknown === 0) return 1;
          deduced = true;
        }
      }
    }
    if (!deduced) return 0;
  }
}

// ------------------------------------------------------------------- search

// The unknown cell on the line (row or column) with the fewest unknowns.
function pickCell(grid, width, height) {
  let bestX = -1, bestY = -1, best = Infinity;
  for (let y = 0; y < height; y++) {
    let c = 0;
    const off = y * width;
    for (let x = 0; x < width; x++) if (grid[off + x] === -1) c++;
    if (c > 0 && c < best) {
      // first unknown cell of this row
      for (let x = 0; x < width; x++) if (grid[off + x] === -1) { best = c; bestX = x; bestY = y; break; }
    }
  }
  for (let x = 0; x < width; x++) {
    let c = 0;
    for (let y = 0; y < height; y++) if (grid[y * width + x] === -1) c++;
    if (c > 0 && c < best) {
      for (let y = 0; y < height; y++) if (grid[y * width + x] === -1) { best = c; bestX = x; bestY = y; break; }
    }
  }
  return [bestX, bestY];
}

// Deterministic DFS with a fixed work budget.
// Returns 1 solved (grid filled in place), -1 unsatisfiable, 0 budget hit.
function search(grid, width, height, rows, cols, ctx, budget) {
  const r = propagate(grid, width, height, rows, cols, ctx, ctx.dirtyR, ctx.dirtyC);
  if (r === -1) return -1;
  if (ctx.unknown === 0) return 1;
  if (work > budget) return 0;
  const [x, y] = pickCell(grid, width, height);
  if (x < 0) return -1;
  for (let v = 1; v >= 0; v--) {
    const g2 = grid.slice();
    g2[y * width + x] = v;
    const [rd, cd] = freshDirty(width, height, x, y);
    const ctx2 = { scratch: ctx.scratch, unknown: ctx.unknown - 1, dirtyR: rd, dirtyC: cd };
    const res = search(g2, width, height, rows, cols, ctx2, budget);
    if (res === 1) { grid.set(g2); return 1; }
    if (res === 0) return 0;
  }
  return -1;
}

// -------------------------------------------------------------------- solve

function solvePuzzle(puzzle) {
  const { width, height, rows, cols } = puzzle;
  const grid = new Int8Array(width * height).fill(-1);
  const scratch = makeScratch(width, height, rows, cols);
  const ctx = { scratch, unknown: width * height };
  const startWork = work;
  const budget = Math.min(startWork + WORK_BUDGET_PER_PUZZLE, WORK_BUDGET_TOTAL);
  const [dirtyR, dirtyC] = allDirty(width, height);
  const r = propagate(grid, width, height, rows, cols, ctx, dirtyR, dirtyC);
  let solved = false;
  if (r !== -1 && ctx.unknown === 0) solved = true;
  const wProp = work - startWork;
  if (!solved && r !== -1) {
    const pr = probe(grid, width, height, rows, cols, ctx, budget);
    const wProbe = work - startWork - wProp;
    if (process.env.NONO_DEBUG) console.log(`  phases propagate=${wProp} probe=${wProbe} probeRet=${pr} unknown=${ctx.unknown}`);
    if (pr === 1) solved = true;
    else if (pr === 0) {
      const [rd, cd] = allDirty(width, height);
      const ctx2 = { scratch, unknown: ctx.unknown, dirtyR: rd, dirtyC: cd };
      // copy the probed grid state into the search grid
      const g2 = grid.slice();
      const sr = search(g2, width, height, rows, cols, ctx2, budget);
      if (sr === 1) { grid.set(g2); solved = true; }
    }
  }
  return { solved, grid, work: work - startWork };
}

function main() {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  const ids = readdirSync(INPUT_DIR).filter((d) => d !== '.DS_Store').sort();
  for (const id of ids) {
    const text = readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8');
    const puzzle = parsePuzzle(text);
    const res = solvePuzzle(puzzle);
    const { width, height } = puzzle;
    const lines = [];
    for (let y = 0; y < height; y++) {
      let s = '';
      for (let x = 0; x < width; x++) {
        const v = res.grid[y * width + x];
        s += v === 1 ? '#' : '.';
      }
      lines.push(s);
    }
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), lines.join('\n') + '\n');
    if (process.env.NONO_DEBUG) {
      console.log(`${id}: ${res.solved ? 'solved' : 'UNSOLVED'} work=${res.work} totalWork=${work}`);
    }
  }
}

main();
