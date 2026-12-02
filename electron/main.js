const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  nativeImage,
  ipcMain,
  dialog,
  shell,
  clipboard,
  screen,
  session,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const {
  DownloadEngine,
  getSystemShutdownCommand,
  normalizeThemeId,
} = require('./engine/downloadEngine.cjs');
const {
  isCapturedMediaStreamUrl,
  isCloudflareOrBotBlockTitle,
  sanitizeResolvedEpisodeTitle,
} = require('./engine/streamEngine.cjs');
const { BrowserBridgeServer } = require('./engine/browserBridge.cjs');
const {
  resolveAppIconPath,
  createTrayNativeImage,
  createWindowIconNativeImage,
} = require('./trayIcon.cjs');
const extensionMeta = (() => {
  try {
    return require('./extensionMeta.json');
  } catch {
    return {
      extensionId: 'plcgppilhhehkdhoblacedmgjgpmcnmo',
      version: '1.1.0',
      crxFileName: 'extension.crx',
    };
  }
})();

let mainWindow = null;
let fileInfoWindow = null;
let completionWindow = null;
let tray = null;
let engine = null;
let bridgeServer = null;
let pendingBrowserEnqueue = null;
let latestFileInfoPayload = null;
let latestCompletionPayload = null;
let pendingOpenNewUrlModal = false;
let pendingShutdownTimer = null;
let isQuitting = false;
let cleanupCompleted = false;

const TRAY_TOOLTIP = 'TurboIDM - Arka Planda Aktif';

const THEME_WINDOW_BG = {
  neon: '#090D16',
  dark: '#121316',
  light: '#F5F7FA',
  nature: '#EDF4F7',
  sage: '#F6F3EC',
  sea: '#F0F7FA',
};

function getActiveThemeId() {
  return normalizeThemeId(engine?.getSettings?.()?.theme, 'neon');
}

function getActiveThemeBgColor(themeId = getActiveThemeId()) {
  return THEME_WINDOW_BG[normalizeThemeId(themeId, 'neon')] || THEME_WINDOW_BG.neon;
}

function resolveWindowsIconIcoPath() {
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(
      path.join(process.resourcesPath, 'assets', 'icon.ico'),
      path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', 'icon.ico')
    );
  }
  candidates.push(path.join(__dirname, '..', 'assets', 'icon.ico'));
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }
  return resolveAppIconPath('win32') || path.join(__dirname, '..', 'assets', 'icon.ico');
}

function getPlatformWindowIcon() {
  if (process.platform === 'win32') {
    const icoPath = resolveWindowsIconIcoPath();
    if (icoPath && fs.existsSync(icoPath)) {
      return icoPath;
    }
  }
  return createWindowIconNativeImage(nativeImage);
}

function isLaunchedHidden(argv = process.argv) {
  if (Array.isArray(argv) && argv.includes('--hidden')) {
    return true;
  }
  try {
    if (app.getLoginItemSettings?.()?.wasOpenedAsHidden) {
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

function applyLoginItemSettings(openAtLogin) {
  const enabled = Boolean(openAtLogin);
  if (process.platform === 'win32' || process.platform === 'darwin') {
    try {
      app.setLoginItemSettings({
        openAtLogin: enabled,
        openAsHidden: true,
        args: ['--hidden'],
      });
    } catch (err) {
      console.error('[Startup] Başlangıçta çalıştırma ayarı uygulanamadı:', err.message);
    }
  }
}

function resolveChromeExtensionDir() {
  const candidates = [];
  if (app.isPackaged && process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'chrome-extension'));
  }
  candidates.push(path.join(__dirname, '..', 'chrome-extension'));
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'chrome-extension'));
  }

  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'manifest.json'))) {
        return dir;
      }
    } catch {
      // ignore
    }
  }
  return candidates[0];
}

function resolveExtensionCrxPath() {
  const candidates = [];
  if (app.isPackaged && process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'extension.crx'));
  }
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'extension.crx'));
  }
  candidates.push(
    path.join(__dirname, '..', 'build', 'extension.crx'),
    path.join(__dirname, '..', 'extension.crx')
  );

  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        return filePath;
      }
    } catch {
      // ignore
    }
  }
  return candidates[0];
}

function resolveReadmeGuidePath() {
  const candidates = [];
  if (app.isPackaged && process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'BENI-OKU.txt'));
  }
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'BENI-OKU.txt'));
  }
  candidates.push(
    path.join(__dirname, '..', 'BENI-OKU.txt'),
    path.join(__dirname, '..', 'BENI-OKU.md')
  );

  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        return filePath;
      }
    } catch {
      // ignore
    }
  }
  return candidates[0];
}

/**
 * Chromium tarayıcıların mağaza dışı yerel .crx kayıtlarını "Bu uzantı bilinen bir kaynaktan değil"
 * uyarısıyla kilitlemesini önlemek için eski HKCU\Software\...\Extensions\<EXT_ID> kayıtlarını temizler.
 */
