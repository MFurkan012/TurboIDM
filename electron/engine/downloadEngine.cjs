const EventEmitter = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const {
  DownloadStore,
  CATEGORY_DEFINITIONS,
  DEFAULT_CATEGORY_SUBFOLDERS,
  VALID_CATEGORY_IDS,
  VALID_THEME_IDS,
  normalizeThemeId,
} = require('./store.cjs');
const {
  StreamEngine,
  QUALITY_PRESETS,
  HTML_NOT_MEDIA_ERROR_MESSAGE,
  createHtmlNotMediaError,
  isAuthOrPrivateVideoError,
  extractYoutubePlaylistId,
  buildPlaylistContextualUrl,
  sanitizePlaylistFolderName,
  clampStreamConnections,
  getQualityPreset,
  resolveStreamCategory,
  identifyStreamKind,
  isStreamOrYoutubeUrl,
  validateStreamOutputFile,
  isCapturedMediaStreamUrl,
  sanitizeResolvedEpisodeTitle,
  isCloudflareOrBotBlockTitle,
} = require('./streamEngine.cjs');

/**
 * Milisaniye cinsinden gerçek indirme süresini okunabilir Türkçe metne biçimlendirir.
 * Örnekler: 18000 -> "18 sn", 134000 -> "2 dk 14 sn", 3734000 -> "1 sa 2 dk 14 sn"
 */
function formatDownloadDuration(durationMs) {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0) {
    return '';
  }
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    if (seconds > 0) return `${hours} sa ${minutes} dk ${seconds} sn`;
    if (minutes > 0) return `${hours} sa ${minutes} dk`;
    return `${hours} sa`;
  }
  if (minutes > 0) {
    if (seconds > 0) return `${minutes} dk ${seconds} sn`;
    return `${minutes} dk`;
  }
  return `${totalSeconds} sn`;
}

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) TurboIDM/1.0';

const CATEGORY_EXTENSIONS = {
  video: new Set([
    '.mp4', '.mkv', '.webm', '.avi', '.mov', '.ts', '.flv', '.wmv', '.m4v', '.mpeg', '.mpg', '.m3u8', '.mpd',
  ]),
  music: new Set(['.mp3', '.flac', '.wav', '.m4a', '.ogg', '.aac', '.opus', '.wma']),
  compressed: new Set(['.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz', '.tgz', '.cab']),
  document: new Set([
    '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.csv', '.epub', '.rtf', '.odt', '.md',
  ]),
  program: new Set(['.exe', '.msi', '.iso', '.apk', '.dmg', '.deb', '.rpm', '.msix']),
};

function matchExtensionCategory(ext) {
  const lower = String(ext || '').toLowerCase();
  if (!lower) return null;
  if (CATEGORY_EXTENSIONS.video.has(lower)) return 'video';
  if (CATEGORY_EXTENSIONS.music.has(lower)) return 'music';
  if (CATEGORY_EXTENSIONS.compressed.has(lower)) return 'compressed';
  if (CATEGORY_EXTENSIONS.document.has(lower)) return 'document';
  if (CATEGORY_EXTENSIONS.program.has(lower)) return 'program';
  return null;
}

function detectStreamType({ fileName = '', url = '', contentType = '', streamType = '' } = {}) {
  const kind = identifyStreamKind(url, streamType);
  if (kind) return kind;

  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (mime === 'application/vnd.apple.mpegurl' || mime === 'application/x-mpegurl' || mime === 'audio/mpegurl' || mime === 'audio/x-mpegurl') {
    return 'HLS';
  }
  if (mime === 'application/dash+xml') {
    return 'DASH';
  }

  const ext = path.extname(fileName || '').toLowerCase();
  if (ext === '.m3u8') return 'HLS';
  if (ext === '.mpd') return 'DASH';

  return null;
}

function detectCategory(fileName, url = '', streamType = null, quality = null) {
  const detectedStream = streamType || detectStreamType({ fileName, url });
  if (detectedStream === 'YOUTUBE' || detectedStream === 'HLS' || detectedStream === 'DASH') {
    return resolveStreamCategory(quality);
  }

  const byFileExt = matchExtensionCategory(path.extname(fileName || ''));
  if (byFileExt) return byFileExt;

  if (url) {
    try {
      const urlExt = path.extname(new URL(url).pathname || '');
      const byUrlExt = matchExtensionCategory(urlExt);
      if (byUrlExt) return byUrlExt;
    } catch {
      // ignore invalid URL
    }
  }

  return 'other';
}

function sanitizeFileName(name) {
  const cleaned = (name || 'download.bin')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || 'download.bin';
}

function extractFileName(targetUrl, headers = {}) {
  const disposition = headers['content-disposition'];
  if (disposition) {
    const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    if (utf8Match && utf8Match[1]) {
      try {
        return sanitizeFileName(decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, '')));
      } catch {
        // ignore decode error
      }
    }
    const asciiMatch = disposition.match(/filename="?([^";]+)"?/i);
    if (asciiMatch && asciiMatch[1]) {
      return sanitizeFileName(asciiMatch[1].trim());
    }
  }

  try {
    const parsed = new URL(targetUrl);
    const base = path.basename(parsed.pathname);
    if (base && base !== '/') {
      return sanitizeFileName(decodeURIComponent(base));
    }
  } catch {
    // ignore URL error
  }

  return `download_${Date.now()}.bin`;
}

function resolveUniqueFilePath(dir, fileName) {
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(fileName);
  const base = path.basename(fileName, ext);
  let candidate = path.join(dir, fileName);
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base} (${counter})${ext}`);
    counter += 1;
  }
  return candidate;
}

function sanitizeHeaderValue(val) {
  if (val === undefined || val === null) return '';
  return String(val).replace(/[\r\n]+/g, ' ').trim();
}

function formatCookiesInput(cookies) {
  if (!cookies) return '';
  if (typeof cookies === 'string') {
    return sanitizeHeaderValue(cookies);
  }
  if (Array.isArray(cookies)) {
    return cookies
      .filter((c) => c && typeof c.name === 'string' && c.name.trim())
      .map((c) => `${c.name.trim()}=${sanitizeHeaderValue(c.value ?? '')}`)
      .join('; ');
  }
  return '';
}

function buildRequestHeaders({ referrer, userAgent, cookies, headers } = {}) {
  const result = {};

  if (headers && typeof headers === 'object' && !Array.isArray(headers)) {
    const blocked = new Set(['host', 'range', 'content-length', 'connection', 'transfer-encoding']);
    for (const [k, v] of Object.entries(headers)) {
      const cleanKey = String(k || '').trim();
      if (!cleanKey || blocked.has(cleanKey.toLowerCase())) continue;
      const cleanVal = sanitizeHeaderValue(v);
      if (cleanVal) result[cleanKey] = cleanVal;
    }
  }

  const ua = sanitizeHeaderValue(userAgent);
  if (ua) result['User-Agent'] = ua;

  const ref = sanitizeHeaderValue(referrer);
  if (ref) result.Referer = ref;

  const cookieStr = formatCookiesInput(cookies);
  if (cookieStr) result.Cookie = cookieStr;

  return result;
}

const MAX_BATCH_URLS = 1000;

function cleanExtractedUrlCandidate(rawCandidate = '') {
  let candidate = String(rawCandidate || '').trim();
  while (candidate.length > 0) {
    const last = candidate[candidate.length - 1];
    if (',.;:!?\'"`'.includes(last)) {
      candidate = candidate.slice(0, -1);
      continue;
    }
    if (last === ')') {
      const opens = (candidate.match(/\(/g) || []).length;
      const closes = (candidate.match(/\)/g) || []).length;
      if (closes > opens) {
        candidate = candidate.slice(0, -1);
        continue;
      }
    }
    if (last === ']') {
      const opens = (candidate.match(/\[/g) || []).length;
      const closes = (candidate.match(/\]/g) || []).length;
      if (closes > opens) {
        candidate = candidate.slice(0, -1);
        continue;
      }
    }
    if (last === '}') {
      const opens = (candidate.match(/\{/g) || []).length;
      const closes = (candidate.match(/\}/g) || []).length;
      if (closes > opens) {
        candidate = candidate.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return candidate;
}

/**
 * Çok satırlı metin, HTML veya karma içerik içindeki tüm geçerli HTTP/HTTPS URL'lerini ayıklar.
 */
function extractBatchUrlsFromText(rawText = '') {
  if (!rawText || typeof rawText !== 'string') return [];
  const matches = rawText.match(/https?:\/\/[^\s"'<>`]+/gi) || [];
  const seen = new Set();
  const result = [];

  for (const raw of matches) {
    if (result.length >= MAX_BATCH_URLS) break;
    const cleaned = cleanExtractedUrlCandidate(raw);
    if (!cleaned) continue;
    try {
      const parsed = new URL(cleaned);
      if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
        continue;
      }
      const normalized = parsed.toString();
      if (!seen.has(normalized) && !seen.has(cleaned)) {
        seen.add(normalized);
        seen.add(cleaned);
        result.push(cleaned);
      }
    } catch {
      // geçersiz URL adayını yoksay
    }
  }

  return result;
}

/**
 * Yıldız (*) joker karakteri içeren şablondan sayı (1-24, basamak dolgulu 01/001) veya harf (a-z / A-Z) aralığı üretir.
 */
function expandWildcardUrlPattern({
  pattern = '',
  rangeType = 'auto',
  start = '1',
  end = '10',
  wildcardLength = 1,
} = {}) {
  const trimmedPattern = String(pattern || '').trim();
  if (!trimmedPattern || !trimmedPattern.includes('*')) {
    return [];
  }
  if (!/^https?:\/\//i.test(trimmedPattern)) {
    return [];
  }

  const startStr = String(start ?? '').trim();
  const endStr = String(end ?? '').trim();
  if (!startStr || !endStr) return [];

  const isLetterInputs = /^[a-zA-Z]$/.test(startStr) && /^[a-zA-Z]$/.test(endStr);
  const resolvedMode =
    rangeType === 'letter' || rangeType === 'alpha'
      ? 'letter'
      : rangeType === 'number'
        ? 'number'
        : isLetterInputs
          ? 'letter'
          : 'number';

  const tokens = [];

  if (resolvedMode === 'letter') {
    if (!isLetterInputs) return [];
    const upperCase = startStr === startStr.toUpperCase() && endStr === endStr.toUpperCase();
    const sCode = (upperCase ? startStr.toUpperCase() : startStr.toLowerCase()).charCodeAt(0);
    const eCode = (upperCase ? endStr.toUpperCase() : endStr.toLowerCase()).charCodeAt(0);
    const step = sCode <= eCode ? 1 : -1;
    for (let code = sCode; step > 0 ? code <= eCode : code >= eCode; code += step) {
      if (tokens.length >= MAX_BATCH_URLS) break;
      tokens.push(String.fromCharCode(code));
    }
  } else {
    if (!/^\d+$/.test(startStr) || !/^\d+$/.test(endStr)) return [];
    const startNum = parseInt(startStr, 10);
    const endNum = parseInt(endStr, 10);
    if (!Number.isFinite(startNum) || !Number.isFinite(endNum)) return [];
    const padLen = Math.max(1, Math.min(8, parseInt(wildcardLength, 10) || 1));
    const step = startNum <= endNum ? 1 : -1;
    for (let n = startNum; step > 0 ? n <= endNum : n >= endNum; n += step) {
      if (tokens.length >= MAX_BATCH_URLS) break;
      tokens.push(String(n).padStart(padLen, '0'));
    }
  }

  const urls = [];
  const seen = new Set();
  for (const token of tokens) {
    const candidate = trimmedPattern.replace(/\*/g, token);
    try {
      const parsed = new URL(candidate);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) {
        if (!seen.has(candidate)) {
          seen.add(candidate);
          urls.push(candidate);
        }
      }
    } catch {
      // geçersiz şablon çıktısını atla
    }
  }

  return urls;
}

/**
 * Çok Parçalı (Multi-Part) HTTP/HTTPS İndirme Motoru
 * - Sunucu Accept-Ranges: bytes destekliyorsa varsayılan 8 paralel parçaya böler
 * - Desteklemiyorsa otomatik tek kanaldan indirir
 * - Parçaları geçici klasörde (.tmp) tutar ve tamamlanınca tek dosyada birleştirir
 * - Pause / Resume / Cancel ve JSON tabanlı durum kalıcılığı sağlar
 */
function isGenericManifestBaseName(rawName = '') {
  const stem = String(rawName || '')
    .replace(/(?:\.(?:m3u8|mpd|txt|png|jpg|jpeg|html|htm|php|unknown_video|mp4|mkv|webm|mp3|m4a|ts))+$/i, '')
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

function normalizeStreamOutputName(rawName, quality = 'best') {
  const preset = getQualityPreset(quality);
  const targetExt = preset.outputExt || '.mp4';
  const cleaned = sanitizeFileName(rawName || 'video');
  const withoutStreamExt =
    cleaned
      .replace(/(?:\.(?:m3u8|mpd|txt|png|jpg|jpeg|html|htm|php|unknown_video|mp4|mkv|webm|mp3|m4a|ts))+$/i, '')
      .trim() || 'video';
  return `${withoutStreamExt}${targetExt}`;
}

function clampMaxConcurrentDownloads(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 1) return 2;
  return Math.max(1, Math.min(5, Math.floor(n)));
}

function getSystemShutdownCommand(platform = process.platform, delaySeconds = 30) {
  const safeDelay = Math.max(0, Math.floor(Number(delaySeconds) || 30));
  if (platform === 'win32') {
    return {
      platform: 'win32',
      command: 'shutdown',
      args: ['-s', '-t', String(safeDelay)],
      immediate: true,
      delaySeconds: safeDelay,
    };
  }
  if (platform === 'darwin') {
    return {
      platform: 'darwin',
      command: 'osascript',
      args: ['-e', 'tell application "System Events" to shut down'],
      fallbackCommand: 'shutdown',
      fallbackArgs: ['-h', '+1'],
      immediate: false,
      delaySeconds: safeDelay,
    };
  }
  return {
    platform,
    command: 'shutdown',
    args: ['-h', `+${Math.max(1, Math.ceil(safeDelay / 60))}`],
    immediate: true,
    delaySeconds: safeDelay,
  };
}

const EXTRA_KNOWN_BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico', '.bmp', '.avif', '.tiff',
  '.json', '.xml', '.TORRENT'.toLowerCase(), '.apk', '.ipa', '.jar', '.bin', '.img', '.dmg',
]);

