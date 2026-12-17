// Compras: nueva compra o modificación, historial con filtros, anulación y pagos a proveedores
const CV = {cart: [], pays: [], edit: null}, CH = {f: 'all', q: '', from: '', to: ''};
const r2 = (n) => Math.round(n * 100) / 100;
const r4 = (n) => Math.round(n * 10000) / 10000;

async function cData() {
  const [products, sups, accs, taxes, units, debts] = await Promise.all([
    q(db.from('products').select('id,name,sku,unit,avg_cost_usd,last_cost_usd,is_combo,is_service,expiry_date,units_per_pack,pack_name').eq('active', true).order('name')).then(list => list.filter(p => !p.is_combo)),
    db.from('parties').select('id,name,phone,rif').eq('is_supplier', true).eq('active', true).order('name')
      .then(r => r.error ? q(db.from('parties').select('id,name,phone').eq('is_supplier', true).eq('active', true).order('name')) : r.data),
    loadActiveAccounts(),
    db.from('taxes').select('percent').eq('active', true).then(r => r.error ? [] : (r.data || [])),
    db.from('units').select('symbol,name,kind,factor_to_base').eq('active', true).order('factor_to_base', {ascending: false}).then(r => r.error ? [] : (r.data || [])),
    db.from('deudas_proveedores').select('supplier_id,debt_usd,vencido_usd').then(r => r.error ? [] : (r.data || []))
  ]);
  const defIva = Number((taxes || []).find(t => Number(t.percent) > 0)?.percent || 16);
  const um = Object.fromEntries((units || []).map(u => [u.symbol, u]));
  const debtMap = {};
  (debts || []).forEach(d => {
    const amt = Number(d.debt_usd || 0);
    if (d.supplier_id != null && amt > 0.01) {
      debtMap[String(d.supplier_id)] = {debt: Math.round(amt * 100) / 100, overdue: Math.round(Number(d.vencido_usd || 0) * 100) / 100};
    }
  });
  return {products, sups, accs, defIva, units: units || [], um, debtMap};
}

async function purchaseDetail(id) {
  const [b, items, pays] = await Promise.all([
    q(db.from('purchases').select('*, parties(name,phone)').eq('id', id).single()),
    q(db.from('purchase_items').select('product_id,quantity,unit_cost_usd,products(name,unit)').eq('purchase_id', id).order('id')),
    q(db.from('payments').select('id,account_id,method,currency,amount,amount_usd,exchange_rate,reference,paid_at,created_at,accounts(name)').eq('purchase_id', id).order('id'))
  ]);
  return {b, items, pays};
}

