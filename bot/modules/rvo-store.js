/**
 * ============================================================================
 * 🗂️ NAMA FILE : bot/modules/rvo-store.js
 * 📦 MODUL     : Penyimpanan & Pemulihan Media View-Once (/rvo) 24 Jam
 * 📝 RINGKASAN : Mengelola penangkapan otomatis pesan View Once (foto, video,
 *                audio/VN, PTV, stiker, dokumen, teks/spoiler), eager download
 *                ke disk lokal `.cache/rvo-media/`, pembersihan otomatis 24 jam,
 *                serta pemulihan multi-lapis (disk, CDN, SHA256, PDO resend).
 * ============================================================================
 */

import {
  downloadContentFromMessage,
  downloadMediaMessage,
  normalizeMessageContent
} from '@whiskeysockets/baileys';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VIEW_ONCE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 jam
export const VIEW_ONCE_MAX_EAGER_BYTES = 25 * 1024 * 1024; // 25 MB
export const VIEW_ONCE_CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // 1 jam
export const RECENT_FALLBACK_WINDOW_MS = 5 * 60 * 1000; // 5 menit
const RECENT_RETENTION_MS = 30 * 60 * 1000; // 30 menit
const RECENT_MAX_ITEMS = 600;
const RAW_MSG_MAX_ITEMS = 200;
const ORPHAN_GRACE_MS = 60 * 1000;

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const VIEW_ONCE_CACHE_FILE = path.join(PROJECT_ROOT, '.cache', 'rvo-cache.json');
export const VIEW_ONCE_MEDIA_DIR = path.join(PROJECT_ROOT, '.cache', 'rvo-media');

const WRAPPER_KEYS = [
  'deviceSentMessage',
  'ephemeralMessage',
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
  'spoilerMessage',
  'documentWithCaptionMessage',
  'editedMessage',
  'groupStatusMessage',
  'groupStatusMessageV2',
  'associatedChildMessage'
];

const MEDIA_KEYS = [
  'imageMessage',
  'videoMessage',
  'ptvMessage',
  'audioMessage',
  'documentMessage',
  'stickerMessage'
];

const viewOnceCache = new Map();
const viewOnceBySha = new Map();
const viewOnceByThumb = new Map();
const viewOnceRawMsg = new Map();
const viewOnceRecentList = [];
const eagerInflight = new Map();
const boundSockets = new WeakSet();

let saveCacheTimer = null;
let cleanupTimer = null;

