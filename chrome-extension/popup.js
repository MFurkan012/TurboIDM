const statusBadge = document.getElementById('statusBadge');
const statusText = document.getElementById('statusText');
const portInfoText = document.getElementById('portInfoText');
const refreshBtn = document.getElementById('refreshBtn');
const autoCaptureToggle = document.getElementById('autoCaptureToggle');
const mediaCountPill = document.getElementById('mediaCountPill');
const clearMediaBtn = document.getElementById('clearMediaBtn');
const mediaListContainer = document.getElementById('mediaListContainer');
const seqDetectedPill = document.getElementById('seqDetectedPill');
const seqTemplateInput = document.getElementById('seqTemplateInput');
const seqStartInput = document.getElementById('seqStartInput');
const seqEndInput = document.getElementById('seqEndInput');
const seqWaitInput = document.getElementById('seqWaitInput');
const seqStartBtn = document.getElementById('seqStartBtn');
const seqStopBtn = document.getElementById('seqStopBtn');
const seqProgressBox = document.getElementById('seqProgressBox');
const seqProgressBarFill = document.getElementById('seqProgressBarFill');
const seqStatusMsg = document.getElementById('seqStatusMsg');
const seqCounterText = document.getElementById('seqCounterText');

let currentTabId = null;
let currentActiveTab = null;
let cachedNetworkItems = [];
let cachedDomPlayerItems = [];
let detectedPadLength = 1;
const sentMediaIds = new Set();

