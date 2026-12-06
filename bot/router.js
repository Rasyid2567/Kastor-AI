/**
 * ============================================================================
 * 🗂️ NAMA FILE : bot/router.js
 * 📦 MODUL     : Router & Dispatcher Utama Pesan WhatsApp (PM & Grup)
 * 📝 RINGKASAN : Mengurai pesan & media masuk Baileys lalu mendistribusikan
 *                perintah ke sub-handler modular untuk Private Chat (PM),
 *                kontrol grup/siswa, jadwal, kas/keuangan, tugas/struktur/admin,
 *                media/downloader, fitur rahasia, serta Asisten AI (@Bot / /ai).
 * ============================================================================
 * 🧭 DAFTAR ISI (Gunakan Ctrl+F + kode [01], [02], dst. untuk melompat):
 *   [01] MENU BANTUAN PUBLIK                   — getHelpMenu
 *   [02] EKSTRAKSI PESAN, MEDIA & BIODATA      — extractContextInfo, extractQuotedText,
 *                                                detectMediaMessage, detectAttachedOrQuotedMedia,
 *                                                isBotJid, cleanAiPrompt, extractMessageText,
 *                                                parseStudentBiodataBlocks, handleOrtuCommand
 *   [03] HANDLER CHAT PRIBADI (PM)             — handlePrivateChatMessage
 *   [04] HANDLER GRUP: KONTROL, KELAS & SISWA  — handleGroupClassAndStudentCommands
 *   [05] HANDLER GRUP: JADWAL & JAM PELAJARAN  — handleGroupScheduleCommands
 *   [06] HANDLER GRUP: KAS, KEUANGAN & BENDAHARA — handleGroupFinanceCommands
 *   [07] HANDLER GRUP: TUGAS, STRUKTUR & ADMIN — handleGroupAcademicAndAdminCommands
 *   [08] HANDLER GRUP: MEDIA, STIKER, OCR & DL — handleGroupMediaCommands
 *   [09] HANDLER GRUP: FITUR RAHASIA & AI      — handleGroupSecretAndAiCommands
 *   [10] DISPATCHER UTAMA ROUTE MESSAGE        — routeMessage
 * ============================================================================
 */

import { getScheduleToday, getScheduleTomorrow, getScheduleByDay, getScheduleFull, getScheduleNow, searchScheduleByTeacher } from './modules/schedule.js';
import { getTreasurerRole, setWeeklyFee, parseChecklistText, parseExcelCash, getCashRecap, getStudentCashBill, setClassTreasurer, getClassTreasurers, removeClassTreasurer } from './modules/cash.js';
import { getFinancialSummary, getFormattedFinanceReport } from './modules/finance.js';
import { isClassAdmin, isDeveloper, getActiveAssignments, getAllAssignments, getAssignmentDetail, addAssignment, completeAssignment, deleteAssignment } from './modules/assignments.js';
import { handleTagAll, handleHideTag, getOrganizationStructure, setOrganizationPosition, deleteOrganizationPosition, handleRemind, isWhatsAppAdmin } from './modules/admin.js';
import { calculateMath, performOcr, createPdfFromImages, convertToSticker, convertToAudioSticker, extractAudioForSticker, convertStickerToImage, convertStickerToGif, generateBratImage, generateBratVideo, generateStickerMeme, generateEmojiMix, generateQuoteChat, checkStickerRateLimit, recordStickerUsage, removeStickerUsageById } from './modules/media.js';
import { sendAudioSticker } from './lib/audio-sticker.js';
import { parseStickerMetaArgs } from './lib/sticker-exif.js';
import {
  handleReadViewOnce,
  handleLimitCommand,
  checkUserCooldown,
  recordUserCooldown,
  clearUserCooldown,
  formatLimitDuration
} from './modules/secret.js';
import { askAiAssistant, extractTextFromDocument } from './modules/ai.js';
import { getSystemStatusInfo } from './modules/system.js';
import {
  linkGroupToClass,
  unlinkGroup,
  listLinkedGroups,
  getAvailableClasses,
  parseLinkArguments,
  updateLinkedGroupLabel,
  syncWhatsAppGroupMetadata
} from './modules/classes.js';
import { backendGet, backendPost, backendPatch, backendDelete } from './lib/backend-client.js';

async function resolveClassGroupId(groupId) {
  const res = await backendGet('/bot/classes/resolve', { groupId });
  return res.classGroupId;
}
async function isGroupDisabled(groupId) {
  const res = await backendGet('/bot/classes/resolve', { groupId });
  return Boolean(res.isDisabled);
}
async function setGroupDisabled(groupId) {
  await backendPost('/bot/classes/disable', { groupId });
}
async function setGroupEnabled(groupId) {
  await backendPost('/bot/classes/enable', { groupId });
}
import { handleDownloadCommand, safeReact, extractUrl } from './modules/downloader.js';
import { downloadMediaMessage, normalizeMessageContent } from '@whiskeysockets/baileys';

// #region [01] MENU BANTUAN PUBLIK
// ============================================================================
// [01] MENU BANTUAN PUBLIK (`/menu`, `/help`)
// ============================================================================

/**
 * 📌 [getHelpMenu] — Susun teks menu panduan publik perintah bot kelas
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menghasilkan teks bantuan daftar perintah resmi bot (catatan:
 *              perintah rahasia /rvo, /ortu, /off, /on, /limit sengaja ditiadakan).
 * • Dipakai  : Command WA `/menu`, `/help`, `bot/test/run-tests.js`
 * • Input    : -
 * • Output   : string teks menu WhatsApp
 */
export function getHelpMenu() {
  const line = '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━';
  return `📚 PANDUAN BOT KELAS
Kastor AI

${line}

⚙️ PENGATURAN
• \`/init [nama_kelas]\`
  ↳ Registrasi kelas (Admin)
• \`/link [nomor/nama]\`
  ↳ Hubungkan grup cabang (Putra/Putri)
• \`/link list\`
  ↳ Daftar grup yang terhubung
• \`/unlink\`
  ↳ Putuskan tautan grup cabang
• \`/siswa\`
  ↳ Daftar siswa
• \`/siswa detail [no/nama]\`
  ↳ Detail biodata siswa
• \`/siswa add [absen] | [nama] | [tag]\`
  ↳ Tambah siswa (Admin)
• \`/siswa import [daftar_teks]\`
  ↳ Impor banyak siswa (Admin)
• \`/siswa del [no]\`
  ↳ Hapus siswa (Admin)

${line}

📅 JADWAL PELAJARAN
• \`/jadwal\`
  ↳ Jadwal minggu ini
• \`/jadwal depan\`
  ↳ Jadwal minggu depan
• \`/jadwal lalu\`
  ↳ Jadwal minggu lalu
• \`/jadwal minggu [angka]\`
  ↳ Jadwal minggu tertentu
• \`/jadwal now\`
  ↳ Mapel yang berlangsung
• \`/jadwal cari [nama]\`
  ↳ Cari jadwal guru
• \`/jam [hari]\`
  ↳ Jam pelajaran
• \`/jadwal add [data]\`
  ↳ Tambah jadwal (Admin)
• \`/jadwal edit [data]\`
  ↳ Edit jadwal (Admin)
  Format: \`minggu | hari | TEORI/BENGKEL | mapel | guru | ruang | jam\`

${line}

💰 KAS & KEUANGAN KELAS
• \`/kas\`
  ↳ Tagihan kas pribadi
• \`/kas list\`
  ↳ Rekap tunggakan siswa
• \`/keuangan\` atau \`/saldo\`
  ↳ Laporan saldo kas & buku kas
• \`/kas set [nominal]\`
  ↳ Atur tarif kas (Bendahara/Admin)
• \`/bendahara\`
  ↳ Info bendahara
• \`/bendahara set @tag\`
  ↳ Atur bendahara (Admin)
  Bendahara via PM:
  - Kirim ceklis kas (Contoh: \`1. nama✅\`)
  - Kirim rekap kas \`.xlsx\`

${line}

📝 TUGAS & AKADEMIK
• \`/tugas\`
  ↳ Daftar tugas aktif
• \`/tugas all\`
  ↳ Riwayat seluruh tugas
• \`/tugas detail [id]\`
  ↳ Detail tugas
• \`/tugas add [mapel] | [deadline] | [ket]\`
  ↳ Tambah tugas (Admin)
• \`/tugas done [id]\`
  ↳ Tandai selesai (Admin)
• \`/tugas del [id]\`
  ↳ Hapus tugas (Admin)

${line}

🏛️ ADMINISTRASI
• \`/struktur\`
  ↳ Struktur pengurus kelas
• \`/struktur set [jabatan] | [nama] | [tag]\`
  ↳ Atur pengurus (Admin)
• \`/struktur del [jabatan]\`
  ↳ Hapus jabatan (Admin)
• \`/tagall [pesan]\`
  ↳ Mention semua anggota (Admin)
• \`/hidetag [pesan]\`
  ↳ Pengumuman tanpa mention (Admin)
• \`/remind [menit] | [pesan]\`
  ↳ Pengingat grup

${line}

🎨 MEDIA & UTILITAS
• \`/s [pack | author]\` atau \`/sticker\`
  ↳ Foto/video menjadi stiker (opsional custom pack & author)
• \`/sa [pack | author]\` atau \`/stikeraudio\`
  ↳ Stiker + VN audio (dari video atau gambar sambil reply audio/VN)
• \`/toimg\`
  ↳ Stiker menjadi foto
• \`/togif\`
  ↳ Stiker animasi menjadi GIF/video
• \`/brat [teks]\`
  ↳ Stiker teks Brat
• \`/bratvid [teks]\`
  ↳ Stiker animasi Brat
• \`/smeme [atas] | [bawah]\`
  ↳ Stiker meme (teks atas | bawah, kosongkan sebelum | untuk bawah saja: /smeme | anjay)
• \`/emojimix [emoji1]+[emoji2]\`
  ↳ Gabungkan dua emoji
• \`/qc [teks]\`
  ↳ Stiker kutipan chat
• \`/ocr\`
  ↳ Ekstrak teks dari foto
• \`/topdf\`
  ↳ Foto dokumen menjadi PDF
• \`/calc [rumus]\`
  ↳ Kalkulator matematika
• \`/tt [link]\`
  ↳ Download video TikTok tanpa watermark
• \`/yt [link]\`
  ↳ Download video YouTube
• \`/ig [link]\`
  ↳ Download video / reels Instagram
• \`/fb [link]\`
  ↳ Download video Facebook
• \`/ping\`
  ↳ Status & performa bot / server

${line}

🤖 ASISTEN AI
• \`/ai [pertanyaan]\`
• \`/tanya [pertanyaan]\`
  ↳ Tanya materi atau tugas
• \`@Bot\`
  ↳ Bertanya langsung di grup
  Lampiran: PDF, Word, Excel, dan foto (bisa reply dokumen)

${line}
Kastor AI — Asisten Kelas Digital`;
}
// #endregion [01]

// #region [02] EKSTRAKSI PESAN, MEDIA & PARSING BIODATA
// ============================================================================
// [02] HELPER EKSTRAKSI TEKS, MEDIA, JID, BIODATA SISWA & `/ortu`
// ============================================================================

/**
 * 📌 [extractContextInfo] — Ekstrak contextInfo pesan Baileys
 * ----------------------------------------------------------------------------
 * • Kegunaan : Mengambil `contextInfo` (quoted/mention) dari berbagai wrapper
 *              pesan WhatsApp termasuk `ephemeralMessage` dan `viewOnce`.
 * • Dipakai  : `extractQuotedText`, `detectMediaMessage`, `routeMessage` & sub-handler
 * • Input    : msg
 * • Output   : Object contextInfo | null
 */
function extractContextInfo(msg) {
  const m = normalizeMessageContent(msg?.message) || msg?.message;
  return (
    m?.extendedTextMessage?.contextInfo ||
    m?.imageMessage?.contextInfo ||
    m?.videoMessage?.contextInfo ||
    m?.documentMessage?.contextInfo ||
    m?.audioMessage?.contextInfo ||
    m?.stickerMessage?.contextInfo ||
    null
  );
}

/**
 * 📌 [extractQuotedText] — Ambil teks pesan yang di-reply
 * ----------------------------------------------------------------------------
 * • Kegunaan : Mengekstrak teks atau caption media dari `quotedMessage`.
 * • Dipakai  : Command `/ai`, `/tt`, `/yt`, `/ig`, `/fb`
 * • Input    : msg
 * • Output   : string teks pesan quoted (kosong jika tidak ada)
 */
export function extractQuotedText(msg) {
  const contextInfo = extractContextInfo(msg);
  if (!contextInfo?.quotedMessage) return '';
  const qm = normalizeMessageContent(contextInfo.quotedMessage);
  if (!qm) return '';

  return (
    qm.conversation ||
    qm.extendedTextMessage?.text ||
    qm.imageMessage?.caption ||
    qm.videoMessage?.caption ||
    qm.documentMessage?.caption ||
    ''
  ).trim();
}

/**
 * 📌 [detectMediaMessage] — Deteksi media gambar, video, stiker, atau dokumen
 * ----------------------------------------------------------------------------
 * • Kegunaan : Memeriksa lampiran media langsung atau di pesan quoted/reply
 *              serta memetakan `type`, `target`, `isVideo`, `fileName`, `mimetype`.
 * • Dipakai  : Command media (`/s`, `/toimg`, `/togif`, `/smeme`, `/topdf`) & AI
 * • Input    : msg
 * • Output   : Object `{ type, target, isVideo, fileName, mimetype }` | null
 */
