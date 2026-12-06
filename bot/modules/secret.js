/**
 * ============================================================================
 * 🗂️ NAMA FILE : bot/modules/secret.js
 * 📦 MODUL     : Fitur Rahasia (/rvo & /limit) serta Rate Limiting Bot
 * 📝 RINGKASAN : Mengelola fitur tersembunyi yang dilarang tampil di `/menu`:
 *                membuka media sekali lihat (`/rvo`), mengatur durasi cooldown
 *                fitur Stiker/AI/Downloader (`/limit`), dan melacak cooldown
 *                per pengguna di memori.
 * ============================================================================
 * 🧭 DAFTAR ISI (Gunakan Ctrl+F + kode [01], [02], dst. untuk melompat):
 *   [01] PEMBACA MEDIA VIEW-ONCE (/rvo) — handleReadViewOnce
 *   [02] KONFIGURASI & OTORISASI LIMIT  — formatLimitDuration, isAuthorizedLimitUser,
 *                                         getBotLimitConfig, updateBotLimitConfig
 *   [03] PELACAK COOLDOWN MEMORI USER   — userCooldowns, checkUserCooldown,
 *                                         recordUserCooldown, clearUserCooldown,
 *                                         resetAllUserCooldowns
 *   [04] HANDLER PERINTAH RAHASIA /limit — handleLimitCommand
 * ============================================================================
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backendGet, backendPost } from '../lib/backend-client.js';
import { isDeveloper } from './assignments.js';
import {
  VIEW_ONCE_CACHE_TTL_MS,
  VIEW_ONCE_MAX_EAGER_BYTES,
  VIEW_ONCE_CACHE_FILE,
  VIEW_ONCE_MEDIA_DIR,
  cacheViewOnceMessage,
  getCachedViewOnceMessage,
  getRawCachedMessage,
  clearViewOnceCache,
  flushViewOnceCacheToDisk,
  reloadViewOnceCacheFromDisk,
  pruneExpiredViewOnceCache,
  saveDecryptedMediaToDisk,
  loadDecryptedMediaFromDisk,
  downloadViewOnceMedia,
  awaitEagerDownload,
  deepExtractMedia,
  unwrapViewOnceContent,
  hasDownloadableMediaUrl,
  hasEmptyMediaKey,
  findCachedEntryByShaOrThumb,
  findStrictRecentViewOnce,
  requestPlaceholderResend,
  handleMessagesUpdateForViewOnce,
  handleHistorySetForViewOnce,
  attachViewOnceSocketHooks,
  startViewOnceCleanupScheduler,
  stopViewOnceCleanupScheduler
} from './rvo-store.js';

export {
  VIEW_ONCE_CACHE_TTL_MS,
  VIEW_ONCE_MAX_EAGER_BYTES,
  VIEW_ONCE_CACHE_FILE,
  VIEW_ONCE_MEDIA_DIR,
  cacheViewOnceMessage,
  getCachedViewOnceMessage,
  clearViewOnceCache,
  flushViewOnceCacheToDisk,
  reloadViewOnceCacheFromDisk,
  pruneExpiredViewOnceCache,
  loadDecryptedMediaFromDisk,
  handleMessagesUpdateForViewOnce,
  handleHistorySetForViewOnce,
  attachViewOnceSocketHooks,
  startViewOnceCleanupScheduler,
  stopViewOnceCleanupScheduler
};

// #region [01] PEMBACA MEDIA VIEW-ONCE (/rvo)
// ============================================================================
// [01] PEMBACA MEDIA SEKALI LIHAT / VIEW-ONCE (`/rvo`)
// ============================================================================

async function sendReact(sock, jid, key, emoji) {
  if (!sock?.sendMessage || !jid || !key?.id) return;
  try {
    await sock.sendMessage(jid, { react: { text: emoji, key } });
  } catch {}
}

function generateFfmpegThumbnail(mediaBuffer, isVideo) {
  if (!Buffer.isBuffer(mediaBuffer) || mediaBuffer.length === 0) return null;
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const inExt = isVideo ? 'mp4' : 'img';
  const tmpIn = path.join(os.tmpdir(), `rvo_in_${stamp}.${inExt}`);
  const tmpOut = path.join(os.tmpdir(), `rvo_thumb_${stamp}.jpg`);
  try {
    fs.writeFileSync(tmpIn, mediaBuffer);
    const res = spawnSync('ffmpeg', [
      '-y', '-i', tmpIn,
      '-vframes', '1',
      '-vf', 'scale=64:-1',
      '-q:v', '8',
      tmpOut
    ], { timeout: 5000 });
    if (res.status === 0 && fs.existsSync(tmpOut)) {
      const thumbBuf = fs.readFileSync(tmpOut);
      if (thumbBuf.length > 0) {
        return thumbBuf.toString('base64');
      }
    }
  } catch {
    return null;
  } finally {
    try { if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn); } catch {}
    try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch {}
  }
  return null;
}

function resolvePayloadFromCachedEntry(entry, msgId) {
  if (!entry || entry.status !== 'media') return null;
  if (entry.mediaType === 'text') {
    const txt = String(entry.caption || entry.message?.extendedTextMessage?.text || '').trim();
    if (!txt) return null;
    return {
      isText: true,
      mediaType: 'text',
      caption: txt,
      mimetype: 'text/plain',
      ptt: false,
      fileName: '',
      buffer: null
    };
  }
  const diskBuf = loadDecryptedMediaFromDisk(msgId || entry.msgId);
  if (!diskBuf || diskBuf.length === 0) return null;
  return {
    isText: false,
    mediaType: entry.mediaType || 'image',
    caption: entry.caption || '',
    mimetype: entry.mimetype || '',
    ptt: Boolean(entry.ptt),
    fileName: entry.fileName || '',
    buffer: diskBuf
  };
}

function buildDownloadCandidateFromExtracted(extracted, stanzaId, targetJid, cachedKey = null) {
  if (!extracted) return null;
  if (extracted.mediaType === 'text') {
    if (!extracted.isViewOnceOrSpoiler) return null;
    const txt = String(extracted.caption || '').trim();
    if (!txt) return null;
    return {
      msgId: stanzaId || '',
      key: cachedKey || { id: stanzaId, remoteJid: targetJid },
      mediaType: 'text',
      mediaKeyName: 'text',
      caption: txt,
      mimetype: 'text/plain',
      ptt: false,
      fileName: '',
      message: { extendedTextMessage: { text: txt, viewOnce: true } }
    };
  }
  const innerMsg = { [extracted.mediaKeyName]: extracted.node };
  if (!hasDownloadableMediaUrl(innerMsg) || hasEmptyMediaKey(innerMsg)) return null;
  return {
    msgId: stanzaId || '',
    key: cachedKey || { id: stanzaId, remoteJid: targetJid },
    mediaType: extracted.mediaType,
    mediaKeyName: extracted.mediaKeyName,
    caption: extracted.caption || '',
    mimetype: extracted.mimetype || '',
    ptt: Boolean(extracted.ptt),
    fileName: extracted.fileName || '',
    message: innerMsg
  };
}

/**
 * 📌 [handleReadViewOnce] — Membuka foto/video/audio View Once dan mengirim ulang
 * ----------------------------------------------------------------------------
 * • Kegunaan : Mengambil media View Once dari cache disk lokal 24 jam (atau
 *              mengunduh & mendekripsi multi-lapis jika belum ada di disk)
 *              lalu mengirimkannya ulang sebagai media biasa di grup/PM.
 * • Dipakai  : Command WA `/rvo` (`bot/router.js`) — disembunyikan dari `/menu`
 * • Input    : sock, msg, targetJid
 * • Output   : Promise<string | null> (null jika media langsung terkirim)
 */