function cleanupLockedCrxRegistryKeys() {
  if (process.platform !== 'win32') return false;
  const extId = extensionMeta.extensionId || 'plcgppilhhehkdhoblacedmgjgpmcnmo';
  const staleKeys = [
    `HKCU\\Software\\Google\\Chrome\\Extensions\\${extId}`,
    `HKCU\\Software\\Microsoft\\Edge\\Extensions\\${extId}`,
  ];

  for (const regKey of staleKeys) {
    try {
      const proc = spawn('reg', ['delete', regKey, '/f'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      proc.unref?.();
    } catch {
      // ignore if key does not exist
    }
  }
  return true;
}

function launchBrowserExtensionsPage() {
  const targetPage = 'chrome://extensions';

  if (process.platform === 'win32') {
    const browserCandidates = [
      path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
      path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
    ];

    for (const exePath of browserCandidates) {
      if (exePath && fs.existsSync(exePath)) {
        try {
          const isEdge = exePath.toLowerCase().endsWith('msedge.exe');
          const urlArg = isEdge ? 'edge://extensions' : targetPage;
          const proc = spawn(exePath, [urlArg], {
            detached: true,
            windowsHide: false,
            stdio: 'ignore',
          });
          proc.unref?.();
          return { ok: true, browserPath: exePath, openedUrl: urlArg };
        } catch {
          // sonraki tarayıcı adayını dene
        }
      }
    }
  } else if (process.platform === 'darwin') {
    try {
      const proc = spawn('open', ['-a', 'Google Chrome', targetPage], {
        detached: true,
        stdio: 'ignore',
      });
      proc.unref?.();
      return { ok: true, openedUrl: targetPage };
    } catch {
      // ignore
    }
  }

  return { ok: false, openedUrl: targetPage };
}

function triggerSystemShutdown(delaySeconds = 30) {
  const spec = getSystemShutdownCommand(process.platform, delaySeconds);
  if (pendingShutdownTimer) {
    clearTimeout(pendingShutdownTimer);
    pendingShutdownTimer = null;
  }

  if (spec.platform === 'win32') {
    try {
      const proc = spawn(spec.command, spec.args, {
        windowsHide: true,
        detached: true,
        stdio: 'ignore',
      });
      proc.unref();
    } catch (err) {
      console.error('[QueueManager] Windows shutdown komutu çalıştırılamadı:', err.message);
    }
    return;
  }

  if (spec.platform === 'darwin') {
    pendingShutdownTimer = setTimeout(() => {
      pendingShutdownTimer = null;
      try {
        const osa = spawn(spec.command, spec.args, {
          detached: true,
          stdio: 'ignore',
        });
        osa.on('close', (code) => {
          if (code !== 0 && spec.fallbackCommand) {
            try {
              const fb = spawn(spec.fallbackCommand, spec.fallbackArgs || ['-h', 'now'], {
                detached: true,
                stdio: 'ignore',
              });
              fb.unref();
            } catch {
              // ignore
            }
          }
        });
        osa.unref();
      } catch {
        if (spec.fallbackCommand) {
          try {
            const fb = spawn(spec.fallbackCommand, spec.fallbackArgs || ['-h', '+1'], {
              detached: true,
              stdio: 'ignore',
            });
            fb.unref();
          } catch {
            // ignore
          }
        }
      }
    }, spec.delaySeconds * 1000);
    return;
  }

  try {
    const proc = spawn(spec.command, spec.args, {
      detached: true,
      stdio: 'ignore',
    });
    proc.unref();
  } catch (err) {
    console.error('[QueueManager] Sistem kapatma komutu çalıştırılamadı:', err.message);
  }
}

function cancelScheduledSystemShutdown() {
  if (pendingShutdownTimer) {
    clearTimeout(pendingShutdownTimer);
    pendingShutdownTimer = null;
  }
  if (process.platform === 'win32') {
    try {
      spawn('shutdown', ['-a'], { windowsHide: true });
    } catch {
      // ignore
    }
  } else if (process.platform === 'linux') {
    try {
      spawn('shutdown', ['-c']);
    } catch {
      // ignore
    }
  }
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow({ hidden: false });
  }
  if (!mainWindow) return;

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.setSkipTaskbar?.(false);
  mainWindow.show();
  mainWindow.moveTop?.();

  // Windows'ta tepsiden geri getirirken pencerenin öne gelmesini garantile
  if (process.platform === 'win32') {
    mainWindow.setAlwaysOnTop(true);
    mainWindow.focus();
    mainWindow.setAlwaysOnTop(false);
  } else {
    mainWindow.focus();
  }
}

function triggerNewUrlModalFromTray() {
  focusMainWindow();
  if (!mainWindow || mainWindow.isDestroyed()) {
    pendingOpenNewUrlModal = true;
    return;
  }

  if (mainWindow.webContents.isLoading()) {
    pendingOpenNewUrlModal = true;
    mainWindow.webContents.once('did-finish-load', () => {
      if (pendingOpenNewUrlModal && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('idm:open-new-url-modal');
        pendingOpenNewUrlModal = false;
      }
    });
  } else {
    mainWindow.webContents.send('idm:open-new-url-modal');
  }
}

function refreshTrayContextMenu() {
  if (!tray || tray.isDestroyed?.()) return;

  const openAtLoginChecked = Boolean(engine?.getSettings?.()?.openAtLogin);

  const contextMenu = Menu.buildFromTemplate([
    {
      label: "TurboIDM'yi Göster",
      click: () => {
        focusMainWindow();
      },
    },
    {
      label: 'Yeni URL Ekle',
      click: () => {
        triggerNewUrlModalFromTray();
      },
    },
    { type: 'separator' },
    {
      label: 'Aktif İndirmeleri Duraklat',
      click: async () => {
        if (engine) {
          await engine.pauseAllDownloads().catch(() => {});
        }
      },
    },
    {
      label: 'Tümünü Devam Ettir',
      click: async () => {
        if (engine) {
          await engine.resumeAllDownloads().catch(() => {});
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Başlangıçta Çalıştır',
      type: 'checkbox',
      checked: openAtLoginChecked,
      click: (menuItem) => {
        const nextVal = Boolean(menuItem.checked);
        applyLoginItemSettings(nextVal);
        if (engine) {
          engine.updateSettings({ openAtLogin: nextVal });
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Tamamen Çıkış Yap (Quit)',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
}

function formatTrayTooltip() {
  if (!engine?.getSchedulerSettings) return TRAY_TOOLTIP;
  const sched = engine.getSchedulerSettings();
  if (sched?.enabled) {
    const timeText = sched.stopEnabled
      ? `${sched.startTime} - ${sched.stopTime}`
      : sched.startTime;
    return `${TRAY_TOOLTIP} | Zamanlayıcı: ${timeText}`;
  }
  return TRAY_TOOLTIP;
}

function updateTrayTooltip() {
  if (!tray || tray.isDestroyed?.()) return;
  tray.setToolTip(formatTrayTooltip());
}

function createSystemTray() {
  if (tray && !tray.isDestroyed?.()) return tray;

  const traySize = process.platform === 'darwin' ? 22 : 32;
  const iconImage = createTrayNativeImage(nativeImage, traySize);
  tray = new Tray(iconImage);
  updateTrayTooltip();

  tray.on('click', () => {
    focusMainWindow();
  });

  tray.on('double-click', () => {
    focusMainWindow();
  });

  refreshTrayContextMenu();
  return tray;
}

function openFileInfoWindow(payload) {
  latestFileInfoPayload = payload || null;
  const activeTheme = getActiveThemeId();
  const activeBgColor = getActiveThemeBgColor(activeTheme);

  if (fileInfoWindow && !fileInfoWindow.isDestroyed()) {
    try {
      fileInfoWindow.setBackgroundColor?.(activeBgColor);
    } catch {
      // ignore
    }
    if (fileInfoWindow.isMinimized()) {
      fileInfoWindow.restore();
    }
    fileInfoWindow.setAlwaysOnTop(true);
    fileInfoWindow.show();
    fileInfoWindow.moveTop?.();
    fileInfoWindow.focus();

    if (!fileInfoWindow.webContents.isLoading()) {
      fileInfoWindow.webContents.send('idm:theme-updated', activeTheme);
      fileInfoWindow.webContents.send('idm:file-info-payload', latestFileInfoPayload);
    }
    return fileInfoWindow;
  }

  fileInfoWindow = new BrowserWindow({
    width: 540,
    height: 330,
    minWidth: 540,
    minHeight: 330,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    frame: false,
    center: true,
    show: false,
    backgroundColor: activeBgColor,
    title: 'İndirme Dosya Bilgisi - TurboIDM',
    icon: getPlatformWindowIcon(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  fileInfoWindow.once('ready-to-show', () => {
    if (!fileInfoWindow || fileInfoWindow.isDestroyed()) return;
    fileInfoWindow.setAlwaysOnTop(true);
    fileInfoWindow.show();
    fileInfoWindow.moveTop?.();
    fileInfoWindow.focus();
  });

  fileInfoWindow.webContents.on('did-finish-load', () => {
    if (fileInfoWindow && !fileInfoWindow.isDestroyed()) {
      fileInfoWindow.webContents.send('idm:theme-updated', getActiveThemeId());
      if (latestFileInfoPayload) {
        fileInfoWindow.webContents.send('idm:file-info-payload', latestFileInfoPayload);
      }
    }
  });

  fileInfoWindow.on('closed', () => {
    fileInfoWindow = null;
  });

  const devServerUrl = process.env.ELECTRON_START_URL;
  if (devServerUrl) {
    const sep = devServerUrl.includes('?') ? '&' : '?';
    fileInfoWindow.loadURL(
      `${devServerUrl}${sep}mode=file-info&theme=${encodeURIComponent(activeTheme)}`
    );
  } else {
    fileInfoWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), {
      query: { mode: 'file-info', theme: activeTheme },
    });
  }

  return fileInfoWindow;
}

/**
 * Ana pencere tepside gizliyken bile masaüstü sağ alt köşesinde beliren bağımsız,
 * çerçevesiz (460x230px, alwaysOnTop, skipTaskbar) "İndirme Tamamlandı" penceresi açar.
 */
function openCompletionWindow(completedItem) {
  if (!completedItem) return null;
  latestCompletionPayload = completedItem;
  const activeTheme = getActiveThemeId();
  const activeBgColor = getActiveThemeBgColor(activeTheme);

  const winWidth = 460;
  const winHeight = 230;
  let posX;
  let posY;

  try {
    const primaryDisplay = screen.getPrimaryDisplay();
    const workArea = primaryDisplay?.workArea || { x: 0, y: 0, width: 1920, height: 1040 };
    posX = Math.max(workArea.x + 8, workArea.x + workArea.width - winWidth - 16);
    posY = Math.max(workArea.y + 8, workArea.y + workArea.height - winHeight - 16);
  } catch {
    posX = undefined;
    posY = undefined;
  }

  if (completionWindow && !completionWindow.isDestroyed()) {
    try {
      completionWindow.setBackgroundColor?.(activeBgColor);
    } catch {
      // ignore
    }
    if (typeof posX === 'number' && typeof posY === 'number') {
      completionWindow.setPosition(posX, posY, false);
    }
    completionWindow.setAlwaysOnTop(true, 'pop-up-menu');
    completionWindow.showInactive?.() || completionWindow.show();
    completionWindow.moveTop?.();

    if (!completionWindow.webContents.isLoading()) {
      completionWindow.webContents.send('idm:theme-updated', activeTheme);
      completionWindow.webContents.send('idm:completion-payload', latestCompletionPayload);
    }
    return completionWindow;
  }

  completionWindow = new BrowserWindow({
    width: winWidth,
    height: winHeight,
    minWidth: winWidth,
    minHeight: winHeight,
    x: posX,
    y: posY,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    frame: false,
    show: false,
    backgroundColor: activeBgColor,
    title: 'İndirme Tamamlandı - TurboIDM',
    icon: getPlatformWindowIcon(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  completionWindow.once('ready-to-show', () => {
    if (!completionWindow || completionWindow.isDestroyed()) return;
    completionWindow.setAlwaysOnTop(true, 'pop-up-menu');
    if (typeof completionWindow.showInactive === 'function') {
      completionWindow.showInactive();
    } else {
      completionWindow.show();
    }
    completionWindow.moveTop?.();
  });

  completionWindow.webContents.on('did-finish-load', () => {
    if (completionWindow && !completionWindow.isDestroyed()) {
      completionWindow.webContents.send('idm:theme-updated', getActiveThemeId());
      if (latestCompletionPayload) {
        completionWindow.webContents.send('idm:completion-payload', latestCompletionPayload);
      }
    }
  });

  completionWindow.on('closed', () => {
    completionWindow = null;
  });

  const devServerUrl = process.env.ELECTRON_START_URL;
  if (devServerUrl) {
    const sep = devServerUrl.includes('?') ? '&' : '?';
    completionWindow.loadURL(
      `${devServerUrl}${sep}mode=download-complete&theme=${encodeURIComponent(activeTheme)}`
    );
  } else {
    completionWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), {
      query: { mode: 'download-complete', theme: activeTheme },
    });
  }

  return completionWindow;
}

function sendBrowserEnqueueToRenderer(payload) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    pendingBrowserEnqueue = payload;
    return;
  }
  if (mainWindow.webContents.isLoading()) {
    pendingBrowserEnqueue = payload;
    mainWindow.webContents.once('did-finish-load', () => {
      if (pendingBrowserEnqueue && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('idm:browser-enqueue', pendingBrowserEnqueue);
        pendingBrowserEnqueue = null;
      }
    });
  } else {
    mainWindow.webContents.send('idm:browser-enqueue', payload);
  }
}

const HIDDEN_RESOLVER_PARTITION = 'persist:turboidm-hidden-resolver';
const activeHiddenResolvers = new Map();
let hiddenResolverSessionHooksInstalled = false;

function ensureHiddenResolverSessionHooks() {
  if (hiddenResolverSessionHooksInstalled || !session) return null;
  const resolverSession = session.fromPartition(HIDDEN_RESOLVER_PARTITION);
  if (!resolverSession || !resolverSession.webRequest) return null;

  hiddenResolverSessionHooksInstalled = true;

  resolverSession.webRequest.onBeforeSendHeaders(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => {
      const ctx = details.webContentsId ? activeHiddenResolvers.get(details.webContentsId) : null;
      if (ctx) {
        ctx.recordHeaders(details.url, details.requestHeaders, details.referrer, details.resourceType);
      }
      callback({ cancel: false, requestHeaders: details.requestHeaders });
    }
  );

  resolverSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => {
      const ctx = details.webContentsId ? activeHiddenResolvers.get(details.webContentsId) : null;
      if (ctx) {
        ctx.inspectRequestUrl(details.url, details.referrer, details.resourceType);
      }
      callback({ cancel: false });
    }
  );

  return resolverSession;
}

async function resolveMediaWithHiddenBrowser(targetUrl, timeoutMsOrOptions = 25000, requestHeadersArg = {}) {
  const opts =
    timeoutMsOrOptions && typeof timeoutMsOrOptions === 'object'
      ? timeoutMsOrOptions
      : {
          timeoutMs: Number(timeoutMsOrOptions) || 25000,
          requestHeaders: requestHeadersArg || {},
        };

  const timeoutMs = Math.max(8000, Math.min(45000, Number(opts.timeoutMs) || 25000));
  const initialHeaders = opts.requestHeaders && typeof opts.requestHeaders === 'object' ? opts.requestHeaders : {};
  const resolverSession = ensureHiddenResolverSessionHooks();
  if (!resolverSession) {
    throw new Error('Gizli tarayıcı oturumu başlatılamadı.');
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let timeoutHandle = null;
    let domProbeTimer = null;
    let hiddenWin = null;
    let wcId = null;

    const observedHeadersByUrl = new Map();
    const observedHeadersByOrigin = new Map();
    let bestPageTitle = '';
    let latestReferer =
      initialHeaders.Referer || initialHeaders.referer || targetUrl;

    const cleanup = () => {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
      if (domProbeTimer) {
        clearInterval(domProbeTimer);
        domProbeTimer = null;
      }
      if (wcId !== null) {
        activeHiddenResolvers.delete(wcId);
      }
      if (hiddenWin && !hiddenWin.isDestroyed()) {
        try {
          hiddenWin.destroy();
        } catch {
          // ignore
        }
      }
    };

    const finishWithMedia = async (mediaUrl, meta = {}) => {
      if (settled) return;
      settled = true;

      const normalizedMediaUrl = String(mediaUrl || '').trim();
      const mediaOrigin = (() => {
        try {
          return new URL(normalizedMediaUrl).origin;
        } catch {
          return '';
        }
      })();

      const reqMeta =
        observedHeadersByUrl.get(normalizedMediaUrl) ||
        (mediaOrigin ? observedHeadersByOrigin.get(mediaOrigin) : null) ||
        {};

      const effectiveUa =
        reqMeta.userAgent ||
        (hiddenWin && !hiddenWin.isDestroyed() ? hiddenWin.webContents.getUserAgent() : '') ||
        initialHeaders['User-Agent'] ||
        '';
      const effectiveReferer = reqMeta.referer || meta.referer || latestReferer || targetUrl;

      let cookieHeader = '';
      let cookieItems = [];
      try {
        const [mediaCookies, pageCookies] = await Promise.all([
          resolverSession.cookies.get({ url: normalizedMediaUrl }).catch(() => []),
          resolverSession.cookies.get({ url: targetUrl }).catch(() => []),
        ]);
        const mergedMap = new Map();
        for (const c of [...(pageCookies || []), ...(mediaCookies || [])]) {
          if (!c || !c.name) continue;
          const k = `${c.domain || ''}|${c.path || '/'}|${c.name}`;
          if (!mergedMap.has(k)) {
            mergedMap.set(k, c);
          }
        }
        cookieItems = Array.from(mergedMap.values()).map((c) => ({
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path || '/',
          secure: Boolean(c.secure),
          httpOnly: Boolean(c.httpOnly),
          expirationDate: c.expirationDate || null,
        }));
        if (cookieItems.length > 0) {
          cookieHeader = cookieItems.map((c) => `${c.name}=${c.value}`).join('; ');
        }
      } catch {
        // ignore cookie retrieval error
      }

      let resolvedTitle = bestPageTitle;
      if ((!resolvedTitle || isCloudflareOrBotBlockTitle(resolvedTitle)) && hiddenWin && !hiddenWin.isDestroyed()) {
        try {
          const liveTitle = await hiddenWin.webContents.executeJavaScript('document.title', true).catch(() => '');
          if (liveTitle && !isCloudflareOrBotBlockTitle(liveTitle)) {
            resolvedTitle = String(liveTitle).trim();
          }
        } catch {
          // ignore
        }
      }

      cleanup();

      const cleanTitle = sanitizeResolvedEpisodeTitle(resolvedTitle, targetUrl);
      const outHeaders = {
        Referer: effectiveReferer,
      };
      if (effectiveUa) {
        outHeaders['User-Agent'] = effectiveUa;
      }
      if (cookieHeader) {
        outHeaders.Cookie = cookieHeader;
      }
      if (meta.origin || (effectiveReferer && /^https?:/i.test(effectiveReferer))) {
        try {
          outHeaders.Origin = meta.origin || new URL(effectiveReferer).origin;
        } catch {
          // ignore
        }
      }

      resolve({
        url: normalizedMediaUrl,
        mediaUrl: normalizedMediaUrl,
        streamType: meta.streamType || null,
        referer: effectiveReferer,
        userAgent: effectiveUa,
        cookie: cookieHeader,
        cookies: cookieItems,
        headers: outHeaders,
        title: cleanTitle,
        pageUrl: targetUrl,
        frameUrl: meta.frameUrl || effectiveReferer,
        preserveUserAgent: Boolean(effectiveUa),
      });
    };

    const failWithError = (message) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(message));
    };

    try {
      hiddenWin = new BrowserWindow({
        show: false,
        width: 1280,
        height: 800,
        skipTaskbar: true,
        autoHideMenuBar: true,
        webPreferences: {
          session: resolverSession,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          autoplayPolicy: 'no-user-gesture-required',
        },
      });
    } catch (winErr) {
      return reject(winErr);
    }

    wcId = hiddenWin.webContents.id;
    hiddenWin.webContents.setAudioMuted(true);
    hiddenWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

    const handleCandidateUrl = (rawCandidateUrl, referrerUrl = '', meta = {}) => {
      if (settled) return false;
      const cleanUrl = String(rawCandidateUrl || '').trim();
      const matchInfo = isCapturedMediaStreamUrl(cleanUrl);
      if (!matchInfo || !matchInfo.matched) return false;
      finishWithMedia(cleanUrl, {
        referer: referrerUrl || latestReferer,
        streamType: matchInfo.kind,
        ...meta,
      });
      return true;
    };

    activeHiddenResolvers.set(wcId, {
      window: hiddenWin,
      recordHeaders: (reqUrl, headersObj = {}, referrerUrl = '') => {
        if (settled || !reqUrl) return;
        const lowerHeaders = {};
        for (const [k, v] of Object.entries(headersObj || {})) {
          if (k && v) lowerHeaders[k.toLowerCase()] = String(v);
        }
        const entry = {
          referer: lowerHeaders.referer || referrerUrl || '',
          userAgent: lowerHeaders['user-agent'] || '',
          origin: lowerHeaders.origin || '',
        };
        if (entry.referer) {
          latestReferer = entry.referer;
        }
        observedHeadersByUrl.set(reqUrl, entry);
        try {
          const origin = new URL(reqUrl).origin;
          observedHeadersByOrigin.set(origin, entry);
        } catch {
          // ignore
        }
        if (isCapturedMediaStreamUrl(reqUrl)?.matched) {
          handleCandidateUrl(reqUrl, entry.referer, { origin: entry.origin });
        }
      },
      inspectRequestUrl: (reqUrl, referrerUrl = '') => {
        if (settled || !reqUrl) return;
        if (isCapturedMediaStreamUrl(reqUrl)?.matched) {
          handleCandidateUrl(reqUrl, referrerUrl);
        }
      },
      abort: () => failWithError('Gizli tarayıcı çözümlemesi uygulama kapanırken durduruldu.'),
    });

    const probeDomScript = `(() => {
      try {
        const title = String(document.title || '').trim();
        const candidates = [];
        const pushIf = (v) => {
          if (v && typeof v === 'string' && v.trim()) candidates.push(v.trim());
        };
        document.querySelectorAll('video, video source, source').forEach((el) => {
          pushIf(el.currentSrc);
          pushIf(el.src);
          pushIf(el.getAttribute && (el.getAttribute('data-src') || el.getAttribute('data-url')));
        });
        document.querySelectorAll('iframe[data-src], iframe[data-lazy-src], iframe[data-url]').forEach((ifr) => {
          const lazy = ifr.getAttribute('data-src') || ifr.getAttribute('data-lazy-src') || ifr.getAttribute('data-url');
          if (lazy && (!ifr.getAttribute('src') || ifr.getAttribute('src') === 'about:blank')) {
            ifr.setAttribute('src', lazy);
          }
        });
        const playSelectors = [
          'button[class*="play" i]',
          'div[class*="play" i]',
          '.vjs-big-play-button',
          '.jw-icon-display',
          '.plyr__control--overlaid',
          '[aria-label*="play" i]',
          '[aria-label*="oynat" i]',
          'video'
        ];
        for (const sel of playSelectors) {
          const els = document.querySelectorAll(sel);
          for (let i = 0; i < Math.min(els.length, 3); i++) {
            const el = els[i];
            if (!el.dataset.__tidmClicked) {
              el.dataset.__tidmClicked = '1';
              try { el.click(); } catch {}
              try { if (typeof el.play === 'function') el.play().catch(() => {}); } catch {}
            }
          }
        }
        return { title, candidates, href: location.href };
      } catch {
        return null;
      }
    })()`;

    const probeDomForLazyPlayer = async () => {
      if (settled || !hiddenWin || hiddenWin.isDestroyed()) return;
      try {
        const frames = hiddenWin.webContents.mainFrame?.framesInSubtree || [
          hiddenWin.webContents.mainFrame,
        ];
        for (const frame of frames) {
          if (settled || !frame || frame.isDestroyed?.()) continue;
          const result = await frame.executeJavaScript(probeDomScript, true).catch(() => null);
          if (result && !settled) {
            if (
              frame === hiddenWin.webContents.mainFrame &&
              result.title &&
              !isCloudflareOrBotBlockTitle(result.title)
            ) {
              bestPageTitle = result.title;
            }
            if (Array.isArray(result.candidates)) {
              for (const c of result.candidates) {
                if (handleCandidateUrl(c, result.href || latestReferer)) {
                  return;
                }
              }
            }
          }
        }
      } catch {
        // sayfa henüz geçiş aşamasında olabilir
      }
    };

    hiddenWin.webContents.on('page-title-updated', (_evt, title) => {
      if (title && !isCloudflareOrBotBlockTitle(title)) {
        bestPageTitle = String(title).trim();
      }
    });

    hiddenWin.webContents.on('did-finish-load', () => {
      probeDomForLazyPlayer();
    });

    hiddenWin.webContents.on('did-frame-finish-load', () => {
      probeDomForLazyPlayer();
    });

    hiddenWin.on('closed', () => {
      if (!settled) {
        failWithError('Gizli çözümleyici penceresi beklenmedik şekilde kapatıldı.');
      }
    });

    timeoutHandle = setTimeout(() => {
      failWithError('Gizli tarayıcı çözümleyici zaman aşımına uğradı: medya akışı yakalanamadı.');
    }, timeoutMs);

    domProbeTimer = setInterval(() => {
      probeDomForLazyPlayer();
    }, 1200);

    const loadOpts = {};
    const extraLoadHeaders = [];
    if (initialHeaders.Referer || initialHeaders.referer) {
      loadOpts.httpReferrer = initialHeaders.Referer || initialHeaders.referer;
    }
    if (initialHeaders['User-Agent']) {
      loadOpts.userAgent = initialHeaders['User-Agent'];
    }
    if (initialHeaders.Cookie) {
      extraLoadHeaders.push(`Cookie: ${initialHeaders.Cookie}`);
    }
    if (extraLoadHeaders.length > 0) {
      loadOpts.extraHeaders = extraLoadHeaders.join('\n');
    }

    hiddenWin.loadURL(targetUrl, loadOpts).catch((loadErr) => {
      // Cloudflare challenge yönlendirmeleri ERR_ABORTED tetikleyebilir; hemen iptal etme
      const msg = String(loadErr?.message || '');
      if (!settled && !/ERR_ABORTED/i.test(msg) && /ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_REFUSED|ERR_INVALID_URL/i.test(msg)) {
        failWithError(`Sayfa yüklenemedi: ${msg}`);
      }
    });
  });
}

function initEngine() {
  const storageDir = path.join(app.getPath('userData'), 'idm-data');
  const defaultDownloadDir = app.getPath('downloads');
  const binDir = path.join(app.getPath('userData'), 'bin');
  fs.mkdirSync(defaultDownloadDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  engine = new DownloadEngine({
    storageDir,
    defaultDownloadDir,
    binDir,
    hiddenBrowserResolver: resolveMediaWithHiddenBrowser,
  });

  // Başlangıçta yt-dlp ve ffmpeg sağlık kontrolü yap (eksikse arka planda hazırla)
  engine
    .checkStreamHealth({ autoDownload: true })
    .then((health) => {
      console.log('[StreamEngine] İkili sağlık durumu:', JSON.stringify(health));
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('idm:stream-health', health);
      }
    })
    .catch((err) => {
      console.error('[StreamEngine] Sağlık kontrolü hatası:', err.message);
    });

  engine.on('updated', (item) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('idm:download-updated', item);
    }
  });

  engine.on('removed', (id) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('idm:download-removed', id);
    }
  });

  engine.on('completed', (item) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('idm:download-completed', item);
    }
    if (engine.getSettings().showCompletionNotice !== false) {
      openCompletionWindow(item);
    }
  });

  engine.on('settings', (updatedSettings) => {
    refreshTrayContextMenu();
    const activeTheme = normalizeThemeId(updatedSettings?.theme, 'neon');
    const activeBgColor = getActiveThemeBgColor(activeTheme);
    for (const win of [mainWindow, fileInfoWindow, completionWindow]) {
      if (win && !win.isDestroyed()) {
        try {
          win.setBackgroundColor?.(activeBgColor);
        } catch {
          // ignore
        }
        win.webContents.send('idm:settings-updated', updatedSettings);
        win.webContents.send('idm:theme-updated', activeTheme);
      }
    }
  });

  engine.on('refresh-state', (refreshState) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('idm:refresh-state', refreshState);
    }
  });

  engine.on('category-settings', (catSettings) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('idm:category-settings-updated', catSettings);
    }
    if (fileInfoWindow && !fileInfoWindow.isDestroyed()) {
      fileInfoWindow.webContents.send('idm:category-settings-updated', catSettings);
    }
  });

  engine.on('scheduler-settings', (schedSettings) => {
    updateTrayTooltip();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('idm:scheduler-settings-updated', schedSettings);
    }
  });

  engine.on('queue-shutdown-triggered', () => {
    console.log('[QueueManager] Kuyruk tamamlandı -> Sistem kapatma komutu (30 sn) tetiklendi.');
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('idm:shutdown-scheduled', { delaySeconds: 30 });
    }
    triggerSystemShutdown(30);
  });
}