async function viewCompra() {
  if (CV.pre && CV.pre.length) CV.edit = null;
  const D = await cData(), pm = Object.fromEntries(D.products.map(p => [p.id, p]));
  const old = CV.edit ? await purchaseDetail(CV.edit) : null;
  if (old && old.b.status === 'anulada') {
    toast('No se puede modificar una compra anulada', true);
    CV.edit = null;
  }
  const editing = old && old.b.status !== 'anulada';
  const initCur = editing ? (old.b.currency || 'USD') : 'USD';
  const initRate = editing ? (+old.b.exchange_rate || S.rate || 1) : (S.rate || '');
  const line = (pid, qv = 1, costInCur = null) => {
    const p = pm[pid], u = +p?.last_cost_usd || +p?.avg_cost_usd || 0;
    const rt = Number($('#cRate')?.value || initRate || S.rate || 0);
    const cDef = initCur === 'USD' ? u : u * rt;
    return {pid, name: p?.name || ('Producto #' + pid), unit: p?.unit || 'und', qty: qv, cost: costInCur != null ? costInCur : r2(cDef)};
  };

  CV.cart = editing
    ? old.items.map(i => {
        const p = pm[i.product_id];
        const cVal = initCur === 'VES' ? r2(+i.unit_cost_usd * (+old.b.exchange_rate || 1)) : r2(+i.unit_cost_usd);
        return {
          pid: i.product_id,
          name: i.products?.name || p?.name || ('Producto #' + i.product_id),
          unit: i.products?.unit || p?.unit || 'und',
          qty: +i.quantity,
          cost: cVal,
          pack: Number(p?.units_per_pack) > 1 ? Number(p.units_per_pack) : 1,
          packName: p?.pack_name || 'bulto',
          usePack: false,
          byTotal: false,
          buyUnit: i.products?.unit || p?.unit || 'und',
          total: r2(+i.quantity * cVal),
          expiry: p?.expiry_date || '',
          showExp: !!p?.expiry_date
        };
      })
    : [];
  CV.pays = editing
    ? old.pays.map(p => ({acc: p.account_id, method: p.method || 'efectivo', amount: +p.amount, ref: p.reference || '', autoFull: false, expanded: true}))
    : [];
  const paysSig = (arr) => JSON.stringify((arr || []).map(p => ({acc: +p.acc, method: p.method || '', amount: +p.amount || 0, ref: p.ref || ''})));
  const origPaysSnap = paysSig(CV.pays);
  const openingNoItems = editing && old.items.length === 0;

  $('#view').innerHTML = `${editing ? `<div class="card title-row"><b>Corrigiendo la compra #${CV.edit}</b><button class="lnk" id="cCancel">Cancelar</button></div>` : ''}
  <div class="card stack" style="gap:.65rem">
    <div class="stack" style="gap:.3rem">
      <span style="font-size:.86rem;font-weight:700;color:var(--mut)">Proveedor</span>
      <input type="hidden" id="cSup" value="">
      <div id="cSupPicker"></div>
    </div>
    <details class="v-more" id="cMoreOpts">
      <summary>
        <span><b>Más opciones</b></span>
        <small class="mut" id="cOptsSum"></small>
      </summary>
      <div class="stack" style="margin-top:.65rem;gap:.65rem">
        <div class="grid">
          <label>Fecha de compra<input id="cDate" type="date" value="${esc(editing ? (old.b.purchase_date || caracasDate()) : caracasDate())}"></label>
          <label class="${S.bimoneda === false ? 'hidden' : ''}">Moneda de la factura<select id="cCur"><option value="USD">Moneda principal (${esc(curLabel())})</option><option value="VES">Bolívares (${esc(secSym())})</option></select></label>
          <label class="${S.bimoneda === false ? 'hidden' : ''}">Tasa (${esc(secSym())} por ${esc(curLabel())})<input id="cRate" type="number" step="0.0001" min="0.0001"></label>
        </div>
        <div class="row0" style="justify-content:space-between;flex-wrap:wrap;gap:.5rem;padding:.45rem .65rem;background:var(--bg);border:1px solid var(--line);border-radius:10px">
          <label class="chk" style="margin:0"><input type="checkbox" id="cIva"> <b>Aplicar IVA a esta compra</b></label>
          <label id="cIvaPctW" class="row0 hidden" style="margin:0;gap:.35rem">
            <span class="mut" style="font-size:.82rem">% IVA:</span>
            <input id="cIvaPct" type="number" step="0.5" min="0" max="100" value="${D.defIva}" style="width:4.8rem;min-height:36px;margin:0;padding:.25rem .45rem;text-align:right">
          </label>
        </div>
        <label style="margin:0">Nota o N.° de factura<input id="cNotes" placeholder="Ej: Factura #00451 o detalle del proveedor"></label>
      </div>
    </details>
  </div>
  <div class="card"><h2>Productos</h2>
    ${openingNoItems ? '<p class="mut" style="margin:0 0 .5rem">Esta compra viene de saldo inicial (sin detalle de artículos). Puedes modificar sus datos arriba o agregar productos.</p>' : ''}
    <div class="scan-row"><input id="cSearch" type="search" placeholder="Buscar producto o escanear código"><button type="button" class="icon-btn scan-btn" id="cScan" title="Escanear código de barras" aria-label="Escanear código de barras">${SCAN_ICO}</button></div><div class="list" id="cRes" style="margin:.5rem 0"></div><div id="cCart"></div>
  </div>
  <div class="card stack" id="cPayCard" style="gap:.7rem">
    <div class="title-row"><h2>Total y pago</h2></div>
    <div id="cTot"></div>
    <div class="v-seg" id="cPayMode" role="group" aria-label="Modalidad de pago">
      <button type="button" data-cpmode="contado" class="on">Contado</button>
      <button type="button" data-cpmode="credito">Crédito / Abono</button>
    </div>
    ${D.accs.length ? `<div class="stack" id="cQuickPayWrap" style="gap:.35rem"><small class="mut">Pago rápido (se ajusta solo al total):</small><div class="chips" id="cQuickPay">${D.accs.slice(0, 5).map(a => `<button type="button" data-cqacc="${a.id}">${esc(a.name)} (${a.currency === 'VES' ? esc(secSym()) : esc(curLabel())})</button>`).join('')}</div></div>` : ''}
    <div id="cPays"></div>
    <div class="row" style="margin:0"><button class="btn ghost" type="button" id="cAddPay" data-nodelay="1">+ Pago parcial / mixto</button></div>
    <div id="cBal"></div>
    <label id="cDueW" class="hidden" style="margin:0">Fecha límite del saldo<input id="cDue" type="date"></label>
    <div class="row" style="margin:.15rem 0 0"><button class="btn" id="cGo">${editing ? 'Guardar corrección' : 'Registrar compra'}</button></div>
  </div>`;

  $('#cCur').value = initCur;
  $('#cRate').value = S.bimoneda === false ? 1 : initRate;
  let initSupId = '';
  if (editing) {
    initSupId = old.b.supplier_id ? String(old.b.supplier_id) : '';
    if (initSupId && !D.sups.some(s => String(s.id) === initSupId)) {
      D.sups.push({id: old.b.supplier_id, name: old.b.parties?.name || ('Proveedor #' + old.b.supplier_id), phone: old.b.parties?.phone || null});
    }
    $('#cDue').value = old.b.due_date || '';
    $('#cNotes').value = old.b.notes || '';
    $('#cIva').checked = !!old.b.apply_iva || Number(old.b.tax_usd || 0) > 0;
    if (Number(old.b.iva_percent || 0) > 0) $('#cIvaPct').value = Number(old.b.iva_percent);
  }
  const cDebtMap = {...(D.debtMap || {})};
  if (editing && old.b.supplier_id != null && old.b.status === 'registrada') {
    const k = String(old.b.supplier_id);
    const curD = cDebtMap[k];
    if (curD) {
      const oldPaidUsd = (old.pays || []).reduce((a, p) => a + Number(p.amount_usd || 0), 0);
      const ownBal = Math.max(0, Number(old.b.total_usd || 0) - oldPaidUsd);
      const remDebt = Math.max(0, Math.round((curD.debt - ownBal) * 100) / 100);
      const ownOver = (old.b.due_date && old.b.due_date < caracasDate()) ? ownBal : 0;
      const remOver = Math.max(0, Math.round((curD.overdue - ownOver) * 100) / 100);
      if (remDebt > 0.01) cDebtMap[k] = {debt: remDebt, overdue: remOver};
      else delete cDebtMap[k];
    }
  }
  mountPartyPicker({
    wrapEl: $('#cSupPicker'),
    hiddenInput: $('#cSup'),
    list: D.sups,
    debtMap: cDebtMap,
    initialId: initSupId || null,
    emptyLabel: 'Sin proveedor',
    placeholder: 'Buscar proveedor por nombre, teléfono o RIF...',
    kindLabel: 'proveedor',
    onCreate: async (prefill) => {
      const data = await openQuickPartyModal({kind: 'supplier', prefill: prefill || ''});
      if (!data) return null;
      const s = await q(db.from('parties').insert({name: data.name, phone: data.phone, rif: data.rif, is_supplier: true, is_customer: false}).select('id,name,phone,rif').single());
      toast(`Proveedor "${s.name}" creado y seleccionado`);
      return s;
    }
  });
  const syncCIva = () => { $('#cIvaPctW').classList.toggle('hidden', !$('#cIva').checked); };
  syncCIva();

  const syncCOptsSummary = () => {
    const el = $('#cOptsSum');
    if (!el) return;
    const hoy = caracasDate();
    const dt = $('#cDate')?.value || hoy;
    const parts = [dt === hoy ? 'Hoy' : dmy(dt)];
    if (S.bimoneda !== false) {
      const cVal = $('#cCur')?.value || 'USD';
      parts.push(cVal === 'VES' ? `En ${secSym()}` : `En ${curLabel()}`);
      const rt = +$('#cRate')?.value || 0;
      parts.push(rt > 0 ? `Tasa ${fmt(rt, 2)}` : 'Sin tasa');
    }
    if ($('#cIva')?.checked) parts.push(`IVA ${qty(+$('#cIvaPct')?.value || 0)}%`);
    else parts.push('Sin IVA');
    if (($('#cNotes')?.value || '').trim()) parts.push('Con nota');
    el.textContent = parts.join(' · ');
  };
  const initNonDefCOpts = !!(
    initCur === 'VES' ||
    $('#cIva')?.checked ||
    ($('#cNotes')?.value || '').trim() ||
    ($('#cDate')?.value && $('#cDate').value !== caracasDate())
  );
  if (initNonDefCOpts && $('#cMoreOpts')) $('#cMoreOpts').open = true;
  syncCOptsSummary();

  let cPayMode = (editing && old.b.status === 'registrada') ? 'credito' : 'contado';

  let pcur = initCur;
  const cur = () => $('#cCur').value, rate = () => +$('#cRate').value || 0;
  const inUsd = (v) => cur() === 'USD' ? v : (rate() ? v / rate() : 0);
  const payUsd = (p) => { const a = D.accs.find(x => x.id === +p.acc); return !a ? 0 : a.currency === 'USD' ? p.amount : (rate() ? p.amount / rate() : 0); };
  const compatUnitsOf = (baseSym) => {
    if (typeof compatibleUnits === 'function') return compatibleUnits(D.units, D.um, baseSym);
    const base = D.um?.[baseSym];
    if (!base || !base.kind || !(Number(base.factor_to_base) > 0)) return [{symbol: baseSym || 'und', factor_to_base: 1}];
    const list = (D.units || []).filter(u => u.kind === base.kind && Number(u.factor_to_base) > 0);
    return list.length ? list : [base];
  };
  const convUnitVal = (val, fromSym, toSym) => {
    if (typeof convertQtyUnit === 'function') return convertQtyUnit(val, fromSym, toSym, D.um);
    const n = Number(val) || 0;
    if (!fromSym || !toSym || fromSym === toSym) return n;
    const uF = D.um?.[fromSym], uT = D.um?.[toSym];
    if (!uF || !uT || uF.kind !== uT.kind || !(Number(uT.factor_to_base) > 0)) return n;
    return n * (Number(uF.factor_to_base) / Number(uT.factor_to_base));
  };
  const newLine = (pid) => {
    const p = pm[pid], u = +p.last_cost_usd || +p.avg_cost_usd || 0;
    const cDef = r2(cur() === 'USD' ? u : u * rate());
    return {
      pid, name: p.name, unit: p.unit, qty: 1, cost: cDef,
      pack: Number(p.units_per_pack) > 1 ? Number(p.units_per_pack) : 1,
      packName: p.pack_name || 'bulto',
      usePack: false,
      byTotal: false,
      buyUnit: p.unit || 'und',
      total: cDef,
      expiry: p.expiry_date || '',
      showExp: !!p.expiry_date
    };
  };
  const effQty = (c) => {
    if (c.byTotal) {
      return Math.round(convUnitVal(Number(c.qty || 0), c.buyUnit || c.unit, c.unit) * 1000000) / 1000000;
    }
    return Math.round((Number(c.qty || 0) * (c.usePack ? Math.max(1, Number(c.pack || 1)) : 1)) * 1000) / 1000;
  };
  const lineTotalCur = (c) => c.byTotal ? Number(c.total || 0) : (Number(c.qty || 0) * Number(c.cost || 0));
  const effUnitCost = (c) => {
    if (c.byTotal) {
      const qBase = effQty(c);
      return qBase > 0 ? r4(Number(c.total || 0) / qBase) : 0;
    }
    const pk = c.usePack ? Math.max(1, Number(c.pack || 1)) : 1;
    return pk > 1 ? r4(Number(c.cost || 0) / pk) : Number(c.cost || 0);
  };

  const isCompactCQuickPay = () => CV.pays.length === 1 && !!CV.pays[0].autoFull && !CV.pays[0].expanded;
  const syncCPayModeUI = () => {
    document.querySelectorAll('#cPayMode button').forEach(b => b.classList.toggle('on', b.dataset.cpmode === cPayMode));
    if ($('#cQuickPayWrap')) $('#cQuickPayWrap').classList.toggle('hidden', cPayMode !== 'contado');
    if ($('#cAddPay')) $('#cAddPay').textContent = cPayMode === 'credito' ? '+ Agregar abono inicial' : '+ Pago parcial / mixto';
    const actAccId = (CV.pays.length === 1 && CV.pays[0].autoFull) ? String(CV.pays[0].acc) : '';
    document.querySelectorAll('#cQuickPay button').forEach(b => b.classList.toggle('on', !!actAccId && b.dataset.cqacc === actAccId));
  };

  const totals = () => {
    const cartSub = CV.cart.reduce((a, c) => a + inUsd(lineTotalCur(c)), 0);
    const ivaOn = $('#cIva').checked, ivaPct = ivaOn ? Math.max(0, +$('#cIvaPct').value || 0) : 0;
    const tax = (openingNoItems && !CV.cart.length) ? 0 : (ivaOn ? cartSub * ivaPct / 100 : 0);
    const tot = (openingNoItems && !CV.cart.length) ? +old.b.total_usd : (cartSub + tax);
    const rt = rate();
    const showBs = S.bimoneda !== false && rt > 0;

    // Si el pago se cargó con Pago rápido y no fue editado a mano, se mantiene sincronizado con el total actual
    if (CV.pays.length === 1 && CV.pays[0].autoFull) {
      const p0 = CV.pays[0];
      const a0 = D.accs.find(x => x.id === +p0.acc);
      if (a0) {
        const nextAmt = r2(tot * (a0.currency === 'USD' ? 1 : (rt || 1)));
        p0.amount = nextAmt;
        const amtInp = document.querySelector('#cPays .payl[data-i="0"] input[data-f="amount"]');
        if (amtInp && document.activeElement !== amtInp) amtInp.value = nextAmt;
      }
    }

    const paid = CV.pays.reduce((a, p) => a + payUsd(p), 0), bal = tot - paid;
    $('#cTot').innerHTML = `${ivaOn ? `<small class="mut" style="display:block">Subtotal: ${fmtCur(cartSub)} · IVA (${qty(ivaPct)}%): ${fmtCur(tax)} · El IVA se prorratea al costo en inventario</small>` : ''}<div class="v-tot-main"><span class="big">${fmtCur(tot)}</span>${showBs ? `<span class="mut">${fmtSec(tot * rt)}</span>` : ''}</div>`;

    const qSumEl = $('#cQPayAmt');
    if (qSumEl && isCompactCQuickPay()) {
      const p0 = CV.pays[0], a0 = D.accs.find(x => x.id === +p0.acc);
      const mMap = accMethods(a0);
      const mLbl = mMap[p0.method] || p0.method || 'Pago';
      const amtLbl = a0 ? money(p0.amount, a0.currency) : fmtCur(tot);
      const balHint = a0 ? accBalanceLine(a0, p0.amount, true) : '';
      qSumEl.innerHTML = tot > 0.005
        ? `<b>Pago completo: ${amtLbl}</b><small class="mut" style="display:block">${esc(a0?.name || 'Cuenta')} · ${esc(mLbl)}${p0.ref ? ' · Ref: ' + esc(p0.ref) : ''}</small>${balHint ? `<small style="display:block;margin-top:.1rem">${balHint}</small>` : ''}`
        : `<b>Pago automático desde ${esc(a0?.name || 'cuenta')}</b><small class="mut" style="display:block">${esc(mLbl)} · se completará al agregar productos</small>`;
    }

    if (cPayMode === 'contado') {
      if (tot <= 0.005) {
        $('#cBal').innerHTML = '<small class="mut">Agrega productos para calcular el total.</small>';
      } else if (!CV.pays.length) {
        $('#cBal').innerHTML = '<small class="mut">Toca una cuenta en <b>Pago rápido</b> arriba o agrega un pago mixto.</small>';
      } else if (bal > 0.01) {
        $('#cBal').innerHTML = `<span class="warn">Faltan <b>${fmtCur(bal)}</b>${showBs ? ' (' + fmtSec(bal * rt) + ')' : ''} para completar el contado.</span> <button type="button" class="lnk" data-cgocred="1" style="padding:0;font-size:.84rem">Cambiar a Crédito / Abono</button>`;
      } else if (bal < -0.01) {
        $('#cBal').innerHTML = `<span class="warn">El pago supera el total por <b>${fmtCur(-bal)}</b>. Ajusta el monto.</span>`;
      } else {
        $('#cBal').innerHTML = isCompactCQuickPay() ? '' : `<span class="in"><b>Pago completo (${fmtCur(paid)})</b></span>`;
      }
      $('#cDueW').classList.add('hidden');
    } else {
      $('#cBal').innerHTML = (paid > 0.01 ? `Abono inicial: <b>${fmtCur(paid)}</b> · ` : '')
        + (bal > 0.01
          ? `<span class="warn">Queda por pagar: <b>${fmtCur(bal)}</b>${showBs ? ' (' + fmtSec(bal * rt) + ')' : ''}</span>`
          : bal < -0.01
            ? `<span class="warn">El pago supera el total por <b>${fmtCur(-bal)}</b>.</span>`
            : '<span class="in"><b>Saldo cubierto</b></span>');
      $('#cDueW').classList.toggle('hidden', !(bal > 0.01));
    }

    if ($('#cGo') && !editing) {
      $('#cGo').textContent = (cPayMode === 'credito' && (CV.cart.length || openingNoItems) && bal > 0.01)
        ? (paid > 0.01 ? 'Registrar compra (con abono)' : 'Registrar compra a crédito')
        : 'Registrar compra';
    }
    syncCPayModeUI();
    syncCOptsSummary();
    document.querySelectorAll('#cCart .pl').forEach(l => {
      const c = CV.cart[+l.dataset.i];
      if (!c) return;
      const ltEl = l.querySelector('.lt');
      if (!ltEl) return;
      if (c.byTotal) {
        const qBase = effQty(c);
        const uCost = effUnitCost(c);
        const uCostTxt = cur() === 'USD' ? fmtCur(uCost, 4) : fmtSec(uCost);
        const parts = [];
        if (qBase > 0) {
          if ((c.buyUnit || c.unit) !== c.unit) parts.push(`Entran ${qty(qBase)} ${c.unit}`);
          parts.push(`Costo: ${uCostTxt}/${c.unit}`);
          if (cur() === 'VES' && rt > 0 && uCost > 0) parts.push(`≈ ${fmtCur(uCost / rt, 4)}/${c.unit}`);
        } else {
          parts.push('Indica cantidad y precio total');
        }
        ltEl.textContent = parts.join(' · ');
        return;
      }
      const totStr = cur() === 'USD' ? fmtCur(c.qty * c.cost) : fmtSec(c.qty * c.cost);
      const uStr = c.usePack && Number(c.pack) > 1
        ? ` · Entran ${qty(effQty(c))} ${c.unit} (${cur() === 'USD' ? fmtCur(effUnitCost(c), 4) : fmtSec(effUnitCost(c))}/${c.unit})`
        : '';
      ltEl.textContent = 'Total: ' + totStr + uStr;
    });
    document.querySelectorAll('#cPays .payl').forEach(l => {
      const p = CV.pays[+l.dataset.i], a = D.accs.find(x => x.id === +p.acc), u = payUsd(p);
      l.querySelector('.eq').textContent = '≈ ' + fmtCur(u) + (S.bimoneda !== false ? ' | ' + fmtSec(u * rt) : '');
      const bl = l.querySelector('.abal');
      if (bl) bl.innerHTML = accBalanceLine(a, p.amount, true);
    });
    return {sub: cartSub, tax, ivaOn, ivaPct, tot, paid, bal};
  };
  const packsOn = typeof hasMod === 'function' && hasMod('packs');
  const drawCart = () => {
    const cSym = cur() === 'USD' ? esc(curLabel()) : esc(secSym());
    $('#cCart').innerHTML = CV.cart.map((c, i) => {
      const pr = pm[c.pid];
      const canExp = pr && !pr.is_service;
      const pName = c.packName || pr?.pack_name || 'bulto';
      const pkCap = Number(pr?.units_per_pack) > 1 ? Number(pr.units_per_pack) : 0;
      const uOpts = c.byTotal ? compatUnitsOf(c.unit) : [];
      const hasMultiUnits = uOpts.length > 1;
      const selBuyU = hasMultiUnits && uOpts.some(u => u.symbol === c.buyUnit) ? c.buyUnit : c.unit;
      if (c.byTotal) c.buyUnit = selBuyU;

      const fieldsHtml = c.byTotal
        ? `${hasMultiUnits
            ? `<div class="fm-qty-row" style="grid-column:1/-1">
                <label style="margin:0">Cantidad comprada<input data-f="qty" type="number" step="0.001" min="0.001" value="${c.qty}" placeholder="Ej: 900"></label>
                <label style="margin:0">Unidad<select data-f="buyUnit">${uOpts.map(u => `<option value="${esc(u.symbol)}" ${u.symbol === selBuyU ? 'selected' : ''}>${esc(u.symbol)}</option>`).join('')}</select></label>
              </div>
              <label style="grid-column:1/-1">Precio total pagado (${cSym})<input data-f="total" type="number" step="0.01" min="0" value="${c.total}"></label>`
            : `<label>Cant. (${esc(c.unit)})<input data-f="qty" type="number" step="0.001" min="0.001" value="${c.qty}"></label>
              <label>Precio total (${cSym})<input data-f="total" type="number" step="0.01" min="0" value="${c.total}"></label>`}
          ${c.showExp && canExp ? `<label>Vencimiento lote<input data-f="expiry" type="date" value="${esc(c.expiry || '')}"></label>` : ''}`
        : `<label>${c.usePack ? `Cant. (${esc(pName)}s)` : `Cant. (${esc(c.unit)})`}<input data-f="qty" type="number" step="0.001" min="0.001" value="${c.qty}"></label>
          <label>${c.usePack ? `Costo del ${esc(pName)} (${cSym})` : `Costo unit. (${cSym})`}<input data-f="cost" type="number" step="0.0001" min="0" value="${c.cost}"></label>
          ${c.usePack ? `<label>${esc(c.unit)} por ${esc(pName)}<input data-f="pack" type="number" step="0.001" min="1" value="${c.pack}"></label>` : ''}
          ${c.showExp && canExp ? `<label>Vencimiento lote<input data-f="expiry" type="date" value="${esc(c.expiry || '')}"></label>` : ''}`;

      return `<div class="pl pl-card" data-i="${i}">
        <div class="pl-top">
          <div class="pl-top-info">
            <b>${esc(c.name)}</b>
            <div class="c-line-meta">
              <small class="lt"></small>
              <button type="button" class="lnk c-mode-lnk" data-bytot="${i}" data-nodelay="1">${c.byTotal ? 'Usar costo unit.' : 'Por precio total'}</button>
            </div>
          </div>
          <div class="pl-top-acts">
            ${packsOn && canExp ? `<button type="button" class="lnk" data-pack="${i}" style="font-size:.8rem">${c.usePack ? 'Por ' + esc(c.unit) : 'Por ' + esc(pName) + (pkCap > 1 ? ' (×' + qty(pkCap) + ')' : '')}</button>` : ''}
            ${canExp && !c.showExp ? `<button type="button" class="lnk" data-exp="${i}" style="font-size:.8rem">+ Venc.</button>` : ''}
            <button type="button" class="lnk bad" data-rm="${i}" style="font-size:.8rem">Quitar</button>
          </div>
        </div>
        <div class="pl-fields">${fieldsHtml}</div>
      </div>`;
    }).join('') || (openingNoItems ? '<p class="mut">Sin artículos detallados (mantiene el monto inicial).</p>' : '<p class="mut">Busca y agrega productos.</p>');
    totals();
  };
  const drawPays = () => {
    if (isCompactCQuickPay()) {
      $('#cPays').innerHTML = `<div class="v-qpay-sum">
        <div id="cQPayAmt" style="flex:1;min-width:140px"></div>
        <div class="row0" style="gap:.3rem;flex:none">
          <button type="button" class="btn ghost" data-cpexp="0" data-nodelay="1" style="min-height:36px;padding:.2rem .65rem;font-size:.82rem">Editar / Ref.</button>
          <button type="button" class="btn ghost" data-rmp="0" data-nodelay="1" aria-label="Quitar pago" title="Quitar pago" style="min-height:36px;min-width:36px;padding:.2rem .5rem">&times;</button>
        </div>
      </div>`;
      totals();
      return;
    }
    $('#cPays').innerHTML = CV.pays.map((p, i) => `<div class="stack payl" data-i="${i}">
      <div class="ln2"><label>Cuenta<select data-f="acc">${acctOpts(D.accs, p.acc)}</select></label><label>Método<select data-f="method">${optList(accMethods(D.accs.find(x => x.id === +p.acc)), p.method)}</select></label></div>
      <small class="abal" style="display:block;margin-top:-.3rem"></small>
      <div class="ln2"><label>Monto<input data-f="amount" type="number" step="0.01" min="0" value="${p.amount}"></label><label>Referencia<input data-f="ref" value="${esc(p.ref)}" placeholder="Opcional"></label></div>
      <small class="mut eq"></small><button type="button" class="lnk bad" data-rmp="${i}" style="align-self:flex-start;padding:0">Quitar pago</button></div>`).join('')
      || (cPayMode === 'credito' ? '<small class="mut">Sin abono inicial: el monto total quedará por pagar.</small>' : '');
    totals();
  };
  if (!editing) {
    (CV.pre || []).forEach(x => { if (pm[x.pid]) { const l = newLine(x.pid); l.qty = x.qty; CV.cart.push(l); } });
    CV.pre = null;
  }
  drawCart(); drawPays();

  if ($('#cCancel')) $('#cCancel').onclick = () => { CV.edit = null; render(); };

  $('#cSearch').oninput = (e) => {
    const t = normTxt(e.target.value.trim());
    $('#cRes').innerHTML = t ? (D.products.filter(p => normTxt(`${p.name} ${p.sku || ''}`).includes(t)).slice(0, 6).map(p => `<button class="item" data-add="${p.id}"><span><b>${esc(p.name)}</b><small>Último costo: ${fmtCur(p.last_cost_usd || p.avg_cost_usd)}</small></span><span class="mut">+</span></button>`).join('') || '<p class="mut">Sin resultados.</p>') : '';
  };
  const addCompraByCode = (code) => {
    const p = findBySku(D.products, code);
    if (!p) return {ok: false, msg: 'Código no registrado: ' + code};
    const ex = CV.cart.find(c => c.pid === p.id);
    if (ex) ex.qty = Math.round((ex.qty + 1) * 1000) / 1000;
    else CV.cart.push(newLine(p.id));
    drawCart();
    const curQ = CV.cart.find(c => c.pid === p.id)?.qty || 1;
    return {ok: true, msg: `${p.name} (x${qty(curQ)})`};
  };
  $('#cScan').onclick = () => openScanner({
    title: 'Escanear para compra',
    continuous: true,
    allowContinuous: true,
    onCode: addCompraByCode
  });
  bindEnterSku($('#cSearch'), (code) => {
    const r = addCompraByCode(code);
    if (r.ok) { scanBeep(true); toast(r.msg); $('#cSearch').value = ''; $('#cRes').innerHTML = ''; return true; }
    return false;
  });
  $('#cRes').onclick = (e) => {
    const b = e.target.closest('[data-add]'); if (!b) return;
    const id = +b.dataset.add, ex = CV.cart.find(c => c.pid === id); if (ex) ex.qty++; else CV.cart.push(newLine(id));
    $('#cSearch').value = ''; $('#cRes').innerHTML = ''; drawCart();
  };
  const onCartField = (e) => {
    const l = e.target.closest('.pl'); if (!l || !e.target.dataset.f) return;
    const fkey = e.target.dataset.f;
    const c = CV.cart[+l.dataset.i];
    if (!c) return;
    if (fkey === 'expiry' || fkey === 'buyUnit') {
      c[fkey] = e.target.value;
    } else {
      c[fkey] = +e.target.value || 0;
    }
    if (c.byTotal) {
      const qBase = effQty(c);
      c.cost = qBase > 0 ? r4(Number(c.total || 0) / qBase) : 0;
    } else if (fkey === 'qty' || fkey === 'cost') {
      c.total = r2(Number(c.qty || 0) * Number(c.cost || 0));
    }
    totals();
  };
  $('#cCart').addEventListener('input', onCartField);
  $('#cCart').addEventListener('change', onCartField);
  $('#cCart').addEventListener('click', (e) => {
    if (e.target.dataset.rm !== undefined) { CV.cart.splice(+e.target.dataset.rm, 1); drawCart(); return; }
    if (e.target.dataset.bytot !== undefined) {
      const c = CV.cart[+e.target.dataset.bytot];
      if (!c) return;
      if (!c.byTotal) {
        if (c.usePack) {
          c.qty = effQty(c) || 1;
          c.cost = effUnitCost(c);
          c.usePack = false;
        }
        c.total = r2(Number(c.qty || 0) * Number(c.cost || 0));
        c.buyUnit = c.unit || 'und';
        c.byTotal = true;
      } else {
        const qBase = effQty(c);
        const uCost = effUnitCost(c);
        c.byTotal = false;
        c.buyUnit = c.unit || 'und';
        c.qty = qBase > 0 ? qBase : 1;
        c.cost = uCost;
      }
      drawCart();
      return;
    }
    if (e.target.dataset.pack !== undefined) {
      const c = CV.cart[+e.target.dataset.pack];
      const pr = pm[c.pid];
      const defPk = Number(pr?.units_per_pack) > 1 ? Number(pr.units_per_pack) : 12;
      if (c.byTotal) {
        const qBase = effQty(c);
        const uCost = effUnitCost(c);
        c.byTotal = false;
        c.buyUnit = c.unit || 'und';
        c.qty = qBase > 0 ? qBase : 1;
        c.cost = uCost;
      }
      if (!c.usePack) {
        c.usePack = true;
        const pk = Number(c.pack) > 1 ? Number(c.pack) : defPk;
        c.pack = pk;
        c.cost = r4(Number(c.cost || 0) * pk);
      } else {
        const pk = Math.max(1, Number(c.pack) || 1);
        c.usePack = false;
        c.cost = r4(Number(c.cost || 0) / pk);
      }
      drawCart();
      return;
    }
    if (e.target.dataset.exp !== undefined) {
      CV.cart[+e.target.dataset.exp].showExp = true;
      drawCart();
    }
  });
  $('#cPays').addEventListener('input', (e) => {
    const l = e.target.closest('.payl'), f = e.target.dataset.f; if (!l || !f) return;
    const p = CV.pays[+l.dataset.i];
    if (f === 'acc') {   // al cambiar de cuenta, el monto se convierte con la tasa (USD <-> Bs)
      const usd = payUsd(p), a = D.accs.find(x => x.id === +e.target.value);
      p.acc = a.id; p.amount = r2(usd * (a.currency === 'USD' ? 1 : rate())); const al = accMethods(a); if (!al[p.method]) p.method = Object.keys(al)[0]; drawPays(); return;
    }
    if (f === 'amount') {
      p.autoFull = false;
      p.amount = +e.target.value || 0;
    } else {
      p[f] = e.target.value;
    }
    totals();
  });
  $('#cPays').addEventListener('click', (e) => {
    const expB = e.target.closest('[data-cpexp]');
    if (expB) {
      const p = CV.pays[+expB.dataset.cpexp];
      if (p) { p.expanded = true; drawPays(); }
      return;
    }
    const rmB = e.target.closest('[data-rmp]');
    if (rmB) { CV.pays.splice(+rmB.dataset.rmp, 1); drawPays(); }
  });
  $('#cPayMode').onclick = (e) => {
    const b = e.target.closest('[data-cpmode]'); if (!b) return;
    const next = b.dataset.cpmode;
    if (next === cPayMode) return;
    cPayMode = next;
    if (cPayMode === 'credito' && CV.pays.length === 1 && CV.pays[0].autoFull) {
      CV.pays = [];
    }
    drawPays();
  };
  $('#cBal').addEventListener('click', (e) => {
    if (e.target.closest('[data-cgocred]')) {
      cPayMode = 'credito';
      drawPays();
    }
  });
  if ($('#cQuickPay')) {
    $('#cQuickPay').onclick = (e) => {
      const b = e.target.closest('[data-cqacc]'); if (!b) return;
      const a = D.accs.find(x => String(x.id) === b.dataset.cqacc);
      if (!a) return;
      cPayMode = 'contado';
      const t = totals();
      const amt = r2(t.tot * (a.currency === 'USD' ? 1 : (rate() || 1)));
      CV.pays = [{acc: a.id, method: Object.keys(accMethods(a))[0] || 'efectivo', amount: amt, ref: '', autoFull: true, expanded: false}];
      drawPays();
    };
  }
  $('#cCur').onchange = () => {   // al cambiar la moneda de la factura, los costos y totales se convierten con la tasa
    const nc = cur();
    if (nc !== pcur) {
      const rt = rate();
      CV.cart.forEach(c => {
        c.cost = r4(nc === 'VES' ? c.cost * rt : (rt ? c.cost / rt : c.cost));
        if (c.byTotal) c.total = r2(nc === 'VES' ? c.total * rt : (rt ? c.total / rt : c.total));
      });
      pcur = nc;
    }
    drawCart();
  };
  ['cRate', 'cIvaPct', 'cNotes'].forEach(id => $('#' + id).addEventListener('input', totals));
  $('#cDate').addEventListener('change', syncCOptsSummary);
  $('#cIva').addEventListener('change', () => { syncCIva(); totals(); });
  $('#cAddPay').onclick = () => {
    const a = D.accs[0]; if (!a) return toast('No hay cuentas de pago configuradas', true);
    if (CV.pays.length === 1 && CV.pays[0].autoFull) {
      CV.pays[0].autoFull = false;
      CV.pays[0].expanded = true;
    }
    const t = totals();
    CV.pays.push({acc: a.id, method: Object.keys(accMethods(a))[0], amount: t.bal > 0 ? r2(t.bal * (a.currency === 'USD' ? 1 : rate())) : 0, ref: '', autoFull: false, expanded: true});
    drawPays();
  };

  $('#cGo').onclick = () => run(async () => {
    if (!CV.cart.length && !openingNoItems) throw new Error('Agrega al menos un producto');
    if (CV.cart.some(c => !(effQty(c) > 0))) throw new Error('Indica una cantidad mayor que cero en todos los productos');
    const t = totals();
    if (t.paid > t.tot + 0.01) throw new Error('El pago supera el total de la compra. Ajusta los montos en la sección Pagos.');
    const cleanPays = CV.pays.filter(x => +x.amount > 0).map(p => ({account_id: +p.acc, method: p.method, amount: +p.amount, reference: p.ref || null}));
    if (cPayMode === 'contado' && t.bal > 0.01) {
      const target = $('#cQuickPayWrap') || $('#cPayCard');
      if (target) {
        target.classList.remove('v-attn');
        void target.offsetWidth;
        target.classList.add('v-attn');
        target.scrollIntoView({behavior: 'smooth', block: 'center'});
      }
      if (!cleanPays.length) throw new Error('Elige una cuenta en Pago rápido para pagar de contado, o cambia a "Crédito / Abono".');
      throw new Error(`El pago no cubre el total (faltan ${fmtCur(t.bal)}). Completa el monto o cambia a "Crédito / Abono".`);
    }
    const touchedIds = CV.cart.map(c => Number(c.pid)).filter(Boolean);
    const beforeCosts = touchedIds.length ? await snapshotProductCosts() : null;

    if (editing) {
      const paysChanged = paysSig(CV.pays) !== origPaysSnap;
      try {
        await q(db.rpc('actualizar_compra', {
          p_id: CV.edit,
          p_supplier_id: +$('#cSup').value || null,
          p_currency: cur(),
          p_rate: rate(),
          p_due_date: $('#cDue').value || null,
          p_notes: $('#cNotes').value.trim() || null,
          p_items: CV.cart.map(c => ({product_id: c.pid, quantity: effQty(c), unit_cost: effUnitCost(c), expiry_date: (c.showExp && c.expiry) ? c.expiry : null})),
          p_purchase_date: $('#cDate')?.value || old.b.purchase_date || null,
          p_apply_iva: t.ivaOn,
          p_iva_percent: t.ivaOn ? t.ivaPct : 0,
          p_replace_payments: paysChanged,
          p_payments: paysChanged ? cleanPays : []
        }));
      } catch (err) {
        if (err.code === 'PGRST202' || /actualizar_compra/i.test(err.message || '')) {
          throw new Error('No se pudo completar la operación en esta compra.');
        }
        throw err;
      }
      const editedId = CV.edit;
      CV.edit = null;
      toast('Compra #' + editedId + ' modificada. Stock, costos y saldos actualizados.');
      SUB.com = 'historial';
      render();
      if (beforeCosts) await checkPurchaseCostImpact(beforeCosts, touchedIds, {title: 'Compra #' + editedId});
      return;
    }

    const id = await q(db.rpc('registrar_compra', {p_supplier_id: +$('#cSup').value || null, p_purchase_date: $('#cDate')?.value || caracasDate(), p_currency: cur(), p_rate: rate(), p_apply_iva: t.ivaOn, p_iva_percent: t.ivaOn ? t.ivaPct : 0, p_notes: $('#cNotes').value.trim() || null,
      p_items: CV.cart.map(c => ({product_id: c.pid, quantity: effQty(c), unit_cost: effUnitCost(c), expiry_date: (c.showExp && c.expiry) ? c.expiry : null}))}));
    let perr = null;
    try { for (const p of cleanPays) await q(db.rpc('registrar_pago_compra', {p_purchase_id: id, p_account_id: p.account_id, p_method: p.method, p_amount: p.amount, p_reference: p.reference, p_rate: rate()})); }
    catch (e) { perr = e.message || 'error desconocido'; }
    if ($('#cDue').value) await q(db.from('purchases').update({due_date: $('#cDue').value}).eq('id', id));
    if (perr) toast('Compra #' + id + ' registrada, pero un pago falló: ' + perr + '. Revísalo en el historial.', true);
    else toast('Compra #' + id + ' registrada' + (t.bal > 0.01 ? ' (queda por pagar)' : ' y pagada') + '. Stock y costos actualizados.');
    render();
    if (beforeCosts) await checkPurchaseCostImpact(beforeCosts, touchedIds, {title: 'Compra #' + id});
  });
}


// ---------- Aviso automático de impacto de costos (Reventa, Fórmulas y Combos) ----------
async function snapshotProductCosts() {
  try {
    const prods = await q(db.from('products').select('id,avg_cost_usd,auto_cost_usd,manual_cost_usd').eq('active', true));
    const map = {};
    (prods || []).forEach(p => {
      map[Number(p.id)] = Number(p.auto_cost_usd ?? p.avg_cost_usd ?? p.manual_cost_usd ?? 0);
    });
    return map;
  } catch (e) {
    return {};
  }
}

function roundImpactPrice(val, mode) {
  if (typeof roundPriceRule === 'function') return roundPriceRule(val, mode);
  const n = Math.max(0, Number(val) || 0);
  if (mode === '0.5') return Math.ceil(n * 2 - 1e-9) / 2;
  if (mode === '1') return Math.ceil(n - 1e-9);
  return Math.round(n * 100) / 100;
}

async function checkPurchaseCostImpact(beforeCostMap, touchedPids, opts = {}) {
  try {
    // Respetar permisos en Modo Empleado (no mostrar costos/márgenes si no tiene inventario completo)
    if (S.role === 'vendedor' && typeof staffCan === 'function' && !staffCan('inventario_full')) return false;
    const pidSet = new Set((touchedPids || []).map(Number).filter(Boolean));
    if (!pidSet.size || !beforeCostMap) return false;

    const [prods, recipes] = await Promise.all([
      q(db.from('products').select('id,name,sku,unit,sale_price_usd,avg_cost_usd,auto_cost_usd,manual_cost_usd,is_service,is_combo,combo_items,units_per_pack,pack_name,pack_price_usd').eq('active', true)),
      db.from('recipes').select('id,product_id,name,yield_qty,recipe_items(product_id,quantity)').eq('active', true).then(r => r.error ? [] : (r.data || []))
    ]);

    const effCost = (p) => Number(p?.auto_cost_usd ?? p?.avg_cost_usd ?? p?.manual_cost_usd ?? 0);
    const prodMap = Object.fromEntries((prods || []).map(p => [Number(p.id), p]));
    const afterCostMap = {};
    (prods || []).forEach(p => { afterCostMap[Number(p.id)] = effCost(p); });

    // Detectar qué productos/insumos comprados realmente subieron de costo
    const risenInputs = new Map(); // pid -> {name, oldC, newC, pct}
    for (const pid of pidSet) {
      const p = prodMap[pid];
      if (!p || p.is_service || p.is_combo) continue;
      const oldC = Number(beforeCostMap[pid] ?? 0);
      const newC = Number(afterCostMap[pid] ?? 0);
      if (newC > oldC + 0.0005) {
        const pct = oldC > 0.0001 ? ((newC - oldC) / oldC) * 100 : 100;
        risenInputs.set(pid, {id: pid, name: p.name, oldC, newC, pct});
      }
    }
    if (!risenInputs.size) return false;

    const targetRule = Number(S.rules?.min_margin_percent || 0);
    const impactedMap = new Map(); // product_id -> entry
    const formulaCostOverride = new Map(); // product_id -> {oldC, newC}

    const pushImpact = (p, oldC, newC, kind, reason) => {
      if (!p || p.is_service) return;
      const curPrice = Number(p.sale_price_usd || 0);
      if (!(curPrice > 0)) return;
      if (!(newC > oldC + 0.0005)) return;

      const oldM = (oldC > 0 && curPrice > 0) ? ((curPrice - oldC) / curPrice * 100) : null;
      const newM = (curPrice - newC) / curPrice * 100;
      const costPct = oldC > 0.0001 ? ((newC - oldC) / oldC * 100) : 100;
      const loss = newC >= curPrice - 0.001;
      const belowTarget = targetRule > 0 && newM < targetRule - 0.1;
      const marginDrop = oldM != null ? (oldM - newM) : 0;
      const alertLevel = loss ? 'loss' : (belowTarget || (targetRule === 0 && marginDrop >= 3)) ? 'low' : 'info';

      const prev = impactedMap.get(Number(p.id));
      if (!prev || newC > prev.newC) {
        impactedMap.set(Number(p.id), {
          id: Number(p.id),
          name: p.name,
          unit: p.unit || 'und',
          curPrice,
          oldC,
          newC,
          costPct,
          oldM,
          newM,
          kind,
          reason,
          alertLevel,
          hasPackPrice: typeof hasMod === 'function' && hasMod('packs') && Number(p.units_per_pack) > 1 && Number(p.pack_price_usd) > 0,
          packName: p.pack_name || 'bulto'
        });
      }
    };

    // 1. Productos de reventa comprados directamente
    for (const [pid, info] of risenInputs.entries()) {
      const p = prodMap[pid];
      pushImpact(p, info.oldC, info.newC, 'reventa', 'Subió su costo en esta compra');
    }

    // 2. Productos terminados fabricados con fórmulas que usan algún insumo que subió
    for (const r of (recipes || [])) {
      const items = Array.isArray(r.recipe_items) ? r.recipe_items : [];
      const drivers = items.filter(ri => risenInputs.has(Number(ri.product_id)));
      if (!drivers.length) continue;
      const yld = Number(r.yield_qty || 1) > 0 ? Number(r.yield_qty) : 1;
      let oldTot = 0, newTot = 0;
      items.forEach(ri => {
        const mid = Number(ri.product_id);
        const qn = Number(ri.quantity || 0);
        const cOld = beforeCostMap[mid] !== undefined ? Number(beforeCostMap[mid]) : Number(afterCostMap[mid] || 0);
        const cNew = Number(afterCostMap[mid] || 0);
        oldTot += qn * cOld;
        newTot += qn * cNew;
      });
      const oldU = oldTot / yld;
      const newU = newTot / yld;
      if (newU > oldU + 0.0005) {
        const fp = prodMap[Number(r.product_id)];
        const dNames = [...new Set(drivers.map(ri => risenInputs.get(Number(ri.product_id))?.name).filter(Boolean))];
        const reason = `Fórmula "${r.name}" · subió: ${dNames.slice(0, 3).join(', ')}${dNames.length > 3 ? '…' : ''}`;
        formulaCostOverride.set(Number(r.product_id), {oldC: oldU, newC: newU, name: fp?.name || r.name});
        pushImpact(fp, oldU, newU, 'formula', reason);
      }
    }

    // 3. Combos que incluyen algún producto/producto terminado afectado
    for (const p of (prods || [])) {
      if (!p.is_combo || !Array.isArray(p.combo_items) || !p.combo_items.length) continue;
      const hitComps = p.combo_items.filter(ci => risenInputs.has(Number(ci.product_id)) || formulaCostOverride.has(Number(ci.product_id)));
      if (!hitComps.length) continue;
      let oldTot = 0, newTot = 0;
      p.combo_items.forEach(ci => {
        const cid = Number(ci.product_id);
        const qn = Number(ci.quantity || 0);
        const fOv = formulaCostOverride.get(cid);
        const cOld = fOv ? fOv.oldC : (beforeCostMap[cid] !== undefined ? Number(beforeCostMap[cid]) : Number(afterCostMap[cid] || 0));
        const cNew = fOv ? fOv.newC : Number(afterCostMap[cid] || 0);
        oldTot += qn * cOld;
        newTot += qn * cNew;
      });
      if (newTot > oldTot + 0.0005) {
        const dNames = [...new Set(hitComps.map(ci => prodMap[Number(ci.product_id)]?.name).filter(Boolean))];
        pushImpact(p, oldTot, newTot, 'combo', `Combo · subió: ${dNames.slice(0, 3).join(', ')}${dNames.length > 3 ? '…' : ''}`);
      }
    }

    const impacted = [...impactedMap.values()].sort((a, b) => {
      const rank = {loss: 0, low: 1, info: 2};
      return (rank[a.alertLevel] - rank[b.alertLevel]) || (a.newM - b.newM);
    });
    if (!impacted.length) return false;

    // Mostrar automáticamente solo si hay impacto real (pérdida, bajo margen, o alza >= 2% y >= $0.005)
    const relevant = impacted.some(x => x.alertLevel !== 'info' || ((x.newC - x.oldC) >= 0.005 && x.costPct >= 2));
    if (!relevant) return false;

    showCostImpactSheet({
      title: opts.title || 'Compra registrada',
      risenInputs: [...risenInputs.values()],
      impacted,
      targetRule
    });
    return true;
  } catch (e) {
    console.error('Cost impact check error:', e);
    return false;
  }
}

function showCostImpactSheet({title, risenInputs, impacted, targetRule}) {
  const defaultGoal = targetRule > 0 ? targetRule : 30;
  let mode = targetRule > 0 ? 'target' : 'keep'; // 'target' | 'keep'
  let roundMode = 'none';                        // 'none' | '0.5' | '1'
  const state = {}; // id -> {checked, price, manual}

  const calcSugPrice = (it) => {
    let mg = defaultGoal;
    if (mode === 'keep') {
      mg = (it.oldM != null && it.oldM > 5 && it.oldM < 92) ? it.oldM : defaultGoal;
    } else {
      mg = Math.min(92, Math.max(1, defaultGoal));
    }
    const raw = it.newC / (1 - mg / 100);
    const rounded = roundImpactPrice(raw, roundMode);
    // Nunca sugerir bajar el precio cuando el costo subió
    return Math.max(it.curPrice, rounded);
  };

  const resetSuggestions = () => {
    impacted.forEach(it => {
      const sug = calcSugPrice(it);
      const shouldCheck = (it.alertLevel === 'loss' || it.alertLevel === 'low') && sug > it.curPrice + 0.004;
      state[it.id] = {checked: shouldCheck, price: sug, manual: false};
    });
  };
  resetSuggestions();

  const lossCnt = impacted.filter(x => x.alertLevel === 'loss').length;
  const lowCnt = impacted.filter(x => x.alertLevel === 'low').length;
  const risenNames = risenInputs.slice(0, 4).map(x => `${x.name} (+${fmt(x.pct, 0)}%)`).join(', ') + (risenInputs.length > 4 ? ` y ${risenInputs.length - 4} más` : '');

  openSheet('Impacto de costos en tus precios', `
    <div class="stack">
      <div class="card" style="margin:0;padding:.8rem .9rem;background:var(--bg);border-left:4px solid ${lossCnt ? 'var(--bad)' : 'var(--tag)'}">
        <b>${esc(title)} · Subieron costos de compra</b>
        <small class="mut" style="display:block;margin-top:.15rem">Alzas detectadas: ${esc(risenNames)}</small>
        <small style="display:block;margin-top:.25rem">
          ${lossCnt ? `<span class="bad"><b>${lossCnt}</b> con precio menor al costo</span>` : ''}
          ${lossCnt && lowCnt ? ' · ' : ''}
          ${lowCnt ? `<span class="warn"><b>${lowCnt}</b> por debajo del margen objetivo</span>` : ''}
          ${!lossCnt && !lowCnt ? `<span><b>${impacted.length}</b> ${impacted.length === 1 ? 'producto afectado' : 'productos afectados'} por el aumento</span>` : ''}
        </small>
      </div>

      <div class="grid">
        <label style="margin:0">Criterio de precio sugerido
          <select id="ciMode">
            <option value="target" ${mode === 'target' ? 'selected' : ''}>Margen objetivo (${qty(defaultGoal)}%)</option>
            <option value="keep" ${mode === 'keep' ? 'selected' : ''}>Conservar el margen que tenía cada uno</option>
          </select>
        </label>
        <label style="margin:0">Redondeo (${esc(curLabel())})
          <select id="ciRound">
            <option value="none">Exacto (2 decimales)</option>
            <option value="0.5">Al 0,50 arriba</option>
            <option value="1">Al entero arriba</option>
          </select>
        </label>
      </div>

      <div class="title-row">
        <small class="mut">Marca los precios que deseas actualizar ahora:</small>
        <div class="row0" style="gap:.5rem">
          <button type="button" class="lnk" id="ciAll" style="font-size:.82rem;padding:0">Marcar todos</button>
          <button type="button" class="lnk" id="ciNone" style="font-size:.82rem;padding:0">Ninguno</button>
        </div>
      </div>

      <div class="list" id="ciList"></div>

      <div class="row" style="margin:0">
        <button type="button" class="btn" id="ciApply" data-nodelay="1">Actualizar precios</button>
        <button type="button" class="btn ghost" id="ciSkip" data-nodelay="1">Mantener precios actuales</button>
      </div>
    </div>`);

  const kindLabel = {reventa: 'Reventa', formula: 'Fórmula', combo: 'Combo'};
  const showBs = S.bimoneda !== false && Number(S.rate || 0) > 0;

  const paintBtn = () => {
    const selCount = impacted.filter(it => state[it.id]?.checked && Math.abs(Number(state[it.id].price || 0) - it.curPrice) >= 0.005).length;
    $('#ciApply').textContent = selCount ? `Actualizar ${selCount} ${selCount === 1 ? 'precio' : 'precios'}` : 'Actualizar seleccionados (0)';
  };

  const drawList = () => {
    $('#ciList').innerHTML = impacted.map(it => {
      const st = state[it.id];
      const newP = Number(st.price || 0);
      const nextM = newP > 0 ? ((newP - it.newC) / newP * 100) : 0;
      const badgeCls = it.alertLevel === 'loss' ? 'out' : it.alertLevel === 'low' ? 'low' : 'prep';
      const badgeTxt = it.alertLevel === 'loss' ? 'Pierde dinero' : it.alertLevel === 'low' ? 'Bajo margen' : `Costo +${fmt(it.costPct, 0)}%`;
      const oldMStr = it.oldM != null ? `${fmt(it.oldM, 0)}% → ` : '';
      return `<div class="loan-item ${it.alertLevel === 'loss' ? 'ord-late' : it.alertLevel === 'low' ? 'ord-today' : ''}" data-ci="${it.id}">
        <div class="title-row" style="align-items:flex-start;gap:.5rem">
          <label class="chk" style="flex:1;min-width:160px;align-items:flex-start">
            <input type="checkbox" data-cichk="${it.id}" ${st.checked ? 'checked' : ''} style="margin-top:.2rem">
            <span>
              <b>${esc(it.name)}</b>
              <small style="display:block;color:var(--mut)">${esc(kindLabel[it.kind] || '')} · ${esc(it.reason)}</small>
              <small style="display:block">Costo: ${fmtCur(it.oldC, 4)} → <b>${fmtCur(it.newC, 4)}</b> (+${fmt(it.costPct, 0)}%)</small>
              <small style="display:block">Actual: <b>${fmtCur(it.curPrice)}</b> · Margen: <span class="${it.newM < 0 ? 'bad' : it.alertLevel === 'low' ? 'warn' : 'mut'}">${oldMStr}<b>${fmt(it.newM, 0)}%</b></span></small>
              ${it.hasPackPrice ? `<small class="mut" style="display:block">Nota: este producto tiene precio propio por ${esc(it.packName)}; revísalo si aplica.</small>` : ''}
            </span>
          </label>
          <span class="badge ${badgeCls}" style="font-size:.7rem;flex:none">${badgeTxt}</span>
        </div>
        <div class="loan-item-foot">
          <small class="ci-preview ${nextM < 0 ? 'bad' : 'in'}" style="flex:1">Nuevo margen: <b>${fmt(nextM, 0)}%</b>${showBs ? ` · ${fmtSec(newP * S.rate)}` : ''}</small>
          <label style="width:7.6rem;margin:0">Nuevo ${esc(curLabel())}<input data-cipr="${it.id}" type="number" step="0.01" min="0" value="${newP.toFixed(2)}" style="min-height:40px"></label>
        </div>
      </div>`;
    }).join('');
    paintBtn();
  };
  drawList();

  $('#ciMode').onchange = (e) => { mode = e.target.value; resetSuggestions(); drawList(); };
  $('#ciRound').onchange = (e) => { roundMode = e.target.value; resetSuggestions(); drawList(); };
  $('#ciAll').onclick = () => { impacted.forEach(it => { state[it.id].checked = true; }); drawList(); };
  $('#ciNone').onclick = () => { impacted.forEach(it => { state[it.id].checked = false; }); drawList(); };
  $('#ciSkip').onclick = () => closeSheet();

  $('#ciList').addEventListener('change', (e) => {
    if (e.target.dataset.cichk) {
      const id = +e.target.dataset.cichk;
      state[id].checked = e.target.checked;
      paintBtn();
    }
  });
  $('#ciList').addEventListener('input', (e) => {
    if (e.target.dataset.cipr) {
      const id = +e.target.dataset.cipr;
      const val = Math.max(0, num(e.target.value) || 0);
      state[id].price = val;
      state[id].manual = true;
      const it = impacted.find(x => x.id === id);
      if (it && Math.abs(val - it.curPrice) >= 0.005) {
        state[id].checked = true;
        const chk = document.querySelector(`[data-cichk="${id}"]`);
        if (chk) chk.checked = true;
      }
      const prevEl = e.target.closest('[data-ci]')?.querySelector('.ci-preview');
      if (prevEl && it) {
        const nextM = val > 0 ? ((val - it.newC) / val * 100) : 0;
        prevEl.className = 'ci-preview ' + (nextM < 0 ? 'bad' : 'in');
        prevEl.innerHTML = `Nuevo margen: <b>${fmt(nextM, 0)}%</b>${showBs ? ` · ${fmtSec(val * S.rate)}` : ''}`;
      }
      paintBtn();
    }
  });

  $('#ciApply').onclick = () => run(async () => {
    const toUpdate = impacted.filter(it => state[it.id]?.checked && Math.abs(Number(state[it.id].price || 0) - it.curPrice) >= 0.005);
    if (!toUpdate.length) { closeSheet(); toast('Precios mantenidos sin cambios'); return; }
    for (const it of toUpdate) {
      const np = Math.round(Math.max(0, Number(state[it.id].price || 0)) * 100) / 100;
      await q(db.from('products').update({sale_price_usd: np}).eq('id', it.id));
    }
    closeSheet();
    toast(`${toUpdate.length} ${toUpdate.length === 1 ? 'precio actualizado' : 'precios actualizados'} correctamente`);
    render();
  });
}

// ---------- Historial de Compras (con búsqueda, fechas, estado y totales) ----------
async function viewHistCompras() {
  const rows = await q(db.from('compras_resumen').select('*').order('id', {ascending: false}).limit(200));
  const hoy = caracasDate();
  const ST = {pagada: 'Pagada', registrada: 'Por pagar', anulada: 'Anulada'};

  $('#view').innerHTML = `
    <div class="stats" id="chStats"></div>
    <div class="card stack" style="margin-bottom:.8rem">
      <input id="chQ" type="search" placeholder="Buscar por proveedor o N.° de compra..." value="${esc(CH.q)}">
      <div class="chips" id="chF">
        <button type="button" data-f="all" class="${CH.f === 'all' ? 'on' : ''}">Todas</button>
        <button type="button" data-f="pend" class="${CH.f === 'pend' ? 'on' : ''}">Por pagar</button>
        <button type="button" data-f="pagada" class="${CH.f === 'pagada' ? 'on' : ''}">Pagadas</button>
        <button type="button" data-f="anulada" class="${CH.f === 'anulada' ? 'on' : ''}">Anuladas</button>
      </div>
      <div class="grid">
        <label>Desde<input id="chFrom" type="date" value="${esc(CH.from)}"></label>
        <label>Hasta<input id="chTo" type="date" value="${esc(CH.to)}"></label>
      </div>
      <div class="row0" style="justify-content:space-between;flex-wrap:wrap;gap:.5rem">
        ${CH.q || CH.from || CH.to || CH.f !== 'all' ? '<button type="button" class="lnk" id="chClr" style="padding:0">Limpiar filtros</button>' : '<span></span>'}
        <button type="button" class="btn ghost" id="chXlsx" style="min-height:38px;padding:.35rem .8rem;font-size:.85rem">Exportar Excel (.xlsx)</button>
      </div>
    </div>
    <div class="list" id="chL"></div>`;

  const draw = () => {
    const t = CH.q.trim().toLowerCase();
    const list = rows.filter(r => {
      if (CH.f === 'pend' && r.status !== 'registrada') return false;
      if (CH.f === 'pagada' && r.status !== 'pagada') return false;
      if (CH.f === 'anulada' && r.status !== 'anulada') return false;
      if (CH.from && r.purchase_date && r.purchase_date < CH.from) return false;
      if (CH.to && r.purchase_date && r.purchase_date > CH.to) return false;
      if (!t) return true;
      return normTxt(`#${r.id} ${r.supplier || 'Sin proveedor'} ${r.purchase_date || ''}`).includes(normTxt(t));
    });

    const actList = list.filter(r => r.status !== 'anulada');
    const totUsd = actList.reduce((s, r) => s + Number(r.total_usd || 0), 0);
    const pendUsd = actList.filter(r => r.status === 'registrada').reduce((s, r) => s + Math.max(0, Number(r.total_usd || 0) - Number(r.paid_usd || 0)), 0);

    $('#chStats').innerHTML = `
      <div class="stat"><span>Total comprado</span><b>${fmtCur(totUsd)}</b><span>${actList.length} ${actList.length === 1 ? 'compra activa' : 'compras activas'}${S.rate ? ' · ' + fmt(totUsd * S.rate) + ' Bs' : ''}</span></div>
      <div class="stat ${pendUsd > 0.01 ? 'warn' : ''}"><span>Por pagar</span><b>${fmtCur(pendUsd)}</b><span>${S.rate ? fmt(pendUsd * S.rate) + ' Bs hoy' : ''}</span></div>`;

    $('#chL').innerHTML = list.map(r => {
      const d = Math.max(0, Number(r.total_usd || 0) - Number(r.paid_usd || 0));
      const isLoc = Number(r.id) < 0;
      const venc = r.status === 'registrada' && r.due_date && r.due_date < hoy;
      const idLbl = isLoc ? 'LOC-' + Math.abs(r.id) : '#' + r.id;
      const bCls = isLoc ? 'low' : r.status === 'pagada' ? 'ok' : venc ? 'out' : r.status === 'registrada' ? 'low' : 'out';
      const bTxt = isLoc ? 'Sin subir' : venc ? 'Vencida' : (ST[r.status] || r.status);
      return `<button class="item" data-id="${r.id}">
        <span>
          <b>${idLbl} ${esc(r.supplier || 'Sin proveedor')}</b>
          <small>${dmy(r.purchase_date)}${r.due_date ? ' | vence ' + dmy(r.due_date) : ''}</small>
          <small>${r.status === 'registrada'
            ? 'Debes ' + fmtCur(d) + (S.bimoneda !== false ? ' (' + fmtSec(d * (S.rate || r.exchange_rate)) + ' hoy)' : '')
            : fmtCur(r.total_usd) + (S.bimoneda !== false ? ' (' + fmtSec(r.total_usd * r.exchange_rate) + ')' : '')}</small>
        </span>
        <span class="badge ${bCls}">${bTxt}</span>
      </button>`;
    }).join('') || '<p class="mut">No hay compras con ese filtro.</p>';
  };
  draw();

  $('#chQ').oninput = (e) => { CH.q = e.target.value; draw(); };
  $('#chFrom').onchange = (e) => { CH.from = e.target.value; render(); };
  $('#chTo').onchange = (e) => { CH.to = e.target.value; render(); };
  $('#chF').onclick = (e) => { const b = e.target.closest('button'); if (b) { CH.f = b.dataset.f; render(); } };
  if ($('#chClr')) $('#chClr').onclick = () => { CH.f = 'all'; CH.q = ''; CH.from = ''; CH.to = ''; render(); };
  if ($('#chXlsx')) $('#chXlsx').onclick = () => run(async () => {
    const t = CH.q.trim().toLowerCase();
    const list = rows.filter(r => {
      if (CH.f === 'pend' && r.status !== 'registrada') return false;
      if (CH.f === 'pagada' && r.status !== 'pagada') return false;
      if (CH.f === 'anulada' && r.status !== 'anulada') return false;
      if (CH.from && r.purchase_date && r.purchase_date < CH.from) return false;
      if (CH.to && r.purchase_date && r.purchase_date > CH.to) return false;
      if (!t) return true;
      return normTxt(`#${r.id} ${r.supplier || 'Sin proveedor'} ${r.purchase_date || ''}`).includes(normTxt(t));
    });
    if (!list.length) return toast('No hay compras para exportar', true);
    const cc = curCode(), sc = secSym();
    const sheetRows = [
      ['Compra #', 'Fecha', 'Vence', 'Estado', 'Proveedor', `Total ${cc}`, 'Tasa', `Total ${sc} Hist.`, `Pagado ${cc}`, `Por pagar ${cc}`],
      ...list.map(r => {
        const tot = Number(r.total_usd || 0), pd = Number(r.paid_usd || 0), rt = Number(r.exchange_rate || 0);
        return [r.id, r.purchase_date, r.due_date || '', ST[r.status] || r.status, r.supplier || 'Sin proveedor', tot, rt, Math.round(tot * rt * 100) / 100, pd, Math.max(0, Math.round((tot - pd) * 100) / 100)];
      })
    ];
    await exportExcelSheets(`libro_compras_${caracasDate()}.xlsx`, [{name: 'Compras', rows: sheetRows}]);
  });
  $('#chL').onclick = (e) => { const b = e.target.closest('[data-id]'); if (b) run(() => purchaseSheet(+b.dataset.id)); };
}

