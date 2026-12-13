// SPDX-License-Identifier: AGPL-3.0-or-later
// What a command's own error message survives as. A Windows console emits the OEM code page; decoding it as
// UTF-8 turned PowerShell's "'&&' is not a valid statement separator" into `��ப�:1 ����:21`, and the agent
// spent six commands across four runs retrying the same broken line because it could not read why. The
// property under test is not "we decode cp866" — it is that a command's error stays READABLE, whatever the
// console speaks, and that the ASCII half survives even when no decoder covers the code page.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

import {
  consoleDecodeNote,
  consoleEncoding,
  decodeConsole,
  decodeConsoleDetailed,
  runCommand,
  runShellLine,
  worstDecode
} from "../scripts/lib/process.mjs";
import {
  runHeaderLine,
  runAttributionLine,
  authorName,
  commandShell,
  consoleEncodingField,
  engineVersion
} from "../scripts/lib/run-header.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { buildSseResponse, installFetchMock, setEnv, withTempWorkspace } from "./helpers.mjs";

test("valid UTF-8 decodes as UTF-8 — the common case pays nothing", () => {
  assert.equal(decodeConsole(Buffer.from("go build ./...\nок\n", "utf8")), "go build ./...\nок\n");
  assert.equal(decodeConsole(Buffer.from("", "utf8")), "");
});

test("non-UTF-8 console bytes stay readable instead of becoming replacement characters", () => {
  // The real shape: PowerShell 5.1's parse error on a Russian install, in cp866.
  const cp866 = Buffer.from([
    0x91, 0xe2, 0xe0, 0xae, 0xaa, 0xa0, 0x3a, 0x31, 0x20, // "Строка:1 " — С=0x91, т=0xE2, р=0xE0, о=0xAE, к=0xAA, а=0xA0
    0x2b, 0x20, 0x67, 0x6f, 0x20, 0x62, 0x75, 0x69, 0x6c, 0x64, 0x20, 0x26, 0x26, 0x20, 0x67, 0x6f, // "+ go build && go"
    0x20, 0x74, 0x65, 0x73, 0x74 // " test"
  ]);
  // Injected, so the cp866 branch is asserted on ANY machine — a decoder exercised only where the bug
  // happens to reproduce is a decoder nobody tested. Also pins that this Node build carries ibm866 at all.
  assert.equal(
    decodeConsole(cp866, () => new TextDecoder("ibm866")),
    "Строка:1 + go build && go test",
    "the Cyrillic half comes back as real text, not merely without crashing"
  );
  assert.doesNotMatch(decodeConsole(cp866), /�/, "the default path on this machine must not mojibake either");
  // With no decoder for the code page, latin1 is the floor: still readable, still no U+FFFD.
  const decoded = decodeConsole(cp866, () => null);
  assert.doesNotMatch(decoded, /\uFFFD/, "no replacement characters — that is the mojibake this fixes");
  // The half that actually tells the model what to do next must be intact whatever the code page.
  assert.match(decoded, /go build && go test/, "the echoed command survives");
});

test("a buffer no decoder covers still yields readable ASCII, never U+FFFD", () => {
  // Byte 0x81 is undefined in several code pages; latin1 is the floor and it never throws.
  const odd = Buffer.concat([Buffer.from("ParserError: ", "latin1"), Buffer.from([0x81, 0xfe]), Buffer.from(" InvalidEndOfLine", "latin1")]);
  const decoded = decodeConsole(odd);
  assert.match(decoded, /ParserError: /);
  assert.match(decoded, /InvalidEndOfLine/);
});

// ── which decoder actually served ──────────────────────────────────────────────────────────────────────────
// v3.125.0 made a mis-decoded error readable. What it could not do is TELL anyone a fallback had happened:
// latin1 never throws, so output decoded into the wrong characters looks exactly like output decoded right.
// The operator asked for the encoding to be legible; that starts with the engine admitting which path it took.
const CP866 = Buffer.from([0x91, 0xe2, 0xe0, 0xae, 0xaa, 0xa0]); // "Строка"

test("decodeConsoleDetailed names the path it took — utf-8, the code page, or the latin1 floor", () => {
  assert.deepEqual(decodeConsoleDetailed(Buffer.from("ok", "utf8")), { text: "ok", decodedAs: "utf-8" });
  const viaCp = decodeConsoleDetailed(CP866, () => new TextDecoder("ibm866"));
  assert.equal(viaCp.text, "Строка");
  assert.equal(viaCp.decodedAs, "ibm866", "the label comes from the decoder that actually ran");
  const floor = decodeConsoleDetailed(CP866, () => null);
  assert.equal(floor.decodedAs, "latin1");
});

