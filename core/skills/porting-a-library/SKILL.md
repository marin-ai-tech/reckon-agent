---
name: porting-a-library
description: Migrate a library from one language to another with the source tree as the oracle — enumerate its public surface, port against a coverage map the engine verifies, and prove the wire contract rather than claiming it.
---

# Porting a library (source-as-oracle migration)

A port is done when the **target accounts for every public symbol of the source**, not when the target's own
tests pass. A green gate proves the target is self-consistent; it says nothing about coverage. This skill is the
workflow the engine's `--method port` machinery enforces — the engine derives the same surface mechanically and
holds the finish against it.

## When to use

The task names a source language and a target language ("migrate the Java client to Go", "перепиши на Rust").
If there is no language pair — "port the FAISS library into our project" — use research-first instead: that is
fetching a reference, not migrating one.

## The workflow

1. **Enumerate first** — [workflows/enumerate-the-surface.md](workflows/enumerate-the-surface.md).
   Read every source file the brief names, in full, before generating target code. List the public operations.
2. **Port against the map** — [workflows/port-with-the-map.md](workflows/port-with-the-map.md).
   Work down the list. Renames are declarations, not silence: `PORT-MAP: <source> -> <target>`,
   `PORT-SKIP: <symbol> — <reason>`. The engine verifies a PORT-MAP target exists.
3. **Prove the contract** — [workflows/prove-the-contract.md](workflows/prove-the-contract.md).
   The wire contract is the deliverable: paths, query serialization (including null/empty semantics), headers,
   status codes, streaming/error splits, date formats. Pin each with target-native tests.

## What honest completion looks like

- `.reckon/migration-map.json` with every row `ported` or `skipped` (with a reason) — none `missing`.
- The footer's `Port coverage: N/N ported` line, and no unmatched contract literals.
- A gate (`go test ./...`, `cargo test`, …) that is green **and** a map that is full. Either alone is half a proof.
