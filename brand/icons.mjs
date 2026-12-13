#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// The Reckon mark, and every file that ships it.
//
// The mark is a check resting on a rule. A bare tick is the wrong mark for this product — it says
// "done" on the model's own word, which is the thing Reckon exists to refuse. The rule underneath is
// the gate: the mark is only entered once it clears the line, and the line is what carries the colour.
//
// One geometry, seven files: the store tile, the light/dark listing marks, the IntelliJ plugin-icon
// pair, and the tool-window pair. Hand-edit any shipped icon and it drifts from this source and fails
// `--check`, exactly as a drifted port copy does.
//
//   node brand/icons.mjs           # write every icon file
//   node brand/icons.mjs --check   # exit 1 if any shipped icon drifted

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { portPresent } from "../core/scripts/build-ports.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)); // brand/
const REPO = path.resolve(HERE, "..");

export const PALETTE = {
  ink: "#152238", // ledger ink: the tile ground, and the mark itself on a light background
  paper: "#FFFFFF", // the mark on the tile
  proof: "#3DDC97", // the rule — what the mark had to clear — on ink or a dark background
  proofOnLight: "#0E9F6E", // the same rule, darkened for contrast on white
  idleLight: "#6C707E", // IntelliJ tool-window grey, light theme
  idleDark: "#CED0D6", // IntelliJ tool-window grey, dark theme
};

// Two optical sizes. The 13px tool-window icon is not the 40px mark scaled down: at 13px the gap
// between the check and the rule has to be cut by hand or the two strokes merge into a blob.
const LARGE = {
  box: 40,
  radius: 9,
  check: { d: "M12.4 19.4 L18.6 25.6 L30.4 8.8", w: 3.6 },
  rule: { d: "M8.6 31 H31.4", w: 3 },
};

const SMALL = {
  box: 13,
  radius: 3,
  check: { d: "M3.6 6.3 L5.8 8.5 L9.8 2.5", w: 1.4 },
  rule: { d: "M2.6 11.2 H10.4", w: 1.3 },
};

// On a filled tile the mark wants air around it, so LARGE draws it at 64% of the box. A JetBrains
// plugin icon is the opposite: it sits transparent in a list beside other plugins' logos, and the
// guidance is that the visible content fill about a 32px square inside the 40px box with >=2px of
// padding. Same paths, cropped viewBox — the mark's bounding box is x[7.1,32.9] y[7.0,32.5], so a
// 31-unit window centred on it lands the content at ~33px of 40 with ~3px to spare.
const PLUGIN_VIEW = "4.5 4.25 31 31";

export function renderIcon(geo, { size, tile = null, check, rule, view = null }) {
  const b = geo.box;
  const box = view ?? `0 0 ${b} ${b}`;
  const out = [`<svg width="${size}" height="${size}" viewBox="${box}" xmlns="http://www.w3.org/2000/svg">`];
  if (tile) out.push(`  <rect width="${b}" height="${b}" rx="${geo.radius}" fill="${tile}"/>`);
  out.push(`  <path d="${geo.rule.d}" stroke="${rule}" stroke-width="${geo.rule.w}" stroke-linecap="round"/>`);
  out.push(
    `  <path d="${geo.check.d}" fill="none" stroke="${check}" stroke-width="${geo.check.w}" stroke-linecap="round" stroke-linejoin="round"/>`,
  );
  out.push("</svg>");
  return out.join("\n") + "\n";
}