export async function handleReadViewOnce(sock, msg, targetJid, _downloadFn = null) {
  const normalizedMsg = unwrapViewOnceContent(msg?.message);
  const contextInfo =
    normalizedMsg?.extendedTextMessage?.contextInfo ||
    normalizedMsg?.imageMessage?.contextInfo ||
    normalizedMsg?.videoMessage?.contextInfo ||
    normalizedMsg?.audioMessage?.contextInfo ||
    normalizedMsg?.documentMessage?.contextInfo ||
    normalizedMsg?.stickerMessage?.contextInfo ||
    null;

  const quoted = contextInfo?.quotedMessage;
  const stanzaId = contextInfo?.stanzaId;

  if (!quoted && !stanzaId) {
    return '⚠️ Balas (*reply*) foto, video, atau pesan suara sekali lihat (*View Once*) dengan perintah `/rvo`.';
  }

  await sendReact(sock, targetJid, msg?.key, '⏳');

  try {
    pruneExpiredViewOnceCache();

    if (!_downloadFn && stanzaId) {
      await awaitEagerDownload(stanzaId, 4000);
    }

    let resolved = null;
    let cached = getCachedViewOnceMessage(stanzaId);
    const quotedExtracted = quoted ? deepExtractMedia(quoted) : null;
    const isViewOnceQuoted = Boolean(
      quotedExtracted?.isViewOnceOrSpoiler ||
      quoted?.viewOnceMessage ||
      quoted?.viewOnceMessageV2 ||
      quoted?.viewOnceMessageV2Extension ||
      quoted?.spoilerMessage ||
      cached?.status === 'unavailable_view_once'
    );

    // Layer 0: Ambil langsung dari cache teks / file terdekripsi lokal (< 24 jam)
    if (cached?.status === 'media') {
      resolved = resolvePayloadFromCachedEntry(cached, stanzaId);
    }

    // Layer 1: Cocokkan fileSha256 / jpegThumbnail hash jika stanzaId tidak cocok
    const shaOrThumbHit = !resolved && quotedExtracted ? findCachedEntryByShaOrThumb(quotedExtracted) : null;
    if (!resolved && shaOrThumbHit) {
      resolved = resolvePayloadFromCachedEntry(shaOrThumbHit, shaOrThumbHit.msgId);
    }

    // Layer 2: Multi-method download dari kandidat metadata (cached -> shaOrThumb -> quoted)
    let lastDownloadErr = null;
    if (!resolved) {
      const candidates = [];
      if (cached?.status === 'media') candidates.push(cached);
      if (shaOrThumbHit && shaOrThumbHit.msgId !== cached?.msgId) candidates.push(shaOrThumbHit);
      const quotedCandidate = buildDownloadCandidateFromExtracted(quotedExtracted, stanzaId, targetJid, cached?.key);
      if (quotedCandidate) candidates.push(quotedCandidate);

      for (const candidate of candidates) {
        if (candidate.mediaType === 'text') {
          const txt = String(candidate.caption || '').trim();
          if (txt) {
            resolved = {
              isText: true,
              mediaType: 'text',
              caption: txt,
              mimetype: 'text/plain',
              ptt: false,
              fileName: '',
              buffer: null
            };
            break;
          }
          continue;
        }
        try {
          const rawMsg = getRawCachedMessage(candidate.msgId || stanzaId);
          const buf = await downloadViewOnceMedia(sock, candidate, rawMsg, _downloadFn);
          if (Buffer.isBuffer(buf) && buf.length > 0) {
            const targetSaveId = candidate.msgId || stanzaId;
            if (targetSaveId) saveDecryptedMediaToDisk(targetSaveId, buf);
            resolved = {
              isText: false,
              mediaType: candidate.mediaType || 'image',
              caption: candidate.caption || '',
              mimetype: candidate.mimetype || '',
              ptt: Boolean(candidate.ptt),
              fileName: candidate.fileName || '',
              buffer: buf
            };
            break;
          }
        } catch (err) {
          lastDownloadErr = err;
        }
      }
    }

    // Layer 3: PDO Resend ke HP utama untuk stub WhatsApp ("Message absent from node" / isViewOnce)
    if (!resolved && stanzaId && (cached?.status === 'unavailable_view_once' || isViewOnceQuoted) && typeof sock?.sendPeerDataOperationMessage === 'function') {
      const baseKey = cached?.key || {
        id: stanzaId,
        remoteJid: targetJid,
        ...(contextInfo?.participant ? { participant: contextInfo.participant } : {})
      };
      const pdoTimeout = typeof _downloadFn === 'function' ? 600 : 5500;
      const pdoEntry = await requestPlaceholderResend(sock, stanzaId, baseKey, pdoTimeout);
      if (pdoEntry) {
        cached = pdoEntry;
        resolved = resolvePayloadFromCachedEntry(pdoEntry, stanzaId);
        if (!resolved && pdoEntry.mediaType !== 'text') {
          try {
            const buf = await downloadViewOnceMedia(sock, pdoEntry, getRawCachedMessage(stanzaId), _downloadFn);
            if (Buffer.isBuffer(buf) && buf.length > 0) {
              saveDecryptedMediaToDisk(stanzaId, buf);
              resolved = {
                isText: false,
                mediaType: pdoEntry.mediaType || 'image',
                caption: pdoEntry.caption || '',
                mimetype: pdoEntry.mimetype || '',
                ptt: Boolean(pdoEntry.ptt),
                fileName: pdoEntry.fileName || '',
                buffer: buf
              };
            }
          } catch (err) {
            lastDownloadErr = err;
          }
        }
      }
    }

    // Layer 4: Strict recent-chat fallback (hanya jika chat + participant + tipe media cocok dalam 5 menit)
    if (!resolved && isViewOnceQuoted && contextInfo?.participant) {
      const recentHit = findStrictRecentViewOnce({
        chatJid: targetJid,
        senderJid: contextInfo.participant,
        mediaType: quotedExtracted?.mediaType || '',
        excludeMsgId: stanzaId || ''
      });
      if (recentHit) {
        resolved = resolvePayloadFromCachedEntry(recentHit, recentHit.msgId);
        if (!resolved && recentHit.mediaType !== 'text') {
          try {
            const buf = await downloadViewOnceMedia(sock, recentHit, getRawCachedMessage(recentHit.msgId), _downloadFn);
            if (Buffer.isBuffer(buf) && buf.length > 0) {
              saveDecryptedMediaToDisk(recentHit.msgId, buf);
              resolved = {
                isText: false,
                mediaType: recentHit.mediaType || 'image',
                caption: recentHit.caption || '',
                mimetype: recentHit.mimetype || '',
                ptt: Boolean(recentHit.ptt),
                fileName: recentHit.fileName || '',
                buffer: buf
              };
            }
          } catch (err) {
            lastDownloadErr = err;
          }
        }
      }
    }

    if (!resolved) {
      await sendReact(sock, targetJid, msg?.key, '❌');
      if (lastDownloadErr) {
        console.error('Error membaca media View Once:', lastDownloadErr.message);
        if (/empty media key|cannot derive/i.test(lastDownloadErr?.message || '')) {
          return '⚠️ Media View Once tidak dapat didekripsi karena WhatsApp mengosongkan kunci media (mediaKey) pada perangkat tertaut.';
        }
        return `⚠️ Gagal membuka media View Once: ${lastDownloadErr.message}`;
      }
      if (cached?.status === 'unavailable_view_once') {
        console.warn(`[RVO] Media View Once ditahan server WhatsApp untuk stanzaId=${stanzaId}`);
        return '⚠️ Media View Once ini tidak dapat dibuka karena WhatsApp membatasi pengiriman media sekali lihat ke perangkat tertaut (WhatsApp Web/Bot), sehingga medianya tidak pernah diterima bot.';
      }
      const hasAnyMedia = Boolean(
        quotedExtracted?.mediaType && quotedExtracted.mediaType !== 'text'
      ) || Boolean(quotedExtracted?.isViewOnceOrSpoiler);
      if (!hasAnyMedia && !isViewOnceQuoted) {
        return '⚠️ Pesan yang di-reply bukan media View Once (foto/video/audio/dokumen/stiker/teks).';
      }
      return '⚠️ Media View Once tidak dapat diunduh karena WhatsApp membatasi/menghapus tautan media sekali lihat pada perangkat tertaut (atau pesan dikirim sebelum bot aktif/restart dan melewati batas cache 24 jam).';
    }

    const originalCaption = resolved.caption || undefined;
    const isImage = resolved.mediaType === 'image';
    const isVideo = resolved.mediaType === 'video';
    const isAudio = resolved.mediaType === 'audio';
    const isDocument = resolved.mediaType === 'document';
    const isSticker = resolved.mediaType === 'sticker';

    if (resolved.isText || resolved.mediaType === 'text') {
      await sock.sendMessage(targetJid, {
        text: resolved.caption
      }, { quoted: msg });
    } else if (isImage) {
      const jpegThumbnail = generateFfmpegThumbnail(resolved.buffer, false);
      await sock.sendMessage(targetJid, {
        image: resolved.buffer,
        mimetype: resolved.mimetype || 'image/jpeg',
        jpegThumbnail,
        ...(originalCaption ? { caption: originalCaption } : {})
      }, { quoted: msg });
    } else if (isVideo) {
      const jpegThumbnail = generateFfmpegThumbnail(resolved.buffer, true);
      await sock.sendMessage(targetJid, {
        video: resolved.buffer,
        mimetype: resolved.mimetype || 'video/mp4',
        jpegThumbnail,
        ...(originalCaption ? { caption: originalCaption } : {})
      }, { quoted: msg });
    } else if (isAudio) {
      await sock.sendMessage(targetJid, {
        audio: resolved.buffer,
        mimetype: resolved.mimetype || 'audio/ogg; codecs=opus',
        ptt: !!resolved.ptt
      }, { quoted: msg });
    } else if (isDocument) {
      await sock.sendMessage(targetJid, {
        document: resolved.buffer,
        mimetype: resolved.mimetype || 'application/octet-stream',
        fileName: resolved.fileName || `viewonce_${Date.now()}`,
        ...(originalCaption ? { caption: originalCaption } : {})
      }, { quoted: msg });
    } else if (isSticker) {
      await sock.sendMessage(targetJid, {
        sticker: resolved.buffer
      }, { quoted: msg });
    }

    await sendReact(sock, targetJid, msg?.key, '✅');
    console.log(`[RVO] Terkirim ${resolved.mediaType} (${resolved.buffer?.length || 0} bytes)`);
    return null;
  } catch (err) {
    await sendReact(sock, targetJid, msg?.key, '❌');
    console.error('Error membaca media View Once:', err.message);
    if (/empty media key|cannot derive/i.test(err?.message || '')) {
      return '⚠️ Media View Once tidak dapat didekripsi karena WhatsApp mengosongkan kunci media (mediaKey) pada perangkat tertaut.';
    }
    return `⚠️ Gagal membuka media View Once: ${err.message}`;
  }
}
// #endregion [01]

