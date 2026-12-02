import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Pause,
  Play,
  XCircle,
  Trash2,
  FolderOpen,
  Layers,
  Film,
  FileText,
  Archive,
  LayoutGrid,
  Download,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Gauge,
  HardDrive,
  Search,
  Sparkles,
  RefreshCw,
  Globe,
  ShieldCheck,
  ChevronDown,
  ChevronUp,
  Radio,
  ArrowUp,
  ArrowDown,
  Zap,
  Power,
  Copy,
  X,
  Music,
  Cpu,
  Package,
  File,
  SlidersHorizontal,
  RotateCcw,
  AlarmClock,
  BarChart2,
  ExternalLink,
  ListVideo,
  Settings,
  Palette,
  Check,
} from 'lucide-react';

const THEME_OPTIONS = [
  {
    id: 'neon',
    label: 'Neon Siber',
    subtitle: 'Koyu lacivert & elektrik mavisi',
    swatchBg: '#090D16',
    swatchAccent: '#3B82F6',
  },
  {
    id: 'dark',
    label: 'Klasik Koyu',
    subtitle: 'Mat antrasit & çelik mavisi',
    swatchBg: '#121316',
    swatchAccent: '#60A5FA',
  },
  {
    id: 'light',
    label: 'Aydınlık',
    subtitle: 'Kırık beyaz & okyanus mavisi',
    swatchBg: '#F5F7FA',
    swatchAccent: '#0284C7',
  },
  {
    id: 'nature',
    label: 'Doğa & Enerji',
    subtitle: 'Buz-gri, zümrüt yeşili & altın',
    swatchBg: '#EDF4F7',
    swatchAccent: '#16A34A',
  },
  {
    id: 'sage',
    label: 'Sıcak Adaçayı',
    subtitle: 'Krem-kum beji & adaçayı yeşili',
    swatchBg: '#F6F3EC',
    swatchAccent: '#3F7263',
  },
  {
    id: 'sea',
    label: 'Deniz & Petrol',
    subtitle: 'Derin petrol bar & buz beyazı',
    swatchBg: '#064E4B',
    swatchAccent: '#0284C7',
  },
];

function normalizeUiTheme(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  return THEME_OPTIONS.some((t) => t.id === clean) ? clean : 'neon';
}

function applyUiThemeInstant(rawTheme) {
  const clean = normalizeUiTheme(rawTheme);
  if (typeof document !== 'undefined' && document.documentElement) {
    const root = document.documentElement;
    root.classList.add('theme-switching');
    root.setAttribute('data-theme', clean);
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          root.classList.remove('theme-switching');
        });
      });
    } else {
      root.classList.remove('theme-switching');
    }
  }
  return clean;
}

function applyInitialUrlTheme() {
  try {
    const raw = new URLSearchParams(window.location.search).get('theme');
    if (raw) {
      return applyUiThemeInstant(raw);
    }
  } catch {
    // ignore
  }
  return null;
}

function resolveFileTypeCategory(item) {
  const extractExt = (str = '') => {
    const clean = String(str || '').split('?')[0].split('#')[0].trim().toLowerCase();
    const lastSlash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
    const dotIdx = clean.lastIndexOf('.');
    return dotIdx > lastSlash && dotIdx < clean.length - 1 ? clean.slice(dotIdx) : '';
  };

  const ext = extractExt(item?.fileName || item?.savePath) || extractExt(item?.url);

  if (
    [
      '.mp4',
      '.mkv',
      '.webm',
      '.ts',
      '.avi',
      '.mov',
      '.flv',
      '.wmv',
      '.m4v',
      '.mpeg',
      '.mpg',
      '.m3u8',
      '.mpd',
    ].includes(ext)
  ) {
    return 'video';
  }
  if (['.mp3', '.aac', '.flac', '.wav', '.m4a', '.ogg', '.opus', '.wma'].includes(ext)) {
    return 'music';
  }
  if (['.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz', '.tgz', '.cab'].includes(ext)) {
    return 'compressed';
  }
  if (
    [
      '.pdf',
      '.doc',
      '.docx',
      '.xls',
      '.xlsx',
      '.ppt',
      '.pptx',
      '.txt',
      '.csv',
      '.epub',
      '.rtf',
      '.odt',
      '.md',
    ].includes(ext)
  ) {
    return 'document';
  }
  if (['.exe', '.msi', '.apk', '.dmg', '.deb', '.rpm', '.iso', '.msix'].includes(ext)) {
    return 'program';
  }

  if (
    item?.category &&
    ['video', 'music', 'compressed', 'document', 'program', 'other'].includes(item.category) &&
    item.category !== 'other'
  ) {
    return item.category;
  }

  if (item?.isStreamDownload || item?.streamType) {
    return item?.quality === 'audio' ? 'music' : 'video';
  }

  return 'other';
}

function FileTypeIcon({ item, compact = false }) {
  const category = resolveFileTypeCategory(item);
  const meta = {
    video: { label: 'Video', Icon: Film },
    music: { label: 'Müzik', Icon: Music },
    compressed: { label: 'Sıkıştırılmış Arşiv', Icon: Archive },
    document: { label: 'Belge', Icon: FileText },
    program: { label: 'Program', Icon: Package },
    other: { label: 'Genel Dosya', Icon: File },
  }[category] || { label: 'Genel Dosya', Icon: File };
  const IconComp = meta.Icon;

  return (
    <div
      title={meta.label}
      style={{
        backgroundColor: 'var(--accent-soft)',
        borderColor: 'var(--accent-border)',
        color: 'var(--accent-text)',
      }}
      className={`${
        compact ? 'w-7 h-7 rounded-lg' : 'w-10 h-10 rounded-xl mt-0.5'
      } border flex items-center justify-center shrink-0`}
    >
      <IconComp className={compact ? 'w-3.5 h-3.5' : 'w-5 h-5'} />
    </div>
  );
}

function extractFileExtensionLabel(fileName = '', fallbackUrl = '') {
  const pickExt = (raw = '') => {
    const clean = String(raw || '').split('?')[0].split('#')[0].trim();
    const lastSlash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
    const dotIdx = clean.lastIndexOf('.');
    if (dotIdx > lastSlash && dotIdx < clean.length - 1) {
      const ext = clean.slice(dotIdx).toLowerCase();
      if (/^\.[a-z0-9]{1,12}$/i.test(ext)) return ext;
    }
    return '';
  };
  return pickExt(fileName) || pickExt(fallbackUrl) || '—';
}

function extractDetailTechnicalMeta(item) {
  const extension = extractFileExtensionLabel(item?.fileName || item?.savePath, item?.url);
  const qualityLabel = item?.isStreamDownload
    ? formatQualityBadge(item?.quality || 'best') || 'En İyi MP4'
    : item?.quality && formatQualityBadge(item.quality)
    ? formatQualityBadge(item.quality)
    : 'Orijinal Dosya';
  const engineLabel = item?.isStreamDownload
    ? 'yt-dlp + FFmpeg'
    : item?.supportsRange && (item?.partsCount || 1) > 1
    ? 'Çok Parçalı HTTP'
    : 'Tek Kanallı HTTP';
  const channelNum = item?.isStreamDownload
    ? item?.connections || item?.partsCount || 8
    : item?.supportsRange
    ? item?.partsCount || 1
    : 1;
  return {
    extension,
    qualityLabel,
    engineLabel,
    channelsLabel: `${channelNum} Kanal`,
  };
}

const CATEGORIES = [
  { id: 'all', label: 'Tümü', icon: LayoutGrid },
  { id: 'video', label: 'Videolar', icon: Film },
  { id: 'music', label: 'Müzik', icon: Music },
  { id: 'compressed', label: 'Sıkıştırılmış Dosyalar', icon: Archive },
  { id: 'document', label: 'Belgeler', icon: FileText },
  { id: 'program', label: 'Programlar', icon: Cpu },
  { id: 'other', label: 'Genel', icon: HardDrive },
];

const FILE_INFO_CATEGORIES = [
  { id: 'video', label: 'Videolar', subfolder: 'Videolar-TIDM' },
  { id: 'music', label: 'Müzik', subfolder: 'Müzik-TIDM' },
  { id: 'compressed', label: 'Sıkıştırılmış Dosyalar', subfolder: 'Sıkıştırılmış-TIDM' },
  { id: 'document', label: 'Belgeler', subfolder: 'Belgeler-TIDM' },
  { id: 'program', label: 'Programlar', subfolder: 'Programlar-TIDM' },
  { id: 'other', label: 'Genel', subfolder: 'Genel-TIDM' },
];

const BATCH_MAX_PREVIEW_URLS = 1000;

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

function getCompletedDurationText(item) {
  if (!item) return '';
  const candidateMs =
    typeof item.durationMs === 'number' && Number.isFinite(item.durationMs) && item.durationMs > 0
      ? item.durationMs
      : typeof item.elapsedMs === 'number' && Number.isFinite(item.elapsedMs) && item.elapsedMs > 0
      ? item.elapsedMs
      : typeof item.completedAt === 'number' &&
        typeof item.createdAt === 'number' &&
        item.completedAt > item.createdAt
      ? item.completedAt - item.createdAt
      : 0;
  return formatDownloadDuration(candidateMs);
}

function extractUiYoutubeVideoId(raw = '') {
  const str = String(raw || '').trim();
  if (!str) return '';
  if (/^[A-Za-z0-9_-]{11}$/.test(str)) return str;
  try {
    const u = new URL(str);
    const host = u.hostname.toLowerCase();
    if (host === 'youtu.be' || host.endsWith('.youtu.be')) {
      const id = u.pathname.replace(/^\/+/, '').split('/')[0];
      if (/^[\w-]{3,32}$/.test(id)) return id;
    }
    if (
      host === 'youtube.com' ||
      host.endsWith('.youtube.com') ||
      host.endsWith('youtube-nocookie.com')
    ) {
      const v = (u.searchParams.get('v') || '').trim();
      if (v && /^[\w-]{3,32}$/.test(v)) return v;
      const pathMatch = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{3,32})(?:\/|$)/i);
      if (pathMatch?.[1]) return pathMatch[1];
    }
  } catch {
    // ignore
  }
  return '';
}

