import { api } from './api.js';

const DB_NAME = 'rapidresq-offline-v1';
const STORE = 'requests';
let flushing = false;
let retryTimer;

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function transaction(mode, run) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode), store = tx.objectStore(STORE);
    let value;
    try { value = run(store); } catch (error) { db.close(); reject(error); return; }
    tx.oncomplete = () => { db.close(); resolve(value?.result); };
    tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
  });
}

export const queuedRequests = async () => {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly'), request = tx.objectStore(STORE).getAll();
    request.onsuccess = () => { db.close(); resolve(request.result.sort((a, b) => a.createdAt - b.createdAt)); };
    request.onerror = () => { db.close(); reject(request.error); };
  });
};
export const queueCount = async () => (await queuedRequests()).length;
export const enqueueRequest = async request => {
  const item = { ...request, id: request.id || crypto.randomUUID(), attempts: 0, nextAttemptAt: Date.now(), createdAt: Date.now() };
  await transaction('readwrite', store => store.put(item));
  window.dispatchEvent(new CustomEvent('rapidresq:queue'));
  return item;
};
const remove = id => transaction('readwrite', store => store.delete(id));
const save = item => transaction('readwrite', store => store.put(item));

export async function flushQueue() {
  if (flushing || !navigator.onLine) return;
  flushing = true;
  try {
    const items = await queuedRequests();
    for (const item of items) {
      if (!navigator.onLine) break;
      if (item.nextAttemptAt > Date.now()) continue;
      try {
        if (item.kind === 'report') {
          const result = await api('/incidents', { method: 'POST', body: item.body });
          window.dispatchEvent(new CustomEvent('rapidresq:report-sent', { detail: { localId: item.id, id: result.id } }));
        } else if (item.kind === 'status') {
          await api(`/incidents/${item.incidentId}/status`, { method: 'POST', body: item.body });
          window.dispatchEvent(new CustomEvent('rapidresq:status-sent', { detail: { incidentId: item.incidentId } }));
        }
        await remove(item.id);
      } catch (error) {
        if (error.status === 0) {
          item.attempts += 1;
          item.nextAttemptAt = Date.now() + Math.min(5 * 60_000, 2_000 * 2 ** Math.min(item.attempts - 1, 7));
          await save(item);
          clearTimeout(retryTimer);
          retryTimer = setTimeout(flushQueue, item.nextAttemptAt - Date.now());
          break;
        }
        await remove(item.id);
        window.dispatchEvent(new CustomEvent('rapidresq:queue-failed', { detail: { item, message: error.message } }));
      }
    }
  } finally {
    flushing = false;
    window.dispatchEvent(new CustomEvent('rapidresq:queue'));
  }
}

let networkListener;
export async function watchQueue() {
  window.addEventListener('online', flushQueue);
  window.addEventListener('rapidresq:queue', flushQueue);
  try {
    const { Network } = await import('@capacitor/network');
    networkListener = await Network.addListener('networkStatusChange', status => { if (status.connected) flushQueue(); });
    if ((await Network.getStatus()).connected) flushQueue();
  } catch { if (navigator.onLine) flushQueue(); }
  return () => {
    window.removeEventListener('online', flushQueue);
    window.removeEventListener('rapidresq:queue', flushQueue);
    networkListener?.remove(); networkListener = null;
  };
}

export async function compressImage(dataUrl) {
  if (!dataUrl) return undefined;
  const image = new Image(); image.src = dataUrl;
  await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; });
  const scale = Math.min(1, 1280 / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale)); canvas.height = Math.max(1, Math.round(image.height * scale));
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.78);
}
