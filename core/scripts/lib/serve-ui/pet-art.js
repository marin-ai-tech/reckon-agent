// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-pet: the IntelliJ port's pixel-art pets (PetSprites + PetPainter) in plain JavaScript, so the
// dashboard and the tray draw the same six pets. Pure: no DOM, no Node API. A frame is composed on a fixed 32 x 32
// logical grid (one ARGB value per logical pixel, 0 = transparent): the body in the lower-left with a soft shadow, the
// thought bubble in the upper-right. `blocks` scales a grid to whole device-pixel blocks (nearest neighbour), so every
// painted pixel is a palette colour at 72 and 96 px alike.

export const GRID = 32;
export const FRAMES = 8;
export const KINDS = ["cat", "dog", "fox", "owl", "robot", "blob"];
export const MOODS = ["needs-setup", "idle", "refining", "thinking", "working", "waiting", "done", "failed", "cancelled"];
export const POSES = ["mood", "crashed", "sleeping"];
export const SIZES = [72, 96];

const BODY_W = 22;
const BODY_H = 21;
const BODY_X = 0;
const BODY_Y = 9;
const SHADOW_Y = 29;
const BUBBLE_X = 18;
const BUBBLE_Y = 0;
const ICON_X = BUBBLE_X + 3;
const ICON_Y = BUBBLE_Y + 2;
const WAVE_X = 17;
const WAVE_Y = 8;
const WAVE_RAISE = 3;

const opaque = (rgb) => (0xff000000 | rgb) >>> 0;
/** chars[i] maps to rgb[i]; a value with no alpha byte is opaque, any other alpha byte is kept. */
function palette(chars, ...rgb) {
  const map = new Map();
  for (let i = 0; i < chars.length && i < rgb.length; i += 1) {
    const v = rgb[i] >>> 0;
    map.set(chars[i], v >>> 24 === 0 ? opaque(v) : v);
  }
  return map;
}

export const RED = opaque(0xe5484d);
export const GREEN = opaque(0x30a46c);
const AMBER = opaque(0xf5a623);
const SHADOW = 0x50000000;

const PAW = [".oo.", "ohbo", "obbo", ".oo."];
const EXTRAS = palette("12356", 0x5db8f5, 0xd4f0ff, 0xffe14d, 0x8ea2c8, 0xf5a623);
const SWEAT = ["2", "1", "1"];
const ZZZ = ["555", ".5.", "555"];
const ALARM = ["66", "66", "66", "..", "66"];