function detectSupportedVideoPage(rawUrl) {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const host = u.hostname.toLowerCase();
    const pathLower = u.pathname.toLowerCase();

    if (
      (host === 'youtube.com' || host.endsWith('.youtube.com')) &&
      (pathLower.startsWith('/watch') || pathLower.startsWith('/shorts'))
    ) {
      return { platform: 'YouTube', badge: 'YT-DLP', streamType: 'YOUTUBE' };
    }

    if ((host === 'youtu.be' || host.endsWith('.youtu.be')) && u.pathname.length > 1) {
      return { platform: 'YouTube', badge: 'YT-DLP', streamType: 'YOUTUBE' };
    }

    if (
      (host === 'dailymotion.com' || host.endsWith('.dailymotion.com')) &&
      pathLower.startsWith('/video')
    ) {
      return { platform: 'Dailymotion', badge: 'YT-DLP', streamType: 'HLS' };
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}

function renderConnectionState(connected, info) {
  if (connected) {
    statusBadge.className = 'status-badge online';
    statusText.textContent = 'Bağlı';
    portInfoText.textContent = `127.0.0.1:${info?.port || 17890} (v${info?.version || '1.0.0'})`;
  } else {
    statusBadge.className = 'status-badge offline';
    statusText.textContent = 'Kapalı';
    portInfoText.textContent = 'TurboIDM açık değil (Normal Chrome indirmesi aktif)';
  }
}

function checkStatus() {
  statusText.textContent = 'Kontrol ediliyor...';
  chrome.runtime.sendMessage({ type: 'CHECK_STATUS' }, (response) => {
    if (chrome.runtime.lastError || !response) {
      renderConnectionState(false, null);
      return;
    }
    renderConnectionState(Boolean(response.connected), response.info);
  });
}

function formatSizeMB(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return null;
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(2)} MB`;
}

function summarizeUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const shortPath = u.pathname.length > 36 ? `...${u.pathname.slice(-33)}` : u.pathname;
    return `${u.hostname}${shortPath}`;
  } catch {
    return (rawUrl || '').slice(0, 45);
  }
}

function getBadgeInfo(typeStr) {
  const upper = (typeStr || '').toUpperCase();
  if (upper.includes('OYNATICI')) {
    return { label: 'OYNATICI (yt-dlp)', cls: 'hls' };
  }
  if (upper.includes('HLS') || upper.includes('M3U8') || upper.includes('AKIŞ')) {
    return { label: upper.includes('AKIŞ') ? 'AKIŞ' : 'HLS', cls: 'hls' };
  }
  if (upper.includes('DASH') || upper.includes('MPD')) {
    return { label: 'DASH', cls: 'hls' };
  }
  if (upper.includes('WEBM')) {
    return { label: 'WEBM', cls: 'mp4' };
  }
  return { label: 'MP4', cls: 'mp4' };
}

function createDirectPageVideoCard(tab, pageVideoMeta) {
  const pageKey = `page_video_${tab.url}`;
  const card = document.createElement('div');
  card.className = 'media-item';
  card.style.borderColor = 'rgba(59, 130, 246, 0.45)';
  card.style.background = 'linear-gradient(135deg, rgba(30, 58, 138, 0.28), rgba(15, 23, 42, 0.95))';

  const infoDiv = document.createElement('div');
  infoDiv.className = 'media-info';

  const topRow = document.createElement('div');
  topRow.className = 'media-top';

  const badge = document.createElement('span');
  badge.className = 'type-badge hls';
  badge.textContent = pageVideoMeta.badge;

  const titleSpan = document.createElement('span');
  titleSpan.className = 'media-name';
  titleSpan.textContent = 'Bu Sayfadaki Videoyu İndir (yt-dlp)';
  titleSpan.title = tab.title || tab.url;

  topRow.appendChild(badge);
  topRow.appendChild(titleSpan);

  const metaRow = document.createElement('div');
  metaRow.className = 'media-meta';

  const platformSpan = document.createElement('span');
  platformSpan.className = 'media-size';
  platformSpan.textContent = pageVideoMeta.platform;
  metaRow.appendChild(platformSpan);

  const pageTitleSpan = document.createElement('span');
  const cleanTitle = (tab.title || '').replace(/\s*-\s*(YouTube|Dailymotion)\s*$/i, '').trim();
  pageTitleSpan.textContent = cleanTitle || summarizeUrl(tab.url);
  pageTitleSpan.title = tab.url;
  metaRow.appendChild(pageTitleSpan);

  infoDiv.appendChild(topRow);
  infoDiv.appendChild(metaRow);

  const sendBtn = document.createElement('button');
  sendBtn.type = 'button';
  const alreadySent = sentMediaIds.has(pageKey);
  sendBtn.className = alreadySent ? 'send-btn sent' : 'send-btn';
  sendBtn.textContent = alreadySent ? 'Gönderildi ✓' : "TurboIDM'ye Gönder";
  sendBtn.disabled = alreadySent;

  sendBtn.addEventListener('click', () => {
    sendBtn.disabled = true;
    sendBtn.textContent = 'Gönderiliyor...';

    chrome.runtime.sendMessage(
      {
        type: 'ENQUEUE_PAGE_VIDEO',
        pageUrl: tab.url,
        pageTitle: tab.title || '',
        streamType: pageVideoMeta.streamType,
      },
      (res) => {
        if (chrome.runtime.lastError || !res?.ok) {
          sendBtn.disabled = false;
          sendBtn.className = 'send-btn error';
          sendBtn.textContent = res?.reason === 'offline' ? 'TurboIDM Kapalı!' : 'Hata!';
          setTimeout(() => {
            sendBtn.className = 'send-btn';
            sendBtn.textContent = "TurboIDM'ye Gönder";
          }, 2200);
          return;
        }

        sentMediaIds.add(pageKey);
        sendBtn.className = 'send-btn sent';
        sendBtn.textContent = 'Gönderildi ✓';
      }
    );
  });

  card.appendChild(infoDiv);
  card.appendChild(sendBtn);
  return card;
}

function renderMediaList(items) {
  const list = Array.isArray(items) ? items : [];
  const pageVideoMeta = currentActiveTab?.url ? detectSupportedVideoPage(currentActiveTab.url) : null;
  const totalCount = list.length + (pageVideoMeta ? 1 : 0);

  mediaCountPill.textContent = String(totalCount);
  clearMediaBtn.style.display = list.length > 0 ? 'inline-block' : 'none';

  mediaListContainer.innerHTML = '';

  if (pageVideoMeta && currentActiveTab) {
    mediaListContainer.appendChild(createDirectPageVideoCard(currentActiveTab, pageVideoMeta));
  }

  if (list.length === 0 && !pageVideoMeta) {
    const emptyDiv = document.createElement('div');
    emptyDiv.className = 'media-empty';
    emptyDiv.innerHTML =
      'Bu sekmede henüz video akışı yakalanmadı.<br />Sayfadaki videoyu oynattığınızda akışlar burada listelenir.';
    mediaListContainer.appendChild(emptyDiv);
    return;
  }

  for (const item of list) {
    const row = document.createElement('div');
    row.className = 'media-item';

    const infoDiv = document.createElement('div');
    infoDiv.className = 'media-info';

    const topRow = document.createElement('div');
    topRow.className = 'media-top';

    const badgeInfo = getBadgeInfo(item.type);
    const badge = document.createElement('span');
    badge.className = `type-badge ${badgeInfo.cls}`;
    badge.textContent = badgeInfo.label;

    const nameSpan = document.createElement('span');
    nameSpan.className = 'media-name';
    nameSpan.textContent = item.filename || summarizeUrl(item.url);
    nameSpan.title = item.url;

    topRow.appendChild(badge);
    topRow.appendChild(nameSpan);

    const metaRow = document.createElement('div');
    metaRow.className = 'media-meta';

    const sizeText = formatSizeMB(item.size);
    if (sizeText) {
      const sizeSpan = document.createElement('span');
      sizeSpan.className = 'media-size';
      sizeSpan.textContent = sizeText;
      metaRow.appendChild(sizeSpan);
    } else {
      const streamSpan = document.createElement('span');
      streamSpan.className = 'media-size';
      streamSpan.textContent = item.playerName
        ? `${item.playerName} Oynatıcı`
        : badgeInfo.label.includes('OYNATICI') || badgeInfo.label === 'HLS' || badgeInfo.label === 'DASH'
        ? 'Canlı / Akış'
        : 'Boyut Bilinmiyor';
      metaRow.appendChild(streamSpan);
    }

    const hostSpan = document.createElement('span');
    hostSpan.textContent = summarizeUrl(item.url);
    hostSpan.title = item.url;
    metaRow.appendChild(hostSpan);

    infoDiv.appendChild(topRow);
    infoDiv.appendChild(metaRow);

    const sendBtn = document.createElement('button');
    sendBtn.type = 'button';
    const alreadySent = sentMediaIds.has(item.id);
    sendBtn.className = alreadySent ? 'send-btn sent' : 'send-btn';
    sendBtn.textContent = alreadySent ? 'Gönderildi ✓' : "TurboIDM'ye Gönder";
    sendBtn.disabled = alreadySent;

    sendBtn.addEventListener('click', () => {
      sendBtn.disabled = true;
      sendBtn.textContent = 'Gönderiliyor...';

      const enrichedItem = {
        ...item,
        pageUrl: item.pageUrl || currentActiveTab?.url || '',
        pageTitle: item.pageTitle || currentActiveTab?.title || '',
      };

      chrome.runtime.sendMessage({ type: 'ENQUEUE_MEDIA_ITEM', item: enrichedItem }, (res) => {
        if (chrome.runtime.lastError || !res?.ok) {
          sendBtn.disabled = false;
          sendBtn.className = 'send-btn error';
          sendBtn.textContent = res?.reason === 'offline' ? 'TurboIDM Kapalı!' : 'Hata!';
          setTimeout(() => {
            sendBtn.className = 'send-btn';
            sendBtn.textContent = "TurboIDM'ye Gönder";
          }, 2200);
          return;
        }

        sentMediaIds.add(item.id);
        sendBtn.className = 'send-btn sent';
        sendBtn.textContent = 'Gönderildi ✓';
      });
    });

    row.appendChild(infoDiv);
    row.appendChild(sendBtn);
    mediaListContainer.appendChild(row);
  }
}

function getPopupBaseDedupeKey(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const idKeys = ['v', 'video', 'videoid', 'oid', 'id', 'docid', 'clip_id'];
    const kept = [];
    for (const k of idKeys) {
      const val = u.searchParams.get(k);
      if (val) kept.push(`${k}=${val}`);
    }
    const base = `${u.origin}${u.pathname}`;
    return kept.length > 0 ? `${base}?${kept.join('&')}` : base;
  } catch {
    return String(rawUrl || '').split('#')[0].split('?')[0];
  }
}

function mergeNetworkAndDomMedia(networkItems, domItems) {
  const combined = [];
  const seenKeys = new Set();

  for (const netItem of Array.isArray(networkItems) ? networkItems : []) {
    if (!netItem?.url) continue;
    const key = getPopupBaseDedupeKey(netItem.url);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    combined.push(netItem);
  }

  for (const domItem of Array.isArray(domItems) ? domItems : []) {
    if (!domItem?.url) continue;
    const key = getPopupBaseDedupeKey(domItem.url);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    combined.push(domItem);
  }
  return combined;
}

function sendFrameScanMessage(tabId, frameId) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve([]), 450);
    try {
      chrome.tabs.sendMessage(
        tabId,
        { type: 'TURBOIDM_SCAN_DOM_VIDEOS' },
        typeof frameId === 'number' ? { frameId } : undefined,
        (res) => {
          clearTimeout(timer);
          if (chrome.runtime.lastError || !Array.isArray(res?.videos)) {
            return resolve([]);
          }
          resolve(res.videos);
        }
      );
    } catch {
      clearTimeout(timer);
      resolve([]);
    }
  });
}

async function scanDomPlayerStreams(tab) {
  if (!tab || typeof tab.id !== 'number') return [];
  let frameIds = [undefined];
  if (chrome.webNavigation?.getAllFrames) {
    try {
      const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id });
      if (Array.isArray(frames) && frames.length > 0) {
        frameIds = frames.map((f) => f.frameId);
      }
    } catch {
      // ignore
    }
  }

  const perFrameResults = await Promise.all(frameIds.map((fid) => sendFrameScanMessage(tab.id, fid)));
  const flatVideos = perFrameResults.flat();
  const seen = new Set();
  const mapped = [];

  for (const v of flatVideos) {
    if (!v?.url || seen.has(v.url)) continue;
    // Ana sayfa zaten YouTube/Dailymotion doğrudan kartıysa aynı URL'yi tekrarlama
    if (v.url === tab.url && detectSupportedVideoPage(tab.url)) continue;
    seen.add(v.url);

    const cleanTitle = (v.title || tab.title || '')
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
      .trim();

    mapped.push({
      id: `dom_player_${v.url}`,
      url: v.url,
      filename: cleanTitle ? `${cleanTitle}.mp4` : 'oynatici-akisi.mp4',
      type: 'Oynatıcı Akışı',
      size: null,
      pageUrl: tab.url || '',
      frameUrl: v.frameUrl || '',
      referrer: v.frameUrl || tab.url || '',
      userAgent: navigator.userAgent || '',
      tabId: tab.id,
      isDomPlayer: true,
    });
  }

  return mapped;
}

async function loadActiveTabMedia() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const activeTab = tabs && tabs[0];
  if (!activeTab || typeof activeTab.id !== 'number') {
    currentActiveTab = null;
    cachedNetworkItems = [];
    cachedDomPlayerItems = [];
    renderMediaList([]);
    return;
  }

  currentActiveTab = activeTab;
  currentTabId = activeTab.id;
  autoPopulateEpisodePatternFromTab(activeTab);

  const [networkItems, domItems] = await Promise.all([
    new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: 'GET_TAB_MEDIA', tabId: currentTabId }, (res) => {
        if (chrome.runtime.lastError || !res) return resolve([]);
        resolve(res.items || []);
      });
    }),
    scanDomPlayerStreams(activeTab),
  ]);

  cachedNetworkItems = networkItems;
  cachedDomPlayerItems = domItems;
  renderMediaList(mergeNetworkAndDomMedia(cachedNetworkItems, cachedDomPlayerItems));
}

clearMediaBtn.addEventListener('click', () => {
  if (typeof currentTabId !== 'number') return;
  chrome.runtime.sendMessage({ type: 'CLEAR_TAB_MEDIA', tabId: currentTabId }, () => {
    sentMediaIds.clear();
    cachedNetworkItems = [];
    cachedDomPlayerItems = [];
    renderMediaList([]);
  });
});

// Sekmede yeni medya yakalanırsa veya sıralı bölüm ilerlemesi değişirse açık popup'ı canlı güncelle
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'session' || areaName === 'local') {
    if (typeof currentTabId === 'number') {
      const key = `media_tab_${currentTabId}`;
      if (changes[key]) {
        cachedNetworkItems = changes[key].newValue || [];
        renderMediaList(mergeNetworkAndDomMedia(cachedNetworkItems, cachedDomPlayerItems));
      }
    }
    if (changes.turboidm_seq_capture?.newValue) {
      renderSeqCaptureState(changes.turboidm_seq_capture.newValue);
    }
  }
});

function renderSeqCaptureState(state) {
  if (!state) return;
  const isRunning = Boolean(state.running);
  const total = Number(state.totalEpisodes) || 0;
  const completed = Number(state.completedSteps) || 0;
  const captured = Number(state.capturedCount) || 0;

  seqStartBtn.disabled = isRunning;
  seqStartBtn.textContent = isRunning ? 'Yakalama Devam Ediyor...' : 'Sıralı Yakalamayı Başlat';
  seqStopBtn.style.display = isRunning ? 'inline-block' : 'none';

  if (isRunning && state.templateUrl && !seqTemplateInput.value) {
    seqTemplateInput.value = state.templateUrl;
  }

  if (isRunning || total > 0 || state.statusText) {
    seqProgressBox.classList.add('visible');
    const pct = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;
    seqProgressBarFill.style.width = `${pct}%`;
    seqStatusMsg.textContent = state.statusText || 'Hazır';
    seqCounterText.textContent = `${captured}/${total} yakalandı`;
  }
}

function autoPopulateEpisodePatternFromTab(tab) {
  if (!tab?.url || seqTemplateInput.dataset.userEdited === '1') return;
  chrome.runtime.sendMessage({ type: 'DETECT_EPISODE_PATTERN', url: tab.url }, (res) => {
    if (chrome.runtime.lastError || !res?.pattern?.detected) {
      seqDetectedPill.textContent = 'Şablon Girin';
      return;
    }
    const pat = res.pattern;
    detectedPadLength = pat.padLength || 1;
    if (!seqTemplateInput.value) {
      seqTemplateInput.value = pat.templateUrl;
      seqStartInput.value = String(pat.episodeNumber);
      seqEndInput.value = String(pat.episodeNumber + 5);
    }
    seqDetectedPill.textContent = `Bölüm #${pat.episodeNumber} Algılandı`;
  });
}

