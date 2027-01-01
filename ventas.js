// Ventas: nueva venta o corrección, historial, cobros y ticket
const METHODS = {efectivo: 'Efectivo', pago_movil: 'Pago móvil', transferencia: 'Transferencia', zelle: 'Zelle', punto: 'Punto de venta', otro: 'Otro'};
const DOCS = {nota_entrega: 'Nota de entrega (sin IVA)', factura: 'Factura (con IVA)'};
const V = {cart: [], pays: [], edit: null, dup: null, prePid: null, resumeHeld: null}, VH = {f: 'all', q: '', from: '', to: ''};
const V_HOLD_KEY = 'gdn_held_sales_v1';
function getHeldSales() {
  try {
    const arr = JSON.parse(localStorage.getItem(V_HOLD_KEY) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch (e) { return []; }
}
function saveHeldSales(arr) {
  try { localStorage.setItem(V_HOLD_KEY, JSON.stringify((arr || []).slice(0, 12))); } catch (e) {}
}

const waDigits = (t) => String(t || '').replace(/\D/g, '').replace(/^0/, '58');
const optList = (obj, sel) => Object.entries(obj).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${v}</option>`).join('');

function priceListCustomPrice(listObj, productId) {
  if (!listObj || productId == null || !listObj.custom_prices || typeof listObj.custom_prices !== 'object') return null;
  const v = Number(listObj.custom_prices[String(productId)]);
  return Number.isFinite(v) && v > 0 ? Math.round(v * 10000) / 10000 : null;
}

function priceListLabel(l) {
  if (!l) return 'Precio normal';
  const n = l.custom_prices && typeof l.custom_prices === 'object'
    ? Object.keys(l.custom_prices).filter(k => Number(l.custom_prices[k]) > 0).length
    : 0;
  if (l.mode === 'custom') {
    return `${l.name} (${n ? n + (n === 1 ? ' precio fijo' : ' precios fijos') : 'Precios fijos'})`;
  }
  const pct = Number(l.adjust_percent || 0);
  const pctTxt = `${pct > 0 ? '+' : ''}${qty(pct)}%`;
  return n > 0 ? `${l.name} (${pctTxt} · ${n} ${n === 1 ? 'fijo' : 'fijos'})` : `${l.name} (${pctTxt})`;
}

function priceWithList(basePrice, listObj, productId = null) {
  const b = Number(basePrice || 0);
  if (!listObj) return b;
  const custom = priceListCustomPrice(listObj, productId);
  if (custom !== null) return custom;
  if (listObj.mode === 'custom') return b;
  if (!b) return b;
  const pct = Number(listObj.adjust_percent || 0);
  return Math.max(0, Math.round(b * (1 + pct / 100) * 100) / 100);
}

async function vData() {
  const [products, stock, custs, accs, lists, taxes, recentItems, debts] = await Promise.all([
    db.from('products').select('id,name,sku,unit,sale_price_usd,is_service,track_inventory,is_combo,combo_items,expiry_date,units_per_pack,pack_name,pack_price_usd,taxes(percent)').eq('active', true).order('name')
      .then(r => r.error ? q(db.from('products').select('id,name,sku,unit,sale_price_usd,is_service,taxes(percent)').eq('active', true).order('name')) : r.data),
    q(db.from('stock_actual').select('product_id,stock')),
    db.from('parties').select('id,name,phone,rif,price_list_id').eq('is_customer', true).eq('active', true).order('name')
      .then(r => r.error ? q(db.from('parties').select('id,name,phone').eq('is_customer', true).eq('active', true).order('name')) : r.data),
    db.from('accounts').select('id,name,currency,methods,is_default').eq('active', true).order('is_default', {ascending: false}).order('id').then(r => r.error ? q(db.from('accounts').select('id,name,currency,methods').eq('active', true).order('id')) : r.data),
    db.from('price_lists').select('id,name,mode,adjust_percent,custom_prices').eq('active', true).order('name').then(r => r.error ? db.from('price_lists').select('id,name,adjust_percent').eq('active', true).order('name').then(r2 => r2.error ? [] : (r2.data || [])) : (r.data || [])),
    db.from('taxes').select('percent').eq('active', true).then(r => r.error ? [] : (r.data || [])),
    db.from('sale_items').select('product_id,quantity').order('id', {ascending: false}).limit(300).then(r => r.error ? [] : (r.data || [])),
    db.from('deudas_clientes').select('customer_id,debt_usd,vencido_usd').then(r => r.error ? [] : (r.data || []))
  ]);
  const defIva = Number((taxes || []).find(t => Number(t.percent) > 0)?.percent || 16);
  const freq = {};
  (recentItems || []).forEach(i => { freq[i.product_id] = (freq[i.product_id] || 0) + Number(i.quantity || 1); });
  const sellable = products.filter(p => Number(p.sale_price_usd || 0) > 0 || p.is_service);
  const topProds = [...sellable]
    .sort((a, b) => (freq[b.id] || 0) - (freq[a.id] || 0) || a.name.localeCompare(b.name, 'es'))
    .slice(0, 3);
  const debtMap = {};
  (debts || []).forEach(d => {
    const amt = Number(d.debt_usd || 0);
    if (d.customer_id != null && amt > 0.01) {
      debtMap[String(d.customer_id)] = {debt: Math.round(amt * 100) / 100, overdue: Math.round(Number(d.vencido_usd || 0) * 100) / 100};
    }
  });
  return {products, st: Object.fromEntries(stock.map(s => [s.product_id, Number(s.stock)])), custs, accs, lists, defIva, topProds, debtMap};
}
async function saleDetail(id) {
  const [s, items, pays, ret, rit] = await Promise.all([
    q(db.from('sales').select('*, parties(name,phone)').eq('id', id).single()),
    q(db.from('sale_items').select('product_id,custom_name,quantity,unit_price_usd,unit_cost_usd,tax_percent,products(name,sku)').eq('sale_id', id).order('id')),
    q(db.from('payments').select('id,method,currency,amount,amount_usd,exchange_rate,reference,account_id,paid_at,created_at,accounts(name)').eq('sale_id', id).order('id')),
    q(db.from('sale_returns').select('total_usd,refund_usd').eq('sale_id', id).eq('status', 'activa')),
    q(db.from('sale_return_items').select('quantity,unit_price_usd,unit_cost_usd,restock,sale_returns!inner(sale_id,status)').eq('sale_returns.sale_id', id).eq('sale_returns.status', 'activa'))
  ]);
  return {s, items: items.map(i => ({...i, name: i.custom_name || i.products?.name || 'Artículo', sku: i.products?.sku || ''})), pays, ret, rit};
}

// ---------- Ticket ----------
function ticketText(d, set, payDetails = '') {
  return docText(saleDoc(d, set, payDetails), set);
}
function printTicket(text, paper) {
  const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;width:0;height:0;border:0'; document.body.appendChild(f);
  f.contentDocument.write(`<pre style="font:12px/1.3 monospace;margin:0;width:${paper === '80mm' ? '80mm' : '58mm'}">${esc(text)}</pre>`); f.contentDocument.close();
  f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => f.remove(), 3000);
}
async function showTicket(id) {
  const [d, set, payTxt] = await Promise.all([
    saleDetail(id),
    q(db.from('settings').select('*').eq('id', 1).single()),
    typeof getPaymentDetailsText === 'function' ? getPaymentDetailsText() : Promise.resolve('')
  ]);
  const doc = saleDoc(d, set, payTxt);
  const text = docText(doc, set);
  const blobP = docBlob(doc, text, set).catch(() => null);
  const dispId = Number(id) < 0 ? 'LOC-' + Math.abs(id) + ' (Sin conexión)' : '#' + id;
  const rawbtOn = typeof hasMod === 'function' && hasMod('rawbt');
  openSheet('Ticket de venta ' + dispId, `<div id="tPrev"><pre class="ticket">${esc(text)}</pre></div>
    <div class="row"><button class="btn" id="tI">Enviar como foto</button>${rawbtOn ? '<button class="btn ghost" id="tRaw">Térmica (RawBT)</button>' : '<button class="btn ghost" id="tD">Descargar foto</button>'}</div>
    <div class="row"><button class="btn ghost" id="tP">Imprimir</button>${rawbtOn ? '<button class="btn ghost" id="tD">Descargar foto</button>' : ''}<button class="btn ghost" id="tW">${rawbtOn ? 'WhatsApp texto' : 'Enviar como texto'}</button></div>`);
  showPrev(blobP, set);
  $('#tI').onclick = () => run(async () => shareImage(await blobP, d.s.parties?.phone, 'ticket-' + id));
  if ($('#tRaw')) $('#tRaw').onclick = () => printRawBT(doc, set);
  $('#tD').onclick = () => run(async () => { const b = await blobP; if (!b) throw new Error('No se pudo crear la imagen'); downloadBlob(b, 'ticket-' + id + '.png'); });
  $('#tP').onclick = () => printTicket(text, set.ticket_paper);
  $('#tW').onclick = () => window.open(`https://wa.me/${waDigits(d.s.parties?.phone)}?text=${encodeURIComponent(text)}`, '_blank');
}

// ---------- Nueva venta / corrección ----------
async function viewVenta() {
  const fq = V.fromQ; V.fromQ = null;
  const ford = V.fromOrd; V.fromOrd = null;
  const dup = V.dup; V.dup = null;
  const prePid = V.prePid; V.prePid = null;
  const held = V.resumeHeld; V.resumeHeld = null;
  const D = await vData(), old = V.edit ? await saleDetail(V.edit) : null, qd = fq ? await quoteDetail(fq) : null;
  const od = (ford && typeof orderDetail === 'function') ? await orderDetail(ford) : null;
  const pm = Object.fromEntries(D.products.map(p => [p.id, p]));
  if (old) {
    old.items.forEach(i => {
      const pr = pm[i.product_id];
      if (pr?.is_combo && Array.isArray(pr.combo_items) && pr.combo_items.length) {
        pr.combo_items.forEach(ci => { D.st[ci.product_id] = (D.st[ci.product_id] || 0) + (+i.quantity * +ci.quantity); });
      } else {
        D.st[i.product_id] = (D.st[i.product_id] || 0) + +i.quantity;
      }
    });
  }
  const comboAvailLocal = (p) => (typeof comboAvail === 'function') ? comboAvail(p, D.st, pm) : null;
  const comboDescLocal = (p) => (typeof comboSummaryText === 'function') ? comboSummaryText(p, pm) : '';
  const expWarnLocal = (p) => {
    if (!p?.expiry_date || typeof expiryBadge !== 'function') return '';
    const eb = expiryBadge(p.expiry_date, true);
    if (!eb || eb.state === 'ok') return '';
    return ` · <span class="${eb.cls}">${esc(eb.text)}</span>`;
  };
  const curPriceList = () => D.lists.find(l => String(l.id) === String($('#vList')?.value || '')) || null;
  const packsOn = typeof hasMod === 'function' && hasMod('packs');
  const packPriceForList = (c, pl) => {
    const unitOv = priceListCustomPrice(pl, c.pid);
    if (unitOv !== null) return Math.round(unitOv * c.upk * 100) / 100;
    const basePk = c.packPrice0 > 0 ? c.packPrice0 : Math.round(c.price0 * c.upk * 100) / 100;
    return priceWithList(basePk, pl, null);
  };
  const line = (pid, qv, pr) => {
    const p = pm[pid], base = +p?.sale_price_usd || 0, adj = priceWithList(base, curPriceList(), pid);
    const upk = (!p?.is_service && !p?.is_combo && Number(p?.units_per_pack) > 1) ? Number(p.units_per_pack) : 0;
    return {
      pid, name: p?.name, unit: p?.unit, qty: qv, price: pr ?? adj, price0: base,
      svc: !!p?.is_service, untr: p?.track_inventory === false,
      combo: !!p?.is_combo, citems: Array.isArray(p?.combo_items) ? p.combo_items : [],
      expiry_date: p?.expiry_date || null,
      upk, packName: p?.pack_name || 'bulto', packPrice0: Number(p?.pack_price_usd || 0), usePack: false,
      pct: Number(p?.taxes?.percent || 0)
    };
  };
  const vEffUnits = (c) => (c.usePack && c.upk > 1) ? Math.round(Number(c.qty || 0) * c.upk * 1000) / 1000 : Number(c.qty || 0);
  const vEffUnitPrice = (c) => (c.usePack && c.upk > 1) ? Math.round((Number(c.price || 0) / c.upk) * 10000) / 10000 : Number(c.price || 0);
  const customLine = (name, qv, pr) => ({
    pid: null, name: name || 'Artículo personalizado', unit: 'und', qty: qv, price: pr, price0: pr,
    svc: true, untr: true, combo: false, citems: [], custom: true, expiry_date: null, pct: 0
  });
  const srcOrder = old || qd || dup;
  if (held && Array.isArray(held.cart)) {
    V.cart = held.cart.map(i => (i.pid && pm[i.pid]) ? line(i.pid, +i.qty, +i.price) : (i.custom ? customLine(i.name, +i.qty, +i.price) : null)).filter(Boolean);
  } else if (od) {
    V.cart = od.items.map(i => (i.product_id && pm[i.product_id]) ? line(i.product_id, +i.quantity, +i.unit_price_usd) : customLine(i.name, +i.quantity, +i.unit_price_usd));
  } else if (srcOrder) {
    V.cart = srcOrder.items.map(i => (i.product_id && pm[i.product_id]) ? line(i.product_id, +i.quantity, dup ? null : +i.unit_price_usd) : (i.custom_name ? customLine(i.custom_name, +i.quantity, +i.unit_price_usd) : null)).filter(Boolean);
  } else {
    V.cart = (prePid && pm[prePid]) ? [line(prePid, 1)] : [];
  }
  V.pays = old ? old.pays.map(p => ({acc: p.account_id, method: p.method, amount: +p.amount, ref: p.reference || '', autoFull: false, expanded: true})) : [];

  const ordDep = Number(od?.o?.deposit_usd || 0);
  const ordBal = Math.max(0, Number(od?.o?.total_usd || 0) - ordDep);
  const ordBanner = od ? `<div class="card stack" style="border-left:5px solid var(--pri);padding:.8rem 1rem;gap:.45rem">
    <div>
      <b>Facturando Pedido #${od.o.id} · ${esc(od.o.customer_name || od.o.parties?.name || 'Cliente')}</b>
      <small class="mut" style="display:block">${ordDep > 0.005 ? `Abono previo registrado: <b>${fmtCur(ordDep)}</b> · Saldo restante al entregar: <b>${fmtCur(ordBal)}</b>.` : 'Al guardar, el pedido se marcará automáticamente como Entregado.'}</small>
    </div>
    ${ordDep > 0.005 && D.accs.length ? `<div class="row" style="margin:0">
      <button type="button" class="btn ghost" id="vOrdLoadBal" data-nodelay="1" style="min-height:38px;font-size:.85rem">Cargar saldo restante (${fmtCur(ordBal)})</button>
      <button type="button" class="btn ghost" id="vOrdLoadDep" data-nodelay="1" style="min-height:38px;font-size:.85rem">Cargar abono (${fmtCur(ordDep)})</button>
    </div>` : ''}
  </div>` : '';

  const heldList = !V.edit ? getHeldSales() : [];
  const heldBar = heldList.length ? `<div class="card stack" id="vHeldBox" style="border-left:5px solid var(--tag);padding:.75rem .9rem;gap:.45rem">
    <small class="mut"><b>Ventas en espera (${heldList.length}) — toca para retomar:</b></small>
    <div class="list" style="gap:.35rem">${heldList.map(h => `
      <div class="item" style="min-height:46px;padding:.5rem .7rem;gap:.5rem">
        <button type="button" class="lnk" data-hres="${h.id}" style="flex:1;text-align:left;padding:0;color:var(--ink)">
          <b>${esc(h.label || 'Cliente en espera')}</b>
          <small style="display:block;color:var(--mut)">${h.cart.length} ${h.cart.length === 1 ? 'producto' : 'productos'} · <b>${fmtCur(h.total || 0)}</b> · ${esc(h.time || '')}</small>
        </button>
        <button type="button" class="lnk bad" data-hdel="${h.id}" style="font-size:.8rem">Quitar</button>
      </div>`).join('')}
    </div>
  </div>` : '';

  $('#view').innerHTML = `${V.edit ? `<div class="card title-row"><b>Corrigiendo la venta #${V.edit}</b><button class="lnk" id="vCancel">Cancelar</button></div>` : ''}${heldBar}${ordBanner}
  <div class="card stack" style="gap:.65rem">
    <div class="stack" style="gap:.3rem">
      <span style="font-size:.86rem;font-weight:700;color:var(--mut)">Cliente</span>
      <input type="hidden" id="vCust" value="">
      <div id="vCustPicker"></div>
    </div>
    ${D.lists.length ? `<label style="margin:0">Lista de precios<select id="vList"><option value="">Precio normal (Detal)</option>${D.lists.map(l => `<option value="${l.id}">${esc(priceListLabel(l))}</option>`).join('')}</select></label>` : ''}
    <details class="v-more" id="vMoreOpts">
      <summary>
        <span><b>Más opciones</b></span>
        <small class="mut" id="vOptsSum"></small>
      </summary>
      <div class="stack" style="margin-top:.65rem;gap:.65rem">
        <div class="row0" style="justify-content:space-between;flex-wrap:wrap;gap:.5rem;padding:.45rem .65rem;background:var(--bg);border:1px solid var(--line);border-radius:10px">
          <label class="chk" style="margin:0"><input type="checkbox" id="vIva"> <b>Aplicar IVA</b></label>
          <label id="vIvaPctW" class="row0 hidden" style="margin:0;gap:.35rem">
            <span class="mut" style="font-size:.82rem">% IVA:</span>
            <input id="vIvaPct" type="number" step="0.5" min="0" max="100" value="${D.defIva}" style="width:4.8rem;min-height:36px;margin:0;padding:.25rem .45rem;text-align:right">
          </label>
        </div>
        <div class="grid">
          <label>Fecha de la venta<input id="vDate" type="date" value="${esc(old ? old.s.sale_date : caracasDate())}"></label>
          <label class="${S.bimoneda === false ? 'hidden' : ''}">Tasa (${esc(secSym())} por ${esc(curLabel())})<input id="vRate" type="number" step="0.0001" min="0.0001"></label>
          <label>Descuento (${esc(curLabel())})<input id="vDisc" type="number" step="0.01" min="0" value="0"></label>
        </div>
        <label style="margin:0">Nota<input id="vNotes" placeholder="Ej: entrega a domicilio o detalle adicional"></label>
      </div>
    </details>
  </div>
  <div class="card"><h2>Productos</h2>
    ${D.topProds.length ? `<div class="stack" style="gap:.35rem;margin-bottom:.65rem"><small class="mut">Productos rápidos (toca para agregar):</small><div class="chips" id="vFastProds">${D.topProds.map(p => `<button type="button" data-fadd="${p.id}">${esc(p.name)} · <b>${fmtCur(p.sale_price_usd)}</b></button>`).join('')}</div></div>` : ''}
    <div class="scan-row"><input id="vSearch" type="search" placeholder="Buscar producto o escanear código"><button type="button" class="icon-btn scan-btn" id="vScan" title="Escanear código de barras" aria-label="Escanear código de barras">${SCAN_ICO}</button></div>
    <div class="list" id="vRes" style="margin:.5rem 0"></div>
    <div id="vCart"></div>
  </div>
  <div class="card stack" id="vPayCard" style="gap:.7rem">
    <div class="title-row"><h2>Total y cobro</h2></div>
    <div id="vTot"></div>
    <div class="v-seg" id="vPayMode" role="group" aria-label="Modalidad de cobro">
      <button type="button" data-pmode="contado" class="on">Contado</button>
      <button type="button" data-pmode="credito">Crédito / Abono</button>
    </div>
    ${D.accs.length ? `<div class="stack" id="vQuickPayWrap" style="gap:.35rem"><small class="mut">Cobro rápido (se ajusta solo al total):</small><div class="chips" id="vQuickPay">${D.accs.slice(0, 5).map(a => `<button type="button" data-qacc="${a.id}">${esc(a.name)} (${a.currency === 'VES' ? esc(secSym()) : esc(curLabel())})</button>`).join('')}</div></div>` : ''}
    <div id="vPays"></div>
    <div class="row" style="margin:0"><button class="btn ghost" type="button" id="vAddPay" data-nodelay="1">+ Pago parcial / mixto</button></div>
    <div id="vBal"></div>
    <label id="vDueW" class="hidden" style="margin:0">Fecha límite del saldo<input id="vDue" type="date"></label>
    <div class="row" style="margin:.15rem 0 0"><button class="btn" id="vGo">${V.edit ? 'Guardar corrección' : 'Registrar venta'}</button>${!V.edit ? '<button type="button" class="btn ghost" id="vHold" data-nodelay="1">Dejar en espera</button>' : ''}</div>
  </div>`;
  const rules = S.rules || {};
  const lockSellerPrice = (S.role === 'vendedor') && rules.allow_seller_price_edit === false;
  $('#vRate').value = S.bimoneda === false ? 1 : (old ? old.s.exchange_rate : (S.rate || ''));
  const inferIvaPct = (rec) => {
    if (rec?.iva_percent != null && Number(rec.iva_percent) > 0) return Number(rec.iva_percent);
    const base = Math.max(0, Number(rec?.subtotal_usd || 0) - Number(rec?.discount_usd || 0));
    if (base > 0 && Number(rec?.tax_usd || 0) > 0) return Math.round((Number(rec.tax_usd) / base) * 1000) / 10;
    return D.defIva;
  };
  if (!old && !qd && !dup) { $('#vIva').checked = rules.default_doc_type === 'factura'; }
  let initCustId = '';
  let initCustFallback = null;
  if (old) {
    initCustId = old.s.customer_id ? String(old.s.customer_id) : '';
    if (initCustId) initCustFallback = {id: old.s.customer_id, name: old.s.parties?.name || ('Cliente #' + old.s.customer_id), phone: old.s.parties?.phone || null};
    $('#vIva').checked = old.s.doc_type === 'factura' || Number(old.s.tax_usd || 0) > 0;
    $('#vIvaPct').value = inferIvaPct(old.s);
    $('#vDisc').value = old.s.discount_usd;
    $('#vDue').value = old.s.due_date || '';
    $('#vNotes').value = old.s.notes || '';
  }
  if (qd || dup) {
    const src = qd || dup;
    initCustId = src.s.customer_id ? String(src.s.customer_id) : '';
    if (initCustId) initCustFallback = {id: src.s.customer_id, name: src.s.parties?.name || ('Cliente #' + src.s.customer_id), phone: src.s.parties?.phone || null};
    $('#vIva').checked = src.s.doc_type === 'factura' || Number(src.s.tax_usd || 0) > 0;
    $('#vIvaPct').value = inferIvaPct(src.s);
    $('#vDisc').value = src.s.discount_usd || 0;
    if (dup && src.s.notes) $('#vNotes').value = src.s.notes;
  }
  if (od) {
    if (od.o.customer_id) {
      initCustId = String(od.o.customer_id);
      initCustFallback = {id: od.o.customer_id, name: od.o.customer_name || od.o.parties?.name || ('Cliente #' + od.o.customer_id), phone: od.o.customer_phone || od.o.parties?.phone || null};
    }
    $('#vNotes').value = [`Pedido #${od.o.id}`, od.o.notes].filter(Boolean).join(' · ');
  }
  if (held) {
    if (held.cust) initCustId = String(held.cust);
    if (held.disc) $('#vDisc').value = held.disc;
    if (held.ivaOn !== undefined) $('#vIva').checked = !!held.ivaOn;
    if (held.ivaPct) $('#vIvaPct').value = held.ivaPct;
    if (held.notes) $('#vNotes').value = held.notes;
  }
  if (initCustId && initCustFallback && !D.custs.some(x => String(x.id) === initCustId)) {
    D.custs.push(initCustFallback);
  }
  const syncIvaUI = () => { $('#vIvaPctW').classList.toggle('hidden', !$('#vIva').checked); };
  syncIvaUI();

  const syncOptsSummary = () => {
    const el = $('#vOptsSum');
    if (!el) return;
    const hoy = caracasDate();
    const dt = $('#vDate')?.value || hoy;
    const parts = [dt === hoy ? 'Hoy' : dmy(dt)];
    if (S.bimoneda !== false) {
      const rt = +$('#vRate')?.value || 0;
      parts.push(rt > 0 ? `Tasa ${fmt(rt, 2)}` : 'Sin tasa');
    }
    if ($('#vIva')?.checked) parts.push(`IVA ${qty(+$('#vIvaPct')?.value || 0)}%`);
    else parts.push('Sin IVA');
    const discV = +$('#vDisc')?.value || 0;
    if (discV > 0.005) parts.push(`Desc. ${fmtCur(discV)}`);
    if (($('#vNotes')?.value || '').trim()) parts.push('Con nota');
    el.textContent = parts.join(' · ');
  };
  const initNonDefOpts = !!(
    (+$('#vDisc')?.value || 0) > 0.005 ||
    ($('#vNotes')?.value || '').trim() ||
    ($('#vDate')?.value && $('#vDate').value !== caracasDate()) ||
    ($('#vIva')?.checked !== (rules.default_doc_type === 'factura'))
  );
  if (initNonDefOpts && $('#vMoreOpts')) $('#vMoreOpts').open = true;
  syncOptsSummary();

  let payMode = (old && old.s.status === 'pendiente') ? 'credito' : 'contado';
  let dueTouched = !!(old && old.s.due_date);
  $('#vDue').addEventListener('input', () => { dueTouched = true; });
  const calc = () => {
    const rate = S.bimoneda === false ? 1 : (+$('#vRate').value || 0), sub = V.cart.reduce((a, c) => a + c.qty * c.price, 0), disc = Math.min(+$('#vDisc').value || 0, sub);
    const ivaOn = $('#vIva').checked, ivaPct = ivaOn ? Math.max(0, +$('#vIvaPct').value || 0) : 0;
    const tax = ivaOn ? (sub - disc) * ivaPct / 100 : 0;
    return {sub, disc, tax, ivaOn, ivaPct, total: sub - disc + tax, rate};
  };
  const payUsd = (p, rate) => { const a = D.accs.find(x => x.id === +p.acc); return !a ? 0 : a.currency === 'USD' ? p.amount : (rate ? p.amount / rate : 0); };
  const isCompactQuickPay = () => V.pays.length === 1 && !!V.pays[0].autoFull && !V.pays[0].expanded;
  const syncPayModeUI = () => {
    document.querySelectorAll('#vPayMode button').forEach(b => b.classList.toggle('on', b.dataset.pmode === payMode));
    if ($('#vQuickPayWrap')) $('#vQuickPayWrap').classList.toggle('hidden', payMode !== 'contado');
    if ($('#vAddPay')) $('#vAddPay').textContent = payMode === 'credito' ? '+ Agregar abono inicial' : '+ Pago parcial / mixto';
    const actAccId = (V.pays.length === 1 && V.pays[0].autoFull) ? String(V.pays[0].acc) : '';
    document.querySelectorAll('#vQuickPay button').forEach(b => b.classList.toggle('on', !!actAccId && b.dataset.qacc === actAccId));
  };

  const totals = () => {
    const t = calc();
    // Si el cobro se cargó con Cobro rápido y no fue editado a mano, se mantiene sincronizado con el total actual
    if (V.pays.length === 1 && V.pays[0].autoFull) {
      const p0 = V.pays[0];
      const a0 = D.accs.find(x => x.id === +p0.acc);
      if (a0) {
        const nextAmt = Math.round(t.total * (a0.currency === 'USD' ? 1 : (t.rate || 1)) * 100) / 100;
        p0.amount = nextAmt;
        const amtInp = document.querySelector('#vPays .payl[data-i="0"] input[data-f="amount"]');
        if (amtInp && document.activeElement !== amtInp) amtInp.value = nextAmt;
      }
    }

    const paid = V.pays.reduce((a, p) => a + payUsd(p, t.rate), 0), bal = t.total - paid;
    const discPct = t.sub > 0 ? (t.disc / t.sub * 100) : 0;
    const maxDisc = Number(rules.max_discount_percent || 0);
    const overDisc = maxDisc > 0 && discPct > maxDisc + 0.05 && (S.role || 'admin') !== 'admin';
    const showBs = S.bimoneda !== false && t.rate > 0;
    const hasSubParts = t.disc > 0.005 || t.ivaOn;
    $('#vTot').innerHTML = `${hasSubParts ? `<small class="mut" style="display:block">Subtotal: ${fmtCur(t.sub)}${t.disc ? ' · Desc.: -' + fmtCur(t.disc) + ' (' + fmt(discPct, 1) + '%)' : ''}${t.ivaOn ? ' · IVA (' + qty(t.ivaPct) + '%): ' + fmtCur(t.tax) : ''}</small>` : ''}${overDisc ? `<small class="warn" style="display:block">Supera el tope máximo permitido de descuento (${qty(maxDisc)}%)</small>` : ''}<div class="v-tot-main"><span class="big">${fmtCur(t.total)}</span>${showBs ? `<span class="mut">${fmtSec(t.total * t.rate)}</span>` : ''}</div>`;

    // Actualizar resumen compacto si está activo el cobro rápido
    const qSumEl = $('#vQPayAmt');
    if (qSumEl && isCompactQuickPay()) {
      const p0 = V.pays[0], a0 = D.accs.find(x => x.id === +p0.acc);
      const mMap = accMethods(a0);
      const mLbl = mMap[p0.method] || p0.method || 'Pago';
      const amtLbl = a0 ? money(p0.amount, a0.currency) : fmtCur(t.total);
      qSumEl.innerHTML = t.total > 0.005
        ? `<b>Pago completo: ${amtLbl}</b><small class="mut" style="display:block">${esc(a0?.name || 'Cuenta')} · ${esc(mLbl)}${p0.ref ? ' · Ref: ' + esc(p0.ref) : ''}</small>`
        : `<b>Cobro automático en ${esc(a0?.name || 'cuenta')}</b><small class="mut" style="display:block">${esc(mLbl)} · se completará al agregar productos</small>`;
    }

    if (payMode === 'contado') {
      if (t.total <= 0.005) {
        $('#vBal').innerHTML = '<small class="mut">Agrega productos para calcular el total.</small>';
      } else if (!V.pays.length) {
        $('#vBal').innerHTML = '<small class="mut">Toca una cuenta en <b>Cobro rápido</b> arriba o agrega un pago mixto.</small>';
      } else if (bal > 0.01) {
        $('#vBal').innerHTML = `<span class="warn">Faltan <b>${fmtCur(bal)}</b>${showBs ? ' (' + fmtSec(bal * t.rate) + ')' : ''} para completar el contado.</span> <button type="button" class="lnk" data-gocred="1" style="padding:0;font-size:.84rem">Cambiar a Crédito / Abono</button>`;
      } else if (bal < -0.01) {
        $('#vBal').innerHTML = `Pagado: <b>${fmtCur(paid)}</b> · <span class="in"><b>Vuelto: ${fmtCur(-bal)}</b>${showBs ? ' (' + fmtSec(-bal * t.rate) + ')' : ''}</span>`;
      } else {
        $('#vBal').innerHTML = isCompactQuickPay() ? '' : `<span class="in"><b>Pago completo (${fmtCur(paid)})</b></span>`;
      }
      $('#vDueW').classList.add('hidden');
    } else {
      $('#vBal').innerHTML = (paid > 0.01 ? `Abono inicial: <b>${fmtCur(paid)}</b> · ` : '')
        + (bal > 0.01
          ? `<span class="warn">Queda por cobrar: <b>${fmtCur(bal)}</b>${showBs ? ' (' + fmtSec(bal * t.rate) + ')' : ''}</span>`
          : bal < -0.01
            ? `<span class="in">Vuelto: <b>${fmtCur(-bal)}</b></span>`
            : '<span class="in"><b>Saldo cubierto</b></span>');
      $('#vDueW').classList.toggle('hidden', !(bal > 0.01));
      if (bal > 0.01 && !dueTouched && !$('#vDue').value && Number(rules.default_credit_days || 0) > 0 && typeof addDaysISO === 'function') {
        $('#vDue').value = addDaysISO(caracasDate(), rules.default_credit_days);
      }
    }

    document.querySelectorAll('#vPays .payl').forEach(l => { const u = payUsd(V.pays[+l.dataset.i], t.rate); l.querySelector('.eq').textContent = '≈ ' + fmtCur(u) + (showBs ? ' | ' + fmt(u * t.rate) + ' Bs' : ''); });
    document.querySelectorAll('#vCart .pl').forEach(l => {
      const c = V.cart[+l.dataset.i];
      const pkInfo = (c.usePack && c.upk > 1) ? ` · Salen ${qty(vEffUnits(c))} ${c.unit} (${fmtCur(vEffUnitPrice(c))}/${c.unit})` : '';
      l.querySelector('.lt').textContent = 'Total: ' + fmtCur(c.qty * c.price) + pkInfo;
    });
    if ($('#vGo') && !V.edit) {
      $('#vGo').textContent = (payMode === 'credito' && V.cart.length && bal > 0.01)
        ? (paid > 0.01 ? 'Registrar venta (con abono)' : 'Registrar venta a crédito')
        : 'Registrar venta';
    }
    syncPayModeUI();
    syncOptsSummary();
    return {...t, paid, bal};
  };
  const drawCart = () => {
    $('#vCart').innerHTML = V.cart.map((c, i) => {
      const pr = pm[c.pid];
      let subTxt = '';
      if (c.combo) {
        const av = comboAvailLocal(pr);
        const desc = comboDescLocal(pr);
        subTxt = `<span class="badge ok" style="font-size:.7rem;padding:.05rem .35rem">Combo</span> ${av === null ? 'Sin control de stock' : 'Armables: ' + qty(av)}${desc ? ' · ' + esc(desc) : ''}`;
      } else if (c.custom) {
        subTxt = 'Artículo personalizado de pedido';
      } else if (c.svc) {
        subTxt = 'Servicio (sin inventario)';
      } else if (c.untr) {
        subTxt = 'Insumo sin inventario';
      } else {
        const pkDisp = (packsOn && c.upk > 1 && typeof packBreakdown === 'function') ? ' (' + esc(packBreakdown(D.st[c.pid] || 0, c.upk, c.packName, c.unit)) + ')' : '';
        subTxt = 'Disponible: ' + qty(D.st[c.pid] || 0) + ' ' + esc(c.unit) + pkDisp + expWarnLocal(pr);
      }
      const canSellPack = packsOn && !c.combo && !c.svc && !c.custom && c.upk > 1;
      const qtyLbl = (c.usePack && c.upk > 1) ? `Cant. (${esc(c.packName)}s ×${qty(c.upk)})` : `Cant. (${esc(c.unit || 'und')})`;
      const prLbl = (c.usePack && c.upk > 1) ? `Precio ${esc(c.packName)} (${esc(curLabel())})` : `Precio (${esc(curLabel())})`;
      return `<div class="pl pl-card" data-i="${i}">
        <div class="pl-top">
          <div class="pl-top-info"><b>${esc(c.name)}</b><small>${subTxt}</small><small class="lt"></small></div>
          <div class="pl-top-acts">
            ${canSellPack ? `<button type="button" class="lnk" data-vpack="${i}" style="font-size:.8rem">${c.usePack ? 'Por ' + esc(c.unit) : 'Por ' + esc(c.packName) + ' (×' + qty(c.upk) + ')'}</button>` : ''}
            ${c.svc && !c.custom ? `<button type="button" class="lnk" data-free="${i}" style="font-size:.8rem">${c.price > 0 ? 'Asumirlo yo' : 'Cobrarlo'}</button>` : ''}
            <button type="button" class="lnk bad" data-rm="${i}" style="font-size:.8rem">Quitar</button>
          </div>
        </div>
        <div class="pl-fields">
          <label>${qtyLbl}<div class="aj-step"><button type="button" class="aj-sb" data-qdec="${i}" aria-label="Restar 1">&minus;</button><input data-f="qty" type="number" step="0.001" min="0.001" value="${c.qty}"><button type="button" class="aj-sb" data-qinc="${i}" aria-label="Sumar 1">+</button></div></label>
          <label>${prLbl}<input data-f="price" type="number" step="0.01" min="0" value="${c.price}" ${lockSellerPrice ? 'disabled' : ''}></label>
        </div>
      </div>`;
    }).join('') || '<p class="mut">Busca y agrega productos.</p>';
    totals();
  };
  const drawPays = () => {
    if (isCompactQuickPay()) {
      $('#vPays').innerHTML = `<div class="v-qpay-sum">
        <div id="vQPayAmt" style="flex:1;min-width:140px"></div>
        <div class="row0" style="gap:.3rem;flex:none">
          <button type="button" class="btn ghost" data-pexp="0" data-nodelay="1" style="min-height:36px;padding:.2rem .65rem;font-size:.82rem">Editar / Ref.</button>
          <button type="button" class="btn ghost" data-rmp="0" data-nodelay="1" aria-label="Quitar pago" title="Quitar pago" style="min-height:36px;min-width:36px;padding:.2rem .5rem">&times;</button>
        </div>
      </div>`;
      totals();
      return;
    }
    $('#vPays').innerHTML = V.pays.map((p, i) => `<div class="stack payl" data-i="${i}">
      <div class="ln2"><label>Cuenta<select data-f="acc">${D.accs.map(a => `<option value="${a.id}" ${a.id === +p.acc ? 'selected' : ''}>${esc(a.name)} (${a.currency})</option>`).join('')}</select></label>
        <label>Método<select data-f="method">${optList(accMethods(D.accs.find(x => x.id === +p.acc)), p.method)}</select></label></div>
      <div class="ln2"><label>Monto<input data-f="amount" type="number" step="0.01" min="0" value="${p.amount}"></label><label>Referencia<input data-f="ref" value="${esc(p.ref)}" placeholder="Opcional"></label></div>
      <small class="mut eq"></small><button type="button" class="lnk bad" data-rmp="${i}" style="align-self:flex-start;padding:0">Quitar pago</button></div>`).join('')
      || (payMode === 'credito' ? '<small class="mut">Sin abono inicial: el monto total quedará por cobrar.</small>' : '');
    totals();
  };
  drawCart(); drawPays();

  const paintFastProds = () => {
    const box = $('#vFastProds');
    if (!box) return;
    const pl = curPriceList();
    box.innerHTML = D.topProds.map(p => `<button type="button" data-fadd="${p.id}">${esc(p.name)} · <b>${fmtCur(priceWithList(p.sale_price_usd, pl, p.id))}</b></button>`).join('');
  };
  const applyPriceListToCart = () => {
    const pl = curPriceList();
    V.cart.forEach(c => {
      if (c.svc && c.price === 0) return;
      if (c.usePack && c.upk > 1) {
        c.price = packPriceForList(c, pl);
      } else {
        c.price = priceWithList(c.price0, pl, c.pid);
      }
    });
    paintFastProds();
    drawCart();
  };
  if ($('#vList')) $('#vList').onchange = () => { applyPriceListToCart(); const pl = curPriceList(); toast(pl ? `Lista "${pl.name}" aplicada` : 'Precios normales restaurados'); };
  const vDebtMap = {...(D.debtMap || {})};
  if (old && old.s.customer_id != null && old.s.status === 'pendiente') {
    const k = String(old.s.customer_id);
    const curD = vDebtMap[k];
    if (curD) {
      const ownBal = Math.max(0, Number(old.s.total_usd || 0) - covered(old));
      const remDebt = Math.max(0, Math.round((curD.debt - ownBal) * 100) / 100);
      const ownOver = (old.s.due_date && old.s.due_date < caracasDate()) ? ownBal : 0;
      const remOver = Math.max(0, Math.round((curD.overdue - ownOver) * 100) / 100);
      if (remDebt > 0.01) vDebtMap[k] = {debt: remDebt, overdue: remOver};
      else delete vDebtMap[k];
    }
  }
  const custPicker = mountPartyPicker({
    wrapEl: $('#vCustPicker'),
    hiddenInput: $('#vCust'),
    list: D.custs,
    priceLists: D.lists,
    debtMap: vDebtMap,
    initialId: initCustId || null,
    emptyLabel: 'Cliente general',
    placeholder: 'Buscar cliente por nombre, teléfono o RIF...',
    kindLabel: 'cliente',
    onCreate: async (prefill) => {
      const data = await openQuickPartyModal({kind: 'customer', prefill: prefill || ''});
      if (!data) return null;
      const c = await q(db.from('parties').insert({name: data.name, phone: data.phone, rif: data.rif, is_customer: true, is_supplier: false}).select('id,name,phone,rif,price_list_id').single());
      toast(`Cliente "${c.name}" creado y seleccionado`);
      return c;
    },
    onChange: (c) => {
      if (!$('#vList')) return;
      const nextLid = c?.price_list_id ? String(c.price_list_id) : '';
      if ($('#vList').value !== nextLid) {
        $('#vList').value = nextLid;
        applyPriceListToCart();
        const pl = curPriceList();
        if (pl && c) toast(`Lista "${pl.name}" aplicada para ${c.name}`);
      }
    }
  });
  $('#vSearch').oninput = (e) => {
    const t = normTxt(e.target.value.trim()), pl = curPriceList();
    $('#vRes').innerHTML = t ? (D.products.filter(p => normTxt(`${p.name} ${p.sku || ''}`).includes(t)).slice(0, 6).map(p => {
      const pr = priceWithList(p.sale_price_usd, pl, p.id);
      let stInfo = '';
      if (p.is_combo) {
        const av = comboAvailLocal(p);
        stInfo = `Combo${av === null ? '' : ' · Armables: ' + qty(av)}`;
      } else if (p.is_service) {
        stInfo = 'Servicio';
      } else if (p.track_inventory === false) {
        stInfo = 'Sin inventario';
      } else {
        stInfo = 'Disponible: ' + qty(D.st[p.id] || 0) + ' ' + esc(p.unit) + expWarnLocal(p);
      }
      return `<button class="item" data-add="${p.id}"><span><b>${esc(p.name)}</b>${p.is_combo ? ' <span class="badge ok" style="font-size:.7rem;padding:.05rem .35rem">Combo</span>' : ''}<small>${fmtCur(pr)}${pl ? ' (' + esc(pl.name) + ')' : ''} | ${stInfo}</small></span><span class="mut">+</span></button>`;
    }).join('') || '<p class="mut">Sin resultados.</p>') : '';
  };
  const addProdByCode = (code) => {
    const p = findBySku(D.products, code);
    if (!p) return {ok: false, msg: 'Código no registrado: ' + code};
    const ex = V.cart.find(c => c.pid === p.id);
    if (ex) ex.qty = Math.round((ex.qty + 1) * 1000) / 1000;
    else V.cart.push(line(p.id, 1));
    drawCart();
    const curQ = V.cart.find(c => c.pid === p.id)?.qty || 1;
    return {ok: true, msg: `${p.name} (x${qty(curQ)}) — ${fmtCur(priceWithList(p.sale_price_usd, curPriceList(), p.id))}`};
  };
  $('#vScan').onclick = () => openScanner({
    title: 'Escanear para vender',
    continuous: true,
    allowContinuous: true,
    onCode: addProdByCode
  });
  bindEnterSku($('#vSearch'), (code) => {
    const r = addProdByCode(code);
    if (r.ok) { scanBeep(true); toast(r.msg); $('#vSearch').value = ''; $('#vRes').innerHTML = ''; return true; }
    const hits = D.products.filter(p => normTxt(`${p.name} ${p.sku || ''}`).includes(normTxt(code)));
    if (hits.length === 1) {
      const p = hits[0], ex = V.cart.find(c => c.pid === p.id);
      if (ex) ex.qty++; else V.cart.push(line(p.id, 1));
      drawCart(); toast(p.name + ' agregado'); $('#vSearch').value = ''; $('#vRes').innerHTML = ''; return true;
    }
    return false;
  });
  if ($('#vFastProds')) {
    $('#vFastProds').onclick = (e) => {
      const b = e.target.closest('[data-fadd]'); if (!b) return;
      const id = +b.dataset.fadd, ex = V.cart.find(c => c.pid === id);
      if (ex) ex.qty = Math.round((ex.qty + 1) * 1000) / 1000;
      else V.cart.push(line(id, 1));
      drawCart();
      if (navigator.vibrate) try { navigator.vibrate(25); } catch (err) {}
    };
  }
  $('#vRes').onclick = (e) => {
    const b = e.target.closest('[data-add]'); if (!b) return;
    const id = +b.dataset.add, ex = V.cart.find(c => c.pid === id); ex ? ex.qty++ : V.cart.push(line(id, 1));
    $('#vSearch').value = ''; $('#vRes').innerHTML = ''; drawCart();
  };
  $('#vCart').addEventListener('input', (e) => { const l = e.target.closest('.pl'); if (l && e.target.dataset.f) { V.cart[+l.dataset.i][e.target.dataset.f] = +e.target.value || 0; totals(); } });
  $('#vCart').addEventListener('click', (e) => {
    const inc = e.target.closest('[data-qinc]'), dec = e.target.closest('[data-qdec]');
    if (inc) { const i = +inc.dataset.qinc; V.cart[i].qty = Math.round((V.cart[i].qty + 1) * 1000) / 1000; drawCart(); return; }
    if (dec) { const i = +dec.dataset.qdec; if (V.cart[i].qty > 1) { V.cart[i].qty = Math.round((V.cart[i].qty - 1) * 1000) / 1000; drawCart(); } return; }
    if (e.target.dataset.vpack !== undefined) {
      const c = V.cart[+e.target.dataset.vpack];
      if (c && c.upk > 1) {
        const pl = curPriceList();
        c.usePack = !c.usePack;
        if (c.usePack) {
          c.price = packPriceForList(c, pl);
        } else {
          c.price = priceWithList(c.price0, pl, c.pid);
        }
        drawCart();
      }
      return;
    }
    if (e.target.dataset.rm !== undefined) { V.cart.splice(+e.target.dataset.rm, 1); drawCart(); }
    if (e.target.dataset.free !== undefined) { const c = V.cart[+e.target.dataset.free]; c.price = c.price > 0 ? 0 : (c.price0 || 0); drawCart(); }
  });
  $('#vPays').addEventListener('input', (e) => {
    const l = e.target.closest('.payl'), f = e.target.dataset.f; if (!l || !f) return;
    const p = V.pays[+l.dataset.i];
    if (f === 'acc') {   // al cambiar de cuenta, el monto se convierte con la tasa (USD <-> Bs)
      const t = calc(), usd = payUsd(p, t.rate), a = D.accs.find(x => x.id === +e.target.value);
      p.acc = a.id; p.amount = Math.round(usd * (a.currency === 'USD' ? 1 : t.rate) * 100) / 100; const al = accMethods(a); if (!al[p.method]) p.method = Object.keys(al)[0]; drawPays(); return;
    }
    if (f === 'amount') {
      p.autoFull = false;
      p.amount = +e.target.value || 0;
    } else {
      p[f] = e.target.value;
    }
    totals();
  });
  $('#vPays').addEventListener('click', (e) => {
    const expB = e.target.closest('[data-pexp]');
    if (expB) {
      const p = V.pays[+expB.dataset.pexp];
      if (p) { p.expanded = true; drawPays(); }
      return;
    }
    const rmB = e.target.closest('[data-rmp]');
    if (rmB) { V.pays.splice(+rmB.dataset.rmp, 1); drawPays(); }
  });
  $('#vPayMode').onclick = (e) => {
    const b = e.target.closest('[data-pmode]'); if (!b) return;
    const next = b.dataset.pmode;
    if (next === payMode) return;
    payMode = next;
    if (payMode === 'credito' && V.pays.length === 1 && V.pays[0].autoFull) {
      V.pays = [];
    }
    drawPays();
  };
  $('#vBal').addEventListener('click', (e) => {
    if (e.target.closest('[data-gocred]')) {
      payMode = 'credito';
      drawPays();
    }
  });
  ['vRate', 'vDisc', 'vIvaPct', 'vNotes'].forEach(id => $('#' + id).addEventListener('input', totals));
  $('#vDate').addEventListener('change', syncOptsSummary);
  $('#vIva').addEventListener('change', () => { syncIvaUI(); totals(); });
  if ($('#vQuickPay')) {
    $('#vQuickPay').onclick = (e) => {
      const b = e.target.closest('[data-qacc]'); if (!b) return;
      const a = D.accs.find(x => String(x.id) === b.dataset.qacc);
      if (!a) return;
      payMode = 'contado';
      const t = calc();
      const amt = Math.round(t.total * (a.currency === 'USD' ? 1 : (t.rate || 1)) * 100) / 100;
      V.pays = [{acc: a.id, method: Object.keys(accMethods(a))[0] || 'efectivo', amount: amt, ref: '', autoFull: true, expanded: false}];
      drawPays();
    };
  }
  $('#vAddPay').onclick = () => {
    const a = D.accs[0]; if (!a) return toast('No hay cuentas de pago configuradas', true);
    if (V.pays.length === 1 && V.pays[0].autoFull) {
      V.pays[0].autoFull = false;
      V.pays[0].expanded = true;
    }
    const t = totals();
    V.pays.push({acc: a.id, method: Object.keys(accMethods(a))[0], amount: t.bal > 0 ? Math.round(t.bal * (a.currency === 'USD' ? 1 : t.rate) * 100) / 100 : 0, ref: '', autoFull: false, expanded: true});
    drawPays();
  };
  if ($('#vCancel')) $('#vCancel').onclick = () => { V.edit = null; render(); };
  if ($('#vOrdLoadBal') && od && D.accs.length) {
    const pushOrdAmt = (usdAmt, label) => {
      const a = D.accs[0], rt = calc().rate || 1;
      const amt = Math.round(usdAmt * (a.currency === 'USD' ? 1 : rt) * 100) / 100;
      if (!(amt > 0)) return;
      if (V.pays.length === 1 && V.pays[0].autoFull) V.pays = [];
      V.pays.push({acc: a.id, method: Object.keys(accMethods(a))[0] || 'efectivo', amount: amt, ref: label, autoFull: false, expanded: true});
      drawPays();
      toast(`${label} cargado en ${a.name}`);
    };
    $('#vOrdLoadBal').onclick = () => pushOrdAmt(ordBal, `Saldo Pedido #${od.o.id}`);
    if ($('#vOrdLoadDep')) $('#vOrdLoadDep').onclick = () => pushOrdAmt(ordDep, `Abono Pedido #${od.o.id}`);
  }
  if ($('#vHold')) {
    $('#vHold').onclick = () => run(async () => {
      if (!V.cart.length) return toast('Agrega productos antes de pausar la venta', true);
      const t = calc();
      const custName = custPicker.getSelected()?.name || '';
      const defLbl = custName || (`Cliente #${getHeldSales().length + 1}`);
      const lbl = await openMiniPrompt({
        title: 'Dejar venta en espera',
        label: 'Etiqueta para identificar esta venta',
        value: defLbl,
        placeholder: 'Ej: Mesa 3 o nombre del cliente',
        submitLabel: 'Pausar venta'
      });
      if (lbl === null) return;
      const now = new Date();
      const hhmm = now.toLocaleTimeString('es-VE', {hour: '2-digit', minute: '2-digit'});
      const list = getHeldSales();
      list.unshift({
        id: Date.now(),
        label: String(lbl).trim() || defLbl,
        time: hhmm,
        total: Math.round(t.total * 100) / 100,
        cust: $('#vCust').value || '',
        disc: Number($('#vDisc').value || 0),
        ivaOn: $('#vIva').checked,
        ivaPct: Number($('#vIvaPct').value || 0),
        notes: $('#vNotes').value || '',
        cart: V.cart.map(c => ({pid: c.pid, name: c.name, qty: c.qty, price: c.price, custom: !!c.custom}))
      });
      saveHeldSales(list);
      toast('Venta guardada en espera');
      render();
    });
  }
  if ($('#vHeldBox')) {
    $('#vHeldBox').onclick = (e) => {
      const rb = e.target.closest('[data-hres]');
      if (rb) {
        if (V.cart.length && !confirm('Ya tienes productos en el carrito actual. ¿Reemplazarlos con la venta en espera?')) return;
        const list = getHeldSales();
        const idx = list.findIndex(x => String(x.id) === rb.dataset.hres);
        if (idx >= 0) {
          const [picked] = list.splice(idx, 1);
          saveHeldSales(list);
          V.resumeHeld = picked;
          toast(`Retomando "${picked.label}"`);
          render();
        }
        return;
      }
      const dbBtn = e.target.closest('[data-hdel]');
      if (dbBtn) {
        const list = getHeldSales().filter(x => String(x.id) !== dbBtn.dataset.hdel);
        saveHeldSales(list);
        toast('Venta en espera eliminada');
        render();
      }
    };
  }

  $('#vGo').onclick = () => run(async () => {
    if (!V.cart.length) throw new Error('Agrega al menos un producto');
    const t = totals(), pays = V.pays.filter(p => +p.amount > 0).map(p => ({...p, amount: +p.amount}));
    if (payMode === 'contado' && t.bal > 0.01) {
      const target = $('#vQuickPayWrap') || $('#vPayCard');
      if (target) {
        target.classList.remove('v-attn');
        void target.offsetWidth;
        target.classList.add('v-attn');
        target.scrollIntoView({behavior: 'smooth', block: 'center'});
      }
      if (!pays.length) throw new Error('Elige una cuenta en Cobro rápido para cobrar de contado, o cambia a "Crédito / Abono".');
      throw new Error(`El cobro no cubre el total (faltan ${fmtCur(t.bal)}). Completa el monto o cambia a "Crédito / Abono".`);
    }
    if (t.paid > t.total + 0.01) {   // vuelto: se descuenta del último pago en efectivo
      const cash = [...pays].reverse().find(p => p.method === 'efectivo');
      if (!cash) throw new Error('El pago supera el total. Ajusta los montos.');
      const ch = (t.paid - t.total) * (D.accs.find(x => x.id === +cash.acc).currency === 'USD' ? 1 : t.rate);
      if (ch > cash.amount + 0.005) throw new Error('El pago supera el total. Ajusta los montos.');
      cash.amount = Math.round((cash.amount - ch) * 100) / 100;
    }
    const discPctGo = t.sub > 0 ? (t.disc / t.sub * 100) : 0;
    if (Number(rules.max_discount_percent || 0) > 0 && discPctGo > Number(rules.max_discount_percent) + 0.05 && (S.role || 'admin') !== 'admin') {
      throw new Error(`El descuento (${fmt(discPctGo, 1)}%) supera el máximo permitido (${qty(rules.max_discount_percent)}%).`);
    }
    const reqMap = {};
    V.cart.forEach(c => {
      if (c.combo && Array.isArray(c.citems) && c.citems.length) {
        c.citems.forEach(ci => {
          const cp = pm[ci.product_id];
          if (!cp || cp.is_service || cp.track_inventory === false) return;
          reqMap[ci.product_id] = (reqMap[ci.product_id] || 0) + (Number(c.qty || 0) * Number(ci.quantity || 0));
        });
      } else if (!c.svc && !c.untr) {
        reqMap[c.pid] = (reqMap[c.pid] || 0) + vEffUnits(c);
      }
    });
    const lacking = Object.entries(reqMap)
      .map(([pid, need]) => ({pid: Number(pid), name: pm[pid]?.name || ('#' + pid), need, avail: Number(D.st[pid] || 0)}))
      .filter(x => x.need > x.avail + 1e-6);
    if (lacking.length) {
      if (rules.block_negative_stock) {
        throw new Error('Stock insuficiente para: ' + lacking.map(c => `${c.name} (req: ${qty(c.need)}, disp: ${qty(c.avail)})`).join(', ') + '. Regla activa en Configuración.');
      }
      if (!confirm('Hay productos con inventario insuficiente (' + lacking.map(c => c.name).join(', ') + '). ¿Registrar la venta de todos modos?')) return;
    }
    const id = await q(db.rpc('registrar_venta', {p_id: V.edit, p_sale_date: $('#vDate').value || caracasDate(), p_customer_id: +$('#vCust').value || null, p_doc_type: t.ivaOn ? 'factura' : 'nota_entrega', p_iva_percent: t.ivaOn ? t.ivaPct : 0, p_rate: t.rate, p_discount_usd: t.disc,
      p_due_date: $('#vDue').value || null, p_notes: $('#vNotes').value.trim() || null,
      p_items: V.cart.map(c => ({product_id: c.pid || null, custom_name: c.custom ? c.name : null, quantity: vEffUnits(c), unit_price_usd: vEffUnitPrice(c)})),
      p_payments: pays.map(p => ({account_id: +p.acc, method: p.method, amount: p.amount, reference: p.ref}))}));
    if (fq) await q(db.from('quotes').update({status: 'convertida', sale_id: id}).eq('id', fq));
    if (ford) await q(db.from('orders').update({status: 'entregado', sale_id: id}).eq('id', ford));
    toast(V.edit ? 'Venta corregida' : 'Venta registrada'); V.edit = null; await showTicket(id); render();
  });
}

