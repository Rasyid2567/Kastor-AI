/**
 * ============================================================================
 * 🗂️ NAMA FILE : bot/connection.js
 * 📦 MODUL     : Pengelola Koneksi Socket WhatsApp (Baileys)
 * 📝 RINGKASAN : Mengelola sesi autentikasi QR/kredensial Baileys, auto-reconnect
 *                saat koneksi terputus, mengaktifkan cron pengingat tugas dan
 *                sinkronisasi nama grup saat online, serta meneruskan pesan
 *                masuk ke `routeMessage`.
 * ============================================================================
 * 🧭 DAFTAR ISI (Gunakan Ctrl+F + kode [01], [02], dst. untuk melompat):
 *   [01] KONFIGURASI PATH & SOCKET BAILEYS — resolveWhatsAppWebVersion & startWhatsAppSocket
 *   [02] EVENT KONEKSI, QR CODE & RECONNECT — listener `connection.update`
 *   [03] SINKRONISASI GRUP & CRON TUGAS    — setupAssignmentCron & syncMetadata
 *   [04] LISTENER PESAN MASUK WHATSAPP     — listener `messages.upsert`
 * ============================================================================
 */

// #region [01] KONFIGURASI PATH & SOCKET BAILEYS
// ============================================================================
// [01] KONFIGURASI PATH & SOCKET BAILEYS
// ============================================================================
import { makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestWaWebVersion, fetchLatestBaileysVersion } from '@whiskeysockets/baileys';
import qrcode from 'qrcode-terminal';
import pino from 'pino';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeMessage, extractMessageText } from './router.js';
import { setupAssignmentCron } from './modules/assignments.js';
import { syncWhatsAppGroupMetadata } from './modules/classes.js';
import { attachViewOnceSocketHooks } from './modules/secret.js';
import { patchWaProtoForAudioSticker } from './lib/audio-sticker.js';

patchWaProtoForAudioSticker();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const authPath = path.resolve(__dirname, '../auth_info_baileys');

const FALLBACK_WA_VERSION = [2, 3000, 1057620564];
let lastKnownWaVersion = null;
let reconnectAttempts = 0;

/**
 * 📌 [resolveWhatsAppWebVersion] — Mengambil versi WhatsApp Web terbaru secara tangguh
 * ----------------------------------------------------------------------------
 * • Urutan prioritas:
 *   1. `fetchLatestWaWebVersion()` langsung dari `web.whatsapp.com/sw.js`
 *   2. `fetchLatestBaileysVersion()` jika `isLatest === true`
 *   3. Cache versi sukses terakhir di memori (`lastKnownWaVersion`)
 *   4. Fallback bawaan `FALLBACK_WA_VERSION`
 */
export async function resolveWhatsAppWebVersion({
  fetchWaWeb = fetchLatestWaWebVersion,
  fetchBaileys = fetchLatestBaileysVersion,
} = {}) {
  try {
    const waRes = await fetchWaWeb();
    if (Array.isArray(waRes?.version) && waRes.version.length === 3 && waRes.isLatest) {
      lastKnownWaVersion = waRes.version;
      return { version: waRes.version, isLatest: true, source: 'wa-web' };
    }
  } catch {}

  try {
    const baileysRes = await fetchBaileys();
    if (Array.isArray(baileysRes?.version) && baileysRes.version.length === 3 && baileysRes.isLatest) {
      lastKnownWaVersion = baileysRes.version;
      return { version: baileysRes.version, isLatest: true, source: 'baileys' };
    }
  } catch {}

  if (lastKnownWaVersion) {
    return { version: lastKnownWaVersion, isLatest: false, source: 'cache' };
  }

  return { version: FALLBACK_WA_VERSION, isLatest: false, source: 'fallback' };
}

/**
 * 📌 [startWhatsAppSocket] — Membuka dan mengelola koneksi WhatsApp Baileys
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menginisialisasi sesi multi-file di `auth_info_baileys/`,
 *              menampilkan QR login jika belum tertaut, menjaga koneksi agar
 *              reconnect otomatis, menyalakan cron tugas, dan mendengarkan pesan.
 * • Dipakai  : `bot/index.js` saat aplikasi bot dijalankan
 * • Input    : Tidak ada
 * • Output   : Promise<WASocket> (instance socket aktif Baileys)
 */
