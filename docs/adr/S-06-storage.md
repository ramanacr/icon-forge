# S-06 — Storage durability and locking: accept Dexie + Web Locks

Status: Accepted in Chromium, Firefox and WebKit; native Windows 11 picker deferred (B-04). Relates to ADR-020, ADR-021.

**Decision.** Keep IndexedDB via Dexie with an append-only checksummed journal, checkpointed compaction, Web Locks single-writer with takeover, and `.iconproj` download as the universal backup path. Multi-command gestures append atomically (`appendTransaction`, WU-07).

**Evidence.** `tests/durability/s06.pw.ts`: append/reload, stale-write rejection, compaction with undo, corrupt-tail and corrupt-checkpoint recovery, two-tab takeover, 2,000-icon save/load, quota failure (Chromium-only API), interrupted-tab atomicity and archive round trip; `requestPersistentStorage` bounded to 3 s.

**Open.** Real native file picker on Windows 11 (no Windows host).
