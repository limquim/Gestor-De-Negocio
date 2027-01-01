// Gestión: ajuste masivo de inventario valorado + historial propio, reposición sugerida y respaldo
const AJ = {
  sub: 'nuevo',    // 'individual' | 'nuevo' | 'historial'
  prePid: null,
  editBatch: null,
  mode: 'conteo',
  vals: {},
  costs: {},
  cat: 'all',
  q: '',
  onlyMod: false,
  fin: 'none',
  reason: '',
  note: '',
  acc: '',
  etype: '',
  hMode: 'all',
  hQ: ''
};

// ---------- Ajuste masivo de inventario: panel práctico + historial propio ----------
const AJMODE = {
  conteo: ['Conteo real', 'Real', 'Escribe la cantidad real que contaste. Las diferencias salen o entran al costo actual del producto.'],
  ingreso: ['Ingreso', 'Entra', 'Escribe cuánto entra de cada producto y coloca su costo unitario (se recalculará el costo promedio).'],
  salida: ['Salida', 'Sale', 'Escribe cuánto sale de cada producto. La salida se registra automáticamente con el costo actual que tiene cada producto.']
};
const AJREASON = {
  conteo: ['Conteo físico', 'Carga inicial', 'Auditoría de bodega'],
  ingreso: ['Ingreso de mercancía', 'Donación o muestra recibida', 'Corrección de error', 'Devolución interna'],
  salida: ['Merma o pérdida', 'Vencido o dañado', 'Uso interno', 'Muestra o regalo', 'Corrección de error']
};

function resetAjEditState() {
  AJ.editBatch = null;
  AJ.vals = {};
  AJ.costs = {};
  AJ.note = '';
  AJ.onlyMod = false;
  AJ.fin = 'none';
}

function startEditAdjustment(batch, rows, forceMass = false) {
  if (!batch || batch.status === 'anulado') return;
  const items = Array.isArray(batch.items) ? batch.items : [];
  AJ.editBatch = batch;

  if (!forceMass && items.length === 1) {
    AJ.sub = 'individual';
    render();
    return;
  }

  // Precargar modo masivo con los valores exactos del ajuste
  const m = AJMODE[batch.mode] ? batch.mode : 'conteo';
  AJ.sub = 'nuevo';
  AJ.mode = m;
  AJ.fin = batch.fin_effect || 'none';
  AJ.acc = batch.account_id ? String(batch.account_id) : '';
  AJ.etype = batch.expense_type_id ? String(batch.expense_type_id) : '';
  AJ.q = '';
  AJ.cat = 'all';
  AJ.onlyMod = true;
  AJ.vals = {};
  AJ.costs = {};

  // Separar "Motivo: nota" si coincide con los motivos predefinidos
  const rawNote = String(batch.note || '').trim();
  const rs = AJREASON[m] || [];
  const matchedReason = rs.find(x => rawNote === x || rawNote.startsWith(x + ':'));
  if (matchedReason) {
    AJ.reason = matchedReason;
    AJ.note = rawNote.length > matchedReason.length ? rawNote.slice(matchedReason.length + 1).trim() : '';
  } else {
    AJ.reason = (batch.reason === 'merma' && rs.includes('Merma o pérdida')) ? 'Merma o pérdida' : (rs[0] || '');
    AJ.note = rawNote;
  }

  const rowMap = new Map((rows || []).map(r => [Number(r.product_id), r]));
  items.forEach(it => {
    const pid = Number(it.product_id);
    if (!pid) return;
    const oldDelta = Number(it.delta || 0);
    const curRow = rowMap.get(pid);
    if (m === 'conteo') {
      // baseStock + oldDelta === curStock actual (o new_stock si el producto ya no está en rows)
      const val = curRow ? Math.max(0, Number(curRow.stock || 0)) : Math.max(0, Number(it.new_stock || 0));
      AJ.vals[pid] = String(Math.round(val * 1000) / 1000);
    } else {
      AJ.vals[pid] = String(Math.round(Math.abs(oldDelta) * 1000) / 1000);
    }
    if (m === 'ingreso' && it.unit_cost_usd != null) {
      AJ.costs[pid] = String(Number(it.unit_cost_usd));
    }
  });
  render();
}

