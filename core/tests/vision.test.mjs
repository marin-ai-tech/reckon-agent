// SPDX-License-Identifier: AGPL-3.0-or-later
// Image input (https://api-docs.deepseek.com/guides/vision/). Until now a screenshot attached in Cursor was
// dropped on the floor. Every constraint asserted here comes from the published API, and the design is forced
// by two of them rather than chosen:
//
//   * Only `deepseek-v4-flash-vision-exp` accepts images — every other model answers 400 — so the coding model
//     cannot carry the picture.
//   * This engine reads message content as a STRING everywhere (`userBriefText`, the canonical-task pin, brief
//     coverage, compaction, memory, every finish-time audit). Threading array content through would not add
//     images, it would EMPTY THE BRIEF: `find(m => typeof m.content === "string")` stops matching the moment
//     content becomes an array, so the task text would vanish along with the picture.
//
// Hence transcription rather than threading. The last test pins that rationale directly.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  imageMimeFor,
  resolveVisionModel,
  resolveImageDetail,
  prepareImages,
  buildVisionMessages,
  mergeVisionIntoPrompt,
  visionNote,
  MAX_IMAGE_BYTES,
  DEFAULT_VISION_MODEL
} from "../scripts/lib/vision.mjs";
import { withTempWorkspace,withTempPluginData } from "./helpers.mjs";
import {retainImageEvidence,restoreImageEvidence,imageWireMessages} from '../scripts/lib/image-evidence.mjs';
import {resolveStateDir} from '../scripts/lib/state.mjs';

test('audit original image identity survives changed input, resume projection and compacted text; corruption fails closed',()=>withTempPluginData(()=>withTempWorkspace(cwd=>{
  const file=path.join(cwd,'input.png');fs.writeFileSync(file,PNG_1X1);
  const records=retainImageEvidence(cwd,prepareImages([file]).images);fs.writeFileSync(file,'changed');
  const restored=restoreImageEvidence(cwd,JSON.parse(JSON.stringify(records)));
  assert.equal(restored[0].url,`data:image/png;base64,${PNG_1X1.toString('base64')}`);
  const messages=[{role:'system',content:'system'},{role:'user',content:'Сохрани требования человека'}],wire=imageWireMessages(messages,restored);
  assert.equal(messages[1].content,'Сохрани требования человека');assert.equal(wire[1].content[0].text,messages[1].content);assert.equal(wire[1].content.at(-1).image_url.url,restored[0].url);
  assert.equal(imageWireMessages([{role:'user',content:'Продолжай после сжатия'}],restored)[0].content.at(-1).type,'image_url');
  assert.throws(()=>restoreImageEvidence(cwd,[{...records[0],bytes:1}]),/unavailable/);
  const retained=path.join(resolveStateDir(cwd),'image-evidence',records[0].id);fs.writeFileSync(retained,Buffer.alloc(PNG_1X1.length));
  assert.throws(()=>restoreImageEvidence(cwd,records),/identity changed/);
})));

// A real 1x1 PNG, so the encoder is exercised on actual bytes rather than a fixture string.
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

test("only the four documented formats are accepted", () => {
  assert.equal(imageMimeFor("a.png"), "image/png");
  assert.equal(imageMimeFor("a.JPG"), "image/jpeg");
  assert.equal(imageMimeFor("a.jpeg"), "image/jpeg");
  assert.equal(imageMimeFor("a.gif"), "image/gif");
  assert.equal(imageMimeFor("a.webp"), "image/webp");
  // Everything else is refused before the request, not after a 400.
  assert.equal(imageMimeFor("a.bmp"), null);
  assert.equal(imageMimeFor("a.svg"), null);
  assert.equal(imageMimeFor("notes.txt"), null);
  assert.equal(imageMimeFor(""), null);
});

