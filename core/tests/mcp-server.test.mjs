/**
 * Deterministic in-process tests for the MCP server stdio loop.
 * Drives the server with canned JSON-RPC frames; ALL engines are mocked.
 * NO live API, no real task run.
 *
 * Contract: MCP-SERVER-DESIGN.md §§2–5, §9
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { runMcpServer } from '../scripts/lib/mcp-server.mjs';

// Helpers ---------------------------------------------------------
function rpc(id, method, params) {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
}

async function driveServer({ inputLines, engines }) {
  const inStream = Readable.from(inputLines);
  const chunks = [];
  const outStream = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      cb();
    },
  });

  await runMcpServer(engines, { stdin: inStream, stdout: outStream });

  const raw = Buffer.concat(chunks).toString('utf8');
  return raw.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

// Canned payloads -------------------------------------------------
// FX review: these mirror the REAL executeTaskRun return shape — { exitStatus, summary, iterations,
// payload:{ editsApplied, touchedFiles, diskChangedFiles, gate, paging, reliability, costUsdEst } }.
// The earlier mocks used a flat top-level shape that the server never actually receives, so the test
// passed against a contract the engine doesn't produce (a self-confirming mock).
const cannedPayload = {
  exitStatus: 0,
  summary: 'Task completed.',
  iterations: '12/16',
  payload: {
    editsApplied: 7,
    touchedFiles: ['a.ts', 'b.ts'],
    diskChangedFiles: ['b.ts'], // overlaps touchedFiles -> deduped back to [a.ts, b.ts]
    gate: { passed: true, command: 'npm test', loops: 1 },
    paging: { reads: 12, counted: 0, searches: 4 },
    reliability: { fuzzyEdits: 0, focusChainInjections: 2, distillations: 1, restoreFiles: 0 },
    costUsdEst: 0.04,
  },
};

const cannedPayloadRed = {
  exitStatus: 1, // gate red -> engine's authoritative NOT-DONE
  summary: 'Gate still red after 2 loops.',
  iterations: '16/16',
  payload: {
    editsApplied: 3,
    touchedFiles: ['a.ts'],
    diskChangedFiles: [],
    gate: { passed: false, command: 'npm test', loops: 2 },
    paging: { reads: 5, counted: 0, searches: 2 },
    reliability: { fuzzyEdits: 0, focusChainInjections: 0, distillations: 0, restoreFiles: 0 },
    costUsdEst: 0.02,
  },
};

// FX#1 regression: a run with NO gate whose engine exit is NON-zero (not delivered / out of time) MUST
// report done:false. The old mapping derived `done` from the gate alone (`gate ? gate.passed : true`),
// so a no-gate failure was reported as DONE. `done = exitStatus === 0` fixes it.
const cannedNoGatePass = {
  exitStatus: 0,
  summary: 'Done, no gate.',
  iterations: '4/16',
  payload: {
    editsApplied: 1, touchedFiles: ['x.ts'], diskChangedFiles: [], gate: null,
    paging: { reads: 1, counted: 0, searches: 0 },
    reliability: { fuzzyEdits: 0, focusChainInjections: 0, distillations: 0, restoreFiles: 0 },
    costUsdEst: 0.01,
  },
};
const cannedNoGateFail = {
  exitStatus: 1,
  summary: 'Ran out of time before delivering.',
  iterations: '16/16',
  payload: {
    editsApplied: 0, touchedFiles: [], diskChangedFiles: [], gate: null,
    paging: { reads: 0, counted: 0, searches: 0 },
    reliability: { fuzzyEdits: 0, focusChainInjections: 0, distillations: 0, restoreFiles: 0 },
    costUsdEst: null,
  },
};

const cannedReview = {
  findings: [{ severity: 'info', file: 'x.ts', line: 10, message: 'ok' }],
  summary: '1 finding.',
};

function mockEngineFactory(payload, progressEvents = []) {
  let lastReq = null;
  async function engine(req) {
    lastReq = req;
    if (req.onProgress) {
      for (const ev of progressEvents) {
        req.onProgress(ev);
        // PORT-4: separate real stages rather than asserting delivery of a same-tick burst now coalesced by policy.
        await new Promise(resolve => setTimeout(resolve, 120));
      }
    }
    return payload;
  }
  engine.lastReq = () => lastReq;
  return engine;
}

// -----------------------------------------------------------------

test('initialize → correct shape', async () => {
  const messages = await driveServer({
    inputLines: [
      rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }),
      rpc(2, 'notifications/initialized', {}),
    ],
    engines: {
      executeTaskRun: async () => cannedPayload,
      executeReviewRun: async () => cannedReview,
    },
  });

  const initResp = messages.find((m) => m.id === 1);
  assert.ok(initResp, 'initialize response exists');
  assert.equal(initResp.result.protocolVersion, '2024-11-05');
  assert.equal(initResp.result.serverInfo.name, 'reckon');
  assert.ok(initResp.result.serverInfo.version, 'version is a string');
  assert.deepEqual(initResp.result.capabilities, { tools: { listChanged: false } });
});

test('tools/list → task, review and read-only refine tools with contract field names', async () => {
  const messages = await driveServer({
    inputLines: [
      rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }),
      rpc(2, 'tools/list', {}),
    ],
    engines: {
      executeTaskRun: async () => cannedPayload,
      executeReviewRun: async () => cannedReview,
    },
  });

  const listResp = messages.find((m) => m.id === 2);
  assert.ok(listResp, 'tools/list response exists');
  const { tools } = listResp.result;
  assert.ok(Array.isArray(tools), 'tools is an array');
  assert.equal(tools.length, 3);
  assert.ok(tools.find(t=>t.name==='reckon_refine').inputSchema.required.includes('task'));

  const task = tools.find((t) => t.name === 'reckon_task');
  const review = tools.find((t) => t.name === 'reckon_review');
  assert.ok(task, 'reckon_task tool present');
  assert.ok(review, 'reckon_review tool present');

  const taskFields = Object.keys(task.inputSchema.properties);
  ['prompt', 'cwd', 'write', 'method', 'until', 'until_all', 'gate_allow_fail',
    'max_iterations', 'model', 'effort', 'samples', 'subtasks',
    'tier', 'patch_only', 'parity', 'background', 'resume'].forEach((f) => {
    assert.ok(taskFields.includes(f), `reckon_task schema has field: ${f}`);
  });
  assert.ok(task.inputSchema.required.includes('prompt'), 'prompt is required');
  assert.ok(task.inputSchema.required.includes('cwd'), 'cwd is required');

  const reviewFields = Object.keys(review.inputSchema.properties);
  ['cwd', 'base', 'scope', 'adversarial', 'focus'].forEach((f) => {
    assert.ok(reviewFields.includes(f), `reckon_review schema has field: ${f}`);
  });
  assert.ok(review.inputSchema.required.includes('cwd'), 'review cwd is required');
});

// v3.144.0 (harness, items36): the MCP entry's silence decided a tier. A declined — or, here, switched-off —
// meaning classification fell into the keyword router, which defaults to `deep`, and applyTier wrote model,
// effort and budget with no line anywhere. Driven, not pinned by substring: the router's decision and its reason
// reach stderr, and the request carries what the tier wrote.
test('reckon_task tier=auto → the router that chose the tier is logged, and the request carries its choice', async () => {
  const restoreFlag = process.env.RECKON_SEMANTIC_CLASSIFY;
  process.env.RECKON_SEMANTIC_CLASSIFY = '0'; // no API call: the keyword router decides, and must say so
  const engine = mockEngineFactory(cannedPayload);
  const stderrLines = [];
  const realWrite = process.stderr.write;
  process.stderr.write = (chunk, ...rest) => {
    stderrLines.push(String(chunk));
    return typeof rest[rest.length - 1] === 'function' ? (rest[rest.length - 1](), true) : true;
  };
  try {
    await driveServer({
      inputLines: [
        rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }),
        rpc(2, 'tools/call', { name: 'reckon_task', arguments: { prompt: 'fix the typo in the README header', cwd: '/tmp/ws', write: true, tier: 'auto' } }),
      ],
      engines: { executeTaskRun: engine, executeReviewRun: async () => cannedReview },
    });
  } finally {
    process.stderr.write = realWrite;
    if (restoreFlag === undefined) delete process.env.RECKON_SEMANTIC_CLASSIFY;
    else process.env.RECKON_SEMANTIC_CLASSIFY = restoreFlag;
  }
  const line = stderrLines.find((l) => /^\[reckon\] tier /.test(l));
  assert.ok(line, `the tier decision reaches stderr — saw ${JSON.stringify(stderrLines)}`);
  assert.match(line, /^\[reckon\] tier quick \(auto — chosen by KEYWORDS: the meaning classifier is off — RECKON_SEMANTIC_CLASSIFY=0\)/,
    'a switched-off classifier is named as off, not as having declined');
  const req = engine.lastReq();
  assert.equal(req.model, 'flash', 'the quick tier wrote the model the request carries');
  assert.equal(req.effort, 'low', '…and the effort');
});

// v3.160.0 — the structural floor and RECKON_TIER_DEFAULT, driven through the real entry. Env keys the tier
// presets write are cleared for the call so the overlay shows what the TIER wrote, not what the shell had.
const TIER_ENV_KEYS = ['RECKON_TIER_DEFAULT', 'RECKON_SEMANTIC_CLASSIFY', 'RECKON_SAMPLES', 'RECKON_JUDGES', 'RECKON_MAX_ITERATIONS',
  'RECKON_PLAN_PANEL', 'RECKON_REVIEW_PANEL', 'RECKON_READINESS', 'RECKON_BRIEF_JUDGE', 'RECKON_AUTO_APPLIED'];
async function driveTierCall(args, envPatch) {
  const saved = Object.fromEntries(TIER_ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of TIER_ENV_KEYS) delete process.env[k];
  process.env.RECKON_SEMANTIC_CLASSIFY = '0'; // no API call: the keyword router and the floor decide
  Object.assign(process.env, envPatch);
  const engine = mockEngineFactory(cannedPayload);
  const stderrLines = [];
  const realWrite = process.stderr.write;
  process.stderr.write = (chunk, ...rest) => {
    stderrLines.push(String(chunk));
    return typeof rest[rest.length - 1] === 'function' ? (rest[rest.length - 1](), true) : true;
  };
  try {
    await driveServer({
      inputLines: [
        rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }),
        rpc(2, 'tools/call', { name: 'reckon_task', arguments: { cwd: '/tmp/ws', write: true, ...args } }),
      ],
      engines: { executeTaskRun: engine, executeReviewRun: async () => cannedReview },
    });
  } finally {
    process.stderr.write = realWrite;
    for (const k of TIER_ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
  return { line: stderrLines.find((l) => /^\[reckon\] tier /.test(l)) ?? null, req: engine.lastReq() };
}

test('reckon_task tier=auto → a four-requirement brief with the word `bump` is not a quick run: the floor raises it and the line says so', async () => {
  // c03 of the corpus, verbatim — the keyword router alone sent it to quick (flash, thinking off, no judge).
  const { line, req } = await driveTierCall({ prompt: 'Add retry, add tests, update the docs, and bump the version.', tier: 'auto' });
  assert.ok(line, 'the tier decision reaches stderr');
  assert.match(line, /^\[reckon\] tier campaign \(auto — chosen by KEYWORDS: [^)]*, raised to campaign by the structure: 4 requirements\)/, line);
  assert.doesNotMatch(line, /RECKON_TIER_DEFAULT/, 'the host named the tier itself');
  assert.equal(req.effort, 'xhigh', 'campaign wrote the effort the request carries');
  assert.notEqual(req.model, 'flash', '…and not the quick model');
  assert.equal(req.env.RECKON_SAMPLES, '3', 'the request carries the campaign preset');
  assert.equal(req.env.RECKON_BRIEF_JUDGE, '1', '…and the judge a multi-part brief is for');
});

test('reckon_task with no tier → RECKON_TIER_DEFAULT=auto chooses, says so, and unset means no preset (v3.160.0)', async () => {
  const chosen = await driveTierCall({ prompt: 'fix the typo in the README header' }, { RECKON_TIER_DEFAULT: 'auto' });
  assert.ok(chosen.line, 'the default put the run through the router');
  assert.match(chosen.line, /^\[reckon\] tier quick \(auto — chosen by KEYWORDS: [^)]*\) \[RECKON_TIER_DEFAULT\]/, chosen.line);
  assert.equal(chosen.req.model, 'flash', 'the default-chosen tier is applied like a named one');

  const silent = await driveTierCall({ prompt: 'fix the typo in the README header' });
  assert.equal(silent.line, null, 'no tier named, no default set: no preset, no line — what silence always meant');
  assert.equal(silent.req.model, null, 'nothing wrote a model');
  assert.equal(silent.req.env.RECKON_AUTO_APPLIED, undefined, 'nothing was auto-applied');
});

test('reckon_task: a wrong RECKON_TIER_DEFAULT is a named error, not a silent fallback (v3.160.0)', async () => {
  const saved = process.env.RECKON_TIER_DEFAULT;
  process.env.RECKON_TIER_DEFAULT = 'mega';
  let messages;
  try {
    messages = await driveServer({
      inputLines: [
        rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }),
        rpc(2, 'tools/call', { name: 'reckon_task', arguments: { prompt: 'fix the typo', cwd: '/tmp/ws', write: true } }),
      ],
      engines: { executeTaskRun: async () => cannedPayload, executeReviewRun: async () => cannedReview },
    });
  } finally {
    if (saved === undefined) delete process.env.RECKON_TIER_DEFAULT;
    else process.env.RECKON_TIER_DEFAULT = saved;
  }
  const reply = messages.find((m) => m.id === 2);
  assert.ok(reply?.error, 'the call is refused');
  assert.match(reply.error.message, /RECKON_TIER_DEFAULT 'mega'/, 'the error names the setting that is wrong');
});

test('reckon_task sync → result has contract keys', async () => {
  let lastReq = null;
  const mockEngine = async (req) => { lastReq = req; return cannedPayload; };

  const messages = await driveServer({
    inputLines: [
      rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }),
      rpc(2, 'tools/call', { name: 'reckon_task', arguments: { prompt: 'fix bug', cwd: '/tmp/ws', write: true, method: 'tdd', samples: 3, subtasks: 2, parity: true } }),
    ],
    engines: { executeTaskRun: mockEngine, executeReviewRun: async () => cannedReview },
  });

  const callResp = messages.find((m) => m.id === 2);
  assert.ok(callResp, 'tools/call response exists');
  assert.ok(!callResp.error, 'unexpected error: ' + JSON.stringify(callResp.error));

  const content = callResp.result.content;
  assert.ok(Array.isArray(content), 'content is an array');
  assert.equal(content.length, 2, 'text block + structured JSON block');

  const structured = content[1];
  const payload = JSON.parse(structured.text);

  ['done', 'changed_files', 'edits', 'gate', 'iterations', 'cost_usd_est', 'reliability', 'paging'].forEach((k) => {
    assert.ok(k in payload, 'payload has key: ' + k);
  });
  // v3.166.0: the summary is the TEXT block (with a status line in front), and nowhere else — it used to be in
  // both, and was half of every result the host's model read.
  assert.ok(!('summary' in payload), 'the JSON does not repeat the summary');
  assert.match(content[0].text, /^DONE · gate passed: npm test \(1 loop\) · 7 edits in 2 files · 12\/16 iterations · ≈\$0\.04 est\.\n\nTask completed\.$/, content[0].text);
  // FX: assert VALUES (not just key presence) so the mapping is pinned to the real engine shape.
  assert.equal(payload.done, true, 'done derives from exitStatus===0');
  assert.deepEqual(payload.changed_files, ['a.ts', 'b.ts'], 'touchedFiles ∪ diskChangedFiles, deduped');
  assert.equal(payload.edits, 7, 'edits = payload.editsApplied');
  assert.equal(payload.gate.passed, true);
  assert.equal(payload.gate.command, 'npm test');
  assert.equal(payload.gate.loops, 1);
  assert.equal(payload.iterations, '12/16', 'iterations from top-level result.iterations');
  assert.equal(payload.cost_usd_est, 0.04, 'cost from payload.costUsdEst');
  assert.equal(payload.paging.reads, 12, 'paging passed through');
  // FX#4: reliability is read THROUGH from the engine, not a fabricated default (the old default hard-coded
  // focusChain:1). A real read-through carries the engine's actual counts.
  assert.equal(payload.reliability.focusChainInjections, 2, 'real reliability, not fabricated');
  assert.equal(payload.reliability.distillations, 1);
  assert.ok(!('focusChain' in payload.reliability), 'no legacy fabricated focusChain key');

  assert.ok(lastReq, 'engine was called');
  assert.equal(lastReq.prompt, 'fix bug');
  assert.equal(lastReq.cwd, '/tmp/ws');
  assert.ok(lastReq.env, 'request has env');
  assert.equal(lastReq.env.RECKON_SAMPLES, '3');
  assert.equal(lastReq.env.RECKON_SUBTASKS, '2');
  assert.equal(lastReq.env.RECKON_PARITY_CHECK, '1', 'parity arg rides the per-call env overlay');
});

test('reckon_task without parity → no RECKON_PARITY_CHECK in the overlay', async () => {
  let lastReq = null;
  const mockEngine = async (req) => { lastReq = req; return cannedPayload; };
  await driveServer({
    inputLines: [
      rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }),
      rpc(2, 'tools/call', { name: 'reckon_task', arguments: { prompt: 'p', cwd: '/tmp/ws', write: true } }),
    ],
    engines: { executeTaskRun: mockEngine, executeReviewRun: async () => cannedReview },
  });
  assert.ok(lastReq, 'engine was called');
  assert.ok(!('RECKON_PARITY_CHECK' in lastReq.env) || lastReq.env.RECKON_PARITY_CHECK === process.env.RECKON_PARITY_CHECK,
    'omitting the arg never injects the flag');
});

test('reckon_task parity on a READ-ONLY call → no env set (QA §M — write-gated like the port server)', async () => {
  let lastReq = null;
  const mockEngine = async (req) => { lastReq = req; return cannedPayload; };
  await driveServer({
    inputLines: [
      rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }),
      rpc(2, 'tools/call', { name: 'reckon_task', arguments: { prompt: 'p', cwd: '/tmp/ws', write: false, parity: true } }),
    ],
    engines: { executeTaskRun: mockEngine, executeReviewRun: async () => cannedReview },
  });
  assert.ok(lastReq, 'engine was called');
  assert.ok(!('RECKON_PARITY_CHECK' in lastReq.env) || lastReq.env.RECKON_PARITY_CHECK === process.env.RECKON_PARITY_CHECK,
    'read-only + parity sets no spurious env');
});

test('reckon_task sync → progress notifications emitted', async () => {
  const progressToken = 'pt-abc-123';
  const messages = await driveServer({
    inputLines: [
      rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'reckon_task', arguments: { prompt: 'test', cwd: '/tmp/ws' }, _meta: { progressToken } } }),
    ],
    engines: {
      executeTaskRun: mockEngineFactory(cannedPayload, [{ kind: 'thinking', message: 'step 1' }, { kind: 'gate-loop', message: 'loop 1' }]),
      executeReviewRun: async () => cannedReview,
    },
  });

  const progressMsgs = messages.filter((m) => m.method === 'notifications/progress');
  assert.equal(progressMsgs.length, 2, 'two progress notifications');
  for (const p of progressMsgs) {
    assert.equal(p.params.progressToken, progressToken, 'progress token matches');
    assert.equal(typeof p.params.progress, 'number', 'MCP progress is a number, not the callback envelope');
    assert.equal(Object.hasOwn(p.params, 'total'), false, 'unknown totals are omitted');
  }
  assert.ok(progressMsgs[1].params.progress > progressMsgs[0].params.progress, 'progress strictly increases');
});

test('FX#2: two pipelined tools/call runs execute serially (no overlap)', async () => {
  let active = 0;
  let maxActive = 0;
  const order = [];
  // Engine yields several microtasks mid-run; if the server didn't serialize, the second call would
  // interleave and maxActive would reach 2. Serial queue => one run completes before the next starts.
  const engine = async (req) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    order.push('start:' + req.prompt);
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    order.push('end:' + req.prompt);
    active -= 1;
    return cannedNoGatePass;
  };

  await driveServer({
    inputLines: [
      rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }),
      rpc(2, 'tools/call', { name: 'reckon_task', arguments: { prompt: 'A', cwd: '/tmp/ws' } }),
      rpc(3, 'tools/call', { name: 'reckon_task', arguments: { prompt: 'B', cwd: '/tmp/ws' } }),
    ],
    engines: { executeTaskRun: engine, executeReviewRun: async () => cannedReview },
  });

  assert.equal(maxActive, 1, 'at most one task run active at a time');
  assert.deepEqual(order, ['start:A', 'end:A', 'start:B', 'end:B'], 'A fully completes before B starts');
});

test('reckon_task with done:false → faithful NOT-DONE, no isError', async () => {
  const messages = await driveServer({
    inputLines: [
      rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }),
      rpc(2, 'tools/call', { name: 'reckon_task', arguments: { prompt: 'test', cwd: '/tmp/ws' } }),
    ],
    engines: { executeTaskRun: async () => cannedPayloadRed, executeReviewRun: async () => cannedReview },
  });

  const callResp = messages.find((m) => m.id === 2);
  assert.ok(callResp, 'tools/call response exists');
  assert.ok(!callResp.error, 'should not be an MCP error: ' + JSON.stringify(callResp.error));
  const payload = JSON.parse(callResp.result.content[1].text);
  assert.equal(payload.done, false, 'faithful done:false');
  assert.equal(payload.gate.passed, false);
});

test('FX#1: no-gate run reports done from exitStatus (pass→true, fail→false)', async () => {
  const pass = await driveServer({
    inputLines: [
      rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }),
      rpc(2, 'tools/call', { name: 'reckon_task', arguments: { prompt: 'p', cwd: '/tmp/ws' } }),
    ],
    engines: { executeTaskRun: async () => cannedNoGatePass, executeReviewRun: async () => cannedReview },
  });
  const passPayload = JSON.parse(pass.find((m) => m.id === 2).result.content[1].text);
  assert.equal(passPayload.done, true, 'exitStatus 0 + no gate -> done:true');
  assert.equal(passPayload.gate, null, 'gate is faithfully null');

  const fail = await driveServer({
    inputLines: [
      rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }),
      rpc(2, 'tools/call', { name: 'reckon_task', arguments: { prompt: 'p', cwd: '/tmp/ws' } }),
    ],
    engines: { executeTaskRun: async () => cannedNoGateFail, executeReviewRun: async () => cannedReview },
  });
  const failPayload = JSON.parse(fail.find((m) => m.id === 2).result.content[1].text);
  // The regression: the OLD `gate ? gate.passed : true` mapping reported this as DONE. It must be NOT-DONE.
  assert.equal(failPayload.done, false, 'exitStatus 1 + no gate -> done:false (the FX#1 regression)');
  assert.equal(failPayload.gate, null);
});

test('FX#3: relative cwd → JSON-RPC -32602 error', async () => {
  const messages = await driveServer({
    inputLines: [
      rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }),
      rpc(2, 'tools/call', { name: 'reckon_task', arguments: { prompt: 'p', cwd: 'relative/ws' } }),
    ],
    engines: { executeTaskRun: async () => cannedPayload, executeReviewRun: async () => cannedReview },
  });
  const callResp = messages.find((m) => m.id === 2);
  assert.ok(callResp.error, 'should be an error');
  assert.equal(callResp.error.code, -32602);
  assert.ok(/absolute/i.test(callResp.error.message), 'message names the absolute-path requirement');
});

test('reckon_task missing prompt → JSON-RPC error', async () => {
  const messages = await driveServer({
    inputLines: [
      rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }),
      rpc(2, 'tools/call', { name: 'reckon_task', arguments: { cwd: '/tmp/ws' } }),
    ],
    engines: { executeTaskRun: async () => cannedPayload, executeReviewRun: async () => cannedReview },
  });

  const callResp = messages.find((m) => m.id === 2);
  assert.ok(callResp.error, 'should be an error');
  assert.equal(callResp.error.code, -32602);
  assert.ok(callResp.error.message.includes('prompt'));
});

test('reckon_task missing cwd → JSON-RPC error', async () => {
  const messages = await driveServer({
    inputLines: [
      rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }),
      rpc(2, 'tools/call', { name: 'reckon_task', arguments: { prompt: 'test' } }),
    ],
    engines: { executeTaskRun: async () => cannedPayload, executeReviewRun: async () => cannedReview },
  });

  const callResp = messages.find((m) => m.id === 2);
  assert.ok(callResp.error, 'should be an error');
  assert.equal(callResp.error.code, -32602);
  assert.ok(callResp.error.message.includes('cwd'));
});

test('reckon_review → returns findings as content', async () => {
  const messages = await driveServer({
    inputLines: [
      rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }),
      rpc(2, 'tools/call', { name: 'reckon_review', arguments: { cwd: '/tmp/ws', focus: 'security' } }),
    ],
    engines: { executeTaskRun: async () => cannedPayload, executeReviewRun: async () => cannedReview },
  });

  const callResp = messages.find((m) => m.id === 2);
  assert.ok(callResp, 'tools/call response exists');
  assert.ok(!callResp.error, 'unexpected error: ' + JSON.stringify(callResp.error));
  const findings = JSON.parse(callResp.result.content[1].text);
  assert.deepEqual(findings, { findings: cannedReview.findings }, 'the data round-trips — without the summary, which is the text block (v3.166.0)');
  assert.equal(callResp.result.content[0].text, cannedReview.summary);
});
