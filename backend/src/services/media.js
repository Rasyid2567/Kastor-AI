/**
 * ============================================================================
 * 🗂️ NAMA FILE : backend/src/services/media.js
 * 📦 MODUL     : Pemrosesan Media, Kalkulator, OCR, PDF, Stiker & Rate Limit Stiker
 * 📝 RINGKASAN : Menangani kalkulator `/calc`, OCR foto `/ocr`, penggabung PDF
 *                `/topdf`, konverter stiker WebP/GIF/Foto, generator stiker kreatif
 *                (`/brat`, `/bratvid`, `/smeme`, `/emojimix`, `/qc`), serta kontrol
 *                konfigurasi & kuota rate limit stiker per grup.
 * ============================================================================
 * 🧭 DAFTAR ISI (Gunakan Ctrl+F + kode [01], [02], dst. untuk melompat):
 *   [01] KALKULATOR, OCR TEKS & PEMBUAT PDF       — evaluateMathRaw, calculateMath,
 *                                                   performOcr, createPdfFromImages
 *   [02] KONVERSI STIKER WEBP / FOTO / GIF        — convertToSticker, convertStickerToImage,
 *                                                   convertStickerToGif
 *   [03] GENERATOR STIKER KREATIF (/brat, /smeme) — generateBratImage, generateBratVideo,
 *                                                   generateStickerMeme, generateEmojiMix,
 *                                                   generateQuoteChat
 *   [04] KONFIGURASI RATE LIMIT STIKER GRUP       — getStickerLimitConfig,
 *                                                   updateStickerLimitConfig
 *   [05] KUOTA & COOLDOWN STIKER PER GRUP         — checkStickerRateLimit, recordStickerUsage,
 *                                                   removeStickerUsageById,
 *                                                   resetStickerRateLimit, getStickerUsageSummary
 * ============================================================================
 */

import { evaluate } from 'mathjs';
import { createWorker } from 'tesseract.js';
import { PDFDocument } from 'pdf-lib';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { db } from '../../../database/schema.js';

// #region [01] KALKULATOR, OCR TEKS & PEMBUAT PDF
// ============================================================================
// [01] KALKULATOR MATEMATIKA, OCR GAMBAR & KONVERSI FOTO KE PDF
// ============================================================================

/**
 * 📌 [evaluateMathRaw] — Evaluasi ekspresi matematika mentah via mathjs
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menghitung hasil numerik dari string rumus matematika.
 * • Dipakai  : `calculateMath` (`backend/src/services/media.js`)
 * • Input    : expression (string)
 * • Output   : any (hasil evaluasi mathjs)
 */
export function evaluateMathRaw(expression) {
  if (!expression || expression.trim() === '') {
    throw new Error('Masukkan rumus matematika yang ingin dihitung.');
  }
  const cleanExpr = expression.replace(/x/gi, '*').replace(/÷/g, '/');
  return evaluate(cleanExpr);
}

/**
 * 📌 [calculateMath] — Handler kalkulator terformat untuk `/calc`
 * ----------------------------------------------------------------------------
 * • Kegunaan : Mengevaluasi rumus matematika lalu memformat hasilnya sebagai
 *              pesan WhatsApp (`/calc [rumus]`).
 * • Dipakai  : Command WA `/calc` (`bot/router.js`)
 * • Input    : expression (string)
 * • Output   : string jawaban hasil hitung
 */
export function calculateMath(expression) {
  try {
    const result = evaluateMathRaw(expression);
    return `🧮 *HASIL PERHITUNGAN*\n• *Soal:* \`\`\`${expression}\`\`\`\n• *Hasil:* *${result}*`;
  } catch (err) {
    return `⚠️ Gagal menghitung ekspresi matematika: ${err.message}`;
  }
}

/**
 * 📌 [performOcr] — Ekstraksi teks dari gambar via AI Vision & Tesseract
 * ----------------------------------------------------------------------------
 * • Kegunaan : Mengtranskripsi teks/tulisan tangan dari gambar memakai model
 *              OpenRouter Vision dengan fallback lokal `tesseract.js`.
 * • Dipakai  : Command WA `/ocr` (`bot/router.js`), `bot/modules/ai.js`
 * • Input    : imageBuffer (Buffer)
 * • Output   : Promise<string> hasil transkripsi teks
 */