test("resolveVisionModel / resolveImageDetail: a vision model is required, and detail is validated", () => {
  assert.equal(resolveVisionModel({}), DEFAULT_VISION_MODEL);
  assert.equal(resolveVisionModel({ RECKON_VISION_MODEL: "  some-vision-2  " }), "some-vision-2");
  // The default is `-exp`, so it WILL be renamed; the override exists for that day.
  assert.match(DEFAULT_VISION_MODEL, /vision/);

  assert.equal(resolveImageDetail({}), null);
  for (const d of ["low", "high", "original", "auto"]) assert.equal(resolveImageDetail({ RECKON_IMAGE_DETAIL: d }), d);
  assert.equal(resolveImageDetail({ RECKON_IMAGE_DETAIL: "medium" }), null, "an undocumented value is dropped, not forwarded");
});

test("prepareImages: a local file becomes a data URI, an http(s) URL passes through", async () => {
  await withTempWorkspace(async (cwd) => {
    const p = path.join(cwd, "shot.png");
    fs.writeFileSync(p, PNG_1X1);
    const { images, rejected } = prepareImages([p, "https://example.com/a.jpg"]);
    assert.equal(rejected.length, 0);
    assert.equal(images.length, 2);
    // The exact documented syntax: data:image/png;base64,<DATA>
    assert.match(images[0].url, /^data:image\/png;base64,[A-Za-z0-9+/=]+$/);
    assert.equal(images[0].kind, "file");
    assert.equal(images[1].url, "https://example.com/a.jpg", "a URL is forwarded verbatim");
    assert.equal(images[1].kind, "url");
  });
});

test("prepareImages: every rejection carries its reason — a silently dropped image is unfalsifiable", async () => {
  await withTempWorkspace(async (cwd) => {
    const txt = path.join(cwd, "notes.txt");
    fs.writeFileSync(txt, "not an image");
    const { images, rejected } = prepareImages([txt, path.join(cwd, "missing.png"), "https://x/" + "y".repeat(9000)]);
    assert.deepEqual(images, []);
    assert.equal(rejected.length, 3);
    assert.match(rejected[0].why, /JPEG, PNG, GIF and WebP/);
    assert.match(rejected[1].why, /not found or unreadable/);
    assert.match(rejected[2].why, /8192-character limit/);
    // An operator who attached something must be able to tell "not read" from "read and ignored".
    for (const r of rejected) assert.ok(r.why.length > 10 && r.ref);
  });
});

test("prepareImages: the documented size and count limits are enforced BEFORE the request", () => {
  // A file over 32 MiB is refused rather than sent and rejected with a 400 after the operator has waited.
  const big = prepareImages(["huge.png"], {
    statFile: () => ({ size: MAX_IMAGE_BYTES + 1 }),
    readFile: () => Buffer.alloc(0)
  });
  assert.equal(big.images.length, 0);
  assert.match(big.rejected[0].why, /exceeds the 32 MiB per-image limit/);

  // The body budget counts BASE64 bytes (4/3 of the file), not the size on disk — the encoded payload is what
  // travels, and budgeting the raw size would let a request past the limit it is supposed to respect.
  const many = prepareImages(["a.png", "b.png"], {
    statFile: () => ({ size: 30 * 1024 * 1024 }),
    readFile: () => Buffer.alloc(16)
  });
  assert.equal(many.images.length, 1, "two 30 MiB files exceed the 48 MiB body limit once encoded");
  assert.match(many.rejected[0].why, /48 MiB body limit/);

  const capped = prepareImages(["a.png", "b.png", "c.png"], {
    statFile: () => ({ size: 8 }),
    readFile: () => Buffer.alloc(8),
    maxImages: 2
  });
  assert.equal(capped.images.length, 2);
  assert.match(capped.rejected[0].why, /more than 2 images/);

  assert.deepEqual(prepareImages(null).images, []);
  assert.deepEqual(prepareImages([" ", ""]).images, []);
});

