// SPDX-License-Identifier: AGPL-3.0-or-later
// FEATURE (jcode-inspired safety tiering): "anything that leaves a trace outside the local sandbox
// requires permission" — outward-facing shell actions (push/publish/deploy/send/remote exec) are
// refused IN-FLIGHT unless the operator granted RECKON_ALLOW_OUTBOUND=1. Before this, the only line
// of defense was the net-added exfil scanner — after the fact, advisory-grade.
import test from "node:test";
import assert from "node:assert/strict";

import { outboundCommandReason, outboundRefusalMessage, resolveAllowOutbound } from "../scripts/lib/outbound-guard.mjs";
import { _internals } from "../scripts/lib/agent.mjs";
import { withTempWorkspace } from "./helpers.mjs";

const { dispatchTool } = _internals;

test("outboundCommandReason: pushes, publishes, deploys, and sends are all named", () => {
  const positives = [
    "git push",
    "git push --force origin main",
    "cd server && git push origin HEAD",
    "npm publish --access public",
    "pnpm publish",
    "cargo publish",
    "twine upload dist/*",
    "python -m twine upload dist/*",
    "docker push registry.example.com/app:1",
    "gh pr create --title x --body y",
    "gh release create v1.0.0",
    "gh issue comment 42 --body done",
    "vercel deploy",
    "netlify deploy --prod",
    "kubectl apply -f deploy.yaml",
    "curl -X POST https://api.example.com/hook -d '{\"a\":1}'",
    "curl --data-binary @dump.json https://collector.example.com",
    "wget --post-data 'x=1' https://example.com/submit",
    "scp build.tar.gz user@host:/srv/",
    "rsync -az dist/ deploy@host:/var/www/",
    "ssh deploy@host 'systemctl restart app'",
    "API_KEY=x git push origin main"
  ];
  for (const cmd of positives) {
    assert.ok(outboundCommandReason(cmd), `should refuse: ${cmd}`);
  }
});

test("outboundCommandReason: local work, reads, and quoted mentions never match", () => {
  const negatives = [
    "git commit -m 'wire the renderer'",
    "git status && git diff",
    "git remote -v",
    "npm test",
    "npm install",
    "node --test client/render-util.test.mjs",
    "python -m pytest -q server-py",
    "curl https://example.com/api/state", // plain GET read — the web policy's business, not this guard's
    "grep -rn 'git push' docs/",
    "echo \"git push is documented here\"",
    "cat scripts/deploy-notes.md",
    "ssh -V",
    "rsync -a src/ backup/" // local-to-local sync, no remote
  ];
  for (const cmd of negatives) {
    assert.equal(outboundCommandReason(cmd), null, `should allow: ${cmd}`);
  }
});

test("resolveAllowOutbound: off by default, on with 1/true/on", () => {
  assert.equal(resolveAllowOutbound({}), false);
  assert.equal(resolveAllowOutbound({ RECKON_ALLOW_OUTBOUND: "1" }), true);
  assert.equal(resolveAllowOutbound({ RECKON_ALLOW_OUTBOUND: "0" }), false);
});

// FEEDBACK (Cursor field report): the customer's auth helper kept opening account.aliyun.com on the
// operator's screen — opening a browser IS an outbound action (it leaves the sandbox onto the screen).
test("outboundCommandReason: browser-open commands are refused; lookalikes never match", () => {
  const positives = [
    "start https://account.aliyun.com/", // the literal field case
    'start "" "https://dashscope.console.aliyun.com/apiKey"',
    'cmd /c start https://account.aliyun.com/',
    "xdg-open https://account.aliyun.com/",
    "open https://example.com/login",
    'explorer "https://account.aliyun.com/"',
    "rundll32 url.dll,FileProtocolHandler https://example.com",
    "python -m webbrowser https://example.com",
    'Start-Process "https://account.aliyun.com/"'
  ];
  for (const cmd of positives) {
    assert.match(outboundCommandReason(cmd) ?? "", /opens a browser/, `should refuse: ${cmd}`);
  }
  const negatives = [
    "npm start", // `start` as a script name, no URL
    "start app.exe", // launching a local program, not a URL
    "open notes.txt", // opening a local file
    "explorer .", // opening a local folder
    "python -m pytest -q", // an ordinary module run
    "echo \"start https://account.aliyun.com/\"", // quoted mention
    "grep -rn 'xdg-open https://' docs/"
  ];
  for (const cmd of negatives) {
    assert.equal(outboundCommandReason(cmd), null, `should allow: ${cmd}`);
  }
});

test("run_command: an outbound command is refused IN-FLIGHT (never executed) with the operator escape hatch", () => {
  return withTempWorkspace(async (cwd) => {
    const ctx = { workspaceRoot: cwd, write: true, allowOutbound: false };
    const res = await dispatchTool("run_command", JSON.stringify({ command: "git push origin main" }), ctx);
    assert.match(res.error ?? "", /OUTBOUND action refused/);
    assert.match(res.error ?? "", /RECKON_ALLOW_OUTBOUND=1/);
    assert.equal(ctx.blockedOutbound, 1, "telemetry counts the refusal");
    // a local command still runs
    const ok = await dispatchTool("run_command", JSON.stringify({ command: "git --version" }), ctx);
    assert.equal(ok.exit_code, 0);
  });
});

test("outboundRefusalMessage: names the reason without claiming process isolation", () => {
  const msg = outboundRefusalMessage("`git push` pushes commits to a remote");
  assert.match(msg, /git push/);
  assert.match(msg, /not a process sandbox/);
});
