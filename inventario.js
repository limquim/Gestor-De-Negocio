// Inventario v2: resumen, filtros, kardex por producto, conteo físico y ajustes valorados
const INV = {rows: [], q: '', type: 'all', low: false, exp: false};
const REF = {purchase: 'Compra', sale: 'Venta', production: 'Producción', apertura: 'Apertura', ajuste_masivo: 'Ajuste masivo'};
const refLabel = (m) => m.ref_type ? (REF[m.ref_type] ? `${REF[m.ref_type]}${m.ref_id ? ' #' + m.ref_id : ''}` : `${m.ref_type}${m.ref_id ? ' #' + m.ref_id : ''}`) : '-';
const fdate = (d) => new Date(d).toLocaleString('es-VE', {dateStyle: 'short', timeStyle: 'short'});


// Identifica categorías de insumos / producción (no venta regular al público)
function isNonSaleCatObj(cat) {
  if (!cat) return false;
  if (cat.sells_regularly === false) return true;
  const n = String(cat.name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  return /^(materias?\s*primas?|sub[\s-]*productos?|insumos?|envases?|empaques?)/.test(n);
}

function isRawMaterialProd(p) {
  if (!p || p.is_combo || p.is_service) return false;
  if (p.product_categories && isNonSaleCatObj(p.product_categories)) return true;
  if (p.sells_regularly === false) return true;
  return false;
}

// Orden predeterminado de categorías: Producto terminado, Materia prima, Sub producto, luego personalizadas A-Z
function sortProductCategories(cats) {
  const rank = (name) => {
    const n = String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    if (/^productos?\s*terminados?$/.test(n)) return 1;
    if (/^materias?\s*primas?$/.test(n)) return 2;
    if (/^sub[\s-]*productos?$/.test(n)) return 3;
    return 10;
  };
  return [...(cats || [])].sort((a, b) => {
    const ra = rank(a?.name), rb = rank(b?.name);
    if (ra !== rb) return ra - rb;
    return String(a?.name || '').localeCompare(String(b?.name || ''), 'es');
  });
}

// Evalúa fecha de vencimiento opcional (devuelve null si el producto no maneja vencimiento)
function expiryBadge(isoDate, compact = false) {
  if (!isoDate) return null;
  const hoy = typeof caracasDate === 'function' ? caracasDate() : new Date().toISOString().slice(0, 10);
  const d1 = new Date(hoy + 'T12:00:00');
  const d2 = new Date(String(isoDate).slice(0, 10) + 'T12:00:00');
  if (isNaN(d2.getTime())) return null;
  const diff = Math.round((d2 - d1) / 86400000);
  const lblDate = typeof dmy === 'function' ? dmy(String(isoDate).slice(0, 10)) : String(isoDate).slice(0, 10);
  if (diff < 0) return {cls: 'bad', state: 'expired', days: diff, text: compact ? `Vencido (${lblDate})` : `Vencido el ${lblDate}`};
  if (diff === 0) return {cls: 'bad', state: 'soon', days: 0, text: `Vence hoy (${lblDate})`};
  if (diff <= 15) return {cls: 'warn', state: 'soon', days: diff, text: `Vence en ${diff} ${diff === 1 ? 'día' : 'días'} (${lblDate})`};
  return {cls: 'mut', state: 'ok', days: diff, text: `Vence: ${lblDate}`};
}


// Formatea stock en bultos/cajas + unidades sueltas (solo si el módulo Bultos está activo y el producto define empaque)
function packPlural(name, n) {
  const s = String(name || 'bulto').trim() || 'bulto';
  if (Math.abs(n) === 1) return s;
  return /s$/i.test(s) ? s : (s + 's');
}
function packBreakdown(stockUnits, unitsPerPack, packName, unitSym = 'und') {
  if (typeof hasMod === 'function' && !hasMod('packs')) return '';
  const upk = Number(unitsPerPack || 0);
  if (!(upk > 1)) return '';
  const st = Number(stockUnits || 0);
  if (st <= 0) return `0 ${packPlural(packName, 0)} (×${qty(upk)})`;
  const full = Math.floor((st + 1e-9) / upk);
  const rem = Math.round((st - full * upk) * 1000) / 1000;
  if (full > 0 && rem > 0.0005) return `${qty(full)} ${packPlural(packName, full)} + ${qty(rem)} ${unitSym}`;
  if (full > 0) return `${qty(full)} ${packPlural(packName, full)} (×${qty(upk)})`;
  return `${qty(rem)} ${unitSym} (<1 ${packName || 'bulto'})`;
}

// Calcula cuántos combos se pueden armar con el stock actual de sus componentes
function comboAvail(combo, stMap, prodMap) {
  if (!combo || !combo.is_combo || !Array.isArray(combo.combo_items) || !combo.combo_items.length) return 0;
  let minAvail = Infinity;
  for (const ci of combo.combo_items) {
    const cp = prodMap ? prodMap[ci.product_id] : null;
    if (cp && (cp.is_service || cp.track_inventory === false)) continue;
    const req = Number(ci.quantity || 0);
    if (!(req > 0)) continue;
    const st = Number(stMap?.[ci.product_id] || 0);
    minAvail = Math.min(minAvail, Math.floor((st + 1e-9) / req));
  }
  return minAvail === Infinity ? null : Math.max(0, minAvail);
}

// Calcula el costo total de un combo sumando el costo real de sus componentes
function comboCost(combo, prodMap) {
  if (!combo || !combo.is_combo || !Array.isArray(combo.combo_items) || !combo.combo_items.length) {
    return Number(combo?.auto_cost_usd ?? combo?.avg_cost_usd ?? combo?.manual_cost_usd ?? 0);
  }
  let sum = 0;
  for (const ci of combo.combo_items) {
    const cp = prodMap ? prodMap[ci.product_id] : null;
    const uc = Number(cp?.auto_cost_usd ?? cp?.avg_cost_usd ?? cp?.manual_cost_usd ?? 0);
    sum += uc * Number(ci.quantity || 0);
  }
  return Math.round(sum * 10000) / 10000;
}

// Resume los componentes de un combo (ej: "2× Harina + 1× Aceite")
function comboSummaryText(combo, prodMap) {
  if (!combo || !Array.isArray(combo.combo_items) || !combo.combo_items.length) return '';
  return combo.combo_items.map(ci => {
    const nm = prodMap?.[ci.product_id]?.name || ('#' + ci.product_id);
    return `${qty(ci.quantity)}× ${nm}`;
  }).join(' + ');
}

// Devuelve un Set con IDs de productos que NO controlan inventario (insumos libres, servicios o combos)
async function getUntrackedIds() {
  try {
    const res = await db.from('products').select('id,is_service,is_combo,track_inventory').eq('active', true);
    const list = res.error ? [] : (res.data || []);
    return new Set(list.filter(p => p.track_inventory === false || p.is_service || p.is_combo).map(p => Number(p.id)));
  } catch (e) {
    return new Set();
  }
}

async function viewInventario2() {
  const [rawRows, moves, untrSet] = await Promise.all([
    q(db.from('stock_actual').select('*').order('name')),
    q(db.from('inventory_movements').select('movement_type,quantity,unit_cost_usd,ref_type,ref_id,notes,created_at,products(name)').order('created_at', {ascending: false}).limit(10)),
    getUntrackedIds()
  ]);
  const rows = rawRows.filter(x => !untrSet.has(Number(x.product_id)));
  INV.rows = rows;
  const valor = rows.reduce((a, x) => a + Number(x.valor_usd || 0), 0);
  const agotados = rows.filter(x => Number(x.stock) <= 0).length;
  const bajos = rows.filter(x => Number(x.stock) > 0 && x.bajo_minimo).length;
  const hasAnyExpiry = rows.some(x => !!x.expiry_date);
  const expAlert = rows.filter(x => { const eb = expiryBadge(x.expiry_date); return eb && (eb.state === 'expired' || eb.state === 'soon'); }).length;
  if (!hasAnyExpiry) INV.exp = false;
  const cats = [...new Map(rows.filter(x => x.category_id).map(x => [x.category_id, x.category])).entries()];
  const chips = cats.map(([k, v]) => `<button data-t="${k}">${esc(v)}</button>`).join('');
  const mrows = moves.map(m => `<tr><td>${fdate(m.created_at)}</td><td>${esc(m.products?.name)}</td><td>${MOV[m.movement_type]}</td>
    <td>${refLabel(m)}</td><td class="n ${m.quantity > 0 ? 'in' : 'outq'}">${m.quantity > 0 ? '+' : ''}${qty(m.quantity)}</td>
    <td class="n">${m.unit_cost_usd != null ? fmt(m.unit_cost_usd) : '-'}</td><td>${esc(m.notes)}</td></tr>`).join('');

  $('#view').innerHTML = `
  <div class="stats">
    <div class="stat"><span>Valor del inventario</span><b>${fmtCur(valor)}</b><span>${S.rate ? fmt(valor * S.rate) + ' Bs' : 'Sin tasa cargada'}</span></div>
    <div class="stat"><span>Productos activos</span><b>${rows.length}</b></div>
    <div class="stat warn"><span>Bajo el mínimo</span><b>${bajos}</b></div>
    <div class="stat bad"><span>Agotados</span><b>${agotados}</b></div>
    ${expAlert > 0 ? `<div class="stat bad"><span>Por vencer / vencidos</span><b>${expAlert}</b></div>` : ''}
  </div>
  <div class="row" style="margin:0 0 .8rem">
    ${['admin', 'contador'].includes(S.role || 'admin') ? `<button class="btn ghost" data-go="apertura">Saldos iniciales</button>` : ''}
    <button type="button" class="btn ghost" id="invXlsx">Exportar inventario (Excel)</button>
  </div>
  <div class="card">
    <div class="toolbar">
      <div class="scan-row" style="flex:1;min-width:210px"><input id="invQ" type="search" placeholder="Buscar por nombre o código"><button type="button" class="icon-btn scan-btn" id="invScan" title="Escanear código de barras" aria-label="Escanear código de barras">${SCAN_ICO}</button></div>
      <div class="chips" id="invT"><button data-t="all" class="on">Todos</button>${chips}</div>
      <label class="chk"><input type="checkbox" id="invLow" ${INV.low ? 'checked' : ''}> Solo bajo mínimo</label>
      ${hasAnyExpiry ? `<label class="chk"><input type="checkbox" id="invExp" ${INV.exp ? 'checked' : ''}> Por vencer / vencidos</label>` : ''}
    </div>
    <div class="scroll" id="invTable"></div>
  </div>
  <div class="card hidden" id="kardex"></div>
  <details class="card" id="movBox"><summary>Registrar movimiento o conteo físico</summary>
    ${rows.length ? `<form id="mForm"><div class="grid">
      <div class="stack" style="gap:.3rem;grid-column:1/-1">
        <span style="font-size:.85rem;font-weight:600;color:var(--mut)">Producto</span>
        <input type="hidden" name="product_id" id="mProdId" value="">
        <div id="mProdPicker"></div>
      </div>
      <label>Movimiento<select name="kind">
        <option value="in">Entrada / ajuste de ingreso</option>
        <option value="out">Salida o corrección</option>
        <option value="merma">Merma o pérdida</option>
        <option value="count">Conteo físico (cantidad real)</option>
      </select></label>
      <label id="mModeW" class="hidden">Ingresar en<select name="qty_mode" id="mMode"><option value="unit">Unidades</option><option value="pack">Bultos / Cajas</option></select></label>
      <label id="mQtyLbl">Cantidad<input name="qty" type="number" step="0.001" min="0" required></label>
      <label id="mCostLbl">Costo unitario de entrada (${esc(curLabel())})<input name="unit_cost" id="mCost" type="number" step="0.0001" min="0" required></label>
      <label>Nota<input name="notes" placeholder="Ej: derrame en bodega"></label></div>
      <p class="mut" id="mValInfo" style="margin-top:.5rem"></p>
      <p class="mut" id="mHint">En ingreso puedes indicar el costo unitario y se recalculará el costo promedio. En salida se aplica automáticamente el costo actual del producto.</p>
      <div class="row"><button class="btn" type="submit">Registrar</button></div></form>` : '<p class="mut">Primero crea productos en la pestaña Productos.</p>'}
  </details>
  <div class="card"><h2>Últimos movimientos</h2>
    ${moves.length ? `<div class="scroll"><table><thead><tr><th>Fecha</th><th>Producto</th><th>Tipo</th><th>Origen</th><th class="n">Cantidad</th><th class="n">Costo ${esc(curLabel())}</th><th>Nota</th></tr></thead><tbody>${mrows}</tbody></table></div>` : '<p class="mut">Aún no hay movimientos.</p>'}</div>`;

  drawInvTable();
  $('#invQ').oninput = (e) => { INV.q = e.target.value; drawInvTable(); };
  $('#invScan').onclick = () => openScanner({
    title: 'Buscar en existencias',
    continuous: false,
    onCode: (code) => {
      const hit = findBySku(INV.rows, code);
      INV.q = hit ? (hit.sku || hit.name) : code;
      INV.type = 'all'; INV.low = false; INV.exp = false;
      $('#invQ').value = INV.q;
      $('#invLow').checked = false;
      if ($('#invExp')) $('#invExp').checked = false;
      document.querySelectorAll('#invT button').forEach(x => x.classList.toggle('on', x.dataset.t === 'all'));
      drawInvTable();
      return hit
        ? {ok: true, msg: `${hit.name} — Stock: ${qty(hit.stock)} ${hit.unit}`}
        : {ok: false, msg: 'Sin producto con código ' + code};
    }
  });
  if ($('#invXlsx')) $('#invXlsx').onclick = () => run(async () => {
    if (!INV.rows.length) return toast('No hay productos en existencias para exportar', true);
    const cc = curCode(), sc = secSym();
    const packsOn = typeof hasMod === 'function' && hasMod('packs');
    const sheetRows = [
      ['Código', 'Producto', 'Categoría', 'Unidad', 'Stock', ...(packsOn ? ['Equiv. Bultos/Cajas'] : []), 'Mínimo', `Costo ${cc}`, `Precio venta ${cc}`, `Valor total ${cc}`, `Valor ${sc}`, 'Vencimiento', 'Estado'],
      ...INV.rows.map(x => {
        const st = Number(x.stock || 0), val = Number(x.valor_usd || 0);
        const state = st <= 0 ? 'Agotado' : x.bajo_minimo ? 'Bajo mínimo' : 'Disponible';
        const pkTxt = packsOn ? packBreakdown(st, x.units_per_pack, x.pack_name, x.unit) : '';
        return [x.sku || '', x.name, x.category || '', x.unit || '', st, ...(packsOn ? [pkTxt] : []), Number(x.min_stock || 0), Number(x.avg_cost_usd || 0), Number(x.sale_price_usd || 0), val, S.rate ? Math.round(val * S.rate * 100) / 100 : '', x.expiry_date || '', state];
      })
    ];
    await exportExcelSheets(`inventario_valorado_${caracasDate()}.xlsx`, [{name: 'Existencias', rows: sheetRows}]);
  });
  $('#invLow').onchange = (e) => { INV.low = e.target.checked; drawInvTable(); };
  if ($('#invExp')) $('#invExp').onchange = (e) => { INV.exp = e.target.checked; drawInvTable(); };
  $('#invT').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    INV.type = b.dataset.t;
    document.querySelectorAll('#invT button').forEach(x => x.classList.toggle('on', x === b));
    drawInvTable();
  };

  const form = $('#mForm');
  const syncMovUI = (resetCost = false) => {
    if (!form) return;
    const pid = +form.elements.product_id.value;
    const kind = form.elements.kind.value;
    const p = INV.rows.find(x => Number(x.product_id) === pid);
    if (!p) {
      if ($('#mModeW')) $('#mModeW').classList.add('hidden');
      if ($('#mValInfo')) $('#mValInfo').innerHTML = '<span class="mut">Busca y selecciona un producto arriba para ver su stock y costo actual.</span>';
      return;
    }
    const curCost = Number(p.avg_cost_usd || 0);
    const curStock = Number(p.stock || 0);
    const costInp = $('#mCost');
    const costLbl = $('#mCostLbl');
    const modeW = $('#mModeW'), modeSel = $('#mMode'), qtyLbl = $('#mQtyLbl');
    const upk = (typeof hasMod === 'function' && hasMod('packs') && Number(p.units_per_pack) > 1) ? Number(p.units_per_pack) : 0;
    const pName = p.pack_name || 'bulto';

    if (modeW && modeSel) {
      if (upk > 1) {
        modeW.classList.remove('hidden');
        modeSel.options[0].textContent = `Unidades (${p.unit})`;
        modeSel.options[1].textContent = `${packPlural(pName, 2)} (×${qty(upk)} ${p.unit})`;
      } else {
        modeW.classList.add('hidden');
        modeSel.value = 'unit';
      }
    }
    const usePack = upk > 1 && modeSel && modeSel.value === 'pack';
    const mult = usePack ? upk : 1;
    if (qtyLbl) qtyLbl.firstChild.textContent = usePack ? `Cantidad (${packPlural(pName, 2)})` : `Cantidad (${p.unit})`;

    if (kind === 'in') {
      costLbl.firstChild.textContent = usePack ? `Costo por ${pName} (${curLabel()})` : `Costo unitario de entrada (${curLabel()})`;
      costInp.readOnly = false;
      costInp.disabled = false;
      if (resetCost || costInp.value === '') costInp.value = curCost > 0 ? Math.round(curCost * mult * 10000) / 10000 : 0;
    } else {
      costLbl.firstChild.textContent = kind === 'count' ? `Costo actual del producto (${curLabel()})` : `Costo de salida (fijo actual ${curLabel()})`;
      costInp.value = curCost;
      costInp.readOnly = true;
      costInp.disabled = true;
    }

    const rawQ = +form.elements.qty.value || 0;
    const qv = Math.round(rawQ * mult * 1000) / 1000;
    const uc = kind === 'in' ? ((+costInp.value || 0) / mult) : curCost;
    const pkNote = usePack && rawQ > 0 ? ` (${qty(rawQ)} ${packPlural(pName, rawQ)} = <b>${qty(qv)} ${esc(p.unit)}</b>)` : '';
    if (kind === 'in') {
      const tot = qv * uc;
      const newAvg = (Math.max(curStock, 0) + qv) > 0
        ? ((Math.max(curStock, 0) * curCost) + (qv * uc)) / (Math.max(curStock, 0) + qv)
        : uc;
      $('#mValInfo').innerHTML = qv > 0
        ? `Valor de entrada${pkNote}: <b>${fmtCur(tot)}</b>${S.rate ? ' (' + fmt(tot * S.rate) + ' Bs)' : ''} | Costo unit: <b>${fmtCur(uc, 4)}</b> | Nuevo prom: <b>${fmtCur(newAvg, 4)}</b>`
        : `Costo actual: ${fmtCur(curCost, 4)} | Stock actual: ${qty(curStock)} ${esc(p.unit)}${upk > 1 ? ' (' + esc(packBreakdown(curStock, upk, pName, p.unit)) + ')' : ''}`;
    } else if (kind === 'count') {
      const diff = Math.round((qv - curStock) * 1000) / 1000;
      $('#mValInfo').innerHTML = `Stock en sistema: <b>${qty(curStock)} ${esc(p.unit)}</b>${pkNote} | Diferencia: <b>${diff >= 0 ? '+' : ''}${qty(diff)}</b> (${fmtCur(Math.abs(diff) * curCost)})`;
    } else {
      const tot = qv * curCost;
      $('#mValInfo').innerHTML = qv > 0
        ? `Salida${pkNote} al costo actual (${fmtCur(curCost, 4)}): <b>${fmtCur(tot)}</b>${S.rate ? ' (' + fmt(tot * S.rate) + ' Bs)' : ''} | Stock restante: <b>${qty(curStock - qv)} ${esc(p.unit)}</b>`
        : `Sale al costo actual: <b>${fmtCur(curCost, 4)}</b> | Disponible: ${qty(curStock)} ${esc(p.unit)}`;
    }
  };

  let movPicker = null;
  if (form) {
    // Buscador compacto de productos para movimientos / conteo físico (sin lista desplegable larga)
    const mountInvMovePicker = () => {
      const wrapEl = $('#mProdPicker'), hid = $('#mProdId');
      if (!wrapEl || !hid) return {setSelected() {}};
      let openSearch = true;
      const findRow = (id) => id ? (INV.rows.find(x => String(x.product_id) === String(id)) || null) : null;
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
        const t = normTxt(qStr.trim());
        if (!t) { resEl.innerHTML = ''; return; }
        const hits = INV.rows.filter(x => normTxt(`${x.name} ${x.sku || ''} ${x.category || ''}`).includes(t));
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
            <div class="row0" style="gap:.4rem">
              <input type="search" class="fp-q" placeholder="Escribe nombre o código del producto..." autocomplete="off" style="flex:1;margin:0">
              ${sel ? '<button type="button" class="lnk fp-cancel" style="padding:0 .25rem;font-size:.82rem;white-space:nowrap">Cancelar</button>' : ''}
            </div>
            <div class="list fp-res" style="gap:.35rem"></div>
          </div>`;
          const qInp = wrapEl.querySelector('.fp-q');
          const cBtn = wrapEl.querySelector('.fp-cancel');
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

    movPicker = mountInvMovePicker();
    syncMovUI(true);
    form.elements.kind.onchange = () => syncMovUI(true);
    if ($('#mMode')) $('#mMode').onchange = () => syncMovUI(true);
    form.elements.qty.oninput = () => syncMovUI(false);
    $('#mCost').oninput = () => syncMovUI(false);

    form.onsubmit = (e) => {
      e.preventDefault();
      const f = new FormData(form), kind = f.get('kind'), rawN = +f.get('qty'), pid = +f.get('product_id');
      const p = INV.rows.find(x => Number(x.product_id) === pid);
      if (!pid || !p) return toast('Busca y selecciona un producto primero', true);
      const upk = (typeof hasMod === 'function' && hasMod('packs') && Number(p?.units_per_pack) > 1) ? Number(p.units_per_pack) : 0;
      const usePack = upk > 1 && f.get('qty_mode') === 'pack';
      const mult = usePack ? upk : 1;
      const n = Math.round(rawN * mult * 1000) / 1000;
      run(async () => {
        if (kind !== 'count' && !(n > 0)) throw new Error('La cantidad debe ser mayor que cero');
        const delta = Math.round((kind === 'in' ? n : kind === 'count' ? n - Number(p.stock) : -n) * 1000) / 1000;
        if (!delta) throw new Error('El conteo coincide con el sistema: no hay nada que ajustar');
        const unitCost = kind === 'in'
          ? Math.max(0, Number($('#mCost').value || 0) / mult)
          : (Number(p.avg_cost_usd) || 0);
        const packTag = usePack ? `${qty(rawN)} ${packPlural(p.pack_name || 'bulto', rawN)} × ${qty(upk)}` : '';
        const userNote = f.get('notes').trim();
        const beforeCosts = (kind === 'in' && typeof snapshotProductCosts === 'function') ? await snapshotProductCosts() : null;
        await q(db.from('inventory_movements').insert({
          product_id: pid,
          movement_type: kind === 'merma' ? 'merma' : 'ajuste',
          quantity: delta,
          unit_cost_usd: Math.round(unitCost * 10000) / 10000,
          notes: [userNote || (kind === 'count' ? 'Conteo físico' : ''), packTag].filter(Boolean).join(' · ') || null
        }));
        toast(kind === 'count' ? 'Conteo aplicado: ajuste de ' + qty(delta) : 'Movimiento registrado'); render();
        if (beforeCosts && typeof checkPurchaseCostImpact === 'function') {
          await checkPurchaseCostImpact(beforeCosts, [pid], {title: 'Ingreso en inventario'});
        }
      });
    };
  }

  $('#invTable').onclick = (e) => {
    const b = e.target.closest('[data-kx],[data-adj]'); if (!b) return;
    if (b.dataset.kx) run(() => showKardex(b.dataset.kx));
    if (b.dataset.adj && $('#mForm')) {
      $('#movBox').open = true;
      if (movPicker) movPicker.setSelected(b.dataset.adj, {focusQty: true});
      else { $('#mForm').elements.product_id.value = b.dataset.adj; syncMovUI(true); }
      $('#movBox').scrollIntoView({behavior: 'smooth'});
    }
  };
}

function drawInvTable() {
  const t = normTxt(INV.q.trim());
  const rows = INV.rows.filter(x => {
    if (INV.type !== 'all' && String(x.category_id) !== INV.type) return false;
    if (INV.low && !x.bajo_minimo) return false;
    if (INV.exp) {
      const eb = expiryBadge(x.expiry_date);
      if (!eb || (eb.state !== 'expired' && eb.state !== 'soon')) return false;
    }
    return !t || normTxt(`${x.name} ${x.sku || ''} ${x.category || ''}`).includes(t);
  });
  const body = rows.map(x => {
    const st = Number(x.stock), mn = Number(x.min_stock);
    const state = st <= 0 ? 'out' : x.bajo_minimo ? 'low' : 'ok';
    const pct = st <= 0 ? 0 : mn > 0 ? Math.min(100, st / (mn * 2) * 100) : 100;
    const lbl = {out: 'Agotado', low: 'Bajo mínimo', ok: 'Disponible'}[state];
    const eb = expiryBadge(x.expiry_date, true);
    return `<tr><td>${esc(x.name)}<small>${esc(x.sku)}</small>${eb ? `<small class="${eb.cls}">${esc(eb.text)}</small>` : ''}</td><td>${esc(x.category || '-')}</td>
      <td class="n"><b class="inv-st-num ${state === 'out' ? 'outq' : state === 'ok' ? 'in' : ''}">${qty(st)}</b> ${esc(x.unit)}${packBreakdown(st, x.units_per_pack, x.pack_name, x.unit) ? `<small>${esc(packBreakdown(st, x.units_per_pack, x.pack_name, x.unit))}</small>` : ''}<div class="bar"><i class="${state}" style="width:${pct}%"></i></div></td>
      <td class="n">${qty(mn)}</td><td class="n">${fmt(x.avg_cost_usd)}</td><td class="n">${fmt(x.valor_usd)}</td>
      <td class="n">${S.rate ? fmt(x.valor_usd * S.rate) : '-'}</td><td><span class="badge ${state === 'ok' ? 'ok' : state}">${lbl}</span></td>
      <td><button class="lnk" data-kx="${x.product_id}">Kardex</button><button class="lnk" data-adj="${x.product_id}">Ajustar</button></td></tr>`;
  }).join('');
  $('#invTable').innerHTML = rows.length
    ? `<table><thead><tr><th>Producto</th><th>Tipo</th><th class="n">Stock</th><th class="n">Mínimo</th><th class="n">Costo ${esc(curLabel())}</th><th class="n">Valor ${esc(curLabel())}</th><th class="n">Valor ${esc(secSym())}</th><th>Estado</th><th></th></tr></thead><tbody>${body}</tbody></table>`
    : '<p class="mut">No hay productos con ese filtro.</p>';
}

async function showKardex(id) {
  const p = INV.rows.find(x => x.product_id == id);
  const ms = await q(db.from('inventory_movements').select('id,movement_type,quantity,unit_cost_usd,ref_type,ref_id,notes,created_at')
    .eq('product_id', id).order('created_at', {ascending: true}).order('id', {ascending: true}).limit(1000));
  let bal = 0;
  const rows = ms.map(m => { bal += Number(m.quantity); return {...m, bal}; }).reverse().map(m => `<tr><td>${fdate(m.created_at)}</td>
    <td>${MOV[m.movement_type]}</td><td>${refLabel(m)}</td><td class="n in">${m.quantity > 0 ? qty(m.quantity) : ''}</td>
    <td class="n outq">${m.quantity < 0 ? qty(-m.quantity) : ''}</td><td class="n"><b>${qty(m.bal)}</b></td>
    <td class="n">${m.unit_cost_usd != null ? fmt(m.unit_cost_usd) : '-'}</td><td>${esc(m.notes)}</td></tr>`).join('');
  const k = $('#kardex');
  k.classList.remove('hidden');
  k.innerHTML = `<div class="title-row"><h2>Kardex de ${esc(p.name)}</h2><button class="btn ghost" id="kxClose">Cerrar</button></div>
    ${ms.length ? `<div class="scroll"><table><thead><tr><th>Fecha</th><th>Movimiento</th><th>Origen</th><th class="n">Entra</th><th class="n">Sale</th><th class="n">Saldo</th><th class="n">Costo ${esc(curLabel())}</th><th>Nota</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="mut">Este producto aún no tiene movimientos.</p>'}`;
  $('#kxClose').onclick = () => k.classList.add('hidden');
  k.scrollIntoView({behavior: 'smooth'});
}
views.inventario = viewInventario2;

// ---------- Productos (formulario completo con categoría, impuesto y foto opcional) ----------
const PR2 = {q: '', cat: 'all', catOpen: false};
const FILTER_ICO = '<svg class="ic" viewBox="0 0 24 24"><path d="M3 5h18l-7 8v6l-4-2v-4z"/></svg>';
function compressImage(file, max = 800) {
  return new Promise((res, rej) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      c.toBlob(b => b ? res(b) : rej(new Error('No se pudo procesar la foto')), 'image/jpeg', 0.8);
    };
    img.onerror = () => rej(new Error('No se pudo leer la imagen'));
    img.src = url;
  });
}

async function viewProductos2() {
  const [prods, stockRows, catsRaw, units, taxes, set] = await Promise.all([
    q(db.from('products').select('*, product_categories(name,sells_regularly), taxes(name)').eq('active', true).order('name')),
    q(db.from('stock_actual').select('product_id,stock')),
    q(db.from('product_categories').select('id,name,sells_regularly').eq('active', true).order('name')),
    q(db.from('units').select('symbol,name').eq('active', true).order('name')),
    q(db.from('taxes').select('id,name,percent,is_default').eq('active', true).order('name')),
    q(db.from('settings').select('enable_product_photos').eq('id', 1).single())
  ]);
  const cats = sortProductCategories(catsRaw);
  const stMap = Object.fromEntries(stockRows.map(s => [s.product_id, Number(s.stock || 0)]));
  const regProds = prods.filter(p => !p.is_combo);
  const D = {cats, units, taxes, photos: !!set.enable_product_photos, allProds: regProds, stMap};
  const validCatIds = new Set(cats.map(c => String(c.id)));
  if (PR2.cat !== 'all' && PR2.cat !== 'null' && !validCatIds.has(String(PR2.cat))) PR2.cat = 'all';
  const catCounts = {};
  let noCatCount = 0;
  regProds.forEach(p => {
    if (p.category_id == null || !validCatIds.has(String(p.category_id))) noCatCount++;
    else catCounts[String(p.category_id)] = (catCounts[String(p.category_id)] || 0) + 1;
  });

  $('#view').innerHTML = `<div class="stack" style="gap:.6rem;margin-bottom:.8rem">
      <div class="row0" style="gap:.5rem">
        <button type="button" class="btn" id="prAddTop" style="flex:1">+ Nuevo producto</button>
      </div>
      <div class="scan-row">
        <input id="prQ" type="search" placeholder="Buscar producto o escanear código" value="${esc(PR2.q)}">
        <button type="button" class="icon-btn scan-btn" id="prScan" title="Escanear código de barras" aria-label="Escanear código de barras">${SCAN_ICO}</button>
        <button type="button" class="icon-btn filter-btn ${PR2.cat !== 'all' ? 'on' : ''}" id="prCatBtn" title="Filtrar por categoría" aria-label="Filtrar por categoría">${FILTER_ICO}</button>
      </div>
      <div id="prCatPanel" class="cat-inline stack ${PR2.catOpen ? '' : 'hidden'}" style="gap:.45rem">
        <div class="title-row">
          <small class="mut"><b>Filtrar por categoría</b></small>
          <button type="button" class="lnk ${PR2.cat !== 'all' ? '' : 'hidden'}" id="prCatReset" style="padding:0;font-size:.82rem">Ver todas</button>
        </div>
        <div class="chips" id="prCatChips">
          <button type="button" data-pcat="all" class="${PR2.cat === 'all' ? 'on' : ''}">Todas (${regProds.length})</button>
          ${cats.map(c => `<button type="button" data-pcat="${c.id}" class="${String(PR2.cat) === String(c.id) ? 'on' : ''}">${esc(c.name)} (${catCounts[String(c.id)] || 0})</button>`).join('')}
          ${noCatCount > 0 ? `<button type="button" data-pcat="null" class="${PR2.cat === 'null' ? 'on' : ''}">Sin categoría (${noCatCount})</button>` : ''}
        </div>
      </div>
      <div id="prCatActive" class="pr-flt-bar hidden"></div>
    </div>
    <div class="list" id="prList"></div><button class="fab" id="prAdd" aria-label="Nuevo producto">+</button>`;

  const syncCatUI = (shownCount) => {
    const btn = $('#prCatBtn'), panel = $('#prCatPanel'), actBar = $('#prCatActive');
    if (btn) btn.classList.toggle('on', PR2.cat !== 'all' || PR2.catOpen);
    if (panel) panel.classList.toggle('hidden', !PR2.catOpen);
    if ($('#prCatReset')) $('#prCatReset').classList.toggle('hidden', PR2.cat === 'all');
    document.querySelectorAll('#prCatChips [data-pcat]').forEach(x => {
      x.classList.toggle('on', String(x.dataset.pcat) === String(PR2.cat));
    });
    if (actBar) {
      if (PR2.cat === 'all') {
        actBar.classList.add('hidden');
        actBar.innerHTML = '';
      } else {
        const cname = PR2.cat === 'null' ? 'Sin categoría' : (cats.find(c => String(c.id) === String(PR2.cat))?.name || 'Categoría');
        actBar.classList.remove('hidden');
        actBar.innerHTML = `<span>Categoría: <b>${esc(cname)}</b> (${shownCount})</span><button type="button" class="lnk" id="prCatClr" style="padding:0;font-size:.82rem">Quitar filtro &times;</button>`;
        if ($('#prCatClr')) $('#prCatClr').onclick = () => { PR2.cat = 'all'; PR2.catOpen = false; draw(); };
      }
    }
  };

  const draw = () => {
    const t = normTxt(PR2.q.trim());
    const filtered = regProds.filter(p => {
      if (PR2.cat !== 'all') {
        const pidCat = (p.category_id == null || !validCatIds.has(String(p.category_id))) ? 'null' : String(p.category_id);
        if (pidCat !== String(PR2.cat)) return false;
      }
      return !t || normTxt(`${p.name} ${p.sku || ''}`).includes(t);
    });
    syncCatUI(filtered.length);
    $('#prList').innerHTML = filtered.map(p => {
      const c = Number(p.auto_cost_usd ?? p.avg_cost_usd ?? p.manual_cost_usd ?? 0), pr = Number(p.sale_price_usd || 0);
      const isRaw = isRawMaterialProd(p);
      const mg = pr > 0 && c > 0 ? Math.round((pr - c) / pr * 100) : null;
      const isTracked = !p.is_service && p.track_inventory !== false;
      const stVal = Number(stMap[p.id] || 0);
      const mnVal = Number(p.min_stock || 0);
      const stState = stVal <= 0 ? 'out' : (mnVal > 0 && stVal <= mnVal) ? 'low' : 'ok';
      const pkBr = isTracked ? packBreakdown(stVal, p.units_per_pack, p.pack_name, p.unit) : '';
      const stockPill = isTracked
        ? `<span class="pr-stock ${stState}" title="Existencia actual"><span class="pr-st-lbl">Stock</span><span class="pr-st-val"><b>${qty(stVal)}</b><span class="pr-st-unit">${esc(p.unit || 'und')}</span></span>${pkBr ? `<em class="pr-pk">${esc(pkBr)}</em>` : ''}</span>`
        : `<span class="pr-stock mut"><span class="pr-st-lbl">Tipo</span><small>${p.is_service ? 'Servicio' : 'Sin inv.'}</small></span>`;
      const eb = expiryBadge(p.expiry_date, true);
      const priceLine = (isRaw && pr <= 0)
        ? `Costo: <b>${fmtCur(c, 4)}</b>${S.bimoneda !== false && S.rate && c > 0 ? ' (' + fmt(c * S.rate) + ' Bs)' : ''} | <span class="mut">Insumo / uso en producción</span>`
        : `Precio: <b>${fmtCur(pr)}</b>${S.bimoneda !== false && S.rate ? ' (' + fmt(pr * S.rate) + ' Bs)' : ''}${c > 0 ? ' | Costo ' + fmt(c) : ''}${mg !== null ? ` | <span class="${mg < 0 ? 'bad' : 'in'}">${mg}% margen</span>` : ''}`;
      return `<button class="item" data-id="${p.id}">
      <span class="row0" style="flex:1;min-width:0">${D.photos && p.image_url ? `<img class="thumb" src="${esc(p.image_url)}" alt="">` : ''}<span style="min-width:0"><b>${esc(p.name)}</b>
      <small>${esc(p.sku || 'Sin código')} | ${esc(p.product_categories?.name || 'Sin categoría')}${eb ? ` | <span class="${eb.cls}">${esc(eb.text)}</span>` : ''}</small>
      <small>${priceLine}</small></span></span>
      ${stockPill}</button>`;
    }).join('') || `<p class="mut">${PR2.cat !== 'all' || PR2.q.trim() ? 'No hay productos con ese filtro.' : 'No hay productos. Pulsa + para crear el primero.'}</p>`;
  };
  draw();
  const handleProdScan = (code) => {
    const hit = findBySku(prods, code);
    if (hit) {
      if (hit.is_combo) {
        setTimeout(() => comboForm(hit, D), 260);
        return {ok: true, msg: 'Abriendo combo: ' + hit.name};
      }
      PR2.cat = 'all'; PR2.catOpen = false; PR2.q = hit.sku || hit.name; $('#prQ').value = PR2.q; draw();
      setTimeout(() => prodForm(hit, D), 260);
      return {ok: true, msg: 'Abriendo: ' + hit.name};
    }
    PR2.q = ''; $('#prQ').value = ''; draw();
    setTimeout(() => {
      if (confirm(`El código "${code}" no existe todavía. ¿Crear un producto nuevo con este código?`)) {
        prodForm(null, D, code);
      }
    }, 280);
    return {ok: false, msg: 'Código nuevo: ' + code};
  };
  $('#prQ').oninput = (e) => { PR2.q = e.target.value; draw(); };
  bindEnterSku($('#prQ'), (code) => { handleProdScan(code); return true; });
  $('#prScan').onclick = () => openScanner({title: 'Buscar o crear producto', continuous: false, onCode: handleProdScan});
  $('#prCatBtn').onclick = () => { PR2.catOpen = !PR2.catOpen; syncCatUI(document.querySelectorAll('#prList .item').length); };
  $('#prCatChips').onclick = (e) => {
    const b = e.target.closest('[data-pcat]'); if (!b) return;
    PR2.cat = b.dataset.pcat;
    PR2.catOpen = false;
    draw();
  };
  if ($('#prCatReset')) $('#prCatReset').onclick = () => { PR2.cat = 'all'; PR2.catOpen = false; draw(); };
  $('#prAdd').onclick = () => prodForm(null, D);
  if ($('#prAddTop')) $('#prAddTop').onclick = () => prodForm(null, D);
  $('#prList').onclick = (e) => { const b = e.target.closest('[data-id]'); if (b) prodForm(regProds.find(p => String(p.id) === b.dataset.id), D); };
}



// Crea una categoría nueva al vuelo desde el formulario de producto o combo y la selecciona automáticamente
function wireInlineCategoryCreator({btn, box, nameInp, regChk, saveBtn, cancelBtn, selectEl, catsArr}) {
  if (!btn || !box || !selectEl) return;
  const open = () => {
    box.classList.remove('hidden');
    nameInp.value = '';
    if (regChk) regChk.checked = true;
    setTimeout(() => nameInp.focus(), 40);
  };
  const close = () => {
    box.classList.add('hidden');
    nameInp.value = '';
  };
  btn.onclick = () => (box.classList.contains('hidden') ? open() : close());
  cancelBtn.onclick = close;
  const doSave = () => run(async () => {
    const raw = (nameInp.value || '').trim();
    if (!raw) throw new Error('Escribe el nombre de la categoría');
    const existing = (catsArr || []).find(c => String(c.name || '').trim().toLowerCase() === raw.toLowerCase());
    if (existing) {
      selectEl.value = String(existing.id);
      close();
      toast(`Categoría "${existing.name}" seleccionada`);
      return;
    }
    const created = await q(
      db.from('product_categories')
        .insert({name: raw, sells_regularly: regChk ? !!regChk.checked : true, active: true})
        .select('id,name,sells_regularly')
        .single()
    );
    catsArr.push(created);
    const sorted = sortProductCategories(catsArr);
    catsArr.length = 0;
    sorted.forEach(x => catsArr.push(x));
    selectEl.innerHTML = catsArr.map(c =>
      `<option value="${c.id}" ${String(c.id) === String(created.id) ? 'selected' : ''}>${esc(c.name)}</option>`
    ).join('') + `<option value="">Sin categoría</option>`;
    selectEl.value = String(created.id);
    selectEl.dispatchEvent(new Event('change', {bubbles: true}));
    close();
    toast(`Categoría "${created.name}" creada`);
  });
  saveBtn.onclick = doSave;
  if (regChk) {
    nameInp.addEventListener('input', () => {
      if (isNonSaleCatObj({name: nameInp.value})) regChk.checked = false;
    });
  }
  nameInp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); doSave(); }
    if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
}

