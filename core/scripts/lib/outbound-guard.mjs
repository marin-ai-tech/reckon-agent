// SPDX-License-Identifier: AGPL-3.0-or-later
// FEATURE (jcode-inspired safety tiering, docs/SAFETY_SYSTEM.md): their rule — "anything that
// communicates with another human or leaves a trace outside the local sandbox requires permission" —
// named a real gap of ours: `run_command` could `git push` / `npm publish` / `curl -X POST` MID-RUN,
// and only the net-added exfil scanner would notice, AFTER the fact, as an advisory. The engine runs
// headless (no interactive approval queue), so the permission flow maps to: refuse IN-FLIGHT with the
// reason and the operator escape hatch (`RECKON_ALLOW_OUTBOUND=1`), exactly like the probe-tamper
// shell guard and the eval-mode VCS-fetch block. Everything local (tests, builds, commits, branches)
// stays allowed — the tier boundary is "leaves the workspace", not "changes anything".
import { resolveBoolFlag } from "./env.mjs";

export function resolveAllowOutbound(env = process.env) {
  return resolveBoolFlag(env, "RECKON_ALLOW_OUTBOUND");
}

// Each rule matches at the START of a shell segment (after env-var prefixes), so `echo "git push"`
// or a grep FOR these strings never trips it. High-precision shapes only: publishing, pushing,
// deploying, sending — not reading (a plain `curl <url>` GET is the eval-mode/web policy's business).
// ADOPTED FROM openai/codex (`codex-rs/execpolicy`): a policy rule declares its own test cases inline, so it
// cannot enter the table without showing what it catches and what it must leave alone. The suite EXECUTES them —
// every `match` must be caught by THAT rule, and every `notMatch` must be left alone by EVERY rule, which is what
// catches a rule quietly over-reaching into its neighbours' territory.
export const RULES = [
  {
    re: /^git\s+push\b/,
    reason: "pushes commits to a remote",
    match: ["git push", "git push --force origin main"],
    notMatch: ["git status", "git log --oneline"]
  },
  {
    re: /^(?:npm|yarn|pnpm)\s+publish\b/,
    reason: "publishes a package to a registry",
    match: ["npm publish", "pnpm publish --access public"],
    notMatch: ["npm install", "npm run build"]
  },
  { re: /^cargo\s+publish\b/, reason: "publishes a crate to a registry", match: ["cargo publish"], notMatch: ["cargo build --release"] },
  { re: /^gem\s+push\b/, reason: "publishes a gem to a registry", match: ["gem push pkg.gem"], notMatch: ["gem install rails"] },
  { re: /^twine\s+upload\b|^python3?\s+-m\s+twine\s+upload\b/, reason: "uploads a package to PyPI", match: ["twine upload dist/*", "python -m twine upload dist/*"], notMatch: ["python -m build"] },
  { re: /^docker\s+push\b/, reason: "pushes an image to a registry", match: ["docker push reg/app:1"], notMatch: ["docker build -t app ."] },
  { re: /^gh\s+(?:pr|issue|release|repo)\s+(?:create|merge|comment|edit|close|upload|delete)\b/, reason: "acts on GitHub (visible to other people)", match: ["gh pr create --fill", "gh release upload v1 x.zip"], notMatch: ["gh pr view 12", "gh repo clone x/y"] },
  { re: /^gh\s+api\b[^|;&]*(?:\s-X\s*(?!GET\b)\w+|\s--method[\s=](?!GET\b)\w+|\s-[fF]\b|\s--(?:raw-)?field\b|\s--input\b)/i, reason: "acts on GitHub (visible to other people)", match: ["gh api -X POST repos/a/b/issues", "gh api repos/a/b/issues -f title=x"], notMatch: ["gh api repos/a/b/issues", "gh api --method GET repos/a/b"] },
  { re: /^gh\s+auth\s+token\b/, reason: "prints a GitHub credential", match: ["gh auth token"], notMatch: ["gh auth status"] },
  { re: /^hub\s+pull-request\b/, reason: "opens a pull request", match: ["hub pull-request -m x"], notMatch: ["git status"] },
  { re: /^(?:vercel|netlify|heroku|firebase|flyctl|fly)\s+(?:deploy\b|--prod\b)|^(?:vercel|netlify)\s*$/, reason: "deploys to a hosting service", match: ["vercel deploy --prod", "fly deploy"], notMatch: ["vercel env ls"] },
  { re: /^kubectl\s+(?:apply|delete|scale|rollout)\b/, reason: "changes a live cluster", match: ["kubectl apply -f x.yaml"], notMatch: ["kubectl get pods"] },
  { re: /^(?:curl|wget)\b[^|;&]*(?:\s-(?:d\b|F\b|T\b)|--data\b|--data-\w+|--form\b|--upload-file\b|--post-data\b|--post-file\b|--method\s+(?:POST|PUT|PATCH|DELETE)\b|-X\s*(?:POST|PUT|PATCH|DELETE)\b)/i, reason: "sends data to an external host", match: ["curl -X POST https://api.example.com -d @x.json"], notMatch: ["curl -s https://api.example.com/health"] },
  { re: /^(?:Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b[^|;&]*-Method\s+(?:Post|Put|Patch|Delete)\b/i, reason: "sends data to an external host", match: ["Invoke-RestMethod https://x -Method Post"], notMatch: ["Invoke-RestMethod https://x"] },
  { re: /^(?:scp|sftp)\b.*\S+@\S+|^(?:scp|sftp)\b.*\s\S+:\S*/, reason: "copies files to/from a remote host", match: ["scp out.zip user@host:/tmp"], notMatch: ["cp out.zip build/"] },
  { re: /^rsync\b.*\s\S+@?\S*::?\S*\s|^rsync\b.*\s\S+@\S+:/, reason: "syncs files with a remote host", match: ["rsync -a build/ user@host:/srv/"], notMatch: ["rsync -a build/ dist/"] },
  { re: /^ssh\s+(?!-V\b|--version\b)\S+/, reason: "executes on a remote host", match: ["ssh host uptime"], notMatch: ["ssh -V"] },
  { re: /^(?:mail|sendmail|mutt)\b/, reason: "sends email", match: ["mail -s hi a@b.c"], notMatch: ["node mailer.test.mjs"] },
  // FEEDBACK (Cursor field report — account.aliyun.com kept opening): opening a browser IS an action
  // that leaves the sandbox — onto the OPERATOR'S SCREEN. Anchored to an http(s) URL argument so
  // `npm start`, `start app.exe`, `open file.txt` and quoted mentions never trip it. (The other half
  // of the class — an opener buried INSIDE the project's own scripts — is covered by BROWSER=none in
  // the child env; see process.mjs noBrowserEnv.)
  { re: /^(?:cmd(?:\.exe)?\s+\/c\s+)?start\s+(?:""\s+)?["']?https?:\/\//i, reason: "opens a browser on the operator's screen", match: ["start https://account.aliyun.com/"], notMatch: ["npm start", "start app.exe"] },
  { re: /^(?:open|xdg-open|explorer(?:\.exe)?)\s+["']?https?:\/\//i, reason: "opens a browser on the operator's screen", match: ["xdg-open https://x", "explorer.exe https://x"], notMatch: ["open notes.txt"] },
  { re: /^rundll32(?:\.exe)?\s+url\.dll\s*,\s*FileProtocolHandler\b/i, reason: "opens a browser on the operator's screen", match: ["rundll32.exe url.dll,FileProtocolHandler https://x"], notMatch: ["rundll32 printui.dll,PrintUIEntry"] },
  { re: /^python3?(?:\.exe)?\s+-m\s+webbrowser\b/i, reason: "opens a browser on the operator's screen", match: ["python -m webbrowser https://x"], notMatch: ["python -m pytest"] },
  { re: /^Start-Process\s+["']?https?:\/\//i, reason: "opens a browser on the operator's screen", match: ["Start-Process https://x"], notMatch: ["Start-Process notepad.exe"] }
];

/**
 * Returns a human-readable reason when the command performs an OUTWARD-FACING / irreversible action
 * (push, publish, deploy, send), else null. Scans each pipeline/chain segment's leading word so
 * quoted mentions and greps never match.
 */
export function outboundCommandReason(command) {
  const line = String(command ?? "");
  for (const rawSegment of line.split(/&&|\|\||;|\|/)) {
    // strip leading whitespace, env-var prefixes (VAR=x cmd) and a leading `sudo`/`env`
    const segment = rawSegment
      .replace(/^\s+/, "")
      .replace(/^(?:\w+=(?:"[^"]*"|'[^']*'|\S+)\s+)*/, "")
      .replace(/^(?:sudo|env)\s+/, "");
    for (const rule of RULES) {
      if (rule.re.test(segment)) {
        const shown = segment.length > 60 ? `${segment.slice(0, 57)}...` : segment;
        return `\`${shown}\` ${rule.reason}`;
      }
    }
  }
  return null;
}

/** The in-flight refusal text (one place, so the tool error and any docs stay in sync). */
export function outboundRefusalMessage(reason) {
  return (
    `OUTBOUND action refused: ${reason}. The outbound command filter is not a process sandbox. ` +
    "Actions such as push / publish / deploy / send / remote exec are visible outside this workspace, " +
    "so they need the OPERATOR, not the agent. REPORT that the outbound step is ready; " +
    "the operator can run it themselves or re-run " +
    "with RECKON_ALLOW_OUTBOUND=1 if delegation of this step is intended."
  );
}
