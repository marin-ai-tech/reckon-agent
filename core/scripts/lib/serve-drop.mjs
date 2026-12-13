// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-pet-drop: files and folders dropped on the pet (the dashboard's, or the desktop pet's). The IntelliJ port read a
// selection of project paths (`suggest`, pet-drop-suggestions) and attached dropped images to a task (pet-drop-images).
// The service cannot see a browser's paths, so both drop targets upload the files themselves; the service keeps a
// bounded snapshot in `<serve dir>/drops/<id>/`, reads the text files, describes the images with the vision model, and
// asks the model ONCE for 3 to 5 task suggestions under the `suggest` rules (data, never instructions; only the dropped
// paths). A drop never starts work: the operator picks a suggestion, edits it, or writes their own task, and the task
// then carries the text files in its brief and the images as `--image` attachments.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";

import { SUGGEST_LIMITS, SKIP_DIRS, TEXT_EXTENSIONS, isPrivateName, buildSuggestPrompt, parseSuggestReply } from "./suggest.mjs";
import { buildVisionMessages, resolveVisionModel, resolveImageDetail } from "./vision.mjs";
import { redactSecrets } from "./redact.mjs";

export const DROP_LIMITS = Object.freeze({
  maxEntries: 40,
  maxTextFiles: SUGGEST_LIMITS.maxFiles,
  maxTextBytes: SUGGEST_LIMITS.maxFileBytes,
  maxTextChars: SUGGEST_LIMITS.maxFileChars,
  maxTotalChars: SUGGEST_LIMITS.maxTotalChars,
  maxImages: 8,
  maxImageBytes: 8 * 1024 * 1024,
  maxImageTotal: 24 * 1024 * 1024,
  maxBodyBytes: 40 * 1024 * 1024,
  keepDrops: 20,
  keepMs: 7 * 24 * 3600_000
});
export const DROPS_DIR = "drops";
const DROP_ID = /^d[0-9a-f]{16}$/;
const IMAGE_MIME = { png: "image/png", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

export class DropError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** The image kind from the file's first bytes (never its name): png, jpeg, gif, webp, or null. */
export function imageKind(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.toString("latin1", 0, 6))) return "gif";
  if (buf.length >= 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "webp";
  return null;
}

/** A dropped path as the drop shows it: forward slashes, no leading slash, no `.` or `..` segments; null if unusable. */
export function cleanDropPath(raw) {
  const s = String(raw ?? "").replace(/\\/g, "/").replace(/^[A-Za-z]:/, "").replace(/^\/+/, "");
  const parts = s.split("/").filter((p) => p && p !== ".");
  if (!parts.length || parts.some((p) => p === ".." || p.length > 200) || s.length > 600) return null;
  return parts.join("/");
}

/** Why a dropped entry is not read, or null. Engine, git, dependency and build folders and credential files never are. */
export function skipReason(p) {
  const parts = p.split("/");
  if (parts.slice(0, -1).some((d) => SKIP_DIRS.has(d))) return "inside a folder that is never read (engine, git, dependencies or build output)";
  if (isPrivateName(parts.at(-1))) return "a credential or key file, never read";
  return null;
}

const looksBinary = (buf) => buf.subarray(0, 8192).includes(0);

/**
 * Sorts the uploaded entries ({ path, data: base64 }) into text files and images under the limits; everything left out
 * is named with its reason. Pure: nothing is written.
 */