async function viewAjusteMasivo() {
  const isHist = AJ.sub === 'historial';
  const isIndiv = AJ.sub === 'individual';
  const [rawRows, types, accs, histBatches, legacyMoves, untrSet] = await Promise.all([
    q(db.from('stock_actual').select('product_id,sku,name,category_id,category,unit,stock,avg_cost_usd,units_per_pack,pack_name').order('name')),
    q(db.from('expense_types').select('id,name').eq('active', true).order('name')),
    loadActiveAccounts(),
    db.from('inventory_adjustments').select('*').order('id', {ascending: false}).limit(80).then(r => r.error ? [] : (r.data || [])),
    isHist
      ? q(db.from('inventory_movements').select('id,movement_type,quantity,unit_cost_usd,ref_type,ref_id,notes,created_at,products(name,unit)').in('movement_type', ['ajuste', 'merma']).order('id', {ascending: false}).limit(60))
      : Promise.resolve([]),
    typeof getUntrackedIds === 'function' ? getUntrackedIds() : Promise.resolve(new Set())
  ]);
  const rows = rawRows.filter(x => !untrSet.has(Number(x.product_id)));
  const activeCount = histBatches.filter(b => b.status !== 'anulado').length;

  // Refrescar referencia del ajuste en edición si existe
  if (AJ.editBatch) {
    const fresh = histBatches.find(b => Number(b.id) === Number(AJ.editBatch.id));
    if (!fresh || fresh.status === 'anulado') AJ.editBatch = null;
    else AJ.editBatch = fresh;
  }

  const tabBar = `<div class="chips" id="ajSubTabs" style="margin:0 0 .8rem">
    <button type="button" data-ajsub="individual" class="${isIndiv ? 'on' : ''}">Movimiento rápido</button>
    <button type="button" data-ajsub="nuevo" class="${!isHist && !isIndiv ? 'on' : ''}">Ajuste masivo</button>
    <button type="button" data-ajsub="historial" class="${isHist ? 'on' : ''}">Historial (${activeCount})</button>
  </div>`;

  if (isHist) {
    renderAjusteHistorial(tabBar, histBatches, legacyMoves, accs, types, rows);
    return;
  }
  if (isIndiv) {
    renderAjusteIndividual(tabBar, rows, types, accs);
    return;
  }

  const editB = AJ.editBatch;
  const editIdLbl = editB ? (Number(editB.id) < 0 ? 'LOC-' + Math.abs(editB.id) : '#' + editB.id) : '';
  const oldDeltaByPid = {};
  if (editB && Array.isArray(editB.items)) {
    editB.items.forEach(it => {
      const pid = Number(it.product_id);
      if (pid) oldDeltaByPid[pid] = (oldDeltaByPid[pid] || 0) + Number(it.delta || 0);
    });
  }
  const baseStockOf = (r) => Math.round((Number(r.stock || 0) - (oldDeltaByPid[Number(r.product_id)] || 0)) * 1000) / 1000;

  const cats = [...new Map(rows.filter(x => x.category_id).map(x => [String(x.category_id), x.category])).entries()], m = AJ.mode, rs = AJREASON[m];
  if (!rs.includes(AJ.reason)) AJ.reason = rs[0];
  const finOpts = m === 'ingreso'
    ? {none: 'No afecta las finanzas', pago: 'Sí: lo pagué desde una cuenta'}
    : {none: 'No afecta las finanzas', gasto: 'Sí: registrar como pérdida (gasto) por su costo'};
  if (!finOpts[AJ.fin]) AJ.fin = 'none';
  if (!AJ.etype) AJ.etype = String(types.find(t => t.name === 'Pérdida de inventario')?.id || '');
  if (!AJ.acc && accs[0]) AJ.acc = String(accs[0].id);

  const delta = (r) => {
    const v = AJ.vals[r.product_id];
    if (v === undefined || v === '') return 0;
    const n = num(v);
    return m === 'conteo' ? Math.round((n - baseStockOf(r)) * 1000) / 1000 : m === 'ingreso' ? n : -n;
  };
  const unitCostOf = (r) => {
    if (m !== 'ingreso') return +r.avg_cost_usd || 0;
    const c = AJ.costs[r.product_id];
    return c !== undefined && c !== '' ? Math.max(0, num(c)) : (+r.avg_cost_usd || 0);
  };
  const pend = () => rows.filter(r => Math.abs(delta(r)) > 0.0004);
  const visibleRows = () => {
    const t = typeof normTxt === 'function' ? normTxt(AJ.q.trim()) : AJ.q.trim().toLowerCase();
    return rows.filter(r => {
      if (AJ.onlyMod && Math.abs(delta(r)) < 0.0004) return false;
      if (AJ.cat !== 'all' && String(r.category_id) !== AJ.cat) return false;
      const hay = `${r.name} ${r.sku || ''} ${r.category || ''}`;
      return !t || (typeof normTxt === 'function' ? normTxt(hay) : hay.toLowerCase()).includes(t);
    });
  };

  $('#view').innerHTML = `${tabBar}
    ${editB ? `<div class="card title-row" style="border-left:4px solid var(--pri);padding:.75rem .95rem">
      <span><b>Corrigiendo ajuste ${editIdLbl}</b><small class="mut" style="display:block">Al guardar se reemplazan sus movimientos y se recalculan stock, costos y saldos.</small></span>
      <button type="button" class="lnk" id="ajCancelEdit" data-nodelay="1">Cancelar</button>
    </div>` : ''}
    <div class="card stack">
      <div class="title-row">
        <h2>${editB ? `Editar ajuste ${editIdLbl}` : 'Ajuste masivo'}</h2>
        <div class="chips" id="ajM">${Object.entries(AJMODE).map(([k, v]) => `<button type="button" data-m="${k}" class="${k === m ? 'on' : ''}">${v[0]}</button>`).join('')}</div>
      </div>
      <p class="mut" style="margin:0">${AJMODE[m][2]}</p>
      <div class="grid">
        <label>Motivo<select id="ajR">${rs.map(x => `<option ${x === AJ.reason ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
        <label>Nota / referencia<input id="ajN" value="${esc(AJ.note)}" placeholder="Ej: conteo de bodega, cierre semanal"></label>
      </div>
      <div class="grid">
        <label>¿Afecta financieramente?<select id="ajF">${Object.entries(finOpts).map(([k, v]) => `<option value="${k}" ${k === AJ.fin ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        ${AJ.fin === 'gasto' ? `<label>Tipo de gasto<select id="ajT">${types.map(t => `<option value="${t.id}" ${String(t.id) === AJ.etype ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>` : ''}
        ${AJ.fin === 'pago' ? `<label>Pagado desde<select id="ajA">${acctOpts(accs, AJ.acc)}</select></label>` : ''}
      </div>
      ${AJ.fin === 'pago' ? '<small id="ajAccBal" style="display:block;margin-top:-.45rem"></small>' : ''}
    </div>

    <div class="stats" id="ajStats"></div>

    <div class="card stack">
      <div class="scan-row">
        <input id="ajQ" type="search" placeholder="Buscar producto o escanear para sumar +1" value="${esc(AJ.q)}">
        <button type="button" class="icon-btn scan-btn" id="ajScan" title="Escanear código de barras (suma +1)" aria-label="Escanear código de barras">${SCAN_ICO}</button>
      </div>
      <div class="chips" id="ajC"><button type="button" data-c="all" class="${AJ.cat === 'all' ? 'on' : ''}">Todos</button>${cats.map(([id, n]) => `<button type="button" data-c="${id}" class="${AJ.cat === id ? 'on' : ''}">${esc(n)}</button>`).join('')}</div>
      <div class="title-row" style="gap:.5rem">
        <label class="chk"><input type="checkbox" id="ajOnly" ${AJ.onlyMod ? 'checked' : ''}> <span id="ajOnlyLbl">Solo modificados</span></label>
        <div class="row0" style="gap:.4rem">
          ${m === 'conteo' ? '<button type="button" class="lnk" id="ajFillSys" style="font-size:.82rem">Copiar stock actual</button>' : ''}
          <button type="button" class="lnk bad" id="ajClear" style="font-size:.82rem">Limpiar cambios</button>
        </div>
      </div>
      <div class="list" id="ajL"></div>
    </div>

    <div class="card stack aj-footer">
      <div id="ajS"></div>
      <div class="row" style="margin:0">
        <button type="button" class="btn" id="ajGo">${editB ? 'Guardar corrección' : 'Aplicar'}</button>
        <button type="button" class="btn ghost" id="ajClear2">${editB ? 'Cancelar' : 'Limpiar'}</button>
      </div>
    </div>`;

  const upd = () => {
    document.querySelectorAll('#ajL .item').forEach(l => {
      const r = rows.find(x => String(x.product_id) === l.dataset.pid);
      if (!r) return;
      const d = delta(r), df = l.querySelector('.df');
      l.classList.toggle('aj-in', d > 0.0004);
      l.classList.toggle('aj-out', d < -0.0004);
      if (!df) return;
      if (Math.abs(d) < 0.0004) { df.textContent = ''; df.className = 'df'; return; }
      const uc = unitCostOf(r), valUsd = Math.abs(d) * uc;
      df.className = 'df ' + (d > 0 ? 'in' : 'outq');
      if (d > 0 && m === 'ingreso') {
        const st0 = Math.max(baseStockOf(r), 0), c0 = +r.avg_cost_usd || 0;
        const newAvg = (st0 + d) > 0 ? ((st0 * c0) + (d * uc)) / (st0 + d) : uc;
        df.textContent = `+${qty(d)} a ${fmtCur(uc, 4)} = ${fmtCur(valUsd)} (nuevo prom: ${fmt(newAvg, 4)})`;
      } else {
        df.textContent = `${d > 0 ? '+' : '-'}${qty(Math.abs(d))} ${r.unit} · costo ${fmtCur(uc, 4)} · valor ${fmtCur(valUsd)}`;
      }
    });

    const P = pend(), ent = P.filter(r => delta(r) > 0), sal = P.filter(r => delta(r) < 0);
    const val = (a) => a.reduce((s, r) => s + Math.abs(delta(r)) * unitCostOf(r), 0);
    const inUsd = val(ent), outUsd = val(sal);

    $('#ajStats').innerHTML = `
      <div class="stat"><span>Modificados</span><b>${P.length}</b><span>de ${rows.length} productos</span></div>
      ${ent.length || m === 'ingreso' ? `<div class="stat"><span>Entradas</span><b class="pos">+${fmtCur(inUsd)}</b><span>${ent.length} prod.${S.rate ? ' · ' + fmt(inUsd * S.rate) + ' Bs' : ''}</span></div>` : ''}
      ${sal.length || m === 'salida' ? `<div class="stat bad"><span>Salidas</span><b>-${fmtCur(outUsd)}</b><span>${sal.length} prod.${S.rate ? ' · ' + fmt(outUsd * S.rate) + ' Bs' : ''}</span></div>` : ''}`;

    if ($('#ajOnlyLbl')) $('#ajOnlyLbl').textContent = `Solo modificados (${P.length})`;

    $('#ajS').innerHTML = P.length
      ? `${ent.length ? `Entran <b>${ent.length}</b> productos por <b class="pos">${fmtCur(inUsd)}</b>.<br>` : ''}${sal.length ? `Salen <b>${sal.length}</b> productos por <b class="neg">${fmtCur(outUsd)}</b> (al costo actual).${AJ.fin === 'gasto' ? ' <b>Se registrará como gasto.</b>' : ''}<br>` : ''}${AJ.fin === 'pago' && ent.length ? `Se descontarán <b>${fmtCur(inUsd)}</b> de la cuenta elegida.` : ''}`
      : '<span class="mut">Aún no hay cambios. Escribe cantidades o usa los botones - / + o el escáner.</span>';

    if ($('#ajAccBal') && AJ.fin === 'pago') {
      const a = accs.find(x => String(x.id) === AJ.acc);
      $('#ajAccBal').innerHTML = accBalanceLine(a, a?.currency === 'VES' ? inUsd * (S.rate || 0) : inUsd, true);
    }
    $('#ajGo').textContent = editB ? `Guardar corrección (${P.length})` : `Aplicar ajuste (${P.length})`;
  };

  const draw = () => {
    const list = visibleRows();
    $('#ajL').innerHTML = list.map(r => {
      const curCost = +r.avg_cost_usd || 0;
      const baseSt = baseStockOf(r);
      const oldD = oldDeltaByPid[Number(r.product_id)] || 0;
      const costVal = AJ.costs[r.product_id] !== undefined ? AJ.costs[r.product_id] : (curCost > 0 ? curCost : '');
      const valStr = AJ.vals[r.product_id] ?? '';
      const quickBtn = m === 'salida' && baseSt > 0
        ? `<button type="button" class="aj-qbtn" data-all="${r.product_id}" title="Sacar todo el stock">Todo</button>`
        : m === 'conteo'
          ? `<button type="button" class="aj-qbtn" data-zero="${r.product_id}" title="Marcar en 0">0</button>`
          : '';
      const stInfo = (editB && Math.abs(oldD) > 0.0004)
        ? `Sin este ajuste: <b>${qty(baseSt)} ${esc(r.unit)}</b> (hoy: ${qty(r.stock)}) | costo ${fmtCur(curCost, 4)}`
        : `Sistema: <b>${qty(r.stock)} ${esc(r.unit)}</b> | costo ${fmtCur(curCost, 4)}`;
      return `<div class="item aj-row" data-pid="${r.product_id}">
        <span style="flex:1;min-width:140px">
          <b>${esc(r.name)}</b>
          <small>${r.sku ? esc(r.sku) + ' | ' : ''}${stInfo}</small>
          <small class="df"></small>
        </span>
        <div class="aj-ctrls">
          ${m === 'ingreso' ? `<label style="width:6.2rem;margin:0">Costo ${esc(curLabel())}<input data-cost="${r.product_id}" type="number" step="0.0001" min="0" value="${costVal}"></label>` : ''}
          <div class="aj-step-wrap">
            <label style="margin:0">${AJMODE[m][1]}
              <div class="aj-step">
                <button type="button" class="aj-sb" data-dec="${r.product_id}" aria-label="Restar 1">&minus;</button>
                <input data-c="${r.product_id}" type="number" step="0.001" min="0" value="${valStr}" placeholder="${m === 'conteo' ? qty(baseSt) : '0'}">
                <button type="button" class="aj-sb" data-inc="${r.product_id}" aria-label="Sumar 1">+</button>
              </div>
            </label>
            ${quickBtn}
          </div>
        </div>
      </div>`;
    }).join('') || `<p class="mut">${AJ.onlyMod ? 'Aún no has modificado ningún producto.' : 'No hay productos con ese filtro.'}</p>`;
    upd();
  };
  draw();

  document.querySelectorAll('[data-ajsub]').forEach(b => {
    b.onclick = () => {
      if (AJ.editBatch && b.dataset.ajsub !== AJ.sub) resetAjEditState();
      AJ.sub = b.dataset.ajsub;
      render();
    };
  });
  const cancelEdit = () => {
    resetAjEditState();
    AJ.sub = 'historial';
    render();
  };
  if ($('#ajCancelEdit')) $('#ajCancelEdit').onclick = cancelEdit;

  $('#ajM').onclick = (e) => {
    const b = e.target.closest('button');
    if (b) { AJ.mode = b.dataset.m; AJ.vals = {}; AJ.costs = {}; AJ.fin = 'none'; AJ.onlyMod = false; render(); }
  };
  $('#ajR').onchange = (e) => { AJ.reason = e.target.value; };
  $('#ajN').oninput = (e) => { AJ.note = e.target.value; };
  $('#ajF').onchange = (e) => { AJ.fin = e.target.value; render(); };
  if ($('#ajT')) $('#ajT').onchange = (e) => { AJ.etype = e.target.value; };
  if ($('#ajA')) $('#ajA').onchange = (e) => { AJ.acc = e.target.value; upd(); };
  $('#ajOnly').onchange = (e) => { AJ.onlyMod = e.target.checked; draw(); };

  const clearAll = () => {
    if (!Object.keys(AJ.vals).length) return;
    if (!confirm('¿Borrar todas las cantidades escritas?')) return;
    AJ.vals = {}; AJ.costs = {}; AJ.onlyMod = false;
    $('#ajOnly').checked = false;
    draw();
  };
  $('#ajClear').onclick = clearAll;
  $('#ajClear2').onclick = editB ? cancelEdit : clearAll;
  if ($('#ajFillSys')) {
    $('#ajFillSys').onclick = () => {
      visibleRows().forEach(r => { if (AJ.vals[r.product_id] === undefined || AJ.vals[r.product_id] === '') AJ.vals[r.product_id] = String(Math.max(0, baseStockOf(r))); });
      draw();
      toast('Cantidades rellenadas con el stock base');
    };
  }

  $('#ajL').addEventListener('input', (e) => {
    const id = e.target.dataset.c, cid = e.target.dataset.cost;
    if (id) { AJ.vals[id] = e.target.value; upd(); }
    if (cid) { AJ.costs[cid] = e.target.value; upd(); }
  });
  $('#ajL').addEventListener('click', (e) => {
    const inc = e.target.closest('[data-inc]'), dec = e.target.closest('[data-dec]'), all = e.target.closest('[data-all]'), zr = e.target.closest('[data-zero]');
    const pid = inc?.dataset.inc || dec?.dataset.dec || all?.dataset.all || zr?.dataset.zero;
    if (!pid) return;
    const r = rows.find(x => String(x.product_id) === String(pid));
    if (!r) return;
    const baseSt = baseStockOf(r);
    const base = AJ.vals[pid] !== undefined && AJ.vals[pid] !== '' ? num(AJ.vals[pid]) : (m === 'conteo' ? Math.max(0, baseSt) : 0);
    let next = base;
    if (inc) next = Math.round((base + 1) * 1000) / 1000;
    else if (dec) next = Math.max(0, Math.round((base - 1) * 1000) / 1000);
    else if (all) next = Math.max(0, baseSt);
    else if (zr) next = 0;
    AJ.vals[pid] = String(next);
    const inp = document.querySelector(`#ajL input[data-c="${pid}"]`);
    if (inp) inp.value = String(next);
    upd();
  });

  $('#ajQ').oninput = (e) => { AJ.q = e.target.value; draw(); };
  const bumpAdjByCode = (code) => {
    const r = findBySku(rows, code);
    if (!r) return {ok: false, msg: 'Código no encontrado: ' + code};
    const curVal = AJ.vals[r.product_id] !== undefined && AJ.vals[r.product_id] !== '' ? num(AJ.vals[r.product_id]) : 0;
    const nextVal = Math.round((curVal + 1) * 1000) / 1000;
    AJ.vals[r.product_id] = String(nextVal);
    draw();
    return {ok: true, msg: `${r.name}: ${AJMODE[m][1]} = ${qty(nextVal)} ${r.unit}`};
  };
  $('#ajScan').onclick = () => openScanner({
    title: `Escanear (${AJMODE[m][0]} +1)`,
    continuous: true,
    allowContinuous: true,
    onCode: bumpAdjByCode
  });
  bindEnterSku($('#ajQ'), (code) => {
    const res = bumpAdjByCode(code);
    if (res.ok) { scanBeep(true); toast(res.msg); AJ.q = ''; $('#ajQ').value = ''; draw(); return true; }
    return false;
  });
  $('#ajC').onclick = (e) => { const b = e.target.closest('button'); if (b) { AJ.cat = b.dataset.c; document.querySelectorAll('#ajC button').forEach(x => x.classList.toggle('on', x === b)); draw(); } };

  $('#ajGo').onclick = () => run(async () => {
    const it = pend().map(r => ({
      product_id: r.product_id,
      qty: m === 'conteo' ? num(AJ.vals[r.product_id]) : Math.abs(delta(r)),
      unit_cost_usd: m === 'ingreso' ? unitCostOf(r) : (+r.avg_cost_usd || 0)
    }));
    if (!it.length) throw new Error(editB ? 'Debe quedar al menos un producto con cambio efectivo. Si quieres deshacer todo el ajuste, usa "Anular ajuste" en el historial.' : 'No hay cambios que aplicar');
    const confirmMsg = editB
      ? `¿Guardar la corrección del ajuste ${editIdLbl} (${it.length} ${it.length === 1 ? 'producto' : 'productos'})? Se recalcularán stock, costos y saldos.`
      : `Se aplicarán cambios a ${it.length} productos${AJ.fin !== 'none' ? ' con efecto financiero' : ''}. ¿Continuar?`;
    if (!confirm(confirmMsg)) return;
    const touchedIn = (m === 'ingreso' || editB?.mode === 'ingreso')
      ? [...new Set([...it.map(x => Number(x.product_id)), ...((editB?.items || []).map(x => Number(x.product_id)))].filter(Boolean))]
      : [];
    const beforeCosts = (touchedIn.length && typeof snapshotProductCosts === 'function') ? await snapshotProductCosts() : null;
    const payload = {
      p_items: it, p_mode: m,
      p_reason: AJ.reason === 'Merma o pérdida' || AJ.reason === 'Vencido o dañado' ? 'merma' : 'otro',
      p_note: AJ.reason + (AJ.note ? ': ' + AJ.note : ''),
      p_fin: AJ.fin,
      p_account_id: AJ.fin === 'pago' ? +AJ.acc : null,
      p_expense_type_id: AJ.fin === 'gasto' ? +AJ.etype || null : null
    };
    const res = editB
      ? await q(db.rpc('actualizar_ajuste_inventario', {p_id: editB.id, ...payload}))
      : await q(db.rpc('ajuste_masivo2', payload));
    const wasEditLbl = editIdLbl;
    resetAjEditState();
    toast(wasEditLbl
      ? `Ajuste ${wasEditLbl} actualizado (${res.n} ${res.n === 1 ? 'producto' : 'productos'}). Stock, costos y saldos recalculados.`
      : `${res.n} productos ajustados${+res.perdida_usd && AJ.fin === 'gasto' ? ' | pérdida registrada: ' + fmtCur(res.perdida_usd) : ''}`);
    AJ.sub = 'historial';
    render();
    if (beforeCosts && touchedIn.length && typeof checkPurchaseCostImpact === 'function') {
      await checkPurchaseCostImpact(beforeCosts, touchedIn, {title: wasEditLbl ? `Corrección ajuste ${wasEditLbl}` : 'Ajuste de ingreso'});
    }
  });
}

function renderAjusteIndividual(tabBar, rows, types, accs) {
  const editB = AJ.editBatch && AJ.editBatch.status !== 'anulado' ? AJ.editBatch : null;
  const editItem = (editB && Array.isArray(editB.items) && editB.items.length === 1) ? editB.items[0] : null;
  const isEdit = !!(editB && editItem);
  const editIdLbl = isEdit ? (Number(editB.id) < 0 ? 'LOC-' + Math.abs(editB.id) : '#' + editB.id) : '';
  const preId = isEdit ? String(editItem.product_id) : (AJ.prePid ? String(AJ.prePid) : '');
  AJ.prePid = null;

  const initKind = isEdit
    ? (editB.mode === 'ingreso' ? 'in' : editB.mode === 'conteo' ? 'count' : editB.reason === 'merma' ? 'merma' : 'out')
    : 'in';
  const defLossType = String((isEdit && editB.expense_type_id) ? editB.expense_type_id : (types.find(t => t.name === 'Pérdida de inventario')?.id || types[0]?.id || ''));
  const defAccId = (isEdit && editB.account_id) ? String(editB.account_id) : (accs[0] ? String(accs[0].id) : '');

  $('#view').innerHTML = `${tabBar}
    ${isEdit ? `<div class="card title-row" style="border-left:4px solid var(--pri);padding:.75rem .95rem">
      <span><b>Corrigiendo ajuste ${editIdLbl}</b><small class="mut" style="display:block">Al guardar se actualiza el movimiento original sin crear duplicados.</small></span>
      <div class="row0" style="gap:.45rem">
        <button type="button" class="lnk" id="mToMass" data-nodelay="1" style="font-size:.82rem">Añadir más productos</button>
        <button type="button" class="lnk" id="mCancelEdit" data-nodelay="1">Cancelar</button>
      </div>
    </div>` : ''}
    <div class="card stack">
      <div>
        <h2 style="margin-bottom:.15rem">${isEdit ? `Editar ajuste ${editIdLbl}` : 'Movimiento rápido (1 producto)'}</h2>
        <small class="mut">${isEdit ? 'Corrige cantidad, tipo, costo, efecto financiero o nota de este ajuste.' : 'Registra una entrada, salida, merma o conteo físico puntual sin recorrer toda la lista.'}</small>
      </div>
      ${rows.length ? `<form id="mForm" class="stack">
        <div class="stack" style="gap:.3rem">
          <span style="font-size:.85rem;font-weight:600;color:var(--mut)">Producto</span>
          <input type="hidden" name="product_id" id="mProdId" value="">
          <div id="mProdPicker"></div>
        </div>
        <div class="grid">
          <label>Movimiento<select name="kind">
            <option value="in" ${initKind === 'in' ? 'selected' : ''}>Entrada / ajuste de ingreso</option>
            <option value="out" ${initKind === 'out' ? 'selected' : ''}>Salida o corrección</option>
            <option value="merma" ${initKind === 'merma' ? 'selected' : ''}>Merma o pérdida</option>
            <option value="count" ${initKind === 'count' ? 'selected' : ''}>Conteo físico (cantidad real)</option>
          </select></label>
          <label id="mModeW" class="hidden">Ingresar en<select name="qty_mode" id="mMode"><option value="unit">Unidades</option><option value="pack">Bultos / Cajas</option></select></label>
          <label id="mQtyLbl">Cantidad<input name="qty" type="number" step="0.001" min="0" required></label>
          <label id="mCostLbl">Costo unitario de entrada (${esc(curLabel())})<input name="unit_cost" id="mCost" type="number" step="0.0001" min="0" required></label>
        </div>
        <div class="grid">
          <label>¿Afecta financieramente?<select name="fin" id="mFin"></select></label>
          <label id="mFinTypeW" class="hidden">Tipo de gasto<select name="expense_type_id" id="mFinType">${types.map(t => `<option value="${t.id}" ${String(t.id) === defLossType ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
          <label id="mFinAccW" class="hidden">Pagado desde<select name="account_id" id="mFinAcc">${acctOpts(accs, defAccId)}</select></label>
        </div>
        <small id="mFinAccBal" class="hidden" style="display:block;margin-top:-.45rem"></small>
        <label style="margin:0">Nota (opcional)<input name="notes" value="${esc(isEdit ? (editB.note || '') : '')}" placeholder="Ej: derrame en bodega, muestra, conteo rápido"></label>
        <p class="mut" id="mValInfo" style="margin:0"></p>
        <small class="mut" id="mHint" style="display:block;line-height:1.35">En ingreso puedes indicar el costo unitario y se recalculará el costo promedio. En salida o conteo se aplica el costo actual del producto.</small>
        <div class="row" style="margin:0">
          <button class="btn" type="submit">${isEdit ? 'Guardar corrección' : 'Registrar movimiento'}</button>
          ${isEdit ? '<button type="button" class="btn ghost" id="mCancelBtn" data-nodelay="1">Cancelar</button>' : ''}
        </div>
      </form>` : '<p class="mut" style="margin:0">Primero crea productos con inventario en la pestaña Productos.</p>'}
    </div>`;

  document.querySelectorAll('[data-ajsub]').forEach(b => {
    b.onclick = () => {
      if (AJ.editBatch && b.dataset.ajsub !== AJ.sub) resetAjEditState();
      AJ.sub = b.dataset.ajsub;
      render();
    };
  });
  const cancelIndEdit = () => {
    resetAjEditState();
    AJ.sub = 'historial';
    render();
  };
  if ($('#mCancelEdit')) $('#mCancelEdit').onclick = cancelIndEdit;
  if ($('#mCancelBtn')) $('#mCancelBtn').onclick = cancelIndEdit;
  if ($('#mToMass') && isEdit) $('#mToMass').onclick = () => startEditAdjustment(editB, rows, true);

  const form = $('#mForm');
  if (!form) return;

  const baseStockOfProd = (p) => {
    if (!p) return 0;
    const oldD = (isEdit && Number(editItem.product_id) === Number(p.product_id)) ? Number(editItem.delta || 0) : 0;
    return Math.round((Number(p.stock || 0) - oldD) * 1000) / 1000;
  };

  const syncFinOpts = (forceVal = null) => {
    const kind = form.elements.kind.value;
    const finSel = $('#mFin');
    const prev = forceVal !== null ? forceVal : (finSel.value || 'none');
    const opts = kind === 'in'
      ? {none: 'No afecta las finanzas', pago: 'Sí: lo pagué desde una cuenta'}
      : {none: 'No afecta las finanzas', gasto: 'Sí: registrar como pérdida (gasto) por su costo'};
    finSel.innerHTML = Object.entries(opts).map(([k, v]) => `<option value="${k}" ${k === prev ? 'selected' : ''}>${v}</option>`).join('');
    if (!opts[finSel.value]) finSel.value = 'none';
    const fVal = finSel.value;
    $('#mFinTypeW').classList.toggle('hidden', fVal !== 'gasto');
    $('#mFinAccW').classList.toggle('hidden', fVal !== 'pago');
    $('#mFinAccBal').classList.toggle('hidden', fVal !== 'pago');
  };

  const syncMovUI = (resetCost = false) => {
    const pid = +form.elements.product_id.value;
    const kind = form.elements.kind.value;
    const p = rows.find(x => Number(x.product_id) === pid);
    if (!p) {
      if ($('#mModeW')) $('#mModeW').classList.add('hidden');
      if ($('#mValInfo')) $('#mValInfo').innerHTML = '<span class="mut">Busca y selecciona un producto arriba para ver su stock y costo actual.</span>';
      return;
    }
    const curCost = Number(p.avg_cost_usd || 0);
    const curStock = Number(p.stock || 0);
    const baseStock = baseStockOfProd(p);
    const sameEditProd = isEdit && Number(editItem.product_id) === pid;
    const costInp = $('#mCost');
    const costLbl = $('#mCostLbl');
    const modeW = $('#mModeW'), modeSel = $('#mMode'), qtyLbl = $('#mQtyLbl');
    const upk = (typeof hasMod === 'function' && hasMod('packs') && Number(p.units_per_pack) > 1) ? Number(p.units_per_pack) : 0;
    const pName = p.pack_name || 'bulto';

    if (modeW && modeSel) {
      if (upk > 1) {
        modeW.classList.remove('hidden');
        modeSel.options[0].textContent = `Unidades (${p.unit})`;
        modeSel.options[1].textContent = `${typeof packPlural === 'function' ? packPlural(pName, 2) : pName + 's'} (×${qty(upk)} ${p.unit})`;
      } else {
        modeW.classList.add('hidden');
        modeSel.value = 'unit';
      }
    }
    const usePack = upk > 1 && modeSel && modeSel.value === 'pack';
    const mult = usePack ? upk : 1;
    if (qtyLbl) qtyLbl.firstChild.textContent = usePack ? `Cantidad (${typeof packPlural === 'function' ? packPlural(pName, 2) : pName + 's'})` : `Cantidad (${p.unit})`;

    if (kind === 'in') {
      costLbl.firstChild.textContent = usePack ? `Costo por ${pName} (${curLabel()})` : `Costo unitario de entrada (${curLabel()})`;
      costInp.readOnly = false;
      costInp.disabled = false;
      if (resetCost || costInp.value === '') {
        const defUc = (sameEditProd && editB.mode === 'ingreso' && editItem.unit_cost_usd != null) ? Number(editItem.unit_cost_usd) : curCost;
        costInp.value = defUc > 0 ? Math.round(defUc * mult * 10000) / 10000 : 0;
      }
    } else {
      costLbl.firstChild.textContent = kind === 'count' ? `Costo actual del producto (${curLabel()})` : `Costo de salida (fijo actual ${curLabel()})`;
      costInp.value = curCost;
      costInp.readOnly = true;
      costInp.disabled = true;
    }

    const rawQ = +form.elements.qty.value || 0;
    const qv = Math.round(rawQ * mult * 1000) / 1000;
    const uc = kind === 'in' ? ((+costInp.value || 0) / mult) : curCost;
    const pkNote = usePack && rawQ > 0 ? ` (${qty(rawQ)} ${typeof packPlural === 'function' ? packPlural(pName, rawQ) : pName} = <b>${qty(qv)} ${esc(p.unit)}</b>)` : '';
    const stBaseNote = sameEditProd ? `Sin este ajuste: <b>${qty(baseStock)} ${esc(p.unit)}</b> (hoy: ${qty(curStock)})` : `Stock en sistema: <b>${qty(curStock)} ${esc(p.unit)}</b>`;
    let inTot = 0;
    if (kind === 'in') {
      inTot = qv * uc;
      const newAvg = (Math.max(baseStock, 0) + qv) > 0
        ? ((Math.max(baseStock, 0) * curCost) + (qv * uc)) / (Math.max(baseStock, 0) + qv)
        : uc;
      $('#mValInfo').innerHTML = qv > 0
        ? `Valor de entrada${pkNote}: <b>${fmtCur(inTot)}</b>${S.rate ? ' (' + fmt(inTot * S.rate) + ' Bs)' : ''} | Costo unit: <b>${fmtCur(uc, 4)}</b> | Stock final: <b>${qty(baseStock + qv)} ${esc(p.unit)}</b>${!sameEditProd ? ` | Nuevo prom: <b>${fmtCur(newAvg, 4)}</b>` : ''}`
        : `Costo actual: ${fmtCur(curCost, 4)} | ${stBaseNote}${upk > 1 && typeof packBreakdown === 'function' ? ' (' + esc(packBreakdown(curStock, upk, pName, p.unit)) + ')' : ''}`;
    } else if (kind === 'count') {
      const diff = Math.round((qv - baseStock) * 1000) / 1000;
      $('#mValInfo').innerHTML = `${stBaseNote}${pkNote} | Diferencia: <b>${diff >= 0 ? '+' : ''}${qty(diff)}</b> (${fmtCur(Math.abs(diff) * curCost)})`;
    } else {
      const tot = qv * curCost;
      $('#mValInfo').innerHTML = qv > 0
        ? `Salida${pkNote} al costo actual (${fmtCur(curCost, 4)}): <b>${fmtCur(tot)}</b>${S.rate ? ' (' + fmt(tot * S.rate) + ' Bs)' : ''} | Stock restante: <b>${qty(baseStock - qv)} ${esc(p.unit)}</b>`
        : `Sale al costo actual: <b>${fmtCur(curCost, 4)}</b> | ${stBaseNote}`;
    }
    if ($('#mFin').value === 'pago' && $('#mFinAccBal')) {
      const a = accs.find(x => String(x.id) === $('#mFinAcc').value);
      $('#mFinAccBal').innerHTML = accBalanceLine(a, a?.currency === 'VES' ? inTot * (S.rate || 0) : inTot, true);
    }
  };

  // Buscador compacto de productos + escáner
  const mountQuickMovePicker = () => {
    const wrapEl = $('#mProdPicker'), hid = $('#mProdId');
    if (!wrapEl || !hid) return {setSelected() {}};
    let openSearch = true;
    const findRow = (id) => id ? (rows.find(x => String(x.product_id) === String(id)) || null) : null;
    const subRow = (x) => [x.sku || '', `Stock: ${qty(x.stock)} ${x.unit || 'und'}`, Number(x.avg_cost_usd) > 0 ? `Costo: ${fmtCur(x.avg_cost_usd, 4)}` : ''].filter(Boolean).join(' · ');

    const setSelected = (id, opts = {}) => {
      const hit = findRow(id);
      hid.value = hit ? String(hit.product_id) : '';
      openSearch = !hit;
      paint();
      if ($('#mMode')) $('#mMode').value = 'unit';
      syncMovUI(true);
      if (hit && opts.focusQty) setTimeout(() => form.elements.qty?.focus(), 40);
    };

    const paintRes = (qStr = '') => {
      const resEl = wrapEl.querySelector('.fp-res');
      if (!resEl) return;
      const t = typeof normTxt === 'function' ? normTxt(qStr.trim()) : qStr.trim().toLowerCase();
      if (!t) { resEl.innerHTML = ''; return; }
      const hits = rows.filter(x => {
        const hay = `${x.name} ${x.sku || ''} ${x.category || ''}`;
        return (typeof normTxt === 'function' ? normTxt(hay) : hay.toLowerCase()).includes(t);
      });
      const shown = hits.slice(0, 6);
      if (!shown.length) {
        resEl.innerHTML = '<small class="mut" style="display:block;padding:.3rem .15rem">Sin productos con esa búsqueda.</small>';
        return;
      }
      resEl.innerHTML = shown.map(x => `<button type="button" class="item fp-opt" data-mpid="${x.product_id}">
          <span><b>${esc(x.name)}</b><small>${esc(subRow(x))}</small></span>
          <span class="mut">Elegir</span>
        </button>`).join('') + (hits.length > shown.length
        ? `<small class="mut" style="display:block;text-align:center;padding:.15rem 0">Hay ${hits.length - shown.length} más · escribe más letras</small>`
        : '');
    };

    const paint = () => {
      const sel = findRow(hid.value);
      if (sel && !openSearch) {
        wrapEl.innerHTML = `<div class="fp-sel">
          <div style="flex:1;min-width:130px">
            <b>${esc(sel.name)}</b>
            <small class="mut" style="display:block">${esc(subRow(sel))}</small>
          </div>
          <div class="row0" style="gap:.35rem;flex:none">
            <button type="button" class="btn ghost fp-chg" data-nodelay="1" style="min-height:36px;padding:.25rem .65rem;font-size:.82rem">Cambiar</button>
            <button type="button" class="btn ghost fp-clr" data-nodelay="1" title="Quitar selección" aria-label="Quitar producto" style="min-height:36px;min-width:36px;padding:.2rem .5rem">&times;</button>
          </div>
        </div>`;
        wrapEl.querySelector('.fp-chg').onclick = () => { openSearch = true; paint(); setTimeout(() => wrapEl.querySelector('.fp-q')?.focus(), 30); };
        wrapEl.querySelector('.fp-clr').onclick = () => setSelected('');
      } else {
        wrapEl.innerHTML = `<div class="fp-box stack" style="gap:.35rem">
          <div class="scan-row">
            <input type="search" class="fp-q" placeholder="Escribe nombre o código del producto..." autocomplete="off" style="flex:1;margin:0">
            <button type="button" class="icon-btn scan-btn fp-scan" title="Escanear código de barras" aria-label="Escanear código de barras">${SCAN_ICO}</button>
            ${sel ? '<button type="button" class="lnk fp-cancel" style="padding:0 .25rem;font-size:.82rem;white-space:nowrap">Cancelar</button>' : ''}
          </div>
          <div class="list fp-res" style="gap:.35rem"></div>
        </div>`;
        const qInp = wrapEl.querySelector('.fp-q');
        const cBtn = wrapEl.querySelector('.fp-cancel');
        const scBtn = wrapEl.querySelector('.fp-scan');
        qInp.oninput = (e) => paintRes(e.target.value);
        qInp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            const first = wrapEl.querySelector('[data-mpid]');
            if (first) setSelected(first.dataset.mpid, {focusQty: true});
          } else if (e.key === 'Escape' && sel) {
            e.preventDefault();
            openSearch = false;
            paint();
          }
        });
        if (scBtn) scBtn.onclick = () => openScanner({
          title: 'Buscar producto para ajustar',
          continuous: false,
          onCode: (code) => {
            const hit = findBySku(rows, code);
            if (!hit) return {ok: false, msg: 'Sin producto con código ' + code};
            setSelected(hit.product_id, {focusQty: true});
            return {ok: true, msg: `${hit.name} — Stock: ${qty(hit.stock)} ${hit.unit}`};
          }
        });
        if (cBtn) cBtn.onclick = () => { openSearch = false; paint(); };
        wrapEl.querySelector('.fp-res').onclick = (e) => {
          const b = e.target.closest('[data-mpid]');
          if (b) setSelected(b.dataset.mpid, {focusQty: true});
        };
      }
    };

    paint();
    return {setSelected};
  };

  const picker = mountQuickMovePicker();
  syncFinOpts(isEdit ? (editB.fin_effect || 'none') : null);
  if (preId) {
    picker.setSelected(preId, {focusQty: !isEdit});
    if (isEdit) {
      const p0 = rows.find(x => String(x.product_id) === preId);
      const preQty = initKind === 'count'
        ? Math.max(0, Number(p0 ? p0.stock : editItem.new_stock || 0))
        : Math.abs(Number(editItem.delta || 0));
      form.elements.qty.value = Math.round(preQty * 1000) / 1000;
      if (initKind === 'in' && editItem.unit_cost_usd != null) $('#mCost').value = Number(editItem.unit_cost_usd);
      syncMovUI(false);
    }
  } else {
    syncMovUI(true);
  }

  form.elements.kind.onchange = () => { syncFinOpts(); syncMovUI(true); };
  $('#mFin').onchange = () => { syncFinOpts(); syncMovUI(false); };
  $('#mFinAcc').onchange = () => syncMovUI(false);
  if ($('#mMode')) $('#mMode').onchange = () => syncMovUI(true);
  form.elements.qty.oninput = () => syncMovUI(false);
  $('#mCost').oninput = () => syncMovUI(false);

  form.onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(form), kind = f.get('kind'), rawN = +f.get('qty'), pid = +f.get('product_id');
    const p = rows.find(x => Number(x.product_id) === pid);
    if (!pid || !p) return toast('Busca y selecciona un producto primero', true);
    const upk = (typeof hasMod === 'function' && hasMod('packs') && Number(p?.units_per_pack) > 1) ? Number(p.units_per_pack) : 0;
    const usePack = upk > 1 && f.get('qty_mode') === 'pack';
    const mult = usePack ? upk : 1;
    const n = Math.round(rawN * mult * 1000) / 1000;
    run(async () => {
      if (kind !== 'count' && !(n > 0)) throw new Error('La cantidad debe ser mayor que cero');
      const baseStock = baseStockOfProd(p);
      const deltaVal = Math.round((kind === 'in' ? n : kind === 'count' ? n - baseStock : -n) * 1000) / 1000;
      if (Math.abs(deltaVal) < 0.0004) throw new Error(isEdit ? 'El conteo coincide con el stock sin este ajuste (diferencia 0). Si deseas eliminarlo, usa "Anular ajuste".' : 'El conteo coincide con el sistema: no hay nada que ajustar');
      const unitCost = kind === 'in'
        ? Math.max(0, Number($('#mCost').value || 0) / mult)
        : (Number(p.avg_cost_usd) || 0);
      const packTag = usePack ? `${qty(rawN)} ${typeof packPlural === 'function' ? packPlural(p.pack_name || 'bulto', rawN) : (p.pack_name || 'bulto')} × ${qty(upk)}` : '';
      const userNote = String(f.get('notes') || '').trim();
      const defLabel = kind === 'count' ? 'Conteo físico' : kind === 'merma' ? 'Merma o pérdida' : kind === 'in' ? 'Ingreso rápido' : 'Salida o corrección';
      const noteTxt = [userNote || defLabel, packTag].filter(Boolean).join(' · ');
      const finEffect = String($('#mFin').value || 'none');
      const modeMap = {in: 'ingreso', out: 'salida', merma: 'salida', count: 'conteo'};
      const touchedPids = (kind === 'in' || editB?.mode === 'ingreso')
        ? [...new Set([pid, ...(isEdit ? [Number(editItem.product_id)] : [])].filter(Boolean))]
        : [];
      const beforeCosts = (touchedPids.length && typeof snapshotProductCosts === 'function') ? await snapshotProductCosts() : null;

      const payload = {
        p_items: [{product_id: pid, qty: n, unit_cost_usd: Math.round(unitCost * 10000) / 10000}],
        p_mode: modeMap[kind] || 'conteo',
        p_reason: kind === 'merma' ? 'merma' : 'otro',
        p_note: noteTxt,
        p_fin: finEffect,
        p_account_id: finEffect === 'pago' ? +$('#mFinAcc').value : null,
        p_expense_type_id: finEffect === 'gasto' ? (+$('#mFinType').value || null) : null
      };

      if (isEdit) {
        await q(db.rpc('actualizar_ajuste_inventario', {p_id: editB.id, ...payload}));
        resetAjEditState();
        toast(`Ajuste ${editIdLbl} actualizado. Stock, costos y saldos recalculados.`);
        AJ.sub = 'historial';
      } else {
        await q(db.rpc('ajuste_masivo2', payload));
        toast(kind === 'count' ? 'Conteo aplicado: ajuste de ' + (deltaVal > 0 ? '+' : '') + qty(deltaVal) : 'Movimiento registrado');
      }
      render();
      if (beforeCosts && touchedPids.length && typeof checkPurchaseCostImpact === 'function') {
        await checkPurchaseCostImpact(beforeCosts, touchedPids, {title: isEdit ? `Corrección ajuste ${editIdLbl}` : 'Ingreso en inventario'});
      }
    });
  };
}

function renderAjusteHistorial(tabBar, batches, legacyMoves, accs, types, rows = []) {
  const MLAB = {conteo: 'Conteo real', ingreso: 'Ingreso', salida: 'Salida'};
  const accName = (id) => accs.find(a => String(a.id) === String(id))?.name || '';
  const typeName = (id) => types.find(t => String(t.id) === String(id))?.name || '';

  const activeBatches = batches.filter(b => b.status !== 'anulado');
  const totIn = activeBatches.reduce((s, b) => s + Number(b.in_usd || 0), 0);
  const totOut = activeBatches.reduce((s, b) => s + Number(b.out_usd || 0), 0);

  $('#view').innerHTML = `${tabBar}
    <div class="stats">
      <div class="stat"><span>Ajustes activos</span><b>${activeBatches.length}</b></div>
      <div class="stat"><span>Total entradas</span><b class="pos">+${fmtCur(totIn)}</b></div>
      <div class="stat bad"><span>Total salidas</span><b>-${fmtCur(totOut)}</b></div>
    </div>
    <div class="card stack">
      <input id="ajHQ" type="search" placeholder="Buscar por motivo, nota, usuario o producto..." value="${esc(AJ.hQ)}">
      <div class="chips" id="ajHM">
        <button type="button" data-m="all" class="${AJ.hMode === 'all' ? 'on' : ''}">Todos</button>
        <button type="button" data-m="conteo" class="${AJ.hMode === 'conteo' ? 'on' : ''}">Conteo</button>
        <button type="button" data-m="ingreso" class="${AJ.hMode === 'ingreso' ? 'on' : ''}">Ingresos</button>
        <button type="button" data-m="salida" class="${AJ.hMode === 'salida' ? 'on' : ''}">Salidas</button>
      </div>
      <div class="list" id="ajHL"></div>
    </div>
    ${legacyMoves.length ? `<details class="card"><summary>Movimientos individuales de ajuste y merma (${legacyMoves.length} recientes)</summary>
      <div class="scroll"><table><thead><tr><th>Fecha</th><th>Producto</th><th>Tipo</th><th class="n">Cant.</th><th class="n">Costo ${esc(curLabel())}</th><th>Nota</th></tr></thead><tbody>
        ${legacyMoves.map(m => `<tr><td>${fdate(m.created_at)}</td><td>${esc(m.products?.name)}</td><td>${MOV[m.movement_type] || m.movement_type}</td>
          <td class="n ${m.quantity > 0 ? 'in' : 'outq'}">${m.quantity > 0 ? '+' : ''}${qty(m.quantity)} ${esc(m.products?.unit || '')}</td>
          <td class="n">${m.unit_cost_usd != null ? fmt(m.unit_cost_usd, 4) : '-'}</td><td>${esc(m.notes)}</td></tr>`).join('')}
      </tbody></table></div></details>` : ''}`;

  const drawH = () => {
    const t = typeof normTxt === 'function' ? normTxt(AJ.hQ.trim()) : AJ.hQ.trim().toLowerCase();
    const list = batches.filter(b => {
      if (AJ.hMode !== 'all' && b.mode !== AJ.hMode) return false;
      if (!t) return true;
      const itemNames = Array.isArray(b.items) ? b.items.map(i => (i.name || '') + ' ' + (i.sku || '')).join(' ') : '';
      const hay = `${b.note || ''} ${b.reason || ''} ${b.created_by || ''} ${itemNames}`;
      return (typeof normTxt === 'function' ? normTxt(hay) : hay.toLowerCase()).includes(t);
    });
    $('#ajHL').innerHTML = list.map(b => {
      const idLbl = Number(b.id) < 0 ? 'LOC-' + Math.abs(b.id) : '#' + b.id;
      const isVoid = b.status === 'anulado';
      const finTxt = b.fin_effect === 'gasto' ? ' · Gasto' : b.fin_effect === 'pago' ? ' · Pagado' : '';
      const stTag = isVoid
        ? ' <span class="badge out" style="font-size:.66rem;vertical-align:middle">Anulado</span>'
        : (b.updated_at ? ' <span class="badge" style="font-size:.66rem;vertical-align:middle">Editado</span>' : '');
      return `<button class="item" data-bid="${b.id}" style="${isVoid ? 'opacity:.65' : ''}">
        <span style="flex:1">
          <b style="${isVoid ? 'text-decoration:line-through' : ''}">${idLbl} · ${esc(MLAB[b.mode] || b.mode)} (${b.items_count} ${b.items_count === 1 ? 'producto' : 'productos'})</b>${stTag}
          <small>${fdate(b.created_at)} · ${esc(b.created_by || 'Usuario')}${finTxt}</small>
          ${b.note ? `<small style="display:block">${esc(b.note)}</small>` : ''}
        </span>
        <span class="n">
          ${+b.in_usd > 0 ? `<b class="${isVoid ? 'mut' : 'pos'}">+${fmtCur(b.in_usd)}</b>` : ''}
          ${+b.out_usd > 0 ? `<b class="${isVoid ? 'mut' : 'neg'}">-${fmtCur(b.out_usd)}</b>` : ''}
          ${!(+b.in_usd > 0) && !(+b.out_usd > 0) ? `<small class="mut">${fmtCur(0)}</small>` : ''}
        </span>
      </button>`;
    }).join('') || '<p class="mut">Aún no hay ajustes en el historial. Al registrar un movimiento o ajuste masivo aparecerá aquí con todo su detalle.</p>';
  };
  drawH();

  document.querySelectorAll('[data-ajsub]').forEach(b => {
    b.onclick = () => { AJ.sub = b.dataset.ajsub; render(); };
  });
  $('#ajHQ').oninput = (e) => { AJ.hQ = e.target.value; drawH(); };
  $('#ajHM').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    AJ.hMode = b.dataset.m;
    document.querySelectorAll('#ajHM button').forEach(x => x.classList.toggle('on', x === b));
    drawH();
  };
  $('#ajHL').onclick = (e) => {
    const btn = e.target.closest('[data-bid]'); if (!btn) return;
    const b = batches.find(x => String(x.id) === btn.dataset.bid);
    if (!b) return;
    const items = Array.isArray(b.items) ? b.items : [];
    const idLbl = Number(b.id) < 0 ? 'LOC-' + Math.abs(b.id) : '#' + b.id;
    const isVoid = b.status === 'anulado';
    const finDesc = b.fin_effect === 'gasto'
      ? `Registrado como gasto (${typeName(b.expense_type_id) || 'Pérdida de inventario'})`
      : b.fin_effect === 'pago'
        ? `Pagado desde ${accName(b.account_id) || 'cuenta'}`
        : 'Sin efecto financiero';

    openSheet(`Ajuste ${idLbl} · ${MLAB[b.mode] || b.mode}${isVoid ? ' (Anulado)' : ''}`, `
      <p class="mut" style="margin:0 0 .6rem">${fdate(b.created_at)} · Responsable: <b>${esc(b.created_by || 'Usuario')}</b><br>${esc(finDesc)}${b.note ? '<br>Nota: ' + esc(b.note) : ''}${b.updated_at && !isVoid ? `<br><small>Última corrección: ${fdate(b.updated_at)}</small>` : ''}${isVoid && b.voided_at ? `<br><span class="bad"><b>Anulado el ${fdate(b.voided_at)}</b></span>` : ''}</p>
      <div class="rl"><span>Productos ajustados</span><b>${b.items_count}</b></div>
      ${+b.in_usd > 0 ? `<div class="rl"><span>Valor entradas</span><b class="${isVoid ? 'mut' : 'pos'}">+${fmtCur(b.in_usd)}</b></div>` : ''}
      ${+b.out_usd > 0 ? `<div class="rl"><span>Valor salidas</span><b class="${isVoid ? 'mut' : 'neg'}">-${fmtCur(b.out_usd)}</b></div>` : ''}
      <div class="scroll" style="margin-top:.8rem"><table>
        <thead><tr><th>Producto</th><th class="n">Antes &rarr; Después</th><th class="n">Cambio</th><th class="n">Costo</th><th class="n">Total ${esc(curLabel())}</th></tr></thead>
        <tbody>${items.map(i => `<tr>
          <td>${esc(i.name)}${i.sku ? `<small>${esc(i.sku)}</small>` : ''}</td>
          <td class="n">${qty(i.prev_stock)} &rarr; <b>${qty(i.new_stock)}</b> ${esc(i.unit || '')}</td>
          <td class="n ${+i.delta > 0 ? 'in' : 'outq'}">${+i.delta > 0 ? '+' : ''}${qty(i.delta)}</td>
          <td class="n">${fmt(i.unit_cost_usd, 4)}</td>
          <td class="n">${fmt(i.total_usd)}</td>
        </tr>`).join('')}</tbody>
      </table></div>
      ${!isVoid ? `<div class="row">
        <button type="button" class="btn" id="ajEditBtn" data-nodelay="1">Editar ajuste</button>
        <button type="button" class="btn ghost" id="ajVoidBtn" data-nodelay="1" style="color:var(--bad)">Anular ajuste</button>
      </div>` : ''}
      <div class="row">
        <button type="button" class="btn ghost" id="ajCsv">Descargar CSV</button>
        <button type="button" class="btn ghost" id="ajWa">Compartir resumen</button>
      </div>`);

    if ($('#ajEditBtn')) {
      $('#ajEditBtn').onclick = () => {
        closeSheet();
        startEditAdjustment(b, rows, false);
      };
    }
    if ($('#ajVoidBtn')) {
      $('#ajVoidBtn').onclick = () => run(async () => {
        const finWarn = b.fin_effect === 'gasto'
          ? '\nTambién se revertirá el gasto de pérdida asociado.'
          : b.fin_effect === 'pago'
            ? '\nTambién se devolverá el pago descontado de la cuenta.'
            : '';
        if (!confirm(`¿Anular el ajuste ${idLbl}? Se revertirá su impacto en inventario y costos promedio.${finWarn}`)) return;
        await q(db.rpc('anular_ajuste_inventario', {p_id: b.id}));
        closeSheet();
        toast(`Ajuste ${idLbl} anulado. Stock, costos y saldos restaurados.`);
        render();
      });
    }
    $('#ajCsv').onclick = () => {
      const esc2 = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
      const csv = [`Producto,SKU,Unidad,Stock Anterior,Stock Nuevo,Cambio,Costo ${curCode()},Total ${curCode()}`,
        ...items.map(i => [esc2(i.name), esc2(i.sku), esc2(i.unit), i.prev_stock, i.new_stock, i.delta, i.unit_cost_usd, i.total_usd].join(','))].join('\n');
      downloadBlob(new Blob(['\ufeff' + csv], {type: 'text/csv;charset=utf-8'}), `ajuste_${b.id}_${caracasDate()}.csv`);
    };
    $('#ajWa').onclick = () => {
      const lines = [
        `*AJUSTE DE INVENTARIO ${idLbl} (${MLAB[b.mode] || b.mode})${isVoid ? ' - ANULADO' : ''}*`,
        `Fecha: ${fdate(b.created_at)} · Por: ${b.created_by || 'Usuario'}`,
        b.note ? `Nota: ${b.note}` : '',
        '',
        ...items.slice(0, 25).map(i => `• ${i.name}: ${+i.delta > 0 ? '+' : ''}${qty(i.delta)} ${i.unit || ''} (${qty(i.prev_stock)} -> ${qty(i.new_stock)}) · ${fmtCur(i.total_usd)}`),
        items.length > 25 ? `... y ${items.length - 25} productos más.` : '',
        '',
        +b.in_usd > 0 ? `Entradas: +${fmtCur(b.in_usd)}` : '',
        +b.out_usd > 0 ? `Salidas: -${fmtCur(b.out_usd)}` : ''
      ].filter(Boolean);
      window.open(`https://wa.me/?text=${encodeURIComponent(lines.join('\n'))}`, '_blank');
    };
  };
}

// ---------- Reposición sugerida (productos en su mínimo) ----------
async function viewSugerida() {
  const [rawSug, untrSet] = await Promise.all([
    q(db.from('stock_actual').select('product_id,name,unit,stock,min_stock,avg_cost_usd').order('name')),
    typeof getUntrackedIds === 'function' ? getUntrackedIds() : Promise.resolve(new Set())
  ]);
  const rows = rawSug.filter(r => !untrSet.has(Number(r.product_id)) && +r.min_stock > 0 && +r.stock <= +r.min_stock);
  const sug = (r) => Math.max(Math.ceil(+r.min_stock * 2 - +r.stock), 1);
  $('#view').innerHTML = rows.length ? `<div class="card"><p class="mut">Productos en su mínimo o por debajo. Ajusta las cantidades y llévalos a una nueva compra.</p><div class="list">${rows.map(r => `<div class="item">
    <label class="chk" style="flex:1"><input type="checkbox" data-s="${r.product_id}" checked><span><b>${esc(r.name)}</b><small>Hay ${qty(r.stock)} ${esc(r.unit)} | mínimo ${qty(r.min_stock)} | costo ${fmtCur(r.avg_cost_usd)}</small></span></label>
    <label style="width:6.5rem;margin:0">Comprar<input data-q="${r.product_id}" type="number" step="0.001" min="0" value="${sug(r)}"></label></div>`).join('')}</div></div>
    <div class="row"><button class="btn" id="sgGo">Pasar a una nueva compra</button></div>` : '<p class="mut">Todo está por encima de su mínimo. Define el stock mínimo de tus productos para recibir sugerencias de compra.</p>';
  if (!rows.length) return;
  $('#sgGo').onclick = () => {
    const pre = rows.filter(r => document.querySelector(`[data-s="${r.product_id}"]`).checked).map(r => ({pid: r.product_id, qty: num(document.querySelector(`[data-q="${r.product_id}"]`).value) || 0})).filter(x => x.qty > 0);
    if (!pre.length) return toast('Selecciona al menos un producto', true);
    CV.pre = pre; SUB.com = 'nueva'; render();
  };
}

// ---------- Respaldo y Restauración local (preparado para Google Drive en Fase 2) ----------
async function descargarRespaldo() {
  toast('Preparando el respaldo completo...');
  const out = await LDB.exportFullJson();
  const bizSlug = String(LDB.mem.settings?.[0]?.business_name || 'negocio').toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 24);
  downloadBlob(new Blob([JSON.stringify(out)], {type: 'application/json'}), `respaldo_${bizSlug}_${caracasDate()}.json`);
  toast('Respaldo descargado');
  LDB.paintBar();
  if (tab === 'configuracion' && SUB.cfg === 'respaldo') render();
}

