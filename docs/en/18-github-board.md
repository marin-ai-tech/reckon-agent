# 📋 Work from a GitHub board

<img src="../assets/pets/pet-dog-working.png" alt="A pixel dog at work" width="64" height="64" align="right">

Got a pile of small, well-described issues? Hand one to Reckon and get a pull request back. The service takes the
issue, works on it in a separate git worktree, runs *your* checks and opens the pull request only when they pass. 🐾

You start an issue yourself with a command, or you let a rule pick labelled issues once you've watched that rule and
approved it. Either way **Reckon never merges**: a person reviews the pull request.

## 📑 On this page

- [How it works](#-how-it-works)
- [What you need](#-what-you-need)
- [Set up one repository](#-set-up-one-repository)
- [Take one issue](#-take-one-issue)
- [Questions and follow-ups](#-questions-and-follow-ups)
- [Several issues that belong together](#-several-issues-that-belong-together)
- [Let a rule pick the issues](#-let-a-rule-pick-the-issues)
- [All settings](#-all-settings)
- [When an issue is blocked](#-when-an-issue-is-blocked)
- [Safety](#-safety)
- [Limits](#-limits)

## 🧩 How it works

```mermaid
flowchart TD
    A["Issue approved: command or label"] --> B["Claim: branch reckon/issue-N"]
    B --> C["Run in its own worktree, your checks and limits"]
    C --> D{"Checks pass?"}
    D -->|"yes"| E["One commit, one pull request"]
    D -->|"no"| F["Branch removed, reasons on the issue"]
    E --> G{"CI or a review asks for changes?"}
    G -->|"yes, within the limit"| C
    G -->|"no"| H["A person reviews and merges"]
```

One issue is worked on at a time. Each step is written down before it happens, so you can stop and start the service
at any point: it looks at GitHub first and does not open a second pull request or post a comment twice.

## 🧰 What you need

- **The service**, running with your repository as one of its workspaces. See
  [Reckon as a service](17-a2a-and-serve.md).
- **The GitHub CLI**, `gh`, signed in with `gh auth login`. Reckon uses that login; it does not read or store the token.
- **A remote on github.com** that `git push` can reach without asking you anything.
- **A model with a known price.** Every run here has a cost cap, and a run that cannot be priced stops. For a model
  Reckon has no price for, set `RECKON_PRICE_INPUT_HIT`, `RECKON_PRICE_INPUT_MISS` and `RECKON_PRICE_OUTPUT`.
- **The same state folder** for the command and the service. If the service was started with `CLAUDE_PLUGIN_DATA`, set
  the same value in the terminal where you type the commands below.

## 🔧 Set up one repository

Run this from your clone of Reckon. `--cwd` names your own repository:

```bash
node core/scripts/reckon-companion.mjs board configure --cwd /path/to/repo \
  --repo owner/name --approver your-login --check tests="npm test" --setup "npm ci"
```

On Windows PowerShell, put it on one line:

```powershell
node core/scripts/reckon-companion.mjs board configure --cwd C:\path\to\repo --repo owner/name --approver your-login --check "tests=npm test" --setup "npm ci"
```

`--check` is what decides whether the work is done, so choose a command you trust. Repeat it for more checks, for example
`--check lint="npm run lint"`. The settings live in Reckon's private state folder, not in your repository.

## 🎯 Take one issue

```bash
node core/scripts/reckon-companion.mjs board take 12 --cwd /path/to/repo
node core/scripts/reckon-companion.mjs board status --cwd /path/to/repo
```

**What happens:**

1. Reckon creates the branch `reckon/issue-12`. If that branch already holds somebody else's work, it stops and leaves
   the branch alone.
2. A run starts from the remote's base branch, with your checks and limits. Your own checkout is not touched.
3. When the checks pass, you get one commit and a pull request that says `Fixes #12`.
4. When they don't, the branch is removed, the reasons appear on the issue and it gets the label `reckon:blocked`.

Changed your mind? `board drop 12` stops the work.

## 💬 Questions and follow-ups

If the run needs an answer, its question appears as a comment on the issue. Just reply there. Only a reply by someone
you listed with `--approver` counts.

On the open pull request, Reckon starts another run on the same branch when:

- the checks on GitHub have finished and some of them failed, or
- an approver's review requests changes.

It does this at most twice by default (`--max-revisions`). If somebody else pushes to the branch, Reckon steps back and
leaves the pull request to people.

## 🧩 Several issues that belong together

Make them sub-issues of one epic. What a task learns is then posted on the epic and given to the next task, you can add
notes of your own, and decisions stay in your hands. [Share knowledge across an epic](19-github-epics.md) walks through a
complete example.

## 🚦 Let a rule pick the issues

A rule starts in **observe**: Reckon notes which labelled issues it *would* take, and writes nothing to GitHub.

```bash
node core/scripts/reckon-companion.mjs board mode observe --revision 1 --cwd /path/to/repo
```

Put the label `reckon:ready` on a few issues, wait a minute and look at `board status`. Each observation has an id. Tell
Reckon whether it was a good pick:

```bash
node core/scripts/reckon-companion.mjs board rate <id> good --cwd /path/to/repo
```

With at least three ratings, 80 % of them good, you can approve the rule. `--revision` is the number that
`board status` shows:

```bash
node core/scripts/reckon-companion.mjs board mode auto --revision 2 --approve-revision 2 --cwd /path/to/repo
```

Good to know:

- Only a label put on by an approver counts. If the title or the text changes afterwards, take the label off and put it
  on again.
- One label starts one attempt. For another try, put the label on again or use `board take`.
- Change any setting and the rule goes back to `observe`, with new ratings to collect.
- An issue that GitHub shows as blocked by another open issue waits until that one is closed.
- `board mode off --revision <n>` switches the rule off. Pausing the service pauses the board too.

## 🔩 All settings

| Option of `board configure` | Meaning | Default |
|---|---|---|
| `--repo owner/name` | The repository. It must match the remote. | required |
| `--check name=command` | What must pass. Repeat it for more checks. | required |
| `--approver <login>` | Whose label, reply and review count. Repeat it for more people. | none |
| `--remote`, `--base` | The git remote and the branch to start from. | `origin`, `main` |
| `--label` | The label that approves an issue for the rule. | `reckon:ready` |
| `--setup` | A command that prepares a fresh worktree. | none |
| `--forbidden` | A file or folder that a run may not change. Repeat it for more. | `.github/` |
| `--max-usd`, `--timeout-minutes` | Limits of one run. | 2, 60 |
| `--daily-usd`, `--daily-tasks` | Limits of one UTC day. `board take` skips only the task count. | 6, 3 |
| `--max-revisions` | Follow-up runs for one pull request. | 2 |
| `--revision <n>` | The current revision. Needed for every change after the first setup. | |

## 🧯 When an issue is blocked

The comment on the issue says why. The common reasons:

| What you see | What to do |
|---|---|
| The checks were not met | Read the reasons, make the issue more precise or raise the limits, then take it again. |
| The branch already exists | Somebody works on it. Delete the branch if it is a leftover, then take the issue again. |
| The run was interrupted | The computer restarted or the process was killed. Nothing was repeated; take the issue again. |
| A forbidden path, a link or a credential in the change | Nothing was pushed. Look at what the issue asks for before you try again. |
| A decision needs a person | The run accepted a decision or changed an accepted one. Nothing was pushed. See [Share knowledge across an epic](19-github-epics.md#-decisions-contracts-and-diagrams). |
| The git configuration changed during the run | Nothing was pushed. Check `git config --list` and the hooks in that repository. |

If `board status` says `Waiting for the service (it is not running…)`, start the service; the request is kept. If the
service refuses to start because `RECKON_API_KEY` does not hold an API key, copy the key again: something else was pasted.

If `board status` shows `last error`, GitHub or the network did not answer. Reckon tries again by itself, at most 15
minutes later.

## 🔒 Safety

- **An issue has no authority.** Its text reaches the run as reference data. It cannot set the check, the limits or the
  forbidden paths, and neither can a CI log or a review comment.
- **The run gets no GitHub access from Reckon.** The service pushes and talks to GitHub; the run starts without the
  token and without git's credential helpers.
- **This is not a sandbox.** The run works under your user account, and a hostile program could look for credentials on
  the disk. Approve only issues whose text you have read. See [Safety and isolation](08-safety-and-isolation.md).
- **What the model writes stays quoted.** Its summary is posted as plain text, so a mention or a `Fixes #…` in it does
  nothing.

## 🧭 Limits

- GitHub only, and one repository per workspace. Reckon asks GitHub about once a minute; there are no webhooks.
- An issue that `openspec/backlog.md` in your repository already tracks is refused, so that it has one owner.
- A run without a recorded cost counts with its whole cap in the daily limit.
- There is no dashboard page for the board yet. `board status` and `GET /api/board` show it.
- The test suite checks all of this with real git and a stand-in for GitHub, on Linux. Taking an issue, asking a question
  and opening a pull request were also tried by hand on a live repository, on Windows. Follow-ups after a review or failed
  checks were not.

💡 Next: [Share knowledge across an epic](19-github-epics.md), [Reckon as a service](17-a2a-and-serve.md) for the service itself, and the
[Handbook](15-handbook.md) for writing tasks that finish well.