function detectMediaMessage(msg) {
  // 1. Cek media langsung pada pesan pengirim
  const m = normalizeMessageContent(msg?.message);
  if (m) {
    if (m.imageMessage) {
      return {
        type: 'image',
        target: { message: m },
        isVideo: false,
        fileName: 'image.jpg',
        mimetype: m.imageMessage.mimetype || 'image/jpeg'
      };
    }
    if (m.videoMessage) {
      return {
        type: 'video',
        target: { message: m },
        isVideo: true,
        fileName: 'video.mp4',
        mimetype: m.videoMessage.mimetype || 'video/mp4'
      };
    }
    if (m.stickerMessage) {
      return {
        type: 'sticker',
        target: { message: m },
        isVideo: !!m.stickerMessage.isAnimated,
        fileName: 'sticker.webp',
        mimetype: 'image/webp'
      };
    }
    if (m.documentMessage) {
      const mime = m.documentMessage.mimetype || 'application/octet-stream';
      if (mime.startsWith('image/')) {
        return {
          type: 'image',
          target: { message: m },
          isVideo: false,
          fileName: m.documentMessage.fileName || 'image.jpg',
          mimetype: mime
        };
      }
      if (mime.startsWith('video/')) {
        return {
          type: 'video',
          target: { message: m },
          isVideo: true,
          fileName: m.documentMessage.fileName || 'video.mp4',
          mimetype: mime
        };
      }
      return {
        type: 'document',
        target: { message: m },
        isVideo: false,
        fileName: m.documentMessage.fileName || 'Dokumen',
        mimetype: mime
      };
    }
  }

  // 2. Cek media pada pesan yang di-quote / di-reply
  const contextInfo = extractContextInfo(msg);
  const quoted = contextInfo?.quotedMessage;
  const qm = normalizeMessageContent(quoted);
  if (qm) {
    if (qm.imageMessage) {
      return {
        type: 'image',
        target: { message: qm },
        isVideo: false,
        fileName: 'image.jpg',
        mimetype: qm.imageMessage.mimetype || 'image/jpeg'
      };
    }
    if (qm.videoMessage) {
      return {
        type: 'video',
        target: { message: qm },
        isVideo: true,
        fileName: 'video.mp4',
        mimetype: qm.videoMessage.mimetype || 'video/mp4'
      };
    }
    if (qm.stickerMessage) {
      return {
        type: 'sticker',
        target: { message: qm },
        isVideo: !!qm.stickerMessage.isAnimated,
        fileName: 'sticker.webp',
        mimetype: 'image/webp'
      };
    }
    if (qm.documentMessage) {
      const mime = qm.documentMessage.mimetype || 'application/octet-stream';
      if (mime.startsWith('image/')) {
        return {
          type: 'image',
          target: { message: qm },
          isVideo: false,
          fileName: qm.documentMessage.fileName || 'image.jpg',
          mimetype: mime
        };
      }
      if (mime.startsWith('video/')) {
        return {
          type: 'video',
          target: { message: qm },
          isVideo: true,
          fileName: qm.documentMessage.fileName || 'video.mp4',
          mimetype: mime
        };
      }
      return {
        type: 'document',
        target: { message: qm },
        isVideo: false,
        fileName: qm.documentMessage.fileName || 'Dokumen',
        mimetype: mime
      };
    }
  }

  return null;
}

/**
 * 📌 [detectAttachedOrQuotedMedia] — Alias wrapper ke detectMediaMessage
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menjaga kompatibilitas pemanggil lama `/ocr` & `/ai`.
 * • Dipakai  : Handler `/ocr` dan `/ai` (`bot/router.js`)
 * • Input    : msg
 * • Output   : Object hasil `detectMediaMessage` | null
 */
function detectAttachedOrQuotedMedia(msg) {
  return detectMediaMessage(msg);
}

/**
 * 📌 [isBotJid] — Periksa apakah JID/LID adalah akun bot sendiri
 * ----------------------------------------------------------------------------
 * • Kegunaan : Mencocokkan nomor telepon maupun LID terhadap identitas socket bot.
 * • Dipakai  : Kasus B `@Bot` official mention di grup (`routeMessage`)
 * • Input    : jid, sock
 * • Output   : boolean
 */
function isBotJid(jid, sock) {
  if (!jid) return false;
  const targetClean = jid.split('@')[0].split(':')[0];

  const botPhone = sock?.user?.id ? sock.user.id.split('@')[0].split(':')[0] : '6285174169454';
  if (botPhone && targetClean === botPhone) return true;

  const botLid = sock?.user?.lid ? sock.user.lid.split('@')[0].split(':')[0] : '30400348991501';
  if (botLid && targetClean === botLid) return true;

  return targetClean === '6285174169454' || targetClean === '30400348991501';
}

/**
 * 📌 [cleanAiPrompt] — Bersihkan tag mention & prefix dari prompt AI
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menghapus `/ai`, `@Kastor AI`, dan mention `@nomor` dari input user.
 * • Dipakai  : Kasus B `@Bot` mention AI trigger (`routeMessage`)
 * • Input    : text, botName
 * • Output   : string prompt bersih
 */
function cleanAiPrompt(text, botName = 'Kastor AI') {
  let p = text.trim();
  p = p.replace(/^[\/!\.](?:ai|tanya|bot)\s*/i, '');
  
  if (botName) {
    const escaped = botName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    p = p.replace(new RegExp(`@?${escaped}\\s*[:,]?\\s*`, 'gi'), '');
  }

  p = p.replace(/@?(?:bot|kastor(?:\s*ai)?|asisten)\s*[:,]?\s*/gi, '');
  p = p.replace(/^@\S+\s*/, '');
  p = p.replace(/@\d+/g, '');

  return p.trim();
}

/**
 * 📌 [extractMessageText] — Ekstrak teks utama dari pesan masuk WhatsApp
 * ----------------------------------------------------------------------------
 * • Kegunaan : Membaca teks/caption dari pesan teks biasa, extended, gambar,
 *              video, dokumen, `ephemeralMessage`, atau `viewOnceMessage`.
 * • Dipakai  : `bot/connection.js`, `routeMessage`
 * • Input    : msg
 * • Output   : string teks pesan trimmed
 */
export function extractMessageText(msg) {
  let m = msg?.message;
  for (let i = 0; i < 8 && m && typeof m === 'object'; i++) {
    const next =
      m.deviceSentMessage?.message ||
      m.ephemeralMessage?.message ||
      m.viewOnceMessage?.message ||
      m.viewOnceMessageV2?.message ||
      m.viewOnceMessageV2Extension?.message ||
      m.documentWithCaptionMessage?.message ||
      m.editedMessage?.message ||
      m.protocolMessage?.editedMessage ||
      null;
    if (next) {
      m = next;
      continue;
    }
    const normalized = normalizeMessageContent(m);
    if (normalized && normalized !== m) {
      m = normalized;
      continue;
    }
    break;
  }
  return (
    m?.conversation ||
    m?.extendedTextMessage?.text ||
    m?.imageMessage?.caption ||
    m?.videoMessage?.caption ||
    m?.documentMessage?.caption ||
    ''
  ).trim();
}

/**
 * 📌 [parseStudentBiodataBlocks] — Parse format biodata siswa multi-baris
 * ----------------------------------------------------------------------------
 * • Kegunaan : Mengurai teks biodata bertingkat (`Nama`, `Ortu`, `NIS`, `TTL`,
 *              `Alamat`, `@tag`) untuk `/siswa add` & `/siswa import`.
 * • Dipakai  : `handleGroupClassAndStudentCommands`, unit tests
 * • Input    : rawText, mentionedJids (array)
 * • Output   : Array<Object> daftar biodata siswa siap simpan
 */
export function parseStudentBiodataBlocks(rawText, mentionedJids = []) {
  const normalizedText = rawText.replace(/(\b\d{1,2}[\.\)]?)\s*(Nama\s*:)/gi, '$1\n$2');
  const rawBlocks = normalizedText.split(/(?:^|\n)\s*(?=\d{1,2}[\.\)]?\s*(?:\n|Nama\s*:))/i);
  
  const results = [];
  let mentionIdx = 0;

  for (const block of rawBlocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;

    const numMatch = trimmed.match(/^(\d{1,2})[\.\)]?/);
    if (!numMatch) continue;
    const studentNumber = parseInt(numMatch[1], 10);

    const nameMatch = trimmed.match(/Nama\s*:\s*([^\n\r]+)/i);
    let name = nameMatch ? nameMatch[1].trim() : '';

    const parentMatch = trimmed.match(/(?:Nama\s+)?(?:Ortu|Orang\s*Tua|Wali)\s*:\s*([^\n\r]+)/i);
    const parentName = parentMatch ? parentMatch[1].trim() : null;

    const nisMatch = trimmed.match(/NIS\s*:\s*([^\n\r]+)/i);
    const nis = nisMatch ? nisMatch[1].trim() : null;

    const ttlMatch = trimmed.match(/TTL\s*:\s*([\s\S]+?)(?=\n\s*(?:Alamat|Ortu|Orang\s*Tua|Wali|NIS|Nama|@)|$)/i);
    let birthInfo = ttlMatch ? ttlMatch[1].replace(/\s*\n\s*/g, ' ').trim() : null;

    let address = null;
    let tag = null;

    const alamatIdx = trimmed.search(/Alamat\s*:\s*/i);
    if (alamatIdx !== -1) {
      const afterAlamat = trimmed.slice(alamatIdx).replace(/^Alamat\s*:\s*/i, '');
      const lines = afterAlamat.split('\n').map(l => l.trim()).filter(Boolean);
      const addrLines = [];
      for (const line of lines) {
        if (line.startsWith('@') || /^(?:0|62|\+62)\d{8,15}/.test(line)) {
          tag = line;
        } else if (/^(?:(?:Nama\s+)?(?:Ortu|Orang\s*Tua|Wali)|NIS|TTL|Nama)\s*:/i.test(line)) {
          continue;
        } else {
          addrLines.push(line);
        }
      }
      address = addrLines.join(', ').replace(/\s*,\s*,/g, ',').trim() || null;
    }

    let phone = null;
    if (tag) {
      const digitMatch = tag.match(/@?((?:0|62)\d{8,15})(?:@s\.whatsapp\.net)?/);
      if (digitMatch) {
        let num = digitMatch[1];
        if (num.startsWith('0')) num = '62' + num.slice(1);
        phone = `${num}@s.whatsapp.net`;
      } else if (mentionIdx < mentionedJids.length) {
        phone = mentionedJids[mentionIdx].replace(/:.*@/, '@');
        mentionIdx++;
      }
    }

    if (!name) name = 'Siswa ' + studentNumber;

    results.push({
      student_number: studentNumber,
      name,
      parent_name: parentName,
      nis,
      birth_info: birthInfo,
      address,
      phone_number: phone
    });
  }
  return results;
}

/**
 * 📌 [handleOrtuCommand] — Proses perintah rahasia `/ortu` & `/siswa ortu`
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menampilkan daftar atau detail nama orang tua/wali siswa dari
 *              tabel `students` (dirahasiakan dari menu publik).
 * • Dipakai  : `/siswa ortu` (`[04]`) dan `/ortu` (`[09]`)
 * • Tabel DB : `students`
 * • Input    : sock, groupId, classGroupId, query
 * • Output   : Promise<void>
 */
async function handleOrtuCommand(sock, groupId, classGroupId, query) {
  if (!query) {
    const { students = [] } = await backendGet('/bot/students', { groupId: classGroupId });
    if (students.length === 0) {
      await sock.sendMessage(groupId, { text: 'ℹ️ Belum ada siswa yang didaftarkan di kelas ini.' });
      return;
    }
    let listText = `👨‍👩‍👧‍👦 *DATA ORANG TUA SISWA*\n────────────────────────────\n`;
    students.forEach(s => {
      listText += `${s.student_number}. ${s.name}\n   ↳ Ortu: ${s.parent_name || 'Belum diisi'}\n`;
    });
    listText += `────────────────────────────\n💡 _Ketik \`/ortu [no_absen/nama]\` untuk melihat data spesifik._`;
    await sock.sendMessage(groupId, { text: listText });
    return;
  }

  const findRes = await backendGet('/bot/students/find', { groupId: classGroupId, q: query });
  const student = findRes.student || null;

  if (!student) {
    await sock.sendMessage(groupId, { text: `⚠️ Siswa dengan nomor absen atau nama "${query}" tidak ditemukan di kelas ini.` });
    return;
  }

  const phoneDisplay = student.phone_number ? `@${student.phone_number.split('@')[0]}` : '-';
  const ortuText = `👨‍👩‍👧‍👦 *DATA ORANG TUA SISWA*\n` +
    `────────────────────────────\n` +
    '```\n' +
    `Absen  : ${student.student_number}\n` +
    `Nama   : ${student.name}\n` +
    `Ortu   : ${student.parent_name || 'Belum diisi'}\n` +
    '```\n' +
    `*Kontak Siswa:* ${phoneDisplay}\n` +
    `────────────────────────────`;

  await sock.sendMessage(groupId, {
    text: ortuText,
    mentions: student.phone_number ? [student.phone_number] : []
  });
}
// #endregion [02]

// #region [03] HANDLER CHAT PRIBADI (PM)
// ============================================================================
// [03] HANDLER CHAT PRIBADI / PRIVATE MESSAGE (PM)
// ============================================================================

