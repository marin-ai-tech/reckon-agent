// SPDX-License-Identifier: AGPL-3.0-or-later
// Audit A13: the historical rationale below describes the text fallback. Explicit executor vision now
// projects retained originals at the transport boundary while all engine-owned history remains text.
// IMAGE INPUT (https://api-docs.deepseek.com/guides/vision/). Until now a task arrived as a string and any
// image attached alongside it — a screenshot pasted in Cursor, a mock-up, a stack trace photographed off a
// screen — was simply dropped.
//
// THE DESIGN DECISION, and it is forced by two facts rather than chosen for elegance:
//
//   1. Only `deepseek-v4-flash-vision-exp` accepts images. Every other model answers 400. So a run that wants
//      both vision AND the coding model cannot put the image in the coding request at all.
//   2. This entire engine reads message content as a STRING — `userBriefText`, the canonical-task pin, brief
//      coverage, compaction, project memory, every finish-time audit. Threading OpenAI-style array content
//      through would not "add images": it would silently empty the brief, because
//      `find(m => typeof m.content === "string")` stops matching the moment content becomes an array. The task
//      text would vanish along with the picture.
//
// So images are TRANSCRIBED, not threaded: one call to the vision model turns them into text, and that text
// joins the brief. The coding model keeps the task, every downstream mechanism keeps its string, and what the
// image contained becomes part of the record the operator can read — which is also the honest form for this
// engine, since a description in the transcript can be checked against the image and a tensor cannot.
import fs from "node:fs";
import path from "node:path";

// The documented limits. Enforced BEFORE the request, because the failure they prevent is a 400 after the
// operator has already waited, or worse a silently truncated body.
export const MAX_IMAGE_BYTES = 32 * 1024 * 1024; // 32 MiB per image (base64 / URL)
export const MAX_TOTAL_BYTES = 48 * 1024 * 1024; // 48 MiB request body
export const MAX_IMAGES = 600;
export const DEFAULT_VISION_MODEL = "deepseek-v4-flash-vision-exp";

// JPEG, PNG, GIF, WebP — the formats the API accepts. Anything else is refused here rather than sent.
const MIME_BY_EXT = new Map([
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".png", "image/png"],
  [".gif", "image/gif"],
  [".webp", "image/webp"]
]);

export function imageMimeFor(filePath) {
  return MIME_BY_EXT.get(path.extname(String(filePath ?? "")).toLowerCase()) ?? null;
}

export function resolveVisionModel(env = process.env) {
  const raw = String(env?.RECKON_VISION_MODEL ?? "").trim();
  return raw || DEFAULT_VISION_MODEL;
}

/** `low` (512x512), `high`, `original`, `auto`. Anything else is rejected rather than passed through. */
export function resolveImageDetail(env = process.env) {
  const raw = String(env?.RECKON_IMAGE_DETAIL ?? "").trim().toLowerCase();
  return ["low", "high", "original", "auto"].includes(raw) ? raw : null;
}

/**
 * Turn operator-supplied references into API-ready sources. A local path becomes a data URI; an http(s) URL is
 * passed through as documented. Every rejection carries its reason — a dropped image that says nothing is
 * indistinguishable from one the model looked at and ignored.
 */
export function prepareImages(refs, { readFile = fs.readFileSync, statFile = fs.statSync, maxImages = MAX_IMAGES } = {}) {
  const images = [];
  const rejected = [];
  let totalBytes = 0;

  for (const raw of Array.isArray(refs) ? refs : []) {
    const ref = String(raw ?? "").trim();
    if (!ref) continue;
    if (images.length >= maxImages) {
      rejected.push({ ref, why: `more than ${maxImages} images — the API's per-request limit` });
      continue;
    }
    if (/^https?:\/\//i.test(ref)) {
      // The documented cap on an external URL. Longer is a 400, so it is caught here.
      if (ref.length > 8192) {
        rejected.push({ ref: `${ref.slice(0, 60)}…`, why: "URL longer than the documented 8192-character limit" });
        continue;
      }
      images.push({ url: ref, kind: "url", bytes: 0, source: ref });
      continue;
    }
    const mime = imageMimeFor(ref);
    if (!mime) {
      rejected.push({ ref, why: "unsupported format — the API accepts JPEG, PNG, GIF and WebP" });
      continue;
    }
    let size = 0;
    try {
      size = statFile(ref).size;
    } catch {
      rejected.push({ ref, why: "file not found or unreadable" });
      continue;
    }
    if (size > MAX_IMAGE_BYTES) {
      rejected.push({ ref, why: `${(size / 1024 / 1024).toFixed(1)} MiB exceeds the 32 MiB per-image limit` });
      continue;
    }
    // base64 inflates by 4/3; the budget that matters is the encoded body, not the file on disk.
    const encodedBytes = Math.ceil((size * 4) / 3);
    if (totalBytes + encodedBytes > MAX_TOTAL_BYTES) {
      rejected.push({ ref, why: "would push the request past the 48 MiB body limit" });
      continue;
    }
    let data;
    try {
      data = readFile(ref);
    } catch {
      rejected.push({ ref, why: "file could not be read" });
      continue;
    }
    totalBytes += encodedBytes;
    images.push({
      url: `data:${mime};base64,${Buffer.from(data).toString("base64")}`,
      kind: "file",
      bytes: encodedBytes,
      source: ref
    });
  }
  return { images, rejected, totalBytes };
}