function resolveItemBrowserUrl(itemOrUrl) {
  if (!itemOrUrl) return '';
  if (typeof itemOrUrl === 'string') return itemOrUrl.trim();
  const rawUrl = String(itemOrUrl.url || '').trim();
  const cleanPlaylistId = String(itemOrUrl.playlistId || '').trim();
  if (!rawUrl) return '';
  if (!cleanPlaylistId) return rawUrl;

  const videoId = extractUiYoutubeVideoId(rawUrl);
  if (videoId) {
    return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&list=${encodeURIComponent(cleanPlaylistId)}`;
  }
  return rawUrl;
}

async function copyTextToClipboard(text) {
  const clean = String(text || '');
  if (!clean) return false;
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(clean);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = clean;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return Boolean(ok);
  } catch {
    return false;
  }
}

function isUiAuthOrPrivateError(item) {
  if (!item) return false;
  if (item.requiresBrowserOpen) return true;
  const errText = String(item.error || '').toLowerCase();
  if (!errText) return false;
  return (
    errText.includes('private video') ||
    errText.includes('this video is private') ||
    errText.includes('sign in to confirm') ||
    errText.includes('sign in to view') ||
    errText.includes('confirm your age') ||
    errText.includes('not a bot') ||
    errText.includes('members-only') ||
    errText.includes('members only') ||
    errText.includes('use --cookies-from-browser')
  );
}

// ─── Detaylı İndirme İlerleme Modalı (Canlı SVG Hız Grafiği + Kanal Tablosu) ───

function SpeedChart({ speedHistory = [], maxBps = 0, widthPx = 420, heightPx = 72 }) {
  const pts = speedHistory.length;
  if (pts < 2) {
    return (
      <div
        style={{ width: widthPx, height: heightPx }}
        className="tidm-surface-alt rounded-xl border flex items-center justify-center w-full"
      >
        <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          Hız verisi bekleniyor...
        </span>
      </div>
    );
  }

  const peak = maxBps > 0 ? maxBps : Math.max(...speedHistory, 1);
  const padX = 2;
  const padY = 4;
  const W = widthPx - padX * 2;
  const H = heightPx - padY * 2;

  const toX = (i) => padX + (i / (pts - 1)) * W;
  const toY = (v) => padY + H - (v / peak) * H;

  const linePoints = speedHistory
    .map((v, i) => `${toX(i).toFixed(1)},${toY(v).toFixed(1)}`)
    .join(' ');
  const areaPoints =
    `${toX(0).toFixed(1)},${(padY + H).toFixed(1)} ` +
    linePoints +
    ` ${toX(pts - 1).toFixed(1)},${(padY + H).toFixed(1)}`;

  return (
    <svg
      width={widthPx}
      height={heightPx}
      className="tidm-surface-alt rounded-xl border w-full"
      viewBox={`0 0 ${widthPx} ${heightPx}`}
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id="speedGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style={{ stopColor: 'var(--accent-primary)' }} stopOpacity="0.42" />
          <stop offset="100%" style={{ stopColor: 'var(--accent-primary)' }} stopOpacity="0.03" />
        </linearGradient>
      </defs>
      <polygon points={areaPoints} fill="url(#speedGrad)" />
      <polyline
        points={linePoints}
        fill="none"
        style={{ stroke: 'var(--accent-primary)' }}
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function DownloadDetailModal({ item, onClose, api }) {
  const [copiedUrl, setCopiedUrl] = useState(false);

  useEffect(() => {
    setCopiedUrl(false);
  }, [item?.id, item?.url]);

  if (!item) return null;

  const handleCopyDetailUrl = async () => {
    if (!item.url) return;
    const ok = await copyTextToClipboard(item.url);
    if (ok) {
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1800);
    }
  };

  const statusMeta = {
    downloading: { label: 'İndiriliyor', colorVar: 'var(--accent-text)' },
    probing: { label: 'Bağlanıyor...', colorVar: 'var(--accent-text)' },
    merging: { label: 'Birleştiriliyor...', colorVar: 'var(--accent-text)' },
    paused: { label: 'Duraklatıldı', colorVar: 'var(--btn-warn-text)' },
    completed: { label: 'Tamamlandı', colorVar: 'var(--btn-success-text)' },
    queued: { label: 'Kuyrukta', colorVar: 'var(--btn-warn-text)' },
    cancelled: { label: 'İptal Edildi', colorVar: 'var(--text-muted)' },
    error: { label: 'Hata', colorVar: 'var(--btn-danger-text)' },
  }[item.status] || { label: item.status, colorVar: 'var(--text-muted)' };

  const speedHistory = Array.isArray(item.speedHistory) ? item.speedHistory : [];
  const peakBps = speedHistory.length > 0 ? Math.max(...speedHistory) : 0;

  const overallPct =
    item.status === 'completed'
      ? 100
      : item.isStreamDownload && typeof item.streamPercent === 'number'
      ? Math.min(100, item.streamPercent)
      : item.totalBytes > 0
      ? Math.min(100, (item.downloadedBytes / item.totalBytes) * 100)
      : 0;

  const isActive = item.status === 'downloading' || item.status === 'probing';
  const techMeta = extractDetailTechnicalMeta(item);

  return (
    <div className="tidm-modal-backdrop fixed inset-0 z-50 flex items-center justify-center backdrop-blur-sm p-4">
      <div
        style={{
          backgroundColor: 'var(--modal-bg)',
          borderColor: 'var(--border-color)',
          color: 'var(--text-primary)',
        }}
        className="tidm-modal-surface tidm-modal-panel w-full max-w-2xl rounded-2xl border shadow-2xl flex flex-col max-h-[88vh] overflow-hidden"
      >
        {/* Başlık */}
        <div
          style={{ backgroundColor: 'var(--modal-bg)', borderColor: 'var(--border-color)' }}
          className="px-5 py-3.5 border-b flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl tidm-btn-accent-soft border flex items-center justify-center shrink-0">
              <Gauge className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2
                className="text-sm font-semibold truncate"
                style={{ color: 'var(--text-primary)' }}
                title={item.fileName}
              >
                {item.fileName}
              </h2>
              <p className="text-[11px] font-medium" style={{ color: statusMeta.colorVar }}>
                {statusMeta.label}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="tidm-btn-secondary p-1.5 rounded-lg border transition cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          {/* Üst meta bilgiler */}
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="tidm-secondary-box rounded-xl border px-3.5 py-2.5 space-y-0.5">
              <div className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                Anlık Hız
              </div>
              <div className="tidm-speed font-mono font-bold text-base">
                {item.speedBps > 0 ? `${(item.speedBps / 1024 / 1024).toFixed(2)} MB/s` : '—'}
              </div>
            </div>
            <div className="tidm-secondary-box rounded-xl border px-3.5 py-2.5 space-y-0.5">
              <div className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                Zirve Hız
              </div>
              <div className="font-mono font-bold text-base" style={{ color: 'var(--accent-text)' }}>
                {peakBps > 0 ? `${(peakBps / 1024 / 1024).toFixed(2)} MB/s` : '—'}
              </div>
            </div>
            <div className="tidm-secondary-box rounded-xl border px-3.5 py-2.5 space-y-0.5">
              <div className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                {item.status === 'completed' ? 'İndirme Süresi' : 'Kalan Süre'}
              </div>
              <div className="font-mono font-semibold" style={{ color: 'var(--text-primary)' }}>
                {item.status === 'completed'
                  ? `Süre: ${getCompletedDurationText(item) || '1 sn'}`
                  : item.etaSeconds > 0
                  ? (() => {
                      const s = item.etaSeconds;
                      const h = Math.floor(s / 3600);
                      const m = Math.floor((s % 3600) / 60);
                      const sec = s % 60;
                      if (h > 0) return `${h}sa ${m}dk ${sec}sn`;
                      if (m > 0) return `${m}dk ${sec}sn`;
                      return `${sec} sn`;
                    })()
                  : '—'}
              </div>
            </div>
            <div className="tidm-secondary-box rounded-xl border px-3.5 py-2.5 space-y-0.5">
              <div className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                İndirilen / Toplam
              </div>
              <div className="font-mono font-semibold" style={{ color: 'var(--text-primary)' }}>
                {item.totalBytes > 0
                  ? `${(item.downloadedBytes / 1024 / 1024).toFixed(2)} / ${(item.totalBytes / 1024 / 1024).toFixed(2)} MB`
                  : `${(item.downloadedBytes / 1024 / 1024).toFixed(2)} MB`}
              </div>
            </div>
          </div>

          {/* Teknik İndirme Bilgileri Tablosu (Uzantı, Kalite, Motor, Kanal) */}
          <div className="tidm-secondary-box rounded-xl border overflow-hidden">
            <div
              style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
              className="px-3.5 py-2 border-b text-[10px] font-semibold uppercase tracking-wider"
            >
              Teknik İndirme Bilgileri
            </div>
            <div
              style={{ borderColor: 'var(--border-color)' }}
              className="grid grid-cols-2 sm:grid-cols-4 text-xs"
            >
              <div
                style={{ borderColor: 'var(--border-color)' }}
                className="px-3.5 py-2.5 space-y-0.5 border-b sm:border-b-0 sm:border-r"
              >
                <div className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                  Dosya Uzantısı
                </div>
                <div className="font-mono font-bold" style={{ color: 'var(--text-primary)' }}>
                  {techMeta.extension}
                </div>
              </div>
              <div
                style={{ borderColor: 'var(--border-color)' }}
                className="px-3.5 py-2.5 space-y-0.5 border-b sm:border-b-0 sm:border-r"
              >
                <div className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                  Video / Format Kalitesi
                </div>
                <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {techMeta.qualityLabel}
                </div>
              </div>
              <div
                style={{ borderColor: 'var(--border-color)' }}
                className="px-3.5 py-2.5 space-y-0.5 border-b sm:border-b-0 sm:border-r"
              >
                <div className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                  İndirme Motoru
                </div>
                <div className="font-semibold" style={{ color: 'var(--accent-text)' }}>
                  {techMeta.engineLabel}
                </div>
              </div>
              <div className="px-3.5 py-2.5 space-y-0.5">
                <div className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                  Kanal / Parça Sayısı
                </div>
                <div className="tidm-speed font-mono font-bold">{techMeta.channelsLabel}</div>
              </div>
            </div>
          </div>

          {/* İlerleme çubuğu */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
              <span>Genel İlerleme</span>
              <span className="font-mono font-semibold" style={{ color: 'var(--text-primary)' }}>
                %{overallPct.toFixed(1)}
              </span>
            </div>
            <div className="tidm-progress-track w-full h-2.5 rounded-full border overflow-hidden">
              <div
                className="tidm-progress-fill h-full rounded-full transition-all duration-200"
                style={{ width: `${overallPct}%` }}
              />
            </div>
          </div>

          {/* Canlı SVG Hız Grafiği */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                Canlı Hız Grafiği (Son {speedHistory.length} Saniye)
              </span>
              {peakBps > 0 && (
                <span className="text-[11px] font-mono" style={{ color: 'var(--accent-text)' }}>
                  Zirve: {(peakBps / 1024 / 1024).toFixed(2)} MB/s
                </span>
              )}
            </div>
            <SpeedChart speedHistory={speedHistory} maxBps={peakBps} widthPx={580} heightPx={80} />
          </div>

          {/* Kanal (Chunk) Tablosu */}
          {Array.isArray(item.chunks) && item.chunks.length > 0 && (
            <div className="space-y-1.5">
              <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                {item.isStreamDownload
                  ? `Eşzamanlı Kanal Durumu (${item.chunks.length} Kanal)`
                  : `Paralel Parça Durumu (${item.chunks.length} Parça)`}
              </span>
              <div className="tidm-secondary-box rounded-xl border overflow-hidden">
                <table className="w-full text-xs">
                  <thead>
                    <tr
                      style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
                      className="border-b text-[10px] uppercase tracking-wide"
                    >
                      <th className="px-3 py-2 text-left">#</th>
                      {!item.isStreamDownload && (
                        <>
                          <th className="px-3 py-2 text-left">Bayt Aralığı</th>
                          <th className="px-3 py-2 text-right">İndirilen</th>
                          <th className="px-3 py-2 text-right">Toplam</th>
                        </>
                      )}
                      <th className="px-3 py-2 text-right">İlerleme</th>
                      <th className="px-3 py-2 text-left">Durum</th>
                      <th className="px-3 py-2 text-left">Doluluk</th>
                    </tr>
                  </thead>
                  <tbody>
                    {item.chunks.map((chunk) => {
                      const chunkLen =
                        !item.isStreamDownload && chunk.end !== null
                          ? chunk.end - chunk.start + 1
                          : 0;
                      const chunkPct = item.isStreamDownload
                        ? item.status === 'completed' || chunk.completed
                          ? 100
                          : Math.min(100, Math.max(0, chunk.downloaded || 0))
                        : chunkLen > 0
                        ? Math.min(100, (chunk.downloaded / chunkLen) * 100)
                        : item.status === 'completed'
                        ? 100
                        : 0;
                      const chunkDone = chunk.completed || item.status === 'completed';
                      return (
                        <tr
                          key={chunk.index}
                          style={{ borderColor: 'var(--border-color)' }}
                          className="tidm-row-hover border-t transition"
                        >
                          <td className="px-3 py-2 font-mono" style={{ color: 'var(--text-muted)' }}>
                            {chunk.index + 1}
                          </td>
                          {!item.isStreamDownload && (
                            <>
                              <td className="px-3 py-2 font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
                                {chunk.start != null
                                  ? `${(chunk.start / 1024 / 1024).toFixed(2)}–${chunk.end != null ? (chunk.end / 1024 / 1024).toFixed(2) : '?'} MB`
                                  : '—'}
                              </td>
                              <td className="px-3 py-2 font-mono text-right" style={{ color: 'var(--text-secondary)' }}>
                                {(chunk.downloaded / 1024 / 1024).toFixed(2)} MB
                              </td>
                              <td className="px-3 py-2 font-mono text-right" style={{ color: 'var(--text-muted)' }}>
                                {chunkLen > 0 ? `${(chunkLen / 1024 / 1024).toFixed(2)} MB` : '—'}
                              </td>
                            </>
                          )}
                          <td className="px-3 py-2 font-mono text-right" style={{ color: 'var(--text-primary)' }}>
                            %{chunkPct.toFixed(0)}
                          </td>
                          <td className="px-3 py-2">
                            <span
                              className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${
                                chunkDone
                                  ? 'tidm-badge-done'
                                  : item.status === 'paused'
                                  ? 'tidm-badge-queue'
                                  : chunkPct > 0
                                  ? 'tidm-btn-accent-soft'
                                  : 'tidm-btn-secondary'
                              }`}
                            >
                              {chunkDone
                                ? 'Tamamlandı'
                                : item.status === 'paused'
                                ? 'Duraklatıldı'
                                : chunkPct > 0
                                ? 'İndiriliyor'
                                : 'Bekliyor'}
                            </span>
                          </td>
                          <td className="px-3 py-2 w-28">
                            <div className="tidm-progress-track w-full h-2 rounded-full border overflow-hidden">
                              <div
                                className="tidm-chunk-fill h-full rounded-full transition-all duration-150"
                                style={{ width: `${chunkPct}%` }}
                              />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* URL & Kayıt Yeri */}
          <div className="tidm-secondary-box rounded-xl border p-3.5 space-y-2.5 text-xs">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                  Kaynak URL
                </span>
                {item.url && (
                  <button
                    type="button"
                    onClick={handleCopyDetailUrl}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition cursor-pointer shrink-0 ${
                      copiedUrl ? 'tidm-btn-success' : 'tidm-btn-secondary'
                    }`}
                  >
                    {copiedUrl ? (
                      <>
                        <CheckCircle2 className="w-3 h-3" />
                        <span>Kopyalandı ✓</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" style={{ color: 'var(--accent-text)' }} />
                        <span>Kopyala</span>
                      </>
                    )}
                  </button>
                )}
              </div>
              <div
                style={{
                  userSelect: 'text',
                  WebkitUserSelect: 'text',
                  backgroundColor: 'var(--modal-bg)',
                  borderColor: 'var(--border-color)',
                  color: 'var(--text-primary)',
                }}
                className="font-mono break-all text-[11px] select-text cursor-text border rounded-lg px-2.5 py-1.5"
              >
                {item.url}
              </div>
            </div>
            {item.savePath && (
              <div className="space-y-0.5">
                <div className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                  Kayıt Yeri
                </div>
                <div
                  style={{
                    userSelect: 'text',
                    WebkitUserSelect: 'text',
                    color: 'var(--text-secondary)',
                  }}
                  className="font-mono break-all text-[11px] select-text cursor-text"
                >
                  {item.savePath}
                </div>
              </div>
            )}
          </div>

          {item.error && (
            <div className="tidm-badge-error rounded-xl border px-3.5 py-2.5 text-xs flex items-start gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{item.error}</span>
            </div>
          )}
        </div>

        {/* Alt Aksiyon Çubuğu */}
        <div
          style={{ backgroundColor: 'var(--modal-bg)', borderColor: 'var(--border-color)' }}
          className="px-5 py-3.5 border-t flex items-center justify-between gap-2 flex-wrap"
        >
          <div className="flex items-center gap-2 flex-wrap">
            {isActive && (
              <button
                type="button"
                onClick={() => api?.pauseDownload(item.id)}
                className="tidm-btn-warning flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition cursor-pointer"
              >
                <Pause className="w-3.5 h-3.5" />
                Duraklat
              </button>
            )}
            {(item.status === 'paused' || item.status === 'error' || item.status === 'cancelled') && (
              <button
                type="button"
                onClick={() => api?.resumeDownload(item.id)}
                className="tidm-btn-success flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                Devam Et
              </button>
            )}
            {item.status === 'error' && item.url && (
              <button
                type="button"
                onClick={() => api?.openExternalUrl?.(resolveItemBrowserUrl(item))}
                className="tidm-btn-purple flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Tarayıcıda Aç
              </button>
            )}
            {(isActive || item.status === 'paused' || item.status === 'queued') && (
              <button
                type="button"
                onClick={() => { api?.cancelDownload(item.id); onClose(); }}
                className="tidm-btn-danger flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition cursor-pointer"
              >
                <XCircle className="w-3.5 h-3.5" />
                İptal Et
              </button>
            )}
            {item.status === 'completed' && item.savePath && (
              <>
                <button
                  type="button"
                  onClick={() => api?.openFile(item.savePath)}
                  className="tidm-btn-primary flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold transition cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  Aç
                </button>
                <button
                  type="button"
                  onClick={() => api?.openItemFolder(item.savePath)}
                  className="tidm-btn-secondary flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-medium transition cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" style={{ color: 'var(--accent-text)' }} />
                  Klasörü Aç
                </button>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="tidm-btn-secondary px-4 py-1.5 rounded-xl border text-xs font-medium transition cursor-pointer"
          >
            Kapat
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Bağımsız Masaüstü "İndirme Tamamlandı" Penceresi (~460x230px, Çerçevesiz) ───

function DownloadCompletedToast({ completedItem, onClose, onDontShowAgain, api }) {
  if (!completedItem) return null;
  const sizeBytes =
    completedItem.totalBytes > 0 ? completedItem.totalBytes : completedItem.downloadedBytes || 0;
  const completedDurationText = getCompletedDurationText(completedItem);

  return (
    <div
      style={{
        backgroundColor: 'var(--modal-bg)',
        borderColor: 'var(--border-color)',
        color: 'var(--text-primary)',
      }}
      className="tidm-modal-surface tidm-modal-panel h-screen w-screen overflow-hidden flex flex-col border select-none"
    >
      <div
        style={{ WebkitAppRegion: 'drag' }}
        className="tidm-header h-8 shrink-0 px-3 border-b flex items-center justify-between"
      >
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-4 h-4 rounded tidm-badge-done border flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-3 h-3" />
          </div>
          <span className="text-[11.5px] font-bold tracking-wide truncate">
            İndirme Tamamlandı — TurboIDM
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          style={{ WebkitAppRegion: 'no-drag', color: 'var(--text-header-muted)' }}
          title="Kapat"
          className="w-5 h-5 rounded hover:bg-rose-500/20 hover:text-rose-400 flex items-center justify-center transition cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex-1 px-4 py-3 flex flex-col justify-between overflow-hidden">
        <div className="flex items-start gap-3 min-w-0">
          <FileTypeIcon item={completedItem} />
          <div className="min-w-0 flex-1 space-y-1">
            <div
              className="text-xs font-semibold truncate"
              style={{ color: 'var(--text-primary)' }}
              title={completedItem.fileName}
            >
              {completedItem.fileName}
            </div>
            <div
              className="flex items-center gap-2 text-[11px] font-mono"
              style={{ color: 'var(--text-muted)' }}
            >
              <span className="font-semibold" style={{ color: 'var(--btn-success-text)' }}>
                {sizeBytes > 0 ? formatBytes(sizeBytes) : 'Tamamlandı'}
              </span>
              {completedDurationText && (
                <>
                  <span>•</span>
                  <span className="font-medium" style={{ color: 'var(--accent-text)' }}>
                    Süre: {completedDurationText}
                  </span>
                </>
              )}
              <span>•</span>
              <span className="truncate">100% İndirildi</span>
            </div>
            {completedItem.savePath && (
              <div
                style={{
                  backgroundColor: 'var(--surface-secondary)',
                  borderColor: 'var(--border-color)',
                  color: 'var(--text-secondary)',
                }}
                className="tidm-secondary-box text-[10.5px] font-mono truncate border rounded px-2 py-1"
                title={completedItem.savePath}
              >
                {completedItem.savePath}
              </div>
            )}
          </div>
        </div>

        <div className="space-y-2 pt-1">
          <label
            style={{ color: 'var(--text-muted)' }}
            className="inline-flex items-center gap-2 text-[11px] cursor-pointer select-none"
          >
            <input
              type="checkbox"
              onChange={(e) => onDontShowAgain?.(e.target.checked)}
              style={{ accentColor: 'var(--accent-primary)' }}
              className="rounded cursor-pointer"
            />
            <span>Bu bildirimi bir daha gösterme</span>
          </label>

          <div
            style={{
              backgroundColor: 'var(--modal-bg)',
              borderColor: 'var(--border-color)',
            }}
            className="flex items-center justify-between gap-2 pt-1.5 border-t"
          >
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!completedItem.savePath}
                onClick={async () => {
                  if (completedItem.savePath) {
                    await api?.openFile(completedItem.savePath);
                  }
                  onClose?.();
                }}
                className="tidm-btn-primary flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg disabled:opacity-40 text-xs font-semibold transition cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                Aç
              </button>
              <button
                type="button"
                disabled={!completedItem.savePath}
                onClick={async () => {
                  if (completedItem.savePath) {
                    await api?.openItemFolder(completedItem.savePath);
                  }
                  onClose?.();
                }}
                className="tidm-btn-secondary flex items-center gap-1.5 px-3 py-1.5 rounded-lg border disabled:opacity-40 text-xs font-medium transition cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" style={{ color: 'var(--accent-text)' }} />
                Klasör
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="tidm-btn-secondary px-3.5 py-1.5 rounded-lg border text-xs font-medium transition cursor-pointer"
            >
              Kapat
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function DownloadCompleteWindow({ api }) {
  const [completedItem, setCompletedItem] = useState(null);

  useEffect(() => {
    applyInitialUrlTheme();
    if (!api) return;
    api.getSettings?.().then((s) => {
      if (s?.theme) {
        applyUiThemeInstant(s.theme);
      }
    });
    const offSettings = api.onSettingsUpdated?.((s) => {
      if (s?.theme) {
        applyUiThemeInstant(s.theme);
      }
    });
    const offTheme = api.onThemeUpdated?.((nextTheme) => {
      if (nextTheme) {
        applyUiThemeInstant(nextTheme);
      }
    });
    api.getCompletionPayload?.().then((initial) => {
      if (initial) setCompletedItem(initial);
    });
    const offPayload = api.onCompletionPayload?.((nextItem) => {
      if (nextItem) setCompletedItem(nextItem);
    });
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        api.closeCurrentWindow?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      offSettings?.();
      offTheme?.();
      offPayload?.();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [api]);

  if (!completedItem) {
    return (
      <div
        style={{
          backgroundColor: 'var(--modal-bg)',
          borderColor: 'var(--border-color)',
          color: 'var(--text-muted)',
        }}
        className="h-screen w-screen border flex items-center justify-center text-xs"
      >
        Bildirim yükleniyor...
      </div>
    );
  }

  return (
    <DownloadCompletedToast
      completedItem={completedItem}
      onClose={() => api?.closeCurrentWindow?.()}
      onDontShowAgain={(dontShow) => {
        api?.setShowCompletionNotice?.(!dontShow);
      }}
      api={api}
    />
  );
}

// ─── Akıllı Tarayıcı Eklentisi Kurulum Penceresi (3 Adımlı Görsel Rehber + Pano + Beni Oku) ───

function ChromeExtensionSetupModal({ isOpen, info, onClose, api }) {
  const [copiedAgain, setCopiedAgain] = useState(false);
  const [statusHint, setStatusHint] = useState('');

  useEffect(() => {
    if (!isOpen) {
      setCopiedAgain(false);
      setStatusHint('');
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const extPath = info?.path || '';
  const extId = info?.extensionId || 'plcgppilhhehkdhoblacedmgjgpmcnmo';

  const handleCopyPath = async () => {
    if (!extPath) return;
    try {
      await navigator.clipboard.writeText(extPath);
      setCopiedAgain(true);
      setTimeout(() => setCopiedAgain(false), 2000);
    } catch {
      await api?.prepareChromeExtensionSetup?.();
      setCopiedAgain(true);
      setTimeout(() => setCopiedAgain(false), 2000);
    }
  };

  const handleOpenExtensionsPage = async () => {
    const res = await api?.openBrowserExtensionsPage?.();
    if (res?.ok) {
      setStatusHint(
        'Tarayıcı açıldı! Klasör yolu panonuzda hazır; "Paketlenmemiş öğe yükle" penceresinde Ctrl+V ile yapıştırabilirsiniz.'
      );
    } else {
      try {
        await navigator.clipboard.writeText('chrome://extensions');
        setStatusHint(
          'Tarayıcı adres çubuğuna "chrome://extensions" (panoya kopyalandı) yazıp Enter tuşuna basın.'
        );
      } catch {
        setStatusHint('Tarayıcınızın adres çubuğuna chrome://extensions yazıp Enter tuşuna basın.');
      }
    }
  };

  const handleOpenFolder = async () => {
    await api?.openChromeExtensionFolder?.();
    setStatusHint('Eklenti klasörü dosya gezgininde açıldı ve yolu panoya kopyalandı.');
  };

  const handleOpenReadme = async () => {
    const res = await api?.openReadmeGuide?.();
    if (!res?.ok) {
      setStatusHint(res?.error || 'BENI-OKU rehberi açılamadı.');
    }
  };

  return (
    <div className="tidm-modal-backdrop fixed inset-0 z-[65] flex items-center justify-center backdrop-blur-sm p-4">
      <div
        style={{
          backgroundColor: 'var(--modal-bg)',
          borderColor: 'var(--border-color)',
          color: 'var(--text-primary)',
        }}
        className="tidm-modal-surface tidm-modal-panel w-full max-w-2xl rounded-2xl border shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Başlık */}
        <div
          style={{ backgroundColor: 'var(--modal-bg)', borderColor: 'var(--border-color)' }}
          className="px-5 py-3.5 border-b flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl tidm-btn-accent-soft border flex items-center justify-center shrink-0">
              <Globe className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                  Chrome & Edge Tarayıcı Eklentisi Kurulumu
                </h2>
                {info?.copiedToClipboard && (
                  <span className="tidm-badge-done text-[10px] font-semibold px-2 py-0.5 rounded-full border flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3" /> Klasör Yolu Panoya Kopyalandı
                  </span>
                )}
              </div>
              <p className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                Otomatik Kayıt Kimliği:{' '}
                <span className="font-mono font-semibold" style={{ color: 'var(--accent-text)' }}>
                  {extId}
                </span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="tidm-btn-secondary p-1.5 rounded-lg border transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Gövde */}
        <div className="p-5 space-y-4 overflow-y-auto">
          {/* Önerilen Kurulum Akışı ve Kilitli Uzantı Kurtarma Uyarısı */}
          <div className="tidm-btn-warning rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed space-y-1">
            <div className="font-bold flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              Kilitli / Gri Uzantı Uyarısı Gören Kullanıcılar İçin:
            </div>
            <p className="text-[11.5px] opacity-95">
              Tarayıcınızda <em>&quot;Bu uzantı bilinen bir kaynaktan değil ve bilginiz olmadan eklenmiş olabilir&quot;</em> uyarısıyla kilitlenmiş eski bir kayıt varsa önce kart üzerindeki <strong>&quot;Kaldır&quot; (Remove)</strong> butonuna basın; ardından sağ üstten <strong>Geliştirici modu</strong>&apos;nu açıp <strong>&quot;Paketlenmemiş öğe yükle&quot;</strong> ile panoya kopyalanan <span className="font-mono font-semibold">resources\chrome-extension</span> klasörünü (<kbd className="tidm-secondary-box px-1 py-0.5 rounded border">Ctrl+V</kbd>) tek adımda seçerek kısıtlamasız aktif edin.
            </p>
          </div>

          {/* Kopyalanan Klasör Yolu Kutusu */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
              Gömülü Eklenti Klasörü — Geliştirici Modu &rarr; Paketlenmemiş Öğe Yükle (Panoya Kopyalandı)
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={extPath}
                onClick={(e) => e.target.select()}
                style={{
                  backgroundColor: 'var(--surface-secondary)',
                  borderColor: 'var(--border-color)',
                  color: 'var(--text-primary)',
                }}
                className="tidm-secondary-box flex-1 min-w-0 border rounded-xl px-3 py-2 text-xs font-mono outline-none"
              />
              <button
                type="button"
                onClick={handleCopyPath}
                className="tidm-btn-secondary shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-medium transition cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" style={{ color: 'var(--accent-text)' }} />
                {copiedAgain ? 'Kopyalandı ✓' : 'Yolu Kopyala'}
              </button>
              <button
                type="button"
                onClick={handleOpenFolder}
                className="tidm-btn-secondary shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-medium transition cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" style={{ color: 'var(--accent-text)' }} />
                Klasörü Aç
              </button>
            </div>
          </div>

          {/* 3 Adımlı Görsel Rehber */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="tidm-secondary-box rounded-xl border p-3.5 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="tidm-btn-accent-soft w-6 h-6 rounded-full border text-xs font-bold flex items-center justify-center">
                  1
                </span>
                <span className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                  Uzantıları Açın
                </span>
              </div>
              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                Aşağıdaki <strong style={{ color: 'var(--text-primary)' }}>chrome://extensions sayfasını aç</strong> butonuna basın veya adres çubuğuna yazın.
              </p>
            </div>

            <div className="tidm-secondary-box rounded-xl border p-3.5 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="tidm-btn-accent-soft w-6 h-6 rounded-full border text-xs font-bold flex items-center justify-center">
                  2
                </span>
                <span className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                  Geliştirici Modu
                </span>
              </div>
              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                Uzantılar sayfasının sağ üst köşesinde yer alan <strong style={{ color: 'var(--text-primary)' }}>Geliştirici modu</strong> anahtarını açık konuma getirin.
              </p>
            </div>

            <div className="tidm-secondary-box rounded-xl border p-3.5 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="tidm-badge-done w-6 h-6 rounded-full border text-xs font-bold flex items-center justify-center">
                  3
                </span>
                <span className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                  Klasörü Seçin (Ctrl+V)
                </span>
              </div>
              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                Sol üstteki <strong style={{ color: 'var(--text-primary)' }}>Paketlenmemiş öğe yükle</strong> butonuna basıp <strong style={{ color: 'var(--accent-text)' }}>Ctrl+V</strong> ile panodaki klasörü seçin.
              </p>
            </div>
          </div>

          {statusHint && (
            <div className="tidm-btn-info rounded-xl border px-3.5 py-2 text-xs">
              {statusHint}
            </div>
          )}
        </div>

        {/* Alt Aksiyon Barı */}
        <div
          style={{ backgroundColor: 'var(--modal-bg)', borderColor: 'var(--border-color)' }}
          className="px-5 py-3.5 border-t flex flex-wrap items-center justify-between gap-2"
        >
          <button
            type="button"
            onClick={handleOpenReadme}
            className="tidm-btn-secondary flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-xs font-semibold transition cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5" style={{ color: 'var(--accent-text)' }} />
            Beni Oku Rehberini Aç
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleOpenExtensionsPage}
              className="tidm-btn-primary flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold transition cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              chrome://extensions sayfasını aç
            </button>
            <button
              type="button"
              onClick={onClose}
              className="tidm-btn-secondary px-4 py-2 rounded-xl border text-xs font-medium transition cursor-pointer"
            >
              Kapat
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Akıllı Mükerrer (Duplicate) Dosya Koruması Onay Bileşeni ───

function DuplicatePromptOverlay({ duplicateInfo, onOpenExisting, onOverwrite, onRenameDownload, onCancel, compact = false }) {
  if (!duplicateInfo) return null;

  return (
    <div className="tidm-modal-backdrop fixed inset-0 z-[70] flex items-center justify-center backdrop-blur-sm p-3">
      <div
        style={{
          backgroundColor: 'var(--modal-bg)',
          borderColor: 'var(--border-color)',
          color: 'var(--text-primary)',
        }}
        className={`tidm-modal-surface w-full ${
          compact ? 'max-w-md p-3.5 space-y-2.5' : 'max-w-lg p-5 space-y-4'
        } rounded-2xl border shadow-2xl`}
      >
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="tidm-btn-warning w-8 h-8 rounded-xl border flex items-center justify-center shrink-0">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-xs font-bold" style={{ color: 'var(--btn-warn-text)' }}>
                Mükerrer Dosya Tespit Edildi
              </h3>
              <p className="text-[11px] mt-0.5 leading-snug" style={{ color: 'var(--text-secondary)' }}>
                <strong style={{ color: 'var(--text-primary)' }}>{duplicateInfo.fileName}</strong> dosyası veya bağlantısı zaten indirilmiş / hedef klasörde mevcut. Ne yapmak istersiniz?
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="tidm-btn-secondary p-1 rounded-lg border cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {duplicateInfo.existingPath && (
          <div
            style={{
              backgroundColor: 'var(--surface-secondary)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-muted)',
            }}
            className="tidm-secondary-box text-[10.5px] font-mono border rounded-lg px-2.5 py-1.5 truncate"
            title={duplicateInfo.existingPath}
          >
            Konum: {duplicateInfo.existingPath}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onOpenExisting}
            className="tidm-btn-success flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition cursor-pointer"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Mevcut Dosyayı Aç
          </button>
          <button
            type="button"
            onClick={onOverwrite}
            className="tidm-btn-danger flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Üzerine Yaz
          </button>
          <button
            type="button"
            onClick={onRenameDownload}
            className="tidm-btn-primary flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold transition cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Yeniden Adlandırarak İndir
          </button>
        </div>
      </div>
    </div>
  );
}

function cleanBatchCandidateUrl(raw = '') {
  let candidate = String(raw || '').trim();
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

function extractUrlsFromBatchText(rawText = '') {
  if (!rawText || typeof rawText !== 'string') return [];
  const matches = rawText.match(/https?:\/\/[^\s"'<>`]+/gi) || [];
  const seen = new Set();
  const list = [];
  for (const raw of matches) {
    if (list.length >= BATCH_MAX_PREVIEW_URLS) break;
    const cleaned = cleanBatchCandidateUrl(raw);
    if (!cleaned) continue;
    try {
      const parsed = new URL(cleaned);
      if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) continue;
      const normalized = parsed.toString();
      if (!seen.has(normalized) && !seen.has(cleaned)) {
        seen.add(normalized);
        seen.add(cleaned);
        list.push(cleaned);
      }
    } catch {
      // geçersiz URL atla
    }
  }
  return list;
}

function expandBatchWildcardUrls({
  pattern = '',
  rangeType = 'number',
  start = '1',
  end = '24',
  wildcardLength = 2,
} = {}) {
  const trimmed = String(pattern || '').trim();
  if (!trimmed) return { urls: [], hint: 'Yıldız (*) içeren bir URL şablonu girin.' };
  if (!/^https?:\/\//i.test(trimmed)) {
    return { urls: [], hint: 'Şablon http:// veya https:// ile başlamalıdır.' };
  }
  if (!trimmed.includes('*')) {
    return {
      urls: [],
      hint: 'Şablon içinde değişecek konuma yıldız (*) ekleyin (Örn: https://ornek.com/video-*.mp4).',
    };
  }

  const sRaw = String(start ?? '').trim();
  const eRaw = String(end ?? '').trim();
  if (!sRaw || !eRaw) {
    return { urls: [], hint: 'Başlangıç ve bitiş aralığını girin.' };
  }

  const tokens = [];
  if (rangeType === 'letter') {
    if (!/^[a-zA-Z]$/.test(sRaw) || !/^[a-zA-Z]$/.test(eRaw)) {
      return { urls: [], hint: 'Harf aralığı için tek harf girin (Örn: a – z veya A – Z).' };
    }
    const useUpper = sRaw === sRaw.toUpperCase() && eRaw === eRaw.toUpperCase();
    const sCode = (useUpper ? sRaw.toUpperCase() : sRaw.toLowerCase()).charCodeAt(0);
    const eCode = (useUpper ? eRaw.toUpperCase() : eRaw.toLowerCase()).charCodeAt(0);
    const step = sCode <= eCode ? 1 : -1;
    for (let c = sCode; step > 0 ? c <= eCode : c >= eCode; c += step) {
      if (tokens.length >= BATCH_MAX_PREVIEW_URLS) break;
      tokens.push(String.fromCharCode(c));
    }
  } else {
    if (!/^\d+$/.test(sRaw) || !/^\d+$/.test(eRaw)) {
      return { urls: [], hint: 'Sayısal aralık için pozitif tam sayı girin (Örn: 1 – 24).' };
    }
    const sNum = parseInt(sRaw, 10);
    const eNum = parseInt(eRaw, 10);
    const padLen = Math.max(1, Math.min(8, parseInt(wildcardLength, 10) || 1));
    const step = sNum <= eNum ? 1 : -1;
    for (let n = sNum; step > 0 ? n <= eNum : n >= eNum; n += step) {
      if (tokens.length >= BATCH_MAX_PREVIEW_URLS) break;
      tokens.push(String(n).padStart(padLen, '0'));
    }
  }

  const urls = [];
  const seen = new Set();
  for (const token of tokens) {
    const candidate = trimmed.replace(/\*/g, token);
    try {
      const parsed = new URL(candidate);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) {
        if (!seen.has(candidate)) {
          seen.add(candidate);
          urls.push(candidate);
        }
      }
    } catch {
      // geçersiz URL atla
    }
  }

  return { urls, hint: urls.length === 0 ? 'Geçerli bir bağlantı üretilemedi.' : null };
}

function extractBatchItemFileName(rawUrl = '', index = 0) {
  try {
    const u = new URL(rawUrl);
    const cleanPath = u.pathname.replace(/\/+$/, '');
    const lastSeg = cleanPath.split('/').pop() || '';
    if (lastSeg) {
      const decoded = decodeURIComponent(lastSeg).replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim();
      if (decoded) return decoded;
    }
    return `${u.hostname.replace(/[^a-z0-9.-]/gi, '_')}_${index + 1}.bin`;
  } catch {
    return `indirilen_${index + 1}.bin`;
  }
}

