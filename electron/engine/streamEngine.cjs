const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

const MIN_VALID_STREAM_BYTES = 50 * 1024; // 50 KB altındaki sahte/engelli akış çıktılarını reddet
const DEFAULT_STREAM_CONNECTIONS = 8;
const MAX_STREAM_CONNECTIONS = 32;
const MISSING_AUDIO_WARNING =
  'Uyarı: İndirilen videoda ses izi (Audio) tespit edilemedi; kaynak akış sessiz olabilir.';

function clampStreamConnections(connections) {
  const n = Number(connections);
  if (!Number.isFinite(n) || n < 1) return DEFAULT_STREAM_CONNECTIONS;
  return Math.max(1, Math.min(MAX_STREAM_CONNECTIONS, Math.floor(n)));
}

function isStreamRateLimitError(errOrMessage) {
  const msg = String(errOrMessage?.message || errOrMessage || '').toLowerCase();
  if (!msg) return false;
  return (
    msg.includes('http error 429') ||
    msg.includes('429: too many requests') ||
    msg.includes('429 too many requests') ||
    msg.includes('status code 429') ||
    msg.includes('too many requests') ||
    msg.includes('rate limit') ||
    msg.includes('rate-limit') ||
    msg.includes('http error 403') ||
    msg.includes('403: forbidden') ||
    msg.includes('403 forbidden') ||
    msg.includes('status code 403')
  );
}

const BROWSER_COOKIE_CANDIDATES = ['chrome', 'edge'];

function isAuthOrPrivateVideoError(errOrMessage) {
  const msg = String(errOrMessage?.message || errOrMessage || '').toLowerCase();
  if (!msg) return false;
  return (
    msg.includes('private video') ||
    msg.includes('this video is private') ||
    msg.includes('sign in to confirm') ||
    msg.includes('sign in to view') ||
    msg.includes('confirm your age') ||
    msg.includes('confirm you’re not a bot') ||
    msg.includes("confirm you're not a bot") ||
    msg.includes('not a bot') ||
    msg.includes('members-only') ||
    msg.includes('members only') ||
    msg.includes('join this channel to get access') ||
    msg.includes('video is available to this channel') ||
    msg.includes('use --cookies-from-browser')
  );
}

function isBrowserCookieAccessError(errOrMessage) {
  const msg = String(errOrMessage?.message || errOrMessage || '').toLowerCase();
  if (!msg) return false;
  return (
    msg.includes('could not find') && msg.includes('cookie') ||
    msg.includes('could not copy') && msg.includes('cookie') ||
    msg.includes('failed to decrypt') ||
    msg.includes('dpapi') ||
    msg.includes('cookie database') ||
    msg.includes('cookies database') ||
    msg.includes('permission denied') && msg.includes('cookie') ||
    msg.includes('unsupported browser') ||
    msg.includes('browser') && msg.includes('profile') && msg.includes('not found')
  );
}

function tagAuthOrPrivateError(err) {
  if (!err) return err;
  const normalized = err instanceof Error ? err : new Error(String(err));
  if (isAuthOrPrivateVideoError(normalized)) {
    normalized.requiresBrowserAuth = true;
    normalized.isAuthOrPrivateVideo = true;
  }
  return normalized;
}

function getYtDlpReleaseAssetName(platform = process.platform, arch = process.arch) {
  if (platform === 'win32') return 'yt-dlp.exe';
  if (platform === 'darwin') return 'yt-dlp_macos'; // arm64 + x64 universal2 resmi ikili
  if (arch === 'arm64') return 'yt-dlp_linux_aarch64';
  return 'yt-dlp_linux';
}

function getPlatformSearchDirs(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin') {
    return arch === 'arm64'
      ? ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin']
      : ['/usr/local/bin', '/opt/homebrew/bin', '/opt/local/bin'];
  }
  if (platform === 'linux') {
    return ['/usr/local/bin', '/usr/bin'];
  }
  return [];
}

function formatYtDlpRateLimit(bytesPerSec) {
  const bps = Number(bytesPerSec);
  if (!Number.isFinite(bps) || bps <= 0) return null;
  const kib = Math.max(16, Math.round(bps / 1024));
  return `${kib}K`;
}

const STANDARD_RESOLUTION_HEIGHTS = [2160, 1440, 1080, 720, 480, 360];

function buildHeightFormatSelector(height) {
  const h = Math.max(144, Math.floor(Number(height)));
  return `bv*[height<=${h}]+ba/b[height<=${h}]/bv*+ba/b`;
}

function formatResolutionLabel(height) {
  const h = Math.floor(Number(height));
  if (h >= 4320) return `${h}p 8K Ultra HD (MP4)`;
  if (h === 2160) return '2160p 4K Ultra HD (MP4)';
  if (h === 1440) return '1440p 2K QHD (MP4)';
  if (h === 1080) return '1080p Full HD (MP4)';
  if (h === 720) return '720p HD (MP4)';
  if (h === 480) return '480p SD (MP4)';
  if (h === 360) return '360p (MP4)';
  return `${h}p (MP4)`;
}

const QUALITY_PRESETS = [
  {
    id: 'best',
    label: 'En İyi Kalite (Otomatik MP4)',
    maxHeight: null,
    audioOnly: false,
    formatSelector: 'bv*+ba/b',
    outputExt: '.mp4',
  },
  ...STANDARD_RESOLUTION_HEIGHTS.map((h) => ({
    id: `${h}p`,
    label: formatResolutionLabel(h),
    maxHeight: h,
    audioOnly: false,
    formatSelector: buildHeightFormatSelector(h),
    outputExt: '.mp4',
  })),
  {
    id: 'audio',
    label: 'Sadece Ses (MP3)',
    maxHeight: null,
    audioOnly: true,
    formatSelector: 'bestaudio[ext=m4a]/bestaudio/best',
    outputExt: '.mp3',
  },
];

function getQualityPreset(qualityIdOrHeight) {
  if (qualityIdOrHeight === undefined || qualityIdOrHeight === null || qualityIdOrHeight === 'best') {
    return QUALITY_PRESETS[0];
  }
  if (qualityIdOrHeight === 'audio') {
    return QUALITY_PRESETS[QUALITY_PRESETS.length - 1];
  }

  const heightMatch = String(qualityIdOrHeight).trim().match(/^(\d+)p?$/i);
  if (heightMatch) {
    const h = parseInt(heightMatch[1], 10);
    if (Number.isFinite(h) && h >= 144) {
      return {
        id: `${h}p`,
        label: formatResolutionLabel(h),
        maxHeight: h,
        audioOnly: false,
        formatSelector: buildHeightFormatSelector(h),
        outputExt: '.mp4',
      };
    }
  }

  return QUALITY_PRESETS.find((q) => q.id === qualityIdOrHeight) || QUALITY_PRESETS[0];
}

function resolveStreamCategory(qualityIdOrHeight) {
  const preset = getQualityPreset(qualityIdOrHeight);
  return preset.audioOnly ? 'music' : 'video';
}