function isHtmlContentType(contentType = '') {
  const mime = String(contentType || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  return mime === 'text/html' || mime === 'application/xhtml+xml';
}

function hasKnownNonHtmlFileExtension(rawUrl = '', contentDisposition = '') {
  if (contentDisposition && /attachment/i.test(String(contentDisposition))) {
    const dispName = extractFileName('http://localhost/', {
      'content-disposition': String(contentDisposition),
    });
    const dispExt = path.extname(dispName || '').toLowerCase();
    if (
      dispExt &&
      dispExt !== '.html' &&
      dispExt !== '.htm' &&
      (Boolean(matchExtensionCategory(dispExt)) || EXTRA_KNOWN_BINARY_EXTENSIONS.has(dispExt))
    ) {
      return true;
    }
  }

  try {
    const parsed = new URL(String(rawUrl || '').trim());
    const ext = path.extname(parsed.pathname || '').toLowerCase();
    if (
      !ext ||
      ext === '.html' ||
      ext === '.htm' ||
      ext === '.xhtml' ||
      ext === '.php' ||
      ext === '.asp' ||
      ext === '.aspx' ||
      ext === '.jsp'
    ) {
      return false;
    }
    return Boolean(matchExtensionCategory(ext)) || EXTRA_KNOWN_BINARY_EXTENSIONS.has(ext);
  } catch {
    return false;
  }
}

function shouldInterceptHtmlResponse(rawUrl = '', contentType = '', contentDisposition = '') {
  if (!isHtmlContentType(contentType)) return false;
  if (hasKnownNonHtmlFileExtension(rawUrl, contentDisposition)) return false;
  return true;
}

function computePlaylistPadDigits(totalCount) {
  const n = Math.max(1, Math.floor(Number(totalCount) || 1));
  if (n >= 100) {
    return Math.max(3, String(n).length);
  }
  return 2;
}

function formatPlaylistEntryFileName({
  index = 1,
  title = 'Video',
  totalCount = 1,
  addIndexPrefix = true,
  quality = 'best',
} = {}) {
  const preset = getQualityPreset(quality);
  const ext = preset.outputExt || '.mp4';
  const cleanTitle = sanitizeFileName(String(title || `Video ${index}`))
    .replace(/\.(?:mp4|mp3|mkv|webm|m4a)$/i, '')
    .trim() || `Video ${index}`;

  if (!addIndexPrefix) {
    return `${cleanTitle}${ext}`;
  }
  const padDigits = computePlaylistPadDigits(totalCount);
  const prefix = String(Math.max(1, Math.floor(Number(index) || 1))).padStart(padDigits, '0');
  return `${prefix} - ${cleanTitle}${ext}`;
}

/**
 * Geçici ağ / soket / 5xx hatalarını kalıcı hatalardan (403, 404, sahte yanıt, HTML web sayfası, Unsupported URL) ayırır.
 */
function isTransientNetworkError(err) {
  if (!err) return false;
  if (
    err.isRejectedStreamPayload ||
    err.isHtmlPageNotMedia ||
    err.isUnexpectedHtmlResponse ||
    err.requiresBrowserAuth ||
    err.isAuthOrPrivateVideo ||
    isAuthOrPrivateVideoError(err)
  ) {
    return false;
  }
  if (err.isTransient === true) return true;

  const code = String(err.code || '').toUpperCase();
  if (
    [
      'ECONNRESET',
      'ETIMEDOUT',
      'ESOCKETTIMEDOUT',
      'ECONNREFUSED',
      'EAI_AGAIN',
      'ENOTFOUND',
      'EPIPE',
      'EHOSTUNREACH',
      'ENETUNREACH',
      'UND_ERR_SOCKET',
      'UND_ERR_CONNECT_TIMEOUT',
    ].includes(code)
  ) {
    return true;
  }

  const msg = String(err.message || err || '').toLowerCase();
  if (
    msg.startsWith('sunucu video akışını reddetti') ||
    msg.includes('html web sayfası döndürdü') ||
    msg.includes('unsupported url') ||
    msg.includes('geçersiz url') ||
    /\bhttp(?:\s+error)?\s+(?:400|401|403|404|405|410|416)\b/i.test(msg) ||
    msg.includes('403: forbidden') ||
    msg.includes('404: not found')
  ) {
    return false;
  }

  return (
    /\bhttp(?:\s+error)?\s+(?:408|429|500|502|503|504)\b/i.test(msg) ||
    msg.includes('zaman aşımına uğradı') ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('bağlantısı erken kesildi') ||
    msg.includes('socket hang up') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('network error') ||
    msg.includes('unable to download')
  );
}

class DownloadEngine extends EventEmitter {
  constructor({
    storageDir,
    defaultDownloadDir,
    tempDir,
    streamEngine,
    hiddenBrowserResolver = null,
    binDir,
    retryDelayMs = 5000,
    maxRetries = 2,
    schedulerIntervalMs = 15000,
    nowProvider = () => new Date(),
  }) {
    super();
    this.storageDir = storageDir;
    this.tempRootDir = tempDir || path.join(storageDir, 'temp_parts');
    this.store = new DownloadStore(storageDir);
    const initialUseCookies = this.store.getSettings().useBrowserCookies !== false;
    this.streamEngine =
      streamEngine ||
      new StreamEngine({
        binDir,
        useBrowserCookies: initialUseCookies,
        hiddenBrowserResolver,
      });
    this.streamEngine.setUseBrowserCookies?.(initialUseCookies);
    if (typeof hiddenBrowserResolver === 'function') {
      this.streamEngine.setHiddenBrowserResolver?.(hiddenBrowserResolver);
    }
    this.retryDelayMs = Number.isFinite(retryDelayMs) && retryDelayMs >= 0 ? retryDelayMs : 5000;
    this.maxRetries = Number.isFinite(maxRetries) && maxRetries >= 0 ? Math.floor(maxRetries) : 2;
    this.schedulerIntervalMs =
      Number.isFinite(schedulerIntervalMs) && schedulerIntervalMs > 0 ? schedulerIntervalMs : 15000;
    this._nowProvider = typeof nowProvider === 'function' ? nowProvider : () => new Date();

    if (!this.store.getSettings().downloadDir && defaultDownloadDir) {
      this.store.updateSettings({ downloadDir: defaultDownloadDir });
    }

    fs.mkdirSync(this.tempRootDir, { recursive: true });

    // Bellekteki canlı görev kontrolcüleri ve aktif slot takibi
    this.activeTasks = new Map();
    this.runningSlotIds = new Set();
    this._retryWaitAbortMap = new Map();
    this.pendingRefreshTaskId = null;
    this._queueSeq = Date.now();
    this._completedInCurrentBatch = false;
    this._isShuttingDown = false;
    this.lastTriggeredMinute = null;
    this._schedulerBusy = false;
    this._schedulerSessionActive = false;
    this._schedulerTimer = null;

    // Global HTTP hız sınırlayıcı (Token Bucket) durumu
    this._throttleBucket = {
      tokens: 0,
      lastRefillMs: Date.now(),
      initializedRateBps: 0,
    };
    this._throttleWaiters = [];
    this._throttleTimer = null;

    // Hızlı erişim için indirme kayıtları haritası
    this.items = new Map();
    for (const saved of this.store.getAll()) {
      const savedOrder =
        typeof saved.queueOrder === 'number' ? saved.queueOrder : saved.createdAt || Date.now();
      if (savedOrder >= this._queueSeq) {
        this._queueSeq = savedOrder + 1;
      }
      this.items.set(saved.id, {
        ...saved,
        playlistId: saved.playlistId || null,
        elapsedMs:
          typeof saved.elapsedMs === 'number' && Number.isFinite(saved.elapsedMs) && saved.elapsedMs >= 0
            ? saved.elapsedMs
            : 0,
        durationMs:
          typeof saved.durationMs === 'number' && Number.isFinite(saved.durationMs) && saved.durationMs > 0
            ? saved.durationMs
            : null,
        _activeStartedAtMs: null,
        queueOrder: savedOrder,
        retryCount: saved.retryCount || 0,
        speedBps: 0,
        etaSeconds: null,
      });
    }

    // Arka plan zamanlayıcı kontrol döngüsü (varsayılan her 15 saniyede bir sistem saatini kontrol eder)
    this._startSchedulerLoop();
  }

  _startActiveTimer(item) {
    if (!item || item.status === 'completed') return;
    if (typeof item._activeStartedAtMs !== 'number' || item._activeStartedAtMs <= 0) {
      item._activeStartedAtMs = Date.now();
    }
  }

  _flushActiveTimer(item, stopTimer = true) {
    if (!item) return 0;
    if (typeof item._activeStartedAtMs === 'number' && item._activeStartedAtMs > 0) {
      const delta = Math.max(0, Date.now() - item._activeStartedAtMs);
      item.elapsedMs =
        (typeof item.elapsedMs === 'number' && Number.isFinite(item.elapsedMs) ? item.elapsedMs : 0) +
        delta;
      item._activeStartedAtMs = stopTimer ? null : Date.now();
    }
    return item.elapsedMs || 0;
  }

  _resetActiveTimer(item) {
    if (!item) return;
    item.elapsedMs = 0;
    item.durationMs = null;
    item._activeStartedAtMs = null;
  }

  _getLiveElapsedMs(item) {
    if (!item) return 0;
    const base =
      typeof item.elapsedMs === 'number' && Number.isFinite(item.elapsedMs) && item.elapsedMs > 0
        ? item.elapsedMs
        : 0;
    if (typeof item._activeStartedAtMs === 'number' && item._activeStartedAtMs > 0) {
      return Math.round(base + Math.max(0, Date.now() - item._activeStartedAtMs));
    }
    return Math.round(base);
  }

  _startSchedulerLoop() {
    if (this._schedulerTimer) {
      clearInterval(this._schedulerTimer);
    }
    this._schedulerTimer = setInterval(() => {
      this._checkSchedulerTick().catch((err) => {
        console.error('[Scheduler] Zamanlayıcı kontrol hatası:', err.message);
      });
    }, this.schedulerIntervalMs);
    this._schedulerTimer.unref?.();
  }

  _formatLocalHHMM(dateObj) {
    const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  _formatLocalMinuteStamp(dateObj) {
    const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
    const yyyy = d.getFullYear();
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mo}-${dd} ${this._formatLocalHHMM(d)}`;
  }

  getSchedulerSettings() {
    return this.store.getSchedulerSettings();
  }

  updateSchedulerSettings(partial = {}) {
    const prev = this.store.getSchedulerSettings();
    const updated = this.store.updateSchedulerSettings(partial);

    if (
      prev.enabled !== updated.enabled ||
      prev.startTime !== updated.startTime ||
      prev.stopEnabled !== updated.stopEnabled ||
      prev.stopTime !== updated.stopTime
    ) {
      this.lastTriggeredMinute = null;
    }
    if (!updated.enabled) {
      this._schedulerSessionActive = false;
    }

    this.emit('scheduler-settings', updated);
    this.emit('settings', this.getSettings());
    return updated;
  }

  async _checkSchedulerTick(customDate = null) {
    if (this._isShuttingDown || this._schedulerBusy) return null;

    const sched = this.getSchedulerSettings();
    if (!sched.enabled) return null;

    const now = customDate instanceof Date ? customDate : this._nowProvider();
    const currentHHMM = this._formatLocalHHMM(now);
    const minuteStamp = this._formatLocalMinuteStamp(now);

    if (this.lastTriggeredMinute === minuteStamp) {
      return null;
    }

    // 1) Başlangıç Saati eşleşmesi -> Kuyruktaki (queued) ve duraklatılmış (paused) görevleri başlat
    if (currentHHMM === sched.startTime) {
      this.lastTriggeredMinute = minuteStamp;
      this._schedulerBusy = true;
      this._schedulerSessionActive = true;
      try {
        await this.resumeAllDownloads();
        const payload = { action: 'start', time: currentHHMM, minuteStamp };
        this.emit('scheduler-triggered', payload);
        return payload;
      } finally {
        this._schedulerBusy = false;
      }
    }

    // 2) Durdurma Saati eşleşmesi -> Aktif görevleri güvenli duraklat ve gerekirse 30 sn kapatma uyarısını tetikle
    if (sched.stopEnabled && currentHHMM === sched.stopTime) {
      this.lastTriggeredMinute = minuteStamp;
      this._schedulerBusy = true;
      this._schedulerSessionActive = false;
      try {
        await this.pauseAllDownloads();
        const shouldShutdown = Boolean(sched.shutdownAfterStop);
        if (shouldShutdown) {
          this.updateSchedulerSettings({ shutdownAfterStop: false });
          this.emit('queue-shutdown-triggered', { reason: 'scheduler-stop', delaySeconds: 30 });
        }
        const payload = {
          action: 'stop',
          time: currentHHMM,
          minuteStamp,
          shutdownTriggered: shouldShutdown,
        };
        this.emit('scheduler-triggered', payload);
        return payload;
      } finally {
        this._schedulerBusy = false;
      }
    }

    return null;
  }

  _getOrderedQueuedItems() {
    return Array.from(this.items.values())
      .filter((it) => it.status === 'queued')
      .sort((a, b) => (a.queueOrder || 0) - (b.queueOrder || 0));
  }

  _getQueuePositionMap() {
    const map = new Map();
    const queued = this._getOrderedQueuedItems();
    queued.forEach((it, idx) => {
      map.set(it.id, idx + 1);
    });
    return map;
  }

  getDownloads() {
    const posMap = this._getQueuePositionMap();
    return Array.from(this.items.values())
      .sort((a, b) => {
        if (a.status === 'queued' && b.status === 'queued') {
          return (a.queueOrder || 0) - (b.queueOrder || 0);
        }
        return b.createdAt - a.createdAt;
      })
      .map((it) => this._clonePublicItem(it, posMap.get(it.id) || null));
  }

  getDownload(id) {
    const item = this.items.get(id);
    if (!item) return null;
    const posMap = item.status === 'queued' ? this._getQueuePositionMap() : null;
    return this._clonePublicItem(item, posMap ? posMap.get(id) || null : null);
  }

  getSettings() {
    return this.store.getSettings();
  }

  updateSettings(partial = {}) {
    const cleanPartial = { ...partial };
    if (cleanPartial.maxConcurrentDownloads !== undefined) {
      cleanPartial.maxConcurrentDownloads = clampMaxConcurrentDownloads(
        cleanPartial.maxConcurrentDownloads
      );
    }
    if (cleanPartial.speedLimitMBps !== undefined) {
      const lim = Number(cleanPartial.speedLimitMBps);
      cleanPartial.speedLimitMBps = Number.isFinite(lim) && lim > 0 ? lim : 0;
    }
    if (cleanPartial.shutdownOnComplete !== undefined) {
      cleanPartial.shutdownOnComplete = Boolean(cleanPartial.shutdownOnComplete);
    }
    if (cleanPartial.useBrowserCookies !== undefined) {
      cleanPartial.useBrowserCookies = Boolean(cleanPartial.useBrowserCookies);
    }
    if (cleanPartial.theme !== undefined) {
      cleanPartial.theme = normalizeThemeId(cleanPartial.theme, this.getSettings().theme || 'neon');
    }

    const updated = this.store.updateSettings(cleanPartial);
    this.streamEngine.setUseBrowserCookies?.(updated.useBrowserCookies !== false);
    this._onSpeedLimitUpdated();
    this.emit('settings', updated);
    this.emit('category-settings', this.getCategorySettings());
    this._processQueue();
    return updated;
  }

  getBaseDownloadDir() {
    return this.getSettings().downloadDir || path.join(this.storageDir, 'downloads');
  }

  resolveCategoryFolder(category) {
    const safeCat = VALID_CATEGORY_IDS.has(category) ? category : 'other';
    const customPaths = this.store.getCategoryPaths();
    if (customPaths[safeCat] && typeof customPaths[safeCat] === 'string' && customPaths[safeCat].trim()) {
      return customPaths[safeCat].trim();
    }
    const subfolder = DEFAULT_CATEGORY_SUBFOLDERS[safeCat] || 'Genel';
    return path.join(this.getBaseDownloadDir(), subfolder);
  }

  getCategorySettings() {
    const baseDownloadDir = this.getBaseDownloadDir();
    const customPaths = this.store.getCategoryPaths();
    const categories = CATEGORY_DEFINITIONS.map((def) => {
      const defaultPath = path.join(baseDownloadDir, def.subfolder);
      const customPath = customPaths[def.id] || '';
      return {
        id: def.id,
        label: def.label,
        subfolder: def.subfolder,
        defaultPath,
        customPath,
        effectivePath: customPath || defaultPath,
      };
    });

    const pathsByCategory = Object.fromEntries(
      categories.map((c) => [c.id, c.effectivePath])
    );

    return {
      baseDownloadDir,
      categories,
      pathsByCategory,
    };
  }

  updateCategoryPath(category, customPath) {
    if (!VALID_CATEGORY_IDS.has(category)) {
      throw new Error(`Geçersiz kategori: ${category}`);
    }
    const trimmed = typeof customPath === 'string' ? customPath.trim() : '';
    if (trimmed) {
      fs.mkdirSync(trimmed, { recursive: true });
    }
    this.store.updateCategoryPath(category, trimmed);
    const catSettings = this.getCategorySettings();
    this.emit('category-settings', catSettings);
    this.emit('settings', this.getSettings());
    return catSettings;
  }

  _getSpeedLimitBps() {
    const mbps = Number(this.getSettings().speedLimitMBps);
    if (!Number.isFinite(mbps) || mbps <= 0) return 0;
    return Math.round(mbps * 1024 * 1024);
  }

  _getPerTaskStreamRateLimitBps() {
    const totalBps = this._getSpeedLimitBps();
    if (totalBps <= 0) return 0;
    const activeCount = Math.max(1, this.runningSlotIds.size);
    return Math.max(16 * 1024, Math.floor(totalBps / activeCount));
  }

  _onSpeedLimitUpdated() {
    const rateBps = this._getSpeedLimitBps();
    const now = Date.now();
    if (rateBps <= 0) {
      this._throttleBucket.tokens = 0;
      this._throttleBucket.initializedRateBps = 0;
      this._throttleBucket.lastRefillMs = now;
      this._serviceThrottleQueue();
      return;
    }

    if (this._throttleBucket.initializedRateBps !== rateBps) {
      const initialBurst = Math.min(32 * 1024, Math.max(4096, Math.round(rateBps * 0.04)));
      this._throttleBucket.tokens = Math.min(this._throttleBucket.tokens || initialBurst, initialBurst);
      this._throttleBucket.initializedRateBps = rateBps;
      this._throttleBucket.lastRefillMs = now;
    }
    this._serviceThrottleQueue();
  }

  _refillThrottleBucket() {
    const rateBps = this._getSpeedLimitBps();
    const now = Date.now();
    if (rateBps <= 0) {
      this._throttleBucket.tokens = Number.POSITIVE_INFINITY;
      this._throttleBucket.lastRefillMs = now;
      return rateBps;
    }

    if (this._throttleBucket.initializedRateBps !== rateBps) {
      this._throttleBucket.initializedRateBps = rateBps;
      this._throttleBucket.tokens = Math.min(32 * 1024, Math.max(4096, Math.round(rateBps * 0.04)));
      this._throttleBucket.lastRefillMs = now;
      return rateBps;
    }

    const elapsedMs = Math.max(0, now - this._throttleBucket.lastRefillMs);
    if (elapsedMs > 0) {
      const added = (rateBps * elapsedMs) / 1000;
      const maxBurst = Math.max(16 * 1024, Math.round(rateBps * 0.2));
      this._throttleBucket.tokens = Math.min(maxBurst, this._throttleBucket.tokens + added);
      this._throttleBucket.lastRefillMs = now;
    }
    return rateBps;
  }

  _serviceThrottleQueue() {
    if (this._throttleWaiters.length === 0) {
      if (this._throttleTimer) {
        clearInterval(this._throttleTimer);
        this._throttleTimer = null;
      }
      return;
    }

    const rateBps = this._refillThrottleBucket();

    while (this._throttleWaiters.length > 0) {
      const head = this._throttleWaiters[0];
      if (head.isAborted && head.isAborted()) {
        this._throttleWaiters.shift();
        head.resolve();
        continue;
      }

      if (rateBps <= 0) {
        this._throttleWaiters.shift();
        head.resolve();
        continue;
      }

      if (this._throttleBucket.tokens >= head.bytes) {
        this._throttleBucket.tokens -= head.bytes;
        this._throttleWaiters.shift();
        head.resolve();
      } else {
        break;
      }
    }

    if (this._throttleWaiters.length > 0 && !this._throttleTimer) {
      this._throttleTimer = setInterval(() => this._serviceThrottleQueue(), 20);
      if (typeof this._throttleTimer.unref === 'function') {
        this._throttleTimer.unref();
      }
    } else if (this._throttleWaiters.length === 0 && this._throttleTimer) {
      clearInterval(this._throttleTimer);
      this._throttleTimer = null;
    }
  }

  _acquireSpeedTokens(byteCount, isAborted) {
    if (byteCount <= 0) return Promise.resolve();
    const rateBps = this._refillThrottleBucket();
    if (rateBps <= 0 || (isAborted && isAborted())) {
      return Promise.resolve();
    }

    if (this._throttleWaiters.length === 0 && this._throttleBucket.tokens >= byteCount) {
      this._throttleBucket.tokens -= byteCount;
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      this._throttleWaiters.push({ bytes: byteCount, isAborted, resolve });
      this._serviceThrottleQueue();
    });
  }

  async checkStreamHealth(options = { autoDownload: true }) {
    return this.streamEngine.healthCheck(options);
  }

  getStreamHealth() {
    return this.streamEngine.getHealthStatus();
  }

  async probePlaylist(playlistUrl, customHeaders = {}, options = {}) {
    const baseHeaders = customHeaders && typeof customHeaders === 'object' ? customHeaders : {};
    const effectiveOptions = {
      useBrowserCookies: this.getSettings().useBrowserCookies !== false,
      ...(options || {}),
    };
    return this.streamEngine.probePlaylist(playlistUrl, baseHeaders, effectiveOptions);
  }

  setHiddenBrowserResolver(resolverFn) {
    if (this.streamEngine && typeof this.streamEngine.setHiddenBrowserResolver === 'function') {
      this.streamEngine.setHiddenBrowserResolver(resolverFn);
    }
  }

  _shouldTryHiddenBrowserOnHttpFailure(probeOrErr, customHeaders = {}) {
    if (!this.streamEngine?.hasHiddenBrowserResolver?.()) return false;
    if (customHeaders && customHeaders['X-TurboIDM-Direct-Http']) return false;
    const targetUrl = String(probeOrErr?.finalUrl || probeOrErr?.url || '').trim();
    if (!targetUrl || hasKnownNonHtmlFileExtension(targetUrl)) return false;

    const status = Number(probeOrErr?.statusCode) || 0;
    const contentType = String(
      probeOrErr?.contentType || probeOrErr?.headers?.['content-type'] || ''
    ).toLowerCase();
    const looksHtml =
      contentType.includes('text/html') || contentType.includes('application/xhtml+xml');
    if (looksHtml) return true;
    return status === 403 || status === 429 || status === 503;
  }

  async _resolveHtmlPageToStreamProbe(pageUrl, baseHeaders = {}) {
    const resolved = await this.streamEngine.resolvePageStream(pageUrl, baseHeaders);
    return {
      ...resolved,
      isStream: true,
      resolvedFromHtmlPage: true,
      category: 'video',
    };
  }

  /**
   * URL'nin başlıklarını (Content-Length, Accept-Ranges, dosya adı) veya YouTube/HLS/DASH formatlarını sorgular.
   * Yanıt Content-Type: text/html veya application/xhtml+xml ise ve URL bilinen bir dosya uzantısı (.html/.htm hariç)
   * taşımıyorsa otomatik olarak Sayfa / Iframe Akış Çözücüye devreder.
   */
  async probeUrl(rawUrl, customHeaders = {}, maxRedirects = 10) {
    const baseHeaders = customHeaders && typeof customHeaders === 'object' ? customHeaders : {};

    if (isStreamOrYoutubeUrl(rawUrl)) {
      try {
        const streamProbe = await this.streamEngine.probeStream(rawUrl, baseHeaders);
        return {
          ...streamProbe,
          category: 'video',
        };
      } catch (err) {
        const kind = identifyStreamKind(rawUrl);
        if (kind === 'YOUTUBE') {
          throw err;
        }
        // HLS/DASH ön analizinde yt-dlp hata verirse varsayılan kalite seçenekleriyle yine de indirmeye izin ver
        const fallbackName = normalizeStreamOutputName(extractFileName(rawUrl), 'best');
        return {
          isStream: true,
          streamType: kind || 'HLS',
          category: 'video',
          finalUrl: rawUrl,
          fileName: fallbackName,
          totalBytes: 0,
          supportsRange: false,
          qualities: QUALITY_PRESETS.map((q) => ({
            id: q.id,
            label: q.label,
            available: true,
            outputExt: q.outputExt,
            estimatedBytes: null,
          })),
          probeWarning: err.message,
        };
      }
    }

    const headResult = await this._sendProbeRequest(rawUrl, 'HEAD', baseHeaders, maxRedirects).catch(() => null);

    if (headResult && headResult.statusCode >= 200 && headResult.statusCode < 400) {
      if (
        shouldInterceptHtmlResponse(
          headResult.finalUrl,
          headResult.headers['content-type'],
          headResult.headers['content-disposition']
        )
      ) {
        return this._resolveHtmlPageToStreamProbe(headResult.finalUrl, baseHeaders);
      }

      const acceptRanges = (headResult.headers['accept-ranges'] || '').toLowerCase();
      const contentLength = parseInt(headResult.headers['content-length'] || '', 10);
      const hasValidLength = Number.isFinite(contentLength) && contentLength > 0;
      const headFileName = extractFileName(headResult.finalUrl, headResult.headers);
      const headStreamType = detectStreamType({
        fileName: headFileName,
        url: headResult.finalUrl,
        contentType: headResult.headers['content-type'],
      });

      if (acceptRanges.includes('bytes') && hasValidLength && !headStreamType) {
        return {
          finalUrl: headResult.finalUrl,
          totalBytes: contentLength,
          supportsRange: true,
          fileName: headFileName,
          streamType: headStreamType,
        };
      }

      // Bazı sunucular HEAD'de Accept-Ranges göndermez ama Range GET destekler; doğrulayalım
      if (!headStreamType) {
        const rangeProbe = await this._sendProbeRequest(
          headResult.finalUrl,
          'GET',
          { ...baseHeaders, Range: 'bytes=0-0' },
          maxRedirects
        ).catch(() => null);

        if (rangeProbe) {
          if (
            shouldInterceptHtmlResponse(
              rangeProbe.finalUrl,
              rangeProbe.headers['content-type'],
              rangeProbe.headers['content-disposition']
            )
          ) {
            return this._resolveHtmlPageToStreamProbe(rangeProbe.finalUrl, baseHeaders);
          }
          const parsedRange = this._parseRangeProbe(rangeProbe);
          if (parsedRange) return parsedRange;
        }
      }

      return {
        finalUrl: headResult.finalUrl,
        totalBytes: hasValidLength ? contentLength : 0,
        supportsRange: false,
        fileName: headFileName,
        streamType: headStreamType,
        category: detectCategory(headFileName, headResult.finalUrl, headStreamType),
      };
    }

    // HEAD başarısız olduysa doğrudan GET Range: bytes=0-0 dene
    let rangeProbe;
    try {
      rangeProbe = await this._sendProbeRequest(
        rawUrl,
        'GET',
        { ...baseHeaders, Range: 'bytes=0-0' },
        maxRedirects
      );
    } catch (rangeErr) {
      if (
        this._shouldTryHiddenBrowserOnHttpFailure(
          { ...rangeErr, finalUrl: rangeErr?.finalUrl || rawUrl },
          baseHeaders
        )
      ) {
        try {
          return await this._resolveHtmlPageToStreamProbe(
            rangeErr?.finalUrl || rawUrl,
            baseHeaders
          );
        } catch (hiddenErr) {
          if (hiddenErr?.isHtmlPageNotMedia && String(rangeErr?.contentType || '').includes('html')) {
            throw hiddenErr;
          }
          throw rangeErr;
        }
      }
      throw rangeErr;
    }

    if (
      shouldInterceptHtmlResponse(
        rangeProbe.finalUrl,
        rangeProbe.headers['content-type'],
        rangeProbe.headers['content-disposition']
      )
    ) {
      return this._resolveHtmlPageToStreamProbe(rangeProbe.finalUrl, baseHeaders);
    }

    const parsedRange = this._parseRangeProbe(rangeProbe);
    if (parsedRange) return parsedRange;

    const fallbackLen = parseInt(rangeProbe.headers['content-length'] || '', 10);
    const fallbackName = extractFileName(rangeProbe.finalUrl, rangeProbe.headers);
    const fallbackStream = detectStreamType({
      fileName: fallbackName,
      url: rangeProbe.finalUrl,
      contentType: rangeProbe.headers['content-type'],
    });
    return {
      finalUrl: rangeProbe.finalUrl,
      totalBytes: Number.isFinite(fallbackLen) && fallbackLen > 0 ? fallbackLen : 0,
      supportsRange: false,
      fileName: fallbackName,
      streamType: fallbackStream,
      category: detectCategory(fallbackName, rangeProbe.finalUrl, fallbackStream),
    };
  }

  _parseRangeProbe(probe) {
    if (!probe) return null;
    if (
      shouldInterceptHtmlResponse(
        probe.finalUrl,
        probe.headers?.['content-type'],
        probe.headers?.['content-disposition']
      )
    ) {
      return null;
    }
    if (probe.statusCode === 206) {
      const contentRange = probe.headers['content-range'] || '';
      const match = contentRange.match(/bytes\s+\d+-\d+\/(\d+)/i);
      const total = match ? parseInt(match[1], 10) : NaN;
      if (Number.isFinite(total) && total > 0) {
        const fileName = extractFileName(probe.finalUrl, probe.headers);
        return {
          finalUrl: probe.finalUrl,
          totalBytes: total,
          supportsRange: true,
          fileName,
          category: detectCategory(fileName, probe.finalUrl, null),
        };
      }
    }
    return null;
  }

  _sendProbeRequest(targetUrl, method, extraHeaders = {}, redirectsLeft = 10) {
    return new Promise((resolve, reject) => {
      let parsedUrl;
      try {
        parsedUrl = new URL(targetUrl);
      } catch {
        return reject(new Error('Geçersiz URL formatı.'));
      }

      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return reject(new Error('Yalnızca HTTP ve HTTPS protokolleri desteklenir.'));
      }

      const client = parsedUrl.protocol === 'https:' ? https : http;
      const req = client.request(
        parsedUrl,
        {
          method,
          headers: {
            'User-Agent': USER_AGENT,
            Accept: '*/*',
            ...extraHeaders,
          },
          timeout: 15000,
        },
        (res) => {
          const status = res.statusCode || 0;
          if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
            res.resume();
            if (redirectsLeft <= 0) {
              return reject(new Error('Çok fazla yönlendirme (redirect).'));
            }
            const nextUrl = new URL(res.headers.location, parsedUrl).toString();
            return resolve(this._sendProbeRequest(nextUrl, method, extraHeaders, redirectsLeft - 1));
          }

          if (status >= 400) {
            res.resume();
            const httpErr = new Error(`Sunucu hatası: HTTP ${status}`);
            httpErr.statusCode = status;
            httpErr.headers = res.headers || {};
            httpErr.contentType = String(res.headers?.['content-type'] || '');
            httpErr.finalUrl = parsedUrl.toString();
            return reject(httpErr);
          }

          // Yalnızca başlıkları okumamız yeterli; gövdeyi hemen kapat
          res.destroy();
          resolve({
            statusCode: status,
            headers: res.headers,
            finalUrl: parsedUrl.toString(),
          });
        }
      );

      req.on('timeout', () => {
        req.destroy(new Error('Bağlantı zaman aşımına uğradı.'));
      });
      req.on('error', reject);
      req.end();
    });
  }

  /**
   * Aynı URL veya aynı hedef dosya adının listede tamamlanmış ya da hedef klasörde mevcut olup olmadığını kontrol eder.
   */
  checkDuplicateDownload({
    url,
    customFileName,
    fileName,
    saveDir,
    category,
    streamType,
    quality = 'best',
    directHttp = false,
  } = {}) {
    if (!url || typeof url !== 'string') {
      return { isDuplicate: false, existingPath: null, fileName: '', targetDir: '' };
    }

    let trimmedUrl = url.trim();
    try {
      const parsed = new URL(trimmedUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { isDuplicate: false, existingPath: null, fileName: '', targetDir: '' };
      }
      trimmedUrl = url.trim();
    } catch {
      return { isDuplicate: false, existingPath: null, fileName: '', targetDir: '' };
    }

    const rawProvisionalName = sanitizeFileName(customFileName || fileName || extractFileName(trimmedUrl));
    const detectedStream = detectStreamType({
      fileName: rawProvisionalName,
      url: trimmedUrl,
      streamType,
    });
    const isStreamDownload = Boolean(detectedStream) && !directHttp;
    const provisionalName = isStreamDownload
      ? normalizeStreamOutputName(rawProvisionalName, quality)
      : rawProvisionalName;

    const explicitCategory = category && VALID_CATEGORY_IDS.has(category) ? category : null;
    const resolvedCategory =
      explicitCategory ||
      detectCategory(provisionalName, trimmedUrl, detectedStream, isStreamDownload ? quality : null);

    const baseDir = this.getBaseDownloadDir();
    const categoryDir = this.resolveCategoryFolder(resolvedCategory);
    const trimmedSaveDir = typeof saveDir === 'string' ? saveDir.trim() : '';
    const hasCustomDir =
      Boolean(trimmedSaveDir) && path.resolve(trimmedSaveDir) !== path.resolve(baseDir);
    const targetDir = hasCustomDir ? trimmedSaveDir : categoryDir;
    const candidateSavePath = path.join(targetDir, provisionalName);
    const normCandidatePath = path.resolve(candidateSavePath).toLowerCase();

    let matchedItem = null;
    let matchedReason = null;

    for (const existing of this.items.values()) {
      if (existing.status !== 'completed') continue;
      const existingHasDiskFile = Boolean(existing.savePath && fs.existsSync(existing.savePath));

      if (existing.url === trimmedUrl || existing.finalUrl === trimmedUrl) {
        matchedItem = existing;
        matchedReason = 'same-url';
        break;
      }

      if (
        existing.savePath &&
        path.resolve(existing.savePath).toLowerCase() === normCandidatePath &&
        existingHasDiskFile
      ) {
        matchedItem = existing;
        matchedReason = 'same-file';
        break;
      }

      if (
        existing.fileName &&
        existing.fileName.toLowerCase() === provisionalName.toLowerCase() &&
        existingHasDiskFile
      ) {
        matchedItem = existing;
        matchedReason = 'same-file';
        break;
      }
    }

    const diskFileExists = fs.existsSync(candidateSavePath);
    if (!matchedItem && !diskFileExists) {
      return {
        isDuplicate: false,
        reason: null,
        fileName: provisionalName,
        targetDir,
        existingPath: null,
        existingItemId: null,
      };
    }

    const resolvedExistingPath = diskFileExists
      ? candidateSavePath
      : matchedItem?.savePath && fs.existsSync(matchedItem.savePath)
      ? matchedItem.savePath
      : candidateSavePath;

    return {
      isDuplicate: true,
      reason: matchedReason || 'disk-exists',
      fileName: provisionalName,
      targetDir,
      existingPath: resolvedExistingPath,
      existingItemId: matchedItem?.id || null,
    };
  }

  /**
   * Yeni bir indirme başlatır ve indirme kaydını döndürür.
   */
  async addDownload({
    url,
    playlistId = null,
    partsCount,
    connections,
    saveDir,
    rememberCategoryPath = false,
    customFileName,
    category,
    startLater = false,
    pageUrl,
    referrer,
    userAgent,
    cookies,
    headers,
    streamType,
    quality = 'best',
    directHttp = false,
    duplicatePolicy = 'rename',
  }) {
    if (!url || typeof url !== 'string') {
      throw new Error('Lütfen geçerli bir indirme URL adresi girin.');
    }

    const trimmedUrl = url.trim();
    // Önce URL doğrulaması yap
    const parsedCheck = new URL(trimmedUrl);
    if (parsedCheck.protocol !== 'http:' && parsedCheck.protocol !== 'https:') {
      throw new Error('Yalnızca HTTP ve HTTPS adresleri desteklenmektedir.');
    }

    const settings = this.getSettings();
    const requestedParts = Math.max(1, Math.min(32, Number(partsCount) || settings.defaultParts || 8));
    const streamConnections = clampStreamConnections(
      connections ?? partsCount ?? settings.defaultParts ?? 8
    );

    const id = crypto.randomUUID();
    const rawProvisionalName = sanitizeFileName(customFileName || extractFileName(trimmedUrl));
    const detectedStream = detectStreamType({
      fileName: rawProvisionalName,
      url: trimmedUrl,
      streamType,
    });
    const isStreamDownload = Boolean(detectedStream) && !directHttp;
    const provisionalName = isStreamDownload
      ? normalizeStreamOutputName(rawProvisionalName, quality)
      : rawProvisionalName;
    const requestHeaders = buildRequestHeaders({ referrer, userAgent, cookies, headers });
    const resolvedPageUrl =
      (typeof pageUrl === 'string' && /^https?:\/\//i.test(pageUrl.trim()) ? pageUrl.trim() : '') ||
      requestHeaders['X-TurboIDM-Page-Url'] ||
      requestHeaders['x-turboidm-page-url'] ||
      '';
    if (resolvedPageUrl && !requestHeaders['X-TurboIDM-Page-Url']) {
      requestHeaders['X-TurboIDM-Page-Url'] = resolvedPageUrl;
    }

    const maxConcurrent = clampMaxConcurrentDownloads(settings.maxConcurrentDownloads);
    const shouldQueue = Boolean(startLater) || this.runningSlotIds.size >= maxConcurrent;
    const explicitCategory = category && VALID_CATEGORY_IDS.has(category) ? category : null;
    const resolvedCategory =
      explicitCategory ||
      detectCategory(provisionalName, trimmedUrl, detectedStream, isStreamDownload ? quality : null);

    const baseDir = this.getBaseDownloadDir();
    const categoryDir = this.resolveCategoryFolder(resolvedCategory);
    const trimmedSaveDir = typeof saveDir === 'string' ? saveDir.trim() : '';
    const hasCustomDir =
      Boolean(trimmedSaveDir) && path.resolve(trimmedSaveDir) !== path.resolve(baseDir);

    const targetDir = hasCustomDir ? trimmedSaveDir : categoryDir;
    fs.mkdirSync(targetDir, { recursive: true });

    if (rememberCategoryPath && trimmedSaveDir) {
      this.updateCategoryPath(resolvedCategory, trimmedSaveDir);
    }

    const explicitSaveDir =
      Boolean(hasCustomDir) && path.resolve(targetDir) !== path.resolve(categoryDir);

    if (duplicatePolicy === 'prompt') {
      const dupCheck = this.checkDuplicateDownload({
        url: trimmedUrl,
        customFileName,
        saveDir: targetDir,
        category: resolvedCategory,
        streamType: detectedStream,
        quality,
        directHttp,
      });
      if (dupCheck.isDuplicate) {
        return { duplicate: true, ...dupCheck };
      }
    }

    const overwriteExisting = duplicatePolicy === 'overwrite';
    if (overwriteExisting) {
      const desiredTargetLower = path.resolve(path.join(targetDir, provisionalName)).toLowerCase();
      for (const existing of Array.from(this.items.values())) {
        if (
          existing.status === 'completed' &&
          ((existing.savePath && path.resolve(existing.savePath).toLowerCase() === desiredTargetLower) ||
            existing.url === trimmedUrl)
        ) {
          this.items.delete(existing.id);
          this.store.remove(existing.id);
          this.emit('removed', existing.id);
        }
      }
    }

    const cleanPlaylistId =
      typeof playlistId === 'string' && playlistId.trim() ? playlistId.trim() : null;

    const item = {
      id,
      url: trimmedUrl,
      finalUrl: trimmedUrl,
      playlistId: cleanPlaylistId,
      pageUrl: resolvedPageUrl || null,
      fileName: provisionalName,
      customFileName: customFileName || null,
      customCategory: explicitCategory,
      explicitSaveDir,
      overwriteExisting,
      targetDir,
      savePath: path.join(targetDir, provisionalName),
      category: resolvedCategory,
      streamType: detectedStream,
      isStreamDownload,
      directHttp: Boolean(directHttp),
      quality: isStreamDownload ? quality || 'best' : null,
      streamPercent: isStreamDownload ? 0 : null,
      fragIndex: null,
      fragCount: null,
      totalBytes: 0,
      downloadedBytes: 0,
      supportsRange: false,
      partsCount: isStreamDownload ? streamConnections : requestedParts,
      connections: isStreamDownload ? streamConnections : null,
      queueOrder: ++this._queueSeq,
      deferredByStartLater: Boolean(startLater),
      retryCount: 0,
      manualAbort: null,
      _prepared: false,
      status: shouldQueue ? 'queued' : 'probing',
      error: null,
      warning: null,
      requestHeaders,
      speedBps: 0,
      etaSeconds: null,
      elapsedMs: 0,
      durationMs: null,
      _activeStartedAtMs: null,
      createdAt: Date.now(),
      completedAt: null,
      chunks: [],
    };

    this.items.set(id, item);

    if (shouldQueue) {
      this.store.upsert(item, true);
      this._emitQueuePositions();
      return this.getDownload(id);
    }

    // Slotu senkron olarak kilitle ki aynı anda gelen addDownload çağrıları limiti aşmasın
    this.runningSlotIds.add(id);
    this.store.upsert(item, true);
    this._emitUpdate(item);

    this._executeSlotTask(item);
    return this.getDownload(id);
  }

  /**
   * Toplu İndirme (Batch Download) Kuyruğa Ekleme:
   * - startLater: false -> maxConcurrentDownloads sınırına kadar olanları hemen başlatır, kalanları sırayla kuyruğa alır.
   * - startLater: true  -> Tümünü 'queued' (deferredByStartLater) durumunda zamanlayıcıya / manuel başlatmaya bırakır.
   * - Her dosya uzantısına / akış türüne göre otomatik kategori alt klasörüne yönlendirilir.
   */
  async enqueueBatchDownloads(items = [], options = {}) {
    let rawList = Array.isArray(items) ? items : [];
    if (rawList.length === 0 && typeof options?.text === 'string') {
      rawList = extractBatchUrlsFromText(options.text);
    } else if (rawList.length === 0 && options?.wildcard && typeof options.wildcard === 'object') {
      rawList = expandWildcardUrlPattern(options.wildcard);
    }

    const startLater = Boolean(options?.startLater);
    const addedItems = [];
    const errors = [];

    for (const entry of rawList.slice(0, MAX_BATCH_URLS)) {
      const normalized =
        typeof entry === 'string'
          ? { url: entry }
          : entry && typeof entry === 'object'
            ? entry
            : null;
      if (!normalized || !normalized.url || typeof normalized.url !== 'string') continue;

      try {
        const created = await this.addDownload({
          url: normalized.url.trim(),
          customFileName: normalized.customFileName || normalized.fileName || '',
          category: normalized.category || null,
          saveDir: normalized.saveDir || options?.saveDir || '',
          quality: normalized.quality || options?.quality || 'best',
          streamType: normalized.streamType || null,
          referrer: normalized.referrer || options?.referrer || '',
          userAgent: normalized.userAgent || options?.userAgent || '',
          cookies: normalized.cookies || options?.cookies || '',
          headers: normalized.headers || options?.headers || {},
          partsCount: normalized.partsCount || options?.partsCount,
          connections: normalized.connections || options?.connections,
          startLater,
        });
        addedItems.push(created);
      } catch (err) {
        errors.push({
          url: normalized.url,
          error: err?.message || String(err),
        });
      }
    }

    return {
      addedCount: addedItems.length,
      startLater,
      items: addedItems,
      errors,
    };
  }

  /**
   * YouTube Oynatma Listesi (Playlist) Seçili Videoları Kuyruğa Ekleme:
   * - Kalite "audio" (MP3) ise Müzik-TIDM\<Temizlenmiş Liste Adı>\, aksi halde Videolar-TIDM\<Temizlenmiş Liste Adı>\ klasörüne yönlendirir.
   * - addIndexPrefix aktifse toplam video sayısına göre 2 veya 3 haneli sıfır dolgulu sıra numarası ekler (01 - Video Adı.mp4).
   */
  async enqueuePlaylistDownloads({
    playlistTitle = '',
    playlistId = '',
    playlistUrl = '',
    entries = [],
    quality = 'best',
    addIndexPrefix = true,
    totalPlaylistCount = null,
    startLater = false,
    connections = null,
    referrer = '',
    userAgent = '',
    cookies = '',
    headers = {},
  } = {}) {
    const validEntries = (Array.isArray(entries) ? entries : []).filter(
      (e) => e && typeof e.url === 'string' && e.url.trim()
    );

    const effectivePlaylistId =
      (typeof playlistId === 'string' && playlistId.trim() ? playlistId.trim() : '') ||
      extractYoutubePlaylistId(playlistUrl) ||
      null;

    const isAudio = quality === 'audio';
    const category = isAudio ? 'music' : 'video';
    const baseCategoryFolder = this.resolveCategoryFolder(category);
    const folderName = sanitizePlaylistFolderName(playlistTitle || 'Oynatma Listesi');
    const targetDir = path.join(baseCategoryFolder, folderName);
    fs.mkdirSync(targetDir, { recursive: true });

    const maxEntryIndex = validEntries.reduce(
      (acc, e, i) => Math.max(acc, Math.floor(Number(e.index) || i + 1)),
      0
    );
    const effectiveTotalCount = Math.max(
      Number(totalPlaylistCount) || 0,
      validEntries.length,
      maxEntryIndex,
      1
    );
    const padDigits = computePlaylistPadDigits(effectiveTotalCount);

    const addedItems = [];
    const errors = [];

    for (let i = 0; i < validEntries.length; i += 1) {
      const entry = validEntries[i];
      const seqNum = Math.max(1, Math.floor(Number(entry.index) || i + 1));
      const customFileName = formatPlaylistEntryFileName({
        index: seqNum,
        title: entry.title || `Video ${seqNum}`,
        totalCount: effectiveTotalCount,
        addIndexPrefix: Boolean(addIndexPrefix),
        quality,
      });

      const entryPlaylistId =
        (typeof entry.playlistId === 'string' && entry.playlistId.trim()) ||
        effectivePlaylistId ||
        extractYoutubePlaylistId(entry.url) ||
        null;

      try {
        const created = await this.addDownload({
          url: entry.url.trim(),
          playlistId: entryPlaylistId,
          customFileName,
          category,
          saveDir: targetDir,
          quality,
          streamType: identifyStreamKind(entry.url) || 'YOUTUBE',
          connections: connections || undefined,
          referrer,
          userAgent,
          cookies,
          headers,
          startLater: Boolean(startLater),
        });
        addedItems.push(created);
      } catch (err) {
        errors.push({
          url: entry.url,
          title: entry.title || '',
          error: err?.message || String(err),
        });
      }
    }

    return {
      addedCount: addedItems.length,
      playlistId: effectivePlaylistId,
      category,
      folderName,
      targetDir,
      padDigits,
      startLater: Boolean(startLater),
      items: addedItems,
      errors,
    };
  }

  _applyResolvedStreamProbeToItem(item, resolvedProbe) {
    const origPageUrl = item.pageUrl || resolvedProbe?.pageUrl || item.url;
    const nextStreamUrl = resolvedProbe?.resolvedUrl || resolvedProbe?.finalUrl || item.url;
    const nextQuality = item.quality || 'best';
    const nextCategory = item.customCategory || resolveStreamCategory(nextQuality);

    item.pageUrl = origPageUrl;
    item.url = nextStreamUrl;
    item.finalUrl = nextStreamUrl;
    item.isStreamDownload = true;
    item.streamType = resolvedProbe?.streamType || identifyStreamKind(nextStreamUrl) || 'HLS';
    item.quality = nextQuality;
    item.streamPercent = 0;
    item.supportsRange = false;
    item.chunks = [];
    item._prepared = false;

    item.requestHeaders = {
      ...(resolvedProbe?.headers && typeof resolvedProbe.headers === 'object'
        ? resolvedProbe.headers
        : {}),
      ...(item.requestHeaders || {}),
    };
    if (resolvedProbe?.referer) {
      item.requestHeaders.Referer = resolvedProbe.referer;
    }
    if (
      resolvedProbe?.userAgent &&
      (resolvedProbe?.preserveUserAgent || !item.requestHeaders['User-Agent'])
    ) {
      item.requestHeaders['User-Agent'] = resolvedProbe.userAgent;
    }
    if (resolvedProbe?.preserveUserAgent) {
      item.requestHeaders['X-TurboIDM-Preserve-UA'] = '1';
    }
    if (resolvedProbe?.frameUrl) {
      item.requestHeaders['X-TurboIDM-Frame-Url'] = resolvedProbe.frameUrl;
    }
    if (origPageUrl) {
      item.requestHeaders['X-TurboIDM-Page-Url'] = origPageUrl;
    }
    const cleanEpisodeTitle = resolvedProbe?.title
      ? sanitizeResolvedEpisodeTitle(resolvedProbe.title, origPageUrl)
      : '';
    if (cleanEpisodeTitle && !isCloudflareOrBotBlockTitle(cleanEpisodeTitle)) {
      if (!item.requestHeaders['X-TurboIDM-Page-Title']) {
        item.requestHeaders['X-TurboIDM-Page-Title'] = cleanEpisodeTitle;
      }
      if (!item.customFileName) {
        item.fileName = normalizeStreamOutputName(cleanEpisodeTitle, nextQuality);
      }
    }

    item.category = nextCategory;
    if (!item.explicitSaveDir) {
      item.targetDir = this.resolveCategoryFolder(nextCategory);
      fs.mkdirSync(item.targetDir, { recursive: true });
    }
  }

  _waitRetryDelay(id, delayMs) {
    if (delayMs <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this._retryWaitAbortMap.delete(id);
        resolve();
      }, delayMs);
      this._retryWaitAbortMap.set(id, () => {
        clearTimeout(timer);
        this._retryWaitAbortMap.delete(id);
        resolve();
      });
    });
  }

  async _executeSlotTask(item) {
    this.runningSlotIds.add(item.id);
    item.manualAbort = null;

    try {
      for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
        if (item.manualAbort === 'pause' || item.status === 'paused') {
          this._flushActiveTimer(item, true);
          item.status = 'paused';
          item.speedBps = 0;
          item.etaSeconds = null;
          this.store.upsert(item, true);
          this._emitUpdate(item);
          break;
        }
        if (item.manualAbort === 'cancel' || item.status === 'cancelled') {
          this._resetActiveTimer(item);
          this._cleanupTempFiles(item.id);
          item.status = 'cancelled';
          item.downloadedBytes = 0;
          item.speedBps = 0;
          item.etaSeconds = null;
          this.store.upsert(item, true);
          this._emitUpdate(item);
          break;
        }

        this._startActiveTimer(item);

        try {
          if (item.isStreamDownload) {
            if (!item._prepared && (!item.chunks || item.chunks.length === 0)) {
              await this._prepareStreamItem(
                item,
                item.targetDir || path.dirname(item.savePath),
                item.customFileName
              );
            }
            if (item.manualAbort || item.status === 'paused' || item.status === 'cancelled') {
              continue;
            }
            await this._runStreamDownload(item);
          } else {
            if (!item.chunks || item.chunks.length === 0) {
              await this._prepareHttpItem(
                item,
                item.targetDir || path.dirname(item.savePath),
                item.customFileName,
                item.partsCount
              );
            } else if (!item.supportsRange && attempt > 0) {
              this._cleanupTempFiles(item.id);
              this._resetActiveTimer(item);
              this._startActiveTimer(item);
              item.downloadedBytes = 0;
              item.chunks.forEach((c) => {
                c.downloaded = 0;
                c.completed = false;
              });
            }
            if (item.manualAbort || item.status === 'paused' || item.status === 'cancelled') {
              continue;
            }
            if (item.isStreamDownload) {
              if (!item._prepared && (!item.chunks || item.chunks.length === 0)) {
                await this._prepareStreamItem(
                  item,
                  item.targetDir || path.dirname(item.savePath),
                  item.customFileName
                );
              }
              if (item.manualAbort || item.status === 'paused' || item.status === 'cancelled') {
                continue;
              }
              await this._runStreamDownload(item);
            } else {
              await this._runDownload(item);
            }
          }

          if (item.status === 'completed') {
            this._completedInCurrentBatch = true;
          }
          break;
        } catch (err) {
          if (item.manualAbort === 'pause' || item.status === 'paused') {
            this._flushActiveTimer(item, true);
            item.status = 'paused';
            item.speedBps = 0;
            item.etaSeconds = null;
            this.store.upsert(item, true);
            this._emitUpdate(item);
            break;
          }
          if (item.manualAbort === 'cancel' || item.status === 'cancelled') {
            this._resetActiveTimer(item);
            this._cleanupTempFiles(item.id);
            item.status = 'cancelled';
            item.downloadedBytes = 0;
            item.speedBps = 0;
            item.etaSeconds = null;
            this.store.upsert(item, true);
            this._emitUpdate(item);
            break;
          }

          // GET sırasında beklenmedik Content-Type: text/html veya HTTP 403/503 koruma duvarı yakalandıysa Sayfa/Gizli Tarayıcı Akış Çözücüye devret
          if (
            (err?.isUnexpectedHtmlResponse || err?.isHttpBlockChallenge) &&
            !item._htmlFallbackAttempted
          ) {
            item._htmlFallbackAttempted = true;
            this._cleanupTempFiles(item.id);
            item.downloadedBytes = 0;
            try {
              const resolved = await this._resolveHtmlPageToStreamProbe(
                err.htmlPageUrl || item.finalUrl || item.url,
                item.requestHeaders || {}
              );
              this._applyResolvedStreamProbeToItem(item, resolved);
              await this._prepareStreamItem(
                item,
                item.targetDir || path.dirname(item.savePath),
                item.customFileName
              );
              attempt -= 1;
              continue;
            } catch (htmlErr) {
              this._flushActiveTimer(item, true);
              this._cleanupTempFiles(item.id);
              const finalHtmlErr = err?.isHttpBlockChallenge
                ? err
                : htmlErr?.isHtmlPageNotMedia
                  ? htmlErr
                  : createHtmlNotMediaError();
              item.status = 'error';
              item.error = finalHtmlErr.message;
              item.speedBps = 0;
              item.etaSeconds = null;
              this.store.upsert(item, true);
              this._emitUpdate(item);
              break;
            }
          }

          const canRetry = attempt < this.maxRetries && isTransientNetworkError(err);
          if (canRetry) {
            this._flushActiveTimer(item, true);
            item.retryCount = attempt + 1;
            item.speedBps = 0;
            item.etaSeconds = null;
            this.store.upsert(item, false);
            this._emitUpdate(item);
            await this._waitRetryDelay(item.id, this.retryDelayMs);
            continue;
          }

          this._flushActiveTimer(item, true);
          const isAuthBlocked = Boolean(
            err?.requiresBrowserAuth || err?.isAuthOrPrivateVideo || isAuthOrPrivateVideoError(err)
          );
          if (this.pendingRefreshTaskId === item.id) {
            this.cancelRefreshAddress();
          }
          item.refreshWaiting = false;
          item.requiresBrowserOpen = isAuthBlocked;
          item.status = 'error';
          item.error = err.message || 'İndirme sırasında hata oluştu.';
          item.speedBps = 0;
          item.etaSeconds = null;
          this.store.upsert(item, true);
          this._emitUpdate(item);
          break;
        }
      }
    } finally {
      this._flushActiveTimer(item, true);
      this.runningSlotIds.delete(item.id);
      this._retryWaitAbortMap.delete(item.id);
      if (!this._isShuttingDown) {
        this._processQueue();
        this._checkQueueFinishedShutdown();
      }
    }
  }

  _emitQueuePositions() {
    const queued = this._getOrderedQueuedItems();
    queued.forEach((it, idx) => {
      this.emit('updated', this._clonePublicItem(it, idx + 1));
    });
  }

  _processQueue() {
    if (this._isShuttingDown) return;
    const maxConcurrent = clampMaxConcurrentDownloads(this.getSettings().maxConcurrentDownloads);
    let startedAny = false;

    while (this.runningSlotIds.size < maxConcurrent) {
      const queued = this._getOrderedQueuedItems();
      const nextItem = queued.find(
        (it) => !this.runningSlotIds.has(it.id) && !it.deferredByStartLater
      );
      if (!nextItem) break;

      this.runningSlotIds.add(nextItem.id);
      nextItem.manualAbort = null;
      nextItem.error = null;
      nextItem.status = nextItem.chunks && nextItem.chunks.length > 0 ? 'downloading' : 'probing';
      this.store.upsert(nextItem, true);
      this._emitUpdate(nextItem);
      this._executeSlotTask(nextItem);
      startedAny = true;
    }

    if (startedAny) {
      this._emitQueuePositions();
    }
  }

  _checkQueueFinishedShutdown() {
    if (this._isShuttingDown) return;
    if (this.runningSlotIds.size > 0) return;
    if (this._getOrderedQueuedItems().length > 0) return;

    const settings = this.getSettings();
    const sched = this.getSchedulerSettings();
    const shouldShutdownFromScheduler = Boolean(
      sched.enabled && sched.shutdownAfterStop && this._schedulerSessionActive
    );

    if ((settings.shutdownOnComplete || shouldShutdownFromScheduler) && this._completedInCurrentBatch) {
      this._completedInCurrentBatch = false;
      this._schedulerSessionActive = false;
      if (settings.shutdownOnComplete) {
        this.updateSettings({ shutdownOnComplete: false });
      }
      if (shouldShutdownFromScheduler) {
        this.updateSchedulerSettings({ shutdownAfterStop: false });
      }
      this.emit('queue-shutdown-triggered');
    } else if (this.runningSlotIds.size === 0) {
      this._completedInCurrentBatch = false;
    }
  }

  /**
   * Kuyruktaki bir görevin sırasını yukarı ('up') veya aşağı ('down') kaydırır.
   */
  moveQueueItem(id, direction = 'up') {
    const queued = this._getOrderedQueuedItems();
    const idx = queued.findIndex((it) => it.id === id);
    if (idx < 0) return this.getDownloads();

    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= queued.length) {
      return this.getDownloads();
    }

    const currentItem = queued[idx];
    const neighborItem = queued[swapIdx];
    const tempOrder = currentItem.queueOrder;
    currentItem.queueOrder = neighborItem.queueOrder;
    neighborItem.queueOrder = tempOrder;

    // Eşit sıra numarası ihtimaline karşı kesin ayrım sağla
    if (currentItem.queueOrder === neighborItem.queueOrder) {
      if (direction === 'up') {
        currentItem.queueOrder -= 1;
      } else {
        currentItem.queueOrder += 1;
      }
    }

    this.store.upsert(currentItem, false);
    this.store.upsert(neighborItem, true);
    this._emitQueuePositions();
    return this.getDownloads();
  }

  /**
   * Kuyruktaki veya duraklatılmış bir görevi eşzamanlı görev sınırını beklemeden hemen başlatır.
   */
  async startNowDownload(id) {
    const item = this.items.get(id);
    if (!item) throw new Error('İndirme bulunamadı.');
    if (this.runningSlotIds.has(id) || item.status === 'completed') {
      return this.getDownload(id);
    }

    if (!item.isStreamDownload && item.chunks && item.chunks.length > 0 && !item.supportsRange) {
      this._cleanupTempFiles(item.id);
      item.downloadedBytes = 0;
      item.chunks.forEach((c) => {
        c.downloaded = 0;
        c.completed = false;
      });
    }

    this.runningSlotIds.add(item.id);
    item.deferredByStartLater = false;
    item.manualAbort = null;
    item.error = null;
    item.retryCount = 0;
    item.status = item.chunks && item.chunks.length > 0 ? 'downloading' : 'probing';
    this.store.upsert(item, true);
    this._emitUpdate(item);
    this._emitQueuePositions();

    this._executeSlotTask(item);
    return this.getDownload(id);
  }

  async _prepareStreamItem(item, targetDir, customFileName) {
    const headerPageTitle =
      item.requestHeaders?.['X-TurboIDM-Page-Title'] ||
      item.requestHeaders?.['x-turboidm-page-title'] ||
      '';

    let resolvedTitleName = null;
    if (customFileName && !isGenericManifestBaseName(customFileName)) {
      resolvedTitleName = normalizeStreamOutputName(customFileName, item.quality);
    } else if (headerPageTitle) {
      resolvedTitleName = normalizeStreamOutputName(headerPageTitle, item.quality);
    }

    if (!resolvedTitleName) {
      const probe = await this.streamEngine
        .probeStream(item.url, item.requestHeaders || {}, { streamType: item.streamType || '' })
        .catch(() => null);
      if (item.status === 'paused' || item.status === 'cancelled') return;

      if (probe) {
        const probeCandidate = probe.title || probe.fileName;
        if (probeCandidate && !isGenericManifestBaseName(probeCandidate)) {
          resolvedTitleName = normalizeStreamOutputName(probeCandidate, item.quality);
        } else if (customFileName) {
          resolvedTitleName = normalizeStreamOutputName(customFileName, item.quality);
        }
        if (probe.qualities) {
          const selectedPresetInfo = probe.qualities.find((q) => q.id === item.quality);
          if (selectedPresetInfo?.estimatedBytes) {
            item.totalBytes = selectedPresetInfo.estimatedBytes;
          } else if (probe.totalBytes > 0) {
            item.totalBytes = probe.totalBytes;
          }
        }
      } else if (customFileName) {
        resolvedTitleName = normalizeStreamOutputName(customFileName, item.quality);
      }
    }

    if (item.status === 'paused' || item.status === 'cancelled') return;

    const finalDesiredName = resolvedTitleName || normalizeStreamOutputName(item.fileName, item.quality);
    const resolvedStreamCategory =
      item.customCategory || resolveStreamCategory(item.quality);
    const effectiveStreamDir = item.explicitSaveDir
      ? targetDir
      : this.resolveCategoryFolder(resolvedStreamCategory);
    fs.mkdirSync(effectiveStreamDir, { recursive: true });

    const uniqueSavePath = item.overwriteExisting
      ? path.join(effectiveStreamDir, finalDesiredName)
      : resolveUniqueFilePath(effectiveStreamDir, finalDesiredName);
    item.targetDir = effectiveStreamDir;
    item.fileName = path.basename(uniqueSavePath);
    item.savePath = uniqueSavePath;
    item.category = resolvedStreamCategory;
    const channelCount = clampStreamConnections(item.connections || item.partsCount || 8);
    item.partsCount = channelCount;
    item.connections = channelCount;
    item.chunks = this._createStreamChunks(channelCount, 0);

    item._prepared = true;
    this.store.upsert(item, true);
    this._emitUpdate(item);
  }

  _createStreamChunks(channelCount, initialPct = 0, completed = false) {
    const count = clampStreamConnections(channelCount);
    const rounded = completed ? 100 : Math.min(100, Math.max(0, Math.round(initialPct || 0)));
    return Array.from({ length: count }, (_, idx) => ({
      index: idx,
      start: 0,
      end: 100,
      downloaded: rounded,
      completed,
    }));
  }

  _updateStreamChannelChunks(item, percent, fragIndex, fragCount) {
    const channelCount = clampStreamConnections(item.connections || item.partsCount || 8);
    if (!Array.isArray(item.chunks) || item.chunks.length !== channelCount) {
      item.chunks = this._createStreamChunks(channelCount, percent || 0, false);
    }

    const basePct =
      typeof percent === 'number' && Number.isFinite(percent)
        ? Math.min(100, Math.max(0, percent))
        : Number.isFinite(fragIndex) && Number.isFinite(fragCount) && fragCount > 0
        ? Math.min(100, Math.max(0, (fragIndex / fragCount) * 100))
        : item.streamPercent || 0;

    for (let i = 0; i < channelCount; i += 1) {
      let chPct = basePct;
      if (Number.isFinite(fragIndex) && Number.isFinite(fragCount) && fragCount >= channelCount) {
        // N eşzamanlı kanalın toplam segment havuzundan aldığı payı gerçek zamanlı yansıt
        const laneTotal = Math.max(1, Math.ceil((fragCount - i) / channelCount));
        const laneDone = Math.max(0, Math.min(laneTotal, Math.floor((fragIndex + (channelCount - 1 - i)) / channelCount)));
        const fragLanePct = (laneDone / laneTotal) * 100;
        chPct = Math.round((fragLanePct * 0.65 + basePct * 0.35));
      } else {
        chPct = Math.round(basePct);
      }
      const clamped = Math.min(100, Math.max(0, chPct));
      item.chunks[i].downloaded = clamped;
      item.chunks[i].completed = clamped >= 100;
    }
  }

  async _runStreamDownload(item) {
    if (this.activeTasks.has(item.id)) return;

    const itemTempDir = this._getItemTempDir(item.id);
    fs.mkdirSync(itemTempDir, { recursive: true });

    const channelCount = clampStreamConnections(item.connections || item.partsCount || 8);
    item.partsCount = channelCount;
    item.connections = channelCount;
    item.status = 'downloading';
    item.error = null;
    item.requiresBrowserOpen = false;
    item.speedBps = 0;
    item.etaSeconds = null;
    this._startActiveTimer(item);
    if (!item.chunks || item.chunks.length !== channelCount) {
      item.chunks = this._createStreamChunks(channelCount, item.streamPercent || 0, false);
    }
    this.store.upsert(item, true);
    this._emitUpdate(item);

    let lastEmitTime = 0;
    const streamSpeedHistory = Array.isArray(item.speedHistory) ? [...item.speedHistory] : [];
    let lastStreamSpeedSec = 0;

    const streamHandle = this.streamEngine.startStreamDownload({
      url: item.url,
      streamType: item.streamType || '',
      useBrowserCookies: this.getSettings().useBrowserCookies !== false,
      workDir: itemTempDir,
      baseFileName: item.fileName,
      quality: item.quality || 'best',
      connections: channelCount,
      getRateLimitBps: () => this._getPerTaskStreamRateLimitBps(),
      requestHeaders: item.requestHeaders || {},
      onProgress: (prog) => {
        if (typeof prog.connectionsFallback === 'number' && prog.connectionsFallback > 0) {
          const fallbackConn = clampStreamConnections(prog.connectionsFallback);
          item.connections = fallbackConn;
          item.partsCount = fallbackConn;
          item.chunks = this._createStreamChunks(fallbackConn, item.streamPercent || 0, false);
          this.store.upsert(item, false);
          this._emitUpdate(item);
          return;
        }

        if (prog.merging) {
          item.status = 'merging';
          item.speedBps = 0;
          item.etaSeconds = 0;
          this._updateStreamChannelChunks(item, 100, item.fragCount, item.fragCount);
          this.store.upsert(item, false);
          this._emitUpdate(item);
          return;
        }

        if (typeof prog.fragIndex === 'number' && prog.fragIndex >= 0) {
          item.fragIndex = prog.fragIndex;
        }
        if (typeof prog.fragCount === 'number' && prog.fragCount > 0) {
          item.fragCount = prog.fragCount;
        }

        if (typeof prog.percent === 'number') {
          item.streamPercent = prog.percent;
        }
        this._updateStreamChannelChunks(item, item.streamPercent, item.fragIndex, item.fragCount);
        if (typeof prog.totalBytes === 'number' && prog.totalBytes > 0) {
          item.totalBytes = prog.totalBytes;
        }
        if (typeof prog.downloadedBytes === 'number' && prog.downloadedBytes >= 0) {
          item.downloadedBytes = prog.downloadedBytes;
        } else if (item.totalBytes > 0 && typeof item.streamPercent === 'number') {
          item.downloadedBytes = Math.round((item.totalBytes * item.streamPercent) / 100);
        }
        if (typeof prog.speedBps === 'number') {
          item.speedBps = prog.speedBps;
        }
        if (prog.etaSeconds !== undefined) {
          item.etaSeconds = prog.etaSeconds;
        }

        const now = Date.now();
        this._flushActiveTimer(item, false);
        const nowSec = Math.floor(now / 1000);
        if (nowSec !== lastStreamSpeedSec) {
          lastStreamSpeedSec = nowSec;
          streamSpeedHistory.push(item.speedBps || 0);
          if (streamSpeedHistory.length > 60) {
            streamSpeedHistory.shift();
          }
          item.speedHistory = [...streamSpeedHistory];
        }

        if (now - lastEmitTime >= 150) {
          lastEmitTime = now;
          this.store.upsert(item, false);
          this._emitUpdate(item);
        }
      },
    });

    const taskCtx = {
      abortedBy: null,
      requests: new Set(),
      streams: new Set(),
      streamHandle,
      progressTimer: null,
    };
    this.activeTasks.set(item.id, taskCtx);

    try {
      const result = await streamHandle.promise;

      if (taskCtx.abortedBy === 'pause' || result.status === 'pause') {
        this._flushActiveTimer(item, true);
        item.status = 'paused';
        item.speedBps = 0;
        item.etaSeconds = null;
        this.store.upsert(item, true);
        this._emitUpdate(item);
        return;
      }

      if (taskCtx.abortedBy === 'cancel' || result.status === 'cancel') {
        this._resetActiveTimer(item);
        this._cleanupTempFiles(item.id);
        item.status = 'cancelled';
        item.downloadedBytes = 0;
        item.streamPercent = 0;
        item.fragIndex = null;
        item.fragCount = null;
        item.speedBps = 0;
        item.etaSeconds = null;
        if (Array.isArray(item.chunks)) {
          for (const ch of item.chunks) {
            ch.downloaded = 0;
            ch.completed = false;
          }
        }
        this.store.upsert(item, true);
        this._emitUpdate(item);
        return;
      }

      // Birleştirilmiş çıktıyı hedef klasöre taşı
      const targetDir = path.dirname(item.savePath);
      fs.mkdirSync(targetDir, { recursive: true });
      const desiredFileName = path.basename(result.outputFilePath);
      const exactDest = path.join(targetDir, desiredFileName);
      let finalDest;
      if (item.overwriteExisting) {
        finalDest = exactDest;
        if (fs.existsSync(finalDest)) {
          try {
            fs.unlinkSync(finalDest);
          } catch {
            // ignore
          }
        }
      } else {
        finalDest = fs.existsSync(item.savePath)
          ? resolveUniqueFilePath(targetDir, desiredFileName)
          : exactDest;
      }

      try {
        fs.renameSync(result.outputFilePath, finalDest);
      } catch {
        fs.copyFileSync(result.outputFilePath, finalDest);
        fs.unlinkSync(result.outputFilePath);
      }

      this._cleanupTempFiles(item.id);

      // Son katman sahte tamamlanma engeli: 50 KB altı veya .unknown_video / metin yanıtlarını sil ve hata ver
      const outputCheck = validateStreamOutputFile(finalDest);
      if (!outputCheck.valid) {
        throw outputCheck.error;
      }

      const stat = fs.statSync(finalDest);

      this._flushActiveTimer(item, true);
      const finalDurationMs = Math.max(
        1,
        Math.round(item.elapsedMs || result?.sessionElapsedMs || 1)
      );
      item.elapsedMs = finalDurationMs;
      item.durationMs = finalDurationMs;

      item.savePath = finalDest;
      item.fileName = path.basename(finalDest);
      item.totalBytes = stat.size;
      item.downloadedBytes = stat.size;
      item.streamPercent = 100;
      item.speedBps = 0;
      item.etaSeconds = 0;
      item.warning = result.warning || null;
      item.hasAudio = typeof result.hasAudio === 'boolean' ? result.hasAudio : null;
      item.status = 'completed';
      item.completedAt = Date.now();
      if (item.fragCount) {
        item.fragIndex = item.fragCount;
      }
      if (Array.isArray(item.chunks)) {
        for (const ch of item.chunks) {
          ch.downloaded = 100;
          ch.completed = true;
        }
      }

      this.runningSlotIds.delete(item.id);
      this.store.upsert(item, true);
      this._emitUpdate(item);
      this.emit('completed', this._clonePublicItem(item));
    } catch (err) {
      if (taskCtx.abortedBy === 'pause' || item.manualAbort === 'pause') {
        this._flushActiveTimer(item, true);
        item.status = 'paused';
        item.speedBps = 0;
        item.etaSeconds = null;
        this.store.upsert(item, true);
        this._emitUpdate(item);
        return;
      }
      if (taskCtx.abortedBy === 'cancel' || item.manualAbort === 'cancel') {
        this._resetActiveTimer(item);
        this._cleanupTempFiles(item.id);
        item.status = 'cancelled';
        item.downloadedBytes = 0;
        item.streamPercent = 0;
        item.speedBps = 0;
        item.etaSeconds = null;
        this.store.upsert(item, true);
        this._emitUpdate(item);
        return;
      }

      throw err;
    } finally {
      this.activeTasks.delete(item.id);
    }
  }

  async _prepareHttpItem(item, targetDir, customFileName, requestedParts) {
    const probe = await this.probeUrl(item.url, item.requestHeaders || {});

    // Probing sırasında duraklatıldıysa veya iptal edildiyse çık
    if (item.manualAbort || item.status === 'paused' || item.status === 'cancelled') {
      return;
    }

    // HTML sayfasından Sayfa/Iframe Akış Çözücü ile video akışı tespit edildiyse doğrudan StreamEngine'e devret
    if (!item.directHttp && probe?.isStream) {
      this._applyResolvedStreamProbeToItem(item, probe);
      await this._prepareStreamItem(item, item.targetDir || targetDir, customFileName);
      return;
    }

    const resolvedName = sanitizeFileName(customFileName || probe.fileName || item.fileName);
    const nextStreamType =
      detectStreamType({
        fileName: resolvedName,
        url: probe.finalUrl,
        streamType: item.streamType || probe.streamType,
      }) || null;
    const nextCategory =
      item.customCategory || detectCategory(resolvedName, probe.finalUrl, nextStreamType);
    const effectiveHttpDir = item.explicitSaveDir
      ? targetDir
      : this.resolveCategoryFolder(nextCategory);
    fs.mkdirSync(effectiveHttpDir, { recursive: true });

    const uniqueSavePath = item.overwriteExisting
      ? path.join(effectiveHttpDir, resolvedName)
      : resolveUniqueFilePath(effectiveHttpDir, resolvedName);
    const finalFileName = path.basename(uniqueSavePath);

    item.targetDir = effectiveHttpDir;
    item.finalUrl = probe.finalUrl;
    item.fileName = finalFileName;
    item.savePath = uniqueSavePath;
    item.streamType = nextStreamType;
    item.category = nextCategory;
    item.totalBytes = probe.totalBytes;
    item.supportsRange = Boolean(!item.streamType && probe.supportsRange && probe.totalBytes > 0);

    // Çok küçük dosyalarda (< 64 KB) gereksiz 8 parça açma
    const MIN_CHUNK_SIZE = 8 * 1024; // 8 KB alt sınır (test edilebilirlik için makul)
    let actualParts = item.supportsRange ? requestedParts : 1;
    if (item.supportsRange && item.totalBytes > 0) {
      const maxUsefulParts = Math.max(1, Math.floor(item.totalBytes / MIN_CHUNK_SIZE));
      actualParts = Math.min(actualParts, maxUsefulParts);
    }

    item.partsCount = actualParts;
    item.chunks = this._createChunks(item.totalBytes, actualParts, item.supportsRange);
    item._prepared = true;

    const itemTempDir = this._getItemTempDir(item.id);
    fs.mkdirSync(itemTempDir, { recursive: true });

    this.store.upsert(item, true);
    this._emitUpdate(item);
  }

  _createChunks(totalBytes, partsCount, supportsRange) {
    if (!supportsRange || partsCount <= 1 || totalBytes <= 0) {
      return [
        {
          index: 0,
          start: 0,
          end: totalBytes > 0 ? totalBytes - 1 : null,
          downloaded: 0,
          completed: false,
        },
      ];
    }

    const chunks = [];
    const baseSize = Math.floor(totalBytes / partsCount);
    for (let i = 0; i < partsCount; i += 1) {
      const start = i * baseSize;
      const end = i === partsCount - 1 ? totalBytes - 1 : (i + 1) * baseSize - 1;
      chunks.push({
        index: i,
        start,
        end,
        downloaded: 0,
        completed: false,
      });
    }
    return chunks;
  }

  _getItemTempDir(id) {
    return path.join(this.tempRootDir, id);
  }

  _getChunkFilePath(id, chunkIndex) {
    return path.join(this._getItemTempDir(id), `part-${chunkIndex}.tmp`);
  }

  /**
   * Parçaları paralel olarak indirir ve hepsi tamamlandığında tek dosyada birleştirir.
   */
  async _runDownload(item) {
    if (this.activeTasks.has(item.id)) return;

    const itemTempDir = this._getItemTempDir(item.id);
    fs.mkdirSync(itemTempDir, { recursive: true });

    // Diskteki mevcut parça boyutlarıyla bayt aralıklarını senkronize et
    this._syncChunksWithDisk(item);

    item.status = 'downloading';
    item.error = null;
    item.speedBps = 0;
    item.etaSeconds = null;
    this._startActiveTimer(item);
    this.store.upsert(item, true);
    this._emitUpdate(item);

    const taskCtx = {
      abortedBy: null, // 'pause' | 'cancel' | null
      requests: new Set(),
      streams: new Set(),
      speedSamples: [{ time: Date.now(), bytes: item.downloadedBytes }],
      progressTimer: null,
      speedHistory: [], // last 60 one-second speed samples (Bps)
      _lastSpeedHistorySecond: 0,
    };
    this.activeTasks.set(item.id, taskCtx);

    // Anlık hız (MB/s), ETA ve ilerleme yayını (200ms aralıklarla)
    taskCtx.progressTimer = setInterval(() => {
      this._updateSpeedAndEta(item, taskCtx);
      this.store.scheduleSave();
      this.store.upsert(item, false);
      this._emitUpdate(item);
    }, 200);

    try {
      const pendingChunks = item.chunks.filter((c) => !c.completed);
      await Promise.all(pendingChunks.map((chunk) => this._downloadChunk(item, chunk, taskCtx)));

      clearInterval(taskCtx.progressTimer);
      taskCtx.progressTimer = null;

      if (taskCtx.abortedBy === 'pause') {
        this._flushActiveTimer(item, true);
        this._syncChunksWithDisk(item);
        item.status = 'paused';
        item.speedBps = 0;
        item.etaSeconds = null;
        this.store.upsert(item, true);
        this._emitUpdate(item);
        return;
      }

      if (taskCtx.abortedBy === 'cancel') {
        this._resetActiveTimer(item);
        this._cleanupTempFiles(item.id);
        item.status = 'cancelled';
        item.downloadedBytes = 0;
        item.speedBps = 0;
        item.etaSeconds = null;
        item.chunks.forEach((c) => {
          c.downloaded = 0;
          c.completed = false;
        });
        this.store.upsert(item, true);
        this._emitUpdate(item);
        return;
      }

      // Tüm parçalar tamamlandı -> Tek dosyada birleştir
      item.status = 'merging';
      item.speedBps = 0;
      item.etaSeconds = 0;
      this.store.upsert(item, true);
      this._emitUpdate(item);

      await this._mergeChunks(item);

      this._cleanupTempFiles(item.id);
      this._flushActiveTimer(item, true);
      const finalDurationMs = Math.max(1, Math.round(item.elapsedMs || 1));
      item.elapsedMs = finalDurationMs;
      item.durationMs = finalDurationMs;
      item.status = 'completed';
      item.completedAt = Date.now();
      if (item.totalBytes === 0) {
        item.totalBytes = item.downloadedBytes;
      }
      this.runningSlotIds.delete(item.id);
      this.store.upsert(item, true);
      this._emitUpdate(item);
      this.emit('completed', this._clonePublicItem(item));
    } catch (err) {
      clearInterval(taskCtx.progressTimer);
      taskCtx.progressTimer = null;

      if (taskCtx.abortedBy === 'pause' || item.manualAbort === 'pause') {
        this._flushActiveTimer(item, true);
        this._syncChunksWithDisk(item);
        item.status = 'paused';
        item.speedBps = 0;
        item.etaSeconds = null;
        this.store.upsert(item, true);
        this._emitUpdate(item);
        return;
      }

      if (taskCtx.abortedBy === 'cancel' || item.manualAbort === 'cancel') {
        this._resetActiveTimer(item);
        this._cleanupTempFiles(item.id);
        item.status = 'cancelled';
        item.downloadedBytes = 0;
        item.speedBps = 0;
        item.etaSeconds = null;
        this.store.upsert(item, true);
        this._emitUpdate(item);
        return;
      }

      this._syncChunksWithDisk(item);
      throw err;
    } finally {
      if (taskCtx.progressTimer) {
        clearInterval(taskCtx.progressTimer);
      }
      this.activeTasks.delete(item.id);
    }
  }

  _syncChunksWithDisk(item) {
    let sum = 0;
    for (const chunk of item.chunks) {
      const partPath = this._getChunkFilePath(item.id, chunk.index);
      if (fs.existsSync(partPath)) {
        const stat = fs.statSync(partPath);
        const expectedLen = chunk.end !== null ? chunk.end - chunk.start + 1 : null;
        chunk.downloaded = expectedLen !== null ? Math.min(stat.size, expectedLen) : stat.size;
        chunk.completed = expectedLen !== null ? chunk.downloaded >= expectedLen : false;
      } else {
        chunk.downloaded = 0;
        chunk.completed = false;
      }
      sum += chunk.downloaded;
    }
    item.downloadedBytes = sum;
  }

  _updateSpeedAndEta(item, taskCtx) {
    const now = Date.now();
    this._flushActiveTimer(item, false);
    taskCtx.speedSamples.push({ time: now, bytes: item.downloadedBytes });

    // Son 2.5 saniyelik pencereyi tut
    const cutoff = now - 2500;
    while (taskCtx.speedSamples.length > 2 && taskCtx.speedSamples[0].time < cutoff) {
      taskCtx.speedSamples.shift();
    }

    const oldest = taskCtx.speedSamples[0];
    const elapsedSec = (now - oldest.time) / 1000;
    if (elapsedSec > 0.15) {
      const deltaBytes = Math.max(0, item.downloadedBytes - oldest.bytes);
      item.speedBps = Math.round(deltaBytes / elapsedSec);
    }

    if (item.speedBps > 0 && item.totalBytes > item.downloadedBytes) {
      item.etaSeconds = Math.ceil((item.totalBytes - item.downloadedBytes) / item.speedBps);
    } else {
      item.etaSeconds = null;
    }

    // Hız geçmişini saniyede bir örnekle (son 60 saniye)
    const nowSec = Math.floor(now / 1000);
    if (nowSec !== taskCtx._lastSpeedHistorySecond) {
      taskCtx._lastSpeedHistorySecond = nowSec;
      taskCtx.speedHistory.push(item.speedBps);
      if (taskCtx.speedHistory.length > 60) {
        taskCtx.speedHistory.shift();
      }
      item.speedHistory = [...taskCtx.speedHistory];
    }
  }

  _downloadChunk(item, chunk, taskCtx, redirectsLeft = 10, targetUrlOverride = null) {
    return new Promise((resolve, reject) => {
      if (taskCtx.abortedBy) {
        return resolve();
      }

      const expectedLength = chunk.end !== null ? chunk.end - chunk.start + 1 : null;
      if (expectedLength !== null && chunk.downloaded >= expectedLength) {
        chunk.completed = true;
        return resolve();
      }

      const currentUrl = targetUrlOverride || item.finalUrl || item.url;
      const parsedUrl = new URL(currentUrl);
      const client = parsedUrl.protocol === 'https:' ? https : http;

      const headers = {
        'User-Agent': USER_AGENT,
        Accept: '*/*',
        ...(item.requestHeaders || {}),
      };

      const rangeStart = chunk.start + chunk.downloaded;
      if (item.supportsRange && chunk.end !== null) {
        headers.Range = `bytes=${rangeStart}-${chunk.end}`;
      }

      const req = client.request(parsedUrl, { method: 'GET', headers, timeout: 30000 }, (res) => {
        const status = res.statusCode || 0;

        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          taskCtx.requests.delete(req);
          if (redirectsLeft <= 0) {
            return reject(new Error('Çok fazla yönlendirme (redirect).'));
          }
          const nextUrl = new URL(res.headers.location, parsedUrl).toString();
          return resolve(this._downloadChunk(item, chunk, taskCtx, redirectsLeft - 1, nextUrl));
        }

        if (status >= 400) {
          res.resume();
          taskCtx.requests.delete(req);
          const chunkErr = new Error(`Parça ${chunk.index + 1} indirilemedi: HTTP ${status}`);
          chunkErr.statusCode = status;
          chunkErr.finalUrl = parsedUrl.toString();
          chunkErr.contentType = String(res.headers?.['content-type'] || '');
          if (
            !item.directHttp &&
            chunk.index === 0 &&
            rangeStart === 0 &&
            !item._htmlFallbackAttempted &&
            this._shouldTryHiddenBrowserOnHttpFailure(chunkErr, item.requestHeaders || {})
          ) {
            chunkErr.isHttpBlockChallenge = true;
            chunkErr.htmlPageUrl = parsedUrl.toString();
          }
          return reject(chunkErr);
        }

        // Yanlışlıkla HTML Sayfası İndirme Koruması: GET yanıtı Content-Type: text/html döndürürse durdur ve çözücüye devret
        if (
          !item.directHttp &&
          chunk.index === 0 &&
          rangeStart === 0 &&
          shouldInterceptHtmlResponse(
            parsedUrl.toString(),
            res.headers['content-type'],
            res.headers['content-disposition']
          )
        ) {
          res.destroy();
          taskCtx.requests.delete(req);
          const htmlInterceptErr = new Error(HTML_NOT_MEDIA_ERROR_MESSAGE);
          htmlInterceptErr.isUnexpectedHtmlResponse = true;
          htmlInterceptErr.htmlPageUrl = parsedUrl.toString();
          return reject(htmlInterceptErr);
        }

        // Range istedik ama sunucu 200 OK döndüyse ve sıfırdan farklı bir ofsetteysek:
        const isAppending = item.supportsRange && chunk.downloaded > 0 && status === 206;
        if (item.supportsRange && rangeStart > 0 && status === 200) {
          res.destroy();
          taskCtx.requests.delete(req);
          return reject(new Error('Sunucu bayt aralığı (206 Partial Content) yanıtı vermedi.'));
        }

        // Tek kanal indirmede Content-Length sonradan geldiyse kaydet
        if (!item.supportsRange && item.totalBytes === 0 && res.headers['content-length']) {
          const len = parseInt(res.headers['content-length'], 10);
          if (Number.isFinite(len) && len > 0) {
            item.totalBytes = len;
            chunk.end = len - 1;
          }
        }

        const partPath = this._getChunkFilePath(item.id, chunk.index);
        if (!isAppending && chunk.downloaded > 0) {
          item.downloadedBytes = Math.max(0, item.downloadedBytes - chunk.downloaded);
          chunk.downloaded = 0;
        }

        const writeStream = fs.createWriteStream(partPath, {
          flags: isAppending ? 'a' : 'w',
        });
        taskCtx.streams.add(writeStream);

        let settled = false;
        const finishError = (err) => {
          if (settled) return;
          settled = true;
          taskCtx.requests.delete(req);
          taskCtx.streams.delete(writeStream);
          if (taskCtx.abortedBy) {
            writeStream.end(() => resolve());
          } else {
            writeStream.destroy();
            reject(err);
          }
        };

        let dataChain = Promise.resolve();

        const writeSliceBuffered = (subSlice) =>
          new Promise((resWrite) => {
            if (writeStream.destroyed || settled) return resWrite();
            const ok = writeStream.write(subSlice);
            if (ok) return resWrite();
            writeStream.once('drain', resWrite);
          });

        res.on('data', (buf) => {
          if (taskCtx.abortedBy || settled) return;

          // Sunucu istenenden fazla bayt gönderirse sınırla
          let slice = buf;
          if (expectedLength !== null) {
            const remaining = expectedLength - (chunk.downloaded + (res._pendingQueuedBytes || 0));
            if (remaining <= 0) {
              req.destroy();
              return;
            }
            if (buf.length > remaining) {
              slice = buf.subarray(0, remaining);
            }
          }

          if (this._getSpeedLimitBps() <= 0) {
            // Hız sınırı yoksa (0 = Limitsiz) sıfır ek gecikmeyle doğrudan yaz
            chunk.downloaded += slice.length;
            item.downloadedBytes += slice.length;

            const canContinue = writeStream.write(slice);
            if (!canContinue) {
              res.pause();
              writeStream.once('drain', () => {
                if (!taskCtx.abortedBy && !settled) res.resume();
              });
            }
            return;
          }

          // Global hız sınırı aktifken akışı duraklat ve token-bucket kotası kadar dilimleyerek yaz
          res._pendingQueuedBytes = (res._pendingQueuedBytes || 0) + slice.length;
          res.pause();

          dataChain = dataChain
            .then(async () => {
              const MAX_SLICE = 16 * 1024;
              let offset = 0;
              while (offset < slice.length && !taskCtx.abortedBy && !settled) {
                const sub = slice.subarray(offset, Math.min(offset + MAX_SLICE, slice.length));
                offset += sub.length;
                await this._acquireSpeedTokens(sub.length, () => Boolean(taskCtx.abortedBy || settled));
                if (taskCtx.abortedBy || settled) break;
                chunk.downloaded += sub.length;
                item.downloadedBytes += sub.length;
                res._pendingQueuedBytes = Math.max(0, (res._pendingQueuedBytes || 0) - sub.length);
                await writeSliceBuffered(sub);
              }
              if (!taskCtx.abortedBy && !settled && !res.destroyed) {
                res.resume();
              }
            })
            .catch(finishError);
        });

        res.on('end', () => {
          dataChain
            .then(() => {
              writeStream.end(() => {
                if (settled) return;
                settled = true;
                taskCtx.requests.delete(req);
                taskCtx.streams.delete(writeStream);

                if (taskCtx.abortedBy) {
                  return resolve();
                }

                if (expectedLength !== null && chunk.downloaded < expectedLength) {
                  return reject(
                    new Error(
                      `Parça ${chunk.index + 1} bağlantısı erken kesildi (${chunk.downloaded}/${expectedLength} bayt).`
                    )
                  );
                }

                chunk.completed = true;
                resolve();
              });
            })
            .catch(finishError);
        });

        res.on('error', finishError);
        writeStream.on('error', finishError);
      });

      taskCtx.requests.add(req);

      req.on('timeout', () => {
        req.destroy(new Error(`Parça ${chunk.index + 1} zaman aşımına uğradı.`));
      });

      req.on('error', (err) => {
        taskCtx.requests.delete(req);
        if (taskCtx.abortedBy) {
          resolve();
        } else {
          reject(err);
        }
      });

      req.end();
    });
  }

  /**
   * Geçici klasördeki tüm parçaları sırasıyla hedef dosyada birleştirir.
   */
  async _mergeChunks(item) {
    const targetDir = path.dirname(item.savePath);
    fs.mkdirSync(targetDir, { recursive: true });

    // Hedef dosya bu arada oluştuysa çakışmayı önle (overwriteExisting aktifse üzerine yaz)
    if (fs.existsSync(item.savePath)) {
      if (item.overwriteExisting) {
        try {
          fs.unlinkSync(item.savePath);
        } catch {
          // ignore
        }
      } else {
        item.savePath = resolveUniqueFilePath(targetDir, item.fileName);
        item.fileName = path.basename(item.savePath);
      }
    }

    const tempMergedPath = `${item.savePath}.idm-merging`;
    if (fs.existsSync(tempMergedPath)) {
      fs.unlinkSync(tempMergedPath);
    }

    const orderedChunks = [...item.chunks].sort((a, b) => a.index - b.index);

    for (const chunk of orderedChunks) {
      const partPath = this._getChunkFilePath(item.id, chunk.index);
      if (!fs.existsSync(partPath)) {
        throw new Error(`Eksik geçici parça dosyası: part-${chunk.index}.tmp`);
      }
      const readStream = fs.createReadStream(partPath);
      const writeStream = fs.createWriteStream(tempMergedPath, { flags: 'a' });
      await pipeline(readStream, writeStream);
    }

    fs.renameSync(tempMergedPath, item.savePath);
  }

  _cleanupTempFiles(id) {
    const dir = this._getItemTempDir(id);
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch (err) {
      console.error('[DownloadEngine] Geçici dosyalar silinemedi:', err.message);
    }
  }

  /**
   * Aktif indirmeyi duraklatır (Pause) ve parça bayt aralıklarını kaydeder.
   */
  async pauseDownload(id) {
    const item = this.items.get(id);
    if (!item) throw new Error('İndirme bulunamadı.');

    if (item.status === 'queued') {
      item.status = 'paused';
      item.speedBps = 0;
      item.etaSeconds = null;
      this.store.upsert(item, true);
      this._emitUpdate(item);
      this._emitQueuePositions();
      return this.getDownload(id);
    }

    item.manualAbort = 'pause';
    const retryWake = this._retryWaitAbortMap.get(id);
    if (retryWake) retryWake();

    const taskCtx = this.activeTasks.get(id);
    if (taskCtx) {
      taskCtx.abortedBy = 'pause';
      this._serviceThrottleQueue();
      if (taskCtx.streamHandle) {
        await taskCtx.streamHandle.pause();
      }
      for (const req of taskCtx.requests) {
        req.destroy();
      }
    } else if (item.status === 'probing') {
      this._flushActiveTimer(item, true);
      item.status = 'paused';
      item.speedBps = 0;
      item.etaSeconds = null;
      this.store.upsert(item, true);
      this._emitUpdate(item);
    }

    // Aktif görevin akışları kapatıp slotu serbest bırakmasını bekle
    await this._waitForSlotFinish(id);
    this._flushActiveTimer(item, true);
    return this.getDownload(id);
  }

  /**
   * Kuyruktaki ve aktif inen tüm görevleri tek seferde duraklatır (Sistem Tepsisi menüsü için).
   */
  async pauseAllDownloads() {
    // Önce kuyruktakileri paused yap ki aktif görevler durduğunda kuyruk sıradakini başlatmasın
    for (const item of this.items.values()) {
      if (item.status === 'queued') {
        item.status = 'paused';
        item.speedBps = 0;
        item.etaSeconds = null;
        this.store.upsert(item, false);
        this._emitUpdate(item);
      }
    }

    const activeIds = Array.from(this.items.values())
      .filter(
        (it) =>
          it.status === 'downloading' ||
          it.status === 'probing' ||
          it.status === 'merging' ||
          this.runningSlotIds.has(it.id)
      )
      .map((it) => it.id);

    await Promise.all(activeIds.map((id) => this.pauseDownload(id).catch(() => {})));
    this.store.saveSync();
    return this.getDownloads();
  }

  /**
   * Duraklatılmış tüm görevleri kuyruk limitine uygun şekilde yeniden başlatır / kuyruğa alır.
   */
  async resumeAllDownloads() {
    for (const item of this.items.values()) {
      if (item.status === 'queued' && item.deferredByStartLater) {
        item.deferredByStartLater = false;
      }
    }

    const pausedItems = Array.from(this.items.values())
      .filter((it) => it.status === 'paused')
      .sort((a, b) => (a.queueOrder || a.createdAt || 0) - (b.queueOrder || b.createdAt || 0));

    for (const item of pausedItems) {
      await this.resumeDownload(item.id);
    }
    this._processQueue();
    return this.getDownloads();
  }

  /**
   * Görev için tarayıcıda açılacak kaynak sayfa adresini (pageUrl, yoksa Referer, yoksa ana domain) çözümler.
   */
  resolveRefreshPageUrl(itemOrId) {
    const item = typeof itemOrId === 'string' ? this.items.get(itemOrId) : itemOrId;
    if (!item) return '';

    const candidates = [
      item.pageUrl,
      item.requestHeaders?.['X-TurboIDM-Page-Url'],
      item.requestHeaders?.['x-turboidm-page-url'],
      item.requestHeaders?.Referer,
      item.requestHeaders?.referer,
      item.requestHeaders?.['X-TurboIDM-Frame-Url'],
      item.requestHeaders?.['x-turboidm-frame-url'],
    ];

    for (const raw of candidates) {
      if (typeof raw === 'string' && raw.trim()) {
        try {
          const parsed = new URL(raw.trim());
          if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            return parsed.toString();
          }
        } catch {
          // ignore
        }
      }
    }

    // Kayıtlı pageUrl yoksa indirme URL'sinin ana domainini (origin) döndür
    try {
      const u = new URL(item.finalUrl || item.url);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        return `${u.origin}/`;
      }
    } catch {
      // ignore
    }
    return '';
  }

  getPendingRefreshTaskId() {
    return this.pendingRefreshTaskId || null;
  }

  getRefreshState() {
    if (!this.pendingRefreshTaskId) {
      return {
        pendingRefreshTaskId: null,
        targetPageUrl: null,
        fileName: null,
        message: null,
      };
    }

    const item = this.items.get(this.pendingRefreshTaskId);
    if (!item) {
      this.pendingRefreshTaskId = null;
      return {
        pendingRefreshTaskId: null,
        targetPageUrl: null,
        fileName: null,
        message: null,
      };
    }

    return {
      pendingRefreshTaskId: item.id,
      targetPageUrl: this.resolveRefreshPageUrl(item),
      fileName: item.fileName,
      message: 'Yeni bağlantı bekleniyor: Kaynak sayfa tarayıcıda açılıyor...',
    };
  }

  /**
   * Hata vermiş (403, 410, 401 vb.) veya duraklatılmış görev için 'İndirme Adresini Yenile' modunu başlatır.
   */
  async beginRefreshAddress(id) {
    const item = this.items.get(id);
    if (!item) {
      throw new Error('Yenilenecek indirme görevi bulunamadı.');
    }
    if (item.status === 'completed') {
      throw new Error('Tamamlanmış bir indirmenin adresi yenilenemez.');
    }

    if (
      this.runningSlotIds.has(id) ||
      item.status === 'downloading' ||
      item.status === 'probing'
    ) {
      await this.pauseDownload(id);
    }

    // Private video / Sign in to confirm hatalarında sonsuz "Yeni bağlantı bekleniyor" döngüsüne sokmadan doğrudan sayfayı açtır
    if (item.requiresBrowserOpen || isAuthOrPrivateVideoError(item.error)) {
      if (this.pendingRefreshTaskId === id) {
        this.cancelRefreshAddress();
      }
      item.refreshWaiting = false;
      this._emitUpdate(item);
      const rawTargetUrl = item.url || this.resolveRefreshPageUrl(item);
      return {
        pendingRefreshTaskId: null,
        targetPageUrl: buildPlaylistContextualUrl(rawTargetUrl, item.playlistId),
        fileName: item.fileName,
        message: null,
        openedDirectly: true,
      };
    }

    // Önceki bekleyen yenileme görev bayrağı varsa temizle
    if (this.pendingRefreshTaskId && this.pendingRefreshTaskId !== id) {
      const prev = this.items.get(this.pendingRefreshTaskId);
      if (prev) {
        prev.refreshWaiting = false;
        this._emitUpdate(prev);
      }
    }

    this.pendingRefreshTaskId = id;
    item.refreshWaiting = true;
    this._emitUpdate(item);

    const state = this.getRefreshState();
    this.emit('refresh-state', state);
    return state;
  }

  /**
   * Bekleyen 'İndirme Adresini Yenile' modunu iptal eder.
   */
  cancelRefreshAddress() {
    const prevId = this.pendingRefreshTaskId;
    this.pendingRefreshTaskId = null;

    if (prevId) {
      const prevItem = this.items.get(prevId);
      if (prevItem) {
        prevItem.refreshWaiting = false;
        this._emitUpdate(prevItem);
      }
    }

    const state = this.getRefreshState();
    this.emit('refresh-state', state);
    return state;
  }

  /**
   * Köprüden (POST /enqueue) gelen taze bağlantı ve oturum başlıklarını bekleyen göreve uygular,
   * pendingRefreshTaskId'yi sıfırlar ve yarım kalmış .tmp / .part dosyaları üzerinden indirmeyi devam ettirir.
   */
  async completeRefreshAddress(payload, explicitTaskId = null) {
    const targetId = explicitTaskId || this.pendingRefreshTaskId;
    if (!targetId) return null;

    const item = this.items.get(targetId);
    if (!item || item.status === 'completed') {
      this.cancelRefreshAddress();
      return null;
    }

    if (!payload?.url || typeof payload.url !== 'string') {
      throw new Error('Yenileme için geçerli bir URL alınamadı.');
    }

    const nextUrl = payload.url.trim();
    const parsedCheck = new URL(nextUrl);
    if (parsedCheck.protocol !== 'http:' && parsedCheck.protocol !== 'https:') {
      throw new Error('Yalnızca HTTP ve HTTPS bağlantıları desteklenir.');
    }

    // Yeni URL, pageUrl ve oturum başlıklarını (Referer, User-Agent, Cookie, Origin vb.) güncelle
    item.url = nextUrl;
    item.finalUrl = nextUrl;

    if (typeof payload.pageUrl === 'string' && /^https?:\/\//i.test(payload.pageUrl.trim())) {
      item.pageUrl = payload.pageUrl.trim();
    }

    const freshHeaders = buildRequestHeaders({
      referrer: payload.referrer,
      userAgent: payload.userAgent,
      cookies: payload.cookies,
      headers: payload.headers,
    });
    if (item.pageUrl && !freshHeaders['X-TurboIDM-Page-Url']) {
      freshHeaders['X-TurboIDM-Page-Url'] = item.pageUrl;
    }

    item.requestHeaders = {
      ...(item.requestHeaders || {}),
      ...freshHeaders,
    };

    // Akış indirmelerinde eski yerel manifest / çerez dosyalarını temizle, ancak .part ve .tmp parça dosyalarını KORU!
    const tempDir = this._getItemTempDir(item.id);
    if (fs.existsSync(tempDir)) {
      try {
        for (const entry of fs.readdirSync(tempDir)) {
          if (/^(?:local_.*\.m3u8|cookies-.*\.txt)$/i.test(entry)) {
            fs.unlinkSync(path.join(tempDir, entry));
          }
        }
      } catch {
        // ignore cleanup error
      }
    }

    item.error = null;
    item.retryCount = 0;
    item.refreshWaiting = false;
    this.pendingRefreshTaskId = null;

    this.store.upsert(item, true);
    this._emitUpdate(item);
    this.emit('refresh-state', {
      ...this.getRefreshState(),
      refreshedTaskId: item.id,
    });

    // Yarım kalmış .tmp parça / .part dosyalarının üzerine kaldığı bayttan otomatik devam et
    return this.resumeDownload(item.id);
  }

  /**
   * Duraklatılmış veya hata almış indirmeyi kaldığı bayttan / .part dosyasından devam ettirir (Resume).
   * Aktif görev limiti doluysa sıraya ('queued') alır.
   */
  async resumeDownload(id) {
    const item = this.items.get(id);
    if (!item) throw new Error('İndirme bulunamadı.');
    item.deferredByStartLater = false;
    if (
      this.runningSlotIds.has(id) ||
      item.status === 'downloading' ||
      item.status === 'merging' ||
      item.status === 'completed'
    ) {
      return this.getDownload(id);
    }

    const maxConcurrent = clampMaxConcurrentDownloads(this.getSettings().maxConcurrentDownloads);
    if (this.runningSlotIds.size >= maxConcurrent) {
      item.manualAbort = null;
      item.error = null;
      item.retryCount = 0;
      if (item.status !== 'queued') {
        item.queueOrder = ++this._queueSeq;
      }
      item.status = 'queued';
      this.store.upsert(item, true);
      this._emitQueuePositions();
      return this.getDownload(id);
    }

    if (!item.isStreamDownload && item.chunks && item.chunks.length > 0 && !item.supportsRange) {
      this._cleanupTempFiles(item.id);
      item.downloadedBytes = 0;
      item.chunks.forEach((c) => {
        c.downloaded = 0;
        c.completed = false;
      });
    }

    this.runningSlotIds.add(item.id);
    item.manualAbort = null;
    item.error = null;
    item.retryCount = 0;
    item.status = item.chunks && item.chunks.length > 0 ? 'downloading' : 'probing';
    this.store.upsert(item, true);
    this._emitUpdate(item);

    this._executeSlotTask(item);
    return this.getDownload(id);
  }

  /**
   * İndirmeyi iptal eder ve geçici parça (.tmp / .part) dosyalarını temizler.
   */
  async cancelDownload(id) {
    const item = this.items.get(id);
    if (!item) throw new Error('İndirme bulunamadı.');

    if (this.pendingRefreshTaskId === id) {
      this.cancelRefreshAddress();
    }

    item.manualAbort = 'cancel';
    const retryWake = this._retryWaitAbortMap.get(id);
    if (retryWake) retryWake();

    const taskCtx = this.activeTasks.get(id);
    if (taskCtx) {
      taskCtx.abortedBy = 'cancel';
      this._serviceThrottleQueue();
      if (taskCtx.streamHandle) {
        await taskCtx.streamHandle.cancel();
      }
      for (const req of taskCtx.requests) {
        req.destroy();
      }
      await this._waitForSlotFinish(id);
    } else if (this.runningSlotIds.has(id)) {
      this._resetActiveTimer(item);
      this._cleanupTempFiles(id);
      item.status = 'cancelled';
      item.downloadedBytes = 0;
      if (item.isStreamDownload) item.streamPercent = 0;
      item.speedBps = 0;
      item.etaSeconds = null;
      this.store.upsert(item, true);
      this._emitUpdate(item);
      await this._waitForSlotFinish(id);
    } else {
      const wasQueued = item.status === 'queued';
      this._resetActiveTimer(item);
      this._cleanupTempFiles(id);
      item.status = 'cancelled';
      item.downloadedBytes = 0;
      if (item.isStreamDownload) item.streamPercent = 0;
      item.speedBps = 0;
      item.etaSeconds = null;
      if (item.chunks) {
        item.chunks.forEach((c) => {
          c.downloaded = 0;
          c.completed = false;
        });
      }
      this.store.upsert(item, true);
      this._emitUpdate(item);
      if (wasQueued) {
        this._emitQueuePositions();
      }
    }

    return this.getDownload(id);
  }

  /**
   * İndirme kaydını geçmişten siler (isteğe bağlı olarak diskteki dosyayı da siler).
   */
  async removeDownload(id, deleteDiskFile = false) {
    const item = this.items.get(id);
    if (!item) return false;

    if (this.pendingRefreshTaskId === id) {
      this.cancelRefreshAddress();
    }

    const wasQueued = item.status === 'queued';
    const wasIncomplete = item.status !== 'completed';
    if (
      this.activeTasks.has(id) ||
      this.runningSlotIds.has(id) ||
      item.status === 'downloading' ||
      item.status === 'probing' ||
      item.status === 'merging'
    ) {
      await this.cancelDownload(id);
    } else {
      this._cleanupTempFiles(id);
    }

    if (item.savePath) {
      // Yarım kalmış birleştirme / akış .part kalıntıları varsa temizle
      for (const suffix of ['.part', '.ytdl', '.idm-merging']) {
        const partialCandidate = `${item.savePath}${suffix}`;
        if ((wasIncomplete || deleteDiskFile) && fs.existsSync(partialCandidate)) {
          try {
            fs.unlinkSync(partialCandidate);
          } catch {
            // ignore
          }
        }
      }
    }

    if (deleteDiskFile && item.savePath && fs.existsSync(item.savePath)) {
      try {
        fs.unlinkSync(item.savePath);
      } catch {
        // ignore
      }
    }

    this.items.delete(id);
    this.store.remove(id);
    this.emit('removed', id);
    if (wasQueued) {
      this._emitQueuePositions();
    }
    return true;
  }

  /**
   * Diskten silinmiş olan 'completed' kayıtlarını bellekten ve veritabanından temizler.
   */
  pruneMissingCompletedDownloads() {
    const removedIds = [];
    for (const [id, item] of Array.from(this.items.entries())) {
      if (item.status === 'completed' && (!item.savePath || !fs.existsSync(item.savePath))) {
        this.items.delete(id);
        removedIds.push(id);
      }
    }
    if (removedIds.length > 0) {
      this.store.removeMany(removedIds);
      for (const id of removedIds) {
        this.emit('removed', id);
      }
    }
    return { removedCount: removedIds.length, ids: removedIds };
  }

  /**
   * Tüm tamamlanmış ('completed') görevleri listeden temizler (diskteki dosyaları korur).
   */
  clearCompletedDownloads() {
    const removedIds = [];
    for (const [id, item] of Array.from(this.items.entries())) {
      if (item.status === 'completed') {
        this._cleanupTempFiles(id);
        this.items.delete(id);
        removedIds.push(id);
      }
    }
    if (removedIds.length > 0) {
      this.store.removeMany(removedIds);
      for (const id of removedIds) {
        this.emit('removed', id);
      }
    }
    return { removedCount: removedIds.length, ids: removedIds };
  }

  /**
   * Tüm hatalı ('error') görevleri geçici parça dosyalarıyla birlikte listeden temizler.
   */
  clearFailedDownloads() {
    const removedIds = [];
    for (const [id, item] of Array.from(this.items.entries())) {
      if (item.status === 'error') {
        if (this.pendingRefreshTaskId === id) {
          this.cancelRefreshAddress();
        }
        this._cleanupTempFiles(id);
        this.items.delete(id);
        removedIds.push(id);
      }
    }
    if (removedIds.length > 0) {
      this.store.removeMany(removedIds);
      for (const id of removedIds) {
        this.emit('removed', id);
      }
    }
    return { removedCount: removedIds.length, ids: removedIds };
  }

  async shutdown() {
    this._isShuttingDown = true;
    if (this._schedulerTimer) {
      clearInterval(this._schedulerTimer);
      this._schedulerTimer = null;
    }
    if (this._throttleTimer) {
      clearInterval(this._throttleTimer);
      this._throttleTimer = null;
    }
    const activeIds = Array.from(new Set([...this.activeTasks.keys(), ...this.runningSlotIds]));
    await Promise.all(activeIds.map((id) => this.pauseDownload(id).catch(() => {})));
    this.store.saveSync();
  }

  _waitForSlotFinish(id, timeoutMs = 5000) {
    return new Promise((resolve) => {
      const start = Date.now();
      const check = () => {
        if (
          (!this.activeTasks.has(id) && !this.runningSlotIds.has(id)) ||
          Date.now() - start > timeoutMs
        ) {
          return resolve();
        }
        setTimeout(check, 30);
      };
      check();
    });
  }

  _clonePublicItem(item, explicitQueuePos = null) {
    let queuePosition = explicitQueuePos;
    if (queuePosition === null && item.status === 'queued') {
      queuePosition = this._getQueuePositionMap().get(item.id) || 1;
    }
    const clone = {
      ...item,
      playlistId: item.playlistId || null,
      elapsedMs: this._getLiveElapsedMs(item),
      durationMs:
        typeof item.durationMs === 'number' && Number.isFinite(item.durationMs) && item.durationMs > 0
          ? Math.round(item.durationMs)
          : null,
      queuePosition: item.status === 'queued' ? queuePosition : null,
      chunks: (item.chunks || []).map((c) => ({ ...c })),
      speedHistory: Array.isArray(item.speedHistory) ? [...item.speedHistory] : [],
    };
    delete clone._prepared;
    delete clone._htmlFallbackAttempted;
    delete clone._activeStartedAtMs;
    delete clone.directHttp;
    delete clone.manualAbort;
    delete clone.customCategory;
    delete clone.explicitSaveDir;
    delete clone.overwriteExisting;
    delete clone.deferredByStartLater;
    clone.refreshWaiting = this.pendingRefreshTaskId === item.id;
    return clone;
  }

  _emitUpdate(item) {
    this.emit('updated', this._clonePublicItem(item));
  }
}

module.exports = {
  DownloadEngine,
  CATEGORY_DEFINITIONS,
  DEFAULT_CATEGORY_SUBFOLDERS,
  VALID_CATEGORY_IDS,
  VALID_THEME_IDS,
  normalizeThemeId,
  MAX_BATCH_URLS,
  HTML_NOT_MEDIA_ERROR_MESSAGE,
  clampMaxConcurrentDownloads,
  getSystemShutdownCommand,
  isTransientNetworkError,
  isHtmlContentType,
  hasKnownNonHtmlFileExtension,
  shouldInterceptHtmlResponse,
  computePlaylistPadDigits,
  formatPlaylistEntryFileName,
  formatDownloadDuration,
  extractYoutubePlaylistId,
  buildPlaylistContextualUrl,
  detectCategory,
  detectStreamType,
  buildRequestHeaders,
  formatCookiesInput,
  extractBatchUrlsFromText,
  expandWildcardUrlPattern,
};
