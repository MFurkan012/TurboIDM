/**
 * TurboIDM DOM & Iframe Video Tarayıcı + Hayalet Mod Kayan Video İndirme Kapsülü (all_frames: true)
 * - Tekil Kapsül Kilidi (Singleton): Sayfa ve iç içe iframe yapılarında sekme başına yalnızca TEK kapsül oluşturulur.
 * - Akış Segment Filtresi & Tekilleştirme: .ts, .m4s, .aac, .vtt ve /seg-, /chunk-, /frag-, range= parçalarını eler;
 *   yalnızca ana oynatma listesi (.m3u8, .mpd) ve tam video dosyalarını (.mp4, .webm, .mkv) temel URL bazında tekilleştirir.
 * - Daraltılmış Hayalet Mod: Pasif durumda yalnızca ~34x34px yuvarlak mavi indirme ikonu (opacity: 0.35) görünür;
 *   fare üzerine geldiğinde (:hover) veya açılır menü açıkken opacity: 1.0 ile tam kapsüle ("Bu video dosyasını indir | Kalite ▼ | ×") genişler.
 * - Tam Ekranda Tam Gizleme: Sayfada herhangi bir öğe tam ekrana geçtiğinde (document.fullscreenElement, fullscreenchange,
 *   :fullscreen / :-webkit-full-screen) kapsülü tamamen gizler (display: none !important); çıkınca hayalet ikona döner.
 */