function prodForm(p, D, preSku = '', copyFrom = null) {
  const {cats, units, taxes, photos} = D, defTax = taxes.find(t => t.is_default)?.id;
  const src = p || copyFrom;
  const isCopy = !p && !!copyFrom;
  const v = (k, d = '') => src ? (src[k] ?? d) : d;
  const sortedCats = sortProductCategories(cats);
  const defCatId = !src
    ? (sortedCats.find(c => /^productos?\s*terminados?$/i.test(String(c.name || '').trim()))?.id ?? '')
    : (v('category_id') ?? '');
  const initSku = isCopy ? '' : v('sku', preSku);
  const initName = isCopy ? (copyFrom.name + ' (copia)') : v('name');
  const initCost = isCopy ? (Number(copyFrom.manual_cost_usd) || Number(copyFrom.auto_cost_usd) || Number(copyFrom.avg_cost_usd) || 0) : v('manual_cost_usd', 0);
  const isSpecial = !!(src && (src.is_service || (src.track_inventory === false && !src.is_service)));
  const opt = (arr, val, key, label) => arr.map(o => `<option value="${o[key]}" ${String(o[key]) === String(val) ? 'selected' : ''}>${esc(label(o))}</option>`).join('');

  openSheet(p ? 'Editar producto' : (isCopy ? 'Duplicar producto' : 'Nuevo producto'), `<form id="pf" class="stack">
    ${isCopy ? `<div class="cat-inline" style="font-size:.86rem">Duplicando desde <b>${esc(copyFrom.name)}</b>. Cambia el nombre (ej: fragancia o color) y guarda como producto nuevo.</div>` : ''}

    <div class="pf-sec stack">
      <div class="pf-sec-title">1. Datos básicos</div>
      <label>Nombre del producto<input name="pname" value="${esc(initName)}" placeholder="Ej: Desinfectante Lavanda 1L" required></label>
      <div class="row0" style="align-items:flex-end;gap:.45rem">
        <label style="flex:1;margin:0">Categoría<select name="category_id">${opt(sortedCats, defCatId, 'id', c => c.name)}<option value="" ${String(defCatId) === '' ? 'selected' : ''}>Sin categoría</option></select></label>
        <button type="button" class="btn ghost" id="pfNewCat" title="Crear nueva categoría" aria-label="Crear nueva categoría" style="min-width:46px;padding:.55rem .75rem">+</button>
      </div>
      <div id="pfCatBox" class="cat-inline stack hidden">
        <b style="font-size:.88rem">Nueva categoría de producto</b>
        <input id="pfCatName" type="text" placeholder="Ej: Bebidas, Limpieza, Postres..." autocomplete="off">
        <label class="chk" style="margin:0"><input type="checkbox" id="pfCatReg" checked> Se vende al público (desmarca si es materia prima / insumo)</label>
        <div class="row" style="margin:0">
          <button type="button" class="btn" id="pfCatSave" style="min-height:40px;font-size:.9rem">Crear categoría</button>
          <button type="button" class="btn ghost" id="pfCatCancel" style="min-height:40px;font-size:.9rem">Cancelar</button>
        </div>
      </div>
      <label>Unidad de medida<select name="unit">${opt(units, v('unit', 'und'), 'symbol', u => `${u.name} (${u.symbol})`)}</select></label>
      <label>Código (SKU / barras, opcional)<div class="scan-row" style="margin-top:.25rem"><input name="sku" value="${esc(initSku)}" placeholder="Escanea, escribe o genera"><button type="button" class="btn ghost" id="pfGenSku" data-nodelay="1" title="Generar código único automático" style="min-height:46px;padding:.35rem .65rem;font-size:.82rem;white-space:nowrap">Generar</button><button type="button" class="icon-btn scan-btn" id="pfScan" title="Escanear código de barras" aria-label="Escanear código de barras">${SCAN_ICO}</button></div></label>
    </div>

    <div class="pf-sec stack">
      <div class="pf-sec-title">2. Costo y precio</div>
      <div class="grid">
        <label>Costo manual (${esc(curLabel())})<input name="cost" type="number" step="0.0001" min="0" value="${initCost}"></label>
        <label>Precio de venta (${esc(curLabel())})<input name="price" type="number" step="0.0001" min="0" value="${v('sale_price_usd', 0)}"></label>
      </div>
      <div id="pMargin" class="mut" style="font-size:.86rem"></div>
      <label>Impuesto<select name="tax_id">${opt(taxes, v('tax_id', defTax), 'id', t => `${t.name} (${qty(t.percent)}%)`)}</select></label>
      ${p && p.auto_cost_usd != null
        ? `<div class="pf-auto-cost"><span>Costo real automático (compras / lotes)</span><b>${fmtCur(p.auto_cost_usd, 4)}</b></div>`
        : `<small class="mut" style="display:block;line-height:1.35">Tu costo manual sirve de arranque; al registrar compras o fabricaciones, el sistema calcula automáticamente el costo real.</small>`}
    </div>

    <div class="pf-sec stack">
      <div class="pf-sec-title">3. Control de inventario</div>
      <label>Stock mínimo (aviso para reponer)<input name="min" type="number" step="0.001" min="0" value="${v('min_stock', 0)}"></label>
      ${typeof hasMod === 'function' && hasMod('packs') ? `
      <label class="chk" id="pfPkChkW"><input type="checkbox" name="has_pack" ${Number(src?.units_per_pack) > 1 ? 'checked' : ''}> Maneja bulto / caja / empaque (opcional)</label>
      <div id="pfPkW" class="cat-inline stack ${Number(src?.units_per_pack) > 1 ? '' : 'hidden'}">
        <div class="grid">
          <label style="margin:0">Tipo de empaque
            <select name="pack_name">
              ${['bulto', 'caja', 'paquete', 'paca', 'docena', 'fardo'].map(n => `<option value="${n}" ${(src?.pack_name || 'bulto') === n ? 'selected' : ''}>${n.charAt(0).toUpperCase() + n.slice(1)}</option>`).join('')}
            </select>
          </label>
          <label style="margin:0">Unidades por empaque<input name="units_per_pack" type="number" step="0.001" min="2" value="${Number(src?.units_per_pack) > 1 ? src.units_per_pack : 12}" placeholder="Ej: 12 ó 24"></label>
        </div>
        <label style="margin:0">Precio de venta por empaque (${esc(curLabel())}, opcional)<input name="pack_price" type="number" step="0.01" min="0" value="${Number(src?.pack_price_usd) > 0 ? src.pack_price_usd : ''}" placeholder="Déjalo vacío para multiplicar precio unitario × unidades"></label>
      </div>` : ''}
      <label class="chk" id="pfExpChkW"><input type="checkbox" name="has_expiry" ${src?.expiry_date ? 'checked' : ''}> Maneja fecha de vencimiento (opcional)</label>
      <label id="pfExpW" class="${src?.expiry_date ? '' : 'hidden'}">Fecha de vencimiento<input name="expiry_date" type="date" value="${esc(v('expiry_date'))}"></label>
      <details class="pf-adv" ${isSpecial ? 'open' : ''}>
        <summary>Tipo especial (servicio o insumo sin inventario)</summary>
        <div class="stack" style="margin-top:.55rem;gap:.5rem">
          <label class="chk"><input type="checkbox" name="no_track" ${src && src.track_inventory === false && !src.is_service ? 'checked' : ''}> Insumo sin inventario (consumo libre en fórmulas, ej: agua, gas, hielo). Puede tener costo 0 y nunca genera stock negativo.</label>
          <label class="chk"><input type="checkbox" name="is_service" ${src?.is_service ? 'checked' : ''}> Es un servicio facturable (ej: delivery). Tu costo es lo que pagas por él.</label>
        </div>
      </details>
    </div>

    ${photos ? `<div class="pf-sec stack">
      <div class="pf-sec-title">4. Foto (opcional)</div>
      <label>Imagen del producto<input name="photo" type="file" accept="image/*"></label>
      ${src?.image_url ? `<img class="thumb big" src="${esc(src.image_url)}" alt=""><label class="chk"><input type="checkbox" name="rmphoto"> Quitar la foto actual</label>` : ''}
    </div>` : ''}

    <div class="row">
      <button class="btn" type="submit">${isCopy ? 'Guardar copia como nuevo' : 'Guardar producto'}</button>
      ${p ? '<button type="button" class="btn ghost" id="pfDup" data-nodelay="1">Duplicar</button>' : ''}
      ${p && !p.is_service && typeof hasMod === 'function' && hasMod('labels') ? '<button type="button" class="btn ghost" id="pfEtq">Etiqueta / Código</button>' : ''}
      ${p ? '<button type="button" class="btn ghost" id="pfDel">Desactivar</button>' : ''}
    </div>
  </form>`);

  const f = $('#pf'), el = f.elements;
  wireInlineCategoryCreator({
    btn: $('#pfNewCat'),
    box: $('#pfCatBox'),
    nameInp: $('#pfCatName'),
    regChk: $('#pfCatReg'),
    saveBtn: $('#pfCatSave'),
    cancelBtn: $('#pfCatCancel'),
    selectEl: el.category_id,
    catsArr: cats
  });
  if ($('#pfGenSku')) $('#pfGenSku').onclick = () => run(async () => {
    const all = await q(db.from('products').select('id,sku'));
    const used = new Set((all || []).map(x => String(x.sku || '').trim().toLowerCase()).filter(Boolean));
    const baseNum = p?.id || ((all || []).reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1);
    const sku = typeof generateAutoSku === 'function' ? generateAutoSku(baseNum, used) : ('GE' + String(baseNum).padStart(5, '0'));
    el.sku.value = sku;
    toast('Código generado: ' + sku);
  });
  $('#pfScan').onclick = () => openScanner({
    title: 'Escanear código del producto',
    continuous: false,
    onCode: (code) => { el.sku.value = code; return {ok: true, msg: 'Código asignado: ' + code}; }
  });
  const mg = () => {
    const c = p && p.auto_cost_usd != null ? +p.auto_cost_usd : (+el.cost.value || 0);
    const pr = +el.price.value || 0;
    const selCat = cats.find(x => String(x.id) === String(el.category_id.value));
    const nonSale = isNonSaleCatObj(selCat);
    const minM = Number(S.rules?.min_margin_percent || 0);
    const sug = (minM > 0 && minM < 95 && c > 0) ? Math.ceil((c / (1 - minM / 100)) * 100) / 100 : 0;
    const curM = pr > 0 ? ((pr - c) / pr * 100) : 0;
    const parts = [];
    if (nonSale && pr <= 0) {
      parts.push('<span class="mut">Categoría de insumo / producción: puedes dejar el precio de venta en 0 y no generará alertas de "precio menor al costo".</span>');
    } else {
      if (pr > 0) {
        const low = !nonSale && minM > 0 && curM < minM - 0.1;
        parts.push(`<span class="${low ? 'warn' : ''}">Margen: <b>${fmt(curM, 0)}%</b> (ganancia de ${fmtCur(pr - c)}/u)${low ? ` · por debajo del objetivo (${qty(minM)}%)` : ''}</span>`);
      }
      if (!nonSale && sug > 0) {
        parts.push(`Precio sugerido para ${qty(minM)}%: <b>${fmtCur(sug)}</b> <button type="button" class="lnk" id="pApplySug" style="padding:0 .3rem">Aplicar</button>`);
      }
    }
    $('#pMargin').innerHTML = parts.join('<br>');
    if ($('#pApplySug')) $('#pApplySug').onclick = () => { el.price.value = sug.toFixed(2); mg(); };
  };
  const syncPackUI = () => {
    if (!el.has_pack) return;
    const isSvc = el.is_service.checked;
    if (isSvc) {
      el.has_pack.checked = false;
      el.has_pack.disabled = true;
      $('#pfPkChkW')?.classList.add('hidden');
    } else {
      el.has_pack.disabled = false;
      $('#pfPkChkW')?.classList.remove('hidden');
    }
    const show = !isSvc && el.has_pack.checked;
    $('#pfPkW')?.classList.toggle('hidden', !show);
    if (el.units_per_pack) el.units_per_pack.disabled = !show;
    if (el.pack_name) el.pack_name.disabled = !show;
    if (el.pack_price) el.pack_price.disabled = !show;
  };
  const syncExpUI = () => {
    const isSvc = el.is_service.checked;
    if (isSvc) {
      el.has_expiry.checked = false;
      el.has_expiry.disabled = true;
      $('#pfExpChkW')?.classList.add('hidden');
    } else {
      el.has_expiry.disabled = false;
      $('#pfExpChkW')?.classList.remove('hidden');
    }
    const show = !isSvc && el.has_expiry.checked;
    $('#pfExpW')?.classList.toggle('hidden', !show);
    el.expiry_date.disabled = !show;
    if (!show) el.expiry_date.value = '';
    syncPackUI();
  };
  const syncInvFlags = (srcFlag) => {
    if (srcFlag === 'svc' && el.is_service.checked) el.no_track.checked = false;
    if (srcFlag === 'nt' && el.no_track.checked) el.is_service.checked = false;
    const noInv = el.is_service.checked || el.no_track.checked;
    el.min.disabled = noInv;
    if (noInv) el.min.value = 0;
    syncExpUI();
  };
  el.is_service.onchange = () => syncInvFlags('svc');
  el.no_track.onchange = () => syncInvFlags('nt');
  el.has_expiry.onchange = syncExpUI;
  if (el.has_pack) el.has_pack.onchange = syncPackUI;
  syncInvFlags();
  f.addEventListener('input', mg); f.addEventListener('change', mg); mg();
  f.onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      let image_url = src?.image_url || null;
      if (photos) {
        if (el.rmphoto?.checked) image_url = null;
        const file = el.photo?.files[0];
        if (file) {
          const blob = await compressImage(file), path = `p/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
          const up = await db.storage.from('product-images').upload(path, blob, {contentType: 'image/jpeg'});
          if (up.error) {
            if (String(up.error.message || '').includes('OFFLINE_STORAGE') || (typeof OFF !== 'undefined' && OFF.isNetError(up.error))) {
              toast('Sin internet: se guardará el producto sin subir la foto todavía');
            } else {
              throw up.error;
            }
          } else {
            image_url = db.storage.from('product-images').getPublicUrl(path).data.publicUrl;
          }
        }
      }
      const isSvc = el.is_service.checked;
      const trackInv = !(isSvc || el.no_track.checked);
      const hasExp = !isSvc && el.has_expiry.checked;
      const expVal = hasExp ? (el.expiry_date.value || '') : '';
      if (hasExp && !expVal) throw new Error('Indica la fecha de vencimiento o desmarca la opción');
      const hasPack = !isSvc && !!el.has_pack?.checked;
      const upkVal = hasPack ? Number(el.units_per_pack?.value || 0) : (el.has_pack ? 0 : Number(src?.units_per_pack || 0));
      if (hasPack && !(upkVal > 1)) throw new Error('Las unidades por empaque deben ser mayores a 1');
      const packNameVal = hasPack ? (el.pack_name?.value || 'bulto') : (el.has_pack ? null : (src?.pack_name || null));
      const packPriceVal = hasPack ? Math.max(0, Number(el.pack_price?.value || 0)) : (el.has_pack ? 0 : Number(src?.pack_price_usd || 0));
      const row = {sku: el.sku.value.trim() || null, name: el.pname.value.trim(), category_id: +el.category_id.value || null, unit: el.unit.value,
        manual_cost_usd: +el.cost.value || 0, sale_price_usd: +el.price.value || 0, min_stock: trackInv ? (+el.min.value || 0) : 0,
        is_service: isSvc, track_inventory: trackInv, expiry_date: expVal || null,
        units_per_pack: upkVal, pack_name: packNameVal, pack_price_usd: packPriceVal,
        tax_id: +el.tax_id.value || null, image_url};
      try {
        await q(p ? db.from('products').update(row).eq('id', p.id) : db.from('products').insert(row));
      } catch (err) {
        if (/track_inventory/i.test(err.message || '')) {
          delete row.track_inventory;
          await q(p ? db.from('products').update(row).eq('id', p.id) : db.from('products').insert(row));
        } else {
          throw err;
        }
      }
      closeSheet(); toast(isCopy ? 'Producto duplicado y guardado' : 'Producto guardado'); render();
    });
  };
  if (isCopy) {
    setTimeout(() => { el.pname.focus(); el.pname.select(); }, 60);
  }
  if (p && $('#pfDup')) $('#pfDup').onclick = () => {
    prodForm(null, D, '', p);
    toast('Copia cargada: cambia el nombre y guarda');
  };
  if (p && $('#pfEtq')) $('#pfEtq').onclick = () => run(() => openQuickLabelSheet(p));
  if (p) $('#pfDel').onclick = () => run(async () => {
    if (!confirm('¿Desactivar este producto?')) return;
    await q(db.from('products').update({active: false}).eq('id', p.id)); closeSheet(); toast('Producto desactivado'); render();
  });
}

// ---------- Combos / Paquetes promocionales (descuentan automáticamente el stock de cada producto) ----------
const CMB = {q: ''};

async function viewCombos() {
  const [prods, stockRows, catsRaw, taxes, set] = await Promise.all([
    q(db.from('products').select('*, product_categories(name,sells_regularly), taxes(name)').eq('active', true).order('name')),
    q(db.from('stock_actual').select('product_id,stock')),
    q(db.from('product_categories').select('id,name,sells_regularly').eq('active', true).order('name')),
    q(db.from('taxes').select('id,name,percent,is_default').eq('active', true).order('name')),
    q(db.from('settings').select('enable_product_photos').eq('id', 1).single())
  ]);
  const cats = sortProductCategories(catsRaw);
  const stMap = Object.fromEntries(stockRows.map(s => [s.product_id, Number(s.stock || 0)]));
  const allProds = prods.filter(p => !p.is_combo);
  const prodMap = Object.fromEntries(allProds.map(p => [p.id, p]));
  const combos = prods.filter(p => p.is_combo);
  const D = {cats, taxes, photos: !!set.enable_product_photos, allProds, prodMap, stMap};

  $('#view').innerHTML = `
    <div class="card stack" style="margin-bottom:.8rem">
      <p class="mut" style="margin:0">Agrupa varios productos en un solo precio promocional. Al vender un combo, el sistema descuenta automáticamente el stock de cada producto que lo compone.</p>
      <div class="scan-row">
        <input id="cbQ" type="search" placeholder="Buscar combo o escanear código" value="${esc(CMB.q)}">
        <button type="button" class="icon-btn scan-btn" id="cbScan" title="Escanear código de barras" aria-label="Escanear código de barras">${SCAN_ICO}</button>
      </div>
    </div>
    <div class="list" id="cbList"></div>
    <button class="fab" id="cbAdd" aria-label="Nuevo combo">+</button>`;

  const draw = () => {
    const t = normTxt(CMB.q.trim());
    const list = combos.filter(c => !t || normTxt(`${c.name} ${c.sku || ''} ${comboSummaryText(c, prodMap)}`).includes(t));
    $('#cbList').innerHTML = list.map(c => {
      const cost = comboCost(c, prodMap);
      const pr = Number(c.sale_price_usd || 0);
      const mg = pr > 0 && cost > 0 ? Math.round((pr - cost) / pr * 100) : null;
      const sumReg = (c.combo_items || []).reduce((a, ci) => a + Number(prodMap[ci.product_id]?.sale_price_usd || 0) * Number(ci.quantity || 0), 0);
      const savePct = sumReg > 0 && pr < sumReg ? Math.round((sumReg - pr) / sumReg * 100) : 0;
      const avail = comboAvail(c, stMap, prodMap);
      const availTxt = avail === null ? 'Sin control de stock' : `Armables: ${qty(avail)}`;
      const availCls = avail === 0 ? 'bad' : 'in';
      const desc = comboSummaryText(c, prodMap) || 'Sin productos asignados';
      return `<button class="item" data-id="${c.id}">
        <span class="row0">${D.photos && c.image_url ? `<img class="thumb" src="${esc(c.image_url)}" alt="">` : ''}
          <span>
            <b>${esc(c.name)}</b> <span class="badge ok" style="font-size:.7rem;padding:.05rem .35rem">Combo</span>
            <small>${esc(desc)}</small>
            <small>${esc(c.sku || 'Sin código')} | <span class="${availCls}">${availTxt}</span>${savePct > 0 ? ` | Ahorro ${savePct}% (normal ${fmtCur(sumReg)})` : ''}</small>
            <small>Precio: <b>${fmtCur(pr)}</b>${S.bimoneda !== false && S.rate ? ' (' + fmt(pr * S.rate) + ' Bs)' : ''}${cost > 0 ? ' | Costo ' + fmt(cost) : ''}${mg !== null ? ` | <span class="${mg < 0 ? 'bad' : 'in'}">${mg}% margen</span>` : ''}</small>
          </span>
        </span>
        <span class="mut">&rsaquo;</span>
      </button>`;
    }).join('') || '<p class="mut">Aún no hay combos creados. Pulsa + para armar tu primer combo.</p>';
  };
  draw();

  $('#cbQ').oninput = (e) => { CMB.q = e.target.value; draw(); };
  $('#cbScan').onclick = () => openScanner({
    title: 'Buscar o crear combo',
    continuous: false,
    onCode: (code) => {
      const hit = findBySku(combos, code);
      if (hit) {
        CMB.q = hit.sku || hit.name; $('#cbQ').value = CMB.q; draw();
        setTimeout(() => comboForm(hit, D), 260);
        return {ok: true, msg: 'Abriendo combo: ' + hit.name};
      }
      setTimeout(() => {
        if (confirm(`No existe un combo con el código "${code}". ¿Crear un combo nuevo con este código?`)) comboForm(null, D, code);
      }, 280);
      return {ok: false, msg: 'Código nuevo: ' + code};
    }
  });
  $('#cbAdd').onclick = () => comboForm(null, D);
  $('#cbList').onclick = (e) => { const b = e.target.closest('[data-id]'); if (b) comboForm(combos.find(c => String(c.id) === b.dataset.id), D); };
}

function comboForm(combo, D, preSku = '', copyFrom = null) {
  const {cats, taxes, photos, allProds = [], stMap = {}} = D;
  const prodMap = D.prodMap || Object.fromEntries(allProds.map(p => [p.id, p]));
  if (!allProds.length) { toast('Primero crea los productos individuales antes de armar un combo', true); return; }
  const src = combo || copyFrom;
  const isCopy = !combo && !!copyFrom;
  const defTax = taxes.find(t => t.is_default)?.id;
  const v = (k, d = '') => src ? (src[k] ?? d) : d;
  const opt = (arr, val, key, label) => arr.map(o => `<option value="${o[key]}" ${String(o[key]) === String(val) ? 'selected' : ''}>${esc(label(o))}</option>`).join('');
  const items = src && Array.isArray(src.combo_items) && src.combo_items.length
    ? src.combo_items.map(ci => ({product_id: Number(ci.product_id), quantity: Number(ci.quantity || 1)}))
    : [{product_id: Number(allProds[0].id), quantity: 1}];

  openSheet(combo ? 'Editar combo' : (isCopy ? 'Duplicar combo' : 'Nuevo combo'), `<form id="cbf" class="stack">
    ${isCopy ? `<div class="cat-inline" style="font-size:.86rem">Duplicando combo <b>${esc(copyFrom.name)}</b>. Ajusta el nombre o los productos y guarda como nuevo.</div>` : ''}
    <label>Código (SKU / barras)<div class="scan-row" style="margin-top:.25rem"><input name="sku" value="${esc(isCopy ? '' : v('sku', preSku))}" placeholder="Opcional: escanea o genera"><button type="button" class="btn ghost" id="cbfGenSku" data-nodelay="1" title="Generar código único automático" style="min-height:46px;padding:.35rem .65rem;font-size:.82rem;white-space:nowrap">Generar</button><button type="button" class="icon-btn scan-btn" id="cbfScan" title="Escanear código de barras" aria-label="Escanear código de barras">${SCAN_ICO}</button></div></label>
    <label>Nombre del combo<input name="cname" value="${esc(isCopy ? (copyFrom.name + ' (copia)') : v('name'))}" placeholder="Ej: Combo Desayuno Familiar" required></label>
    <div class="row0" style="align-items:flex-end;gap:.45rem">
      <label style="flex:1;margin:0">Categoría<select name="category_id">${opt(sortProductCategories(cats), v('category_id'), 'id', c => c.name)}<option value="" ${!v('category_id') ? 'selected' : ''}>Sin categoría</option></select></label>
      <button type="button" class="btn ghost" id="cbfNewCat" title="Crear nueva categoría" aria-label="Crear nueva categoría" style="min-width:46px;padding:.55rem .75rem">+</button>
    </div>
    <div id="cbfCatBox" class="cat-inline stack hidden">
      <b style="font-size:.88rem">Nueva categoría</b>
      <input id="cbfCatName" type="text" placeholder="Ej: Combos, Promociones..." autocomplete="off">
      <label class="chk" style="margin:0"><input type="checkbox" id="cbfCatReg" checked> Se vende con frecuencia</label>
      <div class="row" style="margin:0">
        <button type="button" class="btn" id="cbfCatSave" style="min-height:40px;font-size:.9rem">Crear categoría</button>
        <button type="button" class="btn ghost" id="cbfCatCancel" style="min-height:40px;font-size:.9rem">Cancelar</button>
      </div>
    </div>
    <div class="stack" style="gap:.45rem;padding:.65rem;background:var(--bg);border:1px solid var(--line);border-radius:10px">
      <div class="title-row"><b style="font-size:.9rem">Productos incluidos en el combo</b><button type="button" class="lnk" id="cbAddRow">+ Agregar producto</button></div>
      <div id="cbRows" class="stack" style="gap:.5rem"></div>
    </div>
    <div id="cbSum" class="card" style="margin:0;padding:.7rem .85rem;background:var(--bg)"></div>
    <label>Precio fijo de venta del combo (${esc(curLabel())})<input name="price" type="number" step="0.01" min="0" value="${v('sale_price_usd', 0)}" required></label>
    <label>Impuesto<select name="tax_id">${opt(taxes, v('tax_id', defTax), 'id', t => `${t.name} (${qty(t.percent)}%)`)}</select></label>
    ${photos ? `<label>Foto del combo<input name="photo" type="file" accept="image/*"></label>${src?.image_url ? `<img class="thumb big" src="${esc(src.image_url)}" alt=""><label class="chk"><input type="checkbox" name="rmphoto"> Quitar la foto actual</label>` : ''}` : ''}
    <div class="row"><button class="btn" type="submit">${isCopy ? 'Guardar copia como nuevo' : 'Guardar combo'}</button>${combo ? '<button type="button" class="btn ghost" id="cbfDup" data-nodelay="1">Duplicar</button>' : ''}${combo && typeof hasMod === 'function' && hasMod('labels') ? '<button type="button" class="btn ghost" id="cbfEtq">Etiqueta / Código</button>' : ''}${combo ? '<button type="button" class="btn ghost" id="cbfDel">Desactivar</button>' : ''}</div>
  </form>`);

  const f = $('#cbf'), el = f.elements;
  wireInlineCategoryCreator({
    btn: $('#cbfNewCat'),
    box: $('#cbfCatBox'),
    nameInp: $('#cbfCatName'),
    regChk: $('#cbfCatReg'),
    saveBtn: $('#cbfCatSave'),
    cancelBtn: $('#cbfCatCancel'),
    selectEl: el.category_id,
    catsArr: cats
  });
  if ($('#cbfGenSku')) $('#cbfGenSku').onclick = () => run(async () => {
    const all = await q(db.from('products').select('id,sku'));
    const used = new Set((all || []).map(x => String(x.sku || '').trim().toLowerCase()).filter(Boolean));
    const baseNum = combo?.id || ((all || []).reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1);
    const sku = typeof generateAutoSku === 'function' ? generateAutoSku(baseNum, used) : ('GE' + String(baseNum).padStart(5, '0'));
    el.sku.value = sku;
    toast('Código generado: ' + sku);
  });
  $('#cbfScan').onclick = () => openScanner({
    title: 'Escanear código del combo',
    continuous: false,
    onCode: (code) => { el.sku.value = code; return {ok: true, msg: 'Código asignado: ' + code}; }
  });

  const prodOpts = (selId) => allProds.map(p => {
    const stTxt = p.is_service ? 'Servicio' : p.track_inventory === false ? 'Sin inv.' : `Disp: ${qty(stMap[p.id] || 0)} ${p.unit}`;
    return `<option value="${p.id}" ${Number(p.id) === Number(selId) ? 'selected' : ''}>${esc(p.name)} (${fmtCur(p.sale_price_usd)} · ${esc(stTxt)})</option>`;
  }).join('');

  const paintSummary = () => {
    const fakeCombo = {is_combo: true, combo_items: items};
    const cost = comboCost(fakeCombo, prodMap);
    const sumReg = items.reduce((a, ci) => a + Number(prodMap[ci.product_id]?.sale_price_usd || 0) * Number(ci.quantity || 0), 0);
    const pr = Number(el.price.value || 0);
    const mg = pr > 0 ? ((pr - cost) / pr * 100) : 0;
    const save = sumReg > 0 ? Math.max(0, sumReg - pr) : 0;
    const avail = comboAvail(fakeCombo, stMap, prodMap);
    const minM = Number(S.rules?.min_margin_percent || 0);
    const lowM = minM > 0 && pr > 0 && mg < minM - 0.1;
    $('#cbSum').innerHTML = `
      <div class="rl" style="border:0;padding:.15rem 0"><span>Costo total de componentes</span><b>${fmtCur(cost, 4)}</b></div>
      <div class="rl" style="border:0;padding:.15rem 0"><span>Suma de precios por separado</span><b>${fmtCur(sumReg)}</b></div>
      <div class="rl" style="border:0;padding:.15rem 0"><span>Disponibilidad con stock actual</span><b class="${avail === 0 ? 'bad' : 'in'}">${avail === null ? 'Sin límite de stock' : qty(avail) + ' combos armables'}</b></div>
      ${pr > 0 ? `<div class="rl" style="border:0;padding:.15rem 0"><span>Margen del combo</span><b class="${mg < 0 ? 'bad' : lowM ? 'warn' : 'in'}">${fmt(mg, 0)}% (${fmtCur(pr - cost)}/combo)</b></div>` : ''}
      ${save > 0.005 ? `<small class="in">El cliente ahorra <b>${fmtCur(save)}</b> (${Math.round(save / sumReg * 100)}%) comprando el combo.</small>` : ''}`;
  };

  const drawRows = () => {
    $('#cbRows').innerHTML = items.map((ci, i) => `
      <div class="ln2" data-ci="${i}" style="align-items:end;gap:.45rem">
        <label style="flex:1;margin:0">Producto<select data-cf="pid">${prodOpts(ci.product_id)}</select></label>
        <div class="row0" style="gap:.35rem;align-items:end">
          <label style="width:5.2rem;margin:0">Cant.<input data-cf="qty" type="number" step="0.001" min="0.001" value="${ci.quantity}"></label>
          ${items.length > 1 ? `<button type="button" class="lnk bad" data-crm="${i}" title="Quitar" style="padding:.45rem .3rem">&times;</button>` : ''}
        </div>
      </div>`).join('');
    paintSummary();
  };
  drawRows();

  $('#cbAddRow').onclick = () => {
    const used = new Set(items.map(x => Number(x.product_id)));
    const next = allProds.find(p => !used.has(Number(p.id))) || allProds[0];
    items.push({product_id: Number(next.id), quantity: 1});
    drawRows();
  };
  $('#cbRows').addEventListener('input', (e) => {
    const row = e.target.closest('[data-ci]'); if (!row) return;
    const ci = items[+row.dataset.ci];
    if (e.target.dataset.cf === 'pid') ci.product_id = Number(e.target.value);
    if (e.target.dataset.cf === 'qty') ci.quantity = Number(e.target.value) || 0;
    paintSummary();
  });
  $('#cbRows').addEventListener('change', (e) => {
    const row = e.target.closest('[data-ci]'); if (!row) return;
    if (e.target.dataset.cf === 'pid') { items[+row.dataset.ci].product_id = Number(e.target.value); paintSummary(); }
  });
  $('#cbRows').addEventListener('click', (e) => {
    if (e.target.dataset.crm !== undefined && items.length > 1) {
      items.splice(+e.target.dataset.crm, 1);
      drawRows();
    }
  });
  el.price.addEventListener('input', paintSummary);

  f.onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const merged = new Map();
      for (const ci of items) {
        const pid = Number(ci.product_id), qv = Number(ci.quantity || 0);
        if (!pid || !(qv > 0)) continue;
        merged.set(pid, Math.round(((merged.get(pid) || 0) + qv) * 1000) / 1000);
      }
      const cleanItems = [...merged.entries()].map(([product_id, quantity]) => ({product_id, quantity}));
      if (!cleanItems.length) throw new Error('Agrega al menos un producto válido con cantidad mayor que cero');
      let image_url = src?.image_url || null;
      if (photos) {
        if (el.rmphoto?.checked) image_url = null;
        const file = el.photo?.files[0];
        if (file) {
          const blob = await compressImage(file), path = `p/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
          const up = await db.storage.from('product-images').upload(path, blob, {contentType: 'image/jpeg'});
          if (up.error) {
            if (String(up.error.message || '').includes('OFFLINE_STORAGE') || (typeof OFF !== 'undefined' && OFF.isNetError(up.error))) {
              toast('Sin internet: se guardará el combo sin subir la foto todavía');
            } else {
              throw up.error;
            }
          } else {
            image_url = db.storage.from('product-images').getPublicUrl(path).data.publicUrl;
          }
        }
      }
      const cc = comboCost({is_combo: true, combo_items: cleanItems}, prodMap);
      const row = {
        sku: el.sku.value.trim() || null,
        name: el.cname.value.trim(),
        category_id: +el.category_id.value || null,
        unit: 'combo',
        manual_cost_usd: cc,
        avg_cost_usd: cc,
        sale_price_usd: +el.price.value || 0,
        min_stock: 0,
        is_service: false,
        track_inventory: false,
        is_combo: true,
        combo_items: cleanItems,
        expiry_date: null,
        tax_id: +el.tax_id.value || null,
        image_url
      };
      await q(combo ? db.from('products').update(row).eq('id', combo.id) : db.from('products').insert(row));
      closeSheet(); toast(combo ? 'Combo actualizado' : (isCopy ? 'Combo duplicado y creado' : 'Combo creado')); render();
    });
  };
  if (isCopy) {
    setTimeout(() => { el.cname.focus(); el.cname.select(); }, 60);
  }
  if (combo && $('#cbfDup')) $('#cbfDup').onclick = () => {
    comboForm(null, D, '', combo);
    toast('Copia del combo cargada');
  };
  if (combo && $('#cbfEtq')) $('#cbfEtq').onclick = () => run(() => openQuickLabelSheet(combo));
  if (combo) $('#cbfDel').onclick = () => run(async () => {
    if (!confirm('¿Desactivar este combo? Los productos individuales que lo integran no se verán afectados.')) return;
    await q(db.from('products').update({active: false}).eq('id', combo.id)); closeSheet(); toast('Combo desactivado'); render();
  });
}