test("an empty stream claims no encoding — zero bytes are not evidence of one", () => {
  // Otherwise every command that printed nothing would record "utf-8", a fact about nothing, in every log.
  assert.deepEqual(decodeConsoleDetailed(Buffer.alloc(0)), { text: "", decodedAs: null });
  assert.equal(decodeConsoleDetailed(null).decodedAs, null);
  assert.equal(decodeConsoleDetailed("a string").decodedAs, null);
});

test("worstDecode reports the worse of two streams — a clean stdout must not hide a floored stderr", () => {
  assert.equal(worstDecode("utf-8", "latin1"), "latin1");
  assert.equal(worstDecode("latin1", "ibm866"), "latin1", "the floor outranks a named code page");
  assert.equal(worstDecode("ibm866", "utf-8"), "ibm866");
  assert.equal(worstDecode(null, "utf-8"), "utf-8");
  assert.equal(worstDecode(null, null), null);
});

test("the note is silent on UTF-8 and on nothing at all", () => {
  assert.equal(consoleDecodeNote("utf-8"), "");
  assert.equal(consoleDecodeNote(null), "");
  assert.equal(consoleDecodeNote(""), "");
});

test("a code-page decode is reported as readable-but-not-UTF-8; the latin1 floor says the text may be WRONG", () => {
  const enc = { source: "chcp", cp: 866, label: "ibm866" };
  const viaCp = consoleDecodeNote("ibm866", { platform: "win32", encoding: enc });
  assert.match(viaCp, /not UTF-8/);
  assert.match(viaCp, /decoded as ibm866/);
  assert.match(viaCp, /console code page 866/);
  assert.doesNotMatch(viaCp, /probably WRONG/, "a matched code page produced correct text — do not cry wolf");

  const floor = consoleDecodeNote("latin1", { platform: "win32", encoding: enc });
  assert.match(floor, /read as latin1/);
  assert.match(floor, /probably WRONG/, "the case the operator has to know about");
  assert.match(floor, /Do not retry the command/, "the failure this replaces was six retries of a working command");
});

test("the remedy is the one that works on this platform, and names the trap in the obvious version", () => {
  const win = consoleDecodeNote("latin1", { platform: "win32", encoding: { cp: 437, label: null } });
  assert.match(win, /chcp 65001 && /);
  assert.match(win, /SAME command line/);
  assert.match(win, /fresh shell/, "a standalone `chcp` changes a process that has already exited");

  const posix = consoleDecodeNote("latin1", { platform: "linux", encoding: { cp: null, label: "iso-8859-1" } });
  assert.match(posix, /LC_ALL=C\.UTF-8/);
  assert.match(posix, /PYTHONIOENCODING/);
  assert.doesNotMatch(posix, /chcp/, "chcp does not exist there — advice that cannot work is worse than none");
});

// ── the header field ───────────────────────────────────────────────────────────────────────────────────────
test("the header states the console's encoding, and says when there is no decoder for it", () => {
  assert.equal(consoleEncodingField({}, () => ({ source: "chcp", cp: 65001, label: "utf-8" })), "console cp65001 (UTF-8)");
  assert.equal(consoleEncodingField({}, () => ({ source: "chcp", cp: 866, label: "ibm866" })), "console cp866 (ibm866)");
  assert.equal(
    consoleEncodingField({}, () => ({ source: "chcp", cp: 437, label: null })),
    "console cp437 (no decoder — output falls back to latin1)",
    "the case whose output silently floors to latin1 is the one worth printing"
  );
  assert.equal(consoleEncodingField({}, () => ({ source: "locale", cp: null, label: "utf-8", locale: "en_US.UTF-8" })), "console utf-8 (locale)");
  assert.equal(consoleEncodingField({}, () => null), null, "unknown says nothing rather than guessing");
});

test("the header omits the encoding when it cannot be determined, and carries it when it can", () => {
  const enc = consoleEncoding();
  const line = runHeaderLine();
  if (enc) assert.match(line, /· console /, "this machine can say what its console speaks, so the header does");
  else assert.doesNotMatch(line, /· console /);
});

test("POSIX reads the locale and needs no subprocess; an unset locale abstains", () => {
  assert.deepEqual(consoleEncoding({ LANG: "ru_RU.UTF-8" }, "linux"), { source: "locale", cp: null, label: "utf-8", locale: "ru_RU.UTF-8" });
  assert.equal(consoleEncoding({ LANG: "C" }, "linux"), null, "no charset in the locale — nothing to claim");
  assert.equal(consoleEncoding({}, "linux"), null);
  assert.equal(consoleEncoding({ LC_ALL: "de_DE.ISO-8859-1", LANG: "en_US.UTF-8" }, "linux").label, "iso-8859-1", "LC_ALL wins");
});