// ---------- Historial de Ventas (con búsqueda, fechas, estado y totales) ----------
async function viewHistVentas() {
  const rows = await q(db.from('ventas_resumen').select('*').order('id', {ascending: false}).limit(200));
  const hoy = caracasDate();
  const ST = {pagada: 'Pagada', pendiente: 'Por cobrar', anulada: 'Anulada'};

  $('#view').innerHTML = `
    <div class="stats" id="vhStats"></div>
    <div class="card stack" style="margin-bottom:.8rem">
      <input id="hQ" type="search" placeholder="Buscar por cliente o N.° de venta..." value="${esc(VH.q)}">
      <div class="chips" id="hF">
        <button type="button" data-f="all" class="${VH.f === 'all' ? 'on' : ''}">Todas</button>
        <button type="button" data-f="pend" class="${VH.f === 'pend' ? 'on' : ''}">Por cobrar</button>
        <button type="button" data-f="pagada" class="${VH.f === 'pagada' ? 'on' : ''}">Pagadas</button>
        <button type="button" data-f="anulada" class="${VH.f === 'anulada' ? 'on' : ''}">Anuladas</button>
      </div>
      <div class="grid">
        <label>Desde<input id="hFrom" type="date" value="${esc(VH.from)}"></label>
        <label>Hasta<input id="hTo" type="date" value="${esc(VH.to)}"></label>
      </div>
      <div class="row0" style="justify-content:space-between;flex-wrap:wrap;gap:.5rem">
        ${VH.q || VH.from || VH.to || VH.f !== 'all' ? '<button type="button" class="lnk" id="hClr" style="padding:0">Limpiar filtros</button>' : '<span></span>'}
        <button type="button" class="btn ghost" id="hXlsx" style="min-height:38px;padding:.35rem .8rem;font-size:.85rem">Exportar Excel (.xlsx)</button>
      </div>
    </div>
    <div class="list" id="hL"></div>`;

  const draw = () => {
    const t = VH.q.trim().toLowerCase();
    const list = rows.filter(r => {
      if (VH.f === 'pend' && r.status !== 'pendiente') return false;
      if (VH.f === 'pagada' && r.status !== 'pagada') return false;
      if (VH.f === 'anulada' && r.status !== 'anulada') return false;
      if (VH.from && r.sale_date && r.sale_date < VH.from) return false;
      if (VH.to && r.sale_date && r.sale_date > VH.to) return false;
      if (!t) return true;
      return normTxt(`#${r.id} ${r.customer || 'Cliente general'} ${r.sale_date || ''}`).includes(normTxt(t));
    });

    const actList = list.filter(r => r.status !== 'anulada');
    const totUsd = actList.reduce((s, r) => s + Number(r.total_usd || 0), 0);
    const totBsHist = actList.reduce((s, r) => s + Number(r.total_usd || 0) * Number(r.exchange_rate || S.rate || 0), 0);
    const pendUsd = actList.filter(r => r.status === 'pendiente').reduce((s, r) => s + Math.max(0, Number(r.total_usd || 0) - Number(r.paid_usd || 0)), 0);

    $('#vhStats').innerHTML = `
      <div class="stat"><span>Total vendido</span><b>${fmtCur(totUsd)}</b><span>${actList.length} ${actList.length === 1 ? 'venta activa' : 'ventas activas'} · ${fmt(totBsHist)} Bs hist.</span></div>
      <div class="stat ${pendUsd > 0.01 ? 'warn' : ''}"><span>Por cobrar</span><b>${fmtCur(pendUsd)}</b><span>${S.rate ? fmt(pendUsd * S.rate) + ' Bs a tasa hoy' : ''}</span></div>`;

    $('#hL').innerHTML = list.map(r => {
      const d = Math.max(0, Number(r.total_usd || 0) - Number(r.paid_usd || 0));
      const isLoc = Number(r.id) < 0;
      const venc = r.status === 'pendiente' && r.due_date && r.due_date < hoy;
      const idLbl = isLoc ? 'LOC-' + Math.abs(r.id) : '#' + r.id;
      const bCls = isLoc ? 'low' : r.status === 'pagada' ? 'ok' : venc ? 'out' : r.status === 'pendiente' ? 'low' : 'out';
      const bTxt = isLoc ? 'Sin subir' : venc ? 'Vencida' : (ST[r.status] || r.status);
      return `<button class="item" data-id="${r.id}">
        <span>
          <b>${idLbl} ${esc(r.customer || 'Cliente general')}</b>
          <small>${dmy(r.sale_date)} | ${r.doc_type === 'factura' ? 'Con IVA' : 'Sin IVA'}${r.due_date && r.status === 'pendiente' ? ' | vence ' + dmy(r.due_date) : ''}</small>
          <small>${r.status === 'pendiente'
            ? 'Debe ' + fmtCur(d) + (S.bimoneda !== false ? ' (' + fmtSec(d * (S.rate || r.exchange_rate)) + ' hoy)' : '')
            : fmtCur(r.total_usd) + (S.bimoneda !== false ? ' (' + fmtSec(r.total_usd * r.exchange_rate) + ')' : '')}</small>
        </span>
        <span class="badge ${bCls}">${bTxt}</span>
      </button>`;
    }).join('') || '<p class="mut">No hay ventas con ese filtro.</p>';
  };
  draw();

  $('#hQ').oninput = (e) => { VH.q = e.target.value; draw(); };
  $('#hFrom').onchange = (e) => { VH.from = e.target.value; render(); };
  $('#hTo').onchange = (e) => { VH.to = e.target.value; render(); };
  $('#hF').onclick = (e) => { const b = e.target.closest('button'); if (b) { VH.f = b.dataset.f; render(); } };
  if ($('#hClr')) $('#hClr').onclick = () => { VH.f = 'all'; VH.q = ''; VH.from = ''; VH.to = ''; render(); };
  if ($('#hXlsx')) $('#hXlsx').onclick = () => run(async () => {
    const t = VH.q.trim().toLowerCase();
    const list = rows.filter(r => {
      if (VH.f === 'pend' && r.status !== 'pendiente') return false;
      if (VH.f === 'pagada' && r.status !== 'pagada') return false;
      if (VH.f === 'anulada' && r.status !== 'anulada') return false;
      if (VH.from && r.sale_date && r.sale_date < VH.from) return false;
      if (VH.to && r.sale_date && r.sale_date > VH.to) return false;
      if (!t) return true;
      return normTxt(`#${r.id} ${r.customer || 'Cliente general'} ${r.sale_date || ''}`).includes(normTxt(t));
    });
    if (!list.length) return toast('No hay ventas para exportar', true);
    const cc = curCode(), sc = secSym();
    const sheetRows = [
      ['Venta #', 'Fecha', 'Documento', 'Estado', 'Cliente', `Total ${cc}`, 'Tasa', `Total ${sc} Hist.`, `Pagado ${cc}`, `Por cobrar ${cc}`, 'Vence'],
      ...list.map(r => {
        const tot = Number(r.total_usd || 0), pd = Number(r.paid_usd || 0), rt = Number(r.exchange_rate || 0);
        return [r.id, r.sale_date, r.doc_type === 'factura' ? 'Factura (IVA)' : 'Nota de entrega', ST[r.status] || r.status, r.customer || 'Cliente general', tot, rt, Math.round(tot * rt * 100) / 100, pd, Math.max(0, Math.round((tot - pd) * 100) / 100), r.due_date || ''];
      })
    ];
    await exportExcelSheets(`libro_ventas_${caracasDate()}.xlsx`, [{name: 'Ventas', rows: sheetRows}]);
  });
  $('#hL').onclick = (e) => { const b = e.target.closest('[data-id]'); if (b) run(() => saleSheet(+b.dataset.id)); };
}

