# Documentation index

| Document | Read it for |
|---|---|
| [README](../README.md) | **start here**: what Karvio is, what is live, the most common jobs |
| [OPERATIONS.md](OPERATIONS.md) | the live VPS: log in, deploy, rollback, backups, **move to another VPS / restore from Google Drive**, DNS, capacity, speed, troubleshooting, command reference |
| [ARCHITECTURE.md](ARCHITECTURE.md) | how the code fits together, repository map, making changes, tests, shipping, security notes |
| [server/README.md](../server/README.md) | the VPS server in more detail: first install, super admin panel, new shops, apps |
| [CHANGES.md](../CHANGES.md) | change log |
| [BOUNDED-BACKUPS.md](BOUNDED-BACKUPS.md) | design and limits of the in-app backup/restore transfer |
| [SUPABASE-SETUP.md](../SUPABASE-SETUP.md) | the Supabase backend (now only the test site), kept for history |
| `RELEASE-*.md` | notes of older app releases |

`frontend/dist` is not kept in the repository: workflows build it from source, test it and publish that exact
build. Older documents and reviews are in the git history.