export async function performOcr(imageBuffer) {
  const base64Image = imageBuffer.toString('base64');
  const ocrPrompt = 'Tolong transkripsikan seluruh teks dan tulisan tangan yang ada pada gambar/papan tulis ini secara persis baris demi baris. Hanya tuliskan hasil transkripsi teksnya saja tanpa pengantar atau penutup:';

  // 1a. Coba Google Gemini Vision jika tersedia API Key Gemini
  const rawAiKey = process.env.AI_API_KEY;
  const provider = (process.env.AI_PROVIDER || '').toLowerCase();
  const isGeminiKey = Boolean(
    process.env.GEMINI_API_KEY ||
    (rawAiKey && (rawAiKey.startsWith('AIzaSy') || rawAiKey.startsWith('AQ.') || provider === 'gemini' || provider === 'google'))
  );
  const geminiKey = process.env.GEMINI_API_KEY || (isGeminiKey ? rawAiKey : null);

  if (geminiKey) {
    const geminiModels = [...new Set([
      'gemini-3.5-flash-lite',
      process.env.AI_MODEL || 'gemini-3.5-flash',
      'gemini-flash-latest'
    ])];

    for (const model of geminiModels) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiKey)}`;
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(20000),
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  { text: ocrPrompt },
                  { inlineData: { mimeType: 'image/jpeg', data: base64Image } }
                ]
              }
            ],
            generationConfig: { temperature: 0.2, maxOutputTokens: 2048 }
          })
        });

        if (!response.ok) {
          console.warn(`Gemini Vision ${model} HTTP ${response.status}, mencoba model berikutnya...`);
          continue;
        }

        const data = await response.json();
        const aiText = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (aiText) {
          return `📝 *HASIL OCR (EKSTRAKSI TEKS)*\n────────────────────────────\n${aiText}`;
        }
      } catch (e) {
        console.warn(`Gemini Vision ${model} error (${e.message}), mencoba model berikutnya...`);
      }
    }
  }

  // 1b. Coba OpenRouter Vision jika tersedia API Key OpenRouter
  const openRouterKey = process.env.OPENROUTER_API_KEY || (!isGeminiKey ? rawAiKey : null);
  if (openRouterKey) {
    const visionModels = [
      'nvidia/nemotron-3.5-super-vl:free',
      'google/gemma-4-31b-it:free',
      'dots-studio/dots-3-note-preview:free',
      'google/gemma-4-26b-a4b-it:free'
    ];

    for (const model of visionModels) {
      try {
        const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          signal: AbortSignal.timeout(15000),
          headers: {
            'Authorization': `Bearer ${openRouterKey}`,
            'Content-Type': 'application/json',
            'HTTP-Referer': 'https://github.com/syid/whatsapp-classroom-bot',
            'X-Title': 'Kastor AI Classroom Bot'
          },
          body: JSON.stringify({
            model,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: ocrPrompt },
                  { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${base64Image}` } }
                ]
              }
            ]
          })
        });

        if (!response.ok) {
          console.warn(`Vision model ${model} HTTP ${response.status}, mencoba model berikutnya...`);
          continue;
        }

        const data = await response.json();
        const aiText = data.choices?.[0]?.message?.content?.trim();
        if (aiText) {
          return `📝 *HASIL OCR (EKSTRAKSI TEKS)*\n────────────────────────────\n${aiText}`;
        }
      } catch (e) {
        console.warn(`Vision model ${model} error (${e.message}), mencoba model berikutnya...`);
      }
    }
  }

  // 2. Fallback: Tesseract.js (Node.js WASM) jika seluruh AI Vision offline
  let worker = null;
  try {
    worker = await createWorker('ind+eng');
    const ret = await worker.recognize(imageBuffer);
    await worker.terminate();

    const text = ret.data.text.trim();
    if (!text) {
      return '🔍 Tidak ada teks yang terdeteksi pada gambar tersebut.';
    }

    return `📝 *HASIL OCR (EKSTRAKSI TEKS)*\n────────────────────────────\n${text}`;
  } catch (err) {
    if (worker) await worker.terminate().catch(() => {});
    return `⚠️ Gagal memproses OCR: ${err.message}`;
  }
}

/**
 * 📌 [createPdfFromImages] — Gabungkan gambar menjadi satu berkas PDF
 * ----------------------------------------------------------------------------
 * • Kegunaan : Memuat buffer JPG/PNG menjadi halaman PDF berurutan via `pdf-lib`.
 * • Dipakai  : Command WA `/topdf` (`bot/router.js`)
 * • Input    : imageBuffers (Array<Buffer>)
 * • Output   : Promise<Buffer> file PDF
 */
export async function createPdfFromImages(imageBuffers) {
  try {
    const pdfDoc = await PDFDocument.create();

    for (const buf of imageBuffers) {
      let img;
      try {
        img = await pdfDoc.embedJpg(buf);
      } catch {
        img = await pdfDoc.embedPng(buf);
      }

      const page = pdfDoc.addPage([img.width, img.height]);
      page.drawImage(img, {
        x: 0,
        y: 0,
        width: img.width,
        height: img.height,
      });
    }

    const pdfBytes = await pdfDoc.save();
    return Buffer.from(pdfBytes);
  } catch (err) {
    throw new Error(`Gagal membuat PDF: ${err.message}`);
  }
}

// #endregion [01]

// #region [02] KONVERSI STIKER WEBP / FOTO / GIF
// ============================================================================
// [02] KONVERSI MEDIA KE STIKER WEBP, FOTO JPG & ANIMASI GIF/MP4 (FFMPEG)
// ============================================================================

/**
 * 📌 [convertToSticker] — Konversi gambar atau video menjadi stiker WebP
 * ----------------------------------------------------------------------------
 * • Kegunaan : Men-scale dan mengenkode gambar/video (maks 7 detik) menjadi
 *              buffer stiker WebP WhatsApp via FFmpeg.
 * • Dipakai  : Command WA `/s`, `generateBratImage`, `generateEmojiMix`, `generateQuoteChat`
 * • Input    : mediaBuffer (Buffer), isVideo (boolean)
 * • Output   : Promise<Buffer> WebP 512px
 */
