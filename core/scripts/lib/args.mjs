// SPDX-License-Identifier: AGPL-3.0-or-later
export function parseArgs(argv, config = {}) {
  // A `listOption` takes a value like a valueOption but ACCUMULATES — repeating the flag pushes each value
  // onto an array (e.g. `--until-all a --until-all b` -> ["a","b"]). FEEDBACK: chain gate (`--until-all`).
  const listOptions = new Set(config.listOptions ?? []);
  const valueOptions = new Set([...(config.valueOptions ?? []), ...listOptions]);
  const booleanOptions = new Set(config.booleanOptions ?? []);
  const aliasMap = config.aliasMap ?? {};
  const options = {};
  const positionals = [];
  let passthrough = false;
  const assign = (key, value) => {
    if (listOptions.has(key)) {
      (options[key] ??= []).push(value);
    } else {
      options[key] = value;
    }
  };

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];

    if (passthrough) {
      positionals.push(token);
      continue;
    }

    if (token === "--") {
      passthrough = true;
      continue;
    }

    if (!token.startsWith("-") || token === "-") {
      positionals.push(token);
      continue;
    }

    if (token.startsWith("--")) {
      const [rawKey, inlineValue] = token.slice(2).split("=", 2);
      const key = aliasMap[rawKey] ?? rawKey;

      if (booleanOptions.has(key)) {
        options[key] = inlineValue === undefined ? true : inlineValue !== "false";
        continue;
      }

      if (valueOptions.has(key)) {
        const nextValue = inlineValue ?? argv[index + 1];
        if (nextValue === undefined) {
          throw new Error(`Missing value for --${rawKey}`);
        }
        assign(key, nextValue);
        if (inlineValue === undefined) {
          index += 1;
        }
        continue;
      }

      positionals.push(token);
      continue;
    }

    const shortKey = token.slice(1);
    const key = aliasMap[shortKey] ?? shortKey;

    if (booleanOptions.has(key)) {
      options[key] = true;
      continue;
    }

    if (valueOptions.has(key)) {
      const nextValue = argv[index + 1];
      if (nextValue === undefined) {
        throw new Error(`Missing value for -${shortKey}`);
      }
      assign(key, nextValue);
      index += 1;
      continue;
    }

    positionals.push(token);
  }

  return { options, positionals };
}

/**
 * Normalize a raw argv into tokens for parseArgs.
 *
 * The companion is invoked in two shapes:
 *   - one pre-joined string (the slash command's "$ARGUMENTS")   -> split it
 *   - already-separated shell args                               -> keep as-is
 *
 * A subtle failure mode (reported in the field) is a *multi-arg* invocation that
 * still bundles a flag inside a quoted, multi-word element, e.g.
 *   ["--json", "fix it --max-iterations 5"]
 * Previously only the single-element case was split, so the embedded flag was
 * silently dropped. Here we additionally split any element that clearly contains
 * a long `--flag` alongside other text, while leaving paths-with-spaces and plain
 * prompts (no `--flag`) untouched so `--cwd "C:\My Folder"` keeps working.
 *
 * FEEDBACK CW3: that split heuristic must NOT touch the VALUE of a value-option. A command like
 *   --until "node --test x"
 * is a single value whose text legitimately contains `--test`; splitting it truncated `--until` to
 * `node` and produced a false-green exit gate. So when `config.valueOptions` is supplied, the token
 * immediately following a value-option flag (and an inline `--opt=<value>` form) is passed through
 * verbatim — it is a value, never a bundle of flags.
 */
export function normalizeArgs(argv, config = {}) {
  if (argv.length === 1) {
    const raw = argv[0];
    if (!raw || !String(raw).trim()) {
      return [];
    }
    return splitRawArgumentString(raw);
  }

  const valueOptions = new Set([...(config.valueOptions ?? []), ...(config.listOptions ?? [])]);
  const aliasMap = config.aliasMap ?? {};
  const resolveKey = (rawKey) => aliasMap[rawKey] ?? rawKey;
  // Is `token` a flag that takes a value (so the NEXT token is its value, not a flag bundle)?
  const isValueOptionFlag = (token) => {
    if (typeof token !== "string" || !token.startsWith("-") || token === "-" || token.includes("=")) {
      return false;
    }
    const rawKey = token.replace(/^-+/, "");
    return valueOptions.has(resolveKey(rawKey));
  };
  // Is `token` an inline `--opt=<value>` (or `-o=<value>`) assignment for a value-option?
  const isInlineValueOption = (token) => {
    if (typeof token !== "string" || !token.startsWith("-") || !token.includes("=")) {
      return false;
    }
    const rawKey = token.replace(/^-+/, "").split("=", 1)[0];
    return valueOptions.has(resolveKey(rawKey));
  };

  const out = [];
  let prevWasValueOption = false;
  for (const token of argv) {
    if (typeof token !== "string" || token === "") {
      continue;
    }
    // The value of a value-option (separate token after the flag, or an inline `--opt=value`) is passed
    // through untouched — never split — so embedded `--flags` in the value survive (FEEDBACK CW3).
    if (prevWasValueOption || isInlineValueOption(token)) {
      out.push(token);
      prevWasValueOption = false;
      continue;
    }
    if (/\s/.test(token) && /(^|\s)--[A-Za-z]/.test(token)) {
      out.push(...splitRawArgumentString(token));
    } else {
      out.push(token);
    }
    prevWasValueOption = isValueOptionFlag(token);
  }
  return out;
}

export function splitRawArgumentString(raw) {
  const tokens = [];
  let current = "";
  let quote = null;
  let escaping = false;

  for (const character of raw) {
    if (escaping) {
      current += character;
      escaping = false;
      continue;
    }

    if (character === "\\") {
      escaping = true;
      continue;
    }

    if (quote) {
      if (character === quote) {
        quote = null;
      } else {
        current += character;
      }
      continue;
    }

    if (character === "'" || character === "\"") {
      quote = character;
      continue;
    }

    if (/\s/.test(character)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }

    current += character;
  }

  if (escaping) {
    current += "\\";
  }

  if (current) {
    tokens.push(current);
  }

  return tokens;
}
