const fs = require('node:fs');
const path = require('node:path');

const CATEGORY_DEFINITIONS = [
  { id: 'video', label: 'Videolar', subfolder: 'Videolar-TIDM' },
  { id: 'music', label: 'Müzik', subfolder: 'Müzik-TIDM' },
  { id: 'compressed', label: 'Sıkıştırılmış Dosyalar', subfolder: 'Sıkıştırılmış-TIDM' },
  { id: 'document', label: 'Belgeler', subfolder: 'Belgeler-TIDM' },
  { id: 'program', label: 'Programlar', subfolder: 'Programlar-TIDM' },
  { id: 'other', label: 'Genel', subfolder: 'Genel-TIDM' },
];

/**
 * Eski TurboIDM alt klasör yollarını (-TIDM ekli yeni yapıya) göçet.
 * Kullanıcının elle belirlediği özel yollar korunur (eski default yollar silinir).
 */
const OLD_SUBFOLDERS = {
  video: 'Videolar',
  music: 'Müzik',
  compressed: 'Sıkıştırılmış',
  document: 'Belgeler',
  program: 'Programlar',
  other: 'Genel',
};

function migrateOldCategoryPaths(categoryPaths, baseDownloadDir) {
  if (!categoryPaths || typeof categoryPaths !== 'object') return categoryPaths || {};
  if (!baseDownloadDir) return categoryPaths;

  const migrated = { ...categoryPaths };

  for (const [catId, oldSub] of Object.entries(OLD_SUBFOLDERS)) {
    const storedPath = migrated[catId];
    if (!storedPath) continue;

    // Eğer saklanan yol eski varsayılan "baseDir\AltKlasör" ise sil (yeni varsayılan kullanılsın)
    const oldDefaultPath = path.join(baseDownloadDir, oldSub);
    // TurboIDM ara katmanı da olabilir: Downloads\TurboIDM\AltKlasör
    const parentDir = path.dirname(baseDownloadDir);
    const oldTurboIdmPath = path.join(parentDir, 'TurboIDM', oldSub);

    if (
      path.resolve(storedPath) === path.resolve(oldDefaultPath) ||
      path.resolve(storedPath) === path.resolve(oldTurboIdmPath)
    ) {
      delete migrated[catId];
    }
  }

  return migrated;
}

const DEFAULT_CATEGORY_SUBFOLDERS = Object.fromEntries(
  CATEGORY_DEFINITIONS.map((c) => [c.id, c.subfolder])
);

const VALID_CATEGORY_IDS = new Set(CATEGORY_DEFINITIONS.map((c) => c.id));

const VALID_THEME_IDS = ['neon', 'dark', 'light', 'nature', 'sage', 'sea'];
const VALID_THEME_SET = new Set(VALID_THEME_IDS);

function normalizeThemeId(raw, fallback = 'neon') {
  const safeFallback = VALID_THEME_SET.has(fallback) ? fallback : 'neon';
  if (typeof raw !== 'string') return safeFallback;
  const cleaned = raw.trim().toLowerCase();
  return VALID_THEME_SET.has(cleaned) ? cleaned : safeFallback;
}

const DEFAULT_SCHEDULER_SETTINGS = {
  enabled: false,
  startTime: '02:00',
  stopEnabled: false,
  stopTime: '07:00',
  shutdownAfterStop: false,
};

