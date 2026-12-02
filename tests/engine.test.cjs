const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const { execFileSync } = require('node:child_process');
const ffmpegStaticPath = require('ffmpeg-static');
const {
  DownloadEngine,
  DEFAULT_CATEGORY_SUBFOLDERS,
  VALID_THEME_IDS,
  normalizeThemeId,
  HTML_NOT_MEDIA_ERROR_MESSAGE,
  detectCategory,
  clampMaxConcurrentDownloads,
  getSystemShutdownCommand,
  isTransientNetworkError,
  isHtmlContentType,
  shouldInterceptHtmlResponse,
  computePlaylistPadDigits,
  formatPlaylistEntryFileName,
  formatDownloadDuration,
  extractYoutubePlaylistId,
  buildPlaylistContextualUrl,
  extractBatchUrlsFromText,
  expandWildcardUrlPattern,
} = require('../electron/engine/downloadEngine.cjs');
const { DownloadStore } = require('../electron/engine/store.cjs');
const { BrowserBridgeServer, DEFAULT_BRIDGE_TOKEN } = require('../electron/engine/browserBridge.cjs');
const {
  DEFAULT_ICO_SIZES,
  buildTrayPngBuffer,
  buildMultiLayerIcoBuffer,
  buildIcnsBuffer,
  createTrayNativeImage,
} = require('../electron/trayIcon.cjs');
const {
  StreamEngine,
  BROWSER_COOKIE_CANDIDATES,
  MIN_VALID_STREAM_BYTES,
  MAX_STREAM_CONNECTIONS,
  MISSING_AUDIO_WARNING,
  sanitizePlaylistFolderName,
  formatPlaylistDuration,
  parseFlatPlaylistJson,
  extractHtmlPageTitle,
  extractMediaCandidatesFromHtml,
  clampStreamConnections,
  isStreamRateLimitError,
  isAuthOrPrivateVideoError,
  isBrowserCookieAccessError,
  getYtDlpReleaseAssetName,
  formatYtDlpRateLimit,
  getQualityPreset,
  resolveStreamCategory,
  buildHeightFormatSelector,
  identifyStreamKind,
  parseYtDlpProgressLine,
  isStreamOrYoutubeUrl,
  isMaskedNonM3u8HlsUrl,
  isKnownVideoEmbedHost,
  isRecoverableStreamError,
  normalizeEmbedFrameUrl,
  parseImpersonateTargetsOutput,
  extractYtDlpErrorMessage,
  buildNetscapeCookiesContent,
  validateStreamOutputFile,
  rewriteM3u8ToAbsoluteUrls,
  parseFfmpegMediaStreams,
  probeMediaTracksWithFfmpeg,
  isCloudflareOrBotBlockTitle,
  sanitizeResolvedEpisodeTitle,
  isCapturedMediaStreamUrl,
} = require('../electron/engine/streamEngine.cjs');

