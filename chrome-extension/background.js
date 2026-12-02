/**
 * TurboIDM Manifest V3 Arka Plan Servis Çalışanı (Service Worker)
 * - Otomatik dosya indirme yakalama (chrome.downloads.onDeterminingFilename)
 * - Media Sniffer / Video Akış Yakalayıcı (chrome.webRequest.onHeadersReceived)
 * - Sağ tık menüsü ("TurboIDM ile İndir")
 * - Oturum çerezlerini (chrome.cookies.getAll) ve Referer/User-Agent başlıklarını iletme
 */

const BRIDGE_HOST = '127.0.0.1';
const PORT_START = 17890;
const PORT_END = 17899;
const BRIDGE_TOKEN = 'turboidm-local-bridge-v1';
const CONTEXT_MENU_ID = 'turboidm-download-item';
const MIN_VIDEO_BYTES = 2 * 1024 * 1024; // 2 MB altındaki küçük reklam/önizleme (.mp4 / .webm) videolarını filtrele
const MAX_MEDIA_PER_TAB = 50;

const DEFAULT_CAPTURED_EXTENSIONS = [
  '.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz', '.tgz',
  '.mp4', '.mkv', '.avi', '.mov', '.webm', '.flv', '.wmv', '.m4v',
  '.mp3', '.flac', '.wav', '.m4a',
  '.iso', '.exe', '.msi', '.dmg', '.apk',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.epub'
];

// Yoksayılacak küçük video segmenti ve statik kod/yazı tipi uzantıları
// Not: .txt, .png, .jpg, .html uzantıları maskelenmiş HLS manifestolarında kullanılabildiği için burada engellenmez
const IGNORED_SEGMENT_EXTS = new Set([
  '.ts', '.m4s', '.cmfv', '.cmfa', '.fmp4', '.aac', '.vtt', '.webvtt', '.srt', '.key',
  '.gif', '.webp', '.avif', '.svg', '.ico',
  '.js', '.mjs', '.css', '.woff', '.woff2', '.ttf', '.map', '.wasm'
]);

const NON_MEDIA_MIMES = new Set([
  'text/html',
  'text/css',
  'text/javascript',
  'application/javascript',
  'application/x-javascript',
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/svg+xml',
  'font/woff',
  'font/woff2',
]);

const STREAM_MIME_MAP = {
  'video/mp4': 'MP4',
  'video/webm': 'WEBM',
  'video/x-matroska': 'MKV',
  'application/vnd.apple.mpegurl': 'HLS M3U8',
  'application/x-mpegurl': 'HLS M3U8',
  'audio/mpegurl': 'HLS M3U8',
  'audio/x-mpegurl': 'HLS M3U8',
  'application/dash+xml': 'DASH MPD',
};

let cachedActivePort = PORT_START;
const handledDownloadIds = new Set();
const tabPageUrls = new Map();
const tabWriteLocks = new Map();
const pendingMaskedRequests = new Map();
const outgoingRequestHeaders = new Map();
const activeTabCapsuleOwners = new Map(); // tabId -> { frameId, hasDirectVideo, score, updatedAt }

// Session storage erişimini güvenli hale getir
const sessionStore = chrome.storage.session || chrome.storage.local;

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.local.get(['autoCapture', 'capturedExtensions']);
  if (typeof stored.autoCapture !== 'boolean') {
    await chrome.storage.local.set({ autoCapture: true });
  }
  if (!Array.isArray(stored.capturedExtensions)) {
    await chrome.storage.local.set({ capturedExtensions: DEFAULT_CAPTURED_EXTENSIONS });
  }

  setupContextMenu();
  await checkTurboIdmStatus();
});

chrome.runtime.onStartup.addListener(() => {
  setupContextMenu();
  checkTurboIdmStatus();
});

function setupContextMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: CONTEXT_MENU_ID,
      title: 'TurboIDM ile İndir',
      contexts: ['link', 'video', 'audio'],
    });
  });
}

function isHttpUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function extractHttpOrigin(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      return u.origin;
    }
  } catch {
    // ignore
  }
  return '';
}

function detectDirectVideoPage(rawUrl) {
  if (!isHttpUrl(rawUrl)) return null;
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    const pathLower = u.pathname.toLowerCase();

    if (
      (host === 'youtube.com' || host.endsWith('.youtube.com')) &&
      (pathLower.startsWith('/watch') || pathLower.startsWith('/shorts'))
    ) {
      return { platform: 'YouTube', streamType: 'YOUTUBE' };
    }

    if ((host === 'youtu.be' || host.endsWith('.youtu.be')) && u.pathname.length > 1) {
      return { platform: 'YouTube', streamType: 'YOUTUBE' };
    }

    if (
      (host === 'dailymotion.com' || host.endsWith('.dailymotion.com')) &&
      pathLower.startsWith('/video')
    ) {
      return { platform: 'Dailymotion', streamType: 'HLS' };
    }
  } catch {
    // ignore
  }
  return null;
}