const CAT = [
  "....o..........o......",
  "...obo........obo.....",
  "..obpbo......obpbo....",
  "..obpbboooooobbpbo....",
  "..ohhbbsbssbsbbbdo....",
  "..ohWhbsbssbsbbbdo....",
  "..ohbbbbbssbbbbbdo....",
  "..obbkWbbbbbkWbbdo....",
  "..osbkkbbbbbkkbbso....",
  "..obbkkbcnnckkbbdo....",
  "..obpbbbcoocbbbpdo....",
  "...oddbbccccbbddo.ooo.",
  "....oodCCCCCCdoo.obbbo",
  "....ohbccccccbdo.oooso",
  "....ohbccccccbdo...obo",
  "....obbccccccddo...obo",
  "....obbCccccCddo..obdo",
  "....odbbCCCCbddo.obbo.",
  "....obbbdoobbbdoobbo..",
  "....obbbo..obbboooo...",
  "....ooooo..ooooo......"
];
const CAT_EARS_DOWN = [
  "______________________",
  "______________________",
  "_oooo__________oooo___",
  "opbbboooooooooobbbpo__",
  "oo................oo.."
];
const DOG = [
  "......................",
  "......oooooooo........",
  "....oohhbbbbbboo......",
  ".OOOohWhbbbbbbdoOOO...",
  "OeeeOhbbbbbbbbdOeeeO..",
  "OeeEOhbbbbbbbbdOEeeO..",
  "OeeEObbbbbbbbbdOEeeO..",
  "OeeEOkWbbbbbkWdOEeeO..",
  "OeeEOkkbbbbbkkdOEeeO..",
  "OeeEOkkbcnnckkdOEeeO..",
  "OeeEOpbbcoocbbpOEeeO..",
  ".OOOoddbccccbddoOOO...",
  "....oLlllgglllLo......",
  "....ohbccGGccbdo......",
  "....ohbccccccbdo..oo..",
  "....obbccccccddo.obbo.",
  "....obbCccccCddoobdo..",
  "....odbbCCCCbddooo....",
  "....obbbdoobbbdo......",
  "....obbbo..obbbo......",
  "....ooooo..ooooo......"
];
const FOX = [
  "....o..........o......",
  "...oxo........oxo.....",
  "..oxxbo......obxxo....",
  "..obcbboooooobbcbo....",
  "..ohhbbbbbbbbbbbdo....",
  "..ohWhbbbbbbbbbbdo....",
  "..ohbbbbbbbbbbbbdo....",
  "..obbkWbbbbbkWbbdo....",
  "..obbkkbbbbbkkbbdo....",
  "..occkkbbbbbkkccCoooo.",
  "..ocpccccxxccccpCoccco",
  "...oCCcccoocccCCooccCo",
  "....oodccccccdooobbbbo",
  "....ohbccccccbdoobhbdo",
  "....ohbccccccbdoobbbdo",
  "....obbccccccddoobbbdo",
  "....obbbCCCCbddoobbddo",
  "....odbbbbbbbddoobddo.",
  "....obbbdoobbbdooddo..",
  "....oxxxo..oxxxoooo...",
  "....ooooo..ooooo......"
];
const FOX_EARS_DOWN = [
  "______________________",
  "______________________",
  "_oooo__________oooo___",
  "oxcbboooooooooobbcxo__",
  "oo................oo.."
];
const OWL = [
  "...o............o.....",
  "...oo..........oo.....",
  "..obbo........obbo....",
  "..ohbboooooooobbdo....",
  "..ohWbbbbbbbbbbbdo....",
  "..ohyyyyybbyyyyydo....",
  "..obywwwybbywwwydo....",
  "..obykWwybbykWwydo....",
  "..obykkwybbykkwydo....",
  "..obykkwyaaykkwydo....",
  "..opyyyyyAAyyyyypo....",
  "...odbbccccccbbdo.....",
  "..odoccccccccccodo....",
  "..odocCcCccCcCcodo....",
  "..odoccCccccCccodo....",
  "..odocccCccCcccodo....",
  "..odoccccCCccccodo....",
  "..odoCccccccccCodo....",
  "...ooddddddddddoo.....",
  ".....oaao..oaao.......",
  ".....oooo..oooo......."
];
const OWL_EARS_DOWN = [
  "______________________",
  "______________________",
  "__oo____________oo____"
];
const ROBOT = [
  ".........oo...........",
  "........oLLo..........",
  ".........mM...........",
  "..oooooooooooooooo....",
  "..ohWhhhhhhhhhhhdo....",
  "..ohbSSSSSSSSSSbdo....",
  "omobSSSSSSSSSSSSdomo..",
  "omobScWSSSSScWSSdomo..",
  "omobSccSSSSSccSSdomo..",
  "..obpccSSSSSccSpdo....",
  "..obSSSSSccSSSSSdo....",
  "..odbbbbbbbbbbbbdo....",
  "..oooooooooooooooo....",
  "..ooohbbbbbbbbdooo....",
  "..omohbmmmmmmbdomo....",
  "..omohbmcmmqmbdomo....",
  "..oMobbMMMMMMddoMo....",
  "..oooqbbbbbbbdqooo....",
  "....oooooooooooo......",
  ".....oMMo..oMMo.......",
  ".....oooo..oooo......."
];
const ROBOT_EARS_DOWN = [
  "______________________",
  "__________oLLo________",
  ".........mMo.........."
];
const BLOB = [
  "......................",
  "......................",
  "......................",
  "......................",
  "......................",
  "......................",
  "......................",
  "......oooooooo........",
  "....oorWWhbbbroo......",
  "...orWWhbbbbbbbro.....",
  "..orhbbbbbbbbbbdro....",
  "..orhkWbbbbbkWbdro....",
  ".orbbkkbbbbbkkbddro...",
  ".orbbkkbbbbbkkbddro...",
  ".orbpbbbboobbbbpdro...",
  ".orbbbbbbbbbbbbddro...",
  ".orhbbbbbbbbbbbddro...",
  ".orbbbbbbbbbbbdddro...",
  ".ordbbbbbbbbbbdddro...",
  "..orddddddddddddro....",
  "...oooooooooooooo....."
];