function identifyStreamKind(rawUrl = '', explicitStreamType = '') {
  const explicit = String(explicitStreamType || '').toUpperCase();
  if (explicit.includes('YOUTUBE')) return 'YOUTUBE';
  if (explicit.includes('DASH') || explicit.includes('MPD')) return 'DASH';
  if (
    explicit.includes('HLS') ||
    explicit.includes('M3U8') ||
    explicit.includes('OYNATICI') ||
    explicit.includes('AKIŞ') ||
    explicit.includes('AKIS') ||
    explicit.includes('STREAM')
  ) {
    return 'HLS';
  }

  try {
    const explicitUpper = String(explicitStreamType || '').toUpperCase();
    if (explicitUpper.includes('MP4')) return 'MP4';
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    const lowerPath = u.pathname.toLowerCase();
    const fullLower = `${lowerPath}${u.search.toLowerCase()}`;

    if (
      host === 'youtube.com' ||
      host.endsWith('.youtube.com') ||
      host === 'youtu.be' ||
      host.endsWith('.youtu.be') ||
      host.endsWith('youtube-nocookie.com')
    ) {
      return 'YOUTUBE';
    }

    if (
      isKnownVideoEmbedHost(rawUrl) ||
      lowerPath.includes('/cdn/manifest/')
    ) {
      return 'HLS';
    }

    if (lowerPath.endsWith('.mpd') || /\.mpd(?:$|[?#])/i.test(rawUrl) || /\/dash\//i.test(lowerPath)) {
      return 'DASH';
    }
    if (
      lowerPath.endsWith('.m3u8') ||
      /\.m3u8(?:$|[?#])/i.test(rawUrl) ||
      /\/m3u8(?:\/|$|[?&.])/i.test(fullLower) ||
      /\/hls\//i.test(lowerPath) ||
      /(?:^|\/)(?:master|playlist|chunklist)(?:[-_.][^/]*)?$/i.test(lowerPath) ||
      /(?:^|\/)index-(?:f\d+|v\d+|a\d+)[^/]*$/i.test(lowerPath)
    ) {
      return 'HLS';
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}

function isRecoverableStreamError(errOrMessage) {
  const msg = String(errOrMessage?.message || errOrMessage || '').toLowerCase();
  if (!msg) return false;
  return (
    msg.includes('unsupported url') ||
    msg.includes('http error 403') ||
    msg.includes('403: forbidden') ||
    msg.includes('403 forbidden') ||
    msg.includes('status code 403')
  );
}

function isUnsupportedUrlError(errOrMessage) {
  return String(errOrMessage?.message || errOrMessage || '')
    .toLowerCase()
    .includes('unsupported url');
}

function isRawM3u8OrManifestUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  return (
    /\.m3u8(?:$|[?#])/i.test(rawUrl) ||
    /\/cdn\/manifest\//i.test(rawUrl) ||
    /\/hls\//i.test(rawUrl) ||
    /\/m3u8(?:\/|$|[?&.])/i.test(rawUrl) ||
    /master\.txt(?:$|[?#])/i.test(rawUrl) ||
    /playlist(?:\.(?:m3u8|txt|xml))?(?:\/|$|[?#])/i.test(rawUrl)
  );
}

const KNOWN_VIDEO_EMBED_HOSTS = [
  'dailymotion.com',
  'dai.ly',
  'vk.com',
  'vkvideo.ru',
  'ok.ru',
  'odnoklassniki.ru',
  'sibnet.ru',
  'rumble.com',
  'drive.google.com',
  'docs.google.com',
  'voe.sx',
  'mp4upload.com',
  'filemoon.sx',
  'filemoon.to',
  'filemoon.in',
  'doodstream.com',
];

const KNOWN_VIDEO_EMBED_HOST_PREFIXES = [
  /(?:^|\.)vidmoly\.[a-z0-9.-]+$/i,
  /(?:^|\.)streamtape\.[a-z0-9.-]+$/i,
  /(?:^|\.)uqload\.[a-z0-9.-]+$/i,
  /(?:^|\.)voe\.[a-z0-9.-]+$/i,
  /(?:^|\.)mp4upload\.[a-z0-9.-]+$/i,
  /(?:^|\.)filemoon\.[a-z0-9.-]+$/i,
  /(?:^|\.)(?:doodstream|dood|d000d|ds2play)\.[a-z0-9.-]+$/i,
];

const HTML_NOT_MEDIA_ERROR_MESSAGE =
  'Bu adres doğrudan medya dosyası değil, HTML web sayfası döndürdü';

function createHtmlNotMediaError() {
  const err = new Error(HTML_NOT_MEDIA_ERROR_MESSAGE);
  err.isHtmlPageNotMedia = true;
  return err;
}

function sanitizePlaylistFolderName(rawName = '') {
  const cleaned = String(rawName || '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim();
  if (!cleaned) return 'Oynatma Listesi';
  return cleaned.length > 100 ? cleaned.slice(0, 100).replace(/[. ]+$/g, '').trim() : cleaned;
}

function formatPlaylistDuration(seconds) {
  const secNum = Number(seconds);
  if (!Number.isFinite(secNum) || secNum <= 0) return '';
  const total = Math.round(secNum);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function extractYoutubePlaylistId(raw = '') {
  const str = String(raw || '').trim();
  if (!str) return '';
  try {
    const u = new URL(str);
    const listParam = u.searchParams.get('list');
    if (listParam && /^[\w-]{2,120}$/.test(listParam.trim())) {
      return listParam.trim();
    }
  } catch {
    // URL değilse doğrudan playlist kimliği olabilir
    if (/^(?:PL|OLAK5uy_|RD|UU|FL|LL|WL|EL|CL)[\w-]*$/i.test(str) && str.length >= 2 && str.length <= 120) {
      return str;
    }
  }
  return '';
}

function buildPlaylistContextualUrl(rawUrl = '', playlistId = '') {
  const cleanUrl = String(rawUrl || '').trim();
  const cleanListId = String(playlistId || '').trim();
  if (!cleanUrl) return '';
  if (!cleanListId) return cleanUrl;

  let videoId = extractYoutubeVideoIdFromAny(cleanUrl);
  if (!videoId) {
    try {
      const u = new URL(cleanUrl);
      const host = u.hostname.toLowerCase();
      if (
        host === 'youtube.com' ||
        host.endsWith('.youtube.com') ||
        host === 'youtu.be' ||
        host.endsWith('.youtu.be')
      ) {
        const vParam = (u.searchParams.get('v') || '').trim();
        if (vParam && /^[\w-]{3,32}$/.test(vParam)) {
          videoId = vParam;
        }
      }
    } catch {
      // ignore
    }
  }

  if (videoId) {
    return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&list=${encodeURIComponent(cleanListId)}`;
  }
  return cleanUrl;
}

function extractYoutubeVideoIdFromAny(raw = '') {
  const str = String(raw || '').trim();
  if (!str) return '';
  if (/^[A-Za-z0-9_-]{11}$/.test(str)) return str;
  try {
    const u = new URL(str);
    const host = u.hostname.toLowerCase();
    if (host === 'youtu.be' || host.endsWith('.youtu.be')) {
      const id = u.pathname.replace(/^\/+/, '').split('/')[0];
      if (/^[A-Za-z0-9_-]{11}$/.test(id)) return id;
    }
    if (
      host === 'youtube.com' ||
      host.endsWith('.youtube.com') ||
      host.endsWith('youtube-nocookie.com')
    ) {
      const v = u.searchParams.get('v');
      if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
      const pathMatch = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})(?:\/|$)/i);
      if (pathMatch?.[1]) return pathMatch[1];
    }
  } catch {
    // ignore
  }
  return '';
}

function resolvePlaylistEntryUrl(entry = {}, sourceUrl = '', parentIsYoutube = false) {
  if (!entry || typeof entry !== 'object') return '';

  const rawId = typeof entry.id === 'string' ? entry.id.trim() : '';
  const rawUrlField = typeof entry.url === 'string' ? entry.url.trim() : '';
  const ieKey = String(entry.ie_key || entry.extractor_key || '').toLowerCase();

  let sourceIsYoutube = Boolean(parentIsYoutube);
  if (!sourceIsYoutube && sourceUrl) {
    try {
      const parsedSource = new URL(sourceUrl);
      const h = parsedSource.hostname.toLowerCase();
      sourceIsYoutube =
        h === 'youtube.com' ||
        h.endsWith('.youtube.com') ||
        h === 'youtu.be' ||
        h.endsWith('.youtu.be');
    } catch {
      // ignore
    }
  }

  // YouTube girdilerinde başlık genel ("Video 45", "[Private video]" vb.) olsa bile gerçek watch?v=<id> adresini koru
  if (ieKey.includes('youtube') || sourceIsYoutube) {
    const ytId =
      extractYoutubeVideoIdFromAny(rawId) ||
      extractYoutubeVideoIdFromAny(entry.webpage_url) ||
      extractYoutubeVideoIdFromAny(rawUrlField) ||
      extractYoutubeVideoIdFromAny(entry.original_url) ||
      (rawId && /^[\w-]{6,20}$/.test(rawId) ? rawId : '') ||
      (rawUrlField && /^[\w-]{6,20}$/.test(rawUrlField) ? rawUrlField : '');

    if (ytId) {
      return `https://www.youtube.com/watch?v=${ytId}`;
    }
  }

  const directCandidates = [entry.webpage_url, entry.url, entry.original_url];
  for (const cand of directCandidates) {
    if (typeof cand === 'string' && /^https?:\/\//i.test(cand.trim())) {
      const cleanCand = cand.trim();
      const ytId = extractYoutubeVideoIdFromAny(cleanCand);
      if (ytId) {
        return `https://www.youtube.com/watch?v=${ytId}`;
      }
      return cleanCand;
    }
  }

  if (/^[A-Za-z0-9_-]{11}$/.test(rawId) && !sourceUrl) {
    return `https://www.youtube.com/watch?v=${rawId}`;
  }

  if (rawUrlField && sourceUrl) {
    try {
      return new URL(rawUrlField, sourceUrl).toString();
    } catch {
      // ignore
    }
  }

  return '';
}

function parseFlatPlaylistJson(rawJson = '', sourceUrl = '') {
  let parsed;
  try {
    parsed = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
  } catch {
    throw new Error('Oynatma listesi JSON verisi ayrıştırılamadı.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Oynatma listesi bilgisi boş döndü.');
  }

  const parentExtractor = String(
    parsed.extractor_key || parsed.extractor || parsed.webpage_url || sourceUrl || ''
  ).toLowerCase();
  const parentIsYoutube =
    parentExtractor.includes('youtube') || parentExtractor.includes('youtu.be');

  const rawEntries = Array.isArray(parsed.entries)
    ? parsed.entries
    : parsed.id || parsed.url || parsed.webpage_url
      ? [parsed]
      : [];

  // İç içe sekme/kanal listeleri varsa (entries içinde entries) düzleştir
  const flattened = [];
  for (const item of rawEntries) {
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item.entries) && item.entries.length > 0) {
      for (const sub of item.entries) {
        if (sub && typeof sub === 'object') flattened.push(sub);
      }
    } else {
      flattened.push(item);
    }
  }

  const entries = [];
  for (const item of flattened) {
    const rawTitle = String(item.title || '').trim();
    // Yalnızca silinmiş ([Deleted video] / [Silinmiş video]) olanları ele;
    // "Video 45" gibi genel başlıklı veya [Private video] kayıtların gerçek watch?v=<id> bağlantısını koru!
    if (/^\[(?:deleted video|silinmiş video)\]$/i.test(rawTitle)) {
      continue;
    }

    const resolvedUrl = resolvePlaylistEntryUrl(item, sourceUrl, parentIsYoutube);
    if (!resolvedUrl) continue;

    const idx = entries.length + 1;
    const extractedId = extractYoutubeVideoIdFromAny(resolvedUrl);
    const duration =
      typeof item.duration === 'number' && Number.isFinite(item.duration) && item.duration > 0
        ? Math.round(item.duration)
        : null;
    const durationText =
      (typeof item.duration_string === 'string' && item.duration_string.trim()) ||
      formatPlaylistDuration(duration);
    const thumb =
      item.thumbnail ||
      (Array.isArray(item.thumbnails) && item.thumbnails.length > 0
        ? item.thumbnails[item.thumbnails.length - 1]?.url || item.thumbnails[0]?.url
        : null) ||
      null;

    entries.push({
      index: idx,
      id: String(item.id || extractedId || `item_${idx}`),
      title: (rawTitle || `Video ${idx}`).replace(/[\r\n]+/g, ' ').trim(),
      duration,
      durationText: durationText || '',
      url: resolvedUrl,
      thumbnail: thumb,
    });
  }

  const rawPlaylistTitle =
    parsed.title ||
    parsed.playlist_title ||
    parsed.channel ||
    parsed.uploader ||
    'Oynatma Listesi';
  const playlistTitle = String(rawPlaylistTitle).replace(/[\r\n]+/g, ' ').trim() || 'Oynatma Listesi';

  const resolvedPlaylistId =
    extractYoutubePlaylistId(sourceUrl) ||
    extractYoutubePlaylistId(parsed.webpage_url) ||
    extractYoutubePlaylistId(parsed.original_url) ||
    (Array.isArray(parsed.entries) &&
    typeof parsed.id === 'string' &&
    /^[\w-]{2,120}$/.test(parsed.id.trim())
      ? parsed.id.trim()
      : '');

  return {
    playlistId: resolvedPlaylistId || null,
    playlistTitle,
    sanitizedFolderName: sanitizePlaylistFolderName(playlistTitle),
    uploader: parsed.uploader || parsed.channel || null,
    webpageUrl: parsed.webpage_url || sourceUrl || '',
    totalCount: entries.length,
    entries,
  };
}

function decodeBasicHtmlEntities(raw = '') {
  return String(raw || '')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : _m;
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : _m;
    });
}

function isCloudflareOrBotBlockTitle(text = '') {
  const lower = String(text || '').toLowerCase().trim();
  if (!lower) return false;
  return (
    lower.includes('just a moment') ||
    lower.includes('bir dakika lütfen') ||
    lower.includes('checking your browser') ||
    lower.includes('attention required') ||
    lower.includes('cloudflare') ||
    lower.includes('ddos-guard') ||
    lower.includes('enable javascript and cookies') ||
    lower.includes('please wait... | cloudflare') ||
    lower.includes('access denied') ||
    lower.includes('security check')
  );
}

function sanitizeResolvedEpisodeTitle(rawTitle = '', fallbackUrl = '') {
  const cleanTitle = String(rawTitle || '')
    .replace(/\s*[-|–—]\s*(?:Türkçe\s+Altyazılı\s+)?(?:Full\s+HD\s+|HD\s+)?(?:İzle|Izle|Watch|Online).*$/i, '')
    .replace(/\s+(?:Türkçe\s+Altyazılı\s+)?(?:Full\s+HD\s+|HD\s+|1080p\s+|720p\s+)?(?:İzle|Izle)\s*$/i, '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleanTitle && cleanTitle.toLowerCase() !== 'video' && !isCloudflareOrBotBlockTitle(cleanTitle)) {
    return cleanTitle;
  }

  if (fallbackUrl) {
    try {
      const u = new URL(String(fallbackUrl));
      const cleanPath = u.pathname.replace(/\/+$/, '');
      const seg = decodeURIComponent(cleanPath.split('/').pop() || '')
        .replace(/\.(?:html?|php|aspx?|jsp)$/i, '')
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
        .trim();
      if (seg) return seg;
    } catch {
      // ignore
    }
  }

  return 'video';
}

const IGNORED_MEDIA_SEGMENT_OR_ASSET_RE =
  /\.(?:ts|m4s|m4f|aac|vtt|srt|ass|ssa|key|png|jpe?g|gif|webp|svg|ico|bmp|avif|css|js|mjs|woff2?|ttf|eot|otf|map|wasm)(?:$|[?#])/i;

const IGNORED_MEDIA_HOST_OR_PATH_RE =
  /(?:doubleclick\.net|googlesyndication\.com|googletagmanager\.com|google-analytics\.com|challenges\.cloudflare\.com|recaptcha\/|hcaptcha\.com|facebook\.com\/plugins|\/(?:analytics|telemetry|ads?|vast|vpaid|preroll|pre-roll|beacon)\b|\/(?:blank|empty|1x1)\.mp4(?:$|[?#])|\/seg[-_]?\d+\.|\/fragment[-_]?\d+\.)/i;

/**
 * Gizli Chromium tarayıcısı ağ katmanından yakalanan istek URL'sinin gerçek bir medya akışı
 * (.m3u8, .mpd veya .mp4/.mkv/.webm video) olup olmadığını doğrular; .ts/.m4s segmentlerini ve reklam/izleyici isteklerini eler.
 */
function isCapturedMediaStreamUrl(rawUrl = '') {
  const clean = String(rawUrl || '').trim();
  if (!clean) return { matched: false, kind: null, isManifest: false };
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { matched: false, kind: null, isManifest: false };
    }
  } catch {
    return { matched: false, kind: null, isManifest: false };
  }

  if (IGNORED_MEDIA_SEGMENT_OR_ASSET_RE.test(clean) || IGNORED_MEDIA_HOST_OR_PATH_RE.test(clean)) {
    return { matched: false, kind: null, isManifest: false };
  }

  const lower = clean.toLowerCase();
  if (/\.m3u8(?:$|[?#])/i.test(lower) || /\/cdn\/manifest\//i.test(lower) || /\/m3u8(?:\/|$|[?&.])/i.test(lower)) {
    return { matched: true, kind: 'HLS', isManifest: true };
  }
  if (/\.mpd(?:$|[?#])/i.test(lower)) {
    return { matched: true, kind: 'DASH', isManifest: true };
  }
  if (/\.(?:mp4|m4v|mkv|webm)(?:$|[?#])/i.test(lower)) {
    return { matched: true, kind: 'MP4', isManifest: false };
  }
  if (isRawM3u8OrManifestUrl(clean)) {
    return { matched: true, kind: 'HLS', isManifest: true };
  }

  return { matched: false, kind: null, isManifest: false };
}

function extractHtmlPageTitle(htmlText = '') {
  const html = String(htmlText || '');
  if (!html) return '';

  const ogMatch =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);

  const raw = decodeBasicHtmlEntities(ogMatch?.[1] || titleMatch?.[1] || '')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*[-|–—]\s*(?:Türkçe\s+Altyazılı\s+)?(?:Full\s+HD\s+|HD\s+)?(?:İzle|Izle|Watch|Online).*$/i, '')
    .replace(/\s+(?:Türkçe\s+Altyazılı\s+)?(?:Full\s+HD\s+|HD\s+|1080p\s+|720p\s+)?(?:İzle|Izle)\s*$/i, '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .trim();

  if (isCloudflareOrBotBlockTitle(raw)) return '';
  return raw;
}

const IGNORED_IFRAME_HOST_PATTERNS = [
  /googletagmanager\.com/i,
  /doubleclick\.net/i,
  /googlesyndication\.com/i,
  /facebook\.com\/plugins/i,
  /disqus\.com/i,
  /recaptcha\/|hcaptcha\.com|challenges\.cloudflare\.com/i,
  /twitter\.com\/widgets/i,
];

function resolveCandidateHttpUrl(rawCandidate = '', basePageUrl = '') {
  let cleaned = decodeBasicHtmlEntities(String(rawCandidate || '').trim())
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/^['"`]+|['"`]+$/g, '')
    .trim();

  if (!cleaned || /^(?:javascript:|data:|mailto:|tel:|about:|blob:|#)/i.test(cleaned)) {
    return '';
  }

  try {
    const resolved = basePageUrl ? new URL(cleaned, basePageUrl) : new URL(cleaned);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return '';
    return resolved.toString();
  } catch {
    return '';
  }
}

/**
 * Sayfa HTML kaynağından <video>, <source>, <iframe> ve satır içi oynatıcı betiklerindeki
 * doğrudan medya (.m3u8 / .mpd / .mp4 / .webm / .mkv) ve gömülü player (sibnet, ok.ru, vk,
 * dailymotion, vidmoly, mp4upload, filemoon, doodstream vb.) bağlantılarını öncelik sırasıyla çıkarır.
 */
function extractMediaCandidatesFromHtml(htmlText = '', basePageUrl = '') {
  const html = String(htmlText || '');
  if (!html) return [];

  const directTagMedia = [];
  const inlineMedia = [];
  const knownPlayers = [];
  const genericIframes = [];
  const seen = new Set();

  const pushUnique = (bucket, rawUrl, kind) => {
    const fullUrl = resolveCandidateHttpUrl(rawUrl, basePageUrl);
    if (!fullUrl) return;
    const normalized =
      kind === 'known_player' ? normalizeEmbedFrameUrl(fullUrl) || fullUrl : fullUrl;
    if (seen.has(normalized) || seen.has(fullUrl)) return;
    seen.add(normalized);
    seen.add(fullUrl);
    bucket.push({
      url: normalized,
      rawUrl: fullUrl,
      kind,
      referer: basePageUrl || fullUrl,
    });
  };

  // 1) <video> ve <source> etiketleri (src, data-src, data-video)
  const mediaTagRegex = /<(?:video|source)\b[^>]*>/gi;
  let tagMatch;
  while ((tagMatch = mediaTagRegex.exec(html)) !== null) {
    const tagStr = tagMatch[0];
    const attrRegex = /\b(?:src|data-src|data-video|data-mpegurl)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>"']+))/gi;
    let attrMatch;
    while ((attrMatch = attrRegex.exec(tagStr)) !== null) {
      const val = attrMatch[1] || attrMatch[2] || attrMatch[3] || '';
      if (val) pushUnique(directTagMedia, val, 'direct_tag');
    }
  }

  // 2) <iframe> etiketleri (src, data-src, data-lazy-src, data-litespeed-src, data-iframe)
  const iframeTagRegex = /<iframe\b[^>]*>/gi;
  while ((tagMatch = iframeTagRegex.exec(html)) !== null) {
    const tagStr = tagMatch[0];
    const attrRegex =
      /\b(?:src|data-src|data-lazy-src|data-litespeed-src|data-iframe|data-embed)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>"']+))/gi;
    let attrMatch;
    while ((attrMatch = attrRegex.exec(tagStr)) !== null) {
      const val = attrMatch[1] || attrMatch[2] || attrMatch[3] || '';
      const resolved = resolveCandidateHttpUrl(val, basePageUrl);
      if (!resolved) continue;
      if (IGNORED_IFRAME_HOST_PATTERNS.some((re) => re.test(resolved))) continue;
      if (/\.(?:m3u8|mpd|mp4|webm|mkv)(?:$|[?#])/i.test(resolved)) {
        pushUnique(directTagMedia, resolved, 'direct_tag');
      } else if (isKnownVideoEmbedHost(resolved) || identifyStreamKind(resolved) === 'YOUTUBE') {
        pushUnique(knownPlayers, resolved, 'known_player');
      } else {
        pushUnique(genericIframes, resolved, 'generic_iframe');
      }
    }
  }

  // 3) Satır içi oynatıcı yapılandırmaları (JWPlayer, PlayerJS, Plyr, Sibnet, Vidmoly, MP4Upload, Filemoon, Doodstream)
  const unescapedHtml = html.replace(/\\\//g, '/').replace(/\\u0026/gi, '&');

  // 3a) Göreli veya mutlak yapılandırma alanları: file: "...", src: "...", videoUrl: "...", hls: "..."
  const configFieldRegex =
    /(?:["']?(?:file|source|video_url|videoUrl|hls|hlsUrl|mp4|streamUrl|embed_url|iframe_url)["']?\s*:\s*|player\.src\s*\(\s*(?:\[\s*\{\s*src\s*:\s*)?)(["'])(.*?)\1/gi;
  let cfgMatch;
  while ((cfgMatch = configFieldRegex.exec(unescapedHtml)) !== null) {
    const candidateVal = (cfgMatch[2] || '').trim();
    if (!candidateVal) continue;
    const resolved = resolveCandidateHttpUrl(candidateVal, basePageUrl);
    if (!resolved) continue;
    if (/\.(?:m3u8|mpd|mp4|webm|mkv)(?:$|[?#])/i.test(resolved) || isRawM3u8OrManifestUrl(resolved)) {
      if (!/\.(?:ts|m4s|vtt|srt|jpg|png|gif|css|js)(?:$|[?#])/i.test(resolved)) {
        pushUnique(inlineMedia, resolved, 'inline_media');
      }
    } else if (isKnownVideoEmbedHost(resolved)) {
      pushUnique(knownPlayers, resolved, 'known_player');
    }
  }

  // 3b) Metin içindeki doğrudan mutlak HTTP/HTTPS veya // protokol-göreli .m3u8 / .mpd / .mp4 ve bilinen player adresleri
  const rawUrlRegex = /(?:https?:)?\/\/[^\s"'<>`\\)]+/gi;
  let urlMatch;
  while ((urlMatch = rawUrlRegex.exec(unescapedHtml)) !== null) {
    const rawFound = urlMatch[0].replace(/[,.;:!?]+$/g, '');
    const resolved = resolveCandidateHttpUrl(rawFound, basePageUrl);
    if (!resolved) continue;
    if (IGNORED_IFRAME_HOST_PATTERNS.some((re) => re.test(resolved))) continue;

    if (/\.(?:m3u8|mpd|mp4|webm|mkv)(?:$|[?#])/i.test(resolved)) {
      if (!/\.(?:ts|m4s|vtt|srt)(?:$|[?#])/i.test(resolved)) {
        pushUnique(inlineMedia, resolved, 'inline_media');
      }
    } else if (isKnownVideoEmbedHost(resolved)) {
      pushUnique(knownPlayers, resolved, 'known_player');
    }
  }

  // .m3u8 / .mpd akışlarını .mp4'ten önce sırala (master playlist tam kalite seçimi sunar)
  const sortMediaFirst = (arr) =>
    [...arr].sort((a, b) => {
      const aHls = /\.(?:m3u8|mpd)(?:$|[?#])/i.test(a.url) ? 1 : 0;
      const bHls = /\.(?:m3u8|mpd)(?:$|[?#])/i.test(b.url) ? 1 : 0;
      return bHls - aHls;
    });

  return [
    ...sortMediaFirst(directTagMedia),
    ...sortMediaFirst(inlineMedia),
    ...knownPlayers,
    ...genericIframes,
  ];
}

function isKnownVideoEmbedHost(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.toLowerCase();
    const pathLower = u.pathname.toLowerCase();

    // Google Drive / Docs için yalnızca /file/ medya sayfalarını oynatıcı kabul et
    if (host === 'drive.google.com' || host === 'docs.google.com') {
      return pathLower.startsWith('/file/');
    }

    if (KNOWN_VIDEO_EMBED_HOSTS.some((d) => host === d || host.endsWith(`.${d}`))) {
      return true;
    }

    return KNOWN_VIDEO_EMBED_HOST_PREFIXES.some((re) => re.test(host));
  } catch {
    return false;
  }
}

/**
 * URL .m3u8 / .mpd uzantısı taşımadığı halde (ör. master.txt, playlist.txt, uzantısız /hls/ yolu)
 * HLS olarak tespit edilen maskelenmiş akışları belirler.
 */
function isMaskedNonM3u8HlsUrl(rawUrl = '', explicitStreamType = '') {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  if (identifyStreamKind(rawUrl, explicitStreamType) !== 'HLS') return false;
  if (isKnownVideoEmbedHost(rawUrl)) return false;

  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const lowerPath = u.pathname.toLowerCase();
    if (lowerPath.endsWith('.m3u8') || lowerPath.endsWith('.mpd')) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function formatRejectedByteSize(bytes) {
  const n = Number.isFinite(bytes) && bytes >= 0 ? Math.floor(bytes) : 0;
  if (n < 1024) return `${n} B`;
  return `${(n / 1024).toFixed(1)} KB`;
}

function createRejectedStreamError(byteLength) {
  const err = new Error(
    `Sunucu video akışını reddetti (${formatRejectedByteSize(byteLength)} boş/engelli yanıt alındı)`
  );
  err.isRejectedStreamPayload = true;
  return err;
}

function hasValidMediaContainerSignature(headerBuf) {
  if (!Buffer.isBuffer(headerBuf) || headerBuf.length < 4) return false;

  const asciiStart = headerBuf
    .subarray(0, Math.min(64, headerBuf.length))
    .toString('utf-8')
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();

  // Metin tabanlı hata yanıtlarını veya ham playlist/HTML metinlerini kesinlikle reddet
  if (
    asciiStart.startsWith('access denied') ||
    asciiStart.startsWith('403 ') ||
    asciiStart.startsWith('404 ') ||
    asciiStart.startsWith('error') ||
    asciiStart.startsWith('<html') ||
    asciiStart.startsWith('<!doctype') ||
    asciiStart.startsWith('#extm3u') ||
    asciiStart.startsWith('{"error"')
  ) {
    return false;
  }

  // ISO BMFF (MP4 / M4A / MOV): 4..8 aralığında ftyp / moov / mdat / free / wide / styp kutusu
  if (headerBuf.length >= 8) {
    const boxType = headerBuf.subarray(4, 8).toString('ascii');
    if (['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide', 'styp'].includes(boxType)) {
      return true;
    }
  }

  // Matroska / WebM (EBML): 0x1A 0x45 0xDF 0xA3
  if (
    headerBuf[0] === 0x1a &&
    headerBuf[1] === 0x45 &&
    headerBuf[2] === 0xdf &&
    headerBuf[3] === 0xa3
  ) {
    return true;
  }

  // MPEG-TS: 0x47 senkron baytı
  if (headerBuf[0] === 0x47 && (headerBuf.length < 189 || headerBuf[188] === 0x47)) {
    return true;
  }

  // MP3: ID3 etiketi veya MPEG ses çerçevesi senkronizasyonu
  if (headerBuf.subarray(0, 3).toString('ascii') === 'ID3') {
    return true;
  }
  if (headerBuf[0] === 0xff && (headerBuf[1] & 0xe0) === 0xe0) {
    return true;
  }

  // Ogg / FLV / RIFF (AVI, WAV)
  const magic4 = headerBuf.subarray(0, 4).toString('ascii');
  if (magic4 === 'OggS' || magic4 === 'RIFF' || magic4.startsWith('FLV')) {
    return true;
  }

  return false;
}

/**
 * Tamamlanan akış çıktısının sahte/engelli (ör. 14 B Access Denied veya .unknown_video) olmadığını doğrular.
 * Geçersizse dosyayı siler ve kullanıcıya gösterilecek anlamlı hatayı döndürür.
 */
function validateStreamOutputFile(filePath, minBytes = MIN_VALID_STREAM_BYTES) {
  if (!filePath || !fs.existsSync(filePath)) {
    return {
      valid: false,
      size: 0,
      error: createRejectedStreamError(0),
    };
  }

  const stat = fs.statSync(filePath);
  const size = stat.size;
  const lowerName = path.basename(filePath).toLowerCase();
  const invalidExt =
    lowerName.endsWith('.unknown_video') ||
    lowerName.endsWith('.txt') ||
    lowerName.endsWith('.html') ||
    lowerName.endsWith('.htm') ||
    lowerName.endsWith('.m3u8') ||
    lowerName.endsWith('.mpd');

  let headerBuf = Buffer.alloc(0);
  if (size > 0) {
    const fd = fs.openSync(filePath, 'r');
    try {
      const toRead = Math.min(256, size);
      headerBuf = Buffer.alloc(toRead);
      fs.readSync(fd, headerBuf, 0, toRead, 0);
    } finally {
      fs.closeSync(fd);
    }
  }

  const validSignature = hasValidMediaContainerSignature(headerBuf);
  if (invalidExt || size < minBytes || !validSignature) {
    safeDeleteFile(filePath);
    return {
      valid: false,
      size,
      error: createRejectedStreamError(size),
    };
  }

  return {
    valid: true,
    size,
    error: null,
  };
}

/**
 * #EXTM3U manifestosu içindeki göreli segment, alt-playlist, #EXT-X-MEDIA:TYPE=AUDIO URI="..."
 * ve şifreleme anahtarı adreslerini kaynak manifest URL'sine göre tam (mutlak) HTTP/HTTPS adreslerine dönüştürür.
 */
function rewriteM3u8ToAbsoluteUrls(rawM3u8Text = '', baseManifestUrl = '') {
  const cleanText = String(rawM3u8Text || '').replace(/^\uFEFF/, '');
  const hasExternalAudioMedia = /#EXT-X-MEDIA:[^\r\n]*TYPE=AUDIO[^\r\n]*URI=/i.test(cleanText);
  const resolveRef = (ref) => {
    const trimmed = String(ref || '').trim();
    if (!trimmed) return trimmed;
    if (/^(?:https?:|file:|data:)/i.test(trimmed)) return trimmed;
    try {
      return new URL(trimmed, baseManifestUrl).toString();
    } catch {
      return trimmed;
    }
  };

  const outLines = cleanText.split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('#')) {
      let updatedTag = trimmed.replace(/URI=(?:"([^"]+)"|'([^']+)'|([^,\s]+))/gi, (_m, dq, sq, bare) => {
        const uriVal = dq ?? sq ?? bare ?? '';
        return `URI="${resolveRef(uriVal)}"`;
      });

      // Ayrık #EXT-X-MEDIA:TYPE=AUDIO içeren ancak #EXT-X-STREAM-INF satırında CODECS belirtmeyen
      // HLS sunucularında yt-dlp + --audio-multistreams FFmpeg "-map 0:a:0" hatasını önlemek için CODECS ekle
      if (
        hasExternalAudioMedia &&
        updatedTag.startsWith('#EXT-X-STREAM-INF:') &&
        /\bAUDIO=/i.test(updatedTag) &&
        !/\bCODECS=/i.test(updatedTag)
      ) {
        updatedTag = `${updatedTag},CODECS="avc1.640028"`;
      }

      return updatedTag;
    }
    return resolveRef(trimmed);
  });

  return `${outLines.join('\n')}\n`;
}

/**
 * ffmpeg -i "<outputFile>" çıktısından dosyadaki Video: ve Audio: akışlarını ayrıştırır.
 */
function parseFfmpegMediaStreams(rawOutput = '') {
  const lines = String(rawOutput || '').split(/\r?\n/);
  let videoCount = 0;
  let audioCount = 0;

  for (const line of lines) {
    if (!/Stream\s+#\d+:\d+/i.test(line)) continue;
    if (/:\s*Video:\s*(?!none\b)/i.test(line) && !/\(attached pic\)/i.test(line)) {
      videoCount += 1;
    } else if (/:\s*Audio:\s*(?!none\b)/i.test(line)) {
      audioCount += 1;
    }
  }

  return {
    hasVideo: videoCount > 0,
    hasAudio: audioCount > 0,
    videoCount,
    audioCount,
  };
}

/**
 * İndirilen medya dosyasını ffmpeg -i ile inceleyerek Video: ve Audio: izlerinin varlığını doğrular.
 */
function probeMediaTracksWithFfmpeg(ffmpegPath, filePath, timeoutMs = 10000) {
  return new Promise((resolve) => {
    if (!ffmpegPath || !filePath || !fs.existsSync(filePath)) {
      return resolve({ hasVideo: false, hasAudio: true, videoCount: 0, audioCount: 0, skipped: true });
    }

    let settled = false;
    let output = '';
    let proc;

    try {
      proc = spawnBinary(ffmpegPath, ['-hide_banner', '-i', filePath]);
    } catch {
      return resolve({ hasVideo: false, hasAudio: true, videoCount: 0, audioCount: 0, skipped: true });
    }

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        killProcessTree(proc);
        resolve({ hasVideo: false, hasAudio: true, videoCount: 0, audioCount: 0, skipped: true });
      }
    }, timeoutMs);

    proc.stdout.on('data', (d) => {
      output += d.toString('utf-8');
    });
    proc.stderr.on('data', (d) => {
      output += d.toString('utf-8');
    });

    proc.on('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ hasVideo: false, hasAudio: true, videoCount: 0, audioCount: 0, skipped: true });
    });

    proc.on('close', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const parsed = parseFfmpegMediaStreams(output);
      resolve({ ...parsed, skipped: false });
    });
  });
}

/**
 * Gömülü oynatıcı iframe veya Referer adreslerini (ör. Dailymotion /player/xhojl.html?video=<ID>, /embed/video/<ID>)
 * yt-dlp'nin doğrudan desteklediği standart https://www.dailymotion.com/video/<ID> adresine dönüştürür.
 */
function normalizeEmbedFrameUrl(rawFrameUrl) {
  if (!rawFrameUrl || typeof rawFrameUrl !== 'string') return '';
  try {
    const u = new URL(rawFrameUrl.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    const host = u.hostname.toLowerCase();

    if (host === 'dailymotion.com' || host.endsWith('.dailymotion.com')) {
      // 1) geo.dailymotion.com/player.html?video=<ID> veya /player/<playerId>.html?video=<ID>
      const videoParam = (u.searchParams.get('video') || '').trim();
      if (videoParam && /^[\w-]+$/.test(videoParam)) {
        return `https://www.dailymotion.com/video/${videoParam}`;
      }
      // 2) dailymotion.com/embed/video/<ID> veya /video/<ID> (manifest yolları hariç)
      if (!u.pathname.toLowerCase().includes('/cdn/manifest/')) {
        const pathMatch = u.pathname.match(/\/(?:embed\/)?video\/([\w-]+)/i);
        if (pathMatch && pathMatch[1]) {
          return `https://www.dailymotion.com/video/${pathMatch[1]}`;
        }
      }
    }

    // docs.google.com/file/d/<ID>/preview -> drive.google.com/file/d/<ID>/view dönüşümü
    if (host === 'docs.google.com' || host === 'drive.google.com') {
      const driveMatch = u.pathname.match(/^\/file\/d\/([\w-]+)(?:\/|$)/i);
      if (driveMatch && driveMatch[1]) {
        return `https://drive.google.com/file/d/${driveMatch[1]}/view`;
      }
    }

    return u.toString();
  } catch {
    return '';
  }
}

function formatErrorWithLastUrl(err, lastUrl) {
  const baseMsg = String(err?.message || err || 'Akış hatası');
  if (err?.isRejectedStreamPayload || baseMsg.startsWith('Sunucu video akışını reddetti')) {
    return err instanceof Error ? err : new Error(baseMsg);
  }
  if (!lastUrl || baseMsg.includes(lastUrl)) {
    return new Error(baseMsg);
  }
  return new Error(`${baseMsg} (Son denenen hedef: ${lastUrl})`);
}

/**
 * yt-dlp --list-impersonate-targets çıktısını ayrıştırarak aktif (unavailable olmayan)
 * Chrome veya diğer tarayıcı taklit hedeflerini tespit eder.
 */
function parseImpersonateTargetsOutput(rawOutput = '') {
  const lines = String(rawOutput || '').split(/\r?\n/);
  const chromeTargets = [];
  const otherTargets = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('[') || line.startsWith('Client') || line.startsWith('---')) {
      continue;
    }
    if (/\(unavailable\)/i.test(line)) {
      continue;
    }
    // Örn: "Chrome-152      Windows-10   curl_cffi"
    const cols = line.split(/\s+/);
    if (cols.length < 2) continue;
    const clientCol = cols[0];
    if (/^chrome(?:-[\d.]+)?$/i.test(clientCol)) {
      chromeTargets.push(clientCol);
    } else if (/^(?:edge|safari|firefox)(?:-[\d.]+)?$/i.test(clientCol)) {
      otherTargets.push(clientCol);
    }
  }

  if (chromeTargets.length > 0) {
    return {
      supported: true,
      preferredTarget: 'chrome',
      chromeTargets,
    };
  }

  if (otherTargets.length > 0) {
    const fallbackBase = otherTargets[0].split('-')[0].toLowerCase();
    return {
      supported: true,
      preferredTarget: fallbackBase,
      chromeTargets: [],
    };
  }

  return {
    supported: false,
    preferredTarget: null,
    chromeTargets: [],
  };
}

/**
 * yt-dlp stderr çıktısından WARNING: ve Deprecated Feature: uyarılarını ayıklar;
 * yalnızca gerçek ERROR: satırlarını döndürür.
 */
function extractYtDlpErrorMessage(stderrInput, fallbackCode = 1) {
  const lines = Array.isArray(stderrInput)
    ? stderrInput
    : String(stderrInput || '').split(/\r?\n/);

  const trimmedLines = lines.map((l) => l.trim()).filter(Boolean);
  const errorLines = trimmedLines.filter((l) => /^ERROR:\s*/i.test(l));
  if (errorLines.length > 0) {
    return errorLines.join('\n');
  }

  const nonWarningLines = trimmedLines.filter(
    (l) => !/^WARNING:\s*/i.test(l) && !/^Deprecated Feature:/i.test(l)
  );
  if (nonWarningLines.length > 0) {
    return nonWarningLines[nonWarningLines.length - 1];
  }

  return `yt-dlp işlem hatası (kod: ${fallbackCode})`;
}

function isIpOrLocalhost(domainStr) {
  const clean = String(domainStr || '').replace(/^\.+/, '').toLowerCase();
  if (!clean) return false;
  if (clean === 'localhost' || clean.includes(':')) return true;
  return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(clean);
}

function formatNetscapeCookieLine({ domain, hostOnly = false, path: cookiePath = '/', secure = true, expirationDate = 0, name, value }) {
  const cleanName = String(name || '').replace(/[\t\r\n]/g, '').trim();
  const cleanDomainRaw = String(domain || '').replace(/[\t\r\n]/g, '').trim();
  if (!cleanName || !cleanDomainRaw) return null;

  let netscapeDomain;
  let includeSubdomains;

  if (isIpOrLocalhost(cleanDomainRaw)) {
    netscapeDomain = cleanDomainRaw.replace(/^\.+/, '');
    includeSubdomains = 'FALSE';
  } else if (cleanDomainRaw.startsWith('.')) {
    netscapeDomain = cleanDomainRaw;
    includeSubdomains = 'TRUE';
  } else if (hostOnly) {
    netscapeDomain = cleanDomainRaw;
    includeSubdomains = 'FALSE';
  } else {
    netscapeDomain = `.${cleanDomainRaw}`;
    includeSubdomains = 'TRUE';
  }

  const cleanPath =
    cookiePath && String(cookiePath).startsWith('/')
      ? String(cookiePath).replace(/[\t\r\n]/g, '').trim()
      : '/';
  const secureFlag = secure ? 'TRUE' : 'FALSE';
  const expiresVal =
    Number.isFinite(expirationDate) && expirationDate > 0 ? Math.floor(expirationDate) : 0;
  const cleanValue = String(value ?? '').replace(/[\t\r\n]/g, '');

  return `${netscapeDomain}\t${includeSubdomains}\t${cleanPath}\t${secureFlag}\t${expiresVal}\t${cleanName}\t${cleanValue}`;
}

function parseRawCookieHeaderPairs(rawCookieStr) {
  if (!rawCookieStr || typeof rawCookieStr !== 'string') return [];
  const pairs = [];
  for (const part of rawCookieStr.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = trimmed.slice(0, eqIdx).trim();
    const value = trimmed.slice(eqIdx + 1).trim();
    if (name) pairs.push({ name, value });
  }
  return pairs;
}

/**
 * Yapılandırılmış cookieItems dizisinden veya ham Cookie string + hedef URL'lerden
 * Netscape HTTP Cookie File içeriği üretir.
 */
function buildNetscapeCookiesContent({ cookieItems = [], rawCookieHeader = '', candidateUrls = [] } = {}) {
  const lines = [];
  const seenKeys = new Set();

  if (Array.isArray(cookieItems) && cookieItems.length > 0) {
    for (const item of cookieItems) {
      if (!item || typeof item !== 'object') continue;
      const line = formatNetscapeCookieLine(item);
      if (line) {
        const dedupe = `${item.domain}|${item.path || '/'}|${item.name}`;
        if (!seenKeys.has(dedupe)) {
          seenKeys.add(dedupe);
          lines.push(line);
        }
      }
    }
  }

  // Yapılandırılmış cookieItems yoksa ama ham Cookie string mevcutsa URL domain'leriyle oluştur
  if (lines.length === 0 && rawCookieHeader) {
    const parsedPairs = parseRawCookieHeaderPairs(rawCookieHeader);
    if (parsedPairs.length > 0) {
      const targetHosts = [];
      const seenHosts = new Set();
      for (const u of candidateUrls) {
        if (!u || typeof u !== 'string') continue;
        try {
          const parsed = new URL(u);
          if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !seenHosts.has(parsed.hostname)) {
            seenHosts.add(parsed.hostname);
            targetHosts.push({
              hostname: parsed.hostname,
              secure: parsed.protocol === 'https:',
            });
            // Google Drive yönlendirmeleri (drive.usercontent.google.com / .google.com) için üst domain çerezlerini de ekle
            if (
              (parsed.hostname === 'drive.google.com' || parsed.hostname === 'docs.google.com') &&
              !seenHosts.has('google.com')
            ) {
              seenHosts.add('google.com');
              targetHosts.push({ hostname: 'google.com', secure: true });
            }
          }
        } catch {
          // ignore
        }
      }

      for (const hostInfo of targetHosts) {
        for (const pair of parsedPairs) {
          const line = formatNetscapeCookieLine({
            domain: hostInfo.hostname,
            hostOnly: false,
            path: '/',
            secure: hostInfo.secure,
            expirationDate: 0,
            name: pair.name,
            value: pair.value,
          });
          if (line) lines.push(line);
        }
      }
    }
  }

  if (lines.length === 0) return null;

  return `# Netscape HTTP Cookie File\n# Generated by TurboIDM\n\n${lines.join('\n')}\n`;
}

function safeDeleteFile(filePath) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore cleanup error
  }
}

function isStreamOrYoutubeUrl(rawUrl = '', explicitStreamType = '') {
  return Boolean(identifyStreamKind(rawUrl, explicitStreamType));
}

function parseUnitMultiplier(unitStr = '') {
  const u = unitStr.trim().toUpperCase();
  if (u === 'KIB' || u === 'KB') return 1024;
  if (u === 'MIB' || u === 'MB') return 1024 ** 2;
  if (u === 'GIB' || u === 'GB') return 1024 ** 3;
  if (u === 'TIB' || u === 'TB') return 1024 ** 4;
  return 1;
}

function parseSizeStringToBytes(str) {
  if (!str) return null;
  const m = String(str).trim().match(/~?([\d.]+)\s*([KMGT]i?B|B)/i);
  if (!m) return null;
  const val = parseFloat(m[1]);
  if (!Number.isFinite(val)) return null;
  return Math.round(val * parseUnitMultiplier(m[2]));
}

function parseEtaStringToSeconds(etaStr) {
  if (!etaStr || etaStr.includes('Unknown') || etaStr.includes('NA')) return null;
  const parts = String(etaStr)
    .trim()
    .split(':')
    .map((n) => parseInt(n, 10));
  if (parts.some((n) => !Number.isFinite(n))) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 1) return parts[0];
  return null;
}

/**
 * yt-dlp stdout satırından ilerleme ve (frag X/Y) segment bilgisini ayrıştırır.
 * Hem özel [TURBO_PROG] şablonunu hem de standart [download] çıktısını destekler.
 */
function parseYtDlpProgressLine(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('[Merger]') || trimmed.startsWith('[ExtractAudio]')) {
    return { merging: true };
  }

  // 1) Özel şablon: [TURBO_PROG]|45.2%|123456|500000|NA|1048576.5|12|9|20
  if (trimmed.includes('[TURBO_PROG]|')) {
    const idx = trimmed.indexOf('[TURBO_PROG]|');
    const parts = trimmed.slice(idx).split('|');
    const pctRaw = parseFloat((parts[1] || '').replace('%', '').trim());
    const dlBytes = parseInt(parts[2], 10);
    const totalExact = parseInt(parts[3], 10);
    const totalEst = parseInt(parts[4], 10);
    const speedRaw = parseFloat(parts[5]);
    const etaRaw = parseInt(parts[6], 10);
    const fragIdxRaw = parseInt(parts[7], 10);
    const fragCntRaw = parseInt(parts[8], 10);

    const totalBytes = Number.isFinite(totalExact) && totalExact > 0
      ? totalExact
      : Number.isFinite(totalEst) && totalEst > 0
      ? totalEst
      : null;

    const fragIndex = Number.isFinite(fragIdxRaw) && fragIdxRaw >= 0 ? fragIdxRaw : null;
    const fragCount = Number.isFinite(fragCntRaw) && fragCntRaw > 0 ? fragCntRaw : null;
    const computedPct =
      Number.isFinite(pctRaw)
        ? Math.min(100, Math.max(0, pctRaw))
        : fragIndex !== null && fragCount !== null
        ? Math.min(100, Math.max(0, (fragIndex / fragCount) * 100))
        : null;

    return {
      percent: computedPct,
      downloadedBytes: Number.isFinite(dlBytes) && dlBytes >= 0 ? dlBytes : null,
      totalBytes,
      speedBps: Number.isFinite(speedRaw) && speedRaw >= 0 ? Math.round(speedRaw) : 0,
      etaSeconds: Number.isFinite(etaRaw) && etaRaw >= 0 ? etaRaw : null,
      fragIndex,
      fragCount,
    };
  }

  // 2) Standart yt-dlp çıktısı: [download]  45.2% of ~50.00MiB at 4.25MiB/s ETA 00:08 (frag 9/20)
  if (trimmed.startsWith('[download]')) {
    const pctMatch = trimmed.match(/([\d.]+)%/);
    const fragMatch = trimmed.match(/\(frag\s+(\d+)\/(\d+)\)/i);
    if (!pctMatch && !fragMatch) return null;

    const fragIndex = fragMatch ? parseInt(fragMatch[1], 10) : null;
    const fragCount = fragMatch ? parseInt(fragMatch[2], 10) : null;
    const percent = pctMatch
      ? Math.min(100, Math.max(0, parseFloat(pctMatch[1])))
      : fragIndex !== null && fragCount > 0
      ? Math.min(100, Math.max(0, (fragIndex / fragCount) * 100))
      : null;

    const ofMatch = trimmed.match(/of\s+(~?[\d.]+\s*[KMGT]?i?B)/i);
    const speedMatch = trimmed.match(/at\s+([\d.]+\s*[KMGT]?i?B)\/s/i);
    const etaMatch = trimmed.match(/ETA\s+([\d:]+)/i);

    const totalBytes = ofMatch ? parseSizeStringToBytes(ofMatch[1]) : null;
    const speedBps = speedMatch ? parseSizeStringToBytes(speedMatch[1]) || 0 : 0;
    const etaSeconds = etaMatch ? parseEtaStringToSeconds(etaMatch[1]) : null;
    const downloadedBytes =
      totalBytes && Number.isFinite(percent) ? Math.round((totalBytes * percent) / 100) : null;

    return {
      percent,
      downloadedBytes,
      totalBytes,
      speedBps,
      etaSeconds,
      fragIndex: Number.isFinite(fragIndex) ? fragIndex : null,
      fragCount: Number.isFinite(fragCount) && fragCount > 0 ? fragCount : null,
    };
  }

  return null;
}

function spawnBinary(binPath, args) {
  if (/\.c?js$/i.test(String(binPath || ''))) {
    return spawn(process.execPath, [binPath, ...args], { windowsHide: true });
  }
  return spawn(binPath, args, { windowsHide: true });
}

function runCommandVersion(binPath, args = ['--version'], timeoutMs = 6000) {
  return new Promise((resolve) => {
    let settled = false;
    let output = '';
    let proc;

    try {
      proc = spawnBinary(binPath, args);
    } catch (err) {
      return resolve({ ok: false, error: err.message });
    }

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          proc.kill();
        } catch {
          // ignore
        }
        resolve({ ok: false, error: 'Zaman aşımı' });
      }
    }, timeoutMs);

    proc.stdout.on('data', (d) => {
      output += d.toString();
    });
    proc.stderr.on('data', (d) => {
      output += d.toString();
    });

    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, error: err.message });
    });

    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const firstLine = output.trim().split(/\r?\n/)[0] || '';
      if (code === 0) {
        resolve({ ok: true, version: firstLine });
      } else {
        resolve({ ok: false, error: firstLine || `Çıkış kodu: ${code}` });
      }
    });
  });
}

function killProcessTree(proc) {
  return new Promise((resolve) => {
    if (!proc || proc.exitCode !== null) return resolve();

    if (process.platform === 'win32' && proc.pid) {
      const killer = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
        windowsHide: true,
      });
      killer.on('close', () => resolve());
      killer.on('error', () => {
        try {
          proc.kill('SIGTERM');
        } catch {
          // ignore
        }
        resolve();
      });
    } else {
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      resolve();
    }
  });
}

/**
 * YouTube, HLS (.m3u8) ve DASH (.mpd) akışlarını yt-dlp + ffmpeg ile analiz eden ve MP4/MP3 olarak indiren motor.
 */
class StreamEngine {
  constructor({
    binDir,
    ytDlpPath,
    ffmpegPath,
    useBrowserCookies = false,
    hiddenBrowserResolver = null,
  } = {}) {
    this.binDir = binDir || path.join(__dirname, '..', '..', 'bin');
    this.customYtDlpPath = ytDlpPath || null;
    this.customFfmpegPath = ffmpegPath || null;
    this.useBrowserCookies = Boolean(useBrowserCookies);
    this.hiddenBrowserResolver =
      typeof hiddenBrowserResolver === 'function' ? hiddenBrowserResolver : null;
    this.resolvedYtDlp = null;
    this.resolvedFfmpeg = null;
    this.impersonateTarget = null;
    this._healthCache = null;
  }

  setHiddenBrowserResolver(resolverFn) {
    this.hiddenBrowserResolver = typeof resolverFn === 'function' ? resolverFn : null;
  }

  hasHiddenBrowserResolver() {
    return typeof this.hiddenBrowserResolver === 'function';
  }

  async resolveMediaWithHiddenBrowser(targetUrl, timeoutMsOrOptions = 25000, extraHeaders = {}) {
    if (typeof this.hiddenBrowserResolver !== 'function') {
      throw new Error('Gizli tarayıcı video çözücüsü bu ortamda tanımlı değil.');
    }
    return this.hiddenBrowserResolver(targetUrl, timeoutMsOrOptions, extraHeaders);
  }

  setUseBrowserCookies(enabled) {
    this.useBrowserCookies = Boolean(enabled);
  }

  _shouldTryBrowserCookies(targetUrl, cookiesFilePath = null, explicitUseBrowserCookies = undefined) {
    const enabled =
      typeof explicitUseBrowserCookies === 'boolean'
        ? explicitUseBrowserCookies
        : Boolean(this.useBrowserCookies);
    if (!enabled) return false;
    if (cookiesFilePath && fs.existsSync(cookiesFilePath)) return false;
    return identifyStreamKind(targetUrl) === 'YOUTUBE';
  }

  async _runWithBrowserCookieFallback(
    targetUrl,
    cookiesFilePath,
    explicitUseBrowserCookies,
    invokeWithBrowser,
    isAborted = () => false
  ) {
    if (!this._shouldTryBrowserCookies(targetUrl, cookiesFilePath, explicitUseBrowserCookies)) {
      try {
        return await invokeWithBrowser(null);
      } catch (err) {
        throw tagAuthOrPrivateError(err);
      }
    }

    let firstErr = null;
    for (const browserName of BROWSER_COOKIE_CANDIDATES) {
      if (isAborted()) {
        return invokeWithBrowser(null);
      }
      try {
        return await invokeWithBrowser(browserName);
      } catch (browserErr) {
        firstErr = browserErr;
      }
    }

    if (isAborted()) {
      return invokeWithBrowser(null);
    }

    // Her iki tarayıcıda da çerez veritabanı kilitli / DPAPI erişilemez / yüklü değilse çerezsiz yedeği dene
    if (isBrowserCookieAccessError(firstErr)) {
      try {
        return await invokeWithBrowser(null);
      } catch (cookielessErr) {
        throw tagAuthOrPrivateError(cookielessErr);
      }
    }

    throw tagAuthOrPrivateError(firstErr);
  }

  _resolveFfmpegCandidate(platform = process.platform, arch = process.arch) {
    if (this.customFfmpegPath && fs.existsSync(this.customFfmpegPath)) {
      return this.customFfmpegPath;
    }

    try {
      // ffmpeg-static paketi mevcutsa (win32 / darwin arm64 & x64 / linux + asar paketlemesi dahil) yolunu al
      let staticPath = require('ffmpeg-static');
      if (staticPath) {
        staticPath = staticPath.replace('app.asar', 'app.asar.unpacked');
        if (fs.existsSync(staticPath)) {
          if (platform !== 'win32') {
            try {
              fs.chmodSync(staticPath, 0o755);
            } catch {
              // salt okunur dizin olabilir
            }
          }
          return staticPath;
        }
      }
    } catch {
      // ffmpeg-static yüklü değilse devam et
    }

    const binName = platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
    const localBin = path.join(this.binDir, binName);
    if (fs.existsSync(localBin)) {
      return localBin;
    }

    for (const dir of getPlatformSearchDirs(platform, arch)) {
      const candidate = path.join(dir, binName);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    return 'ffmpeg';
  }

  _resolveYtDlpCandidate(platform = process.platform, arch = process.arch) {
    if (this.customYtDlpPath && fs.existsSync(this.customYtDlpPath)) {
      return this.customYtDlpPath;
    }

    const binName = platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
    const localCandidates = [path.join(this.binDir, binName)];
    if (platform === 'darwin') {
      localCandidates.push(path.join(this.binDir, 'yt-dlp_macos'));
    }

    for (const localBin of localCandidates) {
      if (fs.existsSync(localBin)) {
        return localBin;
      }
    }

    for (const dir of getPlatformSearchDirs(platform, arch)) {
      const sysCandidate = path.join(dir, binName);
      if (fs.existsSync(sysCandidate)) {
        return sysCandidate;
      }
    }

    return 'yt-dlp';
  }

  async _downloadYtDlpBinary(targetPath) {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });

    // Resmi platform ikilisi: win32 -> yt-dlp.exe, darwin (arm64 & x64 universal) -> yt-dlp_macos
    const assetName = getYtDlpReleaseAssetName(process.platform, process.arch);
    const releaseUrl = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${assetName}`;
    try {
      await this._downloadFileFollowRedirects(releaseUrl, targetPath);
      if (fs.existsSync(targetPath)) {
        if (process.platform !== 'win32') {
          fs.chmodSync(targetPath, 0o755);
        }
        return targetPath;
      }
    } catch {
      // Yedek olarak yt-dlp-wrap dene
    }

    const YTDlpWrapModule = require('yt-dlp-wrap');
    const YTDlpWrap = YTDlpWrapModule.default || YTDlpWrapModule;
    if (YTDlpWrap && typeof YTDlpWrap.downloadFromGithub === 'function') {
      await YTDlpWrap.downloadFromGithub(targetPath);
      if (fs.existsSync(targetPath)) {
        if (process.platform !== 'win32') fs.chmodSync(targetPath, 0o755);
        return targetPath;
      }
    }

    throw new Error('Resmi yt-dlp ikilisi indirilemedi.');
  }

  async _detectImpersonateSupport(binPath, timeoutMs = 8000) {
    return new Promise((resolve) => {
      let settled = false;
      let output = '';
      let proc;

      try {
        proc = spawnBinary(binPath, ['--list-impersonate-targets', '--no-warnings']);
      } catch {
        return resolve({ supported: false, preferredTarget: null, chromeTargets: [] });
      }

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          killProcessTree(proc);
          resolve({ supported: false, preferredTarget: null, chromeTargets: [] });
        }
      }, timeoutMs);

      proc.stdout.on('data', (d) => {
        output += d.toString('utf-8');
      });
      proc.stderr.on('data', (d) => {
        output += d.toString('utf-8');
      });

      proc.on('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ supported: false, preferredTarget: null, chromeTargets: [] });
      });

      proc.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code !== 0) {
          return resolve({ supported: false, preferredTarget: null, chromeTargets: [] });
        }
        resolve(parseImpersonateTargetsOutput(output));
      });
    });
  }

  _downloadFileFollowRedirects(url, destPath, redirectsLeft = 8) {
    return new Promise((resolve, reject) => {
      https
        .get(url, { headers: { 'User-Agent': 'TurboIDM/1.0' } }, (res) => {
          const status = res.statusCode || 0;
          if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
            res.resume();
            if (redirectsLeft <= 0) return reject(new Error('Çok fazla yönlendirme'));
            const next = new URL(res.headers.location, url).toString();
            return resolve(this._downloadFileFollowRedirects(next, destPath, redirectsLeft - 1));
          }

          if (status !== 200) {
            res.resume();
            return reject(new Error(`yt-dlp indirilemedi: HTTP ${status}`));
          }

          const tempFile = `${destPath}.downloading`;
          const out = fs.createWriteStream(tempFile);
          res.pipe(out);
          out.on('finish', () => {
            out.close(() => {
              fs.renameSync(tempFile, destPath);
              resolve(destPath);
            });
          });
          out.on('error', (err) => {
            try {
              fs.unlinkSync(tempFile);
            } catch {
              // ignore
            }
            reject(err);
          });
        })
        .on('error', reject);
    });
  }

  /**
   * Başlangıç sağlık kontrolü: yt-dlp ve ffmpeg ikililerinin varlığını ve çalışabilirliğini doğrular.
   * Sistemde yt-dlp yoksa bin/ klasörüne otomatik indirmeyi dener; autoUpdate ile güncel tutar.
   */
  async healthCheck({ autoDownload = true, autoUpdate = false, checkPeriodicUpdate = true } = {}) {
    // 1) FFmpeg kontrolü
    const ffmpegCandidate = this._resolveFfmpegCandidate();
    const ffmpegRes = await runCommandVersion(ffmpegCandidate, ['-version']);
    if (ffmpegRes.ok) {
      this.resolvedFfmpeg = ffmpegCandidate;
    }

    // 2) yt-dlp kontrolü
    let ytCandidate = this._resolveYtDlpCandidate();
    let ytRes = await runCommandVersion(ytCandidate, ['--version']);

    if (!ytRes.ok && autoDownload) {
      const binName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
      const targetLocal = path.join(this.binDir, binName);
      try {
        await this._downloadYtDlpBinary(targetLocal);
        ytCandidate = targetLocal;
        ytRes = await runCommandVersion(ytCandidate, ['--version']);
      } catch (dlErr) {
        ytRes = { ok: false, error: `yt-dlp bulunamadı ve indirilemedi: ${dlErr.message}` };
      }
    }

    let impersonateInfo = { supported: false, preferredTarget: null, chromeTargets: [] };
    if (ytRes.ok) {
      impersonateInfo = await this._detectImpersonateSupport(ytCandidate);

      // Sistemdeki yt-dlp curl_cffi / impersonate desteklemiyorsa resmi bağımsız yt-dlp.exe'yi bin/ altına indir
      if (!impersonateInfo.supported && autoDownload && !this.customYtDlpPath) {
        const binName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
        const targetLocal = path.join(this.binDir, binName);
        if (ytCandidate !== targetLocal) {
          try {
            await this._downloadYtDlpBinary(targetLocal);
            const localVer = await runCommandVersion(targetLocal, ['--version']);
            const localImp = await this._detectImpersonateSupport(targetLocal);
            if (localVer.ok && localImp.supported) {
              ytCandidate = targetLocal;
              ytRes = localVer;
              impersonateInfo = localImp;
            }
          } catch {
            // Mevcut çalışan yt-dlp ile devam et
          }
        }
      }

      this.resolvedYtDlp = ytCandidate;
      this.impersonateTarget = impersonateInfo.preferredTarget;
    }

    this._healthCache = {
      ok: Boolean(ytRes.ok && ffmpegRes.ok),
      ytDlp: {
        available: ytRes.ok,
        path: ytRes.ok ? ytCandidate : null,
        version: ytRes.version || null,
        impersonateTarget: impersonateInfo.preferredTarget,
        chromeTargets: impersonateInfo.chromeTargets,
        error: ytRes.error || null,
      },
      ffmpeg: {
        available: ffmpegRes.ok,
        path: ffmpegRes.ok ? ffmpegCandidate : null,
        version: ffmpegRes.version || null,
        error: ffmpegRes.error || null,
      },
    };

    // İstenirse veya yerel bin/yt-dlp.exe için güncelleme zamanı geldiyse yt-dlp -U çalıştır
    if (ytRes.ok && (autoUpdate || (autoDownload && checkPeriodicUpdate && this._shouldRunPeriodicUpdateCheck()))) {
      if (autoUpdate) {
        await this.updateYtDlpBinary().catch(() => {});
      } else {
        this.updateYtDlpBinary().catch(() => {});
      }
    }

    return this._healthCache;
  }

  _shouldRunPeriodicUpdateCheck() {
    try {
      const markerPath = path.join(this.binDir, '.yt-dlp-update-check.json');
      if (fs.existsSync(markerPath)) {
        const parsed = JSON.parse(fs.readFileSync(markerPath, 'utf-8'));
        const twelveHoursMs = 12 * 60 * 60 * 1000;
        if (parsed?.checkedAt && Date.now() - parsed.checkedAt < twelveHoursMs) {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * YouTube imza değişikliklerinden kaynaklanan 403 hatalarını önlemek için
   * yt-dlp -U komutuyla ikili dosyayı günceller.
   */
  async updateYtDlpBinary({ timeoutMs = 45000 } = {}) {
    const binName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
    const localBinPath = path.join(this.binDir, binName);
    const targetBin = fs.existsSync(localBinPath)
      ? localBinPath
      : this.resolvedYtDlp || this._resolveYtDlpCandidate();

    try {
      fs.mkdirSync(this.binDir, { recursive: true });
      fs.writeFileSync(
        path.join(this.binDir, '.yt-dlp-update-check.json'),
        JSON.stringify({ checkedAt: Date.now() }),
        'utf-8'
      );
    } catch {
      // ignore marker write errors
    }

    return new Promise((resolve) => {
      let settled = false;
      let output = '';
      let proc;

      try {
        proc = spawnBinary(targetBin, ['-U']);
      } catch (err) {
        return resolve({ ok: false, updated: false, error: err.message });
      }

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          killProcessTree(proc);
          resolve({ ok: false, updated: false, error: 'yt-dlp güncelleme zaman aşımı' });
        }
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      proc.stdout.on('data', (d) => {
        output += d.toString('utf-8');
      });
      proc.stderr.on('data', (d) => {
        output += d.toString('utf-8');
      });

      proc.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, updated: false, error: err.message });
      });

      proc.on('close', async (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        const updated = /updated\s+yt-dlp\s+to/i.test(output);
        const verRes = await runCommandVersion(targetBin, ['--version']);
        if (verRes.ok && this._healthCache?.ytDlp) {
          this._healthCache.ytDlp.version = verRes.version;
          this._healthCache.ytDlp.path = targetBin;
        }

        resolve({
          ok: code === 0 || verRes.ok,
          updated,
          version: verRes.version || this._healthCache?.ytDlp?.version || null,
          output: output.trim(),
        });
      });
    });
  }

  getHealthStatus() {
    return (
      this._healthCache || {
        ok: false,
        ytDlp: { available: false, path: null, version: null, error: 'Henüz kontrol edilmedi' },
        ffmpeg: { available: false, path: null, version: null, error: 'Henüz kontrol edilmedi' },
      }
    );
  }

  async _ensureReady() {
    if (!this.resolvedYtDlp || !this.resolvedFfmpeg) {
      await this.healthCheck({ autoDownload: true, checkPeriodicUpdate: false });
    }
    if (!this.resolvedYtDlp) {
      throw new Error('yt-dlp ikili dosyası bulunamadı. Lütfen internet bağlantınızı kontrol edin.');
    }
    return {
      ytDlpPath: this.resolvedYtDlp,
      ffmpegPath: this.resolvedFfmpeg,
    };
  }

  _extractTransportUrl(requestHeaders = {}, headerKeyLower = '', explicitUrl = '') {
    let candidate = explicitUrl || '';
    if (!candidate && requestHeaders && typeof requestHeaders === 'object') {
      for (const [k, v] of Object.entries(requestHeaders)) {
        if (k.toLowerCase() === headerKeyLower && typeof v === 'string') {
          candidate = v.trim();
          break;
        }
      }
    }
    if (!candidate) return '';
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.toString();
      }
    } catch {
      // ignore
    }
    return '';
  }

  _buildFallbackUrlChain(targetUrl, requestHeaders = {}, explicitFrameUrl = '', explicitPageUrl = '') {
    let rawFrameUrl = this._extractTransportUrl(requestHeaders, 'x-turboidm-frame-url', explicitFrameUrl);
    const refererHeader = this._extractTransportUrl(requestHeaders, 'referer', '');

    // frameUrl ayrı gelmemişse ancak Referer bilinen bir gömülü oynatıcıya (ör. geo.dailymotion.com/...?video=...) aitse onu frameUrl kabul et
    if (!rawFrameUrl && refererHeader && isKnownVideoEmbedHost(refererHeader)) {
      rawFrameUrl = refererHeader;
    }

    const normalizedFrameUrl = normalizeEmbedFrameUrl(rawFrameUrl || refererHeader || targetUrl);
    const pageUrl = this._extractTransportUrl(requestHeaders, 'x-turboidm-page-url', explicitPageUrl);
    const knownEmbedHost = isKnownVideoEmbedHost(rawFrameUrl || refererHeader || targetUrl);

    const chain = [];
    if (knownEmbedHost) {
      // Bilinen video barındırıcılarında (Dailymotion, VK, OK.ru, Sibnet, Rumble, Drive, Vidmoly vb.)
      // kesinlikle ana blog/anime pageUrl'sine düşme; yalnızca dönüştürülmüş embed adresini kullan
      if (normalizedFrameUrl && normalizedFrameUrl !== targetUrl) {
        chain.push(normalizedFrameUrl);
      }
    } else {
      for (const candidate of [normalizedFrameUrl, rawFrameUrl, pageUrl]) {
        if (candidate && candidate !== targetUrl && !chain.includes(candidate)) {
          chain.push(candidate);
        }
      }
    }

    return {
      rawFrameUrl,
      normalizedFrameUrl,
      pageUrl,
      knownEmbedHost,
      fallbackUrls: chain,
    };
  }

  _withFrameRefererPriority(requestHeaders = {}, rawFrameUrl = '', pageUrl = '', targetUrl = '') {
    const merged = { ...(requestHeaders || {}) };
    let existingReferer = '';
    for (const [k, v] of Object.entries(merged)) {
      if (k.toLowerCase() === 'referer' && typeof v === 'string') {
        existingReferer = v.trim();
      }
    }

    // onBeforeSendHeaders ile yakalanmış özel bir Referer varsa (ana sayfa URL'sinden farklıysa) onu koru;
    // aksi halde gömülü iframe (rawFrameUrl) veya bilinen oynatıcılar için pageUrl || targetUrl kullan
    if (rawFrameUrl && (!existingReferer || (pageUrl && existingReferer === pageUrl))) {
      for (const k of Object.keys(merged)) {
        if (k.toLowerCase() === 'referer') {
          delete merged[k];
        }
      }
      merged.Referer = rawFrameUrl;
    } else if (!existingReferer && (pageUrl || (targetUrl && isKnownVideoEmbedHost(targetUrl)))) {
      merged.Referer = pageUrl || targetUrl;
    }
    return merged;
  }

  _fetchTextWithHeaders(targetUrl, requestHeaders = {}, explicitCookieItems = null, redirectsLeft = 6) {
    return new Promise((resolve, reject) => {
      let parsedUrl;
      try {
        parsedUrl = new URL(targetUrl);
      } catch {
        return reject(new Error('Geçersiz akış URL formatı.'));
      }

      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return reject(new Error('Yalnızca HTTP/HTTPS akış adresleri desteklenir.'));
      }

      const { cookieItems, rawCookieHeader } = this._extractCookieData(requestHeaders, explicitCookieItems);
      const outgoingHeaders = {
        Accept: '*/*',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      };

      let refererVal = '';
      let hasOrigin = false;
      for (const [k, v] of Object.entries(requestHeaders || {})) {
        if (!k || !v) continue;
        const lower = k.toLowerCase();
        if (
          lower.startsWith('x-turboidm-') ||
          lower === 'host' ||
          lower === 'content-length' ||
          lower === 'range' ||
          lower === 'connection'
        ) {
          continue;
        }
        if (lower === 'referer') refererVal = String(v).trim();
        if (lower === 'origin') hasOrigin = true;
        outgoingHeaders[k] = String(v).trim();
      }

      if (!hasOrigin && refererVal) {
        try {
          const refOrigin = new URL(refererVal).origin;
          if (refOrigin && refOrigin !== 'null') {
            outgoingHeaders.Origin = refOrigin;
          }
        } catch {
          // ignore
        }
      }

      if (!outgoingHeaders.Cookie && !outgoingHeaders.cookie) {
        if (rawCookieHeader) {
          outgoingHeaders.Cookie = rawCookieHeader;
        } else if (Array.isArray(cookieItems) && cookieItems.length > 0) {
          const joined = cookieItems
            .filter((c) => c && c.name)
            .map((c) => `${c.name}=${c.value ?? ''}`)
            .join('; ');
          if (joined) outgoingHeaders.Cookie = joined;
        }
      }

      const client = parsedUrl.protocol === 'https:' ? https : http;
      const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;

      const req = client.request(
        parsedUrl,
        {
          method: 'GET',
          headers: outgoingHeaders,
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
            return resolve(
              this._fetchTextWithHeaders(nextUrl, requestHeaders, explicitCookieItems, redirectsLeft - 1)
            );
          }

          const chunks = [];
          let totalBytes = 0;
          let abortedLargeNonM3u8 = false;
          const declaredLen = parseInt(res.headers['content-length'] || '', 10);

          res.on('data', (chunk) => {
            totalBytes += chunk.length;
            if (totalBytes <= MAX_MANIFEST_BYTES) {
              chunks.push(chunk);
            }

            // Yanıt büyük bir ikili dosyaysa ve #EXTM3U ile başlamıyorsa belleği şişirmeden erken kes
            if (totalBytes >= 512) {
              const headStr = Buffer.concat(chunks, Math.min(totalBytes, 512))
                .toString('utf-8')
                .replace(/^\uFEFF/, '')
                .trimStart();
              if (!headStr.startsWith('#EXTM3U') && (totalBytes > 65536 || declaredLen > 65536)) {
                abortedLargeNonM3u8 = true;
                res.destroy();
              }
            }
          });

          const finalize = () => {
            const rawBuf = Buffer.concat(chunks);
            const effectiveLen =
              abortedLargeNonM3u8 && Number.isFinite(declaredLen) && declaredLen > rawBuf.length
                ? declaredLen
                : rawBuf.length;
            const text = abortedLargeNonM3u8 ? '' : rawBuf.toString('utf-8');
            const trimmedStart = text.replace(/^\uFEFF/, '').trimStart();
            const isM3u8 = status >= 200 && status < 300 && trimmedStart.startsWith('#EXTM3U');

            resolve({
              ok: status >= 200 && status < 300,
              statusCode: status,
              finalUrl: parsedUrl.toString(),
              text,
              byteLength: effectiveLen,
              isM3u8,
            });
          };

          res.on('end', finalize);
          res.on('close', () => {
            if (abortedLargeNonM3u8) finalize();
          });
          res.on('error', (err) => {
            if (abortedLargeNonM3u8) return finalize();
            reject(err);
          });
        }
      );

      req.on('timeout', () => {
        req.destroy(new Error('Manifesto isteği zaman aşımına uğradı.'));
      });
      req.on('error', reject);
      req.end();
    });
  }

  /**
   * Maskelenmiş (.txt vb.) HLS adresini aynı Referer + Origin + User-Agent + Cookie başlıklarıyla çekip
   * #EXTM3U kontrolü yapar; göreli segment/alt-playlist URL'lerini tam URL'ye çevirerek local_master.m3u8 oluşturur.
   */
  async _prepareLocalM3u8Manifest({ targetUrl, requestHeaders = {}, cookieItems = null, workDir }) {
    fs.mkdirSync(workDir, { recursive: true });
    const fetched = await this._fetchTextWithHeaders(targetUrl, requestHeaders, cookieItems);

    if (!fetched.isM3u8) {
      if (fetched.statusCode >= 400 && fetched.byteLength === 0) {
        throw new Error(`HTTP Error ${fetched.statusCode}`);
      }
      throw createRejectedStreamError(fetched.byteLength);
    }

    const createdFiles = [];
    let rewrittenMaster = rewriteM3u8ToAbsoluteUrls(fetched.text, fetched.finalUrl);
    const hasAudioMediaTag = /#EXT-X-MEDIA:[^\r\n]*TYPE=AUDIO/i.test(rewrittenMaster);

    // Master playlist içindeki hem ayrık ses (#EXT-X-MEDIA:TYPE=AUDIO,...URI="...") hem de
    // görüntü (#EXT-X-STREAM-INF) alt playlist'lerini tam segment URL'leriyle yerel .m3u8'e çevir;
    // yt-dlp'ye her zaman ses kanalını barındıran ana local_master.m3u8 dosyasını ver.
    if (rewrittenMaster.includes('#EXT-X-STREAM-INF') || hasAudioMediaTag) {
      const lines = rewrittenMaster.split(/\r?\n/);
      let variantCounter = 0;
      let audioCounter = 0;

      for (let i = 0; i < lines.length; i += 1) {
        const trimmedLine = lines[i].trim();

        // 1) Ayrık ses kanalları (#EXT-X-MEDIA:TYPE=AUDIO,...,URI="...")
        if (
          trimmedLine.startsWith('#EXT-X-MEDIA:') &&
          /TYPE=AUDIO/i.test(trimmedLine) &&
          audioCounter < 8
        ) {
          const uriMatch = trimmedLine.match(/URI="([^"]+)"/i);
          if (uriMatch && uriMatch[1] && /^https?:\/\//i.test(uriMatch[1])) {
            const audioHttpUrl = uriMatch[1];
            try {
              const audFetched = await this._fetchTextWithHeaders(audioHttpUrl, requestHeaders, cookieItems);
              if (audFetched.isM3u8) {
                const rewrittenAudio = rewriteM3u8ToAbsoluteUrls(audFetched.text, audFetched.finalUrl);
                const audioPath = path.join(workDir, `local_audio_${audioCounter}.m3u8`);
                fs.writeFileSync(audioPath, rewrittenAudio, 'utf-8');
                createdFiles.push(audioPath);
                lines[i] = trimmedLine.replace(
                  /URI="([^"]+)"/i,
                  `URI="${pathToFileURL(audioPath).href}"`
                );
                audioCounter += 1;
              }
            } catch {
              // Ses alt playlist'i çekilemezse mutlak HTTP URL'si URI="..." içinde korunur
            }
          }
          continue;
        }

        // 2) Görüntü varyantları (#EXT-X-STREAM-INF)
        if (!trimmedLine.startsWith('#EXT-X-STREAM-INF')) continue;

        let uriLineIdx = i + 1;
        while (uriLineIdx < lines.length && (!lines[uriLineIdx].trim() || lines[uriLineIdx].trim().startsWith('#'))) {
          if (lines[uriLineIdx].trim().startsWith('#EXT-X-STREAM-INF')) break;
          uriLineIdx += 1;
        }

        if (uriLineIdx < lines.length && /^https?:\/\//i.test(lines[uriLineIdx].trim()) && variantCounter < 8) {
          const variantHttpUrl = lines[uriLineIdx].trim();
          try {
            const varFetched = await this._fetchTextWithHeaders(variantHttpUrl, requestHeaders, cookieItems);
            if (varFetched.isM3u8) {
              const rewrittenVariant = rewriteM3u8ToAbsoluteUrls(varFetched.text, varFetched.finalUrl);
              const variantPath = path.join(workDir, `local_variant_${variantCounter}.m3u8`);
              fs.writeFileSync(variantPath, rewrittenVariant, 'utf-8');
              createdFiles.push(variantPath);
              lines[uriLineIdx] = pathToFileURL(variantPath).href;
              variantCounter += 1;
            }
          } catch {
            // Alt varyant çekilemezse mutlak HTTP URL'sini olduğu gibi bırak
          }
        }
      }

      rewrittenMaster = `${lines.join('\n')}\n`;
    }

    const localMasterPath = path.join(workDir, 'local_master.m3u8');
    fs.writeFileSync(localMasterPath, rewrittenMaster, 'utf-8');
    createdFiles.push(localMasterPath);

    return {
      localMasterPath,
      localMasterFileUrl: pathToFileURL(localMasterPath).href,
      createdFiles,
      hasAudioMediaTag,
      finalUrl: fetched.finalUrl,
    };
  }

  _extractCookieData(requestHeaders = {}, explicitCookieItems = null) {
    let cookieItems = Array.isArray(explicitCookieItems) ? explicitCookieItems : [];
    let rawCookieHeader = '';
    let refererUrl = '';

    if (requestHeaders && typeof requestHeaders === 'object') {
      for (const [k, v] of Object.entries(requestHeaders)) {
        const lower = k.toLowerCase();
        if (lower === 'cookie' && typeof v === 'string') {
          rawCookieHeader = v.trim();
        } else if (lower === 'referer' && typeof v === 'string') {
          refererUrl = v.trim();
        } else if (lower === 'x-turboidm-cookie-items' && typeof v === 'string' && cookieItems.length === 0) {
          try {
            const decoded = JSON.parse(Buffer.from(v, 'base64').toString('utf-8'));
            if (Array.isArray(decoded)) {
              cookieItems = decoded;
            }
          } catch {
            // ignore invalid base64 JSON
          }
        }
      }
    }

    return { cookieItems, rawCookieHeader, refererUrl };
  }

  _createTempCookiesFile(targetDir, requestHeaders, explicitCookieItems, candidateUrls) {
    const { cookieItems, rawCookieHeader, refererUrl } = this._extractCookieData(
      requestHeaders,
      explicitCookieItems
    );
    const content = buildNetscapeCookiesContent({
      cookieItems,
      rawCookieHeader,
      candidateUrls: [...candidateUrls, refererUrl],
    });
    if (!content) return null;

    fs.mkdirSync(targetDir, { recursive: true });
    const cookiesFilePath = path.join(targetDir, `cookies-${crypto.randomUUID()}.txt`);
    fs.writeFileSync(cookiesFilePath, content, { encoding: 'utf-8', mode: 0o600 });
    return cookiesFilePath;
  }

  _resolveImpersonateTargetForUrl(targetUrl, forceImpersonate = false) {
    if (!this.impersonateTarget) return null;
    try {
      const u = new URL(targetUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') {
        return null;
      }
      if (isIpOrLocalhost(u.hostname)) {
        return null;
      }
      // YouTube kendi iç istemci profillerini kullanır; ancak zorlanırsa (fallback) impersonate uygulanır
      if (!forceImpersonate && identifyStreamKind(targetUrl) === 'YOUTUBE') {
        return null;
      }
      return this.impersonateTarget;
    } catch {
      return null;
    }
  }

  /**
   * Eklentiden gelen Referer, Origin ve User-Agent başlıklarını --add-header olarak hazırlar.
   * Cookie başlığı kesinlikle --add-header ile eklenmez (Netscape cookies.txt olarak iletilir).
   * --impersonate aktifken özel User-Agent başlığı TLS parmak izi uyumsuzluğunu önlemek için atlanır;
   * ancak maskelenmiş akışlarda (preserveUserAgent: true) tarayıcının tam User-Agent başlığı korunur.
   */
  _buildHeaderArgs(requestHeaders = {}, isImpersonating = false, preserveUserAgent = false) {
    const args = [];
    if (!requestHeaders || typeof requestHeaders !== 'object') return args;

    let refererVal = '';
    let hasOrigin = false;

    for (const [key, val] of Object.entries(requestHeaders)) {
      if (!key || !val) continue;
      const lower = key.toLowerCase();
      // Cookie başlığını ve dahili taşıma üstbilgilerini --add-header olarak gönderme
      if (lower === 'cookie' || lower.startsWith('x-turboidm-')) continue;
      if (isImpersonating && !preserveUserAgent && lower === 'user-agent') continue;
      if (lower === 'referer') refererVal = String(val).trim();
      if (lower === 'origin') hasOrigin = true;

      args.push('--add-header', `${key}:${val}`);
    }

    // Origin açıkça gelmemişse ama geçerli bir Referer varsa Origin başlığını otomatik koru
    if (!hasOrigin && refererVal) {
      try {
        const refOrigin = new URL(refererVal).origin;
        if (refOrigin && refOrigin !== 'null') {
          args.push('--add-header', `Origin:${refOrigin}`);
        }
      } catch {
        // ignore
      }
    }

    return args;
  }

  async _execProbeJson(
    ytDlpPath,
    ffmpegPath,
    urlToProbe,
    requestHeaders,
    cookiesFilePath = null,
    forceGeneric = false,
    forceImpersonate = false,
    preserveUserAgent = false,
    enableFileUrls = false,
    cookiesFromBrowser = null
  ) {
    const impTarget = this._resolveImpersonateTargetForUrl(urlToProbe, forceImpersonate);
    const args = [
      '--dump-single-json',
      '--no-warnings',
      '--no-playlist',
      ...this._buildHeaderArgs(requestHeaders, Boolean(impTarget), preserveUserAgent),
    ];
    if (enableFileUrls) {
      args.push('--enable-file-urls');
    }
    if (impTarget) {
      args.push('--impersonate', impTarget);
    }
    if (forceGeneric) {
      args.push('--force-generic-extractor');
    }
    if (cookiesFromBrowser) {
      args.push('--cookies-from-browser', cookiesFromBrowser);
    } else if (cookiesFilePath && fs.existsSync(cookiesFilePath)) {
      args.push('--cookies', cookiesFilePath);
    }
    if (ffmpegPath) {
      args.push('--ffmpeg-location', ffmpegPath);
    }
    args.push(urlToProbe);

    return new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      const proc = spawnBinary(ytDlpPath, args);

      const timeout = setTimeout(() => {
        killProcessTree(proc);
        reject(new Error('Akış analizi zaman aşımına uğradı.'));
      }, 45000);

      proc.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf-8');
      });
      proc.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf-8');
      });

      proc.on('error', (err) => {
        clearTimeout(timeout);
        reject(err);
      });

      proc.on('close', (code) => {
        clearTimeout(timeout);
        const trimmedOut = stdout.trim();
        // yt-dlp --dump-single-json hata durumunda stdout'a "null" basıp code !== 0 ile çıkar
        if (code !== 0 || !trimmedOut || trimmedOut === 'null') {
          return reject(new Error(extractYtDlpErrorMessage(stderr, code)));
        }
        resolve(trimmedOut);
      });
    });
  }

  /**
   * YouTube oynatma listesi, Mix veya kanal URL'sini yt-dlp --flat-playlist --dump-single-json --no-warnings
   * ile videoları indirmeye başlamadan saniyeler içinde analiz eder.
   */
  async probePlaylist(playlistUrl, requestHeaders = {}, options = {}) {
    if (!playlistUrl || typeof playlistUrl !== 'string') {
      throw new Error('Lütfen geçerli bir oynatma listesi URL adresi girin.');
    }
    const cleanUrl = playlistUrl.trim();
    let parsedUrl;
    try {
      parsedUrl = new URL(cleanUrl);
    } catch {
      throw new Error('Geçersiz oynatma listesi URL formatı.');
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error('Yalnızca HTTP ve HTTPS oynatma listesi adresleri desteklenir.');
    }

    const { ytDlpPath, ffmpegPath } = await this._ensureReady();
    const probeTempDir = path.join(os.tmpdir(), 'turboidm-cookies');
    const cookiesFilePath = this._createTempCookiesFile(
      probeTempDir,
      requestHeaders,
      options.cookieItems,
      [cleanUrl]
    );

    const execFlatPlaylist = (cookiesArg, cookiesFromBrowser = null) => {
      const impTarget = this._resolveImpersonateTargetForUrl(cleanUrl, false);
      const args = [
        '--flat-playlist',
        '--yes-playlist',
        '--dump-single-json',
        '--no-warnings',
        ...this._buildHeaderArgs(requestHeaders, Boolean(impTarget), false),
      ];
      if (impTarget) {
        args.push('--impersonate', impTarget);
      }
      if (cookiesFromBrowser) {
        args.push('--cookies-from-browser', cookiesFromBrowser);
      } else if (cookiesArg && fs.existsSync(cookiesArg)) {
        args.push('--cookies', cookiesArg);
      }
      if (ffmpegPath) {
        args.push('--ffmpeg-location', ffmpegPath);
      }
      args.push(cleanUrl);

      return new Promise((resolve, reject) => {
        let stdout = '';
        let stderr = '';
        const proc = spawnBinary(ytDlpPath, args);
        const timeout = setTimeout(() => {
          killProcessTree(proc);
          reject(new Error('Oynatma listesi analizi zaman aşımına uğradı.'));
        }, 45000);

        proc.stdout.on('data', (chunk) => {
          stdout += chunk.toString('utf-8');
        });
        proc.stderr.on('data', (chunk) => {
          stderr += chunk.toString('utf-8');
        });
        proc.on('error', (err) => {
          clearTimeout(timeout);
          reject(err);
        });
        proc.on('close', (code) => {
          clearTimeout(timeout);
          const trimmedOut = stdout.trim();
          if (code !== 0 || !trimmedOut || trimmedOut === 'null') {
            return reject(new Error(extractYtDlpErrorMessage(stderr, code)));
          }
          resolve(trimmedOut);
        });
      });
    };

    try {
      let rawJson;
      if (!cookiesFilePath) {
        rawJson = await this._runWithBrowserCookieFallback(
          cleanUrl,
          null,
          options.useBrowserCookies,
          (browserName) => execFlatPlaylist(null, browserName)
        );
      } else {
        try {
          rawJson = await execFlatPlaylist(cookiesFilePath, null);
        } catch (cookieErr) {
          try {
            rawJson = await this._runWithBrowserCookieFallback(
              cleanUrl,
              null,
              options.useBrowserCookies,
              (browserName) => execFlatPlaylist(null, browserName)
            );
          } catch {
            throw cookieErr;
          }
        }
      }

      const result = parseFlatPlaylistJson(rawJson, cleanUrl);
      if (!result.entries || result.entries.length === 0) {
        throw new Error('Bu adreste indirilebilir oynatma listesi videosu bulunamadı.');
      }
      return result;
    } finally {
      safeDeleteFile(cookiesFilePath);
    }
  }

  /**
   * Bölüm sayfası veya gömülü <iframe> HTML kaynağını (en fazla 2 MB UTF-8 metin) başlık ve çerezlerle çeker.
   */
  _fetchHtmlDocument(targetUrl, requestHeaders = {}, explicitCookieItems = null, redirectsLeft = 6) {
    return new Promise((resolve, reject) => {
      let parsedUrl;
      try {
        parsedUrl = new URL(targetUrl);
      } catch {
        return reject(new Error('Geçersiz sayfa URL formatı.'));
      }
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return reject(new Error('Yalnızca HTTP/HTTPS sayfa adresleri desteklenir.'));
      }

      const { cookieItems, rawCookieHeader } = this._extractCookieData(requestHeaders, explicitCookieItems);
      const outgoingHeaders = {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Encoding': 'identity',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      };

      for (const [k, v] of Object.entries(requestHeaders || {})) {
        if (!k || !v) continue;
        const lower = k.toLowerCase();
        if (
          lower.startsWith('x-turboidm-') ||
          lower === 'host' ||
          lower === 'content-length' ||
          lower === 'range' ||
          lower === 'connection' ||
          lower === 'accept-encoding'
        ) {
          continue;
        }
        outgoingHeaders[k] = String(v).trim();
      }

      if (!outgoingHeaders.Cookie && !outgoingHeaders.cookie) {
        if (rawCookieHeader) {
          outgoingHeaders.Cookie = rawCookieHeader;
        } else if (Array.isArray(cookieItems) && cookieItems.length > 0) {
          const joined = cookieItems
            .filter((c) => c && c.name)
            .map((c) => `${c.name}=${c.value ?? ''}`)
            .join('; ');
          if (joined) outgoingHeaders.Cookie = joined;
        }
      }

      const client = parsedUrl.protocol === 'https:' ? https : http;
      const MAX_HTML_BYTES = 2 * 1024 * 1024;

      const req = client.request(
        parsedUrl,
        { method: 'GET', headers: outgoingHeaders, timeout: 15000 },
        (res) => {
          const status = res.statusCode || 0;
          if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
            res.resume();
            if (redirectsLeft <= 0) {
              return reject(new Error('Çok fazla yönlendirme (redirect).'));
            }
            const nextUrl = new URL(res.headers.location, parsedUrl).toString();
            return resolve(
              this._fetchHtmlDocument(nextUrl, requestHeaders, explicitCookieItems, redirectsLeft - 1)
            );
          }

          if (status >= 400) {
            res.resume();
            return reject(new Error(`HTTP Error ${status}`));
          }

          const chunks = [];
          let totalBytes = 0;
          res.on('data', (chunk) => {
            if (totalBytes < MAX_HTML_BYTES) {
              const slice =
                totalBytes + chunk.length > MAX_HTML_BYTES
                  ? chunk.subarray(0, MAX_HTML_BYTES - totalBytes)
                  : chunk;
              chunks.push(slice);
            }
            totalBytes += chunk.length;
            if (totalBytes >= MAX_HTML_BYTES) {
              res.destroy();
            }
          });

          const done = () => {
            const text = Buffer.concat(chunks).toString('utf-8');
            resolve({
              statusCode: status,
              finalUrl: parsedUrl.toString(),
              contentType: String(res.headers['content-type'] || ''),
              text,
            });
          };

          res.on('end', done);
          res.on('close', done);
          res.on('error', (err) => {
            if (chunks.length > 0) return done();
            reject(err);
          });
        }
      );

      req.on('timeout', () => {
        req.destroy(new Error('Sayfa kaynağı isteği zaman aşımına uğradı.'));
      });
      req.on('error', reject);
      req.end();
    });
  }

  _normalizeHiddenBrowserCaptureResult(capture, sourcePageUrl, baseHeaders = {}) {
    const resolvedUrl = String(
      capture?.resolvedUrl || capture?.mediaUrl || capture?.url || ''
    ).trim();
    if (!capture || !resolvedUrl) {
      throw createHtmlNotMediaError();
    }
    const detected = isCapturedMediaStreamUrl(resolvedUrl);
    const streamKind =
      capture.streamType ||
      detected.kind ||
      identifyStreamKind(resolvedUrl) ||
      (/\.(?:mp4|m4v|mkv|webm)(?:$|[?#])/i.test(resolvedUrl) ? 'MP4' : 'HLS');

    const referer = String(capture.referer || baseHeaders?.Referer || sourcePageUrl || resolvedUrl).trim();
    const userAgent = String(capture.userAgent || baseHeaders?.['User-Agent'] || '').trim();
    const cookieHeader = String(
      capture.cookieHeader ||
        (typeof capture.cookie === 'string' ? capture.cookie : '') ||
        ''
    ).trim();
    const cookieItems = Array.isArray(capture.cookieItems)
      ? capture.cookieItems
      : Array.isArray(capture.cookies)
        ? capture.cookies
        : null;
    const mergedHeaders = {
      ...(baseHeaders || {}),
      ...(capture.headers || {}),
      Referer: referer,
      'X-TurboIDM-Page-Url': sourcePageUrl || resolvedUrl,
      'X-TurboIDM-Preserve-UA': '1',
    };
    if (userAgent) {
      mergedHeaders['User-Agent'] = userAgent;
    }
    if (capture.origin) {
      mergedHeaders.Origin = capture.origin;
    } else if (referer) {
      try {
        const o = new URL(referer).origin;
        if (o && o !== 'null') mergedHeaders.Origin = o;
      } catch {
        // ignore
      }
    }
    if (cookieHeader && !mergedHeaders.Cookie) {
      mergedHeaders.Cookie = cookieHeader;
    }
    if (Array.isArray(cookieItems) && cookieItems.length > 0) {
      mergedHeaders['X-TurboIDM-Cookie-Items'] = Buffer.from(
        JSON.stringify(cookieItems),
        'utf-8'
      ).toString('base64');
    }

    const safeTitle = sanitizeResolvedEpisodeTitle(capture.title || '', sourcePageUrl);
    const fallbackQualities = QUALITY_PRESETS.map((q) => ({
      id: q.id,
      label: q.label,
      available: true,
      outputExt: q.outputExt,
      estimatedBytes: null,
    }));

    return {
      isStream: true,
      streamType: streamKind,
      finalUrl: resolvedUrl,
      resolvedUrl,
      pageUrl: sourcePageUrl || resolvedUrl,
      frameUrl: capture.frameUrl || '',
      referer,
      userAgent,
      cookies: mergedHeaders.Cookie || '',
      cookieItems,
      headers: mergedHeaders,
      title: safeTitle,
      fileName: `${safeTitle}.mp4`,
      totalBytes: 0,
      supportsRange: false,
      qualities: fallbackQualities,
      resolvedFromHtml: true,
      resolvedWithHiddenBrowser: true,
      preserveUserAgent: true,
    };
  }

  /**
   * Arka Plan Sayfa & Iframe Video Çözücü + Gizli Chromium Fallback:
   * 1) Bölüm sayfası URL'sini önce yt-dlp ile dener (skipPrimaryYtDlp değilse).
   * 2) Desteklenmiyorsa sayfa HTML kaynağını çekip <iframe>, <video>, <source> ve gömülü player
   *    (sibnet, ok.ru, vk, dailymotion, vidmoly, mp4upload, filemoon, doodstream veya .m3u8 / .mp4)
   *    adreslerini (gerekirse alt iframe HTML'ini de tarayarak) çözümler.
   * 3) Basit fetch 403/503 (Cloudflare) ile engellendiyse veya JS/dinamik oynatıcı yüzünden statik aday bulunamadıysa
   *    Electron gizli BrowserWindow + webRequest ağ yakalayıcısını (resolveMediaWithHiddenBrowser) çalıştırır.
   * 4) Hiçbir medya akışı bulunamazsa anlamlı HTML hatası fırlatır.
   */
  async resolvePageStream(pageUrl, requestHeaders = {}, options = {}) {
    const cleanPageUrl = String(pageUrl || '').trim();
    if (!cleanPageUrl) {
      throw createHtmlNotMediaError();
    }

    const resolverOverride =
      typeof options.hiddenBrowserResolver === 'function'
        ? options.hiddenBrowserResolver
        : this.hiddenBrowserResolver;

    const tryHiddenBrowserFallback = async () => {
      if (typeof resolverOverride !== 'function') {
        return null;
      }
      const capture = await resolverOverride(
        cleanPageUrl,
        options.hiddenBrowserTimeoutMs || 25000,
        requestHeaders
      );
      const rawCapturedUrl = String(
        capture?.resolvedUrl || capture?.mediaUrl || capture?.url || ''
      ).trim();
      if (!capture || !rawCapturedUrl) {
        return null;
      }
      const normalized = this._normalizeHiddenBrowserCaptureResult(
        capture,
        cleanPageUrl,
        requestHeaders
      );
      // Akış formatlarını/süreyi zenginleştirmek için probeStream dene; başarısız olsa bile yakalanan canlı akışı koru!
      try {
        const probed = await this.probeStream(normalized.resolvedUrl, normalized.headers, {
          ...options,
          frameUrl: normalized.frameUrl,
          pageUrl: cleanPageUrl,
          cookieItems: normalized.cookieItems,
          streamType: normalized.streamType,
          preserveUserAgent: true,
          disableHtmlPageFallback: true,
        });
        if (probed) {
          return {
            ...probed,
            ...normalized,
            qualities:
              Array.isArray(probed.qualities) && probed.qualities.length > 0
                ? probed.qualities
                : normalized.qualities,
            totalBytes: probed.totalBytes || normalized.totalBytes,
            duration: probed.duration || null,
            thumbnail: probed.thumbnail || null,
            title:
              probed.title && probed.title !== 'video' && !isCloudflareOrBotBlockTitle(probed.title)
                ? sanitizeResolvedEpisodeTitle(probed.title, cleanPageUrl)
                : normalized.title,
          };
        }
      } catch {
        // CDN --dump-single-json isteğini reddetse bile yakalanan .m3u8/.mp4 ve başlıklarla doğrudan StreamEngine'e ver
      }
      return normalized;
    };

    if (!options.skipPrimaryYtDlp) {
      try {
        const directProbe = await this.probeStream(cleanPageUrl, requestHeaders, {
          ...options,
          disableHtmlPageFallback: true,
        });
        if (directProbe) {
          return {
            ...directProbe,
            resolvedUrl: directProbe.finalUrl || cleanPageUrl,
            pageUrl: cleanPageUrl,
            frameUrl: '',
            referer: requestHeaders?.Referer || requestHeaders?.referer || cleanPageUrl,
            resolvedFromHtml: false,
          };
        }
      } catch {
        // yt-dlp doğrudan desteklemiyorsa HTML / Iframe / Gizli Chromium çözücüye geç
      }
    }

    let pageDoc = null;
    let htmlFetchErr = null;
    try {
      pageDoc = await this._fetchHtmlDocument(cleanPageUrl, requestHeaders, options.cookieItems);
    } catch (err) {
      htmlFetchErr = err;
    }

    if (pageDoc) {
      const effectivePageUrl = pageDoc.finalUrl || cleanPageUrl;
      const htmlPageTitle = extractHtmlPageTitle(pageDoc.text);
      const candidates = isCloudflareOrBotBlockTitle(pageDoc.text)
        ? []
        : extractMediaCandidatesFromHtml(pageDoc.text, effectivePageUrl);

      const buildResolvedPayload = (
        probeRes,
        resolvedUrl,
        refererUrl,
        frameUrlVal = '',
        fallbackTitle = ''
      ) => {
        const safeTitle = sanitizeResolvedEpisodeTitle(
          (fallbackTitle && fallbackTitle !== 'video' ? fallbackTitle : '') ||
            (probeRes?.title && probeRes.title !== 'video' ? probeRes.title : '') ||
            htmlPageTitle,
          effectivePageUrl
        );
        const streamKind = probeRes?.streamType || identifyStreamKind(resolvedUrl) || 'HLS';

        return {
          ...(probeRes || {
            isStream: true,
            supportsRange: false,
            totalBytes: 0,
            qualities: QUALITY_PRESETS.map((q) => ({
              id: q.id,
              label: q.label,
              available: true,
              outputExt: q.outputExt,
              estimatedBytes: null,
            })),
          }),
          isStream: true,
          streamType: streamKind,
          finalUrl: resolvedUrl,
          resolvedUrl,
          pageUrl: effectivePageUrl,
          frameUrl: frameUrlVal || '',
          referer: refererUrl || frameUrlVal || effectivePageUrl,
          title: safeTitle,
          fileName: `${safeTitle}.mp4`,
          resolvedFromHtml: true,
        };
      };

      const tryDirectOrPlayerCandidate = async (
        candUrl,
        refererUrl,
        frameUrlVal = '',
        extraTitle = ''
      ) => {
        const headersWithRef = {
          ...(requestHeaders || {}),
          Referer: refererUrl || effectivePageUrl,
        };
        try {
          const refOrigin = new URL(headersWithRef.Referer).origin;
          if (refOrigin && refOrigin !== 'null') {
            headersWithRef.Origin = refOrigin;
          }
        } catch {
          // ignore
        }

        const probed = await this.probeStream(candUrl, headersWithRef, {
          ...options,
          frameUrl: frameUrlVal || '',
          pageUrl: effectivePageUrl,
          streamType: identifyStreamKind(candUrl) || '',
          disableHtmlPageFallback: true,
        });
        return buildResolvedPayload(probed, candUrl, headersWithRef.Referer, frameUrlVal, extraTitle);
      };

      let inspectedIframes = 0;
      for (const cand of candidates) {
        if (cand.kind === 'direct_tag' || cand.kind === 'inline_media') {
          try {
            return await tryDirectOrPlayerCandidate(
              cand.url,
              cand.referer || effectivePageUrl,
              '',
              htmlPageTitle
            );
          } catch {
            // Sonraki adayı dene
          }
          continue;
        }

        // Gömülü oynatıcı (sibnet, ok.ru, vk, dailymotion, vidmoly, mp4upload, filemoon, doodstream) veya genel <iframe>
        try {
          return await tryDirectOrPlayerCandidate(
            cand.url,
            effectivePageUrl,
            cand.rawUrl || cand.url,
            htmlPageTitle
          );
        } catch {
          // yt-dlp doğrudan iframe URL'sini çözemediyse alt iframe HTML kaynağını çekip içindeki .m3u8/.mp4/player adreslerini tara
          if (inspectedIframes < 4) {
            inspectedIframes += 1;
            try {
              const iframeFetchHeaders = {
                ...(requestHeaders || {}),
                Referer: effectivePageUrl,
              };
              const iframeDoc = await this._fetchHtmlDocument(
                cand.rawUrl || cand.url,
                iframeFetchHeaders,
                options.cookieItems
              );
              const iframeTitle = htmlPageTitle || extractHtmlPageTitle(iframeDoc.text);
              const nestedCandidates = extractMediaCandidatesFromHtml(
                iframeDoc.text,
                iframeDoc.finalUrl
              );

              for (const nested of nestedCandidates) {
                try {
                  return await tryDirectOrPlayerCandidate(
                    nested.url,
                    iframeDoc.finalUrl,
                    iframeDoc.finalUrl,
                    iframeTitle
                  );
                } catch {
                  // Sonraki alt adayı dene
                }
              }
            } catch {
              // Alt iframe çekilemezse sonraki adaya geç
            }
          }
        }
      }
    }

    // Statik HTML/yt-dlp yanıtı 403 Cloudflare engeline takıldıysa veya JS iframe akışı bulunamadıysa gizli Chromium çözücüyü dene
    try {
      const hiddenResolved = await tryHiddenBrowserFallback();
      if (hiddenResolved) {
        return hiddenResolved;
      }
    } catch {
      // Gizli tarayıcı da çözemediyse aşağıda anlamlı HTML hatası fırlat
    }

    if (htmlFetchErr && !pageDoc) {
      throw createHtmlNotMediaError();
    }
    throw createHtmlNotMediaError();
  }

  /**
   * Akış veya YouTube bağlantısını yt-dlp --dump-single-json --no-warnings ile analiz eder.
   * Maskelenmiş (.txt vb.) HLS akışlarında doğrudan --force-generic-extractor + tam başlıklar kullanır;
   * unknown_video veya hata dönerse Node.js ile #EXTM3U doğrulaması yapıp local_master.m3u8 üzerinden çözümler.
   */
  async probeStream(targetUrl, requestHeaders = {}, options = {}) {
    const { ytDlpPath, ffmpegPath } = await this._ensureReady();
    // Doğrudan geo.dailymotion.com/player... veya docs.google.com/file/d/... iframe adresi verildiyse baştan normalize et
    const initialUrl =
      isKnownVideoEmbedHost(targetUrl) && !isRawM3u8OrManifestUrl(targetUrl)
        ? normalizeEmbedFrameUrl(targetUrl) || targetUrl
        : targetUrl;

    const { rawFrameUrl, pageUrl, knownEmbedHost, fallbackUrls } = this._buildFallbackUrlChain(
      initialUrl,
      requestHeaders,
      options.frameUrl,
      options.pageUrl
    );
    const effectiveHeaders = this._withFrameRefererPriority(
      requestHeaders,
      rawFrameUrl,
      pageUrl,
      initialUrl
    );
    const isMaskedHls = isMaskedNonM3u8HlsUrl(initialUrl, options.streamType);
    const shouldPreserveUa = Boolean(requestHeaders?.['X-TurboIDM-Preserve-UA']) || isMaskedHls;
    const isDirectMp4Kind =
      String(options.streamType || '').toUpperCase() === 'MP4' ||
      /\.(?:mp4|webm|mkv)(?:$|[?#])/i.test(initialUrl);

    const probeTempDir = path.join(os.tmpdir(), 'turboidm-cookies');
    const cookiesFilePath = this._createTempCookiesFile(
      probeTempDir,
      effectiveHeaders,
      options.cookieItems,
      [initialUrl, targetUrl, rawFrameUrl, pageUrl, ...fallbackUrls]
    );
    const localManifestCleanup = [];

    let effectiveUrl = initialUrl;
    let rawJson;
    let recoveredViaPageUrl = false;

    const isUnknownVideoResult = (jsonText) => {
      try {
        const parsed = JSON.parse(jsonText);
        if (!parsed || typeof parsed !== 'object') return true;
        const fmts = Array.isArray(parsed.formats) ? parsed.formats : [];
        if (parsed.ext === 'unknown_video' && fmts.every((f) => !f.height && f.ext === 'unknown_video')) {
          return true;
        }
        return false;
      } catch {
        return false;
      }
    };

    const probeWithCookieFallback = async (
      urlToTry,
      forceGeneric = false,
      preserveUserAgent = false,
      enableFileUrls = false
    ) => {
      if (!cookiesFilePath) {
        return this._runWithBrowserCookieFallback(
          urlToTry,
          null,
          options.useBrowserCookies,
          (browserName) =>
            this._execProbeJson(
              ytDlpPath,
              ffmpegPath,
              urlToTry,
              effectiveHeaders,
              null,
              forceGeneric,
              false,
              preserveUserAgent,
              enableFileUrls,
              browserName
            )
        );
      }
      try {
        return await this._execProbeJson(
          ytDlpPath,
          ffmpegPath,
          urlToTry,
          effectiveHeaders,
          cookiesFilePath,
          forceGeneric,
          false,
          preserveUserAgent,
          enableFileUrls,
          null
        );
      } catch (cookieErr) {
        // Çerezli deneme başarısız olduysa tarayıcı çerezleri / çerezsiz yedekle tekrar dene
        try {
          return await this._runWithBrowserCookieFallback(
            urlToTry,
            null,
            options.useBrowserCookies,
            (browserName) =>
              this._execProbeJson(
                ytDlpPath,
                ffmpegPath,
                urlToTry,
                effectiveHeaders,
                null,
                forceGeneric,
                false,
                preserveUserAgent,
                enableFileUrls,
                browserName
              )
          );
        } catch {
          throw tagAuthOrPrivateError(cookieErr);
        }
      }
    };

    let lastAttemptedUrl = initialUrl;
    try {
      try {
        lastAttemptedUrl = initialUrl;
        rawJson = await probeWithCookieFallback(initialUrl, isMaskedHls, shouldPreserveUa, false);
        if (isMaskedHls && isUnknownVideoResult(rawJson)) {
          throw createRejectedStreamError(0);
        }
      } catch (primaryErr) {
        if (isAuthOrPrivateVideoError(primaryErr)) {
          throw tagAuthOrPrivateError(primaryErr);
        }
        let lastErr = primaryErr;
        let rejectedStreamErr = primaryErr?.isRejectedStreamPayload ? primaryErr : null;
        let recovered = false;

        // 1) Ham .m3u8, doğrudan .mp4 veya yeni TLD'li gömülü oynatıcıda Unsupported URL alındıysa --force-generic-extractor ile dene
        if (
          !isMaskedHls &&
          isUnsupportedUrlError(lastErr) &&
          (isRawM3u8OrManifestUrl(initialUrl) || knownEmbedHost || isDirectMp4Kind)
        ) {
          try {
            lastAttemptedUrl = initialUrl;
            rawJson = await probeWithCookieFallback(initialUrl, true, shouldPreserveUa, false);
            recovered = true;
          } catch (genericErr) {
            lastErr = genericErr;
          }
        }

        // 2) Maskelenmiş (.txt vb.) HLS akışında Node.js ile #EXTM3U kontrolü ve local_master.m3u8 dönüşümü dene
        if (!recovered && isMaskedHls) {
          const localManifestDir = path.join(probeTempDir, `manifest-${crypto.randomUUID()}`);
          localManifestCleanup.push(localManifestDir);
          try {
            const manifestInfo = await this._prepareLocalM3u8Manifest({
              targetUrl: initialUrl,
              requestHeaders: effectiveHeaders,
              cookieItems: options.cookieItems,
              workDir: localManifestDir,
            });
            rawJson = await probeWithCookieFallback(manifestInfo.localMasterFileUrl, false, true, true);
            effectiveUrl = manifestInfo.finalUrl || initialUrl;
            recovered = true;
          } catch (localErr) {
            if (localErr?.isRejectedStreamPayload) {
              rejectedStreamErr = localErr;
            }
            lastErr = localErr;
          }
        }

        // 3) Hala başarısızsa ve kurtarılabilir hataysa fallbackUrls zincirini dene
        if (!recovered && fallbackUrls.length > 0 && (isRecoverableStreamError(lastErr) || Boolean(rejectedStreamErr))) {
          for (const candidateUrl of fallbackUrls) {
            try {
              lastAttemptedUrl = candidateUrl;
              rawJson = await probeWithCookieFallback(candidateUrl, false, false, false);
              effectiveUrl = candidateUrl;
              recoveredViaPageUrl = true;
              recovered = true;
              break;
            } catch (fbErr) {
              lastErr = fbErr;
            }
          }
        }

        if (!recovered) {
          if (rejectedStreamErr) {
            throw rejectedStreamErr;
          }
          throw formatErrorWithLastUrl(lastErr, lastAttemptedUrl);
        }
      }
    } finally {
      safeDeleteFile(cookiesFilePath);
      for (const dirOrFile of localManifestCleanup) {
        try {
          fs.rmSync(dirOrFile, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    }

    let info;
    try {
      info = JSON.parse(rawJson);
    } catch {
      throw new Error('Akış meta verisi ayrıştırılamadı.');
    }
    if (!info || typeof info !== 'object') {
      throw new Error('Akış meta verisi boş döndü.');
    }

    const primaryEntry = Array.isArray(info.entries) && info.entries[0] ? info.entries[0] : info;
    const formats = Array.isArray(primaryEntry.formats)
      ? primaryEntry.formats
      : Array.isArray(info.formats)
      ? info.formats
      : [];
    const availableHeights = new Set();
    let bestVideoBytes = 0;
    let bestAudioBytes = 0;
    const heightSizeMap = new Map();

    for (const f of formats) {
      const size = f.filesize || f.filesize_approx || 0;
      const hasVideo = f.vcodec !== 'none' && (Boolean(f.vcodec) || (typeof f.height === 'number' && f.height > 0));
      const hasAudio = f.acodec && f.acodec !== 'none';

      if (hasVideo && typeof f.height === 'number' && f.height > 0) {
        availableHeights.add(f.height);
        if (size > bestVideoBytes) bestVideoBytes = size;
        const prevForH = heightSizeMap.get(f.height) || 0;
        if (size > prevForH) heightSizeMap.set(f.height, size);
      }
      if (hasAudio && !hasVideo && size > bestAudioBytes) {
        bestAudioBytes = size;
      }
    }

    const maxDetectedHeight = availableHeights.size > 0 ? Math.max(...availableHeights) : null;

    // Standart kademeleri (2160, 1440, 1080, 720, 480, 360) ve akışta tespit edilen diğer tüm yükseklikleri birleştirip büyükten küçüğe sırala
    const mergedHeightsSet = new Set([...STANDARD_RESOLUTION_HEIGHTS, ...availableHeights]);
    const sortedHeights = Array.from(mergedHeightsSet)
      .filter((h) => Number.isFinite(h) && h >= 144)
      .sort((a, b) => b - a);

    const hasExactStandardMatch = STANDARD_RESOLUTION_HEIGHTS.some((h) => availableHeights.has(h));

    const dynamicResolutionOptions = sortedHeights.map((h) => {
      let available = true;
      if (maxDetectedHeight !== null) {
        // Sinemaskop (ör. 1920x800) videolarda hiç standart yükseklik eşleşmediyse <= maxDetectedHeight kademelerine izin ver
        available = hasExactStandardMatch ? availableHeights.has(h) : h <= maxDetectedHeight;
      }

      let bestMatchSize = 0;
      for (const [fmtH, sz] of heightSizeMap.entries()) {
        if (fmtH <= h && sz > bestMatchSize) {
          bestMatchSize = sz;
        }
      }

      return {
        id: `${h}p`,
        height: h,
        label: formatResolutionLabel(h),
        available,
        outputExt: '.mp4',
        estimatedBytes: bestMatchSize > 0 ? bestMatchSize + bestAudioBytes : null,
      };
    });

    const bestEstimatedBytes =
      info.filesize || info.filesize_approx || (bestVideoBytes > 0 ? bestVideoBytes + bestAudioBytes : null);

    const qualities = [
      {
        id: 'best',
        height: maxDetectedHeight,
        label: 'En İyi Kalite (Otomatik MP4)',
        available: true,
        outputExt: '.mp4',
        estimatedBytes: bestEstimatedBytes || null,
      },
      ...dynamicResolutionOptions,
      {
        id: 'audio',
        height: null,
        label: 'Sadece Ses (MP3)',
        available: true,
        outputExt: '.mp3',
        estimatedBytes: bestAudioBytes > 0 ? bestAudioBytes : null,
      },
    ];

    const streamType =
      identifyStreamKind(effectiveUrl, options.streamType) ||
      identifyStreamKind(targetUrl, options.streamType) ||
      'HLS';
    const rawCandidateTitle =
      info.title && !/^local_(?:master|variant_\d+|audio_\d+)$/i.test(info.title) ? info.title : 'video';
    const rawTitle = rawCandidateTitle.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim() || 'video';
    const finalWebUrl =
      info.webpage_url && !String(info.webpage_url).startsWith('file:') ? info.webpage_url : effectiveUrl;

    return {
      isStream: true,
      streamType,
      finalUrl: finalWebUrl,
      recoveredViaPageUrl,
      title: rawTitle,
      fileName: `${rawTitle}.mp4`,
      duration: info.duration || null,
      thumbnail: info.thumbnail || null,
      totalBytes: qualities[0]?.estimatedBytes || 0,
      supportsRange: false,
      qualities,
    };
  }

  /**
   * Seçilen kaliteyle yt-dlp sürecini başlatır, satır satır ilerleme okur ve MP4/MP3 çıktısını üretir.
   * Maskelenmiş (.txt vb.) HLS akışlarında unknown_video veya engelli yanıt alınırsa Node.js ile
   * #EXTM3U kontrolü yapıp local_master.m3u8 üzerinden indirir; 50 KB altı / sahte dosyaları reddeder.
   */
  startStreamDownload({
    url,
    pageUrl = '',
    frameUrl = '',
    streamType = '',
    cookieItems = null,
    useBrowserCookies = undefined,
    workDir,
    baseFileName,
    quality = 'best',
    connections = DEFAULT_STREAM_CONNECTIONS,
    rateLimitBps = 0,
    getRateLimitBps = null,
    requestHeaders = {},
    onProgress,
  }) {
    let childProc = null;
    let abortedReason = null; // 'pause' | 'cancel' | null
    let activeConnections = clampStreamConnections(connections);
    const streamSessionStartedAt = Date.now();

    const runSingleAttempt = (
      attemptUrl,
      ytDlpPath,
      ffmpegPath,
      preset,
      outputTemplate,
      headersForAttempt,
      cookiesFilePath,
      {
        forceGeneric = false,
        preserveUserAgent = false,
        enableFileUrls = false,
        connectionsOverride = null,
        cookiesFromBrowser = null,
      } = {}
    ) => {
      const connCount = clampStreamConnections(connectionsOverride ?? activeConnections);
      const impTarget = preserveUserAgent ? null : this._resolveImpersonateTargetForUrl(attemptUrl);
      const currentRateLimitBps =
        typeof getRateLimitBps === 'function' ? getRateLimitBps() : rateLimitBps;
      const rateLimitArg = formatYtDlpRateLimit(currentRateLimitBps);
      const args = [
        '--newline',
        '--no-warnings',
        '--no-playlist',
        '--continue',
        '--part',
        '-N',
        String(connCount),
        '--progress-template',
        'download:[TURBO_PROG]|%(progress._percent_str)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress.fragment_index)s|%(progress.fragment_count)s',
        '-f',
        preset.formatSelector,
      ];

      if (enableFileUrls) {
        args.push('--enable-file-urls');
      }

      if (rateLimitArg) {
        args.push('--limit-rate', rateLimitArg);
      }

      if (impTarget) {
        args.push('--impersonate', impTarget);
      }

      if (forceGeneric) {
        args.push('--force-generic-extractor');
      }

      if (preset.audioOnly) {
        if (ffmpegPath) {
          args.push('-x', '--audio-format', 'mp3', '--audio-quality', '0');
        }
      } else {
        args.push('--merge-output-format', 'mp4', '--audio-multistreams');
      }

      if (cookiesFromBrowser) {
        args.push('--cookies-from-browser', cookiesFromBrowser);
      } else if (cookiesFilePath && fs.existsSync(cookiesFilePath)) {
        args.push('--cookies', cookiesFilePath);
      }

      if (ffmpegPath) {
        args.push('--ffmpeg-location', ffmpegPath);
      }

      args.push(...this._buildHeaderArgs(headersForAttempt, Boolean(impTarget), preserveUserAgent));
      args.push('-o', outputTemplate, attemptUrl);

      return new Promise((resolve, reject) => {
        if (abortedReason) {
          return resolve({ status: abortedReason });
        }

        const stderrBuffer = [];
        childProc = spawnBinary(ytDlpPath, args);

        const rl = readline.createInterface({ input: childProc.stdout });
        rl.on('line', (line) => {
          const parsed = parseYtDlpProgressLine(line);
          if (parsed && onProgress) {
            onProgress(parsed);
          }
        });

        const rlErr = readline.createInterface({ input: childProc.stderr });
        rlErr.on('line', (line) => {
          const trimmed = line.trim();
          // Yalnızca gerçek hata ve anlamlı satırları tut; WARNING ve Deprecated Feature uyarılarını filtrele
          if (trimmed && !/^WARNING:\s*/i.test(trimmed) && !/^Deprecated Feature:/i.test(trimmed)) {
            stderrBuffer.push(trimmed);
            if (stderrBuffer.length > 30) stderrBuffer.shift();
          }
          const parsed = parseYtDlpProgressLine(line);
          if (parsed && onProgress) {
            onProgress(parsed);
          }
        });

        childProc.on('error', (err) => {
          if (abortedReason) {
            return resolve({ status: abortedReason });
          }
          reject(err);
        });

        childProc.on('close', (code) => {
          rl.close();
          rlErr.close();

          if (abortedReason) {
            return resolve({ status: abortedReason });
          }

          if (code !== 0) {
            return reject(new Error(extractYtDlpErrorMessage(stderrBuffer, code)));
          }

          // Tamamlanan çıktı dosyasını (.part, .ytdl, ara .f*.mp4, geçici cookies-*.txt ve local_*.m3u8 olmayan) bul
          const files = fs
            .readdirSync(workDir)
            .filter(
              (f) =>
                !f.endsWith('.part') &&
                !f.endsWith('.ytdl') &&
                !f.endsWith('.temp') &&
                !/\.temp\.[a-z0-9]+$/i.test(f) &&
                !/\.f[\w-]+\.(?:mp4|m4a|webm|ts|aac|mkv)$/i.test(f) &&
                !/^cookies-.*\.txt$/i.test(f) &&
                f !== 'cookies.txt' &&
                !/^local_.*\.m3u8$/i.test(f) &&
                !f.toLowerCase().endsWith('.m3u8') &&
                !f.toLowerCase().endsWith('.mpd')
            );

          if (files.length === 0) {
            return reject(new Error('Birleştirilmiş medya dosyası bulunamadı.'));
          }

          const preferred =
            files.find((f) => f.toLowerCase().endsWith(preset.outputExt)) || files[0];
          const outputFilePath = path.join(workDir, preferred);

          // Minimum boyut (50 KB), uzantı (.unknown_video engeli) ve ikili medya imzası doğrulaması
          const validation = validateStreamOutputFile(outputFilePath);
          if (!validation.valid) {
            return reject(validation.error);
          }

          // İndirme sonrası ffmpeg -i ile Video: ve Audio: izi doğrulaması
          probeMediaTracksWithFfmpeg(ffmpegPath, outputFilePath)
            .then((trackInfo) => {
              const missingAudio =
                !preset.audioOnly && trackInfo.hasVideo && !trackInfo.hasAudio;
              resolve({
                status: 'completed',
                outputFilePath,
                outputFileName: preferred,
                hasVideo: trackInfo.hasVideo,
                hasAudio: trackInfo.hasAudio,
                sessionElapsedMs: Math.max(1, Date.now() - streamSessionStartedAt),
                warning: missingAudio ? MISSING_AUDIO_WARNING : null,
              });
            })
            .catch(() => {
              resolve({
                status: 'completed',
                outputFilePath,
                outputFileName: preferred,
                hasVideo: true,
                hasAudio: true,
                sessionElapsedMs: Math.max(1, Date.now() - streamSessionStartedAt),
                warning: null,
              });
            });
        });
      });
    };

    const promise = (async () => {
      const { ytDlpPath, ffmpegPath } = await this._ensureReady();
      fs.mkdirSync(workDir, { recursive: true });

      const preset = getQualityPreset(quality);
      const safeStem =
        path
          .basename(baseFileName, path.extname(baseFileName))
          .replace(/(?:\.(?:txt|m3u8|mpd|unknown_video))+$/i, '') || 'video';
      const outputTemplate = path.join(workDir, `${safeStem}.%(ext)s`);
      const initialUrl =
        isKnownVideoEmbedHost(url) && !isRawM3u8OrManifestUrl(url)
          ? normalizeEmbedFrameUrl(url) || url
          : url;

      const { rawFrameUrl, pageUrl: resolvedPageUrl, knownEmbedHost, fallbackUrls } =
        this._buildFallbackUrlChain(initialUrl, requestHeaders, frameUrl, pageUrl);
      const effectiveHeaders = this._withFrameRefererPriority(
        requestHeaders,
        rawFrameUrl,
        resolvedPageUrl,
        initialUrl
      );
      const isMaskedHls = isMaskedNonM3u8HlsUrl(initialUrl, streamType);
      const shouldPreserveUa = Boolean(requestHeaders?.['X-TurboIDM-Preserve-UA']) || isMaskedHls;
      const isDirectMp4Kind =
        String(streamType || '').toUpperCase() === 'MP4' ||
        /\.(?:mp4|webm|mkv)(?:$|[?#])/i.test(initialUrl);
      const localManifestFiles = [];

      const cookiesFilePath = this._createTempCookiesFile(
        workDir,
        effectiveHeaders,
        cookieItems,
        [initialUrl, url, rawFrameUrl, resolvedPageUrl, ...fallbackUrls]
      );

      const runAttemptWithRateLimitProtection = async (urlToTry, cookiesArg, attemptOpts = {}) => {
        try {
          return await runSingleAttempt(
            urlToTry,
            ytDlpPath,
            ffmpegPath,
            preset,
            outputTemplate,
            effectiveHeaders,
            cookiesArg,
            attemptOpts
          );
        } catch (err) {
          if (abortedReason) {
            return { status: abortedReason };
          }
          // 16 üzeri (ör. 32) kanalda sunucu 403/429 rate-limit döndürürse otomatik 16 kanala düş ve devam et
          if (activeConnections > 16 && isStreamRateLimitError(err)) {
            activeConnections = 16;
            if (onProgress) {
              onProgress({ connectionsFallback: 16 });
            }
            return runSingleAttempt(
              urlToTry,
              ytDlpPath,
              ffmpegPath,
              preset,
              outputTemplate,
              effectiveHeaders,
              cookiesArg,
              { ...attemptOpts, connectionsOverride: 16 }
            );
          }
          throw err;
        }
      };

      const attemptDownloadWithCookieFallback = async (urlToTry, attemptOpts = {}) => {
        if (!cookiesFilePath) {
          return this._runWithBrowserCookieFallback(
            urlToTry,
            null,
            useBrowserCookies,
            (browserName) =>
              runAttemptWithRateLimitProtection(urlToTry, null, {
                ...attemptOpts,
                cookiesFromBrowser: browserName,
              }),
            () => Boolean(abortedReason)
          );
        }
        try {
          return await runAttemptWithRateLimitProtection(urlToTry, cookiesFilePath, attemptOpts);
        } catch (cookieErr) {
          if (abortedReason) {
            return { status: abortedReason };
          }
          // Çerez dosyası denemesi başarısız olursa tarayıcı çerezi / çerezsiz modla bir kez daha dene
          try {
            return await this._runWithBrowserCookieFallback(
              urlToTry,
              null,
              useBrowserCookies,
              (browserName) =>
                runAttemptWithRateLimitProtection(urlToTry, null, {
                  ...attemptOpts,
                  cookiesFromBrowser: browserName,
                }),
              () => Boolean(abortedReason)
            );
          } catch (cookielessErr) {
            if (cookielessErr?.isRejectedStreamPayload) {
              throw cookielessErr;
            }
            throw tagAuthOrPrivateError(cookieErr);
          }
        }
      };

      let lastAttemptedUrl = initialUrl;
      try {
        try {
          lastAttemptedUrl = initialUrl;
          const primaryRes = await attemptDownloadWithCookieFallback(initialUrl, {
            forceGeneric: isMaskedHls,
            preserveUserAgent: shouldPreserveUa,
            enableFileUrls: false,
          });

          // Maskelenmiş HLS akışında yt-dlp doğrudan çalışıp ayrık .txt ses kanalını atlayarak sessiz MP4 ürettiyse,
          // ana manifestoda #EXT-X-MEDIA:TYPE=AUDIO varsa local_master.m3u8 üzerinden ses+görüntü birleştirmeyi dene
          if (
            primaryRes?.status === 'completed' &&
            primaryRes.warning &&
            isMaskedHls &&
            !preset.audioOnly &&
            !abortedReason
          ) {
            try {
              const manifestInfo = await this._prepareLocalM3u8Manifest({
                targetUrl: initialUrl,
                requestHeaders: effectiveHeaders,
                cookieItems,
                workDir,
              });
              localManifestFiles.push(...manifestInfo.createdFiles);
              if (manifestInfo.hasAudioMediaTag && !abortedReason) {
                safeDeleteFile(primaryRes.outputFilePath);
                return await attemptDownloadWithCookieFallback(manifestInfo.localMasterFileUrl, {
                  forceGeneric: false,
                  preserveUserAgent: true,
                  enableFileUrls: true,
                });
              }
            } catch {
              // Kurtarma başarısız olursa mevcut videoyu ses uyarısıyla koru
            }
          }

          return primaryRes;
        } catch (primaryErr) {
          if (abortedReason) return { status: abortedReason };
          // Private video / Sign in to confirm hatalarında sonsuz kurtarma döngüsüne sokmadan anında durdur!
          if (isAuthOrPrivateVideoError(primaryErr)) {
            throw tagAuthOrPrivateError(primaryErr);
          }
          let lastErr = primaryErr;
          let rejectedStreamErr = primaryErr?.isRejectedStreamPayload ? primaryErr : null;

          // 1) Ham .m3u8, doğrudan .mp4 veya yeni TLD'li gömülü oynatıcıda Unsupported URL alındıysa --force-generic-extractor ile dene
          if (
            !isMaskedHls &&
            isUnsupportedUrlError(lastErr) &&
            (isRawM3u8OrManifestUrl(initialUrl) || knownEmbedHost || isDirectMp4Kind)
          ) {
            try {
              lastAttemptedUrl = initialUrl;
              return await attemptDownloadWithCookieFallback(initialUrl, {
                forceGeneric: true,
                preserveUserAgent: shouldPreserveUa,
                enableFileUrls: false,
              });
            } catch (genericErr) {
              if (abortedReason) return { status: abortedReason };
              if (genericErr?.isRejectedStreamPayload) {
                rejectedStreamErr = genericErr;
              }
              lastErr = genericErr;
            }
          }

          // 2) Maskelenmiş (.txt vb.) HLS akışında veya CODECS eksik ayrık sesli .m3u8 Postprocessing hatasında
          // Node.js ile aynı başlıklarla fetch edip #EXTM3U kontrolü yap ve local_master.m3u8 üzerinden indir
          const isHlsPostprocessMapErr =
            identifyStreamKind(initialUrl, streamType) === 'HLS' &&
            /postprocessing:.*invalid argument/i.test(String(lastErr?.message || ''));

          if (isMaskedHls || isHlsPostprocessMapErr) {
            try {
              // Başarısız birleştirme denemesinden kalan ara .f*.mp4 parçalarını temizle
              for (const stale of fs.readdirSync(workDir)) {
                if (/\.f[\w-]+\.(?:mp4|m4a|webm|ts|aac|mkv)$/i.test(stale) || /\.temp\./i.test(stale)) {
                  safeDeleteFile(path.join(workDir, stale));
                }
              }

              const manifestInfo = await this._prepareLocalM3u8Manifest({
                targetUrl: initialUrl,
                requestHeaders: effectiveHeaders,
                cookieItems,
                workDir,
              });
              localManifestFiles.push(...manifestInfo.createdFiles);
              if (abortedReason) return { status: abortedReason };

              return await attemptDownloadWithCookieFallback(manifestInfo.localMasterFileUrl, {
                forceGeneric: false,
                preserveUserAgent: true,
                enableFileUrls: true,
              });
            } catch (localErr) {
              if (abortedReason) return { status: abortedReason };
              if (localErr?.isRejectedStreamPayload) {
                rejectedStreamErr = localErr;
              }
              lastErr = localErr;
            }
          }

          // 3) Hala başarısızsa fallbackUrls zincirini dene
          if (fallbackUrls.length > 0 && (isRecoverableStreamError(lastErr) || Boolean(rejectedStreamErr))) {
            for (const candidateUrl of fallbackUrls) {
              if (abortedReason) return { status: abortedReason };
              try {
                lastAttemptedUrl = candidateUrl;
                return await attemptDownloadWithCookieFallback(candidateUrl, {
                  forceGeneric: false,
                  preserveUserAgent: false,
                  enableFileUrls: false,
                });
              } catch (fbErr) {
                if (fbErr?.isRejectedStreamPayload) {
                  rejectedStreamErr = fbErr;
                }
                lastErr = fbErr;
              }
            }
          }

          // 4) Bölüm / dizi web sayfası ise (yt-dlp Unsupported URL döndürdüyse) HTML & <iframe> video çözücüyü dene
          if (
            !abortedReason &&
            !knownEmbedHost &&
            !isRawM3u8OrManifestUrl(initialUrl) &&
            !isMaskedHls &&
            isUnsupportedUrlError(lastErr)
          ) {
            try {
              const resolvedPage = await this.resolvePageStream(initialUrl, effectiveHeaders, {
                cookieItems,
                skipPrimaryYtDlp: true,
              });
              if (abortedReason) return { status: abortedReason };
              if (resolvedPage?.resolvedUrl && resolvedPage.resolvedUrl !== initialUrl) {
                lastAttemptedUrl = resolvedPage.resolvedUrl;
                const prevReferer = effectiveHeaders.Referer;
                if (resolvedPage.referer) {
                  effectiveHeaders.Referer = resolvedPage.referer;
                }
                try {
                  return await attemptDownloadWithCookieFallback(resolvedPage.resolvedUrl, {
                    forceGeneric: false,
                    preserveUserAgent: false,
                    enableFileUrls: false,
                  });
                } finally {
                  if (prevReferer !== undefined) {
                    effectiveHeaders.Referer = prevReferer;
                  }
                }
              }
            } catch (htmlResErr) {
              if (htmlResErr?.isHtmlPageNotMedia) {
                lastErr = htmlResErr;
              }
            }
          }

          if (rejectedStreamErr) {
            throw rejectedStreamErr;
          }
          if (lastErr?.isHtmlPageNotMedia) {
            throw lastErr;
          }
          if (isAuthOrPrivateVideoError(lastErr)) {
            throw tagAuthOrPrivateError(lastErr);
          }
          throw formatErrorWithLastUrl(lastErr, lastAttemptedUrl);
        }
      } finally {
        // İndirme tamamlandığında, duraklatıldığında, iptal edildiğinde veya hata aldığında geçici dosyaları sil
        safeDeleteFile(cookiesFilePath);
        for (const lf of localManifestFiles) {
          safeDeleteFile(lf);
        }
      }
    })();

    return {
      promise,
      pause: async () => {
        abortedReason = 'pause';
        await killProcessTree(childProc);
      },
      cancel: async () => {
        abortedReason = 'cancel';
        await killProcessTree(childProc);
      },
    };
  }
}

module.exports = {
  StreamEngine,
  MIN_VALID_STREAM_BYTES,
  DEFAULT_STREAM_CONNECTIONS,
  MAX_STREAM_CONNECTIONS,
  MISSING_AUDIO_WARNING,
  BROWSER_COOKIE_CANDIDATES,
  HTML_NOT_MEDIA_ERROR_MESSAGE,
  createHtmlNotMediaError,
  isAuthOrPrivateVideoError,
  isBrowserCookieAccessError,
  extractYoutubePlaylistId,
  buildPlaylistContextualUrl,
  extractYoutubeVideoIdFromAny,
  sanitizePlaylistFolderName,
  formatPlaylistDuration,
  parseFlatPlaylistJson,
  extractHtmlPageTitle,
  isCloudflareOrBotBlockTitle,
  sanitizeResolvedEpisodeTitle,
  isCapturedMediaStreamUrl,
  extractMediaCandidatesFromHtml,
  clampStreamConnections,
  isStreamRateLimitError,
  getYtDlpReleaseAssetName,
  formatYtDlpRateLimit,
  QUALITY_PRESETS,
  STANDARD_RESOLUTION_HEIGHTS,
  buildHeightFormatSelector,
  formatResolutionLabel,
  getQualityPreset,
  resolveStreamCategory,
  identifyStreamKind,
  isStreamOrYoutubeUrl,
  isMaskedNonM3u8HlsUrl,
  isRecoverableStreamError,
  isKnownVideoEmbedHost,
  normalizeEmbedFrameUrl,
  parseImpersonateTargetsOutput,
  extractYtDlpErrorMessage,
  buildNetscapeCookiesContent,
  parseYtDlpProgressLine,
  validateStreamOutputFile,
  rewriteM3u8ToAbsoluteUrls,
  parseFfmpegMediaStreams,
  probeMediaTracksWithFfmpeg,
};
