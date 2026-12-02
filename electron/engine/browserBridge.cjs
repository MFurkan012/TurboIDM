const http = require('node:http');
const { formatCookiesInput, detectCategory, detectStreamType } = require('./downloadEngine.cjs');

const DEFAULT_BRIDGE_TOKEN = 'turboidm-local-bridge-v1';
const PORT_START = 17890;
const PORT_END = 17899;
const MAX_BODY_BYTES = 1024 * 1024;

function isLoopbackAddress(addr) {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function isAllowedOrigin(origin) {
  // MV3 Service Worker veya yerel test araçları Origin göndermeyebilir
  if (!origin) return true;
  if (origin.startsWith('chrome-extension://')) return true;
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) return true;
  return false;
}

function extractValidHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // ignore
  }
  return '';
}

function extractOriginFromUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin;
    }
  } catch {
    // ignore
  }
  return '';
}

function isGenericOrMaskedStreamFileName(fileName = '') {
  const trimmed = String(fileName || '').trim();
  if (!trimmed) return true;
  if (/\.(?:unknown_video|txt|png|jpg|jpeg|html|htm|php)$/i.test(trimmed)) return true;
  const stem = trimmed
    .replace(/(?:\.(?:m3u8|mpd|txt|png|jpg|jpeg|html|htm|php|unknown_video|mp4|webm|mkv|ts))+$/i, '')
    .trim()
    .toLowerCase();
  return (
    !stem ||
    stem === 'master' ||
    stem === 'playlist' ||
    stem === 'chunklist' ||
    stem === 'index' ||
    stem === 'manifest' ||
    stem === 'videoplayback' ||
    stem === 'stream' ||
    stem === 'hls' ||
    stem === 'video' ||
    stem === 'oynatici-akisi' ||
    stem === 'preview' ||
    stem === 'view' ||
    stem === 'edit' ||
    stem === 'video_ext' ||
    stem === 'shell' ||
    stem === 'player' ||
    stem === 'embed' ||
    /^embed[-_]/i.test(stem)
  );
}

function cleanPageTitleToMp4Name(rawTitle = '') {
  const cleaned = String(rawTitle || '')
    .replace(/\s*[-|–—]\s*(YouTube|Dailymotion)\s*$/i, '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const truncated = cleaned.length > 120 ? cleaned.slice(0, 120).trim() : cleaned;
  return /\.(mp4|mkv|webm|mp3)$/i.test(truncated) ? truncated : `${truncated}.mp4`;
}

function sanitizeCookieItems(cookieItems) {
  if (!Array.isArray(cookieItems)) return [];
  const cleaned = [];
  for (const item of cookieItems) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || '').replace(/[\t\r\n]/g, '').trim();
    const domain = String(item.domain || '').replace(/[\t\r\n]/g, '').trim();
    if (!name || !domain) continue;
    cleaned.push({
      domain,
      hostOnly: Boolean(item.hostOnly),
      path: String(item.path || '/').replace(/[\t\r\n]/g, '').trim() || '/',
      secure: Boolean(item.secure),
      expirationDate: Number.isFinite(item.expirationDate) && item.expirationDate > 0
        ? Math.floor(item.expirationDate)
        : 0,
      name,
      value: String(item.value ?? '').replace(/[\t\r\n]/g, ''),
    });
  }
  return cleaned;
}

/**
 * Chrome Eklentisi ile Masaüstü Uygulaması arasındaki yerel HTTP köprüsü.
 * Yalnızca 127.0.0.1 arayüzünü dinler ve sadece chrome-extension:// veya yerel istekleri kabul eder.
 */
class BrowserBridgeServer {
  constructor({
    version = '1.0.0',
    token = DEFAULT_BRIDGE_TOKEN,
    portStart = PORT_START,
    portEnd = PORT_END,
    getSettings,
    getPendingRefreshTaskId,
    onRefreshAddress,
    onEnqueue,
  }) {
    this.version = version;
    this.token = token;
    this.portStart = portStart;
    this.portEnd = portEnd;
    this.getSettings = getSettings || (() => ({}));
    this.getPendingRefreshTaskId = getPendingRefreshTaskId || (() => null);
    this.onRefreshAddress = onRefreshAddress || null;
    this.onEnqueue = onEnqueue || (async () => ({}));
    this.server = null;
    this.port = null;
  }

