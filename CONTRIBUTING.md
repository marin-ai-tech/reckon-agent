# Contributing

Thank you for helping improve Reckon.

1. **License agreement first.** Reckon is dual-licensed (see [LICENSE](LICENSE) and
   [COMMERCIAL-LICENSE.md](COMMERCIAL-LICENSE.md)). Every contribution must be covered by the
   [Contributor License Agreement](CLA.md). Accept it in your pull request description; pull requests without it
   cannot be merged.
2. **Development.** Node.js 18.18 or newer. The engine has no npm dependencies and no build step.
   ```bash
   npm test            # the deterministic suite: no network, no API key, no cost
   ```
   The live end-to-end suites (`npm run test:e2e`) call the real provider, take minutes and cost money. They run
   only when `RECKON_E2E=1` and `RECKON_API_KEY` are both set.
3. **Versions.** Bump with `npm run bump-version <version>` and check with `npm run check-version`. Add a
   [CHANGELOG.md](CHANGELOG.md) entry for every user-facing change, and a bullet for it in each port guide
   (`ports/<name>/DOCS.md`).
4. **Shared port files.** The engine locator and the MCP server in `core/port-kit/` are canonical; the ports ship
   generated copies. Edit the canonical file, then run `node core/port-kit/sync.mjs`. A drifted copy fails the suite.
5. **Tests and quotas.** Each test file is admitted in `core/tests/test-quotas.json` with its category, case count,
   time budget and a fingerprint. A new or changed test file needs its admission updated in the same pull request.
6. **Policy rules carry their examples.** A command-policy rule declares what it must catch (`match`) and what it
   must leave alone (`notMatch`); `policy-rules.test.mjs` runs both. Do not add a pattern without both.
7. **Style.** No formatter: match the surrounding code (2-space indent, double quotes, semicolons, LF line endings,
   a final newline; see `.editorconfig`). Every `.mjs` file under `core/` starts with
   `// SPDX-License-Identifier: AGPL-3.0-or-later` after the shebang, if any.
8. **Notices.** Keep the `Required Notice:` line in [NOTICE.md](NOTICE.md), the Apache-2.0 attribution and the
   license headers.

## Reporting bugs and security issues

Open an issue for ordinary bugs. For anything security-sensitive, follow [SECURITY.md](SECURITY.md) and write to
dante@marin-ai.tech instead.
