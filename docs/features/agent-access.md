---
title: Agent access to credentials
status: active
---

# Agent access to credentials

> [!IMPORTANT]
> Encryption at rest does not prevent disclosure in a tool result. Use **Strict** and choose the matching service in the unlocked catalog. Do not select an unrelated service: the server sends the credential to that service.

| Mode | Agent `env_get`, CLI `get`, plugin reads, exports | `env_http` | CLI `run` |
| --- | --- | --- | --- |
| Strict | Blocked | Approved action only | Blocked |
| Protected | Blocked | Approved action only | Approved action only |
| Ordinary | Plaintext | Blocked | Blocked |

1. Set a [page PIN or password](page-lock.md). Keep a copy outside BB. Reset and removal are disabled while a restricted entry exists.
2. Open a credential and select the mode. Old records are ordinary. With a page lock, new page entries, page imports and masked requests default to strict with no action. Without a lock those entries are ordinary. CLI set, agent set and other plugins’ imports create ordinary entries.
3. For API keys, choose one action. No action means owner-only in either restricted mode. Structured credentials (FTP, SSH, login) can be owner-only but have no broker operations.
4. Use `env_list` to discover the policy. Only the unlocked owner session can view or change a restricted entry. The plugin-caller exemption does not authorize these operations.

## Fixed operations

| Operation | Destination | Returned fields |
| --- | --- | --- |
| `tavily.search` | POST https://api.tavily.com/search | Up to five requested results: title, URL, content |
| `github.profile` | GET https://api.github.com/user | Login, name and profile URL |
| `openai.models` | GET https://api.openai.com/v1/models | Model identifiers |

Example tool input: `{"credential":"TAVILY_API_KEY","action":"tavily.search","query":"example"}`.
Protected mode also accepts `bb env-catalog run TAVILY_API_KEY tavily.search "example"`. This is a fixed command, not shell interpolation. Commands have no user-supplied executable, destination, authentication header or request body. Only search accepts a query. Any enrolled agent can invoke the action: consider service cost and data sensitivity.

The server refuses redirects, caps response size at 512 KiB and uses a 15-second timeout. It projects allowed JSON fields and rejects matching key material, including common encoded forms. Failures do not forward response bodies or exception details. The journal stores the entry, caller, action and outcome (`used`, `denied` or `failed`), not the query or response.

## Boundaries

- Protected ciphertext carries a version, mode and operation prefix authenticated together with the record name via AES-GCM additional data. Existing ordinary rows retain their format. Do not downgrade with restricted rows present: older versions do not understand them.
- Protection applies to one entry and these catalog interfaces. It does not filter other tools, provider prompts, clipboard contents, unlocked owner sessions, previous messages, or a duplicate saved under an ordinary name. Metadata is visible to agents. Rotate keys previously exposed to a model.
- Keep the BB server, its storage and the owner's unlock session isolated from agent-controlled code. A compromised server or trusted destination is outside this boundary. Filtering is not a defense against every possible secret transformation.
