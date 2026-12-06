// Rubik's Cube solver — my own implementation of Herbert Kociemba's two-phase
// algorithm, written from scratch for the make.fun competition
// "Build the best Rubik's Cube solver, 6 December 2026".
//
// How it works:
//  * A cube is held as cubies: corner permutation + orientation, edge
//    permutation + orientation.
//  * The 18 face moves are derived from 3D geometry: every facelet has a
//    position and an outward normal, a face turn rotates the layer by 90
//    degrees, and the resulting facelet permutation is read off and parsed
//    back into a cubie move. No move table is copied from anywhere.
//  * Phase 1 drives the cube into the subgroup G1 (all edges and corners
//    oriented, the four middle-slice edges inside the middle slice) using
//    three pruning tables (flip x twist, slice x flip, slice x twist).
//  * Phase 2 finishes the cube with only U, D, R2, L2, F2, B2, using two
//    pruning tables (corner x slice, edge x slice).
//  * All pruning tables are computed at startup by breadth-first search;
//    nothing large is shipped in the repository.
//  * The search is an iterative-deepening depth-first search bounded by a
//    fixed number of nodes, never by the wall clock, and it uses no random
//    numbers, so two runs write byte-identical answers.
//
// Node 22, no dependencies, no network. Reads /input/<id>/cube.txt and
// writes /output/<id>/solution.txt (MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR
// stand in for /input and /output on a local run, as the kit's starter does).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// 1. Cube geometry: facelets, 3D coordinates, face-turn permutations.
// ---------------------------------------------------------------------------

const MOVE_NAMES = [
  'U', 'U2', "U'", 'R', 'R2', "R'",
  'F', 'F2', "F'", 'D', 'D2', "D'",
  'L', 'L2', "L'", 'B', 'B2', "B'",
];
// move m: face = m / 3 | 0 (0 U, 1 R, 2 F, 3 D, 4 L, 5 B),
// variant = m % 3 (0 clockwise, 1 half turn, 2 counter-clockwise).
// Phase 2 may only use these moves (indices into the 18):
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2

// Facelet i: face f = i / 9 | 0, row r and column c inside the face,
// row-major as seen from outside the face. Returns [x, y, z, nx, ny, nz]:
// the sticker's position and its outward normal, with x right, y up, z front.
function faceletGeom(i) {
  const f = (i / 9) | 0, p = i % 9, r = (p / 3) | 0, c = p % 3;
  switch (f) {
    case 0: return [c - 1, 1, r - 1, 0, 1, 0];      // U
    case 1: return [1, 1 - r, 1 - c, 1, 0, 0];      // R
    case 2: return [c - 1, 1 - r, 1, 0, 0, 1];      // F
    case 3: return [c - 1, -1, 1 - r, 0, -1, 0];    // D
    case 4: return [-1, 1 - r, c - 1, -1, 0, 0];    // L
    default: return [1 - c, 1 - r, -1, 0, 0, -1];   // B
  }
}

// Rotate a vector by 90 degrees about an axis (right-hand rule).
// axis 0 = x, 1 = y, 2 = z; sign -1 means -90 deg, +1 means +90 deg.
// A clockwise face turn, seen from outside the face, is -90 deg about the
// face's outward normal.
function rot(v, axis, sign) {
  const x = v[0], y = v[1], z = v[2];
  if (axis === 0) return sign < 0 ? [x, z, -y] : [x, -z, y];
  if (axis === 1) return sign < 0 ? [-z, y, x] : [z, y, -x];
  return sign < 0 ? [y, -x, z] : [-y, x, z];
}

// The six clockwise face turns: rotation axis, sign, and which layer moves.
const FACE_TURN = [
  { axis: 1, sign: -1, coord: 1, val: 1 },   // U
  { axis: 0, sign: -1, coord: 0, val: 1 },   // R
  { axis: 2, sign: -1, coord: 2, val: 1 },   // F
  { axis: 1, sign: 1, coord: 1, val: -1 },   // D
  { axis: 0, sign: 1, coord: 0, val: -1 },   // L
  { axis: 2, sign: 1, coord: 2, val: -1 },   // B
];

const GEOM = [];
for (let i = 0; i < 54; i++) GEOM.push(faceletGeom(i));
const GEOM_INDEX = new Map();
for (let i = 0; i < 54; i++) GEOM_INDEX.set(GEOM[i].join(','), i);