// ---------- Actualización masiva de precios y márgenes ----------
const PM = {
  q: '',
  cat: 'all',
  flt: 'all',      // 'all' | 'low' | 'loss'
  mode: 'pct',     // 'pct' | 'margin' | 'manual'
  pct: '10',
  margin: '',
  round: 'none',   // 'none' | '0.5' | '1'
  manual: {},      // { [pid]: string }
  unchecked: {}    // { [pid]: true }
};

function roundPriceRule(val, mode) {
  const n = Math.max(0, Number(val) || 0);
  if (mode === '0.5') return Math.ceil(n * 2 - 1e-9) / 2;
  if (mode === '1') return Math.ceil(n - 1e-9);
  return Math.round(n * 100) / 100;
}

async function viewPreciosMasivo() {
  const [prods, catsRaw] = await Promise.all([
    db.from('products').select('id,sku,name,category_id,unit,sale_price_usd,avg_cost_usd,auto_cost_usd,manual_cost_usd,is_service,is_combo,combo_items,track_inventory,product_categories(name,sells_regularly)').eq('active', true).order('name')
      .then(r => r.error ? q(db.from('products').select('id,sku,name,category_id,unit,sale_price_usd,avg_cost_usd,auto_cost_usd,manual_cost_usd,is_service,product_categories(name)').eq('active', true).order('name')) : r.data),
    q(db.from('product_categories').select('id,name,sells_regularly').eq('active', true).order('name'))
  ]);
  const cats = sortProductCategories(catsRaw);

  const targetMin = Number(S.rules?.min_margin_percent || 0) || 30;
  if (PM.margin === '') PM.margin = String(targetMin);

  // Excluir insumos/materia prima/subproductos sin precio de venta (combos siempre incluidos)
  const pmAll = Object.fromEntries(prods.map(p => [p.id, p]));
  const listAll = prods.filter(p => {
    if (p.is_combo) return true;
    const hasPrice = Number(p.sale_price_usd) > 0;
    if (!hasPrice && (p.track_inventory === false || isRawMaterialProd(p))) return false;
    return true;
  });
  const costOfP = (p) => p.is_combo ? comboCost(p, pmAll) : Number(p.auto_cost_usd ?? p.avg_cost_usd ?? p.manual_cost_usd ?? 0);
  const curMarginOf = (p) => {
    const pr = Number(p.sale_price_usd || 0), c = costOfP(p);
    return pr > 0 ? ((pr - c) / pr * 100) : 0;
  };
  const nextPriceOf = (p) => {
    const oldP = Number(p.sale_price_usd || 0), c = costOfP(p);
    if (PM.mode === 'manual') {
      const raw = PM.manual[p.id];
      if (raw === undefined || raw === '') return oldP;
      return Math.max(0, num(raw) || 0);
    }
    if (PM.mode === 'pct') {
      const k = 1 + (num(PM.pct) || 0) / 100;
      return roundPriceRule(oldP * k, PM.round);
    }
    const mg = Math.min(95, Math.max(0, num(PM.margin) || 0));
    if (c <= 0) return oldP;
    return roundPriceRule(c / (1 - mg / 100), PM.round);
  };

  const visible = () => {
    const t = normTxt(PM.q.trim());
    return listAll.filter(p => {
      if (PM.cat !== 'all' && String(p.category_id) !== PM.cat) return false;
      const pr = Number(p.sale_price_usd || 0), c = costOfP(p), mg = curMarginOf(p);
      if (PM.flt === 'low' && !(c > 0 && (pr <= 0 || mg < targetMin - 0.1))) return false;
      if (PM.flt === 'loss' && !(c > 0 && pr < c)) return false;
      return !t || normTxt(`${p.name} ${p.sku || ''}`).includes(t);
    });
  };

  const changedRows = () => visible().filter(p => {
    if (PM.unchecked[p.id]) return false;
    const oldP = Number(p.sale_price_usd || 0), newP = nextPriceOf(p);
    return Math.abs(newP - oldP) >= 0.005;
  });

  $('#view').innerHTML = `
    <div class="card stack">
      <h2>Actualización masiva de precios</h2>
      <p class="mut" style="margin:0">Ajusta precios por porcentaje, fija un margen objetivo sobre tu costo real o edita directamente en lista.</p>
      <div class="chips" id="pmMode">
        <button type="button" data-m="pct" class="${PM.mode === 'pct' ? 'on' : ''}">Ajuste %</button>
        <button type="button" data-m="margin" class="${PM.mode === 'margin' ? 'on' : ''}">Margen objetivo</button>
        <button type="button" data-m="manual" class="${PM.mode === 'manual' ? 'on' : ''}">Edición manual</button>
      </div>
      ${PM.mode !== 'manual' ? `<div class="grid">
        ${PM.mode === 'pct'
          ? `<label>Variación sobre precio actual (%)<input id="pmPct" type="number" step="0.5" value="${esc(PM.pct)}" placeholder="Ej: 10 ó -5"></label>`
          : `<label>Margen de ganancia objetivo (%)<input id="pmMg" type="number" step="0.5" min="0" max="95" value="${esc(PM.margin)}" placeholder="Ej: 30"></label>`}
        <label>Redondeo del precio (${esc(curLabel())})
          <select id="pmRnd">
            <option value="none" ${PM.round === 'none' ? 'selected' : ''}>Exacto (2 decimales)</option>
            <option value="0.5" ${PM.round === '0.5' ? 'selected' : ''}>Redondear al 0,50 arriba</option>
            <option value="1" ${PM.round === '1' ? 'selected' : ''}>Redondear a ${fmtCur(1)} arriba</option>
          </select>
        </label>
      </div>` : ''}
    </div>

    <div class="card stack">
      <input id="pmQ" type="search" placeholder="Buscar producto o código..." value="${esc(PM.q)}">
      <div class="chips" id="pmFlt">
        <button type="button" data-f="all" class="${PM.flt === 'all' ? 'on' : ''}">Todos (${listAll.length})</button>
        <button type="button" data-f="low" class="${PM.flt === 'low' ? 'on' : ''}">Bajo margen (&lt;${qty(targetMin)}%)</button>
        <button type="button" data-f="loss" class="${PM.flt === 'loss' ? 'on' : ''}">Precio &lt; costo</button>
      </div>
      <div class="chips" id="pmCat">
        <button type="button" data-c="all" class="${PM.cat === 'all' ? 'on' : ''}">Todas las categorías</button>
        ${cats.map(c => `<button type="button" data-c="${c.id}" class="${PM.cat === String(c.id) ? 'on' : ''}">${esc(c.name)}</button>`).join('')}
      </div>
      <div class="title-row">
        <small class="mut" id="pmCnt"></small>
        <div class="row0" style="gap:.5rem">
          <button type="button" class="lnk" id="pmSelAll" style="font-size:.82rem">Marcar todos</button>
          <button type="button" class="lnk" id="pmSelNone" style="font-size:.82rem">Desmarcar</button>
        </div>
      </div>
      <div class="list" id="pmList"></div>
    </div>

    <div class="card stack aj-footer">
      <div id="pmSum"></div>
      <div class="row" style="margin:0">
        <button type="button" class="btn" id="pmApply">Aplicar precios (0)</button>
      </div>
    </div>`;

  const paintSummary = () => {
    const vis = visible(), ch = changedRows();
    $('#pmCnt').textContent = `Mostrando ${vis.length} productos · ${ch.length} cambiarán de precio`;
    if (ch.length) {
      const avgOld = ch.reduce((s, p) => s + curMarginOf(p), 0) / ch.length;
      const avgNew = ch.reduce((s, p) => {
        const np = nextPriceOf(p), c = costOfP(p);
        return s + (np > 0 ? (np - c) / np * 100 : 0);
      }, 0) / ch.length;
      $('#pmSum').innerHTML = `Se actualizarán <b>${ch.length}</b> ${ch.length === 1 ? 'producto' : 'productos'} · Margen promedio: <b>${fmt(avgOld, 0)}% &rarr; ${fmt(avgNew, 0)}%</b>`;
    } else {
      $('#pmSum').innerHTML = '<span class="mut">No hay cambios de precio pendientes con la selección actual.</span>';
    }
    $('#pmApply').textContent = `Aplicar precios (${ch.length})`;
  };

  const draw = () => {
    const vis = visible();
    $('#pmList').innerHTML = vis.map(p => {
      const c = costOfP(p), oldP = Number(p.sale_price_usd || 0), newP = nextPriceOf(p);
      const changed = Math.abs(newP - oldP) >= 0.005 && !PM.unchecked[p.id];
      const oldM = oldP > 0 ? ((oldP - c) / oldP * 100) : 0;
      const newM = newP > 0 ? ((newP - c) / newP * 100) : 0;
      const cls = !changed ? '' : (newP >= oldP ? 'aj-in' : 'aj-out');
      const chk = !PM.unchecked[p.id];
      return `<div class="item aj-row ${cls}" data-pid="${p.id}">
        <label class="chk" style="flex:1;min-width:155px">
          <input type="checkbox" data-chk="${p.id}" ${chk ? 'checked' : ''}>
          <span>
            <b>${esc(p.name)}</b>
            <small>Costo: ${fmtCur(c, 4)} | Actual: <b>${fmtCur(oldP)}</b> (${fmt(oldM, 0)}%)</small>
            ${changed ? `<small class="df ${newP >= oldP ? 'in' : 'outq'}">Nuevo: ${fmtCur(newP)}${S.rate ? ' (' + fmt(newP * S.rate) + ' Bs)' : ''} · Margen ${fmt(newM, 0)}%</small>` : ''}
          </span>
        </label>
        ${PM.mode === 'manual'
          ? `<label style="width:6.8rem;margin:0">Nuevo ${esc(curLabel())}<input data-mp="${p.id}" type="number" step="0.01" min="0" value="${PM.manual[p.id] ?? oldP.toFixed(2)}"></label>`
          : `<span class="n" style="flex:none"><b>${fmtCur(newP)}</b><small class="${newM < targetMin - 0.1 && c > 0 ? 'warn' : 'mut'}">${fmt(newM, 0)}% margen</small></span>`}
      </div>`;
    }).join('') || '<p class="mut">No hay productos con ese filtro.</p>';
    paintSummary();
  };
  draw();

  $('#pmMode').onclick = (e) => { const b = e.target.closest('button'); if (b) { PM.mode = b.dataset.m; render(); } };
  if ($('#pmPct')) $('#pmPct').oninput = (e) => { PM.pct = e.target.value; draw(); };
  if ($('#pmMg')) $('#pmMg').oninput = (e) => { PM.margin = e.target.value; draw(); };
  if ($('#pmRnd')) $('#pmRnd').onchange = (e) => { PM.round = e.target.value; draw(); };
  $('#pmQ').oninput = (e) => { PM.q = e.target.value; draw(); };
  $('#pmFlt').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    PM.flt = b.dataset.f;
    document.querySelectorAll('#pmFlt button').forEach(x => x.classList.toggle('on', x === b));
    draw();
  };
  $('#pmCat').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    PM.cat = b.dataset.c;
    document.querySelectorAll('#pmCat button').forEach(x => x.classList.toggle('on', x === b));
    draw();
  };
  $('#pmSelAll').onclick = () => { visible().forEach(p => { delete PM.unchecked[p.id]; }); draw(); };
  $('#pmSelNone').onclick = () => { visible().forEach(p => { PM.unchecked[p.id] = true; }); draw(); };

  $('#pmList').addEventListener('change', (e) => {
    if (e.target.dataset.chk) {
      const id = e.target.dataset.chk;
      if (e.target.checked) delete PM.unchecked[id]; else PM.unchecked[id] = true;
      draw();
    }
  });
  $('#pmList').addEventListener('input', (e) => {
    if (e.target.dataset.mp) {
      const id = e.target.dataset.mp;
      PM.manual[id] = e.target.value;
      delete PM.unchecked[id];
      paintSummary();
    }
  });

  $('#pmApply').onclick = () => run(async () => {
    const ch = changedRows();
    if (!ch.length) throw new Error('No hay cambios de precio para aplicar');
    if (!confirm(`Se actualizará el precio de venta de ${ch.length} ${ch.length === 1 ? 'producto' : 'productos'}. ¿Continuar?`)) return;
    toast(`Actualizando ${ch.length} precios...`);
    for (const p of ch) {
      const np = nextPriceOf(p);
      await q(db.from('products').update({sale_price_usd: np}).eq('id', p.id));
    }
    PM.manual = {};
    toast(`${ch.length} ${ch.length === 1 ? 'precio actualizado' : 'precios actualizados'}`);
    render();
  });
}