async function initBrowserBridge() {
  bridgeServer = new BrowserBridgeServer({
    version: app.getVersion() || '1.0.0',
    getSettings: () => engine.getSettings(),
    getPendingRefreshTaskId: () => engine.getPendingRefreshTaskId(),
    onRefreshAddress: async (taskId, payload) => {
      const resumed = await engine.completeRefreshAddress(payload, taskId);
      if (!resumed) return null;
      return { downloadId: resumed.id };
    },
    onEnqueue: async (payload) => {
      const settings = engine.getSettings();

      if (settings.autoStartFromBrowser || payload.forceAutoStart) {
        if (!payload.forceAutoStart) {
          const dupInfo = engine.checkDuplicateDownload({
            url: payload.url,
            customFileName: payload.filename || undefined,
            streamType: payload.streamType || undefined,
          });
          // Mükerrer dosya tespit edilirse sessizce (1) kopyası indirmek yerine onay penceresini aç
          if (dupInfo.isDuplicate) {
            openFileInfoWindow({ ...payload, duplicateInfo: dupInfo });
            return { mode: 'duplicate-prompt-opened' };
          }
        }

        const item = await engine.addDownload({
          url: payload.url,
          pageUrl: payload.pageUrl || undefined,
          partsCount: settings.defaultParts,
          connections: settings.defaultParts,
          customFileName: payload.filename || undefined,
          referrer: payload.referrer || undefined,
          userAgent: payload.userAgent || undefined,
          cookies: payload.cookies || undefined,
          streamType: payload.streamType || undefined,
          headers: payload.headers || undefined,
          startLater: Boolean(payload.startLater),
        });
        return { mode: 'auto-started', downloadId: item.id };
      }

      // Ana pencereyi sistem tepsisinde tutarak 540x330 kompakt 'İndirme Dosya Bilgisi' penceresini aç
      openFileInfoWindow(payload);
      return { mode: 'file-info-opened' };
    },
  });

  try {
    const boundPort = await bridgeServer.start();
    console.log(`[BrowserBridge] Chrome entegrasyon sunucusu aktif: http://127.0.0.1:${boundPort}`);
  } catch (err) {
    console.error('[BrowserBridge] Yerel sunucu başlatılamadı:', err.message);
  }
}

