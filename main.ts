// Rubik's Cube solver for make.fun bounty rubiks-cube-solver-01-run-20261206.
//
// The cube model is built from 3D geometry: every corner and edge position is a
// coordinate triple, every face turn is a quarter rotation of one layer, and the
// cubie move tables are derived by rotating labelled cubies and reading back
// where each piece lands and how its primary sticker is oriented. On top of that
// model sits a two-phase search. Phase 1 drives corner twist, edge flip and the
// UD-slice edges into the subgroup where only U/D quarter turns and half turns of
// the other faces are needed; phase 2 then solves the remaining permutations.
// All pruning tables are generated at startup by breadth-first search over
// coordinate pairs. The solver enumerates phase-1 solutions in order of growing
// length and, for each one, searches phase 2 under a bound set by the best full
// solution found so far, keeping the shortest total. Search effort is limited by
// fixed node counts only, never by the clock, so two runs write identical bytes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
// Revision pass: fixed budgets keep every run byte-identical.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const FACES = ['U', 'R', 'F', 'D', 'L', 'B'];
const FACE_IDX = { U: 0, R: 1, F: 2, D: 3, L: 4, B: 5 };
const FACE_DIR = { U: [0, 1, 0], R: [1, 0, 0], F: [0, 0, 1], D: [0, -1, 0], L: [-1, 0, 0], B: [0, 0, -1] };

// Cubie positions in (x, y, z): x right, y up, z front.
const CORNER_POS = [
  [1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1],
  [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1],
];
const EDGE_POS = [
  [1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1],
  [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1],
  [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1],
];

function eqv(a, b) { return a[0] === b[0] && a[1] === b[1] && a[2] === b[2]; }
function posIndex(list, p) { for (let i = 0; i < list.length; i++) if (eqv(list[i], p)) return i; return -1; }
function dirFace(d) {
  if (d[1] === 1) return 'U';
  if (d[1] === -1) return 'D';
  if (d[0] === 1) return 'R';
  if (d[0] === -1) return 'L';
  if (d[2] === 1) return 'F';
  return 'B';
}

// Facelet index of the sticker at position p facing direction d, in the
// U, R, F, D, L, B order with each face read row by row from outside.
function faceletIndex(p, d) {
  const f = dirFace(d);
  let r, c;
  if (f === 'U') { r = p[2] + 1; c = p[0] + 1; }
  else if (f === 'D') { r = 1 - p[2]; c = p[0] + 1; }
  else if (f === 'R') { r = 1 - p[1]; c = 1 - p[2]; }
  else if (f === 'F') { r = 1 - p[1]; c = p[0] + 1; }
  else if (f === 'L') { r = 1 - p[1]; c = p[2] + 1; }
  else { r = 1 - p[1]; c = 1 - p[0]; }
  return FACE_IDX[f] * 9 + r * 3 + c;
}

// The three sticker directions of a corner, in cyclic order around the vertex,
// starting with the U/D direction. Orientation is the slot holding the U/D sticker.
function cornerSlotsFor(p) {
  const dirs = [[p[0], 0, 0], [0, p[1], 0], [0, 0, p[2]]];
  const vl = Math.hypot(p[0], p[1], p[2]);
  const vn = [p[0] / vl, p[1] / vl, p[2] / vl];
  let e1 = [-vn[2], 0, vn[0]];
  const e1l = Math.hypot(e1[0], e1[1], e1[2]);
  e1 = [e1[0] / e1l, e1[1] / e1l, e1[2] / e1l];
  const e2 = [
    vn[1] * e1[2] - vn[2] * e1[1],
    vn[2] * e1[0] - vn[0] * e1[2],
    vn[0] * e1[1] - vn[1] * e1[0],
  ];
  const ang = (d) => Math.atan2(
    d[0] * e2[0] + d[1] * e2[1] + d[2] * e2[2],
    d[0] * e1[0] + d[1] * e1[1] + d[2] * e1[2],
  );
  dirs.sort((a, b) => ang(a) - ang(b));
  const k = dirs.findIndex((d) => eqv(d, [0, p[1], 0]));
  return [dirs[k], dirs[(k + 1) % 3], dirs[(k + 2) % 3]];
}