async function viewRespaldo() {
  const gd = typeof GDRIVE !== 'undefined' ? GDRIVE : null;
  const gs = gd ? gd.state : {};
  const hasCid = !!(gd && gd.getClientId());
  const last = gd?.state?.lastSyncAt || LDB.meta?.lastBackupAt || (typeof getLastBackupDate === 'function' ? getLastBackupDate() : null);
  const pendOps = (LDB.sync?.pendingOps?.length || 0);
  const pulledTot = Number(LDB.sync?.stats?.pulled || 0);
  const pushedTot = Number(LDB.sync?.stats?.pushed || 0);
  const tokenOk = !!(gd && gd.hasValidToken());
  const diag = (gd && typeof gd.getDiagnostics === 'function') ? gd.getDiagnostics() : null;
  const dupList = diag?.duplicateFolders || [];
  const hasDupFolders = dupList.length > 1;

  const conflictBanner = (gs.connected && gd?.remoteNewer) ? `
    <div class="card stack" style="margin:0;padding:.8rem .9rem;background:var(--bg);border-left:4px solid var(--bad);gap:.45rem">
      <b class="bad">Desfase de época detectado con Google Drive</b>
      <small class="mut" style="display:block;line-height:1.38">Este equipo (<b>${esc(diag?.epochShort || '—')}</b>) y Drive (<b>${esc(diag?.remoteEpochShort || '—')}</b>) tienen sesiones distintas y no cruzarán cambios hasta unificarlos.</small>
      <button type="button" class="btn" id="gdResolveConflict" data-nodelay="1" style="min-height:40px;font-size:.88rem">Resolver desfase ahora</button>
    </div>` : '';

  const dupFoldersBanner = (gs.connected && hasDupFolders) ? `
    <div class="card stack" style="margin:0;padding:.8rem .9rem;background:var(--bg);border-left:4px solid var(--tag);gap:.45rem">
      <b>Se detectaron ${dupList.length} carpetas con el mismo nombre en Drive</b>
      <small class="mut" style="display:block;line-height:1.38">La app unificó automáticamente la carpeta más actualizada (<b>${esc(diag.folderShort)}</b>) para que ambos teléfonos apunten al mismo sitio:</small>
      <div class="stack" style="gap:.2rem">
        ${dupList.map(f => `<small class="mut" style="display:block">• <b>${esc(f.short)}</b>${f.active ? ' <span class="badge ok" style="font-size:.68rem">Activa</span>' : ' <span class="badge low" style="font-size:.68rem">Duplicada</span>'} · ${f.fileCount} ${f.fileCount === 1 ? 'archivo' : 'archivos'}${f.latestAt ? ' · ' + fdate(f.latestAt) : ''}</small>`).join('')}
      </div>
      <div class="row" style="margin:0">
        ${diag.emptyDuplicateCount > 0 ? `<button type="button" class="btn ghost" id="gdCleanDupBtn" data-nodelay="1" style="min-height:38px;font-size:.84rem">Eliminar ${diag.emptyDuplicateCount} vacía(s)</button>` : ''}
        <button type="button" class="btn ghost" id="gdRecheckDupBtn" data-nodelay="1" style="min-height:38px;font-size:.84rem">Volver a verificar</button>
      </div>
      ${diag.emptyDuplicateCount < (dupList.length - 1) ? `<small class="mut" style="display:block;line-height:1.35">Las carpetas duplicadas con archivos no se borran solas por seguridad; revísalas en tu app de Google Drive y envía a la papelera la obsoleta.</small>` : ''}
    </div>` : '';

  const lastErrBanner = (gs.connected && diag?.lastError?.message) ? `
    <div class="card" style="margin:0;padding:.65rem .8rem;background:var(--bg);border-left:4px solid var(--bad)">
      <small class="bad" style="display:block;font-weight:700">Último aviso (${diag.lastError.at ? fdate(diag.lastError.at) : 'reciente'}):</small>
      <small class="mut" style="display:block;margin-top:.15rem">${esc(diag.lastError.message)}</small>
    </div>` : '';

  $('#view').innerHTML = `
    <div class="card stack" style="border-left:5px solid var(--pri)">
      <div class="title-row">
        <h2>Sincronización Multi-Equipo (Google Drive)</h2>
        <span class="badge ${gs.connected ? (tokenOk ? 'ok' : 'low') : ''}">${gs.connected ? (tokenOk ? 'Activo' : 'Vinculado') : 'Sin conectar'}</span>
      </div>
      <p class="mut" style="margin:0">Usa <b>registro por lotes separados (Append-Only Log)</b> en tu carpeta privada <i>${esc(gd ? gd.folderName() : 'Respaldos')}</i>: cada teléfono guarda sus cambios en documentos propios y siempre descarga los del otro equipo antes de subir, evitando pisar datos.</p>

      ${gs.connected ? `
        ${conflictBanner}
        ${dupFoldersBanner}
        ${lastErrBanner}
        <div class="rl"><span>Cuenta Google</span><b>${esc(gs.email || 'Conectada')}</b></div>
        <div class="rl"><span>Última sincronización</span><b>${gs.lastSyncAt ? fdate(gs.lastSyncAt) : 'Pendiente'}</b></div>
        <div class="rl"><span>Último respaldo maestro (100% Full)</span><b>${gs.lastFullSyncAt ? fdate(gs.lastFullSyncAt) : (gs.lastSyncAt ? fdate(gs.lastSyncAt) : 'Pendiente')}</b></div>
        <div class="rl"><span>Cambios locales en cola por subir</span><b class="${pendOps ? 'neg' : 'pos'}">${pendOps}</b></div>
        ${(pulledTot || pushedTot) ? `<div class="rl"><span>Historial de sincronización</span><small class="mut"><b>${pulledTot}</b> recibidos · <b>${pushedTot}</b> enviados</small></div>` : ''}

        <label class="chk" style="margin-top:.2rem">
          <input type="checkbox" id="gdAuto" ${gs.autoSync ? 'checked' : ''}>
          Sincronizar automáticamente cuando haya internet
        </label>
        <label>Frecuencia de sincronización automática
          <select id="gdInt">
            <option value="1" ${Number(gs.intervalMin) === 1 ? 'selected' : ''}>Casi al instante (35 segundos tras cambios · recomendado)</option>
            <option value="10" ${Number(gs.intervalMin) === 10 ? 'selected' : ''}>Cada 10 minutos</option>
            <option value="30" ${Number(gs.intervalMin) === 30 ? 'selected' : ''}>Cada 30 minutos</option>
            <option value="0" ${Number(gs.intervalMin) === 0 ? 'selected' : ''}>Solo cuando yo pulse "Sincronizar ahora"</option>
          </select>
        </label>

        <div class="row">
          <button type="button" class="btn" id="gdSyncBtn">Sincronizar ahora</button>
          <button type="button" class="btn ghost" id="gdFullBtn">Subir respaldo 100% Full</button>
        </div>
        <details class="pf-adv" style="margin-top:.15rem">
          <summary>Opciones avanzadas / Diagnóstico y Recuperación</summary>
          <div class="stack" style="margin-top:.55rem;gap:.6rem">
            <small class="mut" style="display:block;line-height:1.38">Para traer cambios del otro teléfono usa siempre <b>Sincronizar ahora</b>. Usa <b>Restaurar</b> únicamente si cambiaste de teléfono o necesitas volver a una copia anterior.</small>
            <div class="row" style="margin:0">
              <button type="button" class="btn ghost" id="gdRestBtn">Ver historial / Restaurar (7 días)</button>
              <button type="button" class="lnk bad" id="gdDiscBtn" style="padding:0">Desvincular cuenta</button>
            </div>
            ${diag ? `
              <div class="pf-sec stack" style="gap:.22rem">
                <div class="pf-sec-title">Diagnóstico de sincronización (Soporte)</div>
                <div class="rl"><span>Código de Época (Sesión)</span><b>${esc(diag.epochShort)}${diag.epochMismatch ? ` <span class="bad">≠ ${esc(diag.remoteEpochShort)}</span>` : ''}</b></div>
                <div class="rl"><span>Código de Carpeta Drive</span><b>${esc(diag.folderShort)}${hasDupFolders ? ` <span class="warn">(${dupList.length} carpetas)</span>` : ''}</b></div>
                <div class="rl"><span>ID de este equipo</span><b>${esc(diag.deviceShort)}</b></div>
                <div class="rl"><span>Versión de la app</span><b>${esc(diag.appVersion)}</b></div>
                <small class="mut" style="display:block;margin-top:.2rem;line-height:1.35">Para que dos teléfonos se sincronicen entre sí, ambos deben mostrar el mismo <b>Código de Época</b> y el mismo <b>Código de Carpeta Drive</b>.</small>
                <div class="row" style="margin:.25rem 0 0">
                  <button type="button" class="btn ghost" id="gdCopyDiagBtn" data-nodelay="1" style="min-height:38px;font-size:.84rem">Copiar diagnóstico</button>
                </div>
              </div>` : ''}
          </div>
        </details>
      ` : hasCid ? `
        <div class="row">
          <button type="button" class="btn" id="gdConnBtn">Conectar con Google Drive</button>
          <button type="button" class="btn ghost" id="gdRestBtn">Restaurar desde Drive</button>
        </div>
      ` : `
        <p class="warn" style="margin:0">Aún falta colocar el <b>Google Drive Client ID</b> en <code>config.js</code> (o pegarlo abajo para pruebas).</p>
        <details>
          <summary>Configurar Client ID de prueba</summary>
          <form id="gdCidF" class="stack" style="margin-top:.6rem">
            <label>Google OAuth Client ID<input name="cid" value="${esc(gs.customClientId || '')}" placeholder="1234567890-xxxx.apps.googleusercontent.com" required></label>
            <button type="submit" class="btn ghost">Guardar Client ID</button>
          </form>
        </details>
      `}
    </div>

    <div class="card stack">
      <h2>Respaldo manual 100% Full (.json)</h2>
      <p class="mut" style="margin:0">Incluye <b>todo tu negocio completo</b> en un solo archivo descargable: productos, fotos, logo, cuentas, transacciones, fórmulas, préstamos, PIN de dueño, permisos de Modo Empleado, ventas en espera y preferencias (conservando intacta la licencia de cada equipo).</p>
      <div class="rl"><span>Último respaldo (Drive o archivo)</span><b>${last ? fdate(last) : 'Aún sin respaldo'}</b></div>
      <div class="row">
        <button class="btn ghost" id="bkGo">Descargar respaldo 100% Full (.json)</button>
        <button class="btn ghost" id="bkShare">Compartir archivo</button>
      </div>
      <input type="file" id="bkFile" accept=".json,application/json" class="hidden">
      <div class="row" style="margin-top:0"><button class="lnk" id="bkRest" style="padding:0">Restaurar desde un archivo .json del teléfono</button></div>
    </div>

    <div class="card stack">
      <h2>Sesión en este dispositivo</h2>
      <p class="mut" style="margin:0">Sincroniza tus últimos cambios con Google Drive, desvincula este teléfono y vuelve a la pantalla inicial sin borrar tus respaldos de la nube ni tu licencia.</p>
      <div class="row" style="margin:0">
        <button type="button" class="btn ghost" id="gdSignOutBtn" data-nodelay="1">Cerrar sesión en este equipo</button>
      </div>
    </div>`;

  if ($('#gdConnBtn')) $('#gdConnBtn').onclick = () => run(async () => { await gd.connect(); render(); });
  if ($('#gdSyncBtn')) $('#gdSyncBtn').onclick = () => run(async () => { await gd.syncNow({manual: true}); render(); });
  if ($('#gdFullBtn')) $('#gdFullBtn').onclick = () => run(async () => { await gd.syncNow({manual: true, forceFull: true}); render(); });
  if ($('#gdResolveConflict')) $('#gdResolveConflict').onclick = () => run(() => gd.openConflictSheet(gd.remoteNewer));
  if ($('#gdCleanDupBtn')) $('#gdCleanDupBtn').onclick = () => run(async () => {
    if (!confirm('¿Eliminar las carpetas duplicadas vacías en Google Drive? La carpeta activa con tus datos se conserva intacta.')) return;
    const r = await gd.cleanEmptyDuplicateFolders();
    toast(r.deleted ? `${r.deleted} carpeta(s) vacía(s) eliminada(s)` : 'No había carpetas vacías por eliminar');
    render();
  });
  if ($('#gdRecheckDupBtn')) $('#gdRecheckDupBtn').onclick = () => run(async () => {
    await gd.requestToken(true);
    await gd.ensureFolder(false);
    toast('Carpetas de Drive verificadas');
    render();
  });
  if ($('#gdCopyDiagBtn')) $('#gdCopyDiagBtn').onclick = () => run(async () => {
    const d = gd.getDiagnostics();
    const txt = [
      `Diagnóstico Sync (${d.appVersion})`,
      `Cuenta: ${d.email || 'Sin correo'}`,
      `Época: ${d.epochShort}${d.epochMismatch ? ' (Drive: ' + d.remoteEpochShort + ' - DESFASE)' : ''}`,
      `Carpeta: ${d.folderShort} (${d.duplicateFolders.length > 1 ? d.duplicateFolders.length + ' duplicadas' : '1 única'})`,
      `Equipo: ${d.deviceShort}`,
      `Pendientes: ${d.pendingOps}`,
      d.lastError?.message ? `Último aviso: ${d.lastError.message}` : ''
    ].filter(Boolean).join('\n');
    try {
      await navigator.clipboard.writeText(txt);
      toast('Diagnóstico copiado al portapapeles');
    } catch (e) {
      prompt('Copia este diagnóstico:', txt);
    }
  });
  if ($('#gdRestBtn')) $('#gdRestBtn').onclick = () => run(() => gd.openRestorePicker(false));
  if ($('#gdDiscBtn')) $('#gdDiscBtn').onclick = () => {
    if (!confirm('¿Desvincular tu cuenta de Google Drive de este dispositivo? Tus respaldos en Drive no se borran.')) return;
    gd.disconnect();
    toast('Google Drive desvinculado');
    render();
  };
  if ($('#gdAuto')) $('#gdAuto').onchange = (e) => { gd.state.autoSync = e.target.checked; gd.saveState(); toast(gd.state.autoSync ? 'Sincronización automática activada' : 'Sincronización automática pausada'); };
  if ($('#gdInt')) $('#gdInt').onchange = (e) => { gd.state.intervalMin = Number(e.target.value); gd.saveState(); toast('Frecuencia actualizada'); };
  if ($('#gdCidF')) $('#gdCidF').onsubmit = (e) => {
    e.preventDefault();
    gd.state.customClientId = e.target.elements.cid.value.trim();
    gd.saveState();
    toast('Client ID guardado');
    render();
  };

  if ($('#gdSignOutBtn')) $('#gdSignOutBtn').onclick = () => openSignOutDeviceSheet();
  $('#bkGo').onclick = () => run(descargarRespaldo);
  $('#bkShare').onclick = () => run(async () => {
    const out = await LDB.exportFullJson();
    const fname = `respaldo_full_${caracasDate()}.json`;
    const blob = new Blob([JSON.stringify(out)], {type: 'application/json'});
    const file = new File([blob], fname, {type: 'application/json'});
    if (navigator.canShare && navigator.canShare({files: [file]})) {
      try { await navigator.share({files: [file], title: 'Respaldo 100% Full de mi negocio'}); render(); return; }
      catch (e) { if (e.name === 'AbortError') return; }
    }
    downloadBlob(blob, fname);
    toast('Archivo 100% Full descargado. Puedes enviarlo a tu correo o subirlo a Drive.');
  });
  $('#bkRest').onclick = () => $('#bkFile').click();
  $('#bkFile').onchange = (e) => {
    const file = e.target.files[0]; if (!file) return;
    run(async () => {
      const pendLocal = (LDB.sync?.pendingOps?.length || 0);
      const warnPend = pendLocal > 0 ? `\n\n⚠️ Tienes ${pendLocal} ${pendLocal === 1 ? 'cambio local sin subir' : 'cambios locales sin subir'} a Drive que se perderán si continúas.` : '';
      if (!confirm('¿Restaurar este respaldo 100% Full? Se reemplazarán los datos actuales de este teléfono con los del archivo.' + warnPend)) { e.target.value = ''; return; }
      const data = JSON.parse(await file.text());
      await LDB.importFullJson(data);
      toast('Respaldo 100% Full restaurado correctamente');
      setTimeout(() => location.reload(), 600);
    });
  };
}


