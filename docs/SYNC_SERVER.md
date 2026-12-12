# Self-run sync server

`apps/sync-server` is a small ASP.NET Core 8 server that keeps `.iconproj` projects for a person or a small team, so several
computers can push and pull the same project and hand out read-only download links. You run it yourself; nothing is hosted
for you. The design is recorded in [ADR-035](adr/ADR-035-sync-server.md). The CLI talks to it with `iconforge sync`
([CLI_AND_MCP.md](CLI_AND_MCP.md#sync)).

It is not real-time co-editing: two people who change the same project in between syncs get a conflict, and nothing is
merged or overwritten for them.

## Run it

Needs the .NET 8 SDK to build (`apps/sync-server/global.json` picks it when newer SDKs are also installed, so run `dotnet` from that folder) and the ASP.NET Core 8 runtime to run. There are no NuGet packages to restore.

```sh
cd apps/sync-server
dotnet publish src -c Release -o ../../out/sync-server
cd ../..
dotnet out/sync-server/IconForge.SyncServer.dll hash-token --new
```

`hash-token --new` prints a random token and its SHA-256. Give the token to the person who will sync, and put only the hash in the
configuration. (`echo "$TOKEN" | dotnet IconForge.SyncServer.dll hash-token` hashes an existing token.) Then configure and start:

```sh
export Sync__DataDirectory=/var/lib/iconforge-sync
export Sync__Tokens__0__Name=asha
export Sync__Tokens__0__Sha256=<the sha256 printed above>
export Urls=http://127.0.0.1:5199
dotnet out/sync-server/IconForge.SyncServer.dll
```

The same settings can go in `appsettings.json` next to the DLL (the shipped one has no tokens, so the server refuses to start until
you add one):

| Setting | Default | Meaning |
| --- | --- | --- |
| `Sync:DataDirectory` | `data` | Where projects and share links are kept; relative to the working directory |
| `Sync:Tokens` | none | List of `{ "Name", "Sha256" }`; at least one; names are recorded as "updated by" |
| `Sync:MaxProjectBytes` | 64 MiB | Largest accepted archive (the editor and CLI write at most 64 MiB) |
| `Sync:KeepRevisions` | 10 | Earlier revisions kept downloadable next to the current one |
| `Sync:SharedRequestsPerMinute` | 60 | Requests per minute per client address on the share-link endpoint |
| `Urls` | `http://127.0.0.1:5199` | Where Kestrel listens |

Every token can read, write, delete and share every project. To take someone's access away, remove their entry and restart.

### HTTPS

The CLI only talks to `https://` servers, except `localhost`. Either put the server behind a reverse proxy that terminates TLS
(nginx, Caddy, IIS) and keep it listening on `127.0.0.1`, or give Kestrel a certificate through the standard
`Kestrel:Endpoints` settings. The server sends no CORS headers, so browsers on other sites cannot call it.

### Data and backups

```text
<DataDirectory>/projects/<project id>/meta.json                    current revision and kept history
<DataDirectory>/projects/<project id>/content/<sha256>.iconproj   the archives, named by their SHA-256
<DataDirectory>/shares/<sha256 of the link token>.json            share links (the token itself is not stored)
```

Back up the whole directory. Each project write replaces `meta.json` by rename after its archive is on disk, so a copy taken
while the server runs is consistent per project.

## API

All `/api/v1/projects` and `/api/v1/shares` calls need `Authorization: Bearer <token>`. Errors are JSON `{ "code", "message" }`.

| Call | What it does |
| --- | --- |
| `GET /health` | `{ "status": "ok" }`, no token |
| `GET /api/v1/projects` | Current revision of every project |
| `GET` or `HEAD /api/v1/projects/{id}` | The current archive, with `ETag: "<sha256>"` and `X-IconForge-Revision`; `If-None-Match` gives 304 |
| `PUT /api/v1/projects/{id}` | Store a new revision. `If-None-Match: *` creates; `If-Match: "<sha256>"` updates. No precondition is 428; a stale one is 412 with the current `ETag`. Uploading the current bytes again makes no new revision |
| `DELETE /api/v1/projects/{id}` | Needs `If-Match`; also revokes the project's share links |
| `GET /api/v1/projects/{id}/revisions` | Current and kept revisions, newest first |
| `GET /api/v1/projects/{id}/revisions/{n}` | A kept revision's archive |
| `POST /api/v1/projects/{id}/shares` | Make a read-only link; the token is in this answer only |
| `GET /api/v1/projects/{id}/shares` | The project's links (ids, never tokens) |
| `DELETE /api/v1/shares/{share id}` | Revoke a link |
| `GET /api/v1/shared/{token}` | Download through a link, no bearer token, rate limited; always the current revision, as an attachment |

An upload must be a zip with `manifest.json` (format `iconforge-project`, `projectId` equal to the id in the address) and
`project.json`; anything else is 422. The server checks only that much: clients validate the project itself when they open it.

## Tests

```sh
cd apps/sync-server && dotnet run --project tests
```

starts the server on a free local port with a temporary data directory and checks tokens, preconditions, conflicts (two writers
with the same `ETag`: one wins), archive checks, the size cap, revision pruning, share links, rate limiting, a restart and delete.
CI runs it in the `sync-server` job. The CLI side is covered by `apps/cli/src/sync.test.ts` against a stand-in server.

## Not done

- The web editor does not sync yet: it would need the server's origin in its `connect-src` and a sign-in flow, which are product
  decisions. Use the CLI, or download through a share link and open the file.
- No per-project permissions, no accounts and no live co-editing; see ADR-035.
- Nothing is published: there is no container image or package for the server.
