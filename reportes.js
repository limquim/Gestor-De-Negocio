// Reportes (rentabilidad en USD y Bs históricos, exposición cambiaria, cobros por método, Excel y alertas)
// Motor reutilizable de exportación a Excel (.xlsx) aprovechando SheetJS ya cacheado por la app
async function ensureXlsxLib() {
  if (window.XLSX) return window.XLSX;
  await new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
    s.onload = res;
    s.onerror = () => rej(new Error('No se pudo cargar el generador de Excel. Verifica tu conexión o usa CSV.'));
    document.head.appendChild(s);
  });
  return window.XLSX;
}

async function exportExcelSheets(filename, sheets) {
  const X = await ensureXlsxLib();
  const wb = X.utils.book_new();
  const usedNames = new Set();
  for (const sh of (sheets || [])) {
    const rows = Array.isArray(sh.rows) ? sh.rows : [];
    const ws = X.utils.aoa_to_sheet(rows);
    // Auto-ajustar anchos de columna
    const colWidths = [];
    rows.forEach(r => {
      (r || []).forEach((cell, ci) => {
        const len = String(cell ?? '').length;
        colWidths[ci] = Math.min(44, Math.max(colWidths[ci] || 10, len + 3));
      });
    });
    ws['!cols'] = colWidths.map(w => ({wch: w}));
    let sname = String(sh.name || 'Hoja').replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'Hoja';
    let idx = 2;
    while (usedNames.has(sname)) {
      sname = sname.slice(0, 27) + ' ' + idx++;
    }
    usedNames.add(sname);
    X.utils.book_append_sheet(wb, ws, sname);
  }
  const outName = filename.endsWith('.xlsx') ? filename : (filename + '.xlsx');
  X.writeFile(wb, outName);
  toast('Excel descargado: ' + outName);
}


const RP = {k: 'mes', from: '', to: ''};
const RANGES = {hoy: 'Hoy', sem: '7 días', mes: 'Este mes', ant: 'Mes anterior', anio: 'Este año', rango: 'Elegir fechas'};
const dstr = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function rpRange() {
  const t = new Date(caracasDate() + 'T12:00:00'), y = t.getFullYear(), m = t.getMonth();
  return {hoy: [dstr(t), dstr(t)], sem: [dstr(new Date(y, m, t.getDate() - 6)), dstr(t)], mes: [dstr(new Date(y, m, 1)), dstr(t)],
    ant: [dstr(new Date(y, m - 1, 1)), dstr(new Date(y, m, 0))], anio: [dstr(new Date(y, 0, 1)), dstr(t)], rango: [RP.from || dstr(t), RP.to || dstr(t)]}[RP.k];
}

// Calcula resultados en bolívares HISTÓRICOS (a la tasa exacta de cada operación, nunca se infla al subir la tasa)
async function calcHistoricalBs(from, to) {
  try {
    const [sales, rets, exps, eTypes, payRuns, payAdvs] = await Promise.all([
      q(db.from('sales').select('id,subtotal_usd,discount_usd,exchange_rate,status').gte('sale_date', from).lte('sale_date', to).neq('status', 'anulada')),
      q(db.from('sale_returns').select('id,sale_id,status').gte('return_date', from).lte('return_date', to).eq('status', 'activa')),
      q(db.from('expenses').select('expense_type_id,currency,amount,amount_usd,exchange_rate,status').gte('expense_date', from).lte('expense_date', to).neq('status', 'anulado')),
      q(db.from('expense_types').select('id,in_sales_cost')),
      db.from('payroll_runs').select('net_usd,exchange_rate,status').gte('pay_date', from).lte('pay_date', to).neq('status', 'anulada').then(r => r.error ? [] : (r.data || [])),
      db.from('employee_advances').select('amount_usd,status').gte('advance_date', from).lte('advance_date', to).then(r => r.error ? [] : (r.data || []).filter(x => x.status !== 'anulado'))
    ]);

    const saleRate = new Map();
    let ingresosBs = 0;
    sales.forEach(s => {
      const rt = Number(s.exchange_rate || S.rate || 0);
      saleRate.set(Number(s.id), rt);
      ingresosBs += (Number(s.subtotal_usd || 0) - Number(s.discount_usd || 0)) * rt;
    });

    // Consultar ítems de las ventas del período (en lotes de 150 IDs para evitar URLs largas)
    const saleIds = sales.map(s => s.id);
    let costoBs = 0;
    for (let i = 0; i < saleIds.length; i += 150) {
      const chunk = saleIds.slice(i, i + 150);
      const items = await q(db.from('sale_items').select('sale_id,quantity,unit_cost_usd').in('sale_id', chunk));
      items.forEach(it => {
        const rt = saleRate.get(Number(it.sale_id)) || Number(S.rate || 0);
        costoBs += Number(it.quantity || 0) * Number(it.unit_cost_usd || 0) * rt;
      });
    }

    // Descontar devoluciones activas del período a la tasa original de cada venta devuelta
    if (rets.length) {
      const missingSaleIds = [...new Set(rets.map(r => r.sale_id).filter(id => id != null && !saleRate.has(Number(id))))];
      if (missingSaleIds.length) {
        const extraSales = await q(db.from('sales').select('id,exchange_rate').in('id', missingSaleIds));
        extraSales.forEach(s => saleRate.set(Number(s.id), Number(s.exchange_rate || S.rate || 0)));
      }
      const retRate = new Map(rets.map(r => [Number(r.id), saleRate.get(Number(r.sale_id)) || Number(S.rate || 0)]));
      const retIds = rets.map(r => r.id);
      const rItems = await q(db.from('sale_return_items').select('return_id,quantity,unit_price_usd,unit_cost_usd,restock').in('return_id', retIds));
      rItems.forEach(ri => {
        const rt = retRate.get(Number(ri.return_id)) || Number(S.rate || 0);
        ingresosBs -= Number(ri.quantity || 0) * Number(ri.unit_price_usd || 0) * rt;
        if (ri.restock) costoBs -= Number(ri.quantity || 0) * Number(ri.unit_cost_usd || 0) * rt;
      });
    }

    // Gastos operativos en Bs históricos (si el gasto fue en Bs, usa el monto exacto en Bs pagado)
    const inCostSet = new Set(eTypes.filter(t => t.in_sales_cost).map(t => Number(t.id)));
    let gastosBs = 0;
    exps.forEach(e => {
      if (e.expense_type_id != null && inCostSet.has(Number(e.expense_type_id))) return;
      if (e.currency === 'VES') gastosBs += Number(e.amount || 0);
      else gastosBs += Number(e.amount_usd ?? e.amount ?? 0) * Number(e.exchange_rate || S.rate || 0);
    });

    let sueldosBs = 0;
    (payRuns || []).forEach(p => { sueldosBs += Number(p.net_usd || 0) * Number(p.exchange_rate || S.rate || 0); });
    (payAdvs || []).forEach(a => { sueldosBs += Number(a.amount_usd || 0) * Number(S.rate || 0); });

    const brutaBs = ingresosBs - costoBs;
    const netaBs = brutaBs - gastosBs - sueldosBs;
    return {ok: true, ingresosBs, costoBs, brutaBs, gastosBs, sueldosBs, netaBs};
  } catch (e) {
    return {ok: false, ingresosBs: 0, costoBs: 0, brutaBs: 0, gastosBs: 0, sueldosBs: 0, netaBs: 0};
  }
}

const repToCaracasDay = (v) => {
  if (!v) return '';
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return isNaN(d.getTime()) ? s.slice(0, 10) : d.toLocaleDateString('en-CA', {timeZone: 'America/Caracas'});
};

const repIco = (d) => `<svg class="ic" viewBox="0 0 24 24">${d}</svg>`;
const repRow = (a, b, c = '') => `<div class="rl ${c}"><span>${a}</span><b>${b}</b></div>`;
const repBar = (lab, val, max, right) => `<div class="bl"><div class="rl" style="border:0;padding:.2rem 0"><span>${esc(lab)}</span><b>${right}</b></div><div class="bar w"><i style="width:${max > 0 ? Math.max(2, val / max * 100) : 0}%"></i></div></div>`;

function rpPeriodBarHtml(from, to) {
  return `<div class="chips sub" id="rpR">${Object.entries(RANGES).map(([k, v]) => `<button type="button" data-k="${k}" class="${k === RP.k ? 'on' : ''}">${v}</button>`).join('')}</div>
  ${RP.k === 'rango' ? `<div class="card"><div class="grid"><label>Desde<input id="rpF" type="date" value="${from}"></label><label>Hasta<input id="rpT" type="date" value="${to}"></label><button type="button" class="btn" id="rpGo">Ver</button></div></div>` : ''}`;
}

function bindRpPeriodBar() {
  if ($('#rpR')) $('#rpR').onclick = (e) => { const b = e.target.closest('button'); if (b) { RP.k = b.dataset.k; render(); } };
  if ($('#rpGo')) $('#rpGo').onclick = () => { RP.from = $('#rpF').value; RP.to = $('#rpT').value; render(); };
}

async function loadLoansBalances() {
  const loansOn = typeof hasMod === 'function' && hasMod('loans');
  if (!loansOn) return {loansPayUsd: 0, loansRecUsd: 0};
  const list = await db.from('loans').select('kind,debt_currency,principal_amount,paid_principal_amount,principal_usd,paid_principal_usd,exchange_rate,status').eq('status', 'activo').then(x => x.error ? [] : (x.data || []));
  const rem = (l) => typeof loanRemainingUsd === 'function' ? loanRemainingUsd(l) : Math.max(0, Number(l.principal_usd || 0) - Number(l.paid_principal_usd || 0));
  return {
    loansPayUsd: list.filter(l => l.kind === 'recibido').reduce((s, l) => s + rem(l), 0),
    loansRecUsd: list.filter(l => l.kind === 'otorgado').reduce((s, l) => s + rem(l), 0)
  };
}

async function loadCobranzaData(from, to) {
  const [catSales, allPays, actRets] = await Promise.all([
    q(db.from('sales').select('id,subtotal_usd,discount_usd,total_usd,sale_date,status').gte('sale_date', from).lte('sale_date', to).neq('status', 'anulada')),
    db.from('payments').select('*').order('id', {ascending: false}).limit(2000).then(x => x.error ? [] : (x.data || [])),
    db.from('sale_returns').select('sale_id,total_usd,refund_usd,status').eq('status', 'activa').then(x => x.error ? [] : (x.data || []))
  ]);
  const catSaleMap = new Map(catSales.map(s => [Number(s.id), s]));
  const rawSaleIds = [...new Set(allPays.filter(p => p.sale_id).map(p => p.sale_id))];
  const salesMeta = [];
  for (let i = 0; i < rawSaleIds.length; i += 150) {
    const chunk = rawSaleIds.slice(i, i + 150);
    const part = await q(db.from('sales').select('id,status,sale_date').in('id', chunk));
    salesMeta.push(...part);
  }
  const saleInfo = new Map(salesMeta.map(x => [x.id, x]));
  const byMethodMap = {};
  let cobrosPerUsd = 0, cobroMismoPerUsd = 0, cobroPrevPerUsd = 0;
  const paidUntilToBySale = {}, paidPostBySale = {};
  allPays.forEach(p => {
    if (!p.sale_id || !(+p.amount > 0)) return;
    const si = saleInfo.get(p.sale_id);
    if (si && si.status === 'anulada') return;
    const pDay = repToCaracasDay(p.paid_at || p.payment_date || p.created_at || si?.sale_date);
    if (!pDay) return;
    const amtUsd = +p.amount_usd || 0;
    const sidNum = Number(p.sale_id);
    if (catSaleMap.has(sidNum)) {
      if (pDay <= to) paidUntilToBySale[sidNum] = (paidUntilToBySale[sidNum] || 0) + amtUsd;
      else paidPostBySale[sidNum] = (paidPostBySale[sidNum] || 0) + amtUsd;
    }
    if (pDay < from || pDay > to) return;
    const k = p.method || 'otro';
    const m = byMethodMap[k] || (byMethodMap[k] = {name: METHODS[k] || k, count: 0, usd: 0, origUsd: 0, origVes: 0});
    m.count++;
    m.usd += amtUsd;
    if (p.currency === 'USD') m.origUsd += +p.amount || 0;
    else m.origVes += +p.amount || 0;
    cobrosPerUsd += amtUsd;
    const sDay = repToCaracasDay(si?.sale_date || pDay);
    if (catSaleMap.has(sidNum) || (sDay >= from && sDay <= to)) cobroMismoPerUsd += amtUsd;
    else cobroPrevPerUsd += amtUsd;
  });
  const byMethod = Object.values(byMethodMap).sort((a, b) => b.usd - a.usd);
  const maxMet = Math.max(0, ...byMethod.map(x => x.usd));

  const retCredBySale = {};
  (actRets || []).forEach(rt => {
    const sidNum = Number(rt.sale_id);
    const cred = Math.max(0, Number(rt.total_usd || 0) - Number(rt.refund_usd || 0));
    if (cred > 0) retCredBySale[sidNum] = (retCredBySale[sidNum] || 0) + cred;
  });
  let vendidoPerUsd = 0, creditoGenPerUsd = 0, creditoPendHoyUsd = 0;
  catSales.forEach(s => {
    const sidNum = Number(s.id);
    const netTot = Math.max(0, Number(s.total_usd || 0) - (retCredBySale[sidNum] || 0));
    const pUntil = paidUntilToBySale[sidNum] || 0;
    const pPost = paidPostBySale[sidNum] || 0;
    vendidoPerUsd += netTot;
    creditoGenPerUsd += Math.max(0, netTot - pUntil);
    creditoPendHoyUsd += Math.max(0, netTot - (pUntil + pPost));
  });
  const cobradoDespuesUsd = Math.max(0, creditoGenPerUsd - creditoPendHoyUsd);
  const pctCobroMismo = vendidoPerUsd > 0.01 ? Math.min(100, Math.round((cobroMismoPerUsd / vendidoPerUsd) * 100)) : 0;
  const pctEfectividad = vendidoPerUsd > 0.01 ? Math.round((cobrosPerUsd / vendidoPerUsd) * 100) : 0;
  return {byMethod, maxMet, cobrosPerUsd, cobroMismoPerUsd, cobroPrevPerUsd, vendidoPerUsd, creditoGenPerUsd, creditoPendHoyUsd, cobradoDespuesUsd, pctCobroMismo, pctEfectividad};
}

function formatUnitSummary(unitMap) {
  const entries = Object.entries(unitMap || {})
    .filter(([, v]) => Math.abs(Number(v || 0)) > 0.0004)
    .sort((a, b) => b[1] - a[1]);
  if (!entries.length) return '0';
  if (entries.length === 1) return `${qty(entries[0][1])} ${entries[0][0]}`;
  if (entries.length === 2) return `${qty(entries[0][1])} ${entries[0][0]} · ${qty(entries[1][1])} ${entries[1][0]}`;
  return `${qty(entries[0][1])} ${entries[0][0]} · ${qty(entries[1][1])} ${entries[1][0]} +${entries.length - 2}`;
}

async function loadSalesProductClientAnalytics(from, to) {
  const [sales, parties, prods, catsList, actRets] = await Promise.all([
    q(db.from('sales').select('id,customer_id,subtotal_usd,discount_usd,total_usd,sale_date,status').gte('sale_date', from).lte('sale_date', to).neq('status', 'anulada')),
    db.from('parties').select('id,name,phone').then(r => r.error ? [] : (r.data || [])),
    db.from('products').select('id,name,sku,unit,category_id,avg_cost_usd,auto_cost_usd,manual_cost_usd,sale_price_usd').then(r => r.error ? q(db.from('products').select('id,name,sku,unit,category_id,avg_cost_usd,manual_cost_usd,sale_price_usd')) : (r.data || [])),
    db.from('product_categories').select('id,name').then(r => r.error ? [] : (r.data || [])),
    db.from('sale_returns').select('id,sale_id,return_date,status').gte('return_date', from).lte('return_date', to).eq('status', 'activa').then(r => r.error ? [] : (r.data || []))
  ]);

  const partyMap = new Map((parties || []).map(p => [Number(p.id), p]));
  const prodMap = new Map((prods || []).map(p => [Number(p.id), p]));
  const catMap = new Map((catsList || []).map(c => [Number(c.id), c.name]));
  const saleMap = new Map((sales || []).map(s => [Number(s.id), s]));

  // Fetch sale_items in chunks of 150
  const saleIds = sales.map(s => s.id);
  const allSaleItems = [];
  for (let i = 0; i < saleIds.length; i += 150) {
    const chunk = saleIds.slice(i, i + 150);
    const part = await q(db.from('sale_items').select('sale_id,product_id,custom_name,quantity,unit_price_usd,unit_cost_usd').in('sale_id', chunk));
    allSaleItems.push(...part);
  }

  // Fetch active return items in the period and parent sales if outside period
  const retIds = (actRets || []).map(r => r.id);
  const retSaleMap = new Map();
  const retById = new Map((actRets || []).map(r => [Number(r.id), r]));
  const missingSaleIds = [...new Set((actRets || []).map(r => r.sale_id).filter(id => id != null && !saleMap.has(Number(id))))];
  if (missingSaleIds.length) {
    for (let i = 0; i < missingSaleIds.length; i += 150) {
      const part = await q(db.from('sales').select('id,customer_id,subtotal_usd,discount_usd,total_usd,sale_date').in('id', missingSaleIds.slice(i, i + 150)));
      part.forEach(s => retSaleMap.set(Number(s.id), s));
    }
  }
  const allRetItems = [];
  for (let i = 0; i < retIds.length; i += 150) {
    const part = await db.from('sale_return_items').select('return_id,product_id,quantity,unit_price_usd,unit_cost_usd,restock').in('return_id', retIds.slice(i, i + 150)).then(r => r.error ? [] : (r.data || []));
    allRetItems.push(...part);
  }

  const byProd = {};
  const byClient = {};
  const byCat = {};

  const getClientMeta = (cid) => {
    const hasC = cid != null && Number(cid) > 0;
    const key = hasC ? 'c_' + Number(cid) : 'c_general';
    const pt = hasC ? partyMap.get(Number(cid)) : null;
    return {
      key,
      customer_id: hasC ? Number(cid) : null,
      name: pt?.name || (hasC ? ('Cliente #' + cid) : 'Cliente general'),
      phone: pt?.phone || ''
    };
  };

  const ensureClient = (cid) => {
    const meta = getClientMeta(cid);
    if (!byClient[meta.key]) {
      byClient[meta.key] = {
        ...meta,
        saleIds: new Set(),
        unitMap: {},
        rev: 0,
        cost: 0,
        facturado: 0,
        products: {}
      };
    }
    return byClient[meta.key];
  };

  // Register every sale under its client (even if a sale had zero items)
  sales.forEach(s => {
    const cl = ensureClient(s.customer_id);
    cl.saleIds.add(Number(s.id));
    cl.facturado += Number(s.total_usd || 0);
  });

  const ensureProd = (pid, customName) => {
    const hasPid = pid != null && Number(pid) > 0;
    const p = hasPid ? prodMap.get(Number(pid)) : null;
    const nm = customName || p?.name || (hasPid ? ('Producto #' + pid) : 'Artículo libre');
    const key = hasPid ? 'p_' + Number(pid) : 'x_' + String(nm).toLowerCase();
    if (!byProd[key]) {
      const catId = p?.category_id != null ? String(p.category_id) : 'none';
      const catName = (p?.category_id != null && catMap.get(Number(p.category_id))) || 'Sin categoría';
      byProd[key] = {
        key,
        product_id: hasPid ? Number(pid) : null,
        name: nm,
        sku: p?.sku || '',
        unit: p?.unit || 'und',
        category_id: catId,
        category: catName,
        qty: 0,
        rev: 0,
        cost: 0,
        saleIds: new Set(),
        clients: {}
      };
    }
    return byProd[key];
  };

  const ensureCat = (catId, catName) => {
    const k = String(catId || 'none');
    if (!byCat[k]) byCat[k] = {id: k, name: catName || 'Sin categoría', prodKeys: new Set(), unitMap: {}, rev: 0, cost: 0};
    return byCat[k];
  };

  const applyLine = ({saleId, customerId, productId, customName, qtyDelta, revDelta, costDelta}) => {
    const pr = ensureProd(productId, customName);
    const cl = ensureClient(customerId);
    const ct = ensureCat(pr.category_id, pr.category);

    pr.qty += qtyDelta;
    pr.rev += revDelta;
    pr.cost += costDelta;
    if (saleId && qtyDelta > 0) pr.saleIds.add(Number(saleId));

    // Product -> Client breakdown
    if (!pr.clients[cl.key]) {
      pr.clients[cl.key] = {key: cl.key, customer_id: cl.customer_id, name: cl.name, phone: cl.phone, qty: 0, rev: 0, cost: 0, saleIds: new Set()};
    }
    const pc = pr.clients[cl.key];
    pc.qty += qtyDelta;
    pc.rev += revDelta;
    pc.cost += costDelta;
    if (saleId && qtyDelta > 0) pc.saleIds.add(Number(saleId));

    // Client totals & Client -> Product breakdown
    cl.rev += revDelta;
    cl.cost += costDelta;
    cl.unitMap[pr.unit] = (cl.unitMap[pr.unit] || 0) + qtyDelta;
    if (!cl.products[pr.key]) {
      cl.products[pr.key] = {key: pr.key, product_id: pr.product_id, name: pr.name, sku: pr.sku, unit: pr.unit, category: pr.category, qty: 0, rev: 0, cost: 0, saleIds: new Set()};
    }
    const cp = cl.products[pr.key];
    cp.qty += qtyDelta;
    cp.rev += revDelta;
    cp.cost += costDelta;
    if (saleId && qtyDelta > 0) cp.saleIds.add(Number(saleId));

    // Category totals
    ct.prodKeys.add(pr.key);
    ct.unitMap[pr.unit] = (ct.unitMap[pr.unit] || 0) + qtyDelta;
    ct.rev += revDelta;
    ct.cost += costDelta;
  };

  allSaleItems.forEach(it => {
    const s = saleMap.get(Number(it.sale_id));
    if (!s) return;
    const ratio = Number(s.subtotal_usd || 0) > 0 ? Math.max(0, 1 - Number(s.discount_usd || 0) / Number(s.subtotal_usd || 1)) : 1;
    const p = it.product_id != null ? prodMap.get(Number(it.product_id)) : null;
    const qn = Number(it.quantity || 0);
    if (!(qn > 0)) return;
    const rev = qn * Number(it.unit_price_usd || 0) * ratio;
    const ucost = Number(it.unit_cost_usd ?? p?.auto_cost_usd ?? p?.avg_cost_usd ?? p?.manual_cost_usd ?? 0);
    const cost = qn * ucost;
    applyLine({
      saleId: s.id,
      customerId: s.customer_id,
      productId: it.product_id,
      customName: it.custom_name,
      qtyDelta: qn,
      revDelta: rev,
      costDelta: cost
    });
  });

  // Deduct active returns in the period (exact match with reporte_resumen)
  allRetItems.forEach(ri => {
    const ret = retById.get(Number(ri.return_id));
    const s = ret ? (saleMap.get(Number(ret.sale_id)) || retSaleMap.get(Number(ret.sale_id))) : null;
    const qn = Number(ri.quantity || 0);
    if (!(qn > 0)) return;
    const rev = qn * Number(ri.unit_price_usd || 0);
    const cost = ri.restock ? (qn * Number(ri.unit_cost_usd || 0)) : 0;
    applyLine({
      saleId: null,
      customerId: s ? s.customer_id : null,
      productId: ri.product_id,
      customName: null,
      qtyDelta: -qn,
      revDelta: -rev,
      costDelta: -cost
    });
  });

  const r2n = (n) => Math.round(Number(n || 0) * 100) / 100;
  const r3n = (n) => Math.round(Number(n || 0) * 1000) / 1000;
  const r4n = (n) => Math.round(Number(n || 0) * 10000) / 10000;

  const productsArr = Object.values(byProd)
    .filter(p => Math.abs(p.qty) > 0.0004 || Math.abs(p.rev) > 0.005)
    .map(p => {
      const qv = r3n(p.qty), rv = r2n(p.rev), cs = r2n(p.cost), gn = r2n(rv - cs);
      const clientsList = Object.values(p.clients)
        .filter(c => Math.abs(c.qty) > 0.0004 || Math.abs(c.rev) > 0.005)
        .map(c => {
          const cq = r3n(c.qty), cr = r2n(c.rev), cc = r2n(c.cost), cg = r2n(cr - cc);
          return {
            key: c.key, customer_id: c.customer_id, name: c.name, phone: c.phone,
            salesCount: c.saleIds.size,
            qty: cq, rev: cr, cost: cc, gain: cg,
            avgPrice: cq > 0 ? r4n(cr / cq) : 0,
            margin: cr > 0.005 ? Math.round((cg / cr) * 1000) / 10 : 0
          };
        })
        .sort((a, b) => b.qty - a.qty || b.rev - a.rev);
      return {
        key: p.key, product_id: p.product_id, name: p.name, sku: p.sku, unit: p.unit,
        category_id: p.category_id, category: p.category,
        salesCount: p.saleIds.size,
        qty: qv, rev: rv, cost: cs, gain: gn,
        avgPrice: qv > 0 ? r4n(rv / qv) : 0,
        avgCost: qv > 0 ? r4n(cs / qv) : 0,
        margin: rv > 0.005 ? Math.round((gn / rv) * 1000) / 10 : 0,
        clients: clientsList
      };
    })
    .sort((a, b) => b.gain - a.gain || b.rev - a.rev);

  const clientsArr = Object.values(byClient)
    .filter(c => c.saleIds.size > 0 || Math.abs(c.rev) > 0.005)
    .map(c => {
      const rv = r2n(c.rev), cs = r2n(c.cost), gn = r2n(rv - cs);
      const prodsList = Object.values(c.products)
        .filter(p => Math.abs(p.qty) > 0.0004 || Math.abs(p.rev) > 0.005)
        .map(p => {
          const pq = r3n(p.qty), pr = r2n(p.rev), pc = r2n(p.cost), pg = r2n(pr - pc);
          return {
            key: p.key, product_id: p.product_id, name: p.name, sku: p.sku, unit: p.unit, category: p.category,
            salesCount: p.saleIds.size,
            qty: pq, rev: pr, cost: pc, gain: pg,
            avgPrice: pq > 0 ? r4n(pr / pq) : 0,
            avgCost: pq > 0 ? r4n(pc / pq) : 0,
            margin: pr > 0.005 ? Math.round((pg / pr) * 1000) / 10 : 0
          };
        })
        .sort((a, b) => b.rev - a.rev || b.qty - a.qty);
      return {
        key: c.key, customer_id: c.customer_id, name: c.name, phone: c.phone,
        salesCount: c.saleIds.size,
        unitMap: c.unitMap,
        unitSummary: formatUnitSummary(c.unitMap),
        facturado: r2n(c.facturado),
        rev: rv, cost: cs, gain: gn,
        margin: rv > 0.005 ? Math.round((gn / rv) * 1000) / 10 : 0,
        products: prodsList
      };
    })
    .sort((a, b) => b.rev - a.rev || b.gain - a.gain);

  const catsArr = Object.values(byCat)
    .filter(ct => Math.abs(ct.rev) > 0.005 || ct.prodKeys.size > 0)
    .map(ct => {
      const rv = r2n(ct.rev), cs = r2n(ct.cost), gn = r2n(rv - cs);
      return {
        id: ct.id, name: ct.name,
        prodCount: ct.prodKeys.size,
        unitSummary: formatUnitSummary(ct.unitMap),
        rev: rv, cost: cs, gain: gn,
        margin: rv > 0.005 ? Math.round((gn / rv) * 1000) / 10 : 0
      };
    })
    .sort((a, b) => b.rev - a.rev);

  const totUnitMap = {};
  productsArr.forEach(p => { totUnitMap[p.unit] = (totUnitMap[p.unit] || 0) + p.qty; });
  const totRev = r2n(productsArr.reduce((s, p) => s + p.rev, 0));
  const totCost = r2n(productsArr.reduce((s, p) => s + p.cost, 0));
  const totGain = r2n(totRev - totCost);
  const totMargin = totRev > 0.005 ? Math.round((totGain / totRev) * 1000) / 10 : 0;

  return {
    products: productsArr,
    clients: clientsArr,
    cats: catsArr,
    tot: {
      rev: totRev,
      cost: totCost,
      gain: totGain,
      margin: totMargin,
      salesCount: sales.length,
      prodCount: productsArr.length,
      clientCount: clientsArr.length,
      unitSummary: formatUnitSummary(totUnitMap),
      returnsCount: (actRets || []).length
    }
  };
}

