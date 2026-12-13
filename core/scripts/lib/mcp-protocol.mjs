// SPDX-License-Identifier: AGPL-3.0-or-later
// Deliberately bounded adapter for the initialize/tools generation of MCP.
export const MCP_PROTOCOL_VERSIONS = Object.freeze(['2025-06-18', '2025-03-26', '2024-11-05']);
export function negotiatedMcp(result) {
  if (!MCP_PROTOCOL_VERSIONS.includes(result?.protocolVersion)) return { error: 'Unsupported MCP protocol version; no tool was called' };
  if (!result.capabilities || typeof result.capabilities !== 'object' || Array.isArray(result.capabilities)) return { error: 'Invalid MCP capabilities' };
  return { protocolVersion: result.protocolVersion, capabilities: result.capabilities };
}
export function typedMcpResult(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return { error: 'Invalid MCP tool result' };
  const encoded = JSON.stringify(result);
  if (Buffer.byteLength(encoded) > 2 * 1024 * 1024) return { error: 'MCP tool result exceeds 2 MiB limit' };
  const content = Array.isArray(result.content) ? result.content : [];
  const text = content.filter(c => c?.type === 'text' && typeof c.text === 'string').map(c => c.text).join('\n').trim();
  return { text: text || JSON.stringify(result.structuredContent ?? content), content, ...(Object.hasOwn(result, 'structuredContent') ? { structuredContent: result.structuredContent } : {}) };
}
export async function listMcpTools(rpc) {
  const tools = [], cursors = new Set(), names = new Set(); let cursor, bytes = 0;
  for (let page = 0; page < 16; page++) {
    const res = await rpc('tools/list', cursor === undefined ? {} : { cursor });
    if (res.error) return { error: typeof res.error === 'string' ? res.error : 'MCP tools/list failed' };
    const result = res.result;
    bytes += Buffer.byteLength(JSON.stringify(result ?? null));
    if (!Array.isArray(result?.tools) || bytes > 2 * 1024 * 1024) return { error: 'Invalid or oversized MCP tools/list' };
    for (const tool of result.tools) {
      if (tools.length >= 512 || typeof tool?.name !== 'string' || !tool.name || tool.name.length > 256 || names.has(tool.name)) return { error: 'MCP tool count/name limit or duplicate' };
      names.add(tool.name); tools.push(tool);
    }
    if (result.nextCursor === undefined) return { tools };
    if (typeof result.nextCursor !== 'string' || !result.nextCursor || result.nextCursor.length > 4096 || cursors.has(result.nextCursor)) return { error: 'Invalid or repeated MCP cursor' };
    cursor = result.nextCursor; cursors.add(cursor);
  }
  return { error: 'MCP pagination exceeds 16 pages' };
}
