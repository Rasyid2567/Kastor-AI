/**
 * ============================================================================
 * 🗂️ NAMA FILE : backend/src/services/assignments.js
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

import { db, getLinkedGroups, resolveClassGroupId, isGroupDisabled } from '../../../database/schema.js';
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
export function isClassAdmin(groupId, senderJid, devNumber) {
  if (isDeveloper(senderJid, devNumber)) {
    return true;
  }

  groupId = resolveClassGroupId(groupId);
  const cleanJid = senderJid.replace(/:.*@/, '@');
  const role = db.prepare(`
    SELECT role FROM class_roles 
    WHERE group_id = ? AND (phone_number = ? OR phone_number = ?)
      AND role IN ('KETUA', 'SEKRETARIS')
  `).get(groupId, cleanJid, senderJid);

  if (role) return true;

  if (cleanJid.endsWith('@lid')) {
    const phone = resolveLidToPhone(cleanJid);
    if (phone) {
      const roleByPhone = db.prepare(`
        SELECT role FROM class_roles 
        WHERE group_id = ? AND (phone_number LIKE ? OR phone_number = ?)
          AND role IN ('KETUA', 'SEKRETARIS')
      `).get(groupId, `%${phone}%`, `${phone}@s.whatsapp.net`);
      if (roleByPhone) return true;
    }
  }

  return false;
}
// #endregion [02]

// #region [03] QUERY & CRUD TUGAS/PR + FOTO
// ============================================================================
// [03] QUERY & CRUD TUGAS / PR BESERTA LAMPIRAN FOTO
// ============================================================================

/**
 * 📌 [getActiveAssignments] — Mengambil daftar tugas yang belum melewati tenggat
 * ----------------------------------------------------------------------------
 * • Kegunaan : Memuat daftar PR dengan `is_completed = 0` dan `deadline >= now`
 *              lalu memformatnya untuk command WhatsApp `/tugas`.
 * • Dipakai  : `bot/router.js` (`/tugas`)
 * • Tabel DB : `assignments`
 * • Input    : groupId (string JID grup WA)
 * • Output   : string (pesan daftar tugas aktif)
 */
export function getActiveAssignments(groupId) {
  groupId = resolveClassGroupId(groupId);
  const items = db.prepare(`
    SELECT * FROM assignments 
    WHERE group_id = ? AND is_completed = 0 AND deadline >= datetime('now', 'localtime')
    ORDER BY deadline ASC
  `).all(groupId);

  if (items.length === 0) {
    return `🎉 *Tidak ada tugas aktif!*\nSemua tugas telah selesai atau belum ada tugas baru yang ditambahkan. Gunakan \`/tugas all\` untuk riwayat tugas.`;
  }

  let text = `📝 *DAFTAR TUGAS AKTIF*\n`;
  text += `────────────────────────────\n\n`;

  items.forEach(item => {
    text += `📌 *[ID: \`\`\`${item.id}\`\`\`]* *${item.subject}*\n`;
    text += `⏰ *Tenggat:* \`\`\`${item.deadline}\`\`\`\n`;
    text += `📖 *Keterangan:* ${item.description}\n`;
    text += `👤 *Dibuat oleh:* ${item.created_by}\n\n`;
  });

  text += `💡 _Ketik \`/tugas detail [id]\` untuk rincian tugas._`;
  return text;
}

/**
 * 📌 [getAllAssignments] — Menampilkan 20 riwayat tugas terbaru (aktif & selesai)
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menampilkan daftar seluruh riwayat tugas milik kelas untuk
 *              command `/tugas all`.
 * • Dipakai  : `bot/router.js` (`/tugas all`)
 * • Tabel DB : `assignments`
 * • Input    : groupId (string JID grup WA)
 * • Output   : string
 */