test("buildVisionMessages: images ride in a USER message, in the documented content shape", () => {
  const images = [{ url: "data:image/png;base64,AAA" }, { url: "https://x/y.png" }];
  const msgs = buildVisionMessages(images, "fix the crash");
  assert.equal(msgs.length, 1);
  // The API errors on an image in a system or assistant message, so the instruction rides in the user turn.
  assert.equal(msgs[0].role, "user");
  assert.deepEqual(msgs[0].content.map((c) => c.type), ["text", "image_url", "image_url"]);
  assert.deepEqual(msgs[0].content[1].image_url, { url: "data:image/png;base64,AAA" });

  // `detail` is only sent when the operator set it — an unset optional field is not the same as "auto".
  const withDetail = buildVisionMessages(images, "t", { detail: "low" });
  assert.deepEqual(withDetail[0].content[1].image_url, { url: "data:image/png;base64,AAA", detail: "low" });

  // The instruction is written for an agent that cannot see: verbatim text is what it will grep for.
  const text = msgs[0].content[0].text;
  assert.match(text, /CANNOT see them/);
  assert.match(text, /verbatim/);
  assert.match(text, /Do not diagnose/, "the vision model transcribes; the coding model reasons");
  assert.match(text, /say so rather than completing it/, "cut-off text must not be invented");
  assert.match(text, /fix the crash/, "the task rides along as context");
});

test("mergeVisionIntoPrompt keeps the brief a STRING and labels the description as reported, not observed", () => {
  const images = [{ source: "/tmp/shot.png" }];
  const merged = mergeVisionIntoPrompt("fix the crash", "Terminal. TypeError at sim.mjs:42", images);
  assert.equal(typeof merged, "string");
  assert.match(merged, /^fix the crash/);
  assert.match(merged, /shot\.png/, "the operator can see which image this came from");
  assert.match(merged, /TRANSCRIPTION, not an observation you made/);
  assert.match(merged, /verify anything you\s+are about to depend on against the actual code/);
  assert.match(merged, /TypeError at sim\.mjs:42/);

  // No transcription (the vision call failed) leaves the brief exactly as it was.
  assert.equal(mergeVisionIntoPrompt("fix the crash", "", images), "fix the crash");
  assert.equal(mergeVisionIntoPrompt("fix the crash", "   ", images), "fix the crash");
});

test("visionNote reports what was read and every image that was not", () => {
  assert.equal(visionNote({}), "");
  const note = visionNote({
    images: [{}, {}],
    rejected: [{ ref: "a.bmp", why: "unsupported format" }],
    model: "deepseek-v4-flash-vision-exp",
    transcribedChars: 420
  });
  assert.match(note, /transcribed 2 image\(s\)/);
  assert.match(note, /deepseek-v4-flash-vision-exp/);
  assert.match(note, /Image skipped — a\.bmp: unsupported format/);
});

test("the design's premise: array content would EMPTY the brief, which is why images are transcribed", () => {
  // This is not a hypothetical. It is the predicate the whole engine uses to find the task text, asserted
  // here so a future "just pass the array through" change fails a test instead of failing a user.
  const arrayContent = [
    { role: "user", content: [{ type: "text", text: "fix the crash" }, { type: "image_url", image_url: { url: "data:…" } }] }
  ];
  const found = [...arrayContent].reverse().find((m) => m.role === "user" && typeof m.content === "string")?.content ?? "";
  assert.equal(found, "", "array content is invisible to every string-typed reader in this engine");

  // After transcription the same predicate finds the task AND what the image said.
  const merged = [{ role: "user", content: mergeVisionIntoPrompt("fix the crash", "Terminal: TypeError at sim.mjs:42", [{ source: "s.png" }]) }];
  const ok = [...merged].reverse().find((m) => m.role === "user" && typeof m.content === "string")?.content ?? "";
  assert.match(ok, /fix the crash/);
  assert.match(ok, /TypeError at sim\.mjs:42/);
});