function normalizeHHMM(val, fallback = '02:00') {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  const m = trimmed.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallback;
  const hh = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return fallback;
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function sanitizeSchedulerSettings(raw, prev = DEFAULT_SCHEDULER_SETTINGS) {
  const base = { ...DEFAULT_SCHEDULER_SETTINGS, ...(prev || {}) };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      enabled: Boolean(base.enabled),
      startTime: normalizeHHMM(base.startTime, DEFAULT_SCHEDULER_SETTINGS.startTime),
      stopEnabled: Boolean(base.stopEnabled),
      stopTime: normalizeHHMM(base.stopTime, DEFAULT_SCHEDULER_SETTINGS.stopTime),
      shutdownAfterStop: Boolean(base.shutdownAfterStop),
    };
  }
  return {
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : Boolean(base.enabled),
    startTime:
      raw.startTime !== undefined
        ? normalizeHHMM(raw.startTime, base.startTime || DEFAULT_SCHEDULER_SETTINGS.startTime)
        : normalizeHHMM(base.startTime, DEFAULT_SCHEDULER_SETTINGS.startTime),
    stopEnabled:
      raw.stopEnabled !== undefined ? Boolean(raw.stopEnabled) : Boolean(base.stopEnabled),
    stopTime:
      raw.stopTime !== undefined
        ? normalizeHHMM(raw.stopTime, base.stopTime || DEFAULT_SCHEDULER_SETTINGS.stopTime)
        : normalizeHHMM(base.stopTime, DEFAULT_SCHEDULER_SETTINGS.stopTime),
    shutdownAfterStop:
      raw.shutdownAfterStop !== undefined
        ? Boolean(raw.shutdownAfterStop)
        : Boolean(base.shutdownAfterStop),
  };
}

function sanitizeCategoryPaths(rawPaths) {
  const cleaned = {};
  if (!rawPaths || typeof rawPaths !== 'object' || Array.isArray(rawPaths)) {
    return cleaned;
  }
  for (const [key, val] of Object.entries(rawPaths)) {
    if (VALID_CATEGORY_IDS.has(key) && typeof val === 'string' && val.trim()) {
      cleaned[key] = val.trim();
    }
  }
  return cleaned;
}

/**
 * Yerel JSON tabanlı kalıcı durum ve indirme geçmişi veritabanı.
 * Atomik yazma (geçici dosyaya yazıp yeniden adlandırma) ile veri bozulmasını önler.
 */
class DownloadStore {
  constructor(storageDir) {
    this.storageDir = storageDir;
    this.dbPath = path.join(storageDir, 'downloads-db.json');
    this.data = {
      settings: {
        defaultParts: 8,
        maxConcurrentDownloads: 2,
        speedLimitMBps: 0,
        shutdownOnComplete: false,
        downloadDir: '',
        autoStartFromBrowser: false,
        useBrowserCookies: true,
        theme: 'neon',
        categoryPaths: {},
        showCompletionNotice: true,
        openAtLogin: false,
        hasSeenExtensionSetup: false,
        scheduler: { ...DEFAULT_SCHEDULER_SETTINGS },
      },
      downloads: [],
    };
    this._saveTimer = null;
    this._init();
  }

