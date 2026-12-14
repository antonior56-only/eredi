// Persistenza locale IndexedDB + Export/Import Backup Cifrato (.eredi.json)

const DB_NAME = 'eredi-vault-db';
const DB_VERSION = 1;
const STORE_NAME = 'vault';
const PRIMARY_KEY = 'primary';

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadEnvelope() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(PRIMARY_KEY);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function saveEnvelope(envelope) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(envelope, PRIMARY_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteVault() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(PRIMARY_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function validateEnvelope(obj) {
  if (!obj || typeof obj !== 'object') return false;
  if (obj.app !== 'eredi-vault' || typeof obj.version !== 'number') return false;
  if (!obj.wrappedByPassword || !obj.wrappedByPassword.ciphertext) return false;
  if (!obj.wrappedByRecovery || !obj.wrappedByRecovery.ciphertext) return false;
  if (!obj.vaultPayload || !obj.vaultPayload.iv || !obj.vaultPayload.ciphertext) return false;
  return true;
}

export function downloadEncryptedBackup(envelope) {
  const dateStr = new Date().toISOString().slice(0, 10);
  const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `eredi-backup-${dateStr}.eredi.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