export function getAllAssignments(groupId) {
  groupId = resolveClassGroupId(groupId);
  const items = db.prepare(`
    SELECT * FROM assignments 
    WHERE group_id = ? 
    ORDER BY id DESC LIMIT 20
  `).all(groupId);

  if (items.length === 0) {
    return `ℹ️ Belum ada riwayat tugas untuk kelas ini.`;
  }

  let text = `📚 *SELURUH RIWAYAT TUGAS*\n`;
  text += `────────────────────────────\n\n`;

  items.forEach(item => {
    const status = item.is_completed ? '✅ Selesai' : '⏳ Belum Selesai';
    text += `• *[ID: \`\`\`${item.id}\`\`\`]* ${item.subject} (${status})\n  ⏰ Deadline: ${item.deadline}\n`;
  });

  return text;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const uploadsDir = path.resolve(__dirname, '../../../uploads/assignments');

if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

/**
 * 📌 [getAssignmentDetail] — Mengambil detail lengkap satu tugas beserta fotonya
 * ----------------------------------------------------------------------------
 * • Kegunaan : Mengambil rincian satu tugas berdasarkan ID dan mengecek apakah
 *              terdapat berkas gambar lampiran di `uploads/assignments/`.
 * • Dipakai  : `bot/router.js` (`/tugas detail [id]`)
 * • Tabel DB : `assignments`
 * • Input    : groupId (string), id (number|string ID tugas)
 * • Output   : Object { text: string, imagePath: string | null }
 */
export function getAssignmentDetail(groupId, id) {
  groupId = resolveClassGroupId(groupId);
  const item = db.prepare('SELECT * FROM assignments WHERE group_id = ? AND id = ?').get(groupId, id);
  if (!item) {
    return { text: `⚠️ Tugas dengan ID \`\`\`${id}\`\`\` tidak ditemukan.`, imagePath: null };
  }

  const status = item.is_completed ? '✅ Selesai' : '⏳ Belum Selesai';

  let text = `📋 *RINCIAN TUGAS [ID: \`\`\`${item.id}\`\`\`]*\n`;
  text += `────────────────────────────\n`;
  text += `📖 *Mata Pelajaran:* ${item.subject}\n`;
  text += `⏰ *Batas Waktu (Deadline):* \`\`\`${item.deadline}\`\`\`\n`;
  text += `📌 *Status:* ${status}\n`;
  text += `👤 *Pemberi Tugas:* ${item.created_by}\n`;
  text += `📝 *Deskripsi / Instruksi:*\n${item.description}\n`;
  if (item.image_path && fs.existsSync(item.image_path)) {
    text += `\n🖼️ _(Terdapat lampiran gambar pada tugas ini)_`;
  }

  return { text, imagePath: (item.image_path && fs.existsSync(item.image_path)) ? item.image_path : null };
}

/**
 * 📌 [addAssignment] — Menambahkan tugas/PR baru dengan opsional lampiran foto
 * ----------------------------------------------------------------------------
 * • Kegunaan : Mem-parsing format `[mapel] | [YYYY-MM-DD HH:mm] | [keterangan]`,
 *              menyimpan lampiran foto jika ada, dan menyisipkan baris ke DB.
 * • Dipakai  : `bot/router.js` (`/tugas add`)
 * • Tabel DB : `assignments`
 * • Input    : groupId, textArgs, creatorName, imageBuffer (Buffer|null)
 * • Output   : string (pesan konfirmasi beserta ID tugas)
 */
export function addAssignment(groupId, textArgs, creatorName, imageBuffer = null) {
  groupId = resolveClassGroupId(groupId);
  const parts = textArgs.split('|').map(p => p.trim());
  if (parts.length < 3) {
    return `⚠️ Format salah!\nGunakan: \`/tugas add [mapel] | [YYYY-MM-DD HH:mm] | [keterangan]\`\nContoh: \`/tugas add Web | 2026-10-15 23:59 | Bikin Navbar CSS\``;
  }

  const [subject, deadlineStr, description] = parts;

  // Validasi deadline string
  const deadlineDate = new Date(deadlineStr);
  if (isNaN(deadlineDate.getTime())) {
    return `⚠️ Format tanggal tidak valid. Gunakan format standar: \`YYYY-MM-DD HH:mm\` (Contoh: 2026-10-15 23:59).`;
  }

  let savedImagePath = null;
  if (imageBuffer) {
    const filename = `pr_${Date.now()}_${Math.random().toString(36).substring(7)}.jpg`;
    savedImagePath = path.join(uploadsDir, filename);
    fs.writeFileSync(savedImagePath, imageBuffer);
  }

  const res = db.prepare(`
    INSERT INTO assignments (group_id, subject, description, deadline, created_by, is_completed, image_path)
    VALUES (?, ?, ?, ?, ?, 0, ?)
  `).run(groupId, subject, description, deadlineStr, creatorName, savedImagePath);

  let successMsg = `✅ *Tugas Berhasil Ditambahkan!*\n• *ID:* \`\`\`${res.lastInsertRowid}\`\`\`\n• *Mapel:* ${subject}\n• *Deadline:* ${deadlineStr}`;
  if (savedImagePath) {
    successMsg += `\n🖼️ *Lampiran:* Gambar tersimpan`;
  }
  return successMsg;
}

/**
 * 📌 [completeAssignment] — Menandai status tugas menjadi selesai (`is_completed = 1`)
 * ----------------------------------------------------------------------------
 * • Kegunaan : Memperbarui status tugas berdasarkan ID agar tidak muncul lagi
 *              di daftar tugas aktif dan cron pengingat.
 * • Dipakai  : `bot/router.js` (`/tugas done [id]`)
 * • Tabel DB : `assignments`
 * • Input    : groupId, id
 * • Output   : string
 */
export function completeAssignment(groupId, id) {
  groupId = resolveClassGroupId(groupId);
  const res = db.prepare(`
    UPDATE assignments SET is_completed = 1 
    WHERE group_id = ? AND id = ?
  `).run(groupId, id);

  if (res.changes === 0) {
    return `⚠️ Tugas dengan ID \`\`\`${id}\`\`\` tidak ditemukan.`;
  }
  return `✅ Tugas dengan ID \`\`\`${id}\`\`\` berhasil ditandai sebagai *SELESAI*.`;
}

/**
 * 📌 [deleteAssignment] — Menghapus data tugas berdasarkan ID
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menghapus entri tugas milik kelas dari database SQLite.
 * • Dipakai  : `bot/router.js` (`/tugas del [id]`)
 * • Tabel DB : `assignments`
 * • Input    : groupId, id
 * • Output   : string
 */
export function deleteAssignment(groupId, id) {
  groupId = resolveClassGroupId(groupId);
  const res = db.prepare(`
    DELETE FROM assignments 
    WHERE group_id = ? AND id = ?
  `).run(groupId, id);

  if (res.changes === 0) {
    return `⚠️ Tugas dengan ID \`\`\`${id}\`\`\` tidak ditemukan.`;
  }
  return `🗑️ Tugas dengan ID \`\`\`${id}\`\`\` berhasil dihapus.`;
}
// #endregion [03]

