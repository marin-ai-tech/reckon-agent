#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Regenerate every port's resolve-engine.mjs COPY from the canonical core/port-kit/resolve-engine.mjs.
// Ports ship copies because a copy cannot import core at runtime — locating core is the file's job.
//
//   node core/port-kit/sync.mjs           # rewrite all port copies
//   node core/port-kit/sync.mjs --check   # exit 1 if any copy drifted (wired into the test suite)

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { portPresent } from "../scripts/build-ports.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)); // core/port-kit
const REPO = path.resolve(HERE, "..", "..");

// Every canonical file and its shipped copies. New port? Add its copy paths here. A copy inside a port that is not in
// this checkout (ports other than the trunk's live on port/<name> branches) is skipped; copies in core/ never are.
export const KIT = [
  {
    canonical: "resolve-engine.mjs",
    copies: [
      "ports/cursor/.cursor/reckon/resolve-engine.mjs",
      "ports/cline/reckon/resolve-engine.mjs",
      "ports/cli/reckon/resolve-engine.mjs",
      "ports/codex/reckon/resolve-engine.mjs",
      "ports/acp/reckon/resolve-engine.mjs",
      "ports/opencode/reckon/resolve-engine.mjs"
    ]
  },
  {
    canonical: "mcp-server.mjs",
    copies: [
      "ports/cline/reckon/mcp-server.mjs",
      "ports/codex/reckon/mcp-server.mjs",
      "ports/opencode/reckon/mcp-server.mjs"
    ]
  },
  {
    canonical: "mcp-session.mjs",
    copies: [
      "core/scripts/lib/mcp-session.mjs",
      "ports/cline/reckon/mcp-session.mjs",
      "ports/codex/reckon/mcp-session.mjs",
      "ports/opencode/reckon/mcp-session.mjs"
    ]
  },
  {
    canonical: "mcp-transport.mjs",
    copies: ["core/scripts/lib/mcp-transport.mjs", "ports/cline/reckon/mcp-transport.mjs", "ports/codex/reckon/mcp-transport.mjs", "ports/opencode/reckon/mcp-transport.mjs"]
  },
  {
    canonical: "mcp-child.mjs",
    copies: ["ports/cline/reckon/mcp-child.mjs", "ports/codex/reckon/mcp-child.mjs", "ports/opencode/reckon/mcp-child.mjs"]
  },
  {
    canonical: "review-analysis.mjs",
    copies: ["core/scripts/lib/review-analysis.mjs", "ports/idea/src/main/resources/ui/src/review-analysis.mjs"]
  }
];

const inCheckout = (rel) => !rel.startsWith("ports/") || portPresent(REPO, rel.split("/")[1]);

// Flat list, for counting/reporting.
export const COPIES = KIT.flatMap((k) => k.copies.filter(inCheckout));

function header(canonical) {
  return (
    `// GENERATED from core/port-kit/${canonical} — do NOT edit here.\n` +
    "// Edit the canonical file, then run: node core/port-kit/sync.mjs\n"
  );
}

export function generatedContent(canonical = "resolve-engine.mjs") {
  const body = fs.readFileSync(path.join(HERE, canonical), "utf8");
  // A shebang must stay on line 1 to keep the copy directly executable — header goes after it.
  if (body.startsWith("#!")) {
    const nl = body.indexOf("\n") + 1;
    return body.slice(0, nl) + header(canonical) + body.slice(nl);
  }
  return header(canonical) + body;
}

export function checkCopies() {
  const drifted = [];
  for (const { canonical, copies } of KIT) {
    const want = generatedContent(canonical);
    for (const rel of copies.filter(inCheckout)) {
      let got = null;
      try {
        got = fs.readFileSync(path.join(REPO, rel), "utf8");
      } catch {
        got = null;
      }
      if (got !== want) {
        drifted.push(rel);
      }
    }
  }
  return drifted;
}

export function writeCopies() {
  for (const { canonical, copies } of KIT) {
    const want = generatedContent(canonical);
    for (const rel of copies.filter(inCheckout)) {
      const abs = path.join(REPO, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, want, "utf8");
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (process.argv.includes("--check")) {
    const drifted = checkCopies();
    if (drifted.length) {
      process.stderr.write(`port-kit drift — regenerate with \`node core/port-kit/sync.mjs\`:\n${drifted.map((d) => `  ${d}`).join("\n")}\n`);
      process.exit(1);
    }
    process.stdout.write(`port-kit: ${COPIES.length} copies in sync.\n`);
  } else {
    writeCopies();
    process.stdout.write(`port-kit: wrote ${COPIES.length} copies.\n`);
  }
}
