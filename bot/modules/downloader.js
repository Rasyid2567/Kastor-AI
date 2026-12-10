/**
 * ============================================================================
 * 🗂️ NAMA FILE : bot/modules/downloader.js
 * 📦 MODUL     : Pengunduh Video Media Sosial (/tt, /yt, /ig, /fb)
 * 📝 RINGKASAN : Mendeteksi tautan video TikTok, YouTube, Instagram, dan
 *                Facebook dari argumen maupun quoted message, lalu mengunduhnya
 *                melalui API TikWM (utama untuk TikTok) atau binary `yt-dlp`
 *                dengan pengaman ukuran WhatsApp dan anti-spam unduhan ganda.
 * ============================================================================
 * 🧭 DAFTAR ISI (Gunakan Ctrl+F + kode [01], [02], dst. untuk melompat):
 *   [01] REGEX & DETEKSI PLATFORM      — TIKTOK_REGEX, YOUTUBE_REGEX, INSTAGRAM_REGEX,
 *                                        FACEBOOK_REGEX, GENERAL_URL_REGEX,
 *                                        extractUrl, detectPlatform
 *   [02] HELPER YT-DLP & FORMATTER     — findYtDlpBinary, formatDuration, formatBytes
 *   [03] ENGINE PENGUNDUH VIDEO        — downloadTikTokTikWM, downloadViaYtDlp
 *   [04] HANDLER COMMAND DOWNLOADER    — PLATFORM_INFO, safeReact, handleDownloadCommand
 * ============================================================================
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// #region [01] REGEX & DETEKSI PLATFORM
// ============================================================================
// [01] POLA REGEX URL & DETEKSI PLATFORM MEDIA SOSIAL
// ============================================================================
export const TIKTOK_REGEX = /https?:\/\/(?:(?:www|v[tm]|m)\.)?tiktok\.com\/[^\s<>"]+/i;
export const YOUTUBE_REGEX = /https?:\/\/(?:(?:www|m)\.)?(?:youtube\.com\/(?:watch\?(?:[^\s<>"]*&)?v=[a-zA-Z0-9_-]+|shorts\/[a-zA-Z0-9_-]+|live\/[a-zA-Z0-9_-]+|embed\/[a-zA-Z0-9_-]+|v\/[a-zA-Z0-9_-]+)|youtu\.be\/[a-zA-Z0-9_-]+)[^\s<>"]*/i;
export const INSTAGRAM_REGEX = /https?:\/\/(?:www\.)?instagram\.com\/(?:p|reel|tv|stories\/[a-zA-Z0-9._-]+)\/[a-zA-Z0-9_-]+[^\s<>"]*/i;
export const FACEBOOK_REGEX = /https?:\/\/(?:(?:www|web|m)\.)?(?:facebook\.com\/(?:watch\/?\?(?:[^\s<>"]*v=\d+|v=\d+)|reel\/\d+|share\/[vr]\/[a-zA-Z0-9_-]+|[^/\s]+\/videos\/\d+)|fb\.watch\/[a-zA-Z0-9_-]+)[^\s<>"]*/i;
export const GENERAL_URL_REGEX = /https?:\/\/[^\s<>"]+/i;

// #endregion [01] (lanjutan fungsi extractUrl & detectPlatform berada di bawah helper yt-dlp atau kita kelompokkan rapi)
// ============================================================================
// [02] HELPER BINARY YT-DLP & FORMATTER UKURAN / DURASI
// ============================================================================
// #region [02] HELPER YT-DLP & FORMATTER

/**
 * 📌 [findYtDlpBinary] — Mencari lokasi file eksekusi `yt-dlp` di server
 * ----------------------------------------------------------------------------
 * • Kegunaan : Memeriksa daftar path umum (`./bin/yt-dlp`, `~/.local/bin/yt-dlp`,
 *              `/usr/local/bin/yt-dlp`, `/usr/bin/yt-dlp`) atau fallback ke PATH.
 * • Dipakai  : `downloadViaYtDlp`, `bot/test/downloader-test.js`
 * • Input    : Tidak ada
 * • Output   : string (path binary `yt-dlp`)
 */
export function findYtDlpBinary() {
  const candidates = [
    process.env.YTDLP_PATH,
    path.join(process.cwd(), 'bin', 'yt-dlp'),
    path.join(os.homedir(), '.local', 'bin', 'yt-dlp'),
    '/home/talun/.local/bin/yt-dlp',
    '/usr/local/bin/yt-dlp',
    '/usr/bin/yt-dlp',
    'yt-dlp'
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (candidate === 'yt-dlp') {
      return 'yt-dlp'; // Fallback to PATH resolution
    }
    try {
      if (fs.existsSync(candidate)) {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      }
    } catch {}
  }

  return 'yt-dlp';
}

/**
 * 📌 [sanitizeYtDlpError] — Membersihkan pesan error yt-dlp agar ramah pengguna
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menghapus warning Python (RequestsDependencyWarning) dan
 *              memetakan pesan error umum ke bahasa Indonesia yang jelas.
 */
export function sanitizeYtDlpError(stderr = '', exitCode = 1) {
  const raw = String(stderr || '');
  if (raw.includes('File is larger than max-filesize')) {
    return 'Ukuran video melebihi batas maksimal WhatsApp (75 MB).';
  }
  if (/Instagram sent an empty media response|login required|Sign in to confirm|cookies-from-browser/i.test(raw)) {
    return 'Video memerlukan login atau dibatasi oleh platform. Pastikan tautan bersifat publik (untuk Instagram, server mungkin membutuhkan file cookies.txt).';
  }
  if (raw.includes('ENOENT')) {
    return 'Engine yt-dlp tidak ditemukan di server.';
  }

  const cleaned = raw
    .split('\n')
    .filter((line) => {
      const t = line.trim();
      if (!t) return false;
      if (t.includes('RequestsDependencyWarning') || t.includes('warnings.warn(')) return false;
      if (/site-packages\/requests/.test(t)) return false;
      return true;
    })
    .join('\n')
    .trim();

  return cleaned || `Proses unduh gagal dengan kode exit ${exitCode}`;
}

/**
 * 📌 [extractUrl] — Mengekstrak URL pertama dari argumen atau pesan balasan
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menggabungkan teks perintah dan teks yang di-reply lalu
 *              mengambil tautan `http/https` pertama yang ditemukan.
 * • Dipakai  : `handleDownloadCommand`, `bot/router.js`
 * • Input    : args (string), quotedText (string)
 * • Output   : string | null (URL jika ditemukan)
 */
export function extractUrl(args = '', quotedText = '') {
  const textToCheck = `${args || ''} ${quotedText || ''}`.trim();
  const match = textToCheck.match(GENERAL_URL_REGEX);
  return match ? match[0] : null;
}

/**
 * 📌 [detectPlatform] — Menentukan nama platform dari URL video
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menguji URL terhadap regex TikTok, YouTube, Instagram, dan Facebook.
 * • Dipakai  : Pengujian dan deteksi jenis tautan
 * • Input    : url (string)
 * • Output   : 'tiktok' | 'youtube' | 'instagram' | 'facebook' | 'unknown'
 */
export function detectPlatform(url = '') {
  if (!url) return 'unknown';
  if (TIKTOK_REGEX.test(url)) return 'tiktok';
  if (YOUTUBE_REGEX.test(url)) return 'youtube';
  if (INSTAGRAM_REGEX.test(url)) return 'instagram';
  if (FACEBOOK_REGEX.test(url)) return 'facebook';
  return 'unknown';
}

/**
 * 📌 [formatDuration] — Memformat durasi detik menjadi "mm:ss" atau "X detik"
 * ----------------------------------------------------------------------------
 * • Kegunaan : Mengubah angka durasi video ke format ramah baca di caption WA.
 * • Dipakai  : `handleDownloadCommand`
 * • Input    : seconds (number)
 * • Output   : string
 */
export function formatDuration(seconds) {
  if (!seconds || isNaN(seconds)) return '-';
  const sec = Math.floor(Number(seconds));
  if (sec < 60) return `${sec} detik`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

/**
 * 📌 [formatBytes] — Memformat ukuran file byte ke satuan `KB` atau `MB`
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menampilkan ukuran video terunduh pada caption WhatsApp.
 * • Dipakai  : `handleDownloadCommand`
 * • Input    : bytes (number)
 * • Output   : string (contoh: "12.4 MB")
 */
export function formatBytes(bytes) {
  if (!bytes || isNaN(bytes)) return '-';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  const kb = bytes / 1024;
  return `${kb.toFixed(0)} KB`;
}
// #endregion [02]

// #region [03] ENGINE PENGUNDUH VIDEO
// ============================================================================
// [03] ENGINE PENGUNDUH VIDEO (`downloadTikTokTikWM` & `downloadViaYtDlp`)
// ============================================================================

const MAX_DOWNLOAD_BYTES = 75 * 1024 * 1024; // 75 MB

async function fetchVideoBuffer(videoUrl, headers = {}, timeoutMs = 45000) {
  const videoRes = await fetch(videoUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      ...headers
    },
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (!videoRes.ok) {
    throw new Error(`HTTP ${videoRes.status}`);
  }

  const contentLength = Number(videoRes.headers.get('content-length') || 0);
  if (contentLength > MAX_DOWNLOAD_BYTES) {
    throw new Error('Ukuran video melebihi batas maksimal WhatsApp (75 MB).');
  }

  const arrayBuf = await videoRes.arrayBuffer();
  const buffer = Buffer.from(arrayBuf);
  if (buffer.length > MAX_DOWNLOAD_BYTES) {
    throw new Error('Ukuran video melebihi batas maksimal WhatsApp (75 MB).');
  }
  if (buffer.length === 0) {
    throw new Error('File video kosong.');
  }
  return buffer;
}

// [downloadTikTokTikWM] — Mengunduh video TikTok tanpa watermark via TikWM API

export async function downloadTikTokTikWM(url) {
  const apiUrl = `https://www.tikwm.com/api/?url=${encodeURIComponent(url)}&hd=1`;
  let data = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(apiUrl, {
      signal: AbortSignal.timeout(25000),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      }
    });

    if (!res.ok) {
      throw new Error(`TikWM API HTTP error: ${res.status}`);
    }

    data = await res.json();
    if (data.code === 0 && data.data) {
      break;
    }

    const msg = String(data.msg || '');
    if (attempt === 0 && /1 request|rate|limit/i.test(msg)) {
      await new Promise((r) => setTimeout(r, 1200));
      continue;
    }
    throw new Error(msg || 'Gagal memproses link TikTok');
  }

  if (Array.isArray(data.data.images) && data.data.images.length > 0 && !data.data.hdplay && !data.data.duration) {
    throw new Error('Tautan TikTok ini berupa slide foto, saat ini downloader khusus untuk video.');
  }

  const videoCandidates = [data.data.hdplay, data.data.play].filter(Boolean);
  if (videoCandidates.length === 0) {
    throw new Error('URL video tidak ditemukan pada respon TikWM');
  }

  let buffer = null;
  let lastVideoErr = null;
  for (const candidateUrl of videoCandidates) {
    try {
      buffer = await fetchVideoBuffer(candidateUrl, { 'Referer': 'https://www.tiktok.com/' }, 45000);
      break;
    } catch (err) {
      lastVideoErr = err;
    }
  }

  if (!buffer) {
    throw new Error(`Gagal mengunduh file video dari TikWM: ${lastVideoErr?.message || 'unknown'}`);
  }

  return {
    buffer,
    title: data.data.title || 'TikTok Video',
    author: data.data.author?.nickname || data.data.author?.unique_id || 'TikTok User',
    duration: data.data.duration || 0,
    size: buffer.length
  };
}

// [downloadTikTokSiputzx] — Fallback pengunduh TikTok via Siputzx API

export async function downloadTikTokSiputzx(url) {
  const apiUrl = `https://api.siputzx.my.id/api/d/tiktok?url=${encodeURIComponent(url)}`;
  const res = await fetch(apiUrl, {
    signal: AbortSignal.timeout(25000),
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
  });

  if (!res.ok) {
    throw new Error(`Siputzx TikTok API HTTP ${res.status}`);
  }

  const json = await res.json();
  if (!json?.status || !json?.data) {
    throw new Error('Respon Siputzx TikTok tidak valid');
  }

  if (json.data.type && json.data.type !== 'video') {
    throw new Error('Tautan TikTok ini bukan berupa video (kemungkinan slide foto).');
  }

  const videoCandidates = [json.data.video?.hd?.url, json.data.video?.sd?.url].filter(Boolean);
  if (videoCandidates.length === 0) {
    throw new Error('URL video tidak ditemukan pada respon Siputzx TikTok');
  }

  let buffer = null;
  let lastErr = null;
  for (const vUrl of videoCandidates) {
    try {
      buffer = await fetchVideoBuffer(vUrl, {}, 45000);
      break;
    } catch (err) {
      lastErr = err;
    }
  }

  if (!buffer) {
    throw new Error(`Gagal mengunduh video dari Siputzx TikTok: ${lastErr?.message || 'unknown'}`);
  }

  return {
    buffer,
    title: json.data.description || 'TikTok Video',
    author: json.data.author || json.data.username || 'TikTok User',
    duration: 0,
    size: buffer.length
  };
}

// [downloadFacebookSiputzx] — Fallback pengunduh Facebook via Siputzx API

export async function downloadFacebookSiputzx(url) {
  const apiUrl = `https://api.siputzx.my.id/api/d/facebook?url=${encodeURIComponent(url)}`;
  const res = await fetch(apiUrl, {
    signal: AbortSignal.timeout(25000),
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
  });

  if (!res.ok) {
    throw new Error(`Siputzx Facebook API HTTP ${res.status}`);
  }

  const json = await res.json();
  const downloads = Array.isArray(json?.data?.downloads) ? json.data.downloads : [];
  const videoItems = downloads.filter((d) => d?.url && (!d.type || d.type === 'video'));
  const preferred = videoItems.find((d) => /720|hd/i.test(d.quality || '')) || videoItems[0];

  if (!preferred?.url) {
    throw new Error('URL video tidak ditemukan pada respon Siputzx Facebook');
  }

  const buffer = await fetchVideoBuffer(preferred.url, {}, 45000);

  return {
    buffer,
    title: json.data.title || 'Facebook Video',
    author: '-',
    duration: 0,
    size: buffer.length
  };
}

export const LONG_VIDEO_DURATION_SEC = 300; // 5 menit

export function extractYouTubeVideoId(url) {
  const raw = String(url || '').trim();
  if (!raw) return null;
  const match = raw.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^\s&]*&)?v=|shorts\/|live\/|embed\/|v\/))([a-zA-Z0-9_-]{6,})/);
  return match ? match[1] : null;
}