// faceletPerm[face][i] = the facelet the sticker at i moves to under a
// clockwise turn of that face.
function faceletPerm(face) {
  const t = FACE_TURN[face];
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const g = GEOM[i];
    if (g[t.coord] !== t.val) { perm[i] = i; continue; }
    const p2 = rot([g[0], g[1], g[2]], t.axis, t.sign);
    const n2 = rot([g[3], g[4], g[5]], t.axis, t.sign);
    perm[i] = GEOM_INDEX.get(p2[0] + ',' + p2[1] + ',' + p2[2] + ',' + n2[0] + ',' + n2[1] + ',' + n2[2]);
  }
  return perm;
}

// ---------------------------------------------------------------------------
// 2. Cubies: parsing a 54-letter facelet string, multiplying cubes.
// ---------------------------------------------------------------------------

// Corner and edge facelets in Kociemba's order. Corners: URF, UFL, ULB, UBR,
// DFR, DLF, DBL, DRB. Edges: UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];

const SOLVED = 'U'.repeat(9) + 'R'.repeat(9) + 'F'.repeat(9) + 'D'.repeat(9) + 'L'.repeat(9) + 'B'.repeat(9);

// A cubie is identified by the set of colours on its stickers; build the
// lookup from the solved cube, where a cubie's stickers sit on its home faces.
const CORNER_BY_COLORS = {};
const EDGE_BY_COLORS = {};
for (let c = 0; c < 8; c++) {
  const key = CORNER_FACELET[c].map((f) => 'URFDLB'[(f / 9) | 0]).sort().join('');
  CORNER_BY_COLORS[key] = c;
}
for (let e = 0; e < 12; e++) {
  const key = EDGE_FACELET[e].map((f) => 'URFDLB'[(f / 9) | 0]).sort().join('');
  EDGE_BY_COLORS[key] = e;
}

// Parse a 54-letter facelet string (Kociemba order, faces U R F D L B)
// into corner permutation/orientation and edge permutation/orientation.
// Orientation follows Kociemba: a corner's orientation is the slot holding
// its U/D colour; an edge is oriented when its primary colour (its U/D
// colour, or its F/B colour for the four middle-slice edges) sits on the
// position's reference facelet — the U/D facelet for a U/D slot, the F/B
// facelet for a middle slot.
function parseFacelets(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i];
    cp[i] = CORNER_BY_COLORS[[s[fl[0]], s[fl[1]], s[fl[2]]].sort().join('')];
    co[i] = 0;
    for (let j = 0; j < 3; j++) {
      if (s[fl[j]] === 'U' || s[fl[j]] === 'D') { co[i] = j; break; }
    }
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i];
    ep[i] = EDGE_BY_COLORS[[s[fl[0]], s[fl[1]]].sort().join('')];
    // Orientation: the edge is oriented when the cubie's primary colour
    // (its U/D colour, or its F/B colour for the four middle-slice edges)
    // sits on the position's reference facelet, fl[0] — the U/D facelet
    // for a U/D slot, the F/B facelet for a middle slot. Defined this way,
    // the twist a move imparts depends only on the move and the positions,
    // so orientations compose by addition.
    const primary = ep[i] < 4 ? 'U' : ep[i] < 8 ? 'D' : ep[i] < 10 ? 'F' : 'B';
    eo[i] = s[fl[0]] === primary ? 0 : 1;
  }
  return { cp, co, ep, eo };
}