// ---------- Cerrar sesión en este equipo (sincroniza con Drive, desvincula y vuelve al inicio sin borrar la nube) ----------
function openSignOutDeviceSheet() {
  const gd = typeof GDRIVE !== 'undefined' ? GDRIVE : null;
  const gs = gd ? gd.state : {};
  const connected = !!gs.connected;
  const online = typeof navigator === 'undefined' || navigator.onLine !== false;
  const pendOps = (typeof LDB !== 'undefined' && typeof LDB.getPendingOps === 'function')
    ? LDB.getPendingOps().length
    : Number(LDB?.meta?.dirtySinceBackup || 0);
  const biz = (typeof S !== 'undefined' && S.bizName) ? S.bizName : 'tu negocio';

  const statusHtml = connected ? `
    <div class="pf-sec stack" style="gap:.25rem">
      <div class="pf-sec-title">Estado de sincronización</div>
      <div class="rl"><span>Cuenta Google Drive</span><b>${esc(gs.email || 'Conectada')}</b></div>
      <div class="rl"><span>Última sincronización</span><b>${gs.lastSyncAt ? fdate(gs.lastSyncAt) : 'Pendiente'}</b></div>
      <div class="rl"><span>Cambios locales sin subir</span><b class="${pendOps > 0 ? 'neg' : 'pos'}">${pendOps}</b></div>
    </div>
    ${!online ? `<div class="card" style="margin:0;padding:.75rem .85rem;background:var(--bg);border-left:4px solid var(--bad)"><b class="bad">Sin conexión a internet</b><small class="mut" style="display:block;margin-top:.15rem">Conéctate a internet para subir tus cambios antes de salir, o descarga un respaldo manual (.json).</small></div>` : ''}
    <button type="button" class="btn" id="soSyncExit" data-nodelay="1" ${!online ? 'disabled' : ''}>${pendOps > 0 ? `Subir ${pendOps} ${pendOps === 1 ? 'cambio' : 'cambios'} a Drive y cerrar sesión` : 'Sincronizar con Drive y cerrar sesión'}</button>
    <button type="button" class="btn ghost" id="soBk" data-nodelay="1">Descargar respaldo 100% Full (.json)</button>
    <div style="text-align:center;margin-top:.1rem">
      <button type="button" class="lnk bad" id="soForceExit" style="font-size:.82rem;padding:.2rem 0">${pendOps > 0 ? 'Salir sin sincronizar (descartar cambios locales)' : 'Cerrar sesión sin verificar Drive'}</button>
    </div>
  ` : `
    <div class="card stack" style="margin:0;padding:.8rem .9rem;background:var(--bg);border-left:4px solid var(--tag);gap:.35rem">
      <b>Google Drive no está conectado en este equipo</b>
      <small class="mut" style="display:block;line-height:1.38">Al cerrar sesión se limpiará la copia local de <b>${esc(biz)}</b> en este navegador. Descarga un respaldo (.json) o conecta Google Drive primero si deseas conservar tus datos.</small>
    </div>
    <button type="button" class="btn" id="soBk" data-nodelay="1">1. Descargar respaldo 100% Full (.json)</button>
    <button type="button" class="btn ghost" id="soGoDrive" data-nodelay="1">Conectar Google Drive primero</button>
    <button type="button" class="btn ghost bad" id="soForceExit" data-nodelay="1">Cerrar sesión y volver al inicio</button>
  `;

  openSheet('Cerrar sesión en este equipo', `
    <div class="stack">
      <p class="mut" style="margin:0;line-height:1.42">Esta opción cierra <b>${esc(biz)}</b> únicamente en <b>este dispositivo</b> y vuelve a la pantalla inicial. <b>Tus copias en Google Drive, tu otro teléfono y tu licencia NO se borran.</b></p>
      ${statusHtml}
      <small class="mut" style="display:block;line-height:1.35">Cuando quieras volver a entrar en este equipo, pulsa <b>Restaurar negocio desde mi Google Drive</b> en la pantalla de bienvenida.</small>
    </div>`);

  const finalizeSignOut = async () => {
    if (gd && gd.state.connected) gd.disconnect();
    await LDB.clearLocalSession();
    closeSheet();
    toast('Sesión cerrada en este equipo. Tus datos en Drive siguen intactos.');
    setTimeout(() => location.reload(), 650);
  };

  if ($('#soSyncExit')) {
    $('#soSyncExit').onclick = () => run(async () => {
      if (!navigator.onLine) throw new Error('Necesitas conexión a internet para sincronizar con Google Drive antes de cerrar sesión.');
      const btn = $('#soSyncExit');
      const prevTxt = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Sincronizando con Google Drive...';
      try {
        const res = await gd.syncNow({manual: true});
        if (res?.conflict) {
          toast('Detectamos una copia diferente en Drive. Resuélvela antes de cerrar sesión.', true);
          return;
        }
        if (res?.offline || res?.busy) {
          throw new Error('No se pudo completar la sincronización con Google Drive.');
        }
        const remPend = typeof LDB.getPendingOps === 'function' ? LDB.getPendingOps().length : 0;
        if (remPend > 0) {
          throw new Error(`Todavía quedan ${remPend} cambios sin subir. Intenta sincronizar nuevamente antes de salir.`);
        }
        await finalizeSignOut();
      } finally {
        if (btn && btn.isConnected) {
          btn.disabled = false;
          btn.textContent = prevTxt;
        }
      }
    });
  }

  if ($('#soBk')) $('#soBk').onclick = () => run(descargarRespaldo);

  if ($('#soGoDrive')) {
    $('#soGoDrive').onclick = () => {
      closeSheet();
      SUB.cfg = 'respaldo';
      go('configuracion');
    };
  }

  if ($('#soForceExit')) {
    $('#soForceExit').onclick = () => run(async () => {
      const curPend = typeof LDB.getPendingOps === 'function' ? LDB.getPendingOps().length : 0;
      const msg = connected
        ? (curPend > 0
          ? `⚠️ Tienes ${curPend} ${curPend === 1 ? 'cambio local sin subir' : 'cambios locales sin subir'} a Google Drive.\n\nSi sales sin sincronizar, esos cambios se perderán (lo que ya está en Drive y en tu otro teléfono sigue intacto).\n\n¿Seguro que quieres cerrar sesión en este equipo?`
          : '¿Cerrar sesión en este equipo sin volver a consultar Drive?\n\nTus archivos en Google Drive y tu licencia se conservan intactos.')
        : '⚠️ No tienes Google Drive conectado en este equipo.\n\n¿Ya guardaste un respaldo .json y deseas cerrar sesión para volver al inicio?';
      if (!confirm(msg)) return;
      await finalizeSignOut();
    });
  }
}

