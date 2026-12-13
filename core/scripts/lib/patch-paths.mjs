// SPDX-License-Identifier: AGPL-3.0-or-later
// PORT-2 sibling probe: rename-only Git patches bypassed the ---/+++ path inventory used by protection and events.

function patchPath(raw, stripPrefix) {
  let name;
  if (raw.startsWith('"')) {
    const bytes = [];
    const escapes = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
    let i = 1, closed = false;
    for (; i < raw.length; i++) {
      if (raw[i] === '"') { closed = true; i++; break; }
      if (raw[i] !== '\\') {
        const point = String.fromCodePoint(raw.codePointAt(i));
        bytes.push(...Buffer.from(point)); i += point.length - 1; continue;
      }
      const next = raw[++i];
      if (next in escapes) bytes.push(escapes[next]);
      else {
        const octal = raw.slice(i).match(/^[0-7]{1,3}/)?.[0];
        if (!octal || parseInt(octal, 8) > 255) return null;
        bytes.push(parseInt(octal, 8)); i += octal.length - 1;
      }
    }
    if (!closed || (raw.slice(i) && !raw.slice(i).startsWith('\t'))) return null;
    try { name = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes)); } catch { return null; }
  } else name = raw.split('\t', 1)[0].replace(/\r$/, '');
  if (!name || name === '/dev/null' || name.includes('\0')) return null;
  return stripPrefix ? name.replace(/^[ab]\//, '') : name;
}

export function parsePatchPaths(patch) {
  const paths = new Set();
  const add = (raw, prefix = true) => { const name = patchPath(raw, prefix); if (name) paths.add(name); };
  for (const line of String(patch ?? '').split('\n')) {
    let match = /^(?:---|\+\+\+) (.*)$/.exec(line);
    if (match) { add(match[1]); continue; }
    match = /^(?:rename|copy) (?:from|to) (.*)$/.exec(line);
    if (match) { add(match[1], false); continue; }
    if (!line.startsWith('diff --git ')) continue;
    const pair = line.slice(11).replace(/\r$/, '');
    // Unquoted spaces are legal. Mode-only and binary patches use the same path on both sides.
    match = /^a\/(.*) b\/\1$/.exec(pair);
    if (match) { add(match[1], false); continue; }
    match = /^("(?:\\.|[^"])*"|\S+) ("(?:\\.|[^"])*"|\S+)$/.exec(pair);
    if (match) { add(match[1]); add(match[2]); }
  }
  return [...paths];
}