function registerIpcHandlers() {
  ipcMain.handle('idm:get-downloads', () => engine.getDownloads());

  ipcMain.handle('idm:probe-url', async (_event, payloadOrUrl) => {
    if (typeof payloadOrUrl === 'string') {
      return engine.probeUrl(payloadOrUrl);
    }
    const { url, headers } = payloadOrUrl || {};
    return engine.probeUrl(url, headers || {});
  });

  ipcMain.handle('idm:probe-playlist', async (_event, payloadOrUrl) => {
    if (typeof payloadOrUrl === 'string') {
      return engine.probePlaylist(payloadOrUrl);
    }
    const { url, headers, options } = payloadOrUrl || {};
    return engine.probePlaylist(url, headers || {}, options || {});
  });

  ipcMain.handle('idm:check-duplicate', (_event, payload) => {
    return engine.checkDuplicateDownload(payload || {});
  });

  ipcMain.handle('idm:add-download', async (_event, payload) => {
    return engine.addDownload(payload);
  });

  ipcMain.handle('idm:enqueue-batch-downloads', async (_event, payload) => {
    if (Array.isArray(payload)) {
      return engine.enqueueBatchDownloads(payload, {});
    }
    const { items, options } = payload || {};
    return engine.enqueueBatchDownloads(items || [], options || {});
  });

  ipcMain.handle('idm:enqueue-playlist-downloads', async (_event, payload) => {
    return engine.enqueuePlaylistDownloads(payload || {});
  });

  ipcMain.handle('idm:pause-download', async (_event, id) => {
    return engine.pauseDownload(id);
  });

  ipcMain.handle('idm:resume-download', async (_event, id) => {
    return engine.resumeDownload(id);
  });

  ipcMain.handle('idm:pause-all-downloads', async () => {
    return engine.pauseAllDownloads();
  });

  ipcMain.handle('idm:resume-all-downloads', async () => {
    return engine.resumeAllDownloads();
  });

  ipcMain.handle('idm:cancel-download', async (_event, id) => {
    return engine.cancelDownload(id);
  });

  ipcMain.handle('idm:remove-download', async (_event, payloadOrId) => {
    if (typeof payloadOrId === 'string') {
      return engine.removeDownload(payloadOrId, false);
    }
    const { id, deleteDiskFile } = payloadOrId || {};
    return engine.removeDownload(id, Boolean(deleteDiskFile));
  });

  ipcMain.handle('idm:clear-completed-downloads', () => {
    return engine.clearCompletedDownloads();
  });

  ipcMain.handle('idm:clear-failed-downloads', () => {
    return engine.clearFailedDownloads();
  });

  ipcMain.handle('idm:move-queue-item', (_event, { id, direction }) => {
    return engine.moveQueueItem(id, direction === 'down' ? 'down' : 'up');
  });

  ipcMain.handle('idm:start-now-download', async (_event, id) => {
    return engine.startNowDownload(id);
  });

  ipcMain.handle('idm:refresh-download-address', async (_event, id) => {
    const state = await engine.beginRefreshAddress(id);
    if (state?.targetPageUrl) {
      await shell.openExternal(state.targetPageUrl).catch((err) => {
        console.error('[RefreshAddress] Kaynak sayfa tarayıcıda açılamadı:', err.message);
      });
    }
    return state;
  });

  ipcMain.handle('idm:cancel-refresh-address', () => {
    return engine.cancelRefreshAddress();
  });

  ipcMain.handle('idm:get-refresh-state', () => {
    return engine.getRefreshState();
  });

  ipcMain.handle('idm:cancel-system-shutdown', () => {
    cancelScheduledSystemShutdown();
    return true;
  });

  ipcMain.handle('idm:prepare-chrome-extension-setup', () => {
    const extDir = resolveChromeExtensionDir();
    const crxPath = resolveExtensionCrxPath();
    const exists = Boolean(extDir && fs.existsSync(path.join(extDir, 'manifest.json')));
    if (exists) {
      try {
        clipboard.writeText(extDir);
      } catch {
        // ignore clipboard errors
      }
    }
    const legacyCleaned = cleanupLockedCrxRegistryKeys();
    return {
      ok: exists,
      path: extDir || '',
      crxPath: crxPath && fs.existsSync(crxPath) ? crxPath : '',
      extensionId: extensionMeta.extensionId || 'plcgppilhhehkdhoblacedmgjgpmcnmo',
      version: extensionMeta.version || '1.1.0',
      copiedToClipboard: exists,
      legacyCleaned,
      error: exists ? null : 'Chrome eklenti klasörü (manifest.json) bulunamadı.',
    };
  });

  ipcMain.handle('idm:open-chrome-extension-folder', async () => {
    const extDir = resolveChromeExtensionDir();
    if (!extDir || !fs.existsSync(path.join(extDir, 'manifest.json'))) {
      return {
        ok: false,
        path: extDir || '',
        error: 'Chrome eklenti klasörü (manifest.json) bulunamadı.',
      };
    }
    try {
      clipboard.writeText(extDir);
    } catch {
      // ignore clipboard errors
    }
    const openErr = await shell.openPath(extDir);
    return {
      ok: !openErr,
      path: extDir,
      copiedToClipboard: true,
      error: openErr || null,
    };
  });

  ipcMain.handle('idm:open-browser-extensions-page', () => {
    const extDir = resolveChromeExtensionDir();
    if (extDir && fs.existsSync(path.join(extDir, 'manifest.json'))) {
      try {
        clipboard.writeText(extDir);
      } catch {
        // ignore
      }
    }
    return launchBrowserExtensionsPage();
  });

  ipcMain.handle('idm:open-readme-guide', async () => {
    const guidePath = resolveReadmeGuidePath();
    if (!guidePath || !fs.existsSync(guidePath)) {
      return { ok: false, path: guidePath || '', error: 'BENI-OKU rehber dosyası bulunamadı.' };
    }
    const openErr = await shell.openPath(guidePath);
    return { ok: !openErr, path: guidePath, error: openErr || null };
  });

  ipcMain.handle('idm:get-settings', () => ({
    ...engine.getSettings(),
    bridgePort: bridgeServer?.port || null,
    streamHealth: engine.getStreamHealth(),
  }));

  ipcMain.handle('idm:set-show-completion-notice', (_event, value) => {
    const nextVal = Boolean(value);
    return engine.updateSettings({ showCompletionNotice: nextVal });
  });

  ipcMain.handle('idm:get-category-settings', () => {
    return engine.getCategorySettings();
  });

  ipcMain.handle('idm:update-category-path', (_event, payload) => {
    const { category, path: customPath } = payload || {};
    return engine.updateCategoryPath(category, customPath);
  });

  ipcMain.handle('idm:get-scheduler-settings', () => {
    return engine.getSchedulerSettings();
  });

  ipcMain.handle('idm:update-scheduler-settings', (_event, partial) => {
    const updated = engine.updateSchedulerSettings(partial || {});
    updateTrayTooltip();
    return updated;
  });

  ipcMain.handle('idm:check-stream-health', async () => {
    return engine.checkStreamHealth({ autoDownload: true });
  });

  ipcMain.handle('idm:update-settings', (_event, partial) => {
    const safePartial = {};
    if (partial && typeof partial === 'object') {
      if (typeof partial.defaultParts === 'number') {
        safePartial.defaultParts = Math.max(1, Math.min(32, Math.floor(partial.defaultParts)));
      }
      if (typeof partial.maxConcurrentDownloads === 'number') {
        safePartial.maxConcurrentDownloads = Math.max(
          1,
          Math.min(5, Math.floor(partial.maxConcurrentDownloads))
        );
      }
      if (typeof partial.speedLimitMBps === 'number') {
        safePartial.speedLimitMBps = partial.speedLimitMBps > 0 ? partial.speedLimitMBps : 0;
      }
      if (typeof partial.shutdownOnComplete === 'boolean') {
        safePartial.shutdownOnComplete = partial.shutdownOnComplete;
      }
      if (typeof partial.downloadDir === 'string' && partial.downloadDir.trim()) {
        safePartial.downloadDir = partial.downloadDir.trim();
      }
      if (typeof partial.autoStartFromBrowser === 'boolean') {
        safePartial.autoStartFromBrowser = partial.autoStartFromBrowser;
      }
      if (typeof partial.useBrowserCookies === 'boolean') {
        safePartial.useBrowserCookies = partial.useBrowserCookies;
      }
      if (typeof partial.showCompletionNotice === 'boolean') {
        safePartial.showCompletionNotice = partial.showCompletionNotice;
      }
      if (typeof partial.openAtLogin === 'boolean') {
        safePartial.openAtLogin = partial.openAtLogin;
        applyLoginItemSettings(partial.openAtLogin);
      }
      if (typeof partial.hasSeenExtensionSetup === 'boolean') {
        safePartial.hasSeenExtensionSetup = partial.hasSeenExtensionSetup;
      }
      if (typeof partial.theme === 'string' && partial.theme.trim()) {
        safePartial.theme = normalizeThemeId(partial.theme);
      }
    }
    return {
      ...engine.updateSettings(safePartial),
      bridgePort: bridgeServer?.port || null,
    };
  });

  ipcMain.handle('idm:get-file-info-payload', () => latestFileInfoPayload);

  ipcMain.handle('idm:get-completion-payload', () => latestCompletionPayload);

  ipcMain.handle('idm:close-current-window', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed() && win !== mainWindow) {
      win.close();
      return true;
    }
    return false;
  });

  ipcMain.handle('idm:select-folder', async (event, options) => {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    const defaultDir =
      (options && typeof options.defaultPath === 'string' && options.defaultPath.trim()) ||
      engine.getSettings().downloadDir;
    const res = await dialog.showOpenDialog(ownerWindow, {
      title: 'İndirme Klasörünü Seçin',
      defaultPath: defaultDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths.length) return null;
    const chosen = res.filePaths[0];
    if (!options || options.persistDefault !== false) {
      engine.updateSettings({ downloadDir: chosen });
    }
    return chosen;
  });

  ipcMain.handle('idm:open-item-folder', async (_event, filePath) => {
    if (filePath && fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
      return true;
    }
    if (filePath) {
      const dir = path.dirname(filePath);
      if (fs.existsSync(dir)) {
        await shell.openPath(dir);
        return true;
      }
    }
    return false;
  });

  ipcMain.handle('idm:open-file', async (_event, filePath) => {
    if (filePath && fs.existsSync(filePath)) {
      await shell.openPath(filePath);
      return true;
    }
    return false;
  });

  ipcMain.handle('idm:open-external-url', async (_event, rawUrl) => {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return false;
      }
      await shell.openExternal(parsed.toString());
      return true;
    } catch {
      return false;
    }
  });
}