// multiply(a, b): the cube reached by doing a, then b. The piece at position
// i afterwards is the piece b moves there, which a had at b.cp[i]; its
// orientation is a's orientation of that piece plus b's twist at i.
function multiply(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const j = b.cp[i];
    cp[i] = a.cp[j];
    co[i] = (a.co[j] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const j = b.ep[i];
    ep[i] = a.ep[j];
    eo[i] = (a.eo[j] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

function identityCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

// The 18 moves, derived from geometry: turn a face of the solved cube and
// parse the result; the double and counter-clockwise turns are compositions.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  const perm = faceletPerm(f);
  const moved = new Array(54);
  for (let i = 0; i < 54; i++) moved[perm[i]] = SOLVED[i];
  const base = parseFacelets(moved.join(''));
  const dbl = multiply(base, base);
  MOVES.push(base, dbl, multiply(dbl, base));
}

// Apply a move to a cube in place (scratch arrays keep it allocation-free).
const TMP_CP = new Array(8), TMP_CO = new Array(8), TMP_EP = new Array(12), TMP_EO = new Array(12);
function applyMove(c, m) {
  const mv = MOVES[m];
  for (let i = 0; i < 8; i++) {
    const j = mv.cp[i];
    TMP_CP[i] = c.cp[j];
    TMP_CO[i] = (c.co[j] + mv.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const j = mv.ep[i];
    TMP_EP[i] = c.ep[j];
    TMP_EO[i] = (c.eo[j] + mv.eo[i]) % 2;
  }
  for (let i = 0; i < 8; i++) { c.cp[i] = TMP_CP[i]; c.co[i] = TMP_CO[i]; }
  for (let i = 0; i < 12; i++) { c.ep[i] = TMP_EP[i]; c.eo[i] = TMP_EO[i]; }
  return c;
}

function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// ---------------------------------------------------------------------------
// 3. Coordinates: twist, flip, slice, corner and edge permutations.
// ---------------------------------------------------------------------------

const POW3 = [1, 3, 9, 27, 81, 243, 729];
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([]);
  for (let k = 0; k <= 12; k++) {
    if (k === 0) CNK[n][k] = 1;
    else if (k > n) CNK[n][k] = 0;
    else CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
  }
}

// Twist: base-3 number over the first seven corner orientations.
function getTwist(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t += co[i] * POW3[i];
  return t;
}
function setTwist(t) {
  const co = new Array(8).fill(0);
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; t = (t / 3) | 0; s += co[i]; }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}

// Flip: bit i of the first eleven edge orientations.
function getFlip(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f += eo[i] * (1 << i);
  return f;
}
function setFlip(f) {
  const eo = new Array(12).fill(0);
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = (f >> i) & 1; s += eo[i]; }
  eo[11] = s % 2;
  return eo;
}

// Slice: the combination of the four positions holding the middle-slice
// edges (cubies 8..11), ranked as C(p0,1)+C(p1,2)+C(p2,3)+C(p3,4). The
// solved cube has its middle edges at positions 8,9,10,11, whose rank is
// 494, so the coordinate is 494 minus that rank: 0 exactly when the four
// middle edges are inside the middle slice, which is the phase-1 goal.
function getSlice(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return 494 - (CNK[pos[0]][1] + CNK[pos[1]][2] + CNK[pos[2]][3] + CNK[pos[3]][4]);
}
function setSliceEp(s) {
  // Unrank the combination: largest n with C(n, j+1) <= remainder, j = 3..0.
  // The coordinate is 494 minus the combinadic rank, so un-rank 494 - s.
  const pos = new Array(4);
  let rem = 494 - s;
  for (let j = 3; j >= 0; j--) {
    let n = j;
    while (CNK[n + 1][j + 1] <= rem) n++;
    pos[j] = n;
    rem -= CNK[n][j + 1];
  }
  const ep = new Array(12);
  let u = 0;
  for (let i = 0; i < 12; i++) {
    if (pos.includes(i)) ep[i] = 8 + pos.indexOf(i);
    else ep[i] = u++;
  }
  return ep;
}

// Corner permutation: Lehmer code over cp[0..7].
function getCornPerm(cp) {
  let idx = 0;
  for (let i = 0; i < 7; i++) {
    let c = 0;
    for (let j = i + 1; j < 8; j++) if (cp[j] < cp[i]) c++;
    idx += c * FACT[7 - i];
  }
  return idx;
}
function setCornPerm(idx) {
  const avail = [0, 1, 2, 3, 4, 5, 6, 7];
  const cp = new Array(8);
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    cp[i] = avail.splice(q, 1)[0];
  }
  return cp;
}

// Edge permutation of the eight U/D edges, over ep[0..7].
function getEdgePerm(ep) {
  let idx = 0;
  for (let i = 0; i < 7; i++) {
    let c = 0;
    for (let j = i + 1; j < 8; j++) if (ep[j] < ep[i]) c++;
    idx += c * FACT[7 - i];
  }
  return idx;
}
function setEdgePerm(idx) {
  const avail = [0, 1, 2, 3, 4, 5, 6, 7];
  const ep = new Array(12);
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    ep[i] = avail.splice(q, 1)[0];
  }
  ep[8] = 8; ep[9] = 9; ep[10] = 10; ep[11] = 11;
  return ep;
}