export function buildYtDlpFormatForDuration(durationSeconds) {
  const maxHeight = (Number.isFinite(durationSeconds) && durationSeconds > LONG_VIDEO_DURATION_SEC)
    ? 480
    : 720;
  return `bestvideo[ext=mp4][vcodec^=avc1][height<=${maxHeight}]+bestaudio[ext=m4a]/best[ext=mp4][vcodec^=avc1][height<=${maxHeight}]/bestvideo[ext=mp4][height<=${maxHeight}]+bestaudio[ext=m4a]/best[ext=mp4][height<=${maxHeight}]/best[ext=mp4]/best`;
}

async function probeVideoDuration(url, binary, cookieArgs = []) {
  const ytId = extractYouTubeVideoId(url);
  if (ytId) {
    try {
      const res = await fetch(`https://www.youtube.com/watch?v=${ytId}`, {
        signal: AbortSignal.timeout(5000),
        headers: {
          'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
        }
      });
      if (res.ok) {
        const html = await res.text();
        const m = html.match(/"lengthSeconds":"(\d+)"/);
        if (m) {
          const sec = Number(m[1]);
          if (Number.isFinite(sec) && sec > 0) return sec;
        }
      }
    } catch {}
  }

  return new Promise((resolve) => {
    let stdout = '';
    let settled = false;
    const proc = spawn(
      binary,
      ['--no-playlist', '--no-warnings', '--no-check-formats', '--skip-download', '--print', 'duration', ...cookieArgs, url],
      { timeout: 15000 }
    );
    const killTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { proc.kill('SIGKILL'); } catch {}
        resolve(null);
      }
    }, 15500);

    proc.stdout.on('data', (d) => {
      stdout += d.toString();
    });
    proc.stderr.on('data', () => {});
    proc.on('error', () => {
      clearTimeout(killTimer);
      if (settled) return;
      settled = true;
      resolve(null);
    });
    proc.on('close', (code) => {
      clearTimeout(killTimer);
      if (settled) return;
      settled = true;
      if (code !== 0) return resolve(null);
      const sec = parseFloat(stdout.trim().split('\n')[0]);
      resolve(Number.isFinite(sec) && sec > 0 ? sec : null);
    });
  });
}

 // [downloadViaYtDlp] — Mengunduh video via binary `yt-dlp` (max 720p <= 5 menit, max 480p > 5 menit, max 75MB)

