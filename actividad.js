// Actividad del negocio (Historial general de transacciones) + Edición/Anulación de cobros y pagos individuales

const ACT_STATE = {q: '', period: '7d', kind: 'all', limit: 80};

// ---------- Ficha editable de un cobro de cliente o pago a proveedor ----------
async function paymentSheet(payId, opts = {}) {
  const [py, accs] = await Promise.all([
    q(db.from('payments').select('*, accounts(name,currency)').eq('id', payId).single()),
    loadActiveAccounts()
  ]);
  const isSale = py.sale_id != null;
  const isPur = py.purchase_id != null;
  let parentDoc = null, parentSum = null, partyName = isSale ? 'Cliente general' : 'Sin proveedor', partyPhone = '';

  if (isSale) {
    const [s, vr] = await Promise.all([
      q(db.from('sales').select('*, parties(name,phone)').eq('id', py.sale_id).single()).catch(() => null),
      q(db.from('ventas_resumen').select('*').eq('id', py.sale_id).maybeSingle()).catch(() => null)
    ]);
    parentDoc = s;
    parentSum = vr;
    partyName = s?.parties?.name || vr?.customer || 'Cliente general';
    partyPhone = s?.parties?.phone || '';
  } else if (isPur) {
    const [b, cr] = await Promise.all([
      q(db.from('purchases').select('*, parties(name,phone)').eq('id', py.purchase_id).single()).catch(() => null),
      q(db.from('compras_resumen').select('*').eq('id', py.purchase_id).maybeSingle()).catch(() => null)
    ]);
    parentDoc = b;
    parentSum = cr;
    partyName = b?.parties?.name || cr?.supplier || 'Sin proveedor';
    partyPhone = b?.parties?.phone || '';
  }

  const parentAnul = parentDoc?.status === 'anulada';
  const canEdit = !parentAnul && (typeof staffCan === 'function' ? staffCan('anular_corregir') : S.role !== 'vendedor');
  const bi = S.bimoneda !== false;
  const isOut = isPur;

  // Asegurar que la cuenta original aparezca en el selector aunque esté inactiva
  const accList = [...accs];
  if (py.account_id != null && !accList.some(a => Number(a.id) === Number(py.account_id))) {
    accList.push({id: py.account_id, name: py.accounts?.name || ('Cuenta #' + py.account_id), currency: py.currency || 'USD', balance: 0, methods: []});
  }

  const docTotal = Number(parentSum?.total_usd ?? parentDoc?.total_usd ?? 0);
  const docPaidTotal = Number(parentSum?.paid_usd ?? 0);
  const otherPaidUsd = Math.max(0, Math.round((docPaidTotal - Number(py.amount_usd || 0)) * 100) / 100);
  const balWithoutThis = Math.max(0, Math.round((docTotal - otherPaidUsd) * 100) / 100);
  const initRateVal = (Number(py.exchange_rate) > 1.0001) ? Number(py.exchange_rate) : (bi ? Number(S.rate || py.exchange_rate || 1) : 1);
  const docTitle = isSale ? `Venta #${py.sale_id}` : isPur ? `Compra #${py.purchase_id}` : `Pago #${py.id}`;
  const titleTxt = isSale ? `Cobro de cliente #${py.id}` : `Pago a proveedor #${py.id}`;

  openSheet(titleTxt, `
    <div class="stack">
      <div class="pf-sec stack" style="gap:.25rem">
        <div class="title-row" style="gap:.5rem;align-items:center">
          <div style="flex:1;min-width:130px">
            <b>${esc(docTitle)} · ${esc(partyName)}</b>
            <small class="mut" style="display:block">${py.paid_at || py.created_at ? fdate(py.paid_at || py.created_at) : ''}${parentAnul ? ' · <span class="bad">DOCUMENTO ANULADO</span>' : ''}</small>
          </div>
          ${(isSale || isPur) ? `<button type="button" class="btn ghost" id="pyGoDoc" data-nodelay="1" style="min-height:36px;padding:.25rem .65rem;font-size:.82rem;white-space:nowrap">Ver ${isSale ? 'venta' : 'compra'}</button>` : ''}
        </div>
        ${docTotal > 0 ? `<small class="mut">Total documento: <b>${fmtCur(docTotal)}</b> · Otros pagos: <b>${fmtCur(otherPaidUsd)}</b> · Saldo sin este pago: <b>${fmtCur(balWithoutThis)}</b></small>` : ''}
      </div>

      ${canEdit ? `
        <form id="pyEditForm" class="stack">
          <label>Cuenta<select name="acc">${acctOpts(accList, py.account_id)}</select></label>
          <small id="pyAccBal" style="display:block;margin-top:-.45rem"></small>
          <div id="pyRateW" class="${bi ? '' : 'hidden'}">
            <label>Tasa de cambio (${esc(secSym())} por ${esc(curLabel())})
              <input name="rate" type="number" step="any" min="0.0001" value="${initRateVal}">
            </label>
          </div>
          <label>Método de pago<select name="method"></select></label>
          <label>Monto recibido/pagado<input name="amount" type="number" step="0.01" min="0.01" value="${Number(py.amount || 0).toFixed(2)}" required></label>
          <p class="mut" id="pyEq" style="margin:-.25rem 0 0;font-size:.86rem"></p>
          <label>Referencia (opcional)<input name="ref" value="${esc(py.reference || '')}" placeholder="Ej: últimos 4 dígitos"></label>
          <div class="row" style="margin:.15rem 0 0">
            <button type="submit" class="btn">Guardar corrección</button>
            ${isSale && typeof showPaymentReceipt === 'function' ? '<button type="button" class="btn ghost" id="pyRec" data-nodelay="1">Comprobante</button>' : ''}
          </div>
          <div class="row" style="margin:0">
            <button type="button" class="btn ghost" id="pyDel" style="color:var(--bad)">${isSale ? 'Eliminar cobro' : 'Eliminar pago'}</button>
            ${opts.backTo ? '<button type="button" class="btn ghost" id="pyBack" data-nodelay="1">Volver</button>' : ''}
          </div>
        </form>` : `
        <div class="rl"><span>Cuenta</span><b>${esc(py.accounts?.name || 'Cuenta')}</b></div>
        <div class="rl"><span>Método</span><b>${esc(METHODS[py.method] || py.method)}</b></div>
        <div class="rl"><span>Monto</span><b>${money(py.amount, py.currency)}${py.currency === 'VES' ? ` (${fmtCur(py.amount_usd)})` : ''}</b></div>
        ${py.reference ? `<div class="rl"><span>Referencia</span><b>${esc(py.reference)}</b></div>` : ''}
        <div class="row">
          ${isSale && typeof showPaymentReceipt === 'function' ? '<button type="button" class="btn" id="pyRec" data-nodelay="1">Ver comprobante</button>' : ''}
          ${opts.backTo ? '<button type="button" class="btn ghost" id="pyBack" data-nodelay="1">Volver</button>' : ''}
        </div>`}
    </div>`);

  if ($('#pyGoDoc')) {
    $('#pyGoDoc').onclick = () => {
      if (isSale && typeof saleSheet === 'function') run(() => saleSheet(py.sale_id));
      else if (isPur && typeof purchaseSheet === 'function') run(() => purchaseSheet(py.purchase_id));
    };
  }
  if ($('#pyBack') && typeof opts.backTo === 'function') {
    $('#pyBack').onclick = () => run(() => opts.backTo());
  }
  if ($('#pyRec') && isSale && typeof showPaymentReceipt === 'function') {
    $('#pyRec').onclick = () => run(() => {
      const rem = Math.max(0, Math.round((docTotal - docPaidTotal) * 100) / 100);
      return showPaymentReceipt({
        customer: partyName,
        phone: partyPhone,
        date: String(py.paid_at || py.created_at || caracasDate()).slice(0, 10),
        created_at: py.paid_at || py.created_at || new Date().toISOString(),
        concept: 'Abono a Venta #' + py.sale_id,
        prevBalanceUsd: balWithoutThis,
        paidUsd: Number(py.amount_usd || 0),
        paidOrig: Number(py.amount || 0),
        paidCur: py.currency || 'USD',
        methodLabel: METHODS[py.method] || py.method,
        accountName: py.accounts?.name || 'Cuenta',
        reference: py.reference || null,
        remainingUsd: rem,
        rate: Number(py.exchange_rate || S.rate || 1)
      });
    });
  }

  if (!canEdit) return;

  const f = $('#pyEditForm'), el = f.elements;
  const curAcc = () => accList.find(a => String(a.id) === el.acc.value) || accList[0];
  const cur = () => curAcc()?.currency || 'USD';
  const fillMethods = (keep = null) => {
    const mMap = accMethods(curAcc());
    const selM = keep && mMap[keep] ? keep : Object.keys(mMap)[0];
    el.method.innerHTML = optList(mMap, selM);
  };
  const syncRateUI = () => {
    const needR = bi && cur() === 'VES';
    $('#pyRateW')?.classList.toggle('hidden', !needR);
    if (el.rate) el.rate.disabled = !needR;
  };
  const paintEq = () => {
    syncRateUI();
    const r = (bi && cur() === 'VES') ? (+el.rate.value || 0) : 1;
    const a = num(el.amount.value) || 0;
    const usd = cur() === 'USD' ? a : (r > 0 ? a / r : 0);
    const nextRem = Math.max(0, Math.round((balWithoutThis - usd) * 100) / 100);
    if (cur() === 'VES' && !(r > 0)) {
      $('#pyEq').innerHTML = '<span class="bad">Indica una tasa válida para operar en bolívares.</span>';
    } else {
      $('#pyEq').innerHTML = `Equivale a <b>${fmtCur(usd)}</b>${docTotal > 0 ? ` · Saldo del documento quedará en <b class="${nextRem > 0.01 ? 'warn' : 'in'}">${fmtCur(nextRem)}</b>` : ''}`;
    }
    const selA = curAcc();
    const sameAcc = Number(selA?.id) === Number(py.account_id);
    const deltaAmt = sameAcc ? (a - Number(py.amount || 0)) : a;
    if (sameAcc) {
      const nextBal = Number(selA?.balance || 0) + (isOut ? -deltaAmt : deltaAmt);
      $('#pyAccBal').innerHTML = `<span class="mut">Saldo actual: <b>${money(selA?.balance || 0, selA?.currency)}</b> → quedará en <b class="${nextBal < 0 ? 'bad' : ''}">${money(nextBal, selA?.currency)}</b></span>`;
    } else {
      $('#pyAccBal').innerHTML = accBalanceLine(selA, a, isOut);
    }
  };

  fillMethods(py.method);
  paintEq();
  let prevFactor = cur() === 'USD' ? 1 : (bi ? (+el.rate.value || 1) : 1);
  const onCurOrRateChange = () => {
    const nextFactor = cur() === 'USD' ? 1 : (bi ? (+el.rate.value || 0) : 1);
    const curVal = num(el.amount.value) || 0;
    if (curVal > 0 && prevFactor > 0 && nextFactor > 0 && prevFactor !== nextFactor) {
      el.amount.value = ((curVal / prevFactor) * nextFactor).toFixed(2);
    }
    if (nextFactor > 0) prevFactor = nextFactor;
    paintEq();
  };

  el.acc.onchange = () => { fillMethods(el.method.value); onCurOrRateChange(); };
  if (el.rate) el.rate.oninput = onCurOrRateChange;
  el.amount.oninput = paintEq;

  f.onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const a = curAcc();
      const amtOrig = num(el.amount.value);
      if (!(amtOrig > 0)) throw new Error('Indica un monto mayor que cero');
      const rt = bi ? (+el.rate.value || Number(py.exchange_rate || S.rate || 1)) : 1;
      if (a.currency === 'VES' && !(rt > 0)) throw new Error('Indica una tasa de cambio válida');
      await q(db.rpc('actualizar_pago', {
        p_id: py.id,
        p_account_id: +el.acc.value,
        p_method: el.method.value,
        p_amount: amtOrig,
        p_rate: rt,
        p_reference: el.ref.value.trim() || null,
        p_sale_id: py.sale_id ?? null,
        p_purchase_id: py.purchase_id ?? null,
        p_match_at: py.created_at || py.paid_at || null,
        p_match_amount: Number(py.amount || 0)
      }));
      toast(isSale ? 'Cobro corregido. Saldo de cuenta y venta actualizados.' : 'Pago corregido. Saldo de cuenta y compra actualizados.');
      if (typeof opts.backTo === 'function') await opts.backTo();
      else closeSheet();
      render();
    });
  };

  $('#pyDel').onclick = () => run(async () => {
    const msg = isSale
      ? `¿Eliminar este cobro de ${money(py.amount, py.currency)}?\n\nSe descontará el dinero de ${py.accounts?.name || 'la cuenta'} y el monto volverá a quedar pendiente por cobrar en la Venta #${py.sale_id}.`
      : `¿Eliminar este pago de ${money(py.amount, py.currency)}?\n\nEl dinero volverá a ${py.accounts?.name || 'la cuenta'} y el monto volverá a quedar por pagar en la Compra #${py.purchase_id}.`;
    if (!confirm(msg)) return;
    await q(db.rpc('anular_pago', {
      p_id: py.id,
      p_sale_id: py.sale_id ?? null,
      p_purchase_id: py.purchase_id ?? null,
      p_match_at: py.created_at || py.paid_at || null,
      p_match_amount: Number(py.amount || 0)
    }));
    toast(isSale ? 'Cobro eliminado y saldo revertido' : 'Pago eliminado y saldo revertido');
    if (typeof opts.backTo === 'function') await opts.backTo();
    else closeSheet();
    render();
  });
}