function cleanPageTitleToFileName(rawTitle = '') {
  const cleaned = String(rawTitle || '')
    .replace(/\s*[-|–]\s*(YouTube|Dailymotion|İzle|Izle|HD İzle).*$/i, '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned ? `${cleaned}.mp4` : '';
}

function isGenericOrMaskedStreamName(fileName = '') {
  const lower = String(fileName || '').trim().toLowerCase();
  if (!lower) return true;
  if (
    lower.endsWith('.txt') ||
    lower.endsWith('.m3u8') ||
    lower.endsWith('.mpd') ||
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.html') ||
    lower.endsWith('.htm') ||
    lower.endsWith('.php')
  ) {
    return true;
  }
  const stem = lower.replace(/\.[a-z0-9]+$/i, '');
  return new Set([
    'master',
    'playlist',
    'index',
    'manifest',
    'videoplayback',
    'stream',
    'play',
    'video',
    'chunklist',
    'preview',
    'view',
    'edit',
    'video_ext',
    'shell',
    'embed',
    'player',
  ]).has(stem);
}

/**
 * Gömülü <iframe> oynatıcı adreslerini (Rumble, Google Drive/Docs, VK, OK.ru, Sibnet,
 * Vidmoly, Streamtape, Dailymotion, Uqload, VOE vb.) tespit eder.
 */
function detectKnownPlayerIframe(rawUrl) {
  if (!isHttpUrl(rawUrl)) return null;
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    const pathLower = u.pathname.toLowerCase();

    // Alt çerçeve içindeki statik betik/resim/stil dosyalarını oynatıcı sayfası sanma
    if (/\.(?:js|mjs|css|png|jpe?g|gif|svg|ico|woff2?|ttf|json|xml)$/i.test(pathLower)) {
      return null;
    }

    if ((host === 'rumble.com' || host.endsWith('.rumble.com')) && pathLower.startsWith('/embed/')) {
      return { playerName: 'Rumble', type: 'OYNATICI (yt-dlp)' };
    }
    if (host === 'drive.google.com' && pathLower.startsWith('/file/')) {
      return { playerName: 'Google Drive', type: 'OYNATICI (yt-dlp)' };
    }
    if (host === 'docs.google.com' && pathLower.startsWith('/file/')) {
      return { playerName: 'Google Docs', type: 'OYNATICI (yt-dlp)' };
    }
    if ((host === 'vk.com' || host.endsWith('.vk.com')) && pathLower.startsWith('/video_ext.php')) {
      return { playerName: 'VK Video', type: 'OYNATICI (yt-dlp)' };
    }
    if (host === 'vkvideo.ru' || host.endsWith('.vkvideo.ru')) {
      if (pathLower.length > 1) {
        return { playerName: 'VK Video', type: 'OYNATICI (yt-dlp)' };
      }
    }
    if ((host === 'ok.ru' || host.endsWith('.ok.ru')) && pathLower.startsWith('/videoembed/')) {
      return { playerName: 'OK.ru', type: 'OYNATICI (yt-dlp)' };
    }
    if (host === 'video.sibnet.ru' || (host.endsWith('.sibnet.ru') && pathLower.includes('shell.php'))) {
      if (pathLower.length > 1) {
        return { playerName: 'Sibnet', type: 'OYNATICI (yt-dlp)' };
      }
    }
    if (/(?:^|\.)vidmoly\.[a-z0-9.-]+$/i.test(host) && pathLower.length > 1) {
      return { playerName: 'Vidmoly', type: 'OYNATICI (yt-dlp)' };
    }
    if (/(?:^|\.)streamtape\.[a-z0-9.-]+$/i.test(host) && pathLower.length > 1) {
      return { playerName: 'Streamtape', type: 'OYNATICI (yt-dlp)' };
    }
    if ((host === 'dailymotion.com' || host.endsWith('.dailymotion.com')) && pathLower.startsWith('/embed/')) {
      return { playerName: 'Dailymotion', type: 'OYNATICI (yt-dlp)' };
    }
    if (host === 'geo.dailymotion.com' && pathLower.length > 1) {
      return { playerName: 'Dailymotion', type: 'OYNATICI (yt-dlp)' };
    }
    if (/(?:^|\.)uqload\.[a-z0-9.-]+$/i.test(host) && pathLower.length > 1) {
      return { playerName: 'Uqload', type: 'OYNATICI (yt-dlp)' };
    }
    if ((host === 'voe.sx' || host.endsWith('.voe.sx')) && pathLower.length > 1) {
      return { playerName: 'VOE', type: 'OYNATICI (yt-dlp)' };
    }
    if (/(?:^|\.)mp4upload\.[a-z0-9.-]+$/i.test(host) && pathLower.length > 1) {
      return { playerName: 'MP4Upload', type: 'OYNATICI (yt-dlp)' };
    }
    if (/(?:^|\.)filemoon\.[a-z0-9.-]+$/i.test(host) && pathLower.length > 1) {
      return { playerName: 'Filemoon', type: 'OYNATICI (yt-dlp)' };
    }
    if (/(?:^|\.)(?:doodstream|dood|d000d|ds2play)\.[a-z0-9.-]+$/i.test(host) && pathLower.length > 1) {
      return { playerName: 'Doodstream', type: 'OYNATICI (yt-dlp)' };
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * Anime / dizi bölüm URL'sindeki bölüm sayısını otomatik algılar ve yıldızlı (*) şablon üretir.
 * Örnekler: .../bolum-131 -> .../bolum-*, .../131-bolum -> .../*-bolum, ?ep=131 -> ?ep=*
 */
function detectEpisodeUrlPattern(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let u;
  try {
    u = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;

  const origin = u.origin;
  const tail = `${u.pathname}${u.search}`;

  const buildFromMatch = (startIdx, endIdx, digitsStr) => {
    const epNum = parseInt(digitsStr, 10);
    if (!Number.isFinite(epNum) || epNum < 0) return null;
    const padLength = digitsStr.length > 1 && digitsStr.startsWith('0') ? digitsStr.length : 1;
    const templateTail = `${tail.slice(0, startIdx)}*${tail.slice(endIdx)}`;
    return {
      detected: true,
      episodeNumber: epNum,
      padLength,
      templateUrl: `${origin}${templateTail}`,
    };
  };

  // 1) Sorgu parametresi (?bolum=131, &ep=131, &episode=131)
  const queryRegex = /([?&](?:bolum|bölüm|b%c3%b6l%c3%bcm|episode|ep)=)(\d+)/gi;
  let qMatch;
  let lastQ = null;
  while ((qMatch = queryRegex.exec(tail)) !== null) {
    lastQ = qMatch;
  }
  if (lastQ) {
    const numStart = lastQ.index + lastQ[1].length;
    return buildFromMatch(numStart, numStart + lastQ[2].length, lastQ[2]);
  }

  // 2) Yol içinde bolum-131 / episode-131 / ep-131 / part-131 (1080p/720p çözünürlükleri ve 131-bolum kalıbı hariç)
  const afterKeywordRegex =
    /(?<!\d[-_/.]*)((?:^|[-_/.])(?:bolum|bölüm|b%c3%b6l%c3%bcm|episode|ep|part)[-_/\s.]*)(\d+)(?![0-9pPkK])/gi;
  let akMatch;
  let lastAk = null;
  while ((akMatch = afterKeywordRegex.exec(u.pathname)) !== null) {
    lastAk = akMatch;
  }
  if (lastAk) {
    const numStart = lastAk.index + lastAk[1].length;
    return buildFromMatch(numStart, numStart + lastAk[2].length, lastAk[2]);
  }

  // 3) Yol içinde 131-bolum / 131.bolum / 131-episode
  const beforeKeywordRegex = /(\d+)([-_/\s.]*(?:bolum|bölüm|b%c3%b6l%c3%bcm|episode|ep)(?:\b|[-_/.]))/gi;
  let bkMatch;
  let lastBk = null;
  while ((bkMatch = beforeKeywordRegex.exec(u.pathname)) !== null) {
    lastBk = bkMatch;
  }
  if (lastBk) {
    const numStart = lastBk.index;
    return buildFromMatch(numStart, numStart + lastBk[1].length, lastBk[1]);
  }

  // 4) Yedek: pathname içindeki son sayı (çözünürlük ve sezon ifadeleri hariç)
  const fallbackMatches = [];
  const numRegex = /\d+/g;
  let nm;
  while ((nm = numRegex.exec(u.pathname)) !== null) {
    const digits = nm[0];
    const idx = nm.index;
    const after = u.pathname.slice(idx + digits.length, idx + digits.length + 8).toLowerCase();
    const before = u.pathname.slice(Math.max(0, idx - 8), idx).toLowerCase();
    if (
      /^p(?:\b|[-_/.])/.test(after) &&
      ['2160', '1440', '1080', '720', '480', '360', '240'].includes(digits)
    ) {
      continue;
    }
    if (/(?:sezon|season)[-_.]?$/.test(before) || /^[-_.]?(?:sezon|season)/.test(after)) {
      continue;
    }
    fallbackMatches.push({ index: idx, digits });
  }

  if (fallbackMatches.length > 0) {
    const picked = fallbackMatches[fallbackMatches.length - 1];
    return buildFromMatch(picked.index, picked.index + picked.digits.length, picked.digits);
  }

  return null;
}

const SEQ_CAPTURE_STORAGE_KEY = 'turboidm_seq_capture';
const seqTabCaptureWaiters = new Map(); // tabId -> (mediaItem) => void
let seqCaptureState = {
  running: false,
  cancelled: false,
  templateUrl: '',
  padLength: 1,
  startEpisode: 1,
  endEpisode: 1,
  waitSeconds: 5,
  currentEpisode: null,
  completedSteps: 0,
  totalEpisodes: 0,
  capturedCount: 0,
  failedCount: 0,
  activeWorkerTabId: null,
  statusText: '',
  results: [],
};

async function persistSeqCaptureState() {
  try {
    await sessionStore.set({ [SEQ_CAPTURE_STORAGE_KEY]: { ...seqCaptureState } });
  } catch {
    // ignore storage write error
  }
}

function notifySequentialTabStreamCaptured(tabId, mediaItem) {
  if (!mediaItem || typeof tabId !== 'number') return;
  const waiter = seqTabCaptureWaiters.get(tabId);
  if (!waiter) return;

  // Yalnızca gerçek .m3u8 / .mpd / .mp4 / .webm / .mkv / akış yanıtlarında anında tetikle
  if (mediaItem.playlistRole === 'PLAYER_IFRAME') return;

  if (mediaItem.playlistRole === 'SUB_VIDEO_ONLY') {
    // Sessiz alt akış geldiyse 350ms içinde ana MASTER playlist yakalanması için kısa bekle
    setTimeout(async () => {
      const stillWaiting = seqTabCaptureWaiters.get(tabId);
      if (!stillWaiting) return;
      try {
        const key = getTabStorageKey(tabId);
        const stored = await sessionStore.get(key);
        const list = Array.isArray(stored[key]) ? stored[key] : [];
        const master = list.find((it) => it.playlistRole === 'MASTER');
        seqTabCaptureWaiters.delete(tabId);
        stillWaiting(master || mediaItem);
      } catch {
        seqTabCaptureWaiters.delete(tabId);
        stillWaiting(mediaItem);
      }
    }, 350);
    return;
  }

  seqTabCaptureWaiters.delete(tabId);
  waiter(mediaItem);
}

function extractFileNameFromUrl(rawUrl, fallbackType = '') {
  try {
    const u = new URL(rawUrl);
    const pathname = u.pathname || '';
    const base = decodeURIComponent(pathname.split('/').pop() || '').trim();
    if (base && base !== '/') {
      return base;
    }
  } catch {
    // ignore
  }
  if (fallbackType === 'HLS M3U8') return 'playlist.m3u8';
  if (fallbackType === 'DASH MPD') return 'manifest.mpd';
  if (fallbackType === 'WEBM') return 'video.webm';
  return 'video.mp4';
}

function getExtensionLower(fileNameOrUrl) {
  const clean = (fileNameOrUrl || '').split('?')[0].split('#')[0];
  const lastDot = clean.lastIndexOf('.');
  const lastSlash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  if (lastDot > lastSlash && lastDot !== -1) {
    return clean.slice(lastDot).toLowerCase();
  }
  return '';
}

function getTabStorageKey(tabId) {
  return `media_tab_${tabId}`;
}

function withTabLock(tabId, fn) {
  const prev = tabWriteLocks.get(tabId) || Promise.resolve();
  const next = prev.then(fn, fn).finally(() => {
    if (tabWriteLocks.get(tabId) === next) {
      tabWriteLocks.delete(tabId);
    }
  });
  tabWriteLocks.set(tabId, next);
  return next;
}

async function setTabMediaBadge(tabId, count) {
  try {
    if (count > 0) {
      await chrome.action.setBadgeText({ tabId, text: String(count) });
      await chrome.action.setBadgeBackgroundColor({ tabId, color: '#2563eb' });
    } else {
      await chrome.action.setBadgeText({ tabId, text: '' });
    }
  } catch {
    // Sekme bu sırada kapanmış olabilir
  }
}

async function notifyTabMediaChanged(tabId, items) {
  if (typeof tabId !== 'number' || tabId < 0) return;
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: 'TURBOIDM_TAB_MEDIA_UPDATED',
      tabId,
      items: Array.isArray(items) ? items : [],
    });
  } catch {
    // Sekmede içerik betiği henüz hazır olmayabilir veya kısıtlı sayfa (chrome://) olabilir
  }
}

async function clearTabMedia(tabId, removeUrlCache = false) {
  if (typeof tabId !== 'number' || tabId < 0) return;
  activeTabCapsuleOwners.delete(tabId);
  if (removeUrlCache) {
    tabPageUrls.delete(tabId);
  }
  await withTabLock(tabId, async () => {
    await sessionStore.remove(getTabStorageKey(tabId));
    await setTabMediaBadge(tabId, 0);
    await notifyTabMediaChanged(tabId, []);
  });
}

// Sekme kapandığında yakalanan medya listesini temizle
chrome.tabs.onRemoved.addListener((tabId) => {
  clearTabMedia(tabId, true);
});

// Sekmede yeni sayfaya geçildiğinde o sekmenin medya listesini temizle
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url) {
    const prevUrl = tabPageUrls.get(tabId);
    const nextClean = changeInfo.url.split('#')[0];
    const prevClean = (prevUrl || '').split('#')[0];
    tabPageUrls.set(tabId, changeInfo.url);

    if (prevClean && prevClean !== nextClean) {
      clearTabMedia(tabId, false);
    }
  } else if (changeInfo.status === 'loading' && tab?.url) {
    tabPageUrls.set(tabId, tab.url);
  }
});

