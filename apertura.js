// Saldos iniciales (Apertura de negocio):
// - Permite editar dinero inicial en cuentas e inventario inicial las veces que necesites SIN crear movimientos extra de ajuste.
// - Muestra las deudas iniciales ya registradas (en Por cobrar / Por pagar) para que sepas que nunca se borran al ajustar inventario.
// - Recalcula el Capital Inicial real usando únicamente datos de apertura (sin mezclarlo con ventas o ganancias posteriores).

const AP_STATE = {q: '', flt: 'all'};

async function viewApertura() {
  const [set, accsSaldo, accsRaw, prods, stockRows, apMoves, allSales, allPurs, parties] = await Promise.all([
    q(db.from('settings').select('*').eq('id', 1).single()),
    q(db.from('cuentas_saldo').select('id,name,currency,balance').eq('active', true).order('id')),
    q(db.from('accounts').select('id,name,currency,opening_balance').eq('active', true).order('id')),
    db.from('products').select('id,sku,name,unit,manual_cost_usd,avg_cost_usd,auto_cost_usd,sale_price_usd,is_service,is_combo,track_inventory,product_categories(name)').eq('active', true).order('name')
      .then(r => r.error ? q(db.from('products').select('id,sku,name,unit,manual_cost_usd,avg_cost_usd,sale_price_usd,is_service').eq('active', true).order('name')) : (r.data || [])),
    q(db.from('stock_actual').select('product_id,stock')),
    q(db.from('inventory_movements').select('id,product_id,quantity,unit_cost_usd,ref_type').eq('ref_type', 'apertura').order('id')),
    q(db.from('ventas_resumen').select('id,customer,sale_date,total_usd,paid_usd,status').order('id', {ascending: false})),
    q(db.from('compras_resumen').select('id,supplier,purchase_date,total_usd,paid_usd,status').order('id', {ascending: false})),
    q(db.from('parties').select('id,name,is_customer,is_supplier').eq('active', true).order('name'))
  ]);

  // Identificar deudas iniciales ya registradas (por su nota en sales/purchases)
  const rawSales = (typeof LDB !== 'undefined' && Array.isArray(LDB.mem?.sales)) ? LDB.mem.sales : [];
  const rawPurs = (typeof LDB !== 'undefined' && Array.isArray(LDB.mem?.purchases)) ? LDB.mem.purchases : [];
  const apSaleIds = new Set(rawSales.filter(s => s.status !== 'anulada' && /^saldo inicial por cobrar/i.test(String(s.notes || ''))).map(s => Number(s.id)));
  const apPurIds = new Set(rawPurs.filter(b => b.status !== 'anulada' && /^saldo inicial por pagar/i.test(String(b.notes || ''))).map(b => Number(b.id)));
  const existingCxc = allSales.filter(v => apSaleIds.has(Number(v.id)));
  const existingCxp = allPurs.filter(b => apPurIds.has(Number(b.id)));
  const exCxcTot = existingCxc.reduce((a, x) => a + Number(x.total_usd || 0), 0);
  const exCxpTot = existingCxp.reduce((a, x) => a + Number(x.total_usd || 0), 0);

  // Mapas de cuentas (saldo inicial vs movimientos posteriores)
  const balMap = Object.fromEntries(accsSaldo.map(a => [Number(a.id), Number(a.balance || 0)]));
  const accDraft = accsRaw.map(a => {
    const ob = Number(a.opening_balance || 0);
    const curBal = Number(balMap[a.id] ?? ob);
    return {
      id: Number(a.id),
      name: a.name,
      currency: a.currency || 'USD',
      origOb: ob,
      ob,
      laterDelta: Math.round((curBal - ob) * 100) / 100
    };
  });

  // Mapas de inventario inicial (reconoce tanto filas de Apertura como ajustes iniciales previos hechos en Existencias / Importar)
  const stMap = Object.fromEntries(stockRows.map(s => [Number(s.product_id), Number(s.stock || 0)]));
  const apQtyMap = {};
  const apCostMap = {};
  apMoves.forEach(m => {
    const pid = Number(m.product_id);
    apQtyMap[pid] = Math.round(((apQtyMap[pid] || 0) + Number(m.quantity || 0)) * 1000) / 1000;
    if (apCostMap[pid] == null && m.unit_cost_usd != null) apCostMap[pid] = Number(m.unit_cost_usd);
  });

  const trackedProds = prods.filter(p => !p.is_service && !p.is_combo && p.track_inventory !== false);
  const invDraft = trackedProds.map(p => {
    const pid = Number(p.id);
    const meta = (typeof LDB !== 'undefined' && typeof LDB.getInitialInvMeta === 'function')
      ? LDB.getInitialInvMeta(pid)
      : {mode: apQtyMap[pid] > 0 ? 'apertura' : 'none', qty: Math.max(0, Number(apQtyMap[pid] || 0)), cost: apCostMap[pid] ?? null};
    const initQty = Math.max(0, Number(meta.qty || 0));
    const curSt = Number(stMap[pid] || 0);
    const laterDelta = Math.round((curSt - initQty) * 1000) / 1000;
    const initCost = meta.cost != null ? Number(meta.cost) : Number(p.manual_cost_usd ?? p.avg_cost_usd ?? 0);
    const salePr = Number(p.sale_price_usd || 0);
    return {
      product_id: pid,
      name: p.name,
      sku: p.sku || '',
      unit: p.unit || 'und',
      cat: p.product_categories?.name || '',
      initMode: meta.mode || 'none',
      origQty: initQty,
      qty: initQty,
      laterDelta,
      origCost: initCost,
      cost: initCost,
      origPrice: salePr,
      price: salePr
    };
  });

  const newCxc = [];
  const newCxp = [];
  const custOpts = parties.filter(p => p.is_customer);
  const supOpts = parties.filter(p => p.is_supplier);
  const bimoneda = S.bimoneda !== false;
  const initFecha = set.fecha_apertura || caracasDate();
  const initRate = bimoneda ? (Number(S.rate || 1) || 1) : 1;

  $('#view').innerHTML = `
    <div class="card stack" style="border-left:5px solid var(--pri)">
      <div class="title-row">
        <h2 style="margin:0">Saldos iniciales del negocio</h2>
        <span class="badge ${set.apertura_completada ? 'ok' : 'low'}">${set.apertura_completada ? 'Configurada' : 'Pendiente'}</span>
      </div>
      <p class="mut" style="margin:0;font-size:.88rem">Edita aquí tu dinero inicial e inventario inicial las veces que necesites. <b>Al corregir una cantidad inicial se modifica directamente el dato de arranque</b> sin crear un movimiento de ajuste extra ni borrar tus deudas o ventas posteriores.</p>
      <div class="grid">
        <label style="margin:0">Fecha de inicio del negocio<input id="apFecha" type="date" value="${esc(initFecha)}"></label>
        <label style="margin:0" class="${bimoneda ? '' : 'hidden'}">Tasa de referencia (${esc(secSym())}/${esc(curLabel())})<input id="apRate" type="number" step="0.0001" min="0.0001" value="${initRate}"></label>
      </div>
    </div>

    <div class="card stack">
      <h2>1. Dinero inicial en cuentas</h2>
      <p class="mut" style="margin:0;font-size:.85rem">Saldo con el que arrancó cada cuenta. Si cambias este valor, tu saldo actual se ajusta automáticamente sin crear movimientos.</p>
      <div class="stack" id="apAccList" style="gap:.55rem">
        ${accDraft.map((a, i) => `
          <div class="ap-row" data-aci="${i}">
            <div class="title-row" style="gap:.5rem;align-items:center">
              <div style="flex:1;min-width:130px">
                <b>${esc(a.name)}</b>
                <small class="mut ap-acc-cur" style="display:block"></small>
              </div>
              <label style="width:8.6rem;margin:0;flex:none">Inicial (${esc(a.currency === 'USD' ? curLabel() : a.currency)})
                <input type="number" step="0.01" data-acob="${i}" value="${a.ob}" style="text-align:right;font-weight:700">
              </label>
            </div>
          </div>`).join('') || '<p class="mut">No hay cuentas activas.</p>'}
      </div>
    </div>

    <div class="card stack">
      <div class="title-row">
        <h2 style="margin:0">2. Inventario inicial</h2>
        <small class="mut" id="apInvCnt"></small>
      </div>
      <p class="mut" style="margin:0;font-size:.85rem">Indica con cuántas unidades arrancó cada producto (ej: si pusiste 86 y eran 84, cambia a <b>84</b>). Tus ventas, compras y producciones posteriores se conservan intactas.</p>
      <input id="apInvQ" type="search" placeholder="Buscar producto por nombre o código..." value="${esc(AP_STATE.q)}">
      <div class="chips" id="apInvFlt">
        <button type="button" data-f="all" class="${AP_STATE.flt === 'all' ? 'on' : ''}">Todos (${invDraft.length})</button>
        <button type="button" data-f="with" class="${AP_STATE.flt === 'with' ? 'on' : ''}">Con stock inicial</button>
        <button type="button" data-f="zero" class="${AP_STATE.flt === 'zero' ? 'on' : ''}">En 0</button>
      </div>
      <div class="stack" id="apInvList" style="gap:.55rem"></div>
    </div>

    <div class="card stack">
      <h2>3. Deudas iniciales (Por cobrar y Por pagar)</h2>
      <p class="mut" style="margin:0;font-size:.85rem">Las deudas iniciales que ya registraste viven en <b>Por cobrar</b> y <b>Por pagar</b> y <b>nunca se borran</b> al guardar cambios de inventario o caja.</p>

      ${existingCxc.length || existingCxp.length ? `
        <div class="pf-sec stack" style="gap:.4rem">
          <div class="pf-sec-title">Deudas iniciales ya registradas (protegidas)</div>
          ${existingCxc.map(x => `<div class="rl" style="padding:.25rem 0"><span>Cliente: <b>${esc(x.customer || 'Cliente')}</b> <small class="mut">(${dmy(x.sale_date)})</small></span><b class="pos">${fmtCur(x.total_usd)}${Number(x.paid_usd || 0) > 0.005 ? ` <small class="mut">(abonado ${fmtCur(x.paid_usd)})</small>` : ''}</b></div>`).join('')}
          ${existingCxp.map(x => `<div class="rl" style="padding:.25rem 0"><span>Proveedor: <b>${esc(x.supplier || 'Proveedor')}</b> <small class="mut">(${dmy(x.purchase_date)})</small></span><b class="bad">-${fmtCur(x.total_usd)}${Number(x.paid_usd || 0) > 0.005 ? ` <small class="mut">(pagado ${fmtCur(x.paid_usd)})</small>` : ''}</b></div>`).join('')}
        </div>` : '<p class="mut" style="margin:0;font-size:.84rem">Aún no hay deudas iniciales registradas.</p>'}

      <div class="stack" style="gap:.45rem">
        <div class="title-row"><b style="font-size:.88rem">Agregar nueva deuda inicial de cliente (te deben)</b><button type="button" class="lnk" id="apAddCxc" style="padding:0">+ Agregar</button></div>
        <div id="apNewCxc" class="stack" style="gap:.45rem"></div>
      </div>

      <div class="stack" style="gap:.45rem;padding-top:.35rem;border-top:1px solid var(--line)">
        <div class="title-row"><b style="font-size:.88rem">Agregar nueva deuda inicial a proveedor (debes)</b><button type="button" class="lnk" id="apAddCxp" style="padding:0">+ Agregar</button></div>
        <div id="apNewCxp" class="stack" style="gap:.45rem"></div>
      </div>
    </div>

    <div class="card stack" style="border-left:5px solid var(--ok)">
      <h2>Resumen del Capital Inicial</h2>
      <div id="apSum"></div>
      <div class="row" style="margin:0">
        <button type="button" class="btn" id="apSave">Guardar saldos iniciales</button>
        <button type="button" class="btn ghost" id="apBack">Volver</button>
      </div>
    </div>`;

  const curRateVal = () => bimoneda ? Math.max(0.0001, Number($('#apRate')?.value || initRate || 1)) : 1;

  const paintAccSubtitles = () => {
    accDraft.forEach((a, i) => {
      const el = document.querySelector(`[data-aci="${i}"] .ap-acc-cur`);
      if (!el) return;
      const proj = Math.round((a.ob + a.laterDelta) * 100) / 100;
      const deltaTxt = Math.abs(a.laterDelta) >= 0.01 ? `Mov. posteriores: ${a.laterDelta > 0 ? '+' : ''}${money(a.laterDelta, a.currency)} · ` : '';
      el.innerHTML = `${deltaTxt}Saldo actual: <b>${money(proj, a.currency)}</b>`;
    });
  };

  const paintSummary = () => {
    const rt = curRateVal();
    const cajaUsd = accDraft.reduce((s, a) => s + (a.currency === 'USD' ? a.ob : a.ob / rt), 0);
    const invUsd = invDraft.reduce((s, x) => s + (Number(x.qty || 0) * Number(x.cost || 0)), 0);
    const cxcAdd = newCxc.reduce((s, x) => s + Math.max(0, Number(x.amount_usd || 0)), 0);
    const cxpAdd = newCxp.reduce((s, x) => s + Math.max(0, Number(x.amount_usd || 0)), 0);
    const cxcTot = exCxcTot + cxcAdd;
    const cxpTot = exCxpTot + cxpAdd;
    const capInit = Math.round((cajaUsd + invUsd + cxcTot - cxpTot) * 100) / 100;

    $('#apSum').innerHTML = `
      <div class="rl"><span>Dinero inicial en cuentas</span><b>${fmtCur(cajaUsd)}</b></div>
      <div class="rl"><span>Inventario inicial (a costo)</span><b>${fmtCur(invUsd)}</b></div>
      <div class="rl"><span>Por cobrar inicial</span><b>${fmtCur(cxcTot)}</b></div>
      <div class="rl"><span>Por pagar inicial</span><b class="${cxpTot > 0 ? 'bad' : ''}">-${fmtCur(cxpTot)}</b></div>
      <div class="rl tot ${capInit >= 0 ? 'pos' : 'neg'}"><span>Capital inicial calculado</span><b>${fmtCur(capInit)}</b></div>`;
  };

  const paintInvSub = (rowEl, it) => {
    const el = rowEl?.querySelector('.ap-inv-sub');
    if (!el) return;
    const curQ = Number(it.qty || 0);
    const proj = Math.round((curQ + it.laterDelta) * 1000) / 1000;
    const changed = Math.abs(curQ - it.origQty) >= 0.0004 || Math.abs(Number(it.cost || 0) - it.origCost) >= 0.00005 || Math.abs(Number(it.price || 0) - it.origPrice) >= 0.00005;
    const movTxt = Math.abs(it.laterDelta) >= 0.0004
      ? `Mov. posteriores: <b>${it.laterDelta > 0 ? '+' : ''}${qty(it.laterDelta)} ${esc(it.unit)}</b> · `
      : '';
    const sumWarn = (it.origQty < 0.0004 && it.laterDelta > 0.0004)
      ? `<br><span class="warn">Este stock viene de compras o producción; si escribes Cant. inicial aquí, se sumará a los ${qty(it.laterDelta)} ${esc(it.unit)} existentes.</span>`
      : '';
    el.innerHTML = `${movTxt}Stock actual${changed ? ' quedará en' : ''}: <b class="${proj < 0 ? 'bad' : 'in'}">${qty(proj)} ${esc(it.unit)}</b>${changed ? ' · <span class="warn">Modificado</span>' : ''}${sumWarn}`;
  };

  const drawInv = () => {
    const t = AP_STATE.q.trim().toLowerCase();
    const withCount = invDraft.filter(x => Number(x.qty || 0) > 0).length;
    $('#apInvCnt').textContent = `${withCount} de ${invDraft.length} con stock inicial`;
    const list = invDraft.filter(x => {
      if (AP_STATE.flt === 'with' && !(Number(x.qty || 0) > 0)) return false;
      if (AP_STATE.flt === 'zero' && Number(x.qty || 0) > 0) return false;
      if (!t) return true;
      return `${x.name} ${x.sku} ${x.cat}`.toLowerCase().includes(t);
    });
    if (!invDraft.length) {
      $('#apInvList').innerHTML = '<p class="mut">Aún no tienes productos con inventario creados. Crea tus productos primero en Inventario.</p>';
      return;
    }
    $('#apInvList').innerHTML = list.map(it => {
      const idx = invDraft.indexOf(it);
      return `<div class="ap-row stack" data-ini="${idx}" style="gap:.45rem">
        <div class="title-row" style="gap:.4rem">
          <b style="font-size:.94rem">${esc(it.name)}</b>
          <small class="mut">${esc(it.sku || it.unit)}</small>
        </div>
        <div class="ap-inv-grid">
          <label style="margin:0">Cant. inicial (${esc(it.unit)})
            <input type="number" step="0.001" min="0" data-inqf="${idx}" value="${it.qty}" style="text-align:right;font-weight:700">
          </label>
          <label style="margin:0">Costo (${esc(curLabel())})
            <input type="number" step="0.0001" min="0" data-incf="${idx}" value="${it.cost}" style="text-align:right">
          </label>
          <label style="margin:0">Precio venta
            <input type="number" step="0.01" min="0" data-inpf="${idx}" value="${it.price}" style="text-align:right">
          </label>
        </div>
        <small class="mut ap-inv-sub" style="display:block"></small>
      </div>`;
    }).join('') || '<p class="mut">No hay productos con ese filtro.</p>';

    list.forEach(it => {
      const idx = invDraft.indexOf(it);
      paintInvSub(document.querySelector(`[data-ini="${idx}"]`), it);
    });
  };

  const drawNewDebts = () => {
    $('#apNewCxc').innerHTML = newCxc.map((x, i) => `
      <div class="ap-row stack" data-cxci="${i}" style="gap:.45rem">
        <div class="grid">
          <label style="margin:0">Cliente (nombre)<input data-cxcf="name" list="apCustDl" value="${esc(x.name)}" placeholder="Ej: María González"></label>
          <label style="margin:0">Monto (${esc(curLabel())})<input data-cxcf="amt" type="number" step="0.01" min="0" value="${x.amount_usd || ''}"></label>
        </div>
        <div class="row0" style="gap:.45rem;align-items:flex-end">
          <label style="flex:1;margin:0">Nota (opcional)<input data-cxcf="note" value="${esc(x.note)}" placeholder="Ej: Factura pendiente anterior"></label>
          <button type="button" class="lnk bad" data-cxcrm="${i}" style="padding:.4rem .2rem">Quitar</button>
        </div>
      </div>`).join('') + (custOpts.length ? `<datalist id="apCustDl">${custOpts.map(c => `<option value="${esc(c.name)}">`).join('')}</datalist>` : '');

    $('#apNewCxp').innerHTML = newCxp.map((x, i) => `
      <div class="ap-row stack" data-cxpi="${i}" style="gap:.45rem">
        <div class="grid">
          <label style="margin:0">Proveedor (nombre)<input data-cxpf="name" list="apSupDl" value="${esc(x.name)}" placeholder="Ej: Distribuidora Central"></label>
          <label style="margin:0">Monto (${esc(curLabel())})<input data-cxpf="amt" type="number" step="0.01" min="0" value="${x.amount_usd || ''}"></label>
        </div>
        <div class="row0" style="gap:.45rem;align-items:flex-end">
          <label style="flex:1;margin:0">Nota (opcional)<input data-cxpf="note" value="${esc(x.note)}" placeholder="Ej: Saldo anterior"></label>
          <button type="button" class="lnk bad" data-cxprm="${i}" style="padding:.4rem .2rem">Quitar</button>
        </div>
      </div>`).join('') + (supOpts.length ? `<datalist id="apSupDl">${supOpts.map(c => `<option value="${esc(c.name)}">`).join('')}</datalist>` : '');
    paintSummary();
  };

  paintAccSubtitles();
  drawInv();
  drawNewDebts();

  if ($('#apRate')) $('#apRate').oninput = paintSummary;
  $('#apAccList').addEventListener('input', (e) => {
    const idx = e.target.dataset.acob;
    if (idx === undefined) return;
    accDraft[+idx].ob = Number(e.target.value || 0);
    paintAccSubtitles();
    paintSummary();
  });

  $('#apInvQ').oninput = (e) => { AP_STATE.q = e.target.value; drawInv(); };
  $('#apInvFlt').onclick = (e) => {
    const b = e.target.closest('[data-f]'); if (!b) return;
    AP_STATE.flt = b.dataset.f;
    document.querySelectorAll('#apInvFlt button').forEach(x => x.classList.toggle('on', x === b));
    drawInv();
  };
  $('#apInvList').addEventListener('input', (e) => {
    const t = e.target;
    let idx = null;
    if (t.dataset.inqf !== undefined) { idx = +t.dataset.inqf; invDraft[idx].qty = Math.max(0, Number(t.value || 0)); }
    else if (t.dataset.incf !== undefined) { idx = +t.dataset.incf; invDraft[idx].cost = Math.max(0, Number(t.value || 0)); }
    else if (t.dataset.inpf !== undefined) { idx = +t.dataset.inpf; invDraft[idx].price = Math.max(0, Number(t.value || 0)); }
    if (idx !== null) {
      paintInvSub(document.querySelector(`[data-ini="${idx}"]`), invDraft[idx]);
      paintSummary();
    }
  });

  $('#apAddCxc').onclick = () => { newCxc.push({name: '', amount_usd: '', note: ''}); drawNewDebts(); };
  $('#apAddCxp').onclick = () => { newCxp.push({name: '', amount_usd: '', note: ''}); drawNewDebts(); };
  $('#apNewCxc').addEventListener('input', (e) => {
    const r = e.target.closest('[data-cxci]'); if (!r) return;
    const it = newCxc[+r.dataset.cxci], f = e.target.dataset.cxcf;
    if (f === 'name') it.name = e.target.value;
    if (f === 'amt') { it.amount_usd = Number(e.target.value || 0); paintSummary(); }
    if (f === 'note') it.note = e.target.value;
  });
  $('#apNewCxc').addEventListener('click', (e) => {
    if (e.target.dataset.cxcrm !== undefined) { newCxc.splice(+e.target.dataset.cxcrm, 1); drawNewDebts(); }
  });
  $('#apNewCxp').addEventListener('input', (e) => {
    const r = e.target.closest('[data-cxpi]'); if (!r) return;
    const it = newCxp[+r.dataset.cxpi], f = e.target.dataset.cxpf;
    if (f === 'name') it.name = e.target.value;
    if (f === 'amt') { it.amount_usd = Number(e.target.value || 0); paintSummary(); }
    if (f === 'note') it.note = e.target.value;
  });
  $('#apNewCxp').addEventListener('click', (e) => {
    if (e.target.dataset.cxprm !== undefined) { newCxp.splice(+e.target.dataset.cxprm, 1); drawNewDebts(); }
  });

  $('#apBack').onclick = () => go('inicio');
  $('#apSave').onclick = () => run(async () => {
    const fecha = $('#apFecha').value || caracasDate();
    const rate = curRateVal();
    const changedInv = invDraft
      .filter(x =>
        Math.abs(Number(x.qty || 0) - x.origQty) >= 0.0004 ||
        Math.abs(Number(x.cost || 0) - x.origCost) >= 0.00005 ||
        Math.abs(Number(x.price || 0) - x.origPrice) >= 0.00005
      )
      .map(x => ({
        product_id: x.product_id,
        initial_stock: Number(x.qty || 0),
        unit_cost_usd: Number(x.cost || 0),
        sale_price_usd: Number(x.price || 0)
      }));

    const cleanCxc = newCxc
      .filter(x => String(x.name || '').trim() && Number(x.amount_usd || 0) > 0)
      .map(x => ({customer_name: x.name.trim(), amount_usd: Number(x.amount_usd), note: x.note?.trim() || null}));
    const cleanCxp = newCxp
      .filter(x => String(x.name || '').trim() && Number(x.amount_usd || 0) > 0)
      .map(x => ({supplier_name: x.name.trim(), amount_usd: Number(x.amount_usd), note: x.note?.trim() || null}));

    const res = await q(db.rpc('guardar_apertura_negocio', {
      p_fecha: fecha,
      p_rate: rate,
      p_replace_initial: true,
      p_cuentas: accDraft.map(a => ({id: a.id, opening_balance: Number(a.ob || 0)})),
      p_inventario: changedInv,
      p_por_cobrar: cleanCxc,
      p_por_pagar: cleanCxp
    }));
    toast(`Saldos iniciales actualizados · Capital inicial: ${fmtCur(res?.capital_inicial_usd || 0)}`);
    render();
  });
}