function sha256(bufferOrFilePath) {
  const buf = Buffer.isBuffer(bufferOrFilePath)
    ? bufferOrFilePath
    : fs.readFileSync(bufferOrFilePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function waitForStatus(engine, id, targetStatus, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const existing = engine.getDownload(id);
    if (existing && existing.status === targetStatus) {
      return resolve(existing);
    }

    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Zaman aşımı: '${targetStatus}' durumuna ulaşılamadı (Mevcut: ${engine.getDownload(id)?.status})`));
    }, timeoutMs);

    const onUpdate = (item) => {
      if (item.id !== id) return;
      if (item.status === targetStatus) {
        cleanup();
        resolve(item);
      } else if (item.status === 'error' && targetStatus !== 'error') {
        cleanup();
        reject(new Error(`İndirme hatası: ${item.error}`));
      }
    };

    const cleanup = () => {
      clearTimeout(timer);
      engine.off('updated', onUpdate);
    };

    engine.on('updated', onUpdate);
  });
}

test('DownloadEngine Çok Parçalı, Tek Kanallı, Pause/Resume ve Cancel Testleri', async (t) => {
  // Deterministik test verileri (512 KB ve 180 KB)
  const rangePayload = crypto.randomBytes(512 * 1024);
  const rangeExpectedHash = sha256(rangePayload);

  const singlePayload = crypto.randomBytes(180 * 1024);
  const singleExpectedHash = sha256(singlePayload);

  const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'idm-engine-test-'));
  const storageDir = path.join(testRoot, 'storage');
  const downloadDir = path.join(testRoot, 'downloads');
  const hlsFixtureDir = path.join(testRoot, 'hls-fixture');
  fs.mkdirSync(hlsFixtureDir, { recursive: true });

  // Gerçek 4 saniyelik (> 50 KB) çok çözünürlüklü (720p ve 480p) HLS akışı üret (ffmpeg-static ile)
  execFileSync(
    ffmpegStaticPath,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=duration=4:size=1280x720:rate=20',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=4',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-b:v',
      '450k',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-f',
      'hls',
      '-hls_time',
      '1',
      '-hls_playlist_type',
      'vod',
      path.join(hlsFixtureDir, '720p.m3u8'),
    ],
    { windowsHide: true }
  );

  execFileSync(
    ffmpegStaticPath,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=duration=4:size=854x480:rate=20',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=4',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-b:v',
      '400k',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-f',
      'hls',
      '-hls_time',
      '1',
      '-hls_playlist_type',
      'vod',
      path.join(hlsFixtureDir, '480p.m3u8'),
    ],
    { windowsHide: true }
  );

  fs.writeFileSync(
    path.join(hlsFixtureDir, 'master.m3u8'),
    [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720',
      '720p.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=854x480',
      '480p.m3u8',
      '',
    ].join('\n'),
    'utf-8'
  );

  // Ayrık (demuxed) Ses (index-a1) + Görüntü (index-v1) HLS akışı üret (#EXT-X-MEDIA:TYPE=AUDIO testi için)
  const hlsSplitDir = path.join(testRoot, 'hls-split');
  fs.mkdirSync(hlsSplitDir, { recursive: true });

  // Sadece görüntü (-an) içeren index-v1.m3u8 (> 50 KB)
  execFileSync(
    ffmpegStaticPath,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=duration=4:size=854x480:rate=20',
      '-an',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-b:v',
      '420k',
      '-pix_fmt',
      'yuv420p',
      '-f',
      'hls',
      '-hls_time',
      '1',
      '-hls_playlist_type',
      'vod',
      path.join(hlsSplitDir, 'index-v1.m3u8'),
    ],
    { windowsHide: true }
  );

  // Sadece ses (-vn) içeren index-a1.m3u8
  execFileSync(
    ffmpegStaticPath,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=520:duration=4',
      '-vn',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-f',
      'hls',
      '-hls_time',
      '1',
      '-hls_playlist_type',
      'vod',
      path.join(hlsSplitDir, 'index-a1.m3u8'),
    ],
    { windowsHide: true }
  );

  fs.writeFileSync(
    path.join(hlsSplitDir, 'master.m3u8'),
    [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac-audio",NAME="Turkish",DEFAULT=YES,AUTOSELECT=YES,URI="index-a1.txt"',
      '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=854x480,AUDIO="aac-audio"',
      'index-v1.txt',
      '',
    ].join('\n'),
    'utf-8'
  );

  let rangeGetCount = 0;
  let flakyTransientAttempts = 0;
  let always503Attempts = 0;

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');

    if (reqUrl.pathname.startsWith('/range-video')) {
      const isThrottled = reqUrl.searchParams.get('throttle') === '1';

      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'Accept-Ranges': 'bytes',
          'Content-Length': rangePayload.length,
          'Content-Type': 'video/mp4',
        });
        return res.end();
      }

      const rangeHeader = req.headers.range;
      if (rangeHeader) {
        rangeGetCount += 1;
        const match = rangeHeader.match(/bytes=(\d+)-(\d+)?/);
        const start = parseInt(match[1], 10);
        const end = match[2] ? Math.min(parseInt(match[2], 10), rangePayload.length - 1) : rangePayload.length - 1;
        const chunk = rangePayload.subarray(start, end + 1);

        res.writeHead(206, {
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${rangePayload.length}`,
          'Content-Length': chunk.length,
          'Content-Type': 'video/mp4',
        });

        if (!isThrottled) {
          return res.end(chunk);
        }

        // Pause/Resume testi için kontrollü yavaş akış
        let offset = 0;
        const step = 4096;
        const interval = setInterval(() => {
          if (res.destroyed || offset >= chunk.length) {
            clearInterval(interval);
            if (!res.destroyed) res.end();
            return;
          }
          const slice = chunk.subarray(offset, Math.min(offset + step, chunk.length));
          offset += slice.length;
          res.write(slice);
        }, 35);

        req.on('close', () => clearInterval(interval));
        return;
      }

      res.writeHead(200, {
        'Accept-Ranges': 'bytes',
        'Content-Length': rangePayload.length,
        'Content-Type': 'video/mp4',
      });
      return res.end(rangePayload);
    }

    if (reqUrl.pathname === '/single-doc.pdf') {
      // Accept-Ranges desteklemeyen sunucu
      res.writeHead(200, {
        'Content-Length': singlePayload.length,
        'Content-Type': 'application/pdf',
      });
      return res.end(singlePayload);
    }

    if (reqUrl.pathname === '/protected-archive.zip') {
      // Cookie, Referer ve User-Agent doğrulayan oturum korumalı uç nokta
      const cookie = req.headers.cookie || '';
      const referer = req.headers.referer || '';
      const ua = req.headers['user-agent'] || '';

      if (
        !cookie.includes('session_id=turbotoken99') ||
        referer !== 'https://uyelik.ornek.com/panel' ||
        !ua.includes('ChromeTestAgent/130.0')
      ) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        return res.end('403 Forbidden - Missing Session Headers');
      }

      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'Accept-Ranges': 'bytes',
          'Content-Length': rangePayload.length,
          'Content-Type': 'application/zip',
        });
        return res.end();
      }

      const rangeHeader = req.headers.range;
      if (rangeHeader) {
        const match = rangeHeader.match(/bytes=(\d+)-(\d+)?/);
        const start = parseInt(match[1], 10);
        const end = match[2] ? Math.min(parseInt(match[2], 10), rangePayload.length - 1) : rangePayload.length - 1;
        const slice = rangePayload.subarray(start, end + 1);
        res.writeHead(206, {
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${rangePayload.length}`,
          'Content-Length': slice.length,
          'Content-Type': 'application/zip',
        });
        return res.end(slice);
      }

      res.writeHead(200, {
        'Accept-Ranges': 'bytes',
        'Content-Length': rangePayload.length,
        'Content-Type': 'application/zip',
      });
      return res.end(rangePayload);
    }

    if (reqUrl.pathname.startsWith('/hls-auth/')) {
      const isSlow = reqUrl.searchParams.get('slow') === '1';
      const cookie = req.headers.cookie || '';
      const referer = req.headers.referer || '';
      const validReferer =
        referer === 'https://canli.ornek.com/izle' || referer.endsWith('/video/kaynak-sayfa');
      if (!cookie.includes('hls_session=aktif42') || !validReferer) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        return res.end('403 Forbidden - Missing HLS Auth Headers');
      }

      const relName = path.basename(reqUrl.pathname);
      const diskFile = path.join(hlsFixtureDir, relName);
      if (!fs.existsSync(diskFile)) {
        res.writeHead(404);
        return res.end('Segment Not Found');
      }
      const data = fs.readFileSync(diskFile);
      const isM3u8 = relName.endsWith('.m3u8');
      res.writeHead(200, {
        'Content-Type': isM3u8 ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
        'Content-Length': data.length,
      });

      if (isSlow && !isM3u8) {
        // Pause / Cancel testi için TS segmentini yavaş gönder
        let offset = 0;
        const step = 1024;
        const timer = setInterval(() => {
          if (res.destroyed || offset >= data.length) {
            clearInterval(timer);
            if (!res.destroyed) res.end();
            return;
          }
          const slice = data.subarray(offset, Math.min(offset + step, data.length));
          offset += slice.length;
          res.write(slice);
        }, 120);
        req.on('close', () => clearInterval(timer));
        return;
      }

      return res.end(data);
    }

    // Ham CDN manifestosu doğrudan çağrıldığında 403 veya Unsupported URL hatası simülasyonu
    if (reqUrl.pathname === '/cdn/manifest/expired.m3u8') {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      return res.end('403 Forbidden - Expired CDN Token');
    }

    if (reqUrl.pathname === '/cdn/manifest/unsupported-manifest') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<html><body>No media manifest here</body></html>');
    }

    // pageUrl geri dönüşü: yt-dlp'nin yerleşik HTML5 extractor'ının videoyu bulacağı kaynak sayfa
    if (reqUrl.pathname === '/video/kaynak-sayfa') {
      const originHdr = req.headers.origin || '';
      const refHdr = req.headers.referer || '';
      if (originHdr !== 'https://canli.ornek.com' || refHdr !== 'https://canli.ornek.com/izle') {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        return res.end('403 Forbidden - Missing Origin or Referer');
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(
        `<!doctype html><html><head><title>Kurtarilan Video</title></head><body><video src="/hls-auth/480p.m3u8"></video></body></html>`
      );
    }

    // Bozuk/süresi dolmuş çerez gönderildiğinde 403 veren, çerezsiz istekte başarılı olan genel akış (YouTube simülasyonu)
    if (reqUrl.pathname.startsWith('/hls-cookieless/')) {
      const cookie = req.headers.cookie || '';
      if (cookie.includes('bad_cookie=1')) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        return res.end('403 Forbidden - Rejected Bad Session Cookie');
      }
      const relName = path.basename(reqUrl.pathname);
      const diskFile = path.join(hlsFixtureDir, relName);
      if (!fs.existsSync(diskFile)) {
        res.writeHead(404);
        return res.end('Not Found');
      }
      const data = fs.readFileSync(diskFile);
      res.writeHead(200, {
        'Content-Type': relName.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
        'Content-Length': data.length,
      });
      return res.end(data);
    }

    // Gömülü iframe oynatıcı sayfası (ana blog sayfasından farklı olarak gerçek videoyu barındırır)
    if (reqUrl.pathname === '/embed/oynatici-iframe') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(
        `<!doctype html><html><head><title>Iframe Gomulu Video</title></head><body><video src="/hls-iframe-only/480p.m3u8"></video></body></html>`
      );
    }

    // Yalnızca iframe Referer başlığını kabul eden (ana blog sayfası Referer'ını 403 ile reddeden) HLS akışı
    if (reqUrl.pathname.startsWith('/hls-iframe-only/')) {
      const ref = req.headers.referer || '';
      if (!ref.endsWith('/embed/oynatici-iframe')) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        return res.end('403 Forbidden - Expected Iframe Referer');
      }
      const relName = path.basename(reqUrl.pathname);
      const diskFile = path.join(hlsFixtureDir, relName);
      if (!fs.existsSync(diskFile)) {
        res.writeHead(404);
        return res.end('Not Found');
      }
      const data = fs.readFileSync(diskFile);
      res.writeHead(200, {
        'Content-Type': relName.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
        'Content-Length': data.length,
      });
      return res.end(data);
    }

    // Maskelenmiş / uzantısız VIP oynatıcı akışı (text/plain başlığıyla master.txt sunan HLS akışı)
    if (reqUrl.pathname.startsWith('/vip/hls/')) {
      const relName = path.basename(reqUrl.pathname);
      const mappedName = relName === 'master.txt' ? '480p.m3u8' : relName;
      const diskFile = path.join(hlsFixtureDir, mappedName);
      if (!fs.existsSync(diskFile)) {
        res.writeHead(404);
        return res.end('Not Found');
      }
      const data = fs.readFileSync(diskFile);
      res.writeHead(200, {
        'Content-Type': relName === 'master.txt' ? 'text/plain; charset=utf-8' : 'application/octet-stream',
        'Content-Length': data.length,
      });
      return res.end(data);
    }

    // Başlık korumalı (Referer + Origin + User-Agent) ve application/octet-stream maskeli master.txt VIP akışı:
    // Başlıklar eksikse HTTP 200 OK ile 14 baytlık "Access Denied\n" döner (gerçek VIP CDN davranışı)
    if (reqUrl.pathname.startsWith('/vip-strict/hls/')) {
      const ref = req.headers.referer || '';
      const orig = req.headers.origin || '';
      const ua = req.headers['user-agent'] || '';

      if (
        ref !== 'https://vip-iframe.ornek.com/player/99' ||
        orig !== 'https://vip-iframe.ornek.com' ||
        ua !== 'ChromeVIPSniffer/131.0'
      ) {
        const deniedBody = Buffer.from('Access Denied\n', 'utf-8'); // 14 bayt!
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Length': deniedBody.length,
        });
        return res.end(deniedBody);
      }

      const relName = path.basename(reqUrl.pathname);
      if (relName === 'master.txt') {
        const maskedMaster = Buffer.from(
          [
            '#EXTM3U',
            '#EXT-X-VERSION:3',
            '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720',
            '720p-variant.txt',
            '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=854x480',
            '480p-variant.txt',
            '',
          ].join('\n'),
          'utf-8'
        );
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': maskedMaster.length,
        });
        return res.end(maskedMaster);
      }

      const mappedName =
        relName === '720p-variant.txt'
          ? '720p.m3u8'
          : relName === '480p-variant.txt'
          ? '480p.m3u8'
          : relName;
      const diskFile = path.join(hlsFixtureDir, mappedName);
      if (!fs.existsSync(diskFile)) {
        res.writeHead(404);
        return res.end('Not Found');
      }
      const data = fs.readFileSync(diskFile);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': data.length,
      });
      return res.end(data);
    }

    // Ayrık görüntü (index-v1) ve ses (index-a1) sunan HLS uç noktası
    if (reqUrl.pathname.startsWith('/hls-split/')) {
      const relName = path.basename(reqUrl.pathname);
      const mappedName =
        relName === 'master.txt'
          ? 'master.m3u8'
          : relName === 'index-v1.txt'
          ? 'index-v1.m3u8'
          : relName === 'index-a1.txt'
          ? 'index-a1.m3u8'
          : relName;
      const diskFile = path.join(hlsSplitDir, mappedName);
      if (!fs.existsSync(diskFile)) {
        res.writeHead(404);
        return res.end('Not Found');
      }
      const data = fs.readFileSync(diskFile);
      const isM3u8Ext = relName.endsWith('.m3u8');
      res.writeHead(200, {
        'Content-Type': isM3u8Ext ? 'application/vnd.apple.mpegurl' : 'application/octet-stream',
        'Content-Length': data.length,
      });
      return res.end(data);
    }

    // İlk 2 indirme denemesinde geçici 503 ağ hatası verip 3. denemede (2. retry) başarılı olan uç nokta
    if (reqUrl.pathname === '/flaky-transient.pdf') {
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'Accept-Ranges': 'bytes',
          'Content-Length': singlePayload.length,
          'Content-Type': 'application/pdf',
        });
        return res.end();
      }
      flakyTransientAttempts += 1;
      if (flakyTransientAttempts <= 2) {
        res.writeHead(503, { 'Content-Type': 'text/plain' });
        return res.end('503 Service Unavailable - Temporary Glitch');
      }
      res.writeHead(206, {
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes 0-${singlePayload.length - 1}/${singlePayload.length}`,
        'Content-Length': singlePayload.length,
        'Content-Type': 'application/pdf',
      });
      return res.end(singlePayload);
    }

    // Sürekli geçici 503 veren uç nokta (en fazla 2 kez yeniden denenip toplam 3 denemede error olmalı)
    if (reqUrl.pathname === '/always-503.pdf') {
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'Accept-Ranges': 'bytes',
          'Content-Length': singlePayload.length,
          'Content-Type': 'application/pdf',
        });
        return res.end();
      }
      always503Attempts += 1;
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      return res.end('503 Service Unavailable');
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  t.after(async () => {
    server.close();
    fs.rmSync(testRoot, { recursive: true, force: true });
  });

  await t.test('1) Accept-Ranges destekleyen sunucudan 8 paralel parçada indirir ve birleştirir', async () => {
    rangeGetCount = 0;
    const engine = new DownloadEngine({ storageDir, defaultDownloadDir: downloadDir });

    const added = await engine.addDownload({
      url: `${baseUrl}/range-video.mp4`,
      partsCount: 8,
    });

    const completed = await waitForStatus(engine, added.id, 'completed');

    assert.equal(completed.supportsRange, true);
    assert.equal(completed.partsCount, 8);
    assert.equal(completed.category, 'video');
    assert.equal(completed.totalBytes, rangePayload.length);
    assert.ok(rangeGetCount >= 8, `En az 8 paralel Range isteği atılmalıydı (atılan: ${rangeGetCount})`);
    assert.equal(fs.existsSync(completed.savePath), true);
    assert.equal(sha256(completed.savePath), rangeExpectedHash, 'Birleştirilen dosyanın SHA-256 özeti eşleşmeli');

    await engine.shutdown();
  });

  await t.test('2) Accept-Ranges desteklemeyen sunucuda otomatik tek kanala düşer', async () => {
    const engine = new DownloadEngine({ storageDir, defaultDownloadDir: downloadDir });

    const added = await engine.addDownload({
      url: `${baseUrl}/single-doc.pdf`,
      partsCount: 8,
    });

    const completed = await waitForStatus(engine, added.id, 'completed');

    assert.equal(completed.supportsRange, false);
    assert.equal(completed.partsCount, 1);
    assert.equal(completed.category, 'document');
    assert.equal(sha256(completed.savePath), singleExpectedHash);

    await engine.shutdown();
  });

  await t.test('3) İndirmeyi duraklatır (Pause), JSON DB durumunu korur ve kaldığı yerden devam ettirir (Resume)', async () => {
    const engine1 = new DownloadEngine({ storageDir, defaultDownloadDir: downloadDir });

    const added = await engine1.addDownload({
      url: `${baseUrl}/range-video-throttled.mp4?throttle=1`,
      partsCount: 8,
    });

    // Bir miktar veri inmesini bekle
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Veri akışı başlamadı')), 8000);
      const onUpd = (item) => {
        if (item.id === added.id && item.downloadedBytes >= 64 * 1024) {
          clearTimeout(timeout);
          engine1.off('updated', onUpd);
          resolve();
        }
      };
      engine1.on('updated', onUpd);
    });

    const paused = await engine1.pauseDownload(added.id);
    assert.equal(paused.status, 'paused');
    assert.ok(paused.downloadedBytes > 0 && paused.downloadedBytes < rangePayload.length);

    // JSON veritabanında bayt aralıklarının saklandığını doğrula
    const dbJson = JSON.parse(fs.readFileSync(path.join(storageDir, 'downloads-db.json'), 'utf-8'));
    const savedRecord = dbJson.downloads.find((d) => d.id === added.id);
    assert.ok(savedRecord, 'Kayıt JSON veritabanında bulunmalı');
    assert.equal(savedRecord.status, 'paused');
    assert.equal(savedRecord.chunks.length, 8);

    await engine1.shutdown();

    // Yeni bir motor örneği açarak (uygulama yeniden başlatma simülasyonu) kaldığı yerden devam ettir
    const engine2 = new DownloadEngine({ storageDir, defaultDownloadDir: downloadDir });
    const restored = engine2.getDownload(added.id);
    assert.equal(restored.status, 'paused');

    await engine2.resumeDownload(added.id);
    const completed = await waitForStatus(engine2, added.id, 'completed', 20000);

    assert.equal(sha256(completed.savePath), rangeExpectedHash, 'Pause/Resume sonrası dosya bütünlüğü bozulmamalı');
    await engine2.shutdown();
  });

  await t.test('4) İndirmeyi iptal eder (Cancel) ve geçici parça klasörünü temizler', async () => {
    const engine = new DownloadEngine({ storageDir, defaultDownloadDir: downloadDir });

    const added = await engine.addDownload({
      url: `${baseUrl}/range-video-cancel.mp4?throttle=1`,
      partsCount: 8,
    });

    await waitForStatus(engine, added.id, 'downloading');
    const cancelled = await engine.cancelDownload(added.id);

    assert.equal(cancelled.status, 'cancelled');
    const tempPartDir = path.join(storageDir, 'temp_parts', added.id);
    assert.equal(fs.existsSync(tempPartDir), false, 'Geçici parça dosyaları silinmiş olmalı');

    await engine.shutdown();
  });

  await t.test('5) Oturum gerektiren sunucuya Cookie, Referer ve User-Agent ileterek 403 almadan 8 parçada indirir', async () => {
    const engine = new DownloadEngine({ storageDir, defaultDownloadDir: downloadDir });

    const added = await engine.addDownload({
      url: `${baseUrl}/protected-archive.zip`,
      partsCount: 8,
      referrer: 'https://uyelik.ornek.com/panel',
      userAgent: 'Mozilla/5.0 ChromeTestAgent/130.0',
      cookies: [
        { name: 'session_id', value: 'turbotoken99' },
        { name: 'theme', value: 'dark' },
      ],
    });

    const completed = await waitForStatus(engine, added.id, 'completed');
    assert.equal(completed.category, 'compressed');
    assert.equal(completed.partsCount, 8);
    assert.equal(sha256(completed.savePath), rangeExpectedHash);

    await engine.shutdown();
  });

  await t.test('6) BrowserBridgeServer port yedekleme, Origin güvenliği, /ping ve /enqueue doğrulaması', async () => {
    // Önce 17890 portunu meşgul eden sahte bir sunucu aç (17891'e geçişi test etmek için)
    const dummyBlocker = http.createServer((_req, res) => res.end('busy'));
    let blocked17890 = false;
    try {
      await new Promise((resolve, reject) => {
        dummyBlocker.once('error', reject);
        dummyBlocker.listen(17890, '127.0.0.1', () => {
          blocked17890 = true;
          resolve();
        });
      });
    } catch {
      // 17890 zaten başka bir süreç tarafından doluysa sorun değil, yine yedek porta geçecektir
    }

    let receivedEnqueue = null;
    const bridge = new BrowserBridgeServer({
      version: '1.0.0',
      getSettings: () => ({ defaultParts: 8, autoStartFromBrowser: false }),
      onEnqueue: async (payload) => {
        receivedEnqueue = payload;
        return { mode: 'modal-opened' };
      },
    });

    try {
      const boundPort = await bridge.start();
      assert.ok(boundPort >= 17891 && boundPort <= 17899, `Yedek port seçilmeliydi (seçilen: ${boundPort})`);

      // 1) GET /ping
      const pingRes = await fetch(`http://127.0.0.1:${boundPort}/ping`, {
        headers: { Origin: 'chrome-extension://abcdefghijklmnop' },
      });
      assert.equal(pingRes.status, 200);
      const pingJson = await pingRes.json();
      assert.equal(pingJson.status, 'ok');
      assert.equal(pingJson.version, '1.0.0');

      // 2) Yetkisiz dış site Origin reddi (403)
      const badOriginRes = await fetch(`http://127.0.0.1:${boundPort}/ping`, {
        headers: { Origin: 'https://kotu-amacli-site.com' },
      });
      assert.equal(badOriginRes.status, 403);

      // 3) Eksik X-TurboIDM-Token ile POST /enqueue reddi (401)
      const noTokenRes = await fetch(`http://127.0.0.1:${boundPort}/enqueue`, {
        method: 'POST',
        headers: {
          Origin: 'chrome-extension://abcdefghijklmnop',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ url: `${baseUrl}/protected-archive.zip` }),
      });
      assert.equal(noTokenRes.status, 401);

      // 4) Geçerli Chrome eklentisi POST /enqueue isteği (200)
      const okEnqueueRes = await fetch(`http://127.0.0.1:${boundPort}/enqueue`, {
        method: 'POST',
        headers: {
          Origin: 'chrome-extension://abcdefghijklmnop',
          'Content-Type': 'application/json',
          'X-TurboIDM-Token': DEFAULT_BRIDGE_TOKEN,
        },
        body: JSON.stringify({
          url: `${baseUrl}/protected-archive.zip`,
          filename: 'ozel-dosya.zip',
          referrer: 'https://uyelik.ornek.com/panel',
          userAgent: 'Chrome/130.0',
          cookies: 'session_id=turbotoken99; lang=tr',
        }),
      });
      assert.equal(okEnqueueRes.status, 200);
      const okJson = await okEnqueueRes.json();
      assert.equal(okJson.status, 'ok');
      assert.equal(okJson.mode, 'modal-opened');
      assert.equal(receivedEnqueue.filename, 'ozel-dosya.zip');
      assert.equal(receivedEnqueue.cookies, 'session_id=turbotoken99; lang=tr');
      assert.equal(receivedEnqueue.referrer, 'https://uyelik.ornek.com/panel');
    } finally {
      await bridge.stop();
      if (blocked17890) {
        await new Promise((r) => dummyBlocker.close(r));
      }
    }
  });

  await t.test('7) StreamEngine sağlık kontrolü, yt-dlp akış analizi ve çözünürlük listesi doğrulaması', async () => {
    const engine = new DownloadEngine({ storageDir, defaultDownloadDir: downloadDir });

    const health = await engine.checkStreamHealth({ autoDownload: false });
    assert.equal(health.ok, true, 'yt-dlp ve ffmpeg sağlık kontrolünden geçmeli');
    assert.equal(health.ytDlp.available, true);
    assert.equal(health.ffmpeg.available, true);

    assert.equal(isStreamOrYoutubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), true);
    assert.equal(isStreamOrYoutubeUrl('https://youtu.be/dQw4w9WgXcQ'), true);
    assert.equal(isStreamOrYoutubeUrl(`${baseUrl}/hls-auth/master.m3u8`), true);

    // Oturum çerezi ve Referer gerektiren HLS akışını yt-dlp --dump-single-json ile sorgula
    const probe = await engine.probeUrl(`${baseUrl}/hls-auth/master.m3u8`, {
      Cookie: 'hls_session=aktif42',
      Referer: 'https://canli.ornek.com/izle',
    });

    assert.equal(probe.isStream, true);
    assert.equal(probe.streamType, 'HLS');
    assert.ok(Array.isArray(probe.qualities) && probe.qualities.length >= 5);

    const q720 = probe.qualities.find((q) => q.id === '720p');
    const q480 = probe.qualities.find((q) => q.id === '480p');
    const q1080 = probe.qualities.find((q) => q.id === '1080p');
    assert.equal(q720.available, true, '720p akışta mevcut olmalı');
    assert.equal(q480.available, true, '480p akışta mevcut olmalı');
    assert.equal(q1080.available, false, '1080p bu akışta mevcut olmadığı için false dönmeli');

    await engine.shutdown();
  });

  await t.test('8) HLS (.m3u8) akışını seçilen çözünürlükte (480p) Cookie/Referer ile tek parça MP4 olarak indirir', async () => {
    const engine = new DownloadEngine({ storageDir, defaultDownloadDir: downloadDir });

    let capturedPayload = null;
    const bridge = new BrowserBridgeServer({
      portStart: 17895,
      portEnd: 17899,
      onEnqueue: async (payload) => {
        capturedPayload = payload;
        return { mode: 'modal-opened' };
      },
    });

    try {
      const port = await bridge.start();
      const res = await fetch(`http://127.0.0.1:${port}/enqueue`, {
        method: 'POST',
        headers: {
          Origin: 'chrome-extension://abcdefghijklmnop',
          'Content-Type': 'application/json',
          'X-TurboIDM-Token': DEFAULT_BRIDGE_TOKEN,
        },
        body: JSON.stringify({
          url: `${baseUrl}/hls-auth/master.m3u8`,
          filename: 'canli-ders.m3u8',
          streamType: 'HLS M3U8',
          referrer: 'https://canli.ornek.com/izle',
          cookies: 'hls_session=aktif42',
        }),
      });
      assert.equal(res.status, 200);
      assert.equal(capturedPayload.streamType, 'HLS');
      assert.equal(capturedPayload.category, 'video');

      const added = await engine.addDownload({
        url: `${baseUrl}/hls-auth/master.m3u8`,
        customFileName: 'canli-ders',
        quality: '480p',
        referrer: 'https://canli.ornek.com/izle',
        cookies: 'hls_session=aktif42',
      });

      const completed = await waitForStatus(engine, added.id, 'completed', 30000);
      assert.equal(completed.category, 'video');
      assert.equal(completed.streamType, 'HLS');
      assert.equal(completed.isStreamDownload, true);
      assert.equal(completed.quality, '480p');
      assert.ok(completed.fileName.endsWith('.mp4'), `Çıktı MP4 uzantılı olmalı (${completed.fileName})`);
      assert.equal(fs.existsSync(completed.savePath), true);

      // MP4 konteyner imzası ('ftyp') kontrolü
      const headerBuf = fs.readFileSync(completed.savePath).subarray(0, 16);
      assert.ok(headerBuf.includes(Buffer.from('ftyp')), 'Birleştirilen dosya geçerli bir MP4 konteyneri olmalı');
    } finally {
      await bridge.stop();
      await engine.shutdown();
    }
  });

  await t.test('9) yt-dlp stdout ilerleme ayrıştırıcısı (%, MB/s, ETA) doğrulaması', () => {
    const templateParsed = parseYtDlpProgressLine('[TURBO_PROG]| 62.5%|3276800|5242880|NA|2097152.0|4');
    assert.equal(templateParsed.percent, 62.5);
    assert.equal(templateParsed.downloadedBytes, 3276800);
    assert.equal(templateParsed.totalBytes, 5242880);
    assert.equal(templateParsed.speedBps, 2097152);
    assert.equal(templateParsed.etaSeconds, 4);

    const stdParsed = parseYtDlpProgressLine('[download]  50.0% of ~10.00MiB at  2.50MiB/s ETA 00:02');
    assert.equal(stdParsed.percent, 50);
    assert.equal(stdParsed.totalBytes, 10 * 1024 * 1024);
    assert.equal(stdParsed.speedBps, Math.round(2.5 * 1024 * 1024));
    assert.equal(stdParsed.etaSeconds, 2);

    const mergeParsed = parseYtDlpProgressLine('[Merger] Merging formats into "video.mp4"');
    assert.equal(mergeParsed.merging, true);
  });

  await t.test('10) Akış indirmesinde Duraklat (.part koruma) ve İptal Et (.part temizleme) doğrulaması', async () => {
    // Yavaşlatılmış özel bir m3u8 manifestosu oluştur
    fs.writeFileSync(
      path.join(hlsFixtureDir, 'slow.m3u8'),
      fs
        .readFileSync(path.join(hlsFixtureDir, '480p.m3u8'), 'utf-8')
        .replace(/480p(\d+\.ts)/g, '480p$1?slow=1'),
      'utf-8'
    );

    const engine = new DownloadEngine({ storageDir, defaultDownloadDir: downloadDir });
    const added = await engine.addDownload({
      url: `${baseUrl}/hls-auth/slow.m3u8`,
      customFileName: 'yavas-akis',
      quality: '480p',
      referrer: 'https://canli.ornek.com/izle',
      cookies: 'hls_session=aktif42',
    });

    await waitForStatus(engine, added.id, 'downloading');
    // yt-dlp'nin .part dosyasını oluşturması için kısa süre bekle
    await new Promise((r) => setTimeout(r, 900));

    const paused = await engine.pauseDownload(added.id);
    assert.equal(paused.status, 'paused');

    const workDir = path.join(storageDir, 'temp_parts', added.id);
    assert.equal(fs.existsSync(workDir), true, 'Duraklatıldığında geçici çalışma klasörü (.part) korunmalı');

    const cancelled = await engine.cancelDownload(added.id);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(fs.existsSync(workDir), false, 'İptal edildiğinde tüm .part geçici dosyaları temizlenmeli');

    await engine.shutdown();
  });

  await t.test('11) 403 / Unsupported URL hatasında Origin/Referer korunarak otomatik pageUrl geri dönüşü çalışır', async () => {
    assert.equal(isStreamOrYoutubeUrl('https://www.youtube.com/shorts/abc123xyz'), true);
    assert.equal(isStreamOrYoutubeUrl('https://www.dailymotion.com/video/x8abcde'), true);
    assert.equal(isStreamOrYoutubeUrl('https://dmxleo.dailymotion.com/cdn/manifest/video/x8abcde.m3u8'), true);
    assert.equal(isRecoverableStreamError('ERROR: [generic] x8abcde: Unsupported URL: https://dmxleo.dailymotion.com/cdn/manifest/x'), true);
    assert.equal(isRecoverableStreamError('ERROR: Unable to download webpage: HTTP Error 403: Forbidden'), true);

    let bridgedPayload = null;
    const bridge = new BrowserBridgeServer({
      portStart: 17895,
      portEnd: 17899,
      onEnqueue: async (payload) => {
        bridgedPayload = payload;
        return { mode: 'modal-opened' };
      },
    });

    const engine = new DownloadEngine({ storageDir, defaultDownloadDir: downloadDir });

    try {
      const port = await bridge.start();
      // Eklentiden gelen 403'lü CDN manifestosu + kaynak pageUrl
      const res = await fetch(`http://127.0.0.1:${port}/enqueue`, {
        method: 'POST',
        headers: {
          Origin: 'chrome-extension://abcdefghijklmnop',
          'Content-Type': 'application/json',
          'X-TurboIDM-Token': DEFAULT_BRIDGE_TOKEN,
        },
        body: JSON.stringify({
          url: `${baseUrl}/cdn/manifest/unsupported-manifest`,
          pageUrl: `${baseUrl}/video/kaynak-sayfa`,
          filename: 'kurtarilan-video',
          referrer: 'https://canli.ornek.com/izle',
          cookies: 'hls_session=aktif42',
          streamType: 'HLS M3U8',
        }),
      });
      assert.equal(res.status, 200);
      assert.equal(bridgedPayload.pageUrl, `${baseUrl}/video/kaynak-sayfa`);
      assert.equal(bridgedPayload.headers.Origin, 'https://canli.ornek.com');
      assert.equal(bridgedPayload.headers['X-TurboIDM-Page-Url'], `${baseUrl}/video/kaynak-sayfa`);

      // 1) Ön analiz (probeStream) Unsupported URL aldığında otomatik pageUrl ile kurtarılmalı
      const probe = await engine.streamEngine.probeStream(`${baseUrl}/cdn/manifest/unsupported-manifest`, {
        Referer: bridgedPayload.referrer,
        Cookie: bridgedPayload.cookies,
        ...bridgedPayload.headers,
      });
      assert.equal(probe.recoveredViaPageUrl, true);
      assert.ok(probe.title.startsWith('Kurtarilan Video'));

      // 2) İndirme sırasında 403 veren manifest URL'si otomatik pageUrl'ye dönüp MP4 olarak inmeli
      const added = await engine.addDownload({
        url: `${baseUrl}/cdn/manifest/expired.m3u8`,
        customFileName: 'kurtarilan-403-video',
        quality: 'best',
        referrer: bridgedPayload.referrer,
        cookies: bridgedPayload.cookies,
        headers: bridgedPayload.headers,
      });

      const completed = await waitForStatus(engine, added.id, 'completed', 30000);
      assert.equal(completed.status, 'completed');
      assert.ok(completed.fileName.endsWith('.mp4'));
      const headerBuf = fs.readFileSync(completed.savePath).subarray(0, 16);
      assert.ok(headerBuf.includes(Buffer.from('ftyp')));
    } finally {
      await bridge.stop();
      await engine.shutdown();
    }
  });

  await t.test('12) updateYtDlpBinary (yt-dlp -U) ikili güncelleme yardımcı fonksiyonu doğrulaması', async () => {
    const fakeBinDir = path.join(testRoot, 'fake-bin');
    fs.mkdirSync(fakeBinDir, { recursive: true });
    const fakeArgsLog = path.join(fakeBinDir, 'invoked.log');
    const fakeScriptJs = path.join(fakeBinDir, 'mock-ytdlp.js');

    fs.writeFileSync(
      fakeScriptJs,
      [
        "const fs = require('node:fs');",
        `fs.appendFileSync(${JSON.stringify(fakeArgsLog)}, process.argv.slice(2).join(' ') + '\\n');`,
        "if (process.argv.includes('-U')) { console.log('Updated yt-dlp to 2026.11.25'); process.exit(0); }",
        "if (process.argv.includes('--version')) { console.log('2026.11.25'); process.exit(0); }",
      ].join('\n'),
      'utf-8'
    );

    const customStream = new StreamEngine({
      binDir: fakeBinDir,
      ytDlpPath: fakeScriptJs,
      ffmpegPath: ffmpegStaticPath,
    });
    await customStream.healthCheck({ autoDownload: false });
    const upd = await customStream.updateYtDlpBinary();

    assert.equal(upd.ok, true);
    assert.equal(upd.updated, true);
    assert.equal(upd.version, '2026.11.25');
    const logged = fs.readFileSync(fakeArgsLog, 'utf-8');
    assert.ok(logged.includes('-U'), 'yt-dlp -U komutu çağrılmış olmalı');
  });

  await t.test('13) Netscape cookies.txt üretimi, --add-header Cookie yasağı, WARNING filtreleme ve çerezsiz geri dönüş', async () => {
    const engine = new DownloadEngine({ storageDir, defaultDownloadDir: downloadDir });

    // 1) --add-header içinde kesinlikle Cookie bulunmamalı
    const headerArgs = engine.streamEngine._buildHeaderArgs({
      Referer: 'https://www.youtube.com/watch?v=abc',
      'User-Agent': 'Chrome/131.0',
      Cookie: 'SID=gizli123; HSID=xyz',
    });
    assert.equal(headerArgs.some((a) => /cookie/i.test(a)), false, 'Cookie kesinlikle --add-header olarak eklenmemeli');
    assert.equal(headerArgs.some((a) => a.startsWith('Referer:')), true);
    assert.equal(headerArgs.some((a) => a.startsWith('Origin:https://www.youtube.com')), true);

    // 2) Yapılandırılmış cookieItems ile Netscape formatı doğrulaması
    const netscapeTxt = buildNetscapeCookiesContent({
      cookieItems: [
        {
          domain: '.youtube.com',
          hostOnly: false,
          path: '/',
          secure: true,
          expirationDate: 1893456000,
          name: 'SID',
          value: 'ornek_deger',
        },
      ],
    });
    assert.ok(netscapeTxt.startsWith('# Netscape HTTP Cookie File\n'));
    assert.ok(netscapeTxt.includes('.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSID\tornek_deger'));

    // 3) stderr WARNING ve Deprecated Feature filtrelemesi, yalnızca ERROR yakalama
    const filteredErr = extractYtDlpErrorMessage([
      'Deprecated Feature: Passing cookies as a header is a potential security risk',
      'WARNING: [youtube] Unable to download webpage',
      'ERROR: [youtube] abc: Video unavailable',
    ]);
    assert.equal(filteredErr, 'ERROR: [youtube] abc: Video unavailable');

    // 4) BrowserBridge cookieItems iletimi ve çerezli deneme 403 verdiğinde otomatik çerezsiz (--cookies olmadan) kurtarma
    let bridged = null;
    const bridge = new BrowserBridgeServer({
      portStart: 17895,
      portEnd: 17899,
      onEnqueue: async (p) => {
        bridged = p;
        return { mode: 'modal-opened' };
      },
    });

    try {
      const port = await bridge.start();
      const res = await fetch(`http://127.0.0.1:${port}/enqueue`, {
        method: 'POST',
        headers: {
          Origin: 'chrome-extension://abcdefghijklmnop',
          'Content-Type': 'application/json',
          'X-TurboIDM-Token': DEFAULT_BRIDGE_TOKEN,
        },
        body: JSON.stringify({
          url: `${baseUrl}/hls-cookieless/480p.m3u8`,
          filename: 'cerezsiz-kurtarma',
          streamType: 'HLS M3U8',
          cookieItems: [
            {
              domain: '127.0.0.1',
              hostOnly: true,
              path: '/',
              secure: false,
              expirationDate: 0,
              name: 'bad_cookie',
              value: '1',
            },
          ],
        }),
      });
      assert.equal(res.status, 200);
      assert.equal(bridged.cookieItems.length, 1);
      assert.ok(bridged.headers['X-TurboIDM-Cookie-Items']);

      const added = await engine.addDownload({
        url: bridged.url,
        customFileName: 'cerezsiz-kurtarma',
        quality: '480p',
        headers: bridged.headers,
      });

      const completed = await waitForStatus(engine, added.id, 'completed', 30000);
      assert.equal(completed.status, 'completed');
      assert.ok(completed.fileName.endsWith('.mp4'));

      // Geçici cookies-*.txt dosyasının silindiğini doğrula
      const workDir = path.join(storageDir, 'temp_parts', added.id);
      assert.equal(fs.existsSync(workDir), false, 'Geçici çalışma ve cookies.txt dosyaları silinmiş olmalı');
    } finally {
      await bridge.stop();
      await engine.shutdown();
    }
  });

  await t.test('14) Gömülü iframe (frameUrl) önceliği, Dailymotion URL dönüşümü ve --force-generic-extractor sırası', async () => {
    // 1) Dailymotion embed ve geo player dönüşümleri
    assert.equal(
      normalizeEmbedFrameUrl('https://www.dailymotion.com/embed/video/x8abcde?autoplay=1'),
      'https://www.dailymotion.com/video/x8abcde'
    );
    assert.equal(
      normalizeEmbedFrameUrl('https://geo.dailymotion.com/player.html?video=x9z8y7w'),
      'https://www.dailymotion.com/video/x9z8y7w'
    );
    assert.equal(
      normalizeEmbedFrameUrl('https://vk.com/video_ext.php?oid=-123&id=456'),
      'https://vk.com/video_ext.php?oid=-123&id=456'
    );

    // 2) Ham .m3u8 Unsupported URL verdiğinde önce --force-generic-extractor + Referer(frameUrl), sonra normalizedFrameUrl sırasını doğrula
    const spyDir = path.join(testRoot, 'spy-generic');
    fs.mkdirSync(spyDir, { recursive: true });
    const spyLog = path.join(spyDir, 'calls.json');
    const spyScript = path.join(spyDir, 'spy-ytdlp.js');

    fs.writeFileSync(
      spyScript,
      [
        "const fs = require('node:fs');",
        "const args = process.argv.slice(2);",
        "if (args.includes('--version')) { console.log('2026.11.25'); process.exit(0); }",
        "if (args.includes('--list-impersonate-targets')) { console.log('Client OS Source\\n----\\nChrome-152 Windows-10 curl_cffi'); process.exit(0); }",
        `const prev = fs.existsSync(${JSON.stringify(spyLog)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(spyLog)}, 'utf8')) : [];`,
        "prev.push(args);",
        `fs.writeFileSync(${JSON.stringify(spyLog)}, JSON.stringify(prev, null, 2));`,
        "const target = args[args.length - 1];",
        "if (target.includes('dmxleo.dailymotion.com/cdn/manifest/')) {",
        "  console.error('ERROR: [generic] Unsupported URL: ' + target);",
        "  process.exit(1);",
        "}",
        "if (target === 'https://www.dailymotion.com/video/x8abcde') {",
        "  console.log(JSON.stringify({ title: 'Dailymotion Iframe Video', webpage_url: target, formats: [{ height: 720, vcodec: 'avc1', acodec: 'mp4a' }] }));",
        "  process.exit(0);",
        "}",
        "console.error('ERROR: Unexpected URL: ' + target); process.exit(1);",
      ].join('\n'),
      'utf-8'
    );

    const spyStream = new StreamEngine({
      binDir: spyDir,
      ytDlpPath: spyScript,
      ffmpegPath: ffmpegStaticPath,
    });

    const spyProbe = await spyStream.probeStream(
      'https://dmxleo.dailymotion.com/cdn/manifest/video/x8abcde.m3u8?sec=123',
      {
        'X-TurboIDM-Frame-Url': 'https://geo.dailymotion.com/player.html?video=x8abcde',
        'X-TurboIDM-Page-Url': 'https://anime-blog.ornek.com/bolum-5',
      }
    );
    assert.equal(spyProbe.title, 'Dailymotion Iframe Video');
    assert.equal(spyProbe.finalUrl, 'https://www.dailymotion.com/video/x8abcde');

    const recordedCalls = JSON.parse(fs.readFileSync(spyLog, 'utf-8'));
    assert.equal(recordedCalls.length, 3, 'Sırasıyla: 1) normal manifest, 2) --force-generic-extractor manifest, 3) dönüştürülmüş dailymotion/video/<ID> çağrılmalı');
    assert.equal(recordedCalls[0].includes('--impersonate'), true);
    assert.equal(recordedCalls[0].includes('chrome'), true);
    assert.equal(recordedCalls[0].includes('--force-generic-extractor'), false);
    assert.equal(recordedCalls[1].includes('--force-generic-extractor'), true);
    assert.equal(
      recordedCalls[1].includes('Referer:https://geo.dailymotion.com/player.html?video=x8abcde'),
      true,
      'Referer olarak ana blog sayfası yerine frameUrl iletilmeli'
    );
    assert.equal(recordedCalls[2][recordedCalls[2].length - 1], 'https://www.dailymotion.com/video/x8abcde');

    // 3) Gerçek sunucu üzerinde BrowserBridge frameUrl iletimi ve ana pageUrl (404) yerine frameUrl üzerinden MP4 indirme
    let bridged = null;
    const bridge = new BrowserBridgeServer({
      portStart: 17895,
      portEnd: 17899,
      onEnqueue: async (p) => {
        bridged = p;
        return { mode: 'modal-opened' };
      },
    });
    const engine = new DownloadEngine({ storageDir, defaultDownloadDir: downloadDir });

    try {
      const port = await bridge.start();
      const res = await fetch(`http://127.0.0.1:${port}/enqueue`, {
        method: 'POST',
        headers: {
          Origin: 'chrome-extension://abcdefghijklmnop',
          'Content-Type': 'application/json',
          'X-TurboIDM-Token': DEFAULT_BRIDGE_TOKEN,
        },
        body: JSON.stringify({
          url: `${baseUrl}/cdn/manifest/expired.m3u8`,
          pageUrl: `${baseUrl}/blog/video-olmayan-ana-sayfa`,
          frameUrl: `${baseUrl}/embed/oynatici-iframe`,
          filename: 'iframe-kurtarilan',
          streamType: 'HLS M3U8',
        }),
      });
      assert.equal(res.status, 200);
      assert.equal(bridged.frameUrl, `${baseUrl}/embed/oynatici-iframe`);
      assert.equal(bridged.referrer, `${baseUrl}/embed/oynatici-iframe`);
      assert.equal(bridged.headers['X-TurboIDM-Frame-Url'], `${baseUrl}/embed/oynatici-iframe`);

      const added = await engine.addDownload({
        url: bridged.url,
        customFileName: 'iframe-kurtarilan',
        quality: '480p',
        referrer: bridged.referrer,
        headers: bridged.headers,
      });

      const completed = await waitForStatus(engine, added.id, 'completed', 30000);
      assert.equal(completed.status, 'completed');
      assert.ok(completed.fileName.endsWith('.mp4'));
    } finally {
      await bridge.stop();
      await engine.shutdown();
    }
  });

  await t.test('15) Esnek Dailymotion /player/<id>.html?video=<ID> yakalama ve bilinen barındırıcılarda pageUrl engeli', async () => {
    assert.equal(
      normalizeEmbedFrameUrl('https://geo.dailymotion.com/player/xhojl.html?video=k20cTti6vf9iC2N3Iki'),
      'https://www.dailymotion.com/video/k20cTti6vf9iC2N3Iki'
    );
    assert.equal(
      normalizeEmbedFrameUrl('https://www.dailymotion.com/video/k20cTti6vf9iC2N3Iki'),
      'https://www.dailymotion.com/video/k20cTti6vf9iC2N3Iki'
    );

    const blockSpyDir = path.join(testRoot, 'spy-pageurl-block');
    fs.mkdirSync(blockSpyDir, { recursive: true });
    const blockSpyLog = path.join(blockSpyDir, 'urls.json');
    const blockSpyScript = path.join(blockSpyDir, 'spy-block.js');

    fs.writeFileSync(
      blockSpyScript,
      [
        "const fs = require('node:fs');",
        "const args = process.argv.slice(2);",
        "if (args.includes('--version')) { console.log('2026.11.25'); process.exit(0); }",
        "if (args.includes('--list-impersonate-targets')) { console.log('Client OS Source\\n----\\nChrome-152 Windows-10 curl_cffi'); process.exit(0); }",
        "const target = args[args.length - 1];",
        `const list = fs.existsSync(${JSON.stringify(blockSpyLog)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(blockSpyLog)}, 'utf8')) : [];`,
        "list.push(target);",
        `fs.writeFileSync(${JSON.stringify(blockSpyLog)}, JSON.stringify(list));`,
        "console.error('ERROR: HTTP Error 403: Forbidden');",
        "process.exit(1);",
      ].join('\n'),
      'utf-8'
    );

    const blockStream = new StreamEngine({
      binDir: blockSpyDir,
      ytDlpPath: blockSpyScript,
      ffmpegPath: ffmpegStaticPath,
    });

    await assert.rejects(
      () =>
        blockStream.probeStream(
          'https://dmxleo.dailymotion.com/cdn/manifest/video/k20cTti6vf9iC2N3Iki.m3u8',
          {
            Referer: 'https://geo.dailymotion.com/player/xhojl.html?video=k20cTti6vf9iC2N3Iki',
            'X-TurboIDM-Page-Url': 'https://asyaanimeleri.top/anime-bolum-1/',
          }
        ),
      (err) => {
        assert.ok(
          err.message.includes('https://www.dailymotion.com/video/k20cTti6vf9iC2N3Iki'),
          `Hata mesajında son denenen gerçek hedef URL yer almalı (Gelen: ${err.message})`
        );
        return true;
      }
    );

    const attemptedUrls = JSON.parse(fs.readFileSync(blockSpyLog, 'utf-8'));
    assert.equal(
      attemptedUrls.some((u) => u.includes('asyaanimeleri.top')),
      false,
      'Bilinen video barındırıcılarında kesinlikle ana pageUrl (asyaanimeleri.top) denenmemeli'
    );
    assert.equal(
      attemptedUrls.includes('https://www.dailymotion.com/video/k20cTti6vf9iC2N3Iki'),
      true,
      'Yalnızca dönüştürülmüş https://www.dailymotion.com/video/<ID> adresi denenmeli'
    );
  });

  await t.test('16) --list-impersonate-targets kontrolü ve korumalı sitelerde --impersonate chrome doğrulaması', async () => {
    // 1) curl_cffi yokken (unavailable) hedef seçilmemeli
    const unavailParsed = parseImpersonateTargetsOutput(
      'Client  OS  Source\n--------------------\nChrome  -   curl_cffi (unavailable)\nSafari  -   curl_cffi (unavailable)'
    );
    assert.equal(unavailParsed.supported, false);
    assert.equal(unavailParsed.preferredTarget, null);

    // 2) curl_cffi varken Chrome hedefi aktif seçilmeli
    const availParsed = parseImpersonateTargetsOutput(
      'Client       OS          Source\n----------------------------------\nChrome-151   Windows-10  curl_cffi\nChrome-152   Windows-10  curl_cffi'
    );
    assert.equal(availParsed.supported, true);
    assert.equal(availParsed.preferredTarget, 'chrome');
    assert.deepEqual(availParsed.chromeTargets, ['Chrome-151', 'Chrome-152']);

    // 3) Gerçek yt-dlp sağlık kontrolünde impersonateTarget === 'chrome' doğrulanmalı
    const liveStream = new StreamEngine();
    const health = await liveStream.healthCheck({ autoDownload: false });
    assert.equal(health.ok, true);
    assert.equal(health.ytDlp.impersonateTarget, 'chrome');
    assert.ok(health.ytDlp.chromeTargets.length > 0);
  });

  await t.test('17) Dinamik 4K (2160p) / 2K (1440p) çözünürlük çıkarımı ve maskelenmiş master.txt VIP akış indirmesi', async () => {
    // 1) Dinamik yükseklik format seçicisi (2160p ve 1440p)
    const presetBest = getQualityPreset('best');
    const preset4k = getQualityPreset('2160p');
    const preset2k = getQualityPreset(1440);
    assert.equal(presetBest.formatSelector, 'bv*+ba/b');
    assert.equal(preset4k.maxHeight, 2160);
    assert.equal(preset4k.label, '2160p 4K Ultra HD (MP4)');
    assert.equal(
      preset4k.formatSelector,
      'bv*[height<=2160]+ba/b[height<=2160]/bv*+ba/b'
    );
    assert.equal(preset2k.id, '1440p');
    assert.equal(preset2k.formatSelector, buildHeightFormatSelector(1440));

    // 2) 4K + 2K formatları içeren bir akışta probeStream tüm kademeleri aktif döndürmeli
    const mock4kDir = path.join(testRoot, 'mock-4k');
    fs.mkdirSync(mock4kDir, { recursive: true });
    const mock4kScript = path.join(mock4kDir, 'ytdlp-4k.js');
    fs.writeFileSync(
      mock4kScript,
      [
        "const args = process.argv.slice(2);",
        "if (args.includes('--version')) { console.log('2026.11.23'); process.exit(0); }",
        "if (args.includes('--list-impersonate-targets')) { console.log('Client OS Source\\n---\\nChrome-152 Windows-10 curl_cffi'); process.exit(0); }",
        "console.log(JSON.stringify({",
        "  title: 'Ultra HD Demo',",
        "  formats: [",
        "    { height: 2160, vcodec: 'av01', acodec: 'none', filesize: 120000000 },",
        "    { height: 1440, vcodec: 'vp9', acodec: 'none', filesize: 60000000 },",
        "    { height: 1080, vcodec: 'avc1', acodec: 'none', filesize: 30000000 },",
        "    { height: 720, vcodec: 'avc1', acodec: 'none', filesize: 15000000 },",
        "    { height: 480, vcodec: 'avc1', acodec: 'none', filesize: 8000000 },",
        "    { height: 360, vcodec: 'avc1', acodec: 'none', filesize: 4000000 },",
        "    { vcodec: 'none', acodec: 'mp4a', filesize: 3000000 }",
        "  ]",
        "}));",
      ].join('\n'),
      'utf-8'
    );

    const mock4kEngine = new StreamEngine({
      binDir: mock4kDir,
      ytDlpPath: mock4kScript,
      ffmpegPath: ffmpegStaticPath,
    });
    const probe4k = await mock4kEngine.probeStream('https://www.youtube.com/watch?v=4ktest');
    const availableIds = probe4k.qualities.filter((q) => q.available).map((q) => q.id);
    assert.deepEqual(availableIds, ['best', '2160p', '1440p', '1080p', '720p', '480p', '360p', 'audio']);

    // 3) Maskelenmiş / uzantısız VIP akışı (text/plain master.txt ve Oynatıcı Akışı tipi) algılama ve MP4 birleştirme
    assert.equal(identifyStreamKind(`${baseUrl}/vip/hls/master.txt`), 'HLS');
    assert.equal(identifyStreamKind('https://vip-oynatici.ornek.com/embed/9988', 'Oynatıcı Akışı'), 'HLS');
    assert.equal(identifyStreamKind('https://cdn.ornek.com/stream/id123', 'Akış (HLS/MP4)'), 'HLS');

    const engine = new DownloadEngine({ storageDir, defaultDownloadDir: downloadDir });
    try {
      const added = await engine.addDownload({
        url: `${baseUrl}/vip/hls/master.txt`,
        customFileName: 'vip-bolum',
        streamType: 'Akış (HLS/MP4)',
        quality: '480p',
      });
      const completed = await waitForStatus(engine, added.id, 'completed', 30000);
      assert.equal(completed.status, 'completed');
      assert.ok(completed.fileName.endsWith('.mp4'));
      assert.ok(completed.totalBytes >= MIN_VALID_STREAM_BYTES);
      const headerBuf = fs.readFileSync(completed.savePath).subarray(0, 16);
      assert.ok(headerBuf.includes(Buffer.from('ftyp')));
    } finally {
      await engine.shutdown();
    }
  });

  await t.test(
    '18) Maskelenmiş master.txt: 14 B Access Denied sahte tamamlanma engeli, local_master.m3u8 dönüşümü ve temiz <Bölüm Adı>.mp4',
    async () => {
      // 1) Birim doğrulamalar: isMaskedNonM3u8HlsUrl ve göreli URL yeniden yazma
      assert.equal(isMaskedNonM3u8HlsUrl(`${baseUrl}/vip-strict/hls/master.txt`), true);
      assert.equal(isMaskedNonM3u8HlsUrl(`${baseUrl}/hls-auth/master.m3u8`), false);

      const rewritten = rewriteM3u8ToAbsoluteUrls(
        '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="keys/enc.key"\n#EXTINF:2.0,\nseg0.ts\n',
        'https://cdn.ornek.com/hls/v1/master.txt'
      );
      assert.ok(rewritten.includes('URI="https://cdn.ornek.com/hls/v1/keys/enc.key"'));
      assert.ok(rewritten.includes('\nhttps://cdn.ornek.com/hls/v1/seg0.ts\n'));

      const engine = new DownloadEngine({ storageDir, defaultDownloadDir: downloadDir });
      let bridged = null;
      const bridge = new BrowserBridgeServer({
        portStart: 17895,
        portEnd: 17899,
        onEnqueue: async (p) => {
          bridged = p;
          return { mode: 'modal-opened' };
        },
      });

      try {
        // 2) Başlıklar eksik olduğunda sunucu HTTP 200 OK ile 14 B "Access Denied\n" döner:
        // Görev KESİNLİKLE completed olmamalı, dosya silinmeli ve hata durumu gösterilmelidir!
        const blockedTask = await engine.addDownload({
          url: `${baseUrl}/vip-strict/hls/master.txt`,
          customFileName: 'engelli-akis',
          streamType: 'HLS M3U8',
          quality: '480p',
        });

        const errored = await waitForStatus(engine, blockedTask.id, 'error', 30000);
        assert.equal(errored.status, 'error');
        assert.equal(
          errored.error,
          'Sunucu video akışını reddetti (14 B boş/engelli yanıt alındı)'
        );
        assert.equal(
          fs.existsSync(errored.savePath),
          false,
          '14 baytlık sahte/engelli yanıt dosyası diskten silinmiş olmalı'
        );
        const remainingFiles = fs.existsSync(downloadDir) ? fs.readdirSync(downloadDir) : [];
        assert.equal(
          remainingFiles.some((f) => f.includes('unknown_video') || f.startsWith('engelli-akis')),
          false,
          'İndirme klasöründe .unknown_video veya bozuk dosya kalmamalı'
        );

        // 3) Eklentiden yakalanan gerçek Referer + Origin + User-Agent + pageTitle ile:
        // master.txt -> "<Bölüm Adı>.mp4" olarak adlandırılmalı ve Node.js #EXTM3U + local_master.m3u8 üzerinden MP4 birleştirilmeli
        const port = await bridge.start();
        const res = await fetch(`http://127.0.0.1:${port}/enqueue`, {
          method: 'POST',
          headers: {
            Origin: 'chrome-extension://abcdefghijklmnop',
            'Content-Type': 'application/json',
            'X-TurboIDM-Token': DEFAULT_BRIDGE_TOKEN,
          },
          body: JSON.stringify({
            url: `${baseUrl}/vip-strict/hls/master.txt`,
            filename: 'master.txt',
            pageTitle: 'Solo Leveling 12. Bölüm - YouTube',
            pageUrl: 'https://anime-izle.ornek.com/solo-leveling-12',
            frameUrl: 'https://vip-iframe.ornek.com/embed',
            referrer: 'https://vip-iframe.ornek.com/player/99',
            userAgent: 'ChromeVIPSniffer/131.0',
            headers: {
              Origin: 'https://vip-iframe.ornek.com',
            },
            streamType: 'HLS M3U8',
          }),
        });
        assert.equal(res.status, 200);
        assert.equal(bridged.filename, 'Solo Leveling 12. Bölüm.mp4');
        assert.equal(
          bridged.referrer,
          'https://vip-iframe.ornek.com/player/99',
          'onBeforeSendHeaders ile yakalanan gerçek Referer başlığı korunmalı'
        );
        assert.equal(bridged.headers.Origin, 'https://vip-iframe.ornek.com');

        // Ön analiz de local_master.m3u8 + local_variant_*.m3u8 üzerinden 720p ve 480p çözünürlükleri bulmalı
        const strictProbe = await engine.streamEngine.probeStream(
          bridged.url,
          {
            ...bridged.headers,
            Referer: bridged.referrer,
            'User-Agent': bridged.userAgent,
          },
          { streamType: bridged.streamType }
        );
        assert.equal(strictProbe.qualities.find((q) => q.id === '720p')?.available, true);
        assert.equal(strictProbe.qualities.find((q) => q.id === '480p')?.available, true);

        const validTask = await engine.addDownload({
          url: bridged.url,
          customFileName: bridged.filename,
          streamType: bridged.streamType,
          quality: '480p',
          referrer: bridged.referrer,
          userAgent: bridged.userAgent,
          headers: bridged.headers,
        });

        const completed = await waitForStatus(engine, validTask.id, 'completed', 30000);
        assert.equal(completed.status, 'completed');
        assert.equal(completed.fileName, 'Solo Leveling 12. Bölüm.mp4');
        assert.ok(
          completed.totalBytes >= MIN_VALID_STREAM_BYTES,
          `Birleştirilen MP4 boyutu 50 KB üzerinde olmalı (Alınan: ${completed.totalBytes})`
        );
        const validation = validateStreamOutputFile(completed.savePath);
        assert.equal(validation.valid, true);
      } finally {
        await bridge.stop();
        await engine.shutdown();
      }
    }
  );

  await t.test(
    '19) Ayrık HLS ses (#EXT-X-MEDIA:TYPE=AUDIO) + görüntü (index-v1) birleştirme, ffmpeg -i ses kontrolü ve eklenti master önceliği',
    async () => {
      // 1) rewriteM3u8ToAbsoluteUrls: #EXT-X-MEDIA:TYPE=AUDIO,...URI="..." göreli ses adresini tam URL'ye çevirmeli
      const rewrittenAudioMaster = rewriteM3u8ToAbsoluteUrls(
        [
          '#EXTM3U',
          '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="TR",DEFAULT=YES,URI="audio/index-a1.txt"',
          '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720,AUDIO="aud"',
          'video/index-v1.txt',
        ].join('\n'),
        'https://cdn.ornek.com/hls/bolum-7/master.txt'
      );
      assert.ok(
        rewrittenAudioMaster.includes('URI="https://cdn.ornek.com/hls/bolum-7/audio/index-a1.txt"')
      );
      assert.ok(
        rewrittenAudioMaster.includes('\nhttps://cdn.ornek.com/hls/bolum-7/video/index-v1.txt\n')
      );

      // 2) parseFfmpegMediaStreams doğrulaması
      const parsedWithAudio = parseFfmpegMediaStreams(
        '  Stream #0:0: Video: h264, yuv420p, 1280x720\n  Stream #0:1: Audio: aac, 44100 Hz, stereo'
      );
      assert.equal(parsedWithAudio.hasVideo, true);
      assert.equal(parsedWithAudio.hasAudio, true);

      const parsedSilent = parseFfmpegMediaStreams('  Stream #0:0: Video: h264, yuv420p, 854x480');
      assert.equal(parsedSilent.hasVideo, true);
      assert.equal(parsedSilent.hasAudio, false);

      // 3) Chrome eklentisi background.js içinde classifyHlsPlaylistRole kontrolü
      const bgSource = fs.readFileSync(
        path.join(__dirname, '..', 'chrome-extension', 'background.js'),
        'utf-8'
      );
      assert.ok(bgSource.includes('SUB_AUDIO_ONLY') && bgSource.includes('SUB_VIDEO_ONLY'));
      const roleFnMatch = bgSource.match(/function classifyHlsPlaylistRole[\s\S]*?\n\}/);
      assert.ok(roleFnMatch, 'classifyHlsPlaylistRole fonksiyonu background.js içinde bulunmalı');
      // eslint-disable-next-line no-new-func
      const evalClassify = new Function(`${roleFnMatch[0]}; return classifyHlsPlaylistRole;`)();
      assert.equal(evalClassify('https://cdn.site.com/hls/ep1/master.m3u8', 'HLS M3U8'), 'MASTER');
      assert.equal(evalClassify('https://cdn.site.com/hls/ep1/master.txt', 'Akış (HLS/MP4)'), 'MASTER');
      assert.equal(evalClassify('https://cdn.site.com/hls/ep1/index-v1.m3u8', 'HLS M3U8'), 'SUB_VIDEO_ONLY');
      assert.equal(evalClassify('https://cdn.site.com/hls/ep1/index-a1.m3u8', 'HLS M3U8'), 'SUB_AUDIO_ONLY');
      assert.equal(evalClassify('https://cdn.site.com/hls/ep1/index-v1-a1.m3u8', 'HLS M3U8'), 'VARIANT');

      // 4) Ayrık ses (index-a1.txt) ve görüntü (index-v1.txt) sunan maskelenmiş master.txt indirildiğinde
      // tek MP4 içinde hem Video: hem Audio: izi birleştirilmiş olmalı!
      const engine = new DownloadEngine({ storageDir, defaultDownloadDir: downloadDir });
      try {
        const splitTask = await engine.addDownload({
          url: `${baseUrl}/hls-split/master.txt`,
          customFileName: 'ayrik-ses-goruntu-testi',
          streamType: 'HLS M3U8',
          quality: '480p',
        });

        const mergedCompleted = await waitForStatus(engine, splitTask.id, 'completed', 35000);
        assert.equal(mergedCompleted.status, 'completed');
        assert.equal(mergedCompleted.hasAudio, true, 'Birleştirilen MP4 dosyasında ses izi bulunmalı');
        assert.equal(mergedCompleted.warning, null, 'Sesli videoda eksik ses uyarısı gösterilmemeli');

        const ffmpegTrackCheck = await probeMediaTracksWithFfmpeg(
          ffmpegStaticPath,
          mergedCompleted.savePath
        );
        assert.equal(ffmpegTrackCheck.hasVideo, true, 'MP4 içinde Video: akışı doğrulanmalı');
        assert.equal(ffmpegTrackCheck.hasAudio, true, 'MP4 içinde Audio: akışı doğrulanmalı');

        // 5) Gerçekten hiç ses izi içermeyen tekil bir video akışı (index-v1.m3u8) indirildiğinde
        // ffmpeg -i ses eksikliğini tespit etmeli ve kullanıcıya uyarı (warning) göstermeli
        const silentTask = await engine.addDownload({
          url: `${baseUrl}/hls-split/index-v1.m3u8`,
          customFileName: 'sessiz-kaynak-testi',
          streamType: 'HLS M3U8',
          quality: 'best',
        });

        const silentCompleted = await waitForStatus(engine, silentTask.id, 'completed', 35000);
        assert.equal(silentCompleted.status, 'completed');
        assert.equal(silentCompleted.hasAudio, false);
        assert.equal(silentCompleted.warning, MISSING_AUDIO_WARNING);
      } finally {
        await engine.shutdown();
      }
    }
  );

  await t.test(
    '20) Çok kanallı (-N) paralel segment indirme, (frag X/Y) ilerlemesi, evrensel <iframe> oynatıcılar ve 2 MB reklam filtresi',
    async () => {
      // 1) clampStreamConnections (1-32 arası) ve (frag X/Y) ilerleme ayrıştırıcısı
      assert.equal(clampStreamConnections(undefined), 8);
      assert.equal(clampStreamConnections(0), 8);
      assert.equal(clampStreamConnections(12), 12);
      assert.equal(clampStreamConnections(32), 32);
      assert.equal(clampStreamConnections(64), 32);

      const fragStd = parseYtDlpProgressLine(
        '[download]  45.0% of ~40.00MiB at  5.00MiB/s ETA 00:04 (frag 9/20)'
      );
      assert.equal(fragStd.percent, 45);
      assert.equal(fragStd.fragIndex, 9);
      assert.equal(fragStd.fragCount, 20);

      const fragTpl = parseYtDlpProgressLine('[TURBO_PROG]| 60.0%|6000000|10000000|NA|2097152|2|12|20');
      assert.equal(fragTpl.percent, 60);
      assert.equal(fragTpl.fragIndex, 12);
      assert.equal(fragTpl.fragCount, 20);

      // 2) Evrensel <iframe> oynatıcı yakalama (detectKnownPlayerIframe), maskeli .png/.jpg/.html ve 2 MB reklam filtresi
      const bgCode = fs.readFileSync(
        path.join(__dirname, '..', 'chrome-extension', 'background.js'),
        'utf-8'
      );
      const iframeFnMatch = bgCode.match(/function detectKnownPlayerIframe[\s\S]*?\n\}/);
      const maskedFnMatch = bgCode.match(/function matchMaskedStreamUrlPattern[\s\S]*?\n\}/);
      assert.ok(iframeFnMatch, 'detectKnownPlayerIframe fonksiyonu background.js içinde bulunmalı');
      assert.ok(maskedFnMatch, 'matchMaskedStreamUrlPattern fonksiyonu background.js içinde bulunmalı');
      assert.ok(bgCode.includes('const MIN_VIDEO_BYTES = 2 * 1024 * 1024;'));

      // eslint-disable-next-line no-new-func
      const evalHelpers = new Function(
        `
        function isHttpUrl(u) { try { const p = new URL(u); return p.protocol === 'http:' || p.protocol === 'https:'; } catch { return false; } }
        function getExtensionLower(u) { const c = (u || '').split('?')[0]; const d = c.lastIndexOf('.'); const s = c.lastIndexOf('/'); return d > s ? c.slice(d).toLowerCase() : ''; }
        const IGNORED_SEGMENT_EXTS = new Set(['.ts','.m4s','.cmfv','.cmfa','.fmp4','.aac','.vtt','.webvtt','.srt','.key','.gif','.webp','.avif','.svg','.ico','.js','.mjs','.css','.woff','.woff2','.ttf','.map','.wasm']);
        function isNoisySegmentUrl(u) { return IGNORED_SEGMENT_EXTS.has(getExtensionLower(u)); }
        ${iframeFnMatch[0]}
        ${maskedFnMatch[0]}
        return { detectKnownPlayerIframe, matchMaskedStreamUrlPattern };
      `
      )();

      const expectedPlayerUrls = [
        ['https://rumble.com/embed/v4xyz1/', 'Rumble'],
        ['https://drive.google.com/file/d/1AbCdEfGhIjK/preview', 'Google Drive'],
        ['https://docs.google.com/file/d/1AbCdEfGhIjK/preview', 'Google Docs'],
        ['https://vk.com/video_ext.php?oid=-12345&id=67890&hd=2', 'VK Video'],
        ['https://vkvideo.ru/video_ext.php?oid=-12345&id=67890', 'VK Video'],
        ['https://ok.ru/videoembed/9876543210', 'OK.ru'],
        ['https://video.sibnet.ru/shell.php?videoid=554433', 'Sibnet'],
        ['https://vidmoly.to/embed-abcdef123456.html', 'Vidmoly'],
        ['https://streamtape.com/e/xyz987654/', 'Streamtape'],
        ['https://www.dailymotion.com/embed/video/x8abcde', 'Dailymotion'],
        ['https://geo.dailymotion.com/player.html?video=x8abcde', 'Dailymotion'],
        ['https://uqload.io/embed-qwerty123.html', 'Uqload'],
        ['https://voe.sx/e/asdfgh456', 'VOE'],
      ];

      for (const [iframeUrl, expectedName] of expectedPlayerUrls) {
        const detected = evalHelpers.detectKnownPlayerIframe(iframeUrl);
        assert.ok(detected, `${iframeUrl} bilinen oynatıcı olarak yakalanmalı`);
        assert.equal(detected.playerName, expectedName);
        assert.equal(detected.type, 'OYNATICI (yt-dlp)');
        assert.equal(isKnownVideoEmbedHost(iframeUrl), true, `${iframeUrl} streamEngine tarafından da tanınmalı`);
      }

      // Maskelenmiş .png / .jpg / .html / chunklist / /dash/ yolları yakalanmalı
      assert.equal(evalHelpers.matchMaskedStreamUrlPattern('https://vip.cdn.com/hls/v1/master.png'), 'MANIFEST');
      assert.equal(evalHelpers.matchMaskedStreamUrlPattern('https://vip.cdn.com/stream/playlist.jpg'), 'MANIFEST');
      assert.equal(evalHelpers.matchMaskedStreamUrlPattern('https://vip.cdn.com/live/chunklist_b1200.html'), 'MANIFEST');
      assert.equal(evalHelpers.matchMaskedStreamUrlPattern('https://vip.cdn.com/dash/manifest'), 'MANIFEST');
      assert.equal(evalHelpers.matchMaskedStreamUrlPattern('https://site.com/assets/logo.png'), null);

      // 3) Oynatıcı bazlı URL normalizasyonu, Google Drive çerez yayılımı ve temiz <Bölüm Adı>.mp4 adlandırması
      assert.equal(
        normalizeEmbedFrameUrl('https://docs.google.com/file/d/1AbCdEfGhIjK/preview'),
        'https://drive.google.com/file/d/1AbCdEfGhIjK/view'
      );
      const driveCookies = buildNetscapeCookiesContent({
        rawCookieHeader: 'SID=drive_sid_1; NID=drive_nid_2',
        candidateUrls: ['https://drive.google.com/file/d/1AbCdEfGhIjK/view'],
      });
      assert.ok(driveCookies.includes('.drive.google.com\tTRUE'));
      assert.ok(driveCookies.includes('.google.com\tTRUE'));

      let bridged = null;
      const bridge = new BrowserBridgeServer({
        portStart: 17895,
        portEnd: 17899,
        onEnqueue: async (p) => {
          bridged = p;
          return { mode: 'modal-opened' };
        },
      });

      const engine = new DownloadEngine({ storageDir, defaultDownloadDir: downloadDir });
      try {
        const port = await bridge.start();
        const res = await fetch(`http://127.0.0.1:${port}/enqueue`, {
          method: 'POST',
          headers: {
            Origin: 'chrome-extension://abcdefghijklmnop',
            'Content-Type': 'application/json',
            'X-TurboIDM-Token': DEFAULT_BRIDGE_TOKEN,
          },
          body: JSON.stringify({
            url: 'https://video.sibnet.ru/shell.php?videoid=554433',
            frameUrl: 'https://video.sibnet.ru/shell.php?videoid=554433',
            pageUrl: 'https://anime-izle.ornek.com/bleach-bolum-24',
            pageTitle: 'Bleach TYBW 24. Bölüm - Dailymotion',
            filename: 'shell.php',
            streamType: 'OYNATICI (yt-dlp)',
          }),
        });
        assert.equal(res.status, 200);
        assert.equal(bridged.filename, 'Bleach TYBW 24. Bölüm.mp4');
        assert.equal(bridged.streamType, 'HLS');

        // 4) -N <connections> (ör. 12 eşzamanlı kanal) ile gerçek HLS akış indirmesi ve çoklu kanal doluluk durumu
        const added = await engine.addDownload({
          url: `${baseUrl}/vip/hls/master.txt`,
          customFileName: 'cok-kanalli-bolum.mp4',
          streamType: 'HLS M3U8',
          quality: '480p',
          connections: 12,
        });
        assert.equal(added.partsCount, 12);
        assert.equal(added.connections, 12);

        const completed = await waitForStatus(engine, added.id, 'completed', 35000);
        assert.equal(completed.status, 'completed');
        assert.equal(completed.partsCount, 12);
        assert.equal(completed.chunks.length, 12, 'İndirme kartında 12 eşzamanlı kanal segmenti bulunmalı');
        assert.equal(
          completed.chunks.every((c) => c.completed && c.downloaded === 100),
          true,
          'Tamamlandığında tüm eşzamanlı kanallar %100 dolu olmalı'
        );
      } finally {
        await bridge.stop();
        await engine.shutdown();
      }
    }
  );

  await t.test(
    '21) Kuyruk Yönetimi (maxConcurrentDownloads, sıra değiştirme, Hemen Başlat, kapatma tetikleme) ve geçici ağ hatası yeniden deneme',
    async () => {
      assert.equal(clampMaxConcurrentDownloads(undefined), 2);
      assert.equal(clampMaxConcurrentDownloads(0), 2);
      assert.equal(clampMaxConcurrentDownloads(4), 4);
      assert.equal(clampMaxConcurrentDownloads(9), 5);

      assert.equal(isTransientNetworkError(new Error('Sunucu hatası: HTTP 503')), true);
      assert.equal(isTransientNetworkError(new Error('Parça 1 bağlantısı erken kesildi')), true);
      assert.equal(isTransientNetworkError(new Error('Sunucu hatası: HTTP 403')), false);

      const queueStorageDir = path.join(testRoot, 'storage-queue');
      const engine = new DownloadEngine({
        storageDir: queueStorageDir,
        defaultDownloadDir: downloadDir,
        retryDelayMs: 120, // Test hızı için 120ms (varsayılan 5000ms de aşağıda doğrulanır)
        maxRetries: 2,
      });

      const defaultEngineCheck = new DownloadEngine({
        storageDir: path.join(testRoot, 'storage-defaults'),
        defaultDownloadDir: downloadDir,
      });
      assert.equal(defaultEngineCheck.retryDelayMs, 5000, 'Varsayılan yeniden deneme aralığı 5 saniye (5000ms) olmalı');
      assert.equal(defaultEngineCheck.maxRetries, 2, 'Varsayılan yeniden deneme sayısı 2 olmalı');
      assert.equal(defaultEngineCheck.getSettings().maxConcurrentDownloads, 2);
      await defaultEngineCheck.shutdown();

      let shutdownTriggeredCount = 0;
      engine.on('queue-shutdown-triggered', () => {
        shutdownTriggeredCount += 1;
      });

      try {
        // 1) maxConcurrentDownloads = 1 iken 3 indirme eklendiğinde 1 aktif, 2 queued olmalı
        engine.updateSettings({ maxConcurrentDownloads: 1, shutdownOnComplete: true });

        const taskA = await engine.addDownload({
          url: `${baseUrl}/range-video-qA.mp4?throttle=1`,
          customFileName: 'kuyruk-A.mp4',
          partsCount: 4,
        });
        const taskB = await engine.addDownload({
          url: `${baseUrl}/single-doc.pdf`,
          customFileName: 'kuyruk-B.pdf',
        });
        const taskC = await engine.addDownload({
          url: `${baseUrl}/single-doc.pdf`,
          customFileName: 'kuyruk-C.pdf',
        });

        assert.notEqual(taskA.status, 'queued', 'İlk görev hemen başlamalı');
        assert.equal(taskB.status, 'queued');
        assert.equal(taskB.queuePosition, 1);
        assert.equal(taskC.status, 'queued');
        assert.equal(taskC.queuePosition, 2);

        // 2) Kuyruk sırasını değiştir: C'yi yukarı taşı -> C #1, B #2 olmalı
        engine.moveQueueItem(taskC.id, 'up');
        assert.equal(engine.getDownload(taskC.id).queuePosition, 1);
        assert.equal(engine.getDownload(taskB.id).queuePosition, 2);

        // 3) Aktif A görevini duraklat -> sıradaki ilk görev olan C otomatik başlamalı ve tamamlanmalı!
        await waitForStatus(engine, taskA.id, 'downloading', 8000);
        await engine.pauseDownload(taskA.id);

        const doneC = await waitForStatus(engine, taskC.id, 'completed', 10000);
        assert.equal(doneC.status, 'completed');

        // C bittiğinde sıradaki B de otomatik başlayıp tamamlanmalı!
        const doneB = await waitForStatus(engine, taskB.id, 'completed', 10000);
        assert.equal(doneB.status, 'completed');

        // Slot finally bloğunun kuyruk sonu kontrolünü çalıştırması için bir mikro-tik bekle
        await new Promise((r) => setImmediate(r));

        // Kuyruk tamamen bittiği ve en az 1 görev tamamlandığı için kapatma olayı tetiklenmiş olmalı
        assert.equal(shutdownTriggeredCount, 1, 'Kuyruk bitince kapatma olayı 1 kez tetiklenmeli');
        assert.equal(
          engine.getSettings().shutdownOnComplete,
          false,
          'Kapatma tetiklendikten sonra onay kutusu otomatik sıfırlanmalı'
        );

        // 4) Hemen Başlat (startNowDownload): limit doluyken bile kuyruktaki görevi anında başlatmalı
        await engine.cancelDownload(taskA.id);
        const slowHold = await engine.addDownload({
          url: `${baseUrl}/range-video-hold.mp4?throttle=1`,
          customFileName: 'tutucu.mp4',
          partsCount: 4,
        });
        const queuedUrgent = await engine.addDownload({
          url: `${baseUrl}/single-doc.pdf`,
          customFileName: 'acil-baslat.pdf',
        });
        assert.equal(queuedUrgent.status, 'queued');

        await engine.startNowDownload(queuedUrgent.id);
        const urgentDone = await waitForStatus(engine, queuedUrgent.id, 'completed', 10000);
        assert.equal(urgentDone.status, 'completed');
        await engine.cancelDownload(slowHold.id);

        // 5) Geçici ağ hatasında (503) error yapmadan 2 kez otomatik yeniden deneyip başarılı olmalı
        flakyTransientAttempts = 0;
        const flakyTask = await engine.addDownload({
          url: `${baseUrl}/flaky-transient.pdf`,
          customFileName: 'gecici-hata-kurtarma.pdf',
          partsCount: 1,
        });
        const flakyDone = await waitForStatus(engine, flakyTask.id, 'completed', 10000);
        assert.equal(flakyDone.status, 'completed');
        assert.equal(flakyDone.retryCount, 2, '2 geçici hatadan sonra 3. denemede tamamlanmalı');
        assert.equal(sha256(flakyDone.savePath), singleExpectedHash);

        // 6) Sürekli hata veren uç noktada en fazla 2 kez yeniden deneyip (toplam 3 istek) error durumuna geçmeli
        always503Attempts = 0;
        const failTask = await engine.addDownload({
          url: `${baseUrl}/always-503.pdf`,
          customFileName: 'kalici-503.pdf',
          partsCount: 1,
        });
        const failedFinal = await waitForStatus(engine, failTask.id, 'error', 10000);
        assert.equal(failedFinal.status, 'error');
        assert.equal(failedFinal.retryCount, 2);
        assert.equal(always503Attempts, 3, '1 ilk deneme + 2 yeniden deneme = toplam 3 istek atılmalı');
      } finally {
        await engine.shutdown();
      }
    }
  );

  await t.test(
    '22) Global Hız Sınırı (HTTP çok parçalı akış throttler ve yt-dlp aktif görev başına --limit-rate)',
    async () => {
      // 1) yt-dlp --limit-rate biçimlendirme doğrulaması
      assert.equal(formatYtDlpRateLimit(0), null);
      assert.equal(formatYtDlpRateLimit(5 * 1024 * 1024), '5120K');

      const speedStorageDir = path.join(testRoot, 'storage-speed');
      const engine = new DownloadEngine({
        storageDir: speedStorageDir,
        defaultDownloadDir: downloadDir,
      });

      try {
        // 2) HTTP 8 parçalı indirmede speedLimitMBps = 1 (1 MB/s) ile 512 KB indirme ~450-550ms sürmeli ve bütünlük korunmalı
        engine.updateSettings({ speedLimitMBps: 1, maxConcurrentDownloads: 2 });
        const t0 = Date.now();
        const throttledTask = await engine.addDownload({
          url: `${baseUrl}/range-video.mp4`,
          customFileName: 'hiz-sinirli-video.mp4',
          partsCount: 8,
        });
        const completed = await waitForStatus(engine, throttledTask.id, 'completed', 15000);
        const elapsedMs = Date.now() - t0;

        assert.equal(completed.status, 'completed');
        assert.equal(
          sha256(completed.savePath),
          rangeExpectedHash,
          'Hız sınırlayıcı altında birleştirilen 8 parçalı dosyanın SHA-256 özeti bozulmamalı'
        );
        assert.ok(
          elapsedMs >= 380,
          `512 KB dosya 1 MB/s hız sınırıyla en az ~380ms sürmeliydi (Süren: ${elapsedMs}ms)`
        );

        // 3) yt-dlp akışlarında toplam hız sınırı aktif görev sayısına bölünerek --limit-rate olarak geçilmeli
        engine.updateSettings({ speedLimitMBps: 10, maxConcurrentDownloads: 4 });
        engine.runningSlotIds.add('mock-slot-1');
        engine.runningSlotIds.add('mock-slot-2');
        const perTaskBps = engine._getPerTaskStreamRateLimitBps();
        assert.equal(perTaskBps, 5 * 1024 * 1024, '10 MB/s sınır 2 aktif göreve 5 MB/s olarak bölünmeli');
        assert.equal(formatYtDlpRateLimit(perTaskBps), '5120K');
        engine.runningSlotIds.delete('mock-slot-1');
        engine.runningSlotIds.delete('mock-slot-2');
      } finally {
        await engine.shutdown();
      }
    }
  );

  await t.test(
    '23) Sistem Tepsisi (Tray PNG ikonu, toplu duraklat/devam ettir, tek örnek kilidi ve gizli pencerenin /enqueue ile öne gelmesi)',
    async () => {
      // 1) Harici dosya eksikliğine dayanıklı gömülü PNG ikon üretimi doğrulaması
      const pngBuf = buildTrayPngBuffer(32);
      assert.ok(Buffer.isBuffer(pngBuf) && pngBuf.length > 100);
      assert.deepEqual(
        [...pngBuf.subarray(0, 8)],
        [137, 80, 78, 71, 13, 10, 26, 10],
        'Geçerli PNG imzası üretilmeli'
      );
      assert.equal(pngBuf.subarray(12, 16).toString('ascii'), 'IHDR');
      assert.equal(pngBuf.readUInt32BE(16), 32, 'Genişlik 32px olmalı');
      assert.equal(pngBuf.readUInt32BE(20), 32, 'Yükseklik 32px olmalı');
      assert.equal(pngBuf.subarray(pngBuf.length - 8, pngBuf.length - 4).toString('ascii'), 'IEND');

      // Harici ikonların hiçbiri okunamasa bile createFromBuffer yedeği çalışmalı
      let usedBufferFallback = false;
      const mockNativeImageApi = {
        createFromPath: () => ({ isEmpty: () => true }),
        createFromBuffer: (buf) => {
          usedBufferFallback = Buffer.isBuffer(buf) && buf.length > 100;
          return {
            isEmpty: () => false,
            resize: ({ width, height }) => ({ width, height, isEmpty: () => false }),
          };
        },
      };
      const fallbackImg = createTrayNativeImage(mockNativeImageApi, 24);
      assert.equal(usedBufferFallback, true, 'Harici ikon yokken gömülü PNG tamponu kullanılmalı');
      assert.equal(fallbackImg.isEmpty(), false);

      // 2) Tepsi menüsü toplu kontrolü: pauseAllDownloads() ve resumeAllDownloads()
      const trayStorageDir = path.join(testRoot, 'storage-tray');
      const engine = new DownloadEngine({
        storageDir: trayStorageDir,
        defaultDownloadDir: downloadDir,
      });

      try {
        engine.updateSettings({ maxConcurrentDownloads: 1 });

        const d1 = await engine.addDownload({
          url: `${baseUrl}/range-video-tray1.mp4?throttle=1`,
          customFileName: 'tepsi-1.mp4',
          partsCount: 4,
        });
        const d2 = await engine.addDownload({
          url: `${baseUrl}/single-doc.pdf`,
          customFileName: 'tepsi-2.pdf',
        });
        const d3 = await engine.addDownload({
          url: `${baseUrl}/single-doc.pdf`,
          customFileName: 'tepsi-3.pdf',
        });

        await waitForStatus(engine, d1.id, 'downloading', 8000);
        assert.equal(engine.getDownload(d2.id).status, 'queued');
        assert.equal(engine.getDownload(d3.id).status, 'queued');

        // Aktif ve kuyruktaki tüm görevleri tek tıkla duraklat (kuyruktakiler yanlışlıkla başlamamalı!)
        const pausedList = await engine.pauseAllDownloads();
        assert.equal(pausedList.length, 3);
        assert.equal(pausedList.every((it) => it.status === 'paused'), true);
        assert.equal(engine.getDownload(d1.id).status, 'paused');
        assert.equal(engine.getDownload(d2.id).status, 'paused');
        assert.equal(engine.getDownload(d3.id).status, 'paused');

        // Tümünü Devam Ettir: sıra korunarak kuyruğa alınıp tamamlanmalı
        const resumedList = await engine.resumeAllDownloads();
        assert.equal(resumedList.length, 3);

        const [done1, done2, done3] = await Promise.all([
          waitForStatus(engine, d1.id, 'completed', 15000),
          waitForStatus(engine, d2.id, 'completed', 15000),
          waitForStatus(engine, d3.id, 'completed', 15000),
        ]);
        assert.equal(done1.status, 'completed');
        assert.equal(done2.status, 'completed');
        assert.equal(done3.status, 'completed');
      } finally {
        await engine.shutdown();
      }

      // 3) main.js yapısal doğrulaması ve gizli pencerenin Chrome köprüsü POST /enqueue isteğinde ekrana gelmesi
      const mainSource = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf-8');
      assert.ok(mainSource.includes('TurboIDM - Arka Planda Aktif'));
      assert.ok(mainSource.includes("TurboIDM'yi Göster"));
      assert.ok(mainSource.includes('Yeni URL Ekle'));
      assert.ok(mainSource.includes('Aktif İndirmeleri Duraklat'));
      assert.ok(mainSource.includes('Tümünü Devam Ettir'));
      assert.ok(mainSource.includes('Tamamen Çıkış Yap (Quit)'));
      assert.ok(mainSource.includes('app.requestSingleInstanceLock()'));
      assert.ok(mainSource.includes("app.on('second-instance'"));
      assert.equal(
        mainSource.includes('displayBalloon'),
        false,
        'Sistem tepsisine küçültülürken balon bildirimi çıkmamalı (sessiz tepsi)'
      );
      assert.equal(
        mainSource.includes('new Notification'),
        false,
        'Sistem tepsisine gizlenirken masaüstü Notification çıkmamalı'
      );
      assert.ok(mainSource.includes('event.preventDefault()') && mainSource.includes('mainWindow.hide()'));

      // Gizlenmiş (hide) ve simge durumuna küçülmüş (minimized) pencerenin POST /enqueue ile show/restore/focus çağrısı simülasyonu
      const winCalls = [];
      const hiddenMockWindow = {
        hidden: true,
        minimized: true,
        isDestroyed: () => false,
        isMinimized: function () {
          return this.minimized;
        },
        hide: function () {
          this.hidden = true;
          winCalls.push('hide');
        },
        restore: function () {
          this.minimized = false;
          winCalls.push('restore');
        },
        show: function () {
          this.hidden = false;
          winCalls.push('show');
        },
        focus: function () {
          winCalls.push('focus');
        },
      };

      const bridge = new BrowserBridgeServer({
        portStart: 17895,
        portEnd: 17899,
        onEnqueue: async () => {
          if (hiddenMockWindow.isMinimized()) hiddenMockWindow.restore();
          hiddenMockWindow.show();
          hiddenMockWindow.focus();
          return { mode: 'modal-opened' };
        },
      });

      try {
        const port = await bridge.start();
        const res = await fetch(`http://127.0.0.1:${port}/enqueue`, {
          method: 'POST',
          headers: {
            Origin: 'chrome-extension://abcdefghijklmnop',
            'Content-Type': 'application/json',
            'X-TurboIDM-Token': DEFAULT_BRIDGE_TOKEN,
          },
          body: JSON.stringify({
            url: `${baseUrl}/single-doc.pdf`,
            filename: 'tepsiden-uyan.pdf',
          }),
        });
        assert.equal(res.status, 200);
        assert.equal(hiddenMockWindow.hidden, false);
        assert.equal(hiddenMockWindow.minimized, false);
        assert.deepEqual(winCalls, ['restore', 'show', 'focus']);
      } finally {
        await bridge.stop();
      }
    }
  );

  await t.test(
    '24) Video Oynatıcı Üstü Shadow DOM Kayan Buton ve 540x330 Kompakt İndirme Dosya Bilgisi (Şimdi/Sonra İndir & Kategori)',
    async () => {
      // 1) Chrome eklentisi content.js ve background.js kayan buton & media_tab_<tabId> aktarım doğrulaması
      const contentJs = fs.readFileSync(
        path.join(__dirname, '..', 'chrome-extension', 'content.js'),
        'utf-8'
      );
      const bgJs = fs.readFileSync(
        path.join(__dirname, '..', 'chrome-extension', 'background.js'),
        'utf-8'
      );

      assert.ok(contentJs.includes('MIN_PLAYER_WIDTH = 250'));
      assert.ok(contentJs.includes('MIN_PLAYER_HEIGHT = 150'));
      assert.ok(contentJs.includes('MutationObserver'));
      assert.ok(contentJs.includes('ResizeObserver'));
      assert.ok(contentJs.includes("attachShadow({ mode: 'open' })"));
      assert.ok(contentJs.includes('Bu video dosyasını indir'));
      assert.ok(contentJs.includes('▼') && contentJs.includes('×'));
      assert.ok(contentJs.includes('GET_MY_TAB_MEDIA'));
      assert.ok(contentJs.includes('TURBOIDM_TAB_MEDIA_UPDATED'));
      assert.ok(contentJs.includes('choices.length === 1'));

      assert.ok(bgJs.includes('GET_MY_TAB_MEDIA'));
      assert.ok(bgJs.includes('TURBOIDM_TAB_MEDIA_UPDATED'));

      // 2) main.js ve App.jsx üzerinde 540x330 bağımsız 'İndirme Dosya Bilgisi' penceresi doğrulaması
      const mainJs = fs.readFileSync(
        path.join(__dirname, '..', 'electron', 'main.js'),
        'utf-8'
      );
      const appJsx = fs.readFileSync(
        path.join(__dirname, '..', 'src', 'App.jsx'),
        'utf-8'
      );

      assert.ok(mainJs.includes('openFileInfoWindow(payload)'));
      assert.ok(mainJs.includes('width: 540'));
      assert.ok(mainJs.includes('height: 330'));
      assert.ok(mainJs.includes('alwaysOnTop: true'));
      assert.ok(mainJs.includes('frame: false'));
      assert.ok(mainJs.includes("mode: 'file-info-opened'"));

      assert.ok(appJsx.includes('DownloadFileInfoWindow'));
      assert.ok(appJsx.includes('Şimdi İndir'));
      assert.ok(appJsx.includes('Sonra İndir'));
      assert.ok(appJsx.includes('Farklı Kaydet:'));

      // 3) Sonra İndir (startLater: true -> boş slotta bile queued kalmalı) ve Kategori (category) koruma testi
      const fileInfoStorageDir = path.join(testRoot, 'storage-file-info');
      const engine = new DownloadEngine({
        storageDir: fileInfoStorageDir,
        defaultDownloadDir: downloadDir,
      });

      try {
        engine.updateSettings({ maxConcurrentDownloads: 3 });

        // Hiç aktif indirme yokken bile 'Sonra İndir' (startLater: true) görevi doğrudan 'queued' durumuna eklemeli
        const laterItem = await engine.addDownload({
          url: `${baseUrl}/single-doc.pdf`,
          customFileName: 'sonra-indirilecek-belge.pdf',
          category: 'compressed', // Kullanıcı kategoriyi manuel değiştirdiyse korunmalı
          startLater: true,
        });

        assert.equal(laterItem.status, 'queued', 'Sonra İndir görevi boş slotta bile Kuyrukta (queued) kalmalı');
        assert.equal(laterItem.queuePosition, 1);
        assert.equal(laterItem.category, 'compressed', 'Kullanıcının seçtiği kategori korunmalı');

        // 150ms beklediğimizde bile kendi kendine başlamamalı
        await new Promise((r) => setTimeout(r, 150));
        assert.equal(engine.getDownload(laterItem.id).status, 'queued');

        // 'Şimdi İndir' (startLater: false) ise hemen başlamalı ve seçilen 'other' (Genel) kategorisini korumalı
        const nowItem = await engine.addDownload({
          url: `${baseUrl}/range-video.mp4`,
          customFileName: 'hemen-inen-dosya.mp4',
          category: 'other',
          partsCount: 4,
          startLater: false,
        });

        const completedNow = await waitForStatus(engine, nowItem.id, 'completed', 10000);
        assert.equal(completedNow.status, 'completed');
        assert.equal(
          completedNow.category,
          'other',
          'Şimdi İndir tamamlandığında da seçilen Genel (other) kategorisi korunmalı'
        );

        // Kuyrukta bekleyen Sonra İndir görevi de Hemen Başlat / Kuyruk ilerlemesiyle tamamlandığında kategorisini korumalı
        await engine.startNowDownload(laterItem.id);
        const completedLater = await waitForStatus(engine, laterItem.id, 'completed', 10000);
        assert.equal(completedLater.status, 'completed');
        assert.equal(completedLater.category, 'compressed');
      } finally {
        await engine.shutdown();
      }
    }
  );

  await t.test(
    '25) İndirme Adresini Yenile (403/410 hatalı görevde POST /enqueue ile URL+Cookie+Referer yenileyip kaldığı bayttan devam etme)',
    async () => {
      let v1Expired = false;
      const observedV2Ranges = [];

      const refreshMediaServer = http.createServer((req, res) => {
        const parsed = new URL(req.url, 'http://127.0.0.1');
        const token = parsed.searchParams.get('token');

        if (token === 'v1') {
          if (v1Expired) {
            res.writeHead(403, { 'Content-Type': 'text/plain' });
            res.end('403 Forbidden - Link Expired');
            return;
          }
          if (req.method === 'HEAD') {
            res.writeHead(200, {
              'Content-Type': 'video/mp4',
              'Content-Length': rangePayload.length,
              'Accept-Ranges': 'bytes',
            });
            res.end();
            return;
          }

          const rangeHeader = req.headers.range;
          let start = 0;
          let end = rangePayload.length - 1;
          if (rangeHeader) {
            const m = rangeHeader.match(/bytes=(\d+)-(\d*)/);
            if (m) {
              start = parseInt(m[1], 10);
              end = m[2] ? parseInt(m[2], 10) : end;
            }
          }
          const slice = rangePayload.subarray(start, end + 1);
          res.writeHead(rangeHeader ? 206 : 200, {
            'Content-Type': 'video/mp4',
            'Content-Length': slice.length,
            'Accept-Ranges': 'bytes',
            ...(rangeHeader ? { 'Content-Range': `bytes ${start}-${end}/${rangePayload.length}` } : {}),
          });

          // Duraklatılabilmesi için ilk 32 KB'ı hemen gönderip kalanını yavaşlat
          const firstChunk = slice.subarray(0, Math.min(32768, slice.length));
          res.write(firstChunk);
          const timer = setTimeout(() => {
            if (!res.destroyed) res.end(slice.subarray(firstChunk.length));
          }, 2500);
          res.on('close', () => clearTimeout(timer));
          return;
        }

        if (token === 'v2') {
          // Yenilenmiş bağlantıda yeni Cookie, Referer ve User-Agent başlıklarının iletildiğini doğrula
          if (
            !String(req.headers.cookie || '').includes('refreshed_token=v2_valid') ||
            req.headers.referer !== 'https://kaynak-site.ornek.com/bolum-42' ||
            req.headers['user-agent'] !== 'RefreshedBrowser/132.0'
          ) {
            res.writeHead(401, { 'Content-Type': 'text/plain' });
            res.end('401 Unauthorized - Missing refreshed headers');
            return;
          }

          if (req.headers.range) {
            observedV2Ranges.push(req.headers.range);
          }

          const rangeHeader = req.headers.range;
          let start = 0;
          let end = rangePayload.length - 1;
          if (rangeHeader) {
            const m = rangeHeader.match(/bytes=(\d+)-(\d*)/);
            if (m) {
              start = parseInt(m[1], 10);
              end = m[2] ? parseInt(m[2], 10) : end;
            }
          }
          const slice = rangePayload.subarray(start, end + 1);
          res.writeHead(rangeHeader ? 206 : 200, {
            'Content-Type': 'video/mp4',
            'Content-Length': slice.length,
            'Accept-Ranges': 'bytes',
            ...(rangeHeader ? { 'Content-Range': `bytes ${start}-${end}/${rangePayload.length}` } : {}),
          });
          res.end(slice);
          return;
        }

        res.writeHead(410, { 'Content-Type': 'text/plain' });
        res.end('410 Gone');
      });

      await new Promise((resolve) => refreshMediaServer.listen(0, '127.0.0.1', resolve));
      const refreshServerPort = refreshMediaServer.address().port;
      const refreshBaseUrl = `http://127.0.0.1:${refreshServerPort}`;

      const refreshStorageDir = path.join(testRoot, 'storage-refresh-link');
      const engine = new DownloadEngine({
        storageDir: refreshStorageDir,
        defaultDownloadDir: downloadDir,
      });

      let unexpectedNewCardCount = 0;
      const bridge = new BrowserBridgeServer({
        portStart: 17895,
        portEnd: 17899,
        getSettings: () => engine.getSettings(),
        getPendingRefreshTaskId: () => engine.getPendingRefreshTaskId(),
        onRefreshAddress: async (taskId, payload) => {
          const updated = await engine.completeRefreshAddress(payload, taskId);
          return updated ? { downloadId: updated.id } : null;
        },
        onEnqueue: async () => {
          unexpectedNewCardCount += 1;
          return { mode: 'file-info-opened' };
        },
      });

      try {
        // 1) pageUrl yoksa ana domain yedeğini doğrula
        assert.equal(
          engine.resolveRefreshPageUrl({
            url: 'https://cdn.ornek-sunucu.com/arsiv/paket.zip?sig=old',
            requestHeaders: {},
          }),
          'https://cdn.ornek-sunucu.com/'
        );

        // 2) token=v1 ile 4 parçalı indirme başlat, kısmi bayt indikten sonra duraklat
        const added = await engine.addDownload({
          url: `${refreshBaseUrl}/bolum-42.mp4?token=v1`,
          pageUrl: 'https://kaynak-site.ornek.com/bolum-42',
          customFileName: 'adres-yenileme-testi.mp4',
          partsCount: 4,
        });

        await waitForStatus(engine, added.id, 'downloading', 8000);
        await new Promise((r) => setTimeout(r, 180));
        const pausedSnap = await engine.pauseDownload(added.id);
        assert.equal(pausedSnap.status, 'paused');
        assert.ok(
          pausedSnap.downloadedBytes >= 65536,
          `Kısmi parça baytları diske yazılmış olmalı (İnen: ${pausedSnap.downloadedBytes})`
        );
        const partialBytesBeforeExpire = pausedSnap.downloadedBytes;

        // 3) Bağlantının süresini doldur (403 Forbidden) -> Devam Et denendiğinde görev 'error' olmalı ama kısmi baytlar korunmalı
        v1Expired = true;
        await engine.resumeDownload(added.id);
        const erroredSnap = await waitForStatus(engine, added.id, 'error', 8000);
        assert.equal(erroredSnap.status, 'error');
        assert.ok(erroredSnap.error.includes('403'));
        assert.equal(erroredSnap.downloadedBytes, partialBytesBeforeExpire);

        // 4) İptal ve yeniden başlatma dahil Bekleyen Yenileme Modu (beginRefreshAddress) doğrulaması
        const refreshState1 = await engine.beginRefreshAddress(added.id);
        assert.equal(engine.getPendingRefreshTaskId(), added.id);
        assert.equal(refreshState1.targetPageUrl, 'https://kaynak-site.ornek.com/bolum-42');
        assert.equal(
          refreshState1.message,
          'Yeni bağlantı bekleniyor: Kaynak sayfa tarayıcıda açılıyor...'
        );

        engine.cancelRefreshAddress();
        assert.equal(engine.getPendingRefreshTaskId(), null);

        await engine.beginRefreshAddress(added.id);
        assert.equal(engine.getPendingRefreshTaskId(), added.id);

        // 5) Köprüye (POST /enqueue) yeni bağlantı geldiğinde yeni kart oluşturmadan mevcut görevi güncelleyip kaldığı bayttan tamamlamalı!
        const bridgePort = await bridge.start();
        const enqueueRes = await fetch(`http://127.0.0.1:${bridgePort}/enqueue`, {
          method: 'POST',
          headers: {
            Origin: 'chrome-extension://abcdefghijklmnop',
            'Content-Type': 'application/json',
            'X-TurboIDM-Token': DEFAULT_BRIDGE_TOKEN,
          },
          body: JSON.stringify({
            url: `${refreshBaseUrl}/bolum-42.mp4?token=v2`,
            pageUrl: 'https://kaynak-site.ornek.com/bolum-42',
            referrer: 'https://kaynak-site.ornek.com/bolum-42',
            userAgent: 'RefreshedBrowser/132.0',
            cookies: 'refreshed_token=v2_valid',
            filename: 'bolum-42.mp4',
          }),
        });
        assert.equal(enqueueRes.status, 200);
        const enqueueBody = await enqueueRes.json();
        assert.equal(enqueueBody.mode, 'refreshed');
        assert.equal(enqueueBody.refreshedTaskId, added.id);
        assert.equal(unexpectedNewCardCount, 0, 'Yeni kart / pencere kesinlikle açılmamalı');
        assert.equal(engine.getDownloads().length, 1, 'İndirme listesinde tek görev kalmalı');
        assert.equal(engine.getPendingRefreshTaskId(), null, 'pendingRefreshTaskId sıfırlanmış olmalı');

        const completed = await waitForStatus(engine, added.id, 'completed', 10000);
        assert.equal(completed.status, 'completed');
        assert.equal(completed.url, `${refreshBaseUrl}/bolum-42.mp4?token=v2`);
        assert.equal(
          sha256(completed.savePath),
          rangeExpectedHash,
          'Kısmi .tmp parçaları üzerine yeni bağlantıyla tamamlanan dosyanın SHA-256 özeti birebir eşleşmeli'
        );

        // İlk parçanın 0'dan değil, kaldığı bayttan (örn. bytes=32768-131071) devam ettiğini doğrula
        assert.equal(
          observedV2Ranges.some((r) => /^bytes=32768-/.test(r)),
          true,
          `Yeni bağlantıya sıfırdan değil kaldığı bayttan Range isteği atılmalı (Gözlenen: ${JSON.stringify(observedV2Ranges)})`
        );
      } finally {
        await bridge.stop();
        await engine.shutdown();
        refreshMediaServer.closeAllConnections?.();
        await new Promise((resolve) => refreshMediaServer.close(resolve));
      }
    }
  );

  await t.test(
    '26) Kategori Bazlı Otomatik Klasörleme (6 varsayılan alt klasör, Sadece Ses -> Müzik, özel klasör & yolu hatırla kalıcılığı)',
    async () => {
      // 1) Varsayılan alt klasör eşlemeleri ve uzantı/akış kuralları doğrulaması
      assert.deepEqual(DEFAULT_CATEGORY_SUBFOLDERS, {
        video: 'Videolar-TIDM',
        music: 'Müzik-TIDM',
        compressed: 'Sıkıştırılmış-TIDM',
        document: 'Belgeler-TIDM',
        program: 'Programlar-TIDM',
        other: 'Genel-TIDM',
      });

      assert.equal(resolveStreamCategory('best'), 'video');
      assert.equal(resolveStreamCategory('1080p'), 'video');
      assert.equal(resolveStreamCategory('audio'), 'music');

      assert.equal(detectCategory('film.mkv'), 'video');
      assert.equal(detectCategory('klibim.webm'), 'video');
      assert.equal(detectCategory('master.m3u8', '', 'HLS', '720p'), 'video');
      assert.equal(detectCategory('master.m3u8', '', 'HLS', 'audio'), 'music');
      assert.equal(detectCategory('sarki.mp3'), 'music');
      assert.equal(detectCategory('kayit.flac'), 'music');
      assert.equal(detectCategory('podcast.m4a'), 'music');
      assert.equal(detectCategory('yedek.7z'), 'compressed');
      assert.equal(detectCategory('arsiv.rar'), 'compressed');
      assert.equal(detectCategory('rapor.docx'), 'document');
      assert.equal(detectCategory('tablo.xlsx'), 'document');
      assert.equal(detectCategory('kitap.epub'), 'document');
      assert.equal(detectCategory('kurulum.exe'), 'program');
      assert.equal(detectCategory('paket.msi'), 'program');
      assert.equal(detectCategory('sistem.iso'), 'program');
      assert.equal(detectCategory('uygulama.apk'), 'program');
      assert.equal(detectCategory('veri.bin'), 'other');

      const catStorageDir = path.join(testRoot, 'storage-categories');
      const catRootDownloadDir = path.join(testRoot, 'CatDownloads');
      const customProgramDir = path.join(testRoot, 'OzelProgramlarDizini');
      const rememberedMusicDir = path.join(testRoot, 'HatirlananMuzikDizini');

      const engine1 = new DownloadEngine({
        storageDir: catStorageDir,
        defaultDownloadDir: catRootDownloadDir,
      });

      try {
        // 2) getCategorySettings varsayılan yolları ...\TurboIDM\<AltKlasör> olarak döndürmeli
        const initialCatSettings = engine1.getCategorySettings();
        assert.equal(initialCatSettings.pathsByCategory.video, path.join(catRootDownloadDir, 'Videolar-TIDM'));
        assert.equal(initialCatSettings.pathsByCategory.music, path.join(catRootDownloadDir, 'Müzik-TIDM'));
        assert.equal(
          initialCatSettings.pathsByCategory.compressed,
          path.join(catRootDownloadDir, 'Sıkıştırılmış-TIDM')
        );
        assert.equal(initialCatSettings.pathsByCategory.document, path.join(catRootDownloadDir, 'Belgeler-TIDM'));
        assert.equal(initialCatSettings.pathsByCategory.program, path.join(catRootDownloadDir, 'Programlar-TIDM'));
        assert.equal(initialCatSettings.pathsByCategory.other, path.join(catRootDownloadDir, 'Genel-TIDM'));

        // 3) Yeni indirmeler ilgili alt klasörü diskte otomatik oluşturup (mkdirSync recursive) içine kaydetmeli
        const videoTask = await engine1.addDownload({
          url: `${baseUrl}/range-video.mp4`,
          customFileName: 'otomatik-video.mp4',
          partsCount: 4,
        });
        const docTask = await engine1.addDownload({
          url: `${baseUrl}/single-doc.pdf`,
          customFileName: 'otomatik-belge.pdf',
        });

        const [doneVideo, doneDoc] = await Promise.all([
          waitForStatus(engine1, videoTask.id, 'completed', 10000),
          waitForStatus(engine1, docTask.id, 'completed', 10000),
        ]);

        assert.equal(doneVideo.category, 'video');
        assert.equal(path.dirname(doneVideo.savePath), path.join(catRootDownloadDir, 'Videolar-TIDM'));
        assert.equal(fs.existsSync(doneVideo.savePath), true);

        assert.equal(doneDoc.category, 'document');
        assert.equal(path.dirname(doneDoc.savePath), path.join(catRootDownloadDir, 'Belgeler-TIDM'));
        assert.equal(fs.existsSync(doneDoc.savePath), true);

        // 4) Sadece ses (quality: 'audio') modundaki akış otomatik olarak 'music' kategorisine ve ...\Müzik klasörüne gitmeli
        const audioQueuedTask = await engine1.addDownload({
          url: `${baseUrl}/hls-auth/master.m3u8`,
          customFileName: 'konser-kaydi',
          streamType: 'HLS',
          quality: 'audio',
          startLater: true,
        });
        assert.equal(audioQueuedTask.category, 'music');
        assert.equal(path.dirname(audioQueuedTask.savePath), path.join(catRootDownloadDir, 'Müzik-TIDM'));
        assert.equal(fs.existsSync(path.join(catRootDownloadDir, 'Müzik-TIDM')), true);

        // 5) updateCategoryPath ve 'Bu kategori için seçilen yolu hatırla' (rememberCategoryPath: true) kalıcılığı
        const updatedCatSettings = engine1.updateCategoryPath('program', customProgramDir);
        assert.equal(updatedCatSettings.pathsByCategory.program, customProgramDir);
        assert.equal(fs.existsSync(customProgramDir), true);

        const exeTask = await engine1.addDownload({
          url: `${baseUrl}/single-doc.pdf`,
          customFileName: 'kurulum-araci.exe',
        });
        const doneExe = await waitForStatus(engine1, exeTask.id, 'completed', 10000);
        assert.equal(doneExe.category, 'program');
        assert.equal(path.dirname(doneExe.savePath), customProgramDir);

        // rememberCategoryPath: true ile indirilen müzik dosyası 'music' kategorisinin varsayılan yolunu kalıcı güncellemeli
        const rememberedMusicTask = await engine1.addDownload({
          url: `${baseUrl}/single-doc.pdf`,
          customFileName: 'album-parca1.mp3',
          saveDir: rememberedMusicDir,
          rememberCategoryPath: true,
        });
        const doneMusic = await waitForStatus(engine1, rememberedMusicTask.id, 'completed', 10000);
        assert.equal(doneMusic.category, 'music');
        assert.equal(path.dirname(doneMusic.savePath), rememberedMusicDir);
      } finally {
        await engine1.shutdown();
      }

      // 6) Uygulama yeniden başlatıldığında (store.cjs JSON DB) özel kategori yolları hatırlanmalı
      const engine2 = new DownloadEngine({
        storageDir: catStorageDir,
        defaultDownloadDir: catRootDownloadDir,
      });
      try {
        const reloadedCatSettings = engine2.getCategorySettings();
        assert.equal(reloadedCatSettings.pathsByCategory.program, customProgramDir);
        assert.equal(reloadedCatSettings.pathsByCategory.music, rememberedMusicDir);

        // Boş yol gönderildiğinde varsayılan ...\CatDownloads-TIDM\Programlar-TIDM klasörüne sıfırlanmalı
        const resetSettings = engine2.updateCategoryPath('program', '');
        assert.equal(resetSettings.pathsByCategory.program, path.join(catRootDownloadDir, 'Programlar-TIDM'));
      } finally {
        await engine2.shutdown();
      }
    }
  );

  await t.test(
    '27) Zamanlayıcı (Scheduler): startTime otomatik başlatma, lastTriggeredMinute koruması, stopTime duraklatma + kapatma uyarısı ve kalıcılık',
    async () => {
      const schedStorageDir = path.join(testRoot, 'storage-scheduler');
      const schedDownloadDir = path.join(testRoot, 'SchedulerDownloads');

      let fakeNow = new Date(2026, 10, 26, 1, 59, 45);
      const engine1 = new DownloadEngine({
        storageDir: schedStorageDir,
        defaultDownloadDir: schedDownloadDir,
        nowProvider: () => fakeNow,
      });

      let shutdownSignalCount = 0;
      let lastShutdownReason = null;
      engine1.on('queue-shutdown-triggered', (info) => {
        shutdownSignalCount += 1;
        lastShutdownReason = info?.reason || 'queue-complete';
      });

      try {
        // 1) Varsayılan zamanlayıcı ayarları ve 15 saniyelik döngü aralığı doğrulaması
        assert.equal(engine1.schedulerIntervalMs, 15000);
        assert.deepEqual(engine1.getSchedulerSettings(), {
          enabled: false,
          startTime: '02:00',
          stopEnabled: false,
          stopTime: '07:00',
          shutdownAfterStop: false,
        });

        engine1.updateSettings({ maxConcurrentDownloads: 2 });

        // Kuyrukta ('queued' - Sonra İndir) ve duraklatılmış ('paused') iki görev hazırla
        const queuedTask = await engine1.addDownload({
          url: `${baseUrl}/range-video-sched1.mp4?throttle=1`,
          customFileName: 'gece-kuyruk-1.mp4',
          partsCount: 4,
          startLater: true,
        });
        const pausedTask = await engine1.addDownload({
          url: `${baseUrl}/range-video-sched2.mp4?throttle=1`,
          customFileName: 'gece-duraklatilan-2.mp4',
          partsCount: 4,
        });
        await waitForStatus(engine1, pausedTask.id, 'downloading', 8000);
        await engine1.pauseDownload(pausedTask.id);

        assert.equal(engine1.getDownload(queuedTask.id).status, 'queued');
        assert.equal(engine1.getDownload(pausedTask.id).status, 'paused');

        // 2) Zamanlayıcıyı etkinleştir (02:00 başla, 07:00 durdur + bilgisayarı kapat)
        const savedSched = engine1.updateSchedulerSettings({
          enabled: true,
          startTime: '02:00',
          stopEnabled: true,
          stopTime: '07:00',
          shutdownAfterStop: true,
        });
        assert.equal(savedSched.enabled, true);
        assert.equal(savedSched.startTime, '02:00');
        assert.equal(savedSched.stopEnabled, true);
        assert.equal(savedSched.stopTime, '07:00');
        assert.equal(savedSched.shutdownAfterStop, true);

        // Saat 01:59 iken tetiklenmemeli
        const beforeTick = await engine1._checkSchedulerTick();
        assert.equal(beforeTick, null);
        assert.equal(engine1.getDownload(queuedTask.id).status, 'queued');

        // 3) Saat 02:00:05 olduğunda hem queued hem paused görevler otomatik başlamalı!
        fakeNow = new Date(2026, 10, 26, 2, 0, 5);
        const startTick = await engine1._checkSchedulerTick();
        assert.equal(startTick?.action, 'start');
        assert.equal(startTick?.time, '02:00');

        await Promise.all([
          waitForStatus(engine1, queuedTask.id, 'downloading', 8000),
          waitForStatus(engine1, pausedTask.id, 'downloading', 8000),
        ]);

        // 4) Aynı dakika içinde (02:00:35) tekrar kontrol edildiğinde lastTriggeredMinute nedeniyle tekrar tetiklenmemeli!
        fakeNow = new Date(2026, 10, 26, 2, 0, 35);
        const duplicateTick = await engine1._checkSchedulerTick();
        assert.equal(duplicateTick, null, 'Aynı dakika içinde ikinci kez tetiklenmemeli');

        // 5) Saat 07:00:10 olduğunda aktif görevler güvenli şekilde duraklatılmalı ve shutdownAfterStop sinyali üretilmeli!
        fakeNow = new Date(2026, 10, 26, 7, 0, 10);
        const stopTick = await engine1._checkSchedulerTick();
        assert.equal(stopTick?.action, 'stop');
        assert.equal(stopTick?.shutdownTriggered, true);
        assert.equal(engine1.getDownload(queuedTask.id).status, 'paused');
        assert.equal(engine1.getDownload(pausedTask.id).status, 'paused');
        assert.equal(shutdownSignalCount, 1);
        assert.equal(lastShutdownReason, 'scheduler-stop');
        assert.equal(
          engine1.getSchedulerSettings().shutdownAfterStop,
          false,
          'Kapatma tetiklendikten sonra shutdownAfterStop sıfırlanmalı'
        );
      } finally {
        await engine1.shutdown();
      }

      // 6) Disk (downloads-db.json) kalıcılığı ve main.js tepsi ipucu kontrolü
      const engine2 = new DownloadEngine({
        storageDir: schedStorageDir,
        defaultDownloadDir: schedDownloadDir,
      });
      try {
        const reloaded = engine2.getSchedulerSettings();
        assert.equal(reloaded.enabled, true);
        assert.equal(reloaded.startTime, '02:00');
        assert.equal(reloaded.stopEnabled, true);
        assert.equal(reloaded.stopTime, '07:00');
      } finally {
        await engine2.shutdown();
      }

      const mainSource = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf-8');
      assert.ok(mainSource.includes('Zamanlayıcı:'), 'Tepsi ipucunda zamanlayıcı saati yer almalı');
      assert.ok(mainSource.includes('idm:get-scheduler-settings'));
      assert.ok(mainSource.includes('idm:update-scheduler-settings'));
    }
  );

  await t.test(
    '28) Toplu İndirme (Batch Download): Çoklu URL ayıklama, (*) joker aralığı üretimi, kategori klasörleme ve kuyruk modları',
    async () => {
      // 1) Çok satırlı karma metin / HTML içerisinden HTTP/HTTPS URL ayıklama
      const mixedInput = `
        Merhaba! Ders materyalleri aşağıdadır:
        - 1. Video: (https://cdn.ornek.com/dersler/bolum-01.mp4),
        - 2. Belge: <a href="https://cdn.ornek.com/notlar/ders-ozeti.pdf">PDF İndir</a>
        - 3. Arşiv: [Kaynak Kod](https://cdn.ornek.com/arsiv/proje.zip).
        - Tekrar eden link: https://cdn.ornek.com/dersler/bolum-01.mp4
        - Geçersiz protokol: ftp://cdn.ornek.com/eski.zip
      `;
      const extracted = extractBatchUrlsFromText(mixedInput);
      assert.deepEqual(extracted, [
        'https://cdn.ornek.com/dersler/bolum-01.mp4',
        'https://cdn.ornek.com/notlar/ders-ozeti.pdf',
        'https://cdn.ornek.com/arsiv/proje.zip',
      ]);

      // 2) Sayısal (*) joker aralığı ve basamak dolgusu (wildcardLength: 1, 2, 3) + harf aralığı (a-d)
      const padded1 = expandWildcardUrlPattern({
        pattern: 'https://ornek.com/part-*.rar',
        rangeType: 'number',
        start: 1,
        end: 3,
        wildcardLength: 1,
      });
      assert.deepEqual(padded1, [
        'https://ornek.com/part-1.rar',
        'https://ornek.com/part-2.rar',
        'https://ornek.com/part-3.rar',
      ]);

      const padded2 = expandWildcardUrlPattern({
        pattern: 'https://ornek.com/video-*.mp4',
        rangeType: 'number',
        start: 1,
        end: 4,
        wildcardLength: 2,
      });
      assert.deepEqual(padded2, [
        'https://ornek.com/video-01.mp4',
        'https://ornek.com/video-02.mp4',
        'https://ornek.com/video-03.mp4',
        'https://ornek.com/video-04.mp4',
      ]);

      const padded3 = expandWildcardUrlPattern({
        pattern: 'https://ornek.com/frame-*.png',
        rangeType: 'number',
        start: 8,
        end: 10,
        wildcardLength: 3,
      });
      assert.deepEqual(padded3, [
        'https://ornek.com/frame-008.png',
        'https://ornek.com/frame-009.png',
        'https://ornek.com/frame-010.png',
      ]);

      const alphaUrls = expandWildcardUrlPattern({
        pattern: 'https://ornek.com/ek-*.pdf',
        rangeType: 'letter',
        start: 'a',
        end: 'd',
      });
      assert.deepEqual(alphaUrls, [
        'https://ornek.com/ek-a.pdf',
        'https://ornek.com/ek-b.pdf',
        'https://ornek.com/ek-c.pdf',
        'https://ornek.com/ek-d.pdf',
      ]);

      // 3) Yerel HTTP sunucusu ile gerçek enqueueBatchDownloads testi (hem startLater: true hem startLater: false)
      const payloads = {
        '/video-01.mp4': Buffer.from('FAKE_MP4_DATA_01_'.repeat(64)),
        '/video-02.mp4': Buffer.from('FAKE_MP4_DATA_02_'.repeat(64)),
        '/rapor.pdf': Buffer.from('FAKE_PDF_CONTENT_'.repeat(64)),
        '/paket.zip': Buffer.from('FAKE_ZIP_CONTENT_'.repeat(64)),
      };

      const batchServer = http.createServer((req, res) => {
        const cleanPath = (req.url || '/').split('?')[0];
        const buf = payloads[cleanPath];
        if (!buf) {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        res.writeHead(200, {
          'Content-Length': buf.length,
          'Content-Type': 'application/octet-stream',
          'Accept-Ranges': 'bytes',
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        setTimeout(() => res.end(buf), 30);
      });

      await new Promise((resolve) => batchServer.listen(0, '127.0.0.1', resolve));
      const { port: batchPort } = batchServer.address();
      const batchBaseUrl = `http://127.0.0.1:${batchPort}`;

      const storageDir = path.join(testRoot, 'storage-batch');
      const downloadDir = path.join(testRoot, 'BatchDownloads');
      const engine = new DownloadEngine({
        storageDir,
        defaultDownloadDir: downloadDir,
      });
      engine.updateSettings({ maxConcurrentDownloads: 2, defaultParts: 2 });

      try {
        // A) Tümünü Sonra İndir (startLater: true): Boş slot olsa bile tümü 'queued' kalmalı ve kategori klasörlerine yönlenmeli
        const deferredBatch = await engine.enqueueBatchDownloads(
          [`${batchBaseUrl}/rapor.pdf`, `${batchBaseUrl}/paket.zip`],
          { startLater: true }
        );
        assert.equal(deferredBatch.addedCount, 2);
        assert.equal(deferredBatch.items[0].status, 'queued');
        assert.equal(deferredBatch.items[1].status, 'queued');
        assert.equal(deferredBatch.items[0].category, 'document');
        assert.equal(deferredBatch.items[1].category, 'compressed');
        assert.ok(deferredBatch.items[0].savePath.includes(path.join('Belgeler-TIDM', 'rapor.pdf')));
        assert.ok(deferredBatch.items[1].savePath.includes(path.join('Sıkıştırılmış-TIDM', 'paket.zip')));

        // B) Hemen Kuyruğu Başlat (startLater: false): Wildcard ile üretilen 2 MP4 hemen başlamalı, startLater olanlar hâlâ beklemeli
        const wildcardVideos = expandWildcardUrlPattern({
          pattern: `${batchBaseUrl}/video-*.mp4`,
          rangeType: 'number',
          start: 1,
          end: 2,
          wildcardLength: 2,
        });
        const immediateBatch = await engine.enqueueBatchDownloads(wildcardVideos, {
          startLater: false,
        });
        assert.equal(immediateBatch.addedCount, 2);

        const waitDone = (id) =>
          new Promise((resolve, reject) => {
            const check = () => {
              const cur = engine.getDownload(id);
              if (cur?.status === 'completed') return resolve(cur);
              if (cur?.status === 'error') return reject(new Error(cur.error));
              setTimeout(check, 25);
            };
            check();
          });

        const [doneV1, doneV2] = await Promise.all([
          waitDone(immediateBatch.items[0].id),
          waitDone(immediateBatch.items[1].id),
        ]);

        assert.equal(doneV1.category, 'video');
        assert.equal(doneV2.category, 'video');
        assert.ok(fs.existsSync(path.join(downloadDir, 'Videolar-TIDM', 'video-01.mp4')));
        assert.ok(fs.existsSync(path.join(downloadDir, 'Videolar-TIDM', 'video-02.mp4')));

        // C) Zamanlayıcıya eklenen (startLater: true) öğeler hâlâ 'queued' olmalı; resumeAllDownloads() çağrılınca inip kategori klasörlerine yazılmalı
        assert.equal(engine.getDownload(deferredBatch.items[0].id).status, 'queued');
        assert.equal(engine.getDownload(deferredBatch.items[1].id).status, 'queued');

        await engine.resumeAllDownloads();
        await Promise.all([
          waitDone(deferredBatch.items[0].id),
          waitDone(deferredBatch.items[1].id),
        ]);

        assert.ok(fs.existsSync(path.join(downloadDir, 'Belgeler-TIDM', 'rapor.pdf')));
        assert.ok(fs.existsSync(path.join(downloadDir, 'Sıkıştırılmış-TIDM', 'paket.zip')));

        // IPC, Preload ve UI kaynak doğrulaması
        const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf-8');
        const preloadSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf-8');
        const appSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf-8');
        assert.ok(mainSrc.includes('idm:enqueue-batch-downloads'));
        assert.ok(preloadSrc.includes('enqueueBatchDownloads'));
        assert.ok(appSrc.includes('Toplu İndirme'));
        assert.ok(appSrc.includes('Tümünü Sonra İndir (Zamanlayıcıya Ekle)'));
        assert.ok(appSrc.includes('Hemen Kuyruğu Başlat'));
      } finally {
        await engine.shutdown();
        await new Promise((resolve) => batchServer.close(resolve));
      }
    }
  );

  await t.test(
    '29) Kategori yolu -TIDM sadeleştirmesi, speedHistory telemetrisi ve showCompletionNotice kalıcılığı',
    async () => {
      // 1) DEFAULT_CATEGORY_SUBFOLDERS -TIDM ekli olmalı
      assert.equal(DEFAULT_CATEGORY_SUBFOLDERS.video, 'Videolar-TIDM');
      assert.equal(DEFAULT_CATEGORY_SUBFOLDERS.music, 'Müzik-TIDM');
      assert.equal(DEFAULT_CATEGORY_SUBFOLDERS.compressed, 'Sıkıştırılmış-TIDM');
      assert.equal(DEFAULT_CATEGORY_SUBFOLDERS.document, 'Belgeler-TIDM');
      assert.equal(DEFAULT_CATEGORY_SUBFOLDERS.program, 'Programlar-TIDM');
      assert.equal(DEFAULT_CATEGORY_SUBFOLDERS.other, 'Genel-TIDM');

      // 2) resolveCategoryFolder varsayılan olarak Downloads\<Kategori>-TIDM döndürmeli
      const baseDir29 = path.join(testRoot, 'downloads-test29');
      const storageDir29 = path.join(testRoot, 'storage-test29');
      const eng29 = new DownloadEngine({
        storageDir: storageDir29,
        defaultDownloadDir: baseDir29,
      });
      try {
        const catFolder = eng29.resolveCategoryFolder('video');
        assert.equal(catFolder, path.join(baseDir29, 'Videolar-TIDM'));

        const musicFolder = eng29.resolveCategoryFolder('music');
        assert.equal(musicFolder, path.join(baseDir29, 'Müzik-TIDM'));

        // 3) showCompletionNotice updateSettings ile kalıcı
        eng29.updateSettings({ showCompletionNotice: false });
        assert.equal(eng29.getSettings().showCompletionNotice, false);

        // 4) showCompletionNotice engine yeniden başlatılınca kalıcı
        await eng29.shutdown();

        const eng29b = new DownloadEngine({
          storageDir: storageDir29,
          defaultDownloadDir: baseDir29,
        });
        try {
          assert.equal(eng29b.getSettings().showCompletionNotice, false);

          // 5) speedHistory: HTTP indirmede doldurulmalı (gerçek sunucu ile)
          let speedTestServer;
          const speedPayload = Buffer.alloc(2 * 1024 * 1024, 'x'); // 2 MB
          await new Promise((resolve) => {
            speedTestServer = http.createServer((req, res) => {
              if (req.method === 'HEAD') {
                res.writeHead(200, {
                  'Content-Type': 'application/octet-stream',
                  'Content-Length': speedPayload.length,
                  'Accept-Ranges': 'bytes',
                });
                res.end();
                return;
              }
              const rangeHeader = req.headers.range;
              if (rangeHeader && rangeHeader.startsWith('bytes=')) {
                const [startStr, endStr] = rangeHeader.replace('bytes=', '').split('-');
                const start = parseInt(startStr, 10) || 0;
                const end = endStr ? parseInt(endStr, 10) : speedPayload.length - 1;
                const chunk = speedPayload.subarray(start, end + 1);
                res.writeHead(206, {
                  'Content-Type': 'application/octet-stream',
                  'Content-Length': chunk.length,
                  'Content-Range': `bytes ${start}-${end}/${speedPayload.length}`,
                  'Accept-Ranges': 'bytes',
                });
                res.end(chunk);
                return;
              }
              res.writeHead(200, {
                'Content-Type': 'application/octet-stream',
                'Content-Length': speedPayload.length,
                'Accept-Ranges': 'bytes',
              });
              res.end(speedPayload);
            });
            speedTestServer.listen(0, '127.0.0.1', resolve);
          });

          try {
            const port29 = speedTestServer.address().port;
            const speedTask = await eng29b.addDownload({
              url: `http://127.0.0.1:${port29}/speed-test.bin`,
              customFileName: 'speed-test.bin',
              partsCount: 2,
            });

            const doneSpeedItem = await waitForStatus(eng29b, speedTask.id, 'completed', 15000);
            const speedHistoryOk = Array.isArray(doneSpeedItem.speedHistory);
            assert.ok(speedHistoryOk, 'speedHistory should be an array on completed item');
          } finally {
            speedTestServer.closeAllConnections?.();
            await new Promise((resolve) => speedTestServer.close(resolve));
          }
        } finally {
          await eng29b.shutdown();
        }
      } catch (err) {
        try { await eng29.shutdown(); } catch (_) {}
        throw err;
      }

      // 6) Kaynak dosya doğrulamaları
      const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf-8');
      const preloadSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf-8');
      const appSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf-8');

      assert.ok(mainSrc.includes('idm:set-show-completion-notice'), 'main.js should have idm:set-show-completion-notice IPC');
      assert.ok(preloadSrc.includes('setShowCompletionNotice'), 'preload.js should expose setShowCompletionNotice');
      assert.ok(appSrc.includes('DownloadDetailModal'), 'App.jsx should define DownloadDetailModal');
      assert.ok(appSrc.includes('DownloadCompletedToast'), 'App.jsx should define DownloadCompletedToast');
      assert.ok(appSrc.includes('Videolar-TIDM'), 'App.jsx FILE_INFO_CATEGORIES should use Videolar-TIDM');
      assert.ok(appSrc.includes('speedHistory'), 'App.jsx should reference speedHistory (SpeedChart/DownloadDetailModal)');
      assert.ok(appSrc.includes('setDetailItem'), 'App.jsx MainApp should wire setDetailItem state');
      assert.ok(appSrc.includes('setCompletionToast'), 'App.jsx MainApp should wire setCompletionToast state');
      assert.ok(appSrc.includes('showCompletionNotice'), 'App.jsx MainApp should wire showCompletionNotice state');
    }
  );

  await t.test(
    '30) 11-Adımlı Kapsamlı Masaüstü & Eklenti Doğrulaması (Tamamlandı Penceresi, Silme/Temizleme, Eksik Dosya, Eklenti Gömme, macOS, Hayalet Kapsül, 32 Kanal, Sessiz Tepsi, İkonlar, Mükerrer Koruması, Başlangıçta Çalıştır)',
    async () => {
      const rootDir = path.join(__dirname, '..');
      const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf-8'));
      const mainSrc = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf-8');
      const preloadSrc = fs.readFileSync(path.join(rootDir, 'electron', 'preload.js'), 'utf-8');
      const appSrc = fs.readFileSync(path.join(rootDir, 'src', 'App.jsx'), 'utf-8');
      const bgSrc = fs.readFileSync(path.join(rootDir, 'chrome-extension', 'background.js'), 'utf-8');
      const contentSrc = fs.readFileSync(path.join(rootDir, 'chrome-extension', 'content.js'), 'utf-8');

      // 1) Bağımsız Masaüstü "İndirme Tamamlandı" BrowserWindow (~460x230, frame:false, alwaysOnTop, skipTaskbar)
      assert.ok(mainSrc.includes('function openCompletionWindow('));
      assert.ok(mainSrc.includes('const winWidth = 460'));
      assert.ok(mainSrc.includes('const winHeight = 230'));
      assert.ok(mainSrc.includes('skipTaskbar: true'));
      assert.ok(mainSrc.includes("mode: 'download-complete'") || mainSrc.includes('mode=download-complete'));
      assert.ok(preloadSrc.includes('getCompletionPayload') && preloadSrc.includes('onCompletionPayload'));
      assert.ok(appSrc.includes('DownloadCompleteWindow'));
      assert.ok(appSrc.includes('Bu bildirimi bir daha gösterme'));

      // 2) Çöp Kutusu e.stopPropagation() + Listeden Kaldır & Diskten Kalıcı Sil + 3) Toplu Temizleme & Eksik Dosya Kontrolü
      assert.ok(appSrc.includes('e.stopPropagation()'));
      assert.ok(appSrc.includes('Listeden Kaldır') && appSrc.includes('Diskten Kalıcı Sil'));
      assert.ok(appSrc.includes('Tamamlananları Temizle') && appSrc.includes('Hatalıları Temizle'));

      const storageDir30 = path.join(testRoot, 'storage-test30');
      const dlDir30 = path.join(testRoot, 'downloads-test30');
      let server30;
      let rateLimit32HitCount = 0;
      const payload30 = Buffer.alloc(128 * 1024, 'z');

      await new Promise((resolve) => {
        server30 = http.createServer((req, res) => {
          if (req.url.startsWith('/fail-404')) {
            res.writeHead(404);
            res.end('Not Found');
            return;
          }
          if (req.method === 'HEAD') {
            res.writeHead(200, {
              'Content-Type': 'application/octet-stream',
              'Content-Length': payload30.length,
              'Accept-Ranges': 'bytes',
            });
            res.end();
            return;
          }
          const rangeHeader = req.headers.range;
          if (rangeHeader && rangeHeader.startsWith('bytes=')) {
            const [s, e] = rangeHeader.replace('bytes=', '').split('-');
            const start = parseInt(s, 10) || 0;
            const end = e ? parseInt(e, 10) : payload30.length - 1;
            const slice = payload30.subarray(start, end + 1);
            res.writeHead(206, {
              'Content-Type': 'application/octet-stream',
              'Content-Length': slice.length,
              'Content-Range': `bytes ${start}-${end}/${payload30.length}`,
              'Accept-Ranges': 'bytes',
            });
            res.end(slice);
            return;
          }
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': payload30.length,
            'Accept-Ranges': 'bytes',
          });
          res.end(payload30);
        });
        server30.listen(0, '127.0.0.1', resolve);
      });

      const port30 = server30.address().port;
      const base30 = `http://127.0.0.1:${port30}`;
      const eng30 = new DownloadEngine({
        storageDir: storageDir30,
        defaultDownloadDir: dlDir30,
        maxRetries: 0,
      });

      try {
        // A) İki indirme tamamla: birini "Listeden Kaldır" (dosya kalır), diğerini "Diskten Kalıcı Sil" (dosya silinir)
        const itemKeepDisk = await eng30.addDownload({
          url: `${base30}/keep-disk.bin`,
          customFileName: 'keep-disk.bin',
          partsCount: 2,
        });
        const itemDeleteDisk = await eng30.addDownload({
          url: `${base30}/delete-disk.bin`,
          customFileName: 'delete-disk.bin',
          partsCount: 2,
        });

        const doneKeep = await waitForStatus(eng30, itemKeepDisk.id, 'completed', 10000);
        const doneDel = await waitForStatus(eng30, itemDeleteDisk.id, 'completed', 10000);
        assert.equal(fs.existsSync(doneKeep.savePath), true);
        assert.equal(fs.existsSync(doneDel.savePath), true);

        await eng30.removeDownload(doneKeep.id, false);
        assert.equal(eng30.getDownload(doneKeep.id), null);
        assert.equal(fs.existsSync(doneKeep.savePath), true, 'Listeden Kaldır diskteki dosyayı silmemeli');

        await eng30.removeDownload(doneDel.id, true);
        assert.equal(eng30.getDownload(doneDel.id), null);
        assert.equal(fs.existsSync(doneDel.savePath), false, 'Diskten Kalıcı Sil dosyayı diskten silmeli');

        // B) Mükerrer (Duplicate) Dosya Koruması: checkDuplicateDownload, overwrite ve rename modları
        // doneKeep.savePath hala diskte mevcut! Aynı dosya adıyla kontrol edildiğinde isDuplicate: true dönmeli
        const dupDisk = eng30.checkDuplicateDownload({
          url: `${base30}/another-source.bin`,
          customFileName: 'keep-disk.bin',
        });
        assert.equal(dupDisk.isDuplicate, true);
        assert.equal(dupDisk.existingPath, doneKeep.savePath);

        // duplicatePolicy: 'overwrite' -> (1) eklemeden aynı dosyanın üzerine yazmalı
        const overwriteTask = await eng30.addDownload({
          url: `${base30}/keep-disk.bin`,
          customFileName: 'keep-disk.bin',
          partsCount: 2,
          duplicatePolicy: 'overwrite',
        });
        const doneOverwrite = await waitForStatus(eng30, overwriteTask.id, 'completed', 10000);
        assert.equal(doneOverwrite.fileName, 'keep-disk.bin', 'Üzerine Yaz modunda (1) eki oluşmamalı');
        assert.equal(doneOverwrite.savePath, doneKeep.savePath);

        // duplicatePolicy: 'rename' -> Yeniden adlandırarak (keep-disk (1).bin) indirmeli
        const renameTask = await eng30.addDownload({
          url: `${base30}/keep-disk.bin`,
          customFileName: 'keep-disk.bin',
          partsCount: 2,
          duplicatePolicy: 'rename',
        });
        const doneRename = await waitForStatus(eng30, renameTask.id, 'completed', 10000);
        assert.equal(doneRename.fileName, 'keep-disk (1).bin', 'Yeniden Adlandır modunda (1) kopyası oluşmalı');

        // C) Hatalıları Temizle & Tamamlananları Temizle
        const errTask = await eng30.addDownload({
          url: `${base30}/fail-404.bin`,
          customFileName: 'hatali.bin',
          partsCount: 1,
        });
        await waitForStatus(eng30, errTask.id, 'error', 10000);

        const clearedErr = eng30.clearFailedDownloads();
        assert.equal(clearedErr.removedCount, 1);
        assert.equal(eng30.getDownload(errTask.id), null);
        assert.notEqual(eng30.getDownload(doneOverwrite.id), null, 'Tamamlananlar hatalı temizliğinde silinmemeli');

        // D) Açılışta diskten silinmiş "completed" dosyaların otomatik temizlenmesi (store.cjs _init)
        // doneRename dosyasını diskten manuel silelim, doneOverwrite dosyasını koruyalım
        fs.unlinkSync(doneRename.savePath);
        await eng30.shutdown();

        const reloadedStore = new DownloadStore(storageDir30);
        const remainingIds = reloadedStore.getAll().map((d) => d.id);
        assert.equal(
          remainingIds.includes(doneRename.id),
          false,
          'Diskten silinmiş completed kaydı açılışta otomatik temizlenmeli'
        );
        assert.equal(
          remainingIds.includes(doneOverwrite.id),
          true,
          'Diskte mevcut completed kaydı korunmalı'
        );

        // E) Toplu Tamamlananları Temizle + openAtLogin kalıcılığı
        const eng30b = new DownloadEngine({
          storageDir: storageDir30,
          defaultDownloadDir: dlDir30,
        });
        try {
          eng30b.updateSettings({ openAtLogin: true });
          assert.equal(eng30b.getSettings().openAtLogin, true);

          const clearedComp = eng30b.clearCompletedDownloads();
          assert.equal(clearedComp.removedCount, 1);
          assert.equal(fs.existsSync(doneOverwrite.savePath), true, 'Tamamlananları Temizle disk dosyasını korumalı');
        } finally {
          await eng30b.shutdown();
        }
      } finally {
        await eng30.shutdown().catch(() => {});
        server30.closeAllConnections?.();
        await new Promise((resolve) => server30.close(resolve));
      }

      // 4) Kurulum .exe içine Chrome Eklentisi Gömme (extraResources + IPC + Pano)
      const hasChromeExtResource = Array.isArray(pkgJson.build?.extraResources) &&
        pkgJson.build.extraResources.some(
          (r) => r && r.from === 'chrome-extension' && r.to === 'chrome-extension'
        );
      assert.equal(hasChromeExtResource, true, 'package.json extraResources chrome-extension içermeli');
      assert.ok(mainSrc.includes('idm:open-chrome-extension-folder') && mainSrc.includes('clipboard.writeText'));
      assert.ok(appSrc.includes('Chrome Eklentisi'));

      // 5) macOS (.dmg / zip) Uyumluluğu, darwin arm64/x64 ikili çözümleme ve macOS kapatma komutu
      assert.deepEqual(pkgJson.build?.mac?.target, ['dmg', 'zip']);
      assert.equal(pkgJson.build?.mac?.icon, 'assets/icon.icns');
      assert.equal(pkgJson.build?.mac?.category, 'public.app-category.utilities');
      assert.ok(pkgJson.scripts?.['dist:mac']?.startsWith('electron-builder --mac'));
      assert.equal(getYtDlpReleaseAssetName('darwin', 'arm64'), 'yt-dlp_macos');
      assert.equal(getYtDlpReleaseAssetName('darwin', 'x64'), 'yt-dlp_macos');
      assert.equal(getYtDlpReleaseAssetName('win32', 'x64'), 'yt-dlp.exe');

      const macShutdown = getSystemShutdownCommand('darwin', 30);
      assert.equal(macShutdown.command, 'osascript');
      assert.equal(macShutdown.fallbackCommand, 'shutdown');
      const winShutdown = getSystemShutdownCommand('win32', 30);
      assert.deepEqual(winShutdown.args, ['-s', '-t', '30']);

      // 6) Chrome Eklentisi: Singleton Kilit, Segment Filtresi & Tekilleştirme, Hayalet Mod (0.35 -> 1.0, 34px), Tam Ekran Gizleme
      assert.ok(bgSrc.includes('CLAIM_TAB_CAPSULE') && bgSrc.includes('TURBOIDM_CAPSULE_REVOKED'));
      assert.ok(contentSrc.includes('CLAIM_TAB_CAPSULE') && contentSrc.includes('GHOST_ICON_SIZE_PX = 34'));
      assert.ok(contentSrc.includes('opacity: 0.35') && contentSrc.includes('max-width: 34px'));
      assert.ok(contentSrc.includes('Kalite') && contentSrc.includes('Bu video dosyasını indir'));
      assert.ok(
        contentSrc.includes('document.fullscreenElement') &&
          contentSrc.includes('fullscreenchange') &&
          contentSrc.includes(':fullscreen') &&
          contentSrc.includes(':-webkit-full-screen') &&
          contentSrc.includes("setProperty('display', 'none', 'important')")
      );

      // Segment filtresi ve temel URL tekilleştirme fonksiyonlarını izole test et
      const noisyMatch = bgSrc.match(/function isNoisySegmentUrl[\s\S]*?\n\}/);
      const dedupeMatch = bgSrc.match(/function buildMediaDedupeKey[\s\S]*?\n\}/);
      assert.ok(noisyMatch && dedupeMatch);
      // eslint-disable-next-line no-new-func
      const extFilters = new Function(
        `
        const IGNORED_SEGMENT_EXTS = new Set(['.ts','.m4s','.cmfv','.cmfa','.fmp4','.aac','.vtt','.webvtt','.srt','.key']);
        function getExtensionLower(u) { const c = (u || '').split('?')[0]; const d = c.lastIndexOf('.'); const s = c.lastIndexOf('/'); return d > s ? c.slice(d).toLowerCase() : ''; }
        ${noisyMatch[0]}
        ${dedupeMatch[0]}
        return { isNoisySegmentUrl, buildMediaDedupeKey };
      `
      )();
      assert.equal(extFilters.isNoisySegmentUrl('https://cdn.site.com/hls/seg-14-v1-a1.ts'), true);
      assert.equal(extFilters.isNoisySegmentUrl('https://cdn.site.com/dash/chunk-0005.m4s'), true);
      assert.equal(extFilters.isNoisySegmentUrl('https://cdn.site.com/audio/track.aac'), true);
      assert.equal(extFilters.isNoisySegmentUrl('https://cdn.site.com/subs/tr.vtt'), true);
      assert.equal(extFilters.isNoisySegmentUrl('https://cdn.site.com/stream/seg-12/data.bin'), true);
      assert.equal(extFilters.isNoisySegmentUrl('https://cdn.site.com/stream/frag-9/video.mp4'), true);
      assert.equal(extFilters.isNoisySegmentUrl('https://cdn.site.com/video.mp4?range=0-65535'), true);
      assert.equal(extFilters.isNoisySegmentUrl('https://cdn.site.com/hls/master.m3u8?token=abc'), false);
      assert.equal(extFilters.isNoisySegmentUrl('https://cdn.site.com/movies/film.mkv?sig=1'), false);
      assert.equal(
        extFilters.buildMediaDedupeKey('https://cdn.site.com/video/bolum1.mp4?token=111&expires=999'),
        extFilters.buildMediaDedupeKey('https://cdn.site.com/video/bolum1.mp4?token=222&expires=888'),
        'Değişken sorgu parametreli aynı video temel URL bazında tekilleştirilmeli'
      );

      // 7) Gerçek 32 Kanal Akış Desteği + 403/429 Otomatik 16 Kanal Düşme Koruması
      assert.equal(MAX_STREAM_CONNECTIONS, 32);
      assert.equal(clampStreamConnections(32), 32);
      assert.equal(isStreamRateLimitError(new Error('HTTP Error 429: Too Many Requests')), true);
      assert.equal(isStreamRateLimitError(new Error('HTTP Error 403: Forbidden')), true);
      assert.ok(appSrc.includes('const STREAM_CONNECTION_OPTIONS = [1, 2, 4, 8, 12, 16, 32]'));
      void rateLimit32HitCount;

      // 9) Özel Uygulama Simgesi: assets/icon.ico (6 katman: 256..16) ve assets/icon.icns
      const icoPath = path.join(rootDir, 'assets', 'icon.ico');
      const icnsPath = path.join(rootDir, 'assets', 'icon.icns');
      assert.equal(fs.existsSync(icoPath), true, 'assets/icon.ico üretilmiş olmalı');
      assert.equal(fs.existsSync(icnsPath), true, 'assets/icon.icns üretilmiş olmalı');

      const icoBuf = fs.readFileSync(icoPath);
      assert.equal(icoBuf.readUInt16LE(0), 0);
      assert.equal(icoBuf.readUInt16LE(2), 1, 'Geçerli ICO tipi (1) olmalı');
      assert.equal(icoBuf.readUInt16LE(4), DEFAULT_ICO_SIZES.length, '6 katmanlı (256..16) ICO olmalı');

      const icnsBuf = fs.readFileSync(icnsPath);
      assert.equal(icnsBuf.subarray(0, 4).toString('ascii'), 'icns', 'Geçerli ICNS başlığı olmalı');
      assert.equal(icnsBuf.readUInt32BE(4), icnsBuf.length, 'ICNS toplam uzunluğu eşleşmeli');
      assert.ok(Buffer.isBuffer(buildMultiLayerIcoBuffer([32, 16])) && Buffer.isBuffer(buildIcnsBuffer([['icp4', 16]])));
      assert.equal(pkgJson.build?.win?.icon, 'assets/icon.ico');
      assert.equal(pkgJson.build?.nsis?.installerIcon, 'assets/icon.ico');
      assert.equal(pkgJson.build?.nsis?.uninstallerIcon, 'assets/icon.ico');

      // 10) Mükerrer Dosya UI ve 11) Windows Başlangıçta Çalıştır (--hidden) doğrulaması
      assert.ok(
        appSrc.includes('Mevcut Dosyayı Aç') &&
          appSrc.includes('Üzerine Yaz') &&
          appSrc.includes('Yeniden Adlandırarak İndir')
      );
      assert.ok(mainSrc.includes("args: ['--hidden']") && mainSrc.includes('setLoginItemSettings'));
      assert.ok(mainSrc.includes('isLaunchedHidden') && appSrc.includes('Başlangıçta Çalıştır'));
    }
  );

  await t.test(
    '31) BENI-OKU Rehberleri, CRX3 Uzantı Paketi, NSIS/Registry Otomatik Kayıt, Akıllı Kurulum Modalı ve GitHub Actions Workflow Doğrulaması',
    async () => {
      const rootDir = path.join(__dirname, '..');
      const { packChromeExtension } = require('../scripts/pack-crx.cjs');

      // 1) BENI-OKU.md ve BENI-OKU.txt varlığı ve 5 ana bölüm doğrulaması
      const beniOkuMdPath = path.join(rootDir, 'BENI-OKU.md');
      const beniOkuTxtPath = path.join(rootDir, 'BENI-OKU.txt');
      assert.equal(fs.existsSync(beniOkuMdPath), true, 'BENI-OKU.md bulunmalı');
      assert.equal(fs.existsSync(beniOkuTxtPath), true, 'BENI-OKU.txt bulunmalı');

      for (const docPath of [beniOkuMdPath, beniOkuTxtPath]) {
        const docText = fs.readFileSync(docPath, 'utf-8');
        assert.ok(docText.includes('TurboIDM Setup 1.0.0.exe'), 'Windows kurulum bölümü yer almalı');
        assert.ok(docText.includes('TurboIDM-1.0.0-universal.dmg') && docText.includes('Yine de Aç'), 'macOS Gatekeeper bölümü yer almalı');
        assert.ok(docText.includes('127.0.0.1:17890') && docText.includes('SmartScreen'), 'Sorun giderme bölümü yer almalı');
        assert.ok(docText.includes('downloadEngine.cjs') && docText.includes('streamEngine.cjs'), 'Mimari özeti yer almalı');
        assert.ok(docText.includes('npm run dist') && docText.includes('npm run dist:mac') && docText.includes('TurboIDM.exe'), 'Derleme komutları ve açık exe kapatma uyarısı yer almalı');
      }

      // 2) CRX3 paketleme (extension.crx) ve sabit 32 karakterli uzantı ID'si doğrulaması
      const packed = packChromeExtension({ rootDir });
      assert.match(packed.extensionId, /^[a-p]{32}$/, 'Geçerli 32 karakterlik Chromium uzantı ID üretilmeli');
      assert.equal(fs.existsSync(packed.outputCrxPath), true, 'build/extension.crx üretilmeli');

      const crxBuf = fs.readFileSync(packed.outputCrxPath);
      assert.equal(crxBuf.subarray(0, 4).toString('ascii'), 'Cr24', 'CRX3 sihirli başlığı Cr24 olmalı');
      assert.equal(crxBuf.readUInt32LE(4), 3, 'CRX sürümü 3 olmalı');
      const headerLen = crxBuf.readUInt32LE(8);
      assert.ok(headerLen > 256 && 12 + headerLen < crxBuf.length);
      // CRX3 başlığından hemen sonra gömülü PKZIP imzası (0x04034b50) başlamalı
      assert.equal(crxBuf.readUInt32LE(12 + headerLen), 0x04034b50, 'CRX3 gövdesinde geçerli ZIP arşivi bulunmalı');

      // 3) NSIS (build/installer.nsh) ExtensionInstallAllowlist, kilitli HKCU .crx yasağı ve Akıllı Uzantı Kurulum Modalı doğrulaması
      const nshSrc = fs.readFileSync(path.join(rootDir, 'build', 'installer.nsh'), 'utf-8');
      const mainSrc = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf-8');
      const appSrc = fs.readFileSync(path.join(rootDir, 'src', 'App.jsx'), 'utf-8');
      const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf-8'));

      // Kilitli yerel .crx uyarısına yol açan WriteRegStr HKCU ...\Extensions\<ID> path kaydı kesinlikle olmamalı!
      assert.equal(nshSrc.includes('WriteRegStr HKCU "Software\\Google\\Chrome\\Extensions'), false);
      assert.equal(nshSrc.includes('WriteRegStr HKCU "Software\\Microsoft\\Edge\\Extensions'), false);
      assert.equal(mainSrc.includes("['add', regKey, '/v', 'path'"), false);

      // Yönetici izni varsa HKLM\SOFTWARE\Policies\...\ExtensionInstallAllowlist eklenmeli ve eski HKCU kilitli kayıtlar silinmeli
      assert.ok(nshSrc.includes('SOFTWARE\\Policies\\Google\\Chrome\\ExtensionInstallAllowlist'));
      assert.ok(nshSrc.includes('SOFTWARE\\Policies\\Microsoft\\Edge\\ExtensionInstallAllowlist'));
      assert.ok(nshSrc.includes(packed.extensionId));
      assert.ok(nshSrc.includes('DeleteRegKey HKCU "Software\\Google\\Chrome\\Extensions\\'));
      assert.equal(pkgJson.build?.nsis?.include, 'build/installer.nsh');

      const extraRes = pkgJson.build?.extraResources || [];
      assert.equal(extraRes.some((r) => r.to === 'extension.crx'), true, 'extraResources extension.crx içermeli');
      assert.equal(extraRes.some((r) => r.to === 'BENI-OKU.txt'), true, 'extraResources BENI-OKU.txt içermeli');

      assert.ok(mainSrc.includes('cleanupLockedCrxRegistryKeys'));
      assert.ok(mainSrc.includes('idm:prepare-chrome-extension-setup'));
      assert.ok(mainSrc.includes('idm:open-browser-extensions-page'));
      assert.ok(mainSrc.includes('idm:open-readme-guide'));
      assert.ok(appSrc.includes('ChromeExtensionSetupModal'));
      assert.ok(appSrc.includes('hasSeenExtensionSetup'));
      assert.ok(appSrc.includes('Kaldır') && appSrc.includes('Paketlenmemiş öğe yükle'));
      assert.ok(appSrc.includes('chrome://extensions sayfasını aç'));
      assert.ok(appSrc.includes('Beni Oku Rehberini Aç'));

      // 4) GitHub Actions çapraz platform derleme workflow (.github/workflows/build.yml) doğrulaması
      const workflowPath = path.join(rootDir, '.github', 'workflows', 'build.yml');
      assert.equal(fs.existsSync(workflowPath), true, '.github/workflows/build.yml bulunmalı');
      const wfSrc = fs.readFileSync(workflowPath, 'utf-8');
      assert.ok(wfSrc.includes('workflow_dispatch'));
      assert.ok(wfSrc.includes('windows-latest') && wfSrc.includes('macos-latest'));
      assert.ok(wfSrc.includes('upload-artifact'));
    }
  );

  await t.test(
    '32) YouTube Oynatma Listesi (Playlist) Hızlı Analizi (--flat-playlist), 2/3 Haneli Numaralandırma ve Alt Klasör Kuyruklama Doğrulaması',
    async () => {
      // 1) Yardımcı biçimlendirme ve sıfır dolgulu numaralandırma doğrulaması
      assert.equal(sanitizePlaylistFolderName('React & Electron: Sıfırdan İleriye? *2026*'), 'React & Electron_ Sıfırdan İleriye_ _2026_');
      assert.equal(formatPlaylistDuration(252), '04:12');
      assert.equal(formatPlaylistDuration(3725), '1:02:05');
      assert.equal(computePlaylistPadDigits(15), 2);
      assert.equal(computePlaylistPadDigits(99), 2);
      assert.equal(computePlaylistPadDigits(120), 3);

      assert.equal(
        formatPlaylistEntryFileName({
          index: 1,
          title: 'Giriş ve Kurulum',
          totalCount: 24,
          addIndexPrefix: true,
          quality: '1080p',
        }),
        '01 - Giriş ve Kurulum.mp4'
      );
      assert.equal(
        formatPlaylistEntryFileName({
          index: 7,
          title: 'Bölüm Özeti',
          totalCount: 135,
          addIndexPrefix: true,
          quality: 'audio',
        }),
        '007 - Bölüm Özeti.mp3'
      );
      assert.equal(
        formatPlaylistEntryFileName({
          index: 3,
          title: 'Numarasız Kayıt',
          totalCount: 24,
          addIndexPrefix: false,
          quality: '720p',
        }),
        'Numarasız Kayıt.mp4'
      );

      // 2) yt-dlp --flat-playlist --dump-single-json --no-warnings argüman ve çıktı doğrulaması
      const playlistMockDir = path.join(testRoot, 'playlist-mock');
      fs.mkdirSync(playlistMockDir, { recursive: true });
      const argsRecordPath = path.join(playlistMockDir, 'ytdlp-args.json');
      const mockYtDlpScript = path.join(playlistMockDir, 'mock-ytdlp-playlist.cjs');

      fs.writeFileSync(
        mockYtDlpScript,
        `
        const fs = require('node:fs');
        const args = process.argv.slice(2);
        if (args.includes('--version')) {
          console.log('2026.01.01');
          process.exit(0);
        }
        if (args.includes('--list-impersonate-targets')) {
          console.log('Client OS Source');
          process.exit(0);
        }
        fs.writeFileSync(${JSON.stringify(argsRecordPath)}, JSON.stringify(args), 'utf-8');
        console.log(JSON.stringify({
          title: 'Node.js Ustalaşma Serisi: 2026',
          uploader: 'Turbo Akademi',
          webpage_url: 'https://www.youtube.com/playlist?list=PL_TEST_123',
          entries: [
            { id: 'vid_alpha01', title: 'Event Loop Mimarisi', duration: 315, ie_key: 'Youtube' },
            { id: 'vid_beta002', title: 'Streams & Backpressure', duration: 640, ie_key: 'Youtube' },
            { id: 'vid_deleted', title: '[Deleted video]', duration: 0, ie_key: 'Youtube' },
            { id: 'vid_gamma03', title: 'Worker Threads', duration: 905, url: 'https://www.youtube.com/watch?v=vid_gamma03' }
          ]
        }));
        `,
        'utf-8'
      );

      const mockStreamEngine = new StreamEngine({
        binDir: playlistMockDir,
        ytDlpPath: mockYtDlpScript,
        ffmpegPath: ffmpegStaticPath,
      });
      const plStorageDir = path.join(testRoot, 'storage-playlist');
      const plBaseDir = path.join(testRoot, 'downloads-playlist');
      const engine = new DownloadEngine({
        storageDir: plStorageDir,
        defaultDownloadDir: plBaseDir,
        streamEngine: mockStreamEngine,
      });

      try {
        const probedList = await engine.probePlaylist(
          'https://www.youtube.com/playlist?list=PL_TEST_123'
        );
        const passedArgs = JSON.parse(fs.readFileSync(argsRecordPath, 'utf-8'));
        assert.ok(passedArgs.includes('--flat-playlist'), '--flat-playlist bayrağı gönderilmeli');
        assert.ok(passedArgs.includes('--dump-single-json'), '--dump-single-json bayrağı gönderilmeli');
        assert.ok(passedArgs.includes('--no-warnings'), '--no-warnings bayrağı gönderilmeli');

        assert.equal(probedList.playlistTitle, 'Node.js Ustalaşma Serisi: 2026');
        assert.equal(probedList.sanitizedFolderName, 'Node.js Ustalaşma Serisi_ 2026');
        assert.equal(probedList.totalCount, 3, 'Silinmiş videolar elenerek 3 geçerli video dönmeli');
        assert.equal(probedList.entries[0].index, 1);
        assert.equal(probedList.entries[0].id, 'vid_alpha01');
        assert.equal(probedList.entries[0].durationText, '05:15');
        assert.equal(probedList.entries[0].url, 'https://www.youtube.com/watch?v=vid_alpha01');

        // 3) Video kalitesinde (720p MP4) kuyruğa ekleme -> Videolar-TIDM\<Temizlenmiş Liste Adı>\01 - ...mp4
        const videoEnq = await engine.enqueuePlaylistDownloads({
          playlistTitle: probedList.playlistTitle,
          entries: probedList.entries.slice(0, 2),
          quality: '720p',
          addIndexPrefix: true,
          totalPlaylistCount: probedList.totalCount,
          startLater: true,
        });

        const expectedVideoSubdir = path.join(
          plBaseDir,
          'Videolar-TIDM',
          'Node.js Ustalaşma Serisi_ 2026'
        );
        assert.equal(videoEnq.addedCount, 2);
        assert.equal(videoEnq.category, 'video');
        assert.equal(videoEnq.targetDir, expectedVideoSubdir);
        assert.equal(videoEnq.items[0].fileName, '01 - Event Loop Mimarisi.mp4');
        assert.equal(videoEnq.items[1].fileName, '02 - Streams & Backpressure.mp4');
        assert.equal(path.dirname(videoEnq.items[0].savePath), expectedVideoSubdir);
        assert.equal(videoEnq.items[0].status, 'queued');

        // 4) Sadece Ses (MP3) seçildiğinde -> Müzik-TIDM\<Temizlenmiş Liste Adı>\001 - ...mp3 (120 videoluk liste simülasyonu)
        const audioEnq = await engine.enqueuePlaylistDownloads({
          playlistTitle: probedList.playlistTitle,
          entries: [probedList.entries[2]],
          quality: 'audio',
          addIndexPrefix: true,
          totalPlaylistCount: 120,
          startLater: true,
        });

        const expectedMusicSubdir = path.join(
          plBaseDir,
          'Müzik-TIDM',
          'Node.js Ustalaşma Serisi_ 2026'
        );
        assert.equal(audioEnq.category, 'music');
        assert.equal(audioEnq.targetDir, expectedMusicSubdir);
        assert.equal(audioEnq.items[0].fileName, '003 - Worker Threads.mp3');
      } finally {
        await engine.shutdown();
      }

      // 5) Arayüz ve IPC bağlantı doğrulaması
      const rootDir = path.join(__dirname, '..');
      const appSrc = fs.readFileSync(path.join(rootDir, 'src', 'App.jsx'), 'utf-8');
      const mainSrc = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf-8');
      const preloadSrc = fs.readFileSync(path.join(rootDir, 'electron', 'preload.js'), 'utf-8');

      assert.ok(mainSrc.includes('idm:probe-playlist') && mainSrc.includes('idm:enqueue-playlist-downloads'));
      assert.ok(preloadSrc.includes('probePlaylist') && preloadSrc.includes('enqueuePlaylistDownloads'));
      assert.ok(appSrc.includes('PlaylistDownloadModal') && appSrc.includes('Oynatma Listesi'));
      assert.ok(appSrc.includes('Listeyi Getir') && appSrc.includes('Tümünü Seç / Temizle'));
      assert.ok(
        appSrc.includes('En İyi MP4') &&
          appSrc.includes('1080p MP4') &&
          appSrc.includes('720p MP4') &&
          appSrc.includes('480p MP4') &&
          appSrc.includes('Sadece Ses (MP3 - En İyi)')
      );
    }
  );

  await t.test(
    '33) Yanlışlıkla HTML Sayfası İndirme Koruması (Content-Type: text/html & application/xhtml+xml -> Genel-TIDM Engeli)',
    async () => {
      assert.equal(isHtmlContentType('text/html; charset=utf-8'), true);
      assert.equal(isHtmlContentType('application/xhtml+xml'), true);
      assert.equal(isHtmlContentType('video/mp4'), false);

      assert.equal(shouldInterceptHtmlResponse('https://dizi.ornek.com/bolum-131', 'text/html; charset=utf-8'), true);
      assert.equal(shouldInterceptHtmlResponse('https://dizi.ornek.com/bolum-131.html', 'text/html'), true);
      assert.equal(shouldInterceptHtmlResponse('https://cdn.ornek.com/arsiv.zip', 'application/zip'), false);

      const bigHtmlBody =
        '<!doctype html><html><head><title>Düz Haber Makalesi</title></head><body>' +
        '<p>Bu sayfada hiçbir video veya oynatıcı yer almamaktadır.</p>'.repeat(3000) +
        '</body></html>'; // ~186 KB HTML belgesi

      const htmlGuardServer = http.createServer((req, res) => {
        if (req.url === '/makale/bolum-131') {
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Length': Buffer.byteLength(bigHtmlBody),
          });
          if (req.method === 'HEAD') return res.end();
          return res.end(bigHtmlBody);
        }
        if (req.url === '/xhtml-sayfa') {
          // HEAD isteğinde Content-Type gizleyen ama GET'te application/xhtml+xml dönen sunucu simülasyonu
          if (req.method === 'HEAD') {
            res.writeHead(405);
            return res.end();
          }
          res.writeHead(200, {
            'Content-Type': 'application/xhtml+xml; charset=utf-8',
          });
          return res.end(bigHtmlBody);
        }
        res.writeHead(404);
        res.end('Not found');
      });

      await new Promise((resolve) => htmlGuardServer.listen(0, '127.0.0.1', resolve));
      const guardPort = htmlGuardServer.address().port;
      const guardBase = `http://127.0.0.1:${guardPort}`;

      const htmlStorageDir = path.join(testRoot, 'storage-html-guard');
      const htmlDownloadDir = path.join(testRoot, 'downloads-html-guard');
      const engine = new DownloadEngine({
        storageDir: htmlStorageDir,
        defaultDownloadDir: htmlDownloadDir,
      });

      try {
        // 1) probeUrl doğrudan anlamlı HTML hatası fırlatmalı
        await assert.rejects(
          () => engine.probeUrl(`${guardBase}/makale/bolum-131`),
          (err) => {
            assert.equal(err.message, HTML_NOT_MEDIA_ERROR_MESSAGE);
            return true;
          }
        );

        // 2) addDownload ile eklenen ~186 KB HTML sayfası Genel-TIDM içine kaydedilmemeli ve anlamlı hata göstermeli
        const task1 = await engine.addDownload({
          url: `${guardBase}/makale/bolum-131`,
        });
        const errored1 = await waitForStatus(engine, task1.id, 'error', 20000);
        assert.equal(errored1.status, 'error');
        assert.equal(
          errored1.error,
          'Bu adres doğrudan medya dosyası değil, HTML web sayfası döndürdü'
        );

        const task2 = await engine.addDownload({
          url: `${guardBase}/xhtml-sayfa`,
        });
        const errored2 = await waitForStatus(engine, task2.id, 'error', 20000);
        assert.equal(errored2.status, 'error');
        assert.equal(
          errored2.error,
          'Bu adres doğrudan medya dosyası değil, HTML web sayfası döndürdü'
        );

        const genelDir = path.join(htmlDownloadDir, 'Genel-TIDM');
        const genelFiles = fs.existsSync(genelDir) ? fs.readdirSync(genelDir) : [];
        assert.equal(
          genelFiles.length,
          0,
          'Genel-TIDM klasörüne ~180 KB HTML web sayfası kesinlikle kaydedilmemeli'
        );
      } finally {
        await engine.shutdown();
        await new Promise((resolve) => htmlGuardServer.close(resolve));
      }
    }
  );

  await t.test(
    '34) Bölüm Sayfası / Gömülü Iframe Video Çözücü (Sibnet, OK.ru, VK, Vidmoly, MP4Upload, Filemoon, Doodstream) ve Eklenti Sıralı Bölüm Yakalayıcı',
    async () => {
      // 1) HTML kaynak ayrıştırıcısı: bilinen tüm player barındırıcılarını ve doğrudan .m3u8 / .mp4 etiketlerini yakalamalı
      const sampleEpisodeHtml = `
        <!doctype html>
        <html>
          <head><title>One Piece 131. Bölüm - Türkçe Altyazılı İzle</title></head>
          <body>
            <iframe data-src="https://video.sibnet.ru/shell.php?videoid=445566"></iframe>
            <iframe src="https://ok.ru/videoembed/11223344"></iframe>
            <iframe src="https://vk.com/video_ext.php?oid=-1&id=2"></iframe>
            <iframe src="https://geo.dailymotion.com/player.html?video=x8test1"></iframe>
            <iframe src="https://vidmoly.to/embed-xyz987.html"></iframe>
            <iframe src="https://www.mp4upload.com/embed-abc123.html"></iframe>
            <iframe src="https://filemoon.sx/e/moon777"></iframe>
            <iframe src="https://doodstream.com/e/dood888"></iframe>
            <script>
              const playerCfg = { file: "https:\\/\\/cdn.ornek.com\\/hls\\/op-131\\/master.m3u8" };
            </script>
          </body>
        </html>
      `;
      assert.equal(extractHtmlPageTitle(sampleEpisodeHtml), 'One Piece 131. Bölüm');
      const extracted = extractMediaCandidatesFromHtml(
        sampleEpisodeHtml,
        'https://anime.ornek.com/one-piece-bolum-131'
      );
      const extractedUrls = extracted.map((c) => c.url);
      assert.equal(extractedUrls[0], 'https://cdn.ornek.com/hls/op-131/master.m3u8', 'Doğrudan .m3u8 öncelikli olmalı');
      assert.ok(extractedUrls.includes('https://video.sibnet.ru/shell.php?videoid=445566'));
      assert.ok(extractedUrls.includes('https://ok.ru/videoembed/11223344'));
      assert.ok(extractedUrls.includes('https://vk.com/video_ext.php?oid=-1&id=2'));
      assert.ok(extractedUrls.includes('https://www.dailymotion.com/video/x8test1'));
      assert.ok(extractedUrls.includes('https://vidmoly.to/embed-xyz987.html'));
      assert.ok(extractedUrls.includes('https://www.mp4upload.com/embed-abc123.html'));
      assert.ok(extractedUrls.includes('https://filemoon.sx/e/moon777'));
      assert.ok(extractedUrls.includes('https://doodstream.com/e/dood888'));

      // 2) Gerçek uçtan uca test: Bölüm HTML sayfası -> Gömülü <iframe> oynatıcı -> HLS (.m3u8) -> Videolar-TIDM içine MP4 indirme
      const episodeServer = http.createServer((req, res) => {
        if (req.url === '/dizi/solo-leveling-bolum-131') {
          const pageHtml = `<!doctype html><html><head><title>Solo Leveling 131. Bölüm HD İzle</title></head><body>
            <div class="player"><iframe data-lazy-src="/embed/özel-oynatici-131"></iframe></div>
          </body></html>`;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(pageHtml);
        }
        if (req.url === '/embed/%C3%B6zel-oynatici-131' || req.url === '/embed/özel-oynatici-131') {
          const iframeHtml = `<!doctype html><html><body>
            <script>var sources = [{ file: "${baseUrl}/hls-cookieless/master.m3u8" }];</script>
          </body></html>`;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(iframeHtml);
        }
        res.writeHead(404);
        res.end('Not Found');
      });

      await new Promise((resolve) => episodeServer.listen(0, '127.0.0.1', resolve));
      const epPort = episodeServer.address().port;
      const epBase = `http://127.0.0.1:${epPort}`;

      const epStorageDir = path.join(testRoot, 'storage-episode-resolver');
      const epDownloadDir = path.join(testRoot, 'downloads-episode-resolver');
      const engine = new DownloadEngine({
        storageDir: epStorageDir,
        defaultDownloadDir: epDownloadDir,
      });

      try {
        // Kullanıcı doğrudan bölüm sayfasının adresini (streamType belirtmeden) ekler:
        const added = await engine.addDownload({
          url: `${epBase}/dizi/solo-leveling-bolum-131`,
          quality: '480p',
        });

        const completed = await waitForStatus(engine, added.id, 'completed', 35000);
        assert.equal(completed.status, 'completed');
        assert.equal(completed.category, 'video', 'Kategori otomatik Videolar olmalı');
        assert.equal(completed.fileName, 'Solo Leveling 131. Bölüm.mp4');
        assert.equal(
          path.dirname(completed.savePath),
          path.join(epDownloadDir, 'Videolar-TIDM'),
          'Çözümlenen bölüm videosu Videolar-TIDM klasörüne kaydedilmeli'
        );
        assert.equal(validateStreamOutputFile(completed.savePath).valid, true);

        const genelDir = path.join(epDownloadDir, 'Genel-TIDM');
        const genelLeftovers = fs.existsSync(genelDir) ? fs.readdirSync(genelDir) : [];
        assert.equal(genelLeftovers.length, 0, 'Genel-TIDM içinde HTML kalıntısı olmamalı');
      } finally {
        await engine.shutdown();
        await new Promise((resolve) => episodeServer.close(resolve));
      }

      // 3) Chrome Eklentisi Sıralı Bölüm Yakalayıcı (detectEpisodeUrlPattern & Popup/Background Entegrasyonu)
      const rootDir = path.join(__dirname, '..');
      const bgSrc = fs.readFileSync(path.join(rootDir, 'chrome-extension', 'background.js'), 'utf-8');
      const popupHtml = fs.readFileSync(path.join(rootDir, 'chrome-extension', 'popup.html'), 'utf-8');
      const popupJs = fs.readFileSync(path.join(rootDir, 'chrome-extension', 'popup.js'), 'utf-8');

      const epFnMatch = bgSrc.match(/function detectEpisodeUrlPattern[\s\S]*?\n\}/);
      assert.ok(epFnMatch, 'detectEpisodeUrlPattern fonksiyonu background.js içinde bulunmalı');
      // eslint-disable-next-line no-new-func
      const evalDetectEpisode = new Function(`${epFnMatch[0]}; return detectEpisodeUrlPattern;`)();

      const p1 = evalDetectEpisode('https://animeizle.ornek.com/bleach-bolum-131');
      assert.equal(p1.detected, true);
      assert.equal(p1.episodeNumber, 131);
      assert.equal(p1.templateUrl, 'https://animeizle.ornek.com/bleach-bolum-*');

      const p2 = evalDetectEpisode('https://dizi.ornek.com/2-sezon/131-bolum-1080p-izle');
      assert.equal(p2.detected, true);
      assert.equal(p2.episodeNumber, 131);
      assert.equal(p2.templateUrl, 'https://dizi.ornek.com/2-sezon/*-bolum-1080p-izle');

      const p3 = evalDetectEpisode('https://anime.ornek.com/izle?anime=naruto&ep=08');
      assert.equal(p3.detected, true);
      assert.equal(p3.episodeNumber, 8);
      assert.equal(p3.padLength, 2);
      assert.equal(p3.templateUrl, 'https://anime.ornek.com/izle?anime=naruto&ep=*');

      assert.ok(popupHtml.includes('Sıralı Bölüm Yakala'));
      assert.ok(popupHtml.includes('seqStartInput') && popupHtml.includes('seqEndInput') && popupHtml.includes('seqWaitInput'));
      assert.ok(popupJs.includes('START_SEQ_CAPTURE') && popupJs.includes('STOP_SEQ_CAPTURE'));
      assert.ok(bgSrc.includes('startSequentialEpisodeCapture') && bgSrc.includes('notifySequentialTabStreamCaptured'));
      assert.ok(bgSrc.includes('forceAutoStart: true'));
    }
  );

  await t.test(
    '35) Tarayıcı Çerezleri (--cookies-from-browser chrome -> edge fallback), Playlist Video URL Koruması ve Private/Sign-in "Tarayıcıda Aç" Doğrulaması',
    async () => {
      assert.deepEqual(BROWSER_COOKIE_CANDIDATES, ['chrome', 'edge']);
      assert.equal(isAuthOrPrivateVideoError('ERROR: [youtube] abc123xyz00: Private video. Sign in if you\'ve been granted access to this video'), true);
      assert.equal(isAuthOrPrivateVideoError('ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you’re not a bot'), true);
      assert.equal(isBrowserCookieAccessError('ERROR: Could not copy Chrome cookie database'), true);
      assert.equal(isBrowserCookieAccessError('Failed to decrypt with DPAPI'), true);

      // 1) parseFlatPlaylistJson: "Video 45", "[Private video]" ve başlıksız kayıtlar gerçek watch?v=<id> ile korunmalı, yalnızca "[Deleted video]" elenmeli
      const parsedFlat = parseFlatPlaylistJson(
        {
          title: 'Karma YouTube Oynatma Listesi',
          entries: [
            { id: 'vid_generic45', title: 'Video 45', duration: 180, ie_key: 'Youtube', url: 'https://www.youtube.com/watch?v=vid_generic45&list=PL_MIX&index=45' },
            { id: 'vid_priv_099', title: '[Private video]', duration: 0, ie_key: 'Youtube' },
            { id: 'vid_deleted1', title: '[Deleted video]', duration: 0, ie_key: 'Youtube' },
            { id: 'vid_deleted2', title: '[Silinmiş video]', duration: 0, ie_key: 'Youtube' },
            { id: 'vid_untitled', title: '', duration: 245, ie_key: 'Youtube' },
          ],
        },
        'https://www.youtube.com/playlist?list=PL_MIX'
      );

      assert.equal(parsedFlat.totalCount, 3, 'Yalnızca [Deleted video] / [Silinmiş video] elenmeli; Video 45, [Private video] ve başlıksız kayıtlar korunmalı');
      assert.equal(parsedFlat.entries[0].title, 'Video 45');
      assert.equal(parsedFlat.entries[0].url, 'https://www.youtube.com/watch?v=vid_generic45');
      assert.equal(parsedFlat.entries[1].title, '[Private video]');
      assert.equal(parsedFlat.entries[1].url, 'https://www.youtube.com/watch?v=vid_priv_099');
      assert.equal(parsedFlat.entries[2].url, 'https://www.youtube.com/watch?v=vid_untitled');

      // 2) Store useBrowserCookies varsayılan olarak açık (true) ve kalıcı olmalı
      const cookieStoreDir = path.join(testRoot, 'storage-cookie-settings');
      const cookieStore = new DownloadStore(cookieStoreDir);
      assert.equal(cookieStore.getSettings().useBrowserCookies, true, 'useBrowserCookies varsayılan olarak true olmalı');
      cookieStore.updateSettings({ useBrowserCookies: false });
      const cookieStoreReloaded = new DownloadStore(cookieStoreDir);
      assert.equal(cookieStoreReloaded.getSettings().useBrowserCookies, false, 'useBrowserCookies: false kalıcı kaydedilmeli');

      // 3) --cookies-from-browser chrome -> edge otomatik fallback (probePlaylist + startStreamDownload)
      const cookieMockDir = path.join(testRoot, 'cookie-fallback-mock');
      fs.mkdirSync(cookieMockDir, { recursive: true });
      const callsLogPath = path.join(cookieMockDir, 'cookie-calls.json');
      const mockCookieYtDlp = path.join(cookieMockDir, 'mock-ytdlp-cookies.cjs');

      // Geçerli örnek bir MP4 dosyasını şablon olarak üretelim (MIN_VALID_STREAM_BYTES üstünde boyut garantisiyle)
      const sampleValidMp4 = path.join(cookieMockDir, 'valid-sample.mp4');
      execFileSync(
        ffmpegStaticPath,
        [
          '-y',
          '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=24:duration=3',
          '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
          '-c:v', 'libx264', '-crf', '10', '-pix_fmt', 'yuv420p',
          '-c:a', 'aac', '-shortest',
          sampleValidMp4,
        ],
        { stdio: 'ignore' }
      );
      assert.ok(fs.statSync(sampleValidMp4).size > MIN_VALID_STREAM_BYTES, 'Örnek MP4 boyutu MIN_VALID_STREAM_BYTES üstünde olmalı');

      fs.writeFileSync(
        mockCookieYtDlp,
        `
        const fs = require('node:fs');
        const args = process.argv.slice(2);
        if (args.includes('--version')) {
          console.log('2026.02.01');
          process.exit(0);
        }
        if (args.includes('--list-impersonate-targets')) {
          console.log('Client OS Source');
          process.exit(0);
        }

        const logFile = ${JSON.stringify(callsLogPath)};
        const prev = fs.existsSync(logFile) ? JSON.parse(fs.readFileSync(logFile, 'utf-8')) : [];
        const cbIdx = args.indexOf('--cookies-from-browser');
        const browserArg = cbIdx >= 0 ? args[cbIdx + 1] : null;
        const targetUrl = args[args.length - 1];
        prev.push({ browserArg, isFlatPlaylist: args.includes('--flat-playlist'), isDumpJson: args.includes('--dump-single-json'), targetUrl });
        fs.writeFileSync(logFile, JSON.stringify(prev, null, 2), 'utf-8');

        // Özel video hatası testi için:
        if (String(targetUrl).includes('priv_locked_99')) {
          console.error("ERROR: [youtube] priv_locked_99: Private video. Sign in if you've been granted access to this video");
          process.exit(1);
        }

        // Chrome çerez veritabanı yok / kilitli simülasyonu -> Edge ile başarılı olsun!
        if (browserArg === 'chrome') {
          console.error('ERROR: Could not copy Chrome cookie database. Browser Chrome not found or locked.');
          process.exit(1);
        }

        if (args.includes('--flat-playlist') && args.includes('--dump-single-json')) {
          console.log(JSON.stringify({
            title: 'Oturumlu Liste',
            entries: [
              { id: 'dQw4w9WgXcQ', title: 'Video 45', duration: 212, ie_key: 'Youtube' }
            ]
          }));
          process.exit(0);
        }

        if (args.includes('--dump-single-json')) {
          console.log(JSON.stringify({
            id: 'dQw4w9WgXcQ',
            title: 'Video 45 Oturumlu',
            ext: 'mp4',
            duration: 1,
            filesize: 24576
          }));
          process.exit(0);
        }

        const outIdx = args.indexOf('-o');
        if (outIdx >= 0) {
          const outTemplate = args[outIdx + 1];
          const finalOut = outTemplate.replace('%(ext)s', 'mp4');
          fs.copyFileSync(${JSON.stringify(sampleValidMp4)}, finalOut);
          console.log('[download] 100% of 24.00KiB in 00:00:01 at 24.00KiB/s');
          process.exit(0);
        }
        process.exit(0);
        `,
        'utf-8'
      );

      const cookieStreamEngine = new StreamEngine({
        binDir: cookieMockDir,
        ytDlpPath: mockCookieYtDlp,
        ffmpegPath: ffmpegStaticPath,
        useBrowserCookies: true,
      });
      const cookieDlStorage = path.join(testRoot, 'storage-cookie-engine');
      const cookieDlDir = path.join(testRoot, 'downloads-cookie-engine');
      const cookieDownloadEngine = new DownloadEngine({
        storageDir: cookieDlStorage,
        defaultDownloadDir: cookieDlDir,
        streamEngine: cookieStreamEngine,
      });

      try {
        // 3a) Playlist analizi: önce chrome denenmeli, hata alınca edge ile başarılı olmalı
        const plResult = await cookieDownloadEngine.probePlaylist('https://www.youtube.com/playlist?list=PL_AUTH_TEST');
        assert.equal(plResult.totalCount, 1);
        assert.equal(plResult.entries[0].title, 'Video 45');
        assert.equal(plResult.entries[0].url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');

        const plCalls = JSON.parse(fs.readFileSync(callsLogPath, 'utf-8'));
        assert.equal(plCalls.length, 2, 'Chrome başarısız olduğunda otomatik Edge fallback çalışmalı');
        assert.equal(plCalls[0].browserArg, 'chrome');
        assert.equal(plCalls[1].browserArg, 'edge');

        // 3b) YouTube video indirme: chrome -> edge fallback ile başarıyla tamamlanmalı
        fs.unlinkSync(callsLogPath);
        const addedOk = await cookieDownloadEngine.addDownload({
          url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          fileName: '01 - Video 45.mp4',
          streamType: 'YOUTUBE',
          quality: '720p',
        });
        const doneOk = await waitForStatus(cookieDownloadEngine, addedOk.id, 'completed', 20000);
        assert.equal(doneOk.status, 'completed');
        const dlCalls = JSON.parse(fs.readFileSync(callsLogPath, 'utf-8'));
        assert.ok(dlCalls.some((c) => c.browserArg === 'chrome'), 'İndirme sırasında önce chrome çerezi denenmeli');
        assert.ok(dlCalls.some((c) => c.browserArg === 'edge'), 'Chrome hata verince edge çerezine geçilmeli');

        // 4) Private video / Sign in hatasında sonsuz "Yeni bağlantı bekleniyor" döngüsüne GİRMEMELİ; anında durup requiresBrowserOpen=true olmalı
        fs.unlinkSync(callsLogPath);
        const addedPriv = await cookieDownloadEngine.addDownload({
          url: 'https://www.youtube.com/watch?v=priv_locked_99',
          fileName: '45 - Gizli Video.mp4',
          streamType: 'YOUTUBE',
          quality: '720p',
        });
        const failedPriv = await waitForStatus(cookieDownloadEngine, addedPriv.id, 'error', 15000);
        assert.equal(failedPriv.status, 'error');
        assert.equal(failedPriv.retryCount || 0, 0, 'Private/Sign-in hatasında gereksiz ağ tekrarı yapılmamalı');
        assert.equal(failedPriv.requiresBrowserOpen, true, 'Kart üzerinde doğrudan Tarayıcıda Aç gösterilmesi için requiresBrowserOpen=true işaretlenmeli');
        assert.equal(failedPriv.refreshWaiting, false, 'Görev Yeni bağlantı bekleniyor moduna sokulmamalı');
        assert.equal(cookieDownloadEngine.getRefreshState().pendingRefreshTaskId, null);

        const refreshCheck = await cookieDownloadEngine.beginRefreshAddress(addedPriv.id);
        assert.equal(refreshCheck.pendingRefreshTaskId, null, 'beginRefreshAddress çağrılsa bile sonsuz bekleme döngüsüne girmemeli');
        assert.equal(refreshCheck.openedDirectly, true);
        assert.equal(refreshCheck.targetPageUrl, 'https://www.youtube.com/watch?v=priv_locked_99');

        // 3c) Tarayıcı oturumu kapatıldığında (--cookies-from-browser gönderilmemeli)
        cookieDownloadEngine.updateSettings({ useBrowserCookies: false });
        fs.unlinkSync(callsLogPath);
        await cookieDownloadEngine.probePlaylist('https://www.youtube.com/playlist?list=PL_NO_COOKIE');
        const noCookieCalls = JSON.parse(fs.readFileSync(callsLogPath, 'utf-8'));
        assert.equal(noCookieCalls.length, 1);
        assert.equal(noCookieCalls[0].browserArg, null, 'Tarayıcı Oturumu kapalıyken --cookies-from-browser eklenmemeli');
      } finally {
        await cookieDownloadEngine.shutdown();
      }

      // 5) Arayüz (App.jsx) ve Electron IPC (main.js / preload.js) doğrulaması
      const rootDir = path.join(__dirname, '..');
      const appSrc = fs.readFileSync(path.join(rootDir, 'src', 'App.jsx'), 'utf-8');
      const mainSrc = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf-8');
      const preloadSrc = fs.readFileSync(path.join(rootDir, 'electron', 'preload.js'), 'utf-8');

      assert.ok(appSrc.includes('Tarayıcı Oturumu'), 'Üst araç çubuğu ve Playlist modalında Tarayıcı Oturumu seçeneği bulunmalı');
      assert.ok(appSrc.includes('Çerez Kullan: Chrome/Edge'), 'Playlist modalında Chrome/Edge çerez etiketi bulunmalı');
      assert.ok(appSrc.includes('Tarayıcıda Aç'), 'Hata kartı üzerinde doğrudan Tarayıcıda Aç butonu bulunmalı');
      assert.ok(appSrc.includes('openExternalUrl'), 'Tarayıcıda Aç butonu openExternalUrl IPC köprüsünü çağırmalı');
      assert.ok(mainSrc.includes("'idm:open-external-url'") && mainSrc.includes('shell.openExternal'), 'main.js içinde shell.openExternal kullanan idm:open-external-url işleyicisi bulunmalı');
      assert.ok(preloadSrc.includes('openExternalUrl'), 'preload.js içinde openExternalUrl tanımlı olmalı');
    }
  );

  await t.test(
    '36) Gerçek İndirme Süresi (durationMs & Duraklatma Hariç elapsedMs), Playlist Bağlamlı URL (watch?v=<id>&list=<playlistId>) ve URL Kopyalama Doğrulaması',
    async () => {
      // 1) formatDownloadDuration biçimlendirme testleri
      assert.equal(formatDownloadDuration(0), '');
      assert.equal(formatDownloadDuration(-50), '');
      assert.equal(formatDownloadDuration(250), '1 sn');
      assert.equal(formatDownloadDuration(18000), '18 sn');
      assert.equal(formatDownloadDuration(120000), '2 dk');
      assert.equal(formatDownloadDuration(134000), '2 dk 14 sn');
      assert.equal(formatDownloadDuration(3734000), '1 sa 2 dk 14 sn');

      // 2) Gerçek indirme süresinde duraklatılan (paused) sürenin hariç tutulduğunu ve durationMs kalıcılığını doğrula
      const durPayload = crypto.randomBytes(96 * 1024); // 96 KB
      const slowServer = http.createServer((req, res) => {
        if (req.method === 'HEAD') {
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': durPayload.length,
            'Accept-Ranges': 'bytes',
          });
          return res.end();
        }
        const range = req.headers.range;
        let start = 0;
        let end = durPayload.length - 1;
        let status = 200;
        if (range) {
          const m = range.match(/bytes=(\d+)-(\d*)/);
          if (m) {
            start = parseInt(m[1], 10);
            end = m[2] ? Math.min(durPayload.length - 1, parseInt(m[2], 10)) : durPayload.length - 1;
            status = 206;
          }
        }
        const slice = durPayload.subarray(start, end + 1);
        const headers = {
          'Content-Type': 'application/octet-stream',
          'Content-Length': slice.length,
          'Accept-Ranges': 'bytes',
        };
        if (status === 206) {
          headers['Content-Range'] = `bytes ${start}-${end}/${durPayload.length}`;
        }
        res.writeHead(status, headers);

        let offset = 0;
        const step = 4096;
        const timer = setInterval(() => {
          if (res.destroyed) {
            clearInterval(timer);
            return;
          }
          const next = slice.subarray(offset, offset + step);
          offset += next.length;
          if (next.length > 0) {
            res.write(next);
          }
          if (offset >= slice.length) {
            clearInterval(timer);
            res.end();
          }
        }, 35);
        req.on('close', () => clearInterval(timer));
      });

      await new Promise((resolve) => slowServer.listen(0, '127.0.0.1', resolve));
      const slowPort = slowServer.address().port;
      const durStorageDir = path.join(testRoot, 'storage-duration-test');
      const durDownloadDir = path.join(testRoot, 'downloads-duration-test');
      const durEngine = new DownloadEngine({
        storageDir: durStorageDir,
        defaultDownloadDir: durDownloadDir,
      });

      try {
        const wallStart = Date.now();
        const added = await durEngine.addDownload({
          url: `http://127.0.0.1:${slowPort}/archive-duration.zip`,
          partsCount: 2,
        });

        // Birkaç parça akmaya başlasın (~120 ms)
        await new Promise((r) => setTimeout(r, 120));
        const pausedSnap = await durEngine.pauseDownload(added.id);
        assert.equal(pausedSnap.status, 'paused');
        const elapsedAtPause = pausedSnap.elapsedMs;
        assert.ok(elapsedAtPause > 0, 'Duraklatma anında aktif elapsedMs > 0 olmalı');

        // 850 ms boyunca duraklatılmış halde bekle -> elapsedMs ARTMAMALI!
        await new Promise((r) => setTimeout(r, 850));
        const stillPaused = durEngine.getDownload(added.id);
        assert.equal(
          stillPaused.elapsedMs,
          elapsedAtPause,
          'Duraklatılmış haldeyken elapsedMs sabit kalmalı (duraklatma süresi hariç tutulmalı)'
        );

        await durEngine.resumeDownload(added.id);
        const completed = await waitForStatus(durEngine, added.id, 'completed', 15000);
        const totalWallMs = Date.now() - wallStart;

        assert.equal(completed.status, 'completed');
        assert.equal(typeof completed.durationMs, 'number');
        assert.ok(completed.durationMs > 0, 'Tamamlanan görevde durationMs kaydedilmeli');
        assert.ok(
          completed.durationMs < totalWallMs - 600,
          `durationMs (${completed.durationMs}ms), 850ms duraklatma içeren toplam duvar süresinden (${totalWallMs}ms) anlamlı ölçüde küçük olmalı`
        );
        assert.ok(
          formatDownloadDuration(completed.durationMs).endsWith('sn'),
          'Kısa indirme süresi "X sn" formatında dönmeli'
        );

        // Diskten yeniden yüklendiğinde durationMs ve elapsedMs korunmalı
        const reloadedStore = new DownloadStore(durStorageDir);
        const savedRecord = reloadedStore.getById(added.id);
        assert.equal(savedRecord.durationMs, completed.durationMs);
        assert.equal(savedRecord.elapsedMs, completed.elapsedMs);
      } finally {
        await durEngine.shutdown();
        await new Promise((resolve) => slowServer.close(resolve));
      }

      // 3) Playlist Bağlamlı URL (playlistId saklama ve watch?v=<id>&list=<playlistId> üretimi)
      assert.equal(
        extractYoutubePlaylistId('https://www.youtube.com/playlist?list=PL_CTX_2026_ABC'),
        'PL_CTX_2026_ABC'
      );
      assert.equal(
        buildPlaylistContextualUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'PL_CTX_2026_ABC'),
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL_CTX_2026_ABC'
      );
      assert.equal(
        buildPlaylistContextualUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ', ''),
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
      );

      const parsedWithList = parseFlatPlaylistJson(
        {
          id: 'PL_FALLBACK_ID',
          title: 'Bağlamlı Oynatma Listesi',
          entries: [{ id: 'dQw4w9WgXcQ', title: 'Bölüm 1', duration: 95, ie_key: 'Youtube' }],
        },
        'https://www.youtube.com/playlist?list=PL_CTX_2026_ABC'
      );
      assert.equal(parsedWithList.playlistId, 'PL_CTX_2026_ABC');

      const parsedFallbackId = parseFlatPlaylistJson(
        {
          id: 'PL_FALLBACK_ID',
          title: 'Yedek ID Listesi',
          entries: [{ id: 'dQw4w9WgXcQ', title: 'Bölüm 1', duration: 95, ie_key: 'Youtube' }],
        },
        'https://www.youtube.com/@ornekkanal/playlists'
      );
      assert.equal(parsedFallbackId.playlistId, 'PL_FALLBACK_ID');

      const plCtxStorage = path.join(testRoot, 'storage-playlist-ctx');
      const plCtxDownloads = path.join(testRoot, 'downloads-playlist-ctx');
      const plCtxEngine = new DownloadEngine({
        storageDir: plCtxStorage,
        defaultDownloadDir: plCtxDownloads,
      });

      try {
        const enqRes = await plCtxEngine.enqueuePlaylistDownloads({
          playlistTitle: parsedWithList.playlistTitle,
          playlistId: parsedWithList.playlistId,
          entries: parsedWithList.entries,
          quality: '720p',
          startLater: true,
        });
        assert.equal(enqRes.playlistId, 'PL_CTX_2026_ABC');
        assert.equal(enqRes.items.length, 1);
        assert.equal(enqRes.items[0].playlistId, 'PL_CTX_2026_ABC');

        // Diskte playlistId kalıcılığını doğrula
        const plCtxStoreReloaded = new DownloadStore(plCtxStorage);
        assert.equal(plCtxStoreReloaded.getById(enqRes.items[0].id).playlistId, 'PL_CTX_2026_ABC');

        // Private/Auth hatası durumunda beginRefreshAddress hedef URL'si watch?v=<id>&list=<playlistId> dönmeli
        const rawInternal = plCtxEngine.items.get(enqRes.items[0].id);
        rawInternal.status = 'error';
        rawInternal.requiresBrowserOpen = true;
        rawInternal.error = 'Private video. Sign in if you have access';
        const directOpenInfo = await plCtxEngine.beginRefreshAddress(rawInternal.id);
        assert.equal(directOpenInfo.openedDirectly, true);
        assert.equal(
          directOpenInfo.targetPageUrl,
          'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL_CTX_2026_ABC'
        );
      } finally {
        await plCtxEngine.shutdown();
      }

      // 4) App.jsx arayüz kontrolleri (URL seçilebilirlik + Kopyalandı ✓ + Sağ Tık URL'yi Kopyala + Gerçek Süre Gösterimi)
      const rootDir = path.join(__dirname, '..');
      const appSrc = fs.readFileSync(path.join(rootDir, 'src', 'App.jsx'), 'utf-8');
      assert.ok(appSrc.includes('select-text') && appSrc.includes("userSelect: 'text'"), 'Detay modalında kaynak URL fareyle seçilebilir olmalı');
      assert.ok(appSrc.includes('Kopyalandı ✓'), 'Detay modalı Kopyala butonunda "Kopyalandı ✓" geri bildirimi bulunmalı');
      assert.ok(
        appSrc.includes('URL&apos;yi Kopyala') || appSrc.includes("URL'yi Kopyala"),
        'Sağ tık menüsünde "URL\'yi Kopyala" seçeneği bulunmalı'
      );
      assert.ok(!appSrc.includes("Kalan: {item.status === 'completed' ? 'Tamamlandı'"), 'Tamamlanan kartta eski "Kalan: Tamamlandı" ifadesi kaldırılmış olmalı');
      assert.ok(appSrc.includes('İndirme Süresi') && appSrc.includes('Süre: '), 'Tamamlanan kart, detay modalı ve tamamlandı penceresinde gerçek indirme süresi gösterilmeli');
      assert.ok(appSrc.includes('resolveItemBrowserUrl') && appSrc.includes('&list='), 'Tarayıcıda Aç butonu playlistId varsa &list=<playlistId> eklemeli');
    }
  );

  await t.test(
    '37) Portable .exe İkonu, 6\'lı Kalıcı Tema Sistemi (neon/dark/light/nature/sage/sea), Kart Sadeleştirme (Favicon & Detay Tablosu) ve Ayarlar Penceresi Doğrulaması',
    async () => {
      const rootDir = path.join(__dirname, '..');

      // 1) package.json portable.icon === win.icon === "assets/icon.ico" ve main.js mainWindow.setIcon doğrulaması
      const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf-8'));
      assert.equal(pkg.build.win.icon, 'assets/icon.ico');
      assert.equal(pkg.build.portable.icon, 'assets/icon.ico');
      assert.equal(pkg.build.portable.icon, pkg.build.win.icon);

      const builderConfig = require('../scripts/electron-builder.cjs')();
      assert.equal(builderConfig.win.icon, 'assets/icon.ico');
      assert.equal(Object.prototype.hasOwnProperty.call(builderConfig.portable, 'icon'), false);

      const mainSrc = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf-8');
      assert.ok(
        mainSrc.includes('resolveWindowsIconIcoPath') &&
          mainSrc.includes("'assets', 'icon.ico'") &&
          mainSrc.includes('mainWindow.setIcon(winIconPath)'),
        'main.js içinde mainWindow.setIcon doğrudan assets/icon.ico yoluna bağlanmalı'
      );

      // 2) 6'lı Tema Sistemi: varsayılan "neon", normalizeThemeId ve kalıcı kayıt doğrulaması
      assert.deepEqual(VALID_THEME_IDS, ['neon', 'dark', 'light', 'nature', 'sage', 'sea']);
      assert.equal(normalizeThemeId('SEA'), 'sea');
      assert.equal(normalizeThemeId('  sage '), 'sage');
      assert.equal(normalizeThemeId('gecersiz_tema'), 'neon');
      assert.equal(normalizeThemeId(null, 'dark'), 'dark');

      const themeStoreDir = path.join(testRoot, 'storage-themes-test');
      const themeDownloadsDir = path.join(testRoot, 'downloads-themes-test');
      const themeEngine = new DownloadEngine({
        storageDir: themeStoreDir,
        defaultDownloadDir: themeDownloadsDir,
      });

      try {
        assert.equal(themeEngine.getSettings().theme, 'neon', 'Varsayılan tema "neon" olmalı');

        for (const themeId of VALID_THEME_IDS) {
          const updated = themeEngine.updateSettings({ theme: themeId });
          assert.equal(updated.theme, themeId);
          const reloadedStore = new DownloadStore(themeStoreDir);
          assert.equal(reloadedStore.getSettings().theme, themeId, `${themeId} teması diske kalıcı yazılmalı`);
        }

        // Geçersiz tema verildiğinde mevcut geçerli temayı korumalı
        const fallbackRes = themeEngine.updateSettings({ theme: 'unknown-xyz' });
        assert.equal(fallbackRes.theme, 'sea');
      } finally {
        await themeEngine.shutdown();
      }

      // index.css 6 tema CSS seçicilerini ve temel renk kodlarını eksiksiz içermeli
      const cssSrc = fs.readFileSync(path.join(rootDir, 'src', 'index.css'), 'utf-8');
      for (const themeId of VALID_THEME_IDS) {
        assert.ok(
          cssSrc.includes(`[data-theme="${themeId}"]`),
          `index.css içinde [data-theme="${themeId}"] tanımlı olmalı`
        );
      }
      assert.ok(cssSrc.toLowerCase().includes('#090d16'), 'neon zemin rengi (#090D16) bulunmalı');
      assert.ok(cssSrc.toLowerCase().includes('#121316') && cssSrc.toLowerCase().includes('#1a1c20'), 'dark zemin/kart renkleri bulunmalı');
      assert.ok(cssSrc.toLowerCase().includes('#f5f7fa') && cssSrc.toLowerCase().includes('#0284c7'), 'light zemin/vurgu renkleri bulunmalı');
      assert.ok(cssSrc.toLowerCase().includes('#16a34a') && cssSrc.includes('234, 179, 8'), 'nature zümrüt yeşili ve altın sarısı bulunmalı');
      assert.ok(
        cssSrc.toLowerCase().includes('#f6f3ec') &&
          cssSrc.toLowerCase().includes('#e4dfd5') &&
          cssSrc.toLowerCase().includes('#3f7263') &&
          cssSrc.includes('217, 119, 6'),
        'sage krem-kum zemin, taş grisi kenarlık, adaçayı yeşili ve sıcak amber bulunmalı'
      );
      assert.ok(!cssSrc.toLowerCase().includes('#2e7d5b'), 'Eski parlak sage yeşili (#2E7D5B) kaldırılmış olmalı');
      assert.ok(cssSrc.toLowerCase().includes('linear-gradient(90deg, #0284c7, #0891b2)'), 'sea ilerleme çubuğu turkuaz-deniz mavisi gradyan olmalı');
      assert.ok(cssSrc.toLowerCase().includes('linear-gradient(90deg, #3b82f6, #06b6d4)'), 'neon ilerleme çubuğu elektrik mavisi -> camgöbeği olmalı');
      assert.ok(cssSrc.toLowerCase().includes('--progress-fill: #60a5fa'), 'dark ilerleme çubuğu çelik mavisi (#60A5FA) olmalı');
      for (const cssVar of ['--modal-bg', '--surface-secondary', '--border-color', '--progress-fill', '--progress-track']) {
        const count = cssSrc.split(`${cssVar}:`).length - 1;
        assert.ok(count >= 6, `${cssVar} değişkeni 6 temanın tamamında tanımlı olmalı (bulunan: ${count})`);
      }
      assert.ok(cssSrc.toLowerCase().includes('#f0f7fa') && cssSrc.toLowerCase().includes('#064e4b'), 'sea deniz köpüğü zemin ve koyu petrol yeşili bulunmalı');

      // 3) App.jsx yardımcı fonksiyonlar, kart sadeleştirme ve Ayarlar penceresi doğrulaması
      const appSrc = fs.readFileSync(path.join(rootDir, 'src', 'App.jsx'), 'utf-8');

      // Dosya türüne özel vektör simge kategorisi (resolveFileTypeCategory) çalışma doğrulaması
      const fileTypeFnMatch = appSrc.match(/function resolveFileTypeCategory[\s\S]*?\n\}/);
      assert.ok(fileTypeFnMatch, 'resolveFileTypeCategory fonksiyonu App.jsx içinde bulunmalı');
      // eslint-disable-next-line no-new-func
      const evalFileType = new Function(`${fileTypeFnMatch[0]}; return resolveFileTypeCategory;`)();
      assert.equal(evalFileType({ fileName: 'film.mp4' }), 'video');
      assert.equal(evalFileType({ fileName: 'yayin.ts' }), 'video');
      assert.equal(evalFileType({ fileName: 'sarki.mp3' }), 'music');
      assert.equal(evalFileType({ fileName: 'arsiv.zip' }), 'compressed');
      assert.equal(evalFileType({ fileName: 'rapor.pdf' }), 'document');
      assert.equal(evalFileType({ fileName: 'kurulum.exe' }), 'program');
      assert.equal(evalFileType({ fileName: 'veri.bin' }), 'other');
      assert.equal(evalFileType({ url: 'https://ornek.com/dosya.7z?x=1' }), 'compressed');

      // Favicon / dünya simgesi kaldırılmış, FileTypeIcon kullanılmalı
      assert.ok(appSrc.includes('function FileTypeIcon') && appSrc.includes('<FileTypeIcon item={item} />'), 'İndirme kartında FileTypeIcon kullanılmalı');
      assert.ok(!appSrc.includes('s2/favicons') && !appSrc.includes('SiteSourceIcon'), 'Harici favicon yüklemesi kaldırılmış olmalı');

      // Tamamlanan kartlarda ilerleme ve kanal barı gizlenmeli; sabit yeşil dolgu kalmamalı
      assert.ok(appSrc.includes("{item.status !== 'completed' && ("), 'Tamamlanan kartlarda ilerleme/kanal barı gizlenmeli');
      assert.ok(!appSrc.includes('Birleştirildi'), 'Kart üzerindeki "• Birleştirildi" etiketi kaldırılmış olmalı');
      assert.ok(!appSrc.includes("? 'bg-emerald-500'"), 'İlerleme/kanal barlarında sabit bg-emerald-500 kalmamalı');

      // Bağımsız pencerelerin tema senkronizasyonu
      const preloadSrc = fs.readFileSync(path.join(rootDir, 'electron', 'preload.js'), 'utf-8');
      assert.ok(preloadSrc.includes('onThemeUpdated') && preloadSrc.includes('idm:theme-updated'), 'preload.js onThemeUpdated sağlamalı');
      assert.ok(mainSrc.includes('idm:theme-updated') && mainSrc.includes('THEME_WINDOW_BG'), 'main.js tema değişikliklerini tüm pencerelere yaymalı');
      assert.ok(mainSrc.includes("query: { mode: 'file-info', theme: activeTheme }"), 'Dosya Bilgisi penceresi ?theme= ile açılmalı');
      assert.ok(mainSrc.includes("query: { mode: 'download-complete', theme: activeTheme }"), 'Tamamlandı penceresi ?theme= ile açılmalı');
      assert.ok(!mainSrc.includes("backgroundColor: '#020617'"), 'Bağımsız pencerelerde sabit koyu arka plan kalmamalı');
      assert.ok(appSrc.includes("windowMode === 'download-prompt'"), 'download-prompt modu desteklenmeli');
      const fileInfoSrc = appSrc.slice(appSrc.indexOf('function DownloadFileInfoWindow'), appSrc.indexOf('export default function App'));
      assert.ok(!/bg-slate-(?:950|900|800)/.test(fileInfoSrc), 'DownloadFileInfoWindow içinde sabit koyu slate arka planı kalmamalı');
      assert.ok(fileInfoSrc.includes('var(--surface-secondary)') && fileInfoSrc.includes('var(--modal-bg)'), 'DownloadFileInfoWindow tema değişkenlerine bağlı olmalı');

      // Kart sadeleştirme & Detay penceresi teknik tablo kontrolleri
      assert.ok(appSrc.includes('Teknik İndirme Bilgileri'), 'DownloadDetailModal içinde Teknik İndirme Bilgileri tablosu yer almalı');
      assert.ok(
        appSrc.includes('Dosya Uzantısı') &&
          appSrc.includes('Video / Format Kalitesi') &&
          appSrc.includes('İndirme Motoru') &&
          appSrc.includes('Kanal / Parça Sayısı'),
        'Detay penceresinde uzantı, kalite, motor ve kanal sayısı alanları bulunmalı'
      );
      assert.ok(
        appSrc.includes('title="Klasörü Aç"'),
        'Kart sağ tarafındaki klasör butonu "Klasörü Aç" tooltip ile ikon olarak gösterilmeli'
      );
      assert.ok(
        !appSrc.includes('Kuyruk Bitince Bilgisayarı Kapat'),
        'Üst araç çubuğundaki "Kuyruk Bitince Bilgisayarı Kapat" onay kutusu kaldırılmış olmalı'
      );
      assert.ok(
        appSrc.includes('function SettingsModal') &&
          appSrc.includes('Sistem & Bağlantı Durumu'),
        'Ayarlar modal penceresi ve "Sistem & Bağlantı Durumu" bölümü bulunmalı'
      );
    }
  );

  await t.test(
    '38) Ayarlar İçi Tema, Kompakt Tamamlandı Kartı, Modal Tema Uyumu, Anında Tema Geçişi ve Cloudflare/403 Gizli Çözücü',
    async () => {
      const rootDir = path.resolve(__dirname, '..');
      const appSrc = fs.readFileSync(path.join(rootDir, 'src', 'App.jsx'), 'utf-8');
      const cssSrc = fs.readFileSync(path.join(rootDir, 'src', 'index.css'), 'utf-8');
      const mainSrc = fs.readFileSync(path.join(rootDir, 'electron', 'main.js'), 'utf-8');

      // 1) Tema seçici üst bar yerine Ayarlar modalında ("Görünüm ve Tema") yer almalı
      assert.ok(!appSrc.includes('isThemeMenuOpen') && !appSrc.includes('themeMenuRef'), 'Üst araç çubuğundaki Tema açılır menüsü kaldırılmış olmalı');
      const settingsIdx = appSrc.indexOf('function SettingsModal');
      const settingsEnd = appSrc.indexOf('function MainApp', settingsIdx);
      assert.ok(settingsIdx > 0 && settingsEnd > settingsIdx, 'SettingsModal bloğu bulunmalı');
      const settingsSrc = appSrc.slice(settingsIdx, settingsEnd);
      assert.ok(settingsSrc.includes('Görünüm ve Tema'), 'SettingsModal içinde "Görünüm ve Tema" bölümü olmalı');
      assert.ok(settingsSrc.includes('THEME_OPTIONS.map'), 'SettingsModal 6 tema kartını listelemeli');

      // 2) Tamamlanan kartlar yarı yükseklikte (py-1.5 px-3, space-y-1.5, w-7 h-7) tek yatay satır olmalı ve "%100.0" metnini gizlemeli
      assert.ok(appSrc.includes('{isCompleted ? ('), 'Tamamlanan kart için ayrı kompakt satır düzeni tanımlı olmalı');
      assert.ok(appSrc.includes('<div className="space-y-1.5">'), 'Görev listesi kapsayıcısı space-y-1.5 kullanmalı');
      assert.ok(
        appSrc.includes("isCompleted ? 'rounded-xl py-1.5 px-3' : 'rounded-2xl p-4 space-y-3'"),
        'Tamamlanan kart py-1.5 px-3 yarı yükseklik dolgu kullanmalı'
      );
      assert.ok(
        appSrc.includes("compact ? 'w-7 h-7 rounded-lg'") &&
          appSrc.includes("compact ? 'w-3.5 h-3.5' : 'w-5 h-5'"),
        'Kompakt FileTypeIcon w-7 h-7 ve ikon w-3.5 h-3.5 olmalı'
      );
      const completedBlockStart = appSrc.indexOf('{isCompleted ? (');
      const completedBlockEnd = appSrc.indexOf(') : (\n                  <>', completedBlockStart);
      assert.ok(completedBlockEnd > completedBlockStart, 'Tamamlanan kart JSX bloğu ayrıştırılmalı');
      const completedBlock = appSrc.slice(completedBlockStart, completedBlockEnd);
      assert.ok(
        completedBlock.includes('<FileTypeIcon item={item} compact />') &&
          completedBlock.includes('text-[13px] font-medium truncate') &&
          completedBlock.includes('py-0.5 px-2') &&
          completedBlock.includes('w-7 h-7') &&
          !completedBlock.includes('100.0%') &&
          !completedBlock.includes('%100.0'),
        'Tamamlanan kart yarı yükseklik stilleri ve kompakt ikon içermeli, yüzde metni göstermemeli'
      );

      // 3) BatchDownloadModal ve diğer modallarda sabit koyu/mor sınıflar olmamalı
      const batchIdx = appSrc.indexOf('function BatchDownloadModal');
      const playlistIdx = appSrc.indexOf('function PlaylistDownloadModal');
      assert.ok(batchIdx > 0 && playlistIdx > batchIdx, 'BatchDownloadModal bloğu bulunmalı');
      const batchSrc = appSrc.slice(batchIdx, playlistIdx);
      assert.ok(
        !/\bbg-slate-(?:950|900|800|700)\b/.test(batchSrc) &&
          !/\b(?:bg|text|border)-indigo-/.test(batchSrc),
        'BatchDownloadModal sabit slate-900/800/700 veya indigo sınıfları içermemeli'
      );
      assert.ok(
        batchSrc.includes('var(--modal-bg)') && batchSrc.includes('var(--surface-secondary)'),
        'BatchDownloadModal tema CSS değişkenlerini kullanmalı'
      );
      assert.ok(!/\bbg-indigo-600\b/.test(appSrc), 'App.jsx içinde sabit bg-indigo-600 kalmamalı');

      // 4) Anında ve takılmasız tema geçişi (theme-switching + double rAF)
      assert.ok(
        cssSrc.includes('html.theme-switching *') && cssSrc.includes('transition: none !important'),
        'index.css içinde html.theme-switching anlık geçiş kuralı olmalı'
      );
      assert.ok(
        appSrc.includes('function applyUiThemeInstant') &&
          appSrc.includes("root.classList.add('theme-switching')") &&
          appSrc.includes('requestAnimationFrame'),
        'App.jsx tema geçişinde theme-switching + requestAnimationFrame kullanmalı'
      );

      // 5) Gizli BrowserWindow Cloudflare/Medya Çözücü yardımcı doğrulaması ve Uçtan Uca HTTP 403 Toplu Bölüm Akışı
      assert.ok(
        mainSrc.includes('resolveMediaWithHiddenBrowser') &&
          mainSrc.includes('hiddenBrowserResolver: resolveMediaWithHiddenBrowser') &&
          mainSrc.includes('setAudioMuted(true)'),
        'main.js sessiz gizli BrowserWindow medya çözücüyü kaydetmeli'
      );
      assert.equal(isCapturedMediaStreamUrl('https://cdn.site.com/hls/master.m3u8?t=1').matched, true);
      assert.equal(isCapturedMediaStreamUrl('https://cdn.site.com/stream/playlist.mpd').matched, true);
      assert.equal(isCapturedMediaStreamUrl('https://cdn.site.com/video/1080p.mp4?token=abc').matched, true);
      assert.equal(isCapturedMediaStreamUrl('https://cdn.site.com/hls/seg-0012.ts').matched, false);
      assert.equal(isCapturedMediaStreamUrl('https://cdn.site.com/dash/chunk-1.m4s').matched, false);
      assert.equal(isCapturedMediaStreamUrl('https://ads.doubleclick.net/video/promo.mp4').matched, false);
      assert.equal(isCloudflareOrBotBlockTitle('Just a moment...'), true);
      assert.equal(isCloudflareOrBotBlockTitle('Attention Required! | Cloudflare'), true);
      assert.equal(sanitizeResolvedEpisodeTitle('Just a moment...', 'https://site.com/dizi/bolum-12'), 'bolum-12');
      assert.equal(sanitizeResolvedEpisodeTitle('Süper Dizi 1. Bölüm - Full HD İzle', 'https://site.com/bolum-1'), 'Süper Dizi 1. Bölüm');

      // Mock HTTP sunucu (403 Cloudflare HTML sayfaları + gerçek HTTP 403 .zip dosyası)
      const cfServer = http.createServer((req, res) => {
        if (req.url === '/dosya/kilitli.zip') {
          res.writeHead(403, { 'Content-Type': 'application/octet-stream' });
          res.end('Forbidden zip');
          return;
        }
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><title>Just a moment...</title><body>Checking your browser...</body></html>');
      });
      await new Promise((resolve) => cfServer.listen(0, '127.0.0.1', resolve));
      const { port: cfPort } = cfServer.address();

      const cfMockDir = path.join(testRoot, 'cf-hidden-resolver-test');
      fs.mkdirSync(cfMockDir, { recursive: true });
      const sampleMp4 = path.join(cfMockDir, 'sample-ep.mp4');
      execFileSync(
        ffmpegStaticPath,
        [
          '-y',
          '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=24:duration=3',
          '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
          '-c:v', 'libx264', '-crf', '10', '-pix_fmt', 'yuv420p',
          '-c:a', 'aac', '-shortest',
          sampleMp4,
        ],
        { stdio: 'ignore' }
      );
      assert.ok(fs.statSync(sampleMp4).size > MIN_VALID_STREAM_BYTES, 'Örnek MP4 MIN_VALID_STREAM_BYTES üstünde olmalı');

      const cfLogPath = path.join(cfMockDir, 'ytdlp-calls.json');
      const mockYtDlpCf = path.join(cfMockDir, 'mock-ytdlp-cf.cjs');
      fs.writeFileSync(
        mockYtDlpCf,
        `
        const fs = require('node:fs');
        const path = require('node:path');
        const args = process.argv.slice(2);
        if (args.includes('--version')) { console.log('2026.02.01'); process.exit(0); }
        if (args.includes('--list-impersonate-targets')) { console.log('Client OS Source'); process.exit(0); }
        const headers = [];
        for (let i = 0; i < args.length; i++) {
          if (args[i] === '--add-header' && args[i + 1]) headers.push(args[i + 1]);
        }
        const targetUrl = args[args.length - 1];
        const logFile = ${JSON.stringify(cfLogPath)};
        const prev = fs.existsSync(logFile) ? JSON.parse(fs.readFileSync(logFile, 'utf-8')) : [];
        prev.push({ targetUrl, headers, forceGeneric: args.includes('--force-generic-extractor'), impersonate: args.includes('--impersonate') });
        fs.writeFileSync(logFile, JSON.stringify(prev, null, 2), 'utf-8');

        // Ham Cloudflare korumalı bölüm sayfasında gerçek yt-dlp gibi HTTP 403 hatası ver
        if (String(targetUrl).includes('/izle/')) {
          console.error('ERROR: [generic] Unable to download webpage: HTTP Error 403: Forbidden');
          process.exit(1);
        }

        if (args.includes('--dump-single-json')) {
          console.log(JSON.stringify({
            id: 'ep1',
            title: 'Gizli Cozulen Bolum',
            ext: 'mp4',
            duration: 3,
            filesize: 81920
          }));
          process.exit(0);
        }

        const outIdx = args.indexOf('-o');
        const outTmpl = outIdx >= 0 ? args[outIdx + 1] : '';
        const finalOut = outTmpl.replace('%(ext)s', 'mp4');
        fs.mkdirSync(path.dirname(finalOut), { recursive: true });
        fs.copyFileSync(${JSON.stringify(sampleMp4)}, finalOut);
        console.log('download:[TURBO_PROG]|100.0%|81920|81920|81920|81920|0|1|1');
        process.exit(0);
        `,
        'utf-8'
      );

      const resolvedUrls = [];
      const mockHiddenResolver = async (pageUrl) => {
        resolvedUrls.push(pageUrl);
        if (pageUrl.endsWith('/bolum-1')) {
          return {
            url: `https://cdn.example.invalid/hls/bolum-1/master.m3u8?token=tk1`,
            referer: pageUrl,
            userAgent: 'TurboIDM-HiddenUA/131.0',
            cookie: 'cf_clearance=ok1',
            title: 'Harika Dizi 1. Bolum',
            preserveUserAgent: true,
          };
        }
        if (pageUrl.endsWith('/bolum-2')) {
          return {
            url: `https://cdn.example.invalid/mp4/bolum-2.mp4?token=tk2`,
            referer: pageUrl,
            userAgent: 'TurboIDM-HiddenUA/131.0',
            cookie: 'cf_clearance=ok2',
            title: 'Just a moment...',
            preserveUserAgent: true,
          };
        }
        throw new Error('Medya akışı yakalanamadı');
      };

      const cfStreamEngine = new StreamEngine({
        binDir: cfMockDir,
        ytDlpPath: mockYtDlpCf,
        ffmpegPath: ffmpegStaticPath,
        hiddenBrowserResolver: mockHiddenResolver,
      });

      const cfEngine = new DownloadEngine({
        storageDir: path.join(cfMockDir, 'store'),
        defaultDownloadDir: path.join(cfMockDir, 'downloads'),
        streamEngine: cfStreamEngine,
        maxRetries: 0,
      });

      try {
        // Doğrudan HTTP 403 .zip dosyası gizli tarayıcıyı tetiklemeden normal HTTP 403 hatası vermeli
        await assert.rejects(
          () => cfEngine.probeUrl(`http://127.0.0.1:${cfPort}/dosya/kilitli.zip`),
          /HTTP 403/
        );
        assert.equal(resolvedUrls.length, 0, '.zip için gizli tarayıcı tetiklenmemeli');

        // Toplu bölüm linkleri (HTTP 403 Cloudflare HTML) gizli çözücü üzerinden çözülüp Videolar-TIDM'ye indirilmeli
        const ep1Url = `http://127.0.0.1:${cfPort}/izle/bolum-1`;
        const ep2Url = `http://127.0.0.1:${cfPort}/izle/bolum-2`;

        const batchRes = await cfEngine.enqueueBatchDownloads([
          { url: ep1Url },
          { url: ep2Url },
        ]);
        assert.equal(batchRes.addedCount, 2);

        const [done1, done2] = await Promise.all([
          waitForStatus(cfEngine, batchRes.items[0].id, 'completed', 25000),
          waitForStatus(cfEngine, batchRes.items[1].id, 'completed', 25000),
        ]);
        assert.equal(done1.status, 'completed');
        assert.equal(done2.status, 'completed');
        assert.ok(done1.savePath.includes(DEFAULT_CATEGORY_SUBFOLDERS.video), '1. bölüm Videolar-TIDM klasörüne inmeli');
        assert.ok(done2.savePath.includes(DEFAULT_CATEGORY_SUBFOLDERS.video), '2. bölüm Videolar-TIDM klasörüne inmeli');
        assert.ok(fs.existsSync(done1.savePath) && fs.statSync(done1.savePath).size > MIN_VALID_STREAM_BYTES);
        assert.ok(fs.existsSync(done2.savePath) && fs.statSync(done2.savePath).size > MIN_VALID_STREAM_BYTES);
        assert.equal(resolvedUrls.length, 2, 'Her iki Cloudflare bölümü de gizli çözücüden geçmiş olmalı');

        // User-Agent korunmuş ve --impersonate kapatılmış olmalı
        const callLog = JSON.parse(fs.readFileSync(cfLogPath, 'utf-8'));
        assert.ok(
          callLog.some((c) => c.headers.some((h) => h === 'User-Agent:TurboIDM-HiddenUA/131.0') && c.impersonate === false),
          'Gizli çözücüden gelen User-Agent yt-dlp çağrısında korunmalı'
        );
      } finally {
        await cfEngine.shutdown();
        cfServer.close();
      }
    }
  );
});