test("every runner reports what its output decoded as — the field is threaded, not merely computed", () => {
  // TEST-3: also retains the former duplicate successful argv/shell decoded-string round trips.
  const ascii = runCommand(process.execPath, ["-e", "process.stdout.write('plain')"]);
  assert.equal(ascii.encoding, "utf-8");
  assert.equal(ascii.status, 0);
  assert.equal(typeof ascii.stdout, "string");
  assert.match(ascii.stdout, /plain/);
  const shell = runShellLine(`"${process.execPath}" -e "process.stdout.write('plain')"`);
  assert.equal(shell.encoding, "utf-8");
  assert.equal(typeof shell.stdout, "string");
  assert.match(shell.stdout, /plain/);
  // 0xC0 0xC1 are invalid UTF-8 anywhere. Which fallback serves depends on THIS machine's code page, so the
  // assertion is the machine-independent half: whatever ran, it was not UTF-8, and the caller is told so.
  const raw = runCommand(process.execPath, ["-e", "process.stdout.write(Buffer.from([0xC0,0xC1]))"]);
  assert.notEqual(raw.encoding, "utf-8");
  assert.ok(raw.encoding, "a non-UTF-8 decode must name itself");
  assert.ok(consoleDecodeNote(raw.encoding).length > 0, "…and that name produces an actionable note");
});

// The note is only worth writing if the MODEL gets it — it is the party that retries the command. A note
// computed and dropped on the floor is the vacuous class this plugin scans other people's tests for.
test("runAgent: the encoding note reaches the model in the tool result, and never when the output was UTF-8", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  const USAGE = { choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
  const toolSse = (id, name, args) =>
    buildSseResponse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] },
      USAGE
    ]);
  const drive = async (script) => {
    let n = 0;
    const mock = installFetchMock(async () => {
      n += 1;
      if (n === 1) return toolSse("c1", "run_command", { command: `"${process.execPath}" -e "${script}"` });
      return toolSse("f", "finish", { summary: "ran it" });
    });
    try {
      let txt = "";
      await withTempWorkspace(async (cwd) => {
        await runAgent({
          workspaceRoot: cwd,
          initialMessages: [{ role: "system", content: "edit" }, { role: "user", content: "run it" }],
          model: "deepseek-v4-pro",
          write: true,
          maxIterations: 4
        });
        const body = JSON.parse(mock.calls[mock.calls.length - 1].init.body);
        txt = body.messages.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n");
      });
      return txt;
    } finally {
      mock.restore();
    }
  };
  try {
    const raw = await drive("process.stdout.write(Buffer.from([0xC0,0xC1]))");
    assert.match(raw, /ENCODING:/, "the tool result carries the note");
    assert.match(raw, /chcp 65001|LC_ALL=C\.UTF-8/, "…including the remedy for this platform");
    const clean = await drive("process.stdout.write('plain-ascii')");
    assert.doesNotMatch(clean, /ENCODING:/, "UTF-8 output says nothing — the common case pays nothing");
  } finally {
    restoreBase();
    restoreKey();
  }
});

test("the probe measures the console OUR children get — not the one the operator is looking at", () => {
  // Verified on this machine and worth pinning: `cmd /c chcp.com` from an interactive PowerShell reports 65001
  // here, while the same query through the runners the agent actually uses reports 437 — our children are
  // spawned with windowsHide and do not inherit the terminal's console. The probe is spawned the same way, so
  // it agrees with THEM. That is the whole basis of the header's claim, and it is why the remedy in the note
  // is a per-command prefix rather than "set your terminal before starting Reckon", which would not reach us.
  const enc = consoleEncoding();
  if (process.platform === "win32") {
    const reported = /(\d{3,5})/.exec(runShellLine("chcp.com").stdout ?? "")?.[1];
    if (reported) assert.equal(enc?.cp, Number(reported), "the header would be describing a different console than the commands run in");
  } else {
    assert.deepEqual(enc, consoleEncoding(process.env, process.platform), "POSIX reads the locale — same value, no subprocess");
    assert.deepEqual(consoleEncoding({ LANG: "ru_RU.UTF-8" }, "linux"), { source: "locale", cp: null, label: "utf-8", locale: "ru_RU.UTF-8" });
  }
});

test("decodeConsole tolerates what spawnSync hands back when a stream is absent", () => {
  assert.equal(decodeConsole(null), "");
  assert.equal(decodeConsole(undefined), "");
  assert.equal(decodeConsole("already a string"), "already a string");
});

test("a failing command's stderr reaches the caller as text, not as bytes", () => {
  const r = runCommand(process.execPath, ["-e", "process.stderr.write('boom'); process.exit(3)"]);
  assert.equal(r.status, 3);
  assert.equal(typeof r.stderr, "string");
  assert.match(r.stderr, /boom/);
});