async function shareFullReportWhatsApp(from, to) {
  const [r, histBs, accs, stock, set, loans] = await Promise.all([
    q(db.rpc('reporte_resumen', {p_from: from, p_to: to})),
    calcHistoricalBs(from, to),
    q(db.from('cuentas_saldo').select('name,balance,currency').eq('active', true).order('id')),
    q(db.from('stock_actual').select('valor_usd')),
    q(db.from('settings').select('business_name,business_phone').eq('id', 1).single()).catch(() => ({})),
    loadLoansBalances()
  ]);
  const sueldos = Number(r.sueldos || 0), showSueldos = sueldos > 0.005 || (typeof hasMod === 'function' && hasMod('payroll'));
  const bruta = r.ingresos - r.costo_ventas, neta = bruta - r.gastos - sueldos, mb = r.ingresos > 0 ? bruta / r.ingresos * 100 : 0;
  const cajaUsdReal = accs.filter(a => a.currency === 'USD').reduce((s, a) => s + Number(a.balance || 0), 0);
  const cajaVesReal = accs.filter(a => a.currency !== 'USD').reduce((s, a) => s + Number(a.balance || 0), 0);
  const cajaVesInUsd = S.rate ? cajaVesReal / S.rate : 0;
  const caja = cajaUsdReal + cajaVesInUsd;
  const inv = stock.reduce((a, x) => a + +x.valor_usd, 0);
  const posUsd = Math.max(0, cajaUsdReal), posVesUsd = Math.max(0, cajaVesInUsd), posTot = posUsd + posVesUsd;
  const pctUsd = posTot > 0 ? Math.round(posUsd / posTot * 100) : 0, pctVes = posTot > 0 ? 100 - pctUsd : 0;
  const U = (n) => fmtCur(n);
  const lines = [
    `*ESTADO DE RESULTADOS — ${String(set?.business_name || 'Mi negocio').toUpperCase()}*`,
    `Período: ${dmy(from)} al ${dmy(to)}${S.rate ? ' | Tasa hoy: ' + fmt(S.rate, 4) + ' ' + secSym() + '/' + curLabel() : ''}`,
    '',
    `• Ingresos (sin IVA): ${U(r.ingresos)}${histBs.ok ? ` (${fmt(histBs.ingresosBs)} Bs hist.)` : ''}`,
    `• Costo vendido: -${U(r.costo_ventas)}`,
    `• Utilidad bruta: ${U(bruta)} (${fmt(mb, 0)}%)`,
    `• Gastos: -${U(r.gastos)}`,
    showSueldos ? `• Sueldos / Nómina: -${U(sueldos)}` : '',
    `*• Utilidad neta: ${U(neta)}*${histBs.ok ? ` (${fmt(histBs.netaBs)} Bs hist.)` : ''}`,
    '',
    '*POSICIÓN HOY*',
    S.bimoneda !== false ? `• En ${curLabel()}: ${fmtCur(cajaUsdReal)} | En ${secSym()}: ${fmtSec(cajaVesReal)} (${pctUsd}% ${curLabel()} / ${pctVes}% ${secSym()})` : `• En caja/bancos: ${fmtCur(caja)}`,
    `• Inventario: ${U(inv)} | Por cobrar: ${U(r.por_cobrar)} | Por pagar: ${U(r.por_pagar)}`,
    loans.loansPayUsd > 0.01 ? `• Préstamos por pagar: -${U(loans.loansPayUsd)}` : '',
    loans.loansRecUsd > 0.01 ? `• Préstamos por cobrar: ${U(loans.loansRecUsd)}` : '',
    `• Capital del negocio: ${U(caja + inv + r.por_cobrar + loans.loansRecUsd - r.por_pagar - loans.loansPayUsd)}`
  ];
  window.open(`https://wa.me/${waDigits(set?.business_phone || '')}?text=${encodeURIComponent(lines.filter(Boolean).join('\n'))}`, '_blank');
}

async function exportFullReportXlsx(from, to) {
  const [r, accs, stock, set, loans, salesRows, expRows, cxcRows] = await Promise.all([
    q(db.rpc('reporte_resumen', {p_from: from, p_to: to})),
    q(db.from('cuentas_saldo').select('name,balance,currency').eq('active', true).order('id')),
    q(db.from('stock_actual').select('valor_usd')),
    q(db.from('settings').select('business_name').eq('id', 1).single()).catch(() => ({})),
    loadLoansBalances(),
    q(db.from('ventas_resumen').select('id,sale_date,doc_type,status,customer,total_usd,exchange_rate,paid_usd,due_date').gte('sale_date', from).lte('sale_date', to).order('id')),
    q(db.from('expenses').select('expense_date,description,amount,currency,amount_usd,status,expense_types(name),accounts(name)').gte('expense_date', from).lte('expense_date', to).neq('status', 'anulado').order('expense_date')),
    q(db.from('ventas_resumen').select('id,sale_date,due_date,customer,total_usd,paid_usd').eq('status', 'pendiente').order('sale_date'))
  ]);
  const sueldos = Number(r.sueldos || 0), showSueldos = sueldos > 0.005 || (typeof hasMod === 'function' && hasMod('payroll'));
  const bruta = r.ingresos - r.costo_ventas, neta = bruta - r.gastos - sueldos;
  const cajaUsdReal = accs.filter(a => a.currency === 'USD').reduce((s, a) => s + Number(a.balance || 0), 0);
  const cajaVesReal = accs.filter(a => a.currency !== 'USD').reduce((s, a) => s + Number(a.balance || 0), 0);
  const caja = cajaUsdReal + (S.rate ? cajaVesReal / S.rate : 0);
  const inv = stock.reduce((a, x) => a + +x.valor_usd, 0);
  const cc = curCode(), sc = secSym();
  const resumenRows = [
    ['ESTADO DE RESULTADOS Y POSICIÓN', set?.business_name || 'Mi negocio'],
    ['Período', `${from} al ${to}`],
    ['Tasa actual', S.bimoneda !== false && S.rate ? Number(S.rate) : 'Moneda única'],
    [],
    ['Concepto', `Monto (${cc})`],
    ['Ingresos por ventas (sin IVA)', Number(r.ingresos || 0)],
    ['Costo de lo vendido', Number(r.costo_ventas || 0)],
    ['Utilidad bruta', Number(bruta || 0)],
    ['Gastos operativos', Number(r.gastos || 0)],
    ...(showSueldos ? [['Sueldos / Nómina', Number(sueldos || 0)]] : []),
    ['Utilidad neta', Number(neta || 0)],
    ['IVA cobrado', Number(r.iva || 0)],
    ['Compras del período', Number(r.compras || 0)],
    [],
    ['POSICIÓN HOY', `Monto (${cc})`],
    ['Dinero en cuentas', Number(caja || 0)],
    ['Inventario (a costo)', Number(inv || 0)],
    ['Por cobrar a clientes', Number(r.por_cobrar || 0)],
    ...(loans.loansRecUsd > 0.01 ? [['Préstamos otorgados (por cobrar)', Number(loans.loansRecUsd)]] : []),
    ['Por pagar a proveedores', -Number(r.por_pagar || 0)],
    ...(loans.loansPayUsd > 0.01 ? [['Préstamos bancarios / por pagar', -Number(loans.loansPayUsd)]] : []),
    ['Capital del negocio', Number(caja + inv + r.por_cobrar + loans.loansRecUsd - r.por_pagar - loans.loansPayUsd)]
  ];
  const ventasSheet = [
    ['Nro', 'Fecha', 'Documento', 'Estado', 'Cliente', `Total ${cc}`, 'Tasa', `Total ${sc} Hist.`, `Pagado ${cc}`, `Pendiente ${cc}`],
    ...salesRows.map(x => {
      const tot = Number(x.total_usd || 0), pd = Number(x.paid_usd || 0), rt = Number(x.exchange_rate || 0);
      return [x.id, x.sale_date, x.doc_type, x.status, x.customer || 'Cliente general', tot, rt, Math.round(tot * rt * 100) / 100, pd, Math.max(0, Math.round((tot - pd) * 100) / 100)];
    })
  ];
  const prodsSheet = [
    ['Producto', `Ingreso ${cc}`, `Utilidad ${cc}`, 'Margen %'],
    ...(r.top_productos || []).map(x => {
      const ing = Number(x.ingreso || 0), ut = Number(x.utilidad || 0);
      return [x.name || '', Math.round(ing * 100) / 100, Math.round(ut * 100) / 100, ing > 0 ? Math.round((ut / ing) * 1000) / 10 : 0];
    })
  ];
  const gastosSheet = [
    ['Fecha', 'Tipo', 'Descripción', 'Cuenta', 'Moneda', 'Monto original', `Monto ${cc}`],
    ...expRows.map(e => [e.expense_date, e.expense_types?.name || 'General', e.description || '', e.accounts?.name || '', e.currency || cc, Number(e.amount || 0), Number(e.amount_usd || 0)])
  ];
  const cxcSheet = [
    ['Venta #', 'Fecha', 'Vence', 'Cliente', `Total ${cc}`, `Pagado ${cc}`, `Por cobrar ${cc}`],
    ...cxcRows.map(x => [x.id, x.sale_date, x.due_date || '', x.customer || 'Cliente general', Number(x.total_usd || 0), Number(x.paid_usd || 0), Math.max(0, Math.round((Number(x.total_usd || 0) - Number(x.paid_usd || 0)) * 100) / 100)])
  ];
  await exportExcelSheets(`reporte_${from}_${to}.xlsx`, [
    {name: 'Resumen', rows: resumenRows},
    {name: 'Ventas', rows: ventasSheet},
    {name: 'Productos', rows: prodsSheet},
    {name: 'Gastos', rows: gastosSheet},
    {name: 'Por cobrar', rows: cxcSheet}
  ]);
}

