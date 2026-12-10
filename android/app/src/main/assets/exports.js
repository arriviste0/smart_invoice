/* Excel-compatible CSV exports for the currently selected company. */
(function () {
  'use strict';
  const num = value => Number.isFinite(Number(value)) ? Number(value) : 0;
  const openingBalanceRecords = typeof openingBalances === 'undefined' ? [] : openingBalances;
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
      openingBalanceRecords.filter(opening => opening && opening.ledger === 'client' && opening.partyName).forEach(opening => {
        const advance = opening.side === 'advance', amount = num(opening.amount);
        entries.push({ party: opening.partyName.trim(), date: opening.date || '', order: dateTime(opening.date, opening.createdAt), reference: '', type: advance ? 'Opening balance — client advance' : 'Opening balance — client due', debit: advance ? 0 : amount, credit: advance ? amount : 0, mode: '', notes: opening.notes || '' });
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
      openingBalanceRecords.filter(opening => opening && opening.ledger === 'supplier' && opening.partyName).forEach(opening => {
        const advance = opening.side === 'advance', amount = num(opening.amount);
        entries.push({ party: opening.partyName.trim(), date: opening.date || '', order: dateTime(opening.date, opening.createdAt), reference: '', type: advance ? 'Opening balance — supplier advance' : 'Opening balance — supplier payable', debit: advance ? 0 : amount, credit: advance ? amount : 0, mode: '', notes: opening.notes || '' });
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

  // Minimal XLSX writer: produces a standard Excel workbook without requiring
  // an online library, so exports continue to work offline on phones and PCs.
  const utf8 = new TextEncoder();
  const xml = value => String(value ?? '').replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&apos;', '"': '&quot;' })[char]);
  const colName = index => {
    let value = index + 1, name = '';
    while (value) { const remainder = (value - 1) % 26; name = String.fromCharCode(65 + remainder) + name; value = Math.floor((value - 1) / 26); }
    return name;
  };
  const crcTable = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let crc = n; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xEDB88320 : 0); table[n] = crc >>> 0; }
    return table;
  })();
  const crc32 = bytes => { let crc = 0xFFFFFFFF; for (let index = 0; index < bytes.length; index++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[index]) & 0xFF]; return (crc ^ 0xFFFFFFFF) >>> 0; };
  const put16 = (view, offset, value) => view.setUint16(offset, value, true);
  const put32 = (view, offset, value) => view.setUint32(offset, value >>> 0, true);
  const joinBytes = parts => { const size = parts.reduce((total, part) => total + part.length, 0); const result = new Uint8Array(size); let offset = 0; parts.forEach(part => { result.set(part, offset); offset += part.length; }); return result; };

  function zipStored(files) {
    let offset = 0;
    const localParts = [], centralParts = [];
    files.forEach(file => {
      const name = utf8.encode(file.name), data = typeof file.data === 'string' ? utf8.encode(file.data) : file.data, crc = crc32(data);
      const local = new Uint8Array(30 + name.length + data.length), localView = new DataView(local.buffer);
      put32(localView, 0, 0x04034B50); put16(localView, 4, 20); put16(localView, 6, 0x0800); put16(localView, 8, 0);
      put16(localView, 10, 0); put16(localView, 12, 0); put32(localView, 14, crc); put32(localView, 18, data.length); put32(localView, 22, data.length); put16(localView, 26, name.length); put16(localView, 28, 0);
      local.set(name, 30); local.set(data, 30 + name.length); localParts.push(local);
      const central = new Uint8Array(46 + name.length), centralView = new DataView(central.buffer);
      put32(centralView, 0, 0x02014B50); put16(centralView, 4, 20); put16(centralView, 6, 20); put16(centralView, 8, 0x0800); put16(centralView, 10, 0);
      put16(centralView, 12, 0); put16(centralView, 14, 0); put32(centralView, 16, crc); put32(centralView, 20, data.length); put32(centralView, 24, data.length); put16(centralView, 28, name.length); put16(centralView, 30, 0); put16(centralView, 32, 0); put16(centralView, 34, 0); put16(centralView, 36, 0); put32(centralView, 38, 0); put32(centralView, 42, offset);
      central.set(name, 46); centralParts.push(central); offset += local.length;
    });
    const central = joinBytes(centralParts), end = new Uint8Array(22), endView = new DataView(end.buffer);
    put32(endView, 0, 0x06054B50); put16(endView, 4, 0); put16(endView, 6, 0); put16(endView, 8, files.length); put16(endView, 10, files.length); put32(endView, 12, central.length); put32(endView, 16, offset); put16(endView, 20, 0);
    return joinBytes([...localParts, central, end]);
  }

  function sheetXml(rows) {
    const maxColumns = Math.max(...rows.map(row => row.length), 1);
    const widths = Array.from({ length: maxColumns }, (_, column) => Math.min(42, Math.max(11, ...rows.map(row => String(row[column] ?? '').length + 2))));
    const body = rows.map((row, rowIndex) => `<row r="${rowIndex + 1}">${row.map((value, column) => {
      const ref = `${colName(column)}${rowIndex + 1}`, style = rowIndex === 0 ? ' s="1"' : '';
      return typeof value === 'number' && Number.isFinite(value) ? `<c r="${ref}"${style} t="n"><v>${value}</v></c>` : `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
    }).join('')}</row>`).join('');
    const columns = widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('');
    const lastCell = `${colName(maxColumns - 1)}${Math.max(rows.length, 1)}`;
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${lastCell}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${columns}</cols><sheetData>${body}</sheetData><autoFilter ref="A1:${lastCell}"/></worksheet>`;
  }

  function workbookBytes() {
    const clientBalances = typeof getPartyBalances === 'function' ? getPartyBalances() : [];
    const supplierBalances = typeof getSupplierBalances === 'function' ? getSupplierBalances() : [];
    const directReceipts = payments.filter(payment => !payment.billId && !(payment.notes && payment.notes.startsWith('Payment for Bill #'))).reduce((total, payment) => total + num(payment.amount), 0);
    const overview = [
      ['Vyapar Sathi Export', companyProfile.name || 'Company'],
      ['Exported on', new Date().toLocaleString('en-IN')],
      [],
      ['Metric', 'Value'],
      ['Total invoiced', bills.reduce((total, bill) => total + num(bill.grandTotal), 0)],
      ['Invoice payments received', bills.reduce((total, bill) => total + num(bill.paidAmount), 0)],
      ['Standalone receipts', directReceipts],
      ['Client outstanding', clientBalances.reduce((total, party) => total + Math.max(0, num(party.totalBilled) - num(party.totalPaid)), 0)],
      ['Total purchases', purchases.reduce((total, purchase) => total + num(purchase.grandTotal), 0)],
      ['Purchase payments', purchases.reduce((total, purchase) => total + num(purchase.paidAmount), 0) + supplierPayments.reduce((total, payment) => total + num(payment.amount), 0)],
      ['Supplier payable', supplierBalances.reduce((total, supplier) => total + Math.max(0, num(supplier.totalPurchased) - num(supplier.totalPaid)), 0)],
      ['Stock items', inventory.length],
      ['Stock value', inventory.reduce((total, item) => total + num(item.qty) * num(item.rate), 0)]
    ];
    const companySheet = [
      ['Company Profile', 'Value'],
      ['Company name', companyProfile.name || ''],
      ['GSTIN', companyProfile.gstin || ''],
      ['Address', companyProfile.address || ''],
      ['Bank name', companyProfile.bankName || ''],
      ['Account number', companyProfile.accNo || ''],
      ['Branch / IFSC', companyProfile.branchIfsc || ''],
      ['Invoice prefix', companyProfile.invPrefix || '']
    ];
    const reportTypes = [['Invoices', 'invoices'], ['Client Ledger', 'clients'], ['Supplier Ledger', 'suppliers'], ['Payments', 'payments'], ['Purchases', 'purchases'], ['Stock', 'stock']];
    const sheets = [{ name: 'Overview', rows: overview }, { name: 'Company Profile', rows: companySheet }].concat(reportTypes.map(([name, type]) => { const report = rowsFor(type); return { name, rows: [report.headers, ...report.rows] }; }));
    if (window.XLSX && window.XLSX.utils && typeof window.XLSX.write === 'function') {
      const workbook = window.XLSX.utils.book_new();
      sheets.forEach(sheet => window.XLSX.utils.book_append_sheet(workbook, window.XLSX.utils.aoa_to_sheet(sheet.rows), sheet.name));
      return new Uint8Array(window.XLSX.write(workbook, { bookType: 'xlsx', type: 'array', compression: true }));
    }
    const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="0"/><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F4E78"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="1" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>`;
    const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`;
    const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((sheet, index) => `<sheet name="${xml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('')}</sheets></workbook>`;
    const relationships = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships" Target="xl/workbook.xml"/></Relationships>`;
    const workbookRelationships = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
    return zipStored([{ name: '[Content_Types].xml', data: contentTypes }, { name: '_rels/.rels', data: relationships }, { name: 'xl/workbook.xml', data: workbook }, { name: 'xl/_rels/workbook.xml.rels', data: workbookRelationships }, { name: 'xl/styles.xml', data: styles }, ...sheets.map((sheet, index) => ({ name: `xl/worksheets/sheet${index + 1}.xml`, data: sheetXml(sheet.rows) }))]);
  }

  function toBase64(bytes) {
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    return btoa(binary);
  }

  async function exportWorkbook() {
    let bytes;
    try { bytes = workbookBytes(); } catch (error) { alert('Could not prepare the Excel workbook: ' + error.message); return; }
    const company = (companyProfile.name || 'Company').replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 50) || 'Company';
    const filename = `${company}_Complete_Export_${new Date().toISOString().slice(0, 10)}.xlsx`;
    const mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    if (window.AndroidNative && typeof window.AndroidNative.saveFileBase64 === 'function') {
      try { window.AndroidNative.saveFileBase64(filename, mimeType, toBase64(bytes)); showToast('Choose where to save your Excel workbook'); return; }
      catch (error) { console.warn('Native Excel save failed; trying browser save instead.', error); }
    }
    const blob = new Blob([bytes], { type: mimeType });
    if ('showSaveFilePicker' in window) {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: filename, types: [{ description: 'Excel workbook', accept: { [mimeType]: ['.xlsx'] } }] });
        const writable = await handle.createWritable(); await writable.write(blob); await writable.close(); showToast('Excel workbook saved'); return;
      } catch (error) { if (error.name === 'AbortError') return; }
    }
    const url = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = url; link.download = filename; document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000); showToast('Excel workbook downloaded');
  }
  window.ExportData = { exportCsv, buildCsv, exportWorkbook, workbookBytes };
})();
