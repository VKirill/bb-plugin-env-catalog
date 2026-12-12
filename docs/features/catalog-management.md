---
title: Credential Catalog Management
type: component
status: active
tags: [credentials, catalog, user-interface]
sources:
  - app.tsx
  - app.css
  - src/modules/catalog/ui/
  - server.ts
  - kinds.ts
  - i18n.ts
---

# Credential Catalog Management

The BB navigation entry `env-catalog` opens the catalog. Labels follow the BB document language (Russian or English). The layout follows the width of the plugin pane, not the browser window.

## Navigation

| Section | Purpose |
| --- | --- |
| Catalog | Search by name, service, kind, description or tag. Filter by kind and access mode. |
| [Journal](issuance-journal.md) | Filter recent actions by credential, project, action and date. The journal button on a record preselects that name. |
| [Security](agent-access.md) | Count entries by access mode, review ordinary credentials and manage the [page lock](page-lock.md). |
| [Transfer](import-export.md) | Preview imports and download or copy a selection of ordinary credentials. |

On wide screens the list and the selected record share the page. A narrow pane shows one at a time with a Back button. The navigation moves to the bottom on small screens. Cmd/Ctrl+K focuses search in the catalog.

## Record lifecycle

1. `EnvCatalogPage` loads summaries with `env_list` and recent activity with `journal_list`. Catalog and journal events refresh them independently. Filters run locally on summaries. A missing event means no match in the loaded history.
2. Selecting a record shows metadata, permissions, a masked value and the latest matching event. Reveal, copy value and edit request the full record with `env_get_value`. Copy name does not. A revealed value hides after 30 seconds or when the detail view closes.
3. Add starts with a blank form. An unlocked catalog with a passcode defaults to strict, owner-only access. Without a passcode only ordinary access is available. Saving ordinary access requires explicit confirmation on the page.
4. Edit locks the name, preserves tags and preloads the current fields. Changing the credential kind clears the allowed operation. `env_save` validates the record, encrypts it and publishes a catalog change. A failed save keeps the form open.
5. Delete requires confirmation and calls `env_delete`. There is no undo.

> [!WARNING]
> The page lock controls the UI, not direct agent access to ordinary entries. Use a restricted policy to prevent direct reads. Do not put secret material into names, service labels, notes or tags.

## Credential fields

| Kind | Inputs |
| --- | --- |
| `secret` | Required value. The masked field accepts a multiline paste. Only this kind supports an approved service operation. |
| `ftp` | FTP, FTPS or SFTP, host, port, username, password, optional root and SFTP fingerprint. |
| `ssh` | Host, port, username, private key, optional passphrase and fingerprint. |
| `login` | URL or host, username and password. |

Names are trimmed. Use environment-variable names for compatibility with [secure requests](secure-requests.md) and file transfer. The server validates and packs records in `kinds.ts`. See [API](../api.md) and [data model](../data-model.md).
