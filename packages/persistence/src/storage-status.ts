export type StorageDurability = 'persistent' | 'best-effort' | 'unsupported';

export interface PersistenceCapability {
  persisted(): Promise<boolean>;
  persist(): Promise<boolean>;
}

/** Firefox can leave navigator.storage.persist() pending (permission prompt, constrained profile); never block the editor on it. */
export const STORAGE_PERSIST_TIMEOUT_MS = 3000;

function withTimeout<T>(promise: Promise<T>, fallback: T, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(fallback), ms); });
  return Promise.race([promise, timeout]).finally(() => { if (timer !== undefined) clearTimeout(timer); });
}

/** Read durability on reopen without prompting for permission again. */
export async function readStorageDurability(
  storage: PersistenceCapability | undefined = globalThis.navigator?.storage,
): Promise<StorageDurability> {
  if (!storage || typeof storage.persisted !== 'function') return 'unsupported';
  try { return await withTimeout(storage.persisted(), false, STORAGE_PERSIST_TIMEOUT_MS) ? 'persistent' : 'best-effort'; }
  catch { return 'best-effort'; }
}

/** Called on first project creation so the UI can explain the durability of its browser copy. A hung request resolves to `best-effort` after `timeoutMs`. */
export async function requestPersistentStorage(
  storage: PersistenceCapability | undefined = globalThis.navigator?.storage,
  timeoutMs: number = STORAGE_PERSIST_TIMEOUT_MS,
): Promise<StorageDurability> {
  if (!storage || typeof storage.persisted !== 'function' || typeof storage.persist !== 'function') return 'unsupported';
  try {
    if (await withTimeout(storage.persisted(), false, timeoutMs) || await withTimeout(storage.persist(), false, timeoutMs)) return 'persistent';
  } catch { /* Browsers may reject in private or constrained contexts. */ }
  return 'best-effort';
}
