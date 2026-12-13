// SPDX-License-Identifier: AGPL-3.0-or-later
// L7 — the wire shape of an operation, judged per OPERATION (v3.169.0; docs/port-pipeline-proposal.md §4.2).
//
// The second field campaign's reviewer rejected a port whose manifest and code both had the wrong wire shape,
// operation by operation: `UpdateFile` sent PUT where Java sends POST /files/{uuid}; `GetListZip` sent GET
// /files/zip where Java sends POST /files/list; `CheckFileExists` sent GET where Java sends HEAD; the folder
// operations went to /folder/... where Java uses /v2/folder/...; `GetFileInfos` dropped `archive`. L3
// (`port-contract`) judged contract literals per FILE — "/files/list is somewhere in the target tree" was true —
// while every defect was per OPERATION: the literal was in the tree and not in the counterpart's body.
//
// So each operation gets a WIRE SIGNATURE: the HTTP verbs, path literals, header names and wire keys (query /
// body field names) its body uses — plus those of the same-file constants it references and of the same-file
// helpers it calls, folded in to a small depth (`buildUriComponents`, `UploadOptions.query()`). The target's
// counterpart gets the same, and the two are compared literal by literal: a source path, header or key the
// counterpart never uses is open; a source verb the counterpart contradicts is open; extra target keys are a
// note. Declarations are dotted and quoted — `PORT-SKIP: updateFile."archive" — …`, `PORT-MAP:
// getListZip."/files/list" -> "/files/zip"` — beside the un-dotted quoted forms L3 already reads.
//
// Under-collect, everywhere: a body the reader cannot delimit yields no signature; a target counterpart with
// an empty signature is abstained on (its literals may sit behind a call the fold did not reach); a verb the
// target never names is not a contradiction. What this cannot see is stated in the proposal's §4.5.
import { forEachMatch } from "./regex-count.mjs";
import { contractLiterals } from "./migration-map.mjs";

const BRACE_LANGS = new Set(["java", "kotlin", "go", "javascript", "typescript", "csharp", "rust", "php"]);

/** The text between the first `{` at or after `from` and its matching `}`, or null. Strings and comments are not parsed — good enough for bodies. */
function braceBody(text, from) {
  const start = text.indexOf("{", from);
  if (start === -1) return null;
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start + 1, i);
    }
  }
  return null;
}

