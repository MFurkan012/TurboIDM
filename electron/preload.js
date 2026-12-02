const { contextBridge, ipcRenderer } = require('electron');

/**
 * Güvenli IPC Köprüsü (contextIsolation: true, nodeIntegration: false)
 * Renderer süreci yalnızca burada tanımlanan kontrollü API metodlarına erişebilir.
 */
contextBridge.exposeInMainWorld('idmApi', {
  getDownloads: () => ipcRenderer.invoke('idm:get-downloads'),
  probeUrl: (payloadOrUrl) => ipcRenderer.invoke('idm:probe-url', payloadOrUrl),
  probePlaylist: (payloadOrUrl) => ipcRenderer.invoke('idm:probe-playlist', payloadOrUrl),
  checkDuplicate: (payload) => ipcRenderer.invoke('idm:check-duplicate', payload),
  addDownload: (payload) => ipcRenderer.invoke('idm:add-download', payload),
  enqueueBatchDownloads: (items, options = {}) =>
    ipcRenderer.invoke('idm:enqueue-batch-downloads', { items, options }),
  enqueuePlaylistDownloads: (payload) =>
    ipcRenderer.invoke('idm:enqueue-playlist-downloads', payload),
  pauseDownload: (id) => ipcRenderer.invoke('idm:pause-download', id),
  resumeDownload: (id) => ipcRenderer.invoke('idm:resume-download', id),
  pauseAllDownloads: () => ipcRenderer.invoke('idm:pause-all-downloads'),
  resumeAllDownloads: () => ipcRenderer.invoke('idm:resume-all-downloads'),
  cancelDownload: (id) => ipcRenderer.invoke('idm:cancel-download', id),
  removeDownload: (id, deleteDiskFile = false) =>
    ipcRenderer.invoke('idm:remove-download', { id, deleteDiskFile }),
  clearCompletedDownloads: () => ipcRenderer.invoke('idm:clear-completed-downloads'),
  clearFailedDownloads: () => ipcRenderer.invoke('idm:clear-failed-downloads'),
  moveQueueItem: (id, direction) => ipcRenderer.invoke('idm:move-queue-item', { id, direction }),
  startNowDownload: (id) => ipcRenderer.invoke('idm:start-now-download', id),
  refreshDownloadAddress: (id) => ipcRenderer.invoke('idm:refresh-download-address', id),
  cancelRefreshAddress: () => ipcRenderer.invoke('idm:cancel-refresh-address'),
  getRefreshState: () => ipcRenderer.invoke('idm:get-refresh-state'),
  cancelSystemShutdown: () => ipcRenderer.invoke('idm:cancel-system-shutdown'),
  prepareChromeExtensionSetup: () => ipcRenderer.invoke('idm:prepare-chrome-extension-setup'),
  openChromeExtensionFolder: () => ipcRenderer.invoke('idm:open-chrome-extension-folder'),
  openBrowserExtensionsPage: () => ipcRenderer.invoke('idm:open-browser-extensions-page'),
  openReadmeGuide: () => ipcRenderer.invoke('idm:open-readme-guide'),

  getSettings: () => ipcRenderer.invoke('idm:get-settings'),
  updateSettings: (partial) => ipcRenderer.invoke('idm:update-settings', partial),
  setShowCompletionNotice: (value) => ipcRenderer.invoke('idm:set-show-completion-notice', value),
  getCategorySettings: () => ipcRenderer.invoke('idm:get-category-settings'),
  updateCategoryPath: (category, customPath) =>
    ipcRenderer.invoke('idm:update-category-path', { category, path: customPath }),
  getSchedulerSettings: () => ipcRenderer.invoke('idm:get-scheduler-settings'),
  updateSchedulerSettings: (partial) =>
    ipcRenderer.invoke('idm:update-scheduler-settings', partial),
  checkStreamHealth: () => ipcRenderer.invoke('idm:check-stream-health'),
  selectFolder: (options) => ipcRenderer.invoke('idm:select-folder', options),
  getFileInfoPayload: () => ipcRenderer.invoke('idm:get-file-info-payload'),
  getCompletionPayload: () => ipcRenderer.invoke('idm:get-completion-payload'),
  closeCurrentWindow: () => ipcRenderer.invoke('idm:close-current-window'),
  openItemFolder: (filePath) => ipcRenderer.invoke('idm:open-item-folder', filePath),
  openFile: (filePath) => ipcRenderer.invoke('idm:open-file', filePath),
  openExternalUrl: (targetUrl) => ipcRenderer.invoke('idm:open-external-url', targetUrl),

  onDownloadUpdated: (callback) => {
    const handler = (_event, item) => callback(item);
    ipcRenderer.on('idm:download-updated', handler);
    return () => ipcRenderer.removeListener('idm:download-updated', handler);
  },

  onDownloadRemoved: (callback) => {
    const handler = (_event, id) => callback(id);
    ipcRenderer.on('idm:download-removed', handler);
    return () => ipcRenderer.removeListener('idm:download-removed', handler);
  },

  onDownloadCompleted: (callback) => {
    const handler = (_event, item) => callback(item);
    ipcRenderer.on('idm:download-completed', handler);
    return () => ipcRenderer.removeListener('idm:download-completed', handler);
  },

  onBrowserEnqueue: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('idm:browser-enqueue', handler);
    return () => ipcRenderer.removeListener('idm:browser-enqueue', handler);
  },

  onStreamHealth: (callback) => {
    const handler = (_event, health) => callback(health);
    ipcRenderer.on('idm:stream-health', handler);
    return () => ipcRenderer.removeListener('idm:stream-health', handler);
  },

  onSettingsUpdated: (callback) => {
    const handler = (_event, settings) => callback(settings);
    ipcRenderer.on('idm:settings-updated', handler);
    return () => ipcRenderer.removeListener('idm:settings-updated', handler);
  },

  onThemeUpdated: (callback) => {
    const handler = (_event, theme) => callback(theme);
    ipcRenderer.on('idm:theme-updated', handler);
    return () => ipcRenderer.removeListener('idm:theme-updated', handler);
  },

  onShutdownScheduled: (callback) => {
    const handler = (_event, info) => callback(info);
    ipcRenderer.on('idm:shutdown-scheduled', handler);
    return () => ipcRenderer.removeListener('idm:shutdown-scheduled', handler);
  },

  onOpenNewUrlModal: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('idm:open-new-url-modal', handler);
    return () => ipcRenderer.removeListener('idm:open-new-url-modal', handler);
  },

  onFileInfoPayload: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('idm:file-info-payload', handler);
    return () => ipcRenderer.removeListener('idm:file-info-payload', handler);
  },

  onCompletionPayload: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('idm:completion-payload', handler);
    return () => ipcRenderer.removeListener('idm:completion-payload', handler);
  },

  onRefreshState: (callback) => {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('idm:refresh-state', handler);
    return () => ipcRenderer.removeListener('idm:refresh-state', handler);
  },

  onCategorySettingsUpdated: (callback) => {
    const handler = (_event, catSettings) => callback(catSettings);
    ipcRenderer.on('idm:category-settings-updated', handler);
    return () => ipcRenderer.removeListener('idm:category-settings-updated', handler);
  },

  onSchedulerSettingsUpdated: (callback) => {
    const handler = (_event, schedSettings) => callback(schedSettings);
    ipcRenderer.on('idm:scheduler-settings-updated', handler);
    return () => ipcRenderer.removeListener('idm:scheduler-settings-updated', handler);
  },
});