// The two sticker directions of an edge: primary first (U/D for UD edges,
// F/B for slice edges). Orientation is the slot holding the primary sticker.
function edgeSlotsFor(p) {
  const dirs = [];
  for (let a = 0; a < 3; a++) {
    if (p[a] !== 0) { const d = [0, 0, 0]; d[a] = p[a]; dirs.push(d); }
  }
  const prim = p[1] !== 0 ? [0, p[1], 0] : [0, 0, p[2]];
  return [prim, dirs.find((d) => !eqv(d, prim))];
}

const CORNER_SLOTS = CORNER_POS.map(cornerSlotsFor);
const EDGE_SLOTS = EDGE_POS.map(edgeSlotsFor);
const EDGE_PRIMARY = EDGE_SLOTS.map((s) => dirFace(s[0]));

// Clockwise quarter turn of each face, seen from outside that face.
const QUARTER = [
  { layer: (p) => p[1] === 1, rot: (p) => [-p[2], p[1], p[0]] },
  { layer: (p) => p[0] === 1, rot: (p) => [p[0], p[2], -p[1]] },
  { layer: (p) => p[2] === 1, rot: (p) => [p[1], -p[0], p[2]] },
  { layer: (p) => p[1] === -1, rot: (p) => [p[2], p[1], -p[0]] },
  { layer: (p) => p[0] === -1, rot: (p) => [p[0], -p[2], p[1]] },
  { layer: (p) => p[2] === -1, rot: (p) => [-p[1], p[0], p[2]] },
];

// A cubie move: cf[n] is the position whose corner lands at n, cd[n] the twist
// it gains; ef/ed are the same for edges. Derived by rotating a test cubie that
// starts untwisted at each position and reading its new slot.
function buildQuarter(f) {
  const { layer, rot } = QUARTER[f];
  const cf = new Array(8), cd = new Array(8), ef = new Array(12), ed = new Array(12);
  for (let i = 0; i < 8; i++) {
    const p = CORNER_POS[i];
    if (!layer(p)) { cf[i] = i; cd[i] = 0; continue; }
    const np = posIndex(CORNER_POS, rot(p));
    const d = rot(CORNER_SLOTS[i][0]);
    cf[np] = i;
    cd[np] = CORNER_SLOTS[np].findIndex((s) => eqv(s, d));
  }
  for (let i = 0; i < 12; i++) {
    const p = EDGE_POS[i];
    if (!layer(p)) { ef[i] = i; ed[i] = 0; continue; }
    const np = posIndex(EDGE_POS, rot(p));
    const d = rot(EDGE_SLOTS[i][0]);
    ef[np] = i;
    ed[np] = eqv(d, EDGE_SLOTS[np][0]) ? 0 : 1;
  }
  return { cf, cd, ef, ed };
}

function compose(a, b) {
  const cf = [], cd = [], ef = [], ed = [];
  for (let n = 0; n < 8; n++) { cf[n] = a.cf[b.cf[n]]; cd[n] = (a.cd[b.cf[n]] + b.cd[n]) % 3; }
  for (let n = 0; n < 12; n++) { ef[n] = a.ef[b.ef[n]]; ed[n] = (a.ed[b.ef[n]] + b.ed[n]) % 2; }
  return { cf, cd, ef, ed };
}

// Move id = face * 3 + power, power 0 quarter, 1 half, 2 counter-quarter.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  const q = buildQuarter(f);
  MOVES[f * 3] = q;
  MOVES[f * 3 + 1] = compose(q, q);
  MOVES[f * 3 + 2] = compose(MOVES[f * 3 + 1], q);
}
const E_POS = MOVES.map((mv) => {
  const pos = new Array(12);
  for (let n = 0; n < 12; n++) pos[mv.ef[n]] = n;
  return pos;
});

function applyMove(st, m) {
  const mv = MOVES[m];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let n = 0; n < 8; n++) { const s = mv.cf[n]; cp[n] = st.cp[s]; co[n] = (st.co[s] + mv.cd[n]) % 3; }
  for (let n = 0; n < 12; n++) { const s = mv.ef[n]; ep[n] = st.ep[s]; eo[n] = (st.eo[s] + mv.ed[n]) % 2; }
  return { cp, co, ep, eo };
}

const cornerPieceByKey = new Map();
CORNER_POS.forEach((p, i) => cornerPieceByKey.set(CORNER_SLOTS[i].map(dirFace).sort().join(''), i));
const edgePieceByKey = new Map();
EDGE_POS.forEach((p, i) => edgePieceByKey.set(EDGE_SLOTS[i].map(dirFace).sort().join(''), i));

