# ADR-033: Review comments and approvals in a sidecar file

- Status: accepted (2026-12-12)
- Context: post-V1 "Later" list, "collaboration, review/approval" (PRD §Later). The user asked for the Later list to be built as
  self-run code with nothing hosted.

## Decision

1. **Reviews live beside the project, not in it**: `<project>.review.json`, `reviewVersion: "1"`, tied to the project by its id.
   Commenting or approving never changes the icons, the project revision, the project hash or the file format, so a reviewer can
   never alter what they review, and the sidecar can be committed or shared next to the project like any other file.
2. **Threads** are on one icon or on the whole set, hold comments (author, time, text), and are open or resolved. A reply reopens a
   resolved thread.
3. **Decisions** (`approved` or `changes-requested`) record the project revision and the SHA-256 of its canonical JSON. Only each
   reviewer's latest decision counts, and only while the hash still matches; any edit to the project makes every earlier
   decision stale. The set is approved when at least one current decision approves, none requests changes and no thread is open.
4. **The CLI is the interface** (`iconforge review …`); `status --require-approval` exits 1 when the set is not approved, so a CI
   job can block a release on review. Writes are atomic and refuse to overwrite a sidecar that changed since it was read.
5. **Authors are names, not accounts.** Nothing is signed or verified; whoever can write the file can write any name. Teams that
   need proof of who approved should rely on their repository's own review and signing.

## Consequences

- The editor does not show threads yet; reading a sidecar from the browser needs the folder access work tracked for the desktop
  shell.
- Real-time co-editing is a separate item (the self-run sync server).