// ---------- Ficha consolidada de un cobro/pago múltiple (varias notas/compras en un solo ingreso/egreso) ----------
async function paymentBatchSheet(payIds) {
  const cleanIds = [...new Set((payIds || []).map(Number).filter(Boolean))];
  if (!cleanIds.length) { closeSheet(); render(); return; }

  const [allRows, accs] = await Promise.all([
    q(db.from('payments').select('*, accounts(name,currency)').in('id', cleanIds).order('id')),
    loadActiveAccounts()
  ]);

  if (!allRows.length) { closeSheet(); render(); return; }
  if (allRows.length === 1) {
    return paymentSheet(allRows[0].id);
  }

  const isSale = allRows[0].sale_id != null;
  const isPur = !isSale && allRows[0].purchase_id != null;
  const docIds = [...new Set(allRows.map(p => Number(isSale ? p.sale_id : p.purchase_id)).filter(Boolean))].sort((a, b) => a - b);

  let docs = [], sums = [];
  if (isSale && docIds.length) {
    [docs, sums] = await Promise.all([
      q(db.from('sales').select('id,sale_date,total_usd,status,parties(name,phone)').in('id', docIds)).catch(() => []),
      q(db.from('ventas_resumen').select('id,customer,total_usd,paid_usd,status').in('id', docIds)).catch(() => [])
    ]);
  } else if (isPur && docIds.length) {
    [docs, sums] = await Promise.all([
      q(db.from('purchases').select('id,purchase_date,total_usd,status,parties(name,phone)').in('id', docIds)).catch(() => []),
      q(db.from('compras_resumen').select('id,supplier,total_usd,paid_usd,status').in('id', docIds)).catch(() => [])
    ]);
  }

  const docMap = new Map(docs.map(d => [Number(d.id), d]));
  const sumMap = new Map(sums.map(d => [Number(d.id), d]));
  const firstDoc = docs[0] || null;
  const firstSum = sums[0] || null;
  const partyName = firstDoc?.parties?.name || (isSale ? firstSum?.customer : firstSum?.supplier) || (isSale ? 'Cliente general' : 'Sin proveedor');
  const partyPhone = firstDoc?.parties?.phone || '';

  const firstP = allRows[0];
  const cur = firstP.currency || 'USD';
  const sameCur = allRows.every(p => (p.currency || 'USD') === cur);
  const totAmt = Math.round(allRows.reduce((a, p) => a + Number(p.amount || 0), 0) * 100) / 100;
  const totUsd = Math.round(allRows.reduce((a, p) => a + Number(p.amount_usd || 0), 0) * 100) / 100;
  const anyAnul = docs.some(d => d.status === 'anulada');
  const canEdit = !anyAnul && (typeof staffCan === 'function' ? staffCan('anular_corregir') : S.role !== 'vendedor');
  const bi = S.bimoneda !== false;
  const isOut = isPur;

  const accList = [...accs];
  if (firstP.account_id != null && !accList.some(a => Number(a.id) === Number(firstP.account_id))) {
    accList.push({id: firstP.account_id, name: firstP.accounts?.name || ('Cuenta #' + firstP.account_id), currency: cur, balance: 0, methods: []});
  }
  const initRateVal = (Number(firstP.exchange_rate) > 1.0001) ? Number(firstP.exchange_rate) : (bi ? Number(S.rate || firstP.exchange_rate || 1) : 1);
  const titleTxt = isSale ? `Cobro múltiple (${allRows.length} ventas)` : `Pago múltiple (${allRows.length} compras)`;
  const docListStr = docIds.map(id => '#' + id).join(', ');
  const totDisplay = sameCur ? money(totAmt, cur) : fmtCur(totUsd);

  openSheet(titleTxt, `
    <div class="stack">
      <div class="pf-sec stack" style="gap:.28rem">
        <div class="title-row" style="gap:.5rem;align-items:flex-start">
          <div style="flex:1;min-width:130px">
            <b>${esc(partyName)}</b>
            <small class="mut" style="display:block">${firstP.paid_at || firstP.created_at ? fdate(firstP.paid_at || firstP.created_at) : ''}</small>
          </div>
          <div class="n" style="flex:none">
            <b class="${isSale ? 'in' : 'outq'}" style="font-size:1.05rem">${isSale ? '+' : '-'}${totDisplay}</b>
            ${sameCur && cur === 'VES' ? `<small class="mut" style="display:block">${fmtCur(totUsd)}</small>` : ''}
          </div>
        </div>
        <div class="rl"><span>Cuenta</span><b>${esc(firstP.accounts?.name || 'Cuenta')}</b></div>
        <div class="rl"><span>Método</span><b>${esc(METHODS[firstP.method] || firstP.method || 'Pago')}</b></div>
        ${sameCur && cur === 'VES' && Number(firstP.exchange_rate) > 0 ? `<div class="rl"><span>Tasa aplicada</span><b>${fmt(firstP.exchange_rate, 2)} ${esc(secSym())}/${esc(curLabel())}</b></div>` : ''}
        ${firstP.reference ? `<div class="rl"><span>Referencia</span><b>${esc(firstP.reference)}</b></div>` : ''}
      </div>

      <div class="stack" id="pbList" style="gap:.35rem">
        <small class="mut" style="font-weight:700">${isSale ? 'Ventas cubiertas' : 'Compras cubiertas'} (${allRows.length}) · toca para editar o ver detalle</small>
        ${allRows.map(p => {
          const did = Number(isSale ? p.sale_id : p.purchase_id);
          const d = docMap.get(did);
          const ds = sumMap.get(did);
          const dDate = d ? dmy(isSale ? d.sale_date : d.purchase_date) : '';
          const remNow = ds ? Math.max(0, Math.round((Number(ds.total_usd || 0) - Number(ds.paid_usd || 0)) * 100) / 100) : null;
          const stTxt = remNow != null ? (remNow <= 0.01 ? 'Pagada' : `Resta ${fmtCur(remNow)}`) : '';
          return `<button type="button" class="pay-row-btn" data-pbpid="${p.id}" data-nodelay="1">
            <span style="min-width:0;text-align:left">
              <b>${isSale ? 'Venta' : 'Compra'} #${did}</b>
              <small class="mut" style="display:block">${[dDate, stTxt].filter(Boolean).join(' · ')}</small>
            </span>
            <span class="n" style="flex:none">
              <b>${money(p.amount, p.currency)}</b>
              ${p.currency === 'VES' ? `<small class="mut" style="display:block">${fmtCur(p.amount_usd)}</small>` : ''}
              <small class="mut" style="display:block">${canEdit ? 'Editar ›' : 'Ver ›'}</small>
            </span>
          </button>`;
        }).join('')}
      </div>

      ${canEdit ? `
        <details class="pf-adv">
          <summary>Corregir cuenta, método o referencia de todo el ${isSale ? 'cobro' : 'pago'}</summary>
          <form id="pbEditForm" class="stack" style="margin-top:.55rem">
            <label>Cuenta<select name="acc">${acctOpts(accList, firstP.account_id)}</select></label>
            <div id="pbRateW" class="${bi ? '' : 'hidden'}">
              <label>Tasa de cambio (${esc(secSym())} por ${esc(curLabel())})
                <input name="rate" type="number" step="any" min="0.0001" value="${initRateVal}">
              </label>
            </div>
            <label>Método de pago<select name="method"></select></label>
            <label>Referencia (opcional)<input name="ref" value="${esc(firstP.reference || '')}" placeholder="Ej: últimos 4 dígitos"></label>
            <small class="mut" id="pbEditHint" style="display:block"></small>
            <button type="submit" class="btn">Aplicar a las ${allRows.length} ${isSale ? 'ventas' : 'compras'}</button>
          </form>
        </details>` : ''}

      <div class="row" style="margin:.1rem 0 0">
        ${isSale && typeof showPaymentReceipt === 'function' ? '<button type="button" class="btn" id="pbRec" data-nodelay="1">Ver comprobante</button>' : ''}
        ${canEdit ? `<button type="button" class="btn ghost" id="pbDelAll" style="color:var(--bad)">${isSale ? 'Eliminar cobro completo' : 'Eliminar pago completo'}</button>` : ''}
      </div>
    </div>`);

  $('#pbList').onclick = (e) => {
    const b = e.target.closest('[data-pbpid]');
    if (b) run(() => paymentSheet(+b.dataset.pbpid, {backTo: () => paymentBatchSheet(cleanIds)}));
  };

  if ($('#pbRec') && isSale && typeof showPaymentReceipt === 'function') {
    $('#pbRec').onclick = () => run(() => {
      const remAll = sums.reduce((a, s) => a + Math.max(0, Number(s.total_usd || 0) - Number(s.paid_usd || 0)), 0);
      const prevBal = Math.round((remAll + totUsd) * 100) / 100;
      return showPaymentReceipt({
        customer: partyName,
        phone: partyPhone,
        date: String(firstP.paid_at || firstP.created_at || caracasDate()).slice(0, 10),
        created_at: firstP.paid_at || firstP.created_at || new Date().toISOString(),
        concept: `Abono a ${docIds.length} ventas (${docListStr})`,
        prevBalanceUsd: prevBal,
        paidUsd: totUsd,
        paidOrig: sameCur ? totAmt : totUsd,
        paidCur: sameCur ? cur : 'USD',
        methodLabel: METHODS[firstP.method] || firstP.method || 'Pago',
        accountName: firstP.accounts?.name || 'Cuenta',
        reference: firstP.reference || null,
        remainingUsd: Math.max(0, Math.round(remAll * 100) / 100),
        rate: Number(firstP.exchange_rate || S.rate || 1)
      });
    });
  }

  if (canEdit && $('#pbEditForm')) {
    const f = $('#pbEditForm'), el = f.elements;
    const curAcc = () => accList.find(a => String(a.id) === el.acc.value) || accList[0];
    const accCur = () => curAcc()?.currency || 'USD';
    const fillMethods = (keep = null) => {
      const mMap = accMethods(curAcc());
      const selM = keep && mMap[keep] ? keep : Object.keys(mMap)[0];
      el.method.innerHTML = optList(mMap, selM);
    };
    const syncUi = () => {
      const needR = bi && accCur() === 'VES';
      $('#pbRateW')?.classList.toggle('hidden', !needR);
      if (el.rate) el.rate.disabled = !needR;
      const r = needR ? (+el.rate.value || 0) : 1;
      const eqTot = accCur() === 'USD' ? fmtCur(totUsd) : (r > 0 ? `${fmtSec(totUsd * r)} (${fmtCur(totUsd)})` : 'Indica una tasa válida');
      if ($('#pbEditHint')) {
        $('#pbEditHint').innerHTML = `Se actualizarán los ${allRows.length} registros del lote manteniendo el monto equivalente (${eqTot}).`;
      }
    };
    fillMethods(firstP.method);
    syncUi();
    el.acc.onchange = () => { fillMethods(el.method.value); syncUi(); };
    if (el.rate) el.rate.oninput = syncUi;

    f.onsubmit = (e) => {
      e.preventDefault();
      run(async () => {
        const a = curAcc();
        const nextCur = a.currency || 'USD';
        const rt = bi ? (+el.rate.value || initRateVal) : 1;
        if (nextCur === 'VES' && !(rt > 0)) throw new Error('Indica una tasa de cambio válida');
        const nextRef = el.ref.value.trim() || null;
        for (const py of allRows) {
          const sameAsBefore = (py.currency || 'USD') === nextCur && (nextCur === 'USD' || Math.abs(Number(py.exchange_rate || 0) - rt) < 0.0001);
          const nextAmt = sameAsBefore
            ? Number(py.amount || 0)
            : (nextCur === 'USD' ? Math.round(Number(py.amount_usd || 0) * 100) / 100 : Math.round(Number(py.amount_usd || 0) * rt * 100) / 100);
          await q(db.rpc('actualizar_pago', {
            p_id: py.id,
            p_account_id: +el.acc.value,
            p_method: el.method.value,
            p_amount: Math.max(0.01, nextAmt),
            p_rate: rt,
            p_reference: nextRef,
            p_sale_id: py.sale_id ?? null,
            p_purchase_id: py.purchase_id ?? null,
            p_match_at: py.created_at || py.paid_at || null,
            p_match_amount: Number(py.amount || 0)
          }));
        }
        toast(isSale ? 'Cobro múltiple actualizado en todas las ventas' : 'Pago múltiple actualizado en todas las compras');
        render();
        await paymentBatchSheet(cleanIds);
      });
    };
  }

  if (canEdit && $('#pbDelAll')) {
    $('#pbDelAll').onclick = () => run(async () => {
      const msg = isSale
        ? `¿Eliminar este cobro múltiple de ${totDisplay}?\n\nSe descontará el dinero de ${firstP.accounts?.name || 'la cuenta'} y el saldo volverá a quedar pendiente en las ventas ${docListStr}.`
        : `¿Eliminar este pago múltiple de ${totDisplay}?\n\nEl dinero volverá a ${firstP.accounts?.name || 'la cuenta'} y el saldo volverá a quedar por pagar en las compras ${docListStr}.`;
      if (!confirm(msg)) return;
      for (const py of allRows) {
        await q(db.rpc('anular_pago', {
          p_id: py.id,
          p_sale_id: py.sale_id ?? null,
          p_purchase_id: py.purchase_id ?? null,
          p_match_at: py.created_at || py.paid_at || null,
          p_match_amount: Number(py.amount || 0)
        }));
      }
      closeSheet();
      toast(isSale ? 'Cobro múltiple eliminado y saldos revertidos' : 'Pago múltiple eliminado y saldos revertidos');
      render();
    });
  }
}