// ---------- Comenzar desde 0 (100% local con confirmaciones de seguridad) ----------
async function viewReinicio() {
  const ds = (typeof LDB !== 'undefined' && typeof LDB.getDemoStats === 'function')
    ? LDB.getDemoStats()
    : {productos: 0, contactos: 0, total: 0};
  const hasDemo = ds.total > 0;
  const demoList = [
    ds.productos ? `${ds.productos} productos` : '',
    ds.formulas ? `${ds.formulas} fórmulas` : '',
    ds.contactos ? `${ds.contactos} contactos` : '',
    ds.ventas ? `${ds.ventas} ventas` : '',
    ds.compras ? `${ds.compras} compras` : '',
    ds.gastos ? `${ds.gastos} gastos` : '',
    ds.cotizaciones ? `${ds.cotizaciones} cotizaciones` : '',
    ds.pedidos ? `${ds.pedidos} pedidos` : '',
    ds.producciones ? `${ds.producciones} producciones` : '',
    ds.prestamos ? `${ds.prestamos} préstamos` : '',
    ds.empleados ? `${ds.empleados} empleados` : ''
  ].filter(Boolean);

  const DESC = {
    movimientos: '<b>Borra:</b> ventas, cotizaciones, devoluciones, compras, producciones, gastos, nómina, adelantos, movimientos de inventario/cuentas y cualquier dato de ejemplo. Los saldos quedan en 0.<br><b>Conserva:</b> tus productos reales, fórmulas, clientes, proveedores, empleados, cuentas y configuración.',
    todo: '<b>Borra TODO de fábrica:</b> ventas, compras, productos (incluidos ejemplos), clientes, cuentas, categorías, PIN y ajustes. Tu licencia sigue activa. Al finalizar volverás al asistente inicial en limpio.'
  };
  $('#view').innerHTML = `${hasDemo ? `<div class="card stack" style="border-left:5px solid var(--pri)">
      <h2>Eliminar solo datos de ejemplo</h2>
      <p class="mut" style="margin:0">Detectamos datos de ejemplo activos: <b>${esc(demoList.join(', ') || 'movimientos de prueba')}</b>. Puedes borrarlos en 1 toque sin afectar tus datos reales.</p>
      <button type="button" class="btn ghost" id="rsDemoBtn" data-nodelay="1">Borrar todos los datos de ejemplo</button>
    </div>` : ''}
    <div class="card stack" id="rsBox"><h2 class="warn">Comenzar desde 0</h2><p>Esta opción borra datos locales para empezar de nuevo. <b>No se puede deshacer.</b></p>
    <label>¿Qué quieres borrar?<select id="rsN"><option value="movimientos">Solo los movimientos (y datos de ejemplo)</option><option value="todo">Todo de fábrica (volver al asistente inicial)</option></select></label><p class="mut" id="rsD">${DESC.movimientos}</p>
    <button class="btn ghost" id="rsBk" type="button">Descargar un respaldo primero</button>
    <label class="chk"><input type="checkbox" id="rsC1"> Entiendo que se borrará de forma permanente</label>
    <label class="chk"><input type="checkbox" id="rsC2"> Ya descargué un respaldo</label>
    <label>Escribe BORRAR TODO para confirmar<input id="rsT" autocomplete="off"></label>
    <button class="btn" id="rsGo" style="background:var(--bad);color:#fff" disabled>Borrar y comenzar desde 0</button></div>`;

  if (hasDemo && $('#rsDemoBtn')) {
    $('#rsDemoBtn').onclick = () => run(async () => {
      if (!confirm('¿Eliminar todos los datos de ejemplo (productos, fórmulas, ventas, compras, gastos, cotizaciones, pedidos, préstamos y contactos de prueba)?\n\nTus datos reales se conservan intactos.')) return;
      const r = await q(db.rpc('borrar_ejemplos'));
      const summary = [
        r.productos ? `${r.productos} prod.` : '',
        r.formulas ? `${r.formulas} fórm.` : '',
        r.ventas ? `${r.ventas} ventas` : '',
        r.compras ? `${r.compras} compras` : '',
        r.contactos ? `${r.contactos} contactos` : '',
        r.gastos ? `${r.gastos} gastos` : ''
      ].filter(Boolean).join(', ');
      toast(`Ejemplos borrados${summary ? ' (' + summary + ')' : ''}${r.ocultos_con_historial ? ` · ${r.ocultos_con_historial} ocultado(s) por uso real` : ''}`);
      render();
    });
  }
  const chk = () => { $('#rsGo').disabled = !($('#rsC1').checked && $('#rsC2').checked && $('#rsT').value.trim() === 'BORRAR TODO'); };
  $('#rsBox').addEventListener('input', chk); $('#rsBox').addEventListener('change', chk);
  $('#rsN').onchange = (e) => { $('#rsD').innerHTML = DESC[e.target.value]; };
  $('#rsBk').onclick = () => run(descargarRespaldo);
  $('#rsGo').onclick = () => run(async () => {
    if (!confirm('ÚLTIMA ADVERTENCIA: se borrarán los datos seleccionados de forma permanente. ¿Continuar?')) return;
    await q(db.rpc('reiniciar_sistema', {p_nivel: $('#rsN').value, p_frase: $('#rsT').value.trim()}));
    toast('Listo: el sistema quedó completamente en cero');
    setTimeout(() => location.reload(), 900);
  });
}