export async function startWhatsAppSocket() {
  const { state, saveCreds } = await useMultiFileAuthState(authPath);
  const { version, isLatest, source } = await resolveWhatsAppWebVersion();

  console.log(`[SOCKET] Menghubungkan ke WhatsApp Web versi ${version.join('.')} (Latest: ${isLatest}, Source: ${source})...`);

  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'warn' }),
    printQRInTerminal: false,
    syncFullHistory: false,
    browser: ['Ubuntu', 'Chrome', '22.04.4']
  });

  // Hindari auto-thumbnail via sharp/libvips di Baileys (memicu SIGILL pada CPU tanpa SSE4.2)
  const rawSendMessage = sock.sendMessage.bind(sock);
  sock.sendMessage = (jid, content, options) => {
    if (content && typeof content === 'object' && (content.image || content.video) && typeof content.jpegThumbnail === 'undefined') {
      return rawSendMessage(jid, { ...content, jpegThumbnail: null }, options);
    }
    return rawSendMessage(jid, content, options);
  };

  sock.ev.on('creds.update', saveCreds);
  attachViewOnceSocketHooks(sock);
// #endregion [01]

// #region [02] EVENT KONEKSI, QR CODE & RECONNECT
// ============================================================================
// [02] EVENT KONEKSI, QR CODE & RECONNECT OTOMATIS
// ============================================================================
  let reconnectScheduled = false;
  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log('\n============================================================');
      console.log('📌 SCAN QR CODE DI BAWAH INI UNTUK MENGHUBUNGKAN BOT WHATSAPP:');
      console.log('============================================================\n');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const reasonMsg = lastDisconnect?.error?.message;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut && statusCode !== DisconnectReason.connectionReplaced;
      const retryDelayMs = Math.min(3000 * Math.pow(2, reconnectAttempts), 30000);
      console.log(`[SOCKET] Koneksi terputus (Status: ${statusCode || 'unknown'}${reasonMsg ? ` - ${reasonMsg}` : ''}). Mencoba menghubungkan kembali? ${shouldReconnect}${shouldReconnect ? ` (dalam ${Math.round(retryDelayMs / 1000)} dtk)` : ''}`);
      try {
        sock.ws?.close();
      } catch {}
      if (shouldReconnect && !reconnectScheduled) {
        reconnectScheduled = true;
        reconnectAttempts += 1;
        setTimeout(() => {
          startWhatsAppSocket().catch((err) => {
            console.error('[SOCKET] Gagal melakukan reconnect:', err);
          });
        }, retryDelayMs);
      }
    } else if (connection === 'open') {
      reconnectAttempts = 0;
      console.log('\n============================================================');
      console.log('✅ BOT WHATSAPP KELAS (Kastor AI) BERHASIL TERHUBUNG & AKTIF!');
      console.log(`🤖 ID Bot: ${sock.user?.id}`);
      console.log('============================================================\n');

// #region [03] SINKRONISASI GRUP & CRON TUGAS
      // ========================================================================
      // [03] SINKRONISASI GRUP & CRON PENGINGAT TUGAS OTOMATIS
      // ========================================================================
      // Aktifkan scheduler cron pengingat PR (berjalan otomatis jika ada PR yang diinput)
      setupAssignmentCron(sock);

      // Sinkronkan nama WhatsApp nyata (group subject) untuk grup kelas dan grup cabang
      syncWhatsAppGroupMetadata(sock).catch(err => {
        console.warn('[SYNC-GROUPS] Gagal saat inisialisasi awal:', err.message);
      });
// #endregion [03]
    }
  });
// #endregion [02]

// #region [04] LISTENER PESAN MASUK WHATSAPP
// ============================================================================
// [04] LISTENER PESAN MASUK WHATSAPP (MESSAGES.UPSERT)
// ============================================================================
  sock.ev.on('messages.upsert', async (m) => {
    for (const msg of m.messages || []) {
      const msgKeys = msg?.message ? Object.keys(msg.message).join(',') : 'stub';
      const preview = msg?.message ? extractMessageText(msg).slice(0, 40).replace(/\s+/g, ' ') : '';
      if (preview.startsWith('/') || preview.startsWith('.') || m.type !== 'notify' || !msg?.message) {
        console.log(`[MSG-IN] type=${m.type} jid=${msg?.key?.remoteJid || '?'} fromMe=${!!msg?.key?.fromMe} keys=${msgKeys} text=${JSON.stringify(preview)}`);
      }
    }

    if (m.type !== 'notify') return;

    for (const msg of m.messages) {
      if (!msg.message) continue;

      // Jika pesan dari diri sendiri (fromMe), izinkan perintah '/' atau '.'
      if (msg.key.fromMe) {
        const text = extractMessageText(msg);
        if (!text || (!text.startsWith('/') && !text.startsWith('.'))) continue;
      }

      try {
        await routeMessage(sock, msg);
      } catch (err) {
        console.error('[ROUTER ERROR]:', err);
      }
    }
  });

  return sock;
}
// #endregion [04]