seqTemplateInput.addEventListener('input', () => {
  seqTemplateInput.dataset.userEdited = '1';
});

seqStartBtn.addEventListener('click', () => {
  const templateUrl = seqTemplateInput.value.trim();
  const startEpisode = parseInt(seqStartInput.value, 10);
  const endEpisode = parseInt(seqEndInput.value, 10);
  const waitSeconds = parseInt(seqWaitInput.value, 10) || 5;

  if (!templateUrl || !templateUrl.includes('*')) {
    seqProgressBox.classList.add('visible');
    seqStatusMsg.textContent = 'Hata: Şablon URL içinde yıldız (*) bulunmalıdır.';
    seqCounterText.textContent = '—';
    return;
  }

  seqStartBtn.disabled = true;
  chrome.runtime.sendMessage(
    {
      type: 'START_SEQ_CAPTURE',
      templateUrl,
      startEpisode: Number.isFinite(startEpisode) ? startEpisode : 1,
      endEpisode: Number.isFinite(endEpisode) ? endEpisode : startEpisode || 1,
      waitSeconds,
      padLength: detectedPadLength,
    },
    (res) => {
      if (chrome.runtime.lastError || !res?.ok) {
        seqStartBtn.disabled = false;
        seqProgressBox.classList.add('visible');
        seqStatusMsg.textContent = res?.error || 'Sıralı yakalama başlatılamadı.';
        seqCounterText.textContent = 'Hata';
        return;
      }
      renderSeqCaptureState(res.state);
    }
  );
});

seqStopBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'STOP_SEQ_CAPTURE' }, (res) => {
    if (res?.state) {
      renderSeqCaptureState(res.state);
    }
  });
});

chrome.runtime.sendMessage({ type: 'GET_SEQ_CAPTURE_STATE' }, (res) => {
  if (!chrome.runtime.lastError && res?.state) {
    renderSeqCaptureState(res.state);
  }
});

chrome.storage.local.get(['autoCapture'], (res) => {
  const isEnabled = typeof res.autoCapture === 'boolean' ? res.autoCapture : true;
  autoCaptureToggle.checked = isEnabled;
});

autoCaptureToggle.addEventListener('change', async () => {
  await chrome.storage.local.set({ autoCapture: autoCaptureToggle.checked });
});

refreshBtn.addEventListener('click', () => {
  checkStatus();
  loadActiveTabMedia();
});

checkStatus();
loadActiveTabMedia();