function parseCube(text) {
  const s = text.trim();
  if (s.length !== 54) return null;
  const cp = [], co = [], ep = [], eo = [];
  for (let i = 0; i < 8; i++) {
    const cols = CORNER_SLOTS[i].map((d) => s[faceletIndex(CORNER_POS[i], d)]);
    const piece = cornerPieceByKey.get([...cols].sort().join(''));
    if (piece === undefined) return null;
    cp[i] = piece;
    co[i] = cols.findIndex((c) => c === 'U' || c === 'D');
  }
  for (let i = 0; i < 12; i++) {
    const cols = EDGE_SLOTS[i].map((d) => s[faceletIndex(EDGE_POS[i], d)]);
    const piece = edgePieceByKey.get([...cols].sort().join(''));
    if (piece === undefined) return null;
    ep[i] = piece;
    eo[i] = cols[0] === EDGE_PRIMARY[piece] ? 0 : 1;
  }
  return { cp, co, ep, eo };
}

function toFacelets(st) {
  const out = new Array(54);
  for (const f of FACES) out[faceletIndex(FACE_DIR[f], FACE_DIR[f])] = f;
  for (let i = 0; i < 8; i++) {
    const piece = st.cp[i];
    for (let s0 = 0; s0 < 3; s0++) {
      out[faceletIndex(CORNER_POS[i], CORNER_SLOTS[i][(s0 + st.co[i]) % 3])] = dirFace(CORNER_SLOTS[piece][s0]);
    }
  }
  for (let i = 0; i < 12; i++) {
    const piece = st.ep[i];
    for (let s0 = 0; s0 < 2; s0++) {
      out[faceletIndex(EDGE_POS[i], EDGE_SLOTS[i][(s0 + st.eo[i]) % 2])] = dirFace(EDGE_SLOTS[piece][s0]);
    }
  }
  return out.join('');
}

// ---- Coordinates -----------------------------------------------------------

const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM[n] = [];
  for (let k = 0; k <= 12; k++) BINOM[n][k] = (k === 0 || k === n) ? 1 : (k > n ? 0 : BINOM[n - 1][k - 1] + BINOM[n - 1][k]);
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function twistEncode(co) {
  let r = 0;
  for (let i = 6; i >= 0; i--) r = r * 3 + co[i];
  return r;
}
function twistDecode(r) {
  const co = new Array(8);
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = r % 3; sum += co[i]; r = Math.floor(r / 3); }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipEncode(eo) {
  let r = 0;
  for (let i = 0; i < 11; i++) r += eo[i] << i;
  return r;
}
function flipDecode(r) {
  const eo = new Array(12);
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = (r >> i) & 1; sum += eo[i]; }
  eo[11] = sum % 2;
  return eo;
}
function sliceEncodePos(pos) {
  return BINOM[pos[0]][1] + BINOM[pos[1]][2] + BINOM[pos[2]][3] + BINOM[pos[3]][4];
}
function sliceDecode(r) {
  const pos = [0, 0, 0, 0];
  for (let k = 4; k >= 1; k--) {
    let n = k - 1;
    while (BINOM[n + 1][k] <= r) n++;
    pos[k - 1] = n;
    r -= BINOM[n][k];
  }
  return pos;
}
function sliceEncode(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return sliceEncodePos(pos);
}
const GOAL_SLICE = sliceEncodePos([8, 9, 10, 11]);

function permEncode(p) {
  const n = p.length;
  let rank = 0;
  for (let i = 0; i < n - 1; i++) {
    let cnt = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) cnt++;
    rank += cnt * FACT[n - 1 - i];
  }
  return rank;
}
function permDecode(rank, n) {
  const list = [];
  for (let i = 0; i < n; i++) list.push(i);
  const p = [];
  let r = rank;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = Math.floor(r / f);
    r -= idx * f;
    p.push(list.splice(idx, 1)[0]);
  }
  return p;
}

// Phase-2 moves: U, U2, U', D, D2, D', R2, F2, L2, B2.
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
const MOVE_FACE = [];
for (let m = 0; m < 18; m++) MOVE_FACE[m] = Math.floor(m / 3);
const P2FACE = P2MOVES.map((m) => MOVE_FACE[m]);

