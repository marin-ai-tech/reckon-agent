// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const MAX_FILE_BYTES = 512 * 1024;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 24;
const privateName = /^(?:\.git|\.reckon|\.ssh|\.aws|node_modules|\.env(?:\..*)?)$|(?:^|[._-])(?:secret|credentials?|password|token)(?:[._-]|$)|\.(?:pem|key|pfx)$/i;

export const memoryDigest = value => createHash('sha256').update(value).digest('hex');

export function memorySourcePath(value) {
  if (typeof value !== 'string' || value.length > 512 || /[:\x00-\x1f]/.test(value)) return null;
  const relative = value.replaceAll('\\', '/').replace(/^\.\//, '');
  return relative.split('/').some(part => !part || part === '.' || part === '..' || privateName.test(part)) ? null : relative;
}

// A reader represents one validation pass. Repeated references to a file share its observed bytes.
export function memorySourceReader(workspaceRoot) {
  const snapshots = new Map();
  let root;
  try { root = fs.realpathSync.native(workspaceRoot); } catch { return () => null; }
  let remaining = MAX_TOTAL_BYTES;

  function read(relative) {
    const file = path.join(root, relative);
    if (fs.realpathSync.native(file) !== file) return null;
    const listed = fs.lstatSync(file);
    if (!listed.isFile() || listed.size > Math.min(MAX_FILE_BYTES, remaining)) return null;
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
    const fd = fs.openSync(file, flags);
    try {
      const before = fs.fstatSync(fd);
      if (!before.isFile() || before.ino !== listed.ino || before.dev !== listed.dev || before.size !== listed.size) return null;
      const bytes = Buffer.alloc(before.size + 1);
      let count = 0;
      while (count < bytes.length) {
        const n = fs.readSync(fd, bytes, count, bytes.length - count, count);
        if (n === 0) break;
        count += n;
      }
      const after = fs.fstatSync(fd);
      const live = fs.lstatSync(file);
      if (count !== before.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs ||
          live.ino !== before.ino || live.dev !== before.dev || fs.realpathSync.native(file) !== file) return null;
      remaining -= count;
      const data = bytes.subarray(0, count);
      if (data.includes(0)) return null;
      return {sha256: memoryDigest(data), text: new TextDecoder('utf-8', {fatal: true}).decode(data)};
    } finally {
      fs.closeSync(fd);
    }
  }

  return value => {
    const relative = memorySourcePath(value);
    if (!relative) return null;
    if (snapshots.has(relative)) return snapshots.get(relative);
    if (snapshots.size >= MAX_FILES) return null;
    let snapshot = null;
    try { snapshot = read(relative); } catch { /* unavailable source cannot verify an anchor */ }
    snapshots.set(relative, snapshot);
    return snapshot;
  };
}