// ---------- Ficha rápida de Gasto (abierta desde Actividad) ----------
async function openExpenseDetailSheet(expId) {
  const g = await q(db.from('expenses').select('*, expense_types(name,is_fixed), accounts(name)').eq('id', expId).single());
  const fromLoan = !!g.loan_payment_id;
  const fromAdj = g.ref_type === 'ajuste_masivo';
  openSheet('Gasto #' + g.id, `
    <p><b>${esc(g.description || g.expense_types?.name || 'Gasto')}</b><br>
      ${dmy(g.expense_date)} | ${esc(g.expense_types?.name || 'Sin tipo')} | ${esc(g.accounts?.name || (fromLoan ? 'Registrado en Préstamos' : 'Sin cuenta'))}<br>
      <b>${money(g.amount, g.currency)}</b>${g.currency === 'VES' ? ` (${fmtCur(g.amount_usd)})` : ''}${g.updated_at && g.status !== 'anulado' ? `<br><small class="mut">Editado el ${fdate(g.updated_at)}</small>` : ''}</p>
    ${g.status === 'anulado'
      ? '<p class="warn">Gasto anulado</p>'
      : fromLoan
        ? '<p class="mut">Este gasto corresponde a intereses de una cuota de préstamo. Para revertirlo, anula la cuota en <b>Finanzas &gt; Préstamos</b>.</p>'
        : fromAdj
          ? '<p class="mut">Este gasto proviene de un ajuste de inventario. Edítalo o anúlalo desde <b>Inventario &gt; Ajustes &gt; Historial</b>.</p>'
          : '<div class="row"><button type="button" class="btn" id="actExpEdit" data-nodelay="1">Editar gasto</button><button type="button" class="btn ghost" id="actExpAnu" style="color:var(--bad)">Anular gasto</button></div>'}`);
  if (g.status !== 'anulado' && !fromLoan && !fromAdj) {
    if ($('#actExpEdit') && typeof openExpenseEditorSheet === 'function') {
      $('#actExpEdit').onclick = () => run(() => openExpenseEditorSheet(g));
    }
    if ($('#actExpAnu')) {
      $('#actExpAnu').onclick = () => run(async () => {
        if (!confirm('¿Anular este gasto? El dinero vuelve a la cuenta.')) return;
        await q(db.rpc('anular_gasto', {p_id: g.id}));
        closeSheet();
        toast('Gasto anulado');
        render();
      });
    }
  }
}

