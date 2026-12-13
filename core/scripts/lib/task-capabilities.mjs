// SPDX-License-Identifier: AGPL-3.0-or-later
// Audit A01-A03: a safe prefix or a trusted server is not task authority.
// This conservative command grammar is policy, not an OS sandbox for arbitrary project code.
const own = (o, k) => Object.hasOwn(o, k);
const plain = o => o !== null && typeof o === 'object' && !Array.isArray(o) && [Object.prototype, null].includes(Object.getPrototypeOf(o));

export function readOnlyCommandTokens(command, platform = process.platform) {
  if (typeof command !== 'string' || !command.trim() || command.length > 8192 || /[\x00-\x1f\x7f$`%!^\u2028\u2029]/u.test(command)) return null;
  // cmd does not interpret single quotes as quoting; escaped quotes differ across shell generations.
  if (platform === 'win32' && command.includes("'") || /\\["']/.test(command)) return null;
  const tokens = []; let token = '', quote = null, present = false;
  for (const ch of command.trim()) {
    if (quote) { if (ch === quote) quote = null; else token += ch; present = true; continue; }
    if (ch === '"' || ch === "'") { quote = ch; present = true; continue; }
    if (/[|&;<>(){}]/.test(ch) || platform !== 'win32' && ch === '\\') return null;
    if (/\s/u.test(ch)) { if (present) tokens.push(token); token = ''; present = false; }
    else { token += ch; present = true; }
  }
  if (quote) return null;
  if (present) tokens.push(token);
  return tokens;
}

export function isReadOnlyCommand(command, platform = process.platform) {
  const tokens = readOnlyCommandTokens(command, platform);
  if (!tokens?.length) return false;
  const [raw, ...args] = tokens, name = raw.toLowerCase().replace(/\.exe$/, '');
  if (!/^[a-z]+$/.test(name)) return false; // no path, wrapper, assignment or substituted executable
  if (command.trim().match(/^([A-Za-z]+(?:\.exe)?)(?:\s|$)/i)?.[1] !== raw) return false;
  if (['node', 'python', 'python3', 'npm'].includes(name)) return args.length === 1 && args[0] === '--version';
  if (name === 'pwd') return args.length === 0;
  if (name === 'which') return args.length > 0 && args.every(a => /^[A-Za-z0-9_.-]+$/.test(a));
  if (name === 'git') {
    const [verb, ...rest] = args;
    if (verb === '--version') return rest.length === 0;
    if (!['status', 'log', 'diff', 'show', 'ls-files', 'rev-parse', 'branch', 'describe', 'blame'].includes(verb)) return false;
    if (rest.some(a => /^(?:--(?:output|ext-diff|textconv|exec-path|config-env)(?:=|$)|-c$)/i.test(a))) return false;
    if (verb !== 'branch') return true;
    const listing = rest.includes('--list');
    return rest.every(a => ['--list', '--show-current', '--all', '--remotes', '-a', '-r', '-v', '-vv', '--verbose', '--no-color', '--color=never'].includes(a) || listing && !a.startsWith('-'));
  }
  if (name === 'rg') return !args.some(a => /^(?:--(?:pre|pre-glob|hostname-bin)(?:=|$))/.test(a));
  if (name === 'find') return !args.some(a => /^-(?:exec|execdir|ok|okdir|delete|fprint|fprintf|fls)(?:\d|=|$)/i.test(a));
  return ['grep', 'ls', 'cat', 'head', 'tail', 'wc'].includes(name);
}

export function readOnlyCommandLine(command, platform = process.platform) {
  if (!isReadOnlyCommand(command, platform)) return null;
  // Disable repo-configured executables while invoking reviewed Git queries; the evidence keeps the original.
  return command.trim().replace(/^git(?:\.exe)?\s+(status|log|diff|show|ls-files|rev-parse|branch|describe|blame)\b/i,
    (_all, verb) => `git --no-pager -c core.fsmonitor=false -c core.hooksPath=/dev/null ${verb}${['log', 'diff', 'show'].includes(verb.toLowerCase()) ? ' --no-ext-diff --no-textconv' : ''}`);
}

export const MCP_EFFECTS = Object.freeze(['read', 'local-write', 'local-delete', 'external-write', 'external-delete', 'send']);
export function resolveMcpToolPolicy(env = process.env) {
  const raw = env?.RECKON_MCP_TOOL_POLICY;
  if (raw == null || raw === '') return Object.freeze(Object.create(null));
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > 65536) throw new Error('Invalid MCP tool policy: expected bounded JSON');
  let value; try { value = JSON.parse(raw); } catch { throw new Error('Invalid MCP tool policy: expected JSON object'); }
  if (!plain(value) || Object.keys(value).length > 256) throw new Error('Invalid MCP tool policy: expected at most 256 exact tool declarations');
  const out = Object.create(null);
  for (const [name, declaration] of Object.entries(value)) {
    if (!/^mcp__[A-Za-z0-9_-]+__[A-Za-z0-9_-]+$/.test(name) || !plain(declaration) ||
        Object.keys(declaration).some(k => !['effect', 'cacheMs', 'pathFields'].includes(k)) || !MCP_EFFECTS.includes(declaration.effect) ||
        own(declaration, 'pathFields') && (!Array.isArray(declaration.pathFields) || declaration.pathFields.length < 1 || declaration.pathFields.length > 8 || declaration.pathFields.some(field => typeof field !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*){0,3}$/.test(field) || field.split('.').some(key => ['__proto__', 'constructor', 'prototype'].includes(key)))) ||
        own(declaration, 'cacheMs') && (!Number.isSafeInteger(declaration.cacheMs) || declaration.cacheMs < 0 || declaration.cacheMs > 30000 || declaration.effect !== 'read')) {
      throw new Error('Invalid MCP tool policy: exact effect and optional read cacheMs (0..30000) required');
    }
    out[name] = Object.freeze({ effect: declaration.effect, cacheMs: declaration.cacheMs ?? 0, pathFields: Object.freeze([...(declaration.pathFields ?? [])]) });
  }
  return Object.freeze(out);
}

export function mcpCapability(name, ctx) {
  let policy;
  try { policy = resolveMcpToolPolicy(ctx.env ?? process.env)[name]; }
  catch (error) { return { allowed: false, reason: error.message }; }
  if (!policy) return { allowed: false, reason: 'unknown effect; declare this exact tool in RECKON_MCP_TOOL_POLICY' };
  if (policy.effect !== 'read' && !ctx.write) return { allowed: false, reason: 'task is read-only' };
  if (['local-write', 'local-delete'].includes(policy.effect) && !policy.pathFields.length) return { allowed: false, reason: 'local mutation needs explicit pathFields for workspace/protected-path checks' };
  if (['external-write', 'external-delete', 'send'].includes(policy.effect) && !ctx.allowOutbound) return { allowed: false, reason: 'task has no outbound authority' };
  return { allowed: true, ...policy };
}

export function mcpCacheRead(ctx, key, capability, now = Date.now()) {
  if (capability.effect !== 'read' || !capability.cacheMs) return null;
  const hit = ctx.mcpCache?.get(key);
  if (!hit || hit.expiresAt <= now || hit.epoch !== (ctx.mcpCacheEpoch ?? 0)) { ctx.mcpCache?.delete(key); return null; }
  return { ...hit.value, cache: { hit: true, expiresAt: hit.expiresAt } };
}
export function mcpCacheInvalidate(ctx, effect) {
  if (effect === 'read') return;
  ctx.mcpCacheEpoch = (ctx.mcpCacheEpoch ?? 0) + 1;
  ctx.mcpCache?.clear();
}
export function mcpCacheWrite(ctx, key, capability, value, epoch, now = Date.now()) {
  if (capability.effect !== 'read' || !capability.cacheMs || epoch !== (ctx.mcpCacheEpoch ?? 0)) return;
  if (ctx.mcpCache?.size >= 256) ctx.mcpCache.delete(ctx.mcpCache.keys().next().value);
  ctx.mcpCache?.set(key, { value, epoch, expiresAt: now + capability.cacheMs });
}