/**
 * 📌 [handlePrivateChatMessage] — Router perintah & unggahan PM WhatsApp
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menangani unggahan Excel kas bendahara, set tarif & ceklis kas,
 *              `/start`, `/help`, `/keuangan`, `/limit`, `/ping`, `/ai`, serta
 *              video downloader (`/tt`, `/yt`, `/ig`, `/fb`) via PM.
 * • Dipakai  : `routeMessage` (`[10]`) saat `!isGroup`
 * • Tabel DB : `class_roles`, `cash_settings`, `cash_payments`, `financial_transactions`
 * • Input    : sock, msg, remoteJid, senderJid, text, devNumber, startPerf
 * • Output   : Promise<void>
 */
async function handlePrivateChatMessage(sock, msg, remoteJid, senderJid, text, devNumber, startPerf) {
  // Validasi apakah pengirim adalah bendahara
  const treasurer = await getTreasurerRole(senderJid);

  // Cek upload dokumen Excel
  const isDoc = !!msg.message?.documentMessage;
  const fileName = msg.message?.documentMessage?.fileName || '';

  if (isDoc && (fileName.endsWith('.xlsx') || fileName.endsWith('.xls'))) {
    if (!treasurer) {
      await sock.sendMessage(remoteJid, { text: '⚠️ Nomor Anda tidak terdaftar sebagai bendahara kelas terotorisasi.' });
      return;
    }
    try {
      const buffer = await downloadMediaMessage(msg, 'buffer', {});
      const result = await parseExcelCash(treasurer.group_id, buffer);
      await sock.sendMessage(remoteJid, { text: result });
    } catch (e) {
      await sock.sendMessage(remoteJid, { text: `⚠️ Gagal membaca file Excel: ${e.message}` });
    }
    return;
  }

  // Jika bukan dokumen Excel, periksa teks
  if (!text) return;

  if (text.startsWith('/kas set')) {
    if (!treasurer) {
      await sock.sendMessage(remoteJid, { text: '⚠️ Nomor Anda tidak terdaftar sebagai bendahara kelas terotorisasi.' });
      return;
    }
    const nominal = text.replace('/kas set', '').trim();
    const res = await setWeeklyFee(treasurer.group_id, nominal);
    await sock.sendMessage(remoteJid, { text: res });
    return;
  }

  // Periksa apakah pesan adalah teks ceklis kas (e.g., KAS TANGGAL... atau 1. nama✅)
  if (/^\s*\d+[\.\)]\s*/m.test(text) || /KAS\s+TANGGAL/i.test(text)) {
    if (!treasurer) {
      await sock.sendMessage(remoteJid, { text: '⚠️ Nomor Anda tidak terdaftar sebagai bendahara kelas terotorisasi.' });
      return;
    }
    const res = await parseChecklistText(treasurer.group_id, text);
    await sock.sendMessage(remoteJid, { text: res });
    return;
  }

  // Menu PM biasa
  const lowerText = text.trim().toLowerCase();
  if (lowerText === '/menu') {
    await sock.sendMessage(remoteJid, { text: getHelpMenu() }, { quoted: msg });
    return;
  }

  if (lowerText === '/start' || lowerText === '/help') {
    await sock.sendMessage(remoteJid, {
      text: `Halo! Saya adalah sistem bot administrasi kelas.\n${treasurer ? `Anda terdeteksi sebagai *Bendahara Kelas (${treasurer.class_name})*.\nKirimkan rekapan kas via PM ini (format ceklis atau upload file .xlsx), atau ketik \`/keuangan\` untuk melihat saldo.` : 'Untuk interaksi kelas, silakan gunakan bot di dalam grup WhatsApp Anda atau ketik `/menu` untuk melihat daftar perintah.'}`
    });
    return;
  }

  if (text === '/keuangan' || text === '/saldo') {
    const targetGid = treasurer ? treasurer.group_id : null;
    if (!targetGid) {
      await sock.sendMessage(remoteJid, { text: '⚠️ Gunakan perintah ini di dalam grup kelas Anda atau pastikan Anda terdaftar sebagai pengurus.' });
      return;
    }
    const res = await getFormattedFinanceReport(targetGid);
    await sock.sendMessage(remoteJid, { text: res });
    return;
  }

  // Perintah Rahasia /rvo via PM
  if (text.trim().toLowerCase() === '/rvo') {
    const err = await handleReadViewOnce(sock, msg, remoteJid);
    if (err) {
      await sock.sendMessage(remoteJid, { text: err }, { quoted: msg });
    }
    return;
  }

  // Perintah Rahasia /limit via PM
  if (text.startsWith('/limit') || text.startsWith('.limit')) {
    const parts = text.split(' ');
    const args = parts.slice(1).join(' ').trim();
    await handleLimitCommand(sock, msg, remoteJid, senderJid, args, devNumber);
    return;
  }

  // Status Bot & Server via PM
  if (text === '/ping' || text === '/status' || text === '.ping' || text === '.status') {
    const statusText = getSystemStatusInfo(msg.messageTimestamp, startPerf);
    await sock.sendMessage(remoteJid, { text: statusText }, { quoted: msg });
    return;
  }

  // Asisten AI via PM (/ai, /tanya)
  if (text.startsWith('/ai') || text.startsWith('/tanya')) {
    const cd = await checkUserCooldown('ai', senderJid);
    if (!cd.allowed) {
      await sock.sendMessage(remoteJid, {
        text: `⏳ Pemanggilan AI sedang cooldown. Mohon tunggu *${cd.formatted_remaining}* sebelum bertanya kembali.`
      }, { quoted: msg });
      return;
    }

    const cleanPrompt = text.replace(/^(\/ai|\/tanya)\s*/i, '').trim();
    const media = detectAttachedOrQuotedMedia(msg);
    let docData = null;

    if (media) {
      try {
        await sock.sendPresenceUpdate('composing', remoteJid);
        const mediaBuf = await downloadMediaMessage(media.target, 'buffer', {});
        const extracted = await extractTextFromDocument(mediaBuf, media.fileName, media.mimetype);
        if (extracted) {
          docData = { fileName: media.fileName, text: extracted };
        }
      } catch (err) {
        console.error('Gagal mengekstrak dokumen PM untuk AI:', err.message);
      }
    }

    const quotedText = extractQuotedText(msg);

    if (!cleanPrompt && !docData && !quotedText) {
      await sock.sendMessage(remoteJid, { text: 'Halo! Silakan masukkan pertanyaan setelah perintah.\nContoh: `/ai apa itu normalisasi database?` atau kirim bersama dokumen/foto tugas.' });
      return;
    }

    await recordUserCooldown('ai', senderJid);
    try {
      await sock.sendPresenceUpdate('composing', remoteJid);
    } catch {}
    try {
      const aiReply = await askAiAssistant(cleanPrompt, docData, quotedText);
      await sock.sendMessage(remoteJid, { text: aiReply }, { quoted: msg });
    } catch (err) {
      await clearUserCooldown('ai', senderJid);
      throw err;
    }
    return;
  }

  // Video Downloader & Stiker via PM (/tt, /yt, /ig, /fb, /s, /sa)
  const pmParts = text.trim().split(/\s+/);
  const pmCmd = pmParts[0].toLowerCase();
  if (['/s', '/sticker', '/sa', '/saudio', '/stikeraudio'].includes(pmCmd)) {
    const pmArgs = text.slice(pmParts[0].length).trim();
    await handleStickerCommands(sock, msg, remoteJid, senderJid, pmCmd, false, pmArgs);
    return;
  }
  if (['/tt', '/yt', '/ig', '/fb'].includes(pmCmd)) {
    const pmArgs = pmParts.slice(1).join(' ').trim();
    const quotedText = extractQuotedText(msg);
    const url = extractUrl(pmArgs, quotedText);
    if (url) {
      const cd = await checkUserCooldown('tt', senderJid);
      if (!cd.allowed) {
        await sock.sendMessage(remoteJid, {
          text: `⏳ Pengunduhan video sedang cooldown. Mohon tunggu *${cd.formatted_remaining}* sebelum mengunduh kembali.`
        }, { quoted: msg });
        return;
      }
      await recordUserCooldown('tt', senderJid);
    }
    await handleDownloadCommand(sock, msg, pmCmd, pmArgs, remoteJid, quotedText);
    return;
  }

  return; // Abaikan pesan PM non-otoritas lainnya
}
// #endregion [03]

// #region [04] HANDLER GRUP: KONTROL, KELAS & SISWA
// ============================================================================
// [04] PERINTAH GRUP: KONTROL BOT, MENU, INIT/LINK KELAS & DATA SISWA
// ============================================================================

/**
 * 📌 [handleGroupClassAndStudentCommands] — Proses `/off`, `/on`, `/menu`, `/ping`, `/init`, `/link`, `/unlink`, `/siswa`
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menangani toggle bot grup, panduan menu, status server, registrasi
 *              & tautan grup cabang, serta CRUD/import massal data siswa kelas.
 * • Dipakai  : `routeMessage` (`[10]`)
 * • Tabel DB : `disabled_groups`, `classes`, `class_groups`, `students`
 * • Input    : sock, msg, groupId, senderJid, cmd, args, devNumber, isDev, startPerf
 * • Output   : Promise<boolean> (`true` jika perintah cocok/ditangani)
 */
async function handleGroupClassAndStudentCommands(sock, msg, groupId, senderJid, cmd, args, devNumber, isDev, startPerf) {
  // 2.0.1 Perintah Kontrol Developer (/off & /on via Reaksi Emoji Saja)
  if (cmd === '/off') {
    if (!isDev) return true;
    await setGroupDisabled(groupId, senderJid);
    await safeReact(sock, groupId, msg.key, '⛔');
    return true;
  }

  if (cmd === '/on') {
    if (!isDev) return true;
    await safeReact(sock, groupId, msg.key, '✅');
    return true;
  }

  // 2.1 Menu Bantuan
  if (cmd === '/menu' || cmd === '/help') {
    await sock.sendMessage(groupId, { text: getHelpMenu() });
    return true;
  }

  // 2.1.0 Status Bot & Server (/ping & /status)
  if (cmd === '/ping' || cmd === '/status') {
    const statusText = getSystemStatusInfo(msg.messageTimestamp, startPerf);
    await sock.sendMessage(groupId, { text: statusText }, { quoted: msg });
    return true;
  }

  // 2.1.1 Inisialisasi / Registrasi Grup Kelas (/init [nama_kelas])
  if (cmd === '/init') {
    const resolvedInit = await backendGet('/bot/classes/resolve', { groupId });
    const existingClass = (resolvedInit.classInfo && resolvedInit.classGroupId === groupId) ? resolvedInit.classInfo : null;
    if (existingClass) {
      await sock.sendMessage(groupId, {
        text: `⚠️ Grup ini sudah pernah diinisialisasi sebelumnya sebagai *${existingClass.class_name}*!\n` +
          `Inisialisasi hanya dapat dilakukan satu kali per grup.\n\n` +
          `• Untuk mengatur struktur pengurus: \`/struktur set [jabatan] [nama]\`\n` +
          `• Untuk melihat daftar perintah: \`/menu\``
      });
      return true;
    }

    const existingLink = resolvedInit.linkedInfo || null;

    if (existingLink) {
      await sock.sendMessage(groupId, {
        text: `⚠️ Grup ini sudah terhubung ke kelas *${existingLink.class_name}* sebagai grup cabang!\n\n` +
          `• Untuk melihat daftar grup terhubung: \`/link list\`\n` +
          `• Jika ingin membuat kelas mandiri baru di grup ini, putuskan tautan terlebih dahulu dengan: \`/unlink\``
      });
      return true;
    }

    let groupMeta = null;
    try {
      groupMeta = await sock.groupMetadata(groupId);
    } catch (e) {
      console.error('Gagal mengambil metadata grup untuk /init:', e.message);
    }

    const isDev = isDeveloper(senderJid, devNumber);
    const isWaAdmin = groupMeta ? isWhatsAppAdmin(groupMeta, senderJid) : false;
    const isClassAdm = await isClassAdmin(groupId, senderJid, devNumber);

    if (!isDev && !isWaAdmin && !isClassAdm) {
      await sock.sendMessage(groupId, { text: '⚠️ Perintah `/init` hanya dapat dijalankan oleh Admin Grup WhatsApp atau Developer.' });
      return true;
    }

    const className = args || groupMeta?.subject || 'Kelas';

    // Daftarkan grup kelas baru (kosong tanpa siswa dummy dan tanpa ketua otomatis)
    await backendPost('/bot/classes/init', {
      groupId,
      className,
      academicYear: '2026/2027',
      semesterStartDate: '2026-07-13'
    });

    await sock.sendMessage(groupId, {
      text: `🎉 *INISIALISASI GRUP KELAS BERHASIL!* 🎉\n` +
        `────────────────────────────\n` +
        `🏫 *Nama Kelas:* ${className}\n` +
        `🆔 *Group ID:* \`\`\`${groupId}\`\`\`\n` +
        `👥 *Data Siswa:* Masih kosong (Gunakan \`/siswa add\` atau \`/siswa import\`)\n` +
        `💰 *Kas Kelas:* Belum diatur (Gunakan \`/kas set [nominal]\`)\n` +
        `🏛️ *Pengurus Kelas:* Atur manual menggunakan \`/struktur set [jabatan] [nama]\`\n\n` +
        `💡 _Ketik \`/menu\` untuk melihat seluruh daftar perintah bot._`
    });
    return true;
  }

  // 2.1.1.b Penghubung Grup ke Kelas (/link & /unlink)
  if (cmd === '/link') {
    if (args === 'list' || args === 'daftar' || args === 'sync') {
      if (args === 'sync') {
        await syncWhatsAppGroupMetadata(sock);
      }
      const res = await listLinkedGroups(groupId);
      await sock.sendMessage(groupId, { text: (args === 'sync' ? '🔄 *Sinkronisasi metadata nama grup WhatsApp berhasil!*\n\n' : '') + res });
      return true;
    }

    // Validasi hak akses: Hanya Admin Grup WhatsApp atau Developer
    let groupMeta = null;
    try {
      groupMeta = await sock.groupMetadata(groupId);
    } catch (e) {
      console.error('Gagal mengambil metadata grup untuk /link:', e.message);
    }

    const isDev = isDeveloper(senderJid, devNumber);
    const isWaAdmin = groupMeta ? isWhatsAppAdmin(groupMeta, senderJid) : false;
    const isClassAdm = await isClassAdmin(groupId, senderJid, devNumber);

    if (!isDev && !isWaAdmin && !isClassAdm) {
      await sock.sendMessage(groupId, { text: '⚠️ Perintah `/link` hanya dapat dijalankan oleh Admin Grup WhatsApp atau Developer.' });
      return true;
    }

    const resolvedLink = await backendGet('/bot/classes/resolve', { groupId });
    const existingLink = resolvedLink.linkedInfo || null;

    if (existingLink) {
      // Jika ada nama WhatsApp aktual dari groupMeta, sinkronkan ke database
      if (groupMeta?.subject && (!existingLink.group_name || existingLink.group_name === 'Cabang')) {
        await backendPatch('/bot/classes/link/label', { groupId, groupName: groupMeta.subject.trim() });
        existingLink.group_name = groupMeta.subject.trim();
      }

      // Jika sudah terhubung dan tanpa argumen: berikan status & petunjuk ubah label
      if (!args) {
        const currentGroupName = existingLink.group_name || groupMeta?.subject || existingLink.group_label || 'Cabang';
        await sock.sendMessage(groupId, {
          text: `ℹ️ *STATUS TAUTAN GRUP*\n` +
            `────────────────────────────\n` +
            `🏫 *Kelas Induk:* *${existingLink.class_name}*\n` +
            `📌 *Nama Grup WhatsApp:* *${currentGroupName}*\n` +
            `🏷️ *Penanda Saat Ini:* *${existingLink.group_label || 'Cabang'}*\n\n` +
            `💡 *Opsi Pengaturan:*\n` +
            `• Untuk mengubah nama penanda grup: \`/link label [nama_penanda_baru]\`\n` +
            `• Untuk sinkronkan ulang nama dari WhatsApp: \`/link sync\`\n` +
            `• Untuk memutuskan hubungan: \`/unlink\``
        });
        return true;
      }

      // Jika user ingin mengubah label penanda (bisa via /link label X, /link rename X, /link nama X, atau /link X)
      let newLabel = args.replace(/^(label|rename|nama|set-label)\s+/i, '').trim();
      if (!newLabel) newLabel = args.trim();

      const updateRes = await updateLinkedGroupLabel(groupId, newLabel);
      await sock.sendMessage(groupId, { text: updateRes.message });
      return true;
    }

    // Jika belum terhubung: parsing target kelas dan label penanda secara cerdas
    const { targetIdentifier, groupLabel } = await parseLinkArguments(args);
    const res = await linkGroupToClass(groupId, targetIdentifier, groupLabel, groupMeta?.subject || '');
    await sock.sendMessage(groupId, { text: res.message });
    return true;
  }

  if (cmd === '/unlink') {
    let groupMeta = null;
    try {
      groupMeta = await sock.groupMetadata(groupId);
    } catch (e) {
      console.error('Gagal mengambil metadata grup untuk /unlink:', e.message);
    }

    const isDev = isDeveloper(senderJid, devNumber);
    const isWaAdmin = groupMeta ? isWhatsAppAdmin(groupMeta, senderJid) : false;
    const isClassAdm = await isClassAdmin(groupId, senderJid, devNumber);

    if (!isDev && !isWaAdmin && !isClassAdm) {
      await sock.sendMessage(groupId, { text: '⚠️ Perintah `/unlink` hanya dapat dijalankan oleh Admin Grup WhatsApp atau Developer.' });
      return true;
    }

    const res = await unlinkGroup(groupId);
    await sock.sendMessage(groupId, { text: res.message });
    return true;
  }

  // 2.1.2 Manajemen Siswa (/siswa, /siswa add, /siswa del)
  if (cmd === '/siswa') {
    const classGroupId = await resolveClassGroupId(groupId);

    if (!args || args === 'list') {
      const { students = [] } = await backendGet('/bot/students', { groupId: classGroupId });
      if (students.length === 0) {
        await sock.sendMessage(groupId, { text: 'ℹ️ Belum ada siswa yang didaftarkan di kelas ini.\nTambahkan dengan: `/siswa add [no_absen] [nama_siswa]` atau `/siswa import`' });
        return true;
      }
      let listText = `📋 *DAFTAR SISWA KELAS*\n────────────────────────────\n`;
      students.forEach(s => {
        listText += `${s.student_number}. ${s.name}\n`;
      });
      listText += `────────────────────────────\n💡 _Ketik \`/siswa detail [no_absen]\` untuk melihat biodata lengkap._`;
      await sock.sendMessage(groupId, { text: listText });
      return true;
    }

    // 2.1.2.0 Detail Biodata Siswa (/siswa detail [no/nama])
    if (/^(detail|info)(?:[\s\n]+|$)/i.test(args)) {
      const query = args.replace(/^(detail|info)(?:[\s\n]+|$)/i, '').trim();
      if (!query) {
        await sock.sendMessage(groupId, { text: '⚠️ Masukkan nomor absen atau nama siswa!\nContoh: `/siswa detail 1` atau `/siswa detail Nasywa`' });
        return true;
      }

      const findRes = await backendGet('/bot/students/find', { groupId: classGroupId, q: query });
      const student = findRes.student || null;

      if (!student) {
        await sock.sendMessage(groupId, { text: `⚠️ Siswa dengan nomor absen atau nama "${query}" tidak ditemukan di kelas ini.` });
        return true;
      }

      const phoneDisplay = student.phone_number ? `@${student.phone_number.split('@')[0]}` : '-';
      const detailText = `*DETAIL BIODATA SISWA*\n` +
        `────────────────────────────\n` +
        '```\n' +
        `Absen  : ${student.student_number}\n` +
        `Nama   : ${student.name}\n` +
        `NIS    : ${student.nis || '-'}\n` +
        `TTL    : ${student.birth_info || '-'}\n` +
        `Alamat : ${student.address || '-'}\n` +
        '```\n' +
        `*Kontak:* ${phoneDisplay}\n` +
        `────────────────────────────`;

      await sock.sendMessage(groupId, {
        text: detailText,
        mentions: student.phone_number ? [student.phone_number] : []
      });
      return true;
    }

    // 2.1.2.0.1 Data Orang Tua Siswa (/siswa ortu [no/nama])
    if (/^(ortu|orangtua|wali)(?:[\s\n]+|$)/i.test(args)) {
      const query = args.replace(/^(ortu|orangtua|wali)(?:[\s\n]+|$)/i, '').trim();
      await handleOrtuCommand(sock, groupId, classGroupId, query);
      return true;
    }

    // 2.1.2.1 Tambah Siswa Tunggal (/siswa add)
    if (args.startsWith('add ') || /^add\n/i.test(args)) {
      const isAdmin = await isClassAdmin(groupId, senderJid, devNumber);
      if (!isAdmin) {
        await sock.sendMessage(groupId, { text: '⚠️ Hanya Admin Kelas yang dapat menambah siswa.' });
        return true;
      }

      const addText = args.replace(/^add[\s\n]+/i, '').trim();
      const contextInfo = extractContextInfo(msg);
      const mentionedJids = contextInfo?.mentionedJid || [];

      // Cek apakah format biodata lengkap (mengandung 'Nama :')
      if (/Nama\s*:/i.test(addText)) {
        const parsed = parseStudentBiodataBlocks(addText, mentionedJids);
        if (parsed.length === 0) {
          await sock.sendMessage(groupId, {
            text: `⚠️ Format biodata tidak terbaca!\nContoh format biodata:\n\`/siswa add 1\nNama : Nasywa Taqi Sasikirana\nOrtu : Bapak/Ibu\nNIS : 24697/1673.065\nTTL : Ponorogo, 13 Juli 2009\nAlamat : Jln. Raya Ngebel, Tumpuk\n@naswa RPL\``
          });
          return true;
        }

        const s = parsed[0];
        await backendPost('/bot/students/upsert', {
          groupId: classGroupId,
          student_number: s.student_number,
          name: s.name,
          phone_number: s.phone_number,
          nis: s.nis,
          birth_info: s.birth_info,
          address: s.address,
          parent_name: s.parent_name
        });

        let confirmMsg = `*Siswa Berhasil Disimpan!*\n` +
          `────────────────────────────\n` +
          '```\n' +
          `Absen  : ${s.student_number}\n` +
          `Nama   : ${s.name}\n` +
          `Ortu   : ${s.parent_name || '-'}\n` +
          `NIS    : ${s.nis || '-'}\n` +
          `TTL    : ${s.birth_info || '-'}\n` +
          `Alamat : ${s.address || '-'}\n` +
          '```\n' +
          `*Kontak:* ${s.phone_number ? `@${s.phone_number.split('@')[0]}` : '-'}\n` +
          `────────────────────────────`;
        await sock.sendMessage(groupId, {
          text: confirmMsg,
          mentions: s.phone_number ? [s.phone_number] : []
        });
        return true;
      }

      // Format singkat satu baris: /siswa add [no_absen] | [nama] | [tag/nomor]
      let studentNum = NaN;
      let studentName = '';
      let targetPhone = null;

      if (addText.includes('|')) {
        const parts = addText.split('|').map(p => p.trim());
        studentNum = parseInt(parts[0], 10);
        studentName = parts[1] || '';
        const rawTag = parts.slice(2).join('|').trim();

        if (mentionedJids[0]) {
          targetPhone = mentionedJids[0].replace(/:.*@/, '@');
        } else if (rawTag) {
          const phoneMatch = rawTag.match(/@?((?:0|62)\d{8,15})(?:@s\.whatsapp\.net)?/);
          if (phoneMatch) {
            let num = phoneMatch[1];
            if (num.startsWith('0')) num = '62' + num.slice(1);
            targetPhone = `${num}@s.whatsapp.net`;
          }
        }
      } else {
        const [noStr, ...restParts] = addText.split(/\s+/);
        studentNum = parseInt(noStr, 10);
        const restText = restParts.join(' ').trim();

        if (isNaN(studentNum) || !restText) {
          await sock.sendMessage(groupId, {
            text: '⚠️ Format salah!\n\n*Format Singkat:*\n`/siswa add [no_absen] | [nama] | [tag/nomor]`\nContoh: `/siswa add 1 | Budi Pratama | @6281234567890`\n\n*Format Lengkap:*\n`/siswa add\n1.\nNama : Budi Pratama\nNIS : 12345\nTTL : Ponorogo, 1 Jan 2010\nAlamat : Jl. Melati\n@budi`'
          });
          return true;
        }

        studentName = restText;
        const phoneMatch = restText.match(/@?((?:0|62)\d{8,15})(?:@s\.whatsapp\.net)?$/);
        if (phoneMatch) {
          let num = phoneMatch[1];
          if (num.startsWith('0')) num = '62' + num.slice(1);
          targetPhone = `${num}@s.whatsapp.net`;
          studentName = restText.replace(phoneMatch[0], '').trim();
        } else if (mentionedJids[0]) {
          targetPhone = mentionedJids[0].replace(/:.*@/, '@');
          const rawNum = targetPhone.split('@')[0];
          studentName = restText.replace(new RegExp(`@?${rawNum}`), '').trim();
        }
      }

      if (isNaN(studentNum) || !studentName) {
        await sock.sendMessage(groupId, {
          text: '⚠️ Format salah!\n\n*Format Singkat:*\n`/siswa add [no_absen] | [nama] | [tag/nomor]`\nContoh: `/siswa add 1 | Budi Pratama | @6281234567890`'
        });
        return true;
      }

      await backendPost('/bot/students/upsert', {
        groupId: classGroupId,
        student_number: studentNum,
        name: studentName,
        phone_number: targetPhone
      });

      let confirmMsg = `*Siswa Berhasil Disimpan!*\n` +
        `────────────────────────────\n` +
        '```\n' +
        `Absen  : ${studentNum}\n` +
        `Nama   : ${studentName}\n` +
        '```\n' +
        `*Kontak:* ${targetPhone ? `@${targetPhone.split('@')[0]}` : '-'}\n` +
        `────────────────────────────`;
      await sock.sendMessage(groupId, { text: confirmMsg, mentions: targetPhone ? [targetPhone] : [] });
      return true;
    }

    // 2.1.2.2 Import Siswa Sekaligus (/siswa import)
    if (/^(import|bulk)(?:[\s\n]+|$)/i.test(args)) {
      const isAdmin = await isClassAdmin(groupId, senderJid, devNumber);
      if (!isAdmin) {
        await sock.sendMessage(groupId, { text: '⚠️ Hanya Admin Kelas yang dapat mengimport siswa.' });
        return true;
      }
      const bulkText = args.replace(/^(import|bulk)(?:[\s\n]+|$)/i, '').trim();
      const contextInfo = extractContextInfo(msg);
      const mentionedJids = contextInfo?.mentionedJid || [];
      const bulkStudents = [];

      // Pola A: Format Biodata Lengkap (mengandung 'Nama :')
      if (/Nama\s*:/i.test(bulkText)) {
        const parsedList = parseStudentBiodataBlocks(bulkText, mentionedJids);
        parsedList.forEach(s => bulkStudents.push(s));
      } else {
        // Pola B: Format Daftar Baris Ringkas (1 baris per siswa)
        const lines = bulkText.split('\n');
        let mentionIndex = 0;

        lines.forEach(line => {
          const trimmed = line.trim();
          if (!trimmed) return;

          // Pola 1: Nomor di depan (contoh: "1. Nasywa Taqi Sasikirana @naswa RPL")
          const frontMatch = trimmed.match(/^(\d+)[\s\.\,\-\)]+\s*(.+)$/);
          if (frontMatch) {
            const no = parseInt(frontMatch[1], 10);
            let fullRest = frontMatch[2].trim();
            let phone = null;
            let name = fullRest;

            const atIdx = fullRest.indexOf('@');
            if (atIdx !== -1) {
              name = fullRest.slice(0, atIdx).trim();
              const tagPart = fullRest.slice(atIdx).trim();
              const digitMatch = tagPart.match(/@?((?:0|62)\d{8,15})(?:@s\.whatsapp\.net)?/);
              if (digitMatch) {
                let num = digitMatch[1];
                if (num.startsWith('0')) num = '62' + num.slice(1);
                phone = `${num}@s.whatsapp.net`;
              } else if (mentionIndex < mentionedJids.length) {
                phone = mentionedJids[mentionIndex].replace(/:.*@/, '@');
                mentionIndex++;
              }
            }

            if (!name) name = 'Siswa ' + no;
            if (!isNaN(no) && name) {
              bulkStudents.push({ student_number: no, name, phone_number: phone });
              return;
            }
          }

          // Pola 2: Nomor di belakang
          const backMatch = trimmed.match(/^(.+?)[\s\.\,\-\(\[]+(\d+)[\)\]]?$/);
          if (backMatch) {
            let fullRest = backMatch[1].trim();
            const no = parseInt(backMatch[2], 10);
            let phone = null;
            let name = fullRest;

            const atIdx = fullRest.indexOf('@');
            if (atIdx !== -1) {
              name = fullRest.slice(0, atIdx).trim();
              const tagPart = fullRest.slice(atIdx).trim();
              const digitMatch = tagPart.match(/@?((?:0|62)\d{8,15})(?:@s\.whatsapp\.net)?/);
              if (digitMatch) {
                let num = digitMatch[1];
                if (num.startsWith('0')) num = '62' + num.slice(1);
                phone = `${num}@s.whatsapp.net`;
              } else if (mentionIndex < mentionedJids.length) {
                phone = mentionedJids[mentionIndex].replace(/:.*@/, '@');
                mentionIndex++;
              }
            }

            if (!name) name = 'Siswa ' + no;
            if (!isNaN(no) && name) {
              bulkStudents.push({ student_number: no, name, phone_number: phone });
              return;
            }
          }
        });
      }

      const bulkRes = bulkStudents.length > 0
        ? await backendPost('/bot/students/bulk', { groupId: classGroupId, students: bulkStudents })
        : { successCount: 0 };
      const successCount = bulkRes.successCount || 0;

      if (successCount === 0) {
        await sock.sendMessage(groupId, {
          text: `⚠️ Format daftar tidak terbaca!\n\n*Format Biodata Lengkap:*\n\`/siswa import\n1.\nNama : Nasywa Taqi\nNIS : 24697\nTTL : Ponorogo, 13 Juli 2009\nAlamat : Jln. Raya Ngebel\n@naswa\n\n2.\nNama : Natasya Amanda\n...\`\n\n*Format Ringkas:*\n\`/siswa import\n1. Aditya Pratama @6285746616454\n2. Citra Dewi @6281234567890\``
        });
        return true;
      }

      await sock.sendMessage(groupId, {
        text: `✅ *Berhasil mengimport ${successCount} siswa sekaligus!* Ketik \`/siswa\` untuk melihat daftar lengkap atau \`/siswa detail [no]\` untuk rincian biodata.`
      });
      return true;
    }

    if (args.startsWith('del ')) {
      const isAdmin = await isClassAdmin(groupId, senderJid, devNumber);
      if (!isAdmin) {
        await sock.sendMessage(groupId, { text: '⚠️ Hanya Admin Kelas yang dapat menghapus siswa.' });
        return true;
      }
      const studentNum = parseInt(args.replace('del ', '').trim(), 10);
      if (isNaN(studentNum)) {
        await sock.sendMessage(groupId, { text: '⚠️ Format salah!\nGunakan: `/siswa del [no_absen]`' });
        return true;
      }
      await backendDelete('/bot/students', { groupId: classGroupId, student_number: studentNum });
      await sock.sendMessage(groupId, { text: `🗑️ Siswa absen *${studentNum}* berhasil dihapus.` });
      return true;
    }
    return true;
  }

  return false;
}
// #endregion [04]