let twistMove, flipMove, sliceMove, cornerMove, udMove, slicePermMove;
let pruneTS, pruneFS, pruneCS, pruneES;

function bfsPrune(sizeA, sizeB, goalA, goalB, moveA, moveB, moveCount) {
  const size = sizeA * sizeB;
  const dist = new Int8Array(size).fill(-1);
  const q = new Int32Array(size);
  let qh = 0, qt = 0;
  const g = goalA * sizeB + goalB;
  dist[g] = 0;
  q[qt++] = g;
  while (qh < qt) {
    const idx = q[qh++];
    const d = dist[idx] + 1;
    const a = Math.floor(idx / sizeB), b = idx % sizeB;
    const aBase = a * moveCount, bBase = b * moveCount;
    for (let m = 0; m < moveCount; m++) {
      const nidx = moveA[aBase + m] * sizeB + moveB[bBase + m];
      if (dist[nidx] === -1) { dist[nidx] = d; q[qt++] = nidx; }
    }
  }
  return dist;
}

function buildTables() {
  twistMove = new Int16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = twistDecode(t);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const nco = new Array(8);
      for (let n = 0; n < 8; n++) nco[n] = (co[mv.cf[n]] + mv.cd[n]) % 3;
      twistMove[t * 18 + m] = twistEncode(nco);
    }
  }
  flipMove = new Int16Array(2048 * 18);
  for (let t = 0; t < 2048; t++) {
    const eo = flipDecode(t);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const neo = new Array(12);
      for (let n = 0; n < 12; n++) neo[n] = (eo[mv.ef[n]] + mv.ed[n]) % 2;
      flipMove[t * 18 + m] = flipEncode(neo);
    }
  }
  sliceMove = new Int16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const pos = sliceDecode(s);
    for (let m = 0; m < 18; m++) {
      const npos = pos.map((p) => E_POS[m][p]).sort((a, b) => a - b);
      sliceMove[s * 18 + m] = sliceEncodePos(npos);
    }
  }
  cornerMove = new Int32Array(40320 * 10);
  udMove = new Int32Array(40320 * 10);
  for (let c = 0; c < 40320; c++) {
    const cp = permDecode(c, 8);
    const ep = permDecode(c, 8);
    for (let mi = 0; mi < 10; mi++) {
      const mv = MOVES[P2MOVES[mi]];
      const ncp = new Array(8), nep = new Array(8);
      for (let n = 0; n < 8; n++) { ncp[n] = cp[mv.cf[n]]; nep[n] = ep[mv.ef[n]]; }
      cornerMove[c * 10 + mi] = permEncode(ncp);
      udMove[c * 10 + mi] = permEncode(nep);
    }
  }
  slicePermMove = new Int16Array(24 * 10);
  for (let c = 0; c < 24; c++) {
    const sp = permDecode(c, 4);
    for (let mi = 0; mi < 10; mi++) {
      const mv = MOVES[P2MOVES[mi]];
      const nsp = new Array(4);
      for (let n = 0; n < 4; n++) nsp[n] = sp[mv.ef[8 + n] - 8];
      slicePermMove[c * 10 + mi] = permEncode(nsp);
    }
  }
  pruneTS = bfsPrune(2187, 495, 0, GOAL_SLICE, twistMove, sliceMove, 18);
  pruneFS = bfsPrune(2048, 495, 0, GOAL_SLICE, flipMove, sliceMove, 18);
  pruneCS = bfsPrune(40320, 24, 0, 0, cornerMove, slicePermMove, 10);
  pruneES = bfsPrune(40320, 24, 0, 0, udMove, slicePermMove, 10);
}

// ---- Search ----------------------------------------------------------------

function allowed(face, prevFace) {
  if (prevFace < 0) return true;
  if (face === prevFace) return false;
  if (face % 3 === prevFace % 3 && face < prevFace) return false;
  return true;
}

function combineMoves(a, b) {
  const units = [1, 2, 3];
  const sum = (units[a % 3] + units[b % 3]) % 4;
  if (sum === 0) return -1;
  return Math.floor(a / 3) * 3 + (sum - 1);
}

