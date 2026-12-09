/**
 * Crash-recovery session marker (WU-15), one `localStorage` value per project: `open` while a writer is live, replaced at an
 * orderly exit (`pagehide`) by `clean`, or by `clean@<revision>` when a save was still in flight at that moment.
 *
 * An in-flight save at exit is not a crash: the IndexedDB transaction was already issued and normally commits during unload. The
 * old rule (skip the clean write while a save is pending) left the marker at `open` and reported a normal reload as a crash. The
 * revision lets the next load decide from durable data instead: if the stored project reaches `<revision>` the last save landed
 * and the exit was clean; if it falls short, the last edit was really lost and the banner is correct. A tab that never reaches
 * `pagehide` (kill, crash, power loss) keeps `open` and is still reported.
 */
export const SESSION_PREFIX = 'iconforge:session:';

/** The value to store at an orderly exit; `inFlightRevision` is the revision the pending save will reach, or null when none is pending. */
export function exitMarker(inFlightRevision: number | null): string {
  return inFlightRevision === null ? 'clean' : `clean@${inFlightRevision}`;
}

/** True when the previous session of this project did not end cleanly, given the stored marker and the revision now in storage. */
export function endedUncleanly(marker: string | null, storedRevision: number): boolean {
  if (marker === 'open') return true;
  const match = /^clean@(\d{1,15})$/.exec(marker ?? '');
  return match !== null && Number(match[1]) > storedRevision;
}