// #region [05] HANDLER GRUP: JADWAL & JAM PELAJARAN
// ============================================================================
// [05] PERINTAH GRUP: JADWAL PELAJARAN (`/jadwal`) & JAM KBM (`/jam`)
// ============================================================================

/**
 * 📌 [handleGroupScheduleCommands] — Proses perintah `/jadwal` dan `/jam`
 * ----------------------------------------------------------------------------
 * • Kegunaan : Melayani pengecekan jadwal hari ini/besok/penuh/now/cari guru,
 *              CRUD jadwal manual oleh admin, serta daftar jam pelajaran (`/jam`).
 * • Dipakai  : `routeMessage` (`[10]`)
 * • Tabel DB : `classes`, `schedules` (via `modules/schedule.js`)
 * • Input    : sock, groupId, senderJid, cmd, args, devNumber
 * • Output   : Promise<boolean> (`true` jika perintah cocok/ditangani)
 */
async function handleGroupScheduleCommands(sock, groupId, senderJid, cmd, args, devNumber) {
  if (cmd === '/jadwal') {
    const { addScheduleItem, deleteScheduleItem } = await import('./modules/schedule.js');
    const lowerArgs = (args || '').toLowerCase().trim();

    if (!args || lowerArgs === 'full') {
      const res = await getScheduleFull(groupId);
      await sock.sendMessage(groupId, { text: res });
    } else if (lowerArgs === 'depan' || lowerArgs === 'minggu depan') {
      const res = await getScheduleFull(groupId, 'depan');
      await sock.sendMessage(groupId, { text: res });
    } else if (lowerArgs === 'lalu' || lowerArgs === 'minggu lalu') {
      const res = await getScheduleFull(groupId, 'lalu');
      await sock.sendMessage(groupId, { text: res });
    } else if (/^(?:minggu\s+)?\d+$/i.test(lowerArgs)) {
      const res = await getScheduleFull(groupId, lowerArgs);
      await sock.sendMessage(groupId, { text: res });
    } else if (lowerArgs === 'hari ini' || lowerArgs === 'today') {
      const res = await getScheduleToday(groupId);
      await sock.sendMessage(groupId, { text: res });
    } else if (lowerArgs === 'besok') {
      const res = await getScheduleTomorrow(groupId);
      await sock.sendMessage(groupId, { text: res });
    } else if (lowerArgs === 'now') {
      const res = await getScheduleNow(groupId);
      await sock.sendMessage(groupId, { text: res });
    } else if (args.startsWith('add ')) {
      const isAdmin = await isClassAdmin(groupId, senderJid, devNumber);
      if (!isAdmin) {
        await sock.sendMessage(groupId, { text: '⚠️ Hanya Admin yang dapat menambah jadwal.' });
        return true;
      }
      const res = await addScheduleItem(groupId, args.replace('add ', '').trim());
      await sock.sendMessage(groupId, { text: res });
    } else if (args.startsWith('del ')) {
      const isAdmin = await isClassAdmin(groupId, senderJid, devNumber);
      if (!isAdmin) {
        await sock.sendMessage(groupId, { text: '⚠️ Hanya Admin yang dapat menghapus jadwal.' });
        return true;
      }
      const res = await deleteScheduleItem(groupId, args.replace('del ', '').trim());
      await sock.sendMessage(groupId, { text: res });
    } else if (args.startsWith('edit ')) {
      const isAdmin = await isClassAdmin(groupId, senderJid, devNumber);
      if (!isAdmin) {
        await sock.sendMessage(groupId, { text: '⚠️ Hanya Admin yang dapat mengedit jadwal.' });
        return true;
      }
      const { editScheduleItem } = await import('./modules/schedule.js');
      const res = await editScheduleItem(groupId, args.replace('edit ', '').trim());
      await sock.sendMessage(groupId, { text: res });
    } else if (args.startsWith('cari ')) {
      const teacher = args.replace('cari ', '').trim();
      const res = await searchScheduleByTeacher(groupId, teacher);
      await sock.sendMessage(groupId, { text: res });
    } else {
      // Coba nama hari: senin, selasa, dll
      const res = await getScheduleByDay(groupId, args);
      await sock.sendMessage(groupId, { text: res });
    }
    return true;
  }

  // 2.2.1 Perintah Jam Pelajaran (/jam [hari])
  if (cmd === "/jam") {
    const { getLessonHours } = await import("./modules/schedule.js");
    const res = await getLessonHours(groupId, args);
    await sock.sendMessage(groupId, { text: res });
    return true;
  }

  return false;
}
// #endregion [05]