function pet(body, pal, eyeY, skin, eye, line, earsDown, limbs, squashRows, squashCols, centreX, centreY) {
  return { body, palette: pal, eyeY, eyeLeftX: 5, eyeRightX: 12, skin, eye, glint: "W", line, earsDown, limbs, chinX: 12, chinY: eyeY + 3, squashRows, squashCols, centreX, centreY };
}
const PETS = {
  cat: pet(CAT, palette("obdhscCpkWn", 0x7a3410, 0xf7962f, 0xda7424, 0xffc170, 0xb9531a, 0xffe6c7, 0xf3c595, 0xff9db5, 0x2d1b14, 0xffffff, 0xf07a96), 6, "b", "k", "o", CAT_EARS_DOWN, true, [15], [9], 6, 6),
  dog: pet(DOG, palette("obdhcCeEOkWnplLgG", 0x6b4421, 0xf3cf94, 0xd8a964, 0xfff0c8, 0xfff8ea, 0xebd3a6, 0x8e5426, 0x6a3a17, 0x45230c, 0x2b1b14, 0xffffff, 0x1e1513, 0xff9db0, 0x2f80ed, 0x1b4e9b, 0xffcf3d, 0xd69a12), 6, "b", "k", "o", null, true, [15], [9], 9, 6),
  fox: pet(FOX, palette("obdhcCxkWp", 0x7a2a0c, 0xf57a2a, 0xd9601c, 0xffa860, 0xfff8f0, 0xe6d3c2, 0x2e1c16, 0x2e1c16, 0xffffff, 0xff9db0), 6, "b", "k", "o", FOX_EARS_DOWN, true, [15], [9], 6, 6),
  owl: pet(OWL, palette("obdhywkWcCaAp", 0x4a2e1c, 0x9c6b45, 0x7a5034, 0xc08c5e, 0xf4c430, 0xfff4cc, 0x2b1b14, 0xffffff, 0xeed6ae, 0xc9a271, 0xf0952b, 0xb86a14, 0xff9db0), 6, "w", "k", "o", OWL_EARS_DOWN, true, [15], [9], 9, 6),
  robot: pet(ROBOT, palette("obdhScWmMqpL", 0x1e3550, 0x5b8fc7, 0x3f6c9e, 0x9cc3eb, 0x16202e, 0x5ff3ff, 0xffffff, 0xb4c0cc, 0x7a8796, 0xe6edf5, 0xff8fb0, 0xf5a623), 6, "S", "c", "c", ROBOT_EARS_DOWN, true, [15], [9], 6, 14),
  blob: pet(BLOB, palette("obdhrWkp", 0x1f6b5a, 0x7fe0be, 0x52bfa0, 0xb8f6df, 0xc0d9fff2, 0xffffff, 0x1e3a33, 0xff9db0), 10, "b", "k", "o", null, false, [15, 16], [9, 10], 9, 15)
};

// ── the thought bubble ──────────────────────────────────────────────────────────────────────────────────────────
const BUBBLE = palette("oWrgwvqiI", 0x4a5263, 0xffffff, 0xe5484d, 0x30a46c, 0x6b7f99, 0x46566b, 0x8b8d98, 0xa9aeb8, 0x4a4f5a);
const CLOUD = [
  "....oooooo....",
  "..ooWWWWWWoo..",
  ".oWWWWWWWWWWo.",
  "oWWWWWWWWWWWWo",
  "oWWWWWWWWWWWWo",
  "oWWWWWWWWWWWWo",
  "oWWWWWWWWWWWWo",
  "oWWWWWWWWWWWWo",
  "oWWWWWWWWWWWWo",
  ".oWWWWWWWWWWo.",
  "..ooWWWWWWoo..",
  "....oooooo...."
];
const DOT_BIG = [".oo.", "oWWo", "oWWo", ".oo."];
const DOT_SMALL = [".o.", "oWo", ".o."];
const CLOCK = ["..rrrr..", ".rrrWrr.", "rrrrWrrr", "rrrrWrrr", "rrrrWWWr", "rrrrrrrr", ".rrrrrr.", "..rrrr.."];
const CHECK = ["..gggg..", ".gggggg.", "ggggggWg", "gWgggWgg", "ggWgWggg", "gggWgggg", ".gggggg.", "..gggg.."];
const CROSS = ["..rrrr..", ".rrrrrr.", "rrWrrWrr", "rrrWWrrr", "rrrWWrrr", "rrWrrWrr", ".rrrrrr.", "..rrrr.."];
const WRENCH = ["..ww..ww", "..ww..ww", "..wwwwwv", "...wwwv.", "..wwwv..", ".wwwv...", "wwwv....", "wwv....."];
const DASH = ["........", "........", "........", ".qqqqqq.", ".qqqqqq.", "........", "........", "........"];

