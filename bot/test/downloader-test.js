import assert from 'assert';
import {
  findYtDlpBinary,
  sanitizeYtDlpError,
  extractUrl,
  detectPlatform,
  formatDuration,
  formatBytes,
  PLATFORM_INFO,
  safeReact,
  TIKTOK_REGEX,
  YOUTUBE_REGEX,
  INSTAGRAM_REGEX,
  FACEBOOK_REGEX,
  LONG_VIDEO_DURATION_SEC,
  extractYouTubeVideoId,
  buildYtDlpFormatForDuration
} from '../modules/downloader.js';

export function runDownloaderTests() {
  console.log('--- TEST 11: Modul Downloader (/tt, /yt, /ig, /fb) ---');

  // 1. Deteksi binary yt-dlp
  const binary = findYtDlpBinary();
  assert(binary && typeof binary === 'string', 'findYtDlpBinary harus mengembalikan string path');
  console.log(`[PASS] findYtDlpBinary: ${binary}`);

  // 2. Ekstraksi URL dari argumen
  const directUrl = extractUrl('https://vt.tiktok.com/ZSxxxx/', '');
  assert.strictEqual(directUrl, 'https://vt.tiktok.com/ZSxxxx/');

  const textWithUrl = extractUrl('coba download dong min https://youtu.be/jNQXAC9IVRw mantap', '');
  assert.strictEqual(textWithUrl, 'https://youtu.be/jNQXAC9IVRw');

  const quotedUrl = extractUrl('', 'nih videonya: https://www.instagram.com/reel/Cxxxx/');
  assert.strictEqual(quotedUrl, 'https://www.instagram.com/reel/Cxxxx/');

  const emptyUrl = extractUrl('', '');
  assert.strictEqual(emptyUrl, null);
  console.log('[PASS] Ekstraksi URL dari teks & quoted chat valid');

  // 3. Deteksi platform
  const ttUrl = 'https://www.tiktok.com/@user/video/7142393816136437018';
  const vtUrl = 'https://vt.tiktok.com/ZSxxxx/';
  assert.strictEqual(detectPlatform(ttUrl), 'tiktok');
  assert.strictEqual(detectPlatform(vtUrl), 'tiktok');

  const ytWatch = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
  const ytShort = 'https://youtube.com/shorts/abcd1234efg';
  const ytBe = 'https://youtu.be/jNQXAC9IVRw';
  assert.strictEqual(detectPlatform(ytWatch), 'youtube');
  assert.strictEqual(detectPlatform(ytShort), 'youtube');
  assert.strictEqual(detectPlatform(ytBe), 'youtube');

  const igReel = 'https://www.instagram.com/reel/DC5Vxxx/';
  const igPost = 'https://www.instagram.com/p/DC5Vxxx/';
  assert.strictEqual(detectPlatform(igReel), 'instagram');
  assert.strictEqual(detectPlatform(igPost), 'instagram');

  const fbWatch = 'https://fb.watch/abcd1234/';
  const fbReel = 'https://www.facebook.com/reel/1234567890';
  assert.strictEqual(detectPlatform(fbWatch), 'facebook');
  assert.strictEqual(detectPlatform(fbReel), 'facebook');

  assert.strictEqual(detectPlatform('https://example.com/video.mp4'), 'unknown');
  console.log('[PASS] Deteksi platform regex (TikTok, YouTube, IG, FB) valid');

  // 4. Formatter
  assert.strictEqual(formatDuration(45), '45 detik');
  assert.strictEqual(formatDuration(125), '2:05');
  assert.strictEqual(formatDuration(0), '-');

  assert.strictEqual(formatBytes(500 * 1024), '500 KB');
  assert.strictEqual(formatBytes(15 * 1024 * 1024), '15.0 MB');
  assert.strictEqual(formatBytes(0), '-');
  console.log('[PASS] Formatter durasi dan ukuran file valid');

  // 5. Verifikasi konfig platform commands
  assert(PLATFORM_INFO['/tt'], '/tt harus terdaftar di PLATFORM_INFO');
  assert(PLATFORM_INFO['/yt'], '/yt harus terdaftar di PLATFORM_INFO');
  assert(PLATFORM_INFO['/ig'], '/ig harus terdaftar di PLATFORM_INFO');
  assert(PLATFORM_INFO['/fb'], '/fb harus terdaftar di PLATFORM_INFO');
  console.log('[PASS] Konfigurasi PLATFORM_INFO (/tt, /yt, /ig, /fb) lengkap');

  // 6. Test safeReact helper (mock sock)
  let capturedReact = null;
  const mockSock = {
    sendMessage: async (jid, content) => {
      capturedReact = { jid, content };
      return { key: { id: 'test' } };
    }
  };
  const mockKey = { remoteJid: 'test@g.us', id: 'msg123' };
  safeReact(mockSock, 'test@g.us', mockKey, '⏳');
  assert(capturedReact && capturedReact.content?.react?.text === '⏳', 'safeReact harus mengirim reaction');
  assert(capturedReact.content?.react?.key === mockKey, 'safeReact harus menyertakan message key');
  console.log('[PASS] safeReact mengirim reaction Baileys dengan benar');

  // 7. Test YTDLP_PATH override & sanitizeYtDlpError
  const prevYtDlpPath = process.env.YTDLP_PATH;
  process.env.YTDLP_PATH = process.execPath; // File executable yang pasti ada
  assert.strictEqual(findYtDlpBinary(), process.execPath, 'findYtDlpBinary harus memprioritaskan YTDLP_PATH jika executable');
  if (prevYtDlpPath === undefined) delete process.env.YTDLP_PATH;
  else process.env.YTDLP_PATH = prevYtDlpPath;

  const cleanedErr = sanitizeYtDlpError(
    "/home/syid/.local/lib/python3.14/site-packages/requests/__init__.py:113: RequestsDependencyWarning: urllib3\n  warnings.warn('x')\nERROR: Video unavailable",
    1
  );
  assert(!cleanedErr.includes('RequestsDependencyWarning'), 'sanitizeYtDlpError harus menghapus RequestsDependencyWarning');
  assert(cleanedErr.includes('ERROR: Video unavailable'), 'sanitizeYtDlpError harus mempertahankan pesan error inti');
  assert(sanitizeYtDlpError('File is larger than max-filesize', 1).includes('75 MB'));
  assert(sanitizeYtDlpError('Instagram sent an empty media response', 1).includes('login'));
  assert(sanitizeYtDlpError('spawn yt-dlp ENOENT', 1).includes('tidak ditemukan'));
  console.log('[PASS] YTDLP_PATH override & sanitizeYtDlpError valid');

  // 8. Test auto-downgrade ke 480p untuk video > 5 menit (> 300 detik)
  assert.strictEqual(LONG_VIDEO_DURATION_SEC, 300, 'Batas durasi video panjang harus 300 detik (5 menit)');
  assert.strictEqual(extractYouTubeVideoId('https://youtu.be/b1ACXHuMmAc?si=EPI'), 'b1ACXHuMmAc');
  assert.strictEqual(extractYouTubeVideoId('https://www.youtube.com/watch?v=jNQXAC9IVRw&t=10'), 'jNQXAC9IVRw');
  assert.strictEqual(extractYouTubeVideoId('https://www.youtube.com/shorts/abcd1234efg'), 'abcd1234efg');
  assert.strictEqual(extractYouTubeVideoId('https://example.com/video'), null);

  for (const shortDur of [null, undefined, 271, 300]) {
    const fmt = buildYtDlpFormatForDuration(shortDur);
    assert(fmt.includes('height<=720'), `Durasi ${shortDur}s harus tetap pakai maks 720p`);
    assert(!fmt.includes('height<=480'), `Durasi ${shortDur}s tidak boleh turun ke 480p`);
  }
  for (const longDur of [301, 600]) {
    const fmt = buildYtDlpFormatForDuration(longDur);
    assert(fmt.includes('height<=480'), `Durasi ${longDur}s (> 5 menit) harus turun ke maks 480p`);
    assert(!fmt.includes('height<=720'), `Durasi ${longDur}s tidak boleh pakai 720p`);
  }
  console.log('[PASS] Auto-downgrade format ke 480p untuk video > 5 menit valid');
}

// Jalankan jika dieksekusi langsung
if (process.argv[1]?.endsWith('downloader-test.js')) {
  runDownloaderTests();
  console.log('✅ SELURUH PENGUJIAN DOWNLOADER BERHASIL!');
}