// #region [02] KONFIGURASI & OTORISASI LIMIT
// ============================================================================
// [02] FORMATTER DURASI & KLIEN API KONFIGURASI LIMIT (`/bot/limits*`)
// ============================================================================

export function formatLimitDuration(seconds) {
  const sec = Math.max(0, parseInt(seconds, 10) || 0);
  if (sec === 0) return '0d';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m > 0 && s > 0) return `${m}m ${s}d`;
  if (m > 0) return `${m}m`;
  return `${s}d`;
}

export async function isAuthorizedLimitUser(senderJid, groupId = null, devConfig = process.env.DEVELOPER_NUMBER) {
  if (isDeveloper(senderJid, devConfig)) return true;
  const res = await backendGet('/bot/limits/auth', { senderJid, groupId: groupId || '' });
  return Boolean(res.authorized);
}

export async function getBotLimitConfig() {
  const res = await backendGet('/bot/limits');
  return res.config;
}

export async function updateBotLimitConfig(type, { enabled, window_seconds } = {}) {
  const res = await backendPost('/bot/limits/update', { type, enabled, window_seconds });
  return res.config;
}
// #endregion [02]

// #region [03] PELACAK COOLDOWN MEMORI USER
// ============================================================================
// [03] KLIEN API COOLDOWN PENGGUNA (AI, TT, STIKER)
// ============================================================================