async function purchaseSheet(id) {
  const {b, items, pays} = await purchaseDetail(id);
  const paid = pays.reduce((a, p) => a + +p.amount_usd, 0), bal = Math.max(0, b.total_usd - paid);
  const anul = b.status === 'anulada', open = !anul && bal > 0.01;
  const idLbl = Number(id) < 0 ? 'LOC-' + Math.abs(id) + ' (Sin subir)' : '#' + id;

  openSheet('Compra ' + idLbl, `
    <p>${esc(b.parties?.name || 'Sin proveedor')} | ${dmy(b.purchase_date)}${b.due_date ? ' | vence ' + dmy(b.due_date) : ''}${anul ? ' | <b class="warn">ANULADA</b>' : ''}${b.notes ? '<br><small class="mut">' + esc(b.notes) + '</small>' : ''}</p>
    ${items.length ? `<div class="scroll"><table>
      <thead><tr><th>Producto</th><th class="n">Cant.</th><th class="n">Costo</th><th class="n">Total</th></tr></thead>
      <tbody>${items.map(i => `<tr><td>${esc(i.products?.name)}</td><td class="n">${qty(i.quantity)} ${esc(i.products?.unit || '')}</td><td class="n">${fmt(i.unit_cost_usd, 4)}</td><td class="n">${fmt(i.quantity * i.unit_cost_usd)}</td></tr>`).join('')}</tbody>
    </table></div>` : '<p class="mut">Compra de saldo inicial sin detalle de artículos.</p>'}
    <p>${Number(b.tax_usd || 0) > 0 ? `Subtotal ${fmtCur(b.subtotal_usd ?? (b.total_usd - b.tax_usd))} | IVA (${qty(b.iva_percent || 16)}%): ${fmtCur(b.tax_usd)}<br>` : ''}<b>Total ${fmtCur(b.total_usd)}</b> (${fmt(b.total_usd * b.exchange_rate)} Bs a la tasa de la compra)<br>Pagado ${fmtCur(paid)}${open ? `<br><span class="warn">Debes ${fmtCur(bal)} (${fmt(bal * (S.rate || b.exchange_rate))} Bs a la tasa de hoy)</span>` : ''}</p>
    ${pays.length ? `<div class="stack" id="pcPaysList" style="gap:.35rem;margin:.55rem 0">
      <small class="mut" style="font-weight:700">Pagos registrados ${!anul ? '(toca para corregir o eliminar)' : ''}</small>
      ${pays.map(p => `<button type="button" class="pay-row-btn" data-payid="${p.id}" data-nodelay="1">
        <span style="min-width:0;text-align:left">
          <b>${esc(METHODS[p.method] || p.method)} · ${esc(p.accounts?.name || 'Cuenta')}</b>
          <small class="mut" style="display:block">${p.paid_at || p.created_at ? fdate(p.paid_at || p.created_at) : ''}${p.reference ? ' · Ref: ' + esc(p.reference) : ''}</small>
        </span>
        <span class="n" style="flex:none">
          <b>${money(p.amount, p.currency)}</b>
          ${p.currency === 'VES' ? `<small class="mut" style="display:block">${fmtCur(p.amount_usd)}</small>` : ''}
          <small class="mut" style="display:block">${!anul ? 'Editar ›' : 'Ver ›'}</small>
        </span>
      </button>`).join('')}
    </div>` : ''}
    <div class="row">
      ${open ? '<button class="btn" id="pcPay">Registrar pago</button>' : ''}
      ${!anul ? '<button class="btn ghost" id="pcEdit">Modificar</button>' : ''}
      ${items.length ? '<button class="btn ghost" id="pcDup">Duplicar</button>' : ''}
      ${!anul ? '<button class="btn ghost" id="pcAnu" style="color:var(--bad)">Anular</button>' : ''}
    </div>`);

  if ($('#pcPaysList') && typeof paymentSheet === 'function') {
    $('#pcPaysList').onclick = (e) => {
      const b = e.target.closest('[data-payid]');
      if (b) run(() => paymentSheet(+b.dataset.payid, {backTo: () => purchaseSheet(id)}));
    };
  }
  if (open) $('#pcPay').onclick = () => run(() => debtForm({title: 'Registrar pago', label: 'Debes', rpc: 'registrar_pago_compra', args: {p_purchase_id: id}, bal}));
  if (!anul) {
    $('#pcEdit').onclick = () => {
      CV.edit = id;
      CV.pre = null;
      SUB.com = 'nueva';
      closeSheet();
      go('compras');
    };
  }
  if (items.length) {
    $('#pcDup').onclick = () => {
      CV.edit = null;
      CV.pre = items.map(i => ({pid: i.product_id, qty: +i.quantity}));
      SUB.com = 'nueva';
      closeSheet();
      go('compras');
      toast('Productos cargados en una nueva compra');
    };
  }
  if (!anul) {
    $('#pcAnu').onclick = () => run(async () => {
      const reason = await openMiniPrompt({
        title: 'Anular compra ' + idLbl,
        label: 'Motivo de la anulación (opcional)',
        placeholder: 'Ej: factura duplicada o error de proveedor',
        required: false,
        submitLabel: 'Confirmar anulación',
        hint: 'Se descontará del inventario lo recibido y se devolverán a tus cuentas los pagos registrados.'
      });
      if (reason === null) return;
      try {
        await q(db.rpc('anular_compra', {p_id: id, p_reason: reason ? reason.trim() : null}));
      } catch (err) {
        if (err.code === 'PGRST202' || /anular_compra/i.test(err.message || '')) {
          throw new Error('No se pudo anular esta compra.');
        }
        throw err;
      }
      closeSheet();
      toast('Compra anulada: inventario y cuentas revertidos');
      render();
    });
  }
}