// A method / function declaration, per language: the name is the last capture. Line-anchored, like the surface.
const JS_DECL_RE = /^[\t ]*(?:export[\t ]+)?(?:default[\t ]+)?(?:async[\t ]+)?(?:function[\t ]*\*?[\t ]*([A-Za-z_$][\w$]*)|(?:const|let|var)[\t ]+([A-Za-z_$][\w$]*)[\t ]*=[\t ]*(?:async[\t ]*)?(?:function\b|\([^)]*\)[\t ]*=>)|(?:(?:public|private|protected|static|async)[\t ]+)*([A-Za-z_$][\w$]*)[\t ]*\([^)]*\)[\t ]*(?::[^{\n]{0,80})?[\t ]*\{)/gm;
const DECL_RES = Object.freeze({
  javascript: JS_DECL_RE,
  typescript: JS_DECL_RE,
  java: /^[\t ]*(?:@[\w.]+(?:\([^)]*\))?[\t ]+)*(?:public|protected|private)?[\t ]*(?:static[\t ]+|final[\t ]+|synchronized[\t ]+|native[\t ]+|abstract[\t ]+|default[\t ]+)*(?:<[^>\n]{0,120}>[\t ]+)?[\w$][\w$<>\[\],.?\t &]*?[\t ]+([a-z]\w*)[\t ]*\([^)]*\)[^{;\n]*\{/gm,
  kotlin: /^[\t ]*(?:(?:public|private|protected|internal|override|open|suspend|inline)[\t ]+)*fun[\t ]+(?:<[^>]{0,60}>[\t ]+)?(?:[\w.]+\.)?([A-Za-z_]\w*)[\t ]*\([^)]*\)[^{=\n]*\{/gm,
  go: /^func[\t ]+(?:\([^)]*\)[\t ]+)?([A-Za-z_]\w*)[\t ]*\([^)]*\)[^{\n]*\{/gm,
  csharp: /^[\t ]*(?:(?:public|private|protected|internal|static|async|virtual|override|sealed)[\t ]+)*[\w<>\[\],.?]+[\t ]+([A-Za-z_]\w*)[\t ]*\([^)]*\)[^{;\n]*\{/gm,
  rust: /^[\t ]*(?:pub(?:\([^)]*\))?[\t ]+)?(?:async[\t ]+)?fn[\t ]+([a-z_]\w*)/gm,
  php: /^[\t ]*(?:(?:public|private|protected|static)[\t ]+)*function[\t ]+([A-Za-z_]\w*)[\t ]*\(/gm
});

/** Top-level comma-separated argument count of a parameter or argument list (strings and nesting respected roughly). */
function arityOf(list) {
  const s = String(list ?? "").trim();
  if (!s) return 0;
  let depth = 0;
  let count = 1;
  let quote = null;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if ("([{<".includes(ch)) depth += 1;
    else if (")]}>".includes(ch)) depth -= 1;
    else if (ch === "," && depth === 0) count += 1;
  }
  return count;
}

/** The balanced argument text after the `(` at `open`, or null. */
function argsAt(text, open) {
  let depth = 0;
  let quote = null;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return null;
}

/**
 * The functions / methods of one text, one entry per DECLARATION: `[{ owner, name, arity, body, at }]`. The
 * owner is the Go receiver type (`func (c *Client) name(`), the nearest enclosing class for Java / Kotlin / C#
 * / TypeScript / PHP, the enclosing `class` or the module (`""`) for Python; the arity is the parameter count,
 * which is how a Java overload is told from its siblings — `HttpEntityUtils.create(jwt)` sets Authorization,
 * `create(jwt, range, md5)` sets Range and ETag too, and the field's every operation inherited all three when
 * the overloads were one body.
 */
export function methodBodies(text, lang) {
  const src = String(text ?? "");
  const out = [];
  if (lang === "python") {
    const classes = [];
    forEachMatch(src, /^([\t ]*)class[\t ]+([A-Za-z_]\w*)/gm, (m) => classes.push({ at: m.index, indent: m[1].length, name: m[2] }));
    forEachMatch(src, /^([\t ]*)(?:async[\t ]+)?def[\t ]+([A-Za-z_]\w*)[\t ]*\(([^)]*)\)[^:\n]*:[\t ]*\n/gm, (m, re) => {
      const indent = m[1].length;
      const rest = src.slice(re.lastIndex);
      const body = [];
      for (const line of rest.split("\n")) {
        if (line.trim() === "") { body.push(line); continue; }
        if (line.match(/^[\t ]*/)[0].length <= indent) break;
        body.push(line);
      }
      const owner = indent > 0 ? (classes.filter((c) => c.at < m.index && c.indent < indent).pop()?.name ?? "") : "";
      const params = m[3].replace(/^\s*(?:self|cls)\s*,?/, "");
      out.push({ owner, name: m[2], arity: arityOf(params), body: body.join("\n"), at: m.index, params, receiver: null });
    });
    return out;
  }
  const re = DECL_RES[lang];
  if (!re || !BRACE_LANGS.has(lang)) return out;
  const classes = [];
  if (lang !== "go") {
    forEachMatch(src, /^[\t ]*(?:(?:public|private|protected|internal|static|final|abstract|sealed|export|default|data|open)[\t ]+)*(?:class|interface|enum|record|object|struct|trait)[\t ]+([A-Za-z_$][\w$]*)/gm, (m) => {
      const body = braceBody(src, m.index);
      classes.push({ name: m[1], at: m.index, end: body === null ? src.length : src.indexOf("{", m.index) + body.length + 2 });
    });
  }
  forEachMatch(src, re, (m) => {
    const name = m.slice(1).find((g) => g);
    if (!name) return;
    const at = m.index + m[0].lastIndexOf("{");
    const body = braceBody(src, at);
    if (body === null) return;
    let owner = "";
    let receiver = null;
    if (lang === "go") {
      const recv = /^func[\t ]+\(\s*(\w*)\s*\*?([A-Za-z_]\w*)\s*\)/.exec(m[0]);
      owner = recv ? recv[2] : "";
      receiver = recv && recv[1] ? [recv[1], recv[2]] : null;
    } else {
      const enclosing = classes.filter((c) => c.at < m.index && m.index < c.end).pop();
      owner = enclosing?.name ?? "";
    }
    // the parameter list: the balanced parens right after the name
    const nameAt = m.index + m[0].indexOf(name);
    const open = src.indexOf("(", nameAt);
    const params = open >= 0 && open < at ? (argsAt(src, open) ?? "") : "";
    out.push({ owner, name, arity: arityOf(params), body, at: m.index, params, receiver });
  });
  return out;
}

// String constants: `static final String X = "…"` (java), `const X = "…"` / `X = "…"` at top level (go, ts),
// `X = "…"` (python module level), `const string X = "…"` (csharp).
const CONST_RE = /^[\t ]*(?:(?:public|private|protected|internal|static|final|const|val|var|let|readonly|export)[\t ]+)*(?:String[\t ]+|string[\t ]+)?([A-Za-z_][\w$]*)[\t ]*(?::[\t ]*(?:String|string))?[\t ]*=[\t ]*(["'`])((?:\\.|(?!\2)[^\\\n])*)\2/gm;

/** `Map(name -> literal)` for the string constants of one text. */
export function stringConstants(text) {
  const out = new Map();
  forEachMatch(String(text ?? ""), CONST_RE, (m) => {
    if (!out.has(m[1])) out.set(m[1], m[3]);
  });
  return out;
}

// --- the four wire classes ---------------------------------------------------------------------------------------
const VERBS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const VERB_RES = [
  /\bHttpMethod\.(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g, // java / spring
  /\bhttp\.Method(Get|Post|Put|Patch|Delete|Head|Options)\b/g, // go
  /\bRequestMethod\.(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g,
  /@(Get|Post|Put|Patch|Delete|Head)Mapping\b/g, // spring server side
  /\b(?:requests|axios|httpx|session|client|http)\.(get|post|put|patch|delete|head|options)\s*\(/g, // python / js clients
  /\bmethod\s*[:=]\s*["'`](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)["'`]/gi, // fetch / axios config
  /["'`](GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)["'`]/g // a bare verb string (go http.NewRequest("POST", …))
];
const HEADER_CONST_RE = /\bHttpHeaders\.([A-Z][A-Z_]+)\b/g; // java: HttpHeaders.AUTHORIZATION → authorization
const KNOWN_HEADERS = new Set([
  "authorization", "content-type", "content-disposition", "content-md5", "content-length", "content-encoding",
  "content-range", "etag", "accept", "accept-encoding", "range", "if-match", "if-none-match", "location",
  "x-request-id", "user-agent", "cache-control", "transfer-encoding", "x-api-key", "cookie", "set-cookie",
  "x-correlation-id", "idempotency-key", "retry-after", "last-modified"
]);
// A wire KEY: an identifier-shaped literal that is an argument of an add/set/put/param-style call — a query
// parameter or a body field name. `params.add("archive", …)`, `q.Set("archive", …)`, `addIfNotEmpty(q, "folder",
// …)`, `builder.queryParam("page", …)`, `Map.of("attributeName", …)`, `url.searchParams.set("x", …)`.
const KEY_CALL_RE = /(?:^|[^\w$])(?:[\w$]+\.)?(add|set|put|append|queryParam|query|param|params|with[A-Z]\w*|of|addIfNotEmpty|add[A-Z]\w*|set[A-Z]\w*|Set|Add|Get|Del|Has)\s*\(/g;
const KEY_SHAPE_RE = /^[A-Za-z_][\w.-]{0,40}$/;
const NOT_A_KEY = new Set(["true", "false", "null", "none", "nil", "utf-8", "utf8", "application", "json", "text", "id", "x", "y", "i", "k", "v"]);

/** The wire signature of one body text: `{ verbs: Set, paths: Set, headers: Set(lowercase), keys: Set }`. */
export function wireSignatureOf(body) {
  const text = String(body ?? "");
  const sig = { verbs: new Set(), paths: new Set(), headers: new Set(), keys: new Set() };
  for (const re of VERB_RES) forEachMatch(text, re, (m) => sig.verbs.add(m[1].toUpperCase()));
  for (const lit of contractLiterals(text)) {
    if (lit.startsWith("/") || /^[a-z][\w+.-]*:\/\//i.test(lit)) sig.paths.add(lit);
    else if (KNOWN_HEADERS.has(lit.toLowerCase())) sig.headers.add(lit.toLowerCase());
  }
  forEachMatch(text, HEADER_CONST_RE, (m) => sig.headers.add(m[1].toLowerCase().replace(/_/g, "-")));
  forEachMatch(text, /(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g, (m) => {
    const lit = m[2];
    if (KNOWN_HEADERS.has(lit.toLowerCase())) sig.headers.add(lit.toLowerCase());
  });
  forEachMatch(text, KEY_CALL_RE, (m, re) => {
    // the balanced argument list — `params.add("archive", String.valueOf(x))` nests a call inside
    const args = argsAt(text, re.lastIndex - 1) ?? "";
    const first = /(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/.exec(args.slice(0, 200));
    if (!first) return;
    const lit = first[2];
    if (!KEY_SHAPE_RE.test(lit) || NOT_A_KEY.has(lit.toLowerCase()) || VERBS.includes(lit.toUpperCase()) || KNOWN_HEADERS.has(lit.toLowerCase()) || lit.startsWith("/")) return;
    sig.keys.add(lit);
  });
  return sig;
}

function mergeInto(into, from) {
  for (const k of ["verbs", "paths", "headers", "keys"]) for (const v of from[k]) into[k].add(v);
}

// The declared type of the variables, fields, parameters and receivers of one text — what `x.method(` resolves
// through. Java / C# / Kotlin: `Type name`, `name: Type`; Go: `name Type` / `name *Type` in a signature, the
// receiver, `name := Type{`; TypeScript: `name: Type`. Generic arguments are dropped (`List<FolderDTO>` → List).
function variableTypes(text, lang) {
  const out = new Map();
  const src = String(text ?? "");
  const set = (v, t) => {
    if (v && t && !out.has(v)) out.set(v, t);
  };
  if (lang === "go") {
    forEachMatch(src, /\(\s*(\w+)\s+\*?([A-Za-z_]\w*)\s*\)/g, (m) => set(m[1], m[2])); // receiver
    forEachMatch(src, /\b([a-z]\w*)\s+\*?(?:\[\]|map\[[^\]]*\])?\*?([A-Z]\w*)\s*(?:[,)]|$)/gm, (m) => set(m[1], m[2])); // params (the last one ends the list)
    forEachMatch(src, /\b([a-z]\w*)\s*:?=\s*&?([A-Z]\w*)\s*\{/g, (m) => set(m[1], m[2])); // literals
    forEachMatch(src, /\bvar\s+([a-z]\w*)\s+\*?([A-Z]\w*)/g, (m) => set(m[1], m[2]));
    return out;
  }
  if (lang === "typescript" || lang === "javascript" || lang === "kotlin" || lang === "python") {
    forEachMatch(src, /\b([a-z_]\w*)\s*:\s*([A-Z]\w*)/g, (m) => set(m[1], m[2]));
    forEachMatch(src, /\b(?:const|let|var|val)\s+([a-z_]\w*)\s*=\s*new\s+([A-Z]\w*)/g, (m) => set(m[1], m[2]));
    forEachMatch(src, /\b([a-z_]\w*)\s*=\s*([A-Z]\w*)\s*\(/g, (m) => set(m[1], m[2])); // python: x = Type(
    return out;
  }
  // java / csharp / php-ish: `Type name` in fields, params and locals
  forEachMatch(src, /\b([A-Z][\w$]*)(?:<[^>\n]*>)?(?:\[\])?\s+([a-z]\w*)\s*(?:[=;,)]|$)/gm, (m) => set(m[2], m[1]));
  forEachMatch(src, /\b([A-Z][\w$]*)\s+([a-z]\w*)\s*=\s*new\s+/g, (m) => set(m[2], m[1]));
  return out;
}

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const emptySig = () => ({ verbs: new Set(), paths: new Set(), headers: new Set(), keys: new Set() });
function intersectInto(into, sigs) {
  if (sigs.length === 0) return;
  for (const k of ["verbs", "paths", "headers", "keys"]) {
    for (const v of sigs[0][k]) {
      if (sigs.every((s) => s[k].has(v))) into[k].add(v);
    }
  }
}

/**
 * The wire signatures across texts, by operation name: `Map(name -> { verbs, paths, headers, keys, files, owners,
 * byOwner })`. Every declaration is indexed by OWNER, name and ARITY; an operation's signature is the union over
 * its overloads of: the body's own literals, the string constants the body references, and the signatures of
 * the declarations it calls, folded in to `depth` — where a call is RESOLVED: `x.m(` through the declared type
 * of `x` (the receiver and parameters of the calling declaration first, then the file's fields — the field's
 * Go reuses `o` for `UploadOptions` and `DownloadOptions` in one file), `Type.m(` to that type, a bare `m(` to
 * the caller's own type, a bare `m(` nobody else declares to its one declarer — and never a qualified call
 * whose receiver is unknown (`ResponseEntity.status(…)` resolved by bare name to a multipart client's `status`
 * and put its path into every operation of the field's source). Among a type's overloads the call's argument
 * count picks the one; when several overloads share the count (Java, told apart by types this reader has not
 * got) the fold takes what ALL of them do — under-collect: `HttpEntityUtils.create(body, jwt, md5)` sets ETag
 * in every 3-argument form and Range in one, so ETag is folded and Range is not. A name declared by several
 * owners (a facade and the client it delegates to) is one operation with the union — the delegate's literals
 * count for the facade's — and `byOwner` keeps each owner's own, for a judge that must pick one.
 */
export function treeWireSignatures(texts, lang, { depth = 3 } = {}) {
  const decls = new Map(); // "Owner.name/arity" -> { owner, name, arity, body, file, types }
  const byOwnerName = new Map(); // "Owner.name" -> [keys]
  const byName = new Map(); // name -> Set(owners)
  const constantsByFile = new Map();
  const typesByFile = new Map();
  for (const { file, text } of texts ?? []) {
    const fileTypes = variableTypes(text, lang);
    for (const m of methodBodies(text, lang)) {
      // one declaration per overload — same-arity overloads stay APART, so a call that fits several of them
      // takes their intersection rather than their union
      const on = `${m.owner}.${m.name}`;
      const siblings = byOwnerName.get(on) ?? [];
      const key = `${on}/${m.arity}#${siblings.length}`;
      // the declaration's own variable types: receiver, parameters, locals — over the file's
      const local = new Map(variableTypes(`${m.params ?? ""}\n${m.body}`, lang));
      if (m.receiver) local.set(m.receiver[0], m.receiver[1]);
      decls.set(key, { owner: m.owner, name: m.name, arity: m.arity, body: m.body, file: file ?? null, types: local });
      siblings.push(key);
      byOwnerName.set(on, siblings);
      const owners = byName.get(m.name) ?? new Set();
      owners.add(m.owner);
      byName.set(m.name, owners);
    }
    constantsByFile.set(file ?? null, stringConstants(text));
    typesByFile.set(file ?? null, fileTypes);
  }
  const own = new Map();
  for (const [key, d] of decls) {
    const sig = wireSignatureOf(d.body);
    const constants = constantsByFile.get(d.file) ?? new Map();
    for (const [cname, lit] of constants) {
      if (new RegExp(`(?<![\\w$.])${escapeRe(cname)}\\b`).test(d.body)) mergeInto(sig, wireSignatureOf(`"${lit}"`));
    }
    own.set(key, sig);
  }
  // the declarations a call resolves to: `[keys]` — the arity-matching overloads of the resolved owner, else all
  const resolve = (from, receiver, name, arity) => {
    const owners = byName.get(name);
    if (!owners) return [];
    let owner = null;
    if (receiver) {
      const t = from.types.get(receiver) ?? (typesByFile.get(from.file) ?? new Map()).get(receiver);
      if (t && owners.has(t)) owner = t; // x.m( through x's declared type
      else if (owners.has(receiver)) owner = receiver; // Type.m(
      else return []; // a receiver the tree does not explain — never guessed
    } else if (owners.has(from.owner)) owner = from.owner; // a bare call: the caller's own type first
    else if (owners.size === 1) owner = [...owners][0]; // …else the one type that declares it
    else return [];
    const keys = byOwnerName.get(`${owner}.${name}`) ?? [];
    const exact = keys.filter((k) => decls.get(k).arity === arity);
    return exact.length ? exact : keys;
  };
  // A declaration's folded signature: its own, plus each resolved call's — one target merged, several targets
  // (same-arity overloads) intersected. Memoised; a cycle contributes nothing on the way back round.
  const folded = new Map();
  const foldedOf = (key, level, stack) => {
    if (folded.has(key)) return folded.get(key);
    if (stack.has(key) || !own.has(key)) return emptySig();
    const sig = emptySig();
    mergeInto(sig, own.get(key));
    if (level < depth) {
      stack.add(key);
      const here = decls.get(key);
      forEachMatch(here.body, /(?:([A-Za-z_][\w$]*)\s*\.\s*)?([A-Za-z_][\w$]*)\s*\(/g, (c, re) => {
        const args = argsAt(here.body, re.lastIndex - 1);
        const targets = resolve(here, c[1] ?? null, c[2], arityOf(args)).filter((t) => t !== key);
        if (targets.length === 1) mergeInto(sig, foldedOf(targets[0], level + 1, stack));
        else if (targets.length > 1) intersectInto(sig, targets.map((t) => foldedOf(t, level + 1, stack)));
      });
      stack.delete(key);
    }
    if (level === 0) folded.set(key, sig);
    return sig;
  };
  for (const key of decls.keys()) foldedOf(key, 0, new Set());
  // by operation NAME: the union over owners and overloads (a facade and its delegate; a deprecated overload),
  // with each owner's own kept beside it
  const out = new Map();
  for (const [key, d] of decls) {
    const cur = out.get(d.name) ?? { ...emptySig(), files: [], owners: [], byOwner: new Map() };
    const f = folded.get(key);
    mergeInto(cur, f);
    if (d.file && !cur.files.includes(d.file)) cur.files.push(d.file);
    if (!cur.owners.includes(d.owner)) cur.owners.push(d.owner);
    const perOwner = cur.byOwner.get(d.owner) ?? emptySig();
    mergeInto(perOwner, f);
    cur.byOwner.set(d.owner, perOwner);
    out.set(d.name, cur);
  }
  return out;
}

/** One text's signatures — `treeWireSignatures` over a single file. */
export function fileWireSignatures(text, lang, options = {}) {
  return treeWireSignatures([{ file: null, text }], lang, options);
}

// --- the comparison ----------------------------------------------------------------------------------------------
const PLACEHOLDER_RE = /%[sdbxf]|\{[^}]*\}|\$\{[^}]*\}|:[a-zA-Z_]\w*|<[^>]+>/g;
/** Static segments of a path literal, lowercase, length ≥ 2 — `/files/%s/zip` → ["/files/", "/zip"]. */
export function pathSegments(lit) {
  return String(lit).toLowerCase().split(PLACEHOLDER_RE).map((s) => s.trim()).filter((s) => s.length >= 2);
}
/**
 * Is a source path in the counterpart's paths? Exact; or every static segment in ONE target literal, in order
 * (`/files/%s/zip` in `/files/{uuid}/zip`); or — Go builds a path by concatenation, `"/files/" + id + "/zip"`,
 * so the counterpart holds two literals — every static segment in SOME literal of the counterpart.
 */
export function pathPresent(lit, targetPaths) {
  const key = String(lit).toLowerCase();
  const targets = [...targetPaths].map((p) => String(p).toLowerCase());
  if (targets.includes(key)) return true;
  const segs = pathSegments(lit);
  if (segs.length === 0) return false;
  const inOne = targets.some((t) => {
    let at = 0;
    for (const seg of segs) {
      const i = t.indexOf(seg, at);
      if (i < 0) return false;
      at = i + seg.length;
    }
    return true;
  });
  if (inOne) return true;
  return segs.every((seg) => targets.some((t) => t.includes(seg) || seg.includes(t)));
}
function isNoise(sig) {
  return sig.verbs.size === 0 && sig.paths.size === 0 && sig.headers.size === 0 && sig.keys.size === 0;
}

/**
 * Per ported operation, the source's wire shape against the counterpart's: `{ entries: [{ op, target, kind:
 * verb|path|header|key, literal, status: met|declared|open, via?, reason?, note? }], ops: [{ op, target, open,
 * extraKeys }], total, met, declared, open, judgedOps, abstainedOps }`. Only operations the reconciliation
 * matched (`ported`) are judged; a counterpart whose signature is empty is abstained on and listed.
 */
export function wireParity(reconciled, sourceSigs, targetSigs, declarations = { skips: new Map(), maps: new Map() }) {
  const entries = [];
  const ops = [];
  let abstainedOps = 0;
  const skips = declarations?.skips ?? new Map();
  const maps = declarations?.maps ?? new Map();
  const declared = (op, literal) => {
    const dottedQuoted = `${op}."${literal}"`.toLowerCase();
    const dotted = `${op}.${literal}`.toLowerCase(); // `<op>.verb`
    const plain = String(literal).toLowerCase();
    for (const key of [dottedQuoted, dotted, plain]) {
      if (skips.has(key)) return { via: "PORT-SKIP", reason: skips.get(key) };
    }
    return null;
  };
  const mappedTo = (op, literal) => maps.get(`${op}."${literal}"`.toLowerCase()) ?? maps.get(String(literal).toLowerCase()) ?? null;
  // How much of a source signature the counterpart carries — to pick, among several owners of one operation
  // name, the one the counterpart ports.
  const overlap = (s, t) => {
    let n = 0;
    for (const v of s.verbs) if (t.verbs.has(v)) n += 1;
    for (const p of s.paths) if (pathPresent(p, t.paths)) n += 1;
    for (const h of s.headers) if (t.headers.has(h)) n += 1;
    const tk = new Set([...t.keys].map((k) => k.toLowerCase()));
    for (const k of s.keys) if (tk.has(k.toLowerCase())) n += 1;
    return n;
  };
  for (const e of reconciled?.entries ?? []) {
    if (e.kind === "type" || e.status !== "ported" || !e.target) continue;
    const whole = sourceSigs.get(e.name);
    if (!whole || isNoise(whole)) continue; // the source operation has no wire shape the reader can see
    const tgt = targetSigs.get(e.target);
    if (!tgt || isNoise(tgt)) {
      abstainedOps += 1;
      ops.push({ op: e.name, target: e.target, open: 0, abstained: true });
      continue;
    }
    // A name two source types declare (`transferOwnership` on the permission client and on the folder
    // permission client) is two operations the surface reads as one; the counterpart ports ONE of them. Judge
    // against the owner it matches best, and name the others as not judged here.
    let src = whole;
    let otherOwners = [];
    if (whole.byOwner && whole.byOwner.size > 1) {
      // best overlap first; on a tie the SMALLEST signature — a facade that delegates to both clients carries
      // the union of both and would otherwise win the tie and demand the other client's path
      const size = (s) => s.verbs.size + s.paths.size + s.headers.size + s.keys.size;
      const ranked = [...whole.byOwner].filter(([, s]) => !isNoise(s)).sort((a, b) => overlap(b[1], tgt) - overlap(a[1], tgt) || size(a[1]) - size(b[1]));
      if (ranked.length > 0) {
        src = ranked[0][1];
        otherOwners = ranked.slice(1).map(([o]) => o);
      }
    }
    let openHere = 0;
    const push = (kind, literal, status, extra = {}) => {
      entries.push({ op: e.name, target: e.target, kind, literal, status, ...extra });
      if (status === "open") openHere += 1;
    };
    // verb: a single source verb the target names something else for
    if (src.verbs.size === 1 && tgt.verbs.size > 0) {
      const verb = [...src.verbs][0];
      if (tgt.verbs.has(verb)) push("verb", verb, "met");
      else {
        const d = declared(e.name, "verb") ?? declared(e.name, verb);
        if (d) push("verb", verb, "declared", d);
        else push("verb", verb, "open", { note: `${verb} in the source, ${[...tgt.verbs].join("/")} in the target` });
      }
    }
    for (const p of src.paths) {
      const m = mappedTo(e.name, p);
      if (m) {
        if (pathPresent(m, tgt.paths)) push("path", p, "declared", { via: "PORT-MAP", target: m });
        else push("path", p, "open", { note: `PORT-MAP names \`${m}\`, which the counterpart does not use` });
      } else if (pathPresent(p, tgt.paths)) push("path", p, "met");
      else {
        const d = declared(e.name, p);
        if (d) push("path", p, "declared", d);
        else push("path", p, "open", { note: tgt.paths.size ? `the counterpart uses ${[...tgt.paths].slice(0, 3).join(", ")}` : "the counterpart uses no path literal" });
      }
    }
    for (const h of src.headers) {
      const m = mappedTo(e.name, h);
      if (m) {
        if (tgt.headers.has(String(m).toLowerCase())) push("header", h, "declared", { via: "PORT-MAP", target: m });
        else push("header", h, "open", { note: `PORT-MAP names \`${m}\`, which the counterpart does not set` });
      } else if (tgt.headers.has(h)) push("header", h, "met");
      else {
        const d = declared(e.name, h);
        if (d) push("header", h, "declared", d);
        else push("header", h, "open", { note: "the counterpart never names this header" });
      }
    }
    const tgtKeys = new Set([...tgt.keys].map((k) => k.toLowerCase()));
    for (const k of src.keys) {
      const m = mappedTo(e.name, k);
      if (m) {
        if (tgtKeys.has(String(m).toLowerCase())) push("key", k, "declared", { via: "PORT-MAP", target: m });
        else push("key", k, "open", { note: `PORT-MAP names \`${m}\`, which the counterpart does not send` });
      } else if (tgtKeys.has(k.toLowerCase())) push("key", k, "met");
      else {
        const d = declared(e.name, k);
        if (d) push("key", k, "declared", d);
        else push("key", k, "open", { note: "the counterpart never sends this key" });
      }
    }
    const srcKeys = new Set([...src.keys].map((k) => k.toLowerCase()));
    const extraKeys = [...tgt.keys].filter((k) => !srcKeys.has(k.toLowerCase()));
    ops.push({ op: e.name, target: e.target, open: openHere, extraKeys, ...(otherOwners.length ? { otherOwners } : {}) });
  }
  const count = (s) => entries.filter((x) => x.status === s).length;
  return { entries, ops, total: entries.length, met: count("met"), declared: count("declared"), open: count("open"), judgedOps: ops.filter((o) => !o.abstained).length, abstainedOps };
}