/** DOTS: three 2 x 2 dots; dot `lit` (0..2) is the dark one, raised by a pixel. */
function dots(lit) {
  const rows = Array.from({ length: 8 }, () => Array(8).fill("."));
  for (let i = 0; i < 3; i += 1) {
    const on = i === lit;
    const y = on ? 2 : 3;
    for (let dy = 0; dy < 2; dy += 1) for (let dx = 0; dx < 2; dx += 1) rows[y + dy][i * 3 + dx] = on ? "I" : "i";
  }
  return rows.map((r) => r.join(""));
}

const STAR_SPRITE = [".s.", "sSs", ".s."];
const STARS = palette("sS", 0xffd23f, 0xfff6c8);
const NIGHT = palette("oW", 0x4a5263, 0x34405c);
const Z_SMALL = ["WWW", "..W", ".W.", "WWW"];
const Z_BIG = ["WWWW", "...W", "..W.", ".W..", "WWWW"];
const Z_AT = [[1, 5], [5, 4], [9, 3]];
const BADGE = palette("oRW", 0x9b2226, 0xe5484d, 0xffffff);
const BADGE_DISC = [
  "...ooooo...",
  ".ooRRRRRoo.",
  ".oRRRRRRRo.",
  "oRRRRRRRRRo",
  "oRRRRRRRRRo",
  "oRRRRRRRRRo",
  "oRRRRRRRRRo",
  "oRRRRRRRRRo",
  ".oRRRRRRRo.",
  ".ooRRRRRoo.",
  "...ooooo..."
];
const DIGITS = [
  ["WWW", "W.W", "W.W", "W.W", "WWW"],
  [".W.", "WW.", ".W.", ".W.", "WWW"],
  ["WWW", "..W", "WWW", "W..", "WWW"],
  ["WWW", "..W", "WWW", "..W", "WWW"],
  ["W.W", "W.W", "WWW", "..W", "..W"],
  ["WWW", "W..", "WWW", "..W", "WWW"],
  ["WWW", "W..", "WWW", "W.W", "WWW"],
  ["WWW", "..W", "..W", ".W.", ".W."],
  ["WWW", "W.W", "WWW", "W.W", "WWW"],
  ["WWW", "W.W", "WWW", "..W", "WWW"]
];
const PLUS = [".W.", "WWW", ".W."];

/** The thought bubble each mood shows (the IDE's PetMood.bubble()). */
export const BUBBLE_FOR = { "needs-setup": "wrench", idle: "none", refining: "dots", thinking: "dots", working: "dots", waiting: "clock", done: "check", failed: "cross", cancelled: "dash" };
/** Whether a mood keeps moving (idle blinks; the busy moods and waiting move); the rest is one still frame. */
export const ANIMATED = new Set(["idle", "refining", "thinking", "working", "waiting"]);

// ── poses ───────────────────────────────────────────────────────────────────────────────────────────────────────
const HOP = [0, -1, -2, -3, -2, 0, 0, 0];
const LANDING = 6;
const JUMP = [0, 0, -2, -3, -2, 0, 0, 0];
const SPARKLES = [[1, 12], [21, 17], [1, 24]];
const SQUASH = 1;
const STRETCH = 2;
const WORRIED = 4;
const EARS_DOWN = 8;
const SWEATING = 16;
const SLEEPY = 32;
const ALARMED = 64;
const SPARKLE = 128;

function poseOf(mood, f) {
  switch (mood) {
    case "refining":
    case "thinking": return { dy: 0, eyes: "up", paw: "chin", flags: 0 };
    case "working": return { dy: HOP[f], eyes: "open", paw: "none", flags: f === LANDING ? SQUASH : f === 2 || f === 3 ? STRETCH : 0 };
    case "waiting": return { dy: 0, eyes: "open", paw: Math.floor(f / 2) % 2 === 0 ? "low" : "high", flags: 0 };
    case "done": return { dy: JUMP[f], eyes: "happy", paw: "none", flags: f >= 2 && f <= 4 ? SPARKLE : 0 };
    case "failed": return { dy: 0, eyes: "crossed", paw: "none", flags: EARS_DOWN | SWEATING };
    case "cancelled": return { dy: 0, eyes: "half", paw: "none", flags: SLEEPY };
    case "needs-setup": return { dy: 0, eyes: "open", paw: "none", flags: WORRIED | ALARMED };
    default: return { dy: f >= 4 ? -1 : 0, eyes: f >= 6 ? "blink" : "open", paw: "none", flags: 0 };
  }
}