// Merge same-face neighbours, including across a commuting opposite-face move.
function simplify(moves) {
  const out = [];
  for (const m of moves) {
    let cur = m;
    while (cur >= 0) {
      if (out.length === 0) { out.push(cur); break; }
      const last = out[out.length - 1];
      if (Math.floor(last / 3) === Math.floor(cur / 3)) {
        out.pop();
        cur = combineMoves(last, cur);
        continue;
      }
      if (out.length >= 2 && Math.floor(last / 3) % 3 === Math.floor(cur / 3) % 3
        && Math.floor(out[out.length - 2] / 3) === Math.floor(cur / 3)) {
        const merged = combineMoves(out[out.length - 2], cur);
        out.splice(out.length - 2, 1);
        cur = merged;
        if (cur >= 0) out.push(cur);
        break;
      }
      out.push(cur);
      break;
    }
  }
  return out;
}

function phase2Search(cp, ud, sp, limit, ctr, cap) {
  const h0 = Math.max(pruneCS[cp * 24 + sp], pruneES[ud * 24 + sp]);
  if (h0 > limit) return null;
  const path = [];
  let capped = false;
  let nextBound = Infinity;
  const candMi = new Int32Array(20 * 10);
  const candH = new Int32Array(20 * 10);
  const candC = new Int32Array(20 * 10);
  const candU = new Int32Array(20 * 10);
  const candS = new Int32Array(20 * 10);
  function dfs(c, u, s, depth, bound, prevFace) {
    ctr.n++;
    if (ctr.n > cap) {
      capped = true;
      if (ctr.n > ctr.budget) ctr.stop = true;
      return false;
    }
    const hcs = pruneCS[c * 24 + s], hes = pruneES[u * 24 + s];
    const h = hcs > hes ? hcs : hes;
    if (depth + h > bound) {
      if (depth + h < nextBound) nextBound = depth + h;
      return false;
    }
    if (h === 0) return true;
    if (depth === bound) return false;
    const cBase = c * 10, uBase = u * 10, sBase = s * 10;
    const base = depth * 10;
    let cnt = 0;
    for (let mi = 0; mi < 10; mi++) {
      const f = P2FACE[mi];
      if (f === prevFace || (f % 3 === prevFace % 3 && f < prevFace)) continue;
      const nc = cornerMove[cBase + mi], nu = udMove[uBase + mi], ns = slicePermMove[sBase + mi];
      const ncs = pruneCS[nc * 24 + ns], nes = pruneES[nu * 24 + ns];
      const nh = ncs > nes ? ncs : nes;
      if (depth + 1 + nh > bound) {
        if (depth + 1 + nh < nextBound) nextBound = depth + 1 + nh;
        continue;
      }
      candMi[base + cnt] = mi;
      candH[base + cnt] = nh;
      candC[base + cnt] = nc;
      candU[base + cnt] = nu;
      candS[base + cnt] = ns;
      cnt++;
    }
    for (let i = 1; i < cnt; i++) {
      const mi = candMi[base + i], hh = candH[base + i], cc = candC[base + i], uu = candU[base + i], ss = candS[base + i];
      let j = i - 1;
      while (j >= 0 && (candH[base + j] > hh || (candH[base + j] === hh && candMi[base + j] > mi))) {
        candMi[base + j + 1] = candMi[base + j];
        candH[base + j + 1] = candH[base + j];
        candC[base + j + 1] = candC[base + j];
        candU[base + j + 1] = candU[base + j];
        candS[base + j + 1] = candS[base + j];
        j--;
      }
      candMi[base + j + 1] = mi;
      candH[base + j + 1] = hh;
      candC[base + j + 1] = cc;
      candU[base + j + 1] = uu;
      candS[base + j + 1] = ss;
    }
    for (let i = 0; i < cnt; i++) {
      const mi = candMi[base + i];
      path.push(P2MOVES[mi]);
      if (dfs(candC[base + i], candU[base + i], candS[base + i], depth + 1, bound, P2FACE[mi])) return true;
      path.pop();
      if (capped || ctr.stop) return false;
    }
    return false;
  }
  let bound = h0;
  while (bound <= limit) {
    path.length = 0;
    nextBound = Infinity;
    if (dfs(cp, ud, sp, 0, bound, -1)) return path.slice();
    if (capped || ctr.stop) return null;
    if (nextBound === Infinity) return null;
    bound = nextBound;
  }
  return null;
}