async function saleSheet(id, opts = {}) {
  const d = await saleDetail(id), s = d.s, paid = covered(d), bal = s.total_usd - paid, anul = s.status === 'anulada';
  const canProfit = typeof staffCan === 'function' ? staffCan('ver_ganancias') : S.role !== 'vendedor';
  const canEdit = typeof staffCan === 'function' ? staffCan('anular_corregir') : S.role !== 'vendedor';
  const showBs = S.bimoneda !== false && Number(s.exchange_rate || S.rate || 0) > 0;
  const hasBack = typeof opts?.onBack === 'function';
  openSheet('Venta ' + (Number(id) < 0 ? 'LOC-' + Math.abs(id) + ' (Sin subir)' : '#' + id), `${hasBack ? `<div style="margin:-.15rem 0 .5rem"><button type="button" class="lnk" id="sBackBtn" data-nodelay="1" style="padding:0;font-size:.86rem">${esc(opts.backLabel || '‹ Volver')}</button></div>` : ''}<p>${esc(s.parties?.name || 'Cliente general')} | ${dmy(s.sale_date)} | ${(s.doc_type === 'factura' || Number(s.tax_usd || 0) > 0) ? 'Con IVA' : 'Sin IVA'}${anul ? ' | <b class="warn">ANULADA</b>' : ''}</p>
    <div class="scroll"><table><thead><tr><th>Producto</th><th class="n">Cant.</th><th class="n">Precio</th><th class="n">Total</th></tr></thead><tbody>${d.items.map(i => `<tr><td>${esc(i.name)}</td><td class="n">${qty(i.quantity)}</td><td class="n">${fmt(i.unit_price_usd)}</td><td class="n">${fmt(i.quantity * i.unit_price_usd)}</td></tr>`).join('')}</tbody></table></div>
    <p>Subtotal ${fmtCur(s.subtotal_usd)} | Desc. ${fmtCur(s.discount_usd)} | IVA ${fmtCur(s.tax_usd)}<br><b>Total ${fmtCur(s.total_usd)}</b>${showBs ? ` (${fmtSec(s.total_usd * s.exchange_rate)})` : ''}<br>Pagado ${fmtCur(paid)}${!anul && bal > 0.01 ? ` | <span class="warn">Debe ${fmtCur(bal)}${showBs ? ' (' + fmtSec(bal * (S.rate || s.exchange_rate)) + ' a la tasa de hoy)' : ''}</span>` : ''}</p>
    ${d.pays.length ? `<div class="stack" id="sPaysList" style="gap:.35rem;margin:.55rem 0">
      <small class="mut" style="font-weight:700">Pagos registrados ${!anul && canEdit ? '(toca para corregir o eliminar)' : ''}</small>
      ${d.pays.map(p => `<button type="button" class="pay-row-btn" data-payid="${p.id}" data-nodelay="1">
        <span style="min-width:0;text-align:left">
          <b>${esc(METHODS[p.method] || p.method)} · ${esc(p.accounts?.name || 'Cuenta')}</b>
          <small class="mut" style="display:block">${p.paid_at || p.created_at ? fdate(p.paid_at || p.created_at) : ''}${p.reference ? ' · Ref: ' + esc(p.reference) : ''}</small>
        </span>
        <span class="n" style="flex:none">
          <b>${money(p.amount, p.currency)}</b>
          ${p.currency === 'VES' ? `<small class="mut" style="display:block">${fmtCur(p.amount_usd)}</small>` : ''}
          <small class="mut" style="display:block">${!anul && canEdit ? 'Editar ›' : 'Ver ›'}</small>
        </span>
      </button>`).join('')}
    </div>` : ''}
    ${canProfit ? profitHtml(d) : ''}
    <div class="row">
      <button class="btn" id="sT">Ticket</button>
      ${!anul && bal > 0.01 ? '<button class="btn" id="sC">Registrar cobro</button><button class="btn ghost" id="sRemWa" data-nodelay="1">Recordar pago</button>' : ''}
      ${d.items.length ? '<button class="btn ghost" id="sDup">Duplicar</button>' : ''}
      ${!anul && canEdit ? '<button class="btn ghost" id="sE">Corregir</button><button class="btn ghost" id="sR">Devolución</button><button class="btn ghost" id="sA" style="color:var(--bad)">Anular</button>' : ''}
    </div>`);
  if (hasBack && $('#sBackBtn')) $('#sBackBtn').onclick = () => run(() => opts.onBack());
  $('#sT').onclick = () => run(() => showTicket(id));
  if ($('#sPaysList') && typeof paymentSheet === 'function') {
    $('#sPaysList').onclick = (e) => {
      const b = e.target.closest('[data-payid]');
      if (b) run(() => paymentSheet(+b.dataset.payid, {backTo: () => saleSheet(id, opts)}));
    };
  }
  if ($('#sDup')) {
    $('#sDup').onclick = () => {
      V.edit = null;
      V.dup = d;
      SUB.ven = 'nueva';
      closeSheet();
      go('ventas');
      toast('Pedido cargado en una nueva venta');
    };
  }
  if (anul) return;
  if ($('#sR')) $('#sR').onclick = () => run(() => returnForm(id));
  if ($('#sE')) $('#sE').onclick = () => { V.edit = id; SUB.ven = 'nueva'; closeSheet(); go('ventas'); };
  if ($('#sA')) $('#sA').onclick = () => run(async () => {
    if (!confirm('¿Anular esta venta? Se devuelve el inventario y se revierten los cobros.')) return;
    await q(db.rpc('anular_venta', {p_id: id})); closeSheet(); toast('Venta anulada'); render();
  });
  if (bal > 0.01 && $('#sC')) $('#sC').onclick = () => run(() => cobroForm(id, bal, s.parties?.name || 'Cliente general', s.parties?.phone || ''));
  if (bal > 0.01 && $('#sRemWa') && typeof openDebtReminderSheet === 'function') {
    $('#sRemWa').onclick = () => run(() => openDebtReminderSheet(
      {customer_id: s.customer_id ?? null, customer: s.parties?.name || 'Cliente general', phone: s.parties?.phone || ''},
      {id: s.id, sale_date: s.sale_date, total_usd: s.total_usd, paid_usd: paid, due_date: s.due_date || null}
    ));
  }
}