const mod = (n, m) => ((n % m) + m) % m;
const cells = (rows) => rows.map((r) => r.split(""));
const get = (b, x, y) => (y >= 0 && y < b.length && x >= 0 && x < b[y].length ? b[y][x] : ".");
const set = (b, x, y, c) => { if (y >= 0 && y < b.length && x >= 0 && x < b[y].length) b[y][x] = c; };
function put(canvas, x, y, argb) {
  if (argb && x >= 0 && y >= 0 && x < GRID && y < GRID) canvas[y * GRID + x] = argb;
}
/** "." keeps the pixel under the overlay, "_" clears it, any other char replaces it. */
function overlay(b, rows, x0, y0) {
  for (let y = 0; y < rows.length; y += 1) {
    for (let x = 0; x < rows[y].length; x += 1) {
      const c = rows[y][x];
      if (c !== ".") set(b, x0 + x, y0 + y, c === "_" ? "." : c);
    }
  }
}
function stamp(canvas, sprite, x0, y0, pal = BUBBLE) {
  for (let y = 0; y < sprite.length; y += 1) {
    for (let x = 0; x < sprite[y].length; x += 1) {
      const c = pal.get(sprite[y][x]);
      if (c) put(canvas, x0 + x, y0 + y, c);
    }
  }
}
function colour(p, mood, c) {
  if (c === "." || c === "_") return 0;
  if (c === "L" && p.palette.has("L")) return mood === "done" ? GREEN : mood === "failed" ? RED : AMBER;
  return p.palette.get(c) ?? EXTRAS.get(c) ?? 0;
}
function shadow(canvas, dy) {
  const inset = dy <= -2 ? 1 : 0;
  for (let x = 3 + inset; x <= 16 - inset; x += 1) put(canvas, x, SHADOW_Y, SHADOW);
  for (let x = 5 + inset; x <= 14 - inset; x += 1) put(canvas, x, SHADOW_Y + 1, SHADOW);
}
function openEye(b, p, x, y) {
  set(b, x, y, p.eye);
  set(b, x + 1, y, p.glint);
  for (let dy = 1; dy < 3; dy += 1) { set(b, x, y + dy, p.eye); set(b, x + 1, y + dy, p.eye); }
}
function eye(b, p, x, eyes) {
  const y = p.eyeY;
  for (let dy = 0; dy < 4; dy += 1) {
    for (let dx = 0; dx < 3; dx += 1) {
      const c = get(b, x + dx, y + dy);
      if (c === p.eye || c === p.glint) set(b, x + dx, y + dy, p.skin);
    }
  }
  const k = p.line;
  if (eyes === "open") openEye(b, p, x, y + 1);
  else if (eyes === "up") openEye(b, p, x + 1, y);
  else if (eyes === "blink") { set(b, x, y + 2, k); set(b, x + 1, y + 2, k); }
  else if (eyes === "happy") { set(b, x, y + 2, k); set(b, x + 1, y + 1, k); set(b, x + 2, y + 2, k); }
  else if (eyes === "crossed") { set(b, x, y + 1, k); set(b, x + 2, y + 1, k); set(b, x + 1, y + 2, k); set(b, x, y + 3, k); set(b, x + 2, y + 3, k); }
  else if (eyes === "half") { set(b, x, y + 2, k); set(b, x + 1, y + 2, k); set(b, x, y + 3, p.eye); set(b, x + 1, y + 3, p.eye); }
}
const shifted = (row, d) => row.map((_, x) => (x - d >= 0 && x - d < row.length ? row[x - d] : "."));
function squash(b, rows, cols) {
  const out = [];
  for (let y = 0; y < b.length; y += 1) {
    if (rows.includes(y)) continue;
    const row = [];
    for (let x = 0; x < b[y].length; x += 1) {
      row.push(b[y][x]);
      if (cols.includes(x)) row.push(b[y][x]);
    }
    out.push(row);
  }
  return out;
}
function stretch(b, row, col) {
  const out = [];
  for (let y = 0; y < b.length; y += 1) {
    const r = b[y].filter((_, x) => x !== col);
    out.push(r);
    if (y === row) out.push([...r]);
  }
  return out;
}