function createWindow({ hidden = false } = {}) {
  const winIconPath = resolveWindowsIconIcoPath();
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 780,
    minWidth: 960,
    minHeight: 620,
    show: !hidden,
    skipTaskbar: Boolean(hidden),
    backgroundColor: '#090D16',
    title: 'TurboIDM - Internet Download Manager',
    icon: getPlatformWindowIcon(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (process.platform === 'win32' && winIconPath && fs.existsSync(winIconPath)) {
    mainWindow.setIcon(winIconPath);
  } else if (typeof mainWindow.setIcon === 'function') {
    mainWindow.setIcon(createWindowIconNativeImage(nativeImage));
  }

  if (hidden) {
    mainWindow.hide();
  }

  // Kapatma (X) butonuna basıldığında balon/masaüstü bildirimi çıkarmadan sessizce sistem tepsisine küçült
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  const devServerUrl = process.env.ELECTRON_START_URL;
  if (devServerUrl) {
    mainWindow.loadURL(devServerUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }
}

// Tek Örnek Kilidi: İkinci kez açılmaya çalışılırsa yeni örnek başlatma, mevcut pencereyi tepsiden öne getir
const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  isQuitting = true;
  cleanupCompleted = true;
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    if (!Array.isArray(commandLine) || !commandLine.includes('--hidden')) {
      focusMainWindow();
    }
  });

  app.whenReady().then(async () => {
    if (process.platform === 'win32') {
      app.setAppUserModelId('com.mufusa.turboidm');
    } else if (process.platform === 'darwin' && app.dock?.setIcon) {
      try {
        app.dock.setIcon(createWindowIconNativeImage(nativeImage));
      } catch {
        // ignore
      }
    }

    initEngine();
    if (engine.getSettings().openAtLogin) {
      applyLoginItemSettings(true);
    }
    cleanupLockedCrxRegistryKeys();
    registerIpcHandlers();
    createSystemTray();
    createWindow({ hidden: isLaunchedHidden() });
    await initBrowserBridge();

    app.on('activate', () => {
      focusMainWindow();
    });
  });

  app.on('before-quit', async (event) => {
    isQuitting = true;
    if (pendingShutdownTimer) {
      clearTimeout(pendingShutdownTimer);
      pendingShutdownTimer = null;
    }
    if (!cleanupCompleted && (engine || bridgeServer || tray || activeHiddenResolvers.size > 0)) {
      event.preventDefault();
      cleanupCompleted = true;
      for (const ctx of activeHiddenResolvers.values()) {
        try {
          ctx.abort();
        } catch {
          // ignore
        }
      }
      if (bridgeServer) {
        await bridgeServer.stop().catch(() => {});
      }
      if (engine) {
        await engine.shutdown().catch(() => {});
      }
      if (fileInfoWindow && !fileInfoWindow.isDestroyed()) {
        fileInfoWindow.destroy();
        fileInfoWindow = null;
      }
      if (completionWindow && !completionWindow.isDestroyed()) {
        completionWindow.destroy();
        completionWindow = null;
      }
      if (tray && !tray.isDestroyed?.()) {
        tray.destroy();
        tray = null;
      }
      app.quit();
    }
  });

  // Tepsi aktifken tüm pencereler gizlendiğinde / kapandığında arka planda çalışmaya devam et
  app.on('window-all-closed', () => {
    if (isQuitting && process.platform !== 'darwin') {
      app.quit();
    }
  });
}
