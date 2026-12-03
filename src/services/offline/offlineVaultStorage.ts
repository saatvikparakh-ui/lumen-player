/**
 * Spotify-style App-Private Offline Vault Storage Driver:
 * - Electron Desktop: userData/lumen_offline_vault/<account>/<recordId>.lmn (never in public Downloads/Music)
 * - Android & Web: Origin-private IndexedDB sandbox inside the app's private data partition
 *   (completely hidden from OS Files, Gallery, and Music apps; wiped on uninstall)
 * - Atomic .part -> validated final promotion so interrupted transfers NEVER appear as completed songs.
 */

export interface OfflineVaultDriver {
  saveAtomic(relativePath: string, bytes: Uint8Array, mimeType: string): Promise<{ ok: boolean; byteLength: number; error?: string }>;
  readBytes(relativePath: string): Promise<{ ok: boolean; bytes?: Uint8Array; mimeType?: string; error?: string }>;
  deleteFile(relativePath: string): Promise<boolean>;
  cleanupStalePartials(): Promise<number>;
}

const IDB_NAME = 'lumen_offline_vault_v1';
const IDB_STORE = 'vault_files';
const MIN_VALID_AUDIO_BYTES = 4096;

function openVaultIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'path' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbPut(db: IDBDatabase, record: { path: string; bytes: ArrayBuffer; mimeType: string; updatedAt: number }): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

function idbGet(db: IDBDatabase, path: string): Promise<{ path: string; bytes: ArrayBuffer; mimeType: string } | null> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(path);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbDelete(db: IDBDatabase, path: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(path);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

function idbCleanupPartials(db: IDBDatabase): Promise<number> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.getAllKeys();
      let removed = 0;
      req.onsuccess = () => {
        const keys = req.result || [];
        for (const k of keys) {
          if (typeof k === 'string' && k.endsWith('.part')) {
            store.delete(k);
            removed++;
          }
        }
      };
      tx.oncomplete = () => resolve(removed);
      tx.onerror = () => resolve(0);
    } catch {
      resolve(0);
    }
  });
}

/**
 * Default platform-aware driver (Electron userData private vault OR origin-private IndexedDB).
 */
export const DefaultOfflineVaultDriver: OfflineVaultDriver = {
  async saveAtomic(relativePath: string, bytes: Uint8Array, mimeType: string) {
    if (!bytes || bytes.byteLength < MIN_VALID_AUDIO_BYTES) {
      return { ok: false, byteLength: 0, error: 'Audio payload is empty or incomplete' };
    }

    const electronApi = typeof window !== 'undefined' ? (window as any).lumenAPI : null;
    if (electronApi && typeof electronApi.vaultSaveBytes === 'function') {
      const res = await electronApi.vaultSaveBytes(relativePath, bytes);
      return {
        ok: Boolean(res?.ok),
        byteLength: res?.byteLength || bytes.byteLength,
        error: res?.error
      };
    }

    const db = await openVaultIdb();
    if (!db) {
      return { ok: false, byteLength: 0, error: 'App-private offline storage is unavailable' };
    }

    const partPath = `${relativePath}.part`;
    const copyBuf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

    // 1. Write staging .part record first
    const stagedOk = await idbPut(db, {
      path: partPath,
      bytes: copyBuf,
      mimeType: mimeType || 'audio/mpeg',
      updatedAt: Date.now()
    });
    if (!stagedOk) {
      return { ok: false, byteLength: 0, error: 'Failed to write partial offline file' };
    }

    // 2. Verify staging record size before atomic promotion
    const verified = await idbGet(db, partPath);
    if (!verified || verified.bytes.byteLength !== bytes.byteLength) {
      await idbDelete(db, partPath);
      return { ok: false, byteLength: 0, error: 'Partial offline transfer validation failed' };
    }

    // 3. Promote to final .lmn path and remove .part
    const finalOk = await idbPut(db, {
      path: relativePath,
      bytes: verified.bytes,
      mimeType: verified.mimeType,
      updatedAt: Date.now()
    });
    await idbDelete(db, partPath);

    return {
      ok: finalOk,
      byteLength: finalOk ? bytes.byteLength : 0,
      error: finalOk ? undefined : 'Failed to commit validated offline file'
    };
  },

  async readBytes(relativePath: string) {
    const electronApi = typeof window !== 'undefined' ? (window as any).lumenAPI : null;
    if (electronApi && typeof electronApi.vaultReadBytes === 'function') {
      const res = await electronApi.vaultReadBytes(relativePath);
      if (res?.ok && res.bytes) {
        const u8 = res.bytes instanceof Uint8Array ? res.bytes : new Uint8Array(res.bytes);
        return { ok: true, bytes: u8 };
      }
      return { ok: false, error: res?.error || 'Not found' };
    }

    const db = await openVaultIdb();
    if (!db) return { ok: false, error: 'Vault unavailable' };
    const row = await idbGet(db, relativePath);
    if (!row?.bytes) return { ok: false, error: 'Not found' };
    return { ok: true, bytes: new Uint8Array(row.bytes), mimeType: row.mimeType };
  },

  async deleteFile(relativePath: string) {
    const electronApi = typeof window !== 'undefined' ? (window as any).lumenAPI : null;
    if (electronApi && typeof electronApi.vaultDeleteFile === 'function') {
      const res = await electronApi.vaultDeleteFile(relativePath);
      return Boolean(res?.ok);
    }

    const db = await openVaultIdb();
    if (!db) return false;
    await idbDelete(db, `${relativePath}.part`);
    return idbDelete(db, relativePath);
  },

  async cleanupStalePartials() {
    const electronApi = typeof window !== 'undefined' ? (window as any).lumenAPI : null;
    if (electronApi && typeof electronApi.vaultCleanupPartials === 'function') {
      const res = await electronApi.vaultCleanupPartials();
      return Number(res?.removed || 0);
    }
    const db = await openVaultIdb();
    if (!db) return 0;
    return idbCleanupPartials(db);
  }
};