/** The thought bubble on the logical grid; shared by the built-in pets and the custom ones. */
export function bubble(canvas, kind, f) {
  if (!kind || kind === "none") return;
  stamp(canvas, CLOUD, BUBBLE_X, BUBBLE_Y);
  stamp(canvas, DOT_BIG, 18, 12);
  stamp(canvas, DOT_SMALL, 16, 16);
  const icon = { dots: dots(Math.floor(f / 2) % 3), clock: CLOCK, check: CHECK, cross: CROSS, wrench: WRENCH, dash: DASH }[kind];
  if (icon) stamp(canvas, icon, ICON_X, ICON_Y);
}

/** SLEEPING's night-blue thought bubble with one, two, then three white letters (z, z, Z), one more every 3 frames. */
export function sleepBubble(canvas, f) {
  stamp(canvas, CLOUD, BUBBLE_X, BUBBLE_Y, NIGHT);
  stamp(canvas, DOT_BIG, 18, 12, NIGHT);
  stamp(canvas, DOT_SMALL, 16, 16, NIGHT);
  const letters = 1 + Math.min(2, Math.floor(mod(f, FRAMES) / 3));
  for (let i = 0; i < letters; i += 1) stamp(canvas, i === 2 ? Z_BIG : Z_SMALL, BUBBLE_X + Z_AT[i][0], BUBBLE_Y + Z_AT[i][1]);
}

/** Three stars on a flat ellipse around (cx, cy), a third of a turn apart, turning with the frame. */
export function stars(canvas, cx, cy, f) {
  for (let k = 0; k < 3; k += 1) {
    const a = 2 * Math.PI * (f / FRAMES + k / 3);
    stamp(canvas, STAR_SPRITE, Math.round(cx + 5 * Math.cos(a)) - 1, Math.round(cy + 2 * Math.sin(a)) - 1, STARS);
  }
}

/** SLEEPING's breathing: frames 0..3 down, 4..7 up one logical pixel. */
export const breath = (f) => (mod(f, FRAMES) >= 4 ? -1 : 0);