  _init() {
    fs.mkdirSync(this.storageDir, { recursive: true });
    if (fs.existsSync(this.dbPath)) {
      try {
        const raw = fs.readFileSync(this.dbPath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          const parsedMaxConc = Number(parsed.settings?.maxConcurrentDownloads);
          const parsedSpeedLim = Number(parsed.settings?.speedLimitMBps);
          const rawDownloadDir = parsed.settings?.downloadDir || '';
          const migratedCatPaths = migrateOldCategoryPaths(
            parsed.settings?.categoryPaths,
            rawDownloadDir
          );
          this.data = {
            settings: {
              defaultParts: parsed.settings?.defaultParts || 8,
              maxConcurrentDownloads:
                Number.isFinite(parsedMaxConc) && parsedMaxConc >= 1
                  ? Math.max(1, Math.min(5, Math.floor(parsedMaxConc)))
                  : 2,
              speedLimitMBps:
                Number.isFinite(parsedSpeedLim) && parsedSpeedLim >= 0 ? parsedSpeedLim : 0,
              shutdownOnComplete: Boolean(parsed.settings?.shutdownOnComplete),
              downloadDir: rawDownloadDir,
              autoStartFromBrowser: Boolean(parsed.settings?.autoStartFromBrowser),
              useBrowserCookies: parsed.settings?.useBrowserCookies !== false,
              theme: normalizeThemeId(parsed.settings?.theme, 'neon'),
              categoryPaths: sanitizeCategoryPaths(migratedCatPaths),
              showCompletionNotice: parsed.settings?.showCompletionNotice !== false,
              openAtLogin: Boolean(parsed.settings?.openAtLogin),
              hasSeenExtensionSetup: Boolean(parsed.settings?.hasSeenExtensionSetup),
              scheduler: sanitizeSchedulerSettings(parsed.settings?.scheduler),
            },
            downloads: Array.isArray(parsed.downloads) ? parsed.downloads : [],
          };
        }
      } catch (err) {
        console.error('[DownloadStore] Veritabanı okunamadı, sıfırlanıyor:', err.message);
      }
    }

    // Tamamlanmış (completed) kayıtlarda hedef dosya diskten silinmişse başlangıçta otomatik temizle
    let changed = false;
    const initialLen = this.data.downloads.length;
    this.data.downloads = this.data.downloads.filter((item) => {
      if (!item || typeof item !== 'object') return false;
      if (item.status === 'completed') {
        if (!item.savePath || !fs.existsSync(item.savePath)) {
          return false;
        }
      }
      return true;
    });
    if (this.data.downloads.length !== initialLen) {
      changed = true;
    }

    // Uygulama kapanırken yarım kalan aktif indirmeleri 'paused' durumuna çek
    for (const item of this.data.downloads) {
      if (item.status === 'downloading' || item.status === 'probing' || item.status === 'merging') {
        item.status = 'paused';
        item.speedBps = 0;
        item.etaSeconds = null;
        changed = true;
      }
    }
    if (changed || !fs.existsSync(this.dbPath)) {
      this.saveSync();
    }
  }

  pruneMissingCompletedFiles() {
    const removedIds = [];
    this.data.downloads = this.data.downloads.filter((item) => {
      if (item && item.status === 'completed' && (!item.savePath || !fs.existsSync(item.savePath))) {
        removedIds.push(item.id);
        return false;
      }
      return true;
    });
    if (removedIds.length > 0) {
      this.saveSync();
    }
    return removedIds;
  }

  getAll() {
    return this.data.downloads;
  }

  getById(id) {
    return this.data.downloads.find((d) => d.id === id) || null;
  }

  upsert(downloadRecord, immediate = false) {
    const idx = this.data.downloads.findIndex((d) => d.id === downloadRecord.id);
    const serialized = this._sanitizeForDisk(downloadRecord);
    if (idx >= 0) {
      this.data.downloads[idx] = serialized;
    } else {
      this.data.downloads.unshift(serialized);
    }

    if (immediate) {
      this.saveSync();
    } else {
      this.scheduleSave();
    }
  }

  remove(id) {
    this.data.downloads = this.data.downloads.filter((d) => d.id !== id);
    this.saveSync();
  }

  removeMany(ids = []) {
    const idSet = new Set(ids);
    if (idSet.size === 0) return 0;
    const before = this.data.downloads.length;
    this.data.downloads = this.data.downloads.filter((d) => !idSet.has(d.id));
    const removed = before - this.data.downloads.length;
    if (removed > 0) {
      this.saveSync();
    }
    return removed;
  }

  getSettings() {
    return {
      ...this.data.settings,
      categoryPaths: { ...(this.data.settings.categoryPaths || {}) },
      scheduler: sanitizeSchedulerSettings(this.data.settings.scheduler),
    };
  }

  updateSettings(partial) {
    const nextPartial = { ...(partial || {}) };
    if (nextPartial.theme !== undefined) {
      nextPartial.theme = normalizeThemeId(nextPartial.theme, this.data.settings.theme || 'neon');
    }
    if (nextPartial.categoryPaths !== undefined) {
      nextPartial.categoryPaths = sanitizeCategoryPaths(nextPartial.categoryPaths);
    }
    if (nextPartial.scheduler !== undefined) {
      nextPartial.scheduler = sanitizeSchedulerSettings(
        nextPartial.scheduler,
        this.data.settings.scheduler
      );
    }
    this.data.settings = { ...this.data.settings, ...nextPartial };
    this.saveSync();
    return this.getSettings();
  }