// #region [06] HANDLER GRUP: KAS, KEUANGAN & BENDAHARA
// ============================================================================
// [06] PERINTAH GRUP: KAS (`/kas`), KEUANGAN (`/keuangan`), `/bendahara`
// ============================================================================

/**
 * 📌 [handleGroupFinanceCommands] — Proses `/kas`, `/keuangan`, `/saldo`, `/bendahara`
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menangani pengaturan iuran/rekap/tagihan kas kelas, laporan saldo
 *              terpadu, serta manajemen bendahara kelas.
 * • Dipakai  : `routeMessage` (`[10]`)
 * • Tabel DB : `cash_settings`, `cash_payments`, `financial_transactions`, `class_roles`
 * • Input    : sock, msg, groupId, senderJid, cmd, args, devNumber
 * • Output   : Promise<boolean> (`true` jika perintah cocok/ditangani)
 */
async function handleGroupFinanceCommands(sock, msg, groupId, senderJid, cmd, args, devNumber) {
  if (cmd === '/kas') {
    if (args.startsWith('set ')) {
      const isAdmin = await isClassAdmin(groupId, senderJid, devNumber);
      const roleRes = await backendGet('/bot/cash/treasurer-role', { groupId, senderJid });
      const isBendahara = Boolean(roleRes.isBendahara);

      if (!isAdmin && !isBendahara) {
        await sock.sendMessage(groupId, { text: '⚠️ Hanya Bendahara atau Admin Kelas yang dapat mengatur tarif kas.' });
        return true;
      }

      const nominal = args.replace('set ', '').trim();
      const res = await setWeeklyFee(groupId, nominal);
      await sock.sendMessage(groupId, { text: res });
      return true;
    }

    // /kas list atau /kas all -> Rekap seluruh siswa
    if (args === 'list' || args === 'all' || args === 'rekap') {
      const res = await getCashRecap(groupId);
      await sock.sendMessage(groupId, { text: res });
      return true;
    }

    // /kas (tanpa argumen atau dengan nomor/nama siswa) -> Cek tagihan kas pribadi
    const res = await getStudentCashBill(groupId, senderJid, args || null);
    await sock.sendMessage(groupId, { text: res });
    return true;
  }

  // Perintah Laporan Keuangan Kelas (/keuangan & /saldo)
  if (cmd === '/keuangan' || cmd === '/saldo' || cmd === '.keuangan' || cmd === '.saldo') {
    const res = await getFormattedFinanceReport(groupId);
    await sock.sendMessage(groupId, { text: res });
    return true;
  }

  if (cmd === '/bendahara') {
    const isAdmin = await isClassAdmin(groupId, senderJid, devNumber);
    if (!args || args === 'list') {
      const res = await getClassTreasurers(groupId);
      await sock.sendMessage(groupId, { text: res });
      return true;
    }

    if (args.startsWith('set')) {
      if (!isAdmin) {
        await sock.sendMessage(groupId, { text: '⚠️ Hanya Admin Kelas atau Ketua yang dapat mengatur Bendahara.' });
        return true;
      }

      const contextInfo = msg.message?.extendedTextMessage?.contextInfo;
      let targetJid = contextInfo?.mentionedJid?.[0] || contextInfo?.participant;
      let targetName = '';

      if (!targetJid) {
        const rawArg = args.replace('set', '').trim();
        const matchNum = rawArg.match(/(?:0|62)\d{8,15}/);
        if (matchNum) {
          let num = matchNum[0];
          if (num.startsWith('0')) num = '62' + num.slice(1);
          targetJid = num + '@s.whatsapp.net';
          targetName = rawArg.replace(matchNum[0], '').trim();
        }
      }

      if (!targetJid) {
        await sock.sendMessage(groupId, {
          text: '⚠️ Tentukan nomor bendahara!\nContoh:\n• `/bendahara set @nama` (tag orangnya)\n• Reply pesan bendahara dengan `/bendahara set`\n• `/bendahara set 081234567890 [Nama]`'
        });
        return true;
      }

      const res = await setClassTreasurer(groupId, targetJid, targetName);
      await sock.sendMessage(groupId, { text: res, mentions: [targetJid] });
      return true;
    }

    if (args.startsWith('del') || args.startsWith('remove')) {
      if (!isAdmin) {
        await sock.sendMessage(groupId, { text: '⚠️ Hanya Admin Kelas atau Ketua yang dapat menghapus Bendahara.' });
        return true;
      }

      const contextInfo = msg.message?.extendedTextMessage?.contextInfo;
      let targetJid = contextInfo?.mentionedJid?.[0] || contextInfo?.participant;
      if (!targetJid) {
        const rawArg = args.replace(/^(del|remove)/, '').trim();
        const matchNum = rawArg.match(/(?:0|62)\d{8,15}/);
        if (matchNum) {
          let num = matchNum[0];
          if (num.startsWith('0')) num = '62' + num.slice(1);
          targetJid = num + '@s.whatsapp.net';
        }
      }

      if (!targetJid) {
        await sock.sendMessage(groupId, { text: '⚠️ Tentukan nomor bendahara yang akan dihapus via tag atau reply.' });
        return true;
      }

      const res = await removeClassTreasurer(groupId, targetJid);
      await sock.sendMessage(groupId, { text: res, mentions: [targetJid] });
      return true;
    }
    return true;
  }

  return false;
}
// #endregion [06]