/**
 * The vision request. Images go in a USER message only — the API errors on an image in a system or assistant
 * message, so the instruction rides in the same user turn rather than in a system one.
 */
export function buildVisionMessages(images, task, { detail = null } = {}) {
  const content = [
    {
      type: "text",
      text: [
        "Transcribe these image(s) for a coding agent that CANNOT see them. It will act only on your text, so a",
        "detail you omit is a detail that does not exist for it.",
        "",
        "Report, in this order and only what is actually visible:",
        "1. What the image is (screenshot of an app / terminal / diagram / mock-up / photo of a screen).",
        "2. Every piece of TEXT, verbatim — error messages, stack traces, file paths, line numbers, identifiers,",
        "   log lines, labels, values. Preserve exact spelling, casing and punctuation; these are what the agent",
        "   will search the codebase for. Where text is cut off or unreadable, say so rather than completing it.",
        "3. Structure and layout only where it carries meaning (which panel, what order, what is highlighted).",
        "4. For a UI mock-up: the elements, their arrangement, and any stated sizes, colours or states.",
        "",
        "Do not diagnose, do not propose a fix, and do not guess at anything you cannot see — the agent will do",
        "the reasoning. If an image is unreadable or irrelevant, say exactly that.",
        task ? `\nThe task these images accompany, for context only: ${String(task).slice(0, 600)}` : ""
      ]
        .filter(Boolean)
        .join("\n")
    }
  ];
  for (const image of images ?? []) {
    content.push({ type: "image_url", image_url: detail ? { url: image.url, detail } : { url: image.url } });
  }
  return [{ role: "user", content }];
}

const visionTranscriptionNotice = [
  "This is a description produced by a vision model from the image(s) attached to this task. It is a",
  "TRANSCRIPTION, not an observation you made: treat a detail stated here as reported, and verify anything you",
  "are about to depend on against the actual code."
].join("\n");

// A legacy pin can contain the generated description; only recognize the complete old footer header.
export function stripLegacyVisionTranscription(prompt) {
  const marker = /\n\n--- ATTACHED IMAGES? \(\d+(?:: [^\n]*)?\), transcribed ---\n/g;
  for (const match of prompt.matchAll(marker)) {
    if (prompt.startsWith(visionTranscriptionNotice + "\n\n", match.index + match[0].length)) return prompt.slice(0, match.index);
  }
  return prompt;
}

/** Append an image description as reference data for the model, outside the canonical human request. */
export function mergeVisionIntoPrompt(prompt, transcription, images) {
  const body = String(transcription ?? "").trim();
  if (!body) return String(prompt ?? "");
  const names = (images ?? []).map((i) => path.basename(String(i.source))).join(", ");
  return [
    String(prompt ?? "").trim(),
    "",
    `--- ATTACHED IMAGE${(images?.length ?? 0) === 1 ? "" : "S"} (${images?.length ?? 0}${names ? `: ${names}` : ""}), transcribed ---`,
    visionTranscriptionNotice,
    "",
    body
  ].join("\n");
}

/** What the operator is told — including every rejection, since a silently dropped image is unfalsifiable. */
export function visionNote({ images = [], rejected = [], model = null, transcribedChars = 0 } = {}) {
  const parts = [];
  if (images.length > 0) {
    parts.push(
      `Vision: transcribed ${images.length} image(s) with ${model ?? DEFAULT_VISION_MODEL} ` +
        `(${transcribedChars} chars of description folded into the brief).`
    );
  }
  for (const r of rejected) {
    parts.push(`Image skipped — ${r.ref}: ${r.why}.`);
  }
  return parts.join(" ");
}