// ── the run header ──────────────────────────────────────────────────────────────────────────────────────────
// Asked for by the operator after five runs printed a banner whose engine version could not be determined from
// ~300 lines of log. The header answers "which binary is speaking" before anything else is claimed.
test("the run header names the version, the engine, the runtime and the shell", () => {
  const line = runHeaderLine({ workspaceRoot: "D:/projects/ts-ecm-client-master" });
  assert.match(line, /^Reckon \d+\.\d+\.\d+ · engine /, "version leads — the first question a log has to answer");
  assert.match(line, /node v\d+\./);
  assert.match(line, new RegExp(`${process.platform}-${process.arch}`));
  assert.match(line, /· shell /, "the shell every run_command goes through");
  assert.match(line, /workspace D:\/projects\/ts-ecm-client-master$/);
});

test("the header's version is the engine's real version, not a hardcoded string", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(engineVersion(), pkg.version);
  assert.match(runHeaderLine(), new RegExp(`^Reckon ${pkg.version.replace(/\./g, "\\.")} `));
});

test("the shell reported is the one Node's shell:true actually resolves", () => {
  if (process.platform === "win32") {
    assert.equal(commandShell({ ComSpec: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" }), "powershell.exe");
    assert.equal(commandShell({ ComSpec: "C:\\Windows\\system32\\cmd.exe" }), "cmd.exe");
    assert.equal(commandShell({}), "cmd.exe", "Node's own default when ComSpec is unset");
  } else {
    assert.equal(commandShell({ SHELL: "/usr/bin/zsh" }), "zsh");
    assert.equal(commandShell({}), "/bin/sh");
  }
});

test("the header omits the workspace when there is none, and never throws", () => {
  const line = runHeaderLine();
  assert.doesNotMatch(line, / · workspace(?: |$)/);
  assert.doesNotMatch(runHeaderLine({ root: "/workspace/core" }), / · workspace(?: |$)/, "the engine path may contain workspace without adding a workspace field");
  assert.match(line, /^Reckon /);
  assert.equal(typeof runHeaderLine({ workspaceRoot: null, env: {} }), "string");
});

// ── the attribution line ────────────────────────────────────────────────────────────────────────────────────
// Asked for by the operator: the log should say who develops the agent and under what licence, at BOTH ends.
// Its own line rather than more fields on the header — the header is a diagnosis instrument, and each of its
// fields is there because a failing run raised the question it answers.
test("the attribution line names the developer, the licence, and where the source is", () => {
  const line = runAttributionLine();
  assert.match(line, /^Reckon by \S/);
  assert.match(line, /AGPL-3\.0-or-later/, "the licence, by its SPDX id");
  assert.match(line, /source: https?:\/\//, "the AGPL's offer of source is why the URL rides along");
});

test("every field comes from the manifest — a hardcoded licence is a claim that goes stale", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const line = runAttributionLine();
  assert.ok(line.includes(authorName(pkg.author)), "the developer as the manifest names them");
  assert.ok(line.includes(pkg.license), "the licence the package actually declares");
  assert.ok(line.includes(pkg.homepage), "the homepage the package actually declares");
});

test("the author's e-mail is dropped — these logs get pasted into issues", () => {
  assert.doesNotMatch(runAttributionLine(), /@/, "a contact address at both ends of every run log is noise");
  assert.equal(authorName("Acme Labs <dev@example.com> (https://example.com)"), "Acme Labs");
  assert.equal(authorName({ name: "Acme Labs", email: "dev@example.com" }), "Acme Labs");
  assert.equal(authorName(undefined), "");
});

test("both ends are wired — the pair is what was asked for, and one end alone is half of it", () => {
  // A structural pin, and only that: it proves the companion still emits an attribution at a run's START and at
  // its END, not that the emissions sit on every path. Deleting either end — the regression this exists for —
  // fails here. The line's CONTENT is pinned behaviourally above.
  const src = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  const opening = src.match(/runAttributionLine\(\), phase: "starting"/g) ?? [];
  const closing = src.match(/runAttributionLine\(\), phase: null/g) ?? [];
  assert.ok(opening.length >= 1, "no attribution at the top of a run log");
  assert.ok(closing.length >= 1, "no attribution at the bottom of a run log");
  assert.equal(opening.length, 2, "the task log and the review log each open with one");
  assert.equal(closing.length, 3, "…and each of the three run endings closes with one");
});

test("a manifest missing a field omits that segment rather than guessing one", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-attr-"));
  try {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ license: "MIT" }), "utf8");
    const line = runAttributionLine(dir);
    assert.equal(line, "Reckon · MIT", "no author, no homepage, and no invented 'unknown'");
    fs.writeFileSync(path.join(dir, "package.json"), "{ not json", "utf8");
    assert.equal(runAttributionLine(dir), "Reckon", "an unreadable manifest still produces a line, never a throw");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
