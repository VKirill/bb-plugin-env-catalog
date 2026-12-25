---
name: env-catalog
description: "Unified encrypted catalog of API keys, FTP/SFTP, SSH keys, site logins, and 2FA/TOTP codes. Use when you need credentials or a 6-digit 2FA code for an external service, server, or website, or to save a newly provided secret across sessions and machines."
---

# Env Catalog

> **Check `env_list` first.** A protected or strict entry never returns raw credentials to an agent. Never ask to bypass a restriction. An ordinary value returned by a tool may reach the model; do not print it or write it to files.

Encrypted storage on the BB server for API keys, FTP/FTPS/SFTP accounts, SSH private keys, and site logins. Every enrolled machine sees the same catalog.

## When to Use

1. **Before asking the user for any access** (API key, FTP, SSH, panel login):
   - `env_list` — names, kinds, hosts (values omitted).
   - Read `policy.mode` and `policy.operation`. For strict/protected entries call `env_http` with that exact operation. Null means owner-only for those modes. Use `env_get` only for ordinary credentials and keep its output out of model context.
2. **If it is missing:** call `env_request` with `name` and `kind` (`secret` | `ftp` | `ssh` | `login` | `totp`). Never ask the user to paste secrets into chat.
3. **If they already pasted a credential in the thread** and asked you to keep it: save it with `env_set` (and do not repeat it in your reply). If they did not ask to keep it, use it for the task and tell them it is not saved.
4. **File Gateway FTP** is only for browsing site files inside BB. Use Env Catalog when a script, `ssh`, deploy, or API call needs the credential.

Do not repeat decrypted secrets in the chat reply. Use them in tools and commands.

## Kinds

| kind | What `env_get` returns |
| --- | --- |
| `secret` | `value` — API key, token, or raw PEM stored as one string |
| `ftp` | `access`: protocol (`ftp`/`ftps`/`sftp`), host, port, username, password, optional root and fingerprint |
| `ssh` | `access`: host, port, username, privateKey, optional passphrase and fingerprint |
| `login` | `access`: url and/or host, username, password |
| `totp` | **Secret never returned to agents.** Call `env_totp` or `bb env-catalog totp <NAME>` to get only the current 6- or 8-digit code + countdown |

Names stay env-style: `OPENAI_API_KEY`, `OVH_SSH`, `FTP_OHMYSEO`, `TOTP_GITHUB`.

## Agent Tools

### `env_list`
```json
{ "query": "ovh", "kind": "ssh" }
```
`kind` is optional. Result includes `name`, `kind`, `service`, `description`, `summary` (masked).

### `env_totp` (2FA / TOTP one-time code)
```json
{ "name": "TOTP_ELAMA_GLOBAL", "waitIfLessThan": 6, "purpose": "sign in to eLama" }
```
Returns only the current 6- or 8-digit code and remaining seconds — **never exposes the underlying TOTP secret**. Set `waitIfLessThan` (e.g. `6`) before entering a code into a login form so it does not expire mid-submit. Never print 2FA codes in chat.

### `env_http`

```json
{ "credential": "TAVILY_API_KEY", "action": "tavily.search", "query": "example" }
```

Only `tavily.search` takes a query. `github.profile` and `openai.models` take no other arguments. Never supply headers, credentials, or destinations. The server sends the key directly to the approved service.

### `env_get` (ordinary only)
```json
{ "name": "OVH_SSH", "purpose": "deploy the site to OVH" }
```
`purpose` is optional (one short sentence; it goes to the journal). Result: `found:true` with `kind`, `value` / `access`, `description`, `service`; or `found:false` with a hint to call `env_list`.

### `env_set`
Saves or updates an entry; use it when the owner pastes a credential into the chat and wants it kept. API key:
```json
{ "name": "TAVILY_API_KEY", "value": "tvly-xxxx", "service": "Tavily" }
```
SSH:
```json
{
  "name": "OVH_SSH",
  "kind": "ssh",
  "host": "1.2.3.4",
  "port": 22,
  "username": "ubuntu",
  "privateKey": "-----BEGIN OPENSSH PRIVATE KEY-----\n…",
  "service": "OVH"
}
```
FTP:
```json
{
  "name": "FTP_SITE",
  "kind": "ftp",
  "protocol": "ftps",
  "host": "ftp.example.com",
  "port": 21,
  "username": "deploy",
  "password": "…",
  "root": "/public_html"
}
```

### `env_request`
```json
{ "name": "OVH_SSH", "kind": "ssh", "purpose": "Need SSH to deploy on OVH", "service": "OVH" }
```

### `env_delete`
Deletes an entry (recorded in the journal). Delete only what the owner asked you to delete.
```json
{ "name": "OLD_TOKEN" }
```

## CLI

Only protected mode accepts `run`. Only ordinary mode allows raw reads and export. Never send raw output back to the model.

```bash
bb env-catalog list [--kind ssh|totp]
bb env-catalog totp TOTP_ELAMA_GLOBAL --wait-if-lt 6 --raw
bb env-catalog import-totp "otpauth-migration://offline?data=..."
bb env-catalog run TAVILY_API_KEY tavily.search "example"  # protected mode only
bb env-catalog set OPENAI_API_KEY sk-proj-... --service OpenAI
bb env-catalog set OVH_SSH --kind ssh --host 1.2.3.4 --user ubuntu --private-key "-----BEGIN…"
bb env-catalog set TOTP_GITHUB --kind totp --uri "otpauth://totp/..."
bb env-catalog request TOTP_GITHUB --kind totp --purpose "2FA login"
bb env-catalog export --format json      # ordinary entries only; only on explicit owner request
bb env-catalog lock status                # reset is disabled while protected entries exist
```