// #region [07] HANDLER GRUP: TUGAS, STRUKTUR & ADMIN
// ============================================================================
// [07] PERINTAH GRUP: `/pr`, `/tugas`, `/tagall`, `/hidetag`, `/struktur`, `/remind`
// ============================================================================

/**
 * 📌 [handleGroupAcademicAndAdminCommands] — Proses tugas & administrasi grup
 * ----------------------------------------------------------------------------
 * • Kegunaan : Mengelola daftar/detail/tambah/selesai/hapus tugas (dengan foto),
 *              pengumuman massal (`/tagall`, `/hidetag`), struktur pengurus, dan `/remind`.
 * • Dipakai  : `routeMessage` (`[10]`)
 * • Tabel DB : `assignments`, `organization_structures`, `class_roles`
 * • Input    : sock, msg, groupId, senderJid, cmd, args, devNumber
 * • Output   : Promise<boolean> (`true` jika perintah cocok/ditangani)
 */
async function handleGroupAcademicAndAdminCommands(sock, msg, groupId, senderJid, cmd, args, devNumber) {
  if (cmd === '/pr') {
    await sock.sendMessage(groupId, {
      text: '⚠️ Perintah `/pr` telah dinonaktifkan.\nSilakan gunakan perintah `/tugas`.\n\nKetik `/menu` untuk melihat daftar perintah aktif.'
    }, { quoted: msg });
    return true;
  }

  if (cmd === '/tugas') {
    if (!args) {
      const res = await getActiveAssignments(groupId);
      await sock.sendMessage(groupId, { text: res });
    } else if (args === 'all' || args === 'semua') {
      const res = await getAllAssignments(groupId);
      await sock.sendMessage(groupId, { text: res });
    } else if (/^(detail|info)\s+/i.test(args)) {
      const id = args.replace(/^(detail|info)\s+/i, '').trim();
      const res = await getAssignmentDetail(groupId, id);
      if (res.imagePath) {
        const fs = await import('fs');
        const imgBuffer = fs.readFileSync(res.imagePath);
        await sock.sendMessage(groupId, {
          image: imgBuffer,
          caption: res.text
        }, { quoted: msg });
      } else {
        await sock.sendMessage(groupId, { text: res.text }, { quoted: msg });
      }
    } else if (/^(add|tambah)\s+/i.test(args)) {
      const isAdmin = await isClassAdmin(groupId, senderJid, devNumber);
      if (!isAdmin) {
        await sock.sendMessage(groupId, { text: '⚠️ Hanya Admin (Ketua / Sekretaris / Developer) yang dapat menambah tugas.' });
        return true;
      }
      const addArgs = args.replace(/^(add|tambah)\s+/i, '').trim();
      const senderName = msg.pushName || senderJid.split('@')[0];

      // Cek apakah ada lampiran gambar pada pesan langsung atau quoted reply
      let imageBuffer = null;
      const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
      const isDirectImage = !!msg.message?.imageMessage;
      const isQuotedImage = !!quoted?.imageMessage;

      if (isDirectImage) {
        try {
          imageBuffer = await downloadMediaMessage(msg, 'buffer', {});
        } catch (e) {
          console.error('Gagal download direct image tugas:', e.message);
        }
      } else if (isQuotedImage) {
        try {
          imageBuffer = await downloadMediaMessage({ message: quoted }, 'buffer', {});
        } catch (e) {
          console.error('Gagal download quoted image tugas:', e.message);
        }
      }

      const res = await addAssignment(groupId, addArgs, senderName, imageBuffer);
      await sock.sendMessage(groupId, { text: res });
    } else if (/^(done|selesai)\s+/i.test(args)) {
      const isAdmin = await isClassAdmin(groupId, senderJid, devNumber);
      if (!isAdmin) {
        await sock.sendMessage(groupId, { text: '⚠️ Hanya Admin yang dapat menandai tugas selesai.' });
        return true;
      }
      const id = args.replace(/^(done|selesai)\s+/i, '').trim();
      const res = await completeAssignment(groupId, id);
      await sock.sendMessage(groupId, { text: res });
    } else if (/^(del|hapus)\s+/i.test(args)) {
      const isAdmin = await isClassAdmin(groupId, senderJid, devNumber);
      if (!isAdmin) {
        await sock.sendMessage(groupId, { text: '⚠️ Hanya Admin yang dapat menghapus tugas.' });
        return true;
      }
      const id = args.replace(/^(del|hapus)\s+/i, '').trim();
      const res = await deleteAssignment(groupId, id);
      await sock.sendMessage(groupId, { text: res });
    }
    return true;
  }

  // 2.5 Modul Utilitas Admin
  if (cmd === '/tagall') {
    const isAdmin = await isClassAdmin(groupId, senderJid, devNumber);
    if (!isAdmin) {
      await sock.sendMessage(groupId, { text: '⚠️ Perintah ini khusus untuk Admin Kelas.' });
      return true;
    }
    const groupMeta = await sock.groupMetadata(groupId);
    await handleTagAll(sock, groupId, groupMeta, args);
    return true;
  }

  if (cmd === '/hidetag') {
    const isAdmin = await isClassAdmin(groupId, senderJid, devNumber);
    if (!isAdmin) {
      await sock.sendMessage(groupId, { text: '⚠️ Perintah ini khusus untuk Admin Kelas.' });
      return true;
    }
    const groupMeta = await sock.groupMetadata(groupId);
    await handleHideTag(sock, groupId, groupMeta, args);
    return true;
  }

  if (cmd === '/struktur') {
    if (!args) {
      const res = await getOrganizationStructure(groupId);
      const text = typeof res === 'object' ? res.text : res;
      const mentions = typeof res === 'object' ? res.mentions : [];
      await sock.sendMessage(groupId, { text, ...(mentions.length ? { mentions } : {}) });
    } else if (args.startsWith('set ')) {
      let isWaAdmin = false;
      try {
        const groupMeta = await sock.groupMetadata(groupId);
        isWaAdmin = isWhatsAppAdmin(groupMeta, senderJid);
      } catch {}
      const isAdmin = await isClassAdmin(groupId, senderJid, devNumber) || isWaAdmin;
      if (!isAdmin) {
        await sock.sendMessage(groupId, { text: '⚠️ Hanya Admin Kelas atau Admin Grup WhatsApp yang dapat mengatur struktur pengurus.' });
        return true;
      }
      const setArgs = args.replace('set ', '').trim();
      const contextInfo = extractContextInfo(msg);
      const mentionedJids = contextInfo?.mentionedJid || [];
      const res = await setOrganizationPosition(groupId, setArgs, mentionedJids);

      const text = typeof res === 'object' ? res.text : res;
      const mentions = typeof res === 'object' ? res.mentions : [];
      await sock.sendMessage(groupId, { text, ...(mentions.length ? { mentions } : {}) });
    } else if (args.startsWith('del ')) {
      let isWaAdmin = false;
      try {
        const groupMeta = await sock.groupMetadata(groupId);
        isWaAdmin = isWhatsAppAdmin(groupMeta, senderJid);
      } catch {}
      const isAdmin = await isClassAdmin(groupId, senderJid, devNumber) || isWaAdmin;
      if (!isAdmin) {
        await sock.sendMessage(groupId, { text: '⚠️ Hanya Admin Kelas atau Admin Grup WhatsApp yang dapat menghapus struktur pengurus.' });
        return true;
      }
      const delPos = args.replace('del ', '').trim();
      const res = await deleteOrganizationPosition(groupId, delPos);
      await sock.sendMessage(groupId, { text: res });
    }
    return true;
  }

  if (cmd === '/remind') {
    const res = handleRemind(sock, groupId, args);
    await sock.sendMessage(groupId, { text: res });
    return true;
  }

  return false;
}
// #endregion [07]

// #region [08] HANDLER GRUP: MEDIA, STIKER, OCR & DOWNLOADER
// ============================================================================
// [08] PERINTAH GRUP: KALKULATOR, STIKER, OCR, PDF & DOWNLOADER SOSMED
// ============================================================================

/**
 * 📌 [handleStickerCommands] — Proses `/s`, `/sticker`, `/sa`, `/saudio`, `/stikeraudio` (Grup & PM)
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menangani pembuatan stiker WebP biasa (`/s`) dan Sound Sticker (`/sa`)
 *              baik di obrolan grup (dengan rate limit grup) maupun di Private Chat (PM).
 * • Dipakai  : `handlePrivateChatMessage` (`[03]`) & `handleGroupMediaCommands` (`[08]`)
 * • Input    : sock, msg, targetJid, senderJid, cmd, isGroup
 * • Output   : Promise<boolean> (`true` jika perintah cocok/ditangani)
 */
async function handleStickerCommands(sock, msg, targetJid, senderJid, cmd, isGroup = true, args = '') {
  const stickerMeta = parseStickerMetaArgs(args);

  if (cmd === '/s' || cmd === '/sticker') {
    const media = detectMediaMessage(msg);
    if (!media || (media.type !== 'image' && media.type !== 'video')) {
      await sock.sendMessage(targetJid, { text: 'Balas (*reply*) atau sertakan foto/video pendek untuk dijadikan stiker.' }, { quoted: msg });
      return true;
    }

    let usageId = null;
    if (isGroup) {
      const limitCheck = await checkStickerRateLimit(targetJid);
      if (!limitCheck.allowed) {
        const wait = formatLimitDuration(limitCheck.remaining_seconds);
        await sock.sendMessage(targetJid, { text: `${limitCheck.message} (Mohon tunggu ${wait} lagi)` }, { quoted: msg });
        return true;
      }
      usageId = await recordStickerUsage(targetJid, senderJid, cmd);
    }

    try {
      const mediaBuf = await downloadMediaMessage(media.target, 'buffer', {});
      const stickerBuf = await convertToSticker(mediaBuf, media.isVideo, 7, stickerMeta);
      await sock.sendMessage(targetJid, { sticker: stickerBuf }, { quoted: msg });
      console.log(`[STICKER] /s terkirim ke ${targetJid} (type=${media.type}, isVideo=${media.isVideo}, bytes=${stickerBuf.length})`);
    } catch (err) {
      if (usageId) await removeStickerUsageById(usageId);
      console.error('[STICKER] Gagal membuat stiker:', err);
      await sock.sendMessage(targetJid, { text: `Gagal membuat stiker: ${err.message}` }, { quoted: msg });
    }
    return true;
  }

  if (cmd === '/sa' || cmd === '/saudio' || cmd === '/stikeraudio') {
    const directMsg = normalizeMessageContent(msg.message);
    const quotedMsg = normalizeMessageContent(extractContextInfo(msg)?.quotedMessage);

    const videoTarget = directMsg?.videoMessage
      ? { message: directMsg }
      : (quotedMsg?.videoMessage ? { message: quotedMsg } : null);

    const imageWithAudio = (directMsg?.imageMessage && quotedMsg?.audioMessage)
      ? { imageTarget: { message: directMsg }, audioTarget: { message: quotedMsg } }
      : ((quotedMsg?.imageMessage && directMsg?.audioMessage)
        ? { imageTarget: { message: quotedMsg }, audioTarget: { message: directMsg } }
        : null);

    if (!videoTarget && !imageWithAudio) {
      await sock.sendMessage(targetJid, {
        text: `Cara pakai *${cmd}*:\n1. Kirim/reply *video* bersuara (maks 5 detik) dengan *${cmd}* (opsional: *${cmd} Pack | Author*)\n2. Kirim *gambar* dengan caption *${cmd}* sambil me-reply *audio/VN* (maks 10 detik)`
      }, { quoted: msg });
      return true;
    }

    let usageId = null;
    if (isGroup) {
      const limitCheck = await checkStickerRateLimit(targetJid);
      if (!limitCheck.allowed) {
        const wait = formatLimitDuration(limitCheck.remaining_seconds);
        await sock.sendMessage(targetJid, { text: `${limitCheck.message} (Mohon tunggu ${wait} lagi)` }, { quoted: msg });
        return true;
      }
      usageId = await recordStickerUsage(targetJid, senderJid, cmd);
    }

    try {
      if (videoTarget) {
        // MODE 1: Video -> 1 Stiker Audio native (maks 5 detik)
        const mediaBuf = await downloadMediaMessage(videoTarget, 'buffer', {});
        const { stickerBuffer, audio } = await convertToAudioSticker(mediaBuf, 5, stickerMeta);
        if (!audio) {
          if (usageId) await removeStickerUsageById(usageId);
          await sock.sendMessage(targetJid, { text: 'Video tidak memiliki track suara (audio). Gunakan `/s` untuk membuat stiker animasi biasa.' }, { quoted: msg });
          return true;
        }
        await sendAudioSticker(sock, targetJid, stickerBuffer, audio.audioBuffer, {
          durationSeconds: audio.durationSeconds,
          isAnimated: true,
          quoted: msg
        });
      } else if (imageWithAudio) {
        // MODE 2: Gambar + Audio/VN yang di-reply -> 1 Stiker Audio native (maks 10 detik)
        const [imgBuf, audBuf] = await Promise.all([
          downloadMediaMessage(imageWithAudio.imageTarget, 'buffer', {}),
          downloadMediaMessage(imageWithAudio.audioTarget, 'buffer', {})
        ]);
        const [stickerBuffer, audio] = await Promise.all([
          convertToSticker(imgBuf, false, 7, stickerMeta),
          extractAudioForSticker(audBuf, 10)
        ]);
        if (!audio) {
          if (usageId) await removeStickerUsageById(usageId);
          await sock.sendMessage(targetJid, { text: 'Gagal memproses audio/VN yang di-reply.' }, { quoted: msg });
          return true;
        }
        await sendAudioSticker(sock, targetJid, stickerBuffer, audio.audioBuffer, {
          durationSeconds: audio.durationSeconds,
          isAnimated: false,
          quoted: msg
        });
      }
    } catch (err) {
      if (usageId) await removeStickerUsageById(usageId);
      console.error('[AUDIO_STICKER] Gagal membuat stiker audio:', err);
      await sock.sendMessage(targetJid, { text: `Gagal membuat stiker audio: ${err.message}` }, { quoted: msg });
    }
    return true;
  }

  return false;
}

