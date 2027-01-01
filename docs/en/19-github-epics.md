# 🧩 Share knowledge across an epic

<img src="../assets/pets/pet-cat-idle.png" alt="A pixel cat with something to say" width="64" height="64" align="right">

Big jobs rarely fit into one issue. Split the job into an **epic** with sub-issues, and Reckon carries what one task
learned over to the next: how the dates are written, what an API returns, which approach already failed. All of it lives
on GitHub, where you can read it, correct it and add to it. 🐾

There is nothing to switch on. You need a working [GitHub board](18-github-board.md) and an issue that has a parent.

## 📑 On this page

- [Who does what](#-who-does-what)
- [Where things are kept](#-where-things-are-kept)
- [A worked example, step by step](#-a-worked-example-step-by-step)
- [Plan an epic](#-plan-an-epic)
- [Findings](#-findings)
- [Write a finding yourself](#-write-a-finding-yourself)
- [Large results](#-large-results)
- [Decisions, contracts and diagrams](#-decisions-contracts-and-diagrams)
- [When something goes wrong](#-when-something-goes-wrong)
- [Good to know](#-good-to-know)

## 👥 Who does what

- **You** write the issues, answer questions, review and merge.
- **The service** is the only one that talks to GitHub. It reads issues, posts comments and opens pull requests.
- **The run** (the model) gets files and leaves files. It has no access to GitHub from Reckon.

```mermaid
sequenceDiagram
    participant Y as You
    participant G as GitHub
    participant S as Reckon service
    participant R as Run
    Y->>G: epic with two sub-issues
    Y->>S: board take 2
    S->>G: claim the issue
    S->>R: issue text and findings so far
    R-->>S: code, tests and a finding
    S->>S: your checks pass
    S->>G: pull request, finding on the epic
    Y->>G: review and merge
    Y->>S: board take 3
    S->>R: issue text and the finding of task 2
```

## 🗂 Where things are kept

| What | Where | Who confirms it |
|---|---|---|
| Progress, questions, reasons for a stop | comments on the task's issue | |
| Findings: short things the next task should know | comments on the epic's issue | nobody, they are notes to check |
| Large results, such as a table or a measurement | commits on the branch `reckon/data/epic-<n>` | nobody |
| Decisions, API contracts, diagrams | files in the pull request | you, by accepting and merging |

## 🎬 A worked example, step by step

A shop has an orders export that nobody documented, and wants a report by month.

1. **You plan.** Issue 1 is the epic, "Monthly report". Its sub-issues are issue 2, "Read the export", and issue 3,
   "Report by month". Issue 3 is marked as blocked by issue 2.
2. **You start.** `board take 2`. The service creates the branch `reckon/issue-2` and says on the issue that it has
   started.
3. **The run works.** It reads the file and finds out that dates are day first and amounts are in cents. It writes the
   code and the tests.
4. **The service checks and delivers.** `npm test` passes, so it opens a pull request with `Fixes #2`.
5. **The finding is shared.** This comment appears on the epic:

   > 🦉 **fact** · #2 · 8900633… · `src/orders.js`
   >
   > Dates are DD.MM.YYYY and the amount column holds whole cents (12550 = 125.50).

6. **You review and merge.** GitHub closes issue 2.
7. **You start the next one.** `board take 3`. This run gets the finding, with a note that the file has not changed since.
8. **The run asks.** The issue does not say whether the report is one text or a list. The question appears on issue 3, you
   reply there, and the run goes on.
9. **You merge the second pull request.** The report is ready.

Comments by people you didn't list as approvers never become findings.

## 🧭 Plan an epic

1. Create the epic as an ordinary issue that says what the whole job is for.
2. Add the tasks to it as GitHub **sub-issues**, in the same repository.
3. Where the order matters, mark a task as **blocked by** the one it needs. The label rule waits until the blocker is
   closed. `board take` doesn't wait, because you asked for that issue yourself.
4. Keep each task small, with a check that proves it. If the next task depends on what this one learns, say so in the
   issue.

## 💡 Findings

A run may leave up to five findings of up to 600 characters. The types are:

| Type | For example |
|---|---|
| `fact` | The API returns dates in UTC. |
| `decision` | Amounts stay in cents until they are printed. |
| `risk` | The import takes four minutes on the full file. |
| `contract` | `readOrders` returns `{ id, date, customer, cents }`. |

- The next run gets them newest first, up to 8 KB, as reference data and not as orders.
- A finding about a file is compared with the file as it is now. If it changed, the run sees `OUTDATED?` beside it.
- A newer finding can replace an older one. Nothing is deleted, so the history stays readable.
- The run decides whether it has anything worth passing on, so some tasks leave none.

## ✍️ Write a finding yourself

Comment on the **epic's** issue. Start with `/note` and a type; an issue number is optional:

```text
/note decision #3
The report uses the time zone of the shop, not UTC.
```

To correct an earlier finding, add `replaces` and its number. That is the number at the end of the comment's link
(`#issuecomment-2841`):

```text
/note fact #2 replaces 2841
Amounts are in cents only since 2024. Older files use euros.
```

This works for people listed with `--approver`. A run can replace what another run wrote, but never what you wrote.

## 📦 Large results

A table or a measurement doesn't belong in a comment. The service commits such files to the branch
`reckon/data/epic-<n>`, and the finding names the commit and the path:

```bash
git fetch origin reckon/data/epic-1
git show <commit>:issue-2/run-1-0/times.csv
```

The branch only grows, so an old link keeps working. One run may add up to 20 files and 8 MB. Links and anything that
looks like a credential are refused; the pull request then says that the data was not kept.

## 🏛 Decisions, contracts and diagrams

Some knowledge should outlive the epic. A run may propose it as a file in its pull request:

- a decision in `docs/decisions/0007-short-name.md`
- an API contract in `docs/contracts/short-name.md`
- a diagram in `docs/diagrams/short-name.md`, with one Mermaid block

A proposed decision starts like this:

```markdown
---
status: proposed
author: reckon
author_kind: agent
---
# Store all times in UTC

## Context
## Decision
## Consequences
```

**To accept it**, change the status to `accepted`, add `accepted_by: Your Name` and merge. From then on every board run
in the repository is told to follow it, with or without an epic. Files that are still `proposed` are not passed on.
Diagrams have no status: merging one is enough.

**A run cannot accept its own proposal.** If it sets `accepted`, or changes a decision or contract that you already
accepted, nothing is delivered.

## 🧯 When something goes wrong

| What you see | What it means |
|---|---|
| A `risk` on the epic: "An attempt at this issue did not finish" | The next run will see why it failed. If the reason no longer applies, replace it with a `/note`. |
| "Its findings no longer hold" | You closed the pull request without merging, so what it taught is withdrawn. |
| "Only a person may do that" | The run accepted or changed an accepted decision. Look at the issue's wording, then take it again. |
| "findings were left out" in the pull request | Some findings had the wrong shape, or there were more than five. |
| The rule records `waits-for-another-issue` | The issue is blocked by one that is still open. |

## 📝 Good to know

- In a public repository everybody can read the findings and the data branch. Credentials that Reckon recognises are
  removed, but don't put confidential work into a public epic.
- The parent must be in the same repository. An epic elsewhere is ignored.
- One issue is worked on at a time, so tasks learn from finished tasks and don't talk while they run.
- A task that changes no file is not delivered, and its findings are not kept. Pure research doesn't fit here yet.
- Sharing a finding with the next task was tried by hand on a live repository. The data branch and proposed decisions are
  covered by the test suite with real git and a stand-in for GitHub.

💡 Back to [Work from a GitHub board](18-github-board.md) for the setup, the label rule and the limits.
