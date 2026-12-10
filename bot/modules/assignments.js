/**
 * ============================================================================
 * 🗂️ NAMA FILE : bot/modules/assignments.js
 * 📦 MODUL     : Manajemen Tugas/PR, Resolusi Identitas WA & Pengingat Cron
 * 📝 RINGKASAN : Menyediakan helper konversi LID <-> Nomor HP WhatsApp,
 *                validasi hak akses Developer & Pengurus Kelas (`isClassAdmin`),
 *                CRUD Tugas/PR beserta lampiran foto, dan penjadwal pengingat
 *                tugas otomatis pukul 19:00 WIB ke kelas induk & grup cabang.
 * ============================================================================
 * 🧭 DAFTAR ISI (Gunakan Ctrl+F + kode [01], [02], dst. untuk melompat):
 *   [01] RESOLUSI IDENTITAS WA (LID <-> HP) — resolveLidToPhone, resolvePhoneToLid,
 *                                             normalizeIndonesianPhone
 *   [02] VALIDASI HAK AKSES ADMIN/DEV       — isDeveloper, isClassAdmin
 *   [03] QUERY & CRUD TUGAS/PR + FOTO       — getActiveAssignments, getAllAssignments,
 *                                             getAssignmentDetail, addAssignment,
 *                                             completeAssignment, deleteAssignment
 *   [04] CRON PENGINGAT TUGAS JAM 19:00     — setupAssignmentCron
 * ============================================================================
 */

import { backendGet, backendPost, backendDelete } from '../lib/backend-client.js';
import cron from 'node-cron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// #region [01] RESOLUSI IDENTITAS WA (LID <-> HP)
// ============================================================================
// [01] RESOLUSI IDENTITAS WHATSAPP (`LID` <-> `NOMOR HP` & NORMALISASI)
// ============================================================================

/**
 * 📌 [resolveLidToPhone] — Mengubah ID anonim LID Baileys ke nomor HP asli
 * ----------------------------------------------------------------------------
 * • Kegunaan : Membaca file reverse mapping sesi Baileys di `auth_info_baileys/`
 *              untuk mencocokkan pengirim berformat `@lid` dengan nomor HP.
 * • Dipakai  : `isDeveloper`, `isClassAdmin`, `isWhatsAppAdmin`, `secret.js`, `router.js`
 * • Input    : lid (string ID `@lid`)
 * • Output   : string | null (nomor telepon jika ditemukan)
 */
export function resolveLidToPhone(lid) {
  try {
    const cleanLid = lid.replace(/[^0-9]/g, '');
    const reverseFile = path.resolve('auth_info_baileys', `lid-mapping-${cleanLid}_reverse.json`);
    if (fs.existsSync(reverseFile)) {
      return JSON.parse(fs.readFileSync(reverseFile, 'utf8'));
    }
  } catch {}
  return null;
}

/**
 * 📌 [resolvePhoneToLid] — Mengubah nomor telepon WA ke ID LID Baileys
 * ----------------------------------------------------------------------------
 * • Kegunaan : Membaca file forward mapping di `auth_info_baileys/` agar
 *              nomor HP dapat dicocokkan dengan peserta grup berformat `@lid`.
 * • Dipakai  : `isDeveloper`, `isWhatsAppAdmin`, `secret.js`
 * • Input    : phone (string nomor telepon)
 * • Output   : string | null (LID jika ditemukan)
 */
export function resolvePhoneToLid(phone) {
  try {
    const cleanPhone = phone.replace(/[^0-9]/g, '');
    const mappingFile = path.resolve('auth_info_baileys', `lid-mapping-${cleanPhone}.json`);
    if (fs.existsSync(mappingFile)) {
      return JSON.parse(fs.readFileSync(mappingFile, 'utf8'));
    }
  } catch {}
  return null;
}

/**
 * 📌 [normalizeIndonesianPhone] — Menormalkan awalan nomor HP ke format `628...`
 * ----------------------------------------------------------------------------
 * • Kegunaan : Mengubah awalan `08xxx` atau `8xxx` menjadi `628xxx` tanpa
 *              karakter non-angka agar konsisten untuk pencocokan JID.
 * • Dipakai  : `isDeveloper`, `secret.js`, `router.js`
 * • Input    : num (string nomor HP mentah)
 * • Output   : string (digit bersih berawalan `62...`)
 */
export function normalizeIndonesianPhone(num) {
  let clean = (num || '').replace(/[^0-9]/g, '');
  if (clean.startsWith('0')) clean = '62' + clean.slice(1);
  else if (clean.startsWith('8')) clean = '62' + clean;
  return clean;
}
// #endregion [01]

// #region [02] VALIDASI HAK AKSES ADMIN/DEV
// ============================================================================
// [02] VALIDASI HAK AKSES DEVELOPER & ADMIN KELAS (`isDeveloper`, `isClassAdmin`)
// ============================================================================

/**
 * 📌 [isDeveloper] — Mengecek apakah pengirim terdaftar sebagai Developer Bot
 * ----------------------------------------------------------------------------
 * • Kegunaan : Membandingkan JID/LID pengirim (termasuk hasil resolusi LID)
 *              terhadap daftar nomor pada env `DEVELOPER_NUMBER`.
 * • Dipakai  : `isClassAdmin`, `bot/router.js` (`/off`, `/on`, `/limit`, dll)
 * • Input    : senderJid (string), devConfig (string daftar nomor dipisah koma)
 * • Output   : boolean (`true` jika pengirim adalah Developer)
 */
