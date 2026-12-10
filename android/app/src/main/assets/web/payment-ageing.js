(function () {
  'use strict';

  const DAY_MS = 24 * 60 * 60 * 1000;
  let dueAgeFilter = 'ALL';

  function amount(value) { return Math.max(0, Number(value) || 0); }

  function localDate(value) {
    const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
  }

  function todayStart() {
    const today = new Date();
    return new Date(today.getFullYear(), today.getMonth(), today.getDate());
  }

  function paymentIsSeparate(payment) {
    return !payment.billId && !(payment.notes && payment.notes.startsWith('Payment for Bill #'));
  }

  function outstandingFor(type, documents, paymentRecords, documentParty, paymentParty) {
    const parties = new Map();
    const getParty = (name) => {
      if (!parties.has(name)) parties.set(name, { name, payments: 0, documents: [] });
      return parties.get(name);
    };

    documents.forEach((document) => {
      const party = documentParty(document);
      const total = amount(document.grandTotal);
      const paid = Math.min(total, amount(document.paidAmount));
      getParty(party).documents.push({
        party,
        type,
        reference: document.invoiceNo || document.purchaseNo || document.billNo || 'Bill',
        date: document.date || '',
        remaining: total - paid
      });
    });

    paymentRecords.forEach((payment) => {
      const party = paymentParty(payment);
      getParty(party).payments += amount(payment.amount);
    });

    const outstanding = [];
    parties.forEach((party) => {
      let credit = party.payments;
      party.documents.sort((left, right) => (left.date || '9999-12-31').localeCompare(right.date || '9999-12-31'));
      party.documents.forEach((document) => {
        const applied = Math.min(document.remaining, credit);
        document.remaining -= applied;
        credit -= applied;
        if (document.remaining > 0.009) outstanding.push(document);
      });
    });
    return outstanding;
  }

  function getOutstandingDues() {
    const clientRows = outstandingFor(
      'CLIENT',
      bills || [],
      (payments || []).filter(paymentIsSeparate),
      (bill) => getPartyNameForBill(bill),
      (payment) => getPartyNameForPayment(payment)
    );
    const supplierRows = outstandingFor(
      'SUPPLIER',
      purchases || [],
      supplierPayments || [],
      (purchase) => (purchase.supplierName || '').trim() || 'General Supplier',
      (payment) => (payment.supplierName || '').trim() || 'General Supplier'
    );
    const today = todayStart();
    return [...clientRows, ...supplierRows].map((row) => {
      const date = localDate(row.date);
      return { ...row, ageDays: date ? Math.max(0, Math.floor((today - date) / DAY_MS)) : null };
    });
  }

  function isInAgeRange(row) {
    if (dueAgeFilter === 'ALL') return true;
    if (row.ageDays === null) return false;
    if (dueAgeFilter === '0_30') return row.ageDays <= 30;
    if (dueAgeFilter === '31_60') return row.ageDays >= 31 && row.ageDays <= 60;
    if (dueAgeFilter === '61_90') return row.ageDays >= 61 && row.ageDays <= 90;
    return row.ageDays >= 91;
  }

  function ageText(days) {
    if (days === null) return 'Date not set';
    return days === 1 ? '1 day' : `${days} days`;
  }

  function groupRows(rows) {
    const groups = new Map();
    rows.forEach((row) => {
      const key = `${row.type}|${row.party}`;
      if (!groups.has(key)) groups.set(key, { ...row, total: 0, count: 0, oldestDate: row.date, oldestAge: row.ageDays });
      const group = groups.get(key);
      group.total += row.remaining;
      group.count += 1;
      if (row.ageDays !== null && (group.oldestAge === null || row.ageDays > group.oldestAge)) {
        group.oldestAge = row.ageDays;
        group.oldestDate = row.date;
      }
    });
    return [...groups.values()].sort((left, right) => {
      const leftAge = left.oldestAge === null ? -1 : left.oldestAge;
      const rightAge = right.oldestAge === null ? -1 : right.oldestAge;
      return rightAge - leftAge || right.total - left.total;
    });
  }

  function setActivePaymentButton(activeId) {
    ['btn-pay-filter-all', 'btn-pay-filter-clients', 'btn-pay-filter-suppliers', 'btn-pay-filter-due-ageing'].forEach((id) => {
      const button = document.getElementById(id);
      if (!button) return;
      const active = id === activeId;
      button.classList.toggle('active', active);
      button.style.background = active ? 'var(--primary)' : 'transparent';
      button.style.color = active ? '#fff' : 'var(--text)';
      button.style.borderColor = active ? 'var(--primary)' : 'var(--border)';
    });
  }

  function renderDueAgeing() {
    const container = document.getElementById('ledger-payments-container');
    if (!container) return;
    const groups = groupRows(getOutstandingDues().filter(isInAgeRange));
    const label = document.getElementById('due-age-filter')?.selectedOptions[0]?.textContent || 'All outstanding';
    if (!groups.length) {
      container.innerHTML = `<div style="text-align:center;padding:30px;color:var(--text-muted);font-size:.88rem;background:#f8fafc;border-radius:8px;border:1px dashed #cbd5e1;">No outstanding dues found for ${escapeHtml(label)}.</div>`;
      return;
    }
    const total = groups.reduce((sum, group) => sum + group.total, 0);
    container.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;padding:8px 10px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;font-size:.78rem;color:#92400e;">
        <span><b>${groups.length}</b> parties with outstanding balance in <b>${escapeHtml(label)}</b></span>
        <span>Total: <b>₹${total.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b></span>
      </div>
      <div style="font-size:.72rem;color:var(--text-muted);margin:-2px 0 9px;">Age is counted from the oldest unpaid bill date. Payments are applied to the oldest bills first.</div>
      <table class="inv-table" style="width:100%;">
        <thead><tr><th>Party / Company</th><th style="width:120px;">Type</th><th style="width:110px;">Oldest bill</th><th style="width:95px;">Age</th><th class="text-right" style="width:130px;">Outstanding (₹)</th></tr></thead>
        <tbody>${groups.map((group) => {
          const client = group.type === 'CLIENT';
          const type = client ? 'Client Due' : 'Supplier Payable';
          const color = client ? '#b45309' : '#be123c';
          const background = client ? '#fef3c7' : '#ffe4e6';
          return `<tr>
            <td style="font-size:11px;font-weight:700;">${escapeHtml(group.party)}${group.count > 1 ? `<div style="font-size:10px;color:var(--text-muted);font-weight:500;">${group.count} unpaid bills</div>` : ''}</td>
            <td style="font-size:11px;"><span class="tag" style="background:${background};color:${color};font-weight:700;font-size:.68rem;padding:2px 6px;">${type}</span></td>
            <td style="font-size:11px;">${group.oldestDate ? formatDate(group.oldestDate) : 'Not set'}</td>
            <td style="font-size:11px;font-weight:800;color:${color};">${ageText(group.oldestAge)}</td>
            <td class="text-right" style="font-size:11px;font-weight:800;color:${color};">₹${group.total.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
          </tr>`;
        }).join('')}</tbody>
      </table>`;
  }

  function addControls() {
    const supplierButton = document.getElementById('btn-pay-filter-suppliers');
    if (!supplierButton || document.getElementById('btn-pay-filter-due-ageing')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'btn-pay-filter-due-ageing';
    button.className = 'btn btn-outline btn-sm';
    button.textContent = 'Due Ageing';
    button.onclick = window.showDueAgeing;
    supplierButton.insertAdjacentElement('afterend', button);

    const select = document.createElement('select');
    select.id = 'due-age-filter';
    select.className = 'form-control';
    select.style.cssText = 'width:auto;min-width:145px;font-size:.78rem;padding:4px 8px;display:none;';
    select.innerHTML = '<option value="ALL">All outstanding</option><option value="0_30">0–30 days</option><option value="31_60">31–60 days</option><option value="61_90">61–90 days</option><option value="90_PLUS">91+ days</option>';
    select.onchange = () => { dueAgeFilter = select.value; renderDueAgeing(); };
    button.insertAdjacentElement('afterend', select);
  }

  const baseRenderPaymentLog = window.renderLedgerPaymentsHistory;
  const baseFilterPayments = window.filterPaymentRecords;
  window.renderLedgerPaymentsHistory = function () {
    if (currentPaymentHistoryFilter === 'DUE_AGEING') return renderDueAgeing();
    return baseRenderPaymentLog.apply(this, arguments);
  };
  window.filterPaymentRecords = function (filter) {
    const select = document.getElementById('due-age-filter');
    if (select) select.style.display = 'none';
    return baseFilterPayments.apply(this, arguments);
  };
  window.showDueAgeing = function () {
    currentPaymentHistoryFilter = 'DUE_AGEING';
    const select = document.getElementById('due-age-filter');
    if (select) select.style.display = 'inline-block';
    setActivePaymentButton('btn-pay-filter-due-ageing');
    renderDueAgeing();
  };

  document.addEventListener('DOMContentLoaded', addControls);
})();