export async function checkUserCooldown(type, userId) {
  if (!userId) return { allowed: true };
  return backendPost('/bot/limits/check', { type, userId });
}

export async function recordUserCooldown(type, userId) {
  if (!userId) return;
  await backendPost('/bot/limits/record', { type, userId });
}

export async function clearUserCooldown(type, userId) {
  if (!userId) return;
  await backendPost('/bot/limits/clear', { type, userId });
}

export async function resetAllUserCooldowns(type = null) {
  await backendPost('/bot/limits/reset', { type });
}
// #endregion [03]

// #region [04] HANDLER PERINTAH RAHASIA /limit
// ============================================================================
// [04] HANDLER PERINTAH RAHASIA `/limit`
// ============================================================================

/**
 * 📌 [handleLimitCommand] — Proses perintah rahasia `/limit`
 * ----------------------------------------------------------------------------
 * • Kegunaan : Memproses sub-perintah `/limit` (status, off, on, reset, atau
 *              angka detik) untuk mengatur rate limit sticker/ai/tt dari WA.
 * • Dipakai  : Command WA `/limit` di PM maupun grup (`bot/router.js`)
 * • Tabel DB : `bot_settings`
 * • Input    : sock, msg, remoteJid, senderJid, args, devNumber
 * • Output   : Promise<void>
 */
