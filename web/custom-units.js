/* Shared custom units for invoice, purchase, and stock item rows. */
(function () {
  'use strict';
  const STORAGE_KEY = CompanyStore.key('atc_custom_units');
  const ADD_UNIT = '__atc_add_unit__';
  const presets = ['sqmt', 'sqfeet', 'pcs', 'rft', 'cft'];
  const cubicFeet = { name: 'cft', sizes: 3, pieces: true, divisor: 144 };
  const aliases = { sqmr: 'sqmt', sqft: 'sqfeet' };
  const selectors = '.item-per, .pur-item-per, .stock-item-per';
  let pendingSelect = null;

  function loadUnits() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
      return validateUnits(parsed);
    } catch (_) { return []; }
  }

  function validateUnits(items) {
    if (!Array.isArray(items)) return [];
    const seen = new Set([...presets, ...Object.keys(aliases), ADD_UNIT]);
    return items.filter(item => {
      if (!item || typeof item.name !== 'string') return false;
      const name = item.name.trim();
      const key = name.toLowerCase();
      if (!name || name.length > 30 || seen.has(key) || !Number.isInteger(item.sizes) || item.sizes < 0 || item.sizes > 10 || typeof item.pieces !== 'boolean') return false;
      seen.add(key);
      return true;
    }).map(item => ({ name: item.name.trim(), sizes: item.sizes, pieces: item.pieces }));
  }

  let units = loadUnits();
  function normalize(value) {
    const name = String(value || '');
    return aliases[name.toLowerCase()] || (name.toLowerCase() === 'cft' ? 'cft' : name);
  }
  function findUnit(value) {
    const key = String(value || '').toLowerCase();
    return key === 'cft' ? cubicFeet : units.find(item => item.name.toLowerCase() === key);
  }
  function refreshSelect(select, requested) {
    const selected = normalize(requested === undefined ? select.value : requested);
    select.querySelectorAll('[data-custom-unit-option]').forEach(option => option.remove());
    const sqftOption = Array.from(select.options).find(option => option.value === 'sqfeet');
    if (sqftOption) sqftOption.textContent = 'sqft';
    const cftOption = new Option('cft', 'cft');
    cftOption.dataset.customUnitOption = 'true';
    select.add(cftOption);
    const choices = units.map(item => item.name);
    if (selected && selected !== 'ALL' && selected !== ADD_UNIT && !presets.includes(selected.toLowerCase()) && !choices.some(item => item.toLowerCase() === selected.toLowerCase())) choices.push(selected);
    choices.forEach(name => {
      const option = new Option(name, name);
      option.dataset.customUnitOption = 'true';
      select.add(option);
    });
    if (select.matches(selectors)) {
      const option = new Option('+ Add new unit…', ADD_UNIT);
      option.dataset.customUnitOption = 'true';
      select.add(option);
    }
    const match = Array.from(select.options).find(option => option.value.toLowerCase() === selected.toLowerCase());
    if (match) select.value = match.value;
    select.dataset.previousUnit = select.value;
  }
  function refreshAll() {
    document.querySelectorAll(selectors + ', #inventory-filter-unit').forEach(select => refreshSelect(select));
  }
  function restore(items) {
    if (!Array.isArray(items)) return;
    units = validateUnits(items);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(units));
    refreshAll();
  }
  function extraValues(row) {
    return row ? Array.from(row.querySelectorAll('.custom-extra-size-input')).map(input => input.value) : [];
  }
  function applyExtraValues(row, values) {
    if (row && Array.isArray(values)) row.querySelectorAll('.custom-extra-size-input').forEach((input, index) => { input.value = values[index] ?? ''; });
  }
  function dimensionsFor(unitName, dimensions, row) {
    const unit = findUnit(unitName);
    if (!unit) return { ...dimensions, extraSizes: [] };
    return {
      size1: unit.sizes >= 1 ? dimensions.size1 : '',
      size2: unit.sizes >= 2 ? dimensions.size2 : '',
      pcs: unit.pieces ? dimensions.pcs : '',
      extraSizes: unit.sizes > 2 ? extraValues(row).slice(0, unit.sizes - 2) : []
    };
  }
  function sameUnit(left, right) { return normalize(left || 'pcs').toLowerCase() === normalize(right || 'pcs').toLowerCase(); }
  window.CustomUnits = { getAll: () => units.map(item => ({ ...item })), getDefinition: findUnit, normalize, sameUnit, restore, dimensionsFor, extraValues, applyExtraValues, label: unit => String(unit || '').toLowerCase() === 'sqfeet' ? 'sqft' : String(unit || '').toLowerCase() === 'cft' ? 'cft' : unit };

  function rowParts(row, kind) {
    if (kind === 'bill') return {
      sizeRow: row.querySelector('.size-inputs-row'), s1: row.querySelector('.size1-group'), s2: row.querySelector('.size2-group'),
      m1: row.querySelector('.mult1'), m2: row.querySelector('.mult2'), pieces: row.querySelector('.pcs-group'),
      s1Input: row.querySelector('.item-size1'), s2Input: row.querySelector('.item-size2'), pcsInput: row.querySelector('.item-pcs'), qty: row.querySelector('.item-qty'),
      badge: row.querySelector('.auto-badge')
    };
    if (kind === 'stock') return {
      sizeRow: row.querySelector('.stock-size-row'), s1: row.querySelector('.stock-size1-grp'), s2: row.querySelector('.stock-size2-grp'),
      m1: row.querySelector('.stock-mult1'), m2: row.querySelector('.stock-mult2'), pieces: row.querySelector('.stock-pcs-grp'),
      s1Input: row.querySelector('.stock-item-size1'), s2Input: row.querySelector('.stock-item-size2'), pcsInput: row.querySelector('.stock-item-pcs'), qty: row.querySelector('.stock-item-qty')
    };
    return {
      sizeRow: document.getElementById(row.id + '_size_row'), s1: document.getElementById(row.id + '_size1_grp'), s2: document.getElementById(row.id + '_size2_grp'),
      m1: document.getElementById(row.id + '_mult1'), m2: document.getElementById(row.id + '_mult2'), pieces: document.getElementById(row.id + '_pcs_grp'),
      s1Input: row.querySelector('.pur-item-size1'), s2Input: row.querySelector('.pur-item-size2'), pcsInput: row.querySelector('.pur-item-pcs'), qty: row.querySelector('.pur-item-qty'),
      badge: document.getElementById(row.id + '_qty_badge')
    };
  }
  function show(element, visible) { if (element) element.style.display = visible ? 'block' : 'none'; }
  function setCustomVisibility(row, kind, unit) {
    const p = rowParts(row, kind);
    ensureExtraSizes(row, kind, p, unit.sizes);
    let hint = row.querySelector('.custom-unit-formula');
    if (!hint && p.sizeRow) {
      hint = document.createElement('div');
      hint.className = 'custom-unit-formula';
      hint.style.cssText = 'font-size:.72rem;color:var(--text-muted);margin:-2px 0 8px';
      p.sizeRow.insertAdjacentElement('afterend', hint);
    }
    if (hint) { hint.textContent = unit.divisor === 144 ? 'cft = Size 1 × Size 2 × Size 3 × Pcs ÷ 144 (blank Pcs = 1)' : ''; hint.style.display = unit.divisor === 144 ? 'block' : 'none'; }
    if (p.sizeRow) p.sizeRow.style.display = unit.sizes || unit.pieces ? 'flex' : 'none';
    if (p.sizeRow) p.sizeRow.style.flexWrap = unit.sizes > 2 ? 'wrap' : '';
    [p.s1, p.s2, p.pieces].forEach(group => { if (group) group.style.flex = unit.sizes > 2 ? '1 1 90px' : ''; });
    show(p.s1, unit.sizes >= 1); show(p.s2, unit.sizes >= 2); show(p.pieces, unit.pieces);
    show(p.m1, unit.sizes >= 2 || (unit.sizes === 1 && unit.pieces));
    show(p.m2, unit.sizes >= 2 && unit.pieces);
    if (p.s1) p.s1.querySelector('.item-label').textContent = 'Size 1';
    if (p.s2) p.s2.querySelector('.item-label').textContent = 'Size 2';
    if (p.badge) p.badge.style.display = unit.sizes || unit.pieces ? '' : 'none';
  }
  function ensureExtraSizes(row, kind, p, sizeCount) {
    if (!p.sizeRow || !p.m2) return;
    for (let index = 3; index <= sizeCount; index++) {
      if (p.sizeRow.querySelector('[data-extra-size="' + index + '"]')) continue;
      const multiplier = document.createElement('div');
      multiplier.className = 'size-multiplier custom-extra-mult';
      multiplier.dataset.extraMultiplier = String(index);
      multiplier.textContent = '×';
      const group = document.createElement('div');
      group.className = 'form-group custom-extra-size';
      group.dataset.extraSize = String(index);
      group.style.cssText = 'flex:1 1 90px;min-width:0';
      const label = document.createElement('label');
      label.className = 'item-label';
      label.textContent = 'Size ' + index;
      const input = document.createElement('input');
      input.type = 'number'; input.step = 'any'; input.className = 'form-control custom-extra-size-input'; input.placeholder = '0';
      input.addEventListener('input', () => {
        if (kind === 'bill') calculateRowQuantity(row.id);
        else if (kind === 'stock') calcStockRowQuantity(row.id);
        else calculatePurchaseRowQuantity(row.id);
      });
      group.append(label, input);
      p.sizeRow.insertBefore(multiplier, p.m2);
      p.sizeRow.insertBefore(group, p.m2);
    }
    p.sizeRow.querySelectorAll('.custom-extra-size').forEach(group => show(group, Number(group.dataset.extraSize) <= sizeCount));
    p.sizeRow.querySelectorAll('.custom-extra-mult').forEach(multiplier => show(multiplier, Number(multiplier.dataset.extraMultiplier) <= sizeCount));
  }
  function resetVisibility(row, kind) {
    const p = rowParts(row, kind);
    if (p.sizeRow) p.sizeRow.style.display = 'flex';
    if (p.sizeRow) {
      p.sizeRow.style.flexWrap = '';
      p.sizeRow.querySelectorAll('.custom-extra-size, .custom-extra-mult').forEach(element => show(element, false));
    }
    const hint = row.querySelector('.custom-unit-formula');
    if (hint) hint.style.display = 'none';
    [p.s1, p.s2, p.pieces].forEach(group => { if (group) group.style.flex = ''; });
    if (p.badge) p.badge.style.display = '';
    if (kind === 'purchase') {
      if (p.s1) p.s1.querySelector('.item-label').textContent = 'Size 1';
      if (p.s2) p.s2.querySelector('.item-label').textContent = 'Size 2';
    }
  }
  function calculateCustom(row, kind, unit) {
    const p = rowParts(row, kind);
    if (!p.qty || (!unit.sizes && !unit.pieces)) return;
    const values = [];
    if (unit.sizes >= 1) values.push(Number(p.s1Input.value));
    if (unit.sizes >= 2) values.push(Number(p.s2Input.value));
    if (unit.sizes > 2) values.push(...extraValues(row).slice(0, unit.sizes - 2).map(Number));
    if (unit.pieces) {
      const value = p.pcsInput.value.trim();
      values.push(value ? Number(value) : (unit.sizes ? 1 : 0));
    }
    if (values.length === unit.sizes + (unit.pieces ? 1 : 0) && values.every(value => Number.isFinite(value) && value > 0)) {
      p.qty.value = Math.round(values.reduce((a, b) => a * b, 1) / (unit.divisor || 1) * 1000000) / 1000000;
    } else if ([p.s1Input, p.s2Input, p.pcsInput, ...row.querySelectorAll('.custom-extra-size-input')].includes(document.activeElement)) {
      p.qty.value = '';
    }
  }
  function totals(row, kind) {
    if (kind === 'bill') { recalculateTotals(); checkItemInventoryMatch(row.id); }
    else if (kind === 'stock') calcStockRowValuation(row.id);
    else calculatePurchaseRowTotal(row.id);
  }

  function createDialog() {
    const overlay = document.createElement('div');
    overlay.id = 'custom-unit-dialog';
    overlay.style.cssText = 'display:none;position:fixed;inset:0;background:rgba(15,23,42,.6);z-index:3000;align-items:center;justify-content:center;padding:16px';
    overlay.innerHTML = '<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="custom-unit-title" style="max-width:420px"><div class="modal-header"><span class="modal-title" id="custom-unit-title">Add unit</span><button type="button" class="modal-close-btn" aria-label="Close" id="custom-unit-close">&times;</button></div><form id="custom-unit-form"><div class="form-group" style="margin-bottom:14px"><label for="custom-unit-name">Unit name</label><input class="form-control" id="custom-unit-name" maxlength="30" placeholder="e.g. sheet" required></div><div class="form-group" style="margin-bottom:14px"><label for="custom-unit-sizes">Number of size fields (0–10)</label><input type="number" class="form-control" id="custom-unit-sizes" min="0" max="10" step="1" value="0" required></div><label style="display:flex;align-items:center;gap:10px;margin-bottom:12px"><input type="checkbox" id="custom-unit-pieces"> Include a pieces field</label><p style="font-size:.78rem;color:var(--text-muted);margin-bottom:16px">Size fields and pieces are multiplied to calculate quantity. With neither, enter quantity manually.</p><div style="display:flex;gap:8px"><button type="button" class="btn btn-secondary" id="custom-unit-cancel" style="flex:1">Cancel</button><button type="submit" class="btn btn-primary" style="flex:1">Add unit</button></div></form></div>';
    document.body.appendChild(overlay);
    const cancel = () => { overlay.style.display = 'none'; if (pendingSelect) pendingSelect.focus(); pendingSelect = null; };
    overlay.querySelector('#custom-unit-close').onclick = cancel;
    overlay.querySelector('#custom-unit-cancel').onclick = cancel;
    overlay.addEventListener('click', event => { if (event.target === overlay) cancel(); });
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && overlay.style.display === 'flex') { event.preventDefault(); event.stopImmediatePropagation(); cancel(); } }, true);
    overlay.querySelector('#custom-unit-form').addEventListener('submit', event => {
      event.preventDefault();
      const nameInput = overlay.querySelector('#custom-unit-name');
      const name = nameInput.value.trim();
      if (!name) { nameInput.setCustomValidity('Enter a unit name.'); nameInput.reportValidity(); nameInput.setCustomValidity(''); return; }
      if (presets.includes(name.toLowerCase()) || aliases[name.toLowerCase()] || name.toLowerCase() === ADD_UNIT || findUnit(name)) {
        nameInput.setCustomValidity('This unit already exists.'); nameInput.reportValidity(); nameInput.setCustomValidity(''); return;
      }
      const unit = { name, sizes: Number(overlay.querySelector('#custom-unit-sizes').value), pieces: overlay.querySelector('#custom-unit-pieces').checked };
      const updated = [...units, unit];
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(updated)); } catch (_) { alert('Could not save the unit. Please check device storage.'); return; }
      units = updated;
      const selected = pendingSelect;
      overlay.style.display = 'none'; pendingSelect = null;
      refreshAll();
      if (selected && selected.isConnected) {
        selected.value = name;
        selected.dispatchEvent(new Event('change', { bubbles: true }));
        selected.focus();
      }
      showToast('Unit added');
    });
    return overlay;
  }
  let dialog;
  function handleSelection(select) {
    if (!select) return false;
    if (select.value === ADD_UNIT) {
      select.value = select.dataset.previousUnit || 'sqfeet';
      pendingSelect = select;
      if (!dialog) dialog = createDialog();
      dialog.querySelector('form').reset();
      dialog.style.display = 'flex';
      dialog.querySelector('#custom-unit-name').focus();
      return true;
    }
    select.dataset.previousUnit = select.value;
    return false;
  }

  const originalAddBill = addItemRow;
  addItemRow = function (...args) {
    const result = originalAddBill.apply(this, args);
    const row = document.getElementById('items-list-container').lastElementChild;
    if (row) prepareRow(row, 'bill', args[6] || 'sqfeet', args[4], args[8]);
    return result;
  };
  const originalAddStock = addStockItemRow;
  addStockItemRow = function (...args) {
    const result = originalAddStock.apply(this, args);
    const container = document.getElementById('stock-items-container');
    const row = container && container.lastElementChild;
    if (row) prepareRow(row, 'stock', args[1] || 'sqfeet', args[5], args[8]);
    return result;
  };
  const originalAddPurchase = addPurchaseItemRow;
  addPurchaseItemRow = function (...args) {
    const result = originalAddPurchase.apply(this, args);
    const row = document.getElementById('purchase-items-container').lastElementChild;
    if (row) prepareRow(row, 'purchase', args[7] || 'sqmt', args[5], args[8]);
    return result;
  };
  function prepareRow(row, kind, requested, savedQty, extras) {
    const selector = kind === 'bill' ? '.item-per' : kind === 'stock' ? '.stock-item-per' : '.pur-item-per';
    const select = row.querySelector(selector);
    refreshSelect(select, requested);
    const unit = findUnit(select.value);
    if (unit) {
      setCustomVisibility(row, kind, unit);
      applyExtraValues(row, extras);
      if (savedQty !== undefined && savedQty !== null && savedQty !== '') rowParts(row, kind).qty.value = savedQty;
      totals(row, kind);
    }
  }
  function wrapSelection(original, kind, selector) {
    return function (rowId, unit) {
      const row = document.getElementById(rowId);
      if (!row) return;
      const select = row.querySelector(selector);
      const previous = select && select.dataset.previousUnit;
      if (handleSelection(select)) return;
      const custom = findUnit(select.value);
      if (custom) {
        setCustomVisibility(row, kind, custom);
        if (previous && previous !== select.value && (custom.sizes || custom.pieces)) rowParts(row, kind).qty.value = '';
        calculateCustom(row, kind, custom);
        totals(row, kind);
        return;
      }
      resetVisibility(row, kind);
      const result = original.apply(this, arguments);
      if (normalize(select.value).toLowerCase() === 'sqmt') {
        const parts = rowParts(row, kind);
        if (parts.s1) parts.s1.querySelector('.item-label').textContent = 'Size 1';
        if (parts.s2) parts.s2.querySelector('.item-label').textContent = 'Size 2';
      }
      return result;
    };
  }
  onPerUnitChange = wrapSelection(onPerUnitChange, 'bill', '.item-per');
  onStockRowUnitChange = wrapSelection(onStockRowUnitChange, 'stock', '.stock-item-per');
  onPurchaseUnitChange = wrapSelection(onPurchaseUnitChange, 'purchase', '.pur-item-per');

  function wrapCalculation(original, kind, selector) {
    return function (rowId) {
      const row = document.getElementById(rowId);
      const select = row && row.querySelector(selector);
      const custom = select && findUnit(select.value);
      if (custom) { calculateCustom(row, kind, custom); totals(row, kind); return; }
      if (select && normalize(select.value).toLowerCase() === 'sqmt') {
        const parts = rowParts(row, kind);
        const size1 = Number(parts.s1Input.value);
        const size2 = Number(parts.s2Input.value);
        const pcsValue = parts.pcsInput.value.trim();
        const pcs = pcsValue ? Number(pcsValue) : 1;
        if (Number.isFinite(size1) && size1 > 0 && Number.isFinite(size2) && size2 > 0 && Number.isFinite(pcs) && pcs > 0) {
          parts.qty.value = Math.round((size1 * size2 / 1000000 * pcs) * 1000000) / 1000000;
        }
        totals(row, kind);
        return;
      }
      return original.apply(this, arguments);
    };
  }
  calculateRowQuantity = wrapCalculation(calculateRowQuantity, 'bill', '.item-per');
  calcStockRowQuantity = wrapCalculation(calcStockRowQuantity, 'stock', '.stock-item-per');
  calculatePurchaseRowQuantity = wrapCalculation(calculatePurchaseRowQuantity, 'purchase', '.pur-item-per');

  const originalApplyVisibility = applyUnitVisibility;
  applyUnitVisibility = function (rowId, unit) {
    const row = document.getElementById(rowId);
    const custom = findUnit(unit);
    if (row && custom) { setCustomVisibility(row, 'bill', custom); return; }
    if (row) resetVisibility(row, 'bill');
    const result = originalApplyVisibility.apply(this, arguments);
    if (row && normalize(unit).toLowerCase() === 'sqmt') {
      const parts = rowParts(row, 'bill');
      if (parts.s1) parts.s1.querySelector('.item-label').textContent = 'Size 1';
      if (parts.s2) parts.s2.querySelector('.item-label').textContent = 'Size 2';
    }
    return result;
  };
  document.addEventListener('DOMContentLoaded', refreshAll);
})();