// ---------- Vista principal: Historial general de transacciones (Actividad) ----------
async function viewActividad() {
  const purOn = hasMod('purchases');
  const prodOn = hasMod('production');
  const payOn = hasMod('payroll');
  const loanOn = hasMod('loans');

  const safeQ = (p) => p.then(r => r.error ? [] : (r.data || [])).catch(() => []);
  const [sales, purchases, payments, prodsOrd, expenses, returns, accMoves, payrolls, loans, loanPays] = await Promise.all([
    safeQ(db.from('sales').select('id,customer_id,sale_date,doc_type,total_usd,exchange_rate,status,notes,created_at,parties(name)').order('created_at', {ascending: false}).limit(250)),
    purOn ? safeQ(db.from('purchases').select('id,supplier_id,purchase_date,currency,total_usd,exchange_rate,status,notes,created_at,parties(name)').order('created_at', {ascending: false}).limit(250)) : Promise.resolve([]),
    safeQ(db.from('payments').select('id,sale_id,purchase_id,account_id,method,currency,amount,amount_usd,exchange_rate,reference,paid_at,created_at,batch_id,accounts(name)').order('created_at', {ascending: false}).limit(350)),
    prodOn ? safeQ(db.from('production_orders').select('id,product_id,qty_produced,batch_size,batch_unit,batch_label,status,total_cost_usd,notes,produced_at,created_at,products(name,unit)').order('created_at', {ascending: false}).limit(150)) : Promise.resolve([]),
    safeQ(db.from('expenses').select('id,expense_type_id,description,account_id,currency,amount,amount_usd,expense_date,status,loan_payment_id,created_at,expense_types(name),accounts(name)').order('created_at', {ascending: false}).limit(200)),
    safeQ(db.from('sale_returns').select('id,sale_id,return_date,total_usd,refund_usd,status,notes,created_at').order('created_at', {ascending: false}).limit(100)),
    safeQ(db.from('account_movements').select('id,account_id,kind,amount,note,created_at,accounts(name,currency)').order('created_at', {ascending: false}).limit(250)),
    payOn ? safeQ(db.from('payroll_runs').select('id,period_start,period_end,pay_type,pay_date,net_usd,total_usd,status,created_at,accounts(name)').order('created_at', {ascending: false}).limit(80)) : Promise.resolve([]),
    loanOn ? safeQ(db.from('loans').select('id,direction,lender_name,principal_amount,principal_usd,debt_currency,start_date,status,created_at').order('created_at', {ascending: false}).limit(80)) : Promise.resolve([]),
    loanOn ? safeQ(db.from('loan_payments').select('id,loan_id,payment_date,currency,amount,amount_usd,principal_usd,interest_usd,status,created_at,accounts(name)').order('created_at', {ascending: false}).limit(120)) : Promise.resolve([])
  ]);

  const saleMap = new Map(sales.map(s => [Number(s.id), s]));
  const purMap = new Map(purchases.map(b => [Number(b.id), b]));
  const loanMap = new Map(loans.map(l => [Number(l.id), l]));

  // Si un cobro/pago reciente cubre una venta o compra más antigua fuera del límite de 250, traer su cabecera para agrupar y nombrar bien
  const missSaleIds = [...new Set(payments.map(p => Number(p.sale_id)).filter(id => id > 0 && !saleMap.has(id)))];
  const missPurIds = purOn ? [...new Set(payments.map(p => Number(p.purchase_id)).filter(id => id > 0 && !purMap.has(id)))] : [];
  if (missSaleIds.length || missPurIds.length) {
    const [extraS, extraP] = await Promise.all([
      missSaleIds.length ? safeQ(db.from('sales').select('id,customer_id,sale_date,status,created_at,parties(name)').in('id', missSaleIds)) : Promise.resolve([]),
      missPurIds.length ? safeQ(db.from('purchases').select('id,supplier_id,purchase_date,status,created_at,parties(name)').in('id', missPurIds)) : Promise.resolve([])
    ]);
    extraS.forEach(s => saleMap.set(Number(s.id), s));
    extraP.forEach(b => purMap.set(Number(b.id), b));
  }

  const toDay = (iso, fallbackDate) => {
    if (iso && typeof iso === 'string' && iso.length >= 10) {
      try {
        const d = new Date(iso);
        if (!isNaN(d.getTime())) {
          const f = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Caracas', year: 'numeric', month: '2-digit', day: '2-digit'}).format(d);
          if (/^\d{4}-\d{2}-\d{2}$/.test(f)) return f;
        }
      } catch (e) {}
    }
    return String(fallbackDate || iso || '').slice(0, 10) || caracasDate();
  };
  const toMs = (iso, fallbackDate) => {
    const t = iso ? Date.parse(iso) : NaN;
    if (!isNaN(t)) return t;
    const f = fallbackDate ? Date.parse(String(fallbackDate).slice(0, 10) + 'T12:00:00-04:00') : 0;
    return isNaN(f) ? 0 : f;
  };
  const toTime = (iso) => {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      if (isNaN(d.getTime())) return '';
      return d.toLocaleTimeString('es-VE', {hour: '2-digit', minute: '2-digit', hour12: true});
    } catch (e) { return ''; }
  };

  const txAll = [];

  // 1. Ventas
  sales.forEach(s => {
    if (/^saldo inicial por cobrar/i.test(String(s.notes || ''))) return;
    const anul = s.status === 'anulada';
    const cust = s.parties?.name || 'Cliente general';
    txAll.push({
      uid: 'sale_' + s.id,
      type: 'venta',
      group: 'ventas',
      badge: 'Venta',
      badgeCls: 'act-sale',
      ts: toMs(s.created_at, s.sale_date),
      day: toDay(s.created_at, s.sale_date),
      time: toTime(s.created_at),
      title: `Venta #${s.id} · ${cust}`,
      sub: [s.doc_type === 'factura' ? 'Con IVA' : 'Nota', s.status === 'pendiente' ? 'A crédito' : (anul ? 'Anulada' : 'Pagada'), s.notes || ''].filter(Boolean).join(' · '),
      amtTxt: fmtCur(s.total_usd),
      amtCls: anul ? 'mut' : 'pos',
      flow: anul ? 0 : Number(s.total_usd || 0),
      flowDir: 'in',
      statusTag: anul ? 'Anulada' : (s.status === 'pendiente' ? 'Pendiente' : ''),
      statusCls: anul ? 'out' : 'low',
      search: `venta #${s.id} ${cust} ${s.notes || ''} ${s.total_usd}`,
      open: () => typeof saleSheet === 'function' && saleSheet(s.id)
    });
  });

  // 2. Cobros a clientes y pagos a proveedores (agrupa cobros/pagos múltiples en un solo ingreso/egreso real)
  const validPays = [];
  payments.forEach(p => {
    const isSale = p.sale_id != null;
    const isPur = p.purchase_id != null;
    if (!isSale && !isPur) return;
    if (isPur && !purOn) return;
    const parent = isSale ? saleMap.get(Number(p.sale_id)) : purMap.get(Number(p.purchase_id));
    if (parent && parent.status === 'anulada') return; // Evitar ruido de pagos cuya venta/compra fue anulada
    const pMs = toMs(p.paid_at || p.created_at);
    const parentMs = parent ? toMs(parent.created_at, isSale ? parent.sale_date : parent.purchase_date) : 0;
    const isInitial = !!(parent && parentMs > 0 && Math.abs(pMs - parentMs) <= 120000);
    const partyId = isSale ? (parent?.customer_id ?? null) : (parent?.supplier_id ?? null);
    const party = parent?.parties?.name || (isSale ? 'Cliente general' : 'Sin proveedor');
    validPays.push({
      p,
      isSale,
      parent,
      docId: Number(isSale ? p.sale_id : p.purchase_id),
      pMs,
      isInitial,
      partyKey: partyId != null ? ('id:' + partyId) : ('nm:' + party.toLowerCase()),
      party,
      refNorm: String(p.reference || '').trim().toLowerCase()
    });
  });

  // Agrupar por batch_id explícito (v4.23+) o por ráfaga simultánea de cobrar_ventas/pagar_compras (histórico)
  const payGroups = [];
  const byBatchKey = new Map();
  validPays.forEach(it => {
    const {p, isSale, docId, pMs, partyKey, refNorm} = it;
    const dir = isSale ? 's' : 'p';
    const cur = p.currency || 'USD';
    const accId = Number(p.account_id || 0);

    if (p.batch_id) {
      const bk = `${p.batch_id}|${dir}|${accId}|${cur}`;
      let grp = byBatchKey.get(bk);
      if (!grp) {
        grp = {items: [], docSet: new Set()};
        byBatchKey.set(bk, grp);
        payGroups.push(grp);
      }
      grp.items.push(it);
      grp.docSet.add(docId);
      return;
    }

    // Compatibilidad histórica: unir pagos del mismo instante (<= 2.5s) del mismo cliente/proveedor, cuenta, método, moneda y referencia sobre documentos distintos
    const hit = payGroups.find(g => {
      if (!g.items.length || g.items[0].p.batch_id) return false;
      const g0 = g.items[0];
      if (g0.isSale !== isSale) return false;
      if (g0.partyKey !== partyKey) return false;
      if (Number(g0.p.account_id || 0) !== accId) return false;
      if ((g0.p.currency || 'USD') !== cur) return false;
      if (String(g0.p.method || '') !== String(p.method || '')) return false;
      if (g0.refNorm !== refNorm) return false;
      if (Math.abs(g0.pMs - pMs) > 2500) return false;
      if (g.docSet.has(docId)) return false;
      return true;
    });

    if (hit) {
      hit.items.push(it);
      hit.docSet.add(docId);
    } else {
      payGroups.push({items: [it], docSet: new Set([docId])});
    }
  });

  const amtSearchTokens = (amtVal, curCode, usdVal) => {
    const a = Number(amtVal || 0);
    const u = Number(usdVal || 0);
    const parts = [a, a.toFixed(2), fmt(a)];
    if (curCode === 'VES') parts.push(u, u.toFixed(2), fmt(u));
    return parts.join(' ');
  };

  payGroups.forEach(g => {
    const items = g.items;
    const first = items[0];
    const p0 = first.p;
    const isSale = first.isSale;
    const party = first.party;
    const met = METHODS[p0.method] || p0.method || 'Pago';
    const accNm = p0.accounts?.name || 'Cuenta';
    const cur = p0.currency || 'USD';

    if (items.length === 1) {
      txAll.push({
        uid: 'pay_' + p0.id,
        type: isSale ? 'cobro' : 'pago',
        group: 'pagos',
        hideInAll: first.isInitial, // En "Todos" no duplica la venta/compra de contado; en "Cobros / Pagos" SÍ aparecen todos
        badge: isSale ? 'Cobro' : 'Pago',
        badgeCls: isSale ? 'act-cobro' : 'act-pago',
        ts: first.pMs,
        day: toDay(p0.paid_at || p0.created_at),
        time: toTime(p0.paid_at || p0.created_at),
        title: isSale ? `Cobro · Venta #${p0.sale_id} · ${party}` : `Pago · Compra #${p0.purchase_id} · ${party}`,
        sub: [first.isInitial ? (isSale ? 'Pago en venta' : 'Pago en compra') : (isSale ? 'Abono a deuda' : 'Abono a proveedor'), met, accNm, p0.reference ? 'Ref ' + p0.reference : ''].filter(Boolean).join(' · '),
        amtTxt: (isSale ? '+' : '-') + money(p0.amount, cur),
        amtSub: cur === 'VES' ? fmtCur(p0.amount_usd) : '',
        amtCls: isSale ? 'in' : 'outq',
        flow: Number(p0.amount_usd || 0),
        flowDir: isSale ? 'in' : 'out',
        search: `${isSale ? 'cobro abono venta' : 'pago proveedor compra'} #${first.docId} #${p0.id} ${party} ${accNm} ${met} ${p0.reference || ''} ${amtSearchTokens(p0.amount, cur, p0.amount_usd)}`,
        open: () => paymentSheet(p0.id)
      });
      return;
    }

    // Cobro o pago múltiple consolidado en UNA sola actividad con el ingreso/egreso total
    const sortedItems = [...items].sort((a, b) => a.docId - b.docId);
    const payIds = sortedItems.map(x => Number(x.p.id));
    const docIds = sortedItems.map(x => x.docId);
    const totAmt = Math.round(sortedItems.reduce((a, x) => a + Number(x.p.amount || 0), 0) * 100) / 100;
    const totUsd = Math.round(sortedItems.reduce((a, x) => a + Number(x.p.amount_usd || 0), 0) * 100) / 100;
    const maxTs = Math.max(...sortedItems.map(x => x.pMs));
    const docShort = docIds.length <= 3
      ? docIds.map(id => '#' + id).join(', ')
      : docIds.slice(0, 3).map(id => '#' + id).join(', ') + ` +${docIds.length - 3} más`;

    txAll.push({
      uid: 'payb_' + payIds.join('_'),
      type: isSale ? 'cobro' : 'pago',
      group: 'pagos',
      hideInAll: false, // Un cobro/pago múltiple siempre representa un ingreso/egreso consolidado visible en Todos y en Cobros/Pagos
      badge: isSale ? 'Cobro' : 'Pago',
      badgeCls: isSale ? 'act-cobro' : 'act-pago',
      ts: maxTs,
      day: toDay(p0.paid_at || p0.created_at),
      time: toTime(p0.paid_at || p0.created_at),
      title: isSale ? `Cobro (${docIds.length} ventas) · ${party}` : `Pago (${docIds.length} compras) · ${party}`,
      sub: [`${isSale ? 'Ventas' : 'Compras'} ${docShort}`, met, accNm, p0.reference ? 'Ref ' + p0.reference : ''].filter(Boolean).join(' · '),
      amtTxt: (isSale ? '+' : '-') + money(totAmt, cur),
      amtSub: cur === 'VES' ? fmtCur(totUsd) : '',
      amtCls: isSale ? 'in' : 'outq',
      flow: totUsd,
      flowDir: isSale ? 'in' : 'out',
      search: `${isSale ? 'cobro multiple abono deuda ventas notas' : 'pago multiple proveedor compras'} ${docIds.map(id => '#' + id).join(' ')} ${party} ${accNm} ${met} ${p0.reference || ''} ${amtSearchTokens(totAmt, cur, totUsd)} ${sortedItems.map(x => x.p.amount).join(' ')}`,
      open: () => paymentBatchSheet(payIds)
    });
  });

  // 3. Compras
  purchases.forEach(b => {
    if (/^saldo inicial por pagar/i.test(String(b.notes || ''))) return;
    const anul = b.status === 'anulada';
    const sup = b.parties?.name || 'Sin proveedor';
    txAll.push({
      uid: 'pur_' + b.id,
      type: 'compra',
      group: 'compras',
      badge: 'Compra',
      badgeCls: 'act-pur',
      ts: toMs(b.created_at, b.purchase_date),
      day: toDay(b.created_at, b.purchase_date),
      time: toTime(b.created_at),
      title: `Compra #${b.id} · ${sup}`,
      sub: [b.status === 'registrada' ? 'Por pagar' : (anul ? 'Anulada' : 'Pagada'), b.notes || ''].filter(Boolean).join(' · '),
      amtTxt: '-' + fmtCur(b.total_usd),
      amtCls: anul ? 'mut' : 'outq',
      flow: anul ? 0 : Number(b.total_usd || 0),
      flowDir: 'out',
      statusTag: anul ? 'Anulada' : (b.status === 'registrada' ? 'Por pagar' : ''),
      statusCls: anul ? 'out' : 'low',
      search: `compra #${b.id} ${sup} ${b.notes || ''} ${b.total_usd}`,
      open: () => typeof purchaseSheet === 'function' && purchaseSheet(b.id)
    });
  });

  // 4. Producciones
  prodsOrd.forEach(o => {
    const anul = o.status === 'anulada';
    const pName = o.products?.name || ('Producto #' + o.product_id);
    const pUnit = o.products?.unit || 'und';
    const stLbl = o.status === 'en_proceso' ? 'En proceso' : (anul ? 'Anulada' : 'Completada');
    txAll.push({
      uid: 'prod_' + o.id,
      type: 'produccion',
      group: 'produccion',
      badge: 'Producción',
      badgeCls: 'act-prod',
      ts: toMs(o.produced_at || o.created_at),
      day: toDay(o.produced_at || o.created_at),
      time: toTime(o.produced_at || o.created_at),
      title: `Lote #${o.id} · ${pName}`,
      sub: [Number(o.batch_size) > 0 ? `Base ${qty(o.batch_size)} ${o.batch_unit || 'g'} → ${qty(o.qty_produced)} ${pUnit}` : `${qty(o.qty_produced)} ${pUnit}`, o.notes || ''].filter(Boolean).join(' · '),
      amtTxt: fmtCur(o.total_cost_usd),
      amtSub: 'Costo lote',
      amtCls: anul ? 'mut' : '',
      flow: 0,
      flowDir: 'none',
      statusTag: o.status !== 'completada' ? stLbl : '',
      statusCls: anul ? 'out' : 'low',
      search: `produccion fabricacion lote #${o.id} ${pName} ${o.notes || ''}`,
      open: () => typeof prDetail === 'function' && prDetail(o)
    });
  });

  // 5. Gastos
  expenses.forEach(g => {
    const anul = g.status === 'anulado';
    const gTitle = g.description || g.expense_types?.name || 'Gasto';
    txAll.push({
      uid: 'exp_' + g.id,
      type: 'gasto',
      group: 'gastos',
      badge: 'Gasto',
      badgeCls: 'act-exp',
      ts: toMs(g.created_at, g.expense_date),
      day: toDay(g.created_at, g.expense_date),
      time: toTime(g.created_at),
      title: gTitle,
      sub: [g.expense_types?.name || '', g.accounts?.name || ''].filter(Boolean).join(' · '),
      amtTxt: '-' + money(g.amount, g.currency),
      amtSub: g.currency === 'VES' ? fmtCur(g.amount_usd) : '',
      amtCls: anul ? 'mut' : 'outq',
      flow: anul ? 0 : Number(g.amount_usd || 0),
      flowDir: 'out',
      statusTag: anul ? 'Anulado' : '',
      statusCls: 'out',
      search: `gasto #${g.id} ${gTitle} ${g.expense_types?.name || ''} ${g.accounts?.name || ''} ${g.amount}`,
      open: () => openExpenseDetailSheet(g.id)
    });
  });

  // 6. Devoluciones
  returns.forEach(r => {
    const anul = r.status === 'anulada';
    const ps = saleMap.get(Number(r.sale_id));
    const cust = ps?.parties?.name || 'Cliente';
    txAll.push({
      uid: 'ret_' + r.id,
      type: 'devolucion',
      group: 'otros',
      badge: 'Devolución',
      badgeCls: 'act-other',
      ts: toMs(r.created_at, r.return_date),
      day: toDay(r.created_at, r.return_date),
      time: toTime(r.created_at),
      title: `Devolución #${r.id} · Venta #${r.sale_id}`,
      sub: [cust, Number(r.refund_usd || 0) > 0 ? `Reembolso ${fmtCur(r.refund_usd)}` : 'Nota de crédito', r.notes || ''].filter(Boolean).join(' · '),
      amtTxt: '-' + fmtCur(r.total_usd),
      amtCls: anul ? 'mut' : 'outq',
      flow: anul ? 0 : Number(r.refund_usd || 0),
      flowDir: 'out',
      statusTag: anul ? 'Anulada' : '',
      statusCls: 'out',
      search: `devolucion #${r.id} venta #${r.sale_id} ${cust} ${r.notes || ''}`,
      open: () => typeof saleSheet === 'function' && saleSheet(r.sale_id)
    });
  });

  // 7. Movimientos directos de cuentas (Transferencias emparejadas, Aportes, Retiros y Ajustes manuales)
  const usedMoveIds = new Set();
  const directMoves = accMoves.filter(m => ['transferencia', 'aporte', 'retiro', 'ajuste'].includes(m.kind));
  const openMoveSheet = (title, lines, accId) => {
    openSheet(title, `<div class="stack">
      ${lines.map(([k, v]) => `<div class="rl"><span>${esc(k)}</span><b>${v}</b></div>`).join('')}
      <div class="row"><button type="button" class="btn ghost" id="actGoFin">Ver en Finanzas &gt; Cuentas</button></div>
    </div>`);
    if ($('#actGoFin')) $('#actGoFin').onclick = () => { closeSheet(); SUB.fin = 'cuentas'; go('finanzas'); };
  };

  directMoves.forEach(m => {
    if (usedMoveIds.has(m.id)) return;
    if (/^correcci[oó]n (cobro|pago)/i.test(String(m.note || ''))) return; // Ya reflejado en el pago
    const mMs = toMs(m.created_at);
    const accNm = m.accounts?.name || 'Cuenta';
    const accCur = m.accounts?.currency || 'USD';

    if (m.kind === 'transferencia') {
      // Emparejar salida y entrada del mismo segundo en una sola fila limpia
      const partner = directMoves.find(o =>
        o.id !== m.id && !usedMoveIds.has(o.id) && o.kind === 'transferencia' &&
        Math.abs(toMs(o.created_at) - mMs) <= 3000 &&
        (Number(o.amount) * Number(m.amount) < 0)
      );
      if (partner) usedMoveIds.add(partner.id);
      usedMoveIds.add(m.id);
      const outM = Number(m.amount) < 0 ? m : (partner && Number(partner.amount) < 0 ? partner : null);
      const inM = Number(m.amount) > 0 ? m : (partner && Number(partner.amount) > 0 ? partner : null);
      const fromNm = outM?.accounts?.name || 'Cuenta origen';
      const toNm = inM?.accounts?.name || 'Cuenta destino';
      const outTxt = outM ? money(Math.abs(outM.amount), outM.accounts?.currency || 'USD') : '';
      const inTxt = inM ? money(Math.abs(inM.amount), inM.accounts?.currency || 'USD') : '';
      const noteTxt = (outM?.note && !/^transferencia enviada$/i.test(outM.note)) ? outM.note : ((inM?.note && !/^transferencia recibida$/i.test(inM.note)) ? inM.note : '');
      txAll.push({
        uid: 'trf_' + m.id,
        type: 'transferencia',
        group: 'otros',
        badge: 'Transferencia',
        badgeCls: 'act-other',
        ts: mMs,
        day: toDay(m.created_at),
        time: toTime(m.created_at),
        title: `${fromNm} → ${toNm}`,
        sub: [noteTxt || 'Movimiento entre cuentas', outTxt && inTxt && outTxt !== inTxt ? `${outTxt} → ${inTxt}` : ''].filter(Boolean).join(' · '),
        amtTxt: outTxt || inTxt,
        amtCls: '',
        flow: 0,
        flowDir: 'none',
        search: `transferencia ${fromNm} ${toNm} ${noteTxt} ${outTxt} ${inTxt}`,
        open: () => openMoveSheet('Transferencia entre cuentas', [
          ['Fecha', esc(fdate(m.created_at))],
          ['Sale de', `${esc(fromNm)} (${outTxt || '—'})`],
          ['Entra en', `${esc(toNm)} (${inTxt || '—'})`],
          ...(noteTxt ? [['Nota', esc(noteTxt)]] : [])
        ], outM?.account_id)
      });
      return;
    }

    usedMoveIds.add(m.id);
    const isPos = Number(m.amount || 0) >= 0;
    const usdEq = accCur === 'VES' && S.rate ? Number(m.amount || 0) / S.rate : Number(m.amount || 0);
    const lbl = m.kind === 'aporte' ? 'Aporte' : m.kind === 'retiro' ? 'Retiro' : 'Ajuste caja';
    txAll.push({
      uid: 'am_' + m.id,
      type: m.kind,
      group: 'otros',
      badge: lbl,
      badgeCls: m.kind === 'aporte' ? 'act-cobro' : m.kind === 'retiro' ? 'act-exp' : 'act-other',
      ts: mMs,
      day: toDay(m.created_at),
      time: toTime(m.created_at),
      title: `${lbl} · ${accNm}`,
      sub: m.note || '',
      amtTxt: (isPos ? '+' : '-') + money(Math.abs(m.amount), accCur),
      amtCls: isPos ? 'in' : 'outq',
      flow: Math.abs(usdEq),
      flowDir: isPos ? 'in' : 'out',
      search: `${lbl} ${accNm} ${m.note || ''} ${m.amount}`,
      open: () => openMoveSheet(`${lbl} en cuenta`, [
        ['Fecha', esc(fdate(m.created_at))],
        ['Cuenta', esc(accNm)],
        ['Monto', (isPos ? '+' : '-') + money(Math.abs(m.amount), accCur)],
        ...(m.note ? [['Nota', esc(m.note)]] : [])
      ], m.account_id)
    });
  });

  // 8. Nómina
  payrolls.forEach(pr => {
    const anul = pr.status === 'anulada';
    const prAmt = Number(pr.net_usd ?? pr.total_usd ?? 0);
    const prLbl = pr.period_start && pr.period_end ? `${dmy(pr.period_start)} – ${dmy(pr.period_end)}` : ('#' + pr.id);
    txAll.push({
      uid: 'payr_' + pr.id,
      type: 'nomina',
      group: 'otros',
      badge: 'Nómina',
      badgeCls: 'act-exp',
      ts: toMs(pr.created_at, pr.pay_date),
      day: toDay(pr.created_at, pr.pay_date),
      time: toTime(pr.created_at),
      title: `Nómina #${pr.id}`,
      sub: [prLbl, pr.accounts?.name || ''].filter(Boolean).join(' · '),
      amtTxt: '-' + fmtCur(prAmt),
      amtCls: anul ? 'mut' : 'outq',
      flow: anul ? 0 : prAmt,
      flowDir: 'out',
      statusTag: anul ? 'Anulada' : '',
      statusCls: 'out',
      search: `nomina sueldo #${pr.id} ${prLbl} ${pr.accounts?.name || ''}`,
      open: () => { if (typeof runSheet === 'function') run(() => runSheet(pr.id)); else { SUB.nom = 'historial'; go('nomina'); } }
    });
  });

  // 9. Préstamos y cuotas
  loanPays.forEach(lp => {
    const anul = lp.status === 'anulado';
    const ln = loanMap.get(Number(lp.loan_id));
    const isRec = ln?.direction !== 'otorgado';
    txAll.push({
      uid: 'lpay_' + lp.id,
      type: 'prestamo',
      group: 'otros',
      badge: 'Cuota',
      badgeCls: isRec ? 'act-pago' : 'act-cobro',
      ts: toMs(lp.created_at, lp.payment_date),
      day: toDay(lp.created_at, lp.payment_date),
      time: toTime(lp.created_at),
      title: `Cuota préstamo · ${ln?.lender_name || ('#' + lp.loan_id)}`,
      sub: [lp.accounts?.name || '', isRec ? 'Pago de cuota' : 'Cobro de cuota'].filter(Boolean).join(' · '),
      amtTxt: (isRec ? '-' : '+') + money(lp.amount, lp.currency),
      amtCls: anul ? 'mut' : (isRec ? 'outq' : 'in'),
      flow: anul ? 0 : Number(lp.amount_usd || 0),
      flowDir: isRec ? 'out' : 'in',
      statusTag: anul ? 'Anulado' : '',
      statusCls: 'out',
      search: `prestamo cuota ${ln?.lender_name || ''} ${lp.accounts?.name || ''}`,
      open: () => typeof loanSheet === 'function' && loanSheet(lp.loan_id)
    });
  });

  // Ordenar estrictamente de la más reciente a la más antigua
  txAll.sort((a, b) => (b.ts - a.ts) || String(b.uid).localeCompare(String(a.uid)));
  const txByUid = Object.fromEntries(txAll.map(t => [t.uid, t]));

  const hoy = caracasDate();
  const shiftDay = (d) => {
    const dt = new Date(hoy + 'T12:00:00');
    dt.setDate(dt.getDate() + d);
    return dstr(dt);
  };
  const ayer = shiftDay(-1);
  const d7 = shiftDay(-6);
  const ym = hoy.slice(0, 7);

  const dayHeading = (d) => d === hoy ? 'Hoy' : d === ayer ? 'Ayer' : dmy(d);
  const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  $('#view').innerHTML = `
    <div class="card stack" style="margin-bottom:.8rem;gap:.55rem">
      <input id="actQ" type="search" placeholder="Buscar por cliente, proveedor, producto, cuenta o #..." value="${esc(ACT_STATE.q)}" style="margin:0">
      <div class="chips" id="actPer">
        <button type="button" data-p="hoy" class="${ACT_STATE.period === 'hoy' ? 'on' : ''}">Hoy</button>
        <button type="button" data-p="7d" class="${ACT_STATE.period === '7d' ? 'on' : ''}">7 días</button>
        <button type="button" data-p="mes" class="${ACT_STATE.period === 'mes' ? 'on' : ''}">Este mes</button>
        <button type="button" data-p="all" class="${ACT_STATE.period === 'all' ? 'on' : ''}">Todo</button>
      </div>
      <div class="chips" id="actKind">
        <button type="button" data-k="all" class="${ACT_STATE.kind === 'all' ? 'on' : ''}">Todos</button>
        <button type="button" data-k="ventas" class="${ACT_STATE.kind === 'ventas' ? 'on' : ''}">Ventas</button>
        <button type="button" data-k="pagos" class="${ACT_STATE.kind === 'pagos' ? 'on' : ''}">Cobros / Pagos</button>
        ${purOn ? `<button type="button" data-k="compras" class="${ACT_STATE.kind === 'compras' ? 'on' : ''}">Compras</button>` : ''}
        ${prodOn ? `<button type="button" data-k="produccion" class="${ACT_STATE.kind === 'produccion' ? 'on' : ''}">Producción</button>` : ''}
        <button type="button" data-k="gastos" class="${ACT_STATE.kind === 'gastos' ? 'on' : ''}">Gastos</button>
        <button type="button" data-k="otros" class="${ACT_STATE.kind === 'otros' ? 'on' : ''}">Otros</button>
      </div>
      <small class="mut" id="actSum" style="display:block"></small>
    </div>
    <div id="actList" class="stack" style="gap:.45rem"></div>
    <div id="actMoreW" class="row hidden" style="margin-top:.75rem"><button type="button" class="btn ghost" id="actMoreBtn" data-nodelay="1">Ver más transacciones</button></div>`;

  const draw = () => {
    const qNorm = norm(ACT_STATE.q.trim());
    const filtered = txAll.filter(t => {
      if (ACT_STATE.kind === 'all') {
        if (t.hideInAll) return false;
      } else if (t.group !== ACT_STATE.kind) {
        return false;
      }
      if (ACT_STATE.period === 'hoy' && t.day !== hoy) return false;
      if (ACT_STATE.period === '7d' && t.day < d7) return false;
      if (ACT_STATE.period === 'mes' && !String(t.day || '').startsWith(ym)) return false;
      if (qNorm && !norm(t.search).includes(qNorm)) return false;
      return true;
    });

    const shown = filtered.slice(0, ACT_STATE.limit);
    const totIn = filtered.filter(x => x.flowDir === 'in').reduce((a, x) => a + x.flow, 0);
    const totOut = filtered.filter(x => x.flowDir === 'out').reduce((a, x) => a + x.flow, 0);
    const showTotals = ACT_STATE.kind !== 'all' && ACT_STATE.kind !== 'produccion';
    const kindHint = ACT_STATE.kind === 'pagos' ? ' · Toca cualquiera para corregir o eliminar' : '';
    $('#actSum').innerHTML = `<b>${filtered.length}</b> ${filtered.length === 1 ? 'transacción' : 'transacciones'}${showTotals && totIn > 0 ? ` · <span class="in">+${fmtCur(totIn)}</span>` : ''}${showTotals && totOut > 0 ? ` · <span class="outq">-${fmtCur(totOut)}</span>` : ''}${kindHint}`;

    if (!shown.length) {
      $('#actList').innerHTML = `<div class="card"><p class="mut" style="margin:0">No hay transacciones en este período o filtro.${ACT_STATE.period === 'hoy' ? ' Prueba con <b>7 días</b> o <b>Todo</b>.' : ''}</p></div>`;
      $('#actMoreW').classList.add('hidden');
      return;
    }

    let html = '', lastDay = '';
    shown.forEach(t => {
      if (t.day !== lastDay) {
        lastDay = t.day;
        html += `<div class="act-day">${esc(dayHeading(t.day))}</div>`;
      }
      html += `<button type="button" class="item act-item" data-actuid="${esc(t.uid)}">
        <span style="flex:1;min-width:0">
          <span class="row0" style="gap:.38rem;flex-wrap:wrap;margin-bottom:.15rem">
            <span class="act-badge ${t.badgeCls}">${esc(t.badge)}</span>
            ${t.time ? `<small class="mut" style="margin:0;font-size:.74rem">${esc(t.time)}</small>` : ''}
            ${t.statusTag ? `<span class="badge ${t.statusCls}" style="font-size:.66rem;padding:.08rem .4rem">${esc(t.statusTag)}</span>` : ''}
          </span>
          <b style="display:block;font-size:.93rem;line-height:1.25">${esc(t.title)}</b>
          ${t.sub ? `<small style="display:block;color:var(--mut);margin-top:.08rem">${esc(t.sub)}</small>` : ''}
        </span>
        <span class="n" style="flex:none">
          <b class="${t.amtCls}" style="font-size:.95rem">${t.amtTxt}</b>
          ${t.amtSub ? `<small class="mut" style="display:block;font-size:.74rem">${esc(t.amtSub)}</small>` : ''}
        </span>
      </button>`;
    });
    $('#actList').innerHTML = html;
    $('#actMoreW').classList.toggle('hidden', filtered.length <= ACT_STATE.limit);
  };

  draw();
  $('#actQ').oninput = (e) => { ACT_STATE.q = e.target.value; ACT_STATE.limit = 80; draw(); };
  $('#actPer').onclick = (e) => {
    const b = e.target.closest('[data-p]'); if (!b) return;
    ACT_STATE.period = b.dataset.p;
    ACT_STATE.limit = 80;
    document.querySelectorAll('#actPer button').forEach(x => x.classList.toggle('on', x === b));
    draw();
  };
  $('#actKind').onclick = (e) => {
    const b = e.target.closest('[data-k]'); if (!b) return;
    ACT_STATE.kind = b.dataset.k;
    ACT_STATE.limit = 80;
    document.querySelectorAll('#actKind button').forEach(x => x.classList.toggle('on', x === b));
    draw();
  };
  $('#actMoreBtn').onclick = () => { ACT_STATE.limit += 80; draw(); };
  $('#actList').onclick = (e) => {
    const b = e.target.closest('[data-actuid]');
    if (!b) return;
    const item = txByUid[b.dataset.actuid];
    if (item && typeof item.open === 'function') run(() => item.open());
  };
}