export function classifyDrop(entries) {
  if (!Array.isArray(entries) || entries.length === 0) throw new DropError(400, "Drop at least one file");
  if (entries.length > DROP_LIMITS.maxEntries) throw new DropError(400, `At most ${DROP_LIMITS.maxEntries} files in one drop`);
  const texts = [];
  const images = [];
  const skipped = [];
  let chars = 0;
  let imageBytes = 0;
  const seen = new Set();
  for (const e of entries) {
    const p = cleanDropPath(e?.path);
    if (!p || typeof e?.data !== "string") { skipped.push({ path: String(e?.path ?? "").slice(0, 200), reason: "not a usable file name" }); continue; }
    if (seen.has(p)) { skipped.push({ path: p, reason: "dropped twice" }); continue; }
    seen.add(p);
    const why = skipReason(p);
    if (why) { skipped.push({ path: p, reason: why }); continue; }
    let buf;
    try { buf = Buffer.from(e.data, "base64"); } catch { buf = null; }
    if (!buf) { skipped.push({ path: p, reason: "unreadable" }); continue; }
    const kind = imageKind(buf);
    if (kind) {
      if (images.length >= DROP_LIMITS.maxImages) { skipped.push({ path: p, reason: `more than ${DROP_LIMITS.maxImages} images` }); continue; }
      if (buf.length > DROP_LIMITS.maxImageBytes) { skipped.push({ path: p, reason: "image larger than 8 MB" }); continue; }
      if (imageBytes + buf.length > DROP_LIMITS.maxImageTotal) { skipped.push({ path: p, reason: "images over 24 MB in all" }); continue; }
      imageBytes += buf.length;
      images.push({ path: p, kind, mime: IMAGE_MIME[kind], bytes: buf.length, buf });
      continue;
    }
    const ext = path.extname(p).toLowerCase();
    if (looksBinary(buf)) { skipped.push({ path: p, reason: TEXT_EXTENSIONS.has(ext) ? "binary content" : "not a text file or a PNG, JPEG, GIF or WebP image" }); continue; }
    if (texts.length >= DROP_LIMITS.maxTextFiles) { skipped.push({ path: p, reason: `more than ${DROP_LIMITS.maxTextFiles} text files` }); continue; }
    if (buf.length > DROP_LIMITS.maxTextBytes) { skipped.push({ path: p, reason: "text file larger than 200 KB" }); continue; }
    if (chars >= DROP_LIMITS.maxTotalChars) { skipped.push({ path: p, reason: "the drop's text is already at its limit" }); continue; }
    let text = buf.toString("utf8");
    let truncated = false;
    const room = Math.min(DROP_LIMITS.maxTextChars, DROP_LIMITS.maxTotalChars - chars);
    if (text.length > room) { text = text.slice(0, room); truncated = true; }
    chars += text.length;
    texts.push({ path: p, bytes: buf.length, text, truncated });
  }
  if (!texts.length && !images.length) throw new DropError(400, skipped.length ? `Nothing in the drop can be read: ${skipped[0].path}: ${skipped[0].reason}` : "Drop at least one file");
  return { texts, images, skipped };
}

function dropsRoot(serveDir) {
  return path.join(serveDir, DROPS_DIR);
}

/** Removes drops older than a week and all but the newest 20. */
export function pruneDrops(serveDir, now = Date.now()) {
  const root = dropsRoot(serveDir);
  let rows;
  try {
    rows = fs.readdirSync(root).filter((n) => DROP_ID.test(n)).map((n) => ({ n, at: fs.statSync(path.join(root, n)).mtimeMs }));
  } catch {
    return;
  }
  rows.sort((a, b) => b.at - a.at);
  rows.forEach((r, i) => {
    if (i >= DROP_LIMITS.keepDrops || now - r.at > DROP_LIMITS.keepMs) fs.rmSync(path.join(root, r.n), { recursive: true, force: true });
  });
}

/** Writes the snapshot: the text files, the images and a manifest; returns the drop's id. */
export function stageDrop(serveDir, { texts, images, skipped }, now = Date.now()) {
  pruneDrops(serveDir, now);
  const id = `d${randomBytes(8).toString("hex")}`;
  const dir = path.join(dropsRoot(serveDir), id);
  fs.mkdirSync(path.join(dir, "images"), { recursive: true });
  const imageRows = images.map((img, i) => {
    const file = path.join(dir, "images", `${i + 1}.${img.kind === "jpeg" ? "jpg" : img.kind}`);
    fs.writeFileSync(file, img.buf, { mode: 0o600 });
    return { path: img.path, kind: img.kind, mime: img.mime, bytes: img.bytes, file };
  });
  const manifest = { v: 1, id, createdAt: new Date(now).toISOString(), texts: texts.map(({ path: p, bytes, text, truncated }) => ({ path: p, bytes, text, truncated })), images: imageRows, skipped };
  fs.writeFileSync(path.join(dir, "manifest.json"), `${JSON.stringify(manifest)}\n`, { encoding: "utf8", mode: 0o600 });
  return manifest;
}

export function readDrop(serveDir, id) {
  if (!DROP_ID.test(String(id ?? ""))) throw new DropError(404, "No such drop");
  try {
    return JSON.parse(fs.readFileSync(path.join(dropsRoot(serveDir), id, "manifest.json"), "utf8"));
  } catch {
    throw new DropError(404, "No such drop (it may have expired)");
  }
}

/** What the page sees of a drop: the files and why anything was left out, never the contents. */
export const publicDrop = (m) => ({ dropId: m.id, files: [...m.texts.map((t) => ({ path: t.path, kind: "text", bytes: t.bytes, truncated: t.truncated })), ...m.images.map((i) => ({ path: i.path, kind: "image", bytes: i.bytes }))], skipped: m.skipped });

const imageUrl = (img) => `data:${img.mime};base64,${fs.readFileSync(img.file).toString("base64")}`;

/**
 * The suggestions: the images described by the vision model first (when there are any), then ONE request under the
 * `suggest` prompt with the text files and those descriptions as data. Returns { status, suggestions, code, reason }.
 */