async function cobroForm(id, bal, customer = 'Cliente general', phone = '') {
  return debtForm({
    title: 'Registrar cobro',
    label: 'Debe el cliente',
    rpc: 'registrar_cobro',
    args: {p_sale_id: id},
    bal,
    customer,
    phone,
    concept: 'Abono a Venta #' + id
  });
}


// ---------- Ticket como foto (se comparte por WhatsApp) y logo ----------
async function ticketBlob(text, set) {
  const wide = set.ticket_paper === '80mm', W = wide ? 576 : 384, ch = wide ? 42 : 32, sc = 2, pad = 16, maxW = W - pad * 2;
  const rawLines = text.split('\n');
  const m = document.createElement('canvas').getContext('2d'); m.font = '20px "Courier New", monospace';
  const fs = Math.floor(20 * maxW / (ch * m.measureText('M').width)), lh = Math.round(fs * 1.4);
  const items = [];
  rawLines.forEach((l, idx) => {
    if (idx === 0) {
      const clean = String(l || '').trim().replace(/\s+/g, ' ');
      let fitFs = fs;
      const minFs = Math.max(10, Math.round(fs * 0.72));
      m.font = `700 ${fitFs}px "Courier New", monospace`;
      while (fitFs > minFs && m.measureText(clean).width > maxW) {
        fitFs--;
        m.font = `700 ${fitFs}px "Courier New", monospace`;
      }
      if (m.measureText(clean).width <= maxW) {
        items.push({t: clean, bold: true, sz: fitFs});
      } else {
        const wLines = typeof wrapBalancedText === 'function' ? wrapBalancedText(clean, ch) : (clean.match(new RegExp('.{1,' + ch + '}', 'g')) || [clean]);
        wLines.forEach(wl => items.push({t: wl, bold: true, sz: fs}));
      }
      return;
    }
    if (l.length > ch) {
      const wLines = typeof wrapBalancedText === 'function' ? wrapBalancedText(l, ch) : l.match(new RegExp('.{1,' + ch + '}', 'g'));
      (wLines || [l]).forEach(wl => items.push({t: wl, bold: false, sz: fs}));
    } else {
      items.push({t: l, bold: false, sz: fs});
    }
  });
  const logo = set.ticket_show_logo && set.logo_data ? await new Promise(r => { const im = new Image(); im.onload = () => r(im); im.onerror = () => r(null); im.src = set.logo_data; }) : null;
  const lw = logo ? Math.min(W * 0.6, logo.width) : 0, lg = logo ? lw * logo.height / logo.width : 0, H = pad * 2 + (logo ? lg + 12 : 0) + items.length * lh;
  const c = document.createElement('canvas'); c.width = W * sc; c.height = H * sc;
  const g = c.getContext('2d'); g.scale(sc, sc); g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.fillStyle = '#000'; g.textBaseline = 'top';
  let y = pad; if (logo) { g.drawImage(logo, (W - lw) / 2, y, lw, lg); y += lg + 12; }
  items.forEach(it => {
    g.font = `${it.bold ? '700 ' : ''}${it.sz}px "Courier New", monospace`;
    g.fillText(it.t, pad, y + (it.sz < fs ? Math.round((fs - it.sz) / 2) : 0));
    y += lh;
  });
  return new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('No se pudo crear la imagen')), 'image/png'));
}
function downloadBlob(b, n) { const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = n; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }
async function shareImage(blob, phone, name) {
  if (!blob) throw new Error('No se pudo crear la imagen');
  const file = new File([blob], name + '.png', {type: 'image/png'});
  if (navigator.canShare && navigator.canShare({files: [file]})) { try { await navigator.share({files: [file]}); return; } catch (e) { if (e.name === 'AbortError') return; } }
  downloadBlob(blob, name + '.png'); toast('Se descargó la foto. Adjúntala en el chat de WhatsApp.'); window.open('https://wa.me/' + waDigits(phone), '_blank');
}
function logoDataUrl(file, max = 360) {
  return new Promise((res, rej) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => rej(new Error('No se pudo leer el logo')); img.src = url;
  });
}