// ---------- Deuda general con cada proveedor (Por pagar — espejo de Por cobrar a clientes) ----------
async function viewDeudasProv() {
  const [openPurs, parties] = await Promise.all([
    q(db.from('compras_resumen').select('*').eq('status', 'registrada').order('purchase_date').order('id')),
    q(db.from('parties').select('id,name,phone').eq('is_supplier', true))
  ]);
  const hoy = caracasDate();
  const partyMap = Object.fromEntries(parties.map(p => [String(p.id), p]));
  const grouped = {};
  openPurs.forEach(c => {
    const bal = r2(Math.max(0, Number(c.total_usd || 0) - Number(c.paid_usd || 0)));
    if (bal <= 0.01) return;
    const key = c.supplier_id == null ? 'null' : String(c.supplier_id);
    const p = c.supplier_id != null ? partyMap[key] : null;
    if (!grouped[key]) {
      grouped[key] = {
        supplier_id: c.supplier_id ?? null,
        supplier: c.supplier || p?.name || 'Sin proveedor',
        phone: p?.phone || null,
        num_compras: 0,
        vencidas: 0,
        debt_usd: 0,
        desde: c.purchase_date
      };
    }
    grouped[key].num_compras++;
    if (c.due_date && c.due_date < hoy) grouped[key].vencidas++;
    grouped[key].debt_usd = r2(grouped[key].debt_usd + bal);
    if (c.purchase_date && (!grouped[key].desde || c.purchase_date < grouped[key].desde)) grouped[key].desde = c.purchase_date;
  });

  const rows = Object.values(grouped).sort((a, b) => b.debt_usd - a.debt_usd);
  const tot = rows.reduce((a, r) => a + r.debt_usd, 0);

  $('#view').innerHTML = `<div class="stat warn" style="margin-bottom:1rem">
      <span>Total por pagar</span>
      <b>${fmtCur(tot)}</b>
      <span>${S.rate ? fmt(tot * S.rate) + ' Bs a la tasa de hoy | ' : ''}${rows.length} ${rows.length === 1 ? 'proveedor' : 'proveedores'}</span>
    </div>
    <div class="list" id="dpL">${rows.map((r, i) => `<button class="item" data-i="${i}">
      <span>
        <b>${esc(r.supplier)}</b>
        <small>${r.num_compras} ${r.num_compras === 1 ? 'compra pendiente' : 'compras pendientes'}${r.vencidas ? ` · <span class="bad">${r.vencidas} ${r.vencidas === 1 ? 'vencida' : 'vencidas'}</span>` : ''} | desde hace ${diasDesde(r.desde) ?? 0} días</small>
      </span>
      <span class="n"><b>${fmtCur(r.debt_usd)}</b><small>${S.rate ? fmt(r.debt_usd * S.rate) + ' Bs hoy' : ''}</small></span>
    </button>`).join('') || '<p class="mut">No le debes a ningún proveedor.</p>'}</div>`;

  $('#dpL').onclick = (e) => {
    const b = e.target.closest('[data-i]');
    if (b) run(() => supplierDebtSheet(rows[+b.dataset.i]));
  };
}