export async function handleLimitCommand(sock, msg, remoteJid, senderJid, args, devNumber) {
  const parts = (args || '').trim().split(/\s+/).filter(Boolean);
  const sub = parts[0]?.toLowerCase();
  const param = parts[1]?.toLowerCase();

  const configs = await getBotLimitConfig();

  // Kasus 1: /limit atau /limit status -> Tampilkan seluruh status (BISA DIAKSES SEMUA ORANG)
  if (!sub || sub === 'status') {
    const s = configs.sticker;
    const a = configs.ai;
    const t = configs.tt;

    const sStatus = s.enabled && s.window_seconds > 0 ? `Aktif (*${formatLimitDuration(s.window_seconds)}*)` : 'Dinonaktifkan (*0d*)';
    const aStatus = a.enabled && a.window_seconds > 0 ? `Aktif (*${formatLimitDuration(a.window_seconds)}*)` : 'Dinonaktifkan (*0d*)';
    const tStatus = t.enabled && t.window_seconds > 0 ? `Aktif (*${formatLimitDuration(t.window_seconds)}*)` : 'Dinonaktifkan (*0d*)';

    const text = `⚙️ *INFORMASI RATE LIMIT BOT*\n` +
      `────────────────────────────\n` +
      `🎨 *Stiker (/s, /brat, dll):*\n` +
      `   • Status: ${sStatus}\n` +
      `   • Cooldown: ${s.window_seconds} detik\n\n` +
      `🤖 *AI Assistant (/ai, @mention):*\n` +
      `   • Status: ${aStatus}\n` +
      `   • Cooldown: ${a.window_seconds} detik\n\n` +
      `🎥 *Downloader (/tt, /yt, /ig, /fb):*\n` +
      `   • Status: ${tStatus}\n` +
      `   • Cooldown: ${t.window_seconds} detik`;

    await sock.sendMessage(remoteJid, { text }, { quoted: msg });
    return;
  }

  const isAll = sub === 'all' || sub === '*';

  // Kasus 2: Subcommand tidak dikenal
  if (!isAll && !['sticker', 'ai', 'tt'].includes(sub)) {
    await sock.sendMessage(remoteJid, {
      text: `⚠️ Subcommand tidak valid. Pilihan: \`all\`, \`sticker\`, \`ai\`, \`tt\`, atau \`status\`.`
    }, { quoted: msg });
    return;
  }

  const targets = isAll ? ['sticker', 'ai', 'tt'] : [sub];

  const labelMap = {
    sticker: 'Pembuatan Stiker',
    ai: 'AI Assistant',
    tt: 'Downloader Video (/tt, /yt, /ig, /fb)'
  };

  // Kasus 3: /limit [sub] status atau /limit [sub] tanpa param (Status per fitur juga bisa dibaca semua orang)
  if (!param || param === 'status') {
    if (isAll) {
      return handleLimitCommand(sock, msg, remoteJid, senderJid, 'status', devNumber);
    }
    const c = configs[sub];
    const statusStr = c.enabled && c.window_seconds > 0 ? `Aktif (*${formatLimitDuration(c.window_seconds)}*)` : 'Dinonaktifkan (*0d*)';
    const text = `📊 *STATUS LIMIT ${labelMap[sub].toUpperCase()}*\n` +
      `────────────────────────────\n` +
      `• Status: ${statusStr}\n` +
      `• Cooldown: ${c.window_seconds} detik`;
    await sock.sendMessage(remoteJid, { text }, { quoted: msg });
    return;
  }

  // 2. Validasi Otorisasi Pengubahan: HANYA DEVELOPER YANG BERHAK MENGUBAH LIMIT
  if (!isDeveloper(senderJid, devNumber)) {
    await sock.sendMessage(remoteJid, {
      text: '⚠️ Akses ditolak: Hanya Developer yang berhak mengatur batas limit.'
    }, { quoted: msg });
    return;
  }

  // Kasus 4: Nonaktifkan (/limit [sub] off / 0)
  if (param === 'off' || param === '0' || param === 'mati' || param === 'disable') {
    for (const t of targets) {
      await updateBotLimitConfig(t, { enabled: false });
    }
    const targetLabel = isAll ? 'Seluruh fitur (*Stiker*, *AI*, *Downloader*)' : `*${labelMap[sub]}*`;
    await sock.sendMessage(remoteJid, {
      text: `✅ Rate limit ${targetLabel} berhasil *dinonaktifkan* (0d).`
    }, { quoted: msg });
    return;
  }

  // Kasus 5: Aktifkan kembali (/limit [sub] on)
  if (param === 'on' || param === 'aktif' || param === 'enable') {
    for (const t of targets) {
      let windowSec = configs[t].window_seconds;
      if (!windowSec || windowSec <= 0) {
        windowSec = t === 'sticker' ? 120 : t === 'ai' ? 30 : 60;
      }
      await updateBotLimitConfig(t, { enabled: true, window_seconds: windowSec });
    }
    const targetLabel = isAll ? 'Seluruh fitur (*Stiker*, *AI*, *Downloader*)' : `*${labelMap[sub]}*`;
    await sock.sendMessage(remoteJid, {
      text: `✅ Rate limit ${targetLabel} berhasil *diaktifkan*.`
    }, { quoted: msg });
    return;
  }

  // Kasus 6: Input angka detik (/limit [sub] [angka])
  const seconds = parseInt(param, 10);
  if (isNaN(seconds) || seconds < 0) {
    await sock.sendMessage(remoteJid, {
      text: `⚠️ Masukkan durasi cooldown dalam angka detik (contoh: \`/limit ${sub} 90\`).`
    }, { quoted: msg });
    return;
  }

  if (seconds === 0) {
    for (const t of targets) {
      await updateBotLimitConfig(t, { enabled: false, window_seconds: 0 });
    }
    const targetLabel = isAll ? 'Seluruh fitur (*Stiker*, *AI*, *Downloader*)' : `*${labelMap[sub]}*`;
    await sock.sendMessage(remoteJid, {
      text: `✅ Rate limit ${targetLabel} berhasil *dinonaktifkan* (0d).`
    }, { quoted: msg });
    return;
  }

  for (const t of targets) {
    await updateBotLimitConfig(t, { enabled: true, window_seconds: seconds });
  }
  const formatted = formatLimitDuration(seconds);
  const targetLabel = isAll ? 'Seluruh fitur (*Stiker*, *AI*, *Downloader*)' : `*${labelMap[sub]}*`;
  await sock.sendMessage(remoteJid, {
    text: `✅ Rate limit ${targetLabel} berhasil diatur ke *${formatted}* (${seconds} detik).`
  }, { quoted: msg });
}
// #endregion [04]