// ---------- Deuda general de cada cliente (Por cobrar + Cobranza WhatsApp en 1 toque) ----------
const DC = {f: 'all', q: ''};
function dcSentKey() { return 'gdn_dc_rem_' + caracasDate(); }
function dcGetSent() {
  try { return new Set(JSON.parse(localStorage.getItem(dcSentKey()) || '[]').map(String)); } catch (e) { return new Set(); }
}
function dcMarkSent(key) {
  const s = dcGetSent();
  s.add(String(key));
  try { localStorage.setItem(dcSentKey(), JSON.stringify([...s])); } catch (e) {}
}
const dcCustKey = (c) => (c?.customer_id != null ? String(c.customer_id) : ('gen:' + String(c?.customer || 'general').toLowerCase()));

function buildDebtReminderText({customer, sales, totalUsd, overdueUsd, bizName, payTxt, tone = 'cordial', templateBody = null, includeSales = true, includePay = true, includeBs = true}) {
  const keyMap = {cordial: 'cobro_cordial', estado: 'cobro_estado', vencida: 'cobro_vencida'};
  const fallbackDef = (typeof DEFAULT_DEBT_TEMPLATES !== 'undefined' && DEFAULT_DEBT_TEMPLATES[keyMap[tone] || 'cobro_cordial'])
    ? DEFAULT_DEBT_TEMPLATES[keyMap[tone] || 'cobro_cordial'].body
    : 'Hola {nombre}, te saludamos de *{negocio}*. Te recordamos tu saldo pendiente por *{saldo_completo}*.\n\n{detalle_ventas}\n\n{datos_pago}';
  const body = (templateBody && String(templateBody).trim()) ? templateBody : fallbackDef;
  if (typeof renderMessageTemplate === 'function') {
    return renderMessageTemplate(body, {
      customer,
      sales,
      totalUsd,
      overdueUsd,
      bizName,
      payTxt,
      includeSales,
      includePay,
      includeBs,
      autoAppendExtras: true
    });
  }
  return body;
}

