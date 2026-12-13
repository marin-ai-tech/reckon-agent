# Security Policy

## Reporting a vulnerability

Report security issues privately to **dante@marin-ai.tech**. Do not open a public issue for anything that could put
users at risk.

Include, where possible:

- a description of the issue and its impact;
- the Reckon version (`package.json`);
- steps to reproduce or a proof of concept.

We aim to acknowledge a report within a few business days and to agree a fix and disclosure timeline with you.

## Scope

Reckon runs a model as an agent that can read and change files and run commands on your machine. By default it is not
a sandbox: its safeguards are a command policy, guards against destructive version-control and file operations, a
write-truncation guard and a read-only mode. `RECKON_ISOLATION=required` runs project commands inside an operating
system boundary on Linux (see [docs/en](docs/en/)). Reports about gaps in these guards, command injection, secret
leakage (an API key reaching logs, files or model context) or path escapes are in scope.
