<!-- bb-project-folders:agents:start -->
# Section Context

- Follow the root `BB-сервис` standards: Structured Modules (Technical Layer), `test-bench` 3-OS verification, GitHub-only production installs, and English system docs.
- Read `.ai-factory/DESCRIPTION.md`, `.ai-factory/ARCHITECTURE.md`, and `.ai-factory/rules/base.md` before changing code.
- Store chat outputs in `.bb/chats/<thread-id>/` (`artifacts/`, `notes/`, `tmp/`); never edit `thread.json` or `history/`.
<!-- bb-project-folders:agents:end -->

# AGENTS.md

> Project map for AI agents. Keep this file factual and update it when the project structure changes significantly.

## Project Overview

`bb-plugin-env-catalog` is an encrypted BB credential catalog: API keys, FTP/FTPS/SFTP accounts, SSH keys, and site logins stored in SQLite (AES-256-GCM) with agent tools, masked in-thread requests, a CLI, a navigation page, and a secret-free issuance journal. Details: [.ai-factory/DESCRIPTION.md](.ai-factory/DESCRIPTION.md).

## Tech Stack

- **Programming language:** TypeScript (ESM, strict) + React 19 JSX
- **Framework:** BB Plugin SDK `@get-bb/plugin-sdk` `0.6.216` (server, app, storage, tools, CLI, realtime)
- **Database:** SQLite via `bb.storage.database()` (`better-sqlite3`)
- **Crypto:** `node:crypto` AES-256-GCM with `<dataDir>/plugins/env-catalog/master.key`
- **Testing:** Node built-in test runner (`node --test` + `--experimental-strip-types`)

## Project Structure

```text
bb-plugin-env-catalog/
├── server.ts            # BB server entry: crypto, SQLite, rpcContract, agent tools, CLI, realtime
├── app.tsx              # BB app entry: EnvCatalogPage + EnvCatalogRequestInteraction
├── contracts.ts         # Request renderer ID and Zod schemas
├── kinds.ts             # Pure credential kinds (secret/ftp/ssh/login), packing, masking
├── i18n.ts              # EN/RU UI dictionary
├── lib/                 # Journal store, page lock, tests (*.test.ts), ts-resolve.mjs, UI utils
├── components/ui/       # Radix/BB UI primitives
├── hooks/               # UI hooks
├── skills/env-catalog/  # Bundled agent skill (package.json → bb.skills)
├── docs/                # Architecture, API, data model, gotchas, decisions, consumers, features/
├── assets/              # Plugin icon
├── .ai-factory/         # AI Factory context: DESCRIPTION, ARCHITECTURE, rules, config
└── src/modules/         # (target) new Structured Modules code — created when first needed
```

## Key Entry Points

| File | Purpose |
|------|---------|
| `server.ts` | Server entry: `master.key` crypto, SQLite schema, `rpcContract`, 5 agent tools, `bb env-catalog` CLI, realtime events |
| `app.tsx` | React UI: `EnvCatalogPage` navigation page and `EnvCatalogRequestInteraction` masked request form |
| `contracts.ts` | Shared pending-interaction renderer ID and Zod schemas |
| `kinds.ts` | Credential kinds, validation, packing/unpacking, masking, `MAX_SECRET_BYTES` |
| `lib/journal.ts` | SQLite issuance journal store (`JOURNAL_MIGRATIONS`, `createJournalStore`) |
| `lib/ui-lock.ts` | Optional page PIN/password: scrypt hash, unlock sessions, attempt lockout (`UI_LOCK_MIGRATIONS`, `createUiLock`) |
| `skills/env-catalog/SKILL.md` | Bundled agent usage skill |
| `package.json` | BB manifest (`bb.server`, `bb.app`, `bb.skills`), scripts, engines |

## Verification Commands

```sh
npm run typecheck    # tsc --noEmit (excludes lib/*.test.ts)
npm test             # node --experimental-strip-types --import ./lib/ts-resolve.mjs --test lib/*.test.ts
npm run build        # bb plugin build
npm run check        # typecheck + test + build
test-bench .         # 3-OS clean-slate bench (Linux/macOS/Windows) on the pushed commit
```

Production installs on the live BB hub come from GitHub only (`bb plugin install git:https://github.com/VKirill/bb-plugin-env-catalog.git@<tag>` or the `bb-community` entry); never leave a local `path:` install there.

## Documentation

| Document | Path | Description |
|----------|------|-------------|
| README | [README.md](README.md) | Overview and quick start |
| Docs index | [docs/index.md](docs/index.md) | Entry point to all reference docs |
| Architecture notes | [docs/architecture.md](docs/architecture.md) | Runtime design, crypto, storage |
| API | [docs/api.md](docs/api.md) | RPC, agent tools, CLI reference |
| Data model | [docs/data-model.md](docs/data-model.md) | SQLite tables and payload formats |
| Gotchas | [docs/gotchas.md](docs/gotchas.md) | Known pitfalls |
| Consumers | [docs/consumers.md](docs/consumers.md) | Plugins/skills depending on this plugin's contracts |
| Project / overview | [PROJECT.md](PROJECT.md), [PLUGIN_OVERVIEW.md](PLUGIN_OVERVIEW.md) | Product summary |

## AI Context Files