async function exportVentasCsv(from, to) {
  const rows = await q(db.from('ventas_resumen').select('id,sale_date,doc_type,status,customer,total_usd,exchange_rate,paid_usd').gte('sale_date', from).lte('sale_date', to).order('id'));
  const csv = [`Nro,Fecha,Documento,Estado,Cliente,Total ${curCode()},Tasa,Total ${secSym()} Historico,Pagado ${curCode()}`, ...rows.map(x => [x.id, x.sale_date, x.doc_type, x.status, '"' + (x.customer || 'Cliente general').replace(/"/g, '""') + '"', x.total_usd, x.exchange_rate, (x.total_usd * x.exchange_rate).toFixed(2), x.paid_usd].join(','))].join('\n');
  downloadBlob(new Blob(['\ufeff' + csv], {type: 'text/csv;charset=utf-8'}), `ventas_${from}_${to}.csv`);
}

async function exportProductosCsv(from, to, preList = null) {
  const list = Array.isArray(preList) && preList.length && preList[0].unit !== undefined
    ? preList
    : (await loadSalesProductClientAnalytics(from, to)).products;
  if (!list.length) return toast('No hay productos vendidos en este período', true);
  const cc = curCode();
  const q2 = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const totRev = list.reduce((s, x) => s + Number(x.rev || 0), 0);
  const totCost = list.reduce((s, x) => s + Number(x.cost || 0), 0);
  const totGain = totRev - totCost;
  const totMg = totRev > 0.005 ? (totGain / totRev * 100) : 0;
  const csv = [
    `Producto,Categoría,Cantidad,Unidad,Precio prom. ${cc},Costo prom. ${cc},Venta ${cc},Costo ${cc},Ganancia ${cc},% Ganancia`,
    ...list.map(x => [
      q2(x.name), q2(x.category || ''), Number(x.qty || 0), q2(x.unit || 'und'),
      Number(x.avgPrice || 0).toFixed(4), Number(x.avgCost || 0).toFixed(4),
      Number(x.rev || 0).toFixed(2), Number(x.cost || 0).toFixed(2),
      Number(x.gain || 0).toFixed(2), Number(x.margin || 0).toFixed(1)
    ].join(',')),
    [q2(`TOTAL (${list.length} productos)`), '""', '', '""', '', '', totRev.toFixed(2), totCost.toFixed(2), totGain.toFixed(2), totMg.toFixed(1)].join(',')
  ].join('\n');
  downloadBlob(new Blob(['\ufeff' + csv], {type: 'text/csv;charset=utf-8'}), `rentabilidad_productos_${from}_${to}.csv`);
}

// ---------- Vistas individuales de reportes ----------
async function viewRepResultados() {
  const [from, to] = rpRange();
  const [r, histBs] = await Promise.all([
    q(db.rpc('reporte_resumen', {p_from: from, p_to: to})),
    calcHistoricalBs(from, to)
  ]);
  const sueldos = Number(r.sueldos || 0), showSueldos = sueldos > 0.005 || (typeof hasMod === 'function' && hasMod('payroll'));
  const bruta = r.ingresos - r.costo_ventas, neta = bruta - r.gastos - sueldos, mb = r.ingresos > 0 ? bruta / r.ingresos * 100 : 0;
  const mn = r.ingresos > 0 ? neta / r.ingresos * 100 : 0;
  const U = (n) => fmtCur(n), sg = (n) => n >= 0 ? 'pos' : 'neg';
  const LB = (a, usdStr, bsVal, c = '') => `<div class="rl ${c}"><span>${a}</span><b>${usdStr}${histBs.ok ? `<small class="mut" style="display:block;font-weight:600">${fmt(bsVal)} Bs hist.</small>` : ''}</b></div>`;

  $('#view').innerHTML = `${rpPeriodBarHtml(from, to)}
  <div class="stats">
    <div class="stat"><span>Ventas (sin IVA)</span><b>${U(r.ingresos)}</b><span>${r.num_ventas} ${r.num_ventas === 1 ? 'venta' : 'ventas'}</span></div>
    <div class="stat ${neta < 0 ? 'bad' : ''}"><span>Utilidad neta</span><b class="${sg(neta)}">${U(neta)}</b><span>Margen neto ${fmt(mn, 0)}%</span></div>
  </div>
  <div class="card">
    <div class="title-row" style="margin-bottom:.35rem">
      <h2 style="margin:0">Resultado del período</h2>
      <small class="mut">${dmy(from)} – ${dmy(to)}</small>
    </div>
    ${LB('Ingresos por ventas (sin IVA)', U(r.ingresos), histBs.ingresosBs)}
    ${LB('Costo de lo vendido', '-' + U(r.costo_ventas), -histBs.costoBs)}
    ${LB('Utilidad bruta', U(bruta) + ' (' + fmt(mb, 0) + '%)', histBs.brutaBs, sg(bruta))}
    ${LB('Gastos operativos', '-' + U(r.gastos), -histBs.gastosBs)}
    ${showSueldos ? LB('Sueldos / Nómina', '-' + U(sueldos), -histBs.sueldosBs) : ''}
    ${LB('Utilidad neta', U(neta), histBs.netaBs, 'tot ' + sg(neta))}
    <p class="mut" style="margin-bottom:0">Ticket promedio: <b>${U(r.num_ventas ? r.ingresos / r.num_ventas : 0)}</b><br>
      IVA cobrado (no es ganancia): ${U(r.iva)} | Compras del período: ${U(r.compras)}
      ${histBs.ok ? '<br><small>Los <b>Bs hist.</b> usan la tasa exacta del día de cada operación (no cambian si sube el dólar mañana).</small>' : ''}</p>
  </div>
  <div class="row">
    <button type="button" class="btn" id="rpResXlsx">Exportar Excel (.xlsx)</button>
    <button type="button" class="btn ghost" id="rpResWa" data-nodelay="1">Compartir WhatsApp</button>
  </div>`;
  bindRpPeriodBar();
  $('#rpResXlsx').onclick = () => run(() => exportFullReportXlsx(from, to));
  $('#rpResWa').onclick = () => run(() => shareFullReportWhatsApp(from, to));
}

async function viewRepCobranza() {
  const [from, to] = rpRange();
  const c = await loadCobranzaData(from, to);
  const U = (n) => fmtCur(n);

  $('#view').innerHTML = `${rpPeriodBarHtml(from, to)}
  <div class="stats">
    <div class="stat"><span>Vendido (período)</span><b>${U(c.vendidoPerUsd)}</b><span>${dmy(from)} – ${dmy(to)}</span></div>
    <div class="stat"><span>Cobro efectivo</span><b class="pos">${U(c.cobrosPerUsd)}</b><span>Efectividad: ${c.pctEfectividad}%</span></div>
  </div>
  <div class="card">
    <h2>Ventas vs. Cobranza efectiva</h2>
    ${repRow('Vendido en el período (total)', U(c.vendidoPerUsd))}
    ${repRow(`Ya cobrado de estas ventas${c.vendidoPerUsd > 0.01 ? ` (${c.pctCobroMismo}%)` : ''}`, U(c.cobroMismoPerUsd), c.cobroMismoPerUsd > 0.01 ? 'pos' : '')}
    ${repRow('Quedó a crédito de este período', U(c.creditoGenPerUsd), c.creditoGenPerUsd > 0.01 ? 'neg' : '')}
    ${c.cobroPrevPerUsd > 0.01 ? repRow('Cobrado de fechas anteriores', '+' + U(c.cobroPrevPerUsd), 'pos') : ''}
    ${repRow('Total cobrado efectivo en el período', U(c.cobrosPerUsd), 'tot ' + (c.cobrosPerUsd > 0.01 ? 'pos' : ''))}
    ${c.vendidoPerUsd > 0.01 ? `<div class="bar w" style="margin:.45rem 0 .25rem"><i style="width:${c.pctCobroMismo}%"></i></div>` : ''}
    <p class="mut" style="margin:.35rem 0 0;font-size:.84rem">
      ${c.vendidoPerUsd > 0.01
        ? `Efectividad de cobro del período: <b>${c.pctEfectividad}%</b> (${c.pctCobroMismo}% de las ventas de este período ya entró a tus cuentas${c.cobroPrevPerUsd > 0.01 ? ` más ${U(c.cobroPrevPerUsd)} recuperados de fechas anteriores` : ''}).`
        : (c.cobroPrevPerUsd > 0.01 ? 'Todo el ingreso efectivo del período corresponde a cobranza de ventas de fechas anteriores.' : 'Sin ventas ni cobros registrados en este período.')}
      ${c.cobradoDespuesUsd > 0.01 ? `<br>De lo fiado en este período, ya cobraste <b>${U(c.cobradoDespuesUsd)}</b> en fechas posteriores y aún quedan <b>${U(c.creditoPendHoyUsd)}</b> pendientes hoy.` : ''}
    </p>
  </div>
  ${c.creditoPendHoyUsd > 0.01 ? '<div class="row"><button type="button" class="btn ghost" id="rpGoCxc" data-nodelay="1">Ver cuentas por cobrar &rsaquo;</button></div>' : ''}`;
  bindRpPeriodBar();
  if ($('#rpGoCxc')) $('#rpGoCxc').onclick = () => { SUB.ven = 'cobrar'; go('ventas'); };
}

async function viewRepMetodos() {
  const [from, to] = rpRange();
  const c = await loadCobranzaData(from, to);
  const U = (n) => fmtCur(n);

  $('#view').innerHTML = `${rpPeriodBarHtml(from, to)}
  <div class="card">
    <div class="title-row" style="margin-bottom:.35rem">
      <h2 style="margin:0">Cobros del período por método</h2>
      <small class="mut">${dmy(from)} – ${dmy(to)}</small>
    </div>
    ${c.byMethod.length ? c.byMethod.map(m => repBar(
      `${m.name} (${m.count})`,
      m.usd, c.maxMet,
      U(m.usd) + (m.origVes ? ` · ${fmt(m.origVes)} Bs` : '')
    )).join('') + repRow('Total cobrado en el período', U(c.cobrosPerUsd), 'tot') : '<p class="mut">Sin cobros de ventas registrados en este período.</p>'}
  </div>`;
  bindRpPeriodBar();
}

async function viewRepDinero() {
  const accs = await q(db.from('cuentas_saldo').select('name,balance,currency').eq('active', true).order('id'));
  const cajaUsdReal = accs.filter(a => a.currency === 'USD').reduce((s, a) => s + Number(a.balance || 0), 0);
  const cajaVesReal = accs.filter(a => a.currency !== 'USD').reduce((s, a) => s + Number(a.balance || 0), 0);
  const cajaVesInUsd = S.rate ? cajaVesReal / S.rate : 0;
  const caja = cajaUsdReal + cajaVesInUsd;
  const posUsd = Math.max(0, cajaUsdReal), posVesUsd = Math.max(0, cajaVesInUsd), posTot = posUsd + posVesUsd;
  const pctUsd = posTot > 0 ? Math.round(posUsd / posTot * 100) : 0, pctVes = posTot > 0 ? 100 - pctUsd : 0;
  const loss5 = posVesUsd > 0 ? posVesUsd - (posVesUsd / 1.05) : 0;
  const loss10 = posVesUsd > 0 ? posVesUsd - (posVesUsd / 1.10) : 0;
  const U = (n) => fmtCur(n);

  $('#view').innerHTML = `
  <div class="card">
    <h2>Dinero disponible${S.bimoneda !== false ? ' y exposición cambiaria' : ''}</h2>
    ${repRow('Total consolidado hoy', U(caja), 'tot')}
    ${S.bimoneda !== false ? `${repRow(`En cuentas ${esc(curLabel())} (protegido)`, fmtCur(cajaUsdReal))}
    ${repRow(`En cuentas ${esc(secSym())} (expuesto)`, fmtSec(cajaVesReal) + (S.rate ? ` (≈ ${fmtCur(cajaVesInUsd)} hoy)` : ''))}
    ${posTot > 0 ? `<div class="fx-bar" title="${pctUsd}% ${esc(curLabel())} / ${pctVes}% ${esc(secSym())}"><i style="width:${pctUsd}%"></i></div>
      <div class="title-row" style="margin:.25rem 0 .6rem"><small class="pos"><b>${pctUsd}% en ${esc(curLabel())}</b></small><small class="${pctVes >= 50 ? 'warn' : 'mut'}"><b>${pctVes}% en ${esc(secSym())}</b></small></div>` : ''}` : ''}
    ${loss10 > 0.5 ? `<p class="mut" style="margin:0 0 .6rem">Si la tasa sube <b>+5%</b> tus Bs pierden <b>${U(loss5)}</b> de poder de compra; si sube <b>+10%</b> pierden <b>${U(loss10)}</b>.</p>` : ''}
    ${accs.map(a => repRow(esc(a.name), money(a.balance, a.currency))).join('') || '<p class="mut">No hay cuentas activas.</p>'}
  </div>
  <div class="row"><button type="button" class="btn ghost" id="rpGoAccs" data-nodelay="1">Administrar cuentas &rsaquo;</button></div>`;
  $('#rpGoAccs').onclick = () => { SUB.fin = 'cuentas'; go('finanzas'); };
}

async function viewRepFlujo() {
  const [from, to] = rpRange();
  const mv = await q(db.from('account_movements').select('kind,amount,accounts(name,currency)').gte('created_at', from + 'T00:00:00-04:00').lte('created_at', to + 'T23:59:59-04:00'));
  const MV = {cobro: 'Cobros', anulacion: 'Anulaciones', pago: 'Pagos de compras', gasto: 'Gastos', transferencia: 'Transferencias', ajuste: 'Ajustes', aporte: 'Aportes de capital', retiro: 'Retiros del dueño', nomina: 'Nómina', adelanto: 'Adelantos', reembolso: 'Reembolsos', prestamo: 'Préstamos'};
  const mvA = {};
  mv.forEach(m => {
    const n = m.accounts?.name || '?', a = mvA[n] || (mvA[n] = {cur: m.accounts?.currency, k: {}, net: 0}), k = MV[m.kind] || m.kind;
    a.k[k] = (a.k[k] || 0) + +m.amount; a.net += +m.amount;
  });
  const sg = (n) => n >= 0 ? 'pos' : 'neg';

  $('#view').innerHTML = `${rpPeriodBarHtml(from, to)}
  <div class="card">
    <div class="title-row" style="margin-bottom:.35rem">
      <h2 style="margin:0">Movimiento de caja del período</h2>
      <small class="mut">${dmy(from)} – ${dmy(to)}</small>
    </div>
    ${Object.entries(mvA).map(([n, a]) => `<div class="mvb"><b>${esc(n)}</b>${Object.entries(a.k).map(([k, v]) => repRow(k, (v >= 0 ? '+' : '') + money(v, a.cur))).join('')}${repRow('Variación', money(a.net, a.cur), 'tot ' + sg(a.net))}</div>`).join('') || '<p class="mut">Sin movimientos de dinero en este período.</p>'}
  </div>`;
  bindRpPeriodBar();
}

async function viewRepPosicion() {
  const [from, to] = rpRange();
  const [r, accs, stock, loans] = await Promise.all([
    q(db.rpc('reporte_resumen', {p_from: from, p_to: to})),
    q(db.from('cuentas_saldo').select('balance,currency').eq('active', true)),
    q(db.from('stock_actual').select('valor_usd')),
    loadLoansBalances()
  ]);
  const cajaUsdReal = accs.filter(a => a.currency === 'USD').reduce((s, a) => s + Number(a.balance || 0), 0);
  const cajaVesReal = accs.filter(a => a.currency !== 'USD').reduce((s, a) => s + Number(a.balance || 0), 0);
  const caja = cajaUsdReal + (S.rate ? cajaVesReal / S.rate : 0);
  const inv = stock.reduce((a, x) => a + +x.valor_usd, 0);
  const cap = caja + inv + r.por_cobrar + loans.loansRecUsd - r.por_pagar - loans.loansPayUsd;
  const U = (n) => fmtCur(n), sg = (n) => n >= 0 ? 'pos' : 'neg';
  const showBs = S.bimoneda !== false && Number(S.rate || 0) > 0;

  $('#view').innerHTML = `
  <div class="stats">
    <div class="stat"><span>Activos totales</span><b>${U(caja + inv + r.por_cobrar + loans.loansRecUsd)}</b><span>Caja + inventario + por cobrar</span></div>
    <div class="stat ${cap < 0 ? 'bad' : ''}"><span>Capital del negocio</span><b class="${sg(cap)}">${U(cap)}</b><span>${showBs ? fmtSec(cap * S.rate) : 'Patrimonio neto hoy'}</span></div>
  </div>
  <div class="card">
    <h2>Posición del negocio (hoy)</h2>
    ${repRow('Dinero en cuentas', U(caja))}
    ${repRow('Inventario (a costo)', U(inv))}
    ${repRow('Por cobrar a clientes', U(r.por_cobrar))}
    ${loans.loansRecUsd > 0.01 ? repRow('Préstamos otorgados (por cobrar)', U(loans.loansRecUsd)) : ''}
    ${repRow('Por pagar a proveedores', '-' + U(r.por_pagar))}
    ${loans.loansPayUsd > 0.01 ? repRow('Préstamos bancarios / por pagar', '-' + U(loans.loansPayUsd)) : ''}
    ${repRow('Capital del negocio', U(cap), 'tot ' + sg(cap))}
  </div>
  <div class="row">
    <button type="button" class="btn ghost" id="rpPosWa" data-nodelay="1">Compartir WhatsApp</button>
    <button type="button" class="btn ghost" id="rpPosXlsx">Exportar Excel (.xlsx)</button>
  </div>`;
  $('#rpPosWa').onclick = () => run(() => shareFullReportWhatsApp(from, to));
  $('#rpPosXlsx').onclick = () => run(() => exportFullReportXlsx(from, to));
}

async function viewRepGastos() {
  const [from, to] = rpRange();
  const r = await q(db.rpc('reporte_resumen', {p_from: from, p_to: to}));
  const list = r.gastos_por_tipo || [];
  const maxG = Math.max(0, ...list.map(x => +x.total));
  const fijos = list.filter(x => x.fijo).reduce((a, x) => a + +x.total, 0);
  const vars = list.filter(x => !x.fijo).reduce((a, x) => a + +x.total, 0);
  const bruta = r.ingresos - r.costo_ventas, mb = r.ingresos > 0 ? bruta / r.ingresos * 100 : 0;
  const pe = mb > 0 && fijos > 0 ? fijos / (mb / 100) : 0;
  const U = (n) => fmtCur(n);

  $('#view').innerHTML = `${rpPeriodBarHtml(from, to)}
  <div class="stats">
    <div class="stat bad"><span>Total gastos</span><b>${U(r.gastos)}</b><span>${dmy(from)} – ${dmy(to)}</span></div>
    <div class="stat"><span>Fijos vs. Variables</span><b>${U(fijos)}</b><span>Variables: ${U(vars)}</span></div>
  </div>
  <div class="card">
    <h2>Gastos por tipo</h2>
    ${list.map(x => repBar(x.tipo + (x.fijo ? ' (fijo)' : ''), +x.total, maxG, U(+x.total))).join('') || '<p class="mut">Sin gastos en este período.</p>'}
    ${pe ? `<p class="mut" style="margin-bottom:0">Equilibrio del período (gastos fijos pagados): necesitas vender unos <b>${U(pe)}</b> con tu margen de ${fmt(mb, 0)}%.</p>` : ''}
  </div>
  <div class="row">
    <button type="button" class="btn ghost" id="rpGGoEq" data-nodelay="1">Ir a Libro de equilibrio &rsaquo;</button>
    <button type="button" class="btn ghost" id="rpGGoFin" data-nodelay="1">Ver gastos en Finanzas &rsaquo;</button>
  </div>`;
  bindRpPeriodBar();
  $('#rpGGoEq').onclick = () => { SUB.rep = 'equilibrio'; render(); };
  $('#rpGGoFin').onclick = () => { SUB.fin = 'gastos'; go('finanzas'); };
}

const RP_PR = {q: '', cat: 'all', sort: 'gain'};
const RP_CL = {q: '', sort: 'rev'};
const RP_PD = {qProd: '', qMat: '', sortProd: 'cost', sortMat: 'cost'};

async function viewRepProductos() {
  const [from, to] = rpRange();
  const [data, set] = await Promise.all([
    loadSalesProductClientAnalytics(from, to),
    q(db.from('settings').select('business_name,business_phone').eq('id', 1).single()).catch(() => ({}))
  ]);
  const {products, cats, tot} = data;
  const U = (n) => fmtCur(n);
  const sg = (n) => n >= 0 ? 'pos' : 'neg';
  const showBs = S.bimoneda !== false && Number(S.rate || 0) > 0;
  const maxCat = Math.max(0, ...cats.map(x => x.rev));

  if (RP_PR.cat !== 'all' && !cats.some(c => c.id === RP_PR.cat)) RP_PR.cat = 'all';

  $('#view').innerHTML = `${rpPeriodBarHtml(from, to)}
  <div class="stats">
    <div class="stat"><span>Vendido (sin IVA)</span><b>${U(tot.rev)}</b><span>${tot.prodCount} ${tot.prodCount === 1 ? 'producto' : 'productos'} · ${esc(tot.unitSummary)}</span></div>
    <div class="stat"><span>Costo vendido</span><b>${U(tot.cost)}</b><span>${dmy(from)} – ${dmy(to)}</span></div>
    <div class="stat ${tot.gain < 0 ? 'bad' : ''}"><span>Ganancia bruta</span><b class="${sg(tot.gain)}">${U(tot.gain)}</b><span>Margen prom. ${fmt(tot.margin, 1)}%${showBs ? ' · ' + fmtSec(tot.gain * S.rate) : ''}</span></div>
  </div>

  <div class="card stack" style="gap:.6rem">
    <div class="title-row">
      <div>
        <h2 style="margin:0">Rentabilidad por producto</h2>
        <small class="mut">Toca cualquier producto para ver qué clientes lo compraron y cuántas unidades llevó cada uno.</small>
      </div>
      <button type="button" class="lnk" id="rpPrGoCl" data-nodelay="1" style="font-size:.82rem;white-space:nowrap">Ver por cliente &rsaquo;</button>
    </div>
    ${products.length ? `
      <input id="rpPrQ" type="search" placeholder="Buscar producto, categoría o cliente..." value="${esc(RP_PR.q)}" style="margin:0">
      ${cats.length > 1 ? `<div class="chips" id="rpPrCat">
        <button type="button" data-cat="all" class="${RP_PR.cat === 'all' ? 'on' : ''}">Todas (${products.length})</button>
        ${cats.map(c => `<button type="button" data-cat="${esc(c.id)}" class="${RP_PR.cat === c.id ? 'on' : ''}">${esc(c.name)} (${c.prodCount})</button>`).join('')}
      </div>` : ''}
      <div class="chips" id="rpPrSort">
        <button type="button" data-s="gain" class="${RP_PR.sort === 'gain' ? 'on' : ''}">Mayor ganancia</button>
        <button type="button" data-s="rev" class="${RP_PR.sort === 'rev' ? 'on' : ''}">Mayor venta</button>
        <button type="button" data-s="qty" class="${RP_PR.sort === 'qty' ? 'on' : ''}">Más unidades</button>
        <button type="button" data-s="margin" class="${RP_PR.sort === 'margin' ? 'on' : ''}">Mayor % margen</button>
      </div>
      <div class="scroll" id="rpPrTbl"></div>
      <small class="mut" style="display:block">Margen % = Ganancia &divide; Venta total. ${tot.returnsCount ? 'Incluye devoluciones activas del período.' : ''}</small>
    ` : '<p class="mut" style="margin:0">Sin ventas de productos en este período.</p>'}
  </div>

  <div class="card stack" style="gap:.5rem">
    <h2 style="margin:0">Rentabilidad por categoría</h2>
    ${cats.length ? cats.map(x => repBar(
      `${x.name} (${x.unitSummary})`,
      x.rev, maxCat,
      `${U(x.rev)} · gana ${U(x.gain)} (${fmt(x.margin, 0)}%)`
    )).join('') + repRow('Total utilidad bruta', `<span class="${sg(tot.gain)}">${U(tot.gain)} (${fmt(tot.margin, 1)}%)</span>`, 'tot') : '<p class="mut" style="margin:0">Sin ventas en este período.</p>'}
  </div>

  <div class="row">
    <button type="button" class="btn" id="rpPrXlsx">Exportar Excel (.xlsx)</button>
    <button type="button" class="btn ghost" id="rpPrCsv">Productos (CSV)</button>
  </div>`;

  const getFiltered = () => {
    const t = typeof normTxt === 'function' ? normTxt(RP_PR.q.trim()) : RP_PR.q.trim().toLowerCase();
    const list = products.filter(p => {
      if (RP_PR.cat !== 'all' && p.category_id !== RP_PR.cat) return false;
      if (!t) return true;
      const clNames = (p.clients || []).map(c => c.name).join(' ');
      const hay = `${p.name} ${p.sku || ''} ${p.category || ''} ${clNames}`;
      return (typeof normTxt === 'function' ? normTxt(hay) : hay.toLowerCase()).includes(t);
    });
    const s = RP_PR.sort;
    return list.sort((a, b) =>
      s === 'rev' ? (b.rev - a.rev || b.gain - a.gain)
      : s === 'qty' ? (b.qty - a.qty || b.rev - a.rev)
      : s === 'margin' ? (b.margin - a.margin || b.gain - a.gain)
      : (b.gain - a.gain || b.rev - a.rev)
    );
  };

  const openProdClientsSheet = (p) => {
    const cls = p.clients || [];
    const cTotRev = cls.reduce((s, x) => s + x.rev, 0);
    const cTotCost = cls.reduce((s, x) => s + x.cost, 0);
    const cTotGain = cTotRev - cTotCost;
    const cTotQty = cls.reduce((s, x) => s + x.qty, 0);
    const cTotMg = cTotRev > 0.005 ? (cTotGain / cTotRev * 100) : 0;
    openSheet(`${p.name}`, `
      <p class="mut" style="margin:0 0 .6rem">Período: <b>${dmy(from)}</b> al <b>${dmy(to)}</b> · ${esc(p.category)}</p>
      <div class="stats" style="margin-bottom:.7rem">
        <div class="stat"><span>Vendido</span><b>${qty(p.qty)} ${esc(p.unit)}</b><span>${cls.length} ${cls.length === 1 ? 'cliente' : 'clientes'}</span></div>
        <div class="stat"><span>Precio / Costo prom.</span><b>${U(p.avgPrice)}</b><span>Costo: ${U(p.avgCost)}/${esc(p.unit)}</span></div>
        <div class="stat ${p.gain < 0 ? 'bad' : ''}"><span>Ganancia</span><b class="${sg(p.gain)}">${U(p.gain)}</b><span>Margen ${fmt(p.margin, 1)}%</span></div>
      </div>
      <h2 style="margin:.2rem 0 .45rem">Clientes que compraron este producto</h2>
      ${cls.length ? `<div class="scroll"><table class="rep-tbl">
        <thead><tr><th>Cliente</th><th class="n">Compras</th><th class="n">Cantidad</th><th class="n">Precio prom.</th><th class="n">Venta</th><th class="n">Ganancia</th><th class="n">% Gan.</th></tr></thead>
        <tbody>${cls.map(c => `<tr>
          <td><b>${esc(c.name)}</b>${c.phone ? `<small style="display:block;color:var(--mut)">${esc(c.phone)}</small>` : ''}</td>
          <td class="n">${c.salesCount}</td>
          <td class="n"><b>${qty(c.qty)} ${esc(p.unit)}</b></td>
          <td class="n">${U(c.avgPrice)}</td>
          <td class="n">${U(c.rev)}</td>
          <td class="n ${sg(c.gain)}"><b>${U(c.gain)}</b></td>
          <td class="n">${fmt(c.margin, 1)}%</td>
        </tr>`).join('')}</tbody>
        <tfoot><tr class="rep-tot-row">
          <td>TOTAL (${cls.length})</td>
          <td class="n">${p.salesCount}</td>
          <td class="n">${qty(cTotQty)} ${esc(p.unit)}</td>
          <td class="n">${U(p.avgPrice)}</td>
          <td class="n">${U(cTotRev)}</td>
          <td class="n ${sg(cTotGain)}">${U(cTotGain)}</td>
          <td class="n">${fmt(cTotMg, 1)}%</td>
        </tr></tfoot>
      </table></div>` : '<p class="mut">Sin detalle de clientes para este producto.</p>'}`);
  };

  const drawTbl = () => {
    const el = $('#rpPrTbl');
    if (!el) return;
    const list = getFiltered();
    if (!list.length) { el.innerHTML = '<p class="mut" style="margin:.2rem 0">Sin productos que coincidan con ese filtro.</p>'; return; }
    const fRev = list.reduce((s, x) => s + x.rev, 0);
    const fCost = list.reduce((s, x) => s + x.cost, 0);
    const fGain = fRev - fCost;
    const fMg = fRev > 0.005 ? (fGain / fRev * 100) : 0;
    const fUMap = {};
    list.forEach(x => { fUMap[x.unit] = (fUMap[x.unit] || 0) + x.qty; });
    el.innerHTML = `<table class="rep-tbl">
      <thead><tr><th>Producto</th><th class="n">Vendido</th><th class="n">Precio</th><th class="n">Costo</th><th class="n">Venta</th><th class="n">Costo tot.</th><th class="n">Ganancia</th><th class="n">% Gan.</th></tr></thead>
      <tbody>${list.map(p => `<tr class="rep-row-tap" data-pk="${esc(p.key)}">
        <td><b>${esc(p.name)}</b><small class="rep-tap-hint">${p.clients.length} ${p.clients.length === 1 ? 'cliente' : 'clientes'} · Ver detalle &rsaquo;</small></td>
        <td class="n"><b>${qty(p.qty)} ${esc(p.unit)}</b></td>
        <td class="n">${U(p.avgPrice)}</td>
        <td class="n mut">${U(p.avgCost)}</td>
        <td class="n">${U(p.rev)}</td>
        <td class="n mut">${U(p.cost)}</td>
        <td class="n ${sg(p.gain)}"><b>${U(p.gain)}</b></td>
        <td class="n"><b>${fmt(p.margin, 1)}%</b></td>
      </tr>`).join('')}</tbody>
      <tfoot><tr class="rep-tot-row">
        <td>TOTAL (${list.length})</td>
        <td class="n">${esc(formatUnitSummary(fUMap))}</td>
        <td class="n">—</td>
        <td class="n">—</td>
        <td class="n">${U(fRev)}</td>
        <td class="n">${U(fCost)}</td>
        <td class="n ${sg(fGain)}">${U(fGain)}</td>
        <td class="n">${fmt(fMg, 1)}%</td>
      </tr></tfoot>
    </table>`;
  };
  drawTbl();

  bindRpPeriodBar();
  if ($('#rpPrGoCl')) $('#rpPrGoCl').onclick = () => { SUB.rep = 'clientes'; render(); };
  if ($('#rpPrQ')) $('#rpPrQ').oninput = (e) => { RP_PR.q = e.target.value; drawTbl(); };
  if ($('#rpPrCat')) {
    $('#rpPrCat').onclick = (e) => {
      const b = e.target.closest('[data-cat]'); if (!b) return;
      RP_PR.cat = b.dataset.cat;
      document.querySelectorAll('#rpPrCat button').forEach(x => x.classList.toggle('on', x === b));
      drawTbl();
    };
  }
  if ($('#rpPrSort')) {
    $('#rpPrSort').onclick = (e) => {
      const b = e.target.closest('[data-s]'); if (!b) return;
      RP_PR.sort = b.dataset.s;
      document.querySelectorAll('#rpPrSort button').forEach(x => x.classList.toggle('on', x === b));
      drawTbl();
    };
  }
  if ($('#rpPrTbl')) {
    $('#rpPrTbl').onclick = (e) => {
      const tr = e.target.closest('[data-pk]'); if (!tr) return;
      const p = products.find(x => x.key === tr.dataset.pk);
      if (p) openProdClientsSheet(p);
    };
  }
  $('#rpPrCsv').onclick = () => run(() => exportProductosCsv(from, to, getFiltered()));
  $('#rpPrXlsx').onclick = () => run(async () => {
    const list = getFiltered();
    if (!list.length) return toast('No hay productos vendidos en este período', true);
    const cc = curCode();
    const fRev = list.reduce((s, x) => s + x.rev, 0);
    const fCost = list.reduce((s, x) => s + x.cost, 0);
    const fGain = fRev - fCost;
    const fMg = fRev > 0.005 ? Math.round((fGain / fRev) * 1000) / 10 : 0;
    const prodRows = [
      ['REPORTE DE PRODUCTOS VENDIDOS', set?.business_name || 'Mi negocio'],
      ['Período', `${from} al ${to}`],
      [],
      ['Producto', 'Categoría', 'Cantidad', 'Unidad', `Precio prom. (${cc})`, `Costo prom. (${cc})`, `Venta total (${cc})`, `Costo total (${cc})`, `Ganancia (${cc})`, '% Ganancia', 'Clientes'],
      ...list.map(p => [p.name, p.category, p.qty, p.unit, p.avgPrice, p.avgCost, p.rev, p.cost, p.gain, p.margin, p.clients.length]),
      [],
      [`TOTAL (${list.length} productos)`, '', '', '', '', '', Math.round(fRev * 100) / 100, Math.round(fCost * 100) / 100, Math.round(fGain * 100) / 100, fMg, '']
    ];
    const catRows = [
      ['Categoría', 'Productos', 'Volumen', `Venta (${cc})`, `Costo (${cc})`, `Ganancia (${cc})`, '% Ganancia'],
      ...cats.map(c => [c.name, c.prodCount, c.unitSummary, c.rev, c.cost, c.gain, c.margin]),
      [],
      ['TOTAL', tot.prodCount, tot.unitSummary, tot.rev, tot.cost, tot.gain, tot.margin]
    ];
    const crossRows = [
      ['Producto', 'Unidad', 'Cliente', 'Compras', 'Cantidad', `Precio prom. (${cc})`, `Venta (${cc})`, `Ganancia (${cc})`, '% Ganancia'],
      ...list.flatMap(p => (p.clients || []).map(c => [p.name, p.unit, c.name, c.salesCount, c.qty, c.avgPrice, c.rev, c.gain, c.margin]))
    ];
    await exportExcelSheets(`productos_rentabilidad_${from}_${to}.xlsx`, [
      {name: 'Por Producto', rows: prodRows},
      {name: 'Por Categoria', rows: catRows},
      {name: 'Producto x Cliente', rows: crossRows}
    ]);
  });
}

async function viewRepClientes() {
  const [from, to] = rpRange();
  const [data, set] = await Promise.all([
    loadSalesProductClientAnalytics(from, to),
    q(db.from('settings').select('business_name,business_phone').eq('id', 1).single()).catch(() => ({}))
  ]);
  const {clients, tot} = data;
  const U = (n) => fmtCur(n);
  const sg = (n) => n >= 0 ? 'pos' : 'neg';
  const showBs = S.bimoneda !== false && Number(S.rate || 0) > 0;

  $('#view').innerHTML = `${rpPeriodBarHtml(from, to)}
  <div class="stats">
    <div class="stat"><span>Clientes atendidos</span><b>${tot.clientCount}</b><span>${tot.salesCount} ${tot.salesCount === 1 ? 'venta' : 'ventas'} · ${esc(tot.unitSummary)}</span></div>
    <div class="stat"><span>Vendido (sin IVA)</span><b>${U(tot.rev)}</b><span>${dmy(from)} – ${dmy(to)}</span></div>
    <div class="stat ${tot.gain < 0 ? 'bad' : ''}"><span>Ganancia bruta</span><b class="${sg(tot.gain)}">${U(tot.gain)}</b><span>Margen prom. ${fmt(tot.margin, 1)}%${showBs ? ' · ' + fmtSec(tot.gain * S.rate) : ''}</span></div>
  </div>

  <div class="card stack" style="gap:.6rem">
    <div class="title-row">
      <div>
        <h2 style="margin:0">Ventas por cliente</h2>
        <small class="mut">Toca un cliente para ver qué productos y cuántas unidades/litros compró en el período.</small>
      </div>
      <button type="button" class="lnk" id="rpClGoPr" data-nodelay="1" style="font-size:.82rem;white-space:nowrap">Ver por producto &rsaquo;</button>
    </div>
    ${clients.length ? `
      <input id="rpClQ" type="search" placeholder="Buscar cliente, teléfono o producto comprado..." value="${esc(RP_CL.q)}" style="margin:0">
      <div class="chips" id="rpClSort">
        <button type="button" data-s="rev" class="${RP_CL.sort === 'rev' ? 'on' : ''}">Mayor venta</button>
        <button type="button" data-s="gain" class="${RP_CL.sort === 'gain' ? 'on' : ''}">Mayor ganancia</button>
        <button type="button" data-s="sales" class="${RP_CL.sort === 'sales' ? 'on' : ''}">Más compras</button>
      </div>
      <div class="scroll" id="rpClTbl"></div>
    ` : '<p class="mut" style="margin:0">No hay ventas registradas en este período.</p>'}
  </div>

  <div class="row">
    <button type="button" class="btn" id="rpClXlsx">Exportar Excel (.xlsx)</button>
    <button type="button" class="btn ghost" id="rpClWa" data-nodelay="1">Compartir WhatsApp</button>
  </div>`;

  const getFiltered = () => {
    const t = typeof normTxt === 'function' ? normTxt(RP_CL.q.trim()) : RP_CL.q.trim().toLowerCase();
    const list = clients.filter(c => {
      if (!t) return true;
      const pNames = (c.products || []).map(p => p.name).join(' ');
      const hay = `${c.name} ${c.phone || ''} ${pNames}`;
      return (typeof normTxt === 'function' ? normTxt(hay) : hay.toLowerCase()).includes(t);
    });
    const s = RP_CL.sort;
    return list.sort((a, b) =>
      s === 'gain' ? (b.gain - a.gain || b.rev - a.rev)
      : s === 'sales' ? (b.salesCount - a.salesCount || b.rev - a.rev)
      : (b.rev - a.rev || b.gain - a.gain)
    );
  };

  const openClientProdsSheet = (c) => {
    const prs = c.products || [];
    const pRev = prs.reduce((s, x) => s + x.rev, 0);
    const pCost = prs.reduce((s, x) => s + x.cost, 0);
    const pGain = pRev - pCost;
    const pMg = pRev > 0.005 ? (pGain / pRev * 100) : 0;
    openSheet(`${c.name}`, `
      <p class="mut" style="margin:0 0 .6rem">Período: <b>${dmy(from)}</b> al <b>${dmy(to)}</b>${c.phone ? ' · ' + esc(c.phone) : ''}</p>
      <div class="stats" style="margin-bottom:.7rem">
        <div class="stat"><span>Compras</span><b>${c.salesCount}</b><span>${esc(c.unitSummary)}</span></div>
        <div class="stat"><span>Vendido (sin IVA)</span><b>${U(c.rev)}</b><span>Costo: ${U(c.cost)}</span></div>
        <div class="stat ${c.gain < 0 ? 'bad' : ''}"><span>Ganancia</span><b class="${sg(c.gain)}">${U(c.gain)}</b><span>Margen ${fmt(c.margin, 1)}%</span></div>
      </div>
      <h2 style="margin:.2rem 0 .45rem">Productos comprados (${prs.length})</h2>
      ${prs.length ? `<div class="scroll"><table class="rep-tbl">
        <thead><tr><th>Producto</th><th class="n">Cantidad</th><th class="n">Precio</th><th class="n">Costo</th><th class="n">Venta</th><th class="n">Ganancia</th><th class="n">% Gan.</th></tr></thead>
        <tbody>${prs.map(p => `<tr>
          <td><b>${esc(p.name)}</b><small style="display:block;color:var(--mut)">${esc(p.category)}</small></td>
          <td class="n"><b>${qty(p.qty)} ${esc(p.unit)}</b></td>
          <td class="n">${U(p.avgPrice)}</td>
          <td class="n mut">${U(p.avgCost)}</td>
          <td class="n">${U(p.rev)}</td>
          <td class="n ${sg(p.gain)}"><b>${U(p.gain)}</b></td>
          <td class="n">${fmt(p.margin, 1)}%</td>
        </tr>`).join('')}</tbody>
        <tfoot><tr class="rep-tot-row">
          <td>TOTAL (${prs.length})</td>
          <td class="n">${esc(c.unitSummary)}</td>
          <td class="n">—</td>
          <td class="n">—</td>
          <td class="n">${U(pRev)}</td>
          <td class="n ${sg(pGain)}">${U(pGain)}</td>
          <td class="n">${fmt(pMg, 1)}%</td>
        </tr></tfoot>
      </table></div>` : '<p class="mut">Sin detalle de productos para este cliente.</p>'}
      <div class="row" style="margin-top:.8rem">
        <button type="button" class="btn ghost" id="rpClShWa" data-nodelay="1">Compartir resumen por WhatsApp</button>
      </div>`);
    if ($('#rpClShWa')) {
      $('#rpClShWa').onclick = () => {
        const lines = [
          `*COMPRAS DE ${c.name.toUpperCase()}*`,
          `Período: ${dmy(from)} al ${dmy(to)}`,
          `Compras: ${c.salesCount} | Volumen: ${c.unitSummary}`,
          '',
          ...prs.map(p => `• ${p.name}: ${qty(p.qty)} ${p.unit} · ${U(p.rev)}`),
          '',
          `*Total vendido:* ${U(pRev)}`
        ];
        window.open(`https://wa.me/${waDigits(c.phone || set?.business_phone || '')}?text=${encodeURIComponent(lines.join('\n'))}`, '_blank');
      };
    }
  };

  const drawTbl = () => {
    const el = $('#rpClTbl');
    if (!el) return;
    const list = getFiltered();
    if (!list.length) { el.innerHTML = '<p class="mut" style="margin:.2rem 0">Sin clientes con esa búsqueda.</p>'; return; }
    const fSales = list.reduce((s, x) => s + x.salesCount, 0);
    const fRev = list.reduce((s, x) => s + x.rev, 0);
    const fCost = list.reduce((s, x) => s + x.cost, 0);
    const fGain = fRev - fCost;
    const fMg = fRev > 0.005 ? (fGain / fRev * 100) : 0;
    const fUMap = {};
    list.forEach(c => Object.entries(c.unitMap || {}).forEach(([u, v]) => { fUMap[u] = (fUMap[u] || 0) + v; }));
    el.innerHTML = `<table class="rep-tbl">
      <thead><tr><th>Cliente</th><th class="n">Compras</th><th class="n">Volumen</th><th class="n">Venta</th><th class="n">Costo</th><th class="n">Ganancia</th><th class="n">% Gan.</th></tr></thead>
      <tbody>${list.map(c => `<tr class="rep-row-tap" data-ck="${esc(c.key)}">
        <td><b>${esc(c.name)}</b><small class="rep-tap-hint">${c.products.length} ${c.products.length === 1 ? 'producto' : 'productos'} · Ver detalle &rsaquo;</small></td>
        <td class="n">${c.salesCount}</td>
        <td class="n"><b>${esc(c.unitSummary)}</b></td>
        <td class="n">${U(c.rev)}</td>
        <td class="n mut">${U(c.cost)}</td>
        <td class="n ${sg(c.gain)}"><b>${U(c.gain)}</b></td>
        <td class="n"><b>${fmt(c.margin, 1)}%</b></td>
      </tr>`).join('')}</tbody>
      <tfoot><tr class="rep-tot-row">
        <td>TOTAL (${list.length})</td>
        <td class="n">${fSales}</td>
        <td class="n">${esc(formatUnitSummary(fUMap))}</td>
        <td class="n">${U(fRev)}</td>
        <td class="n">${U(fCost)}</td>
        <td class="n ${sg(fGain)}">${U(fGain)}</td>
        <td class="n">${fmt(fMg, 1)}%</td>
      </tr></tfoot>
    </table>`;
  };
  drawTbl();

  bindRpPeriodBar();
  if ($('#rpClGoPr')) $('#rpClGoPr').onclick = () => { SUB.rep = 'productos'; render(); };
  if ($('#rpClQ')) $('#rpClQ').oninput = (e) => { RP_CL.q = e.target.value; drawTbl(); };
  if ($('#rpClSort')) {
    $('#rpClSort').onclick = (e) => {
      const b = e.target.closest('[data-s]'); if (!b) return;
      RP_CL.sort = b.dataset.s;
      document.querySelectorAll('#rpClSort button').forEach(x => x.classList.toggle('on', x === b));
      drawTbl();
    };
  }
  if ($('#rpClTbl')) {
    $('#rpClTbl').onclick = (e) => {
      const tr = e.target.closest('[data-ck]'); if (!tr) return;
      const c = clients.find(x => x.key === tr.dataset.ck);
      if (c) openClientProdsSheet(c);
    };
  }
  $('#rpClWa').onclick = () => {
    const list = getFiltered();
    if (!list.length) return toast('No hay clientes en este período', true);
    const fRev = list.reduce((s, x) => s + x.rev, 0), fGain = list.reduce((s, x) => s + x.gain, 0);
    const lines = [
      `*VENTAS POR CLIENTE — ${String(set?.business_name || 'Mi negocio').toUpperCase()}*`,
      `Período: ${dmy(from)} al ${dmy(to)}`,
      '',
      ...list.slice(0, 20).map(c => `• ${c.name}: ${c.unitSummary} | ${U(c.rev)} (gana ${U(c.gain)} · ${fmt(c.margin, 0)}%)`),
      list.length > 20 ? `... y ${list.length - 20} clientes más.` : '',
      '',
      `*TOTAL:* Vendido ${U(fRev)} | Ganancia ${U(fGain)} (${fRev > 0 ? fmt(fGain / fRev * 100, 1) : '0'}%)`
    ].filter(Boolean);
    window.open(`https://wa.me/${waDigits(set?.business_phone || '')}?text=${encodeURIComponent(lines.join('\n'))}`, '_blank');
  };
  $('#rpClXlsx').onclick = () => run(async () => {
    const list = getFiltered();
    if (!list.length) return toast('No hay clientes en este período', true);
    const cc = curCode();
    const fSales = list.reduce((s, x) => s + x.salesCount, 0);
    const fRev = list.reduce((s, x) => s + x.rev, 0);
    const fCost = list.reduce((s, x) => s + x.cost, 0);
    const fGain = fRev - fCost;
    const fMg = fRev > 0.005 ? Math.round((fGain / fRev) * 1000) / 10 : 0;
    const clRows = [
      ['VENTAS POR CLIENTE', set?.business_name || 'Mi negocio'],
      ['Período', `${from} al ${to}`],
      [],
      ['Cliente', 'Teléfono', 'Compras', 'Volumen', `Venta (${cc})`, `Costo (${cc})`, `Ganancia (${cc})`, '% Ganancia'],
      ...list.map(c => [c.name, c.phone || '', c.salesCount, c.unitSummary, c.rev, c.cost, c.gain, c.margin]),
      [],
      [`TOTAL (${list.length} clientes)`, '', fSales, '', Math.round(fRev * 100) / 100, Math.round(fCost * 100) / 100, Math.round(fGain * 100) / 100, fMg]
    ];
    const detRows = [
      ['Cliente', 'Producto', 'Categoría', 'Cantidad', 'Unidad', `Precio prom. (${cc})`, `Costo prom. (${cc})`, `Venta (${cc})`, `Costo (${cc})`, `Ganancia (${cc})`, '% Ganancia'],
      ...list.flatMap(c => (c.products || []).map(p => [c.name, p.name, p.category, p.qty, p.unit, p.avgPrice, p.avgCost, p.rev, p.cost, p.gain, p.margin]))
    ];
    await exportExcelSheets(`ventas_por_cliente_${from}_${to}.xlsx`, [
      {name: 'Por Cliente', rows: clRows},
      {name: 'Cliente x Producto', rows: detRows}
    ]);
  });
}

async function viewRepProduccion() {
  if (typeof hasMod === 'function' && !hasMod('production')) {
    SUB.rep = 'menu';
    render();
    return;
  }
  const [from, to] = rpRange();
  const [allOrders, prods, prodMoves, set] = await Promise.all([
    db.from('production_orders').select('id,recipe_id,product_id,qty_produced,batch_size,batch_unit,batch_label,status,total_cost_usd,notes,produced_at,created_at').order('id', {ascending: false}).then(r => r.error ? [] : (r.data || [])),
    db.from('products').select('id,name,sku,unit,sale_price_usd,avg_cost_usd,auto_cost_usd,manual_cost_usd').then(r => r.error ? [] : (r.data || [])),
    db.from('inventory_movements').select('product_id,movement_type,quantity,unit_cost_usd,ref_type,ref_id').eq('ref_type', 'production').then(r => r.error ? [] : (r.data || [])),
    q(db.from('settings').select('business_name,business_phone').eq('id', 1).single()).catch(() => ({}))
  ]);

  const prodMap = new Map((prods || []).map(p => [Number(p.id), p]));
  const inRange = (allOrders || []).filter(o => {
    if (o.status === 'anulada') return false;
    const d = repToCaracasDay(o.produced_at || o.created_at);
    return d >= from && d <= to;
  });
  const doneOrders = inRange.filter(o => o.status === 'completada');
  const openOrders = inRange.filter(o => o.status === 'en_proceso');
  const doneIds = doneOrders.map(o => Number(o.id));
  const doneSet = new Set(doneIds);

  // Cargar ítems de las órdenes completadas del período
  const allPItems = [];
  for (let i = 0; i < doneIds.length; i += 150) {
    const part = await db.from('production_items').select('production_id,product_id,planned_qty,actual_qty').in('production_id', doneIds.slice(i, i + 150)).then(r => r.error ? [] : (r.data || []));
    allPItems.push(...part);
  }

  // Mapa de costos históricos exactos de consumo desde inventory_movements
  const moveCostMap = {};
  (prodMoves || []).forEach(m => {
    if (m.movement_type !== 'produccion_consumo' || !doneSet.has(Number(m.ref_id))) return;
    const k = `${m.ref_id}_${m.product_id}`;
    const qAbs = Math.abs(Number(m.quantity || 0));
    const uc = Number(m.unit_cost_usd || 0);
    const b = moveCostMap[k] || (moveCostMap[k] = {qty: 0, cost: 0});
    b.qty += qAbs;
    b.cost += qAbs * uc;
  });

  const orderMap = new Map(doneOrders.map(o => [Number(o.id), o]));
  const byFinished = {};
  const finUnitMap = {};
  let totalProdCost = 0;

  doneOrders.forEach(o => {
    const pid = Number(o.product_id || 0);
    const pr = prodMap.get(pid);
    const name = pr?.name || ('Producto #' + pid);
    const unit = pr?.unit || 'und';
    const qp = Number(o.qty_produced || 0);
    const tc = Number(o.total_cost_usd || 0);
    totalProdCost += tc;
    finUnitMap[unit] = (finUnitMap[unit] || 0) + qp;
    const key = 'f_' + pid;
    if (!byFinished[key]) {
      byFinished[key] = {
        key, product_id: pid, name, unit,
        salePrice: Number(pr?.sale_price_usd || 0),
        batches: 0, qty: 0, totalCost: 0, orders: []
      };
    }
    const b = byFinished[key];
    b.batches++;
    b.qty += qp;
    b.totalCost += tc;
    b.orders.push({
      id: o.id,
      date: repToCaracasDay(o.produced_at || o.created_at),
      qty: qp,
      totalCost: tc,
      unitCost: qp > 0 ? tc / qp : 0,
      notes: o.notes || ''
    });
  });

  const byMat = {};
  let totalMatCost = 0;
  allPItems.forEach(it => {
    const oid = Number(it.production_id);
    if (!doneSet.has(oid)) return;
    const aq = Number(it.actual_qty || 0);
    if (!(aq > 0.000001)) return;
    const pid = Number(it.product_id || 0);
    const pr = prodMap.get(pid);
    const name = pr?.name || ('Insumo #' + pid);
    const unit = pr?.unit || 'und';
    const mc = moveCostMap[`${oid}_${pid}`];
    const fallbackUc = Number(pr?.auto_cost_usd ?? pr?.avg_cost_usd ?? pr?.manual_cost_usd ?? 0);
    const cost = mc ? mc.cost : (aq * fallbackUc);
    totalMatCost += cost;
    const key = 'm_' + pid;
    if (!byMat[key]) {
      byMat[key] = {key, product_id: pid, name, unit, qty: 0, totalCost: 0, uses: {}};
    }
    const mb = byMat[key];
    mb.qty += aq;
    mb.totalCost += cost;
    const ord = orderMap.get(oid);
    const fPid = Number(ord?.product_id || 0);
    const fPr = prodMap.get(fPid);
    const fKey = 'f_' + fPid;
    if (!mb.uses[fKey]) {
      mb.uses[fKey] = {name: fPr?.name || ('Producto #' + fPid), batches: 0, qty: 0, cost: 0};
    }
    mb.uses[fKey].batches++;
    mb.uses[fKey].qty += aq;
    mb.uses[fKey].cost += cost;
  });

  const r2n = (n) => Math.round(Number(n || 0) * 100) / 100;
  const r3n = (n) => Math.round(Number(n || 0) * 1000) / 1000;
  const r4n = (n) => Math.round(Number(n || 0) * 10000) / 10000;
  totalProdCost = r2n(totalProdCost);
  totalMatCost = r2n(totalMatCost);

  const finArr = Object.values(byFinished).map(x => {
    const qv = r3n(x.qty), tc = r2n(x.totalCost), uc = qv > 0 ? r4n(tc / qv) : 0;
    const estMg = (x.salePrice > 0 && uc > 0) ? Math.round(((x.salePrice - uc) / x.salePrice) * 1000) / 10 : null;
    return {...x, qty: qv, totalCost: tc, avgCost: uc, estMg};
  });
  const matArr = Object.values(byMat).map(x => {
    const qv = r3n(x.qty), tc = r2n(x.totalCost), uc = qv > 0 ? r4n(tc / qv) : 0;
    const pct = totalMatCost > 0.005 ? Math.round((tc / totalMatCost) * 1000) / 10 : 0;
    const usesList = Object.values(x.uses).map(u => ({...u, qty: r3n(u.qty), cost: r2n(u.cost)})).sort((a, b) => b.cost - a.cost);
    return {...x, qty: qv, totalCost: tc, avgCost: uc, pct, usesList};
  });

  const U = (n) => fmtCur(n);
  const showBs = S.bimoneda !== false && Number(S.rate || 0) > 0;

  $('#view').innerHTML = `${rpPeriodBarHtml(from, to)}
  <div class="stats">
    <div class="stat"><span>Lotes completados</span><b>${doneOrders.length}</b><span>${openOrders.length ? `${openOrders.length} en proceso` : `${dmy(from)} – ${dmy(to)}`}</span></div>
    <div class="stat"><span>Costo producido</span><b>${U(totalProdCost)}</b><span>${showBs ? fmtSec(totalProdCost * S.rate) : esc(formatUnitSummary(finUnitMap))}</span></div>
    <div class="stat"><span>Fabricados / Insumos</span><b>${finArr.length} / ${matArr.length}</b><span>${esc(formatUnitSummary(finUnitMap))}</span></div>
  </div>

  <div class="card stack" style="gap:.6rem">
    <div class="title-row">
      <div>
        <h2 style="margin:0">Productos fabricados</h2>
        <small class="mut">Toca un producto para ver los lotes individuales y la variación de su costo.</small>
      </div>
    </div>
    ${finArr.length ? `
      <input id="rpPdQF" type="search" placeholder="Buscar producto fabricado..." value="${esc(RP_PD.qProd)}" style="margin:0">
      <div class="chips" id="rpPdSF">
        <button type="button" data-s="cost" class="${RP_PD.sortProd === 'cost' ? 'on' : ''}">Mayor costo</button>
        <button type="button" data-s="qty" class="${RP_PD.sortProd === 'qty' ? 'on' : ''}">Más producido</button>
        <button type="button" data-s="batches" class="${RP_PD.sortProd === 'batches' ? 'on' : ''}">Más lotes</button>
      </div>
      <div class="scroll" id="rpPdTblF"></div>
    ` : '<p class="mut" style="margin:0">No hay órdenes de producción completadas en este período.</p>'}
  </div>

  <div class="card stack" style="gap:.6rem">
    <div>
      <h2 style="margin:0">Materias primas e insumos consumidos</h2>
      <small class="mut">Toca un insumo para ver en qué productos se utilizó durante el período.</small>
    </div>
    ${matArr.length ? `
      <input id="rpPdQM" type="search" placeholder="Buscar insumo o materia prima..." value="${esc(RP_PD.qMat)}" style="margin:0">
      <div class="chips" id="rpPdSM">
        <button type="button" data-s="cost" class="${RP_PD.sortMat === 'cost' ? 'on' : ''}">Mayor costo</button>
        <button type="button" data-s="qty" class="${RP_PD.sortMat === 'qty' ? 'on' : ''}">Mayor consumo</button>
      </div>
      <div class="scroll" id="rpPdTblM"></div>
    ` : '<p class="mut" style="margin:0">Sin consumo de insumos en este período.</p>'}
  </div>

  <div class="row">
    <button type="button" class="btn" id="rpPdXlsx">Exportar Excel (.xlsx)</button>
    <button type="button" class="btn ghost" id="rpPdWa" data-nodelay="1">Compartir WhatsApp</button>
  </div>`;

  const getFiltFin = () => {
    const t = typeof normTxt === 'function' ? normTxt(RP_PD.qProd.trim()) : RP_PD.qProd.trim().toLowerCase();
    const list = finArr.filter(x => !t || (typeof normTxt === 'function' ? normTxt(x.name) : x.name.toLowerCase()).includes(t));
    const s = RP_PD.sortProd;
    return list.sort((a, b) => s === 'qty' ? (b.qty - a.qty) : s === 'batches' ? (b.batches - a.batches) : (b.totalCost - a.totalCost));
  };
  const getFiltMat = () => {
    const t = typeof normTxt === 'function' ? normTxt(RP_PD.qMat.trim()) : RP_PD.qMat.trim().toLowerCase();
    const list = matArr.filter(x => !t || (typeof normTxt === 'function' ? normTxt(x.name) : x.name.toLowerCase()).includes(t));
    const s = RP_PD.sortMat;
    return list.sort((a, b) => s === 'qty' ? (b.qty - a.qty) : (b.totalCost - a.totalCost));
  };

  const drawFinTbl = () => {
    const el = $('#rpPdTblF'); if (!el) return;
    const list = getFiltFin();
    if (!list.length) { el.innerHTML = '<p class="mut" style="margin:.2rem 0">Sin productos con esa búsqueda.</p>'; return; }
    const fBat = list.reduce((s, x) => s + x.batches, 0);
    const fCost = list.reduce((s, x) => s + x.totalCost, 0);
    const fUM = {}; list.forEach(x => { fUM[x.unit] = (fUM[x.unit] || 0) + x.qty; });
    el.innerHTML = `<table class="rep-tbl">
      <thead><tr><th>Producto</th><th class="n">Lotes</th><th class="n">Producido</th><th class="n">Costo prom.</th><th class="n">Costo total</th><th class="n">Margen est.</th></tr></thead>
      <tbody>${list.map(x => `<tr class="rep-row-tap" data-fk="${esc(x.key)}">
        <td><b>${esc(x.name)}</b><small class="rep-tap-hint">Ver ${x.batches} ${x.batches === 1 ? 'lote' : 'lotes'} &rsaquo;</small></td>
        <td class="n">${x.batches}</td>
        <td class="n"><b>${qty(x.qty)} ${esc(x.unit)}</b></td>
        <td class="n">${fmtCur(x.avgCost, 4)}</td>
        <td class="n"><b>${U(x.totalCost)}</b></td>
        <td class="n ${x.estMg != null ? (x.estMg >= 0 ? 'pos' : 'neg') : 'mut'}">${x.estMg != null ? fmt(x.estMg, 1) + '%' : '—'}</td>
      </tr>`).join('')}</tbody>
      <tfoot><tr class="rep-tot-row">
        <td>TOTAL (${list.length})</td>
        <td class="n">${fBat}</td>
        <td class="n">${esc(formatUnitSummary(fUM))}</td>
        <td class="n">—</td>
        <td class="n">${U(fCost)}</td>
        <td class="n">—</td>
      </tr></tfoot>
    </table>`;
  };

  const drawMatTbl = () => {
    const el = $('#rpPdTblM'); if (!el) return;
    const list = getFiltMat();
    if (!list.length) { el.innerHTML = '<p class="mut" style="margin:.2rem 0">Sin insumos con esa búsqueda.</p>'; return; }
    const fCost = list.reduce((s, x) => s + x.totalCost, 0);
    const fPct = totalMatCost > 0.005 ? (fCost / totalMatCost * 100) : 0;
    const fUM = {}; list.forEach(x => { fUM[x.unit] = (fUM[x.unit] || 0) + x.qty; });
    el.innerHTML = `<table class="rep-tbl">
      <thead><tr><th>Insumo / Materia prima</th><th class="n">Consumido</th><th class="n">Costo prom.</th><th class="n">Costo total</th><th class="n">% Costo</th></tr></thead>
      <tbody>${list.map(x => `<tr class="rep-row-tap" data-mk="${esc(x.key)}">
        <td><b>${esc(x.name)}</b><small class="rep-tap-hint">Usado en ${x.usesList.length} ${x.usesList.length === 1 ? 'producto' : 'productos'} &rsaquo;</small></td>
        <td class="n"><b>${qty(x.qty)} ${esc(x.unit)}</b></td>
        <td class="n mut">${fmtCur(x.avgCost, 4)}</td>
        <td class="n"><b>${U(x.totalCost)}</b></td>
        <td class="n">${fmt(x.pct, 1)}%</td>
      </tr>`).join('')}</tbody>
      <tfoot><tr class="rep-tot-row">
        <td>TOTAL (${list.length})</td>
        <td class="n">${esc(formatUnitSummary(fUM))}</td>
        <td class="n">—</td>
        <td class="n">${U(fCost)}</td>
        <td class="n">${fmt(fPct, 1)}%</td>
      </tr></tfoot>
    </table>`;
  };

  drawFinTbl();
  drawMatTbl();
  bindRpPeriodBar();

  if ($('#rpPdQF')) $('#rpPdQF').oninput = (e) => { RP_PD.qProd = e.target.value; drawFinTbl(); };
  if ($('#rpPdQM')) $('#rpPdQM').oninput = (e) => { RP_PD.qMat = e.target.value; drawMatTbl(); };
  if ($('#rpPdSF')) {
    $('#rpPdSF').onclick = (e) => {
      const b = e.target.closest('[data-s]'); if (!b) return;
      RP_PD.sortProd = b.dataset.s;
      document.querySelectorAll('#rpPdSF button').forEach(x => x.classList.toggle('on', x === b));
      drawFinTbl();
    };
  }
  if ($('#rpPdSM')) {
    $('#rpPdSM').onclick = (e) => {
      const b = e.target.closest('[data-s]'); if (!b) return;
      RP_PD.sortMat = b.dataset.s;
      document.querySelectorAll('#rpPdSM button').forEach(x => x.classList.toggle('on', x === b));
      drawMatTbl();
    };
  }
  if ($('#rpPdTblF')) {
    $('#rpPdTblF').onclick = (e) => {
      const tr = e.target.closest('[data-fk]'); if (!tr) return;
      const x = finArr.find(f => f.key === tr.dataset.fk); if (!x) return;
      openSheet(`Lotes de ${x.name}`, `
        <p class="mut" style="margin:0 0 .6rem">Período: <b>${dmy(from)}</b> al <b>${dmy(to)}</b> · ${x.batches} ${x.batches === 1 ? 'lote' : 'lotes'} · Total: <b>${qty(x.qty)} ${esc(x.unit)}</b></p>
        <div class="scroll"><table class="rep-tbl">
          <thead><tr><th>Lote</th><th>Fecha</th><th class="n">Producido</th><th class="n">Costo/und</th><th class="n">Costo total</th></tr></thead>
          <tbody>${x.orders.map(o => `<tr>
            <td><b>#${o.id}</b>${o.notes ? `<small style="display:block;color:var(--mut)">${esc(o.notes)}</small>` : ''}</td>
            <td>${dmy(o.date)}</td>
            <td class="n"><b>${qty(o.qty)} ${esc(x.unit)}</b></td>
            <td class="n">${fmtCur(o.unitCost, 4)}</td>
            <td class="n"><b>${U(o.totalCost)}</b></td>
          </tr>`).join('')}</tbody>
          <tfoot><tr class="rep-tot-row">
            <td colspan="2">TOTAL (${x.batches})</td>
            <td class="n">${qty(x.qty)} ${esc(x.unit)}</td>
            <td class="n">${fmtCur(x.avgCost, 4)}</td>
            <td class="n">${U(x.totalCost)}</td>
          </tr></tfoot>
        </table></div>`);
    };
  }
  if ($('#rpPdTblM')) {
    $('#rpPdTblM').onclick = (e) => {
      const tr = e.target.closest('[data-mk]'); if (!tr) return;
      const x = matArr.find(m => m.key === tr.dataset.mk); if (!x) return;
      openSheet(`Consumo de ${x.name}`, `
        <p class="mut" style="margin:0 0 .6rem">Período: <b>${dmy(from)}</b> al <b>${dmy(to)}</b> · Total consumido: <b>${qty(x.qty)} ${esc(x.unit)}</b> (${U(x.totalCost)})</p>
        <div class="scroll"><table class="rep-tbl">
          <thead><tr><th>Producto fabricado</th><th class="n">Lotes</th><th class="n">Consumido</th><th class="n">Costo</th></tr></thead>
          <tbody>${x.usesList.map(u => `<tr>
            <td><b>${esc(u.name)}</b></td>
            <td class="n">${u.batches}</td>
            <td class="n"><b>${qty(u.qty)} ${esc(x.unit)}</b></td>
            <td class="n">${U(u.cost)}</td>
          </tr>`).join('')}</tbody>
          <tfoot><tr class="rep-tot-row">
            <td>TOTAL</td>
            <td class="n">${x.usesList.reduce((s, u) => s + u.batches, 0)}</td>
            <td class="n">${qty(x.qty)} ${esc(x.unit)}</td>
            <td class="n">${U(x.totalCost)}</td>
          </tr></tfoot>
        </table></div>`);
    };
  }
  $('#rpPdWa').onclick = () => {
    if (!doneOrders.length) return toast('No hay lotes completados en este período', true);
    const lines = [
      `*REPORTE DE PRODUCCIÓN — ${String(set?.business_name || 'Mi negocio').toUpperCase()}*`,
      `Período: ${dmy(from)} al ${dmy(to)}`,
      `Lotes completados: ${doneOrders.length} | Costo total: ${U(totalProdCost)}`,
      '',
      '*Productos fabricados:*',
      ...finArr.slice(0, 15).map(x => `• ${x.name}: ${qty(x.qty)} ${x.unit} (${x.batches} lotes · ${fmtCur(x.avgCost, 4)}/${x.unit} · ${U(x.totalCost)})`),
      '',
      '*Principales insumos consumidos:*',
      ...matArr.slice(0, 15).map(x => `• ${x.name}: ${qty(x.qty)} ${x.unit} · ${U(x.totalCost)} (${fmt(x.pct, 0)}%)`)
    ];
    window.open(`https://wa.me/${waDigits(set?.business_phone || '')}?text=${encodeURIComponent(lines.join('\n'))}`, '_blank');
  };
  $('#rpPdXlsx').onclick = () => run(async () => {
    if (!doneOrders.length) return toast('No hay lotes completados en este período', true);
    const cc = curCode();
    const finSheet = [
      ['PRODUCCIÓN DEL PERÍODO', set?.business_name || 'Mi negocio'],
      ['Período', `${from} al ${to}`],
      [],
      ['Producto fabricado', 'Lotes', 'Cantidad', 'Unidad', `Costo prom. (${cc})`, `Costo total (${cc})`, 'Margen est. %'],
      ...finArr.map(x => [x.name, x.batches, x.qty, x.unit, x.avgCost, x.totalCost, x.estMg ?? '']),
      [],
      [`TOTAL (${finArr.length} productos)`, doneOrders.length, '', '', '', totalProdCost, '']
    ];
    const matSheet = [
      ['Insumo / Materia prima', 'Cantidad consumida', 'Unidad', `Costo prom. (${cc})`, `Costo total (${cc})`, '% del costo'],
      ...matArr.map(x => [x.name, x.qty, x.unit, x.avgCost, x.totalCost, x.pct]),
      [],
      [`TOTAL (${matArr.length} insumos)`, '', '', '', totalMatCost, 100]
    ];
    const ordSheet = [
      ['Orden #', 'Fecha', 'Producto', 'Cantidad', 'Unidad', `Costo/und (${cc})`, `Costo total (${cc})`, 'Nota'],
      ...doneOrders.map(o => {
        const pr = prodMap.get(Number(o.product_id));
        const qp = Number(o.qty_produced || 0), tc = Number(o.total_cost_usd || 0);
        return [o.id, repToCaracasDay(o.produced_at || o.created_at), pr?.name || ('#' + o.product_id), qp, pr?.unit || 'und', qp > 0 ? Math.round((tc / qp) * 10000) / 10000 : 0, tc, o.notes || ''];
      })
    ];
    await exportExcelSheets(`produccion_${from}_${to}.xlsx`, [
      {name: 'Fabricados', rows: finSheet},
      {name: 'Insumos Consumidos', rows: matSheet},
      {name: 'Lotes Completados', rows: ordSheet}
    ]);
  });
}

async function viewRepDiario() {
  const [from, to] = rpRange();
  const r = await q(db.rpc('reporte_resumen', {p_from: from, p_to: to}));
  const days = r.por_dia || [];
  const maxD = Math.max(0, ...days.map(x => +x.total));
  const totD = days.reduce((s, x) => s + Number(x.total || 0), 0);
  const avgD = days.length ? totD / days.length : 0;
  const bestD = days.reduce((b, x) => (!b || Number(x.total) > Number(b.total)) ? x : b, null);
  const U = (n) => fmtCur(n);

  $('#view').innerHTML = `${rpPeriodBarHtml(from, to)}
  <div class="stats">
    <div class="stat"><span>Promedio diario</span><b>${U(avgD)}</b><span>${days.length} ${days.length === 1 ? 'día con ventas' : 'días con ventas'}</span></div>
    <div class="stat"><span>Mejor día</span><b class="pos">${bestD ? U(bestD.total) : U(0)}</b><span>${bestD ? dmy(bestD.dia) : 'Sin ventas'}</span></div>
  </div>
  <div class="card">
    <h2>Ventas por día</h2>
    ${days.length ? `<div class="dayb" id="rpDayChart">${days.map(x => `<i data-day="${x.dia}" data-val="${x.total}" style="height:${Math.max(3, +x.total / (maxD || 1) * 100)}%" title="${dmy(x.dia)}: ${fmtCur(x.total)}"></i>`).join('')}</div>
      <p class="mut" id="rpDayInfo">${dmy(days[0].dia)} a ${dmy(days[days.length - 1].dia)} · Toca una barra para ver el detalle.</p>` : '<p class="mut">Sin ventas en este período.</p>'}
  </div>
  ${days.length ? `<div class="card"><h2>Detalle diario</h2><div class="scroll"><table><thead><tr><th>Fecha</th><th class="n">Vendido (${esc(curLabel())})</th>${S.bimoneda !== false && S.rate ? `<th class="n">Equiv. (${esc(secSym())})</th>` : ''}</tr></thead><tbody>
    ${days.slice().reverse().map(x => `<tr><td>${dmy(x.dia)}</td><td class="n"><b>${U(x.total)}</b></td>${S.bimoneda !== false && S.rate ? `<td class="n mut">${fmtSec(Number(x.total || 0) * S.rate)}</td>` : ''}</tr>`).join('')}
  </tbody></table></div></div>` : ''}
  <div class="row"><button type="button" class="btn ghost" id="rpDayCsv">Exportar Ventas (CSV)</button></div>`;
  bindRpPeriodBar();
  if ($('#rpDayChart')) {
    $('#rpDayChart').onclick = (e) => {
      const b = e.target.closest('i[data-day]'); if (!b) return;
      $('#rpDayChart').querySelectorAll('i').forEach(x => x.classList.toggle('sel', x === b));
      const v = Number(b.dataset.val || 0);
      $('#rpDayInfo').innerHTML = `<b>${dmy(b.dataset.day)}</b>: <b>${U(v)}</b>${S.bimoneda !== false && S.rate ? ' (' + fmtSec(v * S.rate) + ')' : ''}`;
    };
  }
  $('#rpDayCsv').onclick = () => run(() => exportVentasCsv(from, to));
}

// ---------- Hub de Reportes en Cuadrados (estilo Configuración) ----------
const REP_MAP = {
  resultados: {title: 'Estado de resultados', fn: viewRepResultados},
  evolucion: {title: 'Evolución mensual', fn: viewEvolucionMensual},
  equilibrio: {title: 'Libro de equilibrio', fn: viewEquilibrio},
  gastos: {title: 'Gastos por tipo', fn: viewRepGastos},
  productos: {title: 'Productos y categorías', fn: viewRepProductos},
  clientes: {title: 'Ventas por cliente', fn: viewRepClientes},
  cobranza: {title: 'Ventas vs. Cobranza', fn: viewRepCobranza},
  metodos: {title: 'Cobros por método', fn: viewRepMetodos},
  diario: {title: 'Ventas por día', fn: viewRepDiario},
  dinero: {title: 'Dinero y divisas', fn: viewRepDinero},
  flujo: {title: 'Movimiento de caja', fn: viewRepFlujo},
  posicion: {title: 'Posición y capital', fn: viewRepPosicion},
  produccion: {title: 'Producción e insumos', fn: viewRepProduccion, mod: 'production'}
};

async function viewReportesHub() {
  if (SUB.rep === 'resumen') SUB.rep = 'resultados';
  const cur = SUB.rep || 'menu';
  const prodModOn = typeof hasMod === 'function' && hasMod('production');

  if (cur !== 'menu' && REP_MAP[cur]) {
    if (REP_MAP[cur].mod && typeof hasMod === 'function' && !hasMod(REP_MAP[cur].mod)) {
      SUB.rep = 'menu';
    } else {
      await REP_MAP[cur].fn();
      $('#view').insertAdjacentHTML('afterbegin', `
        <div class="title-row" style="margin-bottom:.75rem">
          <h1 class="pt">${esc(REP_MAP[cur].title)}</h1>
          <button type="button" class="lnk" id="repBack" data-nodelay="1">&lsaquo; Reportes</button>
        </div>`);
      $('#repBack').onclick = () => { SUB.rep = 'menu'; render(); };
      return;
    }
  }

  SUB.rep = 'menu';
  const [from, to] = rpRange();
  const [r, accs, stock, loans, periodSales, prodDone] = await Promise.all([
    q(db.rpc('reporte_resumen', {p_from: from, p_to: to})),
    q(db.from('cuentas_saldo').select('balance,currency').eq('active', true)),
    q(db.from('stock_actual').select('valor_usd')),
    loadLoansBalances(),
    q(db.from('sales').select('customer_id').gte('sale_date', from).lte('sale_date', to).neq('status', 'anulada')).catch(() => []),
    prodModOn
      ? db.from('production_orders').select('id,status,produced_at,created_at').eq('status', 'completada').then(x => x.error ? [] : (x.data || []))
      : Promise.resolve([])
  ]);
  const uniqClientsCnt = new Set((periodSales || []).map(s => s.customer_id == null ? 'gen' : String(s.customer_id))).size;
  const prodDoneCnt = prodModOn
    ? (prodDone || []).filter(o => { const d = repToCaracasDay(o.produced_at || o.created_at); return d >= from && d <= to; }).length
    : 0;
  const sueldos = Number(r.sueldos || 0);
  const bruta = r.ingresos - r.costo_ventas;
  const neta = bruta - r.gastos - sueldos;
  const mg = r.ingresos > 0 ? Math.round(neta / r.ingresos * 100) : 0;
  const cajaUsdReal = accs.filter(a => a.currency === 'USD').reduce((s, a) => s + Number(a.balance || 0), 0);
  const cajaVesReal = accs.filter(a => a.currency !== 'USD').reduce((s, a) => s + Number(a.balance || 0), 0);
  const cajaVesInUsd = S.rate ? cajaVesReal / S.rate : 0;
  const caja = cajaUsdReal + cajaVesInUsd;
  const inv = stock.reduce((a, x) => a + +x.valor_usd, 0);
  const cap = caja + inv + r.por_cobrar + loans.loansRecUsd - r.por_pagar - loans.loansPayUsd;
  const posTot = Math.max(0, cajaUsdReal) + Math.max(0, cajaVesInUsd);
  const pctUsd = posTot > 0 ? Math.round(Math.max(0, cajaUsdReal) / posTot * 100) : 0;
  const U = (n) => fmtCur(n);

  const GROUPS = [
    {
      title: 'Resultados y Tendencias',
      items: [
        {
          k: 'resultados',
          name: 'Estado de resultados',
          desc: 'Ingresos, costo, gastos y utilidad neta',
          val: U(neta),
          valCls: neta < 0 ? 'neg' : 'pos',
          tag: r.ingresos > 0 ? `${mg}% margen` : 'Período',
          ico: '<path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>'
        },
        {
          k: 'evolucion',
          name: 'Evolución mensual',
          desc: 'Mes a mes del año en curso y años anteriores',
          val: 'Mes a mes',
          valCls: '',
          tag: caracasDate().slice(0, 4),
          ico: '<path d="M3 17l6-6 4 4 8-8"/><path d="M17 7h4v4"/>'
        },
        {
          k: 'equilibrio',
          name: 'Libro de equilibrio',
          desc: 'Meta de ventas, histórico y simulador',
          val: 'Punto eq.',
          valCls: '',
          tag: 'Simulador',
          ico: '<path d="M12 3v18M4 7h16M6 7l-3 7h6l-3-7zm12 0l-3 7h6l-3-7z"/>'
        },
        {
          k: 'gastos',
          name: 'Gastos por tipo',
          desc: 'Fijos y variables del período',
          val: U(r.gastos),
          valCls: r.gastos > 0 ? 'neg' : '',
          tag: `${(r.gastos_por_tipo || []).length} tipos`,
          ico: '<path d="M20.59 13.41l-7.17 7.17a2 2 0 01-2.83 0L2 12V2h10l8.59 8.59a2 2 0 010 2.82z"/><circle cx="7" cy="7" r="1.5"/>'
        }
      ]
    },
    {
      title: 'Ventas y Cobranza',
      items: [
        {
          k: 'productos',
          name: 'Productos y categorías',
          desc: 'Unidades/litros, costo, ganancia y % margen',
          val: `${(r.top_productos || []).length} prod.`,
          valCls: '',
          tag: 'Detalle',
          ico: '<path d="M3 7l9-4 9 4v10l-9 4-9-4z"/><path d="M3 7l9 4 9-4M12 11v10"/>'
        },
        {
          k: 'clientes',
          name: 'Ventas por cliente',
          desc: 'Qué productos y volumen compró cada cliente',
          val: `${uniqClientsCnt} ${uniqClientsCnt === 1 ? 'cliente' : 'clientes'}`,
          valCls: '',
          tag: 'Por cliente',
          ico: '<path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75"/>'
        },
        {
          k: 'cobranza',
          name: 'Ventas vs. Cobranza',
          desc: 'Facturado, fiado y cobro efectivo',
          val: U(r.ingresos),
          valCls: '',
          tag: 'Flujo real',
          ico: '<path d="M2 7h20v12H2z"/><path d="M2 11h20M16 15h2"/>'
        },
        {
          k: 'metodos',
          name: 'Cobros por método',
          desc: 'Efectivo, Pago Móvil, Zelle y punto',
          val: `${r.num_ventas} ${r.num_ventas === 1 ? 'venta' : 'ventas'}`,
          valCls: '',
          tag: 'Desglose',
          ico: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h4"/>'
        },
        {
          k: 'diario',
          name: 'Ventas por día',
          desc: 'Gráfica diaria interactiva y detalle',
          val: `${(r.por_dia || []).length} ${(r.por_dia || []).length === 1 ? 'día' : 'días'}`,
          valCls: '',
          tag: 'Barras',
          ico: '<path d="M4 19V5M4 19h16M8 15v-4M13 15V8M18 15v-6"/>'
        }
      ]
    },
    {
      title: prodModOn ? 'Dinero, Producción y Patrimonio' : 'Dinero y Patrimonio',
      items: [
        {
          k: 'dinero',
          name: S.bimoneda !== false ? 'Dinero y divisas' : 'Dinero disponible',
          desc: S.bimoneda !== false ? 'Saldos y exposición cambiaria' : 'Saldos actuales por cuenta',
          val: U(caja),
          valCls: '',
          tag: S.bimoneda !== false && posTot > 0 ? `${pctUsd}% ${curLabel()}` : `${accs.length} ctas.`,
          ico: '<path d="M3 10l9-6 9 6M4 10h16v9H4zM8 14v5M12 14v5M16 14v5"/>'
        },
        {
          k: 'flujo',
          name: 'Movimiento de caja',
          desc: 'Entradas y salidas por cuenta',
          val: RANGES[RP.k] || 'Período',
          valCls: '',
          tag: 'Por cuenta',
          ico: '<path d="M7 16V4m0 0L3 8m4-4l4 4M17 8v12m0 0l4-4m-4 4l-4-4"/>'
        },
        {
          k: 'posicion',
          name: 'Posición y capital',
          desc: 'Activos, inventario, deudas y patrimonio neto hoy',
          val: U(cap),
          valCls: cap < 0 ? 'neg' : 'pos',
          tag: 'Hoy',
          ico: '<circle cx="12" cy="12" r="9"/><path d="M12 3v9l6 6"/>'
        },
        ...(prodModOn ? [{
          k: 'produccion',
          name: 'Producción e insumos',
          desc: 'Fabricado por producto y consumo de materias primas',
          val: U(r.costo_produccion || 0),
          valCls: '',
          tag: `${prodDoneCnt} ${prodDoneCnt === 1 ? 'lote' : 'lotes'}`,
          ico: '<path d="M9 3h6M10 3v6L4.5 19a1.5 1.5 0 001.3 2h12.4a1.5 1.5 0 001.3-2L14 9V3"/><path d="M7.5 15h9"/>'
        }] : [])
      ]
    }
  ];

  $('#view').innerHTML = `
    <div style="margin-bottom:.65rem">
      <h1 class="pt" style="margin:0 0 .15rem">Reportes</h1>
      <p class="mut" style="margin:0;font-size:.86rem">Toca cualquier cuadro para abrir ese reporte sin tener que bajar.</p>
    </div>
    ${rpPeriodBarHtml(from, to)}
    <div class="stack" style="gap:.95rem" id="repHub">
      ${GROUPS.map(g => `<section class="stack" style="gap:.45rem">
        <h2 class="sec" style="margin:.15rem 0 0">${esc(g.title)}</h2>
        <div class="rep-grid">
          ${g.items.map(it => `<button type="button" class="rep-tile" data-rep="${it.k}" data-nodelay="1">
            <div class="rep-tile-top">
              <span class="rep-ico">${repIco(it.ico)}</span>
              <span class="badge" style="font-size:.66rem">${esc(it.tag)}</span>
            </div>
            <b class="rep-tile-name">${esc(it.name)}</b>
            <small class="mut rep-tile-desc">${esc(it.desc)}</small>
            <div class="rep-tile-val ${it.valCls || ''}">${esc(it.val)}</div>
          </button>`).join('')}
        </div>
      </section>`).join('')}
    </div>
    <div class="card stack" style="margin-top:1rem;padding:.85rem 1rem;gap:.6rem">
      <div class="title-row">
        <span class="mut" style="font-size:.84rem">Exportar período: <b>${dmy(from)}</b> al <b>${dmy(to)}</b></span>
        <button type="button" class="lnk" id="rpHubWa" data-nodelay="1" style="font-size:.84rem">WhatsApp</button>
      </div>
      <div class="row" style="margin:0">
        <button type="button" class="btn" id="rpHubXlsx">Excel completo (.xlsx)</button>
        <button type="button" class="btn ghost" id="rpHubCsv">Ventas CSV</button>
        <button type="button" class="btn ghost" id="rpHubProdCsv">Productos CSV</button>
      </div>
    </div>`;

  bindRpPeriodBar();
  $('#repHub').onclick = (e) => {
    const b = e.target.closest('[data-rep]');
    if (!b) return;
    SUB.rep = b.dataset.rep;
    render();
  };
  $('#rpHubWa').onclick = () => run(() => shareFullReportWhatsApp(from, to));
  $('#rpHubXlsx').onclick = () => run(() => exportFullReportXlsx(from, to));
  $('#rpHubCsv').onclick = () => run(() => exportVentasCsv(from, to));
  $('#rpHubProdCsv').onclick = () => run(() => exportProductosCsv(from, to));
}
const viewReportes = viewReportesHub;

// ---------- Evolución mensual (Ventas - Costo - Gastos - Sueldos = Utilidad con gráficas individuales) ----------
const EV = {year: null}; // null = año calendario actual (se reinicia automáticamente en enero)
const MES_CORTO = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

async function viewEvolucionMensual() {
  const hoy = caracasDate();
  const baseDate = new Date(hoy + 'T12:00:00');
  const cy = baseDate.getFullYear(), cm = baseDate.getMonth();

  // Detectar años disponibles con movimientos (siempre incluye año actual y año pasado)
  const [sDates, eDates, pDates, set] = await Promise.all([
    db.from('sales').select('sale_date').neq('status', 'anulada').then(r => r.error ? [] : (r.data || [])),
    db.from('expenses').select('expense_date').neq('status', 'anulado').then(r => r.error ? [] : (r.data || [])),
    db.from('payroll_runs').select('pay_date').neq('status', 'anulada').then(r => r.error ? [] : (r.data || [])),
    q(db.from('settings').select('business_name,business_phone').eq('id', 1).single()).catch(() => ({}))
  ]);

  const yearSet = new Set([cy, cy - 1]);
  const addYr = (dt) => {
    const y = parseInt(String(dt || '').slice(0, 4), 10);
    if (Number.isFinite(y) && y >= 2000 && y <= cy) yearSet.add(y);
  };
  sDates.forEach(x => addYr(x.sale_date));
  eDates.forEach(x => addYr(x.expense_date));
  pDates.forEach(x => addYr(x.pay_date));
  const years = [...yearSet].sort((a, b) => b - a);

  const selYear = (EV.year != null && yearSet.has(Number(EV.year))) ? Number(EV.year) : cy;
  const isCurYear = selYear === cy;
  const lastMonthIdx = isCurYear ? cm : 11;

  // Generar solo los meses del año seleccionado (en el año actual: desde Enero hasta el mes en curso)
  const periods = [];
  for (let mo = 0; mo <= lastMonthIdx; mo++) {
    const d0 = new Date(selYear, mo, 1);
    const d1 = (isCurYear && mo === cm) ? baseDate : new Date(selYear, mo + 1, 0);
    periods.push({
      ym: `${selYear}-${String(mo + 1).padStart(2, '0')}`,
      short: MES_CORTO[mo],
      full: `${MES_CORTO[mo]} ${selYear}`,
      from: dstr(d0),
      to: dstr(d1)
    });
  }

  const reps = await Promise.all(periods.map(p => q(db.rpc('reporte_resumen', {p_from: p.from, p_to: p.to}))));

  const rows = periods.map((p, idx) => {
    const r = reps[idx] || {};
    const ventas = Number(r.ingresos || 0);
    const costo = Number(r.costo_ventas || 0);
    const gastos = Number(r.gastos || 0);
    const sueldos = Number(r.sueldos || 0);
    const utilidad = Math.round((ventas - costo - gastos - sueldos) * 100) / 100;
    const margen = ventas > 0 ? (utilidad / ventas * 100) : 0;
    return {
      ...p,
      ventas,
      costo,
      gastos,
      sueldos,
      utilidad,
      margen,
      num_ventas: Number(r.num_ventas || 0)
    };
  });

  const nMonths = rows.length;
  const sumOf = (k) => Math.round(rows.reduce((a, x) => a + Number(x[k] || 0), 0) * 100) / 100;
  const tot = {
    ventas: sumOf('ventas'),
    costo: sumOf('costo'),
    gastos: sumOf('gastos'),
    sueldos: sumOf('sueldos'),
    utilidad: sumOf('utilidad')
  };
  const avgOf = (k) => nMonths ? (tot[k] / nMonths) : 0;
  const totMargin = tot.ventas > 0 ? (tot.utilidad / tot.ventas * 100) : 0;
  const showSueldos = tot.sueldos > 0.005 || (typeof hasMod === 'function' && hasMod('payroll'));
  const hasProdMod = typeof hasMod === 'function' && hasMod('production');
  const costTitle = hasProdMod ? 'Costo de fabricación / ventas' : 'Costo de lo vendido';
  const costSub = hasProdMod
    ? 'Costo real de las unidades vendidas según tus fórmulas y compras'
    : 'Costo real de la mercancía vendida en cada mes';

  const U = (n) => fmtCur(n);
  const showBs = S.bimoneda !== false && Number(S.rate || 0) > 0;
  const pctTrend = (cur, prev) => {
    if (!prev || Math.abs(prev) < 0.01) return null;
    return Math.round(((cur - prev) / Math.abs(prev)) * 100);
  };
  const curRow = rows[rows.length - 1] || {};
  const prevRow = rows.length >= 2 ? rows[rows.length - 2] : null;
  const rangeLabel = rows.length === 1 ? rows[0].full : `${rows[0].full} a ${curRow.full}`;

  const renderEvoCard = ({key, title, sub, tone, signed = false, lowerBetter = false}) => {
    const vals = rows.map(r => Number(r[key] || 0));
    const totalVal = tot[key];
    const avgVal = avgOf(key);
    const curVal = Number(curRow[key] || 0);
    const prevVal = prevRow ? Number(prevRow[key] || 0) : null;
    const tr = prevVal !== null ? pctTrend(curVal, prevVal) : null;
    const pctSales = (!signed && key !== 'ventas' && tot.ventas > 0) ? Math.round((totalVal / tot.ventas) * 100) : null;

    let badgeHtml = '';
    if (signed) {
      badgeHtml = `<span class="badge ${totalVal >= 0 ? 'ok' : 'out'}">Margen ${fmt(totMargin, 0)}%</span>`;
    } else if (pctSales !== null) {
      badgeHtml = `<span class="badge">${pctSales}% de ventas</span>`;
    } else if (tr !== null) {
      const good = lowerBetter ? tr <= 0 : tr >= 0;
      badgeHtml = `<span class="badge ${good ? 'ok' : 'low'}">${tr > 0 ? '+' : ''}${tr}% vs ${esc(prevRow.short)}</span>`;
    }

    const hasNeg = signed && vals.some(v => v < -0.005);
    const maxAbs = Math.max(0.01, ...vals.map(v => Math.abs(v)));
    const allZero = vals.every(v => Math.abs(v) < 0.005);

    let chartHtml = '';
    if (allZero) {
      chartHtml = `<p class="mut" style="margin:.35rem 0 0;font-size:.84rem">Sin movimientos registrados en ${selYear}.</p>`;
    } else if (hasNeg) {
      chartHtml = `<div class="evo-chart split" data-evc="${key}">
        ${rows.map((r, i) => {
          const v = Number(r[key] || 0);
          const h = Math.abs(v) < 0.005 ? 0 : Math.max(8, Math.round((Math.abs(v) / maxAbs) * 100));
          const isCur = i === rows.length - 1;
          return `<button type="button" class="evo-col ${isCur ? 'sel' : ''}" data-evi="${i}" title="${esc(r.full)}: ${U(v)}">
            <span class="evo-half top">${v > 0 ? `<i class="pos" style="height:${h}%"></i>` : ''}</span>
            <span class="evo-zero"></span>
            <span class="evo-half bot">${v < 0 ? `<i class="neg" style="height:${h}%"></i>` : ''}</span>
            <small>${esc(r.short)}</small>
          </button>`;
        }).join('')}
      </div>`;
    } else {
      chartHtml = `<div class="evo-chart" data-evc="${key}">
        ${rows.map((r, i) => {
          const v = Number(r[key] || 0);
          const h = v <= 0.005 ? 3 : Math.max(8, Math.round((v / maxAbs) * 100));
          const isCur = i === rows.length - 1;
          return `<button type="button" class="evo-col ${isCur ? 'sel' : ''}" data-evi="${i}" title="${esc(r.full)}: ${U(v)}">
            <span class="evo-track"><i class="${tone} ${v <= 0.005 ? 'zero' : ''}" style="height:${h}%"></i></span>
            <small>${esc(r.short)}</small>
          </button>`;
        }).join('')}
      </div>`;
    }

    const defInfo = allZero
      ? ''
      : `<div class="evo-foot" data-evinfo="${key}"><span><b>${esc(curRow.full)}</b>: <b>${U(curVal)}</b>${showBs ? ` · ${fmtSec(curVal * S.rate)}` : ''}</span><span class="mut">Prom: ${U(avgVal)}/mes</span></div>`;

    return `<div class="card evo-card evo-${tone}">
      <div class="title-row" style="gap:.5rem;align-items:flex-start">
        <div style="flex:1;min-width:0">
          <div class="evo-kicker">${esc(title)}</div>
          <div class="evo-big ${signed ? (totalVal >= 0 ? 'pos' : 'neg') : ''}">${U(totalVal)}</div>
        </div>
        ${badgeHtml}
      </div>
      <small class="mut" style="display:block;margin:.1rem 0 .45rem">${esc(sub)}</small>
      ${chartHtml}
      ${defInfo}
    </div>`;
  };

  const eqItems = [
    {lbl: 'Ventas', val: U(tot.ventas), cls: ''},
    {lbl: '− Costo', val: U(tot.costo), cls: 'mut'},
    {lbl: '− Gastos', val: U(tot.gastos), cls: 'mut'},
    ...(showSueldos ? [{lbl: '− Sueldos', val: U(tot.sueldos), cls: 'mut'}] : []),
    {lbl: '= Utilidad', val: U(tot.utilidad), cls: tot.utilidad >= 0 ? 'pos' : 'neg', bold: true}
  ];

  $('#view').innerHTML = `
    <div class="chips sub" id="evYear">
      ${years.map(y => `<button type="button" data-y="${y}" class="${y === selYear ? 'on' : ''}">${y === cy ? `${y} (Este año)` : y}</button>`).join('')}
    </div>

    <div class="card stack" style="padding:.85rem 1rem">
      <div class="title-row">
        <span class="mut">Evolución <b>${selYear}</b>: <b>${esc(rangeLabel)}</b>${isCurYear ? ` <small>(${nMonths} ${nMonths === 1 ? 'mes' : 'meses'})</small>` : ''}</span>
        <button type="button" class="lnk" id="evWa" style="padding:0">WhatsApp</button>
      </div>
      <div class="evo-eq">
        ${eqItems.map(x => `<div class="evo-eq-item ${x.bold ? 'res' : ''}"><span>${esc(x.lbl)}</span><b class="${x.cls}">${x.val}</b></div>`).join('')}
      </div>
      <div class="row" style="margin:0">
        <button type="button" class="btn" id="evXlsx" style="min-height:40px;font-size:.88rem">Exportar Excel (.xlsx)</button>
      </div>
    </div>

    ${renderEvoCard({key: 'ventas', title: 'Ventas (sin IVA)', sub: 'Ingresos netos por ventas de cada mes (toca una barra para ver el detalle)', tone: 'sales'})}
    ${renderEvoCard({key: 'costo', title: costTitle, sub: costSub, tone: 'cost', lowerBetter: true})}
    ${renderEvoCard({key: 'gastos', title: 'Gastos operativos', sub: 'Alquiler, servicios, transporte, insumos de oficina y demás gastos', tone: 'exp', lowerBetter: true})}
    ${showSueldos ? renderEvoCard({key: 'sueldos', title: 'Sueldos / Nómina', sub: 'Pagos de nómina y adelantos entregados al personal en cada mes', tone: 'pay', lowerBetter: true}) : ''}
    ${renderEvoCard({key: 'utilidad', title: 'Utilidad neta', sub: `Resultado final: Ventas − Costo − Gastos${showSueldos ? ' − Sueldos' : ''}`, tone: 'profit', signed: true})}

    <div class="card">
      <h2>Comparativo mes a mes (${selYear})</h2>
      <div class="scroll">
        <table>
          <thead>
            <tr>
              <th>Mes</th>
              <th class="n">Ventas</th>
              <th class="n">Costo</th>
              <th class="n">Gastos</th>
              ${showSueldos ? '<th class="n">Sueldos</th>' : ''}
              <th class="n">Utilidad</th>
              <th class="n">Margen</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map(r => `<tr>
              <td><b>${esc(r.full)}</b></td>
              <td class="n">${U(r.ventas)}</td>
              <td class="n">${U(r.costo)}</td>
              <td class="n">${U(r.gastos)}</td>
              ${showSueldos ? `<td class="n">${U(r.sueldos)}</td>` : ''}
              <td class="n"><b class="${r.utilidad >= 0 ? 'pos' : 'neg'}">${U(r.utilidad)}</b></td>
              <td class="n">${r.ventas > 0 ? fmt(r.margen, 0) + '%' : '—'}</td>
            </tr>`).join('')}
            <tr style="font-weight:800;border-top:2px solid var(--line)">
              <td>Total ${selYear} (${nMonths} ${nMonths === 1 ? 'mes' : 'meses'})</td>
              <td class="n">${U(tot.ventas)}</td>
              <td class="n">${U(tot.costo)}</td>
              <td class="n">${U(tot.gastos)}</td>
              ${showSueldos ? `<td class="n">${U(tot.sueldos)}</td>` : ''}
              <td class="n"><span class="${tot.utilidad >= 0 ? 'pos' : 'neg'}">${U(tot.utilidad)}</span></td>
              <td class="n">${tot.ventas > 0 ? fmt(totMargin, 0) + '%' : '—'}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>`;

  $('#evYear').onclick = (e) => {
    const b = e.target.closest('[data-y]'); if (!b) return;
    const yr = Number(b.dataset.y);
    EV.year = yr === cy ? null : yr;
    render();
  };

  // Interacción en cada gráfica individual al tocar una barra
  document.querySelectorAll('.evo-chart[data-evc]').forEach(chartEl => {
    chartEl.onclick = (e) => {
      const col = e.target.closest('.evo-col[data-evi]'); if (!col) return;
      const key = chartEl.dataset.evc;
      const idx = +col.dataset.evi;
      const r = rows[idx]; if (!r) return;
      chartEl.querySelectorAll('.evo-col').forEach(x => x.classList.toggle('sel', x === col));
      const v = Number(r[key] || 0);
      const infoEl = document.querySelector(`[data-evinfo="${key}"]`);
      if (infoEl) {
        const extra = key === 'utilidad' && r.ventas > 0
          ? `Margen: ${fmt(r.margen, 0)}%`
          : (key !== 'ventas' && r.ventas > 0 ? `${Math.round((v / r.ventas) * 100)}% de ventas` : `${r.num_ventas} ventas`);
        infoEl.innerHTML = `<span><b>${esc(r.full)}</b>: <b class="${key === 'utilidad' ? (v >= 0 ? 'pos' : 'neg') : ''}">${U(v)}</b>${showBs ? ` · ${fmtSec(v * S.rate)}` : ''}</span><span class="mut">${extra}</span>`;
      }
    };
  });

  $('#evWa').onclick = () => {
    const lines = [
      `*EVOLUCIÓN MENSUAL ${selYear} — ${String(set?.business_name || 'Mi negocio').toUpperCase()}*`,
      rangeLabel,
      '',
      `• Ventas: ${U(tot.ventas)} (prom. ${U(avgOf('ventas'))}/mes)`,
      `• ${costTitle}: -${U(tot.costo)}`,
      `• Gastos operativos: -${U(tot.gastos)}`,
      showSueldos ? `• Sueldos / Nómina: -${U(tot.sueldos)}` : '',
      `*• Utilidad neta: ${U(tot.utilidad)}* (${fmt(totMargin, 0)}% margen)`,
      '',
      '*Detalle por mes:*',
      ...rows.map(r => `• ${r.full}: Ventas ${U(r.ventas)} | Utilidad ${U(r.utilidad)}${r.ventas > 0 ? ` (${fmt(r.margen, 0)}%)` : ''}`)
    ];
    window.open(`https://wa.me/${waDigits(set?.business_phone || '')}?text=${encodeURIComponent(lines.filter(Boolean).join('\n'))}`, '_blank');
  };

  $('#evXlsx').onclick = () => run(async () => {
    const cc = curCode();
    const headers = ['Mes', `Ventas (${cc})`, `${costTitle} (${cc})`, `Gastos (${cc})`, ...(showSueldos ? [`Sueldos (${cc})`] : []), `Utilidad neta (${cc})`, 'Margen %', 'Nro. ventas'];
    const dataRows = rows.map(r => [
      r.full, r.ventas, r.costo, r.gastos,
      ...(showSueldos ? [r.sueldos] : []),
      r.utilidad,
      r.ventas > 0 ? Math.round(r.margen * 10) / 10 : 0,
      r.num_ventas
    ]);
    const totRow = [
      `TOTAL ${selYear} (${nMonths} ${nMonths === 1 ? 'mes' : 'meses'})`, tot.ventas, tot.costo, tot.gastos,
      ...(showSueldos ? [tot.sueldos] : []),
      tot.utilidad,
      tot.ventas > 0 ? Math.round(totMargin * 10) / 10 : 0,
      rows.reduce((a, r) => a + r.num_ventas, 0)
    ];
    const avgRow = [
      'PROMEDIO MENSUAL',
      Math.round(avgOf('ventas') * 100) / 100,
      Math.round(avgOf('costo') * 100) / 100,
      Math.round(avgOf('gastos') * 100) / 100,
      ...(showSueldos ? [Math.round(avgOf('sueldos') * 100) / 100] : []),
      Math.round(avgOf('utilidad') * 100) / 100,
      '', ''
    ];
    await exportExcelSheets(`evolucion_mensual_${selYear}_${hoy}.xlsx`, [
      {name: `Evolucion ${selYear}`, rows: [[`EVOLUCIÓN MENSUAL ${selYear}`, set?.business_name || 'Mi negocio'], ['Período', rangeLabel], [], headers, ...dataRows, [], totRow, avgRow]}
    ]);
  });
}

// ---------- Libro de Equilibrio (Punto de equilibrio mensual, histórico y simulador) ----------
const EQ = {scope: 'fixed'}; // 'fixed' (costos fijos + nómina) | 'all' (todos los gastos + nómina)

async function viewEquilibrio() {
  const hoy = caracasDate();
  const baseDate = new Date(hoy + 'T12:00:00');
  const cy = baseDate.getFullYear(), cm = baseDate.getMonth();
  const curYm = `${cy}-${String(cm + 1).padStart(2, '0')}`;
  const daysInMonth = new Date(cy, cm + 1, 0).getDate();
  const dayOfMonth = Math.max(1, Math.min(daysInMonth, baseDate.getDate()));
  const daysLeft = Math.max(1, daysInMonth - dayOfMonth + 1);
  const payrollMod = typeof hasMod === 'function' && hasMod('payroll');

  const periods = [];
  for (let i = 5; i >= 0; i--) {
    const d0 = new Date(cy, cm - i, 1);
    const d1 = i === 0 ? baseDate : new Date(cy, cm - i + 1, 0);
    const yr = d0.getFullYear(), mo = d0.getMonth();
    periods.push({
      ym: `${yr}-${String(mo + 1).padStart(2, '0')}`,
      short: MES_CORTO[mo],
      full: `${MES_CORTO[mo]} ${yr}`,
      from: dstr(d0),
      to: dstr(d1),
      isCur: i === 0,
      days: new Date(yr, mo + 1, 0).getDate()
    });
  }

  const from3m = periods[Math.max(0, periods.length - 3)].from;
  const [reps, recs, emps, prods, set, recentSales] = await Promise.all([
    Promise.all(periods.map(p => q(db.rpc('reporte_resumen', {p_from: p.from, p_to: p.to})))),
    db.from('recurring_expenses').select('*').eq('active', true).order('due_day').then(r => r.error ? [] : (r.data || [])),
    payrollMod ? db.from('employees').select('id,name,pay_type,salary_usd,active').eq('active', true).then(r => r.error ? [] : (r.data || [])) : Promise.resolve([]),
    db.from('products').select('id,name,unit,sale_price_usd,avg_cost_usd,auto_cost_usd,manual_cost_usd,is_service,is_combo,track_inventory,product_categories(name,sells_regularly)').eq('active', true)
      .then(r => r.error ? q(db.from('products').select('id,name,unit,sale_price_usd,avg_cost_usd,is_service').eq('active', true)) : (r.data || [])),
    q(db.from('settings').select('business_name,business_phone,min_margin_percent').eq('id', 1).single()).catch(() => ({})),
    q(db.from('sales').select('id,subtotal_usd,discount_usd,status').gte('sale_date', from3m).lte('sale_date', hoy).neq('status', 'anulada')).catch(() => [])
  ]);

  const U = (n) => fmtCur(n);
  const showBs = S.bimoneda !== false && Number(S.rate || 0) > 0;
  const recToUsd = (rc) => {
    const amt = Number(rc.amount || 0);
    if (!(amt > 0)) return 0;
    if (String(rc.currency || 'USD').toUpperCase() === 'USD') return amt;
    return Number(S.rate || 0) > 0 ? amt / Number(S.rate) : 0;
  };
  const empMonthlyUsd = (e) => {
    const sal = Number(e.salary_usd || 0);
    if (!(sal > 0)) return 0;
    const pt = String(e.pay_type || 'mensual').toLowerCase();
    if (pt === 'semanal') return sal * (52 / 12);
    if (pt === 'quincenal') return sal * 2;
    return sal;
  };

  // Analizar cada mes del libro histórico
  const monthRows = periods.map((p, idx) => {
    const r = reps[idx] || {};
    const ventas = Number(r.ingresos || 0);
    const costo = Number(r.costo_ventas || 0);
    const bruta = ventas - costo;
    const mb = ventas > 0.01 ? (bruta / ventas * 100) : 0;
    const fijosPag = (r.gastos_por_tipo || []).filter(x => x.fijo).reduce((a, x) => a + Number(x.total || 0), 0);
    const varPag = (r.gastos_por_tipo || []).filter(x => !x.fijo).reduce((a, x) => a + Number(x.total || 0), 0);
    const gastosTot = Number(r.gastos || 0);
    const sueldos = Number(r.sueldos || 0);
    const numVentas = Number(r.num_ventas || 0);
    return {...p, ventas, costo, bruta, mb, fijosPag, varPag, gastosTot, sueldos, numVentas};
  });

  const cur = monthRows[monthRows.length - 1];
  const pendingRecs = (recs || []).filter(rc => rc.last_paid_ym !== curYm);
  const pendingRecUsd = Math.round(pendingRecs.reduce((s, rc) => s + recToUsd(rc), 0) * 100) / 100;
  const estNominaMes = Math.round((emps || []).reduce((s, e) => s + empMonthlyUsd(e), 0) * 100) / 100;
  const nominaMes = Math.round(Math.max(cur.sueldos, estNominaMes) * 100) / 100;
  const pendingNominaMes = Math.max(0, Math.round((nominaMes - cur.sueldos) * 100) / 100);
  const showSueldos = payrollMod || nominaMes > 0.01 || monthRows.some(x => x.sueldos > 0.01);

  const scope = EQ.scope === 'all' ? 'all' : 'fixed';
  const curCostosCubrir = Math.round((cur.fijosPag + pendingRecUsd + nominaMes + (scope === 'all' ? cur.varPag : 0)) * 100) / 100;

  // Margen bruto de referencia (mes actual si tiene >=3 ventas, sino promedio 3 meses, 6 meses, catálogo o meta)
  const last3 = monthRows.slice(-3);
  const s3V = last3.reduce((a, x) => a + x.ventas, 0);
  const s3B = last3.reduce((a, x) => a + x.bruta, 0);
  const avg3Mb = s3V > 0.01 ? (s3B / s3V * 100) : 0;
  const s6V = monthRows.reduce((a, x) => a + x.ventas, 0);
  const s6B = monthRows.reduce((a, x) => a + x.bruta, 0);
  const avg6Mb = s6V > 0.01 ? (s6B / s6V * 100) : 0;

  const isNonSale = (p) => (typeof isRawMaterialProd === 'function')
    ? isRawMaterialProd(p)
    : (p.product_categories?.sells_regularly === false);
  const prodCost = (p) => Number(p?.auto_cost_usd ?? p?.avg_cost_usd ?? p?.manual_cost_usd ?? 0);
  const sellableProds = (prods || []).filter(p => !isNonSale(p) && Number(p.sale_price_usd || 0) > 0);
  const validCatProds = sellableProds.filter(p => {
    const c = prodCost(p);
    return c > 0 && Number(p.sale_price_usd) > c;
  });
  const catMb = validCatProds.length
    ? (validCatProds.reduce((a, p) => a + ((Number(p.sale_price_usd) - prodCost(p)) / Number(p.sale_price_usd) * 100), 0) / validCatProds.length)
    : 0;

  let refMb = 0, refMbSrc = '';
  if (cur.numVentas >= 3 && cur.mb > 0.5) {
    refMb = cur.mb; refMbSrc = `Margen bruto de ${cur.short} (${cur.numVentas} ventas)`;
  } else if (avg3Mb > 0.5) {
    refMb = avg3Mb; refMbSrc = 'Promedio últimos 3 meses';
  } else if (cur.mb > 0.5) {
    refMb = cur.mb; refMbSrc = `Margen bruto de ${cur.short}`;
  } else if (avg6Mb > 0.5) {
    refMb = avg6Mb; refMbSrc = 'Promedio últimos 6 meses';
  } else if (catMb > 0.5) {
    refMb = catMb; refMbSrc = 'Margen promedio del catálogo';
  } else {
    refMb = Math.max(5, Number(set?.min_margin_percent || 30));
    refMbSrc = 'Margen mínimo configurado (sin historial de ventas)';
  }

  const peMes = (curCostosCubrir > 0.01 && refMb > 0.5) ? Math.round((curCostosCubrir / (refMb / 100)) * 100) / 100 : 0;
  const pctMes = peMes > 0.01 ? Math.round((cur.ventas / peMes) * 100) : 0;
  const barPct = peMes > 0.01 ? Math.min(100, Math.max(cur.ventas > 0 ? 3 : 0, Math.round((cur.ventas / peMes) * 100))) : 0;
  const reached = peMes > 0.01 && cur.ventas >= peMes - 0.01;
  const faltaMes = Math.max(0, Math.round((peMes - cur.ventas) * 100) / 100);
  const colchonMes = Math.max(0, Math.round((cur.ventas - peMes) * 100) / 100);
  const gananciaSobreEq = Math.round((colchonMes * (refMb / 100)) * 100) / 100;
  const metaDiariaRest = faltaMes > 0.01 ? (faltaMes / daysLeft) : 0;
  const metaDiariaMes = peMes > 0.01 ? (peMes / daysInMonth) : 0;

  // Ticket promedio (mes actual si >= 3 ventas, sino últimos 3 meses)
  const s3Num = last3.reduce((a, x) => a + x.numVentas, 0);
  const ticketProm = cur.numVentas >= 3
    ? (cur.ventas / cur.numVentas)
    : (s3Num > 0 ? (s3V / s3Num) : (cur.numVentas > 0 ? (cur.ventas / cur.numVentas) : 0));
  const ventasEqMes = (peMes > 0.01 && ticketProm > 0.01) ? Math.ceil(peMes / ticketProm) : 0;
  const ventasFaltan = (faltaMes > 0.01 && ticketProm > 0.01) ? Math.ceil(faltaMes / ticketProm) : 0;

  // Equivalencia en productos principales (top 5 vendidos en 3 meses, o top del catálogo con margen positivo)
  const saleMap3 = new Map((recentSales || []).map(s => [Number(s.id), s]));
  const saleIds3 = (recentSales || []).map(s => s.id);
  const prodById = new Map((prods || []).map(p => [Number(p.id), p]));
  const prodStats = {};
  for (let i = 0; i < saleIds3.length; i += 150) {
    const chunk = saleIds3.slice(i, i + 150);
    const its = await db.from('sale_items').select('sale_id,product_id,quantity,unit_price_usd,unit_cost_usd').in('sale_id', chunk).then(r => r.error ? [] : (r.data || []));
    its.forEach(it => {
      const pid = Number(it.product_id || 0);
      if (!pid) return;
      const p = prodById.get(pid);
      if (!p || isNonSale(p)) return;
      const s = saleMap3.get(Number(it.sale_id));
      const ratio = Number(s?.subtotal_usd || 0) > 0 ? Math.max(0, 1 - Number(s.discount_usd || 0) / Number(s.subtotal_usd || 1)) : 1;
      const qn = Number(it.quantity || 0);
      if (!(qn > 0)) return;
      const rev = qn * Number(it.unit_price_usd || 0) * ratio;
      const cost = qn * Number(it.unit_cost_usd ?? prodCost(p));
      const b = prodStats[pid] || (prodStats[pid] = {pid, name: p.name, unit: p.unit || 'und', qty: 0, rev: 0, gain: 0});
      b.qty += qn; b.rev += rev; b.gain += (rev - cost);
    });
  }
  let topProdEq = Object.values(prodStats)
    .map(x => ({...x, unitGain: x.qty > 0 ? (x.gain / x.qty) : 0}))
    .filter(x => x.unitGain > 0.005)
    .sort((a, b) => b.gain - a.gain)
    .slice(0, 5);
  let topProdSource = 'Tus productos más rentables de los últimos 3 meses';
  if (!topProdEq.length && validCatProds.length) {
    topProdEq = validCatProds
      .map(p => ({pid: p.id, name: p.name, unit: p.unit || 'und', unitGain: Number(p.sale_price_usd) - prodCost(p)}))
      .sort((a, b) => b.unitGain - a.unitGain)
      .slice(0, 5);
    topProdSource = 'Según los precios y costos actuales de tu catálogo';
  }

  // Enriquecer libro histórico (6 meses)
  const histRows = monthRows.map(m => {
    const costos = m.isCur
      ? curCostosCubrir
      : Math.round((m.fijosPag + m.sueldos + (scope === 'all' ? m.varPag : 0)) * 100) / 100;
    const mbUse = m.mb > 0.5 ? m.mb : refMb;
    const eqVal = (costos > 0.01 && mbUse > 0.5) ? Math.round((costos / (mbUse / 100)) * 100) / 100 : 0;
    const diff = eqVal > 0.01 ? Math.round((m.ventas - eqVal) * 100) / 100 : 0;
    const ok = eqVal > 0.01 && m.ventas >= eqVal - 0.01;
    return {...m, costos, mbUse, mbOwn: m.mb > 0.5, eqVal, diff, ok};
  });
  const evalHist = histRows.filter(x => !x.isCur && x.eqVal > 0.01);
  const okMonths = evalHist.filter(x => x.ok).length;

  const L = (a, b, c = '') => `<div class="rl ${c}"><span>${a}</span><b>${b}</b></div>`;
  const barCls = reached ? 'ok' : pctMes >= 55 ? '' : 'warn';

  $('#view').innerHTML = `
  <div class="card stack" style="padding:.85rem 1rem;gap:.65rem">
    <div class="title-row" style="gap:.5rem">
      <div>
        <b style="font-size:.98rem">Libro de equilibrio · ${esc(cur.full)}</b>
        <small class="mut" style="display:block">Día ${dayOfMonth} de ${daysInMonth} · ${daysLeft === 1 ? 'Último día del mes' : `Quedan ${daysLeft} días`}</small>
      </div>
      <button class="lnk" id="eqWa" data-nodelay="1">Compartir WhatsApp</button>
    </div>
    <div class="v-seg" id="eqScope" role="group" aria-label="Base de costos para equilibrio">
      <button type="button" data-sc="fixed" class="${scope === 'fixed' ? 'on' : ''}">Costos fijos${showSueldos ? ' + nómina' : ''}</button>
      <button type="button" data-sc="all" class="${scope === 'all' ? 'on' : ''}">Todos los gastos</button>
    </div>
    <div class="row" style="margin:0">
      <button type="button" class="btn" id="eqXlsx">Exportar Excel (.xlsx)</button>
      <button type="button" class="btn ghost" id="eqGoFin">Gestionar gastos fijos</button>
    </div>
  </div>

  <div class="card stack" style="gap:.65rem">
    <div class="title-row">
      <h2 style="margin:0">Termómetro de ${esc(cur.full)}</h2>
      ${peMes > 0.01
        ? `<span class="badge ${reached ? 'ok' : (pctMes >= 55 ? 'prep' : 'low')}">${reached ? 'Superado (' + pctMes + '%)' : pctMes + '% cubierto'}</span>`
        : '<span class="badge">Sin costos fijos</span>'}
    </div>
    ${peMes > 0.01 ? `
      <div class="v-tot-main">
        <div>
          <small class="mut" style="display:block">Punto de equilibrio del mes</small>
          <span class="big">${U(peMes)}</span>
          ${showBs ? `<small class="mut" style="display:block">${fmtSec(peMes * S.rate)}</small>` : ''}
        </div>
        <div style="text-align:right">
          <small class="mut" style="display:block">Llevas vendido</small>
          <b class="${reached ? 'pos' : ''}" style="font-size:1.25rem">${U(cur.ventas)}</b>
          ${showBs ? `<small class="mut" style="display:block">${fmtSec(cur.ventas * S.rate)}</small>` : ''}
        </div>
      </div>
      <div class="eq-bar"><i class="${barCls}" style="width:${barPct}%"></i></div>
      <div class="stats" style="margin:0">
        <div class="stat ${reached ? '' : 'warn'}">
          <span>${reached ? 'Colchón sobre equilibrio' : 'Te falta por vender'}</span>
          <b class="${reached ? 'pos' : ''}">${reached ? '+' + U(colchonMes) : U(faltaMes)}</b>
          <span>${reached ? `Ganancia est.: +${U(gananciaSobreEq)}` : `${100 - Math.min(100, pctMes)}% restante`}</span>
        </div>
        <div class="stat">
          <span>${reached ? 'Equilibrio diario base' : 'Ritmo diario necesario'}</span>
          <b>${U(reached ? metaDiariaMes : metaDiariaRest)}</b>
          <span>${reached ? `Promedio en ${daysInMonth} días` : `Por día (${daysLeft} ${daysLeft === 1 ? 'día restante' : 'días restantes'})`}</span>
        </div>
      </div>
      <p class="mut" style="margin:0;font-size:.86rem;line-height:1.4">
        ${reached
          ? `¡Excelente! Ya cubriste tus <b>${U(curCostosCubrir)}</b> en ${scope === 'all' ? 'gastos operativos' : 'costos fijos'} de ${esc(cur.short)}. Cada dólar adicional vendido aporta aprox. <b>${fmt(refMb, 0)}¢</b> de utilidad neta.`
          : `Para cerrar ${esc(cur.short)} sin pérdidas necesitas vender <b>${U(faltaMes)}</b> más antes de fin de mes (unos <b>${U(metaDiariaRest)}/día</b>).`}
      </p>` : `
      <p class="mut" style="margin:0;line-height:1.45">
        ${curCostosCubrir <= 0.01
          ? `Aún no tienes <b>gastos fijos programados</b> ni gastos marcados como fijos en ${esc(cur.short)}${cur.varPag > 0.01 ? ` (tienes <b>${U(cur.varPag)}</b> en gastos variables)` : ''}.`
          : 'Aún no hay margen bruto positivo registrado para calcular el equilibrio.'}
      </p>
      <div class="row" style="margin:0">
        ${cur.varPag > 0.01 && scope === 'fixed' ? '<button type="button" class="btn" id="eqUseAllBtn">Calcular con todos mis gastos</button>' : ''}
        <button type="button" class="btn ghost" id="eqAddFixBtn">Configurar gastos fijos</button>
      </div>`}
  </div>

  <div class="card">
    <h2>Base de costos y margen (${esc(cur.short)})</h2>
    ${L('Gastos fijos ya registrados', U(cur.fijosPag))}
    ${L(`Gastos fijos programados pendientes (${pendingRecs.length})`, U(pendingRecUsd))}
    ${scope === 'all' ? L('Otros gastos operativos (variables)', U(cur.varPag)) : ''}
    ${showSueldos ? L(`Nómina mensual${pendingNominaMes > 0.01 ? ` (${U(cur.sueldos)} pag. + ${U(pendingNominaMes)} est.)` : ''}`, U(nominaMes)) : ''}
    ${L('Total costos a cubrir este mes', U(curCostosCubrir), 'tot')}
    ${L('Margen bruto usado', `${fmt(refMb, 1)}%`)}
    <small class="mut" style="display:block;margin-top:.35rem">Referencia de margen: <b>${esc(refMbSrc)}</b>. Fórmula: Costos a cubrir &divide; Margen bruto.</small>
  </div>

  <div class="card stack" style="gap:.6rem">
    <h2 style="margin:0">Equivalencia práctica</h2>
    ${peMes > 0.01 && ticketProm > 0.01 ? `
      <div>
        ${L('Ticket promedio por venta', U(ticketProm))}
        ${L('Ventas necesarias en el mes', `<b>${ventasEqMes} ${ventasEqMes === 1 ? 'venta' : 'ventas'}</b> (~${fmt(ventasEqMes / daysInMonth, 1)}/día)`)}
        ${!reached && ventasFaltan > 0 ? L(`Ventas que faltan este mes (${daysLeft} días)`, `<span class="warn">${ventasFaltan} ${ventasFaltan === 1 ? 'venta' : 'ventas'}</span> (~${fmt(ventasFaltan / daysLeft, 1)}/día)`) : ''}
      </div>` : `<small class="mut">Registra algunas ventas y gastos fijos para calcular cuántas ventas promedio cubren tu equilibrio.</small>`}
    ${peMes > 0.01 && topProdEq.length ? `
      <div class="stack" style="gap:.3rem">
        <small class="mut"><b>En unidades de tus productos clave</b> (${esc(topProdSource)}):</small>
        <div class="scroll"><table>
          <thead><tr><th>Producto</th><th class="n">Gana / und</th><th class="n">Para equilibrio</th><th class="n">Por día</th></tr></thead>
          <tbody>${topProdEq.map(p => {
            const uNeed = Math.ceil(curCostosCubrir / p.unitGain);
            const uDay = uNeed / daysInMonth;
            return `<tr>
              <td><b>${esc(p.name)}</b></td>
              <td class="n pos">${U(p.unitGain)}</td>
              <td class="n"><b>${qty(uNeed)} ${esc(p.unit)}</b></td>
              <td class="n mut">${fmt(uDay, 1)} ${esc(p.unit)}/día</td>
            </tr>`;
          }).join('')}</tbody>
        </table></div>
        <small class="mut">Referencia si cubrieras todos tus costos solo con ese producto; en el negocio real se combinan entre todos.</small>
      </div>` : ''}
  </div>

  <div class="card stack" style="gap:.55rem">
    <div class="title-row">
      <h2 style="margin:0">Libro histórico (últimos 6 meses)</h2>
      ${evalHist.length ? `<span class="badge ${okMonths >= Math.ceil(evalHist.length / 2) ? 'ok' : 'low'}">${okMonths}/${evalHist.length} superados</span>` : ''}
    </div>
    <div class="scroll"><table>
      <thead><tr><th>Mes</th><th class="n">Costos</th><th class="n">Margen</th><th class="n">Equilibrio</th><th class="n">Vendido</th><th class="n">Estado</th></tr></thead>
      <tbody>${histRows.slice().reverse().map(m => {
        let stHtml = '<span class="mut">—</span>';
        if (m.eqVal > 0.01) {
          if (m.ok) stHtml = `<span class="pos"><b>+${U(m.diff)}</b></span>`;
          else if (m.isCur) stHtml = `<span class="warn">En curso (${Math.round(m.ventas / m.eqVal * 100)}%)</span>`;
          else stHtml = `<span class="neg"><b>${U(m.diff)}</b></span>`;
        } else if (m.ventas > 0.01) {
          stHtml = '<span class="mut">Sin fijos</span>';
        }
        return `<tr>
          <td><b>${esc(m.full)}</b>${m.isCur ? ' <small class="mut">(hoy)</small>' : ''}</td>
          <td class="n">${U(m.costos)}</td>
          <td class="n">${m.mbUse > 0.5 ? fmt(m.mbUse, 0) + '%' + (m.mbOwn ? '' : '*') : '—'}</td>
          <td class="n">${m.eqVal > 0.01 ? U(m.eqVal) : '—'}</td>
          <td class="n"><b>${U(m.ventas)}</b></td>
          <td class="n">${stHtml}</td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>
    <small class="mut">El mes en curso incluye gastos fijos programados pendientes y nómina estimada. Los meses cerrados usan sus costos y ventas reales.</small>
  </div>

  <div class="card stack" style="gap:.65rem">
    <div class="title-row">
      <h2 style="margin:0">Simulador "¿Qué pasa si...?"</h2>
      <button type="button" class="lnk" id="eqSimReset" data-nodelay="1" style="font-size:.82rem">Restablecer</button>
    </div>
    <small class="mut" style="margin-top:-.35rem">Prueba escenarios de gastos, margen o meta de ganancia sin cambiar tus datos reales.</small>
    <div class="grid">
      <label>Costos fijos al mes (${esc(curLabel())})<input id="eqSimFix" type="number" step="1" min="0" value="${curCostosCubrir > 0 ? Math.round(curCostosCubrir * 100) / 100 : ''}"></label>
      <label>Margen bruto (%)<input id="eqSimMb" type="number" step="0.5" min="1" max="99" value="${Math.round(refMb * 10) / 10}"></label>
      <label>Meta de ganancia neta (${esc(curLabel())})<input id="eqSimGoal" type="number" step="10" min="0" value="0" placeholder="Ej: 500"></label>
    </div>
    <div class="eq-sim-out stack" id="eqSimOut"></div>
  </div>`;

  const paintSim = () => {
    const out = $('#eqSimOut');
    if (!out) return;
    const sFix = Math.max(0, +$('#eqSimFix').value || 0);
    const sMb = Math.min(99, Math.max(0, +$('#eqSimMb').value || 0));
    const sGoal = Math.max(0, +$('#eqSimGoal').value || 0);
    if (!(sMb > 0)) {
      out.innerHTML = '<small class="mut">Indica un margen bruto mayor a 0% para simular.</small>';
      return;
    }
    const sPe = sFix > 0 ? (sFix / (sMb / 100)) : 0;
    const sDay = sPe / 30;
    const diffReal = peMes > 0.01 ? (sPe - peMes) : 0;
    const sGoalSales = sGoal > 0 ? ((sFix + sGoal) / (sMb / 100)) : 0;
    out.innerHTML = `
      <div class="rl" style="padding:.25rem 0">
        <span>Equilibrio simulado (al mes)</span>
        <b>${U(sPe)}${showBs ? ` <small class="mut">(${fmtSec(sPe * S.rate)})</small>` : ''}</b>
      </div>
      <div class="rl" style="padding:.25rem 0${sGoal > 0 ? '' : ';border:0'}">
        <span>Meta diaria (base 30 días)</span>
        <b>${U(sDay)}/día</b>
      </div>
      ${sGoal > 0 ? `<div class="rl tot" style="padding:.35rem 0 0">
        <span>Ventas para ganar ${U(sGoal)} netos</span>
        <b class="pos">${U(sGoalSales)} <small class="mut" style="font-weight:600">(${U(sGoalSales / 30)}/día)</small></b>
      </div>` : ''}
      ${peMes > 0.01 && Math.abs(diffReal) > 0.5 ? `<small class="${diffReal < 0 ? 'pos' : 'warn'}" style="display:block;margin-top:.15rem">
        ${diffReal < 0 ? `Bajaría tu punto de equilibrio en <b>${U(-diffReal)}/mes</b> menos por vender.` : `Subiría tu punto de equilibrio en <b>+${U(diffReal)}/mes</b> adicionales por vender.`}
      </small>` : ''}`;
  };
  paintSim();
  ['eqSimFix', 'eqSimMb', 'eqSimGoal'].forEach(id => $('#' + id)?.addEventListener('input', paintSim));
  $('#eqSimReset').onclick = () => {
    $('#eqSimFix').value = curCostosCubrir > 0 ? Math.round(curCostosCubrir * 100) / 100 : '';
    $('#eqSimMb').value = Math.round(refMb * 10) / 10;
    $('#eqSimGoal').value = 0;
    paintSim();
  };

  $('#eqScope').onclick = (e) => {
    const b = e.target.closest('[data-sc]'); if (!b) return;
    if (b.dataset.sc === EQ.scope) return;
    EQ.scope = b.dataset.sc;
    render();
  };
  const goGastos = () => { SUB.fin = 'gastos'; go('finanzas'); };
  if ($('#eqGoFin')) $('#eqGoFin').onclick = goGastos;
  if ($('#eqAddFixBtn')) $('#eqAddFixBtn').onclick = goGastos;
  if ($('#eqUseAllBtn')) $('#eqUseAllBtn').onclick = () => { EQ.scope = 'all'; render(); };

  $('#eqWa').onclick = () => {
    const lines = [
      `*LIBRO DE EQUILIBRIO — ${String(set?.business_name || 'Mi negocio').toUpperCase()}*`,
      `Mes actual: ${cur.full} (día ${dayOfMonth}/${daysInMonth})`,
      `Base: ${scope === 'all' ? 'Todos los gastos operativos' : 'Costos fijos' + (showSueldos ? ' + nómina' : '')}`,
      '',
      `• Costos a cubrir: ${U(curCostosCubrir)}`,
      `• Margen bruto ref.: ${fmt(refMb, 1)}%`,
      `*• Punto de equilibrio: ${U(peMes)}*${showBs ? ` (${fmtSec(peMes * S.rate)})` : ''}`,
      `• Vendido hasta hoy: ${U(cur.ventas)} (${pctMes}%)`,
      reached
        ? `• Estado: SUPERADO (+${U(colchonMes)} sobre equilibrio)`
        : `• Falta por vender: ${U(faltaMes)} (~${U(metaDiariaRest)}/día en ${daysLeft} días)`,
      '',
      '*Últimos 6 meses:*',
      ...histRows.map(m => `• ${m.full}: Eq. ${m.eqVal > 0.01 ? U(m.eqVal) : '—'} | Ventas ${U(m.ventas)}${m.eqVal > 0.01 ? (m.ok ? ` (Superado +${U(m.diff)})` : ` (${U(m.diff)})`) : ''}`)
    ];
    window.open(`https://wa.me/${waDigits(set?.business_phone || '')}?text=${encodeURIComponent(lines.filter(Boolean).join('\n'))}`, '_blank');
  };

  $('#eqXlsx').onclick = () => run(async () => {
    const cc = curCode();
    const resSheet = [
      ['LIBRO DE EQUILIBRIO DEL NEGOCIO', set?.business_name || 'Mi negocio'],
      ['Mes actual', cur.full],
      ['Base de cálculo', scope === 'all' ? 'Todos los gastos operativos + nómina' : 'Costos fijos + nómina'],
      [],
      ['Concepto', `Monto (${cc})`],
      ['Gastos fijos pagados en el mes', cur.fijosPag],
      ['Gastos fijos programados pendientes', pendingRecUsd],
      ...(scope === 'all' ? [['Otros gastos operativos (variables)', cur.varPag]] : []),
      ...(showSueldos ? [['Nómina mensual', nominaMes]] : []),
      ['Total costos a cubrir', curCostosCubrir],
      ['Margen bruto usado (%)', Math.round(refMb * 10) / 10],
      ['Punto de equilibrio del mes', peMes],
      ['Vendido hasta hoy', cur.ventas],
      ['Avance (%)', pctMes],
      [reached ? 'Colchón sobre equilibrio' : 'Falta por vender', reached ? colchonMes : faltaMes]
    ];
    const histSheet = [
      ['Mes', `Costos a cubrir (${cc})`, 'Margen %', `Punto de equilibrio (${cc})`, `Ventas reales (${cc})`, `Diferencia (${cc})`, 'Estado'],
      ...histRows.map(m => [
        m.full, m.costos, Math.round(m.mbUse * 10) / 10, m.eqVal, m.ventas, m.diff,
        m.eqVal > 0.01 ? (m.ok ? 'Superado' : (m.isCur ? 'En curso' : 'Por debajo')) : 'Sin costos fijos'
      ])
    ];
    await exportExcelSheets(`libro_equilibrio_${hoy}.xlsx`, [
      {name: 'Equilibrio Actual', rows: resSheet},
      {name: 'Historico 6 Meses', rows: histSheet}
    ]);
  });
}

// Tarjeta "Requiere atención" para la pantalla de inicio
async function alertasHtml() {
  const hoy = caracasDate(), curYm = hoy.slice(0, 7), curDay = parseInt(hoy.slice(8, 10), 10) || 1;
  const ordersOn = typeof hasMod === 'function' && hasMod('orders');
  const loansOn = typeof hasMod === 'function' && hasMod('loans');
  const [venc, prods, stockRaw, rate, accs, enp, recs, ords, actLoans, openBoxes] = await Promise.all([
    q(db.from('ventas_resumen').select('id').eq('status', 'pendiente').lt('due_date', hoy)),
    db.from('products').select('id,category_id,sale_price_usd,avg_cost_usd,track_inventory,is_combo,expiry_date,product_categories(name,sells_regularly)').eq('active', true).eq('is_service', false).then(r => r.error ? q(db.from('products').select('id,sale_price_usd,avg_cost_usd').eq('active', true).eq('is_service', false)) : r.data),
    q(db.from('stock_actual').select('product_id,bajo_minimo')),
    q(db.from('exchange_rates').select('rate_date').eq('currency', typeof activeRateCur === 'function' ? activeRateCur() : curCode()).order('rate_date', {ascending: false}).limit(1)),
    q(db.from('cuentas_saldo').select('name,balance').eq('active', true)),
    q(db.from('production_orders').select('id').eq('status', 'en_proceso')),
    db.from('recurring_expenses').select('id,name,due_day,last_paid_ym').eq('active', true).then(r => r.error ? [] : (r.data || [])),
    ordersOn ? db.from('orders').select('id,delivery_date,status').then(r => r.error ? [] : (r.data || [])) : Promise.resolve([]),
    loansOn ? db.from('loans').select('id,lender_name,next_due_date,status').eq('status', 'activo').then(r => r.error ? [] : (r.data || [])) : Promise.resolve([]),
    db.from('cash_closings').select('id,opening_date,label,status').eq('status', 'abierta').then(r => r.error ? [] : (r.data || []))
  ]);
  const untrSet = new Set(prods.filter(p => p.track_inventory === false || p.is_combo).map(p => Number(p.id)));
  const stock = stockRaw.filter(x => !untrSet.has(Number(x.product_id)));
  const trackedProds = prods.filter(p => p.track_inventory !== false && !p.is_combo);
  const isNonSale = (p) => (typeof isRawMaterialProd === 'function')
    ? isRawMaterialProd(p)
    : (p.product_categories?.sells_regularly === false || /^(materias?\s*primas?|sub[\s-]*productos?|insumos?|envases?|empaques?)/i.test(String(p.product_categories?.name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')));
  const A = [], bajos = stock.filter(x => x.bajo_minimo).length, sc = trackedProds.filter(p => !+p.avg_cost_usd).length;
  const ng = trackedProds.filter(p => !isNonSale(p) && +p.avg_cost_usd > 0 && +p.sale_price_usd < +p.avg_cost_usd).length, neg = accs.filter(a => +a.balance < 0);
  const expProds = trackedProds.filter(p => !!p.expiry_date);
  let expiredCnt = 0, soonExpCnt = 0;
  if (expProds.length && typeof expiryBadge === 'function') {
    expProds.forEach(p => {
      const eb = expiryBadge(p.expiry_date);
      if (eb?.state === 'expired') expiredCnt++;
      else if (eb?.state === 'soon') soonExpCnt++;
    });
  }
  const dueRec = recs.filter(x => x.last_paid_ym !== curYm && Number(x.due_day || 1) <= curDay + 3);
  const dueOrds = ordersOn ? (ords || []).filter(o => ['pendiente', 'preparacion', 'listo'].includes(o.status) && o.delivery_date && o.delivery_date <= hoy) : [];
  const oldOpenBox = (openBoxes || []).find(b => b.opening_date && b.opening_date < hoy);
  if (oldOpenBox) A.push(['finanzas', `Caja abierta desde el ${dmy(oldOpenBox.opening_date)} sin cerrar`, '', "SUB.fin='cierre'"]);
  if (dueOrds.length) A.push(['ventas', `${dueOrds.length} ${dueOrds.length === 1 ? 'pedido por entregar hoy o atrasado' : 'pedidos por entregar hoy o atrasados'}`, '', "SUB.ven='pedidos';ORD.f='activos'"]);
  if (venc.length) A.push(['ventas', `${venc.length} ${venc.length === 1 ? 'venta vencida' : 'ventas vencidas'} por cobrar`, '', "SUB.ven='cobrar'"]);
  if (dueRec.length && ['admin', 'contador'].includes(S.role || 'admin')) {
    A.push(['finanzas', `${dueRec.length} ${dueRec.length === 1 ? 'gasto fijo por vencer o vencido' : 'gastos fijos por vencer o vencidos'} este mes`, '', "SUB.fin='gastos'"]);
  }
  const dueLoans = loansOn && typeof loanDueInfo === 'function' ? (actLoans || []).filter(l => { const d = loanDueInfo(l); return d && d.state !== 'ok'; }) : [];
  if (dueLoans.length && ['admin', 'contador'].includes(S.role || 'admin')) {
    A.push(['finanzas', `${dueLoans.length} ${dueLoans.length === 1 ? 'cuota de préstamo vencida o próxima' : 'cuotas de préstamos vencidas o próximas'}`, '', "SUB.fin='prestamos'"]);
  }
  if (expiredCnt) A.push(['inventario', `${expiredCnt} ${expiredCnt === 1 ? 'producto vencido' : 'productos vencidos'} en inventario`, '', "SUB.inv='stock';INV.exp=true"]);
  if (soonExpCnt) A.push(['inventario', `${soonExpCnt} ${soonExpCnt === 1 ? 'producto próximo' : 'productos próximos'} a vencer (≤15 días)`, '', "SUB.inv='stock';INV.exp=true"]);
  if (bajos) A.push(['inventario', `${bajos} ${bajos === 1 ? 'producto' : 'productos'} por reponer`, '', "SUB.inv='stock';INV.low=true"]);
  if (sc) A.push(['inventario', `${sc} ${sc === 1 ? 'producto sin costo' : 'productos sin costo'}: la utilidad saldrá incompleta`, '', "SUB.inv='productos'"]);
  if (ng) A.push(['inventario', `${ng} ${ng === 1 ? 'producto' : 'productos'} con precio menor al costo`, '', "SUB.inv='precios';PM.flt='loss'"]);
  const _rClk = typeof caracasClock === 'function' ? caracasClock() : {dow: new Date().getDay()};
  const _minRateDay = (_rClk.dow === 6 && typeof isoAddDays === 'function') ? isoAddDays(hoy, -1) : (_rClk.dow === 0 && typeof isoAddDays === 'function') ? isoAddDays(hoy, -2) : hoy;
  if (S.bimoneda !== false && (!rate[0] || rate[0].rate_date < _minRateDay)) A.push(['configuracion', 'La tasa de cambio no se ha actualizado hoy', 'tasa']);
  if (neg.length) A.push(['finanzas', 'Saldo negativo en: ' + neg.map(a => a.name).join(', ')]);
  if (enp.length) A.push(['produccion', `${enp.length} ${enp.length === 1 ? 'orden de producción en proceso' : 'órdenes de producción en proceso'}`]);
  if ((S.role || 'admin') === 'admin' && typeof getLastBackupDate === 'function') {
    const gdAt = typeof GDRIVE !== 'undefined' ? GDRIVE.state?.lastSyncAt : null;
    const lb = gdAt || getLastBackupDate();
    const dBk = lb ? Math.floor((Date.now() - new Date(lb).getTime()) / 864e5) : null;
    if (dBk !== null && dBk >= 14) A.push(['configuracion', `Llevas ${dBk} días sin respaldar los datos de tu negocio`, 'respaldo']);
  }
  return `<div class="card"><h2>${A.length ? 'Requiere atención' : 'Todo en orden'}</h2>${A.length ? A.map(([g, t, scCfg, extraOn]) => `<button class="alert" data-go="${g}" ${scCfg ? `onclick="SUB.cfg='${scCfg}'"` : extraOn ? `onclick="${extraOn}"` : ''}><span>${esc(t)}</span><span>&rsaquo;</span></button>`).join('') : '<p class="mut">No hay alertas por ahora.</p>'}</div>`;
}
