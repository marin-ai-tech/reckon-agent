// SPDX-License-Identifier: AGPL-3.0-or-later
// FEATURE (LLM-as-a-Verifier, arXiv:2607.05391 — the G scaling knob). A discrete judge score is coarse:
// integers clump (0/5/10), comparative JSON ties are common, and a tie carries no signal. The paper's
// core trick: have the judge end with ONE scoring token and compute the score as the EXPECTATION over
// that token's logit distribution — the model's real belief, at no extra calls and no training. The
// other two knobs already exist in this engine (K = multi-vote panels, C = lens decomposition); this
// module adds G to the surfaces that already produce numeric scores: the best-of-N no-gate selector
// and the plan panel. The faithfulness (refute) panel stays binary by design — refute-by-default is a
// posture, not a score. Fallback: when logprobs never come back (a thinking call, a proxy that strips
// them), the caller keeps its comparative-JSON path — never a hard fail. RECKON_JUDGE_LOGPROBS=0
// disables the G path entirely.

export function judgeLogprobsEnabled(env = process.env) {
  return !/^(0|false|off)$/i.test(String(env?.RECKON_JUDGE_LOGPROBS ?? "").trim());
}

// The judge's reply must END with the scoring token so the last digit token IS the score.
export const SCORE_TAIL_INSTRUCTION =
  "End your reply with a line of EXACTLY this form:\nSCORE: <digit>\nwhere <digit> is one character 0-9 (9 = best). Nothing after it.";

// Locate the scoring token: the LAST content token that is a single digit. Returns the emitted digit
// plus the digit-restricted top_logprobs distribution ({ value, p }), or null when no digit token exists.
export function extractScoreDistribution(logprobsContent) {
  const list = Array.isArray(logprobsContent) ? logprobsContent : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const tok = String(list[i]?.token ?? "").trim();
    if (!/^[0-9]$/.test(tok)) continue;
    const dist = [];
    for (const t of Array.isArray(list[i]?.top_logprobs) ? list[i].top_logprobs : []) {
      const d = String(t?.token ?? "").trim();
      if (/^[0-9]$/.test(d) && Number.isFinite(t?.logprob)) dist.push({ value: Number(d), p: Math.exp(t.logprob) });
    }
    // QA §L robustness: the EMITTED digit always joins the distribution with its own logprob — a
    // sampled token can fall outside the returned top-k, and excluding the digit the model actually
    // chose would skew the expectation toward the runners-up.
    const emitted = Number(tok);
    if (Number.isFinite(list[i]?.logprob) && !dist.some((d) => d.value === emitted)) {
      dist.push({ value: emitted, p: Math.exp(list[i].logprob) });
    }
    return { emitted, dist };
  }
  return null;
}

// Continuous score from a judge reply: the φ-weighted expectation over the scoring-token distribution,
// renormalized over the digit mass (non-digit candidates carry no score meaning). Falls back to the
// emitted digit parsed from the text tail. Returns { score, method: "logprobs"|"discrete" } or null.
export function expectedScore(message) {
  const found = extractScoreDistribution(message?.logprobs);
  if (found && found.dist.length > 0) {
    const mass = found.dist.reduce((s, d) => s + d.p, 0);
    if (mass > 0) {
      return { score: found.dist.reduce((s, d) => s + d.p * d.value, 0) / mass, method: "logprobs" };
    }
  }
  const text = String(message?.content ?? "");
  const m = text.match(/SCORE:\s*([0-9])\s*$/i) || text.trim().match(/([0-9])$/);
  if (m) return { score: Number(m[1]), method: "discrete" };
  return null;
}

// Independent per-item scoring (the paper scores trajectories independently and ranks): one prompt per
// item ending in the scoring token, `votes` repeats (K), expectation per reply (G). `call(messages)` is
// injected (a thinking-off logprobs-enabled streamChatCompletion in production). Returns a score per
// item — or null when NO reply carried logprobs, signalling the caller to use its comparative fallback
// (if the API ignores the logprobs param there is no G advantage over the existing JSON path).
export async function scoreItemsIndependently({ items, taskText, itemHeader, criteria, call, votes = 2 } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0 || typeof call !== "function") return null;
  let anyLogprobs = false;
  const out = [];
  for (const item of list) {
    const body = String(item ?? "").slice(0, 6000);
    if (!body.trim()) {
      out.push(null);
      continue;
    }
    const prompt = [
      `Score this ${itemHeader ?? "candidate"} for the task on a 0-9 scale (9 = best). ${criteria ?? ""}`.trim(),
      "",
      `TASK:\n${String(taskText ?? "").slice(0, 4000)}`,
      "",
      `${(itemHeader ?? "candidate").toUpperCase()}:`,
      body,
      "",
      SCORE_TAIL_INSTRUCTION
    ].join("\n");
    const scores = [];
    for (let v = 0; v < votes; v += 1) {
      try {
        const res = await call([{ role: "user", content: prompt }]);
        const s = expectedScore(res?.message);
        if (s) {
          scores.push(s.score);
          if (s.method === "logprobs") anyLogprobs = true;
        }
      } catch {
        /* skip this vote — fail-open */
      }
    }
    out.push(scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : null);
  }
  if (!anyLogprobs) return null;
  return out.map((s) => (s == null ? 0 : s));
}