function rotate(b) {
  const h = b.length;
  const w = Math.max(...b.map((r) => r.length));
  const out = Array.from({ length: w }, () => Array(h).fill("."));
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) out[x][h - 1 - y] = get(b, x, y);
  return out;
}
function trim(b) {
  let x0 = Infinity; let y0 = Infinity; let x1 = -1; let y1 = -1;
  for (let y = 0; y < b.length; y += 1) {
    for (let x = 0; x < b[y].length; x += 1) {
      if (b[y][x] !== ".") { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    }
  }
  if (x1 < 0) return b;
  const out = [];
  for (let y = y0; y <= y1; y += 1) {
    const row = [];
    for (let x = x0; x <= x1; x += 1) row.push(get(b, x, y));
    out.push(row);
  }
  return out;
}

/**
 * A built-in pet's frame: `kind` in `mood`, `pose` ("mood", "crashed" or "sleeping"), animation frame `frame`.
 * `worried` (the daily budget guard) adds the worried brows and the sweat drop to the mood's own drawing.
 */
export function compose(kind, mood, frame = 0, pose = "mood", worried = false) {
  const canvas = new Uint32Array(GRID * GRID);
  const p = PETS[kind];
  if (!p) return canvas;
  if (!MOODS.includes(mood)) mood = "idle";
  const f = mod(frame, FRAMES);
  if (pose === "crashed") return composeCrashed(canvas, p, f);
  if (pose === "sleeping") return composeSleeping(canvas, p, mood, f);
  const ps = poseOf(mood, f);
  if (worried) ps.flags |= WORRIED | SWEATING;
  const has = (flag) => (ps.flags & flag) !== 0;
  shadow(canvas, ps.dy);
  let body = cells(p.body);
  if (has(EARS_DOWN) && p.earsDown) overlay(body, p.earsDown, 0, 0);
  eye(body, p, p.eyeLeftX, ps.eyes);
  eye(body, p, p.eyeRightX, ps.eyes);
  if (has(WORRIED)) {
    set(body, p.eyeLeftX, p.eyeY, p.line);
    set(body, p.eyeLeftX + 1, p.eyeY - 1, p.line);
    set(body, p.eyeRightX, p.eyeY - 1, p.line);
    set(body, p.eyeRightX + 1, p.eyeY, p.line);
  }
  if (ps.paw !== "none") {
    if (p.limbs) {
      if (ps.paw === "chin") overlay(body, PAW, p.chinX, p.chinY);
      else if (ps.paw === "low") overlay(body, PAW, WAVE_X, WAVE_Y);
      else overlay(body, PAW, WAVE_X + 1, WAVE_Y - WAVE_RAISE);
    } else if (ps.paw !== "chin") {
      // no limbs: the blob waves by leaning its top half from side to side
      const lean = ps.paw === "low" ? 1 : -1;
      for (let y = 0; y < p.eyeY + 4 && y < body.length; y += 1) body[y] = shifted(body[y], lean);
    }
  }
  if (has(SWEATING)) overlay(body, SWEAT, 1, p.eyeY - 3);
  if (has(SLEEPY)) overlay(body, ZZZ, 0, p.eyeY - 6);
  if (has(ALARMED)) overlay(body, ALARM, 0, p.eyeY - 6);
  if (has(SQUASH)) body = squash(body, p.squashRows, p.squashCols);
  else if (has(STRETCH) && !p.limbs) body = stretch(body, p.squashRows[0], p.squashCols[0]);
  const top = BODY_Y + BODY_H - body.length + ps.dy;
  for (let y = 0; y < body.length; y += 1) for (let x = 0; x < body[y].length; x += 1) put(canvas, BODY_X + x, top + y, colour(p, mood, body[y][x]));
  if (has(SPARKLE)) for (const [x, y] of SPARKLES) put(canvas, x, y, EXTRAS.get("3"));
  bubble(canvas, BUBBLE_FOR[mood], f);
  // the waving paw is stamped again over the bubble's trailing dots (pet-readability, PET-6)
  if (p.limbs && (ps.paw === "low" || ps.paw === "high")) {
    const px = BODY_X + WAVE_X + (ps.paw === "high" ? 1 : 0);
    const py = top + WAVE_Y - (ps.paw === "high" ? WAVE_RAISE : 0);
    for (let y = 0; y < PAW.length; y += 1) for (let x = 0; x < PAW[y].length; x += 1) put(canvas, px + x, py + y, colour(p, mood, PAW[y][x]));
  }
  return canvas;
}

function composeCrashed(canvas, p, f) {
  const body = cells(p.body);
  if (p.earsDown) overlay(body, p.earsDown, 0, 0);
  eye(body, p, p.eyeLeftX, "crossed");
  eye(body, p, p.eyeRightX, "crossed");
  const lying = trim(rotate(body));
  const h = lying.length;
  const w = lying[0].length;
  const left = Math.floor((GRID - w) / 2);
  const top = SHADOW_Y + 1 - h;
  for (let x = left + 1; x <= left + w - 2; x += 1) put(canvas, x, SHADOW_Y, SHADOW);
  for (let x = left + 3; x <= left + w - 4; x += 1) put(canvas, x, SHADOW_Y + 1, SHADOW);
  // idle's colours: no lamp turns red or green while lying down
  for (let y = 0; y < h; y += 1) for (let x = 0; x < lying[y].length; x += 1) put(canvas, left + x, top + y, colour(p, "idle", lying[y][x]));
  stars(canvas, left + w - 6, top - 4, f);
  return canvas;
}

function composeSleeping(canvas, p, mood, f) {
  const body = cells(p.body);
  eye(body, p, p.eyeLeftX, "blink");
  eye(body, p, p.eyeRightX, "blink");
  const dy = breath(f);
  shadow(canvas, dy);
  const top = BODY_Y + BODY_H - body.length + dy;
  for (let y = 0; y < body.length; y += 1) for (let x = 0; x < body[y].length; x += 1) put(canvas, BODY_X + x, top + y, colour(p, mood, body[y][x]));
  sleepBubble(canvas, f);
  return canvas;
}

/** The overlay for a custom pet: only the bubble (or the sleep bubble / crash stars), drawn over the pet's own frame. */
export function customOverlay(mood, frame = 0, pose = "mood") {
  const canvas = new Uint32Array(GRID * GRID);
  const f = mod(frame, FRAMES);
  if (pose === "sleeping") sleepBubble(canvas, f);
  else if (pose === "crashed") stars(canvas, BODY_X + Math.floor(BODY_W / 2) + 3, BODY_Y - 4, f);
  else bubble(canvas, BUBBLE_FOR[mood] ?? "none", f);
  return canvas;
}

/** The unread badge in the top-left: a red disc with a white digit 1..9, or "9+" above 9. Empty for 0. */
export function badge(count) {
  const canvas = new Uint32Array(GRID * GRID);
  const n = Math.floor(Number(count) || 0);
  if (n <= 0) return canvas;
  stamp(canvas, BADGE_DISC, 0, 0, BADGE);
  if (n <= 9) stamp(canvas, DIGITS[n], 4, 3, BADGE);
  else { stamp(canvas, DIGITS[9], 2, 3, BADGE); stamp(canvas, PLUS, 6, 4, BADGE); }
  return canvas;
}

/** Logical pixel i covers device pixels edge(i) .. edge(i + 1). */
export const edge = (i, size) => Math.floor((i * size) / GRID);

/** Where a custom pet's frame goes in a square of `size`: the built-in body's box, in device pixels. */
export function bodyArea(size) {
  const x0 = edge(BODY_X, size);
  const y0 = edge(BODY_Y, size);
  return { x: x0, y: y0, width: edge(BODY_X + BODY_W, size) - x0, height: edge(BODY_Y + BODY_H, size) - y0 };
}

/**
 * The grid as `size` x `size` RGBA bytes (row-major, straight alpha), every logical pixel a whole block. Grids later
 * in the list paint over earlier ones; `into` (RGBA bytes of the same size) is painted over when given.
 */
export function blocks(grids, size, into = null) {
  const out = into ?? new Uint8ClampedArray(size * size * 4);
  const edges = Array.from({ length: GRID + 1 }, (_, i) => edge(i, size));
  for (const canvas of Array.isArray(grids) ? grids : [grids]) {
    for (let y = 0; y < GRID; y += 1) {
      for (let x = 0; x < GRID; x += 1) {
        const argb = canvas[y * GRID + x];
        if (argb >>> 24 === 0) continue;
        const a = argb >>> 24;
        const r = (argb >>> 16) & 255;
        const g = (argb >>> 8) & 255;
        const b = argb & 255;
        for (let py = edges[y]; py < edges[y + 1]; py += 1) {
          for (let px = edges[x]; px < edges[x + 1]; px += 1) {
            const i = (py * size + px) * 4;
            if (a === 255 || out[i + 3] === 0) { out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = a; continue; }
            // a translucent pixel (the shadow, the blob's rim) over a painted one: straight-alpha "over"
            const da = out[i + 3] / 255;
            const sa = a / 255;
            const oa = sa + da * (1 - sa);
            out[i] = Math.round((r * sa + out[i] * da * (1 - sa)) / oa);
            out[i + 1] = Math.round((g * sa + out[i + 1] * da * (1 - sa)) / oa);
            out[i + 2] = Math.round((b * sa + out[i + 2] * da * (1 - sa)) / oa);
            out[i + 3] = Math.round(oa * 255);
          }
        }
      }
    }
  }
  return out;
}

/** Every colour a built-in pet can paint (its palette, the robot's lamp colours, the extras and the shadow). */
export function colours(kind) {
  const p = PETS[kind];
  if (!p) return new Set();
  const out = new Set([...p.palette.values(), ...EXTRAS.values(), SHADOW]);
  if (kind === "robot") { out.add(RED); out.add(GREEN); out.add(AMBER); }
  return out;
}
/** Every colour the bubbles, the stars and the badge can paint. */
export function overlayColours() {
  return new Set([...BUBBLE.values(), ...NIGHT.values(), ...STARS.values(), ...BADGE.values()]);
}

/** null when every sprite has its size and uses only its palette's chars; else the first problem (PetSprites.validate). */
export function validate() {
  const check = (name, rows, w, h, pal, free) => {
    if (h >= 0 && rows.length !== h) return `${name}: ${rows.length} rows, not ${h}`;
    for (let y = 0; y < rows.length; y += 1) {
      if (rows[y].length !== w) return `${name} row ${y}: ${rows[y].length} pixels, not ${w}`;
      for (const c of rows[y]) if (!free.includes(c) && !pal.has(c)) return `${name} row ${y}: '${c}' is not in the palette`;
    }
    return null;
  };
  for (const kind of KINDS) {
    const p = PETS[kind];
    const bad = check(`${kind} body`, p.body, BODY_W, BODY_H, p.palette, ".")
      ?? (p.earsDown ? check(`${kind} ears down`, p.earsDown, BODY_W, -1, p.palette, "._") : null)
      ?? check(`${kind} paw`, PAW, 4, 4, p.palette, ".");
    if (bad) return bad;
  }
  for (const sprite of [CLOUD, CLOCK, CHECK, CROSS, WRENCH, DASH, dots(0), DOT_BIG, DOT_SMALL]) {
    const bad = check("bubble", sprite, sprite[0].length, sprite.length, BUBBLE, ".");
    if (bad) return bad;
  }
  return null;
}
