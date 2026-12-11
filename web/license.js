(function () {
  'use strict';

  const CONFIG = window.VYAPAR_LICENSE_CONFIG || {};
  const STORAGE_KEY = 'vyapar_license_v1';
  const FALLBACK_DEVICE_KEY = 'vyapar_install_id_v1';
  const OFFLINE_MESSAGE = 'Connect to the internet once so this device can be checked.';
  let startup = null;
  let started = false;

  function isConfigured() {
    return /^https:\/\//i.test(CONFIG.SERVICE_URL || '') && !/YOUR-WORKER/i.test(CONFIG.SERVICE_URL || '');
  }

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('').replace(/(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
  }

  async function getDeviceId() {
    try {
      if (window.AndroidNative && typeof window.AndroidNative.getDeviceId === 'function') {
        const id = window.AndroidNative.getDeviceId();
        if (id && id.length >= 24) return 'android-' + id;
      }
    } catch (_) {}
    try {
      if (location.hostname === '127.0.0.1' || location.hostname === 'localhost') {
        const response = await fetch('/__license/device-id', { cache: 'no-store' });
        if (response.ok) {
          const result = await response.json();
          if (result.deviceId) return result.deviceId;
        }
      }
    } catch (_) {}
    let id = localStorage.getItem(FALLBACK_DEVICE_KEY);
    if (!id) {
      id = uuid();
      localStorage.setItem(FALLBACK_DEVICE_KEY, id);
    }
    return 'install-' + id;
  }

  function loadCache() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); } catch (_) { return null; }
  }

  function saveCache(result) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      deviceId: result.deviceId,
      status: result.status,
      role: result.role === 'developer' ? 'developer' : 'user',
      offlineUntil: result.offlineUntil || null,
      checkedAt: new Date().toISOString()
    }));
  }

  let currentRole = 'user';
  function getRole() {
    if (currentRole === 'developer') return 'developer';
    const cache = loadCache();
    return (cache && cache.role === 'developer') ? 'developer' : 'user';
  }
  function isDeveloper() {
    return getRole() === 'developer';
  }

  function clearCache() { localStorage.removeItem(STORAGE_KEY); }

  function canUseOffline(cache, deviceId) {
    return cache && cache.deviceId === deviceId && cache.status === 'active' &&
      cache.offlineUntil && new Date(cache.offlineUntil).getTime() > Date.now();
  }

  function platform() {
    if (window.AndroidNative) return 'Android app';
    if (/Windows/i.test(navigator.userAgent)) return 'Windows app';
    return 'Browser app';
  }

  async function check(deviceId) {
    const response = await fetch(CONFIG.SERVICE_URL.replace(/\/$/, '') + '/v1/activation/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId, platform: platform(), appVersion: CONFIG.APP_VERSION || 'unknown' })
    });
    if (!response.ok) throw new Error('The activation service could not be reached.');
    const result = await response.json();
    if (!result || !['pending', 'active', 'revoked'].includes(result.status)) throw new Error('Invalid activation response.');
    result.deviceId = deviceId;
    if (result.status === 'active') saveCache(result); else clearCache();
    return result;
  }

  function setStatus(title, message, detail, canRetry) {
    const titleEl = document.getElementById('license-title');
    const messageEl = document.getElementById('license-message');
    const codeEl = document.getElementById('license-device-code');
    const retryEl = document.getElementById('license-retry');
    if (titleEl) titleEl.textContent = title;
    if (messageEl) messageEl.textContent = message;
    if (codeEl) codeEl.textContent = detail || '';
    if (retryEl) retryEl.hidden = !canRetry;
  }

  function showGate() { document.documentElement.classList.add('license-locked'); }
  function unlock() {
    document.documentElement.classList.remove('license-locked');
    const gate = document.getElementById('license-gate');
    if (gate) gate.setAttribute('aria-hidden', 'true');
    if (!started && typeof startup === 'function') {
      started = true;
      startup();
    }
    if (window.InvoiceScanner && typeof window.InvoiceScanner.syncAiLockState === 'function') {
      window.InvoiceScanner.syncAiLockState();
    }
  }

  async function verify() {
    if (!CONFIG.ENFORCED) { unlock(); return; }
    showGate();
    const deviceId = await getDeviceId();
    const cache = loadCache();
    try {
      const result = await check(deviceId);
      currentRole = result.role === 'developer' ? 'developer' : 'user';
      if (result.status === 'active') { unlock(); return; }
      if (result.status === 'revoked') {
        setStatus('Access removed', 'This device has been blocked. Contact the app owner if this is unexpected.', deviceId, true);
        return;
      }
      setStatus('Approval needed', 'Send the device code below to the app owner. The app will open once it is approved.', deviceId, true);
    } catch (_) {
      if (canUseOffline(cache, deviceId)) {
        currentRole = (cache && cache.role === 'developer') ? 'developer' : 'user';
        unlock();
        return;
      }
      setStatus('Activation check needed', OFFLINE_MESSAGE, deviceId, true);
    }
  }

  window.LicenseGate = {
    start(fn) { startup = fn; verify(); },
    retry() { verify(); },
    refreshRole() { return verify(); },
    getDeviceId,
    getRole,
    isDeveloper
  };
}());