// #region [01] HELPER SERIALISASI & KONVERSI BUFFER
export function toBuf(val) {
  if (!val) return null;
  if (Buffer.isBuffer(val)) return val.length ? val : null;
  if (val instanceof Uint8Array) return val.length ? Buffer.from(val) : null;
  if (Array.isArray(val)) return val.length ? Buffer.from(val) : null;
  if (typeof val === 'object') {
    if (typeof val.__b64 === 'string' && Object.keys(val).length === 1) {
      try {
        const b = Buffer.from(val.__b64, 'base64');
        return b.length ? b : null;
      } catch {
        return null;
      }
    }
    if (val.type === 'Buffer' && Array.isArray(val.data)) {
      return val.data.length ? Buffer.from(val.data) : null;
    }
    const keys = Object.keys(val);
    if (keys.length > 0 && keys.every((k) => /^\d+$/.test(k))) {
      const arr = new Uint8Array(keys.length);
      for (let i = 0; i < keys.length; i++) {
        arr[i] = Number(val[String(i)]) & 0xff;
      }
      return arr.length ? Buffer.from(arr) : null;
    }
  }
  if (typeof val === 'string' && val.length > 0) {
    try {
      const b = Buffer.from(val, 'base64');
      return b.length ? b : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function toNum(val, fallback = 0) {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'number') return Number.isFinite(val) ? val : fallback;
  if (typeof val === 'object') {
    if (typeof val.toNumber === 'function') return val.toNumber();
    if (typeof val.low === 'number') return val.low;
  }
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export function hashBufferSha1(buf) {
  const b = toBuf(buf);
  if (!b || !b.length) return '';
  return crypto.createHash('sha1').update(b).digest('hex');
}

export function safeFileId(msgId) {
  return String(msgId || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
}

export function getLocalMediaPath(msgId) {
  return path.join(VIEW_ONCE_MEDIA_DIR, `${safeFileId(msgId)}.bin`);
}

function serializeCacheData(obj) {
  return JSON.stringify(obj, function (_key, value) {
    const raw = this && _key ? this[_key] : value;
    if (raw instanceof Uint8Array) {
      return { __b64: Buffer.from(raw).toString('base64') };
    }
    if (value && typeof value === 'object' && value.type === 'Buffer' && Array.isArray(value.data)) {
      return { __b64: Buffer.from(value.data).toString('base64') };
    }
    return value;
  });
}

function deserializeCacheData(jsonStr) {
  return JSON.parse(jsonStr, (_key, value) => {
    if (value && typeof value === 'object' && typeof value.__b64 === 'string' && Object.keys(value).length === 1) {
      return Buffer.from(value.__b64, 'base64');
    }
    return value;
  });
}
// #endregion [01]

// #region [02] UNWRAP & EKSTRAKSI MEDIA VIEW-ONCE
export function unwrapViewOnceContent(messageObj) {
  if (!messageObj || typeof messageObj !== 'object') return null;
  let current = messageObj;
  for (let i = 0; i < 8; i++) {
    if (!current || typeof current !== 'object') break;

    let unwrapped = null;
    for (const wk of WRAPPER_KEYS) {
      if (current[wk]?.message && typeof current[wk].message === 'object') {
        unwrapped = current[wk].message;
        break;
      }
    }
    if (!unwrapped) {
      for (const dynKey of Object.keys(current)) {
        if (/viewOnce|spoiler|ephemeral|futureProof/i.test(dynKey) && current[dynKey]?.message && typeof current[dynKey].message === 'object') {
          unwrapped = current[dynKey].message;
          break;
        }
      }
    }
    if (!unwrapped && current.protocolMessage?.editedMessage) {
      unwrapped = current.protocolMessage.editedMessage;
    }
    if (unwrapped) {
      current = unwrapped;
      continue;
    }

    const normalized = normalizeMessageContent(current);
    if (normalized && normalized !== current) {
      current = normalized;
      continue;
    }
    break;
  }
  return current;
}

function buildExtractedMediaResult(mk, node, isViewOnceOrSpoiler, wrapperType) {
  const isPtv = mk === 'ptvMessage';
  const mediaType = isPtv ? 'video' : mk.replace('Message', '').toLowerCase();
  const flaggedVo = Boolean(node.viewOnce || node.contextInfo?.isSpoiler);
  return {
    mediaKeyName: mk,
    mediaType,
    isPtv,
    node,
    isViewOnceOrSpoiler: Boolean(isViewOnceOrSpoiler || flaggedVo),
    wrapperType: wrapperType || (flaggedVo ? (node.contextInfo?.isSpoiler ? 'spoiler' : 'viewOnce') : 'media'),
    caption: node.caption || '',
    mimetype: node.mimetype || '',
    ptt: Boolean(node.ptt),
    fileName: node.fileName || ''
  };
}

export function deepExtractMedia(rawMessage) {
  if (!rawMessage || typeof rawMessage !== 'object') return null;

  let isViewOnceOrSpoiler = false;
  let wrapperType = '';
  let cur = rawMessage;

  for (let i = 0; i < 8 && cur && typeof cur === 'object'; i++) {
    for (const mk of MEDIA_KEYS) {
      const node = cur[mk];
      if (node && typeof node === 'object') {
        return buildExtractedMediaResult(mk, node, isViewOnceOrSpoiler, wrapperType);
      }
    }

    const extTextVal = typeof cur.extendedTextMessage?.text === 'string' ? cur.extendedTextMessage.text.trim() : '';
    const convVal = typeof cur.conversation === 'string' ? cur.conversation.trim() : '';
    const textVal = extTextVal || convVal;
    const isTextVoOrSpoiler = Boolean(
      isViewOnceOrSpoiler ||
      cur.extendedTextMessage?.viewOnce ||
      cur.extendedTextMessage?.contextInfo?.isSpoiler
    );
    if (isTextVoOrSpoiler && textVal.length > 0) {
      return {
        mediaKeyName: 'text',
        mediaType: 'text',
        isPtv: false,
        node: cur.extendedTextMessage || { text: textVal },
        isViewOnceOrSpoiler: true,
        wrapperType: wrapperType || (cur.extendedTextMessage?.viewOnce ? 'viewOnceText' : 'spoiler'),
        caption: textVal,
        mimetype: 'text/plain',
        ptt: false,
        fileName: ''
      };
    }

    let unwrapped = null;
    for (const wk of WRAPPER_KEYS) {
      if (cur[wk] && typeof cur[wk] === 'object') {
        if (/viewOnce|spoiler/i.test(wk)) {
          isViewOnceOrSpoiler = true;
          wrapperType = wk;
        }
        if (cur[wk].message && typeof cur[wk].message === 'object') {
          unwrapped = cur[wk].message;
          break;
        }
      }
    }
    if (!unwrapped) {
      for (const dynKey of Object.keys(cur)) {
        if (/viewOnce|spoiler|ephemeral|futureProof/i.test(dynKey) && cur[dynKey]?.message && typeof cur[dynKey].message === 'object') {
          if (/viewOnce|spoiler/i.test(dynKey)) {
            isViewOnceOrSpoiler = true;
            wrapperType = dynKey;
          }
          unwrapped = cur[dynKey].message;
          break;
        }
      }
    }
    if (!unwrapped && cur.protocolMessage?.editedMessage) {
      unwrapped = cur.protocolMessage.editedMessage;
    }
    if (!unwrapped) break;
    cur = unwrapped;
  }

  try {
    const norm = typeof normalizeMessageContent === 'function' ? normalizeMessageContent(rawMessage) : null;
    if (norm && norm !== rawMessage) {
      for (const mk of MEDIA_KEYS) {
        if (norm[mk] && typeof norm[mk] === 'object') {
          return buildExtractedMediaResult(mk, norm[mk], isViewOnceOrSpoiler, wrapperType);
        }
      }
      const normText = String(norm.extendedTextMessage?.text || norm.conversation || '').trim();
      if ((isViewOnceOrSpoiler || norm.extendedTextMessage?.viewOnce || norm.extendedTextMessage?.contextInfo?.isSpoiler) && normText.length > 0) {
        return {
          mediaKeyName: 'text',
          mediaType: 'text',
          isPtv: false,
          node: norm.extendedTextMessage || { text: normText },
          isViewOnceOrSpoiler: true,
          wrapperType: wrapperType || 'viewOnceText',
          caption: normText,
          mimetype: 'text/plain',
          ptt: false,
          fileName: ''
        };
      }
    }
  } catch {}

  return null;
}

function pickMediaNode(innerMsg) {
  if (!innerMsg || typeof innerMsg !== 'object') return null;
  for (const mk of MEDIA_KEYS) {
    if (innerMsg[mk] && typeof innerMsg[mk] === 'object') {
      return innerMsg[mk];
    }
  }
  return null;
}

export function hasDownloadableMediaUrl(innerMsg) {
  const media = pickMediaNode(innerMsg);
  return !!(media && (media.url || media.directPath));
}

export function hasEmptyMediaKey(innerMsg) {
  const media = pickMediaNode(innerMsg);
  if (!media || media.mediaKey === undefined || media.mediaKey === null) return false;
  if (typeof media.mediaKey === 'string') return media.mediaKey.length === 0;
  if (media.mediaKey instanceof Uint8Array || Array.isArray(media.mediaKey)) {
    return media.mediaKey.length === 0;
  }
  const buf = toBuf(media.mediaKey);
  return !buf || buf.length === 0;
}

export function hasValidMediaKey(innerMsg) {
  const media = pickMediaNode(innerMsg);
  if (!media) return false;
  const buf = toBuf(media.mediaKey);
  return !!(buf && buf.length > 0);
}

export function isServerBlockedViewOnceStub(msg) {
  const innerMsg = unwrapViewOnceContent(msg?.message);
  if (hasDownloadableMediaUrl(innerMsg) && !hasEmptyMediaKey(innerMsg)) return false;

  if (msg?.key?.isViewOnce === true) return true;

  if (Array.isArray(msg?.messageStubParameters)) {
    return msg.messageStubParameters.some((param) => {
      const lower = String(param).toLowerCase();
      return lower.includes('message absent from node') || lower.includes('view_once') || lower.includes('viewonce');
    });
  }

  return false;
}
// #endregion [02]

// #region [03] PERSISTENSI DISK, PENYIMPANAN MEDIA LOKAL & AUTO-CLEANUP 24 JAM
function removeEntryIndexes(msgId, entry) {
  if (entry?.fileSha256 && viewOnceBySha.get(entry.fileSha256) === msgId) {
    viewOnceBySha.delete(entry.fileSha256);
  }
  if (entry?.thumbHash && viewOnceByThumb.get(entry.thumbHash) === msgId) {
    viewOnceByThumb.delete(entry.thumbHash);
  }
  viewOnceRawMsg.delete(msgId);
  for (let i = viewOnceRecentList.length - 1; i >= 0; i--) {
    if (viewOnceRecentList[i].msgId === msgId) {
      viewOnceRecentList.splice(i, 1);
    }
  }
}

function safeUnlink(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {}
}

export function saveDecryptedMediaToDisk(msgId, buffer) {
  if (!msgId || !Buffer.isBuffer(buffer) || buffer.length === 0) return null;
  if (buffer.length > VIEW_ONCE_MAX_EAGER_BYTES) return null;

  try {
    fs.mkdirSync(VIEW_ONCE_MEDIA_DIR, { recursive: true });
    const targetPath = getLocalMediaPath(msgId);
    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, buffer);
    fs.renameSync(tmpPath, targetPath);

    const entry = viewOnceCache.get(msgId);
    if (entry) {
      entry.localFile = targetPath;
      entry.decryptedAt = Date.now();
      scheduleSaveViewOnceCache();
    }
    return targetPath;
  } catch (err) {
    console.warn('[RVO] Gagal menyimpan media lokal ke disk:', err.message);
    return null;
  }
}

export function loadDecryptedMediaFromDisk(msgId, now = Date.now()) {
  if (!msgId) return null;
  const entry = viewOnceCache.get(msgId);
  const candidates = [entry?.localFile, getLocalMediaPath(msgId)].filter(Boolean);

  for (const fp of [...new Set(candidates)]) {
    try {
      if (!fs.existsSync(fp)) continue;
      const st = fs.statSync(fp);
      if (st.size === 0 || (now - st.mtimeMs) > VIEW_ONCE_CACHE_TTL_MS) {
        safeUnlink(fp);
        if (entry && entry.localFile === fp) delete entry.localFile;
        continue;
      }
      return fs.readFileSync(fp);
    } catch {}
  }
  return null;
}

export function pruneExpiredViewOnceCache(now = Date.now()) {
  let removed = 0;

  for (const [k, entry] of viewOnceCache.entries()) {
    const age = now - (entry?.cachedAt || 0);
    if (age > VIEW_ONCE_CACHE_TTL_MS) {
      viewOnceCache.delete(k);
      removeEntryIndexes(k, entry);
      safeUnlink(entry?.localFile);
      safeUnlink(getLocalMediaPath(k));
      removed += 1;
    }
  }

  for (let i = viewOnceRecentList.length - 1; i >= 0; i--) {
    if ((now - (viewOnceRecentList[i]?.ts || 0)) > RECENT_RETENTION_MS) {
      viewOnceRecentList.splice(i, 1);
    }
  }

  const activePaths = new Set();
  for (const [k, entry] of viewOnceCache.entries()) {
    if (entry?.localFile) activePaths.add(path.resolve(entry.localFile));
    activePaths.add(path.resolve(getLocalMediaPath(k)));
  }

  try {
    if (fs.existsSync(VIEW_ONCE_MEDIA_DIR)) {
      const files = fs.readdirSync(VIEW_ONCE_MEDIA_DIR);
      for (const f of files) {
        const fp = path.resolve(VIEW_ONCE_MEDIA_DIR, f);
        try {
          const st = fs.statSync(fp);
          if (!st.isFile()) continue;
          const fileAge = now - st.mtimeMs;
          const isExpired = fileAge > VIEW_ONCE_CACHE_TTL_MS;
          const isTmpStale = f.endsWith('.tmp') && fileAge > ORPHAN_GRACE_MS;
          const isOrphan = !activePaths.has(fp) && fileAge > ORPHAN_GRACE_MS;
          if (isExpired || isTmpStale || isOrphan) {
            safeUnlink(fp);
            removed += 1;
          }
        } catch {}
      }
    }
  } catch {}

  if (removed > 0) {
    scheduleSaveViewOnceCache();
  }
  return removed;
}

function loadViewOnceCacheFromDisk() {
  try {
    if (!fs.existsSync(VIEW_ONCE_CACHE_FILE)) return;
    const raw = fs.readFileSync(VIEW_ONCE_CACHE_FILE, 'utf8');
    const entries = deserializeCacheData(raw);
    if (!Array.isArray(entries)) return;
    const now = Date.now();
    for (const [id, entry] of entries) {
      const hasValidEntry = entry?.message || entry?.mediaType === 'text' || entry?.status === 'unavailable_view_once';
      if (id && hasValidEntry && (now - (entry.cachedAt || 0) <= VIEW_ONCE_CACHE_TTL_MS)) {
        viewOnceCache.set(id, entry);
        if (entry.fileSha256) viewOnceBySha.set(entry.fileSha256, id);
        if (entry.thumbHash) viewOnceByThumb.set(entry.thumbHash, id);
      }
    }
  } catch {
    // Abaikan jika file cache korup atau belum ada
  }
}

export function reloadViewOnceCacheFromDisk() {
  viewOnceCache.clear();
  viewOnceBySha.clear();
  viewOnceByThumb.clear();
  viewOnceRawMsg.clear();
  viewOnceRecentList.length = 0;
  loadViewOnceCacheFromDisk();
  pruneExpiredViewOnceCache();
}

export function flushViewOnceCacheToDisk() {
  try {
    fs.mkdirSync(path.dirname(VIEW_ONCE_CACHE_FILE), { recursive: true });
    const entries = Array.from(viewOnceCache.entries());
    const tmpPath = `${VIEW_ONCE_CACHE_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, serializeCacheData(entries), 'utf8');
    fs.renameSync(tmpPath, VIEW_ONCE_CACHE_FILE);
  } catch (err) {
    console.warn('[RVO] Gagal menyimpan cache ke disk:', err.message);
  }
}

function scheduleSaveViewOnceCache() {
  if (saveCacheTimer) return;
  saveCacheTimer = setTimeout(() => {
    saveCacheTimer = null;
    flushViewOnceCacheToDisk();
  }, 500);
  if (typeof saveCacheTimer.unref === 'function') saveCacheTimer.unref();
}

export function startViewOnceCleanupScheduler() {
  if (cleanupTimer) return cleanupTimer;
  cleanupTimer = setInterval(() => {
    pruneExpiredViewOnceCache();
  }, VIEW_ONCE_CLEANUP_INTERVAL_MS);
  if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();
  return cleanupTimer;
}

export function stopViewOnceCleanupScheduler() {
  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = null;
  }
}

export function clearViewOnceCache() {
  viewOnceCache.clear();
  viewOnceBySha.clear();
  viewOnceByThumb.clear();
  viewOnceRawMsg.clear();
  viewOnceRecentList.length = 0;
  eagerInflight.clear();
  if (saveCacheTimer) {
    clearTimeout(saveCacheTimer);
    saveCacheTimer = null;
  }
  safeUnlink(VIEW_ONCE_CACHE_FILE);
  try {
    if (fs.existsSync(VIEW_ONCE_MEDIA_DIR)) {
      fs.rmSync(VIEW_ONCE_MEDIA_DIR, { recursive: true, force: true });
    }
  } catch {}
}

// Muat cache metadata dari disk saat startup, bersihkan yang > 24 jam, dan jalankan scheduler berkala
loadViewOnceCacheFromDisk();
pruneExpiredViewOnceCache();
startViewOnceCleanupScheduler();
// #endregion [03]

// #region [04] MULTI-METHOD DOWNLOADER & EAGER DECRYPT KE LOKAL
async function streamToBuf(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function normalizeDownloadNode(node) {
  if (!node || typeof node !== 'object') return null;
  const mediaKey = toBuf(node.mediaKey);
  const directPath = node.directPath || '';
  const url = node.url || (directPath ? `https://mmg.whatsapp.net${directPath.startsWith('/') ? '' : '/'}${directPath}` : '');
  if (!mediaKey || !mediaKey.length || (!url && !directPath)) return null;
  return {
    ...node,
    url,
    directPath,
    mediaKey,
    fileSha256: toBuf(node.fileSha256) || node.fileSha256,
    fileEncSha256: toBuf(node.fileEncSha256) || node.fileEncSha256
  };
}

export async function downloadViewOnceMedia(sock, candidate, rawMsg = null, _downloadFn = null) {
  if (!candidate) return null;
  const innerMsg = candidate.message || (candidate.mediaKeyName && candidate.node ? { [candidate.mediaKeyName]: candidate.node } : null);
  if (!innerMsg) return null;

  const extracted = deepExtractMedia(innerMsg);
  const mediaType = candidate.mediaType || extracted?.mediaType;
  if (mediaType === 'text') return null;

  const mediaKeyName = candidate.mediaKeyName || extracted?.mediaKeyName || `${mediaType || 'image'}Message`;
  const node = extracted?.node || pickMediaNode(innerMsg);
  const targetMessage = {
    key: candidate.key || rawMsg?.key || { id: candidate.msgId || `rvo_${Date.now()}` },
    message: innerMsg
  };
  const downloadOpts = sock?.updateMediaMessage
    ? { reuploadRequest: sock.updateMediaMessage.bind(sock) }
    : undefined;

  if (typeof _downloadFn === 'function') {
    const buf = await _downloadFn(targetMessage, 'buffer', {}, downloadOpts);
    return Buffer.isBuffer(buf) && buf.length > 0 ? buf : null;
  }

  const cleanNode = normalizeDownloadNode(node);
  const dlType = mediaType === 'ptv' ? 'video' : (mediaType || 'image');
  let lastErr = null;

  if (cleanNode) {
    // 1. Direct downloadContentFromMessage
    try {
      const stream = await downloadContentFromMessage(cleanNode, dlType);
      const buf = await streamToBuf(stream);
      if (buf && buf.length > 0) return buf;
    } catch (err) {
      lastErr = err;
    }

    // 2. Rekonstruksi URL CDN dari directPath
    if (cleanNode.directPath) {
      try {
        const reconstructed = {
          ...cleanNode,
          url: `https://mmg.whatsapp.net${cleanNode.directPath.startsWith('/') ? '' : '/'}${cleanNode.directPath}`
        };
        const stream = await downloadContentFromMessage(reconstructed, dlType);
        const buf = await streamToBuf(stream);
        if (buf && buf.length > 0) return buf;
      } catch (err) {
        lastErr = err;
      }
    }

    // 3. Baileys downloadMediaMessage + reuploadRequest
    try {
      const syntheticMsg = {
        key: targetMessage.key,
        message: { [mediaKeyName]: cleanNode }
      };
      const buf = await downloadMediaMessage(syntheticMsg, 'buffer', {}, downloadOpts || {});
      if (Buffer.isBuffer(buf) && buf.length > 0) return buf;
    } catch (err) {
      lastErr = err;
    }
  }

  // 4. Minta WhatsApp refresh/reupload media via updateMediaMessage
  if (rawMsg && typeof sock?.updateMediaMessage === 'function') {
    try {
      const refreshed = await sock.updateMediaMessage(rawMsg);
      const refreshedExt = deepExtractMedia(refreshed?.message || rawMsg.message);
      const refreshedNode = normalizeDownloadNode(refreshedExt?.node);
      if (refreshedNode) {
        const stream = await downloadContentFromMessage(refreshedNode, dlType);
        const buf = await streamToBuf(stream);
        if (buf && buf.length > 0) return buf;
      }
    } catch (err) {
      lastErr = err;
    }
  }

  if (lastErr) throw lastErr;
  return null;
}

function triggerEagerDownload(entry, rawMsg, { sock = null, downloadFn = null } = {}) {
  const msgId = entry?.msgId;
  if (!msgId || entry.mediaType === 'text') return;
  if (eagerInflight.has(msgId)) return;

  const existingDisk = loadDecryptedMediaFromDisk(msgId);
  if (existingDisk && existingDisk.length > 0) return;

  if (entry.fileLength && entry.fileLength > VIEW_ONCE_MAX_EAGER_BYTES) {
    console.log(`[RVO] Melewati eager download id=${msgId} (ukuran ${entry.fileLength} bytes > batas 25 MB)`);
    return;
  }

  const innerMsg = entry.message;
  if (!hasDownloadableMediaUrl(innerMsg) || hasEmptyMediaKey(innerMsg)) return;
  if (typeof downloadFn !== 'function' && !hasValidMediaKey(innerMsg)) return;

  const task = (async () => {
    try {
      const buf = await downloadViewOnceMedia(sock, entry, rawMsg, downloadFn);
      if (Buffer.isBuffer(buf) && buf.length > 0) {
        saveDecryptedMediaToDisk(msgId, buf);
      }
    } catch (err) {
      console.warn(`[RVO] Eager download gagal untuk id=${msgId}:`, err?.message || err);
    }
  })();

  eagerInflight.set(msgId, task);
  task.finally(() => {
    if (eagerInflight.get(msgId) === task) {
      eagerInflight.delete(msgId);
    }
  });
}

export async function awaitEagerDownload(msgId, timeoutMs = 4000) {
  if (!msgId || !eagerInflight.has(msgId)) return;
  try {
    await Promise.race([
      eagerInflight.get(msgId),
      new Promise((resolve) => setTimeout(resolve, timeoutMs))
    ]);
  } catch {}
}
// #endregion [04]

// #region [05] PEREKAMAN PESAN MASUK, INDEKS & HOOK SOCKET
function normalizeJidDigits(jid) {
  if (!jid) return '';
  return String(jid).split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
}

function buildRecentSenderSet(jid) {
  const out = new Set();
  const raw = String(jid || '').trim();
  if (!raw) return out;
  out.add(raw);
  const digits = normalizeJidDigits(raw);
  if (digits) out.add(digits);
  return out;
}

function pushRecentViewOnce(entry) {
  if (!entry?.msgId) return;
  const now = Date.now();
  for (let i = viewOnceRecentList.length - 1; i >= 0; i--) {
    const item = viewOnceRecentList[i];
    if (item.msgId === entry.msgId || (now - item.ts) > RECENT_RETENTION_MS) {
      viewOnceRecentList.splice(i, 1);
    }
  }
  viewOnceRecentList.push({
    msgId: entry.msgId,
    chatJid: entry.chatJid || '',
    sender: entry.sender || '',
    mediaType: entry.mediaType || '',
    ts: now
  });
  if (viewOnceRecentList.length > RECENT_MAX_ITEMS) {
    viewOnceRecentList.splice(0, viewOnceRecentList.length - RECENT_MAX_ITEMS);
  }
}

export function cacheViewOnceMessage(msg, options = {}) {
  if (!msg?.key?.id) return false;
  const msgId = msg.key.id;
  const { sock = null, downloadFn = null, eager = undefined } = options;

  pruneExpiredViewOnceCache();

  if (msg.message) {
    const extracted = deepExtractMedia(msg.message);
    if (!extracted || !extracted.isViewOnceOrSpoiler) {
      return false;
    }

    const chatJid = msg.key.remoteJidAlt || msg.key.remoteJid || '';
    const sender = msg.key.participantAlt || msg.key.participant || msg.key.remoteJid || '';
    const now = Date.now();

    if (extracted.mediaType === 'text') {
      const cleanTxt = String(extracted.caption || '').trim();
      if (!cleanTxt) return false;

      const entry = {
        status: 'media',
        msgId,
        key: { ...msg.key },
        chatJid,
        sender,
        mediaType: 'text',
        mediaKeyName: 'text',
        isPtv: false,
        caption: cleanTxt,
        mimetype: 'text/plain',
        ptt: false,
        fileName: '',
        wrapperType: extracted.wrapperType || 'viewOnceText',
        message: { extendedTextMessage: { text: cleanTxt, viewOnce: true } },
        cachedAt: now
      };
      viewOnceCache.set(msgId, entry);
      pushRecentViewOnce(entry);
      scheduleSaveViewOnceCache();
      return true;
    }

    const innerMsg = { [extracted.mediaKeyName]: extracted.node };
    if (hasDownloadableMediaUrl(innerMsg) && !hasEmptyMediaKey(innerMsg)) {
      const fileSha256 = toBuf(extracted.node?.fileSha256)?.toString('base64') || '';
      const thumbHash = hashBufferSha1(extracted.node?.jpegThumbnail);
      const fileLength = toNum(extracted.node?.fileLength, 0);

      const entry = {
        status: 'media',
        msgId,
        key: { ...msg.key },
        chatJid,
        sender,
        mediaType: extracted.mediaType,
        mediaKeyName: extracted.mediaKeyName,
        isPtv: Boolean(extracted.isPtv),
        caption: extracted.caption || '',
        mimetype: extracted.mimetype || '',
        ptt: Boolean(extracted.ptt),
        fileName: extracted.fileName || '',
        fileLength,
        fileSha256,
        thumbHash,
        wrapperType: extracted.wrapperType || 'viewOnce',
        message: innerMsg,
        cachedAt: now
      };

      viewOnceCache.set(msgId, entry);
      if (fileSha256) viewOnceBySha.set(fileSha256, msgId);
      if (thumbHash) viewOnceByThumb.set(thumbHash, msgId);

      viewOnceRawMsg.set(msgId, { key: { ...msg.key }, message: msg.message, cachedAt: now });
      while (viewOnceRawMsg.size > RAW_MSG_MAX_ITEMS) {
        const oldestRaw = viewOnceRawMsg.keys().next().value;
        if (oldestRaw === undefined) break;
        viewOnceRawMsg.delete(oldestRaw);
      }

      pushRecentViewOnce(entry);
      scheduleSaveViewOnceCache();

      const shouldEager = eager === true || (eager !== false && (sock !== null || typeof downloadFn === 'function'));
      if (shouldEager) {
        triggerEagerDownload(entry, msg, { sock, downloadFn });
      }
      return true;
    }
  }

  if (isServerBlockedViewOnceStub(msg)) {
    const existing = viewOnceCache.get(msgId);
    if (existing?.status === 'media') {
      return true;
    }
    const reason = Array.isArray(msg.messageStubParameters)
      ? msg.messageStubParameters.join(' ')
      : 'view_once_stub';
    viewOnceCache.set(msgId, {
      status: 'unavailable_view_once',
      msgId,
      key: { ...msg.key },
      reason,
      cachedAt: Date.now()
    });
    scheduleSaveViewOnceCache();
    console.log(`[RVO] Stub View Once ditahan server WhatsApp (id=${msgId})`);
    return true;
  }

  return false;
}

export function getCachedViewOnceMessage(stanzaId) {
  if (!stanzaId) return null;
  const entry = viewOnceCache.get(stanzaId);
  if (!entry) return null;
  if (Date.now() - (entry.cachedAt || 0) > VIEW_ONCE_CACHE_TTL_MS) {
    viewOnceCache.delete(stanzaId);
    removeEntryIndexes(stanzaId, entry);
    safeUnlink(entry.localFile);
    safeUnlink(getLocalMediaPath(stanzaId));
    return null;
  }
  return entry;
}

export function getRawCachedMessage(stanzaId) {
  if (!stanzaId) return null;
  return viewOnceRawMsg.get(stanzaId) || null;
}

export function findCachedEntryByShaOrThumb(extracted) {
  if (!extracted?.node) return null;
  const sha = toBuf(extracted.node.fileSha256)?.toString('base64') || '';
  if (sha && viewOnceBySha.has(sha)) {
    const id = viewOnceBySha.get(sha);
    const hit = getCachedViewOnceMessage(id);
    if (hit?.status === 'media') return hit;
  }
  const thumbHash = hashBufferSha1(extracted.node.jpegThumbnail);
  if (thumbHash && viewOnceByThumb.has(thumbHash)) {
    const id = viewOnceByThumb.get(thumbHash);
    const hit = getCachedViewOnceMessage(id);
    if (hit?.status === 'media') return hit;
  }
  return null;
}

export function findStrictRecentViewOnce({ chatJid, senderJid, mediaType = '', excludeMsgId = '', now = Date.now() }) {
  if (!chatJid || !senderJid) return null;
  const targetSenders = buildRecentSenderSet(senderJid);
  if (!targetSenders.size) return null;

  for (let i = viewOnceRecentList.length - 1; i >= 0; i--) {
    const item = viewOnceRecentList[i];
    if (!item || item.msgId === excludeMsgId) continue;
    if ((now - item.ts) > RECENT_FALLBACK_WINDOW_MS) continue;
    if (item.chatJid !== chatJid) continue;
    if (mediaType && item.mediaType && item.mediaType !== mediaType) continue;

    const itemSenders = buildRecentSenderSet(item.sender);
    let senderMatched = false;
    for (const s of itemSenders) {
      if (targetSenders.has(s)) {
        senderMatched = true;
        break;
      }
    }
    if (!senderMatched) continue;

    const entry = getCachedViewOnceMessage(item.msgId);
    if (entry?.status === 'media') return entry;
  }
  return null;
}

export async function requestPlaceholderResend(sock, msgId, baseKey, timeoutMs = 5500) {
  if (!msgId || !baseKey?.id || !baseKey?.remoteJid) return null;
  if (typeof sock?.sendPeerDataOperationMessage !== 'function') return null;

  try {
    await sock.sendPeerDataOperationMessage({
      placeholderMessageResendRequest: [{ messageKey: baseKey }],
      peerDataOperationRequestType: 4 // WAProto.Message.PeerDataOperationRequestType.PLACEHOLDER_MESSAGE_RESEND
    });

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (eagerInflight.has(msgId)) {
        await awaitEagerDownload(msgId, 3000);
      }
      const fresh = getCachedViewOnceMessage(msgId);
      if (fresh?.status === 'media') {
        return fresh;
      }
    }
  } catch (err) {
    console.warn(`[RVO] PDO resend gagal untuk id=${msgId}:`, err?.message || err);
  }
  return null;
}

export function handleMessagesUpdateForViewOnce(updates, sock = null) {
  try {
    if (!Array.isArray(updates)) return;
    for (const u of updates) {
      const msgContent = u?.update?.message || u?.message;
      if (msgContent && u?.key?.id) {
        cacheViewOnceMessage({ key: u.key, message: msgContent }, { sock });
      }
    }
  } catch {}
}

export function handleHistorySetForViewOnce(historyData, sock = null) {
  try {
    const msgs = historyData?.messages;
    if (!Array.isArray(msgs)) return;
    for (const msg of msgs) {
      if (msg?.message && msg?.key?.id) {
        cacheViewOnceMessage(msg, { sock });
      }
    }
  } catch {}
}

export function attachViewOnceSocketHooks(sock) {
  if (!sock?.ev || boundSockets.has(sock)) return;
  boundSockets.add(sock);

  const onUpsert = (payload) => {
    const msgs = payload?.messages;
    if (!Array.isArray(msgs)) return;
    for (const msg of msgs) {
      if (msg?.key?.id) {
        cacheViewOnceMessage(msg, { sock });
      }
    }
  };
  const onUpdate = (updates) => handleMessagesUpdateForViewOnce(updates, sock);
  const onHistory = (historyData) => handleHistorySetForViewOnce(historyData, sock);

  if (typeof sock.ev.prependListener === 'function') {
    sock.ev.prependListener('messages.upsert', onUpsert);
    sock.ev.prependListener('messages.update', onUpdate);
    sock.ev.prependListener('messaging-history.set', onHistory);
  } else {
    sock.ev.on('messages.upsert', onUpsert);
    sock.ev.on('messages.update', onUpdate);
    sock.ev.on('messaging-history.set', onHistory);
  }
}
// #endregion [05]