/**
 * 📌 [handleGroupMediaCommands] — Proses media, stiker & downloader grup
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menangani `/calc`, pembuat & konverter stiker (`/s`, `/toimg`,
 *              `/togif`, `/brat`, `/bratvid`, `/smeme`, `/emojimix`, `/qc`),
 *              `/ocr`, `/topdf`, serta `/tt`, `/yt`, `/ig`, `/fb` beserta kuotanya.
 * • Dipakai  : `routeMessage` (`[10]`)
 * • Tabel DB : `sticker_rate_limits`, `bot_settings`
 * • Input    : sock, msg, groupId, senderJid, cmd, args
 * • Output   : Promise<boolean> (`true` jika perintah cocok/ditangani)
 */
async function handleGroupMediaCommands(sock, msg, groupId, senderJid, cmd, args) {
  if (cmd === '/calc') {
    const res = calculateMath(args);
    await sock.sendMessage(groupId, { text: res });
    return true;
  }

  if (await handleStickerCommands(sock, msg, groupId, senderJid, cmd, true, args)) {
    return true;
  }

  if (cmd === '/toimg') {
    const media = detectMediaMessage(msg);
    if (!media || media.type !== 'sticker') {
      await sock.sendMessage(groupId, { text: 'Balas (*reply*) sebuah stiker dengan perintah `/toimg`.' });
      return true;
    }
    try {
      const stickerBuf = await downloadMediaMessage(media.target, 'buffer', {});
      const imgBuf = await convertStickerToImage(stickerBuf);
      await sock.sendMessage(groupId, { image: imgBuf, caption: 'Stiker berhasil dikonversi ke gambar.' }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(groupId, { text: `Gagal konversi stiker: ${err.message}` });
    }
    return true;
  }

  if (cmd === '/togif') {
    const media = detectMediaMessage(msg);
    if (!media || media.type !== 'sticker') {
      await sock.sendMessage(groupId, { text: 'Balas (*reply*) stiker animasi/bergerak dengan perintah `/togif`.' });
      return true;
    }
    try {
      const stickerBuf = await downloadMediaMessage(media.target, 'buffer', {});
      const gifBuf = await convertStickerToGif(stickerBuf);
      await sock.sendMessage(groupId, {
        video: gifBuf,
        gifPlayback: true,
        caption: 'Stiker berhasil dikonversi ke GIF/video.'
      }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(groupId, { text: `Gagal konversi stiker ke GIF: ${err.message}` });
    }
    return true;
  }

  if (cmd === '/brat') {
    let bratText = args.trim();
    if (!bratText) {
      const contextInfo = extractContextInfo(msg);
      const quoted = contextInfo?.quotedMessage;
      const qm = normalizeMessageContent(quoted);
      bratText = (qm?.conversation || qm?.extendedTextMessage?.text || '').trim();
    }
    if (!bratText) {
      await sock.sendMessage(groupId, { text: 'Masukkan teks untuk stiker brat. Contoh: `/brat aku sayang kamu`' });
      return true;
    }

    const limitCheck = await checkStickerRateLimit(groupId);
    if (!limitCheck.allowed) {
      const wait = formatLimitDuration(limitCheck.remaining_seconds);
      await sock.sendMessage(groupId, { text: `${limitCheck.message} (Mohon tunggu ${wait} lagi)` }, { quoted: msg });
      return true;
    }

    const usageId = await recordStickerUsage(groupId, senderJid, cmd);
    try {
      const stickerBuf = await generateBratImage(bratText);
      await sock.sendMessage(groupId, { sticker: stickerBuf }, { quoted: msg });
    } catch (err) {
      await removeStickerUsageById(usageId);
      await sock.sendMessage(groupId, { text: `Gagal membuat stiker brat: ${err.message}` });
    }
    return true;
  }

  if (cmd === '/bratvid') {
    let bratText = args.trim();
    if (!bratText) {
      const contextInfo = extractContextInfo(msg);
      const quoted = contextInfo?.quotedMessage;
      const qm = normalizeMessageContent(quoted);
      bratText = (qm?.conversation || qm?.extendedTextMessage?.text || '').trim();
    }
    if (!bratText) {
      await sock.sendMessage(groupId, { text: 'Masukkan teks untuk stiker bratvid. Contoh: `/bratvid aku sayang kamu`' });
      return true;
    }

    const limitCheck = await checkStickerRateLimit(groupId);
    if (!limitCheck.allowed) {
      const wait = formatLimitDuration(limitCheck.remaining_seconds);
      await sock.sendMessage(groupId, { text: `${limitCheck.message} (Mohon tunggu ${wait} lagi)` }, { quoted: msg });
      return true;
    }

    const usageId = await recordStickerUsage(groupId, senderJid, cmd);
    try {
      const stickerBuf = await generateBratVideo(bratText);
      await sock.sendMessage(groupId, { sticker: stickerBuf }, { quoted: msg });
    } catch (err) {
      await removeStickerUsageById(usageId);
      await sock.sendMessage(groupId, { text: `Gagal membuat stiker bratvid: ${err.message}` });
    }
    return true;
  }

  if (cmd === '/smeme') {
    const media = detectMediaMessage(msg);
    if (!media || media.type !== 'image') {
      await sock.sendMessage(groupId, {
        text: 'Balas (*reply*) foto atau sertakan foto dengan perintah:\n`/smeme [atas] | [bawah]` atau `/smeme [teks]`\n\n' +
              '• Teks bawah saja: `/smeme | anjay`\n' +
              '• Teks atas saja: `/smeme anjay`\n' +
              '• Teks atas & bawah: `/smeme atas | bawah`'
      });
      return true;
    }

    const limitCheck = await checkStickerRateLimit(groupId);
    if (!limitCheck.allowed) {
      const wait = formatLimitDuration(limitCheck.remaining_seconds);
      await sock.sendMessage(groupId, { text: `${limitCheck.message} (Mohon tunggu ${wait} lagi)` }, { quoted: msg });
      return true;
    }

    let topText = '';
    let bottomText = '';
    if (args.includes('|')) {
      const parts = args.split('|');
      topText = parts[0].trim();
      bottomText = parts.slice(1).join('|').trim();
    } else {
      topText = args.trim();
    }

    if (!topText && !bottomText) {
      topText = 'MEME TEXT';
    }

    const usageId = await recordStickerUsage(groupId, senderJid, cmd);
    try {
      const imgBuf = await downloadMediaMessage(media.target, 'buffer', {});
      const stickerBuf = await generateStickerMeme(imgBuf, topText, bottomText);
      await sock.sendMessage(groupId, { sticker: stickerBuf }, { quoted: msg });
    } catch (err) {
      await removeStickerUsageById(usageId);
      await sock.sendMessage(groupId, { text: `Gagal membuat stiker meme: ${err.message}` });
    }
    return true;
  }

  if (cmd === '/emojimix') {
    let raw = args.trim();
    let e1 = '';
    let e2 = '';

    if (raw.includes('+')) {
      const parts = raw.split('+');
      e1 = parts[0].trim();
      e2 = parts.slice(1).join('+').trim();
    } else if (raw.includes(' ')) {
      const parts = raw.split(/\s+/);
      e1 = parts[0].trim();
      e2 = parts.slice(1).join(' ').trim();
    } else {
      const emojiChars = Array.from(raw);
      if (emojiChars.length >= 2) {
        e1 = emojiChars[0];
        e2 = emojiChars.slice(1).join('');
      }
    }

    if (!e1 || !e2) {
      await sock.sendMessage(groupId, { text: 'Masukkan dua emoji untuk digabungkan. Contoh: `/emojimix 😂+🥰` atau `/emojimix 😭 💀`' });
      return true;
    }

    const limitCheck = await checkStickerRateLimit(groupId);
    if (!limitCheck.allowed) {
      const wait = formatLimitDuration(limitCheck.remaining_seconds);
      await sock.sendMessage(groupId, { text: `${limitCheck.message} (Mohon tunggu ${wait} lagi)` }, { quoted: msg });
      return true;
    }

    const usageId = await recordStickerUsage(groupId, senderJid, cmd);
    try {
      const stickerBuf = await generateEmojiMix(e1, e2);
      await sock.sendMessage(groupId, { sticker: stickerBuf }, { quoted: msg });
    } catch (err) {
      await removeStickerUsageById(usageId);
      await sock.sendMessage(groupId, { text: `Gagal menggabungkan emoji: ${err.message}` });
    }
    return true;
  }

  if (cmd === '/qc') {
    const contextInfo = extractContextInfo(msg);
    const quoted = contextInfo?.quotedMessage;
    const qm = normalizeMessageContent(quoted);

    let textToQuote = '';
    let targetJid = senderJid;
    let targetName = msg.pushName || 'Pengguna';

    if (qm) {
      textToQuote = (qm.conversation || qm.extendedTextMessage?.text || qm.imageMessage?.caption || qm.videoMessage?.caption || '').trim();
      if (contextInfo?.participant) {
        targetJid = contextInfo.participant;
      }
    }

    if (!textToQuote) {
      textToQuote = args.trim();
    }

    if (!textToQuote) {
      await sock.sendMessage(groupId, { text: 'Balas pesan seseorang dengan `/qc` atau ketik `/qc [teks]` untuk membuat stiker quote.' });
      return true;
    }

    const limitCheck = await checkStickerRateLimit(groupId);
    if (!limitCheck.allowed) {
      const wait = formatLimitDuration(limitCheck.remaining_seconds);
      await sock.sendMessage(groupId, { text: `${limitCheck.message} (Mohon tunggu ${wait} lagi)` }, { quoted: msg });
      return true;
    }

    let avatarUrl = null;
    try {
      avatarUrl = await sock.profilePictureUrl(targetJid, 'image');
    } catch {}

    const usageId = await recordStickerUsage(groupId, senderJid, cmd);
    try {
      const stickerBuf = await generateQuoteChat(textToQuote, targetName, avatarUrl);
      await sock.sendMessage(groupId, { sticker: stickerBuf }, { quoted: msg });
    } catch (err) {
      await removeStickerUsageById(usageId);
      await sock.sendMessage(groupId, { text: `Gagal membuat stiker QC: ${err.message}` });
    }
    return true;
  }

  if (cmd === '/ocr') {
    const media = detectAttachedOrQuotedMedia(msg);
    if (!media || (media.type !== 'image' && !media.mimetype.startsWith('image/'))) {
      await sock.sendMessage(groupId, { text: '⚠️ Balas (*reply*) atau sertakan foto dokumen/catatan/papan tulis dengan perintah `/ocr`.' });
      return true;
    }
    const waitMsg = await sock.sendMessage(groupId, { text: '⏳ Sedang membaca dan mentranskripsikan tulisan via AI Vision...' });
    try {
      const imgBuf = await downloadMediaMessage(media.target, 'buffer', {});
      const ocrResult = await performOcr(imgBuf);
      try {
        // Edit pesan 'sedang memproses' menjadi hasil agar pesan tunggu langsung berganti
        await sock.sendMessage(groupId, { text: ocrResult, edit: waitMsg.key });
      } catch {
        // Fallback: hapus pesan tunggu lalu kirim hasil baru
        try { await sock.sendMessage(groupId, { delete: waitMsg.key }); } catch {}
        await sock.sendMessage(groupId, { text: ocrResult }, { quoted: msg });
      }
    } catch (err) {
      try {
        await sock.sendMessage(groupId, { text: `⚠️ Gagal OCR: ${err.message}`, edit: waitMsg.key });
      } catch {
        await sock.sendMessage(groupId, { text: `⚠️ Gagal OCR: ${err.message}` });
      }
    }
    return true;
  }

  if (cmd === '/topdf') {
    const media = detectMediaMessage(msg);
    if (!media || media.type !== 'image') {
      await sock.sendMessage(groupId, { text: 'Balas (*reply*) atau sertakan foto dokumen dengan perintah `/topdf`.' });
      return true;
    }
    try {
      const imgBuf = await downloadMediaMessage(media.target, 'buffer', {});
      const pdfBuf = await createPdfFromImages([imgBuf]);
      await sock.sendMessage(groupId, {
        document: pdfBuf,
        mimetype: 'application/pdf',
        fileName: `Dokumen_${Date.now()}.pdf`,
        caption: 'Berkas PDF berhasil dibuat.'
      }, { quoted: msg });
    } catch (err) {
      await sock.sendMessage(groupId, { text: `Gagal membuat PDF: ${err.message}` });
    }
    return true;
  }

  // 2.6.2 Modul Video Downloader (/tt, /yt, /ig, /fb)
  if (cmd === '/tt' || cmd === '/yt' || cmd === '/ig' || cmd === '/fb') {
    const quotedText = extractQuotedText(msg);
    const url = extractUrl(args, quotedText);
    if (url) {
      const cd = await checkUserCooldown('tt', senderJid);
      if (!cd.allowed) {
        await sock.sendMessage(groupId, {
          text: `⏳ Pengunduhan video sedang cooldown. Mohon tunggu *${cd.formatted_remaining}* sebelum mengunduh kembali.`
        }, { quoted: msg });
        return true;
      }
      await recordUserCooldown('tt', senderJid);
    }
    await handleDownloadCommand(sock, msg, cmd, args, groupId, quotedText);
    return true;
  }

  return false;
}
// #endregion [08]

// #region [09] HANDLER GRUP: FITUR RAHASIA & ASISTEN AI (/ai)
// ============================================================================
// [09] PERINTAH GRUP: FITUR RAHASIA (`/rvo`, `/ortu`, `/limit`, `/detail`) & `/ai`
// ============================================================================

/**
 * 📌 [handleGroupSecretAndAiCommands] — Proses fitur rahasia & command `/ai`
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menjalankan perintah tersembunyi (`/rvo`, `/ortu`, `/limit`),
 *              alias `/detail` siswa, serta tanya jawab AI berlampiran dokumen.
 * • Dipakai  : `routeMessage` (`[10]`)
 * • Tabel DB : `students`, `bot_settings`
 * • Input    : sock, msg, groupId, senderJid, cmd, args, devNumber
 * • Output   : Promise<boolean> (`true` jika perintah cocok/ditangani)
 */
async function handleGroupSecretAndAiCommands(sock, msg, groupId, senderJid, cmd, args, devNumber) {
  if (cmd === '/rvo') {
    const err = await handleReadViewOnce(sock, msg, groupId);
    if (err) {
      await sock.sendMessage(groupId, { text: err }, { quoted: msg });
    }
    return true;
  }

  // 2.7.1 Modul Data Orang Tua Siswa (/ortu [no/nama]) - Perintah Rahasia / Tidak Tercantum di Menu
  if (cmd === '/ortu') {
    const classGroupId = await resolveClassGroupId(groupId);
    await handleOrtuCommand(sock, groupId, classGroupId, args.trim());
    return true;
  }

  // 2.7.2 Modul Pengaturan Rahasia Rate Limit (/limit)
  if (cmd === '/limit') {
    await handleLimitCommand(sock, msg, groupId, senderJid, args, devNumber);
    return true;
  }

  // Alias /detail [no/nama] -> Detail Biodata Siswa
  if (cmd === '/detail') {
    const classGroupId = await resolveClassGroupId(groupId);
    const query = args.trim();
    if (!query) {
      await sock.sendMessage(groupId, { text: '⚠️ Masukkan nomor absen atau nama siswa!\nContoh: `/detail 1` atau `/detail Nasywa`' });
      return true;
    }
    const findRes = await backendGet('/bot/students/find', { groupId: classGroupId, q: query });
    const student = findRes.student || null;
    if (!student) {
      await sock.sendMessage(groupId, { text: `⚠️ Siswa dengan nomor absen atau nama "${query}" tidak ditemukan di kelas ini.` });
      return true;
    }
    const phoneDisplay = student.phone_number ? `@${student.phone_number.split('@')[0]}` : '-';
    const detailText = `*DETAIL BIODATA SISWA*\n` +
      `────────────────────────────\n` +
      '```\n' +
      `Absen  : ${student.student_number}\n` +
      `Nama   : ${student.name}\n` +
      `NIS    : ${student.nis || '-'}\n` +
      `TTL    : ${student.birth_info || '-'}\n` +
      `Alamat : ${student.address || '-'}\n` +
      '```\n' +
      `*Kontak:* ${phoneDisplay}\n` +
      `────────────────────────────`;
    await sock.sendMessage(groupId, {
      text: detailText,
      mentions: student.phone_number ? [student.phone_number] : []
    });
    return true;
  }

  // 2.8 Modul Asisten AI (/ai, /tanya)
  if (cmd === '/ai' || cmd === '/tanya') {
    const cd = await checkUserCooldown('ai', senderJid);
    if (!cd.allowed) {
      await sock.sendMessage(groupId, {
        text: `⏳ Pemanggilan AI sedang cooldown. Mohon tunggu *${cd.formatted_remaining}* sebelum bertanya kembali.`
      }, { quoted: msg });
      return true;
    }

    const cleanPrompt = args.trim();
    const media = detectAttachedOrQuotedMedia(msg);
    let docData = null;

    if (media) {
      try {
        await sock.sendPresenceUpdate('composing', groupId);
        const mediaBuf = await downloadMediaMessage(media.target, 'buffer', {});
        const extracted = await extractTextFromDocument(mediaBuf, media.fileName, media.mimetype);
        if (extracted) {
          docData = { fileName: media.fileName, text: extracted };
        }
      } catch (err) {
        console.error('Gagal mengekstrak dokumen grup untuk AI:', err.message);
      }
    }

    const quotedText = extractQuotedText(msg);

    if (!cleanPrompt && !docData && !quotedText) {
      await sock.sendMessage(groupId, { text: 'Halo! Silakan masukkan pertanyaan setelah perintah.\nContoh: `/ai apa itu normalisasi database?` atau kirim bersama dokumen/foto tugas.' });
      return true;
    }

    await recordUserCooldown('ai', senderJid);
    try {
      await sock.sendPresenceUpdate('composing', groupId);
    } catch {}
    try {
      const aiReply = await askAiAssistant(cleanPrompt, docData, quotedText);
      await sock.sendMessage(groupId, { text: aiReply }, { quoted: msg });
    } catch (err) {
      await clearUserCooldown('ai', senderJid);
      throw err;
    }
    return true;
  }

  return false;
}
// #endregion [09]

// #region [10] DISPATCHER UTAMA ROUTE MESSAGE
// ============================================================================
// [10] DISPATCHER UTAMA PESAN MASUK (`routeMessage`)
// ============================================================================

/**
 * 📌 [routeMessage] — Titik masuk tunggal routing pesan WhatsApp Baileys
 * ----------------------------------------------------------------------------
 * • Kegunaan : Membedakan pesan PM vs Grup, menerapkan guard `/off`, memanggil
 *              sub-handler modul `[03]`–`[09]`, serta menangani tag `@Bot` AI.
 * • Dipakai  : `bot/connection.js`, `bot/test/run-tests.js`
 * • Tabel DB : `disabled_groups` (beserta tabel pada sub-handler terkait)
 * • Input    : sock (Baileys socket), msg (WAMessage)
 * • Output   : Promise<void>
 */
export async function routeMessage(sock, msg) {
  const startPerf = performance.now();
  const remoteJid = msg.key.remoteJid;
  const isGroup = remoteJid.endsWith('@g.us');
  const devNumber = process.env.DEVELOPER_NUMBER || '';
  let senderJid = msg.key.participant || remoteJid;

  // Jika pesan dikirim dari akun bot sendiri (misal via WhatsApp Web), prioritaskan identitas developer
  if (msg.key.fromMe && devNumber) {
    const primaryDev = devNumber.split(',')[0].trim().replace(/[^0-9]/g, '');
    senderJid = `${primaryDev}@s.whatsapp.net`;
  }

  const text = extractMessageText(msg);

  // ==========================================
  // 1. ROUTING PRIVATE CHAT (PM)
  // ==========================================
  // ==========================================
  // 1. ROUTING PRIVATE CHAT (PM)
  // ==========================================
  if (!isGroup) {
    await handlePrivateChatMessage(sock, msg, remoteJid, senderJid, text, devNumber, startPerf);
    return;
  }

  // ==========================================
  // 2. ROUTING GRUP KELAS
  // ==========================================
  const groupId = remoteJid;
  const isDev = isDeveloper(senderJid, devNumber);
  const disabled = await isGroupDisabled(groupId);

  // Kasus A: Pesan berawalan '/' atau status '.' (Command Handler)
  const isCmd = text.startsWith('/') || /^\.(ping|status|on|off)\b/i.test(text);

  // Jika grup dalam status nonaktif (/off), bot HANYA merespon jika Developer mengirim /on (via reaction)
  if (disabled) {
    if (isCmd) {
      const parts = text.trim().split(/\s+/);
      let cmd = parts[0].toLowerCase();
      if (cmd.startsWith('.')) cmd = '/' + cmd.slice(1);
      if (cmd === '/on' && isDev) {
        await setGroupEnabled(groupId);
        await safeReact(sock, groupId, msg.key, '✅');
        return;
      }
    }
    // Senyap total: abaikan seluruh pesan, command lain, mention, atau upaya /on oleh non-developer
    return;
  }

  if (isCmd) {
    const trimmedText = text.trim();
    const parts = trimmedText.split(/\s+/);
    let cmd = parts[0].toLowerCase();
    if (cmd.startsWith('.')) cmd = '/' + cmd.slice(1);
    const args = trimmedText.slice(parts[0].length).trim();

    if (await handleGroupClassAndStudentCommands(sock, msg, groupId, senderJid, cmd, args, devNumber, isDev, startPerf)) return;
    if (await handleGroupScheduleCommands(sock, groupId, senderJid, cmd, args, devNumber)) return;
    if (await handleGroupFinanceCommands(sock, msg, groupId, senderJid, cmd, args, devNumber)) return;
    if (await handleGroupAcademicAndAdminCommands(sock, msg, groupId, senderJid, cmd, args, devNumber)) return;
    if (await handleGroupMediaCommands(sock, msg, groupId, senderJid, cmd, args)) return;
    if (await handleGroupSecretAndAiCommands(sock, msg, groupId, senderJid, cmd, args, devNumber)) return;
    return;
  }

  // ==========================================
  // Kasus B: Pesan Yang Ngetag Akun Bot (Official WhatsApp Mention)
  // ==========================================
  const contextInfo = extractContextInfo(msg);
  const mentionedJids = contextInfo?.mentionedJid || [];

  // Pemicu AI di grup HANYA jika akun bot di-tag resmi (atau via command /ai di atas).
  // Swipe reply berfungsi sebagai sumber data/rujukan (seperti reply dokumen/teks).
  const isBotMentioned = mentionedJids.length > 0 && mentionedJids.some(j => isBotJid(j, sock));

  if (isBotMentioned) {
    const cd = await checkUserCooldown('ai', senderJid);
    if (!cd.allowed) {
      await sock.sendMessage(groupId, {
        text: `⏳ Pemanggilan AI sedang cooldown. Mohon tunggu *${cd.formatted_remaining}* sebelum bertanya kembali.`
      }, { quoted: msg });
      return;
    }

    const botName = sock?.user?.name || 'Kastor AI';
    const cleanPrompt = cleanAiPrompt(text, botName);
    const quotedText = extractQuotedText(msg);
    const media = detectAttachedOrQuotedMedia(msg);
    let docData = null;

    if (media) {
      try {
        await sock.sendPresenceUpdate('composing', groupId);
        const mediaBuf = await downloadMediaMessage(media.target, 'buffer', {});
        const extracted = await extractTextFromDocument(mediaBuf, media.fileName, media.mimetype);
        if (extracted) {
          docData = { fileName: media.fileName, text: extracted };
        }
      } catch (err) {
        console.error('Gagal mengekstrak dokumen mention untuk AI:', err.message);
      }
    }

    if (!cleanPrompt && !docData && !quotedText) {
      await sock.sendMessage(groupId, { text: 'Halo! Ada yang bisa saya bantu seputar pelajaran atau tugas hari ini?' });
      return;
    }

    await recordUserCooldown('ai', senderJid);
    try {
      await sock.sendPresenceUpdate('composing', groupId);
    } catch {}
    try {
      const aiReply = await askAiAssistant(cleanPrompt, docData, quotedText);
      await sock.sendMessage(groupId, { text: aiReply }, { quoted: msg });
    } catch (err) {
      await clearUserCooldown('ai', senderJid);
      throw err;
    }
    return;
  }
}
// #endregion [10]