async function supplierDebtSheet(sup) {
  let qb = db.from('compras_resumen').select('id,purchase_date,total_usd,paid_usd,due_date').eq('status', 'registrada').order('purchase_date').order('id');
  qb = sup.supplier_id === null ? qb.is('supplier_id', null) : qb.eq('supplier_id', sup.supplier_id);
  const [pursRaw, accs] = await Promise.all([q(qb), loadActiveAccounts()]);
  const hoy = caracasDate(), bal = (p) => Math.max(0, Number(p.total_usd || 0) - Number(p.paid_usd || 0));
  const purs = pursRaw.filter(p => bal(p) > 0.01);
  if (!purs.length) { toast('Este proveedor ya no tiene saldo pendiente'); render(); return; }
  const total = purs.reduce((a, p) => a + bal(p), 0);

  openSheet(esc(sup.supplier), `<form id="dpF" class="stack">
    <p><b>Deuda total: ${fmtCur(total)}</b>${S.rate ? ' (' + fmt(total * S.rate) + ' Bs a la tasa de hoy)' : ''}</p>
    <p class="mut">Marca las compras que vas a pagar. Si el monto no alcanza para todas, se pagan completas las más antiguas y la siguiente queda con un abono y el resto abierto.</p>
    <div class="list" id="dpS">${purs.map(p => `<div class="item">
      <label class="chk" style="flex:1"><input type="checkbox" data-p="${p.id}" checked>
        <span><b>Compra #${p.id}</b>
          <small>${dmy(p.purchase_date)}${p.due_date && p.due_date < hoy ? ' | vencida' : ''} | debes ${fmtCur(bal(p))}</small>
          <small class="al" style="display:block"></small>
        </span>
      </label>
    </div>`).join('')}</div>
    <label>Pagar desde la cuenta<select name="acc">${acctOpts(accs)}</select></label>
    <small id="dpAccBal" style="display:block;margin-top:-.45rem"></small>
    <label>Tasa de cambio (${esc(secSym())} por ${esc(curLabel())})<input name="rate" type="number" step="0.0001" min="0.0001" value="${S.rate || ''}"></label>
    <label>Método<select name="method"></select></label>
    <label>Monto a pagar<input name="amount" type="number" step="0.01" min="0.01" required></label>
    <p class="mut" id="dpSum"></p>
    <label>Referencia<input name="ref" placeholder="N.° de transferencia o recibo"></label>
    <div class="row">
      <button class="btn" type="submit" id="dpGo">Registrar pago</button>
      ${sup.phone ? '<button class="btn ghost" type="button" id="dpWa">WhatsApp</button>' : ''}
    </div>
  </form>`);

  const el = $('#dpF').elements;
  const curAcc = () => accs.find(a => String(a.id) === el.acc.value);
  const cur = () => curAcc().currency;
  const factor = () => cur() === 'USD' ? 1 : (+el.rate.value || 0);
  const chosen = (p) => document.querySelector(`[data-p="${p.id}"]`).checked;
  const selDebt = () => purs.filter(chosen).reduce((a, p) => a + bal(p), 0);
  const alloc = () => {
    let rem = (num(el.amount.value) || 0) / (factor() || 1);
    return purs.map(p => {
      if (!chosen(p)) return {p, a: 0, st: ''};
      const a = Math.min(bal(p), Math.max(rem, 0));
      rem -= a;
      return {p, a, st: a >= bal(p) - 0.01 ? 'full' : a > 0.004 ? 'part' : 'none'};
    });
  };
  const paint = () => {
    const amt = num(el.amount.value) || 0;
    const al = alloc(), usd = al.reduce((x, y) => x + y.a, 0), sel = selDebt(), over = amt / (factor() || 1) - sel;
    al.forEach(x => {
      const l = document.querySelector(`[data-p="${x.p.id}"]`).closest('.item').querySelector('.al');
      l.className = 'al ' + (x.st === 'full' ? 'in' : x.st === 'part' ? 'warn' : 'mut');
      l.style.display = 'block';
      l.textContent = x.st === 'full' ? 'Se paga completa' : x.st === 'part' ? `Abono de ${fmtCur(x.a)}: queda abierta debiendo ${fmtCur(bal(x.p) - x.a)}` : x.st === 'none' ? 'No alcanza: queda pendiente' : '';
    });
    $('#dpSum').textContent = over > 0.02
      ? `El monto supera la deuda de las compras elegidas por ${fmtCur(over)}.`
      : `Pagarás ${fmtCur(usd)}. Quedan pendientes ${fmtCur(Math.max(sel - usd, 0))} de las compras elegidas.`;
    if ($('#dpAccBal')) $('#dpAccBal').innerHTML = accBalanceLine(curAcc(), amt, true);
  };
  const fillM = () => { el.method.innerHTML = optList(accMethods(curAcc())); };
  let pf = factor();
  const fill = () => { pf = factor(); el.amount.value = (selDebt() * pf).toFixed(2); paint(); };
  const conv = () => { const nf = factor(), usd = pf ? (num(el.amount.value) || 0) / pf : selDebt(); pf = nf; el.amount.value = (usd * nf).toFixed(2); paint(); };
  fillM(); fill();
  $('#dpS').addEventListener('change', fill);
  el.acc.onchange = () => { fillM(); conv(); };
  el.rate.oninput = conv;
  el.amount.oninput = paint;

  $('#dpF').onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const ids = purs.filter(chosen).map(p => p.id);
      if (!ids.length) throw new Error('Marca al menos una compra');
      const amt = num(el.amount.value), sel = selDebt(), over = amt / (factor() || 1) - sel;
      if (over > 0.02) throw new Error(`El monto supera la deuda seleccionada (${fmtCur(sel)})`);
      let res;
      try {
        res = await q(db.rpc('pagar_compras', {
          p_purchase_ids: ids,
          p_account_id: +el.acc.value,
          p_method: el.method.value,
          p_amount: amt,
          p_reference: el.ref.value.trim() || null,
          p_rate: +el.rate.value || null
        }));
      } catch (err) {
        if (err.code === 'PGRST202' || /pagar_compras/i.test(err.message || '')) {
          throw new Error('No se pudo completar la operación en esta compra.');
        }
        throw err;
      }
      closeSheet();
      toast(`Pago registrado: ${res.pagadas} ${res.pagadas === 1 ? 'compra pagada completa' : 'compras pagadas completas'}${res.abonadas ? ' y 1 con abono (queda abierta)' : ''}. Pendiente: ${fmtCur(res.pendiente_usd)}`);
      render();
    });
  };

  if (sup.phone && $('#dpWa')) {
    $('#dpWa').onclick = () => {
      const amt = num(el.amount.value) || 0, ref = el.ref.value.trim();
      const msg = `Hola ${sup.supplier}, te escribo respecto a nuestro saldo pendiente (${fmtCur(total)}).${amt > 0 ? ` Pago por ${money(amt, cur())}${ref ? ' · Ref: ' + ref : ''}.` : ''}`;
      window.open(`https://wa.me/${waDigits(sup.phone)}?text=${encodeURIComponent(msg)}`, '_blank');
    };
  }
}

