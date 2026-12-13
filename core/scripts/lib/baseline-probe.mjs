// SPDX-License-Identifier: AGPL-3.0-or-later
// Audit A07: causal inspection never reverts the human's live working files, even temporarily.
// A bounded source copy isolates engine file effects, not arbitrary project code from the operating system.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const OMIT = new Set(['.git', '.reckon', '.codegraph', 'build', 'dist', 'target', '.gradle', '__pycache__']);
const DEPENDENCIES = new Set(['node_modules', '.venv', 'venv']);
const PRIVATE = /^(?:\.env(?:\..*)?|\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.docker)$|credential|secret|\.(?:pem|key|p12|pfx|keystore)$/i;
const relative = name => typeof name === 'string' && name.length <= 1024 && name && !/^[\\/]|^[A-Za-z]:|[\x00-\x1f]/.test(name) && !name.split(/[\\/]/).some(part => !part || part === '.' || part === '..' || OMIT.has(part) || DEPENDENCIES.has(part) || PRIVATE.test(part));

export async function probeIsolatedBaseline({ workspaceRoot, checkpoints, changedFiles = [], run }) {
  const baselines = checkpoints?.baselines;
  if (!(baselines instanceof Map) || !baselines.size || changedFiles.some(file => !baselines.has(file))) return { passed: null, probe: 'not-run', reason: 'complete pre-edit checkpoints are unavailable' };
  const root = fs.realpathSync.native(workspaceRoot), temp = fs.realpathSync.native(os.tmpdir());
  let owned, identity;
  try {
    const files = new Map(); let bytes = 0;
    const walk = (dir, prefix = '') => {
      for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        if (OMIT.has(item.name)) continue;
        if (DEPENDENCIES.has(item.name) || PRIVATE.test(item.name)) throw new Error('external dependency or private environment cannot be reproduced safely');
        const name = prefix ? `${prefix}/${item.name}` : item.name, file = path.join(dir, item.name);
        if (!relative(name) || item.isSymbolicLink()) throw new Error('source path or alias cannot be frozen');
        if (item.isDirectory()) { walk(file, name); continue; }
        const before = fs.lstatSync(file);
        if (!before.isFile() || before.size > 1024 * 1024 || files.size >= 1000) throw new Error('baseline snapshot limit');
        const content = fs.readFileSync(file), after = fs.lstatSync(file);
        if (before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error('source changed during baseline capture');
        bytes += content.length; if (bytes > 16 * 1024 * 1024) throw new Error('baseline byte limit');
        files.set(name, { content, mode: before.mode & 0o777 });
      }
    };
    walk(root);
    for (const [name, content] of baselines) {
      if (!relative(name) || content !== null && (typeof content !== 'string' || Buffer.byteLength(content) > 1024 * 1024)) throw new Error('checkpoint cannot be reproduced');
      if (content === null) files.delete(name);
      else files.set(name, { content: Buffer.from(content), mode: files.get(name)?.mode ?? 0o600 });
    }
    if ([...files.values()].reduce((sum, file) => sum + file.content.length, 0) > 16 * 1024 * 1024 || files.size > 1000) throw new Error('baseline byte/file limit');
    owned = fs.mkdtempSync(path.join(temp, 'reckon-baseline-')); identity = fs.lstatSync(owned).ino;
    for (const [name, file] of files) {
      const target = path.resolve(owned, name);
      if (!target.startsWith(owned + path.sep)) throw new Error('baseline target escaped');
      fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, file.content, { flag: 'wx', mode: file.mode });
    }
    return { ...await run(owned), probe: 'isolated-source-copy' };
  } catch (error) { return { passed: null, probe: 'not-run', reason: String(error?.message ?? error).slice(0, 200) }; }
  finally {
    if (owned) {
      if (path.dirname(owned) !== temp || !path.basename(owned).startsWith('reckon-baseline-') || fs.realpathSync.native(owned) !== owned || fs.lstatSync(owned).ino !== identity) throw new Error('Baseline cleanup ownership changed');
      fs.rmSync(owned, { recursive: true, force: true });
    }
  }
}