function BatchDownloadModal({
  isOpen,
  onClose,
  api,
  categorySettings,
  baseDownloadDir,
  maxConcurrentDownloads,
}) {
  const [activeTab, setActiveTab] = useState('paste'); // 'paste' | 'wildcard'
  const [pasteText, setPasteText] = useState('');
  const [wildcardPattern, setWildcardPattern] = useState('https://ornek.com/video-*.mp4');
  const [rangeType, setRangeType] = useState('number'); // 'number' | 'letter'
  const [rangeStart, setRangeStart] = useState('1');
  const [rangeEnd, setRangeEnd] = useState('24');
  const [wildcardLength, setWildcardLength] = useState(2);
  const [uncheckedUrls, setUncheckedUrls] = useState(() => new Set());
  const [submitting, setSubmitting] = useState(false);
  const [batchError, setBatchError] = useState('');
  const [clipboardStatus, setClipboardStatus] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setBatchError('');
    setClipboardStatus('');
  }, [isOpen]);

  const parsedResult = useMemo(() => {
    if (activeTab === 'paste') {
      const urls = extractUrlsFromBatchText(pasteText);
      return {
        urls,
        hint:
          pasteText.trim() && urls.length === 0
            ? 'Metin içinde geçerli bir http:// veya https:// bağlantısı bulunamadı.'
            : null,
      };
    }
    return expandBatchWildcardUrls({
      pattern: wildcardPattern,
      rangeType,
      start: rangeStart,
      end: rangeEnd,
      wildcardLength,
    });
  }, [activeTab, pasteText, wildcardPattern, rangeType, rangeStart, rangeEnd, wildcardLength]);

  const previewItems = useMemo(() => {
    return parsedResult.urls.map((url, idx) => {
      const fileName = extractBatchItemFileName(url, idx);
      const streamType = getItemStreamType({ url, fileName });
      const categoryId = inferAutoCategory({
        fileName,
        url,
        streamType: streamType || '',
        quality: 'best',
      });
      const catMeta =
        FILE_INFO_CATEGORIES.find((c) => c.id === categoryId) || FILE_INFO_CATEGORIES[5];
      const targetFolder = resolveUiCategoryPath(categoryId, categorySettings, baseDownloadDir);
      return {
        url,
        fileName,
        categoryId: catMeta.id,
        categoryLabel: catMeta.label,
        subfolder: catMeta.subfolder,
        targetFolder,
        checked: !uncheckedUrls.has(url),
      };
    });
  }, [parsedResult.urls, uncheckedUrls, categorySettings, baseDownloadDir]);

  useEffect(() => {
    setUncheckedUrls(new Set());
  }, [activeTab, pasteText, wildcardPattern, rangeType, rangeStart, rangeEnd, wildcardLength]);

  if (!isOpen) return null;

  const selectedItems = previewItems.filter((item) => item.checked);
  const allSelected = previewItems.length > 0 && selectedItems.length === previewItems.length;

  const handleToggleItem = (url) => {
    setUncheckedUrls((prev) => {
      const next = new Set(prev);
      if (next.has(url)) next.delete(url);
      else next.add(url);
      return next;
    });
  };

  const handleSelectAllToggle = () => {
    if (allSelected) {
      setUncheckedUrls(new Set(previewItems.map((i) => i.url)));
    } else {
      setUncheckedUrls(new Set());
    }
  };

  const handlePasteFromClipboard = async () => {
    setBatchError('');
    setClipboardStatus('');
    try {
      const clipText = await navigator.clipboard.readText();
      if (!clipText || !clipText.trim()) {
        setClipboardStatus('Panoda metin bulunamadı.');
        return;
      }
      setPasteText((prev) => (prev.trim() ? `${prev.trim()}\n${clipText.trim()}` : clipText.trim()));
      const found = extractUrlsFromBatchText(clipText);
      setClipboardStatus(
        found.length > 0
          ? `Panodan ${found.length} bağlantı aktarıldı.`
          : 'Pano metni eklendi ancak geçerli URL bulunamadı.'
      );
    } catch {
      setBatchError('Panoya erişilemedi. Bağlantıları doğrudan kutuya Ctrl+V ile yapıştırabilirsiniz.');
    }
  };

  const handleRangeTypeChange = (nextType) => {
    setRangeType(nextType);
    if (nextType === 'letter') {
      setRangeStart('a');
      setRangeEnd('z');
    } else {
      setRangeStart('1');
      setRangeEnd('24');
    }
  };

  const handleEnqueue = async (startLater) => {
    if (!api?.enqueueBatchDownloads) return;
    if (selectedItems.length === 0) {
      setBatchError('Lütfen kuyruğa eklemek için en az bir bağlantı seçin.');
      return;
    }
    setSubmitting(true);
    setBatchError('');
    try {
      const payloadItems = selectedItems.map((item) => ({
        url: item.url,
      }));
      const res = await api.enqueueBatchDownloads(payloadItems, {
        startLater: Boolean(startLater),
      });
      if (res?.addedCount > 0) {
        onClose();
      } else {
        setBatchError(res?.errors?.[0]?.error || 'Seçilen bağlantılar kuyruğa eklenemedi.');
      }
    } catch (err) {
      setBatchError(err?.message || 'Toplu indirme eklenirken bir hata oluştu.');
    } finally {
      setSubmitting(false);
    }
  };

  const getCategoryBadgeStyle = (catId) => {
    switch (catId) {
      case 'video':
      case 'document':
        return 'tidm-btn-accent-soft';
      case 'music':
        return 'tidm-btn-info';
      case 'compressed':
        return 'tidm-btn-warning';
      case 'program':
        return 'tidm-badge-done';
      default:
        return 'tidm-btn-secondary';
    }
  };

  return (
    <div className="tidm-modal-backdrop fixed inset-0 z-50 flex items-center justify-center backdrop-blur-sm p-4">
      <div
        style={{
          backgroundColor: 'var(--modal-bg)',
          borderColor: 'var(--border-color)',
          color: 'var(--text-primary)',
        }}
        className="tidm-modal-surface tidm-modal-panel w-full max-w-3xl rounded-2xl border shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Başlık */}
        <div
          style={{ backgroundColor: 'var(--modal-bg)', borderColor: 'var(--border-color)' }}
          className="px-5 py-3.5 border-b flex items-center justify-between"
        >
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl tidm-btn-accent-soft border flex items-center justify-center">
              <Layers className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Toplu İndirme (Batch Download)
              </h2>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Çoklu bağlantı ayıklayıcı veya yıldız (*) joker karakteri ile seri kuyruk oluşturucu
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="tidm-btn-secondary p-1.5 rounded-lg border transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mod Seçici Sekmeler */}
        <div
          style={{ backgroundColor: 'var(--modal-bg)', borderColor: 'var(--border-color)' }}
          className="px-5 pt-3.5 flex items-center gap-2 border-b pb-3"
        >
          <button
            type="button"
            onClick={() => setActiveTab('paste')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
              activeTab === 'paste' ? 'tidm-btn-primary' : 'tidm-btn-secondary'
            }`}
          >
            Liste / Panodan Yapıştır
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('wildcard')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
              activeTab === 'wildcard' ? 'tidm-btn-primary' : 'tidm-btn-secondary'
            }`}
          >
            Sayı / Harf Aralığı (* Joker Karakteri)
          </button>
        </div>

        {/* İçerik Gövdesi */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          {activeTab === 'paste' ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Bağlantı Listesi veya Karma Metin / HTML Yapıştırın
                </label>
                <div className="flex items-center gap-2">
                  {pasteText && (
                    <button
                      type="button"
                      onClick={() => {
                        setPasteText('');
                        setClipboardStatus('');
                      }}
                      className="tidm-btn-secondary px-2.5 py-1 rounded-lg border text-[11px] transition cursor-pointer"
                    >
                      Temizle
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handlePasteFromClipboard}
                    className="tidm-btn-accent-soft flex items-center gap-1.5 px-3 py-1 rounded-lg border text-xs font-medium transition cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    Panodan Al
                  </button>
                </div>
              </div>
              <textarea
                rows={4}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder={
                  'https://ornek.com/bolum-1\nhttps://ornek.com/notlar.pdf\nveya içinde link geçen herhangi bir web sayfası metni yapıştırın...'
                }
                style={{
                  backgroundColor: 'var(--surface-secondary)',
                  borderColor: 'var(--border-color)',
                  color: 'var(--text-primary)',
                }}
                className="tidm-secondary-box w-full border rounded-xl px-3.5 py-2.5 text-xs font-mono outline-none resize-y"
              />
              {clipboardStatus && (
                <p className="text-[11px]" style={{ color: 'var(--accent-text)' }}>
                  {clipboardStatus}
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Joker Karakterli (*) Şablon Adres
                </label>
                <input
                  type="text"
                  value={wildcardPattern}
                  onChange={(e) => setWildcardPattern(e.target.value)}
                  placeholder="https://ornek.com/video-*.mp4"
                  style={{
                    backgroundColor: 'var(--surface-secondary)',
                    borderColor: 'var(--border-color)',
                    color: 'var(--text-primary)',
                  }}
                  className="tidm-secondary-box w-full border rounded-xl px-3.5 py-2 text-xs font-mono outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Aralık Türü
                  </label>
                  <div
                    style={{
                      backgroundColor: 'var(--surface-secondary)',
                      borderColor: 'var(--border-color)',
                    }}
                    className="tidm-secondary-box grid grid-cols-2 gap-1 p-1 rounded-xl border"
                  >
                    <button
                      type="button"
                      onClick={() => handleRangeTypeChange('number')}
                      style={
                        rangeType === 'number'
                          ? undefined
                          : { color: 'var(--text-muted)', backgroundColor: 'transparent' }
                      }
                      className={`py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                        rangeType === 'number' ? 'tidm-btn-primary' : ''
                      }`}
                    >
                      Sayı (1–24)
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRangeTypeChange('letter')}
                      style={
                        rangeType === 'letter'
                          ? undefined
                          : { color: 'var(--text-muted)', backgroundColor: 'transparent' }
                      }
                      className={`py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                        rangeType === 'letter' ? 'tidm-btn-primary' : ''
                      }`}
                    >
                      Harf (a–z)
                    </button>
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Başlangıç
                  </label>
                  <input
                    type="text"
                    value={rangeStart}
                    maxLength={rangeType === 'letter' ? 1 : 6}
                    onChange={(e) => setRangeStart(e.target.value)}
                    placeholder={rangeType === 'letter' ? 'a' : '1'}
                    style={{
                      backgroundColor: 'var(--surface-secondary)',
                      borderColor: 'var(--border-color)',
                      color: 'var(--text-primary)',
                    }}
                    className="tidm-secondary-box w-full border rounded-xl px-3 py-1.5 text-xs font-mono outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Bitiş
                  </label>
                  <input
                    type="text"
                    value={rangeEnd}
                    maxLength={rangeType === 'letter' ? 1 : 6}
                    onChange={(e) => setRangeEnd(e.target.value)}
                    placeholder={rangeType === 'letter' ? 'z' : '24'}
                    style={{
                      backgroundColor: 'var(--surface-secondary)',
                      borderColor: 'var(--border-color)',
                      color: 'var(--text-primary)',
                    }}
                    className="tidm-secondary-box w-full border rounded-xl px-3 py-1.5 text-xs font-mono outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Basamak Dolgusu (Wildcard)
                  </label>
                  <select
                    value={wildcardLength}
                    disabled={rangeType === 'letter'}
                    onChange={(e) => setWildcardLength(Number(e.target.value))}
                    style={{
                      backgroundColor: 'var(--surface-secondary)',
                      borderColor: 'var(--border-color)',
                      color: 'var(--text-primary)',
                    }}
                    className="tidm-secondary-box w-full border disabled:opacity-40 rounded-xl px-2.5 py-1.5 text-xs outline-none"
                  >
                    <option value={1}>1 Basamak (1, 2, 3)</option>
                    <option value={2}>2 Basamak (01, 02, 03)</option>
                    <option value={3}>3 Basamak (001, 002)</option>
                    <option value={4}>4 Basamak (0001, 0002)</option>
                  </select>
                </div>
              </div>
            </div>
          )}

          {parsedResult.hint && (
            <div className="tidm-btn-warning rounded-xl border px-3 py-2 text-xs">
              {parsedResult.hint}
            </div>
          )}

          {/* Önizleme Tablosu */}
          <div
            style={{
              backgroundColor: 'var(--card-bg)',
              borderColor: 'var(--border-color)',
            }}
            className="tidm-card-surface rounded-xl border overflow-hidden"
          >
            <div
              style={{
                backgroundColor: 'var(--surface-secondary)',
                borderColor: 'var(--border-color)',
              }}
              className="tidm-secondary-box px-3.5 py-2.5 border-b flex items-center justify-between"
            >
              <label
                className="flex items-center gap-2 text-xs font-medium cursor-pointer select-none"
                style={{ color: 'var(--text-primary)' }}
              >
                <input
                  type="checkbox"
                  checked={allSelected}
                  disabled={previewItems.length === 0}
                  onChange={handleSelectAllToggle}
                  style={{ accentColor: 'var(--accent-primary)' }}
                  className="rounded cursor-pointer"
                />
                <span>Tümünü Seç / Kaldır</span>
              </label>
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Seçili:{' '}
                <strong style={{ color: 'var(--accent-text)' }}>{selectedItems.length}</strong> /{' '}
                {previewItems.length} bağlantı • Kategori klasörlerine otomatik yönlendirilir
              </span>
            </div>

            {previewItems.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                Önizleme listesi boş. Yukarıdan bağlantı yapıştırın veya yıldızlı (*) şablon girin.
              </div>
            ) : (
              <div className="max-h-60 overflow-y-auto">
                {previewItems.map((item, idx) => (
                  <label
                    key={item.url}
                    style={{ borderColor: 'var(--border-color)' }}
                    className={`tidm-row-hover px-3.5 py-2 flex items-center gap-3 text-xs transition cursor-pointer ${
                      idx > 0 ? 'border-t' : ''
                    } ${item.checked ? '' : 'opacity-50'}`}
                  >
                    <input
                      type="checkbox"
                      checked={item.checked}
                      onChange={() => handleToggleItem(item.url)}
                      style={{ accentColor: 'var(--accent-primary)' }}
                      className="rounded shrink-0 cursor-pointer"
                    />
                    <div className="min-w-0 flex-1">
                      <div
                        className="font-medium truncate"
                        style={{ color: 'var(--text-primary)' }}
                        title={item.fileName}
                      >
                        {item.fileName}
                      </div>
                      <div
                        className="text-[11px] font-mono truncate"
                        style={{ color: 'var(--text-muted)' }}
                        title={item.url}
                      >
                        {item.url}
                      </div>
                    </div>
                    <span
                      title={item.targetFolder ? `Hedef Klasör: ${item.targetFolder}` : item.subfolder}
                      className={`shrink-0 px-2 py-0.5 rounded-md border text-[10px] font-semibold ${getCategoryBadgeStyle(
                        item.categoryId
                      )}`}
                    >
                      {item.categoryLabel}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>

          {batchError && (
            <div className="tidm-badge-error rounded-xl border px-3 py-2 text-xs">
              {batchError}
            </div>
          )}
        </div>

        {/* Alt Aksiyon Barı */}
        <div
          style={{ backgroundColor: 'var(--modal-bg)', borderColor: 'var(--border-color)' }}
          className="px-5 py-3.5 border-t flex flex-wrap items-center justify-between gap-2"
        >
          <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            Eşzamanlı indirme sınırı:{' '}
            <strong style={{ color: 'var(--text-primary)' }}>{maxConcurrentDownloads}</strong> görev
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="tidm-btn-secondary px-3.5 py-2 rounded-xl border text-xs font-medium transition cursor-pointer"
            >
              Vazgeç
            </button>
            <button
              type="button"
              disabled={submitting || selectedItems.length === 0}
              onClick={() => handleEnqueue(true)}
              className="tidm-btn-warning flex items-center gap-1.5 px-3.5 py-2 rounded-xl border disabled:opacity-40 text-xs font-semibold transition cursor-pointer"
            >
              <AlarmClock className="w-3.5 h-3.5" />
              Tümünü Sonra İndir (Zamanlayıcıya Ekle)
            </button>
            <button
              type="button"
              disabled={submitting || selectedItems.length === 0}
              onClick={() => handleEnqueue(false)}
              className="tidm-btn-primary flex items-center gap-1.5 px-4 py-2 rounded-xl disabled:opacity-40 text-xs font-semibold transition cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              Hemen Kuyruğu Başlat ({selectedItems.length})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function sanitizeUiPlaylistFolder(rawName = '') {
  const cleaned = String(rawName || '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim();
  if (!cleaned) return 'Oynatma Listesi';
  return cleaned.length > 100 ? cleaned.slice(0, 100).replace(/[. ]+$/g, '').trim() : cleaned;
}

const PLAYLIST_QUALITY_OPTIONS = [
  { id: 'best', label: 'En İyi MP4', ext: '.mp4', isAudio: false },
  { id: '1080p', label: '1080p MP4', ext: '.mp4', isAudio: false },
  { id: '720p', label: '720p MP4', ext: '.mp4', isAudio: false },
  { id: '480p', label: '480p MP4', ext: '.mp4', isAudio: false },
  { id: 'audio', label: 'Sadece Ses (MP3 - En İyi)', ext: '.mp3', isAudio: true },
];

function PlaylistDownloadModal({
  isOpen,
  onClose,
  api,
  categorySettings,
  baseDownloadDir,
  defaultConnections = 8,
  maxConcurrentDownloads = 2,
  useBrowserCookies = true,
  onToggleBrowserCookies,
}) {
  const [playlistUrl, setPlaylistUrl] = useState('');
  const [isLoadingList, setIsLoadingList] = useState(false);
  const [playlistData, setPlaylistData] = useState(null);
  const [selectedIndices, setSelectedIndices] = useState(() => new Set());
  const [rangeStartInput, setRangeStartInput] = useState('1');
  const [rangeEndInput, setRangeEndInput] = useState('15');
  const [addIndexPrefix, setAddIndexPrefix] = useState(true);
  const [playlistQuality, setPlaylistQuality] = useState('best');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg('');
  }, [isOpen]);

  const entries = playlistData?.entries || [];
  const totalCount = entries.length;
  const padDigits = totalCount >= 100 ? Math.max(3, String(totalCount).length) : 2;
  const qualityMeta =
    PLAYLIST_QUALITY_OPTIONS.find((q) => q.id === playlistQuality) || PLAYLIST_QUALITY_OPTIONS[0];
  const targetCategory = qualityMeta.isAudio ? 'music' : 'video';

  const targetSubfolderPreview = useMemo(() => {
    const catBase = resolveUiCategoryPath(targetCategory, categorySettings, baseDownloadDir);
    const cleanPlaylistFolder = sanitizeUiPlaylistFolder(
      playlistData?.playlistTitle || 'Oynatma Listesi'
    );
    if (!catBase) {
      const rootLabel = qualityMeta.isAudio ? 'Müzik-TIDM' : 'Videolar-TIDM';
      return `${rootLabel}\\${cleanPlaylistFolder}\\`;
    }
    const sep = catBase.includes('\\') ? '\\' : '/';
    return `${catBase.replace(/[\\/]+$/, '')}${sep}${cleanPlaylistFolder}${sep}`;
  }, [targetCategory, categorySettings, baseDownloadDir, playlistData, qualityMeta.isAudio]);

  if (!isOpen) return null;

  const selectedEntries = entries.filter((e) => selectedIndices.has(e.index));
  const allSelected = entries.length > 0 && selectedEntries.length === entries.length;

  const handleFetchPlaylist = async (e) => {
    if (e?.preventDefault) e.preventDefault();
    const cleanUrl = playlistUrl.trim();
    if (!cleanUrl) {
      setErrorMsg('Lütfen bir YouTube oynatma listesi, Mix veya kanal bağlantısı girin.');
      return;
    }
    if (!api?.probePlaylist) {
      setErrorMsg('Oynatma listesi IPC köprüsü bulunamadı.');
      return;
    }

    setIsLoadingList(true);
    setErrorMsg('');
    try {
      const data = await api.probePlaylist({
        url: cleanUrl,
        options: { useBrowserCookies: Boolean(useBrowserCookies) },
      });
      setPlaylistData(data);
      const allIdx = new Set((data?.entries || []).map((item) => item.index));
      setSelectedIndices(allIdx);
      setRangeStartInput('1');
      setRangeEndInput(String(data?.entries?.length || 1));
    } catch (err) {
      setErrorMsg(err?.message || 'Oynatma listesi bilgileri alınamadı.');
    } finally {
      setIsLoadingList(false);
    }
  };

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) {
        setPlaylistUrl(text.trim());
        setErrorMsg('');
      }
    } catch {
      // ignore
    }
  };

  const handleToggleAll = () => {
    if (allSelected) {
      setSelectedIndices(new Set());
    } else {
      setSelectedIndices(new Set(entries.map((e) => e.index)));
    }
  };

  const handleToggleRow = (idx) => {
    setSelectedIndices((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const handleApplyRange = () => {
    if (entries.length === 0) return;
    const sRaw = parseInt(rangeStartInput, 10);
    const eRaw = parseInt(rangeEndInput, 10);
    if (!Number.isFinite(sRaw) || !Number.isFinite(eRaw)) {
      setErrorMsg('Lütfen geçerli bir başlangıç ve bitiş sıra numarası girin.');
      return;
    }
    setErrorMsg('');
    const low = Math.max(1, Math.min(sRaw, eRaw));
    const high = Math.min(entries.length, Math.max(sRaw, eRaw));
    const next = new Set();
    for (const item of entries) {
      if (item.index >= low && item.index <= high) {
        next.add(item.index);
      }
    }
    setSelectedIndices(next);
  };

  const handleEnqueuePlaylist = async (startLater = false) => {
    if (!api?.enqueuePlaylistDownloads) return;
    if (selectedEntries.length === 0) {
      setErrorMsg('Lütfen kuyruğa eklemek için en az bir video seçin.');
      return;
    }

    setSubmitting(true);
    setErrorMsg('');
    try {
      const res = await api.enqueuePlaylistDownloads({
        playlistTitle: playlistData?.playlistTitle || 'Oynatma Listesi',
        playlistId: playlistData?.playlistId || undefined,
        playlistUrl: playlistUrl.trim() || playlistData?.webpageUrl || undefined,
        entries: selectedEntries,
        quality: playlistQuality,
        addIndexPrefix,
        totalPlaylistCount: totalCount,
        connections: Math.min(32, Math.max(1, defaultConnections || 8)),
        startLater: Boolean(startLater),
      });
      if (res?.addedCount > 0) {
        onClose();
      } else {
        setErrorMsg(res?.errors?.[0]?.error || 'Seçilen videolar kuyruğa eklenemedi.');
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Oynatma listesi kuyruğa eklenirken hata oluştu.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="tidm-modal-backdrop fixed inset-0 z-50 flex items-center justify-center backdrop-blur-sm p-4">
      <div
        style={{
          backgroundColor: 'var(--modal-bg)',
          borderColor: 'var(--border-color)',
          color: 'var(--text-primary)',
        }}
        className="tidm-modal-surface tidm-modal-panel w-full max-w-4xl rounded-2xl border shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Başlık */}
        <div
          style={{ backgroundColor: 'var(--modal-bg)', borderColor: 'var(--border-color)' }}
          className="px-5 py-3.5 border-b flex items-center justify-between"
        >
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl tidm-btn-accent-soft border flex items-center justify-center">
              <ListVideo className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                YouTube Oynatma Listesi (Playlist) İndirici
              </h2>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Oynatma listesi, Mix veya kanal videolarını tek tıkla analiz edip alt klasöre sıralı indirin
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="tidm-btn-secondary p-1.5 rounded-lg border transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Gövde */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          {/* URL Girişi & Listeyi Getir */}
          <form onSubmit={handleFetchPlaylist} className="space-y-1.5">
            <label className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              YouTube Oynatma Listesi / Mix / Kanal URL Adresi
            </label>
            <div className="flex items-center gap-2">
              <input
                type="url"
                value={playlistUrl}
                onChange={(e) => setPlaylistUrl(e.target.value)}
                placeholder="https://www.youtube.com/playlist?list=PL... veya https://www.youtube.com/@kanal/videos"
                style={{
                  backgroundColor: 'var(--surface-secondary)',
                  borderColor: 'var(--border-color)',
                  color: 'var(--text-primary)',
                }}
                className="tidm-secondary-box flex-1 min-w-0 border rounded-xl px-3.5 py-2 text-xs font-mono outline-none"
              />
              <button
                type="button"
                onClick={handlePasteClipboard}
                className="tidm-btn-secondary shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-medium transition cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                Yapıştır
              </button>
              <button
                type="submit"
                disabled={isLoadingList}
                className="tidm-btn-primary shrink-0 flex items-center gap-1.5 px-4 py-2 rounded-xl disabled:opacity-50 text-xs font-semibold transition cursor-pointer"
              >
                {isLoadingList ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    Analiz Ediliyor...
                  </>
                ) : (
                  <>
                    <Search className="w-3.5 h-3.5" />
                    Listeyi Getir
                  </>
                )}
              </button>
            </div>
          </form>

          {/* Ortak Format / Çözünürlük, Sıra Numarası ve Hedef Alt Klasör Kartı */}
          <div className="tidm-secondary-box rounded-xl border p-3.5 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-end">
              <div className="space-y-1">
                <label className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Ortak Format / Çözünürlük Seçimi
                </label>
                <select
                  value={playlistQuality}
                  onChange={(e) => setPlaylistQuality(e.target.value)}
                  style={{
                    backgroundColor: 'var(--modal-bg)',
                    borderColor: 'var(--border-color)',
                    color: 'var(--text-primary)',
                  }}
                  className="tidm-modal-surface w-full border rounded-xl px-3 py-2 text-xs font-semibold outline-none cursor-pointer"
                >
                  {PLAYLIST_QUALITY_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <label
                style={{
                  backgroundColor: 'var(--modal-bg)',
                  borderColor: 'var(--border-color)',
                  color: 'var(--text-primary)',
                }}
                className="tidm-modal-surface flex items-center gap-2.5 px-3 py-2 rounded-xl border text-xs cursor-pointer select-none"
              >
                <input
                  type="checkbox"
                  checked={addIndexPrefix}
                  onChange={(e) => setAddIndexPrefix(e.target.checked)}
                  style={{ accentColor: 'var(--accent-primary)' }}
                  className="rounded cursor-pointer"
                />
                <span>
                  Başına sıra numarası ekle{' '}
                  <span className="font-mono font-semibold" style={{ color: 'var(--accent-text)' }}>
                    ({String(1).padStart(padDigits, '0')} - Video Adı)
                  </span>
                </span>
              </label>
            </div>

            <label
              style={
                useBrowserCookies
                  ? undefined
                  : {
                      backgroundColor: 'var(--modal-bg)',
                      borderColor: 'var(--border-color)',
                      color: 'var(--text-secondary)',
                    }
              }
              className={`flex items-center justify-between gap-3 px-3 py-2 rounded-xl border text-xs transition cursor-pointer select-none ${
                useBrowserCookies ? 'tidm-badge-done' : ''
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span className="font-medium truncate">
                  Tarayıcı Oturumu (Çerez Kullan: Chrome/Edge)
                </span>
                <span className="text-[10.5px] opacity-80 hidden sm:inline">
                  — Kısıtlı/ardışık YouTube videolarında oturum açar
                </span>
              </div>
              <input
                type="checkbox"
                checked={Boolean(useBrowserCookies)}
                onChange={(e) => onToggleBrowserCookies?.(e.target.checked)}
                style={{ accentColor: 'var(--accent-primary)' }}
                className="rounded cursor-pointer shrink-0"
              />
            </label>

            <div
              style={{
                backgroundColor: 'var(--modal-bg)',
                borderColor: 'var(--border-color)',
              }}
              className="tidm-modal-surface flex items-center justify-between gap-2 text-[11px] border rounded-lg px-3 py-1.5"
            >
              <span className="shrink-0 flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                <FolderOpen className="w-3.5 h-3.5" style={{ color: 'var(--accent-text)' }} />
                Hedef Alt Klasör:
              </span>
              <span
                className="font-mono font-medium truncate"
                style={{ color: 'var(--accent-text)' }}
                title={targetSubfolderPreview}
              >
                {targetSubfolderPreview}
              </span>
            </div>
          </div>

          {/* Liste Başlığı, Seçim Kontrolleri ve Video Tablosu */}
          {playlistData && (
            <div className="tidm-card-surface rounded-xl border overflow-hidden">
              {/* Üst Bilgi & Seçim Araç Çubuğu */}
              <div
                style={{ borderColor: 'var(--border-color)' }}
                className="tidm-secondary-box px-4 py-3 border-b space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h3
                      className="text-xs font-bold truncate"
                      style={{ color: 'var(--text-primary)' }}
                      title={playlistData.playlistTitle}
                    >
                      {playlistData.playlistTitle}
                    </h3>
                    <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      Toplam <strong style={{ color: 'var(--accent-text)' }}>{totalCount}</strong> video bulundu
                      {playlistData.uploader ? ` • Kanal: ${playlistData.uploader}` : ''}
                    </p>
                  </div>

                  <span className="tidm-btn-accent-soft px-2.5 py-1 rounded-full border text-[11px] font-semibold">
                    Seçili: {selectedEntries.length} / {totalCount}
                  </span>
                </div>

                <div
                  style={{ borderColor: 'var(--border-color)' }}
                  className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t"
                >
                  <button
                    type="button"
                    onClick={handleToggleAll}
                    className="tidm-btn-secondary px-3 py-1.5 rounded-lg border text-xs font-medium transition cursor-pointer"
                  >
                    Tümünü Seç / Temizle
                  </button>

                  <div className="flex items-center gap-1.5 text-xs">
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      Başlangıç - Bitiş:
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={Math.max(1, totalCount)}
                      value={rangeStartInput}
                      onChange={(e) => setRangeStartInput(e.target.value)}
                      style={{
                        backgroundColor: 'var(--modal-bg)',
                        borderColor: 'var(--border-color)',
                        color: 'var(--text-primary)',
                      }}
                      className="w-16 border rounded-lg px-2 py-1 text-xs font-mono text-center outline-none"
                    />
                    <span style={{ color: 'var(--text-muted)' }}>–</span>
                    <input
                      type="number"
                      min={1}
                      max={Math.max(1, totalCount)}
                      value={rangeEndInput}
                      onChange={(e) => setRangeEndInput(e.target.value)}
                      style={{
                        backgroundColor: 'var(--modal-bg)',
                        borderColor: 'var(--border-color)',
                        color: 'var(--text-primary)',
                      }}
                      className="w-16 border rounded-lg px-2 py-1 text-xs font-mono text-center outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleApplyRange}
                      className="tidm-btn-accent-soft px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition cursor-pointer"
                    >
                      Aralığı Seç
                    </button>
                  </div>
                </div>
              </div>

              {/* Video Satırları */}
              <div className="max-h-64 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead
                    style={{
                      backgroundColor: 'var(--surface-secondary)',
                      borderColor: 'var(--border-color)',
                      color: 'var(--text-muted)',
                    }}
                    className="sticky top-0 border-b text-[10px] uppercase tracking-wider"
                  >
                    <tr>
                      <th className="px-3 py-2 text-left w-9">Seç</th>
                      <th className="px-2 py-2 text-left w-14">Sıra</th>
                      <th className="px-3 py-2 text-left">Video Başlığı (Kayıt Önizlemesi)</th>
                      <th className="px-3 py-2 text-right w-20">Süre</th>
                      <th className="px-3 py-2 text-left w-28">Video ID</th>
                    </tr>
                  </thead>
                  <tbody>
                    {entries.map((entry, idx) => {
                      const isChecked = selectedIndices.has(entry.index);
                      const numStr = String(entry.index).padStart(padDigits, '0');
                      const previewTitle = addIndexPrefix
                        ? `${numStr} - ${entry.title}${qualityMeta.ext}`
                        : `${entry.title}${qualityMeta.ext}`;
                      return (
                        <tr
                          key={`${entry.index}-${entry.id}`}
                          onClick={() => handleToggleRow(entry.index)}
                          style={{ borderColor: 'var(--border-color)' }}
                          className={`tidm-row-hover ${idx > 0 ? 'border-t' : ''} transition cursor-pointer ${
                            isChecked ? '' : 'opacity-45'
                          }`}
                        >
                          <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => handleToggleRow(entry.index)}
                              style={{ accentColor: 'var(--accent-primary)' }}
                              className="rounded cursor-pointer"
                            />
                          </td>
                          <td
                            className="px-2 py-2 font-mono font-semibold"
                            style={{ color: 'var(--accent-text)' }}
                          >
                            #{numStr}
                          </td>
                          <td className="px-3 py-2 max-w-md">
                            <div
                              className="font-medium truncate"
                              style={{ color: 'var(--text-primary)' }}
                              title={previewTitle}
                            >
                              {previewTitle}
                            </div>
                          </td>
                          <td
                            className="px-3 py-2 font-mono text-right"
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            {entry.durationText || '—'}
                          </td>
                          <td
                            className="px-3 py-2 font-mono text-[11px] truncate"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {entry.id}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {!playlistData && !isLoadingList && (
            <div
              style={{
                backgroundColor: 'var(--surface-secondary)',
                borderColor: 'var(--border-color)',
                color: 'var(--text-muted)',
              }}
              className="tidm-secondary-box rounded-xl border border-dashed px-4 py-8 text-center text-xs"
            >
              YouTube oynatma listesi adresini yukarıya yapıştırıp{' '}
              <strong style={{ color: 'var(--text-primary)' }}>Listeyi Getir</strong> butonuna tıklayın.
            </div>
          )}

          {errorMsg && (
            <div className="tidm-badge-error rounded-xl border px-3.5 py-2 text-xs flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        {/* Alt Aksiyon Barı */}
        <div
          style={{ backgroundColor: 'var(--modal-bg)', borderColor: 'var(--border-color)' }}
          className="px-5 py-3.5 border-t flex flex-wrap items-center justify-between gap-2"
        >
          <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            Eşzamanlı görev limiti:{' '}
            <strong style={{ color: 'var(--text-primary)' }}>{maxConcurrentDownloads}</strong> • Kategori:{' '}
            <strong style={{ color: 'var(--accent-text)' }}>
              {qualityMeta.isAudio ? 'Müzik-TIDM' : 'Videolar-TIDM'}
            </strong>
          </span>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="tidm-btn-secondary px-3.5 py-2 rounded-xl border text-xs font-medium transition cursor-pointer"
            >
              Vazgeç
            </button>
            <button
              type="button"
              disabled={submitting || selectedEntries.length === 0}
              onClick={() => handleEnqueuePlaylist(true)}
              className="tidm-btn-warning flex items-center gap-1.5 px-3.5 py-2 rounded-xl border disabled:opacity-40 text-xs font-semibold transition cursor-pointer"
            >
              <AlarmClock className="w-3.5 h-3.5" />
              Sonra İndir ({selectedEntries.length})
            </button>
            <button
              type="button"
              disabled={submitting || selectedEntries.length === 0}
              onClick={() => handleEnqueuePlaylist(false)}
              className="tidm-btn-primary flex items-center gap-1.5 px-4 py-2 rounded-xl disabled:opacity-40 text-xs font-semibold transition cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              Seçilenleri Kuyruğa Ekle & Başlat ({selectedEntries.length})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function resolveUiCategoryPath(catId, categorySettings, fallbackBaseDir = '') {
  const safeId = FILE_INFO_CATEGORIES.some((c) => c.id === catId) ? catId : 'other';
  if (categorySettings?.pathsByCategory?.[safeId]) {
    return categorySettings.pathsByCategory[safeId];
  }
  const base = categorySettings?.baseDownloadDir || fallbackBaseDir || '';
  if (!base) return '';
  const sep = base.includes('\\') ? '\\' : '/';
  const cleanBase = base.replace(/[\\/]+$/, '');
  const sub = FILE_INFO_CATEGORIES.find((c) => c.id === safeId)?.subfolder || 'Genel';
  return `${cleanBase}${sep}${sub}`;
}

const PART_OPTIONS = [1, 2, 4, 8, 16, 32];
const STREAM_CONNECTION_OPTIONS = [1, 2, 4, 8, 12, 16, 32];
const CONCURRENT_TASK_OPTIONS = [1, 2, 3, 4, 5];
const SPEED_LIMIT_OPTIONS = [
  { value: 0, label: 'Limitsiz' },
  { value: 2, label: '2 MB/s' },
  { value: 5, label: '5 MB/s' },
  { value: 10, label: '10 MB/s' },
  { value: 20, label: '20 MB/s' },
];

const DEFAULT_STREAM_QUALITIES = [
  { id: 'best', label: 'En İyi Kalite (Otomatik MP4)', available: true, outputExt: '.mp4' },
  { id: '2160p', label: '2160p 4K Ultra HD (MP4)', available: true, outputExt: '.mp4' },
  { id: '1440p', label: '1440p 2K QHD (MP4)', available: true, outputExt: '.mp4' },
  { id: '1080p', label: '1080p Full HD (MP4)', available: true, outputExt: '.mp4' },
  { id: '720p', label: '720p HD (MP4)', available: true, outputExt: '.mp4' },
  { id: '480p', label: '480p SD (MP4)', available: true, outputExt: '.mp4' },
  { id: '360p', label: '360p (MP4)', available: true, outputExt: '.mp4' },
  { id: 'audio', label: 'Sadece Ses (MP3)', available: true, outputExt: '.mp3' },
];

function formatQualityBadge(qualityId) {
  if (!qualityId) return null;
  if (qualityId === 'best') return 'En İyi MP4';
  if (qualityId === 'audio') return 'MP3 Ses';
  const m = String(qualityId).match(/^(\d+)p?$/i);
  if (m) {
    const h = parseInt(m[1], 10);
    if (h >= 4320) return '8K MP4';
    if (h === 2160) return '4K MP4';
    if (h === 1440) return '2K MP4';
    return `${h}p MP4`;
  }
  return String(qualityId);
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / 1024 ** exp;
  return `${val.toFixed(exp === 0 ? 0 : 2)} ${units[exp]}`;
}

function formatSpeedMBps(bps) {
  if (!Number.isFinite(bps) || bps <= 0) return '0.00 MB/s';
  const mbps = bps / (1024 * 1024);
  return `${mbps.toFixed(2)} MB/s`;
}

function formatEta(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '--:--';
  }
  if (seconds === 0) return '0 sn';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) return `${hrs}sa ${mins}dk ${secs}sn`;
  if (mins > 0) return `${mins}dk ${secs}sn`;
  return `${secs} sn`;
}

const STATUS_META = {
  queued: {
    label: 'Kuyrukta',
    badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
  },
  probing: {
    label: 'Bağlanıyor...',
    badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  },
  downloading: {
    label: 'İndiriliyor',
    badgeClass: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
  },
  merging: {
    label: 'Birleştiriliyor...',
    badgeClass: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
  },
  paused: {
    label: 'Duraklatıldı',
    badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  },
  completed: {
    label: 'Tamamlandı',
    badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  },
  cancelled: {
    label: 'İptal Edildi',
    badgeClass: 'bg-slate-500/15 text-slate-400 border-slate-600/30',
  },
  error: {
    label: 'Hata',
    badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  },
};

function getItemStreamType(item) {
  if (!item) return null;
  const st = String(item.streamType || '').toUpperCase();
  if (st.includes('YOUTUBE')) return 'YOUTUBE';
  if (st.includes('DASH') || st.includes('MPD')) return 'DASH';
  if (
    st.includes('HLS') ||
    st.includes('M3U8') ||
    st.includes('OYNATICI') ||
    st.includes('AKIŞ') ||
    st.includes('AKIS') ||
    st.includes('STREAM')
  ) {
    return 'HLS';
  }

  const rawUrl = item.url || '';
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    const pathLower = u.pathname.toLowerCase();
    const fullLower = `${pathLower}${u.search.toLowerCase()}`;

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
      host === 'dailymotion.com' ||
      host.endsWith('.dailymotion.com') ||
      host === 'dai.ly' ||
      host === 'vk.com' ||
      host.endsWith('.vk.com') ||
      host === 'vkvideo.ru' ||
      host.endsWith('.vkvideo.ru') ||
      host === 'ok.ru' ||
      host.endsWith('.ok.ru') ||
      host === 'sibnet.ru' ||
      host.endsWith('.sibnet.ru') ||
      host === 'rumble.com' ||
      host.endsWith('.rumble.com') ||
      host === 'voe.sx' ||
      host.endsWith('.voe.sx') ||
      ((host === 'drive.google.com' || host === 'docs.google.com') && pathLower.startsWith('/file/')) ||
      /(?:^|\.)(?:vidmoly|streamtape|uqload)\.[a-z0-9.-]+$/i.test(host) ||
      /\/(?:hls|dash)\//i.test(pathLower) ||
      /\/m3u8(?:\/|$|[?&.])/i.test(fullLower) ||
      /(?:^|\/)(?:master|playlist|chunklist)(?:[-_.][^/]*)?$/i.test(pathLower)
    ) {
      return 'HLS';
    }
  } catch {
    // ignore partial URL while typing
  }

  if (/\.m3u8$/i.test(item.fileName || '') || /\.m3u8(?:$|[?#])/i.test(rawUrl)) return 'HLS';
  if (/\.mpd$/i.test(item.fileName || '') || /\.mpd(?:$|[?#])/i.test(rawUrl)) return 'DASH';
  return null;
}

function normalizeDailymotionUrlFromContext(...candidates) {
  for (const raw of candidates) {
    if (!raw || typeof raw !== 'string') continue;
    try {
      const u = new URL(raw.trim());
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      const host = u.hostname.toLowerCase();
      if (host !== 'dailymotion.com' && !host.endsWith('.dailymotion.com')) continue;

      const videoParam = (u.searchParams.get('video') || '').trim();
      if (videoParam && /^[\w-]+$/.test(videoParam)) {
        return `https://www.dailymotion.com/video/${videoParam}`;
      }

      if (!u.pathname.toLowerCase().includes('/cdn/manifest/')) {
        const pathMatch = u.pathname.match(/\/(?:embed\/)?video\/([\w-]+)/i);
        if (pathMatch && pathMatch[1]) {
          return `https://www.dailymotion.com/video/${pathMatch[1]}`;
        }
      }
    } catch {
      // ignore invalid URL
    }
  }
  return '';
}

function inferAutoCategory({ fileName = '', url = '', streamType = '', quality = 'best' }) {
  if (getItemStreamType({ fileName, url, streamType })) {
    return quality === 'audio' ? 'music' : 'video';
  }
  const extractExt = (str = '') => {
    const clean = String(str || '').split('?')[0].split('#')[0].toLowerCase();
    const lastSlash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
    const dotIdx = clean.lastIndexOf('.');
    return dotIdx > lastSlash ? clean.slice(dotIdx) : '';
  };

  const ext = extractExt(fileName) || extractExt(url);

  if (['.mp4', '.mkv', '.webm', '.avi', '.mov', '.ts', '.flv', '.wmv', '.m4v', '.mpeg', '.mpg', '.m3u8', '.mpd'].includes(ext)) {
    return 'video';
  }
  if (['.mp3', '.flac', '.wav', '.m4a', '.ogg', '.aac', '.opus', '.wma'].includes(ext)) {
    return 'music';
  }
  if (['.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz', '.tgz', '.cab'].includes(ext)) {
    return 'compressed';
  }
  if (['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.csv', '.epub', '.rtf', '.odt', '.md'].includes(ext)) {
    return 'document';
  }
  if (['.exe', '.msi', '.iso', '.apk', '.dmg', '.deb', '.rpm', '.msix'].includes(ext)) {
    return 'program';
  }
  return 'other';
}

function extractExtensionUpper(fileName = '', fallback = 'DOSYA') {
  const clean = String(fileName || '').split('?')[0].split('#')[0].trim();
  const dot = clean.lastIndexOf('.');
  if (dot > 0 && dot < clean.length - 1) {
    return clean.slice(dot + 1).toUpperCase().slice(0, 6);
  }
  return fallback;
}

function getEffectiveCategory(item) {
  if (
    item?.category &&
    ['video', 'music', 'compressed', 'document', 'program', 'other'].includes(item.category)
  ) {
    return item.category;
  }
  if (getItemStreamType(item)) {
    return item?.quality === 'audio' ? 'music' : 'video';
  }
  return 'other';
}

function CategoryIcon({ category }) {
  const iconStyle = { color: 'var(--accent-text)' };
  switch (category) {
    case 'video':
      return <Film className="w-5 h-5" style={iconStyle} />;
    case 'music':
      return <Music className="w-5 h-5" style={iconStyle} />;
    case 'document':
      return <FileText className="w-5 h-5" style={iconStyle} />;
    case 'compressed':
      return <Archive className="w-5 h-5" style={iconStyle} />;
    case 'program':
      return <Package className="w-5 h-5" style={iconStyle} />;
    default:
      return <File className="w-5 h-5" style={iconStyle} />;
  }
}

function DownloadFileInfoWindow({ api }) {
  const [url, setUrl] = useState('');
  const [fileName, setFileName] = useState('');
  const [saveDir, setSaveDir] = useState('');
  const [baseDownloadDir, setBaseDownloadDir] = useState('');
  const [categorySettings, setCategorySettings] = useState(null);
  const categorySettingsRef = useRef(null);
  const baseDownloadDirRef = useRef('');
  const [folderManuallyEdited, setFolderManuallyEdited] = useState(false);
  const folderManuallyEditedRef = useRef(false);
  const [rememberCategoryPath, setRememberCategoryPath] = useState(false);
  const [defaultParts, setDefaultParts] = useState(8);
  const [category, setCategory] = useState('other');
  const [categoryTouched, setCategoryTouched] = useState(false);
  const categoryTouchedRef = useRef(false);
  const [selectedQuality, setSelectedQuality] = useState('best');
  const [streamType, setStreamType] = useState('');
  const [referrer, setReferrer] = useState('');
  const [userAgent, setUserAgent] = useState('');
  const [cookies, setCookies] = useState('');
  const [extraHeaders, setExtraHeaders] = useState({});
  const [probeInfo, setProbeInfo] = useState(null);
  const [isProbing, setIsProbing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [fileInfoDuplicate, setFileInfoDuplicate] = useState(null);
  const [pendingStartLater, setPendingStartLater] = useState(false);

  const buildHeaders = (ref, ua, cook, extra = {}) => {
    const h = { ...(extra || {}) };
    if (ref?.trim()) h.Referer = ref.trim();
    if (ua?.trim()) h['User-Agent'] = ua.trim();
    if (cook?.trim()) h.Cookie = cook.trim();
    return h;
  };

  useEffect(() => {
    if (!api) return;

    let activeProbeToken = 0;

    const applyIncomingPayload = (payload) => {
      if (!payload?.url) return;
      const incomingUrl = payload.url || '';
      const incomingFile = payload.filename || '';
      const incomingRef = payload.referrer || '';
      const incomingFrame = payload.frameUrl || payload.headers?.['X-TurboIDM-Frame-Url'] || '';
      const incomingUa = payload.userAgent || '';
      const incomingCookies = payload.cookies || '';
      const incomingExtra = payload.headers || {};
      const incomingStream = payload.streamType || '';

      const normalizedDmUrl = normalizeDailymotionUrlFromContext(
        incomingRef,
        incomingFrame,
        incomingUrl
      );
      const effectiveUrl = normalizedDmUrl || incomingUrl;
      const initialFile =
        normalizedDmUrl && /\.m3u8$/i.test(incomingFile) ? '' : incomingFile;
      const effectiveStream = incomingStream || (normalizedDmUrl ? 'HLS' : '');

      setUrl(effectiveUrl);
      setFileName(initialFile);
      setSelectedQuality('best');
      setStreamType(effectiveStream);
      setReferrer(incomingRef);
      setUserAgent(incomingUa);
      setCookies(incomingCookies);
      setExtraHeaders(incomingExtra);
      categoryTouchedRef.current = false;
      setCategoryTouched(false);
      folderManuallyEditedRef.current = false;
      setFolderManuallyEdited(false);
      setRememberCategoryPath(false);

      const initialCat = inferAutoCategory({
        fileName: initialFile,
        url: effectiveUrl,
        streamType: effectiveStream,
        quality: 'best',
      });
      setCategory(initialCat);
      const autoPath = resolveUiCategoryPath(
        initialCat,
        categorySettingsRef.current,
        baseDownloadDirRef.current
      );
      if (autoPath) setSaveDir(autoPath);
      setProbeInfo(null);
      setErrorMsg('');
      setFileInfoDuplicate(payload.duplicateInfo?.isDuplicate ? payload.duplicateInfo : null);

      const myToken = ++activeProbeToken;
      setIsProbing(true);
      api
        .probeUrl({
          url: effectiveUrl,
          headers: buildHeaders(incomingRef, incomingUa, incomingCookies, incomingExtra),
        })
        .then((info) => {
          if (myToken !== activeProbeToken || !info) return;
          setProbeInfo(info);
          const resolvedName = initialFile || info.fileName || '';
          if (!initialFile && info.fileName) {
            setFileName(info.fileName);
          }
          if (!categoryTouchedRef.current) {
            const validProbeCat =
              info.category &&
              ['video', 'music', 'compressed', 'document', 'program', 'other'].includes(
                info.category
              )
                ? info.category
                : null;
            const nextCat =
              validProbeCat ||
              inferAutoCategory({
                fileName: resolvedName,
                url: effectiveUrl,
                streamType: effectiveStream || info.streamType,
                quality: 'best',
              });
            setCategory(nextCat);
            if (!folderManuallyEditedRef.current) {
              const nextDir = resolveUiCategoryPath(
                nextCat,
                categorySettingsRef.current,
                baseDownloadDirRef.current
              );
              if (nextDir) setSaveDir(nextDir);
            }
          }
        })
        .catch((err) => {
          if (myToken === activeProbeToken && err?.message?.includes('HTML web sayfası döndürdü')) {
            setErrorMsg(err.message);
          }
        })
        .finally(() => {
          if (myToken === activeProbeToken) {
            setIsProbing(false);
          }
        });
    };

    applyInitialUrlTheme();
    api.getSettings?.().then((s) => {
      if (s?.theme) {
        document.documentElement.setAttribute('data-theme', normalizeUiTheme(s.theme));
      }
      if (s?.downloadDir) {
        baseDownloadDirRef.current = s.downloadDir;
        setBaseDownloadDir(s.downloadDir);
      }
      if (s?.defaultParts) setDefaultParts(s.defaultParts);
    });

    const offWindowSettings = api.onSettingsUpdated?.((s) => {
      if (s?.theme) {
        document.documentElement.setAttribute('data-theme', normalizeUiTheme(s.theme));
      }
    });

    const offWindowTheme = api.onThemeUpdated?.((nextTheme) => {
      if (nextTheme) {
        document.documentElement.setAttribute('data-theme', normalizeUiTheme(nextTheme));
      }
    });

    api.getCategorySettings?.().then((cs) => {
      if (cs) {
        categorySettingsRef.current = cs;
        setCategorySettings(cs);
      }
    });

    const offCatSettings = api.onCategorySettingsUpdated?.((cs) => {
      if (cs) {
        categorySettingsRef.current = cs;
        setCategorySettings(cs);
      }
    });

    api.getFileInfoPayload?.().then((initial) => {
      if (initial) applyIncomingPayload(initial);
    });

    const offPayload = api.onFileInfoPayload?.((nextPayload) => {
      if (nextPayload) applyIncomingPayload(nextPayload);
    });

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        api.closeCurrentWindow?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      activeProbeToken += 1;
      offWindowSettings?.();
      offWindowTheme?.();
      offPayload?.();
      offCatSettings?.();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [api]);

  // Kategori veya kategori ayarları değiştiğinde kullanıcı yolu manuel düzenlemediyse Farklı Kaydet klasörünü otomatik eşle
  useEffect(() => {
    if (folderManuallyEdited) return;
    const autoPath = resolveUiCategoryPath(category, categorySettings, baseDownloadDir);
    if (autoPath) {
      setSaveDir(autoPath);
    }
  }, [category, categorySettings, baseDownloadDir, folderManuallyEdited]);

  const detectedStream = getItemStreamType({
    url,
    fileName,
    streamType: streamType || probeInfo?.streamType,
  });
  const isStream = Boolean(detectedStream || probeInfo?.isStream);

  const qualityOptions = useMemo(() => {
    if (Array.isArray(probeInfo?.qualities) && probeInfo.qualities.length > 0) {
      return probeInfo.qualities;
    }
    return DEFAULT_STREAM_QUALITIES;
  }, [probeInfo]);

  const estimatedBytes = useMemo(() => {
    if (isStream && Array.isArray(probeInfo?.qualities)) {
      const q = probeInfo.qualities.find((item) => item.id === selectedQuality);
      if (q?.estimatedBytes > 0) return q.estimatedBytes;
    }
    return probeInfo?.totalBytes > 0 ? probeInfo.totalBytes : 0;
  }, [isStream, probeInfo, selectedQuality]);

  const handleQualitySelect = (nextQ) => {
    setSelectedQuality(nextQ);
    if (fileName.trim()) {
      const desiredExt = nextQ === 'audio' ? '.mp3' : '.mp4';
      setFileName((prev) => prev.replace(/\.(mp4|mp3|m4a|m3u8|mpd|webm)$/i, '') + desiredExt);
    }
    if (!categoryTouched) {
      const nextCat = nextQ === 'audio' ? 'music' : 'video';
      setCategory(nextCat);
      if (!folderManuallyEdited) {
        const nextDir = resolveUiCategoryPath(nextCat, categorySettings, baseDownloadDir);
        if (nextDir) setSaveDir(nextDir);
      }
    }
  };

  const handleBrowseFolder = async () => {
    if (!api?.selectFolder) return;
    const chosen = await api.selectFolder({ defaultPath: saveDir, persistDefault: false });
    if (chosen) {
      folderManuallyEditedRef.current = true;
      setFolderManuallyEdited(true);
      setSaveDir(chosen);
    }
  };

  const handleCopyUrl = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1500);
    } catch {
      // ignore clipboard error
    }
  };

  const handleClose = () => {
    api?.closeCurrentWindow?.();
  };

  const executeFileInfoDownload = async (startLater = false, duplicatePolicy = 'rename') => {
    if (!url.trim() || !api || isSubmitting) return;
    setIsSubmitting(true);
    setErrorMsg('');
    setFileInfoDuplicate(null);

    try {
      await api.addDownload({
        url: url.trim(),
        pageUrl: extraHeaders?.['X-TurboIDM-Page-Url'] || undefined,
        partsCount: defaultParts,
        connections: isStream ? Math.min(32, Math.max(1, defaultParts)) : undefined,
        saveDir: saveDir.trim() || undefined,
        rememberCategoryPath,
        customFileName: fileName.trim() || undefined,
        category,
        startLater,
        referrer: referrer.trim() || undefined,
        userAgent: userAgent.trim() || undefined,
        cookies: cookies.trim() || undefined,
        streamType: detectedStream || undefined,
        quality: isStream ? selectedQuality : undefined,
        headers: Object.keys(extraHeaders || {}).length ? extraHeaders : undefined,
        duplicatePolicy,
      });
      await api.closeCurrentWindow?.();
    } catch (err) {
      setErrorMsg(err?.message || 'İndirme eklenemedi.');
      setIsSubmitting(false);
    }
  };

  const handleSubmit = async (startLater = false) => {
    if (!url.trim() || !api || isSubmitting) return;
    if (api.checkDuplicate) {
      try {
        const dup = await api.checkDuplicate({
          url: url.trim(),
          customFileName: fileName.trim() || undefined,
          saveDir: saveDir.trim() || undefined,
          category,
          streamType: detectedStream || undefined,
          quality: isStream ? selectedQuality : undefined,
        });
        if (dup?.isDuplicate) {
          setPendingStartLater(Boolean(startLater));
          setFileInfoDuplicate(dup);
          return;
        }
      } catch {
        // devam et
      }
    }
    await executeFileInfoDownload(startLater, 'rename');
  };

  const extBadge = extractExtensionUpper(
    fileName || probeInfo?.fileName || url,
    isStream ? (selectedQuality === 'audio' ? 'MP3' : 'MP4') : 'DOSYA'
  );

  return (
    <div
      style={{
        backgroundColor: 'var(--modal-bg)',
        borderColor: 'var(--border-color)',
        color: 'var(--text-primary)',
      }}
      className="tidm-modal-surface tidm-modal-panel h-screen w-screen overflow-hidden flex flex-col border select-none"
    >
      {/* Kompakt Sürüklenebilir Başlık Çubuğu */}
      <div
        style={{ WebkitAppRegion: 'drag' }}
        className="tidm-header h-8 shrink-0 px-3 border-b flex items-center justify-between"
      >
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-4 h-4 rounded tidm-btn-primary flex items-center justify-center shrink-0">
            <Download className="w-2.5 h-2.5 text-white" />
          </div>
          <span className="text-[11.5px] font-bold tracking-wide truncate">
            İndirme Dosya Bilgisi — TurboIDM
          </span>
          {isProbing && (
            <span
              className="flex items-center gap-1 text-[10px] font-medium"
              style={{ color: 'var(--header-icon-accent)' }}
            >
              <RefreshCw className="w-2.5 h-2.5 animate-spin" />
              Analiz ediliyor...
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={handleClose}
          style={{ WebkitAppRegion: 'no-drag', color: 'var(--text-header-muted)' }}
          title="Kapat (İptal)"
          className="w-5 h-5 rounded hover:bg-rose-500/20 hover:text-rose-400 flex items-center justify-center transition cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Gövde (Klasik IDM Düzeni) */}
      <div className="flex-1 px-3.5 py-2.5 flex flex-col justify-between overflow-hidden">
        {/* 1) URL Alanı */}
        <div className="flex items-center gap-2">
          <label
            className="w-16 shrink-0 text-[11px] font-medium"
            style={{ color: 'var(--text-muted)' }}
          >
            URL:
          </label>
          <div className="flex-1 flex items-center gap-1.5 min-w-0">
            <input
              type="text"
              readOnly
              value={url}
              onClick={(e) => e.target.select()}
              style={{
                backgroundColor: 'var(--surface-secondary)',
                borderColor: 'var(--border-color)',
                color: 'var(--text-secondary)',
              }}
              className="tidm-secondary-box flex-1 min-w-0 border rounded px-2 py-1 text-[11px] font-mono outline-none"
            />
            <button
              type="button"
              onClick={handleCopyUrl}
              title="URL'yi Kopyala"
              className="tidm-btn-secondary shrink-0 px-2 py-1 rounded border text-[10px] font-medium flex items-center gap-1 transition cursor-pointer"
            >
              <Copy className="w-3 h-3" style={{ color: 'var(--accent-text)' }} />
              {copiedUrl ? 'Kopyalandı' : 'Kopyala'}
            </button>
          </div>
        </div>

        {/* 2) Kategori ve Çözünürlük / Kalite Seçici */}
        <div className="grid grid-cols-2 gap-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <label
              className="w-16 shrink-0 text-[11px] font-medium"
              style={{ color: 'var(--text-muted)' }}
            >
              Kategori:
            </label>
            <select
              value={category}
              onChange={(e) => {
                const nextCat = e.target.value;
                categoryTouchedRef.current = true;
                setCategoryTouched(true);
                folderManuallyEditedRef.current = false;
                setFolderManuallyEdited(false);
                setRememberCategoryPath(false);
                setCategory(nextCat);
                const nextDir = resolveUiCategoryPath(nextCat, categorySettings, baseDownloadDir);
                if (nextDir) setSaveDir(nextDir);
              }}
              style={{
                backgroundColor: 'var(--surface-secondary)',
                borderColor: 'var(--border-color)',
                color: 'var(--text-primary)',
              }}
              className="tidm-secondary-box flex-1 min-w-0 border rounded px-2 py-1 text-[11px] outline-none cursor-pointer"
            >
              {FILE_INFO_CATEGORIES.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.label}
                </option>
              ))}
            </select>
          </div>

          {isStream ? (
            <div className="flex items-center gap-1.5 min-w-0">
              <label
                className="shrink-0 text-[11px] font-medium"
                style={{ color: 'var(--accent-text)' }}
              >
                Kalite:
              </label>
              <select
                value={selectedQuality}
                onChange={(e) => handleQualitySelect(e.target.value)}
                style={{
                  backgroundColor: 'var(--surface-secondary)',
                  borderColor: 'var(--accent-border)',
                  color: 'var(--text-primary)',
                }}
                className="tidm-secondary-box flex-1 min-w-0 border rounded px-2 py-1 text-[11px] outline-none cursor-pointer"
              >
                {qualityOptions.map((q) => (
                  <option key={q.id} value={q.id} disabled={q.available === false}>
                    {q.label}
                    {q.available === false ? ' (Yok)' : ''}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div
              className="flex items-center justify-end gap-1.5 text-[10.5px]"
              style={{ color: 'var(--text-muted)' }}
            >
              <Layers className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-text)' }} />
              <span className="truncate">
                {probeInfo
                  ? probeInfo.supportsRange
                    ? `Çok Parçalı (${defaultParts} Kanal)`
                    : 'Tek Kanal Akış'
                  : 'Bağlantı Hazır'}
              </span>
            </div>
          )}
        </div>

        {/* 3) Farklı Kaydet (Dosya Adı + Klasör) & Sağda Dosya Türü İkonu + Tahmini Boyut */}
        <div className="flex items-stretch gap-2.5">
          <div
            style={{
              backgroundColor: 'var(--surface-secondary)',
              borderColor: 'var(--border-color)',
            }}
            className="tidm-secondary-box flex-1 min-w-0 flex flex-col justify-between gap-2 border rounded-lg p-2.5"
          >
            <div className="flex items-center gap-2">
              <label
                className="w-16 shrink-0 text-[11px] font-medium"
                style={{ color: 'var(--text-muted)' }}
              >
                Farklı Kaydet:
              </label>
              <input
                type="text"
                value={fileName}
                onChange={(e) => {
                  const val = e.target.value;
                  setFileName(val);
                  if (!categoryTouched) {
                    const nextCat = inferAutoCategory({
                      fileName: val,
                      url,
                      streamType,
                      quality: selectedQuality,
                    });
                    setCategory(nextCat);
                  }
                }}
                placeholder="Dosya adı..."
                style={{
                  backgroundColor: 'var(--modal-bg)',
                  borderColor: 'var(--border-color)',
                  color: 'var(--text-primary)',
                }}
                className="tidm-modal-surface flex-1 min-w-0 border rounded px-2 py-1 text-[11.5px] font-medium outline-none"
              />
            </div>

            <div className="flex items-center gap-2">
              <label
                className="w-16 shrink-0 text-[11px] font-medium"
                style={{ color: 'var(--text-muted)' }}
              >
                Klasör:
              </label>
              <div className="flex-1 min-w-0 flex items-center gap-1.5">
                <input
                  type="text"
                  value={saveDir}
                  onChange={(e) => {
                    folderManuallyEditedRef.current = true;
                    setFolderManuallyEdited(true);
                    setSaveDir(e.target.value);
                  }}
                  placeholder="Hedef klasör yolu..."
                  style={{
                    backgroundColor: 'var(--modal-bg)',
                    borderColor: 'var(--border-color)',
                    color: 'var(--text-secondary)',
                  }}
                  className="tidm-modal-surface flex-1 min-w-0 border rounded px-2 py-1 text-[11px] font-mono outline-none"
                />
                <button
                  type="button"
                  onClick={handleBrowseFolder}
                  title="Hedef Klasör Seç (...)"
                  className="tidm-btn-secondary shrink-0 px-2.5 py-1 rounded border text-xs font-bold transition cursor-pointer"
                >
                  ...
                </button>
              </div>
            </div>
          </div>

          {/* Sağ Panel: Dosya Türü İkonu & Tahmini Boyut */}
          <div
            style={{
              backgroundColor: 'var(--surface-secondary)',
              borderColor: 'var(--border-color)',
            }}
            className="tidm-secondary-box w-[116px] shrink-0 rounded-lg border p-2 flex flex-col items-center justify-center text-center gap-1"
          >
            <div
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent-border)',
                color: 'var(--accent-text)',
              }}
              className="w-9 h-9 rounded-lg border flex items-center justify-center"
            >
              <CategoryIcon category={category} />
            </div>
            <span className="tidm-btn-accent-soft text-[9.5px] font-bold px-1.5 py-0.2 rounded border">
              .{extBadge}
            </span>
            <span
              className="text-[11px] font-semibold leading-tight"
              style={{ color: 'var(--text-primary)' }}
            >
              {estimatedBytes > 0
                ? formatBytes(estimatedBytes)
                : isProbing
                ? 'Hesaplanıyor...'
                : isStream
                ? 'Akış (MP4)'
                : 'Boyut Yok'}
            </span>
          </div>
        </div>
      </div>

      {/* Alt Aksiyon Çubuğu */}
      <div
        style={{
          backgroundColor: 'var(--modal-bg)',
          borderColor: 'var(--border-color)',
        }}
        className="tidm-modal-surface h-[46px] shrink-0 px-3.5 border-t flex items-center justify-between gap-2"
      >
        <div className="min-w-0 flex-1 truncate text-[10.5px]">
          {errorMsg ? (
            <span className="font-medium" style={{ color: 'var(--btn-danger-text)' }}>
              {errorMsg}
            </span>
          ) : folderManuallyEdited ? (
            <label
              className="inline-flex items-center gap-1.5 cursor-pointer"
              style={{ color: 'var(--accent-text)' }}
            >
              <input
                type="checkbox"
                checked={rememberCategoryPath}
                onChange={(e) => setRememberCategoryPath(e.target.checked)}
                style={{ accentColor: 'var(--accent-primary)' }}
                className="rounded cursor-pointer"
              />
              <span className="truncate">Bu kategori için yolu hatırla</span>
            </label>
          ) : (
            <span style={{ color: 'var(--text-muted)' }}>
              {isStream ? 'yt-dlp + FFmpeg çok kanallı akış' : 'TurboIDM kategori klasörleme aktif'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={isSubmitting || !url.trim()}
            onClick={() => handleSubmit(false)}
            className="tidm-btn-primary flex items-center gap-1.5 px-3 py-1.5 rounded-md disabled:opacity-50 text-[11.5px] font-semibold transition cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Şimdi İndir
          </button>

          <button
            type="button"
            disabled={isSubmitting || !url.trim()}
            onClick={() => handleSubmit(true)}
            className="tidm-btn-warning flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border disabled:opacity-50 text-[11.5px] font-semibold transition cursor-pointer"
          >
            <Clock className="w-3.5 h-3.5" />
            Sonra İndir
          </button>

          <button
            type="button"
            onClick={handleClose}
            className="tidm-btn-secondary px-2.5 py-1.5 rounded-md border text-[11.5px] font-medium transition cursor-pointer"
          >
            İptal
          </button>
        </div>
      </div>

      <DuplicatePromptOverlay
        compact
        duplicateInfo={fileInfoDuplicate}
        onCancel={() => setFileInfoDuplicate(null)}
        onOpenExisting={async () => {
          if (fileInfoDuplicate?.existingPath) {
            const opened = await api?.openFile?.(fileInfoDuplicate.existingPath);
            if (!opened) {
              await api?.openItemFolder?.(fileInfoDuplicate.existingPath);
            }
          }
          await api?.closeCurrentWindow?.();
        }}
        onOverwrite={() => executeFileInfoDownload(pendingStartLater, 'overwrite')}
        onRenameDownload={() => executeFileInfoDownload(pendingStartLater, 'rename')}
      />
    </div>
  );
}

export default function App() {
  const api = window.idmApi;
  const windowMode = useMemo(() => {
    applyInitialUrlTheme();
    try {
      return new URLSearchParams(window.location.search).get('mode') || 'main';
    } catch {
      return 'main';
    }
  }, []);

  if (windowMode === 'file-info' || windowMode === 'download-prompt') {
    return <DownloadFileInfoWindow api={api} />;
  }
  if (windowMode === 'download-complete') {
    return <DownloadCompleteWindow api={api} />;
  }
  return <MainApp api={api} />;
}

function SettingsModal({
  isOpen,
  onClose,
  theme,
  onThemeChange,
  maxConcurrentDownloads,
  onMaxConcurrentChange,
  speedLimitMBps,
  onSpeedLimitChange,
  partsCount,
  onPartsChange,
  autoStartFromBrowser,
  onToggleAutoStart,
  openAtLogin,
  onToggleOpenAtLogin,
  showCompletionNotice,
  onToggleCompletionNotice,
  downloadDir,
  onSelectFolder,
  onOpenCategoryModal,
  onOpenChromeExtension,
  bridgePort,
  streamHealth,
}) {
  if (!isOpen) return null;

  return (
    <div className="tidm-modal-backdrop fixed inset-0 z-50 backdrop-blur-sm flex items-center justify-center p-4">
      <div
        style={{
          backgroundColor: 'var(--modal-bg)',
          borderColor: 'var(--border-color)',
          color: 'var(--text-primary)',
        }}
        className="tidm-modal-surface tidm-modal-panel w-full max-w-xl rounded-2xl border shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
      >
        {/* Başlık */}
        <div
          style={{ backgroundColor: 'var(--modal-bg)', borderColor: 'var(--border-color)' }}
          className="px-5 py-4 border-b flex items-center justify-between shrink-0"
        >
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl tidm-btn-accent-soft border flex items-center justify-center">
              <Settings className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                Ayarlar
              </h2>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Görünüm ve tema, indirme performansı, tarayıcı entegrasyonu
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="tidm-btn-secondary p-1.5 rounded-lg border transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Gövde */}
        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          {/* 0) Görünüm ve Tema (6 Kalıcı Tema) */}
          <div className="space-y-2.5">
            <div
              className="text-[11px] font-semibold uppercase tracking-wider flex items-center gap-1.5"
              style={{ color: 'var(--text-muted)' }}
            >
              <Palette className="w-3.5 h-3.5" style={{ color: 'var(--accent-text)' }} />
              Görünüm ve Tema
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {THEME_OPTIONS.map((t) => {
                const isActiveTheme = theme === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onThemeChange?.(t.id)}
                    style={
                      isActiveTheme
                        ? undefined
                        : {
                            backgroundColor: 'var(--surface-secondary)',
                            borderColor: 'var(--border-color)',
                            color: 'var(--text-primary)',
                          }
                    }
                    className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl border text-left transition cursor-pointer ${
                      isActiveTheme ? 'tidm-btn-accent-soft' : 'tidm-row-hover'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-6 h-6 rounded-lg border flex items-center justify-center shrink-0"
                        style={{
                          backgroundColor: t.swatchBg,
                          borderColor: 'var(--border-color)',
                        }}
                      >
                        <span
                          className="w-3 h-3 rounded-full border border-white/40"
                          style={{ backgroundColor: t.swatchAccent }}
                        />
                      </span>
                      <div className="min-w-0">
                        <div
                          className="text-xs font-semibold truncate"
                          style={{ color: isActiveTheme ? 'var(--accent-text)' : 'var(--text-primary)' }}
                        >
                          {t.label}
                        </div>
                        <div className="text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
                          {t.subtitle}
                        </div>
                      </div>
                    </div>
                    {isActiveTheme && <Check className="w-4 h-4 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 1) Performans & Bağlantı Ayarları */}
          <div className="space-y-2.5">
            <div
              className="text-[11px] font-semibold uppercase tracking-wider"
              style={{ color: 'var(--text-muted)' }}
            >
              Performans & Kanal Ayarları
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="tidm-secondary-box rounded-xl border p-3 space-y-1.5">
                <label
                  htmlFor="concurrent-tasks-select"
                  className="text-[11px] font-medium block"
                  style={{ color: 'var(--text-muted)' }}
                >
                  Eşzamanlı Görev
                </label>
                <select
                  id="concurrent-tasks-select"
                  value={maxConcurrentDownloads}
                  onChange={(e) => onMaxConcurrentChange(e.target.value)}
                  style={{
                    backgroundColor: 'var(--modal-bg)',
                    borderColor: 'var(--border-color)',
                    color: 'var(--text-primary)',
                  }}
                  className="w-full border rounded-lg px-2.5 py-1.5 text-xs font-semibold outline-none cursor-pointer"
                >
                  {CONCURRENT_TASK_OPTIONS.map((num) => (
                    <option key={num} value={num}>
                      {num} Görev {num === 2 ? '(Varsayılan)' : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div className="tidm-secondary-box rounded-xl border p-3 space-y-1.5">
                <label
                  htmlFor="speed-limit-select"
                  className="text-[11px] font-medium flex items-center gap-1"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <Gauge className="w-3.5 h-3.5" style={{ color: 'var(--accent-text)' }} />
                  Hız Limiti
                </label>
                <select
                  id="speed-limit-select"
                  value={speedLimitMBps}
                  onChange={(e) => onSpeedLimitChange(e.target.value)}
                  style={{
                    backgroundColor: 'var(--modal-bg)',
                    borderColor: 'var(--border-color)',
                    color: 'var(--text-primary)',
                  }}
                  className="w-full border rounded-lg px-2.5 py-1.5 text-xs font-semibold outline-none cursor-pointer"
                >
                  {SPEED_LIMIT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="tidm-secondary-box rounded-xl border p-3 space-y-1.5">
                <label
                  htmlFor="parts-select"
                  className="text-[11px] font-medium flex items-center gap-1"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <Layers className="w-3.5 h-3.5" style={{ color: 'var(--accent-text)' }} />
                  Parça / Kanal Sayısı
                </label>
                <select
                  id="parts-select"
                  value={partsCount}
                  onChange={(e) => onPartsChange(e.target.value)}
                  style={{
                    backgroundColor: 'var(--modal-bg)',
                    borderColor: 'var(--border-color)',
                    color: 'var(--text-primary)',
                  }}
                  className="w-full border rounded-lg px-2.5 py-1.5 text-xs font-semibold outline-none cursor-pointer"
                >
                  {PART_OPTIONS.map((num) => (
                    <option key={num} value={num}>
                      {num} Kanal
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* 2) İndirme Klasörü & Otomasyon */}
          <div className="space-y-2.5">
            <div
              className="text-[11px] font-semibold uppercase tracking-wider"
              style={{ color: 'var(--text-muted)' }}
            >
              İndirme Klasörü & Tarayıcı Ayarları
            </div>

            <div className="tidm-secondary-box rounded-xl border p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div
                    className="text-xs font-semibold flex items-center gap-1.5"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    <HardDrive className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-text)' }} />
                    Varsayılan İndirme Klasörü
                  </div>
                  <div
                    className="text-[11px] font-mono truncate mt-0.5"
                    style={{ color: 'var(--text-muted)' }}
                    title={downloadDir || 'Varsayılan Downloads klasörü'}
                  >
                    {downloadDir || 'Varsayılan Downloads klasörü'}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={onSelectFolder}
                    className="tidm-btn-secondary px-3 py-1.5 rounded-lg border text-xs font-medium transition cursor-pointer"
                  >
                    Klasör Seç (...)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenCategoryModal();
                    }}
                    className="px-2.5 py-1.5 rounded-lg tidm-btn-accent-soft border text-xs font-medium transition cursor-pointer"
                  >
                    Kategoriler
                  </button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label className="tidm-secondary-box flex items-center justify-between gap-3 p-3 rounded-xl border cursor-pointer">
                <div className="min-w-0">
                  <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Oto Pano & Eklenti İzleme ({autoStartFromBrowser ? 'Oto: Açık' : 'Oto: Kapalı'})
                  </div>
                  <div className="text-[10.5px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    Yakalanan bağlantıları onay sormadan doğrudan başlat
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(autoStartFromBrowser)}
                  onChange={onToggleAutoStart}
                  style={{ accentColor: 'var(--accent-primary)' }}
                  className="w-4 h-4 rounded cursor-pointer shrink-0"
                />
              </label>

              <label className="tidm-secondary-box flex items-center justify-between gap-3 p-3 rounded-xl border cursor-pointer">
                <div className="min-w-0">
                  <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Başlangıçta Çalıştır
                  </div>
                  <div className="text-[10.5px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    Sistem açılışında tepside sessizce başlat
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(openAtLogin)}
                  onChange={onToggleOpenAtLogin}
                  style={{ accentColor: 'var(--accent-primary)' }}
                  className="w-4 h-4 rounded cursor-pointer shrink-0"
                />
              </label>
            </div>

            <div className="tidm-secondary-box flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl border">
              <div className="min-w-0">
                <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Chrome & Edge Tarayıcı Eklentisi
                </div>
                <div className="text-[10.5px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  Video yakalayıcı ve yüksek hızlı indirme uzantısı kurulum rehberi
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenChromeExtension();
                }}
                className="tidm-btn-accent-soft flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer shrink-0"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Chrome Eklentisi
              </button>
            </div>

            <label className="tidm-secondary-box flex items-center justify-between gap-3 p-3 rounded-xl border cursor-pointer">
              <div className="min-w-0">
                <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  İndirme Tamamlandı Bildirim Penceresi
                </div>
                <div className="text-[10.5px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  Görev bittiğinde sağ altta masaüstü tamamlama penceresi göster
                </div>
              </div>
              <input
                type="checkbox"
                checked={showCompletionNotice !== false}
                onChange={(e) => onToggleCompletionNotice(e.target.checked)}
                style={{ accentColor: 'var(--accent-primary)' }}
                className="w-4 h-4 rounded cursor-pointer shrink-0"
              />
            </label>
          </div>

          {/* 3) Sistem & Bağlantı Durumu */}
          <div className="space-y-2">
            <div
              className="text-[11px] font-semibold uppercase tracking-wider"
              style={{ color: 'var(--text-muted)' }}
            >
              Sistem & Bağlantı Durumu
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="tidm-secondary-box rounded-xl border p-3 flex items-center justify-between gap-2">
                <span className="text-xs flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                  <ShieldCheck className="w-4 h-4 shrink-0" style={{ color: 'var(--btn-success-text)' }} />
                  Chrome Köprüsü
                </span>
                <span className="font-mono text-xs font-semibold" style={{ color: 'var(--btn-success-text)' }}>
                  {bridgePort ? `127.0.0.1:${bridgePort}` : '127.0.0.1:17890'}
                </span>
              </div>

              <div className="tidm-secondary-box rounded-xl border p-3 flex items-center justify-between gap-2">
                <span className="text-xs flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                  <Film className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-text)' }} />
                  Akış Motoru
                </span>
                <span
                  className="font-mono text-xs font-semibold"
                  style={{
                    color: streamHealth?.ok ? 'var(--btn-success-text)' : 'var(--btn-warn-text)',
                  }}
                  title={
                    streamHealth?.ok
                      ? `yt-dlp (${streamHealth.ytDlp?.version || 'OK'}) + FFmpeg hazır`
                      : 'yt-dlp / FFmpeg kontrol ediliyor'
                  }
                >
                  {streamHealth?.ok ? 'yt-dlp + FFmpeg ✓' : 'Hazırlanıyor'}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Alt Bar */}
        <div
          style={{ backgroundColor: 'var(--modal-bg)', borderColor: 'var(--border-color)' }}
          className="px-5 py-3.5 border-t flex items-center justify-end"
        >
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-xl tidm-btn-primary text-xs font-semibold transition cursor-pointer"
          >
            Tamam
          </button>
        </div>
      </div>
    </div>
  );
}

function MainApp({ api }) {

  const [downloads, setDownloads] = useState([]);
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [theme, setTheme] = useState('neon');
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [partsCount, setPartsCount] = useState(8);
  const [maxConcurrentDownloads, setMaxConcurrentDownloads] = useState(2);
  const [speedLimitMBps, setSpeedLimitMBps] = useState(0);
  const [shutdownOnComplete, setShutdownOnComplete] = useState(false);
  const [shutdownAlert, setShutdownAlert] = useState(false);
  const [refreshState, setRefreshState] = useState({
    pendingRefreshTaskId: null,
    targetPageUrl: null,
    fileName: null,
    message: null,
  });
  const [contextMenu, setContextMenu] = useState(null);
  const [downloadDir, setDownloadDir] = useState('');
  const [categorySettings, setCategorySettings] = useState(null);
  const [isCategoryModalOpen, setIsCategoryModalOpen] = useState(false);
  const [schedulerSettings, setSchedulerSettings] = useState({
    enabled: false,
    startTime: '02:00',
    stopEnabled: false,
    stopTime: '07:00',
    shutdownAfterStop: false,
  });
  const [isSchedulerModalOpen, setIsSchedulerModalOpen] = useState(false);
  const [isBatchModalOpen, setIsBatchModalOpen] = useState(false);
  const [isPlaylistModalOpen, setIsPlaylistModalOpen] = useState(false);
  const [autoStartFromBrowser, setAutoStartFromBrowser] = useState(false);
  const [useBrowserCookies, setUseBrowserCookies] = useState(true);
  const [openAtLogin, setOpenAtLogin] = useState(false);
  const [extensionNotice, setExtensionNotice] = useState(null);
  const [isExtensionModalOpen, setIsExtensionModalOpen] = useState(false);
  const [extensionModalInfo, setExtensionModalInfo] = useState(null);
  const [duplicatePromptState, setDuplicatePromptState] = useState(null);
  const [detailItem, setDetailItem] = useState(null);
  const [completionToast, setCompletionToast] = useState(null);
  const [showCompletionNotice, setShowCompletionNotice] = useState(true);
  const [bridgePort, setBridgePort] = useState(null);
  const [streamHealth, setStreamHealth] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Yeni URL Ekle Modal Durumu
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [customFileName, setCustomFileName] = useState('');
  const [modalCategory, setModalCategory] = useState('other');
  const [modalCategoryTouched, setModalCategoryTouched] = useState(false);
  const [modalSaveDir, setModalSaveDir] = useState('');
  const [modalFolderEdited, setModalFolderEdited] = useState(false);
  const [modalRememberPath, setModalRememberPath] = useState(false);
  const [selectedQuality, setSelectedQuality] = useState('best');
  const [referrerInput, setReferrerInput] = useState('');
  const [userAgentInput, setUserAgentInput] = useState('');
  const [cookiesInput, setCookiesInput] = useState('');
  const [extraHeaders, setExtraHeaders] = useState({});
  const [streamTypeInput, setStreamTypeInput] = useState('');
  const [capturedFromBrowser, setCapturedFromBrowser] = useState(false);
  const [showAdvancedHeaders, setShowAdvancedHeaders] = useState(false);
  const [probeInfo, setProbeInfo] = useState(null);
  const [isProbing, setIsProbing] = useState(false);
  const [formError, setFormError] = useState('');

  const buildModalHeadersObject = (ref, ua, cook, extra = {}) => {
    const h = { ...(extra || {}) };
    if (ref?.trim()) h.Referer = ref.trim();
    if (ua?.trim()) h['User-Agent'] = ua.trim();
    if (cook?.trim()) h.Cookie = cook.trim();
    return h;
  };

  useEffect(() => {
    if (!api) return;

    api.getDownloads().then((list) => {
      if (Array.isArray(list)) setDownloads(list);
    });

    api.getSettings().then((settings) => {
      if (settings?.defaultParts) setPartsCount(settings.defaultParts);
      if (typeof settings?.maxConcurrentDownloads === 'number') {
        setMaxConcurrentDownloads(settings.maxConcurrentDownloads);
      }
      if (typeof settings?.speedLimitMBps === 'number') {
        setSpeedLimitMBps(settings.speedLimitMBps);
      }
      if (typeof settings?.shutdownOnComplete === 'boolean') {
        setShutdownOnComplete(settings.shutdownOnComplete);
      }
      if (settings?.downloadDir) setDownloadDir(settings.downloadDir);
      if (typeof settings?.autoStartFromBrowser === 'boolean') {
        setAutoStartFromBrowser(settings.autoStartFromBrowser);
      }
      if (typeof settings?.useBrowserCookies === 'boolean') {
        setUseBrowserCookies(settings.useBrowserCookies);
      }
      if (typeof settings?.openAtLogin === 'boolean') {
        setOpenAtLogin(settings.openAtLogin);
      }
      if (settings?.bridgePort) setBridgePort(settings.bridgePort);
      if (settings?.streamHealth) setStreamHealth(settings.streamHealth);
      if (typeof settings?.showCompletionNotice === 'boolean') {
        setShowCompletionNotice(settings.showCompletionNotice);
      }
      if (settings?.theme) {
        const nextTheme = applyUiThemeInstant(settings.theme);
        setTheme(nextTheme);
      } else {
        applyUiThemeInstant('neon');
      }
      // İlk kurulum / ilk açılışta Geliştirici Modu -> Paketlenmemiş Öğe Yükle rehberini öne çıkar
      if (settings && settings.hasSeenExtensionSetup === false && api.prepareChromeExtensionSetup) {
        api.prepareChromeExtensionSetup().then((extRes) => {
          if (extRes?.ok) {
            setExtensionModalInfo(extRes);
            setIsExtensionModalOpen(true);
          }
        }).catch(() => {});
        api.updateSettings?.({ hasSeenExtensionSetup: true }).catch?.(() => {});
      }
    });

    const offStreamHealth = api.onStreamHealth?.((health) => {
      setStreamHealth(health);
    });

    const offSettings = api.onSettingsUpdated?.((updatedSettings) => {
      if (typeof updatedSettings?.maxConcurrentDownloads === 'number') {
        setMaxConcurrentDownloads(updatedSettings.maxConcurrentDownloads);
      }
      if (typeof updatedSettings?.speedLimitMBps === 'number') {
        setSpeedLimitMBps(updatedSettings.speedLimitMBps);
      }
      if (typeof updatedSettings?.shutdownOnComplete === 'boolean') {
        setShutdownOnComplete(updatedSettings.shutdownOnComplete);
      }
      if (typeof updatedSettings?.openAtLogin === 'boolean') {
        setOpenAtLogin(updatedSettings.openAtLogin);
      }
      if (typeof updatedSettings?.useBrowserCookies === 'boolean') {
        setUseBrowserCookies(updatedSettings.useBrowserCookies);
      }
      if (typeof updatedSettings?.showCompletionNotice === 'boolean') {
        setShowCompletionNotice(updatedSettings.showCompletionNotice);
      }
      if (updatedSettings?.theme) {
        const nextTheme = applyUiThemeInstant(updatedSettings.theme);
        setTheme(nextTheme);
      }
    });

    const offShutdown = api.onShutdownScheduled?.(() => {
      setShutdownAlert(true);
    });

    api.getRefreshState?.().then((st) => {
      if (st) setRefreshState(st);
    });

    api.getCategorySettings?.().then((cs) => {
      if (cs) setCategorySettings(cs);
    });

    const offCategorySettings = api.onCategorySettingsUpdated?.((cs) => {
      if (cs) setCategorySettings(cs);
    });

    api.getSchedulerSettings?.().then((sched) => {
      if (sched) setSchedulerSettings(sched);
    });

    const offSchedulerSettings = api.onSchedulerSettingsUpdated?.((sched) => {
      if (sched) setSchedulerSettings(sched);
    });

    const offRefreshState = api.onRefreshState?.((st) => {
      setRefreshState(
        st || {
          pendingRefreshTaskId: null,
          targetPageUrl: null,
          fileName: null,
          message: null,
        }
      );
    });

    const closeCtx = () => {
      setContextMenu(null);
    };
    window.addEventListener('click', closeCtx);

    const offOpenNewModal = api.onOpenNewUrlModal?.(() => {
      setUrlInput('');
      setCustomFileName('');
      setSelectedQuality('best');
      setReferrerInput('');
      setUserAgentInput('');
      setCookiesInput('');
      setExtraHeaders({});
      setStreamTypeInput('');
      setCapturedFromBrowser(false);
      setShowAdvancedHeaders(false);
      setProbeInfo(null);
      setFormError('');
      setIsModalOpen(true);
    });

    const offUpdated = api.onDownloadUpdated((updatedItem) => {
      setDownloads((prev) => {
        const idx = prev.findIndex((d) => d.id === updatedItem.id);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = updatedItem;
          return next;
        }
        return [updatedItem, ...prev];
      });
    });

    const offRemoved = api.onDownloadRemoved((removedId) => {
      setDownloads((prev) => prev.filter((d) => d.id !== removedId));
      setDetailItem((prev) => (prev && prev.id === removedId ? null : prev));
    });

    // Not: İndirme Tamamlandı bildirimi artık main.js üzerinden bağımsız masaüstü BrowserWindow olarak açılır
    const offCompleted = api.onDownloadCompleted?.(() => {});

    const offBrowserEnqueue = api.onBrowserEnqueue?.((payload) => {
      if (!payload?.url) return;
      const incomingUrl = payload.url || '';
      const incomingFile = payload.filename || '';
      const incomingRef = payload.referrer || '';
      const incomingFrame = payload.frameUrl || payload.headers?.['X-TurboIDM-Frame-Url'] || '';
      const incomingUa = payload.userAgent || '';
      const incomingCookies = payload.cookies || '';
      const incomingExtra = payload.headers || {};
      const incomingStreamType = payload.streamType || '';

      // Referer veya frameUrl içinde geo.dailymotion.com/...?video=<ID> varsa hedef URL'yi doğrudan normalize et
      const normalizedDmUrl = normalizeDailymotionUrlFromContext(
        incomingRef,
        incomingFrame,
        incomingUrl
      );
      const effectiveTargetUrl = normalizedDmUrl || incomingUrl;
      const initialFile =
        normalizedDmUrl && /\.m3u8$/i.test(incomingFile) ? '' : incomingFile;

      setUrlInput(effectiveTargetUrl);
      setCustomFileName(initialFile);
      setSelectedQuality('best');
      setReferrerInput(incomingRef);
      setUserAgentInput(incomingUa);
      setCookiesInput(incomingCookies);
      setExtraHeaders(incomingExtra);
      setStreamTypeInput(incomingStreamType || (normalizedDmUrl ? 'HLS' : ''));
      setCapturedFromBrowser(true);
      setShowAdvancedHeaders(Boolean(incomingRef || incomingUa || incomingCookies));
      setProbeInfo(null);
      setFormError('');
      setIsModalOpen(true);

      // Eklentiden gelen başlıklarla (ve normalize edilmiş hedef URL ile) otomatik ön sorgulama yap
      setIsProbing(true);
      api
        .probeUrl({
          url: effectiveTargetUrl,
          headers: buildModalHeadersObject(incomingRef, incomingUa, incomingCookies, incomingExtra),
        })
        .then((info) => {
          setProbeInfo(info);
          if (!initialFile && info?.fileName) {
            setCustomFileName(info.fileName);
          }
        })
        .catch(() => {})
        .finally(() => setIsProbing(false));
    });

    return () => {
      offUpdated?.();
      offRemoved?.();
      offCompleted?.();
      offBrowserEnqueue?.();
      offStreamHealth?.();
      offSettings?.();
      offShutdown?.();
      offRefreshState?.();
      offCategorySettings?.();
      offSchedulerSettings?.();
      offOpenNewModal?.();
      window.removeEventListener('click', closeCtx);
    };
  }, [api]);

  const handlePartsChange = async (newCount) => {
    const val = Number(newCount);
    setPartsCount(val);
    if (api) {
      await api.updateSettings({ defaultParts: val });
    }
  };

  const handleMaxConcurrentChange = async (newMax) => {
    const val = Math.max(1, Math.min(5, Number(newMax) || 2));
    setMaxConcurrentDownloads(val);
    if (api) {
      await api.updateSettings({ maxConcurrentDownloads: val });
    }
  };

  const handleSpeedLimitChange = async (newLimit) => {
    const val = Math.max(0, Number(newLimit) || 0);
    setSpeedLimitMBps(val);
    if (api) {
      await api.updateSettings({ speedLimitMBps: val });
    }
  };

  const handleToggleShutdownOnComplete = async (checked) => {
    const nextVal = Boolean(checked);
    setShutdownOnComplete(nextVal);
    if (api) {
      await api.updateSettings({ shutdownOnComplete: nextVal });
    }
  };

  const handleMoveQueue = async (id, direction) => {
    if (!api?.moveQueueItem) return;
    const reordered = await api.moveQueueItem(id, direction);
    if (Array.isArray(reordered)) {
      setDownloads(reordered);
    }
  };

  const handleStartNow = async (id) => {
    if (!api?.startNowDownload) return;
    await api.startNowDownload(id);
  };

  const handleRefreshAddress = async (id) => {
    setContextMenu(null);
    if (!api?.refreshDownloadAddress) return;
    try {
      const nextState = await api.refreshDownloadAddress(id);
      if (nextState) setRefreshState(nextState);
    } catch {
      // ignore
    }
  };

  const handleCancelRefreshAddress = async () => {
    if (!api?.cancelRefreshAddress) return;
    const nextState = await api.cancelRefreshAddress();
    setRefreshState(
      nextState || {
        pendingRefreshTaskId: null,
        targetPageUrl: null,
        fileName: null,
        message: null,
      }
    );
  };

  const handleCancelScheduledShutdown = async () => {
    setShutdownAlert(false);
    await api?.cancelSystemShutdown?.();
  };

  const handleToggleAutoStart = async () => {
    const nextVal = !autoStartFromBrowser;
    setAutoStartFromBrowser(nextVal);
    if (api) {
      await api.updateSettings({ autoStartFromBrowser: nextVal });
    }
  };

  const handleToggleBrowserCookies = async (explicitVal) => {
    const nextVal = typeof explicitVal === 'boolean' ? explicitVal : !useBrowserCookies;
    setUseBrowserCookies(nextVal);
    if (api) {
      await api.updateSettings({ useBrowserCookies: nextVal });
    }
  };

  const handleThemeChange = async (nextThemeId) => {
    const clean = applyUiThemeInstant(nextThemeId);
    setTheme(clean);
    if (api) {
      await api.updateSettings({ theme: clean });
    }
  };

  const handleToggleCompletionNotice = async (checked) => {
    const nextVal = Boolean(checked);
    setShowCompletionNotice(nextVal);
    if (api?.setShowCompletionNotice) {
      await api.setShowCompletionNotice(nextVal);
    } else if (api?.updateSettings) {
      await api.updateSettings({ showCompletionNotice: nextVal });
    }
  };

  const handleOpenInBrowser = async (itemOrUrl) => {
    setContextMenu(null);
    const resolvedTarget = resolveItemBrowserUrl(itemOrUrl);
    if (!resolvedTarget || !api?.openExternalUrl) return;
    await api.openExternalUrl(resolvedTarget);
  };

  const handleCopyItemUrl = async (targetUrl) => {
    setContextMenu(null);
    if (!targetUrl) return;
    await copyTextToClipboard(targetUrl);
  };

  const handleToggleOpenAtLogin = async () => {
    const nextVal = !openAtLogin;
    setOpenAtLogin(nextVal);
    if (api) {
      await api.updateSettings({ openAtLogin: nextVal });
    }
  };

  const handleOpenChromeExtension = async () => {
    try {
      if (api?.prepareChromeExtensionSetup) {
        const res = await api.prepareChromeExtensionSetup();
        setExtensionModalInfo(res || null);
        setIsExtensionModalOpen(true);
        return;
      }
      if (api?.openChromeExtensionFolder) {
        const res = await api.openChromeExtensionFolder();
        setExtensionModalInfo(res || null);
        setIsExtensionModalOpen(true);
      }
    } catch (err) {
      setExtensionNotice({
        ok: false,
        path: '',
        message: err?.message || 'Eklenti kurulum penceresi açılamadı.',
      });
    }
  };

  const handleRemoveDownload = async (id, deleteDiskFile = false) => {
    setContextMenu(null);
    setDetailItem((prev) => (prev && prev.id === id ? null : prev));
    if (!api?.removeDownload) return;
    await api.removeDownload(id, Boolean(deleteDiskFile));
  };

  const handleClearCompleted = async () => {
    if (!api?.clearCompletedDownloads) return;
    const res = await api.clearCompletedDownloads();
    if (Array.isArray(res?.ids) && res.ids.length > 0) {
      const removedSet = new Set(res.ids);
      setDownloads((prev) => prev.filter((d) => !removedSet.has(d.id)));
      setDetailItem((prev) => (prev && removedSet.has(prev.id) ? null : prev));
    }
  };

  const handleClearFailed = async () => {
    if (!api?.clearFailedDownloads) return;
    const res = await api.clearFailedDownloads();
    if (Array.isArray(res?.ids) && res.ids.length > 0) {
      const removedSet = new Set(res.ids);
      setDownloads((prev) => prev.filter((d) => !removedSet.has(d.id)));
      setDetailItem((prev) => (prev && removedSet.has(prev.id) ? null : prev));
    }
  };

  const handleSelectFolder = async () => {
    if (!api) return;
    const chosen = await api.selectFolder();
    if (chosen) setDownloadDir(chosen);
  };

  // Yeni URL Ekle modalında kategori otomatik/manuel değiştiğinde Farklı Kaydet klasör yolunu eşle
  useEffect(() => {
    if (!isModalOpen || modalFolderEdited) return;
    const autoDir = resolveUiCategoryPath(modalCategory, categorySettings, downloadDir);
    if (autoDir) {
      setModalSaveDir(autoDir);
    }
  }, [isModalOpen, modalCategory, categorySettings, downloadDir, modalFolderEdited]);

  const handleSelectCategoryCustomFolder = async (catId, currentPath) => {
    if (!api?.selectFolder || !api?.updateCategoryPath) return;
    const chosen = await api.selectFolder({ defaultPath: currentPath, persistDefault: false });
    if (chosen) {
      const updated = await api.updateCategoryPath(catId, chosen);
      if (updated) setCategorySettings(updated);
    }
  };

  const handleResetCategoryCustomFolder = async (catId) => {
    if (!api?.updateCategoryPath) return;
    const updated = await api.updateCategoryPath(catId, '');
    if (updated) setCategorySettings(updated);
  };

  const handleUpdateScheduler = async (partial) => {
    setSchedulerSettings((prev) => ({ ...prev, ...partial }));
    if (api?.updateSchedulerSettings) {
      const updated = await api.updateSchedulerSettings(partial);
      if (updated) setSchedulerSettings(updated);
    }
  };

  const handleQuickStartAll = async () => {
    if (!api?.resumeAllDownloads) return;
    const list = await api.resumeAllDownloads();
    if (Array.isArray(list)) setDownloads(list);
  };

  const handleQuickPauseAll = async () => {
    if (!api?.pauseAllDownloads) return;
    const list = await api.pauseAllDownloads();
    if (Array.isArray(list)) setDownloads(list);
  };

  const openNewUrlModal = () => {
    setUrlInput('');
    setCustomFileName('');
    setModalCategory('other');
    setModalCategoryTouched(false);
    setModalFolderEdited(false);
    setModalRememberPath(false);
    setModalSaveDir(resolveUiCategoryPath('other', categorySettings, downloadDir));
    setSelectedQuality('best');
    setReferrerInput('');
    setUserAgentInput('');
    setCookiesInput('');
    setExtraHeaders({});
    setStreamTypeInput('');
    setCapturedFromBrowser(false);
    setShowAdvancedHeaders(false);
    setProbeInfo(null);
    setFormError('');
    setIsModalOpen(true);
  };

  const handleQualityChange = (nextQuality) => {
    setSelectedQuality(nextQuality);
    if (customFileName.trim()) {
      const desiredExt = nextQuality === 'audio' ? '.mp3' : '.mp4';
      setCustomFileName((prev) => prev.replace(/\.(mp4|mp3|m4a|m3u8|mpd|webm)$/i, '') + desiredExt);
    }
    if (!modalCategoryTouched) {
      const nextCat = nextQuality === 'audio' ? 'music' : 'video';
      setModalCategory(nextCat);
      if (!modalFolderEdited) {
        setModalSaveDir(resolveUiCategoryPath(nextCat, categorySettings, downloadDir));
      }
    }
    if (probeInfo?.qualities) {
      const qInfo = probeInfo.qualities.find((q) => q.id === nextQuality);
      if (qInfo?.estimatedBytes) {
        setProbeInfo((prev) => (prev ? { ...prev, totalBytes: qInfo.estimatedBytes } : prev));
      }
    }
  };

  const handleProbeUrl = async () => {
    if (!api || !urlInput.trim()) return;
    setFormError('');
    setIsProbing(true);
    setProbeInfo(null);
    try {
      const info = await api.probeUrl({
        url: urlInput.trim(),
        headers: buildModalHeadersObject(referrerInput, userAgentInput, cookiesInput, extraHeaders),
      });
      setProbeInfo(info);
      if (Array.isArray(info?.qualities)) {
        const chosen = info.qualities.find((q) => q.id === selectedQuality);
        if (chosen && chosen.available === false) {
          setSelectedQuality('best');
        }
      }
      const nextName = !customFileName && info?.fileName ? info.fileName : customFileName;
      if (info?.fileName && !customFileName) {
        setCustomFileName(info.fileName);
      }
      if (!modalCategoryTouched) {
        const nextCat =
          info?.category ||
          inferAutoCategory({
            fileName: nextName,
            url: urlInput,
            streamType: streamTypeInput || info?.streamType,
            quality: selectedQuality,
          });
        setModalCategory(nextCat);
      }
    } catch (err) {
      setFormError(err?.message || 'URL bilgileri alınamadı.');
    } finally {
      setIsProbing(false);
    }
  };

  const executeModalDownload = async (duplicatePolicy = 'rename') => {
    try {
      setFormError('');
      setDuplicatePromptState(null);
      const detectedModalStream = getItemStreamType({
        url: probeInfo?.resolvedUrl || urlInput,
        fileName: customFileName,
        streamType: streamTypeInput || probeInfo?.streamType,
      });
      const targetDownloadUrl =
        probeInfo?.resolvedFromHtmlPage && probeInfo?.resolvedUrl
          ? probeInfo.resolvedUrl
          : urlInput.trim();
      const targetPageUrl =
        probeInfo?.resolvedFromHtmlPage && probeInfo?.resolvedUrl ? urlInput.trim() : undefined;

      await api.addDownload({
        url: targetDownloadUrl,
        pageUrl: targetPageUrl,
        partsCount,
        connections: detectedModalStream ? Math.min(32, Math.max(1, partsCount)) : undefined,
        saveDir: modalSaveDir.trim() || undefined,
        rememberCategoryPath: modalRememberPath,
        category: modalCategory,
        customFileName: customFileName.trim() || undefined,
        referrer: referrerInput.trim() || probeInfo?.referer || undefined,
        userAgent: userAgentInput.trim() || undefined,
        cookies: cookiesInput.trim() || undefined,
        streamType: detectedModalStream || undefined,
        quality: detectedModalStream ? selectedQuality : undefined,
        headers: Object.keys(extraHeaders || {}).length ? extraHeaders : undefined,
        duplicatePolicy,
      });
      setIsModalOpen(false);
      setUrlInput('');
      setCustomFileName('');
      setModalCategory('other');
      setModalCategoryTouched(false);
      setModalFolderEdited(false);
      setModalRememberPath(false);
      setSelectedQuality('best');
      setReferrerInput('');
      setUserAgentInput('');
      setCookiesInput('');
      setExtraHeaders({});
      setStreamTypeInput('');
      setCapturedFromBrowser(false);
      setProbeInfo(null);
    } catch (err) {
      setFormError(err?.message || 'İndirme başlatılamadı.');
    }
  };

  const handleStartDownload = async (e) => {
    e.preventDefault();
    if (!urlInput.trim()) {
      setFormError('Lütfen geçerli bir HTTP/HTTPS bağlantı adresi girin.');
      return;
    }
    if (!api) {
      setFormError('Electron IPC köprüsü bulunamadı. Lütfen uygulamayı Electron ile çalıştırın.');
      return;
    }

    const detectedModalStream = getItemStreamType({
      url: urlInput,
      fileName: customFileName,
      streamType: streamTypeInput || probeInfo?.streamType,
    });

    if (api.checkDuplicate) {
      try {
        const dup = await api.checkDuplicate({
          url: urlInput.trim(),
          customFileName: customFileName.trim() || undefined,
          saveDir: modalSaveDir.trim() || undefined,
          category: modalCategory,
          streamType: detectedModalStream || undefined,
          quality: detectedModalStream ? selectedQuality : undefined,
        });
        if (dup?.isDuplicate) {
          setDuplicatePromptState(dup);
          return;
        }
      } catch {
        // devam et
      }
    }

    await executeModalDownload('rename');
  };

  const categoryCounts = useMemo(() => {
    const counts = {
      all: downloads.length,
      video: 0,
      music: 0,
      compressed: 0,
      document: 0,
      program: 0,
      other: 0,
    };
    for (const d of downloads) {
      const cat = getEffectiveCategory(d);
      if (counts[cat] !== undefined) {
        counts[cat] += 1;
      }
    }
    return counts;
  }, [downloads]);

  const filteredDownloads = useMemo(() => {
    return downloads
      .filter((d) => {
        const cat = getEffectiveCategory(d);
        const matchesCat = selectedCategory === 'all' || cat === selectedCategory;
        const matchesQuery =
          !searchQuery.trim() ||
          d.fileName.toLowerCase().includes(searchQuery.toLowerCase()) ||
          d.url.toLowerCase().includes(searchQuery.toLowerCase());
        return matchesCat && matchesQuery;
      })
      .sort((a, b) => {
        if (a.status === 'queued' && b.status === 'queued') {
          return (a.queueOrder || 0) - (b.queueOrder || 0);
        }
        return (b.createdAt || 0) - (a.createdAt || 0);
      });
  }, [downloads, selectedCategory, searchQuery]);

  const queuedIdsOrdered = useMemo(() => {
    return downloads
      .filter((d) => d.status === 'queued')
      .sort((a, b) => (a.queueOrder || 0) - (b.queueOrder || 0))
      .map((d) => d.id);
  }, [downloads]);

  const totalActiveSpeedBps = useMemo(() => {
    return downloads.reduce((acc, d) => acc + (d.status === 'downloading' ? d.speedBps || 0 : 0), 0);
  }, [downloads]);

  const activeCount = useMemo(() => {
    return downloads.filter((d) => d.status === 'downloading' || d.status === 'probing' || d.status === 'merging')
      .length;
  }, [downloads]);

  const completedCount = useMemo(() => {
    return downloads.filter((d) => d.status === 'completed').length;
  }, [downloads]);

  const failedCount = useMemo(() => {
    return downloads.filter((d) => d.status === 'error').length;
  }, [downloads]);

  const queuedCount = queuedIdsOrdered.length;

  return (
    <div
      data-theme={theme}
      className="tidm-app h-screen w-screen overflow-hidden flex flex-col select-none"
    >
      {/* ÜST ARAÇ ÇUBUĞU (Header) */}
      <header className="tidm-header shrink-0 border-b px-5 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div
            className="w-9 h-9 rounded-xl tidm-btn-primary flex items-center justify-center shadow-md"
          >
            <Download className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="text-sm font-bold tracking-wide flex items-center gap-2">
              <span>TurboIDM</span>
              <span className="tidm-header-badge text-[10px] font-semibold px-1.5 py-0.5 rounded border">
                Multi-Engine
              </span>
            </h1>
            <p className="text-[11px]" style={{ color: 'var(--text-header-muted)' }}>
              Çok Parçalı İndirme & Kuyruk Yöneticisi
            </p>
          </div>
        </div>

        {/* Arama Çubuğu */}
        <div className="flex-1 min-w-[180px] max-w-xs relative">
          <Search
            className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2"
            style={{ color: 'var(--text-header-muted)' }}
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Dosya adı veya URL ara..."
            className="tidm-header-input w-full border rounded-lg pl-9 pr-3 py-1.5 text-xs outline-none transition"
          />
        </div>

        {/* Sağ Kontroller: + Yeni URL Ekle, Toplu İndirme, Oynatma Listesi, Tarayıcı Oturumu, Zamanlayıcı, Ayarlar */}
        <div className="flex items-center flex-wrap gap-2">
          <button
            type="button"
            onClick={openNewUrlModal}
            className="tidm-btn-primary flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold shadow-xs transition cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Yeni URL Ekle
          </button>

          <button
            type="button"
            onClick={() => setIsBatchModalOpen(true)}
            title="Çoklu URL ayıklayıcı veya yıldız (*) aralığı ile toplu indirme ekle"
            className="tidm-header-btn flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5" style={{ color: 'var(--header-icon-accent)' }} />
            Toplu İndirme
          </button>

          <button
            type="button"
            onClick={() => setIsPlaylistModalOpen(true)}
            title="YouTube oynatma listesi, Mix veya kanal videolarını analiz edip alt klasöre indir"
            className="tidm-header-btn flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer"
          >
            <ListVideo className="w-3.5 h-3.5" style={{ color: 'var(--header-icon-accent)' }} />
            Oynatma Listesi
          </button>

          <button
            type="button"
            onClick={() => handleToggleBrowserCookies()}
            title="Tarayıcı Oturumu (Çerez Kullan: Chrome/Edge) — YouTube kısıtlı ve oynatma listesi indirmelerinde tarayıcı çerezlerini kullanır"
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer ${
              useBrowserCookies ? 'tidm-header-active' : 'tidm-header-btn'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span className="whitespace-nowrap">
              Tarayıcı Oturumu: {useBrowserCookies ? 'Açık' : 'Kapalı'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setIsSchedulerModalOpen(true)}
            title={
              schedulerSettings.enabled
                ? `Zamanlayıcı Aktif: ${schedulerSettings.startTime}${
                    schedulerSettings.stopEnabled ? ` - ${schedulerSettings.stopTime}` : ''
                  }`
                : 'Zamanlayıcı (Scheduler) Ayarları'
            }
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer ${
              schedulerSettings.enabled ? 'tidm-header-active' : 'tidm-header-btn'
            }`}
          >
            {schedulerSettings.enabled && (
              <span className="w-2 h-2 rounded-full bg-current animate-pulse" />
            )}
            <AlarmClock className="w-3.5 h-3.5" />
            <span className="whitespace-nowrap">
              {schedulerSettings.enabled
                ? `Zamanlayıcı (${schedulerSettings.startTime}${
                    schedulerSettings.stopEnabled ? `–${schedulerSettings.stopTime}` : ''
                  })`
                : 'Zamanlayıcı'}
            </span>
          </button>

          {/* Ayarlar Butonu */}
          <button
            type="button"
            onClick={() => setIsSettingsModalOpen(true)}
            title="Uygulama Ayarları"
            className="tidm-header-btn flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5" />
            <span className="whitespace-nowrap">Ayarlar</span>
          </button>
        </div>
      </header>

      {shutdownAlert && (
        <div className="shrink-0 bg-rose-950/90 border-b border-rose-500/40 px-5 py-2 flex items-center justify-between text-xs text-rose-200">
          <span className="flex items-center gap-2 font-medium">
            <Power className="w-4 h-4 text-rose-400 animate-pulse" />
            Kuyruk tamamlandı! Bilgisayar 30 saniye içinde kapatılacak.
          </span>
          <button
            type="button"
            onClick={handleCancelScheduledShutdown}
            className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold cursor-pointer"
          >
            Kapatmayı İptal Et
          </button>
        </div>
      )}

      {extensionNotice && (
        <div
          className={`shrink-0 border-b px-5 py-2 flex items-center justify-between gap-3 text-xs ${
            extensionNotice.ok
              ? 'bg-purple-950/85 border-purple-500/40 text-purple-100'
              : 'bg-rose-950/85 border-rose-500/40 text-rose-100'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Globe className="w-4 h-4 text-purple-300 shrink-0" />
            <span className="truncate">
              {extensionNotice.message} — Tarayıcıda <strong>chrome://extensions</strong> sayfasından &quot;Paketlenmemiş öğe yükle&quot; ile seçebilirsiniz.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setExtensionNotice(null)}
            className="shrink-0 px-2.5 py-1 rounded bg-slate-900/90 hover:bg-slate-800 text-slate-300 cursor-pointer"
          >
            Kapat
          </button>
        </div>
      )}

      {refreshState?.pendingRefreshTaskId && (
        <div className="shrink-0 bg-cyan-950/85 border-b border-cyan-500/40 px-5 py-2 flex items-center justify-between gap-3 text-xs text-cyan-100">
          <div className="flex items-center gap-2.5 min-w-0">
            <RefreshCw className="w-4 h-4 text-cyan-400 animate-spin shrink-0" />
            <span className="truncate">
              <strong className="font-semibold text-white">
                Kaynak sayfadan yeni indirme bağlantısı bekleniyor...
              </strong>{' '}
              <span className="text-cyan-300/90">
                ({refreshState.fileName || 'Görev'} — Tarayıcıda yakalanan yeni bağlantı kaldığı bayttan devam ettirilecek)
              </span>
            </span>
          </div>
          <button
            type="button"
            onClick={handleCancelRefreshAddress}
            className="shrink-0 px-3 py-1 rounded-lg bg-slate-900/90 hover:bg-rose-500/25 border border-cyan-500/40 hover:border-rose-500/45 text-cyan-200 hover:text-rose-200 font-semibold transition cursor-pointer"
          >
            İptal
          </button>
        </div>
      )}

      {/* ANA GÖVDE: Sol Kategori Menüsü + Orta İndirme Listesi */}
      <div className="flex-1 flex overflow-hidden">
        {/* SOL PANEL: Kategoriler */}
        <aside className="tidm-sidebar w-64 shrink-0 border-r p-4 flex flex-col justify-between">
          <div className="space-y-1">
            <div className="px-2.5 pb-1.5 flex items-center justify-between">
              <span
                className="text-[11px] font-semibold uppercase tracking-wider opacity-80"
              >
                Kategoriler
              </span>
              <button
                type="button"
                onClick={() => setIsCategoryModalOpen(true)}
                title="Kategori Klasörlerini Özelleştir"
                className="tidm-sidebar-btn flex items-center gap-1 px-2 py-1 rounded-lg border text-[10.5px] font-medium transition cursor-pointer"
              >
                <SlidersHorizontal className="w-3 h-3" />
                Özelleştir
              </button>
            </div>
            {CATEGORIES.map((cat) => {
              const Icon = cat.icon;
              const isSelected = selectedCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setSelectedCategory(cat.id)}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-medium border transition cursor-pointer ${
                    isSelected ? 'tidm-sidebar-item-active shadow-xs' : 'tidm-sidebar-item'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4 shrink-0" />
                    {cat.label}
                  </span>
                  <span
                    className="px-2 py-0.5 rounded-full text-[11px] font-mono"
                    style={
                      isSelected
                        ? {
                            backgroundColor: 'rgba(255,255,255,0.16)',
                            color: 'var(--text-sidebar-active)',
                          }
                        : {
                            backgroundColor: 'var(--bg-sidebar-count)',
                            color: 'var(--text-sidebar-count)',
                          }
                    }
                  >
                    {categoryCounts[cat.id] || 0}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Alt Durum Kartı (Yalnızca Toplam Hız, Aktif/Kuyrukta ve Konum Özeti) */}
          <div className="tidm-sidebar-summary rounded-xl border p-3.5 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-1.5 opacity-85">
                <Gauge className="w-3.5 h-3.5 shrink-0" />
                Toplam Hız
              </span>
              <span
                className="font-mono font-semibold"
                style={{ color: 'var(--text-sidebar-strong)' }}
              >
                {formatSpeedMBps(totalActiveSpeedBps)}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="opacity-85">Aktif / Kuyrukta</span>
              <span className="font-semibold" style={{ color: 'var(--text-sidebar-strong)' }}>
                {activeCount} / {queuedCount}
              </span>
            </div>
            <div
              className="pt-1.5 border-t text-[10.5px] opacity-80 truncate"
              style={{ borderColor: 'var(--border-sidebar-summary)' }}
              title={downloadDir}
            >
              Konum: {downloadDir || 'Varsayılan Klasör'}
            </div>
          </div>
        </aside>

        {/* ORTA ALAN: İndirme Listesi */}
        <main className="flex-1 overflow-y-auto p-5 space-y-3">
          {downloads.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
              <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Gösterilen:{' '}
                <strong style={{ color: 'var(--text-primary)' }}>{filteredDownloads.length}</strong> /{' '}
                {downloads.length} görev
              </div>
              <div className="flex items-center flex-wrap gap-2">
                <button
                  type="button"
                  disabled={completedCount === 0}
                  onClick={handleClearCompleted}
                  title="Tamamlanan görevleri listeden temizle (indirilen dosyalar diskte korunur)"
                  className="tidm-btn-success flex items-center gap-1.5 px-3 py-1.5 rounded-lg border disabled:opacity-40 disabled:pointer-events-none text-xs font-semibold transition cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Tamamlananları Temizle ({completedCount})
                </button>
                <button
                  type="button"
                  disabled={failedCount === 0}
                  onClick={handleClearFailed}
                  title="Hatalı görevleri ve geçici parçalarını listeden temizle"
                  className="tidm-btn-danger flex items-center gap-1.5 px-3 py-1.5 rounded-lg border disabled:opacity-40 disabled:pointer-events-none text-xs font-semibold transition cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Hatalıları Temizle ({failedCount})
                </button>
              </div>
            </div>
          )}

          {filteredDownloads.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto">
              <div className="w-16 h-16 rounded-2xl tidm-surface border flex items-center justify-center mb-4">
                <Sparkles className="w-8 h-8" style={{ color: 'var(--accent-text)' }} />
              </div>
              <h2 className="text-base font-semibold mb-1" style={{ color: 'var(--text-primary)' }}>
                Henüz İndirme Bulunmuyor
              </h2>
              <p className="text-xs mb-5 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                Üstteki <strong style={{ color: 'var(--text-primary)' }}>Yeni URL Ekle</strong> butonuna tıklayarak HTTP/HTTPS
                üzerinden çok parçalı yüksek hızlı indirme başlatabilirsiniz.
              </p>
              <button
                type="button"
                onClick={openNewUrlModal}
                className="tidm-btn-primary flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold shadow-md transition cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Yeni URL Ekle
              </button>
            </div>
          ) : (
            <div className="space-y-1.5">
              {filteredDownloads.map((item) => {
              const statusMeta = STATUS_META[item.status] || STATUS_META.probing;
              const overallPct =
                item.status === 'completed'
                  ? 100
                  : item.isStreamDownload && typeof item.streamPercent === 'number' && item.streamPercent > 0
                  ? Math.min(100, Math.round(item.streamPercent * 10) / 10)
                  : item.totalBytes > 0
                  ? Math.min(100, Math.round((item.downloadedBytes / item.totalBytes) * 1000) / 10)
                  : 0;

              const isWaitingRefresh =
                refreshState?.pendingRefreshTaskId === item.id || Boolean(item.refreshWaiting);

              const dynamicBadgeClass =
                item.status === 'queued' || item.status === 'paused'
                  ? 'tidm-badge-queue'
                  : item.status === 'error'
                  ? 'tidm-badge-error'
                  : item.status === 'completed'
                  ? 'tidm-badge-done'
                  : 'tidm-btn-accent-soft';

              const isCompleted = item.status === 'completed';

              return (
                <div
                  key={item.id}
                  onClick={() => setDetailItem(item)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setContextMenu({
                      x: Math.min(e.clientX, window.innerWidth - 230),
                      y: Math.min(e.clientY, window.innerHeight - 230),
                      item,
                    });
                  }}
                  style={isWaitingRefresh ? { borderColor: 'var(--accent-primary)' } : undefined}
                  className={`tidm-card border transition cursor-pointer ${
                    isCompleted ? 'rounded-xl py-1.5 px-3' : 'rounded-2xl p-4 space-y-3'
                  }`}
                >
                  {isCompleted ? (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-3">
                        {/* Sol: Dosya Türü İkonu + Dosya Adı (Tek Satır, Truncate) */}
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <FileTypeIcon item={item} compact />
                          <h3
                            className="text-[13px] font-medium truncate"
                            style={{ color: 'var(--text-primary)' }}
                            title={item.fileName}
                          >
                            {item.fileName}
                          </h3>
                        </div>

                        {/* Orta: Boyut ve Süre Bilgisi (Ortalanmış) */}
                        <div
                          className="flex items-center justify-center gap-1.5 shrink-0 text-xs font-mono px-2"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          <span>
                            {formatBytes(item.totalBytes > 0 ? item.totalBytes : item.downloadedBytes)}
                          </span>
                          <span>•</span>
                          <span style={{ color: 'var(--text-secondary)' }}>
                            Süre: {getCompletedDurationText(item) || '1 sn'}
                          </span>
                        </div>

                        {/* Sağ: Tamamlandı Rozeti + Klasör İkonu + Çöp Kutusu İkonu */}
                        <div
                          className="flex items-center gap-1.5 shrink-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span
                            className={`text-[11px] font-semibold py-0.5 px-2 rounded-full border ${dynamicBadgeClass}`}
                          >
                            {statusMeta.label}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              api?.openItemFolder(item.savePath);
                            }}
                            title="Klasörü Aç"
                            aria-label="Klasörü Aç"
                            className="tidm-btn-secondary w-7 h-7 flex items-center justify-center rounded-lg border transition cursor-pointer"
                          >
                            <FolderOpen className="w-3.5 h-3.5" style={{ color: 'var(--accent-text)' }} />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleRemoveDownload(item.id, false);
                            }}
                            title="Listeden Kaldır"
                            aria-label="Listeden Kaldır"
                            className="tidm-btn-secondary w-7 h-7 flex items-center justify-center rounded-lg hover:border-rose-500/50 border transition cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {item.warning && (
                        <div className="tidm-btn-warning flex items-center gap-1.5 text-xs border rounded-lg px-2.5 py-1">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate" title={item.warning}>
                            {item.warning}
                          </span>
                        </div>
                      )}
                    </div>
                  ) : (
                  <>
                  {/* Üst Satır: Dosya Türü Simgesi, Dosya Adı, Durum Rozeti, Boyut/Hız/Süre/Oran ve Aksiyon Butonları */}
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex items-start gap-3 min-w-0">
                      <FileTypeIcon item={item} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3
                            className="text-sm font-semibold truncate max-w-lg"
                            style={{ color: 'var(--text-primary)' }}
                            title={item.fileName}
                          >
                            {item.fileName}
                          </h3>
                          <span
                            className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${dynamicBadgeClass}`}
                          >
                            {item.status === 'queued'
                              ? `Kuyrukta${item.queuePosition ? ` #${item.queuePosition}` : ''}`
                              : item.retryCount > 0 && item.status === 'downloading'
                              ? `Yeniden Deneniyor (${item.retryCount}/2)`
                              : statusMeta.label}
                          </span>
                        </div>

                        {/* Boyut, Hız (MB/s), Kalan Süre ve Oran */}
                        <div
                          className="mt-1 flex items-center flex-wrap gap-x-4 gap-y-1 text-xs"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          <span className="font-mono">
                            {formatBytes(item.downloadedBytes)}
                            {item.totalBytes > 0 ? ` / ${formatBytes(item.totalBytes)}` : ' / Boyut Bilinmiyor'}
                          </span>

                          <span className="tidm-speed flex items-center gap-1 font-mono font-medium">
                            <Gauge className="w-3.5 h-3.5" />
                            {formatSpeedMBps(item.speedBps)}
                          </span>

                          <span
                            className="flex items-center gap-1 font-mono"
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            <Clock className="w-3.5 h-3.5 opacity-75" />
                            {`Kalan: ${formatEta(item.etaSeconds)}`}
                          </span>

                          <span
                            className="font-mono font-semibold"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            %{overallPct.toFixed(1)}
                          </span>
                        </div>

                        {isWaitingRefresh && (
                          <div className="tidm-btn-info mt-1.5 flex items-center gap-1.5 text-xs border rounded-lg px-2.5 py-1">
                            <RefreshCw className="w-3.5 h-3.5 shrink-0 animate-spin" />
                            <span className="truncate">
                              Yeni bağlantı bekleniyor: Kaynak sayfa tarayıcıda açılıyor...
                            </span>
                          </div>
                        )}

                        {item.error && (
                          <div
                            className="mt-1.5 flex items-center gap-1.5 text-xs font-medium"
                            style={{ color: 'var(--btn-danger-text)' }}
                          >
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">{item.error}</span>
                          </div>
                        )}

                        {!item.error && item.warning && (
                          <div className="tidm-btn-warning mt-1.5 flex items-center gap-1.5 text-xs border rounded-lg px-2.5 py-1">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate" title={item.warning}>
                              {item.warning}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Sağ Kontrol Butonları */}
                    <div
                      className="flex items-center gap-1.5 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {item.status === 'queued' && (
                        <>
                          <div className="flex items-center gap-1 mr-0.5">
                            <button
                              type="button"
                              disabled={queuedIdsOrdered.indexOf(item.id) <= 0}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleMoveQueue(item.id, 'up');
                              }}
                              title="Kuyrukta Yukarı Taşı"
                              className="tidm-btn-secondary p-1.5 rounded-lg disabled:opacity-35 disabled:pointer-events-none border transition cursor-pointer"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={
                                queuedIdsOrdered.indexOf(item.id) === -1 ||
                                queuedIdsOrdered.indexOf(item.id) >= queuedIdsOrdered.length - 1
                              }
                              onClick={(e) => {
                                e.stopPropagation();
                                handleMoveQueue(item.id, 'down');
                              }}
                              title="Kuyrukta Aşağı Taşı"
                              className="tidm-btn-secondary p-1.5 rounded-lg disabled:opacity-35 disabled:pointer-events-none border transition cursor-pointer"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleStartNow(item.id);
                            }}
                            title="Sırayı Beklemeden Hemen Başlat"
                            className="tidm-btn-accent-soft flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer"
                          >
                            <Zap className="w-3.5 h-3.5" />
                            Hemen Başlat
                          </button>
                        </>
                      )}

                      {(item.status === 'downloading' || item.status === 'probing') && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            api?.pauseDownload(item.id);
                          }}
                          title="Duraklat (Pause)"
                          className="tidm-btn-warning flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer"
                        >
                          <Pause className="w-3.5 h-3.5" />
                          Duraklat
                        </button>
                      )}

                      {(item.status === 'paused' || item.status === 'error' || item.status === 'cancelled') && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            api?.resumeDownload(item.id);
                          }}
                          title="Devam Et (Resume)"
                          className="tidm-btn-success flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5" />
                          Devam Et
                        </button>
                      )}

                      {item.status === 'error' && item.url && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenInBrowser(item);
                          }}
                          title="Videoyu doğrudan tarayıcıda aç (Tarayıcı eklentisi ile anında yakalayabilirsiniz)"
                          className="tidm-btn-purple flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          Tarayıcıda Aç
                        </button>
                      )}

                      {(item.status === 'paused' || item.status === 'error') &&
                        !isUiAuthOrPrivateError(item) && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRefreshAddress(item.id);
                          }}
                          title="İndirme Adresini Yenile (Kaynak sayfayı tarayıcıda açıp yeni bağlantıyı yakalar)"
                          className="tidm-btn-info flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${isWaitingRefresh ? 'animate-spin' : ''}`} />
                          {isWaitingRefresh ? 'Bekleniyor...' : 'Adresi Yenile'}
                        </button>
                      )}

                      {(item.status === 'downloading' ||
                        item.status === 'paused' ||
                        item.status === 'probing' ||
                        item.status === 'queued') && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            api?.cancelDownload(item.id);
                          }}
                          title="İptal Et"
                          className="tidm-btn-danger flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          İptal
                        </button>
                      )}

                      {item.status === 'completed' && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            api?.openItemFolder(item.savePath);
                          }}
                          title="Klasörü Aç"
                          aria-label="Klasörü Aç"
                          className="tidm-btn-secondary p-1.5 rounded-lg border transition cursor-pointer"
                        >
                          <FolderOpen className="w-3.5 h-3.5" style={{ color: 'var(--accent-text)' }} />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemoveDownload(item.id, false);
                        }}
                        title="Listeden Kaldır"
                        className="tidm-btn-secondary p-1.5 rounded-lg hover:border-rose-500/50 border transition cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Aktif / Duraklatılmış / Kuyrukta / Hatalı Görevlerde İlerleme ve Kanal Barları (Tamamlandı ise gizli) */}
                  {item.status !== 'completed' && (
                    <>
                      {/* Genel İlerleme Çubuğu */}
                      <div className="tidm-progress-track w-full h-2 rounded-full overflow-hidden border">
                        <div
                          className="tidm-progress-fill h-full transition-all duration-200"
                          style={{ width: `${overallPct}%` }}
                        />
                      </div>

                      {/* Parçaların Doluluk Durumu (Segmented Multi-Part Bar) */}
                      {item.chunks && item.chunks.length > 0 && (
                        <div className="space-y-1">
                          <div
                            className="flex items-center justify-between text-[11px]"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            <span>
                              {item.isStreamDownload
                                ? `Parça Doluluk Durumu (${item.connections || item.partsCount || item.chunks.length} Eşzamanlı Kanal)${
                                    item.fragCount > 0 ? ` • Segment ${item.fragIndex || 0}/${item.fragCount}` : ''
                                  }`
                                : `Parça Doluluk Durumu (${item.chunks.length} Kanal)`}
                            </span>
                          </div>
                          <div
                            className={`flex items-center ${
                              item.chunks.length > 16 ? 'gap-0.5' : 'gap-1'
                            } h-2.5`}
                          >
                            {item.chunks.map((chunk) => {
                              const chunkLen =
                                !item.isStreamDownload && chunk.end !== null ? chunk.end - chunk.start + 1 : 0;
                              const chunkPct = item.isStreamDownload
                                ? chunk.completed
                                  ? 100
                                  : Math.min(100, Math.max(0, chunk.downloaded || 0))
                                : chunkLen > 0
                                ? Math.min(100, (chunk.downloaded / chunkLen) * 100)
                                : chunk.completed
                                ? 100
                                : chunk.downloaded > 0
                                ? 50
                                : 0;

                              return (
                                <div
                                  key={chunk.index}
                                  title={
                                    item.isStreamDownload
                                      ? `Eşzamanlı Kanal #${chunk.index + 1}: %${chunkPct.toFixed(0)}`
                                      : `Parça #${chunk.index + 1}: ${formatBytes(chunk.downloaded)} / ${
                                          chunkLen > 0 ? formatBytes(chunkLen) : '?'
                                        } (%${chunkPct.toFixed(0)})`
                                  }
                                  className="tidm-progress-track flex-1 min-w-0 h-full rounded-sm overflow-hidden border"
                                >
                                  <div
                                    className="tidm-chunk-fill h-full transition-all duration-150"
                                    style={{ width: `${chunkPct}%` }}
                                  />
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                  </>
                  )}
                </div>
              );
              })}
            </div>
          )}
        </main>
      </div>

      {/* SAĞ TIK BAĞLAM MENÜSÜ (Adresi Yenile & Görev Kontrolleri) */}
      {contextMenu?.item && (
        <div
          style={{
            top: contextMenu.y,
            left: contextMenu.x,
            backgroundColor: 'var(--modal-bg)',
            borderColor: 'var(--border-color)',
            color: 'var(--text-primary)',
          }}
          onClick={(e) => e.stopPropagation()}
          className="tidm-modal-surface tidm-modal-panel fixed z-50 w-56 rounded-xl border shadow-2xl p-1.5 text-xs"
        >
          <div
            style={{ color: 'var(--text-muted)', borderColor: 'var(--border-color)' }}
            className="px-2.5 py-1.5 text-[10.5px] font-semibold border-b truncate"
          >
            {contextMenu.item.fileName}
          </div>

          {contextMenu.item.url && (
            <>
              <button
                type="button"
                onClick={() => handleCopyItemUrl(contextMenu.item.url)}
                style={{ color: 'var(--text-primary)' }}
                className="tidm-row-hover w-full flex items-center gap-2 px-2.5 py-2 rounded-lg font-medium text-left transition cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" style={{ color: 'var(--accent-text)' }} />
                URL&apos;yi Kopyala
              </button>

              <button
                type="button"
                onClick={() => handleOpenInBrowser(contextMenu.item)}
                style={{ color: 'var(--accent-text)' }}
                className="tidm-row-hover w-full flex items-center gap-2 px-2.5 py-2 rounded-lg font-medium text-left transition cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Tarayıcıda Aç
              </button>
            </>
          )}

          {(contextMenu.item.status === 'paused' || contextMenu.item.status === 'error') &&
            !isUiAuthOrPrivateError(contextMenu.item) && (
            <button
              type="button"
              onClick={() => handleRefreshAddress(contextMenu.item.id)}
              style={{ color: 'var(--btn-info-text)' }}
              className="tidm-row-hover w-full flex items-center gap-2 px-2.5 py-2 rounded-lg font-medium text-left transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Adresi Yenile (Refresh Link)
            </button>
          )}

          {(contextMenu.item.status === 'paused' ||
            contextMenu.item.status === 'error' ||
            contextMenu.item.status === 'cancelled') && (
            <button
              type="button"
              onClick={() => {
                const targetId = contextMenu.item.id;
                setContextMenu(null);
                api?.resumeDownload(targetId);
              }}
              style={{ color: 'var(--btn-success-text)' }}
              className="tidm-row-hover w-full flex items-center gap-2 px-2.5 py-2 rounded-lg font-medium text-left transition cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              Devam Et
            </button>
          )}

          {contextMenu.item.status === 'completed' && (
            <button
              type="button"
              onClick={() => {
                const targetPath = contextMenu.item.savePath;
                setContextMenu(null);
                api?.openItemFolder(targetPath);
              }}
              style={{ color: 'var(--text-primary)' }}
              className="tidm-row-hover w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left transition cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" style={{ color: 'var(--accent-text)' }} />
              Klasörde Göster
            </button>
          )}

          <div className="my-1 border-t" style={{ borderColor: 'var(--border-color)' }} />

          <button
            type="button"
            onClick={() => handleRemoveDownload(contextMenu.item.id, false)}
            style={{ color: 'var(--text-secondary)' }}
            className="tidm-row-hover w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left transition cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
            Listeden Kaldır
          </button>

          <button
            type="button"
            onClick={() => handleRemoveDownload(contextMenu.item.id, true)}
            style={{ color: 'var(--btn-danger-text)' }}
            className="tidm-row-hover w-full flex items-center gap-2 px-2.5 py-2 rounded-lg font-medium text-left transition cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Diskten Kalıcı Sil
          </button>
        </div>
      )}

      {/* ZAMANLAYICI (SCHEDULER) MODAL PENCERESİ */}
      {isSchedulerModalOpen && (
        <div className="tidm-modal-backdrop fixed inset-0 z-50 backdrop-blur-sm flex items-center justify-center p-4">
          <div
            style={{
              backgroundColor: 'var(--modal-bg)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-primary)',
            }}
            className="tidm-modal-surface tidm-modal-panel w-full max-w-md rounded-2xl border shadow-2xl overflow-hidden flex flex-col"
          >
            <div
              style={{ backgroundColor: 'var(--modal-bg)', borderColor: 'var(--border-color)' }}
              className="px-5 py-4 border-b flex items-center justify-between"
            >
              <div className="flex items-center gap-2.5">
                <div className="tidm-btn-warning w-8 h-8 rounded-xl border flex items-center justify-center">
                  <AlarmClock className="w-4 h-4" />
                </div>
                <div>
                  <h2
                    className="text-sm font-bold flex items-center gap-2"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    Zamanlayıcı (Scheduler)
                    {schedulerSettings.enabled && (
                      <span className="tidm-badge-done inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full border">
                        <span className="w-1.5 h-1.5 rounded-full bg-current" /> Aktif
                      </span>
                    )}
                  </h2>
                  <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Kuyruktaki indirmeleri belirlenen saatte otomatik başlat ve durdur
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsSchedulerModalOpen(false)}
                className="tidm-btn-secondary text-xs px-2.5 py-1 rounded-lg border cursor-pointer"
              >
                Kapat
              </button>
            </div>

            <div className="p-5 space-y-4">
              {/* Zamanlayıcıyı Etkinleştir */}
              <label className="tidm-secondary-box flex items-center justify-between p-3 rounded-xl border cursor-pointer">
                <div>
                  <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Zamanlayıcıyı Etkinleştir
                  </div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    Arka planda her 15 saniyede bir sistem saatini kontrol eder
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(schedulerSettings.enabled)}
                  onChange={(e) => handleUpdateScheduler({ enabled: e.target.checked })}
                  style={{ accentColor: 'var(--accent-primary)' }}
                  className="w-4 h-4 rounded cursor-pointer"
                />
              </label>

              {/* Başlangıç ve Durdurma Saatleri */}
              <div className="grid grid-cols-2 gap-3">
                <div className="tidm-secondary-box rounded-xl border p-3 space-y-2">
                  <label
                    className="text-xs font-medium block"
                    style={{ color: 'var(--btn-success-text)' }}
                  >
                    Başlangıç Saati
                  </label>
                  <input
                    type="time"
                    value={schedulerSettings.startTime || '02:00'}
                    onChange={(e) => handleUpdateScheduler({ startTime: e.target.value })}
                    style={{
                      backgroundColor: 'var(--modal-bg)',
                      borderColor: 'var(--border-color)',
                      color: 'var(--text-primary)',
                    }}
                    className="w-full border rounded-lg px-3 py-1.5 text-sm font-mono font-semibold outline-none"
                  />
                  <p className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                    Kuyruktaki ve duraklatılan görevler otomatik başlar
                  </p>
                </div>

                <div className="tidm-secondary-box rounded-xl border p-3 space-y-2">
                  <label
                    className="flex items-center justify-between text-xs font-medium cursor-pointer"
                    style={{ color: 'var(--btn-warn-text)' }}
                  >
                    <span>Durdurma Saati</span>
                    <input
                      type="checkbox"
                      checked={Boolean(schedulerSettings.stopEnabled)}
                      onChange={(e) => handleUpdateScheduler({ stopEnabled: e.target.checked })}
                      style={{ accentColor: 'var(--accent-primary)' }}
                      className="rounded cursor-pointer"
                    />
                  </label>
                  <input
                    type="time"
                    disabled={!schedulerSettings.stopEnabled}
                    value={schedulerSettings.stopTime || '07:00'}
                    onChange={(e) => handleUpdateScheduler({ stopTime: e.target.value })}
                    style={{
                      backgroundColor: 'var(--modal-bg)',
                      borderColor: 'var(--border-color)',
                      color: 'var(--text-primary)',
                    }}
                    className="w-full border disabled:opacity-45 rounded-lg px-3 py-1.5 text-sm font-mono font-semibold outline-none"
                  />
                  <p className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                    Aktif tüm indirmeler güvenli şekilde duraklatılır
                  </p>
                </div>
              </div>

              {/* Durdurulduğunda / Bitince Bilgisayarı Kapat */}
              <label className="tidm-btn-danger flex items-center gap-2.5 p-3 rounded-xl border cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(schedulerSettings.shutdownAfterStop)}
                  onChange={(e) => handleUpdateScheduler({ shutdownAfterStop: e.target.checked })}
                  style={{ accentColor: 'var(--accent-primary)' }}
                  className="w-4 h-4 rounded cursor-pointer"
                />
                <Power className="w-4 h-4 shrink-0" />
                <div className="text-xs font-medium">
                  Durdurulduğunda / Bitince Bilgisayarı Kapat{' '}
                  <span className="text-[10.5px] opacity-80 font-normal">(shutdown -s -t 30)</span>
                </div>
              </label>

              {/* Hızlı Eylem Butonları */}
              <div
                style={{ borderColor: 'var(--border-color)' }}
                className="pt-2 border-t flex items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleQuickStartAll}
                    className="tidm-btn-success flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Hemen Başlat
                  </button>
                  <button
                    type="button"
                    onClick={handleQuickPauseAll}
                    className="tidm-btn-warning flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition cursor-pointer"
                  >
                    <Pause className="w-3.5 h-3.5" />
                    Tümünü Durdur
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setIsSchedulerModalOpen(false)}
                  className="tidm-btn-primary px-4 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  Tamam
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* KATEGORİ KLASÖRLERİNİ ÖZELLEŞTİR MODAL PENCERESİ */}
      {isCategoryModalOpen && (
        <div className="tidm-modal-backdrop fixed inset-0 z-50 backdrop-blur-sm flex items-center justify-center p-4">
          <div
            style={{
              backgroundColor: 'var(--modal-bg)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-primary)',
            }}
            className="tidm-modal-surface tidm-modal-panel w-full max-w-2xl rounded-2xl border shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
          >
            <div
              style={{ backgroundColor: 'var(--modal-bg)', borderColor: 'var(--border-color)' }}
              className="px-5 py-4 border-b flex items-center justify-between shrink-0"
            >
              <div>
                <h2
                  className="text-sm font-bold flex items-center gap-2"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <SlidersHorizontal className="w-4 h-4" style={{ color: 'var(--accent-text)' }} />
                  Kategori Klasörlerini Özelleştir
                </h2>
                <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  Her dosya kategorisi için otomatik kayıt klasörünü seçebilir veya varsayılan alt klasöre sıfırlayabilirsiniz.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsCategoryModalOpen(false)}
                className="tidm-btn-secondary text-xs px-2.5 py-1 rounded-lg border cursor-pointer"
              >
                Kapat
              </button>
            </div>

            <div className="p-5 space-y-2.5 overflow-y-auto">
              {(categorySettings?.categories || FILE_INFO_CATEGORIES).map((cat) => {
                const effectivePath =
                  cat.effectivePath || resolveUiCategoryPath(cat.id, categorySettings, downloadDir);
                const hasCustom = Boolean(cat.customPath);
                return (
                  <div
                    key={cat.id}
                    className="tidm-secondary-box rounded-xl border p-3 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div
                        style={{
                          backgroundColor: 'var(--accent-soft)',
                          borderColor: 'var(--accent-border)',
                        }}
                        className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0"
                      >
                        <CategoryIcon category={cat.id} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                            {cat.label}
                          </span>
                          {hasCustom && (
                            <span className="tidm-btn-accent-soft text-[10px] font-medium px-1.5 py-0.5 rounded border">
                              Özel Yol
                            </span>
                          )}
                        </div>
                        <div
                          className="text-[11px] font-mono truncate mt-0.5"
                          style={{ color: 'var(--text-muted)' }}
                          title={effectivePath}
                        >
                          {effectivePath}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleSelectCategoryCustomFolder(cat.id, effectivePath)}
                        className="tidm-btn-accent-soft px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer"
                      >
                        Klasör Seç (...)
                      </button>
                      {hasCustom && (
                        <button
                          type="button"
                          onClick={() => handleResetCategoryCustomFolder(cat.id)}
                          title="Varsayılan alt klasöre sıfırla"
                          className="tidm-btn-secondary p-1.5 rounded-lg border transition cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* YENİ URL EKLE MODAL PENCERESİ */}
      {isModalOpen && (
        <div className="tidm-modal-backdrop fixed inset-0 z-50 backdrop-blur-sm flex items-center justify-center p-4">
          <div
            style={{
              backgroundColor: 'var(--modal-bg)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-primary)',
            }}
            className="tidm-modal-surface tidm-modal-panel w-full max-w-xl rounded-2xl border shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
          >
            <div
              style={{ backgroundColor: 'var(--modal-bg)', borderColor: 'var(--border-color)' }}
              className="px-5 py-4 border-b flex items-center justify-between shrink-0"
            >
              <div className="flex items-center gap-2 flex-wrap">
                <h2
                  className="text-sm font-bold flex items-center gap-2"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <Plus className="w-4 h-4" style={{ color: 'var(--accent-text)' }} />
                  Yeni İndirme Ekle
                </h2>
                {capturedFromBrowser && (
                  <span className="tidm-badge-done text-[10px] font-semibold px-2 py-0.5 rounded-full border flex items-center gap-1">
                    <Globe className="w-3 h-3" /> Chrome Eklentisinden Yakalandı
                  </span>
                )}
                {(() => {
                  const modalStream = getItemStreamType({
                    url: urlInput,
                    fileName: customFileName,
                    streamType: streamTypeInput || probeInfo?.streamType,
                  });
                  if (!modalStream) return null;
                  const label =
                    modalStream === 'YOUTUBE'
                      ? 'YouTube Akışı • MP4'
                      : modalStream === 'HLS'
                      ? 'HLS Akışı • Videolar'
                      : 'DASH Akışı • Videolar';
                  return (
                    <span className="tidm-btn-accent-soft text-[10px] font-semibold px-2 py-0.5 rounded-full border flex items-center gap-1">
                      <Radio className="w-3 h-3" /> {label}
                    </span>
                  );
                })()}
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="tidm-btn-secondary text-xs px-2.5 py-1 rounded-lg border cursor-pointer"
              >
                Kapat
              </button>
            </div>

            <form onSubmit={handleStartDownload} className="p-5 space-y-4 overflow-y-auto">
              <div className="space-y-1.5">
                <label className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  İndirme Bağlantısı (URL)
                </label>
                <div className="flex gap-2">
                  <input
                    type="url"
                    required
                    autoFocus
                    value={urlInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      setUrlInput(val);
                      if (!modalCategoryTouched) {
                        setModalCategory(
                          inferAutoCategory({
                            fileName: customFileName,
                            url: val,
                            streamType: streamTypeInput,
                            quality: selectedQuality,
                          })
                        );
                      }
                    }}
                    placeholder="https://ornek.com/dosya.zip"
                    style={{
                      backgroundColor: 'var(--surface-secondary)',
                      borderColor: 'var(--border-color)',
                      color: 'var(--text-primary)',
                    }}
                    className="tidm-secondary-box flex-1 border rounded-xl px-3.5 py-2 text-xs outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleProbeUrl}
                    disabled={isProbing || !urlInput.trim()}
                    className="tidm-btn-secondary px-3 py-2 rounded-xl disabled:opacity-50 text-xs font-medium border flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${isProbing ? 'animate-spin' : ''}`}
                      style={{ color: 'var(--accent-text)' }}
                    />
                    Kontrol Et
                  </button>
                </div>
              </div>

              {probeInfo && (
                <div className="tidm-secondary-box rounded-xl border p-3 text-xs space-y-1">
                  {probeInfo.title && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="shrink-0" style={{ color: 'var(--text-muted)' }}>
                        Medya Başlığı:
                      </span>
                      <span className="font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                        {probeInfo.title}
                      </span>
                    </div>
                  )}
                  <div className="flex items-center justify-between">
                    <span style={{ color: 'var(--text-muted)' }}>Tahmini Boyut:</span>
                    <span className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                      {probeInfo.totalBytes > 0
                        ? formatBytes(probeInfo.totalBytes)
                        : probeInfo.isStream
                        ? 'Akış (Birleştirme sonrası belli olur)'
                        : 'Bilinmiyor'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span style={{ color: 'var(--text-muted)' }}>İndirme Modu:</span>
                    {probeInfo.isStream ? (
                      <span className="font-medium" style={{ color: 'var(--accent-text)' }}>
                        yt-dlp + FFmpeg ({Math.min(32, partsCount)} Eşzamanlı Kanal • MP4)
                      </span>
                    ) : (
                      <span
                        className="font-medium"
                        style={{
                          color: probeInfo.supportsRange
                            ? 'var(--btn-success-text)'
                            : 'var(--btn-warn-text)',
                        }}
                      >
                        {probeInfo.supportsRange
                          ? `Destekleniyor (${partsCount} Kanal)`
                          : 'Desteklenmiyor (Tek Kanal)'}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {getItemStreamType({
                url: urlInput,
                fileName: customFileName,
                streamType: streamTypeInput || probeInfo?.streamType,
              }) || probeInfo?.isStream ? (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                      Dosya Adı (İsteğe Bağlı)
                    </label>
                    <input
                      type="text"
                      value={customFileName}
                      onChange={(e) => setCustomFileName(e.target.value)}
                      placeholder="Otomatik algılanır (<Bölüm Adı>.mp4)"
                      style={{
                        backgroundColor: 'var(--surface-secondary)',
                        borderColor: 'var(--border-color)',
                        color: 'var(--text-primary)',
                      }}
                      className="tidm-secondary-box w-full border rounded-xl px-3.5 py-2 text-xs outline-none"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium" style={{ color: 'var(--accent-text)' }}>
                        Çözünürlük / Kalite Seçimi
                      </label>
                      <select
                        value={selectedQuality}
                        onChange={(e) => handleQualityChange(e.target.value)}
                        style={{
                          backgroundColor: 'var(--surface-secondary)',
                          borderColor: 'var(--accent-border)',
                          color: 'var(--text-primary)',
                        }}
                        className="tidm-secondary-box w-full border rounded-xl px-3 py-2 text-xs outline-none"
                      >
                        {(() => {
                          const rawList = probeInfo?.qualities || DEFAULT_STREAM_QUALITIES;
                          const activeOnly = probeInfo?.qualities
                            ? rawList.filter((q) => q.available !== false)
                            : rawList;
                          const displayList = activeOnly.length > 0 ? activeOnly : rawList;
                          return displayList.map((q) => (
                            <option key={q.id} value={q.id}>
                              {q.label}
                              {q.estimatedBytes ? ` (~${formatBytes(q.estimatedBytes)})` : ''}
                            </option>
                          ));
                        })()}
                      </select>
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium" style={{ color: 'var(--accent-text)' }}>
                        Eşzamanlı Segment Kanalı (-N)
                      </label>
                      <select
                        value={Math.min(32, partsCount)}
                        onChange={(e) => handlePartsChange(e.target.value)}
                        style={{
                          backgroundColor: 'var(--surface-secondary)',
                          borderColor: 'var(--accent-border)',
                          color: 'var(--text-primary)',
                        }}
                        className="tidm-secondary-box w-full border rounded-xl px-3 py-2 text-xs outline-none"
                      >
                        {STREAM_CONNECTION_OPTIONS.map((num) => (
                          <option key={num} value={num}>
                            {num} Eşzamanlı Kanal {num === 8 ? '(Varsayılan)' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                      Dosya Adı (İsteğe Bağlı)
                    </label>
                    <input
                      type="text"
                      value={customFileName}
                      onChange={(e) => {
                        const val = e.target.value;
                        setCustomFileName(val);
                        if (!modalCategoryTouched) {
                          setModalCategory(
                            inferAutoCategory({
                              fileName: val,
                              url: urlInput,
                              streamType: streamTypeInput,
                              quality: selectedQuality,
                            })
                          );
                        }
                      }}
                      placeholder="Otomatik algılanır"
                      style={{
                        backgroundColor: 'var(--surface-secondary)',
                        borderColor: 'var(--border-color)',
                        color: 'var(--text-primary)',
                      }}
                      className="tidm-secondary-box w-full border rounded-xl px-3.5 py-2 text-xs outline-none"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                      Paralel Parça Sayısı
                    </label>
                    <select
                      value={partsCount}
                      onChange={(e) => handlePartsChange(e.target.value)}
                      style={{
                        backgroundColor: 'var(--surface-secondary)',
                        borderColor: 'var(--border-color)',
                        color: 'var(--text-primary)',
                      }}
                      className="tidm-secondary-box w-full border rounded-xl px-3 py-2 text-xs outline-none"
                    >
                      {PART_OPTIONS.map((num) => (
                        <option key={num} value={num}>
                          {num} Paralel Parça {num === 8 ? '(Varsayılan)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              {/* Kategori Seçimi ve Otomatik Farklı Kaydet Klasör Yolu */}
              <div className="tidm-secondary-box rounded-xl border p-3.5 space-y-2.5">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                      Kategori
                    </label>
                    <select
                      value={modalCategory}
                      onChange={(e) => {
                        const nextCat = e.target.value;
                        setModalCategoryTouched(true);
                        setModalFolderEdited(false);
                        setModalRememberPath(false);
                        setModalCategory(nextCat);
                        setModalSaveDir(resolveUiCategoryPath(nextCat, categorySettings, downloadDir));
                      }}
                      style={{
                        backgroundColor: 'var(--modal-bg)',
                        borderColor: 'var(--border-color)',
                        color: 'var(--text-primary)',
                      }}
                      className="w-full border rounded-lg px-3 py-1.5 text-xs outline-none cursor-pointer"
                    >
                      {FILE_INFO_CATEGORIES.map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                      Farklı Kaydet Klasörü
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={modalSaveDir}
                        onChange={(e) => {
                          setModalFolderEdited(true);
                          setModalSaveDir(e.target.value);
                        }}
                        placeholder="Kategori klasörü..."
                        style={{
                          backgroundColor: 'var(--modal-bg)',
                          borderColor: 'var(--border-color)',
                          color: 'var(--text-secondary)',
                        }}
                        className="flex-1 min-w-0 border rounded-lg px-2.5 py-1.5 text-[11px] font-mono outline-none"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          if (!api?.selectFolder) return;
                          const chosen = await api.selectFolder({
                            defaultPath: modalSaveDir || downloadDir,
                            persistDefault: false,
                          });
                          if (chosen) {
                            setModalFolderEdited(true);
                            setModalSaveDir(chosen);
                          }
                        }}
                        title="Klasör Seç (...)"
                        className="tidm-btn-secondary shrink-0 px-2.5 py-1.5 rounded-lg border text-xs font-bold cursor-pointer"
                      >
                        ...
                      </button>
                    </div>
                  </div>
                </div>

                {modalFolderEdited && (
                  <label
                    className="inline-flex items-center gap-2 text-[11px] cursor-pointer"
                    style={{ color: 'var(--accent-text)' }}
                  >
                    <input
                      type="checkbox"
                      checked={modalRememberPath}
                      onChange={(e) => setModalRememberPath(e.target.checked)}
                      style={{ accentColor: 'var(--accent-primary)' }}
                      className="rounded cursor-pointer"
                    />
                    <span>Bu kategori için seçilen yolu hatırla</span>
                  </label>
                )}
              </div>

              {/* Oturum ve Tarayıcı Başlıkları (Referer, User-Agent, Cookie) */}
              <div className="tidm-secondary-box rounded-xl border overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowAdvancedHeaders((v) => !v)}
                  style={{ color: 'var(--text-secondary)' }}
                  className="tidm-row-hover w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-medium transition cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <ShieldCheck className="w-3.5 h-3.5" style={{ color: 'var(--accent-text)' }} />
                    Tarayıcı & Oturum Başlıkları (Referer, User-Agent, Cookie)
                  </span>
                  {showAdvancedHeaders ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                </button>

                {showAdvancedHeaders && (
                  <div
                    style={{ borderColor: 'var(--border-color)' }}
                    className="p-3.5 pt-2 border-t space-y-2.5"
                  >
                    <div className="space-y-1">
                      <label className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        Referer
                      </label>
                      <input
                        type="text"
                        value={referrerInput}
                        onChange={(e) => setReferrerInput(e.target.value)}
                        placeholder="https://kaynak-site.com/sayfa"
                        style={{
                          backgroundColor: 'var(--modal-bg)',
                          borderColor: 'var(--border-color)',
                          color: 'var(--text-primary)',
                        }}
                        className="w-full border rounded-lg px-3 py-1.5 text-xs outline-none"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        User-Agent
                      </label>
                      <input
                        type="text"
                        value={userAgentInput}
                        onChange={(e) => setUserAgentInput(e.target.value)}
                        placeholder="Varsayılan tarayıcı kimliği"
                        style={{
                          backgroundColor: 'var(--modal-bg)',
                          borderColor: 'var(--border-color)',
                          color: 'var(--text-primary)',
                        }}
                        className="w-full border rounded-lg px-3 py-1.5 text-xs outline-none"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        Cookie
                      </label>
                      <textarea
                        rows={2}
                        value={cookiesInput}
                        onChange={(e) => setCookiesInput(e.target.value)}
                        placeholder="session_id=...; auth_token=..."
                        style={{
                          backgroundColor: 'var(--modal-bg)',
                          borderColor: 'var(--border-color)',
                          color: 'var(--text-primary)',
                        }}
                        className="w-full border rounded-lg px-3 py-1.5 text-xs font-mono outline-none resize-none"
                      />
                    </div>
                  </div>
                )}
              </div>

              {formError && (
                <div className="tidm-badge-error rounded-xl border px-3 py-2 text-xs">
                  {formError}
                </div>
              )}

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="tidm-btn-secondary px-4 py-2 rounded-xl border text-xs font-medium cursor-pointer"
                >
                  Vazgeç
                </button>
                <button
                  type="submit"
                  className="tidm-btn-primary px-5 py-2 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  İndirmeyi Başlat
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <SettingsModal
        isOpen={isSettingsModalOpen}
        onClose={() => setIsSettingsModalOpen(false)}
        theme={theme}
        onThemeChange={handleThemeChange}
        maxConcurrentDownloads={maxConcurrentDownloads}
        onMaxConcurrentChange={handleMaxConcurrentChange}
        speedLimitMBps={speedLimitMBps}
        onSpeedLimitChange={handleSpeedLimitChange}
        partsCount={partsCount}
        onPartsChange={handlePartsChange}
        autoStartFromBrowser={autoStartFromBrowser}
        onToggleAutoStart={handleToggleAutoStart}
        openAtLogin={openAtLogin}
        onToggleOpenAtLogin={handleToggleOpenAtLogin}
        showCompletionNotice={showCompletionNotice}
        onToggleCompletionNotice={handleToggleCompletionNotice}
        downloadDir={downloadDir}
        onSelectFolder={handleSelectFolder}
        onOpenCategoryModal={() => setIsCategoryModalOpen(true)}
        onOpenChromeExtension={handleOpenChromeExtension}
        bridgePort={bridgePort}
        streamHealth={streamHealth}
      />

      <BatchDownloadModal
        isOpen={isBatchModalOpen}
        onClose={() => setIsBatchModalOpen(false)}
        api={api}
        categorySettings={categorySettings}
        baseDownloadDir={downloadDir}
        maxConcurrentDownloads={maxConcurrentDownloads}
      />

      <PlaylistDownloadModal
        isOpen={isPlaylistModalOpen}
        onClose={() => setIsPlaylistModalOpen(false)}
        api={api}
        categorySettings={categorySettings}
        baseDownloadDir={downloadDir}
        defaultConnections={partsCount}
        maxConcurrentDownloads={maxConcurrentDownloads}
        useBrowserCookies={useBrowserCookies}
        onToggleBrowserCookies={handleToggleBrowserCookies}
      />

      {detailItem && (
        <DownloadDetailModal
          item={downloads.find((d) => d.id === detailItem.id) || detailItem}
          onClose={() => setDetailItem(null)}
          api={api}
        />
      )}

      <ChromeExtensionSetupModal
        isOpen={isExtensionModalOpen}
        info={extensionModalInfo}
        onClose={() => {
          setIsExtensionModalOpen(false);
          api?.updateSettings?.({ hasSeenExtensionSetup: true });
        }}
        api={api}
      />

      <DuplicatePromptOverlay
        duplicateInfo={duplicatePromptState}
        onCancel={() => setDuplicatePromptState(null)}
        onOpenExisting={async () => {
          if (duplicatePromptState?.existingPath) {
            const opened = await api?.openFile?.(duplicatePromptState.existingPath);
            if (!opened) {
              await api?.openItemFolder?.(duplicatePromptState.existingPath);
            }
          }
          setDuplicatePromptState(null);
          setIsModalOpen(false);
        }}
        onOverwrite={() => executeModalDownload('overwrite')}
        onRenameDownload={() => executeModalDownload('rename')}
      />
    </div>
  );
}
