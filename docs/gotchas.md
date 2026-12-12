---
title: Env Catalog Gotchas
type: gotchas
created: 2026-09-27
updated: 2026-10-01
status: active
confidence: high
tags: [gotchas, credentials, data-integrity]
sources:
  - server.ts
  - kinds.ts
  - contracts.ts
  - app.tsx
---

# Env Catalog Gotchas

TL;DR: Credential handling has sharp edges around a fail-closed master key, `.env` round trips, path-specific name validation, and exports containing plaintext (`src/modules/catalog/server/repositories/master-key.ts`, `server.ts`, `kinds.ts`).

## Critical

### A malformed-length master key stops startup; it is never replaced

**Problem:** If `master.key` exists but is not exactly 32 bytes, startup logs the path and length and throws `MasterKeyError` without touching the file (`src/modules/catalog/server/repositories/master-key.ts`). The same happens when the path is not a regular file (a directory, named pipe, socket or device): the file is opened without blocking and its type and size are checked on the open descriptor before any key bytes are read, so a named pipe cannot hang startup.

**Risk:** The plugin stays down until an operator restores the matching 32-byte key. A silent replacement would be worse: existing AES-GCM ciphertext could never be decrypted with the new key.

**Workaround:** Preserve the valid key file with the catalog database; restore the matching key before starting the plugin. Remove a wrong-length file only intentionally, knowing all records encrypted with it become unreadable without the original key.

**Key replacement checklist:** with the plugin stopped, also look for leftover `.master.key.*.tmp` files in `<dataDir>/plugins/env-catalog/`. Key creation writes the key to such a temp file and links it to `master.key`; if the process crashed right after the link, the temp name is a second link to the same key and keeps it readable after `master.key` is removed or replaced. Move any such file to the Trash together with the retired key.

### Export output contains decrypted credentials

**Problem:** Both export formats decrypt ordinary entries before serialization. Strict and protected entries are excluded, so exports are not full backups.

**Risk:** Redirected files, copied text, or logs can expose plaintext secret values.

**Workaround:** Handle exported content as secret material and restrict its storage and access.

## High

### `.env` export and import do not preserve structured records

**Problem:** `.env` export writes structured access as a packed JSON value; `.env` import saves each assignment as a plain secret and does not unpack that JSON (`server.ts:388-405`, `server.ts:442-485`).

**Risk:** An FTP, SSH, or login record round-tripped through `.env` returns as a `secret` value instead of structured access.

**Workaround:** Use JSON export/import to preserve structured fields (`server.ts:384-386`, `server.ts:414-441`).

### Name validation differs between secure requests and ordinary saves

**Problem:** Secure request schemas enforce environment-variable syntax (`contracts.ts:4-12`), while the RPC save schema only trims and requires a non-empty name (`server.ts:81-89`).

**Risk:** A record accepted through one surface can be rejected by `env_request` or be awkward to reference as an environment variable.

**Workaround:** Use names matching `^[A-Za-z_][A-Za-z0-9_]*$` across all entry points.

## Medium

## Low

### CLI has no file-import command

**Problem:** The CLI has no `import` file command; file import is provided by UI RPC (`server.ts:1046-1087`, `server.ts:112-120`).

**Risk:** A shell workflow copied from a prior README or another release can refer to an unavailable command.

**Workaround:** Use the UI import action or call `env_import` through the BB plugin RPC interface (`app.tsx:833-864`, `server.ts:593-595`).

## Referenced by

- [Env Catalog API and Commands](api.md)
- [Env Catalog Data Model](data-model.md)
- [Env Catalog Deployment](deployment.md)
