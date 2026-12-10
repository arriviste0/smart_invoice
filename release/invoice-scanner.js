/* Smart Invoice Scanner & Batch Importer (Groq Vision API + Local PaddleOCR + In-Browser Fallback) */
(function () {
  'use strict';

  const SETTINGS_KEY = 'vyapar_ocr_settings_v1';
  const DEFAULT_SETTINGS = {
    groqApiKey: '',
    groqModel: 'qwen/qwen3.8-27b',
    paddleUrl: 'http://127.0.0.1:8765',
    autoAddNewStock: true,
    autoSyncStockQty: true
  };
  const DEPRECATED_GROQ_MODELS = new Set([
    'meta-llama/llama-4-scout-17b-16e-instruct',
    'meta-llama/llama-4-maverick-17b-128e-instruct'
  ]);

  let queuedFiles = [];
  let scannedInvoices = [];
  let activeCameraStream = null;
  let lastEngineUsed = '';

  function loadSettings() {
    const baked = (window.VYAPAR_OCR_CONFIG && typeof window.VYAPAR_OCR_CONFIG === 'object') ? window.VYAPAR_OCR_CONFIG : {};
    try {
      const parsed = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
      const merged = Object.assign({}, DEFAULT_SETTINGS, baked, parsed || {});
      if (!merged.groqApiKey && baked.groqApiKey) merged.groqApiKey = baked.groqApiKey;
      if (!merged.groqModel || DEPRECATED_GROQ_MODELS.has(merged.groqModel)) {
        merged.groqModel = (baked.groqModel && !DEPRECATED_GROQ_MODELS.has(baked.groqModel)) ? baked.groqModel : DEFAULT_SETTINGS.groqModel;
      }
      if (!merged.paddleUrl && baked.paddleUrl) merged.paddleUrl = baked.paddleUrl;
      return merged;
    } catch (_) {
      return Object.assign({}, DEFAULT_SETTINGS, baked);
    }
  }

  function saveSettings(partial) {
    const next = Object.assign(loadSettings(), partial || {});
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    syncSettingsInputs();
    return next;
  }

  function syncSettingsInputs() {
    const s = loadSettings();
    const keyEl = document.getElementById('cfg_groq_api_key');
    const modEl = document.getElementById('cfg_groq_model');
    const urlEl = document.getElementById('cfg_paddle_url');
    const inlineKey = document.getElementById('scan_groq_api_key');
    const inlineMod = document.getElementById('scan_groq_model');
    if (keyEl) keyEl.value = s.groqApiKey || '';
    if (modEl) modEl.value = s.groqModel || DEFAULT_SETTINGS.groqModel;
    if (urlEl) urlEl.value = s.paddleUrl || DEFAULT_SETTINGS.paddleUrl;
    if (inlineKey) inlineKey.value = s.groqApiKey || '';
    if (inlineMod) inlineMod.value = s.groqModel || DEFAULT_SETTINGS.groqModel;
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
    const patch = {};
    if (envMap.GROQ_API_KEY) patch.groqApiKey = envMap.GROQ_API_KEY;
    if (envMap.GROQ_MODEL) patch.groqModel = envMap.GROQ_MODEL;
    if (envMap.PADDLE_OCR_URL) patch.paddleUrl = envMap.PADDLE_OCR_URL.replace(/\/$/, '');
    if (Object.keys(patch).length) saveSettings(patch);
    return patch;
  }

  async function importEnvFile(file) {
    if (!file) return;
    const text = await file.text();
    const parsed = parseEnvText(text);
    const applied = applyEnvObject(parsed);
    const keys = Object.keys(applied);
    if (!keys.length) {
      setStatus('No GROQ_API_KEY, GROQ_MODEL, or PADDLE_OCR_URL found in that .env file.', false, true);
      return;
    }
    setStatus('Loaded .env settings: ' + keys.join(', '), false, false);
    if (typeof showToast === 'function') showToast('Loaded .env (' + keys.join(', ') + ')');
  }

  async function tryLoadLocalServerEnv() {
    if (location.hostname !== '127.0.0.1' && location.hostname !== 'localhost') return;
    try {
      const res = await fetch('/__ocr/env', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      const s = loadSettings();
      const patch = {};
      if (data.GROQ_API_KEY && !s.groqApiKey) patch.groqApiKey = data.GROQ_API_KEY;
      if (data.GROQ_MODEL && s.groqModel === DEFAULT_SETTINGS.groqModel) patch.groqModel = data.GROQ_MODEL;
      if (data.PADDLE_OCR_URL && s.paddleUrl === DEFAULT_SETTINGS.paddleUrl) patch.paddleUrl = data.PADDLE_OCR_URL;
      if (Object.keys(patch).length) saveSettings(patch);
    } catch (_) {}
  }

  function saveInlineGroqInputs() {
    const inlineKeyEl = document.getElementById('scan_groq_api_key');
    const inlineModEl = document.getElementById('scan_groq_model');
    const patch = {};
    if (inlineKeyEl) patch.groqApiKey = inlineKeyEl.value.trim();
    if (inlineModEl && inlineModEl.value.trim()) patch.groqModel = inlineModEl.value.trim();
    return saveSettings(patch);
  }

  function toggleKeyVisibility(inputId, btn) {
    const inp = document.getElementById(inputId);
    if (!inp) return;
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    if (btn) btn.textContent = show ? 'Hide' : 'Show';
  }

  function saveOcrSettingsFromForm() {
    const keyEl = document.getElementById('cfg_groq_api_key');
    const modEl = document.getElementById('cfg_groq_model');
    const urlEl = document.getElementById('cfg_paddle_url');
    saveSettings({
      groqApiKey: keyEl ? keyEl.value.trim() : '',
      groqModel: (modEl && modEl.value.trim()) || DEFAULT_SETTINGS.groqModel,
      paddleUrl: ((urlEl && urlEl.value.trim()) || DEFAULT_SETTINGS.paddleUrl).replace(/\/$/, '')
    });
    if (typeof showToast === 'function') showToast('Invoice Scanner settings saved');
    checkPaddleHealth();
  }

  function setCreateEntryMode(mode) {
    const isUpload = mode === 'upload';
    const manualBtn = document.getElementById('mode-btn-manual');
    const uploadBtn = document.getElementById('mode-btn-upload');
    const billForm = document.getElementById('bill-form');
    const uploadPanel = document.getElementById('bill-upload-panel');
    if (manualBtn) {
      manualBtn.classList.toggle('btn-primary', !isUpload);
      manualBtn.classList.toggle('btn-secondary', isUpload);
    }
    if (uploadBtn) {
      uploadBtn.classList.toggle('btn-primary', isUpload);
      uploadBtn.classList.toggle('btn-secondary', !isUpload);
    }
    if (billForm) billForm.style.display = isUpload ? 'none' : '';
    if (uploadPanel) uploadPanel.style.display = isUpload ? 'block' : 'none';
    if (isUpload) {
      syncSettingsInputs();
      checkPaddleHealth();
    }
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

  function addFiles(fileList) {
    const incoming = Array.from(fileList || []).filter(Boolean);
    if (!incoming.length) return;
    incoming.forEach(file => {
      const id = 'doc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
      const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
      const item = {
        id,
        file,
        name: file.name || ('scan_' + queuedFiles.length + '.jpg'),
        mimeType: file.type || (isPdf ? 'application/pdf' : 'image/jpeg'),
        isPdf,
        previewUrl: isPdf ? '' : URL.createObjectURL(file)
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
        ${f.previewUrl
          ? `<img src="${f.previewUrl}" alt="" style="width:42px;height:42px;object-fit:cover;border-radius:6px;border:1px solid #e2e8f0;flex-shrink:0;">`
          : `<div style="width:42px;height:42px;border-radius:6px;background:#fee2e2;color:#b91c1c;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:0.72rem;flex-shrink:0;">PDF</div>`
        }
        <div style="flex:1;min-width:0;">
          <div style="font-size:0.84rem;font-weight:700;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(f.name)}</div>
          <div style="font-size:0.72rem;color:#64748b;">${(f.file.size / 1024).toFixed(1)} KB</div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" style="padding:3px 8px;font-size:0.75rem;" onclick="InvoiceScanner.removeQueuedFile('${f.id}')">Remove</button>
      </div>
    `).join('');
  }

  // Camera capture modal for desktop/mobile webcams
  async function openCameraCapture() {
    const modal = document.getElementById('scan-camera-modal');
    const video = document.getElementById('scan-camera-video');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const nativeCam = document.getElementById('scan-camera-input');
      if (nativeCam) nativeCam.click();
      return;
    }
    try {
      activeCameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      if (video) video.srcObject = activeCameraStream;
      if (modal) modal.classList.add('active');
    } catch (_) {
      const nativeCam = document.getElementById('scan-camera-input');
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
      const file = new File([blob], `camera_invoice_${Date.now()}.jpg`, { type: 'image/jpeg' });
      addFiles([file]);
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

  function imageFileToDataUrl(file, maxEdge = 2000) {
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
        canvas.getContext('2d').drawImage(img, 0, 0, width, height);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/jpeg', 0.9));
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

  async function fileToPageDataUrls(queuedItem) {
    if (!queuedItem.isPdf) {
      return [await imageFileToDataUrl(queuedItem.file)];
    }
    const pdfjs = await ensurePdfJs();
    const buf = await queuedItem.file.arrayBuffer();
    const pdf = await pdfjs.getDocument({ data: buf }).promise;
    const pages = [];
    for (let p = 1; p <= Math.min(pdf.numPages, 5); p++) {
      const page = await pdf.getPage(p);
      const viewport = page.getViewport({ scale: 2.0 });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      pages.push(canvas.toDataURL('image/jpeg', 0.9));
    }
    return pages;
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
    if (/(sq\.?\s*f|sqft|sqfeet|sft)/.test(u)) return 'sqfeet';
    if (/(sq\.?\s*m|sqmt|sqmr|sqm)/.test(u)) return 'sqmt';
    if (/rft/.test(u)) return 'rft';
    if (/cft/.test(u)) return 'cft';
    if (/(pc|pcs|nos|unit|box|kg|ltr|bag|pkt|set)/.test(u)) {
      if (window.CustomUnits && typeof window.CustomUnits.normalize === 'function') {
        const known = window.CustomUnits.normalize(raw);
        if (known) return known;
      }
      return 'pcs';
    }
    if (window.CustomUnits && typeof window.CustomUnits.normalize === 'function') {
      return window.CustomUnits.normalize(raw) || 'pcs';
    }
    return 'pcs';
  }

  function normalizeParsedInvoice(raw, fallbackFiles) {
    const items = (Array.isArray(raw.items) ? raw.items : []).map(it => {
      const qty = parseFloat(it.qty) || 0;
      const rate = parseFloat(it.rate) || 0;
      const amount = parseFloat(it.amount) || (Math.round(qty * rate * 100) / 100);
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

    const subTotal = parseFloat(raw.subTotal) || Math.round(items.reduce((s, i) => s + (parseFloat(i.amount) || 0), 0) * 100) / 100;
    const cgstAmount = parseFloat(raw.cgstAmount) || 0;
    const sgstAmount = parseFloat(raw.sgstAmount) || 0;
    const igstAmount = parseFloat(raw.igstAmount) || 0;
    const grandTotal = parseFloat(raw.grandTotal) || Math.round((subTotal + cgstAmount + sgstAmount + igstAmount) * 100) / 100;
    const paymentStatus = ['Paid', 'Partial', 'Unpaid'].includes(raw.paymentStatus) ? raw.paymentStatus : 'Unpaid';
    const paidAmount = paymentStatus === 'Paid' ? (parseFloat(raw.paidAmount) || grandTotal) : (parseFloat(raw.paidAmount) || 0);

    let taxType = raw.taxType || 'gst18';
    if (!['gst18', 'gst12', 'gst5', 'gst28', 'igst18', 'none'].includes(taxType)) taxType = 'gst18';

    return {
      uid: 'scan_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      selected: true,
      invoiceType: raw.invoiceType === 'purchase' ? 'purchase' : 'sale',
      sellerName: String(raw.sellerName || '').trim(),
      sellerGstin: String(raw.sellerGstin || '').trim().toUpperCase(),
      sellerAddress: String(raw.sellerAddress || '').trim(),
      partyName: String(raw.partyName || raw.buyerName || '').trim(),
      partyGstin: String(raw.partyGstin || raw.buyerGstin || '').trim().toUpperCase(),
      partyAddress: String(raw.partyAddress || raw.buyerAddress || '').trim(),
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

  async function callGroqOnImages(dataUrls, settings) {
    const hint = getCompanyHint();
    const prompt = [
      'Extract all structured invoice details from the attached invoice image(s) into strict JSON.',
      `My own business is: name="${hint.name}", gstin="${hint.gstin}".`,
      'Classify "invoiceType" as "sale" if my business is the Seller/Billed By (or if unclear), and "purchase" if my business is the Buyer/Billed To.',
      'Return ONLY a JSON object with this exact shape:',
      '{',
      '  "invoiceType": "sale" | "purchase",',
      '  "sellerName": "", "sellerGstin": "", "sellerAddress": "",',
      '  "partyName": "customer name for sale OR supplier name for purchase",',
      '  "partyGstin": "", "partyAddress": "", "partyState": "", "partyPhone": "", "partyEmail": "",',
      '  "invoiceNo": "", "date": "YYYY-MM-DD", "placeOfSupply": "", "vehicleNo": "", "transportMode": "",',
      '  "taxType": "gst18" | "gst12" | "gst5" | "gst28" | "igst18" | "none",',
      '  "subTotal": 0, "cgstAmount": 0, "sgstAmount": 0, "igstAmount": 0, "grandTotal": 0,',
      '  "paymentStatus": "Unpaid" | "Paid" | "Partial", "paidAmount": 0, "paymentMode": "Cash",',
      '  "items": [{ "desc": "", "hsn": "", "size1": "", "size2": "", "pcs": "", "qty": 1, "per": "sqfeet|sqmt|pcs|rft|cft", "rate": 0, "amount": 0 }]',
      '}',
      'Do not invent values that are not on the invoice. Use numbers for qty, rate, amount, totals.'
    ].join('\n');

    const content = [{ type: 'text', text: prompt }];
    dataUrls.slice(0, 3).forEach(url => {
      content.push({ type: 'image_url', image_url: { url } });
    });

    const model = settings.groqModel || DEFAULT_SETTINGS.groqModel;
    const messages = [{ role: 'user', content }];
    let resp;

    if (settings.groqApiKey) {
      resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + settings.groqApiKey
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          response_format: { type: 'json_object' },
          messages
        })
      });
    } else {
      const proxyUrl = getWorkerProxyUrl();
      if (!proxyUrl || !window.LicenseGate || typeof window.LicenseGate.getDeviceId !== 'function') {
        throw new Error('Groq API key is missing.');
      }
      const deviceId = await window.LicenseGate.getDeviceId();
      resp = await fetch(proxyUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId, model, messages })
      });
    }

    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error((json.error && (json.error.message || json.error)) || `Groq API error (${resp.status})`);
    }
    const text = json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
    if (!text) throw new Error('Groq returned an empty response.');
    return JSON.parse(text);
  }

  // Fallback JS invoice parser used when running browser-side OCR without the Python PaddleOCR server
  function parseInvoiceFromText(text) {
    const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const hint = getCompanyHint();
    const gstins = Array.from(new Set((text.match(/\b[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/gi) || []).map(g => g.toUpperCase())));

    let invoiceNo = '';
    for (const ln of lines) {
      const m = ln.match(/(?:invoice|bill|inv)\s*(?:no\.?|number|#|:)\s*[:#-]?\s*([A-Z0-9][A-Z0-9/_-]{1,24})/i);
      if (m && !/^(date|dt|to|gstin)$/i.test(m[1])) { invoiceNo = m[1]; break; }
    }

    let date = '';
    const dm = text.match(/\b(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})\b/);
    if (dm) {
      const p = dm[1].split(/[-/.]/);
      if (p[0].length === 4) date = `${p[0]}-${p[1].padStart(2, '0')}-${p[2].padStart(2, '0')}`;
      else {
        const yr = p[2].length === 2 ? '20' + p[2] : p[2];
        date = `${yr}-${p[1].padStart(2, '0')}-${p[0].padStart(2, '0')}`;
      }
    }

    let buyerName = '';
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/(?:billed?\s*to|buyer|party|customer|m\/s\.?)\s*[:\-]?\s*(.*)/i);
      if (m) {
        buyerName = (m[1] || lines[i + 1] || '').trim();
        break;
      }
    }

    const sellerName = lines.find(l => !/tax\s*invoice|gstin|date|invoice\s*no/i.test(l)) || '';
    const sellerGstin = gstins[0] || '';
    const buyerGstin = gstins[1] || '';
    let invoiceType = 'sale';
    if (hint.gstin && buyerGstin === hint.gstin.toUpperCase() && sellerGstin !== buyerGstin) invoiceType = 'purchase';
    else if (hint.name && buyerName.toLowerCase().includes(hint.name.toLowerCase())) invoiceType = 'purchase';

    const items = [];
    for (const ln of lines) {
      const m = ln.match(/^(\d{1,2}\.?\s+)?(.+?)\s+(\d+(?:\.\d+)?)\s+(?:pcs|sqfeet|sqft|sqmt|rft|cft|nos|kg|unit)?\s*[x×@]?\s*₹?([\d,]+(?:\.\d+)?)\s+₹?([\d,]+(?:\.\d+)?)$/i);
      if (m) {
        const qty = parseFloat(m[3]) || 1;
        const rate = parseFloat(m[4].replace(/,/g, '')) || 0;
        const amount = parseFloat(m[5].replace(/,/g, '')) || (qty * rate);
        items.push({ desc: m[2].trim(), qty, rate, per: normalizeUnitName(ln), amount });
      }
    }

    const numNear = (re) => {
      for (let i = lines.length - 1; i >= 0; i--) {
        if (re.test(lines[i])) {
          const ms = lines[i].match(/[\d,]+(?:\.\d{1,2})?/g);
          if (ms && ms.length) return parseFloat(ms[ms.length - 1].replace(/,/g, '')) || 0;
        }
      }
      return 0;
    };

    const subTotal = numNear(/sub\s*total|taxable/i) || items.reduce((s, i) => s + i.amount, 0);
    const cgstAmount = numNear(/\bcgst\b/i);
    const sgstAmount = numNear(/\bsgst\b/i);
    const igstAmount = numNear(/\bigst\b/i);
    const grandTotal = numNear(/grand\s*total|net\s*payable|total\s*amount/i) || (subTotal + cgstAmount + sgstAmount + igstAmount);

    return {
      invoiceType,
      sellerName,
      sellerGstin,
      partyName: invoiceType === 'purchase' ? sellerName : buyerName,
      partyGstin: invoiceType === 'purchase' ? sellerGstin : buyerGstin,
      invoiceNo,
      date,
      taxType: igstAmount > 0 ? 'igst18' : ((cgstAmount + sgstAmount) > 0 ? 'gst18' : 'none'),
      subTotal,
      cgstAmount,
      sgstAmount,
      igstAmount,
      grandTotal,
      items,
      rawText: text
    };
  }

  async function runScan(mode) {
    if (!queuedFiles.length) {
      alert('Please upload or capture at least one invoice document first.');
      return;
    }

    const combine = !!(document.getElementById('scan-combine-pages') && document.getElementById('scan-combine-pages').checked);
    const settings = loadSettings();

    if (mode === 'api') {
      const updated = saveInlineGroqInputs();
      Object.assign(settings, updated);
      if (!settings.groqApiKey && !getWorkerProxyUrl()) {
        const inlineKeyEl = document.getElementById('scan_groq_api_key');
        if (inlineKeyEl) inlineKeyEl.focus();
        setStatus('Enter your Groq API key (or load a .env file) to scan with Groq Vision API.', false, true);
        return;
      }
    }

    scannedInvoices = [];
    renderReviewList();

    try {
      if (mode === 'api') {
        lastEngineUsed = 'Groq Vision API';
        setStatus(`Scanning ${queuedFiles.length} document(s) via Groq Vision (${settings.groqModel})...`, true, false);
        if (combine) {
          const allUrls = [];
          for (const q of queuedFiles) {
            const urls = await fileToPageDataUrls(q);
            allUrls.push(...urls);
          }
          const raw = await callGroqOnImages(allUrls, settings);
          scannedInvoices.push(normalizeParsedInvoice(raw, queuedFiles.map(f => f.name)));
        } else {
          for (let i = 0; i < queuedFiles.length; i++) {
            const q = queuedFiles[i];
            setStatus(`Scanning (${i + 1}/${queuedFiles.length}): ${q.name} via Groq Vision...`, true, false);
            const urls = await fileToPageDataUrls(q);
            const raw = await callGroqOnImages(urls, settings);
            scannedInvoices.push(normalizeParsedInvoice(raw, [q.name]));
          }
        }
        setStatus(`Scanned ${scannedInvoices.length} invoice(s) via Groq Vision. Review and apply below.`, false, false);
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
              combineAsSingle: combine
            })
          });
          const data = await resp.json();
          if (!resp.ok) throw new Error(data.error || 'Local PaddleOCR failed');
          scannedInvoices = (data.results || []).map(r => normalizeParsedInvoice(r, r.sourceFiles));
          setStatus(`Scanned ${scannedInvoices.length} invoice(s) locally via PaddleOCR. Review and apply below.`, false, false);
        } else {
          // Browser OCR fallback when Python PaddleOCR server isn't running
          lastEngineUsed = 'Local Browser OCR (Fallback)';
          setStatus('Local PaddleOCR server not running — initializing in-browser OCR fallback...', true, false);
          const Tesseract = await ensureTesseract();
          if (combine) {
            let fullText = '';
            for (const q of queuedFiles) {
              const urls = await fileToPageDataUrls(q);
              for (const u of urls) {
                const res = await Tesseract.recognize(u, 'eng');
                fullText += '\n' + (res && res.data ? res.data.text : '');
              }
            }
            scannedInvoices.push(normalizeParsedInvoice(parseInvoiceFromText(fullText), queuedFiles.map(f => f.name)));
          } else {
            for (let i = 0; i < queuedFiles.length; i++) {
              const q = queuedFiles[i];
              setStatus(`Browser OCR (${i + 1}/${queuedFiles.length}): ${q.name}...`, true, false);
              const urls = await fileToPageDataUrls(q);
              let text = '';
              for (const u of urls) {
                const res = await Tesseract.recognize(u, 'eng');
                text += '\n' + (res && res.data ? res.data.text : '');
              }
              scannedInvoices.push(normalizeParsedInvoice(parseInvoiceFromText(text), [q.name]));
            }
          }
          setStatus(`Scanned ${scannedInvoices.length} invoice(s) via browser OCR fallback. (Run scripts/Start-PaddleOCR.bat for higher PaddleOCR accuracy.)`, false, false);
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

    const batchBar = scannedInvoices.length > 1 ? `
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;background:#0f172a;color:#fff;padding:12px 16px;border-radius:10px;margin-bottom:14px;">
        <div>
          <div style="font-weight:800;font-size:0.95rem;">${scannedInvoices.length} Scanned Invoices Ready (${esc(lastEngineUsed)})</div>
          <div style="font-size:0.76rem;opacity:0.85;">Review details below, then save individually or apply the whole batch at once.</div>
        </div>
        <button type="button" class="btn btn-accent" style="font-weight:700;" onclick="InvoiceScanner.saveAllScanned()">Save All Checked (${scannedInvoices.filter(x => x.selected).length})</button>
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
          <div style="display:grid;grid-template-columns:2fr 70px 80px 85px 95px auto;gap:6px;align-items:center;padding:6px 0;border-bottom:1px solid #e2e8f0;">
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
              ${!isPur ? `<button type="button" class="btn btn-secondary btn-sm" onclick="InvoiceScanner.loadIntoManualForm(${idx})">Open in Manual Form</button>` : ''}
              <button type="button" class="btn btn-primary btn-sm" onclick="InvoiceScanner.saveOne(${idx})">Save ${isPur ? 'Purchase' : 'Invoice'} + Sync Stock &amp; Ledger</button>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  function updateField(idx, field, value) {
    const inv = scannedInvoices[idx];
    if (!inv) return;
    if (field === 'paidAmount' || field === 'grandTotal') inv[field] = parseFloat(value) || 0;
    else inv[field] = value;
    if (field === 'paymentStatus') {
      if (value === 'Paid') inv.paidAmount = inv.grandTotal;
      else if (value === 'Unpaid') inv.paidAmount = 0;
    }
    if (field === 'invoiceType' || field === 'selected') renderReviewList();
  }

  function updateItem(idx, rIdx, field, value) {
    const inv = scannedInvoices[idx];
    if (!inv || !inv.items[rIdx]) return;
    const it = inv.items[rIdx];
    if (field === 'qty' || field === 'rate' || field === 'amount') {
      it[field] = parseFloat(value) || 0;
      if (field === 'qty' || field === 'rate') it.amount = Math.round(it.qty * it.rate * 100) / 100;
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
    inv.subTotal = Math.round(inv.items.reduce((s, i) => s + (parseFloat(i.amount) || 0), 0) * 100) / 100;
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
    setCreateEntryMode('manual');
    if (typeof initDefaultForm === 'function') initDefaultForm();

    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v || ''; };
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

    const normalizedItems = (inv.items.length ? inv.items : [{ desc: 'Material / Goods', qty: 1, rate: inv.grandTotal || 0, per: 'pcs', amount: inv.grandTotal || 0 }]).map(it => ({
      desc: it.desc || 'Material / Goods',
      hsn: it.hsn || '',
      size1: it.size1 || '',
      size2: it.size2 || '',
      pcs: it.pcs || '',
      qty: parseFloat(it.qty) || 1,
      rate: parseFloat(it.rate) || 0,
      per: it.per || 'pcs',
      amount: parseFloat(it.amount) || Math.round((parseFloat(it.qty) || 1) * (parseFloat(it.rate) || 0) * 100) / 100
    }));

    const subTotal = Math.round(normalizedItems.reduce((s, i) => s + i.amount, 0) * 100) / 100;
    const cgstAmount = inv.cgstAmount || Math.round(subTotal * (cgstRate / 100) * 100) / 100;
    const sgstAmount = inv.sgstAmount || Math.round(subTotal * (sgstRate / 100) * 100) / 100;
    const igstAmount = inv.igstAmount || Math.round(subTotal * (igstRate / 100) * 100) / 100;
    const unrounded = subTotal + cgstAmount + sgstAmount + igstAmount;
    const grandTotal = inv.grandTotal > 0 ? inv.grandTotal : Math.round(unrounded);
    const roundOff = Math.round((grandTotal - unrounded) * 100) / 100;
    const paidAmount = inv.paymentStatus === 'Paid' ? grandTotal : (parseFloat(inv.paidAmount) || 0);
    const status = paidAmount >= grandTotal && grandTotal > 0 ? 'Paid' : (paidAmount > 0 ? 'Partial' : 'Unpaid');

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
        date: inv.date,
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
        date: inv.date,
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

  function saveOne(idx) {
    const inv = scannedInvoices[idx];
    if (!inv) return;
    const sum = applyAndSaveInvoice(inv);
    persistAndRefreshAll();
    scannedInvoices.splice(idx, 1);
    renderReviewList();
    const parts = [];
    if (sum.newClients) parts.push(`${sum.newClients} new client`);
    if (sum.newSuppliers) parts.push(`${sum.newSuppliers} new supplier`);
    if (sum.newStock) parts.push(`${sum.newStock} new stock item`);
    if (sum.updatedStock) parts.push(`${sum.updatedStock} stock updated`);
    if (typeof showToast === 'function') showToast('Saved & synced' + (parts.length ? ': ' + parts.join(', ') : ''));
    if (!scannedInvoices.length && typeof switchView === 'function') switchView(inv.invoiceType === 'purchase' ? 'inventory' : 'bills');
  }

  function saveAllScanned() {
    const selected = scannedInvoices.filter(x => x.selected);
    if (!selected.length) {
      alert('Select at least one invoice to save.');
      return;
    }
    const totals = { count: 0, newClients: 0, newSuppliers: 0, newStock: 0, updatedStock: 0 };
    selected.forEach(inv => {
      const s = applyAndSaveInvoice(inv);
      totals.count++;
      totals.newClients += s.newClients;
      totals.newSuppliers += s.newSuppliers;
      totals.newStock += s.newStock;
      totals.updatedStock += s.updatedStock;
    });
    persistAndRefreshAll();
    scannedInvoices = scannedInvoices.filter(x => !x.selected);
    renderReviewList();
    setStatus(`Saved ${totals.count} invoice(s) — ${totals.newClients} new client(s), ${totals.newSuppliers} new supplier(s), ${totals.newStock} new stock item(s), ${totals.updatedStock} stock update(s).`, false, false);
    if (typeof showToast === 'function') showToast(`Saved ${totals.count} scanned invoice(s) & synced stock/ledger!`);
  }

  document.addEventListener('DOMContentLoaded', () => {
    syncSettingsInputs();
    tryLoadLocalServerEnv();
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
    addFiles,
    removeQueuedFile,
    clearQueue,
    openCameraCapture,
    closeCameraCapture,
    snapCameraPhoto,
    runScan,
    updateField,
    updateItem,
    addItem,
    removeItem,
    loadIntoManualForm,
    saveOne,
    saveAllScanned,
    saveOcrSettingsFromForm,
    syncSettingsInputs,
    checkPaddleHealth,
    importEnvFile,
    saveInlineGroqInputs,
    toggleKeyVisibility
  };
})();
