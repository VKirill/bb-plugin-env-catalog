---
title: Credential Import and Export
type: component
status: active
tags: [credentials, import, export]
sources:
  - server.ts
  - src/modules/transfer/models/import.ts
  - src/modules/transfer/ui/transfer.tsx
---

# Credential Import and Export

Transfer accepts a dropped or selected file, pasted text or manual input. A leading `[` after trimming selects JSON; otherwise the page expects environment assignments.

> [!WARNING]
> Files and clipboard exports are plaintext. Export excludes strict and protected records, even for an unlocked owner. It is not a full catalog backup.

## Import

1. `env_preview_import` validates the batch and returns names only. It never writes. The page labels new, skipped and replacement rows.
2. The page skips conflicts by default. Overwrite applies only to ordinary records. Without a passcode, the page asks for confirmation before importing ordinary entries.
3. `env_import` repeats validation and checks existing rows inside a transaction. The page sets `skipProtected: true`. Other callers attempting to overwrite a restricted entry without that flag fail the whole transaction. The RPC default for `overwrite` remains true.
4. A live unlocked owner session imports strict records with no agent operation. Imports without an owner session are ordinary. The file cannot choose an access policy. A successful write publishes a catalog change and returns the count.

Empty batches, duplicate names, invalid records, invalid JSON and missing assignments fail with `Invalid catalog import.` rather than exposing parser details. The server does not evaluate shell expressions.

## Formats

| Format | Behavior |
| --- | --- |
| JSON | Array of named objects with a value or structured access. Preserves kind, description, service and tags. |
| `.env` | One assignment per line. A preceding comment can supply a description. JSON-quoted strings support escaped newlines. Structured records become plain secrets on reimport. |

## Export

The page sends `env_export` a format and a list of selected names. Omitting `names` requests all ordinary entries; an empty list selects none. The server filters by current policy before decrypting. The page offers download or clipboard copy.

The CLI supports `bb env-catalog export` (default environment format, optional `--format json`), not file import. See [API](../api.md) and [agent access](agent-access.md).