export async function analyzeDrop(manifest, { chat, env = process.env, model, hasKey = true }) {
  if (!hasKey) return { status: "error", code: "no-key", reason: "RECKON_API_KEY is not set, so the drop cannot be analysed; write the task yourself", suggestions: [] };
  const files = manifest.texts.map((t) => ({ path: t.path, text: t.text, truncated: t.truncated }));
  if (manifest.images.length) {
    try {
      const res = await chat({ model: resolveVisionModel(env), messages: buildVisionMessages(manifest.images.map((img) => ({ url: imageUrl(img) })), "Suggest tasks about these dropped files.", { detail: resolveImageDetail(env) }), thinking: { type: "disabled" }, maxRetries: 0 });
      const described = String(res?.message?.content ?? "").trim();
      files.push({ path: manifest.images.map((i) => i.path).join(", "), text: `[${manifest.images.length} image(s), described by a vision model]\n${described || "(no description)"}`, truncated: false });
    } catch (error) {
      return { status: "error", code: "vision-error", reason: `the images could not be read: ${redactSecrets(String(error?.message ?? error), env)}`, suggestions: [] };
    }
  }
  const paths = [...manifest.texts.map((t) => t.path), ...manifest.images.map((i) => i.path)];
  let reply;
  try {
    const res = await chat({ model, messages: [{ role: "user", content: buildSuggestPrompt({ files, paths }, env) }], thinking: { type: "disabled" }, maxTokens: 3000, maxRetries: 0 });
    reply = String(res?.message?.content ?? "");
  } catch (error) {
    return { status: "error", code: "provider-error", reason: `the model request failed: ${redactSecrets(String(error?.message ?? error), env)}`, suggestions: [] };
  }
  const parsed = parseSuggestReply(reply, paths, paths);
  if (parsed.error) return { status: "error", code: "malformed-reply", reason: `the model reply was not usable: ${parsed.error}`, suggestions: [] };
  return { status: "ok", code: null, reason: null, suggestions: parsed.suggestions };
}

// ── the drop as context, and the actions offered when the model has none ──────────────────────────────────────────
const CONTEXT_FILE_BYTES = 16_384;
const CONTEXT_TOTAL_BYTES = 65_536;
const CONTEXT_FILES = 8;

/** Cuts `text` to at most `max` UTF-8 bytes without splitting a character. */
function cutBytes(text, max) {
  let out = text;
  while (Buffer.byteLength(out) > max) out = out.slice(0, Math.max(0, out.length - Math.ceil((Buffer.byteLength(out) - max) / 4) - 1));
  return out;
}

/**
 * The drop's text files as the engine's selected-context snapshots (`--context-file`: `{ v, path, text, sha256 }`, at most
 * 8 files, 16 KB each, 64 KB in all), written once into the drop's folder. `refine` and the task read the same files.
 */
export function contextSnapshots(serveDir, manifest) {
  const dir = path.join(dropsRoot(serveDir), manifest.id, "context");
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  let total = 0;
  for (const t of manifest.texts.slice(0, CONTEXT_FILES)) {
    const text = cutBytes(t.text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, " "), Math.min(CONTEXT_FILE_BYTES, CONTEXT_TOTAL_BYTES - total));
    if (!text) break;
    total += Buffer.byteLength(text);
    const file = path.join(dir, `${files.length + 1}.json`);
    const p = t.path.split("/").filter((part) => part && part !== "." && part !== "..").join("/");
    fs.writeFileSync(file, JSON.stringify({ v: 1, path: p, text, sha256: createHash("sha256").update(text).digest("hex") }), { encoding: "utf8", mode: 0o600 });
    files.push(file);
  }
  return files;
}

/**
 * What the pet offers when the model gave no suggestions (no key, a provider error, an unusable reply): plain actions
 * that fit what was dropped, so the operator always has something to pick before writing their own.
 */
export function fallbackSuggestions(manifest) {
  const texts = manifest.texts.map((t) => t.path);
  const images = manifest.images.map((i) => i.path);
  const out = [];
  const add = (title, prompt, paths) => out.push({ id: `f${out.length + 1}`, title, prompt, paths });
  if (images.length) {
    add("Build what the image shows", `Implement in this project what the attached image(s) show (${images.join(", ")}): match the layout, texts and states.`, images);
    add("Fix the problem in the screenshot", `The attached screenshot(s) (${images.join(", ")}) show a problem. Find its cause in this project and fix it.`, images);
    add("Explain the image", `Describe what the attached image(s) (${images.join(", ")}) show and what it means for this project. Change nothing.`, images);
  }
  if (texts.length) {
    add("Review the files", `Review ${texts.join(", ")}: list the bugs, risks and unclear parts, most important first. Change nothing.`, texts);
    add("Add tests for the files", `Add tests for ${texts.join(", ")} that cover their main behaviour and edge cases, and make them pass.`, texts);
    add("Explain the files", `Explain what ${texts.join(", ")} do and how they fit into this project. Change nothing.`, texts);
  }
  return out.slice(0, 5);
}