(() => {
  if (window.__turboIdmContentLoaded) return;
  if (document.documentElement?.dataset?.turboidmCapsuleLoaded === '1') return;
  window.__turboIdmContentLoaded = true;
  if (document.documentElement) {
    document.documentElement.dataset.turboidmCapsuleLoaded = '1';
  }

  const MIN_PLAYER_WIDTH = 250;
  const MIN_PLAYER_HEIGHT = 150;
  const DRAG_THRESHOLD_PX = 5;
  const GHOST_ICON_SIZE_PX = 34;

  const isIframe = (() => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  })();

  function isHttp(url) {
    return typeof url === 'string' && (url.startsWith('http://') || url.startsWith('https://'));
  }

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  /**
   * HLS/DASH segment parçalarını (.ts, .m4s, .aac, .vtt, /seg-, /chunk-, /frag-, range=) kesinlikle filtreler.
   */
  function isSegmentOrNoiseUrl(rawUrl) {
    if (!isHttp(rawUrl)) return true;
    try {
      const u = new URL(rawUrl);
      const pathLower = u.pathname.toLowerCase();
      const searchLower = u.search.toLowerCase();
      const fullLower = `${pathLower}${searchLower}`;

      if (/(?:^|[?&;])(?:range|bytestart|byteend)=/i.test(searchLower) || /\/range=/i.test(pathLower)) {
        return true;
      }
      if (/\.(?:ts|m4s|aac|vtt|webvtt|srt|cmfv|cmfa|fmp4|m4f|key)(?:$|[?#;])/i.test(fullLower)) {
        return true;
      }
      if (!pathLower.endsWith('.m3u8') && !pathLower.endsWith('.mpd')) {
        if (
          /\/(?:seg|chunk|frag|segment|fragment)-/i.test(fullLower) ||
          /(?:^|\/)(?:init|seg|segment|frag|fragment|chunk)[-_0-9]*\.(?:mp4|webm|mkv|m4s|ts|aac|vtt|m4a|bin)$/i.test(
            pathLower
          )
        ) {
          return true;
        }
      }
      return false;
    } catch {
      return true;
    }
  }

  /**
   * Temel URL (origin + pathname) bazında tekilleştirme anahtarı üretir.
   */
  function buildBaseMediaDedupeKey(rawUrl) {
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

  function getDomainPositionStorageKey() {
    let host = 'default';
    try {
      host = (window.location.hostname || 'default').toLowerCase();
    } catch {
      host = 'default';
    }
    const frameTag = isIframe ? 'iframe' : 'top';
    return `turboidm_float_pos_${frameTag}_${host}`;
  }

  function loadSavedDragPosition() {
    const key = getDomainPositionStorageKey();
    try {
      const rawSession = window.sessionStorage?.getItem(key);
      if (rawSession) {
        const parsed = JSON.parse(rawSession);
        if (Number.isFinite(parsed?.topPx) && Number.isFinite(parsed?.rightPx)) {
          return { topPx: parsed.topPx, rightPx: parsed.rightPx };
        }
      }
    } catch {
      // Sandboxed iframe sessionStorage erişimine izin vermeyebilir
    }
    return null;
  }

  function persistDragPosition(pos) {
    if (!pos || !Number.isFinite(pos.topPx) || !Number.isFinite(pos.rightPx)) return;
    const key = getDomainPositionStorageKey();
    const serialized = JSON.stringify({
      topPx: Math.round(pos.topPx),
      rightPx: Math.round(pos.rightPx),
    });

    try {
      window.sessionStorage?.setItem(key, serialized);
    } catch {
      // ignore sandboxed storage error
    }

    try {
      chrome.storage?.local?.set({
        [key]: { topPx: Math.round(pos.topPx), rightPx: Math.round(pos.rightPx) },
      });
    } catch {
      // ignore extension storage error
    }
  }

  function cleanTitleForFile(rawTitle = '') {
    const cleaned = String(rawTitle || '')
      .replace(/\s*[-|–]\s*(YouTube|Dailymotion|İzle|Izle|HD İzle).*$/i, '')
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
      .replace(/\s+/g, ' ')
      .trim();
    return cleaned ? `${cleaned}.mp4` : 'Video.mp4';
  }

  function formatSizeLabel(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '';
    const mb = bytes / (1024 * 1024);
    if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
    return `${mb.toFixed(1)} MB`;
  }

  function formatSourceLabel(typeStr = '') {
    const upper = String(typeStr || '').toUpperCase();
    if (upper.includes('YOUTUBE')) return 'YouTube';
    if (upper.includes('OYNATICI')) return 'Oynatıcı';
    if (upper.includes('DASH') || upper.includes('MPD')) return 'DASH';
    if (upper.includes('HLS') || upper.includes('M3U8') || upper.includes('AKIŞ')) return 'HLS';
    if (upper.includes('WEBM')) return 'WEBM';
    if (upper.includes('MKV')) return 'MKV';
    return 'MP4';
  }

  function scanPageVideos() {
    const results = [];
    const seen = new Set();
    const currentFrameHref = isHttp(window.location.href) ? window.location.href : '';

    const videos = document.querySelectorAll('video');
    for (const video of videos) {
      if (Number.isFinite(video.duration) && video.duration > 0 && video.duration < 5) {
        continue;
      }

      const sourceEl = video.querySelector('source[src]');
      const rawSrc = (video.currentSrc || video.src || sourceEl?.src || '').trim();
      if (!rawSrc) continue;

      let resolvedUrl = '';
      let isBlob = false;

      if (rawSrc.startsWith('blob:')) {
        if (!currentFrameHref) continue;
        resolvedUrl = currentFrameHref;
        isBlob = true;
      } else if (isHttp(rawSrc)) {
        if (isSegmentOrNoiseUrl(rawSrc)) continue;
        resolvedUrl = rawSrc;
        isBlob = false;
      } else {
        continue;
      }

      const dedupeKey = buildBaseMediaDedupeKey(resolvedUrl);
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      results.push({
        url: resolvedUrl,
        isBlob,
        frameUrl: isIframe ? currentFrameHref : '',
        title: (document.title || '').trim(),
        videoWidth: video.videoWidth || 0,
        videoHeight: video.videoHeight || 0,
      });
    }

    return results;
  }

  // --- Kayan Video Oynatıcı İndirme Kapsülü (Shadow DOM + Tekil Kilit + Hayalet Mod + Tam Ekran Gizleme) ---
  const observedVideos = new WeakSet();
  const dismissedVideos = new WeakSet();
  let fallbackDismissedForUrl = '';
  let activeVideoEl = null;
  let isFallbackPageCapsule = false;
  let shadowHost = null;
  let shadowRoot = null;
  let uiRefs = null;
  let dropdownOpen = false;
  let isSending = false;
  let isDragging = false;
  let suppressNextClick = false;
  let rafScheduled = false;
  let lastMediaSyncAt = 0;
  let lastClaimSentAt = 0;
  let hasCapsuleSingletonGrant = true;
  let childFrameClaimedCapsuleUntil = 0;
  let parentFullscreenActive = false;
  let customDraggedPos = loadSavedDragPosition();

  if (!customDraggedPos) {
    try {
      const storageKey = getDomainPositionStorageKey();
      chrome.storage?.local?.get([storageKey], (stored) => {
        if (chrome.runtime?.lastError) return;
        const saved = stored?.[storageKey];
        if (!customDraggedPos && Number.isFinite(saved?.topPx) && Number.isFinite(saved?.rightPx)) {
          customDraggedPos = { topPx: saved.topPx, rightPx: saved.rightPx };
          scheduleOverlayUpdate();
        }
      });
    } catch {
      // ignore
    }
  }

  let tabMediaState = {
    tabId: -1,
    tabUrl: '',
    tabTitle: '',
    directPage: null,
    items: [],
  };

  function getIdleButtonLabel() {
    return isFallbackPageCapsule ? 'TurboIDM Video Buldu' : 'Bu video dosyasını indir';
  }

  /**
   * Sayfada veya üst çerçevede herhangi bir tam ekran öğesi olup olmadığını tespit eder.
   */
  function isFullscreenActive() {
    if (parentFullscreenActive) return true;
    if (
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.mozFullScreenElement ||
      document.msFullscreenElement
    ) {
      return true;
    }
    try {
      if (document.querySelector(':fullscreen, :-webkit-full-screen')) {
        return true;
      }
    } catch {
      // ignore selector error
    }
    return false;
  }

  function injectPageFullscreenHideStyle() {
    const styleId = 'turboidm-fullscreen-hide-rules';
    if (document.getElementById(styleId)) return;
    const headOrRoot = document.head || document.documentElement;
    if (!headOrRoot) return;
    const st = document.createElement('style');
    st.id = styleId;
    st.textContent = `
      :fullscreen #turboidm-floating-video-host,
      :-webkit-full-screen #turboidm-floating-video-host,
      :fullscreen ~ #turboidm-floating-video-host,
      :-webkit-full-screen ~ #turboidm-floating-video-host,
      html:fullscreen #turboidm-floating-video-host,
      html:-webkit-full-screen #turboidm-floating-video-host,
      body:fullscreen #turboidm-floating-video-host,
      body:-webkit-full-screen #turboidm-floating-video-host {
        display: none !important;
        visibility: hidden !important;
        opacity: 0 !important;
        pointer-events: none !important;
      }
    `;
    headOrRoot.appendChild(st);
  }

  function broadcastFullscreenToChildFrames(fsActive) {
    try {
      const iframes = document.querySelectorAll('iframe');
      for (const frame of iframes) {
        try {
          frame.contentWindow?.postMessage(
            { __turboIdmFullscreenState: true, fullscreen: Boolean(fsActive) },
            '*'
          );
        } catch {
          // ignore cross-origin error
        }
      }
    } catch {
      // ignore
    }
  }

  function notifyParentFrameCapsuleClaim(active) {
    if (!isIframe) return;
    const msg = { __turboIdmChildCapsuleClaim: true, active: Boolean(active) };
    try {
      window.parent?.postMessage(msg, '*');
    } catch {
      // ignore
    }
    try {
      if (window.top && window.top !== window.parent) {
        window.top.postMessage(msg, '*');
      }
    } catch {
      // ignore
    }
  }

  window.addEventListener('message', (event) => {
    const data = event?.data;
    if (!data || typeof data !== 'object') return;

    if (data.__turboIdmChildCapsuleClaim) {
      if (data.active) {
        childFrameClaimedCapsuleUntil = Date.now() + 5000;
        if (isFallbackPageCapsule && uiRefs) {
          setDropdownOpenState(false);
          uiRefs.wrap.classList.remove('visible');
        }
      } else {
        childFrameClaimedCapsuleUntil = 0;
        scheduleOverlayUpdate();
      }
      return;
    }

    if (data.__turboIdmFullscreenState) {
      parentFullscreenActive = Boolean(data.fullscreen);
      applyFullscreenVisibility();
    }
  });

  function requestTabCapsuleLock(hasDirectVideo, score) {
    const now = Date.now();
    if (now - lastClaimSentAt < 900 && hasCapsuleSingletonGrant) {
      return;
    }
    lastClaimSentAt = now;

    try {
      chrome.runtime.sendMessage(
        {
          type: 'CLAIM_TAB_CAPSULE',
          hasDirectVideo: Boolean(hasDirectVideo),
          score: Math.round(score || 0),
        },
        (res) => {
          if (chrome.runtime.lastError || !res) return;
          const granted = res.granted !== false;
          if (granted !== hasCapsuleSingletonGrant) {
            hasCapsuleSingletonGrant = granted;
            if (!granted && uiRefs) {
              setDropdownOpenState(false);
              uiRefs.wrap.classList.remove('visible');
            } else if (granted) {
              scheduleOverlayUpdate();
            }
          }
        }
      );
    } catch {
      // ignore
    }
  }

  function releaseTabCapsuleLock() {
    if (isIframe) {
      notifyParentFrameCapsuleClaim(false);
    }
    try {
      chrome.runtime.sendMessage({ type: 'RELEASE_TAB_CAPSULE' }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // ignore
    }
  }

  function isQualifyingPlayerVideo(video) {
    if (!video || !video.isConnected || dismissedVideos.has(video)) return false;

    if (Number.isFinite(video.duration) && video.duration > 0 && video.duration < 5) {
      return false;
    }

    const rect = video.getBoundingClientRect();
    if (rect.width <= MIN_PLAYER_WIDTH || rect.height <= MIN_PLAYER_HEIGHT) {
      return false;
    }

    if (
      rect.bottom < 24 ||
      rect.right < 60 ||
      rect.top > window.innerHeight - 24 ||
      rect.left > window.innerWidth - 60
    ) {
      return false;
    }

    const style = window.getComputedStyle(video);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      parseFloat(style.opacity || '1') < 0.05
    ) {
      return false;
    }

    const sourceEl = video.querySelector('source[src]');
    const hasMediaSignal =
      Boolean(video.currentSrc || video.src || sourceEl?.src) ||
      video.readyState >= 1 ||
      !video.paused ||
      tabMediaState.items.length > 0 ||
      Boolean(tabMediaState.directPage);

    return hasMediaSignal;
  }

  function pickBestActiveVideo() {
    const videos = document.querySelectorAll('video');
    let best = null;
    let bestScore = -1;

    for (const v of videos) {
      if (!isQualifyingPlayerVideo(v)) continue;
      const r = v.getBoundingClientRect();
      const area = r.width * r.height;
      const playingBonus = !v.paused && !v.ended ? 1_000_000 : 0;
      const score = area + playingBonus;
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return { video: best, score: bestScore > 0 ? bestScore : 0 };
  }

  function buildEffectiveStreamChoices(video) {
    const choices = [];
    const seenDedupeKeys = new Set();
    const currentHref = isHttp(window.location.href) ? window.location.href : '';
    const pageTitle = (tabMediaState.tabTitle || document.title || '').trim();

    // 1) Doğrudan video sayfası (YouTube / Dailymotion watch) varsa en üste ekle
    if (tabMediaState.directPage && isHttp(tabMediaState.tabUrl)) {
      const pageDedupe = buildBaseMediaDedupeKey(tabMediaState.tabUrl);
      seenDedupeKeys.add(pageDedupe);
      const pageSourceLabel = tabMediaState.directPage.platform || 'Oynatıcı';
      choices.push({
        kind: 'page',
        url: tabMediaState.tabUrl,
        pageUrl: tabMediaState.tabUrl,
        pageTitle,
        streamType: tabMediaState.directPage.streamType || 'YOUTUBE',
        label: cleanTitleForFile(pageTitle),
        meta: `${pageSourceLabel} • Akış / Çoklu Kalite / ${pageSourceLabel}`,
      });
    }

    // 2) background.js tarafından yakalanan media_tab_<tabId> öğeleri (segment filtresi + temel URL tekilleştirmesiyle)
    const sortedTabItems = [...(tabMediaState.items || [])].sort((a, b) => {
      if (isIframe && currentHref) {
        const aMatch = a.frameUrl === currentHref || a.url === currentHref ? 1 : 0;
        const bMatch = b.frameUrl === currentHref || b.url === currentHref ? 1 : 0;
        if (aMatch !== bMatch) return bMatch - aMatch;
      }
      return 0;
    });

    for (const item of sortedTabItems) {
      if (!item?.url) continue;
      // Oynatıcı iframe'leri dışındaki ham URL'lerde segment/range gürültüsünü filtrele
      if (item.playlistRole !== 'PLAYER_IFRAME' && isSegmentOrNoiseUrl(item.url)) {
        continue;
      }
      const dedupeKey = buildBaseMediaDedupeKey(item.url);
      if (seenDedupeKeys.has(dedupeKey)) continue;
      seenDedupeKeys.add(dedupeKey);

      const resHint =
        video && video.videoHeight >= 240 && choices.length === 0 ? `${video.videoHeight}p` : '';
      const sizeStr = formatSizeLabel(item.size);
      const sourceLabel = formatSourceLabel(item.type);
      const baseQualityInfo = sizeStr
        ? sizeStr
        : resHint
        ? `Aktif ${resHint}`
        : 'Akış / Çoklu Kalite';

      const metaParts = [];
      if (item.playerName) metaParts.push(`${item.playerName} Oynatıcı`);
      metaParts.push(`${baseQualityInfo} / ${sourceLabel}`);

      choices.push({
        kind: 'media',
        rawItem: item,
        url: item.url,
        label: item.filename || cleanTitleForFile(item.pageTitle || pageTitle),
        meta: metaParts.join(' • '),
      });
    }

    // 3) Henüz ağ listesine düşmemiş doğrudan <video src="..."> veya gömülü blob oynatıcı yedeği
    if (choices.length === 0 && video) {
      const sourceEl = video.querySelector('source[src]');
      const rawSrc = (video.currentSrc || video.src || sourceEl?.src || '').trim();
      const isBlobStream = rawSrc.startsWith('blob:') || !isHttp(rawSrc);
      const targetUrl = isBlobStream ? currentHref : rawSrc;

      if (isHttp(targetUrl) && (isBlobStream || !isSegmentOrNoiseUrl(targetUrl))) {
        const dedupeKey = buildBaseMediaDedupeKey(targetUrl);
        if (!seenDedupeKeys.has(dedupeKey)) {
          seenDedupeKeys.add(dedupeKey);
          const resTag = video.videoHeight >= 240 ? ` (${video.videoHeight}p)` : '';
          choices.push({
            kind: 'media',
            rawItem: {
              url: targetUrl,
              filename: cleanTitleForFile(pageTitle),
              pageTitle,
              type: isBlobStream ? 'Oynatıcı Akışı' : 'MP4',
              pageUrl: tabMediaState.tabUrl || (!isIframe ? currentHref : ''),
              frameUrl: isIframe ? currentHref : '',
              referrer: currentHref || tabMediaState.tabUrl || '',
              origin: (() => {
                try {
                  return new URL(currentHref || targetUrl).origin;
                } catch {
                  return '';
                }
              })(),
              userAgent: navigator.userAgent || '',
            },
            url: targetUrl,
            label: cleanTitleForFile(pageTitle),
            meta: `Akış / Çoklu Kalite${resTag} / ${isBlobStream ? 'HLS' : 'MP4'}`,
          });
        }
      }
    }

    return choices;
  }

  function syncTabMediaFromBackground(force = false) {
    const now = Date.now();
    if (!force && now - lastMediaSyncAt < 1200) return;
    lastMediaSyncAt = now;

    try {
      chrome.runtime.sendMessage({ type: 'GET_MY_TAB_MEDIA' }, (res) => {
        if (chrome.runtime.lastError || !res) return;
        tabMediaState = {
          tabId: typeof res.tabId === 'number' ? res.tabId : -1,
          tabUrl: res.tabUrl || '',
          tabTitle: res.tabTitle || '',
          directPage: res.directPage || null,
          items: Array.isArray(res.items) ? res.items : [],
        };
        scheduleOverlayUpdate();
      });
    } catch {
      // Eklenti bağlamı yenilenmiş olabilir
    }
  }

  function setDropdownOpenState(nextOpen, choicesOpt = null) {
    dropdownOpen = Boolean(nextOpen);
    if (!uiRefs) return;

    uiRefs.capsule.classList.toggle('menu-open', dropdownOpen);

    if (dropdownOpen) {
      const choices = choicesOpt || buildEffectiveStreamChoices(activeVideoEl);
      renderDropdownChoices(choices);
      uiRefs.dropdown.classList.add('open');
      uiRefs.dropdown.style.display = 'block';
      uiRefs.arrowBtn.classList.add('active');
      applyDropdownViewportAlignment();
    } else {
      uiRefs.dropdown.classList.remove('open');
      uiRefs.dropdown.style.display = 'none';
      uiRefs.arrowBtn.classList.remove('active');
    }
  }

  function sendChoiceToTurboIdm(choice) {
    if (!choice || isSending || !uiRefs) return;
    isSending = true;
    setDropdownOpenState(false);
    uiRefs.labelSpan.textContent = "TurboIDM'ye Gönderiliyor...";
    uiRefs.capsule.classList.add('sending');
    uiRefs.capsule.classList.remove('sent', 'error');

    const msgPayload =
      choice.kind === 'page'
        ? {
            type: 'ENQUEUE_PAGE_VIDEO',
            pageUrl: choice.pageUrl || choice.url,
            pageTitle: choice.pageTitle || document.title || '',
            streamType: choice.streamType || 'YOUTUBE',
          }
        : {
            type: 'ENQUEUE_MEDIA_ITEM',
            item: choice.rawItem,
          };

    try {
      chrome.runtime.sendMessage(msgPayload, (res) => {
        isSending = false;
        if (!uiRefs) return;
        uiRefs.capsule.classList.remove('sending');

        if (chrome.runtime.lastError || !res?.ok) {
          uiRefs.capsule.classList.add('error');
          uiRefs.labelSpan.textContent =
            res?.reason === 'offline' ? 'TurboIDM Açık Değil!' : 'Gönderim Hatası!';
          setTimeout(() => {
            if (!uiRefs) return;
            uiRefs.capsule.classList.remove('error');
            uiRefs.labelSpan.textContent = getIdleButtonLabel();
          }, 2400);
          return;
        }

        uiRefs.capsule.classList.add('sent');
        uiRefs.labelSpan.textContent = "TurboIDM'ye Aktarıldı ✓";
        setTimeout(() => {
          if (!uiRefs) return;
          uiRefs.capsule.classList.remove('sent');
          uiRefs.labelSpan.textContent = getIdleButtonLabel();
        }, 2200);
      });
    } catch {
      isSending = false;
      if (uiRefs) {
        uiRefs.capsule.classList.remove('sending');
        uiRefs.labelSpan.textContent = getIdleButtonLabel();
      }
    }
  }

  function applyDropdownViewportAlignment() {
    if (!uiRefs || !dropdownOpen) return;
    const { capsule, dropdown } = uiRefs;
    const capsuleRect = capsule.getBoundingClientRect();
    const vw = Math.max(320, window.innerWidth || document.documentElement.clientWidth || 800);
    const vh = Math.max(240, window.innerHeight || document.documentElement.clientHeight || 600);

    const distLeft = capsuleRect.left;
    const distRight = vw - capsuleRect.right;
    const anchorLeft = distLeft < distRight;

    if (anchorLeft) {
      dropdown.style.left = '0';
      dropdown.style.right = 'auto';
    } else {
      dropdown.style.right = '0';
      dropdown.style.left = 'auto';
    }

    const availableHorizontal = anchorLeft
      ? Math.max(260, vw - capsuleRect.left - 10)
      : Math.max(260, capsuleRect.right - 10);
    dropdown.style.maxWidth = `${Math.min(620, Math.floor(vw * 0.9), Math.floor(availableHorizontal))}px`;
    dropdown.style.minWidth = `${Math.min(320, Math.floor(availableHorizontal))}px`;

    const max75vh = Math.floor(vh * 0.75);
    dropdown.style.maxHeight = `${max75vh}px`;
    const naturalHeight = dropdown.scrollHeight || 180;
    const spaceBelow = vh - capsuleRect.bottom - 12;
    const spaceAbove = capsuleRect.top - 12;
    const openUpwards = spaceBelow < Math.min(naturalHeight, 220) && spaceAbove > spaceBelow;

    let maxAllowedHeight;
    if (openUpwards) {
      dropdown.style.bottom = '100%';
      dropdown.style.top = 'auto';
      dropdown.style.marginBottom = '6px';
      dropdown.style.marginTop = '0';
      maxAllowedHeight = Math.min(max75vh, Math.max(120, Math.floor(spaceAbove - 6)));
    } else {
      dropdown.style.top = '100%';
      dropdown.style.bottom = 'auto';
      dropdown.style.marginTop = '6px';
      dropdown.style.marginBottom = '0';
      maxAllowedHeight = Math.min(max75vh, Math.max(120, Math.floor(spaceBelow - 6)));
    }

    dropdown.style.maxHeight = `${maxAllowedHeight}px`;
    if (dropdown.scrollHeight > maxAllowedHeight + 2) {
      dropdown.classList.add('scrollable-y');
    } else {
      dropdown.classList.remove('scrollable-y');
    }
  }

  function setupCapsuleDrag(dragHandleEl, capsule, wrap) {
    dragHandleEl.addEventListener('mousedown', (downEvent) => {
      if (downEvent.button !== 0) return;
      downEvent.stopPropagation();

      const startX = downEvent.clientX;
      const startY = downEvent.clientY;
      const startRect = capsule.getBoundingClientRect();
      let movedBeyondThreshold = false;

      const onMouseMove = (moveEvent) => {
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;

        if (!movedBeyondThreshold) {
          if (Math.hypot(dx, dy) <= DRAG_THRESHOLD_PX) {
            return;
          }
          movedBeyondThreshold = true;
          isDragging = true;
          suppressNextClick = true;
          capsule.classList.add('dragging');
        }

        moveEvent.preventDefault();

        const vw = window.innerWidth || document.documentElement.clientWidth || 800;
        const vh = window.innerHeight || document.documentElement.clientHeight || 600;
        const width = capsule.offsetWidth || startRect.width || GHOST_ICON_SIZE_PX;
        const height = startRect.height || GHOST_ICON_SIZE_PX;

        const nextLeft = clamp(startRect.left + dx, 6, Math.max(6, vw - width - 6));
        const nextTop = clamp(startRect.top + dy, 6, Math.max(6, vh - height - 6));
        const nextRight = clamp(vw - (nextLeft + width), 6, Math.max(6, vw - GHOST_ICON_SIZE_PX - 6));

        customDraggedPos = {
          topPx: Math.round(nextTop),
          rightPx: Math.round(nextRight),
        };

        wrap.style.top = `${customDraggedPos.topPx}px`;
        wrap.style.right = `${customDraggedPos.rightPx}px`;
        wrap.style.left = 'auto';

        if (dropdownOpen) {
          applyDropdownViewportAlignment();
        }
      };

      const onMouseUp = () => {
        window.removeEventListener('mousemove', onMouseMove, true);
        window.removeEventListener('mouseup', onMouseUp, true);

        if (movedBeyondThreshold) {
          isDragging = false;
          capsule.classList.remove('dragging');
          persistDragPosition(customDraggedPos);
          setTimeout(() => {
            suppressNextClick = false;
          }, 120);
        }
      };

      window.addEventListener('mousemove', onMouseMove, true);
      window.addEventListener('mouseup', onMouseUp, true);
    });
  }

  function ensureFloatingShadowUi() {
    injectPageFullscreenHideStyle();

    if (shadowHost && shadowRoot && uiRefs) {
      const mountParent = document.body || document.documentElement;
      if (mountParent && shadowHost.parentNode !== mountParent) {
        mountParent.appendChild(shadowHost);
      }
      return uiRefs;
    }

    // Aynı doküman içinde mükerrer host varsa temizle (DOM Tekil Kilit)
    const staleHosts = document.querySelectorAll('#turboidm-floating-video-host');
    staleHosts.forEach((el) => {
      if (el !== shadowHost) {
        el.remove();
      }
    });

    const mountParent = document.body || document.documentElement;
    if (!mountParent) return null;

    shadowHost = document.createElement('div');
    shadowHost.id = 'turboidm-floating-video-host';
    shadowHost.style.cssText =
      'all: initial !important; position: fixed !important; z-index: 2147483647 !important; pointer-events: none !important; top: 0 !important; left: 0 !important; width: 0 !important; height: 0 !important; overflow: visible !important;';

    shadowRoot = shadowHost.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = `
      :host {
        all: initial;
        overflow: visible !important;
        z-index: 2147483647 !important;
      }
      :host(.fullscreen-hidden),
      :host(:fullscreen),
      :host(:-webkit-full-screen) {
        display: none !important;
        visibility: hidden !important;
        opacity: 0 !important;
        pointer-events: none !important;
      }
      * {
        box-sizing: border-box;
        font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, sans-serif;
      }
      .tidm-wrap {
        position: fixed;
        top: 12px;
        right: 12px;
        z-index: 2147483647 !important;
        pointer-events: auto;
        display: none;
        flex-direction: column;
        align-items: flex-end;
        overflow: visible !important;
        user-select: none;
      }
      .tidm-wrap.visible {
        display: flex;
      }
      .tidm-wrap.fullscreen-hidden {
        display: none !important;
        visibility: hidden !important;
        opacity: 0 !important;
        pointer-events: none !important;
      }

      /* Daraltılmış Hayalet Mod: Pasif durumda yalnızca 34x34px yuvarlak mavi indirme ikonu (opacity: 0.35) */
      .tidm-capsule {
        display: inline-flex;
        align-items: center;
        height: 34px;
        min-width: 34px;
        max-width: 34px;
        border-radius: 999px;
        opacity: 0.35;
        background: linear-gradient(135deg, #2563eb, #4f46e5);
        border: 1px solid rgba(147, 197, 253, 0.55);
        overflow: hidden;
        cursor: grab;
        box-shadow: 0 4px 14px rgba(15, 23, 42, 0.45);
        transition:
          opacity 0.22s ease,
          max-width 0.28s cubic-bezier(0.16, 1, 0.3, 1),
          background 0.22s ease,
          border-color 0.2s ease,
          box-shadow 0.22s ease;
      }

      /* Fare üzerine geldiğinde (:hover) veya açılır menü açıkken tam kapsüle genişle */
      .tidm-wrap:hover .tidm-capsule,
      .tidm-capsule:hover,
      .tidm-capsule.menu-open,
      .tidm-capsule.dragging,
      .tidm-capsule.sending,
      .tidm-capsule.sent,
      .tidm-capsule.error {
        opacity: 1;
        max-width: 520px;
        background: linear-gradient(135deg, rgba(15, 23, 42, 0.96), rgba(30, 41, 59, 0.96));
        border-color: rgba(96, 165, 250, 0.92);
        backdrop-filter: blur(8px);
        box-shadow: 0 8px 24px rgba(2, 6, 23, 0.68);
      }

      .tidm-capsule.dragging {
        cursor: grabbing;
        border-color: rgba(147, 197, 253, 0.98);
        box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.38);
      }
      .tidm-capsule.sent {
        border-color: rgba(16, 185, 129, 0.9);
      }
      .tidm-capsule.error {
        border-color: rgba(244, 63, 94, 0.9);
      }

      .tidm-main-btn {
        all: unset;
        cursor: inherit;
        display: inline-flex;
        align-items: center;
        height: 100%;
        gap: 0;
        padding: 0;
        color: #f8fafc;
        font-size: 12px;
        font-weight: 600;
        letter-spacing: 0.1px;
        white-space: nowrap;
        transition: padding 0.22s ease, gap 0.22s ease, background 0.15s ease;
      }
      .tidm-wrap:hover .tidm-main-btn,
      .tidm-capsule:hover .tidm-main-btn,
      .tidm-capsule.menu-open .tidm-main-btn,
      .tidm-capsule.dragging .tidm-main-btn,
      .tidm-capsule.sending .tidm-main-btn,
      .tidm-capsule.sent .tidm-main-btn,
      .tidm-capsule.error .tidm-main-btn {
        gap: 8px;
        padding: 0 11px 0 6px;
      }
      .tidm-capsule:not(.dragging) .tidm-main-btn {
        cursor: pointer;
      }
      .tidm-main-btn:hover {
        background: rgba(37, 99, 235, 0.25);
      }

      .tidm-icon-badge {
        width: 32px;
        height: 32px;
        border-radius: 999px;
        background: linear-gradient(135deg, #2563eb, #4f46e5);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        transition: width 0.22s ease, height 0.22s ease, box-shadow 0.22s ease;
      }
      .tidm-wrap:hover .tidm-icon-badge,
      .tidm-capsule:hover .tidm-icon-badge,
      .tidm-capsule.menu-open .tidm-icon-badge,
      .tidm-capsule.dragging .tidm-icon-badge,
      .tidm-capsule.sending .tidm-icon-badge,
      .tidm-capsule.sent .tidm-icon-badge,
      .tidm-capsule.error .tidm-icon-badge {
        width: 22px;
        height: 22px;
        box-shadow: 0 2px 6px rgba(37, 99, 235, 0.5);
      }
      .tidm-icon-badge svg {
        width: 15px;
        height: 15px;
        stroke: #ffffff;
        stroke-width: 2.4;
        fill: none;
        transition: width 0.2s ease, height 0.2s ease;
      }
      .tidm-wrap:hover .tidm-icon-badge svg,
      .tidm-capsule:hover .tidm-icon-badge svg,
      .tidm-capsule.menu-open .tidm-icon-badge svg {
        width: 13px;
        height: 13px;
      }

      .tidm-label,
      .tidm-arrow-btn,
      .tidm-close-btn {
        opacity: 0;
        max-width: 0;
        overflow: hidden;
        pointer-events: none;
        transition:
          opacity 0.18s ease,
          max-width 0.26s cubic-bezier(0.16, 1, 0.3, 1),
          padding 0.2s ease,
          background 0.15s ease,
          color 0.15s ease;
      }

      .tidm-wrap:hover .tidm-label,
      .tidm-capsule:hover .tidm-label,
      .tidm-capsule.menu-open .tidm-label,
      .tidm-capsule.dragging .tidm-label,
      .tidm-capsule.sending .tidm-label,
      .tidm-capsule.sent .tidm-label,
      .tidm-capsule.error .tidm-label {
        opacity: 1;
        max-width: 230px;
        pointer-events: auto;
      }

      .tidm-arrow-btn {
        all: unset;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        height: 100%;
        gap: 4px;
        padding: 0;
        max-width: 0;
        opacity: 0;
        pointer-events: none;
        overflow: hidden;
        white-space: nowrap;
        color: #93c5fd;
        font-size: 11px;
        font-weight: 700;
        border-left: 0 solid rgba(148, 163, 184, 0.25);
      }
      .tidm-wrap:hover .tidm-arrow-btn,
      .tidm-capsule:hover .tidm-arrow-btn,
      .tidm-capsule.menu-open .tidm-arrow-btn,
      .tidm-capsule.dragging .tidm-arrow-btn {
        opacity: 1;
        max-width: 110px;
        padding: 0 9px;
        pointer-events: auto;
        border-left-width: 1px;
      }
      .tidm-arrow-btn:hover,
      .tidm-arrow-btn.active {
        background: rgba(59, 130, 246, 0.28);
        color: #ffffff;
      }
      .tidm-count {
        background: rgba(37, 99, 235, 0.35);
        border: 1px solid rgba(96, 165, 250, 0.4);
        color: #dbeafe;
        border-radius: 999px;
        padding: 0 5px;
        font-size: 10px;
        line-height: 15px;
      }

      .tidm-close-btn {
        all: unset;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 100%;
        width: 0;
        max-width: 0;
        opacity: 0;
        pointer-events: none;
        overflow: hidden;
        color: #94a3b8;
        font-size: 15px;
        line-height: 1;
        border-left: 0 solid rgba(148, 163, 184, 0.25);
      }
      .tidm-wrap:hover .tidm-close-btn,
      .tidm-capsule:hover .tidm-close-btn,
      .tidm-capsule.menu-open .tidm-close-btn,
      .tidm-capsule.dragging .tidm-close-btn {
        opacity: 1;
        width: 26px;
        max-width: 26px;
        pointer-events: auto;
        border-left-width: 1px;
      }
      .tidm-close-btn:hover {
        background: rgba(239, 68, 68, 0.28);
        color: #fecaca;
      }

      .tidm-dropdown {
        position: absolute;
        top: 100%;
        right: 0;
        z-index: 2147483647 !important;
        display: none;
        margin-top: 6px;
        width: max-content;
        min-width: 320px;
        max-width: min(620px, 90vw);
        max-height: 75vh;
        overflow: visible;
        overflow-x: hidden;
        background: rgba(15, 23, 42, 0.98);
        border: 1px solid rgba(59, 130, 246, 0.48);
        border-radius: 10px;
        padding: 6px;
        box-shadow: 0 14px 32px rgba(2, 6, 23, 0.78);
      }
      .tidm-dropdown.open {
        display: block !important;
      }
      .tidm-dropdown.scrollable-y {
        overflow-y: auto;
        overflow-x: hidden;
        scrollbar-width: thin;
        scrollbar-color: rgba(96, 165, 250, 0.45) transparent;
      }
      .tidm-dropdown.scrollable-y::-webkit-scrollbar {
        width: 5px;
      }
      .tidm-dropdown.scrollable-y::-webkit-scrollbar-track {
        background: transparent;
      }
      .tidm-dropdown.scrollable-y::-webkit-scrollbar-thumb {
        background: rgba(96, 165, 250, 0.45);
        border-radius: 999px;
      }
      .tidm-dd-header {
        font-size: 10px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.4px;
        color: #94a3b8;
        padding: 4px 8px 6px;
        border-bottom: 1px solid rgba(51, 65, 85, 0.65);
        margin-bottom: 4px;
      }
      .tidm-dd-item {
        all: unset;
        cursor: pointer;
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
        width: 100%;
        padding: 7px 8px;
        border-radius: 7px;
        transition: background 0.14s ease;
      }
      .tidm-dd-item:hover {
        background: rgba(37, 99, 235, 0.24);
      }
      .tidm-dd-left {
        min-width: 0;
        flex: 1 1 auto;
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      .tidm-dd-title {
        font-size: 12px;
        font-weight: 600;
        line-height: 1.35;
        color: #f1f5f9;
        white-space: normal;
        word-break: break-word;
        overflow-wrap: anywhere;
      }
      .tidm-dd-meta {
        font-size: 10.5px;
        color: #94a3b8;
        white-space: normal;
        word-break: break-word;
      }
    `;

    const wrap = document.createElement('div');
    wrap.className = 'tidm-wrap';

    const capsule = document.createElement('div');
    capsule.className = 'tidm-capsule';

    const mainBtn = document.createElement('button');
    mainBtn.type = 'button';
    mainBtn.className = 'tidm-main-btn';
    mainBtn.title = 'TurboIDM ile indir (Taşımak için sürükleyin)';

    const iconBadge = document.createElement('span');
    iconBadge.className = 'tidm-icon-badge';
    iconBadge.innerHTML =
      '<svg viewBox="0 0 24 24" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/></svg>';

    const labelSpan = document.createElement('span');
    labelSpan.className = 'tidm-label';
    labelSpan.textContent = 'Bu video dosyasını indir';

    mainBtn.appendChild(iconBadge);
    mainBtn.appendChild(labelSpan);

    const arrowBtn = document.createElement('button');
    arrowBtn.type = 'button';
    arrowBtn.className = 'tidm-arrow-btn';
    arrowBtn.title = 'Kalite ve akış seçimi';

    const qualityTextSpan = document.createElement('span');
    qualityTextSpan.textContent = 'Kalite';

    const countSpan = document.createElement('span');
    countSpan.className = 'tidm-count';
    countSpan.textContent = '1';

    const arrowGlyph = document.createElement('span');
    arrowGlyph.textContent = '▼';

    arrowBtn.appendChild(qualityTextSpan);
    arrowBtn.appendChild(countSpan);
    arrowBtn.appendChild(arrowGlyph);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'tidm-close-btn';
    closeBtn.title = 'Bu video için butonu gizle';
    closeBtn.textContent = '×';

    capsule.appendChild(mainBtn);
    capsule.appendChild(arrowBtn);
    capsule.appendChild(closeBtn);

    const dropdown = document.createElement('div');
    dropdown.className = 'tidm-dropdown';

    wrap.appendChild(capsule);
    wrap.appendChild(dropdown);

    wrap.addEventListener('click', (e) => e.stopPropagation(), false);
    wrap.addEventListener('mousedown', (e) => e.stopPropagation(), false);
    wrap.addEventListener('pointerdown', (e) => e.stopPropagation(), false);
    wrap.addEventListener('dblclick', (e) => e.stopPropagation(), false);

    const isolateFromDrag = (e) => {
      e.stopPropagation();
    };
    arrowBtn.addEventListener('pointerdown', isolateFromDrag);
    arrowBtn.addEventListener('mousedown', isolateFromDrag);
    closeBtn.addEventListener('pointerdown', isolateFromDrag);
    closeBtn.addEventListener('mousedown', isolateFromDrag);
    dropdown.addEventListener('pointerdown', isolateFromDrag);
    dropdown.addEventListener('mousedown', isolateFromDrag);

    setupCapsuleDrag(mainBtn, capsule, wrap);

    mainBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (suppressNextClick || isDragging) {
        e.preventDefault();
        suppressNextClick = false;
        return;
      }
      const choices = buildEffectiveStreamChoices(activeVideoEl);
      if (choices.length === 0) {
        syncTabMediaFromBackground(true);
        return;
      }
      if (choices.length === 1) {
        sendChoiceToTurboIdm(choices[0]);
      } else {
        const isOpen = !dropdownOpen;
        setDropdownOpenState(isOpen, choices);
      }
    });

    arrowBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const isOpen = !dropdownOpen;
      const choices = buildEffectiveStreamChoices(activeVideoEl);
      setDropdownOpenState(isOpen, choices);
      if (isOpen) {
        syncTabMediaFromBackground(true);
      }
    });

    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (activeVideoEl) {
        dismissedVideos.add(activeVideoEl);
      } else {
        fallbackDismissedForUrl = window.location.href.split('#')[0];
      }
      setDropdownOpenState(false);
      wrap.classList.remove('visible');
      releaseTabCapsuleLock();
    });

    shadowRoot.appendChild(styleEl);
    shadowRoot.appendChild(wrap);
    mountParent.appendChild(shadowHost);

    uiRefs = { wrap, capsule, mainBtn, labelSpan, arrowBtn, countSpan, dropdown };
    return uiRefs;
  }

  function renderDropdownChoices(choices) {
    if (!uiRefs) return;
    const { dropdown } = uiRefs;
    dropdown.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'tidm-dd-header';
    header.textContent = `Yakalanan Akışlar (${choices.length})`;
    dropdown.appendChild(header);

    for (const ch of choices) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'tidm-dd-item';
      row.title = ch.url;

      const left = document.createElement('div');
      left.className = 'tidm-dd-left';

      const title = document.createElement('div');
      title.className = 'tidm-dd-title';
      title.textContent = ch.label;

      const meta = document.createElement('div');
      meta.className = 'tidm-dd-meta';
      meta.textContent = ch.meta;

      left.appendChild(title);
      left.appendChild(meta);
      row.appendChild(left);

      row.addEventListener('click', () => {
        sendChoiceToTurboIdm(ch);
      });

      dropdown.appendChild(row);
    }
  }

  function applyFullscreenVisibility() {
    const fsNow = isFullscreenActive();
    broadcastFullscreenToChildFrames(fsNow);

    if (fsNow) {
      if (uiRefs) {
        setDropdownOpenState(false);
        uiRefs.wrap.classList.add('fullscreen-hidden');
      }
      if (shadowHost) {
        shadowHost.classList.add('fullscreen-hidden');
        shadowHost.style.setProperty('display', 'none', 'important');
      }
      return true;
    }

    if (shadowHost) {
      shadowHost.classList.remove('fullscreen-hidden');
      shadowHost.style.setProperty('display', 'block', 'important');
    }
    if (uiRefs) {
      uiRefs.wrap.classList.remove('fullscreen-hidden');
      setDropdownOpenState(false);
    }
    scheduleOverlayUpdate();
    return false;
  }

  function updateFloatingOverlay() {
    rafScheduled = false;
    if (isDragging) return;

    // Tam ekranda kapsülü/ikonu tamamen gizle (display: none !important)
    if (isFullscreenActive()) {
      if (uiRefs) {
        setDropdownOpenState(false);
        uiRefs.wrap.classList.add('fullscreen-hidden');
      }
      if (shadowHost) {
        shadowHost.classList.add('fullscreen-hidden');
        shadowHost.style.setProperty('display', 'none', 'important');
      }
      return;
    }

    if (shadowHost) {
      shadowHost.classList.remove('fullscreen-hidden');
      shadowHost.style.setProperty('display', 'block', 'important');
    }
    if (uiRefs) {
      uiRefs.wrap.classList.remove('fullscreen-hidden');
    }

    const { video: candidate, score: candidateScore } = pickBestActiveVideo();
    activeVideoEl = candidate;

    const currentCleanHref = window.location.href.split('#')[0];
    const hasCapturedTabMedia =
      (Array.isArray(tabMediaState.items) && tabMediaState.items.length > 0) ||
      Boolean(tabMediaState.directPage);

    const childIframeCurrentlyOwns = Date.now() < childFrameClaimedCapsuleUntil;

    // Alt bir iframe zaten aktif oynatıcı kapsülü gösteriyorsa ana sayfada ikinci bir kapsül oluşturma
    const canShowMainFallback =
      !candidate &&
      !isIframe &&
      !childIframeCurrentlyOwns &&
      hasCapturedTabMedia &&
      fallbackDismissedForUrl !== currentCleanHref;

    if (!candidate && !canShowMainFallback) {
      if (uiRefs) {
        setDropdownOpenState(false);
        uiRefs.wrap.classList.remove('visible');
      }
      if (isIframe) {
        notifyParentFrameCapsuleClaim(false);
      }
      return;
    }

    requestTabCapsuleLock(Boolean(candidate), candidateScore);
    if (!hasCapsuleSingletonGrant) {
      if (uiRefs) {
        setDropdownOpenState(false);
        uiRefs.wrap.classList.remove('visible');
      }
      return;
    }

    if (isIframe && candidate) {
      notifyParentFrameCapsuleClaim(true);
    }

    isFallbackPageCapsule = !candidate && canShowMainFallback;

    const refs = ensureFloatingShadowUi();
    if (!refs) return;

    const choices = buildEffectiveStreamChoices(candidate);
    if (choices.length === 0) {
      refs.wrap.classList.remove('visible');
      return;
    }

    refs.capsule.classList.toggle('fallback-mode', isFallbackPageCapsule);
    if (!isSending && !refs.capsule.classList.contains('sent') && !refs.capsule.classList.contains('error')) {
      refs.labelSpan.textContent = getIdleButtonLabel();
    }

    refs.countSpan.textContent = String(choices.length);
    refs.countSpan.style.display = choices.length > 1 ? 'inline-block' : 'none';
    if (dropdownOpen) {
      renderDropdownChoices(choices);
    }

    const vw = window.innerWidth || document.documentElement.clientWidth || 800;
    const vh = window.innerHeight || document.documentElement.clientHeight || 600;
    const collapsedWidth = GHOST_ICON_SIZE_PX;
    const capsuleHeight = GHOST_ICON_SIZE_PX;

    let topPx;
    let rightOffsetPx;

    if (customDraggedPos) {
      topPx = clamp(customDraggedPos.topPx, 6, Math.max(6, vh - capsuleHeight - 6));
      rightOffsetPx = clamp(customDraggedPos.rightPx, 6, Math.max(6, vw - collapsedWidth - 6));
    } else if (candidate) {
      const rect = candidate.getBoundingClientRect();
      topPx = clamp(rect.top + 12, 12, Math.max(12, vh - capsuleHeight - 12));
      rightOffsetPx = clamp(vw - rect.right + 12, 12, Math.max(12, vw - collapsedWidth - 12));
    } else {
      topPx = clamp(72, 12, Math.max(12, vh - capsuleHeight - 12));
      rightOffsetPx = clamp(20, 12, Math.max(12, vw - collapsedWidth - 12));
    }

    refs.wrap.style.top = `${Math.round(topPx)}px`;
    refs.wrap.style.right = `${Math.round(rightOffsetPx)}px`;
    refs.wrap.style.left = 'auto';
    refs.wrap.classList.add('visible');

    if (dropdownOpen) {
      applyDropdownViewportAlignment();
    }
  }

  function scheduleOverlayUpdate() {
    if (rafScheduled) return;
    rafScheduled = true;
    window.requestAnimationFrame(updateFloatingOverlay);
  }

  const resizeObserver =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          scheduleOverlayUpdate();
        })
      : null;

  function attachVideoWatchers(video) {
    if (!video || observedVideos.has(video)) return;
    observedVideos.add(video);

    if (resizeObserver) {
      resizeObserver.observe(video);
    }

    const onMediaActivity = () => {
      syncTabMediaFromBackground(false);
      scheduleOverlayUpdate();
    };

    video.addEventListener('loadedmetadata', onMediaActivity, { passive: true });
    video.addEventListener('play', onMediaActivity, { passive: true });
    video.addEventListener('playing', onMediaActivity, { passive: true });
    video.addEventListener('emptied', scheduleOverlayUpdate, { passive: true });
  }

  function scanAndAttachVideos(rootNode = document) {
    const videos = rootNode.querySelectorAll ? rootNode.querySelectorAll('video') : [];
    for (const v of videos) {
      attachVideoWatchers(v);
    }
    if (videos.length > 0 || !isIframe) {
      syncTabMediaFromBackground(false);
    }
    scheduleOverlayUpdate();
  }

  const mutationObserver = new MutationObserver((mutations) => {
    let foundVideoOrIframeChange = false;
    for (const m of mutations) {
      if (m.type === 'attributes') {
        if (m.target?.nodeName === 'VIDEO' || m.target?.nodeName === 'IFRAME') {
          if (m.target.nodeName === 'VIDEO') attachVideoWatchers(m.target);
          foundVideoOrIframeChange = true;
        }
        continue;
      }
      for (const node of m.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.nodeName === 'VIDEO') {
          attachVideoWatchers(node);
          foundVideoOrIframeChange = true;
        } else if (node.nodeName === 'IFRAME') {
          foundVideoOrIframeChange = true;
        } else if (node.querySelectorAll) {
          const innerVideos = node.querySelectorAll('video');
          if (innerVideos.length > 0) {
            innerVideos.forEach(attachVideoWatchers);
            foundVideoOrIframeChange = true;
          } else if (!isIframe && node.querySelector('iframe')) {
            foundVideoOrIframeChange = true;
          }
        }
      }
      if (m.removedNodes.length > 0) {
        foundVideoOrIframeChange = true;
      }
    }

    if (foundVideoOrIframeChange) {
      syncTabMediaFromBackground(false);
      scheduleOverlayUpdate();
    }
  });

  if (document.documentElement) {
    mutationObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src', 'style', 'class'],
    });
  }

  window.addEventListener('scroll', scheduleOverlayUpdate, { capture: true, passive: true });
  window.addEventListener('resize', scheduleOverlayUpdate, { passive: true });
  window.addEventListener('pagehide', releaseTabCapsuleLock, { passive: true });

  document.addEventListener('fullscreenchange', applyFullscreenVisibility);
  document.addEventListener('webkitfullscreenchange', applyFullscreenVisibility);
  document.addEventListener('mozfullscreenchange', applyFullscreenVisibility);
  document.addEventListener('MSFullscreenChange', applyFullscreenVisibility);

  const handleOutsideClick = (e) => {
    if (!dropdownOpen || !uiRefs || !shadowHost) return;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    if (path.includes(shadowHost)) {
      return;
    }
    setDropdownOpenState(false);
  };
  document.addEventListener('pointerdown', handleOutsideClick, true);
  document.addEventListener('click', handleOutsideClick, true);

  scanAndAttachVideos(document);

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'TURBOIDM_SCAN_DOM_VIDEOS') {
      try {
        sendResponse({ videos: scanPageVideos() });
      } catch {
        sendResponse({ videos: [] });
      }
      return false;
    }

    if (message?.type === 'TURBOIDM_CAPSULE_REVOKED') {
      hasCapsuleSingletonGrant = false;
      if (uiRefs) {
        setDropdownOpenState(false);
        uiRefs.wrap.classList.remove('visible');
      }
      return false;
    }

    if (message?.type === 'TURBOIDM_TAB_MEDIA_UPDATED') {
      tabMediaState = {
        ...tabMediaState,
        tabId: typeof message.tabId === 'number' ? message.tabId : tabMediaState.tabId,
        items: Array.isArray(message.items) ? message.items : [],
      };
      scheduleOverlayUpdate();
      return false;
    }

    return false;
  });
})();