export async function convertToSticker(mediaBuffer, isVideo = false) {
  return new Promise((resolve, reject) => {
    const tmpInput = path.join(os.tmpdir(), `input_${Date.now()}_${Math.random().toString(36).substring(7)}`);
    const tmpOutput = path.join(os.tmpdir(), `output_${Date.now()}_${Math.random().toString(36).substring(7)}.webp`);

    fs.writeFileSync(tmpInput, mediaBuffer);

    const args = isVideo
      ? [
          '-y', '-i', tmpInput,
          '-t', '7',
          '-vf', 'scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos,scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=15',
          '-vcodec', 'libwebp',
          '-lossless', '0',
          '-compression_level', '4',
          '-q:v', '50',
          '-loop', '0',
          '-an',
          tmpOutput
        ]
      : [
          '-y', '-i', tmpInput,
          '-vf', 'scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos,scale=trunc(iw/2)*2:trunc(ih/2)*2,unsharp=3:3:0.6:3:3:0.0',
          '-vcodec', 'libwebp',
          '-lossless', '0',
          '-compression_level', '4',
          '-q:v', '78',
          '-loop', '0',
          tmpOutput
        ];

    const proc = spawn('ffmpeg', args);

    proc.on('close', (code) => {
      try { fs.unlinkSync(tmpInput); } catch {}

      if (code === 0 && fs.existsSync(tmpOutput)) {
        const outBuf = fs.readFileSync(tmpOutput);
        try { fs.unlinkSync(tmpOutput); } catch {}
        resolve(outBuf);
      } else {
        try { fs.unlinkSync(tmpOutput); } catch {}
        reject(new Error(`FFmpeg exited with code ${code}`));
      }
    });

    proc.on('error', (err) => {
      try { fs.unlinkSync(tmpInput); } catch {}
      try { fs.unlinkSync(tmpOutput); } catch {}
      reject(err);
    });
  });
}

/**
 * 📌 [convertStickerToImage] — Konversi stiker WebP menjadi foto JPEG
 * ----------------------------------------------------------------------------
 * • Kegunaan : Mengekstrak frame pertama stiker WebP menjadi file gambar `.jpg`.
 * • Dipakai  : Command WA `/toimg` (`bot/router.js`)
 * • Input    : stickerBuffer (Buffer)
 * • Output   : Promise<Buffer> JPEG
 */
export async function convertStickerToImage(stickerBuffer) {
  return new Promise((resolve, reject) => {
    const tmpInput = path.join(os.tmpdir(), `sticker_${Date.now()}_${Math.random().toString(36).substring(7)}.webp`);
    const tmpOutput = path.join(os.tmpdir(), `image_${Date.now()}_${Math.random().toString(36).substring(7)}.jpg`);

    fs.writeFileSync(tmpInput, stickerBuffer);

    const proc = spawn('ffmpeg', ['-y', '-i', tmpInput, '-vframes', '1', tmpOutput]);

    proc.on('close', (code) => {
      try { fs.unlinkSync(tmpInput); } catch {}

      if (code === 0 && fs.existsSync(tmpOutput)) {
        const outBuf = fs.readFileSync(tmpOutput);
        try { fs.unlinkSync(tmpOutput); } catch {}
        resolve(outBuf);
      } else {
        try { fs.unlinkSync(tmpOutput); } catch {}
        reject(new Error(`FFmpeg exited with code ${code}`));
      }
    });

    proc.on('error', (err) => {
      try { fs.unlinkSync(tmpInput); } catch {}
      try { fs.unlinkSync(tmpOutput); } catch {}
      reject(err);
    });
  });
}

/**
 * 📌 [convertStickerToGif] — Konversi stiker animasi WebP menjadi video MP4/GIF
 * ----------------------------------------------------------------------------
 * • Kegunaan : Mengubah stiker animasi WebP menjadi MP4 `yuv420p` kompatibel
 *              playback GIF di WhatsApp via FFmpeg.
 * • Dipakai  : Command WA `/togif` (`bot/router.js`)
 * • Input    : stickerBuffer (Buffer)
 * • Output   : Promise<Buffer> MP4
 */
export async function convertStickerToGif(stickerBuffer) {
  return new Promise((resolve, reject) => {
    const tmpInput = path.join(os.tmpdir(), `sticker_${Date.now()}_${Math.random().toString(36).substring(7)}.webp`);
    const tmpOutput = path.join(os.tmpdir(), `gif_${Date.now()}_${Math.random().toString(36).substring(7)}.mp4`);

    fs.writeFileSync(tmpInput, stickerBuffer);

    // Konversi WebP animasi ke MP4 kompatibel WhatsApp dengan format yuv420p
    const args = [
      '-y',
      '-i', tmpInput,
      '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000,format=yuv420p',
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-movflags', 'faststart',
      '-an',
      tmpOutput
    ];

    const proc = spawn('ffmpeg', args);

    proc.on('close', (code) => {
      try { fs.unlinkSync(tmpInput); } catch {}

      if (code === 0 && fs.existsSync(tmpOutput)) {
        const outBuf = fs.readFileSync(tmpOutput);
        try { fs.unlinkSync(tmpOutput); } catch {}
        resolve(outBuf);
      } else {
        try { fs.unlinkSync(tmpOutput); } catch {}
        reject(new Error(`FFmpeg exited with code ${code}`));
      }
    });

    proc.on('error', (err) => {
      try { fs.unlinkSync(tmpInput); } catch {}
      try { fs.unlinkSync(tmpOutput); } catch {}
      reject(err);
    });
  });
}

