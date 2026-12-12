# Env Catalog for BB

![Env Catalog Screenshot](screenshots/overview.png)

Env Catalog is a BB plugin for storing API keys, FTP/SFTP access, SSH credentials, and site logins in one encrypted catalog. BB agents, the plugin page, and the `bb env-catalog` command group access the catalog.

The plugin includes a credential management page and a masked in-thread form for requested credentials. See [Overview](docs/overview.md) and [Features](docs/features/agent-access.md) for how they work.

The interface has English and Russian text and follows BB's document language (`i18n.ts:1-4`, `i18n.ts:83-86`, `i18n.ts:167-182`; [catalog management](docs/features/catalog-management.md)).

## Keeping keys out of tool results

Set a page PIN or password, edit a key and select **Strict**. Choose one approved action, or leave it owner-only. **Protected** also enables the corresponding fixed CLI command. Legacy records remain **Ordinary** until changed.

> [!WARNING]
> Ordinary reads and exports are plaintext. Protect each copy of a key. The catalog cannot filter unrelated model inputs, previously sent messages, or processes with access to server storage. [Access modes and limits](docs/features/agent-access.md).

## Quick start for contributors

```bash
npm ci
npm run check
```

The repository build uses the BB plugin CLI. Install and configure the plugin through the BB plugin manager; this repository does not define a separate install script. See [Deployment](docs/deployment.md).

## Documentation

- [Architecture](docs/architecture.md)
- [Capabilities](docs/features/agent-access.md), [credential requests](docs/features/secure-requests.md), [catalog management](docs/features/catalog-management.md), [import/export](docs/features/import-export.md), and the optional [page PIN or password](docs/features/page-lock.md)
- [RPC, agent tools, and CLI](docs/api.md)
- [Data model](docs/data-model.md)
- [Gotchas](docs/gotchas.md) and [decisions](docs/decisions.md)

## License

MIT. See [LICENSE](LICENSE).
