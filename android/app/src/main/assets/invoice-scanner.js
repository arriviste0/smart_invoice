/* Smart Invoice Scanner & Batch Importer (Groq Vision API + Local PaddleOCR + In-Browser Fallback) */
(function () {
  'use strict';

  const SETTINGS_KEY = 'vyapar_ocr_settings_v1';
  const PROVIDERS = {
    groq: {
      label: 'Groq Vision',
      defaultModel: 'qwen/qwen3.8-27b',
      models: ['qwen/qwen3.8-27b', 'meta-models/muse-spark-open'],
      keyLabel: 'Groq API Key (leave blank if using Worker proxy)',
      keyPlaceholder: 'gsk_...',
      maxImages: 3
    },
    gemini: {
      label: 'Google Gemini',
      defaultModel: 'gemini-3.8-flash',
      models: ['gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-2.5-flash'],
      keyLabel: 'Google Gemini API Key',
      keyPlaceholder: 'AIza...',
      maxImages: 5
    },
    openai: {
      label: 'ChatGPT (OpenAI)',
      defaultModel: 'gpt-4o-mini',
      models: ['gpt-4o-mini', 'gpt-4o'],
      keyLabel: 'OpenAI API Key',
      keyPlaceholder: 'sk-...',
      maxImages: 5
    },
    claude: {
      label: 'Anthropic Claude',
      defaultModel: 'claude-sonnet-4-5',
      models: ['claude-sonnet-4-5', 'claude-haiku-4-5'],
      keyLabel: 'Anthropic API Key',
      keyPlaceholder: 'sk-ant-...',
      maxImages: 5
    },
    documentai: {
      label: 'Google Document AI',
      defaultModel: 'invoice-parser',
      models: ['invoice-parser'],
      keyLabel: 'OAuth Access Token (Bearer) or API Key',
      keyPlaceholder: 'ya29.... or AIza...',
      needsEndpoint: true,
      maxImages: 1
    }
  };
  const DEPRECATED_GROQ_MODELS = new Set([
    'meta-llama/llama-4-scout-17b-16e-instruct',
    'meta-llama/llama-4-maverick-17b-128e-instruct'
  ]);
  const DEFAULT_SETTINGS = {
    aiProvider: 'groq',
    paddleUrl: 'http://127.0.0.1:8765',
    autoAddNewStock: true,
    autoSyncStockQty: true,
    providers: {
      groq: { apiKey: '', model: 'qwen/qwen3.8-27b', endpoint: '' },
      gemini: { apiKey: '', model: 'gemini-3.8-flash', endpoint: '' },
      openai: { apiKey: '', model: 'gpt-4o-mini', endpoint: '' },
      claude: { apiKey: '', model: 'claude-sonnet-4-5', endpoint: '' },
      documentai: { apiKey: '', model: 'invoice-parser', endpoint: '' }
    }
  };

  let queuedFiles = [];
  let stockQueuedFiles = [];
  let scannedInvoices = [];
  let activeCameraStream = null;
  let cameraTarget = 'invoice';
  let lastEngineUsed = '';
  let defaultUploadContext = 'auto';
  let envLoadPromise = null;
  let serverEnvDefaults = { aiProvider: '', paddleUrl: '', providers: {} };

  function cloneDefaults() {
    return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  }

  function getBakedProviderConfig(pid, baseProviders) {
    const baked = (window.VYAPAR_OCR_CONFIG && typeof window.VYAPAR_OCR_CONFIG === 'object') ? window.VYAPAR_OCR_CONFIG : {};
    const srvP = (serverEnvDefaults.providers && serverEnvDefaults.providers[pid]) || {};
    const bakedP = (baked.providers && baked.providers[pid]) || {};
    const defP = baseProviders[pid];
    const legacyBakedKey = pid === 'groq' ? (baked.groqApiKey || '') : '';
    const legacyBakedModel = pid === 'groq' ? (baked.groqModel || '') : '';

    let model = srvP.model || bakedP.model || legacyBakedModel || defP.model;
    if (pid === 'groq' && DEPRECATED_GROQ_MODELS.has(model)) model = defP.model;

    return {
      apiKey: srvP.apiKey || bakedP.apiKey || legacyBakedKey || '',
      model,
      endpoint: srvP.endpoint || bakedP.endpoint || ''
    };
  }

  function loadSettings() {
    const baked = (window.VYAPAR_OCR_CONFIG && typeof window.VYAPAR_OCR_CONFIG === 'object') ? window.VYAPAR_OCR_CONFIG : {};
    const base = cloneDefaults();
    let parsed = {};
    try { parsed = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {}; } catch (_) {}

    const defaultProvider = PROVIDERS[serverEnvDefaults.aiProvider] ? serverEnvDefaults.aiProvider
      : (PROVIDERS[baked.aiProvider] ? baked.aiProvider : base.aiProvider);
    const aiProvider = PROVIDERS[parsed.aiProvider] ? parsed.aiProvider : defaultProvider;
    const paddleUrl = (parsed.paddleUrl || serverEnvDefaults.paddleUrl || baked.paddleUrl || base.paddleUrl).replace(/\/$/, '');
    const providers = {};

    Object.keys(PROVIDERS).forEach(pid => {
      const bakedCfg = getBakedProviderConfig(pid, base.providers);
      const savedP = (parsed.providers && parsed.providers[pid]) || {};

      // Backwards compatibility with legacy flat groqApiKey / groqModel fields
      const legacySavedKey = pid === 'groq' ? (parsed.groqApiKey || '') : '';
      const legacySavedModel = pid === 'groq' ? (parsed.groqModel || '') : '';
      let customApiKey = (savedP.apiKey || legacySavedKey || '').trim();
      if (customApiKey && bakedCfg.apiKey && customApiKey === bakedCfg.apiKey) {
        customApiKey = '';
      }

      let model = savedP.model || legacySavedModel || bakedCfg.model;
      if (pid === 'groq' && DEPRECATED_GROQ_MODELS.has(model)) model = base.providers.groq.model;

      providers[pid] = {
        apiKey: customApiKey || bakedCfg.apiKey || '',
        customApiKey,
        hasCustomKey: Boolean(customApiKey),
        hasDefaultKey: Boolean(bakedCfg.apiKey) || (pid === 'groq' && !!getWorkerProxyUrl()),
        model,
        endpoint: savedP.endpoint || bakedCfg.endpoint || ''
      };
    });

    return { aiProvider, paddleUrl, autoAddNewStock: parsed.autoAddNewStock !== false, autoSyncStockQty: parsed.autoSyncStockQty !== false, providers };
  }

  function saveSettings(partial) {
    const cur = loadSettings();
    const base = cloneDefaults();
    let parsed = {};
    try { parsed = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {}; } catch (_) {}
    const storedProviders = {};

    Object.keys(PROVIDERS).forEach(pid => {
      const bakedCfg = getBakedProviderConfig(pid, base.providers);
      const prevCustom = cur.providers[pid] ? cur.providers[pid].customApiKey : '';
      const patchP = partial && partial.providers && partial.providers[pid];
      const nextCustom = patchP && Object.prototype.hasOwnProperty.call(patchP, 'apiKey')
        ? String(patchP.apiKey || '').trim()
        : prevCustom;
      const sanitizedCustom = (nextCustom && bakedCfg.apiKey && nextCustom === bakedCfg.apiKey) ? '' : nextCustom;
      storedProviders[pid] = {
        apiKey: sanitizedCustom,
        model: (patchP && patchP.model) || (cur.providers[pid] && cur.providers[pid].model) || bakedCfg.model,
        endpoint: patchP && Object.prototype.hasOwnProperty.call(patchP, 'endpoint')
          ? String(patchP.endpoint || '').trim()
          : ((cur.providers[pid] && cur.providers[pid].endpoint) || '')
      };
    });

    const next = {
      aiProvider: (partial && partial.aiProvider) || cur.aiProvider,
      paddleUrl: (partial && partial.paddleUrl) || cur.paddleUrl,
      autoAddNewStock: partial && Object.prototype.hasOwnProperty.call(partial, 'autoAddNewStock') ? partial.autoAddNewStock : cur.autoAddNewStock,
      autoSyncStockQty: partial && Object.prototype.hasOwnProperty.call(partial, 'autoSyncStockQty') ? partial.autoSyncStockQty : cur.autoSyncStockQty,
      providers: storedProviders
    };
    if (parsed.groqApiKey) delete next.groqApiKey;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    syncSettingsInputs();
    return loadSettings();
  }

  function populateProviderFields(providerId, settingsObj) {
    const pid = PROVIDERS[providerId] ? providerId : 'groq';
    const meta = PROVIDERS[pid];
    const s = settingsObj || loadSettings();
    const pCfg = (s.providers && s.providers[pid]) || { apiKey: '', customApiKey: '', hasCustomKey: false, hasDefaultKey: false, model: meta.defaultModel, endpoint: '' };

    const provEl = document.getElementById('cfg_ai_provider');
    const keyEl = document.getElementById('cfg_ai_api_key');
    const keyLbl = document.getElementById('cfg_ai_key_label');
    const toggleBtn = document.getElementById('cfg_ai_key_toggle_btn');
    const clearBtn = document.getElementById('cfg_ai_key_clear_btn');
    const statusEl = document.getElementById('cfg_ai_key_status');
    const modEl = document.getElementById('cfg_ai_model');
    const modGrp = document.getElementById('cfg_ai_model_group');
    const epGrp = document.getElementById('cfg_ai_endpoint_group');
    const epEl = document.getElementById('cfg_ai_endpoint');
    const listEl = document.getElementById('ai-model-options');

    if (provEl) provEl.value = pid;
    if (keyLbl) keyLbl.textContent = meta.keyLabel;
    if (keyEl) {
      keyEl.type = 'password';
      if (pCfg.hasCustomKey) {
        keyEl.value = pCfg.customApiKey;
        keyEl.placeholder = meta.keyPlaceholder;
      } else {
        keyEl.value = '';
        keyEl.placeholder = pCfg.hasDefaultKey
          ? 'Built-in API key active (hidden) — enter your own to override'
          : meta.keyPlaceholder;
      }
    }
    if (toggleBtn) {
      toggleBtn.textContent = 'Show';
      toggleBtn.style.display = pCfg.hasCustomKey ? '' : 'none';
    }
    if (clearBtn) {
      clearBtn.style.display = pCfg.hasCustomKey ? '' : 'none';
      clearBtn.textContent = pCfg.hasDefaultKey ? 'Use Default' : 'Clear Key';
    }
    if (statusEl) {
      if (pCfg.hasCustomKey) {
        statusEl.textContent = 'Using your own API key. Click Show to view or edit it.';
        statusEl.style.color = '#166534';
      } else if (pCfg.hasDefaultKey) {
        statusEl.textContent = 'Default API key is active and hidden. You can change the model below, or enter your own API key above.';
        statusEl.style.color = '#475569';
      } else {
        statusEl.textContent = 'No built-in API key for this provider. Enter your own API key above to use it.';
        statusEl.style.color = '#64748b';
      }
    }
    if (modGrp) modGrp.style.display = meta.needsEndpoint ? 'none' : '';
    if (modEl) {
      modEl.placeholder = meta.defaultModel;
      modEl.value = pCfg.model || meta.defaultModel;
    }
    if (epGrp) epGrp.style.display = meta.needsEndpoint ? '' : 'none';
    if (epEl) epEl.value = pCfg.endpoint || '';
    if (listEl) {
      listEl.innerHTML = meta.models.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
    }
  }

  function onApiKeyInput(val) {
    const keyEl = document.getElementById('cfg_ai_api_key');
    const toggleBtn = document.getElementById('cfg_ai_key_toggle_btn');
    const hasTyped = String(val || '').trim().length > 0;
    if (toggleBtn) toggleBtn.style.display = hasTyped ? '' : 'none';
    if (!hasTyped && keyEl) {
      keyEl.type = 'password';
      if (toggleBtn) toggleBtn.textContent = 'Show';
    }
  }

  function clearCustomApiKey() {
    const provEl = document.getElementById('cfg_ai_provider');
    const pid = (provEl && PROVIDERS[provEl.value]) ? provEl.value : 'groq';
    saveSettings({ providers: { [pid]: { apiKey: '' } } });
    if (typeof showToast === 'function') showToast('Custom API key cleared (using default if available)');
  }

  function syncSettingsInputs() {
    const s = loadSettings();
    const urlEl = document.getElementById('cfg_paddle_url');
    if (urlEl) urlEl.value = s.paddleUrl || DEFAULT_SETTINGS.paddleUrl;
    populateProviderFields(s.aiProvider, s);
  }

  function onProviderSelectChange(providerId) {
    populateProviderFields(providerId, loadSettings());
  }

  function parseEnvText(text) {
    const out = {};
    String(text || '').split(/\r?\n/).forEach(rawLine => {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) return;
      const clean = line.replace(/^export\s+/i, '');
      const eq = clean.indexOf('=');
      if (eq <= 0) return;
      const key = clean.slice(0, eq).trim().toUpperCase();
      let val = clean.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && val) out[key] = val;
    });
    return out;
  }

  function applyEnvObject(envMap) {
    const patch = { providers: {} };
    const appliedKeys = [];
    if (envMap.AI_PROVIDER && PROVIDERS[envMap.AI_PROVIDER.toLowerCase()]) {
      patch.aiProvider = envMap.AI_PROVIDER.toLowerCase();
      appliedKeys.push('AI_PROVIDER');
    }
    if (envMap.PADDLE_OCR_URL) {
      patch.paddleUrl = envMap.PADDLE_OCR_URL.replace(/\/$/, '');
      appliedKeys.push('PADDLE_OCR_URL');
    }
    const mapProviderEnv = (pid, keyVar, modelVar, epVar) => {
      const p = {};
      if (envMap[keyVar]) { p.apiKey = envMap[keyVar]; appliedKeys.push(keyVar); }
      if (envMap[modelVar]) { p.model = envMap[modelVar]; appliedKeys.push(modelVar); }
      if (epVar && envMap[epVar]) { p.endpoint = envMap[epVar]; appliedKeys.push(epVar); }
      if (Object.keys(p).length) patch.providers[pid] = p;
    };
    mapProviderEnv('groq', 'GROQ_API_KEY', 'GROQ_MODEL');
    mapProviderEnv('gemini', 'GEMINI_API_KEY', 'GEMINI_MODEL');
    mapProviderEnv('openai', 'OPENAI_API_KEY', 'OPENAI_MODEL');
    mapProviderEnv('claude', 'CLAUDE_API_KEY', 'CLAUDE_MODEL');
    mapProviderEnv('documentai', 'DOCUMENT_AI_TOKEN', null, 'DOCUMENT_AI_ENDPOINT');

    if (appliedKeys.length) saveSettings(patch);
    return appliedKeys;
  }

  function isDeveloperUnlocked() {
    return !!(window.LicenseGate && typeof window.LicenseGate.isDeveloper === 'function' && window.LicenseGate.isDeveloper());
  }

  function syncAiLockState() {
    const dev = isDeveloperUnlocked();
    const lockedBox = document.getElementById('ai-settings-locked-box');
    const unlockedBody = document.getElementById('ai-settings-unlocked-body');
    const envActions = document.getElementById('ai-settings-env-actions');
    const devCodeEl = document.getElementById('ai-lock-device-code');
    if (lockedBox) lockedBox.style.display = dev ? 'none' : 'block';
    if (unlockedBody) unlockedBody.style.display = dev ? 'block' : 'none';
    if (envActions) envActions.style.display = dev ? 'flex' : 'none';
    if (!dev && devCodeEl && window.LicenseGate && typeof window.LicenseGate.getDeviceId === 'function') {
      window.LicenseGate.getDeviceId().then(id => {
        if (devCodeEl && id) devCodeEl.textContent = id;
      }).catch(() => {});
    }
    if (dev) syncSettingsInputs();
  }

  async function importEnvFile(file) {
    if (!isDeveloperUnlocked()) {
      alert('Only accessed by admin — contact developer to unlock AI settings.');
      return;
    }
    if (!file) return;
    const text = await file.text();
    const applied = applyEnvObject(parseEnvText(text));
    if (!applied.length) {
      alert('No supported AI/OCR keys found in that .env file.');
      return;
    }
    if (typeof showToast === 'function') showToast('Loaded .env (' + applied.join(', ') + ')');
  }

  async function tryLoadLocalServerEnv() {
    if (location.hostname !== '127.0.0.1' && location.hostname !== 'localhost') return;
    try {
      const res = await fetch('/__ocr/env', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      const srv = { aiProvider: '', paddleUrl: '', providers: {} };
      if (data.AI_PROVIDER && PROVIDERS[data.AI_PROVIDER.toLowerCase()]) {
        srv.aiProvider = data.AI_PROVIDER.toLowerCase();
      }
      if (data.PADDLE_OCR_URL) srv.paddleUrl = data.PADDLE_OCR_URL.replace(/\/$/, '');
      if (data.GROQ_API_KEY || data.GROQ_MODEL) srv.providers.groq = { apiKey: data.GROQ_API_KEY || '', model: data.GROQ_MODEL || '' };
      if (data.GEMINI_API_KEY || data.GEMINI_MODEL) srv.providers.gemini = { apiKey: data.GEMINI_API_KEY || '', model: data.GEMINI_MODEL || '' };
      if (data.OPENAI_API_KEY || data.OPENAI_MODEL) srv.providers.openai = { apiKey: data.OPENAI_API_KEY || '', model: data.OPENAI_MODEL || '' };
      if (data.CLAUDE_API_KEY || data.CLAUDE_MODEL) srv.providers.claude = { apiKey: data.CLAUDE_API_KEY || '', model: data.CLAUDE_MODEL || '' };
      if (data.DOCUMENT_AI_TOKEN || data.DOCUMENT_AI_ENDPOINT) {
        srv.providers.documentai = { apiKey: data.DOCUMENT_AI_TOKEN || '', endpoint: data.DOCUMENT_AI_ENDPOINT || '' };
      }
      serverEnvDefaults = srv;
      syncSettingsInputs();
    } catch (_) {}
  }

  function toggleKeyVisibility(inputId, btn) {
    const inp = document.getElementById(inputId);
    if (!inp) return;
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    if (btn) btn.textContent = show ? 'Hide' : 'Show';
  }

  function saveOcrSettingsFromForm() {
    if (!isDeveloperUnlocked()) {
      alert('Only accessed by admin — contact developer to unlock AI settings.');
      return;
    }
    const provEl = document.getElementById('cfg_ai_provider');
    const keyEl = document.getElementById('cfg_ai_api_key');
    const modEl = document.getElementById('cfg_ai_model');
    const epEl = document.getElementById('cfg_ai_endpoint');
    const urlEl = document.getElementById('cfg_paddle_url');
    const pid = (provEl && PROVIDERS[provEl.value]) ? provEl.value : 'groq';
    const meta = PROVIDERS[pid];

    saveSettings({
      aiProvider: pid,
      paddleUrl: ((urlEl && urlEl.value.trim()) || DEFAULT_SETTINGS.paddleUrl).replace(/\/$/, ''),
      providers: {
        [pid]: {
          apiKey: keyEl ? keyEl.value.trim() : '',
          model: (modEl && modEl.value.trim()) || meta.defaultModel,
          endpoint: epEl ? epEl.value.trim() : ''
        }
      }
    });
    if (typeof showToast === 'function') showToast(`${meta.label} settings saved`);
    checkPaddleHealth();
  }

  function mountUploadPanel(targetView) {
    const uploadPanel = document.getElementById('bill-upload-panel');
    if (!uploadPanel) return;
    if (targetView === 'create-purchase') {
      const purForm = document.getElementById('purchase-form');
      if (purForm && purForm.parentNode && uploadPanel.nextSibling !== purForm) {
        purForm.parentNode.insertBefore(uploadPanel, purForm);
      }
    } else {
      const billForm = document.getElementById('bill-form');
      if (billForm && billForm.parentNode && uploadPanel.nextSibling !== billForm) {
        billForm.parentNode.insertBefore(uploadPanel, billForm);
      }
    }
    const titleEl = document.getElementById('scan-upload-panel-title');
    const descEl = document.getElementById('scan-upload-panel-desc');
    if (titleEl) {
      titleEl.textContent = defaultUploadContext === 'purchase'
        ? 'Upload or Scan Purchase Bill(s)'
        : (defaultUploadContext === 'sale' ? 'Upload or Scan Invoice(s)' : 'Upload or Scan Single / Multiple Bills');
    }
    if (descEl) {
      descEl.textContent = defaultUploadContext === 'purchase'
        ? 'Supports supplier bills (JPG, PNG, WebP, PDF). Scans with AI or Local OCR, adds new stock items & supplier details automatically.'
        : 'Supports photos (JPG, PNG, WebP) and PDFs. Save each scanned bill as a Sales Invoice or Purchase Bill — automatically syncing clients, suppliers, stock & ledger.';
    }
  }

  function setCreateEntryMode(mode, contextOverride) {
    const isUpload = mode === 'upload';
    if (isUpload) {
      defaultUploadContext = contextOverride || 'sale';
      mountUploadPanel('create');
    }
    const manualBtn = document.getElementById('mode-btn-manual');
    const uploadBtn = document.getElementById('mode-btn-upload');
    const billForm = document.getElementById('bill-form');
    const uploadPanel = document.getElementById('bill-upload-panel');
    const formTitle = document.getElementById('bill-form-title');
    if (manualBtn) {
      manualBtn.classList.toggle('btn-primary', !isUpload);
      manualBtn.classList.toggle('btn-secondary', isUpload);
    }
    if (uploadBtn) {
      uploadBtn.classList.toggle('btn-primary', isUpload);
      uploadBtn.classList.toggle('btn-secondary', !isUpload);
    }
    if (formTitle) {
      if (isUpload && defaultUploadContext === 'auto') formTitle.textContent = 'Upload & Scan Bills';
      else if (typeof editingBillId !== 'undefined' && editingBillId) formTitle.textContent = formTitle.textContent || 'Edit Invoice';
      else formTitle.textContent = 'New Tax Invoice';
    }
    if (billForm) billForm.style.display = isUpload ? 'none' : '';
    if (uploadPanel) uploadPanel.style.display = isUpload ? 'block' : 'none';
    if (isUpload) {
      syncSettingsInputs();
      checkPaddleHealth();
    }
  }

  function setPurchaseEntryMode(mode) {
    const isUpload = mode === 'upload';
    const manualBtn = document.getElementById('pur-mode-btn-manual');
    const uploadBtn = document.getElementById('pur-mode-btn-upload');
    const purForm = document.getElementById('purchase-form');
    const uploadPanel = document.getElementById('bill-upload-panel');
    if (isUpload) {
      defaultUploadContext = 'purchase';
      mountUploadPanel('create-purchase');
    }
    if (manualBtn) {
      manualBtn.classList.toggle('btn-primary', !isUpload);
      manualBtn.classList.toggle('btn-secondary', isUpload);
    }
    if (uploadBtn) {
      uploadBtn.classList.toggle('btn-primary', isUpload);
      uploadBtn.classList.toggle('btn-secondary', !isUpload);
    }
    if (purForm) purForm.style.display = isUpload ? 'none' : '';
    if (uploadPanel) uploadPanel.style.display = isUpload ? 'block' : 'none';
    if (isUpload) {
      syncSettingsInputs();
      checkPaddleHealth();
    }
  }

  function openUploadWorkspace(context = 'auto') {
    if (typeof initDefaultForm === 'function') initDefaultForm();
    if (typeof switchView === 'function') switchView('create');
    setCreateEntryMode('upload', context);
  }

  function openUploadChoiceModal() {
    const modal = document.getElementById('upload-type-modal');
    if (modal) {
      modal.classList.add('active');
      return;
    }
    openUploadWorkspace('auto');
  }

  function closeUploadChoiceModal() {
    const modal = document.getElementById('upload-type-modal');
    if (modal) modal.classList.remove('active');
  }

  function chooseUploadType(type) {
    closeUploadChoiceModal();
    if (type === 'purchase') {
      if (typeof openPurchaseModal === 'function') openPurchaseModal(null);
      setPurchaseEntryMode('upload');
      return;
    }
    openUploadWorkspace('sale');
  }

  async function checkPaddleHealth() {
    const badge = document.getElementById('paddle-health-badge');
    if (!badge) return false;
    const url = loadSettings().paddleUrl.replace(/\/$/, '');
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 1400);
      const res = await fetch(url + '/health', { signal: ctrl.signal });
      clearTimeout(timer);
      if (res.ok) {
        badge.textContent = 'Local PaddleOCR server connected';
        badge.style.background = '#dcfce7';
        badge.style.color = '#166534';
        return true;
      }
    } catch (_) {}
    badge.textContent = 'Local server offline (will use browser OCR fallback or start Start-PaddleOCR.bat)';
    badge.style.background = '#fef3c7';
    badge.style.color = '#92400e';
    return false;
  }

  function getFileBadgeMeta(file) {
    const name = String((file && file.name) || '').toLowerCase();
    const mime = String((file && file.type) || '').toLowerCase();
    if (mime === 'application/pdf' || /\.pdf$/i.test(name)) return { kind: 'pdf', badge: 'PDF', bg: '#fee2e2', color: '#b91c1c' };
    if (/\.(xlsx|xls|xlsm|xlsb|ods)$/i.test(name) || /spreadsheet|excel/i.test(mime)) return { kind: 'spreadsheet', badge: 'XLSX', bg: '#dcfce7', color: '#15803d' };
    if (/\.(csv|tsv)$/i.test(name) || /csv|tab-separated/i.test(mime)) return { kind: 'spreadsheet', badge: 'CSV', bg: '#dcfce7', color: '#166534' };
    if (/\.(docx|doc)$/i.test(name) || /wordprocessingml|msword/i.test(mime)) return { kind: 'docx', badge: 'DOC', bg: '#dbeafe', color: '#1d4ed8' };
    if (/\.(txt|json|xml|html|htm|md)$/i.test(name) || mime.startsWith('text/') || mime === 'application/json') return { kind: 'text', badge: 'TXT', bg: '#f1f5f9', color: '#334155' };
    return { kind: 'image', badge: 'IMG', bg: '#e0e7ff', color: '#3730a3' };
  }

  function renderQueueThumb(f, sizePx) {
    if (f.previewUrl) {
      return `<img src="${f.previewUrl}" alt="" style="width:${sizePx}px;height:${sizePx}px;object-fit:cover;border-radius:6px;border:1px solid #e2e8f0;flex-shrink:0;">`;
    }
    const bg = f.badgeBg || '#fee2e2';
    const col = f.badgeColor || '#b91c1c';
    return `<div style="width:${sizePx}px;height:${sizePx}px;border-radius:6px;background:${bg};color:${col};display:flex;align-items:center;justify-content:center;font-weight:800;font-size:0.68rem;flex-shrink:0;">${esc(f.badge || 'DOC')}</div>`;
  }

  function addFiles(fileList) {
    const incoming = Array.from(fileList || []).filter(Boolean);
    if (!incoming.length) return;
    incoming.forEach(file => {
      const id = 'doc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
      const meta = getFileBadgeMeta(file);
      const item = {
        id,
        file,
        name: file.name || ('scan_' + queuedFiles.length + '.jpg'),
        mimeType: file.type || (meta.kind === 'pdf' ? 'application/pdf' : 'application/octet-stream'),
        kind: meta.kind,
        isPdf: meta.kind === 'pdf',
        badge: meta.badge,
        badgeBg: meta.bg,
        badgeColor: meta.color,
        previewUrl: meta.kind === 'image' ? URL.createObjectURL(file) : ''
      };
      queuedFiles.push(item);
    });
    renderQueue();
  }

  function removeQueuedFile(id) {
    const idx = queuedFiles.findIndex(f => f.id === id);
    if (idx !== -1) {
      if (queuedFiles[idx].previewUrl) URL.revokeObjectURL(queuedFiles[idx].previewUrl);
      queuedFiles.splice(idx, 1);
    }
    renderQueue();
  }

  function clearQueue() {
    queuedFiles.forEach(f => { if (f.previewUrl) URL.revokeObjectURL(f.previewUrl); });
    queuedFiles = [];
    scannedInvoices = [];
    renderQueue();
    renderReviewList();
  }

  function renderQueue() {
    const queueEl = document.getElementById('scan-file-queue');
    const countEl = document.getElementById('scan-queue-count');
    if (!queueEl) return;

    if (countEl) countEl.textContent = queuedFiles.length ? `${queuedFiles.length} document${queuedFiles.length > 1 ? 's' : ''} ready` : 'No documents selected';

    if (!queuedFiles.length) {
      queueEl.innerHTML = '';
      return;
    }

    queueEl.innerHTML = queuedFiles.map(f => `
      <div style="display:flex;align-items:center;gap:10px;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:8px 10px;">
        ${renderQueueThumb(f, 42)}
        <div style="flex:1;min-width:0;">
          <div style="font-size:0.84rem;font-weight:700;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(f.name)}</div>
          <div style="font-size:0.72rem;color:#64748b;">${esc(f.badge || 'DOC')} • ${(f.file.size / 1024).toFixed(1)} KB</div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" style="padding:3px 8px;font-size:0.75rem;" onclick="InvoiceScanner.removeQueuedFile('${f.id}')">Remove</button>
      </div>
    `).join('');
  }

  // Camera capture modal for desktop/mobile webcams
  async function openCameraCapture(target = 'invoice') {
    cameraTarget = target === 'stock' ? 'stock' : 'invoice';
    const modal = document.getElementById('scan-camera-modal');
    const video = document.getElementById('scan-camera-video');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const nativeCam = document.getElementById(cameraTarget === 'stock' ? 'stock-scan-camera-input' : 'scan-camera-input');
      if (nativeCam) nativeCam.click();
      return;
    }
    try {
      activeCameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      if (video) video.srcObject = activeCameraStream;
      if (modal) modal.classList.add('active');
    } catch (_) {
      const nativeCam = document.getElementById(cameraTarget === 'stock' ? 'stock-scan-camera-input' : 'scan-camera-input');
      if (nativeCam) nativeCam.click();
    }
  }

  function closeCameraCapture() {
    const modal = document.getElementById('scan-camera-modal');
    const video = document.getElementById('scan-camera-video');
    if (activeCameraStream) {
      activeCameraStream.getTracks().forEach(t => t.stop());
      activeCameraStream = null;
    }
    if (video) video.srcObject = null;
    if (modal) modal.classList.remove('active');
  }

  function snapCameraPhoto() {
    const video = document.getElementById('scan-camera-video');
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    canvas.toBlob(blob => {
      if (!blob) return;
      const file = new File([blob], `camera_${cameraTarget}_${Date.now()}.jpg`, { type: 'image/jpeg' });
      if (cameraTarget === 'stock') addStockFiles([file]);
      else addFiles([file]);
      if (typeof showToast === 'function') showToast('Captured page added to queue');
    }, 'image/jpeg', 0.92);
  }

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        resolve(res.includes(',') ? res.split(',')[1] : res);
      };
      reader.onerror = () => reject(new Error('Could not read ' + file.name));
      reader.readAsDataURL(file);
    });
  }

  function enhanceImageForOcr(dataUrl, opts = {}) {
    const mode = opts.mode || 'clean';
    const rotateDeg = opts.rotateDeg || 0;
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const swap = rotateDeg === 90 || rotateDeg === 270;
        let width = swap ? img.height : img.width;
        let height = swap ? img.width : img.height;
        const minW = 1800;
        const maxW = 2600;
        if (width < minW) {
          const s = Math.min(3.2, minW / Math.max(1, width));
          width = Math.round(width * s);
          height = Math.round(height * s);
        } else if (width > maxW) {
          const s = maxW / width;
          width = Math.round(width * s);
          height = Math.round(height * s);
        }
        const pad = 36;
        const canvas = document.createElement('canvas');
        canvas.width = width + pad * 2;
        canvas.height = height + pad * 2;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.save();
        ctx.translate(canvas.width / 2, canvas.height / 2);
        if (rotateDeg) ctx.rotate((rotateDeg * Math.PI) / 180);
        const drawW = swap ? height : width;
        const drawH = swap ? width : height;
        ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
        ctx.restore();

        try {
          const cw = canvas.width;
          const ch = canvas.height;
          const imgData = ctx.getImageData(0, 0, cw, ch);
          const d = imgData.data;
          const total = cw * ch;
          const gray = new Uint8Array(total);
          for (let p = 0, i = 0; p < total; p++, i += 4) {
            gray[p] = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
          }

          // Coarse block white-point background estimation to remove shadows/lighting tint
          const gCols = 24;
          const gRows = 24;
          const bgGrid = new Float32Array(gCols * gRows);
          const cellW = cw / gCols;
          const cellH = ch / gRows;
          for (let gy = 0; gy < gRows; gy++) {
            const y0 = Math.floor(gy * cellH);
            const y1 = Math.min(ch, Math.ceil((gy + 1) * cellH));
            for (let gx = 0; gx < gCols; gx++) {
              const x0 = Math.floor(gx * cellW);
              const x1 = Math.min(cw, Math.ceil((gx + 1) * cellW));
              let top1 = 0, top2 = 0;
              const stepY = Math.max(1, Math.floor((y1 - y0) / 8));
              const stepX = Math.max(1, Math.floor((x1 - x0) / 8));
              for (let y = y0; y < y1; y += stepY) {
                const rowOff = y * cw;
                for (let x = x0; x < x1; x += stepX) {
                  const v = gray[rowOff + x];
                  if (v >= top1) { top2 = top1; top1 = v; }
                  else if (v > top2) { top2 = v; }
                }
              }
              bgGrid[gy * gCols + gx] = Math.max(95, (top1 + top2) * 0.5 || 245);
            }
          }

          const norm = new Uint8Array(total);
          const hist = mode === 'binary' ? new Uint32Array(256) : null;
          for (let y = 0; y < ch; y++) {
            const fy = Math.min(gRows - 1.001, (y / Math.max(1, ch - 1)) * (gRows - 1));
            const gy0 = Math.floor(fy), wy = fy - gy0;
            const gy1 = Math.min(gRows - 1, gy0 + 1);
            const rowOff = y * cw;
            for (let x = 0; x < cw; x++) {
              const fx = Math.min(gCols - 1.001, (x / Math.max(1, cw - 1)) * (gCols - 1));
              const gx0 = Math.floor(fx), wx = fx - gx0;
              const gx1 = Math.min(gCols - 1, gx0 + 1);
              const bg00 = bgGrid[gy0 * gCols + gx0];
              const bg10 = bgGrid[gy0 * gCols + gx1];
              const bg01 = bgGrid[gy1 * gCols + gx0];
              const bg11 = bgGrid[gy1 * gCols + gx1];
              const bg = (bg00 * (1 - wx) + bg10 * wx) * (1 - wy) + (bg01 * (1 - wx) + bg11 * wx) * wy;
              let v = Math.min(255, Math.round((gray[rowOff + x] / bg) * 248));
              if (mode === 'clean') {
                v = v > 218 ? 255 : Math.max(0, Math.min(255, Math.round((v - 16) * 1.1)));
              }
              norm[rowOff + x] = v;
              if (hist) hist[v]++;
            }
          }

          let threshold = 170;
          if (hist) {
            let sumAll = 0;
            for (let t = 0; t < 256; t++) sumAll += t * hist[t];
            let sumB = 0, wB = 0, maxVar = -1;
            for (let t = 0; t < 256; t++) {
              wB += hist[t];
              if (!wB) continue;
              const wF = total - wB;
              if (!wF) break;
              sumB += t * hist[t];
              const mB = sumB / wB;
              const mF = (sumAll - sumB) / wF;
              const between = wB * wF * (mB - mF) * (mB - mF);
              if (between > maxVar) { maxVar = between; threshold = t; }
            }
            threshold = Math.max(115, Math.min(215, threshold));
          }

          for (let p = 0, i = 0; p < total; p++, i += 4) {
            const val = hist ? (norm[p] > threshold ? 255 : 0) : norm[p];
            d[i] = d[i + 1] = d[i + 2] = val;
            d[i + 3] = 255;
          }
          ctx.putImageData(imgData, 0, 0);
        } catch (_) {}
        resolve(canvas.toDataURL('image/png'));
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  function scoreOcrText(text) {
    const t = String(text || '');
    const words = (t.match(/[A-Za-z0-9]{2,}/g) || []).length;
    const kwHits = (t.match(/\b(?:tax|invoice|gstin|total|amount|qty|rate|hsn|date|bill|buyer|seller|cgst|sgst|igst|irn)\b/gi) || []).length;
    const gstinHits = (t.match(/\b[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/gi) || []).length;
    const garbage = (t.match(/[\\|{}\[\]~^]/g) || []).length;
    return { score: words * 2 + kwHits * 15 + gstinHits * 35 - garbage * 2, words, gstinHits };
  }

  async function recognizeBestText(Tesseract, dataUrl) {
    const runPass = async (opts) => {
      const prep = await enhanceImageForOcr(dataUrl, opts);
      const res = await Tesseract.recognize(prep, 'eng', { preserve_interword_spaces: '1' });
      const text = (res && res.data && res.data.text) ? res.data.text : '';
      return { text, ...scoreOcrText(text) };
    };

    let best = await runPass({ mode: 'clean', rotateDeg: 0 });
    if (best.score < 55 || (best.gstinHits === 0 && best.words < 18)) {
      const bin = await runPass({ mode: 'binary', rotateDeg: 0 });
      if (bin.score > best.score) best = bin;
    }
    if (best.score < 35) {
      for (const deg of [90, 270]) {
        const rot = await runPass({ mode: 'clean', rotateDeg: deg });
        if (rot.score > best.score) best = rot;
      }
    }
    return best.text;
  }

  function imageFileToDataUrl(file, maxEdge = 2600) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > maxEdge || height > maxEdge) {
          const scale = maxEdge / Math.max(width, height);
          width = Math.round(width * scale);
          height = Math.round(height * scale);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/jpeg', 0.94));
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Could not decode image: ' + file.name));
      };
      img.src = url;
    });
  }

  async function ensurePdfJs() {
    if (window.pdfjsLib) return window.pdfjsLib;
    await loadExternalScript('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js');
    if (window.pdfjsLib) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      return window.pdfjsLib;
    }
    throw new Error('Could not load PDF renderer. Start the local PaddleOCR server (Start-PaddleOCR.bat) or upload invoice images.');
  }

  async function ensureTesseract() {
    if (window.Tesseract) return window.Tesseract;
    await loadExternalScript('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js');
    if (window.Tesseract) return window.Tesseract;
    throw new Error('Could not load in-browser OCR engine. Start the local PaddleOCR server (scripts/Start-PaddleOCR.bat).');
  }

  function loadExternalScript(src) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[src="${src}"]`);
      if (existing) { resolve(); return; }
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('Failed to load ' + src));
      document.head.appendChild(s);
    });
  }

  async function extractSpreadsheetText(file) {
    if (window.XLSX && typeof window.XLSX.read === 'function') {
      try {
        const buf = await file.arrayBuffer();
        const wb = window.XLSX.read(buf, { type: 'array' });
        const parts = [];
        (wb.SheetNames || []).forEach(sheetName => {
          const ws = wb.Sheets[sheetName];
          const rows = window.XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
          const cleanRows = rows
            .map(r => (Array.isArray(r) ? r.map(c => String(c == null ? '' : c).replace(/\s+/g, ' ').trim()) : []))
            .filter(r => r.some(c => c !== ''))
            .map(r => r.join('  |  '));
          if (cleanRows.length) parts.push(`[Sheet: ${sheetName}]\n` + cleanRows.join('\n'));
        });
        if (parts.length) return parts.join('\n\n');
      } catch (_) {}
    }
    return await file.text();
  }

  async function extractDocxText(file) {
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const view = new DataView(buf.buffer);
      let off = 0;
      const td = new TextDecoder('utf-8', { fatal: false });
      while (off + 30 < buf.length) {
        if (view.getUint32(off, true) !== 0x04034b50) { off++; continue; }
        const method = view.getUint16(off + 8, true);
        const compSize = view.getUint32(off + 18, true);
        const nameLen = view.getUint16(off + 26, true);
        const extraLen = view.getUint16(off + 28, true);
        const name = td.decode(buf.slice(off + 30, off + 30 + nameLen));
        const dataStart = off + 30 + nameLen + extraLen;
        const dataEnd = compSize > 0 ? dataStart + compSize : dataStart;
        if (name === 'word/document.xml' && dataEnd <= buf.length && dataEnd > dataStart) {
          let xmlBytes = buf.slice(dataStart, dataEnd);
          if (method === 8 && typeof DecompressionStream !== 'undefined') {
            const ds = new DecompressionStream('deflate-raw');
            const writer = ds.writable.getWriter();
            writer.write(xmlBytes);
            writer.close();
            xmlBytes = new Uint8Array(await new Response(ds.readable).arrayBuffer());
          }
          const xml = td.decode(xmlBytes);
          return xml
            .replace(/<\/w:tc>/gi, '  |  ')
            .replace(/<\/w:(?:p|tr)>/gi, '\n')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
            .replace(/[ \t]{2,}/g, '  ')
            .replace(/\n\s*\n+/g, '\n')
            .trim();
        }
        off = Math.max(off + 4, dataEnd);
      }
    } catch (_) {}
    // Readable ASCII/UTF-8 fallback for plain/legacy Word documents
    try {
      const raw = await file.text();
      return raw.replace(/<[^>]+>/g, ' ').replace(/[^\x20-\x7E\r\n\u00A0-\u024F\u0900-\u097F]+/g, ' ').replace(/[ \t]{3,}/g, '\n').trim();
    } catch (_) {
      return '';
    }
  }

  async function extractDocumentInputs(queuedItem) {
    const kind = queuedItem.kind || getFileBadgeMeta(queuedItem.file).kind;
    if (kind === 'spreadsheet') {
      return { dataUrls: [], textContent: await extractSpreadsheetText(queuedItem.file) };
    }
    if (kind === 'docx') {
      return { dataUrls: [], textContent: await extractDocxText(queuedItem.file) };
    }
    if (kind === 'text') {
      const raw = await queuedItem.file.text();
      const cleaned = /\.html?$/i.test(queuedItem.name) ? raw.replace(/<[^>]+>/g, ' ').replace(/\s{2,}/g, '\n') : raw;
      return { dataUrls: [], textContent: cleaned };
    }
    if (kind === 'image') {
      return { dataUrls: [await imageFileToDataUrl(queuedItem.file)], textContent: '' };
    }

    // PDF: extract line-grouped text (if digital) and white-backed rendered page images (for scanned PDFs)
    const pdfjs = await ensurePdfJs();
    const buf = await queuedItem.file.arrayBuffer();
    const pdf = await pdfjs.getDocument({ data: buf }).promise;
    const pages = [];
    const textPages = [];
    for (let p = 1; p <= Math.min(pdf.numPages, 5); p++) {
      const page = await pdf.getPage(p);
      try {
        const tc = await page.getTextContent();
        const rows = [];
        for (const it of (tc.items || [])) {
          const s = (it.str || '').trim();
          if (!s) continue;
          const x = it.transform ? it.transform[4] : 0;
          const y = it.transform ? it.transform[5] : 0;
          const row = rows.find(r => Math.abs(r.y - y) <= 4);
          if (row) row.tokens.push({ x, s });
          else rows.push({ y, tokens: [{ x, s }] });
        }
        rows.sort((a, b) => b.y - a.y);
        const pageStr = rows.map(r => r.tokens.sort((a, b) => a.x - b.x).map(t => t.s).join('  ')).join('\n').trim();
        if (pageStr) textPages.push(pageStr);
      } catch (_) {}
      const viewport = page.getViewport({ scale: 2.5 });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      pages.push(canvas.toDataURL('image/jpeg', 0.94));
    }
    return { dataUrls: pages, textContent: textPages.join('\n') };
  }

  async function fileToPageDataUrls(queuedItem) {
    const res = await extractDocumentInputs(queuedItem);
    return res.dataUrls;
  }

  function setStatus(text, isBusy = false, isError = false) {
    const el = document.getElementById('scan-status-banner');
    if (!el) return;
    if (!text) { el.style.display = 'none'; return; }
    el.style.display = 'block';
    el.style.background = isError ? '#fef2f2' : (isBusy ? '#eff6ff' : '#f0fdf4');
    el.style.borderColor = isError ? '#fecaca' : (isBusy ? '#bfdbfe' : '#bbf7d0');
    el.style.color = isError ? '#991b1b' : (isBusy ? '#1e40af' : '#166534');
    el.textContent = text;
  }

  function getCompanyHint() {
    const prof = (typeof companyProfile !== 'undefined' && companyProfile) ? companyProfile : {};
    return { name: prof.name || '', gstin: prof.gstin || '' };
  }

  function normalizeUnitName(raw) {
    const u = String(raw || '').trim().toLowerCase();
    if (!u) return 'pcs';
    if (/\b(?:sq\.?\s*f|sqft|sqfeet|sft)\b/.test(u)) return 'sqfeet';
    if (/\b(?:sq\.?\s*m|sqmt|sqmr|sqm)\b/.test(u)) return 'sqmt';
    if (/\brft\b/.test(u)) return 'rft';
    if (/\bcft\b/.test(u)) return 'cft';
    if (/\b(?:pc|pcs|nos|unit|box|kg|ltr|bag|pkt|set)\b/.test(u)) return 'pcs';
    if (!/\s/.test(u) && window.CustomUnits && typeof window.CustomUnits.normalize === 'function') {
      return window.CustomUnits.normalize(raw) || 'pcs';
    }
    return 'pcs';
  }

  function toNum(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
    const cleaned = String(v == null ? '' : v).replace(/[₹$€£,\s]|Rs\.?/gi, '');
    const n = parseFloat(cleaned);
    return Number.isFinite(n) ? n : 0;
  }

  function normalizeParsedInvoice(raw, fallbackFiles) {
    const hint = getCompanyHint();
    const items = (Array.isArray(raw.items) ? raw.items : []).map(it => {
      const qty = toNum(it.qty);
      const rate = toNum(it.rate);
      const amount = toNum(it.amount) || (Math.round(qty * rate * 100) / 100);
      return {
        desc: String(it.desc || it.description || '').trim(),
        hsn: String(it.hsn || '').trim(),
        size1: it.size1 || '',
        size2: it.size2 || '',
        pcs: it.pcs || '',
        qty: qty || 1,
        rate,
        per: normalizeUnitName(it.per || it.unit),
        amount
      };
    }).filter(it => it.desc || it.amount > 0 || it.rate > 0);

    const subTotal = toNum(raw.subTotal) || Math.round(items.reduce((s, i) => s + toNum(i.amount), 0) * 100) / 100;
    const cgstAmount = toNum(raw.cgstAmount);
    const sgstAmount = toNum(raw.sgstAmount);
    const igstAmount = toNum(raw.igstAmount);
    const grandTotal = toNum(raw.grandTotal) || Math.round((subTotal + cgstAmount + sgstAmount + igstAmount) * 100) / 100;
    const paymentStatus = ['Paid', 'Partial', 'Unpaid'].includes(raw.paymentStatus) ? raw.paymentStatus : 'Unpaid';
    const paidAmount = paymentStatus === 'Paid' ? (toNum(raw.paidAmount) || grandTotal) : toNum(raw.paidAmount);

    let taxType = raw.taxType || 'gst18';
    if (!['gst18', 'gst12', 'gst5', 'gst28', 'igst18', 'none'].includes(taxType)) taxType = 'gst18';

    // Resolve both Seller (Supplier) and Buyer (Client) cleanly so switching sale <-> purchase never loses either party
    const rawBuyerName = String(raw.buyerName || (raw.invoiceType !== 'purchase' ? raw.partyName : '') || '').trim();
    const rawBuyerGstin = String(raw.buyerGstin || (raw.invoiceType !== 'purchase' ? raw.partyGstin : '') || '').trim().toUpperCase();
    const rawBuyerAddr = String(raw.buyerAddress || (raw.invoiceType !== 'purchase' ? raw.partyAddress : '') || '').trim();

    const rawSellerName = String(raw.sellerName || (raw.invoiceType === 'purchase' ? raw.partyName : '') || '').trim();
    const rawSellerGstin = String(raw.sellerGstin || (raw.invoiceType === 'purchase' ? raw.partyGstin : '') || '').trim().toUpperCase();
    const rawSellerAddr = String(raw.sellerAddress || (raw.invoiceType === 'purchase' ? raw.partyAddress : '') || '').trim();

    // Context-aware bill type: Purchase view forces purchase; otherwise Sales default unless company profile matches buyer or known supplier matched
    let invoiceType = raw.invoiceType === 'purchase' ? 'purchase' : 'sale';
    if (defaultUploadContext === 'purchase') {
      invoiceType = 'purchase';
    } else if (defaultUploadContext === 'sale') {
      invoiceType = (invoiceType === 'purchase' && (hint.name || hint.gstin)) ? 'purchase' : 'sale';
    } else if (invoiceType === 'purchase' && !hint.name && !hint.gstin && !findExistingSupplier(rawSellerName, rawSellerGstin)) {
      invoiceType = 'sale';
    }

    const activeName = invoiceType === 'purchase' ? (rawSellerName || String(raw.partyName || '').trim()) : (rawBuyerName || String(raw.partyName || '').trim());
    const activeGstin = invoiceType === 'purchase' ? (rawSellerGstin || String(raw.partyGstin || '').trim().toUpperCase()) : (rawBuyerGstin || String(raw.partyGstin || '').trim().toUpperCase());
    const activeAddr = invoiceType === 'purchase' ? (rawSellerAddr || String(raw.partyAddress || '').trim()) : (rawBuyerAddr || String(raw.partyAddress || '').trim());

    return {
      uid: 'scan_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      selected: true,
      invoiceType,
      sellerName: rawSellerName,
      sellerGstin: rawSellerGstin,
      sellerAddress: rawSellerAddr,
      buyerName: rawBuyerName,
      buyerGstin: rawBuyerGstin,
      buyerAddress: rawBuyerAddr,
      partyName: activeName,
      partyGstin: activeGstin,
      partyAddress: activeAddr,
      partyState: String(raw.partyState || '').trim(),
      partyPhone: String(raw.partyPhone || '').trim(),
      partyEmail: String(raw.partyEmail || '').trim(),
      invoiceNo: String(raw.invoiceNo || '').trim(),
      date: /^\d{4}-\d{2}-\d{2}$/.test(String(raw.date || '')) ? raw.date : new Date().toISOString().split('T')[0],
      placeOfSupply: String(raw.placeOfSupply || '').trim(),
      vehicleNo: String(raw.vehicleNo || '').trim().toUpperCase(),
      transportMode: String(raw.transportMode || '').trim(),
      taxType,
      subTotal,
      cgstAmount,
      sgstAmount,
      igstAmount,
      grandTotal,
      paymentStatus,
      paidAmount,
      paymentMode: raw.paymentMode || 'Cash',
      items,
      autoAddStock: true,
      syncStockQty: true,
      sourceFiles: raw.sourceFiles || fallbackFiles || [],
      rawText: raw.rawText || ''
    };
  }

  function getWorkerProxyUrl() {
    const cfg = window.VYAPAR_LICENSE_CONFIG || {};
    if (/^https:\/\//i.test(cfg.SERVICE_URL || '') && !/YOUR-WORKER/i.test(cfg.SERVICE_URL || '')) {
      return cfg.SERVICE_URL.replace(/\/$/, '') + '/v1/ocr/groq';
    }
    return '';
  }

  function buildAiExtractionPrompt() {
    const hint = getCompanyHint();
    const ctxHint = defaultUploadContext === 'purchase'
      ? 'Context: User is uploading this as a PURCHASE BILL — identify the Seller/Vendor (who issued the bill) as "sellerName" and also set "partyName" to that Supplier.'
      : (defaultUploadContext === 'sale'
          ? 'Context: User is uploading this as a SALES INVOICE — identify the Buyer/Customer (Billed To / Sold To) as "buyerName" and also set "partyName" to that Buyer.'
          : 'For "sale", "partyName" MUST equal "buyerName" (Billed To / Customer). For "purchase", "partyName" MUST equal "sellerName" (Supplier / Vendor).');
    return [
      'Extract all structured invoice/bill details from the attached document (image, PDF, Excel/CSV table, Word document, or text) into strict JSON.',
      `My own business is: name="${hint.name}", gstin="${hint.gstin}".`,
      'Classify "invoiceType" as "purchase" ONLY if my business name or gstin clearly matches the Buyer/Billed To (or the file clearly represents supplier/inward purchases); otherwise classify "invoiceType" as "sale".',
      ctxHint,
      'Always extract BOTH the Seller/Supplier ("sellerName", "sellerGstin", "sellerAddress" - company at top/From/Sold By) AND the Buyer/Customer ("buyerName", "buyerGstin", "buyerAddress" - Billed To / Sold To / Buyer / Consignee).',
      'Return ONLY a JSON object with this exact shape:',
      '{',
      '  "invoiceType": "sale" | "purchase",',
      '  "sellerName": "", "sellerGstin": "", "sellerAddress": "",',
      '  "buyerName": "", "buyerGstin": "", "buyerAddress": "",',
      '  "partyName": "buyerName for sale OR sellerName for purchase",',
      '  "partyGstin": "", "partyAddress": "", "partyState": "", "partyPhone": "", "partyEmail": "",',
      '  "invoiceNo": "", "date": "YYYY-MM-DD", "placeOfSupply": "", "vehicleNo": "", "transportMode": "",',
      '  "taxType": "gst18" | "gst12" | "gst5" | "gst28" | "igst18" | "none",',
      '  "subTotal": 0, "cgstAmount": 0, "sgstAmount": 0, "igstAmount": 0, "grandTotal": 0,',
      '  "paymentStatus": "Unpaid" | "Paid" | "Partial", "paidAmount": 0, "paymentMode": "Cash",',
      '  "items": [{ "desc": "", "hsn": "", "size1": "", "size2": "", "pcs": "", "qty": 1, "per": "sqfeet|sqmt|pcs|rft|cft", "rate": 0, "amount": 0 }]',
      '}',
      'Do not invent values that are not in the document. Use numbers for qty, rate, amount, totals.'
    ].join('\n');
  }

  function parseAiJsonResponse(text) {
    const raw = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    const slice = (start >= 0 && end > start) ? raw.slice(start, end + 1) : raw;
    return JSON.parse(slice);
  }

  function splitDataUrl(dataUrl) {
    const m = String(dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
    return m ? { mimeType: m[1], base64: m[2] } : { mimeType: 'image/jpeg', base64: String(dataUrl || '') };
  }

  function normalizeAiPayload(docInput, basePrompt) {
    const dataUrls = Array.isArray(docInput) ? docInput : (docInput && Array.isArray(docInput.dataUrls) ? docInput.dataUrls : []);
    const extraText = (!Array.isArray(docInput) && docInput && docInput.textContent) ? String(docInput.textContent).trim() : '';
    const text = (basePrompt || buildAiExtractionPrompt()) + (extraText ? '\n\nExtracted Document / Spreadsheet Content:\n' + extraText.slice(0, 28000) : '');
    return { dataUrls, text, extraText };
  }

  async function callGroq(docInput, pCfg, promptText) {
    const model = pCfg.model || PROVIDERS.groq.defaultModel;
    const { dataUrls, text } = normalizeAiPayload(docInput, promptText);
    const content = [{ type: 'text', text }];
    dataUrls.slice(0, 3).forEach(url => content.push({ type: 'image_url', image_url: { url } }));
    const messages = [{ role: 'user', content }];

    let resp;
    if (pCfg.apiKey) {
      resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + pCfg.apiKey },
        body: JSON.stringify({ model, temperature: 0.1, response_format: { type: 'json_object' }, messages })
      });
    } else {
      const proxyUrl = getWorkerProxyUrl();
      if (!proxyUrl || !window.LicenseGate || typeof window.LicenseGate.getDeviceId !== 'function') {
        throw new Error('AI scanning is not configured. Contact the developer/administrator.');
      }
      const deviceId = await window.LicenseGate.getDeviceId();
      resp = await fetch(proxyUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId, model, messages })
      });
    }
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error((json.error && (json.error.message || json.error)) || `AI service error (${resp.status})`);
    const outText = json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
    if (!outText) throw new Error('AI returned an empty response.');
    return parseAiJsonResponse(outText);
  }

  async function callOpenAI(docInput, pCfg, promptText) {
    const model = pCfg.model || PROVIDERS.openai.defaultModel;
    const { dataUrls, text } = normalizeAiPayload(docInput, promptText);
    const content = [{ type: 'text', text }];
    dataUrls.slice(0, 5).forEach(url => content.push({ type: 'image_url', image_url: { url } }));
    const resp = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + pCfg.apiKey },
      body: JSON.stringify({ model, temperature: 0.1, response_format: { type: 'json_object' }, messages: [{ role: 'user', content }] })
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error((json.error && json.error.message) || `AI service error (${resp.status})`);
    const outText = json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
    if (!outText) throw new Error('AI returned an empty response.');
    return parseAiJsonResponse(outText);
  }

  async function callGemini(docInput, pCfg, promptText) {
    const model = pCfg.model || PROVIDERS.gemini.defaultModel;
    const { dataUrls, text } = normalizeAiPayload(docInput, promptText);
    const parts = [{ text }];
    dataUrls.slice(0, 5).forEach(url => {
      const { mimeType, base64 } = splitDataUrl(url);
      parts.push({ inline_data: { mime_type: mimeType, data: base64 } });
    });
    const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(pCfg.apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0.1, responseMimeType: 'application/json' } })
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error((json.error && json.error.message) || `AI service error (${resp.status})`);
    const outText = json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts && json.candidates[0].content.parts[0] && json.candidates[0].content.parts[0].text;
    if (!outText) throw new Error('AI returned an empty response.');
    return parseAiJsonResponse(outText);
  }

  async function callClaude(docInput, pCfg, promptText) {
    const model = pCfg.model || PROVIDERS.claude.defaultModel;
    const { dataUrls, text } = normalizeAiPayload(docInput, promptText);
    const content = [];
    dataUrls.slice(0, 5).forEach(url => {
      const { mimeType, base64 } = splitDataUrl(url);
      content.push({ type: 'image', source: { type: 'base64', media_type: mimeType, data: base64 } });
    });
    content.push({ type: 'text', text });

    const resp = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': pCfg.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify({ model, max_tokens: 2048, temperature: 0.1, messages: [{ role: 'user', content }] })
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error((json.error && json.error.message) || `AI service error (${resp.status})`);
    const textBlock = Array.isArray(json.content) ? json.content.find(b => b.type === 'text') : null;
    if (!textBlock || !textBlock.text) throw new Error('AI returned an empty response.');
    return parseAiJsonResponse(textBlock.text);
  }

  async function callDocumentAi(docInput, pCfg) {
    const { dataUrls, extraText } = normalizeAiPayload(docInput, '');
    if (!dataUrls.length && extraText) {
      return parseInvoiceFromText(extraText);
    }
    const endpoint = (pCfg.endpoint || '').trim();
    if (!endpoint) throw new Error('AI processor URL is missing. Contact the developer/administrator.');
    const { mimeType, base64 } = splitDataUrl(dataUrls[0]);
    const token = (pCfg.apiKey || '').trim();
    const isBearer = token && !/^AIza/i.test(token);
    const url = (!isBearer && token && !endpoint.includes('key=')) ? `${endpoint}${endpoint.includes('?') ? '&' : '?'}key=${encodeURIComponent(token)}` : endpoint;
    const headers = { 'Content-Type': 'application/json' };
    if (isBearer) headers.Authorization = 'Bearer ' + token;

    const resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ rawDocument: { content: base64, mimeType } })
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error((json.error && json.error.message) || `AI service error (${resp.status})`);
    const doc = json.document || {};
    const fallback = parseInvoiceFromText(doc.text || '');
    const entities = Array.isArray(doc.entities) ? doc.entities : [];
    const getEnt = (type) => {
      const e = entities.find(x => x.type === type);
      return e ? ((e.normalizedValue && e.normalizedValue.text) || e.mentionText || '') : '';
    };
    const getNumEnt = (type) => {
      const e = entities.find(x => x.type === type);
      if (!e) return 0;
      const v = e.normalizedValue && e.normalizedValue.moneyValue;
      if (v) return (Number(v.units) || 0) + ((Number(v.nanos) || 0) / 1e9);
      return parseFloat(String(e.mentionText || '').replace(/[^0-9.-]/g, '')) || 0;
    };

    const docItems = entities.filter(x => x.type === 'line_item').map(li => {
      const props = Array.isArray(li.properties) ? li.properties : [];
      const prop = (t) => { const p = props.find(x => x.type === t); return p ? p.mentionText || '' : ''; };
      const propNum = (t) => parseFloat(String(prop(t)).replace(/[^0-9.-]/g, '')) || 0;
      const qty = propNum('line_item/quantity') || 1;
      const rate = propNum('line_item/unit_price') || 0;
      const amount = propNum('line_item/amount') || (qty * rate);
      return { desc: prop('line_item/description') || li.mentionText || '', qty, rate, per: normalizeUnitName(prop('line_item/unit') || li.mentionText || ''), amount };
    }).filter(i => i.desc || i.amount > 0);

    const sName = getEnt('supplier_name') || fallback.sellerName;
    const sGstin = getEnt('supplier_tax_id') || fallback.sellerGstin;
    const sAddr = getEnt('supplier_address') || fallback.sellerAddress;
    const bName = getEnt('receiver_name') || fallback.buyerName;
    const bGstin = getEnt('receiver_tax_id') || fallback.buyerGstin;
    const bAddr = getEnt('receiver_address') || fallback.buyerAddress;
    return Object.assign({}, fallback, {
      sellerName: sName,
      sellerGstin: sGstin,
      sellerAddress: sAddr,
      buyerName: bName,
      buyerGstin: bGstin,
      buyerAddress: bAddr,
      partyName: bName || fallback.partyName,
      partyGstin: bGstin || fallback.partyGstin,
      partyAddress: bAddr || fallback.partyAddress,
      invoiceNo: getEnt('invoice_id') || fallback.invoiceNo,
      date: getEnt('invoice_date') || fallback.date,
      subTotal: getNumEnt('net_amount') || fallback.subTotal,
      grandTotal: getNumEnt('total_amount') || fallback.grandTotal,
      items: docItems.length ? docItems : fallback.items,
      rawText: doc.text || fallback.rawText
    });
  }

  async function callSelectedAiProvider(dataUrls, settings, promptText) {
    const pid = PROVIDERS[settings.aiProvider] ? settings.aiProvider : 'groq';
    const pCfg = (settings.providers && settings.providers[pid]) || {};
    if (pid === 'groq') return callGroq(dataUrls, pCfg, promptText);
    if (pid === 'gemini') return callGemini(dataUrls, pCfg, promptText);
    if (pid === 'openai') return callOpenAI(dataUrls, pCfg, promptText);
    if (pid === 'claude') return callClaude(dataUrls, pCfg, promptText);
    if (pid === 'documentai') return callDocumentAi(dataUrls, pCfg);
    throw new Error('Unsupported AI provider: ' + pid);
  }

  function buildStockExtractionPrompt() {
    return [
      'Extract EVERY stock or material entry from the attached stock register photo, PDF, Excel/CSV table, Word document, or list into strict JSON.',
      'Return ONLY a JSON object with this exact shape:',
      '{',
      '  "items": [',
      '    { "desc": "item or material name", "size1": "", "size2": "", "pcs": "", "qty": 1, "per": "sqfeet|sqmt|pcs|rft|cft", "rate": 0 }',
      '  ]',
      '}',
      'Rules:',
      '- Include every single line item visible in the image or table, even if handwritten or abbreviated.',
      '- If dimensions like 8x4 or 6x3 are written, put numeric size1 and size2 and pcs count if shown; leave "" if not dimension-based.',
      '- Normalize "per" to one of: sqfeet, sqmt, pcs, rft, cft (default "pcs" if unit not written).',
      '- Use numeric values for qty (default 1 if missing) and rate (0 if price not written).',
      '- Do not invent items not shown in the document.'
    ].join('\n');
  }

  function parseStockFromText(text) {
    const rawLines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(l => l.length >= 2 && !/^\[Sheet:/i.test(l));
    // First handle structured pipe/CSV spreadsheet rows with known headers or multi-column cells
    const pipeItems = [];
    for (const ln of rawLines) {
      if (/[|,\t]/.test(ln)) {
        const sep = ln.includes('|') ? /\s*\|\s*/ : (ln.includes('\t') ? /\t+/ : /\s*,\s*/);
        const cols = ln.split(sep).map(c => c.trim()).filter(Boolean);
        if (cols.length >= 2 && !/^(?:s\.?\s*no|#|item|description|particulars|name|material)$/i.test(cols[0])) {
          const textCols = cols.filter(c => !/^[\d.,₹$€£\s]+$/.test(c));
          const numCols = cols.map(c => {
            const cl = c.replace(/[₹$€£,\s]|Rs\.?/gi, '');
            return /^-?\d+(?:\.\d+)?$/.test(cl) ? parseFloat(cl) : null;
          }).filter(n => n !== null);
          const desc = textCols[0] || '';
          if (desc && !/^(?:total|sub\s*total|grand\s*total|header)$/i.test(desc)) {
            const dimMatch = ln.match(/(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)/i);
            const s1 = dimMatch ? dimMatch[1] : '';
            const s2 = dimMatch ? dimMatch[2] : '';
            const qty = numCols.length >= 1 ? (numCols[0] || 1) : (dimMatch ? toNum(s1) * toNum(s2) : 1);
            const rate = numCols.length >= 2 ? numCols[1] : 0;
            pipeItems.push({ desc, size1: s1, size2: s2, pcs: '', qty: qty > 0 ? qty : 1, per: normalizeUnitName(ln), rate });
            continue;
          }
        }
      }
    }
    if (pipeItems.length) return pipeItems;

    const parsed = parseInvoiceFromText(text);
    if (parsed.items && parsed.items.length) return parsed.items;
    const items = [];
    rawLines.forEach(ln => {
      const m = ln.match(/^(?:\d+\s*[.)]\s*)?(.+?)\s+(\d+(?:\.\d+)?)\s*(?:[x×*]\s*(\d+(?:\.\d+)?))?\s*(pcs|pc|nos|sqfeet|sqft|sqmt|sqm|rft|cft)?(?:\s+[@rs₹]*\s*(\d+(?:\.\d+)?))?$/i);
      if (m) {
        const s1 = m[3] ? m[2] : '';
        const s2 = m[3] ? m[3] : '';
        const qty = m[3] ? (toNum(s1) * toNum(s2)) || 1 : (toNum(m[2]) || 1);
        items.push({
          desc: m[1].trim(),
          size1: s1,
          size2: s2,
          pcs: m[3] ? '1' : '',
          qty,
          per: normalizeUnitName(m[4] || ln),
          rate: toNum(m[5])
        });
      }
    });
    return items;
  }

  function setStockStatus(text, isBusy = false, isError = false) {
    const el = document.getElementById('stock-scan-status');
    if (!el) return;
    if (!text) { el.style.display = 'none'; return; }
    el.style.display = 'block';
    el.style.background = isError ? '#fef2f2' : (isBusy ? '#eff6ff' : '#f0fdf4');
    el.style.borderColor = isError ? '#fecaca' : (isBusy ? '#bfdbfe' : '#bbf7d0');
    el.style.color = isError ? '#991b1b' : (isBusy ? '#1e40af' : '#166534');
    el.textContent = text;
  }

  function setStockEntryMode(mode) {
    const isScan = mode === 'scan';
    const manBtn = document.getElementById('stock-mode-btn-manual');
    const scanBtn = document.getElementById('stock-mode-btn-scan');
    const scanPanel = document.getElementById('stock-scan-panel');
    const formEl = document.getElementById('inventory-form');
    if (manBtn) {
      manBtn.classList.toggle('btn-primary', !isScan);
      manBtn.classList.toggle('btn-secondary', isScan);
    }
    if (scanBtn) {
      scanBtn.classList.toggle('btn-primary', isScan);
      scanBtn.classList.toggle('btn-secondary', !isScan);
    }
    if (scanPanel) scanPanel.style.display = isScan ? 'block' : 'none';
    if (formEl) formEl.style.display = isScan ? 'none' : '';
  }

  function renderStockQueue() {
    const qEl = document.getElementById('stock-scan-queue');
    const cEl = document.getElementById('stock-scan-queue-count');
    if (!qEl) return;
    if (cEl) cEl.textContent = stockQueuedFiles.length ? `${stockQueuedFiles.length} page${stockQueuedFiles.length > 1 ? 's' : ''} ready` : 'No pages selected';
    if (!stockQueuedFiles.length) { qEl.innerHTML = ''; return; }
    qEl.innerHTML = stockQueuedFiles.map(f => `
      <div style="display:flex;align-items:center;gap:8px;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:6px 8px;">
        ${renderQueueThumb(f, 36)}
        <div style="flex:1;min-width:0;">
          <div style="font-size:0.8rem;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(f.name)}</div>
          <div style="font-size:0.68rem;color:#64748b;">${esc(f.badge || 'DOC')}</div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" style="padding:2px 7px;font-size:0.72rem;" onclick="InvoiceScanner.removeStockQueuedFile('${f.id}')">Remove</button>
      </div>
    `).join('');
  }

  function addStockFiles(fileList) {
    const incoming = Array.from(fileList || []).filter(Boolean);
    if (!incoming.length) return;
    incoming.forEach(file => {
      const id = 'stkdoc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
      const meta = getFileBadgeMeta(file);
      stockQueuedFiles.push({
        id,
        file,
        name: file.name || ('stock_' + stockQueuedFiles.length + '.jpg'),
        mimeType: file.type || (meta.kind === 'pdf' ? 'application/pdf' : 'application/octet-stream'),
        kind: meta.kind,
        isPdf: meta.kind === 'pdf',
        badge: meta.badge,
        badgeBg: meta.bg,
        badgeColor: meta.color,
        previewUrl: meta.kind === 'image' ? URL.createObjectURL(file) : ''
      });
    });
    renderStockQueue();
  }

  function removeStockQueuedFile(id) {
    const idx = stockQueuedFiles.findIndex(f => f.id === id);
    if (idx !== -1) {
      if (stockQueuedFiles[idx].previewUrl) URL.revokeObjectURL(stockQueuedFiles[idx].previewUrl);
      stockQueuedFiles.splice(idx, 1);
    }
    renderStockQueue();
  }

  function clearStockQueue() {
    stockQueuedFiles.forEach(f => { if (f.previewUrl) URL.revokeObjectURL(f.previewUrl); });
    stockQueuedFiles = [];
    renderStockQueue();
    setStockStatus('');
  }

  function normalizeScannedStockItems(rawItems) {
    return (Array.isArray(rawItems) ? rawItems : []).map(it => {
      const size1 = it.size1 != null && String(it.size1).trim() !== '' ? String(it.size1).trim() : '';
      const size2 = it.size2 != null && String(it.size2).trim() !== '' ? String(it.size2).trim() : '';
      const pcs = it.pcs != null && String(it.pcs).trim() !== '' ? String(it.pcs).trim() : '';
      const per = normalizeUnitName(it.per || it.unit || 'pcs');
      let qty = toNum(it.qty);
      if (qty <= 0 && size1 && size2) qty = Math.round(toNum(size1) * toNum(size2) * (toNum(pcs) || 1) * 100) / 100;
      if (qty <= 0) qty = 1;
      const rate = toNum(it.rate);
      return {
        desc: String(it.desc || it.name || it.description || '').trim(),
        per,
        size1,
        size2,
        pcs,
        qty,
        rate
      };
    }).filter(x => x.desc.length > 0);
  }

  async function runStockScan(mode) {
    if (!stockQueuedFiles.length) {
      alert('Please upload or capture at least one stock book/list photo or PDF first.');
      return;
    }
    if (envLoadPromise) {
      try { await envLoadPromise; } catch (_) {}
    }
    const settings = loadSettings();
    const pid = PROVIDERS[settings.aiProvider] ? settings.aiProvider : 'groq';
    const meta = PROVIDERS[pid];
    if (mode === 'api') {
      const pCfg = (settings.providers && settings.providers[pid]) || {};
      const hasGroqProxy = pid === 'groq' && !!getWorkerProxyUrl();
      const missingKey = !pCfg.apiKey && !hasGroqProxy;
      const missingEndpoint = meta.needsEndpoint && !pCfg.endpoint;
      if (missingKey || missingEndpoint) {
        const banner = document.getElementById('stock-scan-status');
        setStockStatus('AI scanning is not configured yet. Contact the developer/administrator.', false, true);
        if (banner && typeof switchView === 'function' && isDeveloperUnlocked()) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'btn btn-secondary btn-sm';
          btn.style.marginLeft = '10px';
          btn.textContent = 'Open Settings';
          btn.onclick = () => {
            if (typeof closeInventoryModal === 'function') closeInventoryModal();
            switchView('settings');
          };
          banner.appendChild(btn);
        }
        return;
      }
    }

    const extracted = [];
    try {
      if (mode === 'api') {
        const prompt = buildStockExtractionPrompt();
        for (let i = 0; i < stockQueuedFiles.length; i++) {
          const q = stockQueuedFiles[i];
          setStockStatus(`Scanning stock file (${i + 1}/${stockQueuedFiles.length}): ${q.name} via AI...`, true, false);
          const docInput = await extractDocumentInputs(q);
          const raw = await callSelectedAiProvider(docInput, settings, prompt);
          extracted.push(...normalizeScannedStockItems(raw && raw.items));
        }
      } else {
        const serverOnline = await checkPaddleHealth();
        if (serverOnline) {
          setStockStatus(`Scanning ${stockQueuedFiles.length} stock file(s) via Local PaddleOCR...`, true, false);
          const payloadFiles = [];
          for (const q of stockQueuedFiles) {
            payloadFiles.push({ name: q.name, mimeType: q.mimeType, dataBase64: await readFileAsBase64(q.file) });
          }
          const resp = await fetch(settings.paddleUrl.replace(/\/$/, '') + '/ocr/parse', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ files: payloadFiles, companyHint: getCompanyHint(), combineAsSingle: false, mode: 'stock' })
          });
          const data = await resp.json();
          if (!resp.ok) throw new Error(data.error || 'Local PaddleOCR failed');
          (data.results || []).forEach(r => extracted.push(...normalizeScannedStockItems((r.items && r.items.length) ? r.items : parseStockFromText(r.rawText || ''))));
        } else {
          setStockStatus('Extracting stock items locally...', true, false);
          for (let i = 0; i < stockQueuedFiles.length; i++) {
            const q = stockQueuedFiles[i];
            const docInput = await extractDocumentInputs(q);
            let txt = (docInput.textContent || '').trim();
            if ((!txt || txt.length < 25) && docInput.dataUrls.length) {
              setStockStatus(`Browser OCR (${i + 1}/${stockQueuedFiles.length}): ${q.name}...`, true, false);
              const Tesseract = await ensureTesseract();
              for (const u of docInput.dataUrls) {
                txt += '\n' + await recognizeBestText(Tesseract, u);
              }
            }
            extracted.push(...normalizeScannedStockItems(parseStockFromText(txt)));
          }
        }
      }

      if (!extracted.length) {
        setStockStatus('No stock items were detected. Try a clearer photo or enter items manually.', false, true);
        return;
      }

      const container = document.getElementById('stock-items-container');
      if (container && typeof addStockItemRow === 'function') {
        // Remove blank untouched placeholder rows before appending extracted stock items
        Array.from(container.querySelectorAll('.item-card')).forEach(row => {
          const d = row.querySelector('.stock-item-desc')?.value.trim();
          const q = parseFloat(row.querySelector('.stock-item-qty')?.value) || 0;
          const r = parseFloat(row.querySelector('.stock-item-rate')?.value) || 0;
          if (!d && q === 0 && r === 0) row.remove();
        });
        extracted.forEach(it => {
          addStockItemRow(it.desc, it.per, it.size1, it.size2, it.pcs, it.qty, it.rate, true);
        });
        if (typeof calcStockBatchTotals === 'function') calcStockBatchTotals();
      }
      clearStockQueue();
      setStockEntryMode('manual');
      if (typeof showToast === 'function') showToast(`Added ${extracted.length} stock item(s) from scan — review & click Save Stock`);
    } catch (err) {
      setStockStatus((err && err.message) || 'Stock scan failed. Please check the image or AI settings.', false, true);
    }
  }

  // Resilient invoice text parser for browser OCR & noisy invoice layouts
  function parseInvoiceFromText(text) {
    const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
    const lines = String(text || '').split(/\r?\n/).map(l => l.replace(/[\t]+/g, '  ').trim()).filter(Boolean);
    const fullText = lines.join('\n');
    const hint = getCompanyHint();
    const gstins = [];
    const pushGstin = (cand) => {
      let s = String(cand || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (s.length === 16 && s[14] === s[15]) s = s.slice(0, 15);
      if (s.length !== 15) return;
      const toDigit = (ch) => ({ O: '0', Q: '0', D: '0', I: '1', L: '1', Z: '2', S: '5', B: '8' }[ch] || ch);
      const toAlpha = (ch) => ({ '0': 'O', '1': 'I', '5': 'S', '8': 'B' }[ch] || ch);
      const chars = s.split('');
      for (const idx of [0, 1, 7, 8, 9, 10]) chars[idx] = toDigit(chars[idx]);
      for (const idx of [2, 3, 4, 5, 6, 11]) chars[idx] = toAlpha(chars[idx]);
      if (chars[13] === '2' || chars[13] === '7') chars[13] = 'Z';
      const fixed = chars.join('');
      if (/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(fixed) && !gstins.includes(fixed)) {
        gstins.push(fixed);
      }
    };
    (fullText.match(/\b[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/gi) || []).forEach(pushGstin);
    for (const m of fullText.matchAll(/\bGST(?:IN)?\s*(?:\/UIN)?\s*[:#-]?\s*([A-Z0-9]{15,16})\b/gi)) {
      pushGstin(m[1]);
    }

    const cleanFieldVal = (v) => String(v || '')
      .split(/\s+(?:invoice|inv|bill)\s*(?:no|#|date)|(?:\bdate\b|\bgstin\b|\bphone\b|\bpage\b)\s*:/i)[0]
      .replace(/^[:#\-\s|]+|[:#\-\s|]+$/g, '')
      .trim();

    let invoiceNo = '';
    for (const ln of lines) {
      const m = ln.match(/(?:tax\s*invoice|invoice|inv|bill|doc(?:ument)?|receipt|voucher)\s*(?:no\.?|number|num|#)\s*[:#\-]?\s*([A-Z0-9][A-Z0-9\/_-]{1,28})/i) ||
                ln.match(/(?:invoice|inv|bill|doc)\s*#\s*([A-Z0-9][A-Z0-9\/_-]{1,28})/i);
      if (m && !/^(date|dt|to|gstin|no|number|amount|total)$/i.test(m[1])) {
        invoiceNo = m[1].trim();
        break;
      }
    }

    const parseDateToken = (raw) => {
      if (!raw) return '';
      const s = raw.trim();
      let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
      if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
      m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
      if (m) {
        const d = parseInt(m[1], 10), mo = parseInt(m[2], 10), y = m[3].length === 2 ? 2000 + parseInt(m[3], 10) : parseInt(m[3], 10);
        if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        if (d >= 1 && d <= 12 && mo >= 1 && mo <= 31) return `${y}-${String(d).padStart(2, '0')}-${String(mo).padStart(2, '0')}`;
      }
      m = s.match(/^(\d{1,2})[-/.\s]+([A-Za-z]+),?[-/.\s]+(\d{2,4})$/);
      if (m) {
        const mo = MONTHS[m[2].toLowerCase().slice(0, 4)] || MONTHS[m[2].toLowerCase().slice(0, 3)];
        const y = m[3].length === 2 ? 2000 + parseInt(m[3], 10) : parseInt(m[3], 10);
        if (mo) return `${y}-${String(mo).padStart(2, '0')}-${String(parseInt(m[1], 10)).padStart(2, '0')}`;
      }
      m = s.match(/^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{2,4})$/);
      if (m) {
        const mo = MONTHS[m[1].toLowerCase().slice(0, 4)] || MONTHS[m[1].toLowerCase().slice(0, 3)];
        const y = m[3].length === 2 ? 2000 + parseInt(m[3], 10) : parseInt(m[3], 10);
        if (mo) return `${y}-${String(mo).padStart(2, '0')}-${String(parseInt(m[2], 10)).padStart(2, '0')}`;
      }
      return '';
    };

    const DATE_PAT = /\b(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{1,2}[-/.\s]+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*,?[-/.\s]+\d{2,4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{2,4})\b/i;
    let date = '';
    for (const ln of lines) {
      if (/\b(date|dated)\b/i.test(ln)) {
        const dm = ln.match(DATE_PAT);
        if (dm) { date = parseDateToken(dm[1]); if (date) break; }
      }
    }
    if (!date) {
      const dm = fullText.match(DATE_PAT);
      if (dm) date = parseDateToken(dm[1]);
    }

    const isMetaLine = (s) => /^(?:tax\s*invoice|invoice|original|duplicate|triplicate|recipient|e-?invoice|irn\b|ack\.?\s*(?:no|date)|gstin|pan|cin|tel|phone|mob|mobile|email|e-mail|www\.|http|page\s*\d|date|invoice\s*no|doc(?:ument)?\s*no|bill\s*no|description\s*of\s*goods|particulars|hsn|qty|rate|amount)/i.test(s);

    let sellerName = '';
    let sellerAddress = '';
    for (let i = 0; i < lines.length; i++) {
      const leftCol = lines[i].split(/\s{2,}/)[0].trim();
      const sm = leftCol.match(/^\s*(?:details\s*of\s*supplier|supplier(?:\s*name)?|seller(?:\s*name)?|vendor(?:\s*name)?|sold\s*by|billed?\s*by)\s*(?:[:\-]+\s*(.*)|$)/i);
      if (!sm) continue;
      let val = cleanFieldVal(sm[1] || '');
      if (/^(?:details|name|address|gstin)$/i.test(val)) val = '';
      if (!val && i + 1 < lines.length) val = cleanFieldVal(lines[i + 1].split(/\s{2,}/)[0]);
      if (val && !isMetaLine(val)) {
        sellerName = val;
        const nxtCol = i + 1 < lines.length ? cleanFieldVal(lines[i + 1].split(/\s{2,}/)[0]) : '';
        if (nxtCol && nxtCol !== val && !isMetaLine(nxtCol)) {
          sellerAddress = nxtCol;
        }
        break;
      }
    }
    if (!sellerName) {
      for (let i = 0; i < Math.min(lines.length, 12); i++) {
        const leftCol = lines[i].split(/\s{2,}/)[0].trim();
        const cand = cleanFieldVal(leftCol);
        if (!cand || cand.replace(/[^A-Za-z0-9]/g, '').length < 3 || isMetaLine(cand) || /^\d+$/.test(cand)) continue;
        if (/(?:bill\s*to|billed\s*to|sold\s*to|ship\s*to|buyer|customer|client|party|consignee|m\/s|^to\s*[,:])/i.test(cand)) continue;
        sellerName = cand;
        const nxtCol = i + 1 < lines.length ? cleanFieldVal(lines[i + 1].split(/\s{2,}/)[0]) : '';
        if (nxtCol && !isMetaLine(nxtCol) && !/(?:bill\s*to|billed\s*to|sold\s*to|buyer|customer|client|party|consignee|m\/s)/i.test(nxtCol)) {
          sellerAddress = nxtCol;
        }
        break;
      }
    }

    let buyerName = '';
    let buyerAddress = '';
    let buyerEndIdx = -1;
    for (let i = 0; i < lines.length; i++) {
      const leftCol = lines[i].split(/\s{2,}/)[0].trim();
      const buyerRe = /(?:details\s*of\s*(?:receiver|buyer)|buyer\s*\(\s*bill\s*to\s*\)|consignee\s*\(\s*ship\s*to\s*\)|billed?\s*to|bill\s*to|sold\s*to|ship\s*to|consignee|m\/s\.?|(?:buyer|party|customer|client)(?:\s*name)?\s*[:\-]|^to\s*[,:])\s*[:\-]?\s*(.*)/i;
      const m = leftCol.match(buyerRe) || (leftCol !== lines[i] ? lines[i].match(buyerRe) : null);
      if (!m) continue;
      let first = cleanFieldVal(m[1].split(/\s{2,}/)[0]).replace(/^\)+/, '').trim();
      if (/^(?:doc(?:ument)?\s*no|invoice\s*no|bill\s*no|date|dated|irn|ack)\b/i.test(first)) first = '';
      if (/^(?:details|name|address|gstin|party|client|buyer|customer|receiver|bill\s*to|ship\s*to|recipient)$/i.test(first)) first = '';
      let nextIdx = i + 1;
      if (first) {
        buyerName = first;
        buyerEndIdx = i;
      } else {
        while (nextIdx < lines.length && nextIdx <= i + 3) {
          const cand = cleanFieldVal(lines[nextIdx].split(/\s{2,}/)[0]);
          nextIdx++;
          if (cand && !isMetaLine(cand) && !/^(?:address|gstin|phone)/i.test(cand)) {
            buyerName = cand;
            buyerEndIdx = nextIdx - 1;
            break;
          }
        }
      }
      const addrParts = [];
      for (let k = nextIdx; k < Math.min(lines.length, nextIdx + 2); k++) {
        const aLine = cleanFieldVal(lines[k]);
        if (!aLine || isMetaLine(aLine) || /(?:description|particulars|item|qty|rate|amount|gstin|state|place\s*of\s*supply)/i.test(aLine)) break;
        if (/\d+(?:\.\d+)?\s*(?:pcs|sqfeet|sqft|sqmt|rft|cft)?\s+\d+/.test(aLine)) break;
        addrParts.push(aLine);
        buyerEndIdx = k;
      }
      buyerAddress = addrParts.join(', ');
      if (buyerName) break;
    }

    let vehicleNo = '';
    const vm = fullText.match(/(?:vehicle|veh|lorry|truck)\s*(?:no\.?|number)?\s*[:#\-]?\s*([A-Z]{2}[-\s]?\d{1,2}[-\s]?[A-Z]{0,3}[-\s]?\d{3,4})/i);
    if (vm) vehicleNo = vm[1].trim().toUpperCase();

    let placeOfSupply = '';
    const pm = fullText.match(/place\s*of\s*supply\s*[:\-]?\s*([^\n]+)/i);
    if (pm) placeOfSupply = cleanFieldVal(pm[1]).slice(0, 80);

    const sellerGstin = gstins[0] || '';
    const buyerGstin = gstins[1] || '';
    let invoiceType = 'sale';
    if (hint.gstin && buyerGstin === hint.gstin.toUpperCase() && sellerGstin !== buyerGstin) invoiceType = 'purchase';
    else if (hint.name && buyerName && buyerName.toLowerCase().includes(hint.name.toLowerCase()) && (!sellerName || !sellerName.toLowerCase().includes(hint.name.toLowerCase()))) invoiceType = 'purchase';

    // Parse line items: detect table header if present, otherwise parse body rows after party block
    const headerIdx = lines.findIndex(l => /(?:description|particulars|item|product|goods|material|service)/i.test(l) && /(?:qty|quantity|rate|price|amount|total|hsn)/i.test(l));
    const startIdx = headerIdx >= 0 ? headerIdx + 1 : Math.max(0, buyerEndIdx + 1);
    const stopRe = /^(?:sub\s*-?\s*total|taxable\s*(?:value|amount)|grand\s*total|net\s*(?:total|payable|amount)|total\s*(?:amount|payable|tax|gst|invoice\s*value)?\b|amount\s*(?:due|payable|in\s*words)|balance\s*due|rupees\s*in\s*words|cgst|sgst|igst|bank\s*details|terms|for\s+)/i;
    const skipLineRe = /(?:tax\s*invoice|original\s*for|e-?invoice|^\s*irn\b|ack\.?\s*(?:no|date)|invoice\s*(?:no|#|date)|doc(?:ument)?\s*no|bill\s*(?:no|date|to)|billed\s*to|sold\s*to|ship\s*to|gstin|pan\s*no|phone|mobile|email|ifsc|account\s*no|place\s*of\s*supply|vehicle\s*no|description|particulars|hsn\s*\/\s*sac|\b(?:date|dated|status)\s*:)/i;

    const parseNum = (tok) => {
      const cleaned = String(tok || '').replace(/[₹$€£,\s]|Rs\.?/gi, '');
      if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
      return parseFloat(cleaned);
    };

    const items = [];
    for (let i = startIdx; i < lines.length; i++) {
      const ln = lines[i];
      if (stopRe.test(ln)) {
        if (headerIdx >= 0) break;
        continue;
      }
      if (skipLineRe.test(ln)) continue;

      // Normalize pipes/tabs/CSV commas/multiple spaces and extract trailing numeric columns
      let normalized = ln.replace(/[|,\t]+/g, '  ').replace(/[×x](?=\s*\d)/gi, '  ').replace(/@(?=\s*\d)/g, '  ');
      const parts = normalized.split(/\s+/).filter(Boolean);
      if (parts.length < 2) continue;

      // Collect numbers from the right end of the line (allowing unit words like pcs/sqft between numbers)
      const trailingNums = [];
      let cutIdx = parts.length;
      for (let p = parts.length - 1; p >= 0; p--) {
        const tok = parts[p];
        const cleanUnit = tok.replace(/[.,]/g, '').toLowerCase();
        if (/^(?:pcs|pc|nos|no|sqfeet|sqft|sft|sqmt|sqm|rft|cft|kg|kgs|gm|ltr|box|unit|units|set|bag|pkt|inr|rs)$/.test(cleanUnit)) {
          cutIdx = p;
          continue;
        }
        // Ignore tax percentages like 18% or 9% in trailing extraction
        if (/^\d+(?:\.\d+)?%$/.test(tok)) {
          cutIdx = p;
          continue;
        }
        const n = parseNum(tok);
        if (n !== null) {
          trailingNums.unshift(n);
          cutIdx = p;
        } else {
          break;
        }
      }

      if (!trailingNums.length) continue;

      // Strip leading serial number & optional 4-8 digit HSN right before numbers
      let descTokens = parts.slice(0, cutIdx);
      if (descTokens.length && /^\d{1,2}\.?$/.test(descTokens[0])) descTokens.shift();
      let hsn = '';
      if (descTokens.length && /^\d{4,8}$/.test(descTokens[descTokens.length - 1])) {
        hsn = descTokens.pop();
      }
      const desc = descTokens.join(' ').replace(/^[:\-.\s]+|[:\-.\s]+$/g, '');
      if (!desc || desc.length < 2 || /^\d+$/.test(desc)) continue;

      let qty = 1, rate = 0, amount = 0;
      if (trailingNums.length >= 3) {
        qty = trailingNums[trailingNums.length - 3] || 1;
        rate = trailingNums[trailingNums.length - 2] || 0;
        amount = trailingNums[trailingNums.length - 1] || Math.round(qty * rate * 100) / 100;
      } else if (trailingNums.length === 2) {
        const [a, b] = trailingNums;
        if (b >= a && a > 0 && a <= 1000 && Math.round((b / a) * 100) / 100 > 0 && headerIdx >= 0) {
          qty = a;
          amount = b;
          rate = Math.round((b / a) * 100) / 100;
        } else {
          qty = 1;
          rate = a;
          amount = b;
        }
      } else {
        amount = trailingNums[0];
        rate = amount;
      }

      if (amount > 0 || rate > 0) {
        items.push({ desc, hsn, qty, rate, per: normalizeUnitName(ln), amount });
      }
    }

    const numNear = (re, excludeRe) => {
      for (let i = lines.length - 1; i >= 0; i--) {
        if (re.test(lines[i]) && (!excludeRe || !excludeRe.test(lines[i]))) {
          const ms = lines[i].match(/[\d,]+(?:\.\d{1,2})?/g);
          if (ms && ms.length) return parseFloat(ms[ms.length - 1].replace(/,/g, '')) || 0;
        }
      }
      return 0;
    };

    const subTotal = numNear(/sub\s*-?\s*total|taxable\s*(?:value|amount)/i) || Math.round(items.reduce((s, i) => s + i.amount, 0) * 100) / 100;
    const cgstAmount = numNear(/\bcgst\b/i);
    const sgstAmount = numNear(/\bsgst\b/i);
    const igstAmount = numNear(/\bigst\b/i);
    const genericTax = (!cgstAmount && !sgstAmount && !igstAmount) ? numNear(/\b(?:gst|tax)\b(?!.*invoice)/i, /no\s*tax|gstin/i) : 0;
    const grandTotal = numNear(/(?:grand\s*total|invoice\s*total|net\s*payable|amount\s*(?:due|payable)|balance\s*due|total\s*amount)/i) ||
      numNear(/\btotal\b/i, /sub\s*-?\s*total|total\s*(?:qty|quantity|items|pieces)/i) ||
      Math.round((subTotal + cgstAmount + sgstAmount + igstAmount + genericTax) * 100) / 100;

    let taxType = 'none';
    if (igstAmount > 0) taxType = 'igst18';
    else if ((cgstAmount + sgstAmount + genericTax) > 0 && subTotal > 0) {
      const pct = Math.round(((cgstAmount + sgstAmount + genericTax) / subTotal) * 100);
      if (pct >= 24) taxType = 'gst28';
      else if (pct >= 15) taxType = 'gst18';
      else if (pct >= 9) taxType = 'gst12';
      else if (pct >= 3) taxType = 'gst5';
    } else if ((cgstAmount + sgstAmount + genericTax) > 0) {
      taxType = 'gst18';
    }

    const paidFlag = /\b(?:paid\s*in\s*full|status\s*[:\-]?\s*paid|received\s*cash|upi\s*paid)\b/i.test(fullText);

    return {
      invoiceType,
      sellerName,
      sellerGstin,
      sellerAddress,
      buyerName,
      buyerGstin,
      buyerAddress,
      partyName: invoiceType === 'purchase' ? sellerName : buyerName,
      partyGstin: invoiceType === 'purchase' ? sellerGstin : buyerGstin,
      partyAddress: invoiceType === 'purchase' ? sellerAddress : buyerAddress,
      invoiceNo,
      date,
      placeOfSupply,
      vehicleNo,
      taxType,
      subTotal,
      cgstAmount: cgstAmount || (genericTax ? Math.round((genericTax / 2) * 100) / 100 : 0),
      sgstAmount: sgstAmount || (genericTax ? Math.round((genericTax / 2) * 100) / 100 : 0),
      igstAmount,
      grandTotal,
      paymentStatus: paidFlag ? 'Paid' : 'Unpaid',
      paidAmount: paidFlag ? grandTotal : 0,
      items,
      rawText: fullText
    };
  }

  async function runScan(mode) {
    if (!queuedFiles.length) {
      alert('Please upload or capture at least one invoice document first.');
      return;
    }

    if (envLoadPromise) {
      try { await envLoadPromise; } catch (_) {}
    }
    const combine = !!(document.getElementById('scan-combine-pages') && document.getElementById('scan-combine-pages').checked);
    const settings = loadSettings();

    if (mode === 'api') {
      const pid = PROVIDERS[settings.aiProvider] ? settings.aiProvider : 'groq';
      const meta = PROVIDERS[pid];
      const pCfg = (settings.providers && settings.providers[pid]) || {};
      const hasGroqProxy = pid === 'groq' && !!getWorkerProxyUrl();
      const missingKey = !pCfg.apiKey && !hasGroqProxy;
      const missingEndpoint = meta.needsEndpoint && !pCfg.endpoint;
      if (missingKey || missingEndpoint) {
        const banner = document.getElementById('scan-status-banner');
        setStatus('AI scanning is not configured yet. Contact the developer/administrator.', false, true);
        if (banner && typeof switchView === 'function' && isDeveloperUnlocked()) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'btn btn-secondary btn-sm';
          btn.style.marginLeft = '10px';
          btn.textContent = 'Open Settings';
          btn.onclick = () => switchView('settings');
          banner.appendChild(btn);
        }
        return;
      }
    }

    scannedInvoices = [];
    renderReviewList();

    try {
      if (mode === 'api') {
        lastEngineUsed = 'AI';
        setStatus(`Scanning ${queuedFiles.length} document(s) via AI...`, true, false);
        if (combine) {
          const allUrls = [];
          const allTexts = [];
          for (const q of queuedFiles) {
            const docInput = await extractDocumentInputs(q);
            allUrls.push(...docInput.dataUrls);
            if (docInput.textContent) allTexts.push(`--- ${q.name} ---\n${docInput.textContent}`);
          }
          const raw = await callSelectedAiProvider({ dataUrls: allUrls, textContent: allTexts.join('\n\n') }, settings);
          scannedInvoices.push(normalizeParsedInvoice(raw, queuedFiles.map(f => f.name)));
        } else {
          for (let i = 0; i < queuedFiles.length; i++) {
            const q = queuedFiles[i];
            setStatus(`Scanning (${i + 1}/${queuedFiles.length}): ${q.name} via AI...`, true, false);
            const docInput = await extractDocumentInputs(q);
            const raw = await callSelectedAiProvider(docInput, settings);
            scannedInvoices.push(normalizeParsedInvoice(raw, [q.name]));
          }
        }
        setStatus(`Scanned ${scannedInvoices.length} invoice(s) via AI. Review and approve or cancel below.`, false, false);
      } else {
        // Local PaddleOCR mode
        const serverOnline = await checkPaddleHealth();
        if (serverOnline) {
          lastEngineUsed = 'Local PaddleOCR';
          setStatus(`Scanning ${queuedFiles.length} document(s) locally with PaddleOCR...`, true, false);
          const payloadFiles = [];
          for (const q of queuedFiles) {
            payloadFiles.push({
              name: q.name,
              mimeType: q.mimeType,
              dataBase64: await readFileAsBase64(q.file)
            });
          }
          const resp = await fetch(settings.paddleUrl.replace(/\/$/, '') + '/ocr/parse', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              files: payloadFiles,
              companyHint: getCompanyHint(),
              combineAsSingle: combine,
              mode: 'invoice'
            })
          });
          const data = await resp.json();
          if (!resp.ok) throw new Error(data.error || 'Local PaddleOCR failed');
          scannedInvoices = (data.results || []).map(r => normalizeParsedInvoice(r, r.sourceFiles));
          setStatus(`Scanned ${scannedInvoices.length} invoice(s) locally via PaddleOCR. Review and apply below.`, false, false);
        } else {
          // Local document text/table extraction + Browser OCR fallback when Python PaddleOCR server isn't running
          lastEngineUsed = 'Local Document & OCR Parser';
          setStatus('Parsing uploaded document(s) locally...', true, false);
          const extractLocalText = async (q, idxLabel) => {
            const docInput = await extractDocumentInputs(q);
            let txt = (docInput.textContent || '').trim();
            if ((!txt || txt.length < 30) && docInput.dataUrls.length) {
              setStatus(`Browser OCR (${idxLabel}): ${q.name}...`, true, false);
              const Tesseract = await ensureTesseract();
              for (const u of docInput.dataUrls) {
                txt += '\n' + await recognizeBestText(Tesseract, u);
              }
            }
            return txt;
          };
          if (combine) {
            let fullText = '';
            for (let i = 0; i < queuedFiles.length; i++) {
              fullText += '\n' + await extractLocalText(queuedFiles[i], `${i + 1}/${queuedFiles.length}`);
            }
            scannedInvoices.push(normalizeParsedInvoice(parseInvoiceFromText(fullText), queuedFiles.map(f => f.name)));
          } else {
            for (let i = 0; i < queuedFiles.length; i++) {
              const q = queuedFiles[i];
              const text = await extractLocalText(q, `${i + 1}/${queuedFiles.length}`);
              scannedInvoices.push(normalizeParsedInvoice(parseInvoiceFromText(text), [q.name]));
            }
          }
          setStatus(`Parsed ${scannedInvoices.length} invoice(s) locally. Review and apply below.`, false, false);
        }
      }
    } catch (err) {
      setStatus(err.message || 'Scanning failed. Please check the file or settings.', false, true);
    }

    renderReviewList();
  }

  function findExistingClient(name, gstin) {
    const cleanName = (name || '').trim().toLowerCase();
    const cleanGstin = (gstin || '').trim().toUpperCase();
    if (cleanGstin && typeof bills !== 'undefined') {
      const byGstin = bills.find(b => (b.gstin || '').trim().toUpperCase() === cleanGstin && b.buyerName);
      if (byGstin) return byGstin.buyerName.trim();
    }
    if (!cleanName) return null;
    if (typeof getPartyBalances === 'function') {
      const party = getPartyBalances().find(p => p.name && p.name.trim().toLowerCase() === cleanName);
      if (party) return party.name.trim();
    }
    return null;
  }

  function findExistingSupplier(name, gstin) {
    const cleanName = (name || '').trim().toLowerCase();
    const cleanGstin = (gstin || '').trim().toUpperCase();
    if (typeof suppliers === 'undefined') return null;
    if (cleanGstin) {
      const byG = suppliers.find(s => (s.gstin || '').trim().toUpperCase() === cleanGstin);
      if (byG) return byG;
    }
    if (cleanName) {
      return suppliers.find(s => s.name && s.name.trim().toLowerCase() === cleanName) || null;
    }
    return null;
  }

  function findExistingStock(desc, per) {
    const d = (desc || '').trim().toLowerCase();
    if (!d || typeof inventory === 'undefined') return null;
    return inventory.find(x => x.desc && x.desc.trim().toLowerCase() === d && (!window.CustomUnits || window.CustomUnits.sameUnit(x.per, per))) ||
           inventory.find(x => x.desc && x.desc.trim().toLowerCase() === d) || null;
  }

  function esc(str) {
    return String(str == null ? '' : str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function renderReviewList() {
    const container = document.getElementById('scan-review-container');
    if (!container) return;
    if (!scannedInvoices.length) {
      container.innerHTML = '';
      return;
    }

    const batchBar = scannedInvoices.length ? `
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;background:#0f172a;color:#fff;padding:12px 16px;border-radius:10px;margin-bottom:14px;">
        <div>
          <div style="font-weight:800;font-size:0.95rem;">${scannedInvoices.length} Scanned Invoice${scannedInvoices.length > 1 ? 's' : ''} Ready (${esc(lastEngineUsed)})</div>
          <div style="font-size:0.76rem;opacity:0.85;">Review extracted details below, then Approve &amp; Save or Cancel.</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-danger btn-sm" onclick="InvoiceScanner.cancelAllScanned()">Cancel All</button>
          <button type="button" class="btn btn-accent" style="font-weight:700;" onclick="InvoiceScanner.saveAllScanned()">Approve &amp; Save All (${scannedInvoices.filter(x => x.selected).length})</button>
        </div>
      </div>
    ` : '';

    container.innerHTML = batchBar + scannedInvoices.map((inv, idx) => {
      const isPur = inv.invoiceType === 'purchase';
      const existingParty = isPur ? findExistingSupplier(inv.partyName, inv.partyGstin) : findExistingClient(inv.partyName, inv.partyGstin);
      const partyBadge = inv.partyName
        ? (existingParty
            ? `<span style="background:#dcfce7;color:#166534;padding:2px 8px;border-radius:999px;font-size:0.72rem;font-weight:700;">Existing ${isPur ? 'Supplier' : 'Client'}</span>`
            : `<span style="background:#dbeafe;color:#1e40af;padding:2px 8px;border-radius:999px;font-size:0.72rem;font-weight:700;">New ${isPur ? 'Supplier' : 'Client'} (Will Be Added)</span>`)
        : `<span style="background:#fef3c7;color:#92400e;padding:2px 8px;border-radius:999px;font-size:0.72rem;font-weight:700;">Party Name Empty</span>`;

      const itemsHtml = inv.items.map((it, rIdx) => {
        const stockMatch = findExistingStock(it.desc, it.per);
        const stockTag = stockMatch
          ? `<span style="font-size:0.7rem;color:#166534;font-weight:700;">In Stock: ${stockMatch.qty} ${esc(stockMatch.per)}</span>`
          : `<span style="font-size:0.7rem;color:#1d4ed8;font-weight:700;">+ New Stock Item</span>`;
        return `
          <div class="scan-item-row">
            <div>
              <input type="text" class="form-control" style="padding:5px 8px;font-size:0.82rem;" value="${esc(it.desc)}" onchange="InvoiceScanner.updateItem(${idx},${rIdx},'desc',this.value)">
              <div style="margin-top:2px;">${stockTag}</div>
            </div>
            <input type="number" step="any" class="form-control" style="padding:5px 6px;font-size:0.82rem;" value="${it.qty}" title="Qty" onchange="InvoiceScanner.updateItem(${idx},${rIdx},'qty',this.value)">
            <select class="form-control" style="padding:5px 4px;font-size:0.8rem;" onchange="InvoiceScanner.updateItem(${idx},${rIdx},'per',this.value)">
              ${['sqfeet', 'sqmt', 'pcs', 'rft', 'cft'].map(u => `<option value="${u}" ${it.per === u ? 'selected' : ''}>${u}</option>`).join('')}
            </select>
            <input type="number" step="any" class="form-control" style="padding:5px 6px;font-size:0.82rem;" value="${it.rate}" title="Rate" onchange="InvoiceScanner.updateItem(${idx},${rIdx},'rate',this.value)">
            <input type="number" step="any" class="form-control" style="padding:5px 6px;font-size:0.82rem;font-weight:700;" value="${it.amount}" title="Amount" onchange="InvoiceScanner.updateItem(${idx},${rIdx},'amount',this.value)">
            <button type="button" class="btn btn-secondary btn-sm" style="padding:4px 8px;" onclick="InvoiceScanner.removeItem(${idx},${rIdx})">×</button>
          </div>
        `;
      }).join('');

      return `
        <div class="card" style="border:1.5px solid #cbd5e1;margin-bottom:14px;background:#fff;">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid #e2e8f0;">
            <label style="display:flex;align-items:center;gap:8px;font-weight:800;font-size:0.95rem;cursor:pointer;">
              <input type="checkbox" ${inv.selected ? 'checked' : ''} onchange="InvoiceScanner.updateField(${idx},'selected',this.checked)">
              <span>Document #${idx + 1}: ${esc(inv.sourceFiles.join(', '))}</span>
            </label>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              ${partyBadge}
              <select class="form-control" style="width:auto;padding:4px 8px;font-size:0.82rem;font-weight:700;" onchange="InvoiceScanner.updateField(${idx},'invoiceType',this.value)">
                <option value="sale" ${inv.invoiceType === 'sale' ? 'selected' : ''}>Sales Invoice (Client + Ledger)</option>
                <option value="purchase" ${inv.invoiceType === 'purchase' ? 'selected' : ''}>Purchase Bill (Supplier + Add Stock)</option>
              </select>
            </div>
          </div>

          <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:8px;margin-bottom:10px;">
            <div class="form-group">
              <label>${isPur ? 'Supplier Name' : 'Client Name'}</label>
              <input type="text" class="form-control" value="${esc(inv.partyName)}" onchange="InvoiceScanner.updateField(${idx},'partyName',this.value)">
            </div>
            <div class="form-group">
              <label>${isPur ? 'Supplier GSTIN' : 'Client GSTIN'}</label>
              <input type="text" class="form-control" value="${esc(inv.partyGstin)}" onchange="InvoiceScanner.updateField(${idx},'partyGstin',this.value)">
            </div>
            <div class="form-group">
              <label>Invoice / Bill No</label>
              <input type="text" class="form-control" value="${esc(inv.invoiceNo)}" onchange="InvoiceScanner.updateField(${idx},'invoiceNo',this.value)">
            </div>
            <div class="form-group">
              <label>Date</label>
              <input type="date" class="form-control" value="${esc(inv.date)}" onchange="InvoiceScanner.updateField(${idx},'date',this.value)">
            </div>
            <div class="form-group" style="grid-column:1 / -1;">
              <label>Address</label>
              <input type="text" class="form-control" value="${esc(inv.partyAddress)}" onchange="InvoiceScanner.updateField(${idx},'partyAddress',this.value)">
            </div>
            <div class="form-group">
              <label>Tax Type</label>
              <select class="form-control" onchange="InvoiceScanner.updateField(${idx},'taxType',this.value)">
                <option value="gst18" ${inv.taxType === 'gst18' ? 'selected' : ''}>CGST 9% + SGST 9% (18%)</option>
                <option value="gst12" ${inv.taxType === 'gst12' ? 'selected' : ''}>CGST 6% + SGST 6% (12%)</option>
                <option value="gst5" ${inv.taxType === 'gst5' ? 'selected' : ''}>CGST 2.5% + SGST 2.5% (5%)</option>
                <option value="gst28" ${inv.taxType === 'gst28' ? 'selected' : ''}>CGST 14% + SGST 14% (28%)</option>
                <option value="igst18" ${inv.taxType === 'igst18' ? 'selected' : ''}>IGST 18%</option>
                <option value="none" ${inv.taxType === 'none' ? 'selected' : ''}>No Tax (0%)</option>
              </select>
            </div>
            <div class="form-group">
              <label>Payment Status</label>
              <select class="form-control" onchange="InvoiceScanner.updateField(${idx},'paymentStatus',this.value)">
                <option value="Unpaid" ${inv.paymentStatus === 'Unpaid' ? 'selected' : ''}>Unpaid / Credit</option>
                <option value="Paid" ${inv.paymentStatus === 'Paid' ? 'selected' : ''}>Paid</option>
                <option value="Partial" ${inv.paymentStatus === 'Partial' ? 'selected' : ''}>Partial</option>
              </select>
            </div>
            <div class="form-group">
              <label>Paid Amount</label>
              <input type="number" step="0.01" class="form-control" value="${inv.paidAmount}" onchange="InvoiceScanner.updateField(${idx},'paidAmount',this.value)">
            </div>
            <div class="form-group">
              <label>Grand Total</label>
              <input type="number" step="0.01" class="form-control" style="font-weight:800;" value="${inv.grandTotal}" onchange="InvoiceScanner.updateField(${idx},'grandTotal',this.value)">
            </div>
          </div>

          <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px;margin-bottom:10px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
              <strong style="font-size:0.82rem;">Line Items (${inv.items.length})</strong>
              <button type="button" class="btn btn-secondary btn-sm" style="padding:2px 8px;font-size:0.75rem;" onclick="InvoiceScanner.addItem(${idx})">+ Add Item</button>
            </div>
            ${itemsHtml || '<div style="font-size:0.8rem;color:#64748b;">No items detected — click + Add Item to enter manually.</div>'}
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
            <div style="display:flex;gap:14px;flex-wrap:wrap;font-size:0.8rem;">
              <label style="display:flex;align-items:center;gap:5px;cursor:pointer;">
                <input type="checkbox" ${inv.autoAddStock ? 'checked' : ''} onchange="InvoiceScanner.updateField(${idx},'autoAddStock',this.checked)">
                Add new items to Inventory
              </label>
              <label style="display:flex;align-items:center;gap:5px;cursor:pointer;">
                <input type="checkbox" ${inv.syncStockQty ? 'checked' : ''} onchange="InvoiceScanner.updateField(${idx},'syncStockQty',this.checked)">
                ${isPur ? 'Add purchased qty to Stock' : 'Deduct sold qty from Stock'}
              </label>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-danger btn-sm" onclick="InvoiceScanner.cancelOne(${idx})">Cancel Upload</button>
              <button type="button" class="btn btn-secondary btn-sm" onclick="InvoiceScanner.loadIntoManualForm(${idx})">Open in Manual Form</button>
              <button type="button" class="btn btn-primary btn-sm" onclick="InvoiceScanner.saveOne(${idx})">Approve &amp; Save ${isPur ? 'Purchase' : 'Invoice'}</button>
            </div>
          </div>
          ${inv.rawText ? `<details style="margin-top:10px;font-size:0.76rem;color:#475569;"><summary style="cursor:pointer;font-weight:700;">View Extracted OCR Text</summary><pre style="white-space:pre-wrap;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:8px;margin-top:6px;max-height:160px;overflow:auto;">${esc(inv.rawText)}</pre></details>` : ''}
        </div>
      `;
    }).join('');
  }

  function updateField(idx, field, value) {
    const inv = scannedInvoices[idx];
    if (!inv) return;
    if (field === 'invoiceType') {
      const prevType = inv.invoiceType === 'purchase' ? 'purchase' : 'sale';
      const nextType = value === 'purchase' ? 'purchase' : 'sale';
      if (prevType === 'purchase') {
        inv.sellerName = inv.partyName || inv.sellerName || '';
        inv.sellerGstin = inv.partyGstin || inv.sellerGstin || '';
        inv.sellerAddress = inv.partyAddress || inv.sellerAddress || '';
      } else {
        inv.buyerName = inv.partyName || inv.buyerName || '';
        inv.buyerGstin = inv.partyGstin || inv.buyerGstin || '';
        inv.buyerAddress = inv.partyAddress || inv.buyerAddress || '';
      }
      inv.invoiceType = nextType;
      if (nextType === 'purchase') {
        inv.partyName = inv.sellerName || '';
        inv.partyGstin = inv.sellerGstin || '';
        inv.partyAddress = inv.sellerAddress || '';
      } else {
        inv.partyName = inv.buyerName || '';
        inv.partyGstin = inv.buyerGstin || '';
        inv.partyAddress = inv.buyerAddress || '';
      }
      renderReviewList();
      return;
    }
    if (field === 'paidAmount' || field === 'grandTotal') inv[field] = toNum(value);
    else inv[field] = value;
    if (field === 'partyName') {
      if (inv.invoiceType === 'purchase') inv.sellerName = value;
      else inv.buyerName = value;
    } else if (field === 'partyGstin') {
      if (inv.invoiceType === 'purchase') inv.sellerGstin = value;
      else inv.buyerGstin = value;
    } else if (field === 'partyAddress') {
      if (inv.invoiceType === 'purchase') inv.sellerAddress = value;
      else inv.buyerAddress = value;
    }
    if (field === 'paymentStatus') {
      if (value === 'Paid') inv.paidAmount = toNum(inv.grandTotal);
      else if (value === 'Unpaid') inv.paidAmount = 0;
    }
    if (field === 'selected') renderReviewList();
  }

  function updateItem(idx, rIdx, field, value) {
    const inv = scannedInvoices[idx];
    if (!inv || !inv.items[rIdx]) return;
    const it = inv.items[rIdx];
    if (field === 'qty' || field === 'rate' || field === 'amount') {
      it[field] = toNum(value);
      if (field === 'qty' || field === 'rate') it.amount = Math.round(toNum(it.qty) * toNum(it.rate) * 100) / 100;
    } else {
      it[field] = value;
    }
    recomputeScannedTotals(inv);
    renderReviewList();
  }

  function addItem(idx) {
    const inv = scannedInvoices[idx];
    if (!inv) return;
    inv.items.push({ desc: '', hsn: '', size1: '', size2: '', pcs: '', qty: 1, rate: 0, per: 'pcs', amount: 0 });
    renderReviewList();
  }

  function removeItem(idx, rIdx) {
    const inv = scannedInvoices[idx];
    if (!inv) return;
    inv.items.splice(rIdx, 1);
    recomputeScannedTotals(inv);
    renderReviewList();
  }

  function recomputeScannedTotals(inv) {
    inv.subTotal = Math.round(inv.items.reduce((s, i) => s + toNum(i.amount), 0) * 100) / 100;
    const rateMap = { gst18: [9, 9, 0], gst12: [6, 6, 0], gst5: [2.5, 2.5, 0], gst28: [14, 14, 0], igst18: [0, 0, 18], none: [0, 0, 0] };
    const [cr, sr, ir] = rateMap[inv.taxType] || [0, 0, 0];
    inv.cgstAmount = Math.round(inv.subTotal * (cr / 100) * 100) / 100;
    inv.sgstAmount = Math.round(inv.subTotal * (sr / 100) * 100) / 100;
    inv.igstAmount = Math.round(inv.subTotal * (ir / 100) * 100) / 100;
    inv.grandTotal = Math.round(inv.subTotal + inv.cgstAmount + inv.sgstAmount + inv.igstAmount);
    if (inv.paymentStatus === 'Paid') inv.paidAmount = inv.grandTotal;
  }

  function loadIntoManualForm(idx) {
    const inv = scannedInvoices[idx];
    if (!inv) return;
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v || ''; };

    if (inv.invoiceType === 'purchase') {
      if (typeof openPurchaseModal === 'function') openPurchaseModal(null);
      setPurchaseEntryMode('manual');
      const supMatch = findExistingSupplier(inv.partyName || inv.sellerName, inv.partyGstin || inv.sellerGstin);
      const supName = supMatch ? supMatch.name : (inv.partyName || inv.sellerName);
      if (supMatch) setVal('pur_supplier_select', supMatch.id);
      setVal('pur_company_name', supName);
      setVal('pur_company_gstin', inv.partyGstin || inv.sellerGstin);
      setVal('pur_company_addr', inv.partyAddress || inv.sellerAddress);
      setVal('pur_company_state', inv.partyState);
      setVal('pur_company_phone', inv.partyPhone);
      setVal('pur_company_email', inv.partyEmail);
      if (inv.invoiceNo) setVal('pur_bill_no', inv.invoiceNo);
      if (inv.date) setVal('pur_bill_date', inv.date);
      setVal('pur_vehicle_no', inv.vehicleNo);
      const purTaxMap = { gst18: 'GST_18', gst12: 'GST_12', gst5: 'GST_5', gst28: 'GST_18', igst18: 'IGST_18', none: 'NONE' };
      setVal('pur_tax_type', purTaxMap[inv.taxType] || 'GST_18');
      setVal('pur_payment_status', inv.paymentStatus || 'Unpaid');
      setVal('pur_paid_amount', inv.paidAmount || 0);
      setVal('pur_paid_mode', inv.paymentMode || 'Cash');

      const purContainer = document.getElementById('purchase-items-container');
      if (purContainer && typeof addPurchaseItemRow === 'function') {
        purContainer.innerHTML = '';
        (inv.items.length ? inv.items : [{ desc: '', hsn: '', size1: '', size2: '', pcs: '', qty: 1, rate: 0, per: 'pcs' }]).forEach(it => {
          addPurchaseItemRow(it.desc, it.hsn || '', it.size1 || '', it.size2 || '', it.pcs || '', it.qty, it.rate, it.per || 'pcs');
        });
      }
      if (typeof calculatePurchaseTotals === 'function') calculatePurchaseTotals();
      if (typeof showToast === 'function') showToast('Loaded scanned bill into Purchase form');
      return;
    }

    setCreateEntryMode('manual');
    if (typeof initDefaultForm === 'function') initDefaultForm();

    const canonicalClient = findExistingClient(inv.partyName, inv.partyGstin);
    setVal('buyer_name', canonicalClient || inv.partyName);
    if (typeof onBuyerNameInput === 'function') onBuyerNameInput(canonicalClient || inv.partyName);
    setVal('buyer_gstin', inv.partyGstin);
    setVal('buyer_address', inv.partyAddress);
    setVal('place_of_supply', inv.placeOfSupply);
    setVal('vehicle_no', inv.vehicleNo);
    setVal('transport_mode', inv.transportMode);
    if (inv.invoiceNo) setVal('invoice_no', inv.invoiceNo);
    if (inv.date) setVal('invoice_date', inv.date);
    setVal('tax_type', inv.taxType);
    setVal('payment_status', inv.paymentStatus);
    setVal('initial_paid', inv.paidAmount || '');

    const container = document.getElementById('items-list-container');
    if (container && typeof addItemRow === 'function') {
      container.innerHTML = '';
      (inv.items.length ? inv.items : [{ desc: '', qty: 1, rate: 0, per: 'pcs' }]).forEach(it => {
        const match = findExistingStock(it.desc, it.per);
        addItemRow(it.desc, it.size1 || '', it.size2 || '', it.pcs || '', it.qty, it.rate, it.per, match ? match.id : '');
      });
    }
    if (typeof recalculateTotals === 'function') recalculateTotals();
    if (typeof showToast === 'function') showToast('Loaded scanned invoice into manual form');
  }

  function applyAndSaveInvoice(inv) {
    const summary = { newClients: 0, newSuppliers: 0, newStock: 0, updatedStock: 0 };
    const rateMap = { gst18: [9, 9, 0], gst12: [6, 6, 0], gst5: [2.5, 2.5, 0], gst28: [14, 14, 0], igst18: [0, 0, 18], none: [0, 0, 0] };
    const [cgstRate, sgstRate, igstRate] = rateMap[inv.taxType] || [0, 0, 0];

    const normalizedItems = (inv.items && inv.items.length ? inv.items : [{ desc: 'Material / Goods', qty: 1, rate: toNum(inv.grandTotal), per: 'pcs', amount: toNum(inv.grandTotal) }]).map(it => {
      const qty = toNum(it.qty) || 1;
      const rate = toNum(it.rate);
      const amt = toNum(it.amount) || Math.round(qty * rate * 100) / 100;
      return {
        desc: String(it.desc || 'Material / Goods').trim() || 'Material / Goods',
        hsn: String(it.hsn || '').trim(),
        size1: it.size1 || '',
        size2: it.size2 || '',
        pcs: it.pcs || '',
        qty,
        rate,
        per: it.per || 'pcs',
        amount: amt
      };
    });

    const subTotal = Math.round(normalizedItems.reduce((s, i) => s + i.amount, 0) * 100) / 100;
    const cgstAmount = toNum(inv.cgstAmount) || Math.round(subTotal * (cgstRate / 100) * 100) / 100;
    const sgstAmount = toNum(inv.sgstAmount) || Math.round(subTotal * (sgstRate / 100) * 100) / 100;
    const igstAmount = toNum(inv.igstAmount) || Math.round(subTotal * (igstRate / 100) * 100) / 100;
    const unrounded = subTotal + cgstAmount + sgstAmount + igstAmount;
    const parsedGrand = toNum(inv.grandTotal);
    const grandTotal = parsedGrand > 0 ? parsedGrand : Math.round(unrounded);
    const roundOff = Math.round((grandTotal - unrounded) * 100) / 100;
    const paidAmount = inv.paymentStatus === 'Paid' ? grandTotal : toNum(inv.paidAmount);
    const status = paidAmount >= grandTotal && grandTotal > 0 ? 'Paid' : (paidAmount > 0 ? 'Partial' : 'Unpaid');
    const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(String(inv.date || '')) ? inv.date : new Date().toISOString().split('T')[0];

    if (inv.invoiceType === 'purchase') {
      const supName = inv.partyName || inv.sellerName || 'Supplier';
      const existingSup = findExistingSupplier(supName, inv.partyGstin || inv.sellerGstin);
      if (existingSup) {
        if (inv.partyGstin && !existingSup.gstin) existingSup.gstin = inv.partyGstin;
        if (inv.partyAddress && !existingSup.address) existingSup.address = inv.partyAddress;
      } else {
        suppliers.push({
          id: 'sup_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
          name: supName,
          gstin: inv.partyGstin || inv.sellerGstin || '',
          address: inv.partyAddress || inv.sellerAddress || '',
          state: inv.partyState || '',
          phone: inv.partyPhone || '',
          email: inv.partyEmail || '',
          bankName: ''
        });
        summary.newSuppliers++;
      }

      purchases.unshift({
        id: 'pur_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
        billNo: inv.invoiceNo || ('PUR-' + Date.now().toString().slice(-4)),
        date: safeDate,
        supplierName: existingSup ? existingSup.name : supName,
        supplierGstin: inv.partyGstin || inv.sellerGstin || '',
        supplierAddr: inv.partyAddress || inv.sellerAddress || '',
        supplierState: inv.partyState || '',
        supplierPhone: inv.partyPhone || '',
        supplierEmail: inv.partyEmail || '',
        supplierBank: '',
        vehicleNo: inv.vehicleNo || '',
        ewayBillNo: '',
        items: normalizedItems,
        subTotal,
        taxType: inv.taxType.toUpperCase(),
        cgstRate,
        cgstAmount,
        sgstRate,
        sgstAmount,
        igstRate,
        igstAmount,
        roundOff,
        grandTotal,
        status,
        paidAmount,
        paymentMode: inv.paymentMode || 'Cash',
        createdAt: new Date().toISOString()
      });

      normalizedItems.forEach(it => {
        const existingInv = findExistingStock(it.desc, it.per);
        if (existingInv) {
          if (inv.syncStockQty) {
            existingInv.qty = Math.round(((parseFloat(existingInv.qty) || 0) + it.qty) * 1000000) / 1000000;
            if (it.rate > 0) existingInv.rate = it.rate;
            existingInv.value = Math.round(existingInv.qty * (parseFloat(existingInv.rate) || 0) * 100) / 100;
            existingInv.updatedAt = new Date().toISOString();
            summary.updatedStock++;
          }
        } else if (inv.autoAddStock) {
          const newQty = inv.syncStockQty ? it.qty : 0;
          inventory.push({
            id: 'inv_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
            desc: it.desc,
            hsn: it.hsn || '',
            size1: it.size1 || '',
            size2: it.size2 || '',
            extraSizes: [],
            pcs: it.pcs || '',
            qty: newQty,
            rate: it.rate,
            per: it.per || 'pcs',
            value: Math.round(newQty * it.rate * 100) / 100,
            updatedAt: new Date().toISOString()
          });
          summary.newStock++;
        }
      });
    } else {
      const clientName = inv.partyName || 'Cash / General Buyer';
      const existingClient = findExistingClient(clientName, inv.partyGstin);
      const finalBuyerName = existingClient || clientName;
      if (!existingClient && finalBuyerName !== 'Cash / General Buyer') summary.newClients++;

      normalizedItems.forEach(it => {
        const existingInv = findExistingStock(it.desc, it.per);
        if (existingInv) {
          it.invId = existingInv.id;
          if (inv.syncStockQty) {
            existingInv.qty = Math.max(0, Math.round(((parseFloat(existingInv.qty) || 0) - it.qty) * 1000000) / 1000000);
            existingInv.value = Math.round(existingInv.qty * (parseFloat(existingInv.rate) || 0) * 100) / 100;
            existingInv.updatedAt = new Date().toISOString();
            summary.updatedStock++;
          }
        } else if (inv.autoAddStock && it.desc !== 'Material / Goods') {
          const created = {
            id: 'inv_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
            desc: it.desc,
            hsn: it.hsn || '',
            size1: it.size1 || '',
            size2: it.size2 || '',
            extraSizes: [],
            pcs: it.pcs || '',
            qty: 0,
            rate: it.rate,
            per: it.per || 'pcs',
            value: 0,
            updatedAt: new Date().toISOString()
          };
          inventory.push(created);
          it.invId = created.id;
          summary.newStock++;
        }
      });

      bills.unshift({
        id: 'bill_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
        companyName: inv.sellerName || companyProfile.name || '',
        companyGstin: inv.sellerGstin || companyProfile.gstin || '',
        companyAddress: inv.sellerAddress || companyProfile.address || '',
        showBankDetails: companyProfile.showBankDetails !== false,
        buyerName: finalBuyerName,
        invoiceNo: inv.invoiceNo || (typeof getNextInvoiceNumber === 'function' ? getNextInvoiceNumber() : ''),
        date: safeDate,
        address: inv.partyAddress || '',
        placeOfSupply: inv.placeOfSupply || '',
        transportMode: inv.transportMode || '',
        gstin: inv.partyGstin || '',
        vehicleNo: inv.vehicleNo || '',
        items: normalizedItems,
        taxType: inv.taxType,
        subTotal,
        cgstRate,
        sgstRate,
        igstRate,
        cgstAmount,
        sgstAmount,
        igstAmount,
        roundOff,
        grandTotal,
        words: typeof numberToIndianWords === 'function' ? numberToIndianWords(grandTotal) : '',
        status,
        paidAmount,
        createdAt: new Date().toISOString()
      });
    }

    return summary;
  }

  function persistAndRefreshAll() {
    if (typeof saveBillsToStorage === 'function') saveBillsToStorage();
    if (typeof saveInventoryToStorage === 'function') saveInventoryToStorage();
    if (typeof savePurchasesToStorage === 'function') savePurchasesToStorage();
    if (typeof saveSuppliersToStorage === 'function') saveSuppliersToStorage();
    if (typeof updatePartyDatalist === 'function') updatePartyDatalist();
    if (typeof populateSupplierDropdown === 'function') populateSupplierDropdown();
    if (typeof updateInventoryDatalist === 'function') updateInventoryDatalist();
    if (typeof updateSupplierDatalist === 'function') updateSupplierDatalist();
    if (typeof updateStats === 'function') updateStats();
    if (typeof renderBillsList === 'function') renderBillsList();
    if (typeof renderLedgerList === 'function') renderLedgerList();
    if (typeof renderInventoryList === 'function') renderInventoryList();
    if (typeof updateInventoryStats === 'function') updateInventoryStats();
    if (typeof updatePurchaseStats === 'function') updatePurchaseStats();
    if (typeof renderPurchaseBillsList === 'function') renderPurchaseBillsList();
    if (typeof renderSupplierLedgerList === 'function') renderSupplierLedgerList();
    if (typeof initDefaultForm === 'function') initDefaultForm();
  }

  function cancelOne(idx) {
    if (idx < 0 || idx >= scannedInvoices.length) return;
    scannedInvoices.splice(idx, 1);
    renderReviewList();
    if (!scannedInvoices.length) setStatus('Upload cancelled. No changes were saved.', false, false);
    if (typeof showToast === 'function') showToast('Scanned upload cancelled');
  }

  function cancelAllScanned() {
    scannedInvoices = [];
    renderReviewList();
    setStatus('All scanned uploads cancelled. No changes were saved.', false, false);
    if (typeof showToast === 'function') showToast('Cancelled all scanned uploads');
  }

  function resetInvoiceListFilters() {
    const s = document.getElementById('bill-search-input');
    const f = document.getElementById('bill-filter-status');
    if (s) s.value = '';
    if (f) f.value = 'ALL';
  }

  function saveOne(idx) {
    const inv = scannedInvoices[idx];
    if (!inv) return;
    try {
      const sum = applyAndSaveInvoice(inv);
      resetInvoiceListFilters();
      persistAndRefreshAll();
      scannedInvoices.splice(idx, 1);
      if (!scannedInvoices.length) {
        queuedFiles.forEach(f => { if (f.previewUrl) URL.revokeObjectURL(f.previewUrl); });
        queuedFiles = [];
        renderQueue();
      }
      renderReviewList();
      const parts = [];
      if (sum.newClients) parts.push(`${sum.newClients} new client`);
      if (sum.newSuppliers) parts.push(`${sum.newSuppliers} new supplier`);
      if (sum.newStock) parts.push(`${sum.newStock} new stock item`);
      if (sum.updatedStock) parts.push(`${sum.updatedStock} stock updated`);
      const targetLabel = inv.invoiceType === 'purchase' ? 'Saved to Purchases & Stock' : 'Saved to Tax Invoices';
      if (typeof showToast === 'function') showToast(targetLabel + (parts.length ? ': ' + parts.join(', ') : ''));
      if (!scannedInvoices.length && typeof switchView === 'function') {
        switchView(inv.invoiceType === 'purchase' ? 'inventory' : 'bills');
      }
    } catch (err) {
      setStatus('Could not save invoice: ' + (err && err.message ? err.message : err), false, true);
      alert('Could not save invoice: ' + (err && err.message ? err.message : err));
    }
  }

  function saveAllScanned() {
    const selected = scannedInvoices.filter(x => x.selected);
    if (!selected.length) {
      alert('Select at least one invoice to save.');
      return;
    }
    try {
      const totals = { count: 0, sales: 0, purchases: 0, newClients: 0, newSuppliers: 0, newStock: 0, updatedStock: 0 };
      selected.forEach(inv => {
        const s = applyAndSaveInvoice(inv);
        totals.count++;
        if (inv.invoiceType === 'purchase') totals.purchases++;
        else totals.sales++;
        totals.newClients += s.newClients;
        totals.newSuppliers += s.newSuppliers;
        totals.newStock += s.newStock;
        totals.updatedStock += s.updatedStock;
      });
      resetInvoiceListFilters();
      persistAndRefreshAll();
      scannedInvoices = scannedInvoices.filter(x => !x.selected);
      if (!scannedInvoices.length) {
        queuedFiles.forEach(f => { if (f.previewUrl) URL.revokeObjectURL(f.previewUrl); });
        queuedFiles = [];
        renderQueue();
      }
      renderReviewList();
      setStatus(`Saved ${totals.count} invoice(s) — ${totals.newClients} new client(s), ${totals.newSuppliers} new supplier(s), ${totals.newStock} new stock item(s), ${totals.updatedStock} stock update(s).`, false, false);
      if (typeof showToast === 'function') showToast(`Saved ${totals.count} scanned invoice(s) & synced stock/ledger!`);
      if (!scannedInvoices.length && typeof switchView === 'function') {
        switchView(totals.sales > 0 ? 'bills' : 'inventory');
      }
    } catch (err) {
      setStatus('Could not save batch: ' + (err && err.message ? err.message : err), false, true);
      alert('Could not save scanned invoices: ' + (err && err.message ? err.message : err));
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    syncSettingsInputs();
    envLoadPromise = tryLoadLocalServerEnv();
    const dropZone = document.getElementById('scan-drop-zone');
    if (dropZone) {
      dropZone.addEventListener('dragover', e => { e.preventDefault(); dropZone.style.borderColor = 'var(--primary)'; });
      dropZone.addEventListener('dragleave', () => { dropZone.style.borderColor = '#94a3b8'; });
      dropZone.addEventListener('drop', e => {
        e.preventDefault();
        dropZone.style.borderColor = '#94a3b8';
        if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files);
      });
    }
  });

  window.InvoiceScanner = {
    setCreateEntryMode,
    setPurchaseEntryMode,
    setStockEntryMode,
    openUploadWorkspace,
    openUploadChoiceModal,
    closeUploadChoiceModal,
    chooseUploadType,
    syncAiLockState,
    addFiles,
    addStockFiles,
    removeQueuedFile,
    removeStockQueuedFile,
    clearQueue,
    clearStockQueue,
    openCameraCapture,
    closeCameraCapture,
    snapCameraPhoto,
    runScan,
    runStockScan,
    updateField,
    updateItem,
    addItem,
    removeItem,
    loadIntoManualForm,
    saveOne,
    cancelOne,
    saveAllScanned,
    cancelAllScanned,
    saveOcrSettingsFromForm,
    onProviderSelectChange,
    onApiKeyInput,
    clearCustomApiKey,
    syncSettingsInputs,
    checkPaddleHealth,
    importEnvFile,
    toggleKeyVisibility
  };
})();