function matchMaskedStreamUrlPattern(rawUrl) {
  if (!isHttpUrl(rawUrl) || isNoisySegmentUrl(rawUrl)) return null;
  try {
    const u = new URL(rawUrl);
    const pathLower = u.pathname.toLowerCase();
    const fullLower = `${pathLower}${u.search.toLowerCase()}`;

    // PWA site manifest ve statik JSON yapılandırma dosyalarını hariç tut
    if (/(?:^|\/)(?:site\.webmanifest|manifest\.json)$/.test(pathLower) || pathLower.endsWith('.json')) {
      return null;
    }

    // Maskelenmiş HLS / DASH Manifesto kalıpları (.txt, .png, .jpg, .html veya uzantısız yollar dahil):
    // master, playlist, chunklist, index-, manifest, /hls/, /dash/, /m3u8
    if (
      /\/(?:m3u8|hls|dash)(?:\/|$|[?&.])/i.test(fullLower) ||
      /[?&]type=(?:m3u8|mpd|hls|dash)/i.test(fullLower) ||
      /(?:^|\/)(?:master|playlist|chunklist)(?:[-_.][^/]*)?$/i.test(pathLower) ||
      /(?:^|\/)index-(?:f\d+|v\d+|a\d+|m3u8)[^/]*$/i.test(pathLower) ||
      /(?:^|\/)manifest(?:\.(?:m3u8|mpd|txt|png|jpe?g|html?|xml))?(?:\/|$)/i.test(pathLower)
    ) {
      return 'MANIFEST';
    }

    // Maskelenmiş doğrudan video akış kalıpları: videoplayback, mime=video
    if (/videoplayback/i.test(fullLower) || /[?&]mime=video(?:%2f|\/)/i.test(fullLower)) {
      return 'VIDEO';
    }
  } catch {
    return null;
  }
  return null;
}

// Ana çerçeve (main_frame) yenilemelerinde eski medyaları sıfırla ve maskelenmiş akış yönlendirmelerini izle
chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0 || !isHttpUrl(details.url)) return;

    if (details.type === 'main_frame') {
      tabPageUrls.set(details.tabId, details.url);
      clearTabMedia(details.tabId, false);
      return;
    }

    const maskedKind = matchMaskedStreamUrlPattern(details.url);
    if (maskedKind) {
      pendingMaskedRequests.set(details.requestId, {
        kind: maskedKind,
        initialUrl: details.url,
        createdAt: Date.now(),
      });
      setTimeout(() => pendingMaskedRequests.delete(details.requestId), 30000);
    }
  },
  { urls: ['<all_urls>'] }
);

function getHeaderValue(headers, targetName) {
  if (!Array.isArray(headers)) return '';
  const lower = targetName.toLowerCase();
  const found = headers.find((h) => h.name && h.name.toLowerCase() === lower);
  return found?.value || '';
}

function parseResponseTotalSize(responseHeaders) {
  // 206 Partial Content yanıtlarında Content-Range toplam boyutu verir (bytes 0-1023/52428800)
  const contentRange = getHeaderValue(responseHeaders, 'content-range');
  if (contentRange) {
    const match = contentRange.match(/\/(\d+)\s*$/);
    if (match && match[1]) {
      const total = parseInt(match[1], 10);
      if (Number.isFinite(total) && total > 0) return total;
    }
  }

  const contentLength = getHeaderValue(responseHeaders, 'content-length');
  if (contentLength) {
    const len = parseInt(contentLength, 10);
    if (Number.isFinite(len) && len >= 0) return len;
  }

  return null;
}