// Every shipped icon file. New surface that needs the mark? Add it here, never by hand.
export const TARGETS = [
  {
    file: "brand/reckon-tile.svg",
    note: "store tile / social card / README",
    svg: () => renderIcon(LARGE, { size: 512, tile: PALETTE.ink, check: PALETTE.paper, rule: PALETTE.proof }),
  },
  {
    file: "brand/reckon-mark.svg",
    note: "transparent mark for light backgrounds",
    svg: () => renderIcon(LARGE, { size: 512, check: PALETTE.ink, rule: PALETTE.proofOnLight }),
  },
  {
    file: "brand/reckon-mark-dark.svg",
    note: "transparent mark for dark backgrounds",
    svg: () => renderIcon(LARGE, { size: 512, check: "#E6E9EF", rule: PALETTE.proof }),
  },
  {
    file: "ports/idea/src/main/resources/META-INF/pluginIcon.svg",
    note: "JetBrains Marketplace + plugin manager, light theme (40x40 by platform convention)",
    svg: () => renderIcon(LARGE, { size: 40, view: PLUGIN_VIEW, check: PALETTE.ink, rule: PALETTE.proofOnLight }),
  },
  {
    file: "ports/idea/src/main/resources/META-INF/pluginIcon_dark.svg",
    note: "the same, dark theme — IconLoader picks the _dark suffix itself",
    svg: () => renderIcon(LARGE, { size: 40, view: PLUGIN_VIEW, check: "#E6E9EF", rule: PALETTE.proof }),
  },
  {
    file: "ports/idea/src/main/resources/icons/reckon13.svg",
    note: "tool-window icon, light theme — monochrome so the platform can tint it",
    svg: () => renderIcon(SMALL, { size: 13, check: PALETTE.idleLight, rule: PALETTE.idleLight }),
  },
  {
    file: "ports/idea/src/main/resources/icons/reckon13_dark.svg",
    note: "tool-window icon, dark theme",
    svg: () => renderIcon(SMALL, { size: 13, check: PALETTE.idleDark, rule: PALETTE.idleDark }),
  },
];

// Store listings that will not take an SVG. These are rasterized FROM reckon-tile.svg (see
// brand/README.md) rather than drawn here — this machine has no rasterizer, so the generator cannot
// produce them and does not pretend to. What it can check is that each one is a real PNG of the size
// it claims, which is what a listing upload actually rejects.
export const RASTER = [
  { file: "brand/reckon-512.png", size: 512 },
  { file: "brand/reckon-256.png", size: 256 },
  { file: "brand/reckon-128.png", size: 128 },
];

const PNG_SIGNATURE = "89504e470d0a1a0a";

export function checkRaster() {
  const bad = [];
  for (const { file, size } of RASTER) {
    let buf = null;
    try {
      buf = fs.readFileSync(path.join(REPO, file));
    } catch {
      bad.push(`${file} (missing)`);
      continue;
    }
    if (buf.length < 24 || buf.subarray(0, 8).toString("hex") !== PNG_SIGNATURE) {
      bad.push(`${file} (not a PNG)`);
      continue;
    }
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width !== size || height !== size) bad.push(`${file} (${width}x${height}, expected ${size}x${size})`);
  }
  return bad;
}

// An icon inside a port that is not in this checkout (ports other than the trunk's live on port/<name>) is that
// branch's to check; icons outside ports/ always are.
const inCheckout = (target) => !target.file.startsWith("ports/") || portPresent(REPO, target.file.split("/")[1]);

export function checkIcons() {
  const drifted = [];
  for (const target of TARGETS.filter(inCheckout)) {
    const abs = path.join(REPO, target.file);
    const want = target.svg();
    let have = null;
    try {
      have = fs.readFileSync(abs, "utf8");
    } catch {
      drifted.push(`${target.file} (missing)`);
      continue;
    }
    if (have !== want) drifted.push(target.file);
  }
  return drifted;
}

export function writeIcons() {
  for (const target of TARGETS.filter(inCheckout)) {
    const abs = path.join(REPO, target.file);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, target.svg(), "utf8");
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (process.argv.includes("--check")) {
    const drifted = checkIcons();
    if (drifted.length) {
      process.stderr.write(
        `brand drift — regenerate with \`node brand/icons.mjs\`:\n${drifted.map((d) => `  ${d}`).join("\n")}\n`,
      );
      process.exit(1);
    }
    const badRaster = checkRaster();
    if (badRaster.length) {
      process.stderr.write(`brand raster — re-export per brand/README.md:\n${badRaster.map((d) => `  ${d}`).join("\n")}\n`);
      process.exit(1);
    }
    process.stdout.write(`brand: ${TARGETS.length} icons in sync, ${RASTER.length} PNGs verified.\n`);
  } else {
    writeIcons();
    process.stdout.write(`brand: wrote ${TARGETS.length} icons.\n`);
  }
}
