# ADR-035: Self-run sync and sharing server

- Status: accepted (2026-12-12)
- Context: post-V1 "Later" list, "cloud (ASP.NET Core) sync/sharing" (PRD §Later, TECH_STACK). The user asked for the Later list to
  be built as self-run code with nothing hosted, released or published.

## Decision

1. **A small ASP.NET Core 8 server in `apps/sync-server`, run by whoever wants it.** Minimal APIs on Kestrel, framework references
   only: no NuGet packages, so there is nothing new to audit or license, and the restore works offline.
2. **The unit of sync is the whole `.iconproj` archive.** The server stores archives content-addressed by SHA-256 and checks only the
   zip, the manifest's format and that its `projectId` matches the address. It never parses or rewrites a project, so a newer
   editor's files pass through unchanged and the server needs no update when the format grows.
3. **Optimistic concurrency with strong ETags.** The ETag is the archive's SHA-256. Every write must say what it expects
   (`If-None-Match: *` to create, `If-Match` to update or delete; missing is 428, stale is 412 with the current ETag). Writes for one
   project are serialized and `meta.json` is replaced by rename, so readers see one whole revision or the other. No merge is
   attempted: icon sets are small and a silent merge of geometry would be hard to trust.
4. **History is kept, not edited.** The last `KeepRevisions` revisions stay downloadable, so a mistaken push can be undone by pulling
   an earlier revision and pushing it again.
5. **Bearer tokens, stored as hashes.** Tokens are 256-bit random values; the configuration holds their SHA-256 and a name, the
   comparison is constant-time against every entry, and the name is recorded as "updated by". Every token has full access: this is
   for one person or a small trusted team, not a multi-tenant service.
6. **Share links are separate read-only capabilities.** A link token is random, stored only as its hash, follows the current
   revision, is rate limited per client address, is served as an attachment, and dies when revoked or when its project is deleted.
   A wrong, revoked or orphaned link all answer the same 404.
7. **The CLI is the client.** `iconforge sync push|pull|status|share|shares|unshare` keeps the link in `<project>.sync.json`
   (server, project id, SHA-256 and revision last synced; never the token, which comes from an environment variable). Push sends the
   last synced SHA-256 as `If-Match`; pull refuses to overwrite unpushed changes and writes with a compare-and-swap on the bytes it
   read; `pull --out` saves the server copy elsewhere to resolve a conflict by hand. The CLI requires https except for localhost
   and never follows redirects, so a token is only ever sent to the server it was configured for.

## Consequences

- No accounts, roles, per-project permissions, audit log beyond "updated by", or live co-editing. Each would be a new decision.
- The web editor is not a client yet: it allows no origin but its own (`connect-src 'self'`), and adding a sync origin plus a
  token prompt is a product and security decision.
- TLS is the operator's job (reverse proxy or Kestrel certificate settings); the server listens on loopback by default.
- Nothing is published: no container image or release artifact is built for the server.
