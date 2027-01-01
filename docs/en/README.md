# 📚 Reckon documentation

<img src="../assets/pets/pet-owl-idle.png" alt="A pixel owl, your guide to the docs" width="64" height="64" align="right">

Welcome! 👋 New here? Start with the overview and the install page. The feature list shows everything Reckon does
on one page. Each guide explains one part of the engine. The reference pages cover the repository layout, the
host-specific setup for Codex CLI and OpenCode, and the sources the design drew on.

Tip: once you've installed Reckon, the [first test](../../README.md#-first-test) takes about a minute and shows the
whole loop. 🧪

## 🌱 Start here

- [Overview](01-overview.md) — what Reckon is, why it is built this way, using it in a swarm, how a run ends, and when to delegate.
- [Install](02-install.md) — the API key on Windows, macOS and Linux, and the three hosts.
- [First test](../../README.md#-first-test) and [Build from source](../../README.md#-build-from-source) — a quick
  check that the loop works, and building the host archives from a clone.
- [Commands](03-commands.md) — the `/reckon:*` commands and their Codex and OpenCode equivalents.
- [Features](12-features.md) — every feature with how to use it, the ports, the release it arrived in and its status.

## 📘 User guide, Handbook and Cookbook

- [User guide](14-user-guide.md) — a day with Reckon, step by step: start a run, watch and steer it, read the verdict.
- [Handbook](15-handbook.md) — the core ideas, good habits, cost, safety, CI, troubleshooting and FAQ.
- [Cookbook](16-cookbook.md) — copy-paste recipes for everyday jobs, from a failing test to a review before a PR.
- [Reckon as a service](17-a2a-and-serve.md) — `serve`: another agent sends tasks over A2A, a dashboard and a tray pet
  show how runs are going, and it can start at logon.
- [Work from a GitHub board](18-github-board.md) — the service takes an issue, runs your checks and opens a pull
  request, by command or by a rule you approved.
- [Share knowledge across an epic](19-github-epics.md) — tasks of one epic pass on what they learn through GitHub, with a
  worked example.

## 🧭 Guides

- [Gates and methods](04-gates-and-methods.md) — exit gates, methodologies, tiers, auto-configuration and
  orchestration, with examples.
- [Models and editing](05-models-and-editing.md) — models, thinking and effort, how the agent finds and edits code,
  and cost.
- [Memory and skills](06-memory-and-skills.md) — project memory, learned skills, Agent Skills and project rules.
- [Configuration](07-configuration.md) — the `RECKON_*` environment variables by topic.
- [Safety and isolation](08-safety-and-isolation.md) — the guards, project trust, OS isolation and what they do
  not cover.

## 📖 Reference

- [Architecture](09-architecture.md) — the repository layout, the shared port kit and where state is stored.
- [Codex CLI](10-codex.md) — setup, the MCP tools and troubleshooting.
- [OpenCode](11-opencode.md) — setup, commands, the subagent and troubleshooting.
- [References](13-references.md) — the papers, specifications, projects and articles the design drew on, and what
  each contributed.

## 📁 Project files

- [README](../../README.md) — the short introduction.
- [Changelog](../../CHANGELOG.md) — what changed in each release.
- [Contributing](../../CONTRIBUTING.md), [Security policy](../../SECURITY.md), [Privacy](../../PRIVACY.md).
- [License](../../LICENSE), [Commercial license](../../COMMERCIAL-LICENSE.md), [Notice](../../NOTICE.md),
  [Contributor License Agreement](../../CLA.md).
