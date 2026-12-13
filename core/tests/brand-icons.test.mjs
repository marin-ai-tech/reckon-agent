// SPDX-License-Identifier: AGPL-3.0-or-later
// The brand mark and every file that ships it. An icon is the one asset that is copied into several
// formats by hand and then never looked at again, so the checks here are about the CLASS of failure,
// not this drawing: a shipped icon that drifted from the generator, an IDE icon whose dark sibling
// was forgotten, a Java reference pointing at a resource nobody packaged, a store PNG at the wrong
// size, executable markup inside an SVG bound for a marketplace.
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { TARGETS, RASTER, PALETTE, checkIcons, checkRaster, renderIcon } from "../../brand/icons.mjs";
import { portPresent } from "../scripts/build-ports.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
// The icons this checkout ships: a port's icons live on that port's branch (port/<name>).
const SHIPPED = TARGETS.filter((t) => !t.file.startsWith("ports/") || portPresent(REPO, t.file.split("/")[1]));

function walk(dir, ext) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(abs, ext));
    else if (abs.endsWith(ext)) out.push(abs);
  }
  return out;
}

test("brand --check: every shipped icon is byte-identical to the generator's output", () => {
  assert.deepEqual(checkIcons(), [], "run `node brand/icons.mjs` to regenerate drifted icons");
  assert.ok(TARGETS.length >= 7, "tile, both listing marks, the plugin-icon pair, the tool-window pair");
});

test("brand --check: it FAILS on a drifted icon (a check that cannot fail is not a check)", () => {
  const target = SHIPPED.find((t) => t.file === "brand/reckon-mark.svg");
  const abs = path.join(REPO, target.file);
  const original = fs.readFileSync(abs, "utf8");
  try {
    fs.writeFileSync(abs, original.replace(PALETTE.proofOnLight, "#FF00FF"), "utf8");
    assert.deepEqual(checkIcons(), [target.file], "a hand-edited icon is reported as drifted");
  } finally {
    fs.writeFileSync(abs, original, "utf8");
  }
  assert.deepEqual(checkIcons(), [], "restored");
});

test("store PNGs are real PNGs at the size the listing will demand", () => {
  assert.deepEqual(checkRaster(), [], "re-export per brand/README.md");
  assert.deepEqual(
    RASTER.map((r) => r.size),
    [512, 256, 128],
  );
});

// The design decision the mark encodes, pinned. A bare tick asserts completion on its own authority,
// which is the claim this product refuses; the rule underneath is the gate it had to clear. Revert
// the mark to a lone checkmark and this fails.
test("the mark is a check ON A RULE, never a bare tick", () => {
  for (const target of SHIPPED) {
    const svg = fs.readFileSync(path.join(REPO, target.file), "utf8");
    const strokes = svg.match(/<path\b/g) ?? [];
    assert.equal(strokes.length, 2, `${target.file}: the rule and the check, both`);
    assert.match(svg, /<path d="M[\d.]+ [\d.]+ H[\d.]+"/, `${target.file}: the rule is still there`);
  }
});

test("no shipped SVG carries executable markup", () => {
  for (const target of SHIPPED) {
    const svg = fs.readFileSync(path.join(REPO, target.file), "utf8");
    assert.doesNotMatch(svg, /<script|javascript:|\son\w+\s*=/i, `${target.file}`);
    assert.match(svg, /^<svg [^>]*viewBox="[-\d. ]+"/, `${target.file}: sized by viewBox, scales cleanly`);
  }
});

// Stroke-expanded bounding box of the drawn mark, in rendered pixels — enough geometry to check a
// published requirement instead of eyeballing it.
function markBoxPx(svg) {
  const [, size] = svg.match(/width="(\d+)"/);
  const [vx, vy, vw] = svg.match(/viewBox="([-\d. ]+)"/)[1].split(/\s+/).map(Number);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [, d, w] of svg.matchAll(/<path d="([^"]+)"[^>]*stroke-width="([\d.]+)"/g)) {
    const half = Number(w) / 2;
    let x = 0;
    let y = 0;
    for (const token of d.match(/[MLH][^MLH]*/g) ?? []) {
      const nums = (token.slice(1).match(/-?[\d.]+/g) ?? []).map(Number);
      const pts = token[0] === "H" ? nums.map((nx) => [nx, y]) : nums.reduce((a, n, i) => (i % 2 ? [...a, [nums[i - 1], n]] : a), []);
      for (const [px, py] of pts) {
        x = px;
        y = py;
        minX = Math.min(minX, px - half);
        maxX = Math.max(maxX, px + half);
        minY = Math.min(minY, py - half);
        maxY = Math.max(maxY, py + half);
      }
    }
  }
  const scale = Number(size) / vw;
  return {
    size: Number(size),
    left: (minX - vx) * scale,
    right: Number(size) - (maxX - vx) * scale,
    top: (minY - vy) * scale,
    bottom: Number(size) - (maxY - vy) * scale,
    width: (maxX - minX) * scale,
    height: (maxY - minY) * scale,
  };
}

test("renderIcon: the tile paints a ground, the transparent marks do not", () => {
  const geo = { box: 40, radius: 9, check: { d: "M1 1 L2 2", w: 3 }, rule: { d: "M1 9 H9", w: 2 } };
  const tile = renderIcon(geo, { size: 512, tile: PALETTE.ink, check: PALETTE.paper, rule: PALETTE.proof });
  const bare = renderIcon(geo, { size: 512, check: PALETTE.ink, rule: PALETTE.proofOnLight });
  assert.match(tile, /<rect width="40" height="40" rx="9" fill="#152238"\/>/);
  assert.doesNotMatch(bare, /<rect/);
  assert.match(bare, /width="512" height="512" viewBox="0 0 40 40"/);
});