// ---------- Cobro o pago de una deuda individual: queda en USD y se convierte con la tasa del día ----------
async function debtForm(cfg) {
  const accs = await loadActiveAccounts(), bal = cfg.bal, isOut = cfg.rpc === 'registrar_pago_compra', bi = S.bimoneda !== false;
  openSheet(cfg.title, `<form id="dF" class="stack"><p>${cfg.label}: <b>${fmtCur(bal)}</b>${bi && S.rate ? ` (${fmt(bal * S.rate)} Bs a la tasa de hoy)` : ''}<br>
    ${bi ? '<span class="mut">El precio en dólares no cambia. Lo que se paga en Bs depende de la tasa del día del pago; puedes modificarla.</span>' : ''}</p>
    <label>Cuenta<select name="acc">${acctOpts(accs)}</select></label>
    <small id="dAccBal" style="display:block;margin-top:-.45rem"></small>
    <div id="dRateW" class="${bi ? '' : 'hidden'}"><label>Tasa de cambio (${esc(secSym())} por ${esc(curLabel())})<input name="rate" type="number" step="any" min="0.0001" value="${bi ? (S.rate || '') : 1}" ${bi ? '' : 'disabled'}></label></div>
    <label>Método<select name="method"></select></label>
    <label>Monto<input name="amount" type="number" step="0.01" min="0.01" required></label><p class="mut" id="dEq"></p>
    <label>Referencia<input name="ref"></label><button class="btn" type="submit">${cfg.title}</button></form>`);
  const el = $('#dF').elements, curAcc = () => accs.find(a => String(a.id) === el.acc.value), cur = () => curAcc().currency;
  const syncDRate = () => {
    const needR = bi && cur() === 'VES';
    $('#dRateW')?.classList.toggle('hidden', !needR);
    if (el.rate) el.rate.disabled = !needR;
  };
  const eq = () => {
    syncDRate();
    const r = (bi && cur() === 'VES') ? (+el.rate.value || 0) : 1, a = num(el.amount.value) || 0, usd = cur() === 'USD' ? a : (r ? a / r : 0);
    $('#dEq').textContent = (cur() === 'VES' && !(r > 0)) ? 'Indica una tasa válida para operar en bolívares.' : `Equivale a ${fmtCur(usd)} | quedaría debiendo ${fmtCur(Math.max(bal - usd, 0))}`;
    $('#dAccBal').innerHTML = accBalanceLine(curAcc(), a, isOut);
  };
  const full = () => { el.amount.value = (bal * (cur() === 'USD' ? 1 : (bi ? (+el.rate.value || 0) : 1))).toFixed(2); eq(); };
  const fillM = () => { el.method.innerHTML = optList(accMethods(curAcc())); };
  fillM(); full(); let pf = cur() === 'USD' ? 1 : (bi ? (+el.rate.value || 0) : 1);
  const conv = () => { const nf = cur() === 'USD' ? 1 : (bi ? (+el.rate.value || 0) : 1), usd = pf ? (num(el.amount.value) || 0) / pf : bal; pf = nf; el.amount.value = (usd * nf).toFixed(2); eq(); };
  el.acc.onchange = () => { fillM(); conv(); }; el.rate.oninput = conv; el.amount.oninput = eq;
  $('#dF').onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const a = curAcc(), amtOrig = num(el.amount.value), rt = bi ? (+el.rate.value || S.rate || 1) : 1;
      const paidUsd = a.currency === 'USD' ? amtOrig : (rt ? amtOrig / rt : 0);
      const refVal = el.ref.value.trim() || null;
      await q(db.rpc(cfg.rpc, {...cfg.args, p_account_id: +el.acc.value, p_method: el.method.value, p_amount: amtOrig, p_reference: refVal, p_rate: rt}));
      toast('Pago registrado');
      render();
      if (cfg.rpc === 'registrar_cobro' && typeof showPaymentReceipt === 'function') {
        await showPaymentReceipt({
          customer: cfg.customer || 'Cliente general',
          phone: cfg.phone || '',
          date: caracasDate(),
          created_at: new Date().toISOString(),
          concept: cfg.concept || ('Abono a Venta #' + cfg.args?.p_sale_id),
          prevBalanceUsd: bal,
          paidUsd: Math.round(paidUsd * 100) / 100,
          paidOrig: amtOrig,
          paidCur: a.currency,
          methodLabel: METHODS[el.method.value] || el.method.value,
          accountName: a.name,
          reference: refVal,
          remainingUsd: Math.max(0, Math.round((bal - paidUsd) * 100) / 100),
          rate: rt
        });
      } else {
        closeSheet();
      }
    });
  };
}
