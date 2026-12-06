import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import {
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
  handleReadViewOnce
} from '../modules/secret.js';

export async function runRvoTests() {
  console.log('--- TEST RVO: Eager Local 24 Jam, Multi-Layer Recovery, Scope & Reaksi ---');
  const testGroupId = '120363000000000001@g.us';

  try {
    clearViewOnceCache();

    // 1. Verifikasi konfigurasi TTL 24 jam, batas 25 MB, & path .cache/rvo-cache.json + .cache/rvo-media
    assert.strictEqual(VIEW_ONCE_CACHE_TTL_MS, 24 * 60 * 60 * 1000, 'TTL cache RVO harus 24 jam');
    assert.strictEqual(VIEW_ONCE_MAX_EAGER_BYTES, 25 * 1024 * 1024, 'Batas eager download harus 25 MB');
    assert(
      VIEW_ONCE_CACHE_FILE.endsWith(path.join('.cache', 'rvo-cache.json')),
      `Path cache RVO harus berada di .cache/rvo-cache.json, dapat: ${VIEW_ONCE_CACHE_FILE}`
    );
    assert(
      VIEW_ONCE_MEDIA_DIR.endsWith(path.join('.cache', 'rvo-media')),
      `Path media RVO harus berada di .cache/rvo-media, dapat: ${VIEW_ONCE_MEDIA_DIR}`
    );
    console.log('[PASS] Konfigurasi TTL 24 jam, batas 25 MB, dan lokasi .cache/rvo-media valid');

    // 2. Stub View Once tanpa msg.message (key.isViewOnce: true) + persistensi disk + reaksi ⏳ -> ❌
    const stubId1 = 'STUB_VO_1';
    assert.strictEqual(
      cacheViewOnceMessage({
        key: { id: stubId1, remoteJid: testGroupId, fromMe: false, isViewOnce: true },
        message: undefined
      }),
      true,
      'Stub View Once (isViewOnce: true) harus tercatat di cache'
    );
    flushViewOnceCacheToDisk();
    assert(fs.existsSync(VIEW_ONCE_CACHE_FILE), 'File .cache/rvo-cache.json harus terbuat setelah flush');
    reloadViewOnceCacheFromDisk();
    assert.strictEqual(
      getCachedViewOnceMessage(stubId1)?.status,
      'unavailable_view_once',
      'Status stub View Once harus bertahan setelah reload dari disk'
    );

    const stubSent = [];
    const mockSock = {
      updateMediaMessage: async () => {},
      sendMessage: async (jid, payload, opts) => {
        stubSent.push({ jid, payload, opts });
      }
    };
    const stubReplyRes = await handleReadViewOnce(
      mockSock,
      {
        key: { id: 'RVO_STUB_REPLY_1', remoteJid: testGroupId },
        message: {
          extendedTextMessage: {
            text: '/rvo',
            contextInfo: {
              stanzaId: stubId1,
              quotedMessage: { imageMessage: { viewOnce: true } }
            }
          }
        }
      },
      testGroupId
    );
    assert(
      typeof stubReplyRes === 'string' && stubReplyRes.includes('membatasi pengiriman media sekali lihat ke perangkat tertaut'),
      `Pesan error stub harus informatif, dapat: ${stubReplyRes}`
    );
    assert.deepStrictEqual(
      stubSent.filter((s) => s.payload?.react).map((s) => s.payload.react.text),
      ['⏳', '❌'],
      'Reaksi harus ⏳ lalu ❌ saat gagal'
    );
    console.log('[PASS] Stub View Once (isViewOnce: true) terdeteksi, tersimpan ke disk & memberi reaksi ⏳ -> ❌');

    // 3. Stub dengan messageStubParameters "Message absent from node"
    const stubId2 = 'STUB_VO_ABSENT_2';
    assert.strictEqual(
      cacheViewOnceMessage({
        key: { id: stubId2, remoteJid: testGroupId },
        messageStubParameters: ['Message absent from node']
      }),
      true,
      'Stub Message absent from node harus terdeteksi'
    );
    assert.strictEqual(getCachedViewOnceMessage(stubId2)?.status, 'unavailable_view_once');
    console.log('[PASS] Stub "Message absent from node" terdeteksi sebagai unavailable_view_once');

    // 4. Guard mediaKey kosong di quotedMessage & error empty media key saat download
    const emptyKeyRes = await handleReadViewOnce(
      mockSock,
      {
        key: { id: 'RVO_EMPTY_KEY_1', remoteJid: testGroupId },
        message: {
          extendedTextMessage: {
            text: '/rvo',
            contextInfo: {
              stanzaId: 'UNKNOWN_EMPTY_KEY',
              quotedMessage: {
                imageMessage: {
                  url: 'https://mmg.whatsapp.net/v/t62.7118-24/fake',
                  directPath: '/v/t62.7118-24/fake',
                  mediaKey: Buffer.alloc(0),
                  viewOnce: true
                }
              }
            }
          }
        }
      },
      testGroupId
    );
    assert(typeof emptyKeyRes === 'string' && emptyKeyRes.includes('membatasi/menghapus tautan'), 'MediaKey kosong harus ditolak sebelum download');

    const deriveErrRes = await handleReadViewOnce(
      mockSock,
      {
        key: { id: 'RVO_EMPTY_KEY_2', remoteJid: testGroupId },
        message: {
          extendedTextMessage: {
            text: '/rvo',
            contextInfo: {
              stanzaId: 'UNKNOWN_DERIVE_ERR',
              quotedMessage: {
                imageMessage: {
                  url: 'https://mmg.whatsapp.net/v/t62.7118-24/fake',
                  directPath: '/v/t62.7118-24/fake',
                  mediaKey: Buffer.from('12345678901234567890123456789012'),
                  viewOnce: true
                }
              }
            }
          }
        }
      },
      testGroupId,
      async () => {
        throw new Error('cannot derive from empty media key');
      }
    );
    assert(typeof deriveErrRes === 'string' && deriveErrRes.includes('mengosongkan kunci media (mediaKey)'), 'Error empty media key harus diterjemahkan dengan jelas');
    console.log('[PASS] Guard mediaKey kosong dan error "empty media key" bekerja akurat');

    // 5. Eager Local Storage & Repeat Access (simpan ke .cache/rvo-media, tahan restart, buka 2x tanpa download ulang)
    const eagerId = 'VO_EAGER_LOCAL_1';
    let eagerDlCount = 0;
    const eagerBytes = Buffer.from('EAGER_LOCAL_IMAGE_BYTES');
    assert.strictEqual(
      cacheViewOnceMessage(
        {
          key: { id: eagerId, remoteJid: testGroupId, participant: '628111111111@s.whatsapp.net' },
          message: {
            deviceSentMessage: {
              destinationJid: testGroupId,
              message: {
                viewOnceMessageV2: {
                  message: {
                    imageMessage: {
                      url: 'https://mmg.whatsapp.net/v/t62.7118-24/eager-local',
                      directPath: '/v/t62.7118-24/eager-local',
                      mediaKey: Buffer.from('abcdef1234567890abcdef1234567890'),
                      caption: 'Persist 24 jam',
                      viewOnce: true
                    }
                  }
                }
              }
            }
          }
        },
        {
          downloadFn: async () => {
            eagerDlCount += 1;
            return eagerBytes;
          }
        }
      ),
      true
    );

    // Tunggu eager task selesai menulis ke disk
    await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(eagerDlCount, 1, 'Eager download harus berjalan 1x saat pesan masuk');
    assert.deepStrictEqual(loadDecryptedMediaFromDisk(eagerId), eagerBytes, 'File lokal harus tersimpan di .cache/rvo-media');

    flushViewOnceCacheToDisk();
    reloadViewOnceCacheFromDisk();

    const eagerSent = [];
    const eagerSock = {
      updateMediaMessage: async () => {},
      sendMessage: async (jid, payload) => eagerSent.push({ jid, payload })
    };
    let onDemandCalls = 0;
    const replyEagerMsg = {
      key: { id: 'RVO_EAGER_REPLY', remoteJid: testGroupId },
      message: {
        ephemeralMessage: {
          message: {
            extendedTextMessage: {
              text: '/rvo',
              contextInfo: {
                stanzaId: eagerId,
                quotedMessage: { imageMessage: { viewOnce: true } }
              }
            }
          }
        }
      }
    };

    const resEager1 = await handleReadViewOnce(eagerSock, replyEagerMsg, testGroupId, async () => {
      onDemandCalls += 1;
      return Buffer.from('SHOULD_NOT_CALL');
    });
    const resEager2 = await handleReadViewOnce(eagerSock, replyEagerMsg, testGroupId, async () => {
      onDemandCalls += 1;
      return Buffer.from('SHOULD_NOT_CALL');
    });
    assert.strictEqual(resEager1, null);
    assert.strictEqual(resEager2, null);
    assert.strictEqual(onDemandCalls, 0, 'Membuka /rvo berkali-kali dalam 24 jam harus membaca dari disk lokal tanpa download ulang');

    const eagerMedia = eagerSent.filter((s) => !s.payload?.react);
    const eagerReacts = eagerSent.filter((s) => s.payload?.react).map((s) => s.payload.react.text);
    assert.strictEqual(eagerMedia.length, 2);
    assert.strictEqual(eagerMedia[0].payload.caption, 'Persist 24 jam');
    assert(!eagerMedia[0].payload.caption.includes('Read View Once'), 'Caption harus bersih tanpa header tambahan');
    assert.deepStrictEqual(eagerReacts, ['⏳', '✅', '⏳', '✅']);
    console.log('[PASS] Eager local storage bertahan restart, bisa dibuka 2x dari disk & reaksi ⏳ -> ✅ bersih');

    // 6. Auto-Delete > 24 Jam (pruneExpiredViewOnceCache menghapus metadata & file .bin di disk)
    const entryToExpire = getCachedViewOnceMessage(eagerId);
    const localBinPath = entryToExpire.localFile;
    assert(fs.existsSync(localBinPath), 'File .bin lokal harus ada sebelum expired');
    entryToExpire.cachedAt = Date.now() - VIEW_ONCE_CACHE_TTL_MS - 10_000;
    const oldDate = new Date(Date.now() - VIEW_ONCE_CACHE_TTL_MS - 10_000);
    fs.utimesSync(localBinPath, oldDate, oldDate);

    const prunedCount = pruneExpiredViewOnceCache();
    assert(prunedCount >= 1, 'pruneExpiredViewOnceCache harus menghapus entri lewat 24 jam');
    assert.strictEqual(fs.existsSync(localBinPath), false, 'File .bin lokal harus benar-benar terhapus setelah 24 jam');
    assert.strictEqual(getCachedViewOnceMessage(eagerId), null, 'Metadata harus terhapus dari cache setelah 24 jam');

    const afterExpireRes = await handleReadViewOnce(eagerSock, replyEagerMsg, testGroupId);
    assert(typeof afterExpireRes === 'string' && afterExpireRes.includes('batas cache 24 jam'), 'Setelah 24 jam /rvo harus gagal karena sudah dihapus');
    console.log('[PASS] Auto-delete 24 jam menghapus file .bin lokal dan metadata cache');

    // 7. Batas ukuran 25 MB: media > 25 MB tidak di-eager-download ke disk
    const bigId = 'VO_TOO_BIG_26MB';
    let bigDlCount = 0;
    assert.strictEqual(
      cacheViewOnceMessage(
        {
          key: { id: bigId, remoteJid: testGroupId },
          message: {
            viewOnceMessageV2: {
              message: {
                videoMessage: {
                  url: 'https://mmg.whatsapp.net/v/t62.7118-24/big-video',
                  directPath: '/v/t62.7118-24/big-video',
                  mediaKey: Buffer.from('12345678901234567890123456789012'),
                  fileLength: VIEW_ONCE_MAX_EAGER_BYTES + 1024,
                  viewOnce: true
                }
              }
            }
          }
        },
        {
          downloadFn: async () => {
            bigDlCount += 1;
            return Buffer.from('BIG');
          }
        }
      ),
      true
    );
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(bigDlCount, 0, 'Media > 25 MB tidak boleh di-eager-download otomatis');
    assert.strictEqual(loadDecryptedMediaFromDisk(bigId), null);
    console.log('[PASS] Batas ukuran 25 MB menahan eager download file besar');

    // 8. Filter Scope View Once: foto/video biasa tidak boleh di-cache
    assert.strictEqual(
      cacheViewOnceMessage(
        {
          key: { id: 'NORMAL_IMAGE_1', remoteJid: testGroupId },
          message: {
            imageMessage: {
              url: 'https://mmg.whatsapp.net/v/t62.7118-24/normal',
              directPath: '/v/t62.7118-24/normal',
              mediaKey: Buffer.from('12345678901234567890123456789012'),
              caption: 'Foto biasa'
            }
          }
        },
        {
          downloadFn: async () => {
            throw new Error('Tidak boleh download foto biasa');
          }
        }
      ),
      false,
      'Foto biasa tanpa viewOnce harus diabaikan'
    );
    assert.strictEqual(getCachedViewOnceMessage('NORMAL_IMAGE_1'), null);
    console.log('[PASS] Filter scope mengabaikan media biasa (non-View Once)');

    // 9. Semua jenis View Once: PTV, Sticker, Document, dan View Once Text
    const multiSent = [];
    const multiSock = {
      updateMediaMessage: async () => {},
      sendMessage: async (jid, payload) => multiSent.push({ jid, payload })
    };

    const multiCases = [
      {
        id: 'VO_PTV_1',
        msg: { viewOnceMessageV2: { message: { ptvMessage: { directPath: '/v/ptv', mediaKey: Buffer.from('12345678901234567890123456789012'), mimetype: 'video/mp4', viewOnce: true } } } },
        quoted: { ptvMessage: { viewOnce: true } },
        assertPayload: (p) => assert(Buffer.isBuffer(p.video))
      },
      {
        id: 'VO_STICKER_1',
        msg: { viewOnceMessageV2: { message: { stickerMessage: { directPath: '/v/stk', mediaKey: Buffer.from('12345678901234567890123456789012'), mimetype: 'image/webp', viewOnce: true } } } },
        quoted: { stickerMessage: { viewOnce: true } },
        assertPayload: (p) => assert(Buffer.isBuffer(p.sticker))
      },
      {
        id: 'VO_DOC_1',
        msg: { viewOnceMessageV2: { message: { documentMessage: { directPath: '/v/doc', mediaKey: Buffer.from('12345678901234567890123456789012'), mimetype: 'application/pdf', fileName: 'rahasia.pdf', caption: 'Dokumen rahasia', viewOnce: true } } } },
        quoted: { documentMessage: { viewOnce: true } },
        assertPayload: (p) => {
          assert(Buffer.isBuffer(p.document));
          assert.strictEqual(p.fileName, 'rahasia.pdf');
          assert.strictEqual(p.caption, 'Dokumen rahasia');
        }
      }
    ];

    for (const tc of multiCases) {
      cacheViewOnceMessage({ key: { id: tc.id, remoteJid: testGroupId }, message: tc.msg }, { downloadFn: async () => Buffer.from(`BYTES_${tc.id}`) });
      await new Promise((r) => setTimeout(r, 30));
      const beforeCount = multiSent.filter((s) => !s.payload?.react).length;
      const r = await handleReadViewOnce(
        multiSock,
        {
          key: { id: `CMD_${tc.id}`, remoteJid: testGroupId },
          message: { extendedTextMessage: { text: '/rvo', contextInfo: { stanzaId: tc.id, quotedMessage: tc.quoted } } }
        },
        testGroupId
      );
      assert.strictEqual(r, null);
      const mediaOut = multiSent.filter((s) => !s.payload?.react);
      assert.strictEqual(mediaOut.length, beforeCount + 1);
      tc.assertPayload(mediaOut[mediaOut.length - 1].payload);
    }

    // View Once Text
    const voTextId = 'VO_TEXT_1';
    cacheViewOnceMessage({
      key: { id: voTextId, remoteJid: testGroupId },
      message: { spoilerMessage: { message: { extendedTextMessage: { text: 'Pesan rahasia teks' } } } }
    });
    const textRes = await handleReadViewOnce(
      multiSock,
      {
        key: { id: 'CMD_VO_TEXT_1', remoteJid: testGroupId },
        message: { extendedTextMessage: { text: '/rvo', contextInfo: { stanzaId: voTextId, quotedMessage: { extendedTextMessage: { viewOnce: true } } } } }
      },
      testGroupId
    );
    assert.strictEqual(textRes, null);
    const textOut = multiSent.filter((s) => !s.payload?.react).pop();
    assert.strictEqual(textOut.payload.text, 'Pesan rahasia teks');
    console.log('[PASS] Semua jenis View Once (PTV, Sticker, Document, Text/Spoiler) didukung');

    // 10. PDO Resend Recovery untuk stub WhatsApp
    const pdoId = 'VO_PDO_STUB_1';
    cacheViewOnceMessage({
      key: { id: pdoId, remoteJid: testGroupId, isViewOnce: true },
      message: undefined
    });
    let pdoRequestedType = null;
    const pdoSent = [];
    const pdoSock = {
      updateMediaMessage: async () => {},
      sendMessage: async (jid, payload) => pdoSent.push({ jid, payload }),
      sendPeerDataOperationMessage: async (req) => {
        pdoRequestedType = req.peerDataOperationRequestType;
        setTimeout(() => {
          handleMessagesUpdateForViewOnce([
            {
              key: { id: pdoId, remoteJid: testGroupId },
              update: {
                message: {
                  viewOnceMessageV2: {
                    message: {
                      imageMessage: {
                        url: 'https://mmg.whatsapp.net/v/t62.7118-24/pdo-recovered',
                        directPath: '/v/t62.7118-24/pdo-recovered',
                        mediaKey: Buffer.from('12345678901234567890123456789012'),
                        caption: 'Recovered via PDO',
                        viewOnce: true
                      }
                    }
                  }
                }
              }
            }
          ]);
        }, 60);
        return 'pdo-ok';
      }
    };
    const pdoRes = await handleReadViewOnce(
      pdoSock,
      {
        key: { id: 'CMD_PDO_1', remoteJid: testGroupId },
        message: { extendedTextMessage: { text: '/rvo', contextInfo: { stanzaId: pdoId, quotedMessage: { imageMessage: { viewOnce: true } } } } }
      },
      testGroupId,
      async (targetMsg) => {
        assert.strictEqual(targetMsg.message.imageMessage.directPath, '/v/t62.7118-24/pdo-recovered');
        return Buffer.from('PDO_RECOVERED_IMAGE');
      }
    );
    assert.strictEqual(pdoRes, null);
    assert.strictEqual(pdoRequestedType, 4, 'PDO resend harus memakai peerDataOperationRequestType = 4');
    const pdoMedia = pdoSent.filter((s) => !s.payload?.react);
    assert.strictEqual(pdoMedia.length, 1);
    assert.strictEqual(pdoMedia[0].payload.caption, 'Recovered via PDO');
    console.log('[PASS] PDO Resend Recovery memulihkan stub View Once via messages.update');

    // 11. SHA256 Lookup & Strict Recent-Chat Fallback (aman dari salah pengirim)
    const shaVal = Buffer.from('unique_sha_256_bytes_for_test_1234');
    const senderA = '6281234567890@s.whatsapp.net';
    const senderB = '6289876543210@s.whatsapp.net';
    const shaOrigId = 'VO_SHA_ORIG_1';
    cacheViewOnceMessage(
      {
        key: { id: shaOrigId, remoteJid: testGroupId, participant: senderA },
        message: {
          viewOnceMessageV2: {
            message: {
              imageMessage: {
                url: 'https://mmg.whatsapp.net/v/t62.7118-24/sha-match',
                directPath: '/v/t62.7118-24/sha-match',
                mediaKey: Buffer.from('12345678901234567890123456789012'),
                fileSha256: shaVal,
                caption: 'Matched via SHA256',
                viewOnce: true
              }
            }
          }
        }
      },
      { downloadFn: async () => Buffer.from('SHA_DISK_BYTES') }
    );
    await new Promise((r) => setTimeout(r, 40));

    const shaSent = [];
    const shaSock = {
      updateMediaMessage: async () => {},
      sendMessage: async (jid, payload) => shaSent.push({ jid, payload })
    };
    const shaRes = await handleReadViewOnce(
      shaSock,
      {
        key: { id: 'CMD_SHA_1', remoteJid: testGroupId },
        message: {
          extendedTextMessage: {
            text: '/rvo',
            contextInfo: {
              stanzaId: 'MISMATCHED_STANZA_ID',
              participant: senderA,
              quotedMessage: { imageMessage: { fileSha256: shaVal, viewOnce: true } }
            }
          }
        }
      },
      testGroupId
    );
    assert.strictEqual(shaRes, null);
    assert.strictEqual(shaSent.filter((s) => !s.payload?.react)[0].payload.caption, 'Matched via SHA256');

    // Strict Recent-Chat Fallback: jika participant salah (senderB), TIDAK boleh mengambil media milik senderA!
    const wrongSenderRes = await handleReadViewOnce(
      shaSock,
      {
        key: { id: 'CMD_WRONG_SENDER', remoteJid: testGroupId },
        message: {
          extendedTextMessage: {
            text: '/rvo',
            contextInfo: {
              stanzaId: 'OTHER_UNKNOWN_ID',
              participant: senderB,
              quotedMessage: { imageMessage: { viewOnce: true } }
            }
          }
        }
      },
      testGroupId
    );
    assert(typeof wrongSenderRes === 'string' && wrongSenderRes.includes('tidak dapat diunduh'), 'Fallback tidak boleh salah kirim media milik pengirim lain');

    // Jika participant cocok (senderA), recent-chat fallback boleh memulihkan media
    const rightSenderRes = await handleReadViewOnce(
      shaSock,
      {
        key: { id: 'CMD_RIGHT_SENDER', remoteJid: testGroupId },
        message: {
          extendedTextMessage: {
            text: '/rvo',
            contextInfo: {
              stanzaId: 'ANOTHER_MISMATCH_ID',
              participant: senderA,
              quotedMessage: { imageMessage: { viewOnce: true } }
            }
          }
        }
      },
      testGroupId
    );
    assert.strictEqual(rightSenderRes, null);
    console.log('[PASS] SHA256 lookup & strict recent-chat fallback aman dari salah kirim pengirim\n');
  } finally {
    clearViewOnceCache();
  }
}
