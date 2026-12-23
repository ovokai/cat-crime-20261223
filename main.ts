// Cat Crime Scene: Wordless Comedy
// A program that renders ONE wordless comic illustration: a proud house cat
// sitting primly beside the overturned flowerpot it definitely did not knock
// over. No caption, no lettering, no speech bubbles -- the gag is staged
// visually: soil spill, a trail of paw prints, blank evidence markers, one
// dusty paw, a crooked picture frame, and a slightly tilted halo.
//
// Zero dependencies: PNG encoding (zlib + CRC32) and all rasterisation
// (shapes, gradients, soft shadows) are hand-rolled on the standard library.
// The scene is drawn at 2x and box-downsampled for anti-aliasing.

import { deflateSync } from "node:zlib";
import { mkdirSync, readdirSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";

// ---------------------------------------------------------------------------
// Step 1: canvas + colour plumbing
// ---------------------------------------------------------------------------
const W = 1024;
const H = 1024;
const SS = 2; // supersample factor
const CW = W * SS;
const CH = H * SS;
const px = new Uint8ClampedArray(CW * CH * 4);

type RGBA = [number, number, number, number];
const rgb = (r: number, g: number, b: number, a = 255): RGBA => [r, g, b, a];

function blend(x: number, y: number, c: RGBA) {
  if (x < 0 || y < 0 || x >= CW || y >= CH) return;
  const i = (y * CW + x) * 4;
  const a = c[3] / 255;
  px[i] = c[0] * a + px[i] * (1 - a);
  px[i + 1] = c[1] * a + px[i + 1] * (1 - a);
  px[i + 2] = c[2] * a + px[i + 2] * (1 - a);
  px[i + 3] = 255;
}

// deterministic pseudo-random for speckles / grain (same picture every run)
let seed = 123456789;
function rnd(): number {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
}

// ---------------------------------------------------------------------------
// Step 2: shape primitives (all coordinates in 1024-space)
// ---------------------------------------------------------------------------
function fillRect(x: number, y: number, w: number, h: number, c: RGBA) {
  const x0 = Math.round(x * SS), y0 = Math.round(y * SS);
  const x1 = Math.round((x + w) * SS), y1 = Math.round((y + h) * SS);
  for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) blend(i, j, c);
}

function gradRect(x: number, y: number, w: number, h: number, top: RGBA, bot: RGBA) {
  const x0 = Math.round(x * SS), y0 = Math.round(y * SS);
  const x1 = Math.round((x + w) * SS), y1 = Math.round((y + h) * SS);
  for (let j = y0; j < y1; j++) {
    const t = (j - y0) / Math.max(1, y1 - y0);
    const c = rgb(
      top[0] + (bot[0] - top[0]) * t,
      top[1] + (bot[1] - top[1]) * t,
      top[2] + (bot[2] - top[2]) * t,
      top[3] + (bot[3] - top[3]) * t,
    );
    for (let i = x0; i < x1; i++) blend(i, j, c);
  }
}

function ellipse(cx: number, cy: number, rx: number, ry: number, c: RGBA, rot = 0) {
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const ext = Math.max(rx, ry) + 2;
  const x0 = Math.floor((cx - ext) * SS), x1 = Math.ceil((cx + ext) * SS);
  const y0 = Math.floor((cy - ext) * SS), y1 = Math.ceil((cy + ext) * SS);
  for (let j = y0; j < y1; j++) {
    for (let i = x0; i < x1; i++) {
      const dx = i / SS - cx, dy = j / SS - cy;
      const u = (dx * cos + dy * sin) / rx;
      const v = (-dx * sin + dy * cos) / ry;
      if (u * u + v * v <= 1) blend(i, j, c);
    }
  }
}