export function isDeveloper(senderJid, devConfig = process.env.DEVELOPER_NUMBER) {
  if (!devConfig || !senderJid) return false;

  const cleanJid = senderJid.replace(/:.*@/, '@');
  const senderDigits = cleanJid.split('@')[0];
  const isLid = cleanJid.endsWith('@lid');

  const devList = devConfig.split(',').map(d => d.trim().replace(/[^0-9]/g, '')).filter(Boolean);

  for (const rawDev of devList) {
    const devNormalized = normalizeIndonesianPhone(rawDev);
    if (senderDigits === rawDev || senderDigits === devNormalized) return true;

    if (isLid) {
      const resolvedPhone = resolveLidToPhone(senderDigits);
      if (resolvedPhone) {
        const resolvedNormalized = normalizeIndonesianPhone(resolvedPhone);
        if (resolvedPhone === rawDev || resolvedNormalized === devNormalized) {
          return true;
        }
      }
    } else {
      const senderNormalized = normalizeIndonesianPhone(senderDigits);
      if (senderNormalized === devNormalized) return true;

      const devLid = resolvePhoneToLid(rawDev) || resolvePhoneToLid(devNormalized);
      if (devLid && senderDigits === devLid) {
        return true;
      }
    }
  }

  return false;
}

/**
 * 📌 [isClassAdmin] — Mengecek apakah pengirim adalah Admin Kelas di bot
 * ----------------------------------------------------------------------------
 * • Kegunaan : Memastikan pengirim berstatus Developer atau terdaftar sebagai
 *              `KETUA` / `SEKRETARIS` di tabel `class_roles` kelas tersebut.
 * • Dipakai  : `bot/router.js` (perintah kelola siswa, jadwal, tugas, struktur)
 * • Tabel DB : `class_roles`
 * • Input    : groupId, senderJid, devNumber
 * • Output   : boolean
 */
export async function isClassAdmin(groupId, senderJid, devNumber) {
  if (isDeveloper(senderJid, devNumber)) {
    return true;
  }
  const cleanJid = (senderJid || '').replace(/:.*@/, '@');
  const resolvedPhone = cleanJid.endsWith('@lid') ? (resolveLidToPhone(cleanJid) || '') : '';
  const res = await backendGet('/bot/assignments/auth', { groupId, senderJid, resolvedPhone });
  return Boolean(res.isClassAdmin);
}
// #endregion [02]

// #region [03] QUERY & CRUD TUGAS/PR + FOTO
// ============================================================================
// [03] QUERY & CRUD TUGAS / PR VIA BACKEND API
// ============================================================================

export async function getActiveAssignments(groupId) {
  const res = await backendGet('/bot/assignments/active', { groupId });
  return res.text;
}

export async function getAllAssignments(groupId) {
  const res = await backendGet('/bot/assignments/all', { groupId });
  return res.text;
}

export async function getAssignmentDetail(groupId, id) {
  const res = await backendGet('/bot/assignments/detail', { groupId, id });
  return { text: res.text, imagePath: res.imagePath || null };
}

export async function addAssignment(groupId, textArgs, creatorName, imageBuffer = null) {
  const imageBase64 = Buffer.isBuffer(imageBuffer) ? imageBuffer.toString('base64') : null;
  const res = await backendPost('/bot/assignments', { groupId, textArgs, creatorName, imageBase64 });
  return res.text;
}

export async function completeAssignment(groupId, id) {
  const res = await backendPost('/bot/assignments/complete', { groupId, id });
  return res.text;
}

export async function deleteAssignment(groupId, id) {
  const res = await backendDelete('/bot/assignments', { groupId, id });
  return res.text;
}
// #endregion [03]

// #region [04] CRON PENGINGAT TUGAS JAM 19:00
// ============================================================================
// [04] SCHEDULER CRON PENGINGAT TUGAS OTOMATIS PUKUL 19:00 WIB
// ============================================================================

export function setupAssignmentCron(sock) {
  cron.schedule('0 19 * * *', async () => {
    console.log('[CRON] Menjalankan pengecekan pengingat PR pukul 19.00 WIB...');
    try {
      const data = await backendGet('/bot/assignments/cron-pending');
      const reminders = data.reminders || [];
      for (const r of reminders) {
        let msg = `⚠️ *PENGINGAT DEADLINE TUGAS (<= 24 JAM)* ⚠️
`;
        msg += `Kelas: *${r.className}*
────────────────────────────

`;
        for (const a of (r.urgentAssignments || [])) {
          msg += `📌 *${a.subject}*
`;
          msg += `⏰ *Batas Waktu:* \`\`\`${a.deadline}\`\`\`
`;
          msg += `📝 *Deskripsi:* ${a.description}

`;
        }
        msg += `Segera selesaikan tugas sebelum batas waktu! 💪`;

        for (const targetJid of (r.targetGroups || [])) {
          try {
            await sock.sendMessage(targetJid, { text: msg });
          } catch (err) {
            console.error(`Gagal mengirim pengingat PR ke grup ${targetJid}:`, err.message);
          }
        }
      }
    } catch (err) {
      console.error('[CRON] Gagal mengambil daftar pengingat PR:', err.message);
    }
  }, {
    timezone: process.env.TIMEZONE || 'Asia/Jakarta'
  });

  console.log('[CRON] Scheduler pengingat PR pukul 19.00 WIB aktif.');
}
// #endregion [04]