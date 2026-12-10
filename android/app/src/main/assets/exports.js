/* Excel-compatible CSV exports for the currently selected company. */
(function () {
  'use strict';
  const num = value => Number.isFinite(Number(value)) ? Number(value) : 0;
  const itemsOf = record => Array.isArray(record.items) && record.items.length ? record.items : [{}];
  const itemAmount = item => item.amount === undefined || item.amount === null ? num(item.qty) * num(item.rate) : num(item.amount);
  const unit = value => window.CustomUnits.label(value || '');
  const dimensions = item => [item.size1, item.size2, ...(Array.isArray(item.extraSizes) ? item.extraSizes : [])].filter(value => value !== '' && value !== null && value !== undefined).join(' × ');
  const dateTime = (date, createdAt) => {
    const value = Date.parse(createdAt || date || '');
    return Number.isFinite(value) ? value : 0;
  };
  function ledgerRows(side) {
    const entries = [];
    if (side === 'clients') {
      bills.forEach(bill => {
        const party = getPartyNameForBill(bill), order = dateTime(bill.date, bill.createdAt);
        entries.push({ party, date: bill.date || '', order, reference: bill.invoiceNo || '', type: 'Invoice', debit: num(bill.grandTotal), credit: 0, mode: '', notes: '' });
        if (num(bill.paidAmount) > 0) entries.push({ party, date: bill.date || '', order: order + 1, reference: bill.invoiceNo || '', type: 'Invoice payment', debit: 0, credit: num(bill.paidAmount), mode: bill.paymentMode || '', notes: '' });
      });
      payments.forEach(payment => {
        if (payment.billId || (payment.notes && payment.notes.startsWith('Payment for Bill #'))) return;
        entries.push({ party: getPartyNameForPayment(payment), date: payment.date || '', order: dateTime(payment.date, payment.createdAt), reference: '', type: 'Receipt', debit: 0, credit: num(payment.amount), mode: payment.mode || '', notes: payment.notes || '' });
      });
    } else {
      purchases.forEach(purchase => {
        const party = (purchase.supplierName || '').trim() || 'General Supplier', order = dateTime(purchase.date, purchase.createdAt);
        entries.push({ party, date: purchase.date || '', order, reference: purchase.billNo || '', type: 'Purchase', debit: num(purchase.grandTotal), credit: 0, mode: '', notes: '' });
        if (num(purchase.paidAmount) > 0) entries.push({ party, date: purchase.date || '', order: order + 1, reference: purchase.billNo || '', type: 'Purchase payment', debit: 0, credit: num(purchase.paidAmount), mode: purchase.paymentMode || '', notes: '' });
      });
      supplierPayments.forEach(payment => entries.push({ party: (payment.supplierName || '').trim() || 'General Supplier', date: payment.date || '', order: dateTime(payment.date, payment.createdAt), reference: '', type: 'Supplier payment', debit: 0, credit: num(payment.amount), mode: payment.mode || '', notes: payment.notes || '' }));
    }
    entries.sort((a, b) => a.party.localeCompare(b.party) || a.date.localeCompare(b.date) || a.order - b.order);
    const balances = new Map();
    return entries.map(entry => {
      const balance = Math.round(((balances.get(entry.party) || 0) + entry.debit - entry.credit) * 1000000) / 1000000;
      balances.set(entry.party, balance);
      return [entry.party, entry.date, entry.type, entry.reference, entry.debit, entry.credit, balance, entry.mode, entry.notes];
    });
  }
  function rowsFor(type) {
    if (type === 'invoices') return {
      title: 'Invoices', headers: ['Invoice No', 'Date', 'Customer', 'Customer GSTIN', 'Address', 'Status', 'Invoice total (repeated per item)', 'Paid (repeated per item)', 'Item', 'Sizes', 'Pieces', 'Quantity', 'Unit', 'Rate', 'Item amount'],
      rows: bills.flatMap(bill => itemsOf(bill).map(item => [bill.invoiceNo || '', bill.date || '', bill.buyerName || '', bill.gstin || '', bill.address || '', bill.status || '', num(bill.grandTotal), num(bill.paidAmount), item.desc || '', dimensions(item), item.pcs || '', num(item.qty), unit(item.per), num(item.rate), itemAmount(item)]))
    };
    if (type === 'stock') return {
      title: 'Stock', headers: ['Item', 'Unit', 'Sizes', 'Pieces', 'Quantity', 'Rate', 'Stock value'],
      rows: inventory.map(item => [item.desc || '', unit(item.per), dimensions(item), item.pcs || '', num(item.qty), num(item.rate), num(item.qty) * num(item.rate)])
    };
    if (type === 'purchases') return {
      title: 'Purchases', headers: ['Bill No', 'Date', 'Supplier', 'Supplier GSTIN', 'Status', 'Bill total (repeated per item)', 'Paid (repeated per item)', 'Item', 'HSN', 'Sizes', 'Pieces', 'Quantity', 'Unit', 'Rate', 'Item amount'],
      rows: purchases.flatMap(purchase => itemsOf(purchase).map(item => [purchase.billNo || '', purchase.date || '', purchase.supplierName || '', purchase.supplierGstin || '', purchase.status || '', num(purchase.grandTotal), num(purchase.paidAmount), item.desc || '', item.hsn || '', dimensions(item), item.pcs || '', num(item.qty), unit(item.per), num(item.rate), itemAmount(item)]))
    };
    if (type === 'clients' || type === 'suppliers') return {
      title: type === 'clients' ? 'Client Ledger' : 'Supplier Ledger',
      headers: ['Party', 'Date', 'Transaction', 'Reference', type === 'clients' ? 'Invoiced' : 'Purchased', 'Paid', type === 'clients' ? 'Balance receivable' : 'Balance payable', 'Payment mode', 'Notes'],
      rows: ledgerRows(type)
    };
    if (type === 'payments') {
      const clients = ledgerRows('clients').filter(row => row[5] !== 0).map(row => ['Client receipt', ...row]);
      const suppliersPaid = ledgerRows('suppliers').filter(row => row[5] !== 0).map(row => ['Supplier payment', ...row]);
      return { title: 'Payments', headers: ['Category', 'Party', 'Date', 'Transaction', 'Reference', 'Billed or purchased', 'Amount paid', 'Party balance', 'Payment mode', 'Notes'], rows: [...clients, ...suppliersPaid].sort((a, b) => String(a[2]).localeCompare(String(b[2]))) };
    }
    throw new Error('Unknown export type.');
  }
  function csvCell(value) {
    if (value === null || value === undefined) value = '';
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '0';
    let text = String(value);
    // Do not let a customer name or note become a spreadsheet formula.
    if (/^[\s]*[=+\-@]/.test(text) || /^0\d+$/.test(text) || /^\d{12,}$/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }
  function buildCsv(type) {
    const result = rowsFor(type);
    return { title: result.title, count: result.rows.length, content: '\ufeff' + [result.headers, ...result.rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n' };
  }
  async function exportCsv(type) {
    let data;
    try { data = buildCsv(type); } catch (error) { alert('Could not prepare the export: ' + error.message); return; }
    if (!data.count) { alert('No ' + data.title.toLowerCase() + ' records to export.'); return; }
    const company = (companyProfile.name || 'Company').replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 50) || 'Company';
    const filename = company + '_' + data.title.replace(/\s+/g, '_') + '_' + new Date().toISOString().slice(0, 10) + '.csv';
    if (window.AndroidNative && typeof window.AndroidNative.saveFile === 'function') {
      try {
        window.AndroidNative.saveFile(filename, 'text/csv', data.content);
        showToast('Choose where to save your export');
        return;
      } catch (error) {
        console.warn('Native CSV save failed; trying browser save instead.', error);
      }
    }
    if ('showSaveFilePicker' in window) {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: filename, types: [{ description: 'Excel-compatible CSV', accept: { 'text/csv': ['.csv'] } }] });
        const writable = await handle.createWritable(); await writable.write(data.content); await writable.close();
        showToast('Export saved'); return;
      } catch (error) { if (error.name === 'AbortError') return; }
    }
    const url = URL.createObjectURL(new Blob([data.content], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = filename; document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000); showToast('Export downloaded');
  }
  window.ExportData = { exportCsv, buildCsv };
})();