| File | Purpose |
|------|---------|
| AGENTS.md | This file — project structure map and agent rules |
| [.ai-factory/DESCRIPTION.md](.ai-factory/DESCRIPTION.md) | Project specification and tech stack |
| [.ai-factory/ARCHITECTURE.md](.ai-factory/ARCHITECTURE.md) | Architecture decisions: Structured Modules (Technical Layer), gradual migration |
| [.ai-factory/rules/base.md](.ai-factory/rules/base.md) | Detected coding conventions and security invariants |
| CLAUDE.md | Claude Code entry: imports AGENTS.md + GitNexus block |

## Agent Rules

- Never combine shell commands with `&&`, `||`, or `;` — execute each command as a separate call.
  - Wrong: `git checkout main && git pull`
  - Right: First `git checkout main`, then `git pull origin main`
- **Master key guard:** if `master.key` exists and is not exactly 32 bytes, startup fails closed with `MasterKeyError` and leaves the file untouched — never overwrite it silently. Restore the matching key from backup or remove the file intentionally, knowing old ciphertext becomes undecryptable.
- **Journal privacy:** journal entries must never contain secret values, passwords, or private keys (enforced by `lib/server-access.test.ts`).
- **Name validation skew:** request schemas (`contracts.ts`) require `^[A-Za-z_][A-Za-z0-9_]*$`, while `env_save` only trims non-empty names — prefer valid env-var names everywhere.
- **`.env` vs JSON transfer:** `.env` flattens `ftp`/`ssh`/`login` to `secret`; JSON preserves structure. Export output contains plaintext.
- **Thread requirement:** `env_request` and `bb env-catalog request` require an active BB thread.
- **Downstream consumers:** keep `env_get_value` RPC, `env_get` tool, and `bb env-catalog get NAME --raw` backwards-compatible.
- Never take manual SQLite dumps (`.backup`, `VACUUM INTO`, cold copies) unless explicitly requested.

<!-- gitnexus:start -->
# GitNexus — Code Intelligence

This project is indexed by GitNexus as **bb-plugin-env-catalog** (950 symbols, 1774 relationships, 84 execution flows).

> Index stale? Run `node .gitnexus/run.cjs analyze --index-only` from the project root — it auto-selects an available runner. No `.gitnexus/run.cjs` yet? Bootstrap with `npx`, `bunx`, or `pnpm dlx` — e.g. `bunx gitnexus@latest analyze` (npm 11 npx crash; #1939).

## Always Do

- **MUST run impact before editing.** Use `impact({target: "symbolName", direction: "upstream"})` or `node .gitnexus/run.cjs impact "symbolName" --direction upstream --repo .`; report callers, processes, and risk. Never substitute grep for graph analysis.
- **MUST analyze graph changes before committing.** Use `detect_changes({scope: "all"})` (MCP) or `node .gitnexus/run.cjs detect-changes --scope all --repo .` (CLI fallback). `partial: true` or `truncated: true` is not a clean check — a zero means unseen, not unaffected; re-run it. For regression review: `detect_changes({scope: "compare", base_ref: "main"})` or `node .gitnexus/run.cjs detect-changes --scope compare --base-ref "main" --repo .`.
- MUST warn on HIGH/CRITICAL `risk` pre-edit; never use `riskSharedAxes` to waive a HIGH/CRITICAL `risk` warning. Compare File/symbol: MCP File omits axes; Graph-RAG expands File.
- **MUST treat `risk: UNKNOWN` as unresolved, not as low.** An empty caller set is not evidence the symbol is unused — it can also mean the callers are not resolvable by the index (plain-object property access, dynamic dispatch, cross-language calls). `impact` pairs `UNKNOWN` with a `riskNote` saying so. Confirm with a text search before treating the symbol as safe to change or delete; do not proceed on the strength of a zero.
- **MUST use `query({search_query: "concept"})` for concepts/flows, `context({name: "symbolName"})` for a named symbol, or `impact` for blast radius, on read-only callers, dependencies, imports, or execution flow.** Graph first; text search only for empty/`UNKNOWN`/literals.
- For security review, `explain({target: "fileOrSymbol"})` lists taint findings (source→sink flows; needs `analyze --pdg`).

## Never Do

- NEVER edit a function, class, or method before MCP/CLI impact analysis.
- NEVER ignore HIGH or CRITICAL risk warnings from impact analysis, and never read `UNKNOWN` as an all-clear — it means the walk could not answer, which is the one verdict that requires confirming by other means.
- NEVER rename symbols with find-and-replace — use `rename` which understands the call graph.
- NEVER commit before MCP/CLI graph change analysis.

## Resources

| Resource | Use for |
| --- | --- |
| `gitnexus://repo/bb-plugin-env-catalog/context` | Codebase overview, check index freshness |
| `gitnexus://repo/bb-plugin-env-catalog/clusters` | All functional areas |
| `gitnexus://repo/bb-plugin-env-catalog/processes` | All execution flows |
| `gitnexus://repo/bb-plugin-env-catalog/process/{name}` | Step-by-step execution trace |

## CLI

| Task | Read this skill file |
| --- | --- |
| Understand architecture / "How does X work?" | `.claude/skills/gitnexus-exploring/SKILL.md` |
| Blast radius / "What breaks if I change X?" | `.claude/skills/gitnexus-impact-analysis/SKILL.md` |
| Trace bugs / "Why is X failing?" | `.claude/skills/gitnexus-debugging/SKILL.md` |
| Rename / extract / split / refactor | `.claude/skills/gitnexus-refactoring/SKILL.md` |
| Tools, resources, schema reference | `.claude/skills/gitnexus-guide/SKILL.md` |
| Index, status, clean, wiki CLI commands | `.claude/skills/gitnexus-cli/SKILL.md` |

<!-- gitnexus:end -->