// #endregion [02]

// #region [03] GENERATOR STIKER KREATIF (/brat, /smeme, /qc)
// ============================================================================
// [03] GENERATOR STIKER TEKS BRAT, MEME, EMOJIMIX & QUOTE CHAT
// ============================================================================

/**
 * 📌 [generateBratImage] — Buat stiker teks gaya Brat statis
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menghasilkan gambar teks bergaya Brat (API siputzx atau fallback
 *              lokal FFmpeg `drawtext` background `#8ACE00`) lalu konversi ke WebP.
 * • Dipakai  : Command WA `/brat` (`bot/router.js`)
 * • Input    : text (string)
 * • Output   : Promise<Buffer> stiker WebP
 */
export async function generateBratImage(text) {
  if (!text || text.trim() === '') {
    throw new Error('Masukkan teks untuk stiker brat. Contoh: `/brat aku sayang kamu`');
  }
  const cleanText = text.trim();

  // 1. Coba via API siputzx
  try {
    const res = await fetch(`https://api.siputzx.my.id/api/m/brat?text=${encodeURIComponent(cleanText)}`, {
      signal: AbortSignal.timeout(8000)
    });
    if (res.ok) {
      const imgBuf = Buffer.from(await res.arrayBuffer());
      return await convertToSticker(imgBuf, false);
    }
  } catch {}

  // 2. Fallback lokal: generate via FFmpeg drawtext dengan background #8ACE00
  return new Promise((resolve, reject) => {
    const tmpOutput = path.join(os.tmpdir(), `brat_${Date.now()}_${Math.random().toString(36).substring(7)}.webp`);
    const escapedText = cleanText.replace(/\\/g, '\\\\').replace(/'/g, "'\\''").replace(/:/g, '\\:').replace(/%/g, '%%');
    const args = [
      '-y',
      '-f', 'lavfi',
      '-i', 'color=c=0x8ACE00:s=512x512:d=1',
      '-vf', `drawtext=text='${escapedText}':fontcolor=black:fontsize=48:x=(w-text_w)/2:y=(h-text_h)/2`,
      '-vframes', '1',
      '-vcodec', 'libwebp',
      '-lossless', '0',
      '-compression_level', '4',
      '-q:v', '75',
      '-loop', '0',
      tmpOutput
    ];
    const proc = spawn('ffmpeg', args);
    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(tmpOutput)) {
        const outBuf = fs.readFileSync(tmpOutput);
        try { fs.unlinkSync(tmpOutput); } catch {}
        resolve(outBuf);
      } else {
        try { fs.unlinkSync(tmpOutput); } catch {}
        reject(new Error(`FFmpeg brat fallback exited with code ${code}`));
      }
    });
    proc.on('error', (err) => {
      try { fs.unlinkSync(tmpOutput); } catch {}
      reject(err);
    });
  });
}

/**
 * 📌 [generateBratVideo] — Buat stiker video/animasi Brat bertahap kata per kata
 * ----------------------------------------------------------------------------
 * • Kegunaan : Merender frame tiap penambahan kata (maks 15 kata) dan
 *              menggabungkannya menjadi stiker animasi WebP.
 * • Dipakai  : Command WA `/bratvid` (`bot/router.js`)
 * • Input    : text (string)
 * • Output   : Promise<Buffer> stiker animasi WebP
 */