export async function downloadViaYtDlp(url, options = {}) {
  const binary = findYtDlpBinary();
  const tempPrefix = path.join(os.tmpdir(), `kastor-dl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  const outputTemplate = `${tempPrefix}.%(ext)s`;

  const cookieCandidates = [
    process.env.YTDLP_COOKIES_FILE,
    path.join(process.cwd(), 'cookies', 'instagram.txt'),
    path.join(process.cwd(), 'cookies.txt')
  ].filter(Boolean);

  const cookieArgs = [];
  for (const cookiePath of cookieCandidates) {
    try {
      if (fs.existsSync(cookiePath)) {
        cookieArgs.push('--cookies', cookiePath);
        break;
      }
    } catch {}
  }

  let formatArg = options.format;
  if (!formatArg) {
    const durationSec = options.durationSeconds ?? await probeVideoDuration(url, binary, cookieArgs);
    if (Number.isFinite(durationSec) && durationSec > LONG_VIDEO_DURATION_SEC) {
      console.log(`[DL] Video > 5 menit (${Math.round(durationSec)}s), beralih ke resolusi maks 480p`);
    }
    formatArg = buildYtDlpFormatForDuration(durationSec);
  }
  const maxFilesize = options.maxFilesize || '75M';

  const args = [
    '--no-playlist',
    '--no-warnings',
    '--concurrent-fragments', '4',
    '--max-filesize', maxFilesize,
    '-f', formatArg,
    '--merge-output-format', 'mp4',
    '--print-json',
    '-o', outputTemplate,
    ...cookieArgs,
    url
  ];

  return new Promise((resolve, reject) => {
    let stdoutData = '';
    let stderrData = '';
    let settled = false;

    const proc = spawn(binary, args, { timeout: 120000 });
    const killTimer = setTimeout(() => {
      if (!settled) {
        try { proc.kill('SIGKILL'); } catch {}
      }
    }, 125000);

    const cleanupTemp = () => {
      try {
        const files = fs.readdirSync(os.tmpdir()).filter(f => f.startsWith(path.basename(tempPrefix)));
        for (const f of files) fs.unlinkSync(path.join(os.tmpdir(), f));
      } catch {}
    };

    proc.stdout.on('data', (d) => {
      stdoutData += d.toString();
    });

    proc.stderr.on('data', (d) => {
      stderrData += d.toString();
    });

    proc.on('error', (err) => {
      clearTimeout(killTimer);
      if (settled) return;
      settled = true;
      cleanupTemp();
      reject(new Error(`Gagal menjalankan engine yt-dlp: ${err.message}`));
    });

    proc.on('close', (code) => {
      clearTimeout(killTimer);
      if (settled) return;
      settled = true;

      if (code !== 0) {
        cleanupTemp();
        return reject(new Error(sanitizeYtDlpError(stderrData, code)));
      }

      try {
        let meta = {};
        try {
          const lines = stdoutData.trim().split('\n');
          // JSON metadata biasanya di baris output yt-dlp
          for (let i = lines.length - 1; i >= 0; i--) {
            if (lines[i].trim().startsWith('{') && lines[i].trim().endsWith('}')) {
              meta = JSON.parse(lines[i].trim());
              break;
            }
          }
        } catch {}

        // Cari file hasil unduhan yang berawalan tempPrefix
        const baseName = path.basename(tempPrefix);
        const matchedFiles = fs.readdirSync(os.tmpdir()).filter(f => f.startsWith(baseName));
        if (matchedFiles.length === 0) {
          return reject(new Error('File hasil unduhan tidak ditemukan di disk.'));
        }

        const downloadedFilePath = path.join(os.tmpdir(), matchedFiles[0]);
        const fileStat = fs.statSync(downloadedFilePath);
        const buffer = fs.readFileSync(downloadedFilePath);

        // Hapus file dari temp setelah dibaca ke buffer
        try {
          fs.unlinkSync(downloadedFilePath);
        } catch {}

        resolve({
          buffer,
          title: meta.title || path.basename(url),
          author: meta.uploader || meta.channel || meta.uploader_id || '-',
          duration: meta.duration || 0,
          size: fileStat.size
        });
      } catch (err) {
        cleanupTemp();
        reject(err);
      }
    });
  });
}
// #endregion [03]

// #region [04] HANDLER COMMAND DOWNLOADER
// ============================================================================
// [04] KONFIGURASI PLATFORM, REACTION AMAN & HANDLER COMMAND (`/tt`, `/yt`, `/ig`, `/fb`)
// ============================================================================

/**
 * Peta teks panduan per command downloader
 */
export const PLATFORM_INFO = {
  '/tt': {
    name: 'TikTok',
    sample: 'https://vt.tiktok.com/ZSxxxx/',
    guide: 'Ketik `/tt [link tiktok]` atau balas (*reply*) pesan yang berisi link TikTok dengan `/tt`.'
  },
  '/yt': {
    name: 'YouTube',
    sample: 'https://youtu.be/xxxx atau https://youtube.com/shorts/xxxx',
    guide: 'Ketik `/yt [link youtube]` atau balas (*reply*) pesan yang berisi link YouTube dengan `/yt`.'
  },
  '/ig': {
    name: 'Instagram',
    sample: 'https://www.instagram.com/reel/xxxx/',
    guide: 'Ketik `/ig [link instagram]` atau balas (*reply*) pesan yang berisi link Instagram dengan `/ig`.'
  },
  '/fb': {
    name: 'Facebook',
    sample: 'https://fb.watch/xxxx/ atau https://facebook.com/reel/xxxx',
    guide: 'Ketik `/fb [link facebook]` atau balas (*reply*) pesan yang berisi link Facebook dengan `/fb`.'
  }
};

// Track download aktif untuk mencegah spam multi-unduh berlebihan per chat
const activeDownloads = new Set();

/**
 * 📌 [safeReact] — Mengirim reaksi emoji Baileys secara aman tanpa throw error
 * ----------------------------------------------------------------------------
 * • Kegunaan : Memberi umpan balik cepat (⏳ saat proses, ✅ selesai, ❌ gagal,
 *              ⛔/✅ untuk `/off` & `/on`) pada pesan WhatsApp pengguna.
 * • Dipakai  : `handleDownloadCommand`, `bot/router.js`
 * • Input    : sock, remoteJid (string), key (msg.key), emoji (string)
 * • Output   : Promise<void>
 */
export async function safeReact(sock, remoteJid, key, emoji) {
  if (!sock || !key) return;
  try {
    await sock.sendMessage(remoteJid, {
      react: {
        text: emoji,
        key: key
      }
    });
  } catch (err) {
    console.warn(`Gagal mengirim reaction "${emoji}":`, err.message);
  }
}

/**
 * 📌 [handleDownloadCommand] — Pengatur utama unduhan `/tt`, `/yt`, `/ig`, `/fb`
 * ----------------------------------------------------------------------------
 * • Kegunaan : Mengekstrak URL, mencegah unduhan ganda bersamaan di chat yang
 *              sama, mengunduh video (<= 64MB sebagai video, 65–100MB sebagai
 *              dokumen MP4), dan memperbarui reaksi emoji status.
 * • Dipakai  : `bot/router.js` (PM dan grup untuk `/tt`, `/yt`, `/ig`, `/fb`)
 * • Input    : sock, msg, cmd, args, remoteJid, quotedText
 * • Output   : Promise<void>
 */
export async function handleDownloadCommand(sock, msg, cmd, args, remoteJid, quotedText = '') {
  const normCmd = cmd.toLowerCase();
  const info = PLATFORM_INFO[normCmd] || { name: 'Media', sample: 'https://...', guide: 'Ketik command disertai tautan.' };

  const url = extractUrl(args, quotedText);

  // Jika tidak ada URL
  if (!url) {
    await sock.sendMessage(remoteJid, {
      text: `ℹ️ *PANDUAN DOWNLOAD ${info.name.toUpperCase()}*\n\n` +
        `• ${info.guide}\n` +
        `• *Contoh:* \`${normCmd} ${info.sample}\``
    }, { quoted: msg });
    return;
  }

  // Cek apakah chat sedang memproses unduhan lain
  const lockKey = `${remoteJid}:${normCmd}`;
  if (activeDownloads.has(lockKey)) {
    await safeReact(sock, remoteJid, msg.key, '⏳');
    await sock.sendMessage(remoteJid, {
      text: `⏳ Sedang ada proses unduhan ${info.name} yang sedang berjalan di chat ini. Mohon tunggu sejenak.`
    }, { quoted: msg });
    return;
  }

  activeDownloads.add(lockKey);

  // Berikan reaksi jam pasir ⏳ pada pesan pengguna sebagai tanda proses dimulai
  await safeReact(sock, remoteJid, msg.key, '⏳');

  try {
    let result = null;

    if (normCmd === '/tt') {
      // 1. Coba TikWM API -> Siputzx TikTok -> yt-dlp
      try {
        result = await downloadTikTokTikWM(url);
      } catch (tikwmErr) {
        console.warn('TikWM API gagal, mencoba fallback ke Siputzx TikTok:', tikwmErr.message);
        try {
          result = await downloadTikTokSiputzx(url);
        } catch (siputzxErr) {
          console.warn('Siputzx TikTok gagal, mencoba fallback ke yt-dlp:', siputzxErr.message);
          result = await downloadViaYtDlp(url);
        }
      }
    } else if (normCmd === '/fb') {
      // 2. Facebook via yt-dlp -> fallback Siputzx Facebook
      try {
        result = await downloadViaYtDlp(url);
      } catch (ytdlpErr) {
        console.warn('yt-dlp Facebook gagal, mencoba fallback ke Siputzx Facebook:', ytdlpErr.message);
        result = await downloadFacebookSiputzx(url);
      }
    } else {
      // 3. YouTube & Instagram via yt-dlp
      result = await downloadViaYtDlp(url);
    }

    if (!result || !result.buffer || result.buffer.length === 0) {
      throw new Error('Hasil unduhan kosong atau tidak valid.');
    }

    const caption = `🎥 *${info.name.toUpperCase()} DOWNLOADER*\n` +
      `────────────────────────────\n` +
      `📝 *Judul:* ${result.title}\n` +
      `👤 *Kreator:* ${result.author}\n` +
      `⏱️ *Durasi:* ${formatDuration(result.duration)}\n` +
      `💾 *Ukuran:* ${formatBytes(result.size)}\n` +
      `────────────────────────────\n` +
      `_Diunduh via Kastor AI_`;

    const MAX_DIRECT_VIDEO_SIZE = 64 * 1024 * 1024; // 64 MB
    const MAX_DOC_SIZE = 100 * 1024 * 1024; // 100 MB

    if (result.size <= MAX_DIRECT_VIDEO_SIZE) {
      // Kirim sebagai video inline WA
      await sock.sendMessage(remoteJid, {
        video: result.buffer,
        caption,
        mimetype: 'video/mp4'
      }, { quoted: msg });
    } else if (result.size <= MAX_DOC_SIZE) {
      // Kirim sebagai dokumen file MP4 jika ukuran 65MB - 100MB
      const safeTitle = (result.title || 'video').replace(/[/\\?%*:|"<>]/g, '_').slice(0, 50);
      await sock.sendMessage(remoteJid, {
        document: result.buffer,
        mimetype: 'video/mp4',
        fileName: `${safeTitle}.mp4`,
        caption: `${caption}\n\n⚠️ _Ukuran video > 64MB, dikirim sebagai dokumen agar tidak terpotong._`
      }, { quoted: msg });
    } else {
      throw new Error(`Ukuran video (${formatBytes(result.size)}) melebihi batas pengiriman WhatsApp (100 MB).`);
    }

    // Perbarui reaksi menjadi centang hijau ✅ sebagai tanda unduhan selesai & terkirim
    await safeReact(sock, remoteJid, msg.key, '✅');
  } catch (err) {
    // Perbarui reaksi menjadi silang merah ❌ sebagai tanda unduhan gagal
    await safeReact(sock, remoteJid, msg.key, '❌');

    const errorMsg = `⚠️ *Gagal Mengunduh ${info.name}*\n` +
      `Keterangan: ${err.message || 'Terjadi kesalahan sistem'}\n\n` +
      `💡 _Pastikan link video bersifat publik, tidak diprivat, dan masih aktif._`;

    await sock.sendMessage(remoteJid, { text: errorMsg }, { quoted: msg });
  } finally {
    activeDownloads.delete(lockKey);
  }
}
// #endregion [04]
