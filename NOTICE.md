# Notices

Required Notice: Copyright (c) 2026 marin-ai technologies (https://github.com/marin-ai-tech/reckon-agent)

Reckon is dual-licensed: the GNU Affero General Public License v3.0 or later ([LICENSE](LICENSE)) or a commercial
license ([COMMERCIAL-LICENSE.md](COMMERCIAL-LICENSE.md)). You may use it under either.

## OpenAI Codex plugin for Claude Code (Apache License 2.0)

Reckon is, in part, a port of the structure of the OpenAI Codex plugin for Claude Code (Copyright 2026 OpenAI),
licensed under the Apache License, Version 2.0. Those portions remain available under Apache-2.0; the license text is
in [LICENSE-APACHE-2.0](LICENSE-APACHE-2.0). The original Apache-2.0 grant on the upstream work is preserved and is not
revoked by the licensing of this combined work. Per Apache-2.0 section 4, modified files carry notices of the changes
made.

## Ideas reimplemented without code (MIT-licensed projects)

These features were designed from ideas, not code, in MIT-licensed projects and reimplemented from scratch. No source
code from these projects is included.

- Cost-ledger and reasoning-token accounting: `evlar/chutes-cursor-agent`.
- Review quote integrity, the critic panel, gap-fetch re-anchoring, patch-only mode, the canonical-task pin, queryable
  memory and tier presets: `jordan-gibbs/hyperresearch`.
- The formal-logic review lens and the classical-fallacy checklists: the Chelpanov fallacy catalogue in
  `EvilFreelancer/logika`.

## Bundled skills

`core/skills/bug-fix-protocol` is vendored from CodeAlive-AI under the MIT License (Copyright (c) 2026
CodeAlive-AI); the full text is in [core/skills/bug-fix-protocol/LICENSE](core/skills/bug-fix-protocol/LICENSE).

## Runtime dependencies

None. The engine is plain ES modules with no npm dependencies.

## Trademarks

Not affiliated with or endorsed by OpenAI, Anthropic, DeepSeek or the OpenCode project.