export async function generateBratVideo(text) {
  if (!text || text.trim() === '') {
    throw new Error('Masukkan teks untuk stiker bratvid. Contoh: `/bratvid aku sayang kamu`');
  }
  const words = text.trim().split(/\s+/).slice(0, 15);
  const frames = [];
  let curr = '';
  for (const w of words) {
    curr = curr ? (curr + ' ' + w) : w;
    frames.push(curr);
  }

  // Ambil buffer gambar untuk setiap tahap kata secara paralel
  const bufs = await Promise.all(frames.map(async (frameText) => {
    try {
      const res = await fetch(`https://api.siputzx.my.id/api/m/brat?text=${encodeURIComponent(frameText)}`, {
        signal: AbortSignal.timeout(6000)
      });
      if (res.ok) {
        return Buffer.from(await res.arrayBuffer());
      }
    } catch {}

    // Fallback frame via FFmpeg drawtext
    return new Promise((resolve) => {
      const tmpOut = path.join(os.tmpdir(), `bframe_${Date.now()}_${Math.random().toString(36).substring(7)}.png`);
      const esc = frameText.replace(/\\/g, '\\\\').replace(/'/g, "'\\''").replace(/:/g, '\\:').replace(/%/g, '%%');
      const proc = spawn('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', 'color=c=0x8ACE00:s=512x512:d=1',
        '-vf', `drawtext=text='${esc}':fontcolor=black:fontsize=48:x=(w-text_w)/2:y=(h-text_h)/2`,
        '-vframes', '1', tmpOut
      ]);
      proc.on('close', (code) => {
        if (code === 0 && fs.existsSync(tmpOut)) {
          const b = fs.readFileSync(tmpOut);
          try { fs.unlinkSync(tmpOut); } catch {}
          resolve(b);
        } else {
          resolve(null);
        }
      });
      proc.on('error', () => resolve(null));
    });
  }));

  const validBufs = bufs.filter(Boolean);
  if (validBufs.length === 0) {
    throw new Error('Gagal merender frame bratvid');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bratvid_'));
  try {
    validBufs.forEach((b, i) => {
      fs.writeFileSync(path.join(tmpDir, `frame_${String(i).padStart(3, '0')}.png`), b);
    });
    // Duplikasi frame terakhir 2 kali agar ada jeda baca di akhir
    fs.copyFileSync(
      path.join(tmpDir, `frame_${String(validBufs.length - 1).padStart(3, '0')}.png`),
      path.join(tmpDir, `frame_${String(validBufs.length).padStart(3, '0')}.png`)
    );
    fs.copyFileSync(
      path.join(tmpDir, `frame_${String(validBufs.length - 1).padStart(3, '0')}.png`),
      path.join(tmpDir, `frame_${String(validBufs.length + 1).padStart(3, '0')}.png`)
    );

    const outWebp = path.join(tmpDir, 'output.webp');
    await new Promise((resolve, reject) => {
      const proc = spawn('ffmpeg', [
        '-y',
        '-framerate', '2',
        '-i', path.join(tmpDir, 'frame_%03d.png'),
        '-vf', 'scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos,scale=trunc(iw/2)*2:trunc(ih/2)*2,unsharp=3:3:0.6:3:3:0.0',
        '-vcodec', 'libwebp',
        '-lossless', '0',
        '-compression_level', '4',
        '-q:v', '55',
        '-loop', '0',
        outWebp
      ]);
      proc.on('close', (code) => code === 0 ? resolve() : reject(new Error(`FFmpeg exited with ${code}`)));
      proc.on('error', reject);
    });

    return fs.readFileSync(outWebp);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

/**
 * 📌 [generateStickerMeme] — Buat stiker meme dengan teks atas & bawah
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menambahkan teks putih bergaris tepi hitam (drawtext FFmpeg) di
 *              bagian atas/bawah gambar lalu mengemas ke stiker WebP.
 * • Dipakai  : Command WA `/smeme` (`bot/router.js`)
 * • Input    : imageBuffer (Buffer), topText, bottomText
 * • Output   : Promise<Buffer> stiker WebP meme
 */
export async function generateStickerMeme(imageBuffer, topText = '', bottomText = '') {
  return new Promise((resolve, reject) => {
    const tmpInput = path.join(os.tmpdir(), `smeme_in_${Date.now()}_${Math.random().toString(36).substring(7)}.png`);
    const tmpOutput = path.join(os.tmpdir(), `smeme_out_${Date.now()}_${Math.random().toString(36).substring(7)}.webp`);

    fs.writeFileSync(tmpInput, imageBuffer);

    // Siapkan filter drawtext untuk teks atas dan bawah
    const filters = [
      'scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos',
      'scale=trunc(iw/2)*2:trunc(ih/2)*2',
      'unsharp=3:3:0.6:3:3:0.0'
    ];

    const cleanTop = (topText || '').trim();
    const cleanBottom = (bottomText || '').trim();

    if (cleanTop) {
      const escTop = cleanTop.toUpperCase().replace(/\\/g, '\\\\').replace(/'/g, "'\\''").replace(/:/g, '\\:').replace(/%/g, '%%');
      filters.push(`drawtext=text='${escTop}':fontcolor=white:bordercolor=black:borderw=3:fontsize=36:x=(w-text_w)/2:y=20`);
    }

    if (cleanBottom) {
      const escBottom = cleanBottom.toUpperCase().replace(/\\/g, '\\\\').replace(/'/g, "'\\''").replace(/:/g, '\\:').replace(/%/g, '%%');
      filters.push(`drawtext=text='${escBottom}':fontcolor=white:bordercolor=black:borderw=3:fontsize=36:x=(w-text_w)/2:y=h-text_h-20`);
    }

    const args = [
      '-y',
      '-i', tmpInput,
      '-vf', filters.join(','),
      '-vframes', '1',
      '-vcodec', 'libwebp',
      '-lossless', '0',
      '-compression_level', '4',
      '-q:v', '75',
      '-loop', '0',
      tmpOutput
    ];

    const proc = spawn('ffmpeg', args);
    proc.on('close', (code) => {
      try { fs.unlinkSync(tmpInput); } catch {}
      if (code === 0 && fs.existsSync(tmpOutput)) {
        const out = fs.readFileSync(tmpOutput);
        try { fs.unlinkSync(tmpOutput); } catch {}
        resolve(out);
      } else {
        try { fs.unlinkSync(tmpOutput); } catch {}
        reject(new Error(`FFmpeg smeme exited with code ${code}`));
      }
    });
    proc.on('error', (err) => {
      try { fs.unlinkSync(tmpInput); } catch {}
      try { fs.unlinkSync(tmpOutput); } catch {}
      reject(err);
    });
  });
}

/**
 * 📌 [generateEmojiMix] — Gabungkan dua emoji via Google Emoji Kitchen
 * ----------------------------------------------------------------------------
 * • Kegunaan : Mengambil hasil gabungan dua emoji dari `emojik.vercel.app`
 *              dan mengonversinya menjadi stiker WebP.
 * • Dipakai  : Command WA `/emojimix` (`bot/router.js`)
 * • Input    : emoji1, emoji2
 * • Output   : Promise<Buffer> stiker WebP
 */
const EMOJI_KITCHEN_DATES_WAVE_1 = [
  '20230301', '20201001', '20231113', '20240530',
  '20241009', '20250127', '20250430', '20230803',
  '20221101', '20220815', '20220506', '20210831'
];

const EMOJI_KITCHEN_DATES_WAVE_2 = [
  '20210218', '20210521', '20211115', '20220110',
  '20220203', '20220406', '20220823', '20221107',
  '20230126', '20230127', '20230418', '20240206'
];

function emojiToGstaticCodes(emoji) {
  const cps = Array.from(emoji.trim()).map((ch) => ch.codePointAt(0).toString(16).toLowerCase());
  const full = cps.map((c) => `u${c}`).join('-');
  const noFe0f = cps.filter((c) => c !== 'fe0f').map((c) => `u${c}`).join('-');
  return [...new Set([noFe0f, full].filter(Boolean))];
}

async function findValidGstaticEmojiUrl(codes1, codes2, dates) {
  const urls = [];
  for (const date of dates) {
    for (const c1 of codes1) {
      for (const c2 of codes2) {
        urls.push(`https://www.gstatic.com/android/keyboard/emojikitchen/${date}/${c1}/${c1}_${c2}.png`);
        urls.push(`https://www.gstatic.com/android/keyboard/emojikitchen/${date}/${c2}/${c2}_${c1}.png`);
      }
    }
  }

  try {
    return await Promise.any(urls.map(async (url) => {
      const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return url;
    }));
  } catch {
    return null;
  }
}

export async function generateEmojiMix(emoji1, emoji2) {
  if (!emoji1 || !emoji2) {
    throw new Error('Masukkan dua emoji untuk digabungkan. Contoh: `/emojimix 😂+🥰` atau `/emojimix 😭 💀`');
  }

  const clean1 = emoji1.trim();
  const clean2 = emoji2.trim();
  const codes1 = emojiToGstaticCodes(clean1);
  const codes2 = emojiToGstaticCodes(clean2);

  let validUrl = await findValidGstaticEmojiUrl(codes1, codes2, EMOJI_KITCHEN_DATES_WAVE_1);
  if (!validUrl) {
    validUrl = await findValidGstaticEmojiUrl(codes1, codes2, EMOJI_KITCHEN_DATES_WAVE_2);
  }

  if (validUrl) {
    const res = await fetch(validUrl, { signal: AbortSignal.timeout(10000) });
    if (res.ok) {
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('image')) {
        const imgBuf = Buffer.from(await res.arrayBuffer());
        return await convertToSticker(imgBuf, false);
      }
    }
  }

  throw new Error(`Kombinasi emoji ${clean1} dan ${clean2} tidak didukung atau belum tersedia di Emoji Kitchen.`);
}

/**
 * 📌 [generateQuoteChat] — Buat stiker gelembung kutipan obrolan (Quotly)
 * ----------------------------------------------------------------------------
 * • Kegunaan : Mengirim payload quote ke API Quotly lalu mengonversi gambar
 *              balasan base64 menjadi stiker WebP.
 * • Dipakai  : Command WA `/qc` (`bot/router.js`)
 * • Input    : text, senderName, avatarUrl (opsional)
 * • Output   : Promise<Buffer> stiker WebP
 */
export async function generateQuoteChat(text, senderName = 'Pengguna', avatarUrl = null) {
  if (!text || text.trim() === '') {
    throw new Error('Balas pesan dengan `/qc` atau ketik `/qc [teks]` untuk membuat stiker quote.');
  }

  const cleanText = text.trim();
  const photoUrl = avatarUrl || 'https://telegra.ph/file/24fa902ead26340f3df2c.png';

  const payload = {
    type: 'quote',
    format: 'png',
    backgroundColor: '#1b1429',
    width: 512,
    height: 768,
    scale: 2,
    messages: [
      {
        entities: [],
        avatar: true,
        from: {
          id: 1,
          name: senderName || 'Pengguna',
          photo: { url: photoUrl }
        },
        text: cleanText,
        replyMessage: {}
      }
    ]
  };

  const res = await fetch('https://qc.botcahx.eu.org/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000)
  });

  if (!res.ok) {
    throw new Error(`Layanan QC mengembalikan status ${res.status}`);
  }

  const data = await res.json();
  const base64Img = data?.result?.image;
  if (!base64Img) {
    throw new Error('Gagal mendapatkan gambar dari layanan QC');
  }

  const imgBuf = Buffer.from(base64Img, 'base64');
  return await convertToSticker(imgBuf, false);
}

// #endregion [03]

// #region [04] KONFIGURASI RATE LIMIT STIKER GRUP
// ============================================================================
// [04] KONFIGURASI BATAS KUOTA STIKER GRUP DI TABEL `bot_settings`
// ============================================================================

/**
 * 📌 [getStickerLimitConfig] — Ambil konfigurasi rate limit stiker dari DB
 * ----------------------------------------------------------------------------
 * • Kegunaan : Membaca setelan `sticker_limit_*` dari `bot_settings` dengan nilai
 *              default aman apabila belum disetel.
 * • Dipakai  : `checkStickerRateLimit`, `getStickerUsageSummary`, `/api/system/sticker-limits`
 * • Tabel DB : `bot_settings`
 * • Input    : -
 * • Output   : Object `{ enabled, max_stickers, window_seconds, message }`
 */
export function getStickerLimitConfig() {
  try {
    const rows = db.prepare(`
      SELECT key, value FROM bot_settings
      WHERE key IN ('sticker_limit_enabled', 'sticker_limit_count', 'sticker_limit_window_seconds', 'sticker_limit_message')
    `).all();
    const map = {};
    for (const r of rows) {
      map[r.key] = r.value;
    }

    const enabled = map.sticker_limit_enabled !== undefined ? map.sticker_limit_enabled === '1' : true;
    const maxStickers = Math.max(1, parseInt(map.sticker_limit_count || '1', 10) || 1);
    const windowSeconds = Math.max(1, parseInt(map.sticker_limit_window_seconds || '120', 10) || 120);
    const message =
      (map.sticker_limit_message && map.sticker_limit_message.trim()) ||
      'Pembuatan sticker sedang limit, mohon tunggu sebentar';

    return {
      enabled,
      max_stickers: maxStickers,
      window_seconds: windowSeconds,
      message
    };
  } catch {
    return {
      enabled: true,
      max_stickers: 1,
      window_seconds: 120,
      message: 'Pembuatan sticker sedang limit, mohon tunggu sebentar'
    };
  }
}

/**
 * 📌 [updateStickerLimitConfig] — Simpan pembaruan konfigurasi limit stiker
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menyimpan perubahan `enabled`, `max_stickers`, `window_seconds`,
 *              dan `message` ke tabel `bot_settings` dalam transaksi.
 * • Dipakai  : Endpoint `/api/system/sticker-limits` (`web/src/routes.js`)
 * • Tabel DB : `bot_settings`
 * • Input    : Object `{ enabled, max_stickers, window_seconds, message }`
 * • Output   : Object konfigurasi terbaru (`getStickerLimitConfig()`)
 */
export function updateStickerLimitConfig({ enabled, max_stickers, window_seconds, message }) {
  const current = getStickerLimitConfig();
  const nextEnabled = enabled !== undefined ? Boolean(enabled) : current.enabled;
  const nextMax = max_stickers !== undefined ? Math.max(1, Math.min(100, parseInt(max_stickers, 10) || 1)) : current.max_stickers;
  const nextWindow = window_seconds !== undefined ? Math.max(1, Math.min(86400, parseInt(window_seconds, 10) || 120)) : current.window_seconds;
  const nextMsg =
    message !== undefined && String(message).trim()
      ? String(message).trim().slice(0, 300)
      : current.message;

  const upsert = db.prepare(`
    INSERT INTO bot_settings (key, value, updated_at)
    VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
  `);

  db.exec('BEGIN');
  try {
    upsert.run('sticker_limit_enabled', nextEnabled ? '1' : '0');
    upsert.run('sticker_limit_count', String(nextMax));
    upsert.run('sticker_limit_window_seconds', String(nextWindow));
    upsert.run('sticker_limit_message', nextMsg);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return getStickerLimitConfig();
}

// #endregion [04]

// #region [05] KUOTA & COOLDOWN STIKER PER GRUP
// ============================================================================
// [05] PENGECEKAN, PENCATATAN & RESET KUOTA STIKER PER GRUP
// ============================================================================

/**
 * 📌 [checkStickerRateLimit] — Cek apakah grup masih boleh membuat stiker
 * ----------------------------------------------------------------------------
 * • Kegunaan : Membersihkan log kadaluarsa pada `sticker_rate_limits` lalu
 *              membandingkan pemakaian jendela aktif terhadap `max_stickers`.
 * • Dipakai  : Handler stiker di `bot/router.js`
 * • Tabel DB : `sticker_rate_limits`, `bot_settings`
 * • Input    : groupId
 * • Output   : Object `{ allowed, remaining_seconds?, used_count?, message?, config }`
 */
export function checkStickerRateLimit(groupId) {
  const config = getStickerLimitConfig();
  if (!config.enabled || !groupId) {
    return { allowed: true, config };
  }

  const now = Date.now();
  const cutoff = now - config.window_seconds * 1000;

  // Bersihkan catatan yang sudah di luar jendela waktu
  db.prepare('DELETE FROM sticker_rate_limits WHERE created_at_ms <= ?').run(cutoff);

  const usageRows = db.prepare(`
    SELECT id, created_at_ms FROM sticker_rate_limits
    WHERE group_id = ? AND created_at_ms > ?
    ORDER BY created_at_ms ASC
  `).all(groupId, cutoff);

  if (usageRows.length >= config.max_stickers) {
    const oldestMs = Number(usageRows[0].created_at_ms);
    const remainingSeconds = Math.max(1, Math.ceil((oldestMs + config.window_seconds * 1000 - now) / 1000));
    return {
      allowed: false,
      message: config.message,
      remaining_seconds: remainingSeconds,
      used_count: usageRows.length,
      config
    };
  }

  return {
    allowed: true,
    used_count: usageRows.length,
    config
  };
}

/**
 * 📌 [recordStickerUsage] — Catat penggunaan kuota stiker grup
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menyisipkan baris histori pemakaian stiker ke `sticker_rate_limits`.
 * • Dipakai  : Handler stiker di `bot/router.js`
 * • Tabel DB : `sticker_rate_limits`
 * • Input    : groupId, senderJid (opsional), command (default `'/s'`)
 * • Output   : number | null (`lastInsertRowid` agar bisa di-rollback saat error)
 */
export function recordStickerUsage(groupId, senderJid = null, command = '/s') {
  if (!groupId) return null;
  const res = db.prepare(`
    INSERT INTO sticker_rate_limits (group_id, sender_jid, command, created_at_ms)
    VALUES (?, ?, ?, ?)
  `).run(groupId, senderJid, command, Date.now());
  return Number(res.lastInsertRowid);
}

/**
 * 📌 [removeStickerUsageById] — Batalkan catatan kuota stiker berdasarkan ID
 * ----------------------------------------------------------------------------
 * • Kegunaan : Mengembalikan jatah kuota grup jika konversi/pengiriman stiker
 *              gagal karena error teknis.
 * • Dipakai  : Blok catch handler stiker (`bot/router.js`)
 * • Tabel DB : `sticker_rate_limits`
 * • Input    : recordId
 * • Output   : void
 */
export function removeStickerUsageById(recordId) {
  if (!recordId) return;
  try {
    db.prepare('DELETE FROM sticker_rate_limits WHERE id = ?').run(recordId);
  } catch {}
}

/**
 * 📌 [resetStickerRateLimit] — Reset kuota stiker untuk satu atau semua grup
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menghapus entri `sticker_rate_limits` untuk `groupId` tertentu
 *              atau seluruh tabel jika `groupId` null.
 * • Dipakai  : Endpoint `/api/system/sticker-limits/reset` (`web/src/routes.js`)
 * • Tabel DB : `sticker_rate_limits`
 * • Input    : groupId (opsional)
 * • Output   : number jumlah baris terhapus
 */
export function resetStickerRateLimit(groupId = null) {
  if (groupId && groupId !== 'ALL') {
    const res = db.prepare('DELETE FROM sticker_rate_limits WHERE group_id = ?').run(groupId);
    return Number(res.changes || 0);
  }
  const res = db.prepare('DELETE FROM sticker_rate_limits').run();
  return Number(res.changes || 0);
}

/**
 * 📌 [getStickerUsageSummary] — Ringkasan kuota stiker seluruh grup untuk web
 * ----------------------------------------------------------------------------
 * • Kegunaan : Menggabungkan daftar kelas terdaftar dengan pemakaian stiker
 *              aktif pada jendela waktu berjalan untuk Developer Console.
 * • Dipakai  : Endpoint `/api/system/sticker-limits` (`web/src/routes.js`)
 * • Tabel DB : `sticker_rate_limits`, `classes`, `bot_settings`
 * • Input    : -
 * • Output   : Object `{ config, groups }`
 */
export function getStickerUsageSummary() {
  const config = getStickerLimitConfig();
  const now = Date.now();
  const cutoff = now - config.window_seconds * 1000;

  db.prepare('DELETE FROM sticker_rate_limits WHERE created_at_ms <= ?').run(cutoff);

  const classes = db.prepare('SELECT group_id, class_name FROM classes ORDER BY created_at ASC').all();
  const activeRows = db.prepare(`
    SELECT group_id, COUNT(*) AS used_count, MIN(created_at_ms) AS oldest_ms, MAX(created_at_ms) AS latest_ms
    FROM sticker_rate_limits
    WHERE created_at_ms > ?
    GROUP BY group_id
  `).all(cutoff);

  const activeMap = new Map();
  for (const r of activeRows) {
    activeMap.set(r.group_id, r);
  }

  const classMap = new Map();
  for (const c of classes) {
    classMap.set(c.group_id, c.class_name);
  }

  // Gabungkan seluruh kelas terdaftar dan grup lain yang aktif
  const allGroupIds = new Set([...classes.map(c => c.group_id), ...activeRows.map(r => r.group_id)]);
  const groups = [];

  for (const gid of allGroupIds) {
    const usage = activeMap.get(gid);
    const usedCount = Number(usage?.used_count || 0);
    const isLimited = config.enabled && usedCount >= config.max_stickers;
    const remainingSeconds =
      usage && isLimited
        ? Math.max(0, Math.ceil((Number(usage.oldest_ms) + config.window_seconds * 1000 - now) / 1000))
        : 0;

    groups.push({
      group_id: gid,
      class_name: classMap.get(gid) || gid,
      used_count: usedCount,
      max_stickers: config.max_stickers,
      is_limited: isLimited,
      remaining_seconds: remainingSeconds
    });
  }

  return {
    config,
    groups
  };
}
// #endregion [05]