  getSchedulerSettings() {
    return sanitizeSchedulerSettings(this.data.settings.scheduler);
  }

  updateSchedulerSettings(partial) {
    this.data.settings.scheduler = sanitizeSchedulerSettings(
      partial,
      this.data.settings.scheduler
    );
    this.saveSync();
    return this.getSchedulerSettings();
  }

  getCategoryPaths() {
    return { ...(this.data.settings.categoryPaths || {}) };
  }

  updateCategoryPath(category, customPath) {
    if (!VALID_CATEGORY_IDS.has(category)) {
      throw new Error(`Geçersiz kategori kimliği: ${category}`);
    }
    const nextPaths = { ...(this.data.settings.categoryPaths || {}) };
    if (typeof customPath === 'string' && customPath.trim()) {
      nextPaths[category] = customPath.trim();
    } else {
      delete nextPaths[category];
    }
    this.data.settings.categoryPaths = nextPaths;
    this.saveSync();
    return this.getCategoryPaths();
  }

  _sanitizeForDisk(record) {
    return {
      id: record.id,
      url: record.url,
      finalUrl: record.finalUrl || record.url,
      playlistId:
        typeof record.playlistId === 'string' && record.playlistId.trim()
          ? record.playlistId.trim()
          : null,
      fileName: record.fileName,
      customFileName: record.customFileName || null,
      savePath: record.savePath,
      category: record.category,
      streamType: record.streamType || null,
      isStreamDownload: Boolean(record.isStreamDownload),
      quality: record.quality || null,
      streamPercent: typeof record.streamPercent === 'number' ? record.streamPercent : null,
      totalBytes: record.totalBytes,
      downloadedBytes: record.downloadedBytes,
      supportsRange: Boolean(record.supportsRange),
      partsCount: record.partsCount,
      connections: typeof record.connections === 'number' ? record.connections : null,
      queueOrder: typeof record.queueOrder === 'number' ? record.queueOrder : record.createdAt,
      retryCount: typeof record.retryCount === 'number' ? record.retryCount : 0,
      status: record.status,
      error: record.error || null,
      requiresBrowserOpen: Boolean(record.requiresBrowserOpen),
      warning: record.warning || null,
      hasAudio: typeof record.hasAudio === 'boolean' ? record.hasAudio : null,
      requestHeaders: record.requestHeaders && typeof record.requestHeaders === 'object' ? record.requestHeaders : {},
      elapsedMs:
        typeof record.elapsedMs === 'number' && Number.isFinite(record.elapsedMs) && record.elapsedMs >= 0
          ? Math.round(record.elapsedMs)
          : 0,
      durationMs:
        typeof record.durationMs === 'number' && Number.isFinite(record.durationMs) && record.durationMs > 0
          ? Math.round(record.durationMs)
          : null,
      createdAt: record.createdAt,
      completedAt: record.completedAt || null,
      chunks: (record.chunks || []).map((c) => ({
        index: c.index,
        start: c.start,
        end: c.end,
        downloaded: c.downloaded,
        completed: Boolean(c.completed),
      })),
    };
  }

  scheduleSave() {
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.saveSync();
    }, 300);
  }

  saveSync() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    fs.mkdirSync(this.storageDir, { recursive: true });
    const tempPath = `${this.dbPath}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(this.data, null, 2), 'utf-8');
    fs.renameSync(tempPath, this.dbPath);
  }
}

module.exports = {
  DownloadStore,
  CATEGORY_DEFINITIONS,
  DEFAULT_CATEGORY_SUBFOLDERS,
  VALID_CATEGORY_IDS,
  VALID_THEME_IDS,
  DEFAULT_SCHEDULER_SETTINGS,
  normalizeThemeId,
  normalizeHHMM,
  sanitizeSchedulerSettings,
};
