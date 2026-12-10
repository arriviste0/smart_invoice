/* Separate local records for each company. The original company keeps its legacy keys. */
(function () {
  'use strict';
  const REGISTRY = 'atc_companies_registry_v1';
  const ACTIVE = 'atc_active_company_v1';
  const legacyKeys = ['atc_company_profile', 'atc_bills_data', 'atc_payments_data', 'atc_opening_balances_data', 'atc_inventory_data', 'atc_purchases_data', 'atc_suppliers_data', 'atc_supplier_payments_data', 'atc_custom_units'];
  let companies;
  try {
    const saved = JSON.parse(localStorage.getItem(REGISTRY) || 'null');
    companies = Array.isArray(saved) ? saved.filter(c => c && typeof c.id === 'string' && typeof c.name === 'string') : [];
  } catch (_) { companies = []; }
  if (!companies.some(c => c.id === 'default')) companies.unshift({ id: 'default', name: 'Your company' });
  const selected = localStorage.getItem(ACTIVE);
  let active = companies.some(c => c.id === selected) ? selected : 'default';

  function key(name, companyId = active) { return companyId === 'default' ? name : 'atc_company_' + companyId + '_' + name; }
  function companyName(company) {
    try { const profile = JSON.parse(localStorage.getItem(key('atc_company_profile', company.id)) || 'null'); return profile && profile.name ? profile.name : company.name; }
    catch (_) { return company.name; }
  }
  function blankProfile(name) {
    return { name, address: '', gstin: '', bankName: '', accNo: '', branchIfsc: '', declaration: 'We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.', signatory: 'For ' + name, invPrefix: 'INV', showBankDetails: false };
  }
  function hasUnsavedChanges() {
    return !!document.querySelector('#view-create.active, #view-create-purchase.active, #inventory-modal.active') ||
      (typeof HistoryManager !== 'undefined' && (HistoryManager.invoice.past.length > 1 || HistoryManager.purchase.past.length > 1));
  }
  function switchTo(id) {
    if (id === active || !companies.some(c => c.id === id)) return;
    if (hasUnsavedChanges() && !confirm('Switch companies? Unsaved form changes will be lost.')) { render(); return; }
    try { localStorage.setItem(ACTIVE, id); location.reload(); }
    catch (_) { alert('Could not switch companies. Please check device storage.'); render(); }
  }
  function resetCurrent() {
    const current = companies.find(c => c.id === active);
    const name = current ? companyName(current) : 'Company';
    legacyKeys.forEach(name => localStorage.removeItem(key(name)));
    if (active !== 'default') localStorage.setItem(key('atc_company_profile'), JSON.stringify(blankProfile(name)));
  }
  function appDataSnapshot() {
    const result = Object.create(null);
    for (let index = 0; index < localStorage.length; index++) {
      const name = localStorage.key(index);
      if (name && name.startsWith('atc_')) result[name] = localStorage.getItem(name);
    }
    return result;
  }
  function exportAll() {
    const storage = appDataSnapshot();
    // Existing single-company installations may not yet have a saved registry.
    storage[REGISTRY] = JSON.stringify(companies);
    storage[ACTIVE] = active;
    return { format: 'annapurna-all-companies', version: 1, exportedAt: new Date().toISOString(), storage };
  }
  function validateBackup(backup) {
    if (!backup || backup.format !== 'annapurna-all-companies' || backup.version !== 1 || !backup.storage || typeof backup.storage !== 'object' || Array.isArray(backup.storage)) throw new Error('This is not a valid all-company backup.');
    const entries = Object.entries(backup.storage);
    if (!entries.length || entries.some(([name, value]) => !name.startsWith('atc_') || typeof value !== 'string')) throw new Error('The backup contains invalid storage data.');
    let registry;
    try { registry = JSON.parse(backup.storage[REGISTRY]); } catch (_) { throw new Error('The company list in this backup is invalid.'); }
    if (!Array.isArray(registry) || !registry.length || !registry.some(company => company && company.id === 'default')) throw new Error('The company list in this backup is incomplete.');
    const ids = new Set();
    registry.forEach(company => {
      if (!company || typeof company.id !== 'string' || !/^(default|c[a-z0-9]+)$/.test(company.id) || typeof company.name !== 'string' || ids.has(company.id)) throw new Error('The company list in this backup is invalid.');
      ids.add(company.id);
    });
    if (!ids.has(backup.storage[ACTIVE])) throw new Error('The selected company in this backup is invalid.');
    for (const [name, value] of entries) {
      if (/(?:^|_)atc_(?:bills_data|payments_data|opening_balances_data|inventory_data|purchases_data|suppliers_data|supplier_payments_data|custom_units)$/.test(name)) {
        let data;
        try { data = JSON.parse(value); } catch (_) { throw new Error('A record list in this backup is invalid.'); }
        if (!Array.isArray(data)) throw new Error('A record list in this backup is invalid.');
      }
      if (/(?:^|_)atc_company_profile$/.test(name)) {
        let profile;
        try { profile = JSON.parse(value); } catch (_) { throw new Error('A company profile in this backup is invalid.'); }
        if (!profile || typeof profile !== 'object' || Array.isArray(profile)) throw new Error('A company profile in this backup is invalid.');
      }
    }
    return entries;
  }
  function removeAppData() {
    Object.keys(appDataSnapshot()).forEach(name => localStorage.removeItem(name));
  }
  function restoreAll(backup) {
    const entries = validateBackup(backup);
    const previous = appDataSnapshot();
    try {
      removeAppData();
      entries.forEach(([name, value]) => localStorage.setItem(name, value));
    } catch (error) {
      try { removeAppData(); Object.entries(previous).forEach(([name, value]) => localStorage.setItem(name, value)); }
      catch (_) { throw new Error('Restore failed and previous data could not be fully recovered. Keep your backup file safe.'); }
      throw new Error('Restore failed. Your previous data was kept; check device storage and try again.');
    }
  }
  function render() {
    const select = document.getElementById('company-selector');
    if (!select) return;
    select.replaceChildren();
    companies.forEach(company => select.add(new Option(companyName(company), company.id)));
    select.value = active;
  }
  function showCreateDialog() {
    const overlay = document.getElementById('company-dialog');
    overlay.style.display = 'flex';
    document.getElementById('company-new-name').value = '';
    document.getElementById('company-new-name').focus();
  }
  function hideCreateDialog() { document.getElementById('company-dialog').style.display = 'none'; }
  function createCompany(event) {
    event.preventDefault();
    const input = document.getElementById('company-new-name');
    const name = input.value.trim();
    if (!name) { input.setCustomValidity('Enter a company name.'); input.reportValidity(); input.setCustomValidity(''); return; }
    if (companies.some(company => companyName(company).toLowerCase() === name.toLowerCase())) { input.setCustomValidity('A company with this name already exists.'); input.reportValidity(); input.setCustomValidity(''); return; }
    if (hasUnsavedChanges() && !confirm('Create and switch companies? Unsaved form changes will be lost.')) return;
    const id = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    try {
      localStorage.setItem(key('atc_company_profile', id), JSON.stringify(blankProfile(name)));
      const updated = companies.concat({ id, name });
      localStorage.setItem(REGISTRY, JSON.stringify(updated));
      localStorage.setItem(ACTIVE, id);
      location.reload();
    } catch (_) { alert('Could not add the company. Please check device storage and try again.'); }
  }
  window.CompanyStore = { key, resetCurrent, resetAll: removeAppData, exportAll, validateBackup, restoreAll, blankProfile, render, getActive: () => active, switchTo };
  document.addEventListener('DOMContentLoaded', () => {
    const layout = document.querySelector('#view-settings .settings-grid-layout');
    if (!layout) return;
    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = '<div class="card-title"><span>Companies</span></div><div style="display:flex;gap:10px;flex-wrap:wrap;align-items:end"><div class="form-group" style="flex:1;min-width:180px"><label for="company-selector">Current company</label><select id="company-selector" class="form-control"></select></div><button type="button" id="company-add-button" class="btn btn-primary">+ Add company</button></div><p style="font-size:.78rem;color:var(--text-muted);margin-top:10px">Each company has its own invoices, stock, ledger, settings and units.</p>';
    layout.parentNode.insertBefore(card, layout);
    const dialog = document.createElement('div');
    dialog.id = 'company-dialog';
    dialog.style.cssText = 'display:none;position:fixed;inset:0;background:rgba(15,23,42,.6);z-index:3000;align-items:center;justify-content:center;padding:16px';
    dialog.innerHTML = '<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="company-dialog-title" style="max-width:420px"><div class="modal-header"><span class="modal-title" id="company-dialog-title">Add company</span><button type="button" class="modal-close-btn" aria-label="Close" id="company-dialog-close">&times;</button></div><form id="company-new-form"><div class="form-group" style="margin-bottom:14px"><label for="company-new-name">Company name</label><input id="company-new-name" class="form-control" maxlength="100" required placeholder="Enter company name"></div><p style="font-size:.78rem;color:var(--text-muted);margin-bottom:16px">A new company starts with empty records. Add its GST and bank details in Settings.</p><div style="display:flex;gap:8px"><button type="button" id="company-dialog-cancel" class="btn btn-secondary" style="flex:1">Cancel</button><button type="submit" class="btn btn-primary" style="flex:1">Create company</button></div></form></div>';
    document.body.appendChild(dialog);
    document.getElementById('company-selector').addEventListener('change', event => switchTo(event.target.value));
    document.getElementById('company-add-button').addEventListener('click', showCreateDialog);
    document.getElementById('company-dialog-close').addEventListener('click', hideCreateDialog);
    document.getElementById('company-dialog-cancel').addEventListener('click', hideCreateDialog);
    document.getElementById('company-new-form').addEventListener('submit', createCompany);
    dialog.addEventListener('click', event => { if (event.target === dialog) hideCreateDialog(); });
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && dialog.style.display === 'flex') { event.preventDefault(); event.stopImmediatePropagation(); hideCreateDialog(); } }, true);
    render();
  });
})();