const ORIENTATION_BUDGETS = [1100000, 650000, 800000, 500000, 800000, 500000];
const PHASE2_CALL_CAP = 40000;
const ROUND_ATTEMPTS = 2000;
const ROUND_NODE_CAP = 900000;
const COLLECT_CAP = 2500000;
const KEEP_BATCH = 2000;

function solveCube(st, budget, limitLen) {
  const tw0 = twistEncode(st.co);
  const fl0 = flipEncode(st.eo);
  const sl0 = sliceEncode(st.ep);
  const h10 = Math.max(pruneTS[tw0 * 495 + sl0], pruneFS[fl0 * 495 + sl0]);
  const ctr = { n: 0, stop: false, budget };
  let best = null;
  let bestLen = limitLen;

  function makeEntry(moves1) {
    let s = st;
    for (const m of moves1) s = applyMove(s, m);
    const cp = permEncode(s.cp);
    const ud = permEncode(s.ep.slice(0, 8));
    const sp = permEncode(s.ep.slice(8).map((x) => x - 8));
    const hcs = pruneCS[cp * 24 + sp];
    const hes = pruneES[ud * 24 + sp];
    return { moves1, cp, ud, sp, h2: Math.max(hcs, hes), hsum: hcs + hes };
  }

  function consider(entry) {
    const limit = bestLen === Infinity ? 18 : bestLen - entry.moves1.length;
    if (entry.h2 > limit) return false;
    const cap = bestLen === Infinity ? Number.MAX_SAFE_INTEGER : ctr.n + PHASE2_CALL_CAP;
    const m2 = phase2Search(entry.cp, entry.ud, entry.sp, limit, ctr, cap);
    if (m2 !== null) {
      const full = simplify(entry.moves1.concat(m2));
      if (full.length < bestLen) { best = full; bestLen = full.length; }
    }
    return true;
  }

  function dfs1(tw, fl, sl, depth, L1, prevFace, path, onGoal, stopAtFirst, flag) {
    ctr.n++;
    if (flag && flag.v) return;
    if (bestLen !== Infinity && ctr.n > ctr.budget) { ctr.stop = true; return; }
    if (tw === 0 && fl === 0 && sl === GOAL_SLICE) {
      if (depth === L1) onGoal(path.slice());
      return;
    }
    const hts = pruneTS[tw * 495 + sl], hfs = pruneFS[fl * 495 + sl];
    const h = hts > hfs ? hts : hfs;
    if (depth + h > L1) return;
    const twBase = tw * 18, flBase = fl * 18, slBase = sl * 18;
    for (let m = 0; m < 18; m++) {
      const f = MOVE_FACE[m];
      if (f === prevFace || (f % 3 === prevFace % 3 && f < prevFace)) continue;
      const nt = twistMove[twBase + m], nf = flipMove[flBase + m], ns = sliceMove[slBase + m];
      const nts = pruneTS[nt * 495 + ns], nfs = pruneFS[nf * 495 + ns];
      const nh = nts > nfs ? nts : nfs;
      if (depth + 1 + nh > L1) continue;
      path.push(m);
      dfs1(nt, nf, ns, depth + 1, L1, f, path, onGoal, stopAtFirst, flag);
      path.pop();
      if (ctr.stop) return;
      if (flag && flag.v) return;
      if (stopAtFirst && best !== null) return;
    }
  }

  // First complete solution, then keep improving it within the node budget.
  // Improvement rounds collect every phase-1 solution of one length, try the
  // ones with the smallest phase-2 heuristic first, then move to the next length.
  if (limitLen === Infinity) {
    for (let L1 = h10; best === null && L1 <= 14; L1++) {
      dfs1(tw0, fl0, sl0, 0, L1, -1, [], (p) => consider(makeEntry(p)), true);
    }
    if (best === null) return null;
  }
  for (let L1 = h10; L1 < bestLen && L1 <= 13 && !ctr.stop; L1++) {
    const batch = [];
    let attempts = 0;
    const roundStart = ctr.n;
    const flag = { v: false };
    function sortBatch() {
      batch.sort((a, b) => {
        if (a.h2 !== b.h2) return a.h2 - b.h2;
        if (a.hsum !== b.hsum) return a.hsum - b.hsum;
        for (let i = 0; i < a.moves1.length; i++) {
          if (a.moves1[i] !== b.moves1[i]) return a.moves1[i] - b.moves1[i];
        }
        return 0;
      });
    }
    dfs1(tw0, fl0, sl0, 0, L1, -1, [], (p) => {
      batch.push(makeEntry(p));
      if (batch.length >= KEEP_BATCH * 3) {
        sortBatch();
        batch.length = KEEP_BATCH;
      }
      if (ctr.n - roundStart > COLLECT_CAP) flag.v = true;
    }, false, flag);
    sortBatch();
    const processStart = ctr.n;
    for (const entry of batch) {
      if (ctr.stop || attempts >= ROUND_ATTEMPTS) break;
      if (ctr.n - processStart > ROUND_NODE_CAP) break;
      if (consider(entry)) attempts++;
      if (ctr.n > ctr.budget) ctr.stop = true;
    }
  }
  return best;
}