async function openDebtReminderSheet(c, singleSale = null, opts = {}) {
  let sales = [];
  if (singleSale) {
    sales = [singleSale];
  } else {
    let qb = db.from('ventas_resumen').select('id,sale_date,total_usd,paid_usd,due_date').eq('status', 'pendiente').order('sale_date').order('id');
    qb = c.customer_id === null || c.customer_id === undefined ? qb.is('customer_id', null) : qb.eq('customer_id', c.customer_id);
    sales = await q(qb);
  }
  const [set, payTxt, allTplsRaw] = await Promise.all([
    q(db.from('settings').select('business_name').eq('id', 1).single()).catch(() => ({})),
    typeof getPaymentDetailsText === 'function' ? getPaymentDetailsText() : Promise.resolve(''),
    db.from('message_templates').select('*').eq('active', true).order('id').then(r => r.error ? [] : (r.data || []))
  ]);

  const sortedAll = typeof sortMessageTemplates === 'function' ? sortMessageTemplates(allTplsRaw, 'cobro') : allTplsRaw;
  const cobroTpls = sortedAll.filter(t => {
    const cat = typeof tplCategoryOf === 'function' ? tplCategoryOf(t) : 'cobro';
    return cat === 'cobro' || cat === 'ambos';
  });
  const activeList = cobroTpls.length ? cobroTpls : sortedAll;

  const hoy = caracasDate();
  const totalUsd = sales.reduce((a, s) => a + Math.max(0, Number(s.total_usd || 0) - Number(s.paid_usd || 0)), 0);
  const overdueUsd = sales.filter(s => s.due_date && s.due_date < hoy).reduce((a, s) => a + Math.max(0, Number(s.total_usd || 0) - Number(s.paid_usd || 0)), 0);
  const bizName = set?.business_name || 'Mi negocio';
  const bi = S.bimoneda !== false && Number(S.rate || 0) > 0;
  let curPhone = c.phone || '';

  // Elegir plantilla inicial (respetando opts.selectedTplId si vuelve de editar, o vencida/cordial por defecto)
  let selectedTpl = null;
  if (opts.selectedTplId != null) {
    selectedTpl = activeList.find(t => String(t.id) === String(opts.selectedTplId)) || null;
  }
  if (!selectedTpl) {
    const defSysKey = overdueUsd > 0.01 ? 'cobro_vencida' : 'cobro_cordial';
    selectedTpl = activeList.find(t => t.system_key === defSysKey) || activeList[0] || null;
  }
  let fallbackTone = overdueUsd > 0.01 ? 'vencida' : 'cordial';

  openSheet(`Cobrar por WhatsApp · ${esc(c.customer || 'Cliente')}`, `
    <div class="stack">
      <div class="card" style="margin:0;padding:.75rem .9rem;background:var(--bg)">
        <div class="title-row">
          <b>${esc(c.customer || 'Cliente general')}</b>
          <b class="${overdueUsd > 0.01 ? 'neg' : 'warn'}">${fmtCur(totalUsd)}</b>
        </div>
        <small class="mut" style="display:block">${sales.length} ${sales.length === 1 ? 'venta pendiente' : 'ventas pendientes'}${bi ? ` · ${fmtSec(totalUsd * S.rate)} a la tasa de hoy` : ''}${overdueUsd > 0.01 ? ` · <span class="bad">Vencido: ${fmtCur(overdueUsd)}</span>` : ''}</small>
      </div>

      ${!curPhone && c.customer_id != null ? `<div class="card stack" id="drPhBox" style="margin:0;padding:.7rem .85rem;border-left:4px solid var(--tag);gap:.45rem">
        <small class="mut">Este cliente no tiene WhatsApp guardado. Puedes agregarlo aquí o abrir WhatsApp para elegir el contacto:</small>
        <div class="row0" style="gap:.4rem">
          <input id="drPhInp" type="tel" placeholder="Ej: 0414-0000000" style="margin:0;flex:1">
          <button type="button" class="btn ghost" id="drPhSave" data-nodelay="1" style="min-height:44px;padding:.35rem .75rem;font-size:.85rem">Guardar</button>
        </div>
      </div>` : ''}

      <div class="stack" style="gap:.35rem">
        <div class="title-row" style="gap:.4rem">
          <small class="mut"><b>Plantilla del mensaje:</b></small>
          <span class="row0" style="gap:.55rem">
            ${selectedTpl ? '<button type="button" class="lnk" id="drEditTpl" data-nodelay="1" style="font-size:.8rem;padding:0">Editar plantilla</button>' : ''}
            <button type="button" class="lnk" id="drNewTpl" data-nodelay="1" style="font-size:.8rem;padding:0">+ Nueva</button>
          </span>
        </div>
        ${activeList.length ? `<div class="chips" id="drTone">
          ${activeList.map(t => `<button type="button" data-tplid="${t.id}" class="${selectedTpl && String(selectedTpl.id) === String(t.id) ? 'on' : ''}">${esc(t.name)}</button>`).join('')}
        </div>` : `<div class="chips" id="drTone">
          <button type="button" data-t="cordial" class="${fallbackTone === 'cordial' ? 'on' : ''}">Cordial</button>
          <button type="button" data-t="estado" class="${fallbackTone === 'estado' ? 'on' : ''}">Estado de cuenta</button>
          <button type="button" data-t="vencida" class="${fallbackTone === 'vencida' ? 'on' : ''}">Saldo vencido</button>
        </div>`}
      </div>

      <div class="stack" style="gap:.4rem">
        <label class="chk"><input type="checkbox" id="drIncSales" checked> Incluir detalle de ventas pendientes</label>
        ${payTxt ? `<label class="chk"><input type="checkbox" id="drIncPay" checked> Incluir mis datos de pago (Pago Móvil / cuentas)</label>`
          : `<div class="row0" style="justify-content:space-between;flex-wrap:wrap;gap:.4rem;padding:.5rem .7rem;background:var(--bg);border:1px dashed var(--line);border-radius:10px">
              <small class="mut">Aún no has guardado tus datos de Pago Móvil / Zelle.</small>
              <button type="button" class="lnk" id="drGoPay" style="font-size:.82rem;padding:0">Configurar en Cuentas &rsaquo;</button>
            </div>`}
        ${bi ? `<label class="chk"><input type="checkbox" id="drIncBs" checked> Incluir monto en ${esc(secSym())} a la tasa de hoy (${fmt(S.rate, 2)})</label>` : ''}
      </div>

      <label>Vista previa del mensaje (puedes editarlo antes de enviar)
        <textarea id="drMsg" rows="8"></textarea>
      </label>

      <div class="row" style="margin:0">
        <button type="button" class="btn" id="drSendWa" data-nodelay="1">Enviar por WhatsApp</button>
        <button type="button" class="btn ghost" id="drCopy" data-nodelay="1">Copiar mensaje</button>
      </div>
      <div style="text-align:center">
        <button type="button" class="lnk" id="drManageTpls" style="font-size:.82rem;padding:0;color:var(--mut)">Administrar todas las plantillas en Directorios &rsaquo;</button>
      </div>
    </div>`);

  const build = () => {
    $('#drMsg').value = buildDebtReminderText({
      customer: c.customer || 'Cliente general',
      sales,
      totalUsd,
      overdueUsd,
      bizName,
      payTxt,
      tone: fallbackTone,
      templateBody: selectedTpl?.body || null,
      includeSales: !!$('#drIncSales')?.checked,
      includePay: !!$('#drIncPay')?.checked,
      includeBs: !!$('#drIncBs')?.checked
    });
  };
  build();

  $('#drTone').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.tplid) {
      selectedTpl = activeList.find(t => String(t.id) === b.dataset.tplid) || selectedTpl;
    } else if (b.dataset.t) {
      fallbackTone = b.dataset.t;
      selectedTpl = null;
    }
    document.querySelectorAll('#drTone button').forEach(x => x.classList.toggle('on', x === b));
    build();
  };
  ['drIncSales', 'drIncPay', 'drIncBs'].forEach(id => {
    if ($('#' + id)) $('#' + id).onchange = build;
  });

  if ($('#drEditTpl') && typeof openTemplateForm === 'function') {
    $('#drEditTpl').onclick = () => {
      if (!selectedTpl) return;
      run(() => openTemplateForm(selectedTpl, {
        onSaved: (saved) => openDebtReminderSheet(c, singleSale, {selectedTplId: saved?.id ?? selectedTpl.id}),
        onDeleted: () => openDebtReminderSheet(c, singleSale),
        onCancel: () => openDebtReminderSheet(c, singleSale, {selectedTplId: selectedTpl.id})
      }));
    };
  }
  if ($('#drNewTpl') && typeof openTemplateForm === 'function') {
    $('#drNewTpl').onclick = () => {
      run(() => openTemplateForm(null, {
        defaultCategory: 'cobro',
        defaultBody: selectedTpl?.body || '¡Hola {nombre}! Te saludamos de *{negocio}*.\nTe recordamos tu saldo pendiente por *{saldo_completo}*.\n\n{detalle_ventas}\n\n{datos_pago}',
        onSaved: (saved) => openDebtReminderSheet(c, singleSale, {selectedTplId: saved?.id}),
        onCancel: () => openDebtReminderSheet(c, singleSale, {selectedTplId: selectedTpl?.id})
      }));
    };
  }
  if ($('#drManageTpls')) {
    $('#drManageTpls').onclick = () => {
      closeSheet();
      SUB.dir = 'plantillas';
      go('directorios');
    };
  }

  if ($('#drGoPay')) {
    $('#drGoPay').onclick = () => {
      closeSheet();
      SUB.fin = 'cuentas';
      go('finanzas');
      toast('Edita una cuenta y llena "Datos para recibir pagos"');
    };
  }

  if ($('#drPhSave')) {
    $('#drPhSave').onclick = () => run(async () => {
      const ph = ($('#drPhInp')?.value || '').trim();
      if (!ph) throw new Error('Escribe el teléfono del cliente');
      await q(db.from('parties').update({phone: ph}).eq('id', c.customer_id));
      curPhone = ph;
      c.phone = ph;
      $('#drPhBox')?.classList.add('hidden');
      toast('WhatsApp guardado en el cliente');
    });
  }

  $('#drSendWa').onclick = () => {
    const msg = ($('#drMsg')?.value || '').trim();
    if (!msg) return toast('El mensaje está vacío', true);
    dcMarkSent(dcCustKey(c));
    const url = curPhone
      ? `https://wa.me/${waDigits(curPhone)}?text=${encodeURIComponent(msg)}`
      : `https://wa.me/?text=${encodeURIComponent(msg)}`;
    window.open(url, '_blank');
    toast('Abriendo WhatsApp · marcado como recordado hoy');
    if (tab === 'ventas' && SUB.ven === 'cobrar') render();
  };

  $('#drCopy').onclick = () => {
    const msg = ($('#drMsg')?.value || '').trim();
    if (!msg) return;
    dcMarkSent(dcCustKey(c));
    copyText(msg, 'Mensaje de cobro copiado');
    if (tab === 'ventas' && SUB.ven === 'cobrar') render();
  };
}