// Permutation of the four middle-slice edges among positions 8..11.
function getSlicePerm(ep) {
  let idx = 0;
  for (let i = 0; i < 3; i++) {
    let c = 0;
    for (let j = i + 1; j < 4; j++) if (ep[8 + j] < ep[8 + i]) c++;
    idx += c * FACT[3 - i];
  }
  return idx;
}
function setSlicePerm(idx) {
  const avail = [0, 1, 2, 3];
  const ep = new Array(12);
  for (let i = 0; i < 8; i++) ep[i] = i;
  for (let i = 0; i < 4; i++) {
    const f = FACT[3 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    ep[8 + i] = 8 + avail.splice(q, 1)[0];
  }
  return ep;
}

// ---------------------------------------------------------------------------
// 4. Move tables, built by applying the moves to one coordinate at a time.
// ---------------------------------------------------------------------------

let TWIST_MOVE, FLIP_MOVE, SLICE_MOVE;
let CORN_MOVE, EDGE_MOVE, SLICE2_MOVE;

function buildMoveTables() {
  TWIST_MOVE = new Int16Array(2187 * 18);
  FLIP_MOVE = new Int16Array(2048 * 18);
  SLICE_MOVE = new Int16Array(495 * 18);
  const id = identityCube();
  for (let t = 0; t < 2187; t++) {
    const c = { cp: id.cp.slice(), co: setTwist(t), ep: id.ep.slice(), eo: id.eo.slice() };
    for (let m = 0; m < 18; m++) {
      const d = cloneCube(c);
      applyMove(d, m);
      TWIST_MOVE[t * 18 + m] = getTwist(d.co);
    }
  }
  for (let f = 0; f < 2048; f++) {
    const c = { cp: id.cp.slice(), co: id.co.slice(), ep: id.ep.slice(), eo: setFlip(f) };
    for (let m = 0; m < 18; m++) {
      const d = cloneCube(c);
      applyMove(d, m);
      FLIP_MOVE[f * 18 + m] = getFlip(d.eo);
    }
  }
  for (let s = 0; s < 495; s++) {
    const c = { cp: id.cp.slice(), co: id.co.slice(), ep: setSliceEp(s), eo: id.eo.slice() };
    for (let m = 0; m < 18; m++) {
      const d = cloneCube(c);
      applyMove(d, m);
      SLICE_MOVE[s * 18 + m] = getSlice(d.ep);
    }
  }
  CORN_MOVE = new Int32Array(40320 * 10);
  EDGE_MOVE = new Int32Array(40320 * 10);
  SLICE2_MOVE = new Int16Array(24 * 10);
  for (let c = 0; c < 40320; c++) {
    const cube = { cp: setCornPerm(c), co: id.co.slice(), ep: id.ep.slice(), eo: id.eo.slice() };
    for (let k = 0; k < 10; k++) {
      const d = cloneCube(cube);
      applyMove(d, P2[k]);
      CORN_MOVE[c * 10 + k] = getCornPerm(d.cp);
    }
  }
  for (let e = 0; e < 40320; e++) {
    const cube = { cp: id.cp.slice(), co: id.co.slice(), ep: setEdgePerm(e), eo: id.eo.slice() };
    for (let k = 0; k < 10; k++) {
      const d = cloneCube(cube);
      applyMove(d, P2[k]);
      EDGE_MOVE[e * 10 + k] = getEdgePerm(d.ep);
    }
  }
  for (let s = 0; s < 24; s++) {
    const cube = { cp: id.cp.slice(), co: id.co.slice(), ep: setSlicePerm(s), eo: id.eo.slice() };
    for (let k = 0; k < 10; k++) {
      const d = cloneCube(cube);
      applyMove(d, P2[k]);
      SLICE2_MOVE[s * 10 + k] = getSlicePerm(d.ep);
    }
  }
}

// ---------------------------------------------------------------------------
// 5. Pruning tables, computed by breadth-first search at startup.
// ---------------------------------------------------------------------------

function buildPrune(n, moves, next) {
  const tab = new Int8Array(n).fill(-1);
  const q = new Int32Array(n);
  tab[0] = 0;
  q[0] = 0;
  let head = 0, tail = 1;
  while (head < tail) {
    const s = q[head++];
    const d = tab[s];
    for (let m = 0; m < moves; m++) {
      const s2 = next(s, m);
      if (tab[s2] < 0) { tab[s2] = d + 1; q[tail++] = s2; }
    }
  }
  return tab;
}

let FLIP_TWIST, SLICE_FLIP, SLICE_TWIST, CORN_SLICE, EDGE_SLICE;

function buildPruneTables() {
  FLIP_TWIST = buildPrune(2187 * 2048, 18, (s, m) => {
    const t = s >> 11, f = s & 2047;
    return TWIST_MOVE[t * 18 + m] * 2048 + FLIP_MOVE[f * 18 + m];
  });
  SLICE_FLIP = buildPrune(495 * 2048, 18, (s, m) => {
    const sl = (s / 2048) | 0, f = s & 2047;
    return SLICE_MOVE[sl * 18 + m] * 2048 + FLIP_MOVE[f * 18 + m];
  });
  SLICE_TWIST = buildPrune(495 * 2187, 18, (s, m) => {
    const sl = (s / 2187) | 0, t = s % 2187;
    return SLICE_MOVE[sl * 18 + m] * 2187 + TWIST_MOVE[t * 18 + m];
  });
  CORN_SLICE = buildPrune(40320 * 24, 10, (s, m) => {
    const c = (s / 24) | 0, sp = s % 24;
    return CORN_MOVE[c * 10 + m] * 24 + SLICE2_MOVE[sp * 10 + m];
  });
  EDGE_SLICE = buildPrune(40320 * 24, 10, (s, m) => {
    const e = (s / 24) | 0, sp = s % 24;
    return EDGE_MOVE[e * 10 + m] * 24 + SLICE2_MOVE[sp * 10 + m];
  });
}

// ---------------------------------------------------------------------------
// 6. Search: iterative-deepening two-phase search, bounded by node count.
// ---------------------------------------------------------------------------

// Total search nodes for the whole set of ten cubes; the budget is shared
// out evenly over the cubes that are still to come, so a cube that finishes
// early leaves its share to the harder ones. No wall clock is ever read.
// Sized so that every cube can reach a 20-move solution (about 4M nodes)
// and still look for a shorter one, while the whole run stays well inside
// the 60-second limit: the search runs at roughly 15M nodes per second.
const TOTAL_NODES = 120000000;
const TARGET_LEN = 18; // stop working on a cube once it is this short
const MAX_PHASE1 = 12; // no phase 1 ever needs more than 12 moves
const MAX_PHASE2 = 18; // no phase 2 ever needs more than 18 moves

let nodes = 0;
let nodeLimit = 0;
let aborted = false;
let stopSearch = false;
let fallbackMode = false;
let bestLen = 23;
let bestMoves = [];
let pathLen1 = 0;
let pathLen2 = 0;
const PATH1 = new Array(13).fill(0);
const PATH2 = new Array(19).fill(0);

function h1(flip, twist, slice) {
  const a = FLIP_TWIST[twist * 2048 + flip];
  const b = SLICE_FLIP[slice * 2048 + flip];
  const c = SLICE_TWIST[slice * 2187 + twist];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
}

function h2(corn, edge, sp) {
  const a = CORN_SLICE[corn * 24 + sp];
  const b = EDGE_SLICE[edge * 24 + sp];
  return a > b ? a : b;
}

// A move may not follow a move on the same face, and a move on the opposite
// face may only follow if its face comes later in the order U R F D L B:
// two neighbouring moves on opposite faces commute, so each such pair has
// one canonical order and the other is never needed.
function moveAllowed(m, lastFace) {
  if (lastFace < 0) return true;
  const f = (m / 3) | 0;
  if (f === lastFace) return false;
  if (f === (lastFace + 3) % 6 && f < lastFace) return false;
  return true;
}

function replay(cube, moves, n) {
  const c = cloneCube(cube);
  for (let i = 0; i < n; i++) applyMove(c, moves[i]);
  return c;
}

function dfs2(corn, edge, sp, depthLeft, lastFace) {
  if (aborted) return false;
  nodes++;
  if (nodes >= nodeLimit) { aborted = true; return false; }
  if (depthLeft <= 0) return depthLeft === 0 && corn === 0 && edge === 0 && sp === 0;
  if (h2(corn, edge, sp) > depthLeft) return false;
  for (let k = 0; k < 10; k++) {
    const m = P2[k];
    if (!moveAllowed(m, lastFace)) continue;
    const nc = CORN_MOVE[corn * 10 + k];
    const ne = EDGE_MOVE[edge * 10 + k];
    const ns = SLICE2_MOVE[sp * 10 + k];
    PATH2[pathLen2++] = m;
    const found = dfs2(nc, ne, ns, depthLeft - 1, (m / 3) | 0);
    if (found) return true;
    pathLen2--;
    if (aborted) return false;
  }
  return false;
}

// Phase 2: iterative deepening from the heuristic up to maxDepth; returns
// the first (hence shortest) completion found, or null.
function phase2(corn, edge, sp, maxDepth) {
  const h = h2(corn, edge, sp);
  for (let d = Math.max(0, h); d <= maxDepth; d++) {
    pathLen2 = 0;
    if (dfs2(corn, edge, sp, d, -1)) return PATH2.slice(0, d);
    if (aborted) return null;
  }
  return null;
}

function dfs1(flip, twist, slice, depthLeft, lastFace, cube) {
  if (aborted || stopSearch) return;
  nodes++;
  if (nodes >= nodeLimit) { aborted = true; return; }
  if (depthLeft === 0) {
    if (flip === 0 && twist === 0 && slice === 0) {
      const d1 = pathLen1;
      const maxD2 = Math.min(MAX_PHASE2, bestLen - 1 - d1);
      const g1 = replay(cube, PATH1, d1);
      const corn = getCornPerm(g1.cp);
      const edge = getEdgePerm(g1.ep);
      const sp = getSlicePerm(g1.ep);
      if (maxD2 >= h2(corn, edge, sp)) {
        const sol2 = phase2(corn, edge, sp, maxD2);
        if (sol2 !== null) {
          const total = d1 + sol2.length;
          if (total < bestLen) {
            bestLen = total;
            bestMoves = PATH1.slice(0, d1).concat(sol2);
            if (bestLen <= TARGET_LEN || (fallbackMode && bestLen <= 30)) stopSearch = true;
          }
        }
      }
    }
    return;
  }
  if (h1(flip, twist, slice) > depthLeft) return;
  for (let m = 0; m < 18; m++) {
    if (!moveAllowed(m, lastFace)) continue;
    const nf = FLIP_MOVE[flip * 18 + m];
    const nt = TWIST_MOVE[twist * 18 + m];
    const ns = SLICE_MOVE[slice * 18 + m];
    PATH1[pathLen1++] = m;
    dfs1(nf, nt, ns, depthLeft - 1, (m / 3) | 0, cube);
    pathLen1--;
    if (aborted || stopSearch) return;
  }
}

function solveCube(cube) {
  const flip = getFlip(cube.eo);
  const twist = getTwist(cube.co);
  const slice = getSlice(cube.ep);
  const h0 = h1(flip, twist, slice);
  bestLen = 23;
  bestMoves = [];
  aborted = false;
  stopSearch = false;
  fallbackMode = false;
  // Stage A: look for a solution of at most 22 moves.
  for (let d1 = h0; d1 <= MAX_PHASE1; d1++) {
    pathLen1 = 0;
    dfs1(flip, twist, slice, d1, -1, cube);
    if (aborted || stopSearch) break;
  }
  if (bestLen > 22) {
    // Stage B: anything at all, up to 12 + 18 moves; stop at the first one.
    bestLen = 31;
    bestMoves = [];
    aborted = false;
    stopSearch = false;
    fallbackMode = true;
    for (let d1 = h0; d1 <= MAX_PHASE1; d1++) {
      pathLen1 = 0;
      dfs1(flip, twist, slice, d1, -1, cube);
      if (aborted || stopSearch) break;
    }
    if (bestLen > 30) { bestLen = 0; bestMoves = []; }
  }
  return bestMoves;
}

// ---------------------------------------------------------------------------
// 7. Main: read the set, solve every cube, write the answers.
// ---------------------------------------------------------------------------

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildMoveTables();
buildPruneTables();

const ids = readdirSync(INPUT).sort();
let cubesLeft = ids.length;
for (const id of ids) {
  const s = readFileSync(join(INPUT, id, 'cube.txt'), 'utf8').trim();
  const cube = parseFacelets(s);
  const share = Math.floor((TOTAL_NODES - nodes) / cubesLeft);
  nodeLimit = nodes + share;
  const moves = solveCube(cube);
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
  cubesLeft--;
}