// Whole-cube rotations that bring each axis onto the U/D axis. Solving in a
// rotated frame runs the same two-phase search against a different subgroup;
// moves map back face by face with their powers unchanged.
const STICKERS = [];
for (const f of FACES) STICKERS.push([FACE_DIR[f], FACE_DIR[f]]);
for (let i = 0; i < 8; i++) for (const d of CORNER_SLOTS[i]) STICKERS.push([CORNER_POS[i], d]);
for (let i = 0; i < 12; i++) for (const d of EDGE_SLOTS[i]) STICKERS.push([EDGE_POS[i], d]);

const ROTATIONS = [
  (p) => [p[0], p[1], p[2]],
  (p) => [p[0], p[2], -p[1]],
  (p) => [-p[1], p[0], p[2]],
].map((rot) => {
  const mapFace = {};
  const invFace = {};
  for (const f of FACES) {
    mapFace[f] = dirFace(rot(FACE_DIR[f]));
    invFace[mapFace[f]] = f;
  }
  return { rot, mapFace, invFace };
});

function rotateState(st, rotation) {
  const s = toFacelets(st);
  const out = new Array(54);
  for (const [pos, dir] of STICKERS) {
    out[faceletIndex(rotation.rot(pos), rotation.rot(dir))] = rotation.mapFace[s[faceletIndex(pos, dir)]];
  }
  return parseCube(out.join(''));
}

function inverseState(st) {
  const cp = [], co = [], ep = [], eo = [];
  for (let i = 0; i < 8; i++) { cp[st.cp[i]] = i; co[st.cp[i]] = (3 - st.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[st.ep[i]] = i; eo[st.ep[i]] = st.eo[i]; }
  return { cp, co, ep, eo };
}

function solveCubeMulti(st) {
  let globalBest = null;
  for (let r = 0; r < ROTATIONS.length; r++) {
    const rotation = ROTATIONS[r];
    const st2 = r === 0 ? st : rotateState(st, rotation);
    if (st2 === null) continue;
    for (let inv = 0; inv < 2; inv++) {
      const target = inv === 0 ? st2 : inverseState(st2);
      const moves2 = solveCube(target, ORIENTATION_BUDGETS[r * 2 + inv], globalBest === null ? Infinity : globalBest.length);
      if (moves2 === null) continue;
      let framed = moves2;
      if (inv === 1) {
        framed = moves2.slice().reverse().map((m) => {
          const p = m % 3;
          return MOVE_FACE[m] * 3 + (p === 1 ? 1 : 2 - p);
        });
      }
      const mapped = framed.map((m) => FACE_IDX[rotation.invFace[FACES[MOVE_FACE[m]]]] * 3 + (m % 3));
      if (globalBest === null || mapped.length < globalBest.length) globalBest = mapped;
    }
  }
  return globalBest === null ? [] : globalBest;
}

function moveName(m) {
  return FACES[Math.floor(m / 3)] + ['', '2', "'"][m % 3];
}

function main() {
  buildTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  let ids = [];
  try { ids = readdirSync(I).sort(); } catch { ids = []; }
  for (const id of ids) {
    let sol = '';
    try {
      const text = readFileSync(join(I, id, 'cube.txt'), 'utf8');
      const st = parseCube(text);
      if (st !== null) sol = solveCubeMulti(st).map(moveName).join(' ');
    } catch {
      sol = '';
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), sol === '' ? '\n' : sol + '\n');
  }
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();

export { parseCube, toFacelets, applyMove, solveCube, solveCubeMulti, inverseState, buildTables, MOVES };
