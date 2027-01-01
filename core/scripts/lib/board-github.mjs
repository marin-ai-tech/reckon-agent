// SPDX-License-Identifier: AGPL-3.0-or-later
// board-intake: GitHub through the operator's own `gh` login. Reckon never reads or stores the token.
import { createHash } from "node:crypto";
import { BoardError, runProcess } from "./board-git.mjs";
import { redactSecrets } from "./redact.mjs";

const ISSUE_QUERY = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){issue(number:$number){
number title body state url lastEditedAt author{login}
parent{number title repository{nameWithOwner}}
blockedBy(first:50){nodes{number state}}
timelineItems(last:100,itemTypes:[LABELED_EVENT,UNLABELED_EVENT,RENAMED_TITLE_EVENT]){nodes{__typename
... on LabeledEvent{id createdAt label{name} actor{__typename login}}
... on UnlabeledEvent{createdAt label{name}}
... on RenamedTitleEvent{createdAt}}}}}}`;

const same = (a, b) => String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();
export const issueDigest = (issue) => createHash("sha256").update(JSON.stringify([issue.title, issue.body])).digest("hex");

/**
 * Is the label a valid approval of exactly this text? Returns { ok, reason, approval }. GitHub's times have a
 * one-second resolution, so an edit in the same second counts as later.
 */
export function judgeApproval(issue, { label, approvers }) {
  const events = issue.timelineItems?.nodes ?? [];
  const mine = events.filter((e) => same(e.label?.name, label));
  const last = mine.at(-1);
  if (!last || last.__typename !== "LabeledEvent") return { ok: false, reason: "not-labelled", approval: null };
  const approval = { kind: "label", id: last.id, actor: last.actor?.login ?? null, at: last.createdAt };
  if (last.actor?.__typename !== "User" || !approvers.some((a) => same(a, last.actor.login))) return { ok: false, reason: "not-approved", approval };
  const at = Date.parse(last.createdAt);
  const edits = [issue.lastEditedAt, ...events.filter((e) => e.__typename === "RenamedTitleEvent").map((e) => e.createdAt)].filter(Boolean);
  if (!Number.isFinite(at) || edits.some((t) => !(Date.parse(t) < at))) return { ok: false, reason: "edited-after-approval", approval };
  return { ok: true, reason: null, approval };
}

/** `gh` fails on an unknown issue number too, or on one of a pull request. That is an answer, not a fault to repeat. */
function noSuchIssue(stdout) {
  try {
    const { data, errors } = JSON.parse(stdout);
    return data.repository.issue === null && errors.length > 0 && errors.every((e) => e.type === "NOT_FOUND" && e.path.join(".") === "repository.issue");
  } catch { return false; }
}

export class GitHub {
  constructor(repo, { env = process.env, run = runProcess } = {}) {
    [this.owner, this.name] = repo.split("/");
    this.base = `repos/${repo}`;
    this.env = env;
    this.run = run;
  }

  async call(method, route, body = null, { raw = false, paginate = false, missing } = {}) {
    const args = ["api", "--method", method, route, ...(paginate ? ["--paginate"] : []), ...(body ? ["--input", "-"] : [])];
    const r = await this.run("gh", args, { env: { ...this.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" }, input: body ? JSON.stringify(body) : null, timeoutMs: 60_000 });
    if (r.status !== 0) {
      const code = Number(/\(HTTP (\d{3})\)/.exec(r.stderr)?.[1]) || null;
      if (code === 404 && missing !== undefined) return missing;
      if (route === "graphql" && noSuchIssue(r.stdout)) return { data: { repository: { issue: null } } };
      throw new BoardError("github-failed", redactSecrets(`GitHub ${method} ${route.split("?")[0]}: ${r.failure ?? r.stderr.trim().split(/\r?\n/).at(-1)}`, this.env), { retry: true });
    }
    if (raw) return r.stdout;
    if (!r.stdout.trim()) return null;
    try { return JSON.parse(r.stdout); } catch { throw new BoardError("github-failed", "GitHub answered with something that is not JSON", { retry: true }); }
  }

  async issue(number) {
    const r = await this.call("POST", "graphql", { query: ISSUE_QUERY, variables: { owner: this.owner, name: this.name, number } });
    const issue = r?.data?.repository?.issue;
    if (!issue) throw new BoardError("issue-not-found", `issue ${number} was not found`);
    return { ...issue, title: String(issue.title ?? ""), body: String(issue.body ?? "") };
  }

  /** Open issues with the label, oldest first. Pull requests come from the same endpoint and are left out. */
  async labelled(label) {
    const rows = await this.call("GET", `${this.base}/issues?state=open&sort=created&direction=asc&per_page=50&labels=${encodeURIComponent(label)}`);
    return rows.filter((r) => !r.pull_request).map((r) => ({ number: r.number, title: r.title }));
  }

  addLabel(number, label) { return this.call("POST", `${this.base}/issues/${number}/labels`, { labels: [label] }); }
  removeLabel(number, label) { return this.call("DELETE", `${this.base}/issues/${number}/labels/${encodeURIComponent(label)}`, null, { missing: null }); }
  comments(number) { return this.call("GET", `${this.base}/issues/${number}/comments?per_page=100`, null, { paginate: true }); }

  /** The account behind `gh`: what the service wrote is recognised by it, since anybody can copy a hidden marker. */
  async me() {
    this.login ??= (await this.call("POST", "graphql", { query: "query{viewer{login}}" }))?.data?.viewer?.login;
    if (!this.login) throw new BoardError("github-failed", "GitHub did not name the account", { retry: true });
    return this.login;
  }

  /** Post once: the hidden marker finds the comment again after a lost response. Returns its id. */
  async comment(number, key, text) {
    const marker = `<!-- reckon-board:${key} -->`;
    const me = await this.me();
    const old = (await this.comments(number)).find((c) => same(c.user?.login, me) && String(c.body).includes(marker));
    return (old ?? await this.call("POST", `${this.base}/issues/${number}/comments`, { body: `${text}\n\n${marker}` })).id;
  }

  /** The branch's pull request, created only when there is none in any state. */
  async pullRequest({ branch, base, title, body }) {
    const rows = await this.call("GET", `${this.base}/pulls?state=all&head=${encodeURIComponent(`${this.owner}:${branch}`)}`);
    const pr = rows.find((p) => p.state === "open") ?? rows[0] ?? await this.call("POST", `${this.base}/pulls`, { title, body, head: branch, base });
    return { number: pr.number, url: pr.html_url };
  }

  async pullState(number) {
    const pr = await this.call("GET", `${this.base}/pulls/${number}`);
    return { state: pr.state, merged: pr.merged === true, head: pr.head?.sha ?? null };
  }

  /** Failed checks of a commit once every check has ended: [{ name, log }]; null while one still runs. */
  async failedChecks(sha) {
    const runs = (await this.call("GET", `${this.base}/commits/${sha}/check-runs?per_page=100`)).check_runs ?? [];
    const status = await this.call("GET", `${this.base}/commits/${sha}/status`);
    const statuses = status.statuses ?? [];
    if (runs.some((r) => r.status !== "completed") || statuses.some((s) => s.state === "pending")) return null;
    const failed = [];
    for (const r of runs.filter((x) => ["failure", "timed_out"].includes(x.conclusion)).slice(0, 5)) {
      let log = [r.output?.title, r.output?.summary, r.output?.text].filter(Boolean).join("\n");
      if (r.app?.slug === "github-actions") {
        // For GitHub Actions the check run is the job. A missing log only makes the report shorter.
        const text = await this.call("GET", `${this.base}/actions/jobs/${r.id}/logs`, null, { raw: true }).catch(() => "");
        if (text) log = text.slice(-10_000);
      }
      failed.push({ name: String(r.name), log });
    }
    for (const s of statuses.filter((x) => ["failure", "error"].includes(x.state)).slice(0, 5)) failed.push({ name: String(s.context), log: String(s.description ?? "") });
    return failed;
  }

  /** Change requests by approvers on this commit, with the review's line comments. */
  async changeRequests(number, sha, approvers) {
    const reviews = (await this.call("GET", `${this.base}/pulls/${number}/reviews?per_page=100`, null, { paginate: true }))
      .filter((r) => r.state === "CHANGES_REQUESTED" && r.commit_id === sha && r.user?.type === "User" && approvers.some((a) => same(a, r.user.login)));
    if (!reviews.length) return [];
    const lines = await this.call("GET", `${this.base}/pulls/${number}/comments?per_page=100`, null, { paginate: true });
    return reviews.map((r) => ({
      id: r.id,
      text: [r.body, ...lines.filter((c) => c.pull_request_review_id === r.id).map((c) => `${c.path}:${c.line ?? c.original_line ?? "?"}: ${c.body}`)].filter(Boolean).join("\n")
    }));
  }
}