function isNoisySegmentUrl(rawUrl) {
  const ext = getExtensionLower(rawUrl);
  if (IGNORED_SEGMENT_EXTS.has(ext)) return true;

  try {
    const u = new URL(rawUrl);
    const pathLower = u.pathname.toLowerCase();
    const searchLower = u.search.toLowerCase();
    const fullLower = `${pathLower}${searchLower}`;

    // Byte-range parça isteklerini (range=, bytestart=, byteend=) yakalama listesine ekleme
    if (/(?:^|[?&;])(?:range|bytestart|byteend)=/i.test(searchLower) || /\/range=/i.test(pathLower)) {
      return true;
    }

    // .ts, .m4s, .aac, .vtt uzantılı HLS/DASH parçalarını (matris parametreli olsa bile) kesinlikle ele
    if (/\.(?:ts|m4s|aac|vtt|webvtt|cmfv|cmfa|fmp4|m4f)(?:$|[?#;])/i.test(fullLower)) {
      return true;
    }

    // Parça / init / /seg-, /chunk-, /frag- segment kalıpları (.m3u8 ve .mpd ana listeleri hariç)
    if (!pathLower.endsWith('.m3u8') && !pathLower.endsWith('.mpd')) {
      if (
        /\/(?:seg|chunk|frag|segment|fragment)-/i.test(fullLower) ||
        /(?:^|\/)(?:init|seg|segment|frag|fragment|chunk)[-_0-9]*\.(?:mp4|webm|mkv|m4s|ts|aac|vtt|m4a|bin)$/i.test(
          pathLower
        ) ||
        /\.(?:ts|m4s)(?:$|\?)/i.test(pathLower)
      ) {
        return true;
      }
    }
  } catch {
    return true;
  }

  return false;
}

function classifyMediaStream(rawUrl, responseHeaders, requestId = '', resourceType = '') {
  const pendingMasked = requestId ? pendingMaskedRequests.get(requestId) : null;
  if (!isHttpUrl(rawUrl) || isNoisySegmentUrl(rawUrl)) {
    return null;
  }

  // Ana sayfa veya alt sayfa HTML çerçeve yüklemelerini ham medya akışı olarak sınıflandırma
  if (resourceType === 'main_frame' || resourceType === 'sub_frame') {
    return null;
  }

  const rawContentType = getHeaderValue(responseHeaders, 'content-type');
  const mime = rawContentType.split(';')[0].trim().toLowerCase();
  const ext = getExtensionLower(rawUrl);
  const lowerUrl = rawUrl.toLowerCase();
  const transferEncoding = getHeaderValue(responseHeaders, 'transfer-encoding').toLowerCase();
  const isChunked = transferEncoding.includes('chunked');
  const totalSize = parseResponseTotalSize(responseHeaders);
  const maskedKind = matchMaskedStreamUrlPattern(rawUrl) || pendingMasked?.kind || null;

  let streamType = null;
  let isManifestPlaylist = false;

  // 1) Standart MIME Type kontrolü
  if (STREAM_MIME_MAP[mime]) {
    streamType = STREAM_MIME_MAP[mime];
    isManifestPlaylist = streamType === 'HLS M3U8' || streamType === 'DASH MPD';
  }

  // 2) Standart URL / Uzantı kontrolü (.mp4, .m3u8, .mpd, .webm, .mkv)
  if (!streamType && !NON_MEDIA_MIMES.has(mime)) {
    if (ext === '.m3u8' || /\.m3u8(?:$|[?#])/i.test(lowerUrl)) {
      streamType = 'HLS M3U8';
      isManifestPlaylist = true;
    } else if (ext === '.mpd' || /\.mpd(?:$|[?#])/i.test(lowerUrl)) {
      streamType = 'DASH MPD';
      isManifestPlaylist = true;
    } else if (ext === '.webm' || /\.webm(?:$|[?#])/i.test(lowerUrl)) {
      streamType = 'WEBM';
    } else if (ext === '.mkv' || /\.mkv(?:$|[?#])/i.test(lowerUrl)) {
      streamType = 'MKV';
    } else if (ext === '.mp4' || /\.mp4(?:$|[?#])/i.test(lowerUrl)) {
      streamType = 'MP4';
    }
  }

  // 3) Maskelenmiş Akış Kalıpları (.txt, .png, .jpg, .html veya uzantısız yollar + application/octet-stream, image/*, text/* dahil)
  if (!streamType) {
    if (maskedKind === 'MANIFEST') {
      streamType = 'Akış (HLS/MP4)';
      isManifestPlaylist = true;
    } else if (maskedKind === 'VIDEO') {
      if (isChunked || totalSize === null || totalSize >= MIN_VIDEO_BYTES) {
        streamType = 'Akış (HLS/MP4)';
        isManifestPlaylist = false;
      }
    } else if (
      !NON_MEDIA_MIMES.has(mime) &&
      (mime === 'application/octet-stream' || mime === 'binary/octet-stream') &&
      totalSize !== null &&
      totalSize >= MIN_VIDEO_BYTES &&
      /(?:video|stream|media|play)/i.test(lowerUrl)
    ) {
      streamType = 'Akış (HLS/MP4)';
      isManifestPlaylist = false;
    }
  }

  if (!streamType) return null;

  // Reklam / Gürültü Filtresi: Boyutu bilinen .mp4 / .webm / ikili video dosyalarında 2 MB altını ele;
  // boyutu bilinmeyen veya chunked manifestoları (.m3u8, master.txt vb.) her zaman listeye al
  if (!isManifestPlaylist && !isChunked && totalSize !== null && totalSize < MIN_VIDEO_BYTES) {
    return null;
  }

  return {
    type: streamType,
    size: isManifestPlaylist ? null : totalSize,
  };
}

/**
 * Aynı videonun tekilleştirilmesi için temel URL (origin + pathname) bazlı anahtar üretir.
 * Yalnızca videoyu sorgu parametresiyle tanımlayan oynatıcı uçlarında (watch?v=, videoid=, id= vb.) kimlik parametresini korur.
 */
function buildMediaDedupeKey(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const preservedIdentityKeys = ['v', 'video', 'videoid', 'oid', 'id', 'docid', 'clip_id'];
    const keptParams = [];
    for (const key of preservedIdentityKeys) {
      const val = u.searchParams.get(key);
      if (val) {
        keptParams.push(`${key}=${val}`);
      }
    }
    const base = `${u.origin}${u.pathname}`;
    return keptParams.length > 0 ? `${base}?${keptParams.join('&')}` : base;
  } catch {
    return String(rawUrl || '').split('#')[0].split('?')[0];
  }
}

/**
 * HLS / DASH akış URL'sinin ana master playlist mi yoksa tekil alt akış (index-v1 sadece görüntü,
 * index-a1 sadece ses veya çözünürlük alt varyantı) mı olduğunu sınıflandırır.
 */
function classifyHlsPlaylistRole(rawUrl, streamType = '') {
  const upperType = String(streamType || '').toUpperCase();
  const isPlaylistType =
    upperType.includes('HLS') ||
    upperType.includes('M3U8') ||
    upperType.includes('DASH') ||
    upperType.includes('MPD') ||
    upperType.includes('AKIŞ');
  if (!isPlaylistType) return null;

  try {
    const u = new URL(rawUrl);
    const pathLower = u.pathname.toLowerCase();
    const baseName = decodeURIComponent(pathLower.split('/').pop() || '');

    // 1) Sadece ses içeren alt akışlar (index-a1, tracks-a1, chunklist_*_ao, audio/*.m3u8)
    if (
      /(?:^|[/_.-])index[-_]?a\d+(?![-_]?v\d+)(?:[/_.-]|$)/i.test(pathLower) ||
      /\/tracks-a\d+\//i.test(pathLower) ||
      /chunklist[^/]*_ao(?:_|\.)/i.test(pathLower) ||
      /\/audio\/[^/]*\.(?:m3u8|txt)$/i.test(pathLower) ||
      /^(?:audio|sound|aac|opus)[-_]?\d*\.(?:m3u8|txt)$/i.test(baseName)
    ) {
      return 'SUB_AUDIO_ONLY';
    }

    // 2) Sadece görüntü içeren sessiz alt akışlar (index-v1, tracks-v1, chunklist_*_vo)
    // Not: index-v1-a1 gibi birleşik görüntü+ses alt listeleri SUB_VIDEO_ONLY sayılmaz, VARIANT sayılır
    if (
      /(?:^|[/_.-])index[-_]?v\d+(?![-_]?a\d+)(?:[/_.-]|$)/i.test(pathLower) ||
      /\/tracks-v\d+\//i.test(pathLower) ||
      /chunklist[^/]*_vo(?:_|\.)/i.test(pathLower) ||
      /^(?:video[-_]?only|v\d+)\.(?:m3u8|txt)$/i.test(baseName)
    ) {
      return 'SUB_VIDEO_ONLY';
    }

    // 3) Ana Master Playlist (master.m3u8, master.txt, playlist.m3u8, manifest.mpd)
    if (
      /^(?:master|playlist|manifest)(?:[-_][^/]*)?\.(?:m3u8|txt|mpd)$/i.test(baseName) ||
      /\/master(?:\/|$)/i.test(pathLower)
    ) {
      return 'MASTER';
    }

    // 4) Tekil kalite alt varyantları (720p.m3u8, 1080p.txt, index-v1-a1.m3u8, chunklist_*.m3u8)
    if (
      /^(?:chunklist|variant|level)[^/]*\.(?:m3u8|txt)$/i.test(baseName) ||
      /^\d{3,4}p?\.(?:m3u8|txt)$/i.test(baseName) ||
      /index[-_]?v\d+[-_]?a\d+/i.test(baseName)
    ) {
      return 'VARIANT';
    }
  } catch {
    // ignore
  }

  return 'PLAYLIST';
}

/**
 * Aynı video akışına ait master playlist ve alt akışları (index-v1, index-a1, 720p/index.m3u8 vb.)
 * eşleştirmek için ortak akış kök anahtarını çıkarır.
 */
function getHlsStreamGroupKey(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length > 0) {
      parts.pop(); // dosya adını çıkar
    }
    // Alt akış klasörlerini (/tracks-v1, /tracks-a1, /audio, /video, /720p vb.) kırp
    while (
      parts.length > 0 &&
      /^(?:tracks-[va]\d+|audio|video|v\d+|a\d+|\d{3,4}p|level_\d+|variant[-_]?\d+)$/i.test(
        parts[parts.length - 1]
      )
    ) {
      parts.pop();
    }
    return `${u.origin}/${parts.join('/')}`.toLowerCase();
  } catch {
    return rawUrl;
  }
}

function isSameStreamContext(itemA, groupKey, frameUrl, hostName) {
  if (!itemA) return false;
  if (itemA.streamGroupKey && groupKey && itemA.streamGroupKey === groupKey) {
    return true;
  }
  if (frameUrl && itemA.frameUrl && itemA.frameUrl === frameUrl) {
    return true;
  }
  try {
    if (hostName && new URL(itemA.url).hostname.toLowerCase() === hostName) {
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

/**
 * Ağ Akış Yakalayıcı (Media Sniffer)
 * Aktif sekmelerden (tabId >= 0) geçen .mp4, .m3u8, .mpd, .webm medya yanıtlarını dinler.
 */
// Tarayıcıdan çıkan medya/manifest isteklerinin gerçek Referer, Origin ve User-Agent başlıklarını yakala
try {
  chrome.webRequest.onBeforeSendHeaders.addListener(
    (details) => {
      if (details.tabId < 0 || !isHttpUrl(details.url)) return;
      if (isNoisySegmentUrl(details.url)) return;

      const reqHeaders = details.requestHeaders || [];
      const referer = getHeaderValue(reqHeaders, 'referer');
      const origin = getHeaderValue(reqHeaders, 'origin');
      const userAgent = getHeaderValue(reqHeaders, 'user-agent');

      if (referer || origin || userAgent) {
        outgoingRequestHeaders.set(details.requestId, {
          referer,
          origin,
          userAgent,
          frameId: details.frameId,
        });
        setTimeout(() => outgoingRequestHeaders.delete(details.requestId), 45000);
      }
    },
    { urls: ['<all_urls>'] },
    ['requestHeaders', 'extraHeaders']
  );
} catch {
  chrome.webRequest.onBeforeSendHeaders.addListener(
    (details) => {
      if (details.tabId < 0 || !isHttpUrl(details.url)) return;
      const reqHeaders = details.requestHeaders || [];
      outgoingRequestHeaders.set(details.requestId, {
        referer: getHeaderValue(reqHeaders, 'referer'),
        origin: getHeaderValue(reqHeaders, 'origin'),
        userAgent: getHeaderValue(reqHeaders, 'user-agent'),
        frameId: details.frameId,
      });
      setTimeout(() => outgoingRequestHeaders.delete(details.requestId), 45000);
    },
    { urls: ['<all_urls>'] },
    ['requestHeaders']
  );
}

async function recordKnownPlayerIframe({ tabId, frameId, frameUrl, requestId = '' }) {
  if (typeof tabId !== 'number' || tabId < 0 || typeof frameId !== 'number' || frameId <= 0) return;
  const playerMeta = detectKnownPlayerIframe(frameUrl);
  if (!playerMeta) return;

  const capturedOut = requestId ? outgoingRequestHeaders.get(requestId) || null : null;

  await withTabLock(tabId, async () => {
    const key = getTabStorageKey(tabId);
    const stored = await sessionStore.get(key);
    const list = Array.isArray(stored[key]) ? stored[key] : [];

    let sourcePageUrl = tabPageUrls.get(tabId) || '';
    let sourceTabTitle = '';
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab?.url && isHttpUrl(tab.url)) {
        sourcePageUrl = tab.url;
        tabPageUrls.set(tabId, tab.url);
      }
      if (tab?.title) {
        sourceTabTitle = tab.title;
      }
    } catch {
      // ignore
    }

    const dedupeKey = buildMediaDedupeKey(frameUrl);
    const cleanTitleName = sourceTabTitle ? cleanPageTitleToFileName(sourceTabTitle) : '';
    const existingIdx = list.findIndex(
      (item) => item.url === frameUrl || item.dedupeKey === dedupeKey
    );

    if (existingIdx >= 0) {
      // webRequest sırasında sekme başlığı henüz boşsa webNavigation.onCompleted'da başlığı güncelle
      if (cleanTitleName && isGenericOrMaskedStreamName(list[existingIdx].filename)) {
        list[existingIdx].filename = cleanTitleName;
        list[existingIdx].pageTitle = sourceTabTitle;
        await sessionStore.set({ [key]: list });
        await notifyTabMediaChanged(tabId, list);
      }
      return;
    }

    const effectiveReferer = capturedOut?.referer || sourcePageUrl || frameUrl;
    const effectiveOrigin =
      capturedOut?.origin || extractHttpOrigin(frameUrl) || extractHttpOrigin(sourcePageUrl);

    const mediaItem = {
      id: crypto.randomUUID(),
      url: frameUrl,
      dedupeKey,
      filename: cleanTitleName || `${playerMeta.playerName}.mp4`,
      pageTitle: sourceTabTitle,
      playerName: playerMeta.playerName,
      type: playerMeta.type, // 'OYNATICI (yt-dlp)'
      playlistRole: 'PLAYER_IFRAME',
      streamGroupKey: frameUrl,
      size: null,
      pageUrl: sourcePageUrl,
      frameUrl,
      referrer: effectiveReferer,
      origin: effectiveOrigin,
      userAgent: capturedOut?.userAgent || navigator.userAgent || '',
      tabId,
      timestamp: Date.now(),
    };

    const combined = [mediaItem, ...list];
    combined.sort((a, b) => {
      const aTop = a.playlistRole === 'MASTER' || a.playlistRole === 'PLAYER_IFRAME' ? 1 : 0;
      const bTop = b.playlistRole === 'MASTER' || b.playlistRole === 'PLAYER_IFRAME' ? 1 : 0;
      if (aTop !== bTop) return bTop - aTop;
      return (b.timestamp || 0) - (a.timestamp || 0);
    });

    const updatedList = combined.slice(0, MAX_MEDIA_PER_TAB);
    await sessionStore.set({ [key]: updatedList });
    await setTabMediaBadge(tabId, updatedList.length);
    await notifyTabMediaChanged(tabId, updatedList);
  });
}

// Gömülü <iframe> oynatıcı sayfaları yüklendiğinde ağdan .m3u8/.mp4 düşmesini beklemeden doğrudan yakala
if (chrome.webNavigation?.onCompleted) {
  chrome.webNavigation.onCompleted.addListener((details) => {
    if (!details || details.tabId < 0 || details.frameId <= 0 || !isHttpUrl(details.url)) return;
    recordKnownPlayerIframe({
      tabId: details.tabId,
      frameId: details.frameId,
      frameUrl: details.url,
    });
  });
}

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    const {
      requestId,
      tabId,
      frameId,
      url,
      type: resourceType,
      statusCode,
      responseHeaders,
      initiator,
      documentUrl,
    } = details;
    if (tabId < 0 || !isHttpUrl(url)) return;
    if (statusCode && statusCode >= 400) return;

    // Gömülü <iframe> (sub_frame ve frameId > 0) bilinen oynatıcı barındırıcısıysa doğrudan ekle
    if (frameId > 0 && resourceType === 'sub_frame' && detectKnownPlayerIframe(url)) {
      recordKnownPlayerIframe({ tabId, frameId, frameUrl: url, requestId });
      return;
    }

    const classified = classifyMediaStream(url, responseHeaders, requestId, resourceType);
    if (!classified) return;

    const playlistRole = classifyHlsPlaylistRole(url, classified.type);
    // Sadece ses (index-a1, tracks-a1 vb.) alt akışlarını video listesine kesinlikle ekleme
    if (playlistRole === 'SUB_AUDIO_ONLY') {
      return;
    }

    const streamGroupKey = playlistRole ? getHlsStreamGroupKey(url) : '';
    let urlHost = '';
    try {
      urlHost = new URL(url).hostname.toLowerCase();
    } catch {
      // ignore
    }

    const capturedOut = outgoingRequestHeaders.get(requestId) || null;

    withTabLock(tabId, async () => {
      const key = getTabStorageKey(tabId);
      const stored = await sessionStore.get(key);
      const list = Array.isArray(stored[key]) ? stored[key] : [];

      const dedupeKey = buildMediaDedupeKey(url);
      const existingIdx = list.findIndex(
        (item) => item.url === url || item.dedupeKey === dedupeKey
      );

      if (existingIdx >= 0) {
        // Boyut veya yakalanan gerçek Referer/Origin bilgisini güncelle ama mükerrer kayıt ekleme
        let changed = false;
        if (!list[existingIdx].size && classified.size) {
          list[existingIdx].size = classified.size;
          changed = true;
        }
        if (capturedOut?.referer && list[existingIdx].referrer !== capturedOut.referer) {
          list[existingIdx].referrer = capturedOut.referer;
          changed = true;
        }
        if (capturedOut?.origin && list[existingIdx].origin !== capturedOut.origin) {
          list[existingIdx].origin = capturedOut.origin;
          changed = true;
        }
        if (changed) {
          await sessionStore.set({ [key]: list });
          await notifyTabMediaChanged(tabId, list);
        }
        return;
      }

      let sourcePageUrl = tabPageUrls.get(tabId) || '';
      let sourceTabTitle = '';
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab?.url && isHttpUrl(tab.url)) {
          sourcePageUrl = tab.url;
          tabPageUrls.set(tabId, tab.url);
        }
        if (tab?.title) {
          sourceTabTitle = tab.title;
        }
      } catch {
        // ignore
      }

      // İstek bir <iframe> içinden geliyorsa (frameId > 0) oynatıcı iframe adresini (frameUrl) yakala
      let sourceFrameUrl = '';
      if (typeof frameId === 'number' && frameId > 0) {
        if (chrome.webNavigation?.getFrame) {
          try {
            const frameInfo = await chrome.webNavigation.getFrame({ tabId, frameId });
            if (frameInfo?.url && isHttpUrl(frameInfo.url)) {
              sourceFrameUrl = frameInfo.url;
            }
          } catch {
            // ignore frame lookup error
          }
        }
        if (!sourceFrameUrl && documentUrl && isHttpUrl(documentUrl)) {
          sourceFrameUrl = documentUrl;
        }
        if (!sourceFrameUrl && capturedOut?.referer && isHttpUrl(capturedOut.referer)) {
          sourceFrameUrl = capturedOut.referer;
        }
        if (!sourceFrameUrl && initiator && isHttpUrl(initiator)) {
          sourceFrameUrl = initiator;
        }
      }

      const initiatorOrigin = initiator && isHttpUrl(initiator) ? extractHttpOrigin(initiator) : '';
      // Tarayıcıdan çıkan gerçek Referer başlığına en yüksek önceliği ver
      const effectiveReferer =
        capturedOut?.referer ||
        sourceFrameUrl ||
        sourcePageUrl ||
        (initiator && isHttpUrl(initiator) ? initiator : '');
      const effectiveOrigin =
        capturedOut?.origin ||
        extractHttpOrigin(effectiveReferer) ||
        extractHttpOrigin(sourceFrameUrl) ||
        initiatorOrigin ||
        extractHttpOrigin(sourcePageUrl);

      const rawExtractedName = extractFileNameFromUrl(url, classified.type);
      const cleanTitleFileName = sourceTabTitle ? cleanPageTitleToFileName(sourceTabTitle) : '';
      // master.txt, index.m3u8 gibi jenerik akış adları yerine sekme başlığından (<Bölüm Adı>.mp4) temiz isim ver
      const resolvedFileName =
        isGenericOrMaskedStreamName(rawExtractedName) && cleanTitleFileName
          ? cleanTitleFileName
          : rawExtractedName;

      // Aynı akışa ait ana Master Playlist veya aynı akış grubundan bir varyant zaten mevcutsa
      // sessiz index-v1 (SUB_VIDEO_ONLY) veya mükerrer kalite alt varyantlarını (VARIANT) tekrar tekrar biriktirme
      if (playlistRole === 'SUB_VIDEO_ONLY' || playlistRole === 'VARIANT') {
        const hasStreamSibling = list.some(
          (existing) =>
            (existing.playlistRole === 'MASTER' || existing.playlistRole === 'VARIANT') &&
            isSameStreamContext(existing, streamGroupKey, sourceFrameUrl, urlHost)
        );
        if (hasStreamSibling) {
          return;
        }
      }

      // Yeni gelen akış bir MASTER playlist ise, aynı akışa ait daha önce yakalanmış
      // index-v1 / index-a1 / alt varyant kayıtlarını temizle ki kullanıcı sessiz alt akışı seçmesin
      const cleanedList =
        playlistRole === 'MASTER'
          ? list.filter(
              (existing) =>
                !(
                  (existing.playlistRole === 'SUB_VIDEO_ONLY' ||
                    existing.playlistRole === 'SUB_AUDIO_ONLY' ||
                    existing.playlistRole === 'VARIANT') &&
                  isSameStreamContext(existing, streamGroupKey, sourceFrameUrl, urlHost)
                )
            )
          : list;

      const mediaItem = {
        id: crypto.randomUUID(),
        url,
        dedupeKey,
        filename: resolvedFileName,
        pageTitle: sourceTabTitle,
        type: classified.type,
        playlistRole,
        streamGroupKey,
        size: classified.size,
        pageUrl: sourcePageUrl,
        frameUrl: sourceFrameUrl,
        referrer: effectiveReferer,
        origin: effectiveOrigin,
        userAgent: capturedOut?.userAgent || navigator.userAgent || '',
        tabId,
        timestamp: Date.now(),
      };

      // Master playlist ve OYNATICI (yt-dlp) kayıtlarını her zaman listenin en üstüne sabitle
      const combined = [mediaItem, ...cleanedList];
      combined.sort((a, b) => {
        const aMaster = a.playlistRole === 'MASTER' || a.playlistRole === 'PLAYER_IFRAME' ? 1 : 0;
        const bMaster = b.playlistRole === 'MASTER' || b.playlistRole === 'PLAYER_IFRAME' ? 1 : 0;
        if (aMaster !== bMaster) return bMaster - aMaster;
        const aSub = a.playlistRole === 'SUB_VIDEO_ONLY' ? 1 : 0;
        const bSub = b.playlistRole === 'SUB_VIDEO_ONLY' ? 1 : 0;
        if (aSub !== bSub) return aSub - bSub;
        return (b.timestamp || 0) - (a.timestamp || 0);
      });

      const updatedList = combined.slice(0, MAX_MEDIA_PER_TAB);
      await sessionStore.set({ [key]: updatedList });
      await setTabMediaBadge(tabId, updatedList.length);
      await notifyTabMediaChanged(tabId, updatedList);
      notifySequentialTabStreamCaptured(tabId, mediaItem);
    });
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders']
);

async function fetchWithTimeout(url, options = {}, timeoutMs = 650) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function pingPort(port, timeoutMs = 550) {
  try {
    const res = await fetchWithTimeout(`http://${BRIDGE_HOST}:${port}/ping`, { method: 'GET' }, timeoutMs);
    if (!res.ok) return null;
    const data = await res.json();
    if (data && data.status === 'ok') {
      return { port, ...data };
    }
  } catch {
    // Port kapalı veya ulaşılamıyor
  }
  return null;
}

async function checkTurboIdmStatus() {
  const candidates = [PORT_START];
  if (cachedActivePort !== PORT_START) {
    candidates.unshift(cachedActivePort);
  }

  for (const p of candidates) {
    const res = await pingPort(p, 550);
    if (res) {
      cachedActivePort = res.port;
      return res;
    }
  }

  const fallbackPorts = [];
  for (let p = PORT_START + 1; p <= PORT_END; p += 1) {
    if (!candidates.includes(p)) fallbackPorts.push(p);
  }

  const results = await Promise.all(fallbackPorts.map((p) => pingPort(p, 400)));
  const active = results.find(Boolean) || null;

  if (active) {
    cachedActivePort = active.port;
    return active;
  }

  return null;
}

async function collectCookiesBundle(...candidateUrls) {
  const headerSeen = new Map();
  const itemSeen = new Map();
  const expandedUrls = [...candidateUrls];

  for (const u of candidateUrls) {
    if (!u || !isHttpUrl(u)) continue;
    try {
      const host = new URL(u).hostname.toLowerCase();
      if (host === 'drive.google.com' || host === 'docs.google.com') {
        expandedUrls.push('https://drive.google.com/', 'https://www.google.com/', 'https://drive.usercontent.google.com/');
      } else if (host === 'geo.dailymotion.com') {
        expandedUrls.push('https://www.dailymotion.com/');
      }
    } catch {
      // ignore
    }
  }

  for (const targetUrl of expandedUrls) {
    if (!targetUrl || !isHttpUrl(targetUrl)) continue;
    try {
      const cookies = await chrome.cookies.getAll({ url: targetUrl });
      if (Array.isArray(cookies)) {
        for (const c of cookies) {
          if (!c?.name) continue;
          if (!headerSeen.has(c.name)) {
            headerSeen.set(c.name, `${c.name}=${c.value ?? ''}`);
          }
          const uniqueKey = `${c.domain || ''}|${c.path || '/'}|${c.name}`;
          if (!itemSeen.has(uniqueKey)) {
            itemSeen.set(uniqueKey, {
              domain: c.domain || '',
              hostOnly: Boolean(c.hostOnly),
              path: c.path || '/',
              secure: Boolean(c.secure),
              expirationDate: Number.isFinite(c.expirationDate) ? Math.floor(c.expirationDate) : 0,
              name: c.name,
              value: c.value ?? '',
            });
          }
        }
      }
    } catch {
      // ignore
    }
  }

  return {
    cookieHeader: Array.from(headerSeen.values()).join('; '),
    cookieItems: Array.from(itemSeen.values()),
  };
}

async function enqueueToTurboIdm({
  url,
  filename,
  pageTitle = '',
  referrer,
  pageUrl,
  frameUrl,
  origin,
  userAgent,
  streamType,
  forceAutoStart = false,
  startLater = false,
}) {
  const serverInfo = await checkTurboIdmStatus();
  if (!serverInfo) {
    return { ok: false, reason: 'offline' };
  }

  const effectivePageUrl = pageUrl && isHttpUrl(pageUrl) ? pageUrl : '';
  const effectiveFrameUrl = frameUrl && isHttpUrl(frameUrl) ? frameUrl : '';
  // onBeforeSendHeaders ile yakalanan gerçek Referer varsa önce onu koru, yoksa frameUrl || pageUrl kullan
  const effectiveReferrer = referrer || effectiveFrameUrl || effectivePageUrl || '';
  const effectiveOrigin =
    origin ||
    extractHttpOrigin(effectiveReferrer) ||
    extractHttpOrigin(effectiveFrameUrl) ||
    extractHttpOrigin(effectivePageUrl) ||
    '';

  // Medya CDN'i, gömülü oynatıcı iframe domain'i ve ana sayfa domain'i için çerezleri birleştir
  const { cookieHeader, cookieItems } = await collectCookiesBundle(
    url,
    effectiveFrameUrl,
    effectivePageUrl,
    effectiveReferrer
  );

  const extraHeaders = {};
  if (effectiveOrigin) {
    extraHeaders.Origin = effectiveOrigin;
  }

  const payload = {
    url,
    pageUrl: effectivePageUrl,
    frameUrl: effectiveFrameUrl,
    pageTitle: pageTitle || '',
    filename: filename || extractFileNameFromUrl(url, streamType),
    referrer: effectiveReferrer,
    userAgent: userAgent || navigator.userAgent || '',
    cookies: cookieHeader,
    cookieItems,
    streamType: streamType || '',
    headers: extraHeaders,
    forceAutoStart: Boolean(forceAutoStart),
    startLater: Boolean(startLater),
  };

  try {
    const res = await fetchWithTimeout(
      `http://${BRIDGE_HOST}:${serverInfo.port}/enqueue`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-TurboIDM-Token': BRIDGE_TOKEN,
        },
        body: JSON.stringify(payload),
      },
      3000
    );

    if (!res.ok) {
      return { ok: false, reason: `http_${res.status}` };
    }
    const data = await res.json();
    return { ok: true, data };
  } catch (err) {
    return { ok: false, reason: err?.message || 'network_error' };
  }
}

/**
 * 1) Otomatik Dosya İndirme Yakalama (chrome.downloads.onDeterminingFilename)
 */
chrome.downloads.onDeterminingFilename.addListener((downloadItem, suggest) => {
  const targetUrl = downloadItem.finalUrl || downloadItem.url || '';

  if (!isHttpUrl(targetUrl) || handledDownloadIds.has(downloadItem.id)) {
    suggest();
    return false;
  }

  (async () => {
    try {
      const { autoCapture = true, capturedExtensions = DEFAULT_CAPTURED_EXTENSIONS } =
        await chrome.storage.local.get(['autoCapture', 'capturedExtensions']);

      if (!autoCapture) {
        suggest();
        return;
      }

      const candidateName = downloadItem.filename || extractFileNameFromUrl(targetUrl);
      const ext = getExtensionLower(candidateName) || getExtensionLower(targetUrl);
      const normalizedList = Array.isArray(capturedExtensions)
        ? capturedExtensions.map((e) => e.toLowerCase())
        : DEFAULT_CAPTURED_EXTENSIONS;

      if (!ext || !normalizedList.includes(ext)) {
        suggest();
        return;
      }

      const serverInfo = await checkTurboIdmStatus();
      if (!serverInfo) {
        suggest();
        return;
      }

      handledDownloadIds.add(downloadItem.id);
      setTimeout(() => handledDownloadIds.delete(downloadItem.id), 30000);

      const sent = await enqueueToTurboIdm({
        url: targetUrl,
        filename: candidateName ? candidateName.split(/[\\/]/).pop() : '',
        referrer: downloadItem.referrer || '',
      });

      if (!sent.ok) {
        suggest();
        return;
      }

      chrome.downloads.cancel(downloadItem.id, () => {
        void chrome.runtime.lastError;
        chrome.downloads.erase({ id: downloadItem.id }, () => {
          void chrome.runtime.lastError;
        });
      });

      suggest();
    } catch {
      suggest();
    }
  })();

  return true;
});

/**
 * 2) Sağ Tık Menüsü ("TurboIDM ile İndir")
 */
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_ID) return;

  const targetUrl = info.linkUrl || info.srcUrl || '';
  if (!isHttpUrl(targetUrl)) return;

  const frameUrl = info.frameUrl && isHttpUrl(info.frameUrl) ? info.frameUrl : '';
  const pageUrl = tab?.url || info.pageUrl || '';
  const referrer = frameUrl || info.pageUrl || tab?.url || '';
  const filename = extractFileNameFromUrl(targetUrl);

  const result = await enqueueToTurboIdm({
    url: targetUrl,
    filename,
    referrer,
    pageUrl,
    frameUrl,
  });

  if (!result.ok && tab?.id >= 0) {
    chrome.action.setBadgeText({ tabId: tab.id, text: '!' });
    chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#ef4444' });
  }
});

/**
 * 3) Popup ile Mesajlaşma (Durum Kontrolü & Medya Listesi Yönetimi)
 */
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'CHECK_STATUS') {
    checkTurboIdmStatus().then((info) => {
      sendResponse({ connected: Boolean(info), info });
    });
    return true;
  }

  if (message?.type === 'CLAIM_TAB_CAPSULE') {
    const senderTabId = typeof _sender?.tab?.id === 'number' ? _sender.tab.id : -1;
    const senderFrameId = typeof _sender?.frameId === 'number' ? _sender.frameId : 0;
    if (senderTabId < 0) {
      sendResponse({ granted: true, frameId: senderFrameId });
      return false;
    }

    const now = Date.now();
    const hasDirectVideo = Boolean(message.hasDirectVideo);
    const score = Number(message.score) || 0;
    const cur = activeTabCapsuleOwners.get(senderTabId);
    const isExpired = !cur || now - cur.updatedAt > 6000;

    if (isExpired || cur.frameId === senderFrameId) {
      activeTabCapsuleOwners.set(senderTabId, {
        frameId: senderFrameId,
        hasDirectVideo,
        score,
        updatedAt: now,
      });
      sendResponse({ granted: true, frameId: senderFrameId });
      return false;
    }

    // Gerçek <video> barındıran çerçeve her zaman yedek (fallback) çerçeveye göre önceliklidir
    const beatsCurrent =
      (hasDirectVideo && !cur.hasDirectVideo) ||
      (hasDirectVideo === cur.hasDirectVideo && score > cur.score + 50000);

    if (beatsCurrent) {
      const prevFrameId = cur.frameId;
      activeTabCapsuleOwners.set(senderTabId, {
        frameId: senderFrameId,
        hasDirectVideo,
        score,
        updatedAt: now,
      });
      try {
        chrome.tabs.sendMessage(
          senderTabId,
          { type: 'TURBOIDM_CAPSULE_REVOKED' },
          { frameId: prevFrameId },
          () => {
            void chrome.runtime.lastError;
          }
        );
      } catch {
        // ignore
      }
      sendResponse({ granted: true, frameId: senderFrameId });
      return false;
    }

    sendResponse({ granted: false, ownerFrameId: cur.frameId });
    return false;
  }

  if (message?.type === 'RELEASE_TAB_CAPSULE') {
    const senderTabId = typeof _sender?.tab?.id === 'number' ? _sender.tab.id : -1;
    const senderFrameId = typeof _sender?.frameId === 'number' ? _sender.frameId : 0;
    const cur = activeTabCapsuleOwners.get(senderTabId);
    if (cur && cur.frameId === senderFrameId) {
      activeTabCapsuleOwners.delete(senderTabId);
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === 'GET_MY_TAB_MEDIA') {
    const senderTabId = typeof _sender?.tab?.id === 'number' ? _sender.tab.id : -1;
    if (senderTabId < 0) {
      sendResponse({ tabId: -1, items: [], directPage: null, tabUrl: '', tabTitle: '' });
      return false;
    }
    const tabUrl = _sender?.tab?.url || tabPageUrls.get(senderTabId) || '';
    const tabTitle = _sender?.tab?.title || '';
    const directPage = detectDirectVideoPage(tabUrl);
    const key = getTabStorageKey(senderTabId);
    sessionStore.get(key).then((stored) => {
      sendResponse({
        tabId: senderTabId,
        frameId: typeof _sender?.frameId === 'number' ? _sender.frameId : 0,
        tabUrl,
        tabTitle,
        directPage,
        items: Array.isArray(stored[key]) ? stored[key] : [],
      });
    });
    return true;
  }

  if (message?.type === 'GET_TAB_MEDIA') {
    const resolvedTabId =
      typeof message.tabId === 'number'
        ? message.tabId
        : typeof _sender?.tab?.id === 'number'
        ? _sender.tab.id
        : -1;
    if (resolvedTabId < 0) {
      sendResponse({ items: [] });
      return false;
    }
    const key = getTabStorageKey(resolvedTabId);
    sessionStore.get(key).then((stored) => {
      sendResponse({ items: Array.isArray(stored[key]) ? stored[key] : [] });
    });
    return true;
  }

  if (message?.type === 'CLEAR_TAB_MEDIA' && typeof message.tabId === 'number') {
    clearTabMedia(message.tabId, false).then(() => {
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message?.type === 'ENQUEUE_MEDIA_ITEM' && message.item) {
    const item = message.item;
    const cleanedTitleName = item.pageTitle ? cleanPageTitleToFileName(item.pageTitle) : '';
    const bestFileName =
      isGenericOrMaskedStreamName(item.filename) && cleanedTitleName
        ? cleanedTitleName
        : item.filename;

    enqueueToTurboIdm({
      url: item.url,
      filename: bestFileName,
      pageTitle: item.pageTitle || '',
      referrer: item.referrer || item.frameUrl || item.pageUrl || '',
      pageUrl: item.pageUrl || '',
      frameUrl: item.frameUrl || '',
      origin: item.origin || '',
      userAgent: item.userAgent || navigator.userAgent || '',
      streamType: item.type || '',
    }).then((res) => sendResponse(res));
    return true;
  }

  if (message?.type === 'ENQUEUE_PAGE_VIDEO' && message.pageUrl) {
    const directInfo = detectDirectVideoPage(message.pageUrl);
    enqueueToTurboIdm({
      url: message.pageUrl,
      pageUrl: message.pageUrl,
      filename: cleanPageTitleToFileName(message.pageTitle),
      referrer: message.pageUrl,
      origin: extractHttpOrigin(message.pageUrl),
      userAgent: navigator.userAgent || '',
      streamType: directInfo?.streamType || message.streamType || 'YOUTUBE',
    }).then((res) => sendResponse(res));
    return true;
  }

  if (message?.type === 'ENQUEUE_MANUAL' && message.url) {
    enqueueToTurboIdm({
      url: message.url,
      filename: extractFileNameFromUrl(message.url),
      referrer: '',
    }).then((res) => sendResponse(res));
    return true;
  }

  if (message?.type === 'DETECT_EPISODE_PATTERN') {
    sendResponse({ pattern: detectEpisodeUrlPattern(message.url || '') });
    return false;
  }

  if (message?.type === 'GET_SEQ_CAPTURE_STATE') {
    sendResponse({ state: { ...seqCaptureState } });
    return false;
  }

  if (message?.type === 'START_SEQ_CAPTURE') {
    startSequentialEpisodeCapture(message)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Başlatılamadı' }));
    return true;
  }

  if (message?.type === 'STOP_SEQ_CAPTURE') {
    stopSequentialEpisodeCapture().then((state) => sendResponse({ ok: true, state }));
    return true;
  }

  return false;
});

function formatSequentialEpisodeFileName(rawTabTitle = '', epToken = '', episodeUrl = '') {
  const cleanedStem = String(rawTabTitle || '')
    .replace(/\s*[-|–—]\s*(YouTube|Dailymotion|Türkçe\s+Altyazılı\s+İzle|HD\s+İzle|İzle|Izle).*$/i, '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();

  const looksLikeLoadingOrCloudflare =
    !cleanedStem ||
    /^https?:\/\//i.test(cleanedStem) ||
    /just a moment|bir dakika|attention required|loading/i.test(cleanedStem);

  if (!looksLikeLoadingOrCloudflare) {
    const epRegex = new RegExp(`(?:^|\\D)0*${Number(epToken)}(?:\\D|$)`);
    if (epRegex.test(cleanedStem)) {
      return { title: cleanedStem, fileName: `${cleanedStem}.mp4` };
    }
    const withEp = `${cleanedStem} - Bölüm ${epToken}`;
    return { title: withEp, fileName: `${withEp}.mp4` };
  }

  let seriesSlug = 'Bölüm';
  try {
    const u = new URL(episodeUrl);
    const seg = decodeURIComponent(u.pathname.replace(/\/+$/, '').split('/').pop() || '')
      .replace(/[-_]+/g, ' ')
      .trim();
    if (seg) seriesSlug = seg;
  } catch {
    // ignore
  }
  const safeSlug = seriesSlug.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim() || `Bölüm ${epToken}`;
  const finalTitle = /\d/.test(safeSlug) ? safeSlug : `${safeSlug} ${epToken}`;
  return { title: finalTitle, fileName: `${finalTitle}.mp4` };
}

function waitForTabLoadOrStream(tabId, episodeWaitMs) {
  return new Promise((resolve) => {
    let settled = false;
    let postLoadTimer = null;
    // Sayfa + Cloudflare JS geçişi için yüklenme üst sınırı + kullanıcının seçtiği sekme bekleme süresi
    const maxHardTimeoutMs = Math.max(8000, episodeWaitMs + 8000);

    const finish = (capturedItem) => {
      if (settled) return;
      settled = true;
      seqTabCaptureWaiters.delete(tabId);
      clearTimeout(hardTimer);
      if (postLoadTimer) clearTimeout(postLoadTimer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      resolve(capturedItem || null);
    };

    seqTabCaptureWaiters.set(tabId, (item) => {
      finish(item);
    });

    const onUpdated = (updatedTabId, changeInfo) => {
      if (updatedTabId !== tabId) return;
      if (changeInfo.status === 'complete' && !postLoadTimer) {
        // Sayfa yüklendikten sonra DOM içindeki <video> oynatıcılarını da tetikle / tara ve waitSeconds kadar bekle
        try {
          chrome.tabs.sendMessage(tabId, { type: 'TURBOIDM_SCAN_DOM_VIDEOS' }, () => {
            void chrome.runtime.lastError;
          });
        } catch {
          // ignore
        }
        postLoadTimer = setTimeout(async () => {
          // Zaten sessionStore içine yakalanmış bir medya veya oynatıcı iframe varsa onu al
          try {
            const key = getTabStorageKey(tabId);
            const stored = await sessionStore.get(key);
            const list = Array.isArray(stored[key]) ? stored[key] : [];
            const realStream =
              list.find((it) => it.playlistRole !== 'PLAYER_IFRAME') || list[0] || null;
            finish(realStream);
          } catch {
            finish(null);
          }
        }, episodeWaitMs);
      }
    };

    const onRemoved = (removedTabId) => {
      if (removedTabId === tabId) {
        finish(null);
      }
    };

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);

    const hardTimer = setTimeout(async () => {
      try {
        const key = getTabStorageKey(tabId);
        const stored = await sessionStore.get(key);
        const list = Array.isArray(stored[key]) ? stored[key] : [];
        finish(list[0] || null);
      } catch {
        finish(null);
      }
    }, maxHardTimeoutMs);
  });
}

async function stopSequentialEpisodeCapture() {
  seqCaptureState.cancelled = true;
  seqCaptureState.running = false;
  seqCaptureState.statusText = 'Kullanıcı tarafından durduruldu.';
  const openWorkerId = seqCaptureState.activeWorkerTabId;
  seqCaptureState.activeWorkerTabId = null;

  if (typeof openWorkerId === 'number') {
    const waiter = seqTabCaptureWaiters.get(openWorkerId);
    seqTabCaptureWaiters.delete(openWorkerId);
    if (waiter) waiter(null);
    try {
      await chrome.tabs.remove(openWorkerId);
    } catch {
      // ignore
    }
  }
  await persistSeqCaptureState();
  return { ...seqCaptureState };
}

async function startSequentialEpisodeCapture({
  templateUrl = '',
  startEpisode = 1,
  endEpisode = 1,
  waitSeconds = 5,
  padLength = 1,
} = {}) {
  if (seqCaptureState.running) {
    return { ok: false, error: 'Sıralı bölüm yakalama zaten çalışıyor.' };
  }

  const trimmedTemplate = String(templateUrl || '').trim();
  if (!trimmedTemplate || !trimmedTemplate.includes('*') || !isHttpUrl(trimmedTemplate.replace(/\*/g, '1'))) {
    return { ok: false, error: 'Geçerli bir yıldızlı (*) bölüm URL şablonu girin.' };
  }

  const sEp = Math.max(0, Math.floor(Number(startEpisode) || 1));
  const eEp = Math.max(0, Math.floor(Number(endEpisode) || sEp));
  const waitSec = Math.max(2, Math.min(60, Math.floor(Number(waitSeconds) || 5)));
  const padLen = Math.max(1, Math.min(6, Math.floor(Number(padLength) || 1)));

  const serverInfo = await checkTurboIdmStatus();
  if (!serverInfo) {
    return { ok: false, reason: 'offline', error: 'TurboIDM masaüstü uygulaması açık değil!' };
  }

  const episodeNumbers = [];
  const step = sEp <= eEp ? 1 : -1;
  for (let n = sEp; step > 0 ? n <= eEp : n >= eEp; n += step) {
    if (episodeNumbers.length >= 200) break;
    episodeNumbers.push(n);
  }

  seqCaptureState = {
    running: true,
    cancelled: false,
    templateUrl: trimmedTemplate,
    padLength: padLen,
    startEpisode: sEp,
    endEpisode: eEp,
    waitSeconds: waitSec,
    currentEpisode: episodeNumbers[0] ?? sEp,
    completedSteps: 0,
    totalEpisodes: episodeNumbers.length,
    capturedCount: 0,
    failedCount: 0,
    activeWorkerTabId: null,
    statusText: `Başlatılıyor (${episodeNumbers.length} bölüm)...`,
    results: [],
  };
  await persistSeqCaptureState();

  // Arka planda sırayla sekmeleri açıp webRequest üzerinden .m3u8 / .mp4 yakala
  (async () => {
    for (let idx = 0; idx < episodeNumbers.length; idx += 1) {
      if (seqCaptureState.cancelled) break;

      const epNum = episodeNumbers[idx];
      const epToken = String(epNum).padStart(padLen, '0');
      const episodeUrl = trimmedTemplate.replace(/\*/g, epToken);

      seqCaptureState.currentEpisode = epNum;
      seqCaptureState.statusText = `Bölüm ${epToken} açılıyor (${idx + 1}/${episodeNumbers.length})...`;
      await persistSeqCaptureState();

      let workerTab = null;
      try {
        workerTab = await chrome.tabs.create({ url: episodeUrl, active: false });
      } catch (tabErr) {
        seqCaptureState.failedCount += 1;
        seqCaptureState.completedSteps = idx + 1;
        seqCaptureState.results.push({
          episode: epNum,
          url: episodeUrl,
          status: 'error',
          error: tabErr?.message || 'Sekme açılamadı',
        });
        await persistSeqCaptureState();
        continue;
      }

      const workerTabId = workerTab.id;
      seqCaptureState.activeWorkerTabId = workerTabId;
      seqCaptureState.statusText = `Bölüm ${epToken} video akışı bekleniyor (${waitSec} sn)...`;
      await persistSeqCaptureState();

      const capturedItem = await waitForTabLoadOrStream(workerTabId, waitSec * 1000);
      if (seqCaptureState.cancelled) {
        try {
          await chrome.tabs.remove(workerTabId);
        } catch {
          // ignore
        }
        break;
      }

      let liveTabTitle = capturedItem?.pageTitle || '';
      try {
        const latestTab = await chrome.tabs.get(workerTabId);
        if (latestTab?.title) {
          liveTabTitle = latestTab.title;
        }
        if (!liveTabTitle || /just a moment|bir dakika/i.test(liveTabTitle)) {
          await new Promise((r) => setTimeout(r, 400));
          const retryTab = await chrome.tabs.get(workerTabId).catch(() => null);
          if (retryTab?.title) liveTabTitle = retryTab.title;
        }
      } catch {
        // ignore
      }

      // Sekmeyi hemen kapat
      seqCaptureState.activeWorkerTabId = null;
      try {
        await chrome.tabs.remove(workerTabId);
      } catch {
        // ignore
      }

      if (capturedItem && capturedItem.url) {
        const { title: epTitle, fileName: epFileName } = formatSequentialEpisodeFileName(
          liveTabTitle,
          epToken,
          episodeUrl
        );
        const enqRes = await enqueueToTurboIdm({
          url: capturedItem.url,
          filename: epFileName,
          pageTitle: epTitle,
          referrer: capturedItem.referrer || capturedItem.frameUrl || episodeUrl,
          pageUrl: episodeUrl,
          frameUrl: capturedItem.frameUrl || '',
          origin: capturedItem.origin || '',
          userAgent: capturedItem.userAgent || navigator.userAgent || '',
          streamType: capturedItem.type || '',
          forceAutoStart: true,
        });

        if (enqRes.ok) {
          seqCaptureState.capturedCount += 1;
          seqCaptureState.results.push({
            episode: epNum,
            url: episodeUrl,
            mediaUrl: capturedItem.url,
            title: epTitle,
            status: 'captured',
          });
        } else {
          seqCaptureState.failedCount += 1;
          seqCaptureState.results.push({
            episode: epNum,
            url: episodeUrl,
            status: 'error',
            error: enqRes.reason || 'Kuyruğa gönderilemedi',
          });
        }
      } else {
        seqCaptureState.failedCount += 1;
        seqCaptureState.results.push({
          episode: epNum,
          url: episodeUrl,
          status: 'timeout',
        });
      }

      seqCaptureState.completedSteps = idx + 1;
      await persistSeqCaptureState();
    }

    if (!seqCaptureState.cancelled) {
      seqCaptureState.running = false;
      seqCaptureState.activeWorkerTabId = null;
      seqCaptureState.statusText = `Tamamlandı: ${seqCaptureState.capturedCount}/${seqCaptureState.totalEpisodes} bölüm TurboIDM kuyruğuna eklendi.`;
      await persistSeqCaptureState();
    }
  })();

  return { ok: true, state: { ...seqCaptureState } };
}