async function viewDeudas() {
  const [rows, payTxt] = await Promise.all([
    q(db.from('deudas_clientes').select('*').order('desde', {ascending: true})),
    typeof getPaymentDetailsText === 'function' ? getPaymentDetailsText() : Promise.resolve('')
  ]);
  rows.sort((a, b) => {
    const da = a.desde || '9999-12-31';
    const db2 = b.desde || '9999-12-31';
    if (da !== db2) return da.localeCompare(db2);
    return Number(b.debt_usd || 0) - Number(a.debt_usd || 0);
  });
  const sentToday = dcGetSent();
  const tot = rows.reduce((a, r) => a + Number(r.debt_usd || 0), 0);
  const totOver = rows.reduce((a, r) => a + Number(r.vencido_usd || 0), 0);
  const overClients = rows.filter(r => Number(r.vencidas || 0) > 0).length;
  const remCount = rows.filter(r => sentToday.has(dcCustKey(r))).length;
  const showBs = S.bimoneda !== false && Number(S.rate || 0) > 0;

  $('#view').innerHTML = `
    <div class="stats">
      <div class="stat warn">
        <span>Total por cobrar</span>
        <b>${fmtCur(tot)}</b>
        <span>${showBs ? fmtSec(tot * S.rate) + ' hoy' : `${rows.length} ${rows.length === 1 ? 'cliente' : 'clientes'}`}</span>
      </div>
      <div class="stat ${totOver > 0.01 ? 'bad' : ''}">
        <span>Saldo vencido</span>
        <b>${fmtCur(totOver)}</b>
        <span>${overClients ? `${overClients} ${overClients === 1 ? 'cliente vencido' : 'clientes vencidos'}` : 'Sin saldos vencidos'}</span>
      </div>
      <div class="stat">
        <span>Clientes con deuda</span>
        <b>${rows.length}</b>
        <span>${remCount ? `${remCount} recordado(s) hoy` : 'Listos para gestionar'}</span>
      </div>
    </div>

    ${!payTxt && rows.length ? `<div class="card" style="border-left:4px solid var(--pri);padding:.75rem .9rem">
      <div class="title-row" style="gap:.5rem">
        <small class="mut" style="flex:1"><b>Consejo:</b> guarda tu Pago Móvil o Zelle en <i>Finanzas &gt; Cuentas</i> para que se agregue solo a tus recordatorios de cobro por WhatsApp.</small>
        <button type="button" class="lnk" id="dcCfgPay" style="font-size:.82rem;white-space:nowrap">Configurar &rsaquo;</button>
      </div>
    </div>` : ''}

    ${rows.length ? `<div class="card stack" style="margin-bottom:.8rem">
      <input id="dcQ" type="search" placeholder="Buscar cliente o teléfono..." value="${esc(DC.q)}">
      <div class="chips" id="dcFChips">
        <button type="button" data-f="all" class="${DC.f === 'all' ? 'on' : ''}">Todos (${rows.length})</button>
        <button type="button" data-f="venc" class="${DC.f === 'venc' ? 'on' : ''}">Vencidas (${overClients})</button>
        <button type="button" data-f="pend_rem" class="${DC.f === 'pend_rem' ? 'on' : ''}">Sin recordar hoy</button>
        <button type="button" data-f="nophone" class="${DC.f === 'nophone' ? 'on' : ''}">Sin WhatsApp</button>
      </div>
      <div class="row0" style="justify-content:flex-end">
        <button type="button" class="btn ghost" id="dcXlsx" style="min-height:38px;padding:.35rem .8rem;font-size:.85rem">Exportar Excel (.xlsx)</button>
      </div>
    </div>` : ''}

    <div class="list" id="dcL"></div>`;

  const getFiltered = () => {
    const t = typeof normTxt === 'function' ? normTxt(DC.q.trim()) : DC.q.trim().toLowerCase();
    return rows.filter(r => {
      if (DC.f === 'venc' && !(Number(r.vencidas || 0) > 0)) return false;
      if (DC.f === 'pend_rem' && sentToday.has(dcCustKey(r))) return false;
      if (DC.f === 'nophone' && (r.phone || '').trim()) return false;
      if (!t) return true;
      const hay = `${r.customer || ''} ${r.phone || ''}`;
      return (typeof normTxt === 'function' ? normTxt(hay) : hay.toLowerCase()).includes(t);
    });
  };

  const draw = () => {
    const list = getFiltered();
    if (!rows.length) {
      $('#dcL').innerHTML = '<div class="card"><p class="mut" style="margin:0">Nadie te debe nada por ahora. ¡Excelente!</p></div>';
      return;
    }
    $('#dcL').innerHTML = list.map(r => {
      const idx = rows.indexOf(r);
      const isOver = Number(r.vencidas || 0) > 0;
      const isSent = sentToday.has(dcCustKey(r));
      const dAge = diasDesde(r.desde);
      return `<div class="loan-item ${isOver ? 'ord-late' : ''}">
        <button type="button" class="loan-item-main" data-i="${idx}">
          <span style="flex:1;min-width:140px">
            <b>${esc(r.customer)}${isSent ? ' <span class="badge ok" style="font-size:.68rem;vertical-align:middle">Recordado hoy</span>' : ''}</b>
            <small style="display:block;color:var(--mut)">${r.num_ventas} ${r.num_ventas === 1 ? 'venta pendiente' : 'ventas pendientes'}${dAge != null ? ` · desde hace ${dAge} ${dAge === 1 ? 'día' : 'días'}` : ''}</small>
            ${isOver ? `<small class="bad" style="display:block"><b>${r.vencidas} ${r.vencidas === 1 ? 'vencida' : 'vencidas'} (${fmtCur(r.vencido_usd)})</b></small>` : (r.proxima_vence ? `<small style="display:block;color:var(--mut)">Próximo vencimiento: ${dmy(r.proxima_vence)}</small>` : '')}
          </span>
          <span class="n" style="flex:none">
            <b class="${isOver ? 'neg' : 'warn'}" style="display:block">${fmtCur(r.debt_usd)}</b>
            ${showBs ? `<small style="display:block;color:var(--mut)">${fmtSec(r.debt_usd * S.rate)}</small>` : ''}
          </span>
        </button>
        <div class="loan-item-foot">
          <small class="mut">${r.phone ? esc(r.phone) : 'Sin teléfono registrado'}</small>
          <div class="row0" style="gap:.4rem">
            <button type="button" class="btn ghost" data-wa="${idx}" data-nodelay="1" style="min-height:36px;padding:.25rem .7rem;font-size:.82rem">WhatsApp</button>
            <button type="button" class="btn" data-i="${idx}" data-nodelay="1" style="min-height:36px;padding:.25rem .8rem;font-size:.82rem">Registrar pago</button>
          </div>
        </div>
      </div>`;
    }).join('') || '<p class="mut">No hay clientes con ese filtro.</p>';
  };
  draw();

  if ($('#dcCfgPay')) $('#dcCfgPay').onclick = () => { SUB.fin = 'cuentas'; go('finanzas'); };
  if ($('#dcQ')) $('#dcQ').oninput = (e) => { DC.q = e.target.value; draw(); };
  if ($('#dcFChips')) {
    $('#dcFChips').onclick = (e) => {
      const b = e.target.closest('[data-f]'); if (!b) return;
      DC.f = b.dataset.f;
      document.querySelectorAll('#dcFChips button').forEach(x => x.classList.toggle('on', x === b));
      draw();
    };
  }
  if ($('#dcXlsx')) {
    $('#dcXlsx').onclick = () => run(async () => {
      const list = getFiltered();
      if (!list.length) return toast('No hay cuentas por cobrar para exportar', true);
      const cc = curCode(), sc = secSym();
      const sheetRows = [
        ['Cliente', 'Teléfono', 'Ventas pendientes', 'Vencidas', 'Desde', 'Días transcurridos', `Total por cobrar (${cc})`, `Saldo vencido (${cc})`, ...(showBs ? [`Total hoy (${sc})`] : [])],
        ...list.map(r => [
          r.customer || 'Cliente general',
          r.phone || '',
          Number(r.num_ventas || 0),
          Number(r.vencidas || 0),
          r.desde || '',
          diasDesde(r.desde) ?? '',
          Number(r.debt_usd || 0),
          Number(r.vencido_usd || 0),
          ...(showBs ? [Math.round(Number(r.debt_usd || 0) * S.rate * 100) / 100] : [])
        ])
      ];
      await exportExcelSheets(`cuentas_por_cobrar_${caracasDate()}.xlsx`, [{name: 'Por cobrar', rows: sheetRows}]);
    });
  }
  $('#dcL').onclick = (e) => {
    const waB = e.target.closest('[data-wa]');
    if (waB) { run(() => openDebtReminderSheet(rows[+waB.dataset.wa])); return; }
    const b = e.target.closest('[data-i]');
    if (b) run(() => debtSheet(rows[+b.dataset.i]));
  };
}

async function debtSheet(c) {
  let qb = db.from('ventas_resumen').select('id,sale_date,total_usd,paid_usd,due_date').eq('status', 'pendiente').order('sale_date').order('id');
  qb = c.customer_id === null ? qb.is('customer_id', null) : qb.eq('customer_id', c.customer_id);
  const [sales, accs] = await Promise.all([q(qb), loadActiveAccounts()]);
  const hoy = caracasDate(), bal = (s) => Math.max(0, Number(s.total_usd || 0) - Number(s.paid_usd || 0)), total = sales.reduce((a, s) => a + bal(s), 0);
  const bi = S.bimoneda !== false;

  openSheet(esc(c.customer), `<form id="dcForm" class="stack"><p><b>Deuda total: ${fmtCur(total)}</b>${bi && S.rate ? ' (' + fmtSec(total * S.rate) + ' a la tasa de hoy)' : ''}</p>
    <p class="mut" style="margin:0">Marca las ventas a cobrar (toca la flecha <b>&rsaquo;</b> si deseas abrir una venta). Si el abono no alcanza para todas, se saldan primero las más antiguas.</p>
    <div class="list" id="dcS">${sales.map(s => `<div class="item dc-sale-row"><label class="chk" style="flex:1;min-width:0"><input type="checkbox" data-s="${s.id}" checked><span><b>Venta #${s.id}</b>
      <small>${dmy(s.sale_date)}${s.due_date && s.due_date < hoy ? ' | <span class="bad">vencida</span>' : s.due_date ? ' | vence ' + dmy(s.due_date) : ''} | debe ${fmtCur(bal(s))}</small><small class="al" style="display:block"></small></span></label><button type="button" class="dc-go-sale" data-viewsale="${s.id}" data-nodelay="1" title="Abrir Venta #${s.id}" aria-label="Abrir Venta #${s.id}"><svg class="ic" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></button></div>`).join('')}</div>
    <label>Cuenta<select name="acc">${acctOpts(accs)}</select></label>
    <small id="dcAccBal" style="display:block;margin-top:-.45rem"></small>
    <div id="dcRateW" class="${bi ? '' : 'hidden'}">
      <label>Tasa de cambio (${esc(secSym())} por ${esc(curLabel())})<input name="rate" type="number" step="any" min="0.0001" value="${bi ? (S.rate || '') : 1}" ${bi ? '' : 'disabled'}></label>
    </div>
    <label>Método<select name="method"></select></label>
    <label id="dcAmtLbl">Monto del pago<input name="amount" type="number" step="0.01" min="0.01" required></label><p class="mut" id="dcSum"></p>
    <label>Referencia<input name="ref"></label>
    <div class="row">
      <button class="btn" type="submit" id="dcGo">Registrar pago</button>
      <button class="btn ghost" type="button" id="dcWa" data-nodelay="1">Recordar / WhatsApp</button>
    </div></form>`);

  const f = $('#sheet #dcForm') || $('#dcForm');
  const el = f.elements;
  const curAcc = () => accs.find(a => String(a.id) === el.acc.value);
  const cur = () => curAcc()?.currency || 'USD';
  const syncRateUI = () => {
    const needR = bi && cur() === 'VES';
    $('#dcRateW')?.classList.toggle('hidden', !needR);
    if (el.rate) el.rate.disabled = !needR;
    if ($('#dcAmtLbl')) $('#dcAmtLbl').firstChild.textContent = `Monto del pago (${cur() === 'VES' ? secSym() : curLabel()})`;
  };
  const factor = () => cur() === 'USD' ? 1 : (bi ? (+el.rate.value || 0) : 1);
  const chosen = (s) => document.querySelector(`[data-s="${s.id}"]`)?.checked;
  const selDebt = () => sales.filter(chosen).reduce((a, s) => a + bal(s), 0);
  const alloc = () => {
    const ft = factor();
    let rem = ft > 0 ? (num(el.amount.value) || 0) / ft : 0;
    return sales.map(s => {
      if (!chosen(s)) return {s, a: 0, st: ''};
      const a = Math.min(bal(s), Math.max(rem, 0));
      rem -= a;
      return {s, a, st: a >= bal(s) - 0.01 ? 'full' : a > 0.004 ? 'part' : 'none'};
    });
  };
  const paint = () => {
    syncRateUI();
    const ft = factor();
    const al = alloc(), usd = al.reduce((x, y) => x + y.a, 0), sel = selDebt(), over = ft > 0 ? (num(el.amount.value) || 0) / ft - sel : 0;
    al.forEach(x => {
      const l = document.querySelector(`[data-s="${x.s.id}"]`).closest('.item').querySelector('.al');
      l.className = 'al ' + (x.st === 'full' ? 'in' : x.st === 'part' ? 'warn' : 'mut');
      l.style.display = 'block';
      l.textContent = x.st === 'full' ? 'Se paga completa' : x.st === 'part' ? `Abono de ${fmtCur(x.a)}: queda abierta debiendo ${fmtCur(bal(x.s) - x.a)}` : x.st === 'none' ? 'No alcanza: queda pendiente' : '';
    });
    $('#dcSum').textContent = (cur() === 'VES' && !(ft > 0))
      ? 'Escribe una tasa de cambio válida para cobrar en bolívares.'
      : over > 0.02
        ? `El monto supera la deuda de las ventas elegidas por ${fmtCur(over)}.`
        : `Cobrarás ${fmtCur(usd)}. Quedan pendientes ${fmtCur(Math.max(sel - usd, 0))} de las ventas elegidas.`;
    if ($('#dcAccBal')) $('#dcAccBal').innerHTML = accBalanceLine(curAcc(), 0, false);
  };
  const fillM = () => { el.method.innerHTML = optList(accMethods(curAcc())); };
  let pf = factor();
  const fill = () => { syncRateUI(); pf = factor(); el.amount.value = (selDebt() * (pf || 1)).toFixed(2); paint(); };
  const conv = () => { syncRateUI(); const nf = factor(), usd = pf ? (num(el.amount.value) || 0) / pf : selDebt(); pf = nf; if (nf > 0) el.amount.value = (usd * nf).toFixed(2); paint(); };
  fillM(); fill();
  $('#dcS').addEventListener('change', fill);
  $('#dcS').addEventListener('click', (e) => {
    const goBtn = e.target.closest('[data-viewsale]');
    if (!goBtn) return;
    e.preventDefault();
    e.stopPropagation();
    const sid = +goBtn.dataset.viewsale;
    if (sid && typeof saleSheet === 'function') {
      run(() => saleSheet(sid, {backLabel: '‹ Volver a deuda', onBack: () => debtSheet(c)}));
    }
  });
  el.acc.onchange = () => { fillM(); conv(); };
  if (el.rate) el.rate.oninput = conv;
  el.amount.oninput = paint;

  f.onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const ids = sales.filter(chosen).map(s => s.id); if (!ids.length) throw new Error('Marca al menos una venta');
      const a = curAcc();
      if (!a) throw new Error('Selecciona una cuenta válida');
      const amtOrig = num(el.amount.value);
      const isVes = a.currency === 'VES';
      const rt = isVes ? (+el.rate.value || 0) : (bi ? (S.rate || 1) : 1);
      if (isVes && !(rt > 0)) throw new Error('Escribe una tasa de cambio válida para cobrar en bolívares');
      const paidUsd = isVes ? (amtOrig / rt) : amtOrig;
      const prevDebt = selDebt();
      const refVal = el.ref.value.trim() || null;
      const res = await q(db.rpc('cobrar_ventas', {p_sale_ids: ids, p_account_id: +el.acc.value, p_method: el.method.value, p_amount: amtOrig, p_reference: refVal, p_rate: rt}));
      toast(`Cobro registrado: ${res.pagadas} ${res.pagadas === 1 ? 'venta pagada completa' : 'ventas pagadas completas'}${res.abonadas ? ' y 1 con abono' : ''}`);
      render();
      if (typeof showPaymentReceipt === 'function') {
        const listLbl = ids.length === 1 ? `Venta #${ids[0]}` : `${ids.length} ventas (${ids.map(x => '#' + x).join(', ')})`;
        await showPaymentReceipt({
          customer: c.customer || 'Cliente general',
          phone: c.phone || '',
          date: caracasDate(),
          created_at: new Date().toISOString(),
          concept: 'Abono a ' + listLbl,
          prevBalanceUsd: prevDebt,
          paidUsd: Math.round(paidUsd * 100) / 100,
          paidOrig: amtOrig,
          paidCur: a.currency || 'USD',
          methodLabel: METHODS[el.method.value] || el.method.value,
          accountName: a.name || '',
          reference: refVal,
          remainingUsd: Math.max(0, Number(res.pendiente_usd ?? (prevDebt - paidUsd))),
          rate: rt
        });
      } else {
        closeSheet();
      }
    });
  };
  $('#dcWa').onclick = () => run(() => openDebtReminderSheet(c));
}

// ---------- Módulos opcionales (se activan en Configuración > Negocio) ----------
async function loadFlags() {
  try { const s = await q(db.from('settings').select('enable_planning,enable_payroll').eq('id', 1).single()); S.flags = {planning: s.enable_planning !== false, payroll: s.enable_payroll !== false}; }
  catch (e) { S.flags = {planning: true, payroll: true}; }
}