  async start() {
    if (this.server && this.port) return this.port;

    for (let port = this.portStart; port <= this.portEnd; port += 1) {
      try {
        await this._listenOnPort(port);
        this.port = port;
        return port;
      } catch (err) {
        if (err && err.code === 'EADDRINUSE') {
          continue;
        }
        throw err;
      }
    }

    throw new Error(`Yerel dinleyici için uygun port bulunamadı (${this.portStart}-${this.portEnd}).`);
  }

  _listenOnPort(port) {
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => this._handleRequest(req, res));

      const onError = (err) => {
        srv.close();
        reject(err);
      };

      srv.once('error', onError);
      srv.listen(port, '127.0.0.1', () => {
        srv.off('error', onError);
        this.server = srv;
        resolve(port);
      });
    });
  }

  async stop() {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    this.port = null;
    await new Promise((resolve) => srv.close(() => resolve()));
  }

  _setCorsHeaders(req, res) {
    const origin = req.headers.origin;
    if (origin && isAllowedOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    } else if (!origin) {
      res.setHeader('Access-Control-Allow-Origin', 'http://127.0.0.1');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-TurboIDM-Token, X-TurboIDM-Client');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }

  _sendJson(res, statusCode, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
  }

  async _handleRequest(req, res) {
    // 1. Sadece yerel soket bağlantılarına izin ver
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      return this._sendJson(res, 403, { error: 'Yalnızca yerel bağlantılara izin verilir.' });
    }

    // 2. Origin kontrolü: Sadece chrome-extension:// veya localhost/127.0.0.1
    const origin = req.headers.origin || '';
    if (!isAllowedOrigin(origin)) {
      return this._sendJson(res, 403, { error: 'Yetkisiz Origin kaynağı reddedildi.' });
    }

    this._setCorsHeaders(req, res);

    // CORS Preflight (OPTIONS)
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    const parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${this.port || this.portStart}`);

    // GET /ping
    if (req.method === 'GET' && parsedUrl.pathname === '/ping') {
      return this._sendJson(res, 200, {
        status: 'ok',
        version: this.version,
        port: this.port,
        pendingRefreshTaskId: this.getPendingRefreshTaskId() || null,
        settings: this.getSettings(),
      });
    }

    // POST /enqueue
    if (req.method === 'POST' && parsedUrl.pathname === '/enqueue') {
      const clientToken = req.headers['x-turboidm-token'];
      if (clientToken !== this.token) {
        return this._sendJson(res, 401, { error: 'Geçersiz veya eksik güvenlik anahtarı (X-TurboIDM-Token).' });
      }

      let rawBody = '';
      try {
        rawBody = await this._readBody(req);
      } catch (err) {
        return this._sendJson(res, 413, { error: err.message });
      }

      let body;
      try {
        body = JSON.parse(rawBody || '{}');
      } catch {
        return this._sendJson(res, 400, { error: 'Geçersiz JSON gövdesi.' });
      }

      if (!body.url || typeof body.url !== 'string') {
        return this._sendJson(res, 400, { error: 'Geçerli bir indirme URL adresi gereklidir.' });
      }

      let targetUrl;
      try {
        targetUrl = new URL(body.url.trim());
      } catch {
        return this._sendJson(res, 400, { error: 'Geçersiz URL formatı.' });
      }

      if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
        return this._sendJson(res, 400, { error: 'Yalnızca HTTP ve HTTPS bağlantıları desteklenir.' });
      }

      const rawFileName = typeof body.filename === 'string' ? body.filename.trim() : '';
      const rawPageTitle = typeof body.pageTitle === 'string' ? body.pageTitle.trim() : '';
      const cleanPageUrl = extractValidHttpUrl(body.pageUrl);
      const cleanFrameUrl = extractValidHttpUrl(body.frameUrl);
      const explicitReferrer =
        typeof body.referrer === 'string' && body.referrer.trim() ? body.referrer.trim() : '';
      // onBeforeSendHeaders ile yakalanan özel Referer varsa (ana sekme URL'sinden farklıysa) onu koru;
      // aksi halde gömülü iframe (frameUrl) || explicitReferrer || pageUrl önceliğini uygula
      const cleanReferrer =
        (explicitReferrer && explicitReferrer !== cleanPageUrl ? explicitReferrer : '') ||
        cleanFrameUrl ||
        explicitReferrer ||
        cleanPageUrl;

      const incomingHeaders =
        body.headers && typeof body.headers === 'object' && !Array.isArray(body.headers)
          ? { ...body.headers }
          : {};

      // Orijinal Origin başlığını koru; yoksa frameUrl, Referer veya pageUrl üzerinden türet
      const hasOriginHeader = Object.keys(incomingHeaders).some((k) => k.toLowerCase() === 'origin');
      if (!hasOriginHeader) {
        const derivedOrigin = extractOriginFromUrl(cleanReferrer || cleanFrameUrl || cleanPageUrl);
        if (derivedOrigin) {
          incomingHeaders.Origin = derivedOrigin;
        }
      }

      // Akış motorunun 403 / Unsupported URL durumunda önce iframe, sonra kaynak sayfaya dönebilmesi için adresleri taşı
      if (cleanFrameUrl) {
        incomingHeaders['X-TurboIDM-Frame-Url'] = cleanFrameUrl;
      }
      if (cleanPageUrl) {
        incomingHeaders['X-TurboIDM-Page-Url'] = cleanPageUrl;
      }
      if (rawPageTitle) {
        incomingHeaders['X-TurboIDM-Page-Title'] = rawPageTitle;
      }

      const detectedStream = detectStreamType({
        fileName: rawFileName,
        url: targetUrl.toString(),
        streamType: body.streamType,
      });

      let cleanFileName = rawFileName;
      if (detectedStream && isGenericOrMaskedStreamFileName(rawFileName) && rawPageTitle) {
        cleanFileName = cleanPageTitleToMp4Name(rawPageTitle) || rawFileName;
      } else if (detectedStream && /\.(?:txt|unknown_video)$/i.test(rawFileName)) {
        cleanFileName = rawFileName.replace(/(?:\.(?:txt|unknown_video))+$/i, '.mp4');
      }

      const cleanCookieItems = sanitizeCookieItems(body.cookieItems);
      if (detectedStream && cleanCookieItems.length > 0) {
        incomingHeaders['X-TurboIDM-Cookie-Items'] = Buffer.from(
          JSON.stringify(cleanCookieItems),
          'utf-8'
        ).toString('base64');
      }

      const normalizedPayload = {
        url: targetUrl.toString(),
        pageUrl: cleanPageUrl,
        frameUrl: cleanFrameUrl,
        filename: cleanFileName,
        referrer: cleanReferrer,
        userAgent: typeof body.userAgent === 'string' ? body.userAgent.trim() : '',
        cookies: formatCookiesInput(body.cookies),
        cookieItems: cleanCookieItems,
        streamType: detectedStream,
        category: detectCategory(cleanFileName, targetUrl.toString(), detectedStream),
        headers: incomingHeaders,
        forceAutoStart: Boolean(body.forceAutoStart),
        startLater: Boolean(body.startLater),
      };

      try {
        const pendingRefreshId = this.getPendingRefreshTaskId() || null;
        if (pendingRefreshId && typeof this.onRefreshAddress === 'function') {
          const refreshResult = await this.onRefreshAddress(pendingRefreshId, normalizedPayload);
          if (refreshResult) {
            return this._sendJson(res, 200, {
              status: 'ok',
              mode: 'refreshed',
              refreshedTaskId: pendingRefreshId,
              ...refreshResult,
            });
          }
        }

        const result = await this.onEnqueue(normalizedPayload);
        return this._sendJson(res, 200, {
          status: 'ok',
          ...result,
        });
      } catch (err) {
        return this._sendJson(res, 500, { error: err.message || 'İndirme kuyruğa eklenemedi.' });
      }
    }

    return this._sendJson(res, 404, { error: 'Endpoint bulunamadı.' });
  }

  _readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > MAX_BODY_BYTES) {
          req.destroy();
          reject(new Error('İstek boyutu sınırı aşıldı.'));
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
      req.on('error', reject);
    });
  }
}

module.exports = {
  BrowserBridgeServer,
  DEFAULT_BRIDGE_TOKEN,
  PORT_START,
  PORT_END,
};
