// SPDX-License-Identifier: AGPL-3.0-or-later
// Line and hidden TTY prompts for the installer. Hidden input is never echoed; without a TTY it is refused.
import process from "node:process";
import readline from "node:readline";

/** Ask a question and read one line. An empty answer returns `options.default` when given. */
export async function ask(question, options = {}) {
  const def = options.default;
  const text = question.endsWith(" ") ? question : `${question} `;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await new Promise((resolve) => {
      rl.question(text, resolve);
    });
    const trimmed = String(answer ?? "").trim();
    if (!trimmed && def !== undefined) return String(def);
    return trimmed;
  } finally {
    rl.close();
  }
}

/**
 * Ask for a secret with echo off. Backspace edits, Enter submits, Ctrl+C exits 130.
 * When stdin is not a TTY, returns null and writes nothing to stdout.
 */
export async function askHidden(question) {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") return null;
  const text = question.endsWith(" ") ? question : `${question} `;
  process.stdout.write(text);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  const chars = [];
  try {
    return await new Promise((resolve) => {
      const onData = (buf) => {
        const chunk = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
        for (const byte of chunk) {
          if (byte === 3) {
            cleanup();
            process.stdout.write("\n");
            process.exit(130);
          }
          if (byte === 13 || byte === 10) {
            cleanup();
            process.stdout.write("\n");
            resolve(chars.join(""));
            return;
          }
          if (byte === 8 || byte === 127) {
            if (chars.length) chars.pop();
            continue;
          }
          if (byte < 32) continue;
          chars.push(String.fromCharCode(byte));
        }
      };
      const cleanup = () => {
        process.stdin.off("data", onData);
        try { process.stdin.setRawMode(false); } catch { /* already left raw mode */ }
      };
      process.stdin.on("data", onData);
    });
  } catch (error) {
    try { process.stdin.setRawMode(false); } catch { /* already left raw mode */ }
    throw error;
  }
}
