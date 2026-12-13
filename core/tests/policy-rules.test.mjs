// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM openai/codex (`codex-rs/execpolicy`), v3.42.0: a policy rule declares its own test cases inline —
// `match = [["git","status"]], not_match = [["git","push"]]` — so a rule cannot enter the policy without showing
// what it claims to catch and what it must leave alone.
//
// Our two policy tables had neither. `BLOCKED_COMMAND_PATTERNS` was twenty-two bare regexes with about eight of
// them touched by ad-hoc asserts elsewhere; `outbound-guard`'s table at least carried a `reason` per rule, but no
// examples. That is how `\brm\s+-[a-z]*r` sat in the list for a year while `rm --recursive --force /` walked past
// it — nothing anywhere stated what any single rule covered, so nobody could see the hole.
//
// This file is the engine for that discipline: it executes what every rule declares about ITSELF. The `notMatch`
// half is the load-bearing one — it is checked against EVERY rule, not just its own, so a rule that quietly
// over-reaches into its neighbours' territory fails here rather than in someone's working tree.
import test from "node:test";
import assert from "node:assert/strict";

import { _internals } from "../scripts/lib/agent.mjs";
import { RULES as OUTBOUND_RULES, outboundCommandReason } from "../scripts/lib/outbound-guard.mjs";

const { BLOCKED_COMMAND_RULES, matchBlockedRule, isBlockedCommand } = _internals;

test("every blocked-command rule declares what it catches and what it must not", () => {
  assert.ok(BLOCKED_COMMAND_RULES.length >= 18);
  for (const rule of BLOCKED_COMMAND_RULES) {
    const label = String(rule.re);
    assert.ok(rule.why && rule.why.length > 10, `${label}: a rule must say WHY, so a refusal can name its reason`);
    assert.ok(rule.match?.length, `${label}: no example of what it catches`);
    assert.ok(rule.notMatch?.length, `${label}: no example of what it must leave alone`);
  }
});

test("blocked-command rules: every `match` is caught by THAT rule", () => {
  for (const rule of BLOCKED_COMMAND_RULES) {
    for (const command of rule.match) {
      assert.ok(rule.re.test(command), `${String(rule.re)} claims to catch ${JSON.stringify(command)} and does not`);
      assert.equal(isBlockedCommand(command), true, `${JSON.stringify(command)} must be blocked`);
    }
  }
});

test("blocked-command rules: every `notMatch` is left alone by EVERY rule", () => {
  // The cross-rule check is the point: a rule that over-reaches shows up as another rule's false positive, which
  // is exactly the failure mode a per-rule assert would miss.
  for (const rule of BLOCKED_COMMAND_RULES) {
    for (const command of rule.notMatch) {
      const hit = matchBlockedRule(command);
      assert.equal(
        hit,
        null,
        `${JSON.stringify(command)} is a declared non-match of ${String(rule.re)} but was blocked by ${hit ? String(hit.re) : "?"}`
      );
    }
  }
});

test("a refusal names the rule that fired (execpolicy's justification, in our wording)", () => {
  const { blockedCommandReason } = _internals;
  const ctx = { workspaceRoot: "C:/Projects/app" };
  const reason = blockedCommandReason("git add .", ctx);
  assert.match(reason, /^Command blocked by safety policy:/);
  assert.match(reason, /index or history/, "the operator should not have to guess WHICH policy fired");
  assert.equal(blockedCommandReason("git status", ctx), null);
  // The structural layer (v3.38.0) still speaks for itself, with its own wording.
  assert.match(blockedCommandReason("rd /s /q C:\\Windows", ctx), /catastrophic target/);
});

test("every outbound rule declares its cases, and they hold across the whole table", () => {
  assert.ok(OUTBOUND_RULES.length >= 20);
  for (const rule of OUTBOUND_RULES) {
    const label = String(rule.re);
    assert.ok(rule.reason?.length > 5, `${label}: no reason`);
    assert.ok(rule.match?.length, `${label}: no example of what it catches`);
    assert.ok(rule.notMatch?.length, `${label}: no example of what it must leave alone`);
    for (const command of rule.match) {
      assert.ok(outboundCommandReason(command), `${label} claims to catch ${JSON.stringify(command)} and does not`);
    }
    for (const command of rule.notMatch) {
      const hit = outboundCommandReason(command);
      assert.equal(hit, null, `${JSON.stringify(command)} is a declared non-match but was refused: ${hit}`);
    }
  }
});

test("the pinned field cases stay pinned", () => {
  // The Cursor field report that produced the browser rules, and the ordinary commands that must never trip them.
  assert.ok(outboundCommandReason("start https://account.aliyun.com/"));
  assert.equal(outboundCommandReason("npm start"), null);
  assert.equal(outboundCommandReason("echo 'git push is the next step'"), null, "a quoted mention is not an action");
  // The v3.38.0 gap that motivated all of this: a rule nobody could see the edges of.
  assert.equal(isBlockedCommand("rm --recursive --force /"), false, "the pattern list genuinely does not catch it…");
  assert.match(_internals.blockedCommandReason("rm --recursive --force /", { workspaceRoot: "C:/app" }), /catastrophic/i,
    "…which is why the structural layer exists — and this test records the division of labour");
});