function ellipseRing(cx: number, cy: number, rx: number, ry: number, width: number, c: RGBA, rot = 0) {
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const ext = Math.max(rx, ry) + width + 2;
  const x0 = Math.floor((cx - ext) * SS), x1 = Math.ceil((cx + ext) * SS);
  const y0 = Math.floor((cy - ext) * SS), y1 = Math.ceil((cy + ext) * SS);
  for (let j = y0; j < y1; j++) {
    for (let i = x0; i < x1; i++) {
      const dx = i / SS - cx, dy = j / SS - cy;
      const u = (dx * cos + dy * sin) / rx;
      const v = (-dx * sin + dy * cos) / ry;
      const d = Math.sqrt(u * u + v * v);
      if (Math.abs(d - 1) * Math.min(rx, ry) <= width / 2) blend(i, j, c);
    }
  }
}

type Pt = [number, number];

function polygon(pts: Pt[], c: RGBA) {
  let minY = Infinity, maxY = -Infinity;
  for (const p of pts) { minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
  const y0 = Math.floor(minY * SS), y1 = Math.ceil(maxY * SS);
  for (let j = y0; j < y1; j++) {
    const y = j / SS;
    const xs: number[] = [];
    for (let k = 0; k < pts.length; k++) {
      const [ax, ay] = pts[k];
      const [bx, by] = pts[(k + 1) % pts.length];
      if ((ay <= y && by > y) || (by <= y && ay > y)) {
        xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xa = Math.round(xs[k] * SS), xb = Math.round(xs[k + 1] * SS);
      for (let i = xa; i < xb; i++) blend(i, j, c);
    }
  }
}

function capsule(a: Pt, b: Pt, r: number, c: RGBA) {
  const x0 = Math.floor((Math.min(a[0], b[0]) - r - 1) * SS);
  const x1 = Math.ceil((Math.max(a[0], b[0]) + r + 1) * SS);
  const y0 = Math.floor((Math.min(a[1], b[1]) - r - 1) * SS);
  const y1 = Math.ceil((Math.max(a[1], b[1]) + r + 1) * SS);
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy || 1;
  for (let j = y0; j < y1; j++) {
    for (let i = x0; i < x1; i++) {
      const x = i / SS, y = j / SS;
      let t = ((x - a[0]) * dx + (y - a[1]) * dy) / len2;
      t = Math.max(0, Math.min(1, t));
      const ex = a[0] + t * dx - x, ey = a[1] + t * dy - y;
      if (ex * ex + ey * ey <= r * r) blend(i, j, c);
    }
  }
}

function polyline(pts: Pt[], r: number, c: RGBA) {
  for (let k = 0; k + 1 < pts.length; k++) capsule(pts[k], pts[k + 1], r, c);
  if (pts.length === 1) ellipse(pts[0][0], pts[0][1], r, r, c);
}

// arc of points on an ellipse, angles in radians
function arcPts(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, n = 40): Pt[] {
  const pts: Pt[] = [];
  for (let k = 0; k <= n; k++) {
    const a = a0 + ((a1 - a0) * k) / n;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return pts;
}

// quadratic bezier points
function bez(a: Pt, ctrl: Pt, b: Pt, n = 30): Pt[] {
  const pts: Pt[] = [];
  for (let k = 0; k <= n; k++) {
    const t = k / n, u = 1 - t;
    pts.push([
      u * u * a[0] + 2 * u * t * ctrl[0] + t * t * b[0],
      u * u * a[1] + 2 * u * t * ctrl[1] + t * t * b[1],
    ]);
  }
  return pts;
}

function roundedRect(x: number, y: number, w: number, h: number, r: number, c: RGBA) {
  fillRect(x + r, y, w - 2 * r, h, c);
  fillRect(x, y + r, w, h - 2 * r, c);
  ellipse(x + r, y + r, r, r, c);
  ellipse(x + w - r, y + r, r, r, c);
  ellipse(x + r, y + h - r, r, r, c);
  ellipse(x + w - r, y + h - r, r, r, c);
}

function shadow(cx: number, cy: number, rx: number, ry: number, alpha = 60) {
  ellipse(cx, cy, rx, ry, rgb(70, 45, 30, alpha));
  ellipse(cx, cy, rx * 0.75, ry * 0.75, rgb(70, 45, 30, alpha));
}

// ---------------------------------------------------------------------------
// Step 3: the room -- warm wall, skirting board, wooden floor, rug, sunlight
// ---------------------------------------------------------------------------
const WALL_TOP = rgb(253, 238, 214);
const WALL_BOT = rgb(246, 214, 170);
gradRect(0, 0, W, 706, WALL_TOP, WALL_BOT);

// soft sun patch slanting across the wall
polygon([[600, 0], [1024, 0], [1024, 420], [760, 706], [520, 706]], rgb(255, 246, 200, 70));

// skirting board
fillRect(0, 682, W, 24, rgb(255, 250, 238));
fillRect(0, 682, W, 4, rgb(232, 205, 168));

// floor with perspective boards
gradRect(0, 706, W, H - 706, rgb(196, 138, 88), rgb(150, 96, 58));
for (let k = 0; k < 5; k++) {
  const y = 706 + [38, 84, 140, 210, 300][k];
  fillRect(0, y, W, 3, rgb(120, 74, 42, 140));
}
for (let k = -4; k <= 8; k++) {
  polyline([[512 + k * 90, 706], [512 + k * 210, 1024]], 2, rgb(120, 74, 42, 110));
}
// a few wood-grain streaks
for (let k = 0; k < 90; k++) {
  const x = rnd() * W, y = 720 + rnd() * 290, len = 30 + rnd() * 90;
  polyline([[x, y], [x + len, y + (rnd() - 0.5) * 6]], 1.4, rgb(110, 66, 38, 60));
}

// rug under the whole scene
ellipse(512, 902, 478, 128, rgb(172, 74, 66));
ellipseRing(512, 902, 448, 114, 7, rgb(232, 196, 150));
ellipseRing(512, 902, 392, 92, 5, rgb(232, 196, 150, 170));
ellipse(512, 902, 478, 128, rgb(255, 230, 190, 26));

// crooked picture frame on the wall (knocked askew, fish inside, no text)
{
  const cx = 238, cy = 252, ang = -0.14;
  const rot = (p: Pt): Pt => [
    cx + (p[0] - cx) * Math.cos(ang) - (p[1] - cy) * Math.sin(ang),
    cy + (p[0] - cx) * Math.sin(ang) + (p[1] - cy) * Math.cos(ang),
  ];
  const frame: Pt[] = [[128, 162], [348, 162], [348, 342], [128, 342]].map(rot);
  const inner: Pt[] = [[148, 182], [328, 182], [328, 322], [148, 322]].map(rot);
  polygon(frame.map((p) => [p[0] + 8, p[1] + 12] as Pt), rgb(120, 84, 50, 70));
  polygon(frame, rgb(146, 96, 58));
  polygon(inner, rgb(214, 236, 238));
  // little fish silhouette
  const fishC = rot([228, 252]);
  ellipse(fishC[0], fishC[1], 52, 26, rgb(64, 150, 160), ang);
  polygon([[272, 252], [312, 224], [312, 280]].map(rot), rgb(64, 150, 160));
  const eye = rot([198, 244]);
  ellipse(eye[0], eye[1], 5, 5, rgb(30, 60, 70));
  for (const [bx, by, br] of [[176, 214, 7], [196, 196, 5], [292, 210, 6]] as const) {
    const b = rot([bx, by]);
    ellipseRing(b[0], b[1], br, br, 2.5, rgb(120, 190, 200));
  }
}

// ---------------------------------------------------------------------------
// Step 4: the crime scene -- overturned flowerpot, soil, plant, paw prints
// ---------------------------------------------------------------------------
const TERRA = rgb(196, 102, 62);
const TERRA_D = rgb(164, 78, 46);
const TERRA_L = rgb(222, 134, 88);
const SOIL = rgb(94, 64, 42);
const SOIL_D = rgb(70, 46, 30);
const SOIL_L = rgb(126, 92, 60);

shadow(262, 922, 210, 40, 55);
shadow(662, 946, 240, 42, 60);

// soil spill first (under the pot mouth, fanning toward the cat and viewer)
ellipse(408, 912, 165, 56, SOIL);
ellipse(486, 934, 125, 44, SOIL);
ellipse(352, 892, 110, 46, SOIL_D);
ellipse(440, 900, 100, 40, SOIL_L);
ellipse(420, 884, 74, 34, SOIL); // heap still pouring from the mouth
ellipse(540, 948, 72, 26, SOIL_D);
// soil speckles and crumbs
for (let k = 0; k < 260; k++) {
  const a = rnd() * Math.PI * 2, rr = Math.sqrt(rnd());
  const x = 450 + Math.cos(a) * rr * 185, y = 896 + Math.sin(a) * rr * 58;
  const s = 2 + rnd() * 5;
  ellipse(x, y, s, s * 0.7, rnd() < 0.5 ? SOIL_D : SOIL_L);
}
for (let k = 0; k < 40; k++) {
  const x = 330 + rnd() * 380, y = 880 + rnd() * 110;
  ellipse(x, y, 2.5 + rnd() * 3.5, 2 + rnd() * 2.5, SOIL_D);
}

// the fallen plant: stems splayed out of the pot mouth, leaves everywhere
const LEAF = rgb(74, 156, 84);
const LEAF_D = rgb(52, 122, 64);
const LEAF_L = rgb(112, 190, 104);
const stemEnds: Pt[] = [[486, 756], [528, 806], [452, 706], [548, 872], [408, 682]];
for (const e of stemEnds) {
  polyline(bez([392, 848], [(392 + e[0]) / 2 - 10, Math.min(848, e[1]) - 70], e), 7, LEAF_D);
}
function leaf(x: number, y: number, len: number, ang: number, c: RGBA) {
  ellipse(x + Math.cos(ang) * len * 0.4, y + Math.sin(ang) * len * 0.4, len * 0.55, len * 0.24, c, ang);
  polyline([[x, y], [x + Math.cos(ang) * len * 0.85, y + Math.sin(ang) * len * 0.85]], 2, LEAF_D);
}
for (const e of stemEnds) {
  leaf(e[0], e[1], 92, -0.6 + rnd() * 0.5, LEAF);
  leaf(e[0], e[1], 78, 0.3 + rnd() * 0.6, LEAF_L);
  leaf(e[0], e[1], 70, 2.5 + rnd() * 0.5, LEAF_D);
  leaf(e[0], e[1], 64, -1.7 + rnd() * 0.5, LEAF_L);
}
// a couple of leaves that flew further
leaf(618, 968, 58, 0.5, LEAF);
leaf(150, 962, 52, 2.9, LEAF_L);
leaf(700, 982, 46, 0.1, LEAF_D);

// overturned terracotta pot, lying on its side, mouth facing the cat
polygon([[158, 748], [352, 726], [352, 922], [158, 900]], TERRA); // body
polygon([[158, 748], [352, 726], [352, 782], [158, 800]], TERRA_L); // top light
polygon([[158, 856], [352, 864], [352, 922], [158, 900]], TERRA_D); // underside shade
ellipse(158, 824, 30, 76, TERRA_D); // base end
ellipse(158, 824, 20, 62, TERRA);
// rim band at the mouth
polygon([[318, 720], [368, 716], [368, 930], [318, 926]], TERRA_D);
polygon([[318, 720], [368, 716], [368, 756], [318, 760]], TERRA_L);
ellipse(368, 823, 34, 107, TERRA); // rim face
ellipse(368, 823, 24, 92, rgb(58, 38, 26)); // dark inside
ellipse(374, 840, 18, 66, SOIL_D); // soil still in the mouth
// crack lines on the pot
polyline([[210, 760], [238, 806], [224, 852], [252, 892]], 3, rgb(120, 58, 34));
polyline([[238, 806], [282, 824]], 2.5, rgb(120, 58, 34));
// terracotta shards
polygon([[420, 946], [462, 934], [452, 962]], TERRA);
polygon([[300, 958], [332, 948], [326, 972]], TERRA_D);
polygon([[556, 872], [584, 864], [578, 888]], TERRA_L);

// paw-print trail in the soil, leading straight to the cat
function pawPrint(x: number, y: number, ang: number, s: number, c: RGBA) {
  const cos = Math.cos(ang), sin = Math.sin(ang);
  const at = (dx: number, dy: number): Pt => [x + dx * cos - dy * sin, y + dx * sin + dy * cos];
  const pad = at(0, 4 * s);
  ellipse(pad[0], pad[1], 13 * s, 10 * s, c, ang);
  for (const [dx, dy] of [[-15, -8], [-5, -13], [5, -13], [15, -8]] as const) {
    const t = at(dx * s, dy * s);
    ellipse(t[0], t[1], 5.5 * s, 7 * s, c, ang);
  }
}
const PRINT = rgb(46, 30, 20, 230);

// blank yellow evidence markers (tents with nothing written on them)
function marker(x: number, y: number, s: number) {
  shadow(x, y + 4, 44 * s, 10 * s, 45);
  polygon([[x - 42 * s, y], [x, y - 74 * s], [x + 6 * s, y]], rgb(250, 204, 48)); // front face
  polygon([[x, y - 74 * s], [x + 40 * s, y - 58 * s], [x + 40 * s, y], [x + 6 * s, y]], rgb(226, 172, 32)); // side
  polyline([[x - 42 * s, y], [x, y - 74 * s]], 3 * s, rgb(190, 140, 24));
}
// (markers are placed in the foreground pass after the cat, step 5b)

// ---------------------------------------------------------------------------
// Step 5: the suspect -- a proud orange tabby sitting primly, halo tilted
// ---------------------------------------------------------------------------
const FUR = rgb(240, 150, 66);
const FUR_D = rgb(214, 116, 44);
const FUR_L = rgb(252, 182, 104);
const CREAM = rgb(255, 240, 218);
const INK = rgb(62, 40, 30);

const CATX = 678;

// tail curled neatly around the front (drawn first, body overlaps its root)
{
  const pts = arcPts(CATX + 6, 892, 246, 88, -0.3, Math.PI * 0.97, 60);
  // darker outline pass so the curled tail reads against the body
  for (let k = 0; k + 1 < pts.length; k++) capsule(pts[k], pts[k + 1], 34, FUR_D);
  for (let k = 0; k + 1 < pts.length; k++) {
    const band = Math.floor(k / 6) % 2 === 0;
    capsule(pts[k], pts[k + 1], 29, band ? FUR_L : FUR_D);
  }
  const tip = pts[pts.length - 1];
  ellipse(tip[0], tip[1], 31, 29, FUR_D);
  ellipse(tip[0], tip[1], 26, 24, CREAM);
}

// haunches + body
ellipse(CATX - 138, 838, 96, 118, FUR, 0.25);
ellipse(CATX + 138, 838, 96, 118, FUR, -0.25);
ellipse(CATX, 768, 172, 196, FUR);
ellipse(CATX, 742, 150, 172, FUR_L);
ellipse(CATX, 800, 104, 142, CREAM); // chest / belly
// side stripes
for (const sgn of [-1, 1]) {
  for (let k = 0; k < 3; k++) {
    const y = 700 + k * 52;
    polyline(bez([CATX + sgn * 158, y], [CATX + sgn * 128, y + 16], [CATX + sgn * 104, y + 34]), 9, FUR_D);
  }
}

// ears (behind head)
for (const sgn of [-1, 1]) {
  polygon(
    [[CATX + sgn * 118, 392], [CATX + sgn * 152, 252], [CATX + sgn * 34, 322]],
    FUR,
  );
  polygon(
    [[CATX + sgn * 104, 374], [CATX + sgn * 128, 288], [CATX + sgn * 56, 330]],
    rgb(250, 178, 168),
  );
}

// head
ellipse(CATX, 470, 162, 148, FUR);
ellipse(CATX, 452, 146, 130, FUR_L);
// forehead stripes
for (const dx of [-56, -19, 19, 56]) {
  polyline(bez([CATX + dx, 338], [CATX + dx * 1.05, 372], [CATX + dx * 0.92, 402]), 8, FUR_D);
}
// cheek stripes
for (const sgn of [-1, 1]) {
  polyline(bez([CATX + sgn * 150, 492], [CATX + sgn * 122, 500], [CATX + sgn * 100, 514]), 7, FUR_D);
  polyline(bez([CATX + sgn * 146, 536], [CATX + sgn * 120, 540], [CATX + sgn * 102, 550]), 7, FUR_D);
}

// muzzle, nose, mouth
ellipse(CATX, 548, 86, 58, CREAM);
polygon([[CATX - 17, 522], [CATX + 17, 522], [CATX, 542]], rgb(238, 120, 128));
polyline(bez([CATX, 542], [CATX, 554], [CATX - 4, 560]), 4, INK);
polyline(bez([CATX - 4, 558], [CATX - 22, 574], [CATX - 38, 562]), 4.5, INK);
polyline(bez([CATX - 4, 558], [CATX + 14, 574], [CATX + 30, 562]), 4.5, INK);
// whiskers
for (const sgn of [-1, 1]) {
  for (const [dy, droop] of [[-14, -16], [2, 2], [18, 20]] as const) {
    polyline(
      bez([CATX + sgn * 52, 540 + dy], [CATX + sgn * 130, 536 + dy], [CATX + sgn * 198, 532 + dy + droop]),
      3,
      rgb(255, 252, 244, 220),
    );
  }
}
// blush
ellipse(CATX - 104, 536, 30, 17, rgb(248, 150, 140, 110));
ellipse(CATX + 104, 536, 30, 17, rgb(248, 150, 140, 110));

// wide innocent eyes, pupils glancing sideways at the pot
for (const sgn of [-1, 1]) {
  const ex = CATX + sgn * 62, ey = 462;
  ellipse(ex, ey, 37, 46, rgb(255, 255, 252));
  ellipse(ex - 11, ey + 2, 25, 34, rgb(84, 168, 96)); // iris, shifted toward the mess
  ellipse(ex - 13, ey + 2, 12, 24, rgb(34, 30, 28)); // pupil
  ellipse(ex - 20, ey - 14, 8, 8, rgb(255, 255, 255));
  ellipse(ex - 4, ey + 14, 4.5, 4.5, rgb(255, 255, 255, 220));
  // raised brows: pure innocence
  polyline(arcPts(ex, ey - 52, 34, 18, Math.PI * 1.12, Math.PI * 1.88, 24), 6, FUR_D);
}

// front legs, prim and parallel, paws together
for (const sgn of [-1, 1]) {
  roundedRect(CATX + sgn * 58 - 34, 742, 68, 196, 32, FUR);
  roundedRect(CATX + sgn * 58 - 34, 742, 30, 196, 15, FUR_L);
  ellipse(CATX + sgn * 58, 944, 46, 28, CREAM); // paw
  for (const dx of [-16, 0, 16]) {
    polyline([[CATX + sgn * 58 + dx, 928], [CATX + sgn * 58 + dx, 946]], 3.5, rgb(214, 170, 140));
  }
}
// the left paw is still dusty with soil -- the smoking gun
ellipse(CATX - 66, 940, 26, 16, rgb(122, 88, 56, 165));
ellipse(CATX - 44, 950, 20, 12, rgb(96, 68, 44, 150));
ellipse(CATX - 58, 932, 15, 9, rgb(96, 68, 44, 130));
for (let k = 0; k < 30; k++) {
  ellipse(CATX - 58 + (rnd() - 0.5) * 80, 944 + (rnd() - 0.5) * 42, 2.5 + rnd() * 3, 2 + rnd() * 2.5, SOIL_D);
}
// soil smudges up the dusty leg
ellipse(CATX - 70, 896, 15, 22, rgb(122, 88, 56, 100));
ellipse(CATX - 48, 862, 11, 16, rgb(122, 88, 56, 80));

// tilted halo: an angel, obviously
ellipseRing(CATX + 6, 268, 92, 26, 15, rgb(255, 214, 92, 90), -0.09);
ellipseRing(CATX + 6, 268, 92, 26, 8, rgb(255, 202, 64), -0.09);

// ---------------------------------------------------------------------------
// Step 5b: foreground evidence -- paw-print trail and blank markers, drawn
// last so nothing covers the trail from the pot to the dusty paw
// ---------------------------------------------------------------------------
pawPrint(438, 958, 0.9, 1.15, PRINT);
pawPrint(508, 986, 0.75, 1.15, PRINT);
pawPrint(572, 962, 0.95, 1.1, PRINT);
leaf(356, 972, 66, 0.35, LEAF);
leaf(648, 994, 54, 0.15, LEAF_L);
// broken stem draped over the soil heap in front of the pot mouth
polyline(bez([398, 866], [452, 892], [496, 884]), 6, LEAF_D);
leaf(496, 884, 72, 0.25, LEAF);
leaf(462, 892, 60, 2.9, LEAF_L);
leaf(424, 900, 56, 0.7, LEAF_D);
marker(138, 982, 1.05);
marker(928, 972, 1.05);

// ---------------------------------------------------------------------------
// Step 6: downsample, PNG-encode, write to the output directory
// ---------------------------------------------------------------------------
const out = new Uint8Array(W * H * 4);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4;
    for (let ch = 0; ch < 4; ch++) {
      out[o + ch] =
        (px[((2 * y) * CW + 2 * x) * 4 + ch] +
          px[((2 * y) * CW + 2 * x + 1) * 4 + ch] +
          px[((2 * y + 1) * CW + 2 * x) * 4 + ch] +
          px[((2 * y + 1) * CW + 2 * x + 1) * 4 + ch]) /
        4;
    }
  }
}

const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, data.length);
  const body = new Uint8Array(4 + data.length);
  for (let i = 0; i < 4; i++) body[i] = type.charCodeAt(i);
  body.set(data, 4);
  const crc = new Uint8Array(4);
  new DataView(crc.buffer).setUint32(0, crc32(body));
  const all = new Uint8Array(4 + body.length + 4);
  all.set(len, 0);
  all.set(body, 4);
  all.set(crc, 4 + body.length);
  return all;
}

const raw = new Uint8Array(H * (1 + W * 4));
for (let y = 0; y < H; y++) {
  raw[y * (1 + W * 4)] = 0; // filter: none
  raw.set(out.subarray(y * W * 4, (y + 1) * W * 4), y * (1 + W * 4) + 1);
}
const ihdr = new Uint8Array(13);
const dv = new DataView(ihdr.buffer);
dv.setUint32(0, W);
dv.setUint32(4, H);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // colour type RGBA
const pngParts = [
  new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", new Uint8Array(0)),
];
const png = Buffer.concat(pngParts.map((p) => Buffer.from(p)));

const outDir = process.env.MAKEFUN_OUTPUT_DIR || join(process.cwd(), "output");
mkdirSync(outDir, { recursive: true });
for (const name of readdirSync(outDir)) {
  rmSync(join(outDir, name), { recursive: true, force: true });
}
const outPath = join(outDir, "entry.png");
writeFileSync(outPath, png);
chmodSync(outPath, 0o644);
console.log(`wrote ${outPath} (${png.length} bytes, ${W}x${H})`);
