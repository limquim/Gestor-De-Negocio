// Producciones: fórmulas con conversión de unidades, insumos sin inventario, consumo real, historial y Hoja de lote
const isUntracked = (p) => !!(p && (p.track_inventory === false || p.is_service));
const isBatchRecipe = (r) => !!(r && r.calc_mode === 'batch' && Number(r.batch_size) > 0);
const recipeBatchTxt = (r) => isBatchRecipe(r)
  ? `${qty(r.batch_size)} ${r.batch_unit || 'g'}${r.batch_label ? ' de ' + r.batch_label : ''}`
  : '';
const orderBatchTxt = (o) => (o && Number(o.batch_size) > 0)
  ? `${qty(o.batch_size)} ${o.batch_unit || 'g'}${o.batch_label ? ' de ' + o.batch_label : ''}`
  : '';

async function prData() {
  const [products, recipes, stock, units, cats, taxes] = await Promise.all([
    db.from('products').select('id,sku,name,unit,category_id,manual_cost_usd,auto_cost_usd,avg_cost_usd,sale_price_usd,min_stock,tax_id,is_service,is_combo,track_inventory,units_per_pack,pack_name,pack_price_usd,expiry_date,image_url,product_categories(name,sells_regularly)').eq('active', true).order('name')
      .then(r => r.error ? q(db.from('products').select('id,name,unit,avg_cost_usd,sale_price_usd,is_service').eq('active', true).order('name')) : r.data)
      .then(list => list.filter(p => !p.is_combo)),
    q(db.from('recipes').select('*, recipe_items(product_id, quantity)').eq('active', true).order('name')),
    q(db.from('stock_actual').select('product_id,stock')),
    db.from('units').select('symbol,name,kind,factor_to_base').eq('active', true).order('factor_to_base', {ascending: false}).then(r => r.error ? [] : (r.data || [])),
    db.from('product_categories').select('id,name,sells_regularly').eq('active', true).order('name').then(r => r.error ? [] : (r.data || [])),
    db.from('taxes').select('id,name,percent,is_default').eq('active', true).order('id').then(r => r.error ? [] : (r.data || []))
  ]);
  return {
    products,
    recipes,
    units,
    cats,
    taxes,
    pm: Object.fromEntries(products.map(p => [p.id, p])),
    um: Object.fromEntries(units.map(u => [u.symbol, u])),
    st: Object.fromEntries(stock.map(s => [s.product_id, Number(s.stock)]))
  };
}

const pOptions = (products, sel) => products.map(p =>
  `<option value="${p.id}" ${Number(p.id) === Number(sel) ? 'selected' : ''}>${esc(p.name)} (${esc(p.unit)})${isUntracked(p) ? ' · sin inv.' : ''}</option>`
).join('');

// Ordena productos priorizando terminados/vendibles (manufacture) o materias primas/insumos (material)
function sortProductsByRole(products, mode = 'manufacture') {
  const isRaw = (p) => (typeof isRawMaterialProd === 'function' && isRawMaterialProd(p)) || p?.product_categories?.sells_regularly === false;
  return [...(products || [])].sort((a, b) => {
    const ra = isRaw(a) ? 1 : 0, rb = isRaw(b) ? 1 : 0;
    if (ra !== rb) return mode === 'material' ? (rb - ra) : (ra - rb);
    return String(a.name || '').localeCompare(String(b.name || ''), 'es');
  });
}

function formatPickerSub(p, mode = 'manufacture', st = null) {
  if (!p) return '';
  const catNm = p.product_categories?.name || '';
  if (mode === 'material') {
    const c = Number(p.avg_cost_usd ?? p.manual_cost_usd ?? 0);
    const disp = isUntracked(p) ? 'Sin inv.' : (st ? `Disp: ${qty(st[p.id] || 0)} ${p.unit || 'und'}` : (p.unit || 'und'));
    return [catNm, disp, c > 0 ? `${fmtCur(c, 4)}/${p.unit || 'und'}` : ''].filter(Boolean).join(' · ');
  }
  return [p.sku || '', catNm, p.unit || 'und', Number(p.sale_price_usd || 0) > 0 ? fmtCur(p.sale_price_usd) : ''].filter(Boolean).join(' · ');
}

function searchProdMatches(products, query, mode = 'manufacture', limit = 6) {
  const t = normTxt(String(query || '').trim());
  if (!t) return {shown: [], total: 0};
  const sorted = sortProductsByRole(products, mode);
  const hits = sorted.filter(p => normTxt(`${p.name || ''} ${p.sku || ''} ${p.product_categories?.name || ''}`).includes(t));
  return {shown: hits.slice(0, limit), total: hits.length};
}

// Creación rápida inline de producto terminado o ingrediente sin salir de Producción
function hasExactProdName(products, query) {
  const t = normTxt(String(query || '').trim());
  if (!t) return false;
  return (products || []).some(p => normTxt(p.name || '') === t);
}

function guessQuickUnit(name, mode, unitSyms) {
  const has = (u) => unitSyms.includes(u);
  const txt = normTxt(String(name || ''));
  if (mode === 'material') {
    if (/\b(ml|cc|mililitro)/.test(txt) && has('ml')) return 'ml';
    if (/\b(litro|litros|lt|galon|\d+\s*l)\b/.test(txt) && has('L')) return 'L';
    if (/\b(gramo|gramos|\d+\s*g)\b/.test(txt) && has('g')) return 'g';
    if (/\b(kilo|kg|kilogramo)\b/.test(txt) && has('kg')) return 'kg';
    if (/\b(envase|tapa|botella|etiqueta|caja|bolsa|frasco|pote|galonera)\b/.test(txt) && has('und')) return 'und';
    return has('kg') ? 'kg' : has('L') ? 'L' : (has('und') ? 'und' : (unitSyms[0] || 'und'));
  }
  return has('und') ? 'und' : (has('L') ? 'L' : (unitSyms[0] || 'und'));
}

function openInlineQuickProduct({containerEl, mode = 'manufacture', prefill = '', D, onCreated, onCancel}) {
  if (!containerEl || !D) return;
  const isMat = mode === 'material';
  const cats = D.cats || [];
  const units = D.units || [];
  const taxes = D.taxes || [];
  const unitSyms = [...new Set([...units.map(u => u.symbol), 'und', 'L', 'ml', 'kg', 'g', 'paq'].filter(Boolean))];
  const defUnit = guessQuickUnit(prefill, mode, unitSyms);

  // Elegir categoría predeterminada según sea producto terminado (vendible) o insumo/materia prima
  const defCat = isMat
    ? (cats.find(c => c.sells_regularly === false && /materia|insumo/i.test(normTxt(c.name || '')))
      || cats.find(c => c.sells_regularly === false)
      || cats[0] || null)
    : (cats.find(c => c.sells_regularly !== false && /terminad|venta|product/i.test(normTxt(c.name || '')))
      || cats.find(c => c.sells_regularly !== false)
      || cats[0] || null);
  const defTax = taxes.find(t => t.is_default) || taxes[0] || null;
  const sortedCats = [...cats].sort((a, b) => {
    const aRaw = a.sells_regularly === false ? 1 : 0;
    const bRaw = b.sells_regularly === false ? 1 : 0;
    if (aRaw !== bRaw) return isMat ? (bRaw - aRaw) : (aRaw - bRaw);
    return String(a.name || '').localeCompare(String(b.name || ''), 'es');
  });

  containerEl.innerHTML = `<div class="qp-inline stack">
    <div class="title-row" style="gap:.4rem">
      <b style="font-size:.88rem">${isMat ? 'Crear ingrediente / insumo en inventario' : 'Crear producto terminado en inventario'}</b>
      <button type="button" class="lnk qp-cancel" data-nodelay="1" style="padding:0 .2rem;font-size:.82rem">Cancelar</button>
    </div>
    <label style="margin:0">Nombre<input type="text" class="qp-name" value="${esc(String(prefill || '').trim())}" placeholder="${isMat ? 'Ej: Fragancia Coco, Ácido cítrico' : 'Ej: Desinfectante Coco 1L'}" autocomplete="off"></label>
    <div class="grid" style="gap:.5rem">
      <label style="margin:0">Unidad<select class="qp-unit">${unitSyms.map(u => `<option value="${esc(u)}" ${u === defUnit ? 'selected' : ''}>${esc(u)}</option>`).join('')}</select></label>
      ${sortedCats.length ? `<label style="margin:0">Categoría<select class="qp-cat">${sortedCats.map(c => `<option value="${c.id}" ${defCat && Number(c.id) === Number(defCat.id) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>` : ''}
      ${isMat
        ? `<label style="margin:0">Costo ref. (${esc(curLabel())})<input type="number" class="qp-cost" step="0.0001" min="0" placeholder="0.00 (opcional)"></label>`
        : `<label style="margin:0">Precio venta (${esc(curLabel())})<input type="number" class="qp-price" step="0.01" min="0" placeholder="0.00 (opcional)"></label>`}
    </div>
    ${isMat
      ? `<label class="chk" style="margin:0"><input type="checkbox" class="qp-track" checked> <span>Controlar stock en inventario <small class="mut">(desmárcalo para insumos como agua)</small></span></label>`
      : `<small class="mut" style="display:block;line-height:1.3">Se guardará en Inventario. Puedes dejar el precio en 0 y definirlo luego al ver el costo de la fórmula.</small>`}
    <div class="row0" style="gap:.45rem;justify-content:flex-end">
      <button type="button" class="btn ghost qp-cancel-b" data-nodelay="1" style="min-height:38px;padding:.3rem .75rem;font-size:.84rem">Cancelar</button>
      <button type="button" class="btn qp-save" data-nodelay="1" style="min-height:38px;padding:.3rem .85rem;font-size:.84rem">${isMat ? 'Crear y agregar' : 'Crear y usar'}</button>
    </div>
  </div>`;

  const box = containerEl.querySelector('.qp-inline');
  const nameInp = box.querySelector('.qp-name');
  const unitSel = box.querySelector('.qp-unit');
  const catSel = box.querySelector('.qp-cat');
  const priceInp = box.querySelector('.qp-price');
  const costInp = box.querySelector('.qp-cost');
  const trackChk = box.querySelector('.qp-track');
  const saveBtn = box.querySelector('.qp-save');

  const closeBox = () => {
    containerEl.innerHTML = '';
    if (typeof onCancel === 'function') onCancel();
  };
  box.querySelectorAll('.qp-cancel,.qp-cancel-b').forEach(b => { b.onclick = closeBox; });

  const doSave = () => run(async () => {
    const nm = String(nameInp.value || '').trim();
    if (!nm) { nameInp.focus(); throw new Error('Escribe el nombre para crear el producto'); }
    const dup = (D.products || []).find(p => normTxt(p.name || '') === normTxt(nm));
    if (dup) {
      toast(`"${dup.name}" ya existe en inventario; lo seleccionamos automáticamente.`);
      containerEl.innerHTML = '';
      if (typeof onCreated === 'function') onCreated(dup);
      return;
    }
    const unitVal = unitSel?.value || 'und';
    const catId = catSel ? (+catSel.value || null) : (defCat ? Number(defCat.id) : null);
    const trackInv = isMat ? (trackChk ? !!trackChk.checked : true) : true;
    const manCost = isMat ? Math.max(0, Number(costInp?.value || 0)) : 0;
    const salePrice = isMat ? 0 : Math.max(0, Number(priceInp?.value || 0));

    const payload = {
      sku: null,
      name: nm,
      category_id: catId,
      unit: unitVal,
      manual_cost_usd: manCost,
      avg_cost_usd: manCost,
      sale_price_usd: salePrice,
      min_stock: 0,
      is_service: false,
      is_combo: false,
      track_inventory: trackInv,
      tax_id: defTax ? Number(defTax.id) : null,
      active: true
    };
    const created = await q(db.from('products').insert(payload).select('*').single());
    const catObj = cats.find(c => Number(c.id) === Number(created.category_id)) || null;
    const enriched = {
      ...created,
      product_categories: catObj ? {name: catObj.name, sells_regularly: catObj.sells_regularly} : null
    };
    D.products.push(enriched);
    D.products.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'es'));
    D.pm[enriched.id] = enriched;
    if (D.st) D.st[enriched.id] = 0;

    containerEl.innerHTML = '';
    toast(isMat ? `Ingrediente "${enriched.name}" creado en inventario` : `Producto "${enriched.name}" creado en inventario`);
    if (typeof onCreated === 'function') onCreated(enriched);
  });

  saveBtn.onclick = doSave;
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      doSave();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeBox();
    }
  });
  setTimeout(() => {
    if (nameInp) {
      nameInp.focus();
      if (nameInp.value) nameInp.setSelectionRange(nameInp.value.length, nameInp.value.length);
      if (typeof box.scrollIntoView === 'function') box.scrollIntoView({behavior: 'smooth', block: 'nearest'});
    }
  }, 30);
}

// Buscador compacto (solo muestra coincidencias al escribir, sin listas desplegables largas)
function mountProductPicker({wrapEl, hiddenInput, products, pm, st = null, mode = 'manufacture', initialId = null, placeholder = 'Escribe para buscar el producto...', onChange, extraActionHtml = '', quickCreateData = null}) {
  if (!wrapEl || !hiddenInput) return {setSelected() {}, refresh() {}, focus() {}};
  let openSearch = !initialId;

  const setVal = (id) => {
    const valid = id && pm[+id] ? Number(id) : '';
    hiddenInput.value = valid ? String(valid) : '';
    openSearch = !valid;
    paint();
    if (typeof onChange === 'function') onChange(valid ? pm[valid] : null);
  };

  const openCreator = (prefillText = '') => {
    if (!quickCreateData) return;
    const resEl = wrapEl.querySelector('.fp-res');
    const qcEl = wrapEl.querySelector('.fp-qc');
    if (resEl) resEl.innerHTML = '';
    if (!qcEl) return;
    openInlineQuickProduct({
      containerEl: qcEl,
      mode,
      prefill: prefillText,
      D: quickCreateData,
      onCreated: (newP) => setVal(newP.id),
      onCancel: () => { wrapEl.querySelector('.fp-q')?.focus(); }
    });
  };

  const paintResults = (query = '') => {
    const resEl = wrapEl.querySelector('.fp-res');
    if (!resEl) return;
    const t = String(query || '').trim();
    if (!t) {
      resEl.innerHTML = '';
      return;
    }
    const {shown, total} = searchProdMatches(products, t, mode, 6);
    const exact = hasExactProdName(products, t);
    const createBtnHtml = (quickCreateData && !exact)
      ? `<button type="button" class="item fp-create-opt" data-fpcreate="1">
          <span><b>+ Crear "${esc(t)}"</b><small>${mode === 'material' ? 'Guardar nuevo ingrediente en inventario' : 'Guardar nuevo producto terminado en inventario'}</small></span>
          <span class="badge ok" style="font-size:.7rem">Nuevo</span>
        </button>`
      : '';
    if (!shown.length) {
      resEl.innerHTML = createBtnHtml || `<small class="mut" style="display:block;padding:.35rem .2rem">Sin ${mode === 'material' ? 'materiales' : 'productos'} que coincidan con esa búsqueda.</small>`;
      return;
    }
    resEl.innerHTML = shown.map(p => `<button type="button" class="item fp-opt" data-fpid="${p.id}">
        <span><b>${esc(p.name)}</b><small>${esc(formatPickerSub(p, mode, st))}</small></span>
        <span class="mut">Elegir</span>
      </button>`).join('') + (total > shown.length
      ? `<small class="mut" style="display:block;text-align:center;padding:.2rem 0">Hay ${total - shown.length} más · escribe más letras para afinar</small>`
      : '') + createBtnHtml;
  };

  const paint = () => {
    const selId = +hiddenInput.value || 0;
    const selP = selId ? pm[selId] : null;
    if (selP && !openSearch) {
      wrapEl.innerHTML = `<div class="fp-sel">
        <div style="flex:1;min-width:130px">
          <b>${esc(selP.name)}</b>
          <small class="mut" style="display:block">${esc(formatPickerSub(selP, mode, st))}</small>
        </div>
        <div class="row0" style="gap:.35rem;flex-wrap:wrap;flex:none">
          <button type="button" class="btn ghost fp-chg" data-nodelay="1" style="min-height:36px;padding:.25rem .65rem;font-size:.82rem">Cambiar</button>
          <button type="button" class="btn ghost fp-clr" data-nodelay="1" title="Quitar selección" aria-label="Quitar selección" style="min-height:36px;min-width:36px;padding:.2rem .5rem">&times;</button>
          ${extraActionHtml}
        </div>
      </div>`;
      const chg = wrapEl.querySelector('.fp-chg');
      const clr = wrapEl.querySelector('.fp-clr');
      if (chg) chg.onclick = () => {
        openSearch = true;
        paint();
        setTimeout(() => wrapEl.querySelector('.fp-q')?.focus(), 30);
      };
      if (clr) clr.onclick = () => setVal('');
    } else {
      wrapEl.innerHTML = `<div class="fp-box stack" style="gap:.4rem">
        <div class="row0" style="gap:.4rem">
          <input type="search" class="fp-q" placeholder="${esc(placeholder)}" autocomplete="off" style="flex:1;margin:0">
          ${quickCreateData ? `<button type="button" class="btn ghost fp-new" data-nodelay="1" style="min-height:42px;padding:.25rem .65rem;font-size:.82rem;white-space:nowrap">+ Nuevo</button>` : ''}
          ${selP ? '<button type="button" class="lnk fp-cancel" style="padding:0 .25rem;font-size:.82rem;white-space:nowrap">Cancelar</button>' : ''}
        </div>
        <div class="list fp-res" style="gap:.35rem"></div>
        <div class="fp-qc"></div>
      </div>`;
      const qInp = wrapEl.querySelector('.fp-q');
      const newB = wrapEl.querySelector('.fp-new');
      const cancelB = wrapEl.querySelector('.fp-cancel');
      if (qInp) {
        qInp.oninput = (e) => {
          const qcEl = wrapEl.querySelector('.fp-qc');
          if (qcEl && qcEl.innerHTML) qcEl.innerHTML = '';
          paintResults(e.target.value);
        };
        qInp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            const first = wrapEl.querySelector('.fp-opt');
            if (first) { setVal(+first.dataset.fpid); return; }
            const cr = wrapEl.querySelector('[data-fpcreate]');
            if (cr) openCreator(qInp.value.trim());
          }
        });
      }
      if (newB) newB.onclick = () => openCreator(qInp?.value.trim() || '');
      if (cancelB) cancelB.onclick = () => { openSearch = false; paint(); };
      wrapEl.querySelector('.fp-res').onclick = (e) => {
        if (e.target.closest('[data-fpcreate]')) { openCreator(qInp?.value.trim() || ''); return; }
        const b = e.target.closest('.fp-opt');
        if (b) setVal(+b.dataset.fpid);
      };
    }
  };

  if (initialId && pm[+initialId]) {
    hiddenInput.value = String(initialId);
    openSearch = false;
  } else {
    hiddenInput.value = '';
    openSearch = true;
  }
  paint();

  return {
    setSelected: setVal,
    refresh: paint,
    focus: () => setTimeout(() => wrapEl.querySelector('.fp-q')?.focus(), 40)
  };
}



// Buscador compacto de fórmulas guardadas (sin listas desplegables largas)
function mountRecipePicker({wrapEl, hiddenInput, recipes, pm, initialId = null, placeholder = 'Escribe para buscar fórmula o producto...', onChange}) {
  if (!wrapEl || !hiddenInput) return {setSelected() {}, refresh() {}, focus() {}};
  const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const findRec = (id) => (id != null && id !== '') ? (recipes.find(r => String(r.id) === String(id)) || null) : null;
  const subOf = (r) => {
    if (!r) return '';
    const fp = pm[r.product_id];
    const tot = (r.recipe_items || []).reduce((a, i) => a + Number(i.quantity || 0) * costOf(pm, i.product_id), 0);
    const uCost = Number(r.yield_qty) > 0 ? tot / Number(r.yield_qty) : 0;
    return [
      fp ? `Fabrica: ${fp.name}` : '',
      isBatchRecipe(r) ? `Lote ${recipeBatchTxt(r)} → ${qty(r.yield_qty)} ${fp?.unit || 'und'}` : `Rinde ${qty(r.yield_qty)} ${fp?.unit || 'und'}`,
      `${(r.recipe_items || []).length} mat.`,
      uCost > 0 ? `${fmtCur(uCost)}/${fp?.unit || 'und'}` : ''
    ].filter(Boolean).join(' · ');
  };

  let openSearch = !findRec(initialId);

  const setVal = (id, opts = {}) => {
    const found = findRec(id);
    hiddenInput.value = found ? String(found.id) : '';
    openSearch = !found;
    paint();
    if (!opts.silent && typeof onChange === 'function') onChange(found);
  };

  const paintResults = (rawQuery = '') => {
    const resEl = wrapEl.querySelector('.fp-res');
    if (!resEl) return;
    const t = norm(rawQuery);
    if (!t) {
      resEl.innerHTML = '';
      return;
    }
    const hits = recipes.filter(r => {
      const fp = pm[r.product_id];
      return norm(`${r.name || ''} ${fp?.name || ''} ${fp?.sku || ''} ${r.batch_label || ''} ${r.notes || ''}`).includes(t);
    });
    const shown = hits.slice(0, 6);
    if (!shown.length) {
      resEl.innerHTML = '<small class="mut" style="display:block;padding:.35rem .2rem">Sin fórmulas que coincidan con esa búsqueda.</small>';
      return;
    }
    resEl.innerHTML = shown.map(r => `<button type="button" class="item fp-opt" data-frid="${r.id}">
        <span><b>${esc(r.name)}</b><small>${esc(subOf(r))}</small></span>
        <span class="mut">Elegir</span>
      </button>`).join('') + (hits.length > shown.length
      ? `<small class="mut" style="display:block;text-align:center;padding:.2rem 0">Hay ${hits.length - shown.length} más · escribe más letras para afinar</small>`
      : '');
  };

  const paint = () => {
    const selR = findRec(hiddenInput.value);
    if (selR && !openSearch) {
      wrapEl.innerHTML = `<div class="fp-sel">
        <div style="flex:1;min-width:130px">
          <b>${esc(selR.name)}</b>
          <small class="mut" style="display:block">${esc(subOf(selR))}</small>
        </div>
        <div class="row0" style="gap:.35rem;flex:none">
          <button type="button" class="btn ghost fp-chg" data-nodelay="1" style="min-height:36px;padding:.25rem .65rem;font-size:.82rem">Cambiar</button>
          <button type="button" class="btn ghost fp-clr" data-nodelay="1" title="Quitar fórmula seleccionada" aria-label="Quitar fórmula seleccionada" style="min-height:36px;min-width:36px;padding:.2rem .5rem">&times;</button>
        </div>
      </div>`;
      const chg = wrapEl.querySelector('.fp-chg');
      const clr = wrapEl.querySelector('.fp-clr');
      if (chg) chg.onclick = () => {
        openSearch = true;
        paint();
        setTimeout(() => wrapEl.querySelector('.fp-q')?.focus(), 30);
      };
      if (clr) clr.onclick = () => setVal('');
    } else {
      wrapEl.innerHTML = `<div class="fp-box stack" style="gap:.4rem">
        <div class="row0" style="gap:.4rem">
          <input type="search" class="fp-q" placeholder="${esc(placeholder)}" autocomplete="off" style="flex:1;margin:0">
          ${selR ? '<button type="button" class="lnk fp-cancel" style="padding:0 .25rem;font-size:.82rem;white-space:nowrap">Cancelar</button>' : ''}
        </div>
        <div class="list fp-res" style="gap:.35rem"></div>
      </div>`;
      const qInp = wrapEl.querySelector('.fp-q');
      const cancelB = wrapEl.querySelector('.fp-cancel');
      if (qInp) {
        qInp.oninput = (e) => paintResults(e.target.value);
        qInp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            const first = wrapEl.querySelector('.fp-opt');
            if (first) setVal(+first.dataset.frid);
          } else if (e.key === 'Escape' && selR) {
            e.preventDefault();
            openSearch = false;
            paint();
          }
        });
      }
      if (cancelB) cancelB.onclick = () => { openSearch = false; paint(); };
      wrapEl.querySelector('.fp-res').onclick = (e) => {
        const b = e.target.closest('.fp-opt');
        if (b) setVal(+b.dataset.frid);
      };
    }
  };

  if (initialId && findRec(initialId)) {
    hiddenInput.value = String(initialId);
    openSearch = false;
  } else {
    hiddenInput.value = '';
    openSearch = true;
  }
  paint();

  return {
    setSelected: setVal,
    refresh: paint,
    focus: () => setTimeout(() => wrapEl.querySelector('.fp-q')?.focus(), 40)
  };
}

function compatibleUnits(units, um, baseSym) {
  const base = um?.[baseSym];
  if (!base || !base.kind || !(Number(base.factor_to_base) > 0)) return [{symbol: baseSym || 'und', factor_to_base: 1}];
  const list = (units || []).filter(u => u.kind === base.kind && Number(u.factor_to_base) > 0);
  return list.length ? list : [base];
}

function convertQtyUnit(val, fromSym, toSym, um) {
  const n = Number(val) || 0;
  if (!fromSym || !toSym || fromSym === toSym) return n;
  const uFrom = um?.[fromSym], uTo = um?.[toSym];
  if (!uFrom || !uTo || uFrom.kind !== uTo.kind || !(Number(uTo.factor_to_base) > 0)) return n;
  return n * (Number(uFrom.factor_to_base) / Number(uTo.factor_to_base));
}

const costOf = (pm, id) => Number(pm[id]?.avg_cost_usd || 0);
const costLine = (tot, unitCost, fp, pm) => {
  const pr = Number(fp?.sale_price_usd || 0);
  return `Costo total: <b>${fmtCur(tot)}</b><br>Costo por ${esc(fp?.unit || 'unidad')}: <b>${fmtCur(unitCost)}</b>${S.rate ? ' (' + fmt(unitCost * S.rate) + ' Bs)' : ''}${pr ? ` | Margen: <b>${fmt((pr - unitCost) / pr * 100, 0)}%</b>` : ''}`;
};

// ---------- Fórmulas (con conversión de unidades, duplicación rápida y clonación de variante) ----------
const FM = {q: ''};
const PH = {q: '', status: 'all'};
let PR_PRE_REC_ID = null;

async function viewFormulas() {
  const D = await prData(), {recipes, pm} = D;
  $('#view').innerHTML = `
    <div class="stack" style="gap:.6rem;margin-bottom:.8rem">
      <button type="button" class="btn" id="fAddTop">+ Nueva fórmula</button>
      ${recipes.length > 3 ? `<input id="fQ" type="search" placeholder="Buscar fórmula o producto..." value="${esc(FM.q)}">` : ''}
    </div>
    <div class="list" id="fList"></div>
    <button class="fab" id="fAdd" aria-label="Nueva fórmula">+</button>`;

  const draw = () => {
    const t = normTxt(FM.q.trim());
    const list = recipes.filter(r => {
      if (!t) return true;
      const fp = pm[r.product_id];
      return normTxt(`${r.name || ''} ${fp?.name || ''} ${r.batch_label || ''} ${r.notes || ''}`).includes(t);
    });
    $('#fList').innerHTML = list.map(r => {
      const tot = r.recipe_items.reduce((a, i) => a + i.quantity * costOf(pm, i.product_id), 0), u = tot / r.yield_qty, fp = pm[r.product_id], pr = Number(fp?.sale_price_usd || 0);
      return `<div class="loan-item">
        <button type="button" class="loan-item-main" data-id="${r.id}">
          <span style="flex:1;min-width:140px">
            <b>${esc(r.name)}</b>${isBatchRecipe(r) ? '<span class="badge prep" style="font-size:.66rem;margin-left:.35rem">Por lote</span>' : ''}
            <small style="display:block;color:var(--mut)">${isBatchRecipe(r) ? `Base: ${esc(recipeBatchTxt(r))} → Rinde ${qty(r.yield_qty)} ${esc(fp?.unit)} de ${esc(fp?.name)}` : `Rinde ${qty(r.yield_qty)} ${esc(fp?.unit)} de ${esc(fp?.name)}`} · ${r.recipe_items.length} materiales</small>
            <small style="display:block;color:var(--mut)">Costo: <b>${fmtCur(u)}</b>${S.rate ? ' (' + fmt(u * S.rate) + ' Bs)' : ''} por ${esc(fp?.unit)}${pr ? ' | Margen <span class="' + ((pr - u) < 0 ? 'bad' : 'in') + '">' + fmt((pr - u) / pr * 100, 0) + '%</span>' : ''}</small>
          </span>
          <span class="mut">&rsaquo;</span>
        </button>
        <div class="loan-item-foot">
          <span class="row0" style="gap:.65rem">
            <button type="button" class="lnk" data-id="${r.id}" style="font-size:.82rem;padding:0">Editar</button>
            <button type="button" class="lnk" data-fdup="${r.id}" data-nodelay="1" style="font-size:.82rem;padding:0;color:var(--mut)">Duplicar</button>
          </span>
          <button type="button" class="btn" data-fprod="${r.id}" data-nodelay="1" style="min-height:34px;padding:.2rem .8rem;font-size:.82rem">Producir</button>
        </div>
      </div>`;
    }).join('') || `<p class="mut">${t ? 'No hay fórmulas que coincidan con esa búsqueda.' : 'Aún no hay fórmulas. Pulsa el botón + para crear la primera.'}</p>`;
  };
  draw();

  if ($('#fQ')) $('#fQ').oninput = (e) => { FM.q = e.target.value; draw(); };
  $('#fAdd').onclick = () => formulaForm(null, D);
  if ($('#fAddTop')) $('#fAddTop').onclick = () => formulaForm(null, D);
  $('#fList').onclick = (e) => {
    const prodB = e.target.closest('[data-fprod]');
    if (prodB) {
      PR_PRE_REC_ID = +prodB.dataset.fprod;
      SUB.prod = 'producir';
      render();
      return;
    }
    const dupB = e.target.closest('[data-fdup]');
    if (dupB) {
      const rec = recipes.find(r => String(r.id) === dupB.dataset.fdup);
      if (rec) { formulaForm(null, D, rec); toast('Fórmula duplicada: busca el nuevo producto y cambia fragancia/color'); }
      return;
    }
    const b = e.target.closest('[data-id]');
    if (b) formulaForm(recipes.find(r => String(r.id) === b.dataset.id), D);
  };
}

function formulaForm(r, D, copyFrom = null) {
  const {products, units, pm, um, st} = D;
  const src = r || copyFrom;
  const isCopy = !r && !!copyFrom;
  const origProdName = isCopy && copyFrom.product_id && pm[copyFrom.product_id] ? pm[copyFrom.product_id].name : '';
  const initIsBatch = isBatchRecipe(src);
  const batchUnitOpts = (() => {
    const syms = [...new Set([...(units || []).map(u => u.symbol), 'g', 'kg', 'ml', 'L', 'und', ...(src?.batch_unit ? [src.batch_unit] : [])].filter(Boolean))];
    return syms;
  })();
  const initBatchUnit = src?.batch_unit || (batchUnitOpts.includes('g') ? 'g' : batchUnitOpts[0] || 'g');

  openSheet(r ? 'Editar fórmula' : (isCopy ? 'Duplicar fórmula para otro producto' : 'Nueva fórmula'), `<form id="fForm" class="stack">
    ${isCopy ? `<div class="cat-inline" style="font-size:.86rem">Duplicando la fórmula <b>${esc(copyFrom.name)}</b>${origProdName ? ` (originalmente fabricaba <b>${esc(origProdName)}</b>)` : ''}.<br>Se conservaron todos los materiales y cantidades: elige el <b>otro producto</b> que se fabricará y usa <b>Cambiar</b> en cualquier material (ej: fragancia o color) para reemplazarlo rápido.</div>` : ''}

    <div class="pf-sec stack">
      <div class="pf-sec-title">1. Producto y rendimiento</div>
      <div class="stack" style="gap:.35rem">
        <span style="font-size:.84rem;font-weight:700;color:var(--mut)">${isCopy ? 'Nuevo producto que se fabricará' : 'Producto que se fabrica'}</span>
        <input type="hidden" name="product_id" value="${isCopy ? '' : (src?.product_id || '')}">
        <div id="fProdPicker"></div>
        <small id="fSameProdWarn" class="warn hidden"></small>
      </div>
      <label>Nombre de la fórmula<input name="fname" required placeholder="${isCopy ? 'Ej: Desinfectante Pino 1L' : 'Ej: Desinfectante Lavanda 1L'}"></label>

      <label style="margin:0"><span id="fRendLbl">${initIsBatch ? 'Resultado estimado de la fórmula' : 'Cantidad que rinde esta fórmula'}</span> <span id="fRendUnit" class="mut"></span>
        <input name="rend" type="number" step="0.001" min="0.001" value="1" required>
      </label>
      <small id="fRendHint" class="mut ${initIsBatch ? '' : 'hidden'}" style="display:block;margin-top:-.2rem">Cantidad de producto terminado que suele salir con ese lote base (se usa para calcular el costo unitario).</small>

      <details class="v-more" id="fBatchMore" ${initIsBatch ? 'open' : ''}>
        <summary>
          <span><b>Lote base (opcional)</b></span>
          <small class="mut" id="fBatchSum">${initIsBatch ? 'Activo' : 'Rendimiento normal'}</small>
        </summary>
        <div class="stack" style="margin-top:.6rem;gap:.55rem">
          <label class="chk" style="margin:0">
            <input type="checkbox" name="use_batch" ${initIsBatch ? 'checked' : ''}>
            <span><b>Calcular por tamaño de lote / ingrediente base</b><br>
              <small class="mut">Actívalo si tus proporciones dependen de un peso base (ej: 800 g de fruta pelada) distinto al resultado final (ej: 1300 g de mermelada).</small>
            </span>
          </label>
          <div id="fBatchBox" class="cat-inline stack ${initIsBatch ? '' : 'hidden'}" style="gap:.45rem">
            <b style="font-size:.86rem">Tamaño del lote base (escala los insumos)</b>
            <div class="fm-qty-row">
              <label style="margin:0">Cantidad base<input name="batch_size" type="number" step="0.001" min="0.001" value="${initIsBatch ? Number(src.batch_size) : ''}" placeholder="Ej: 800"></label>
              <label style="margin:0">Unidad<select name="batch_unit">${batchUnitOpts.map(u => `<option value="${esc(u)}" ${u === initBatchUnit ? 'selected' : ''}>${esc(u)}</option>`).join('')}</select></label>
            </div>
            <label style="margin:0">Nombre de la base (opcional)<input name="batch_label" value="${esc(initIsBatch ? (src.batch_label || '') : '')}" placeholder="Ej: Durazno pelado, Pulpa limpia, Harina"></label>
          </div>
        </div>
      </details>
    </div>

    <div class="pf-sec stack">
      <div class="title-row">
        <div class="pf-sec-title" style="margin:0">2. Materiales e insumos</div>
        <small class="mut" id="fMatCount">0 materiales</small>
      </div>
      <small id="fMatBatchHint" class="mut hidden" style="display:block;line-height:1.35"></small>
      <div id="fLines" class="stack" style="gap:.5rem"></div>
      <p id="fEmptyMat" class="mut" style="margin:.1rem 0;font-size:.86rem">Busca un material abajo y tócalo para agregarlo a la fórmula.</p>
      <div class="stack" id="fMatSearchW" style="gap:.35rem;padding-top:.15rem">
        <div class="row0" style="gap:.4rem">
          <input id="fMatQ" type="search" placeholder="Buscar material por nombre o código para agregar..." autocomplete="off" style="flex:1;margin:0">
          <button type="button" class="btn ghost" id="fMatNewBtn" data-nodelay="1" style="min-height:42px;padding:.25rem .65rem;font-size:.82rem;white-space:nowrap">+ Nuevo</button>
        </div>
        <div class="list fp-res" id="fMatRes" style="gap:.35rem"></div>
        <div id="fMatQc"></div>
        <small class="mut" style="display:block;line-height:1.35">Acepta subunidades compatibles (<b>g</b>/<b>kg</b>, <b>ml</b>/<b>L</b>). Al escribir la cantidad, pulsa <b>Enter</b> para añadir el siguiente.</small>
      </div>
      <div id="fCost" class="pf-auto-cost" style="display:block;line-height:1.45"></div>
    </div>

    <details class="v-more" id="fNotesMore" ${src?.notes ? 'open' : ''}>
      <summary>
        <span><b>Notas de preparación (opcional)</b></span>
        <small class="mut" id="fNotesSum">${src?.notes ? 'Con nota' : 'Sin notas'}</small>
      </summary>
      <div style="margin-top:.55rem">
        <label style="margin:0">Indicaciones de preparación<input name="notes" placeholder="Ej: mezclar lento 5 min antes de agregar fragancia"></label>
      </div>
    </details>

    <div class="row">
      <button class="btn" type="submit">${isCopy ? 'Guardar fórmula duplicada' : 'Guardar fórmula'}</button>
      ${r ? '<button type="button" class="btn ghost" id="fDupBtn" data-nodelay="1">Duplicar fórmula</button><button type="button" class="btn ghost" id="fDel">Desactivar</button>' : ''}
    </div></form>`);
  const f = $('#fForm').elements;
  let autoSuggestedName = '';

  const lines = () => [...document.querySelectorAll('#fLines .fln')].map(l => {
    const pid = +l.querySelector('[name=mp]').value;
    const rawQty = +l.querySelector('[name=mq]').value || 0;
    const fromU = l.querySelector('[name=mu]')?.value || pm[pid]?.unit;
    const baseU = pm[pid]?.unit || fromU;
    const conv = Math.round(convertQtyUnit(rawQty, fromU, baseU, um) * 1000000) / 1000000;
    return {product_id: pid, quantity: conv, rawQty, fromU, baseU, el: l};
  }).filter(i => i.product_id > 0);

  const fillUnitSel = (rowEl, keepUnit = null) => {
    const pid = +rowEl.querySelector('[name=mp]').value;
    const baseU = pm[pid]?.unit || 'und';
    const opts = compatibleUnits(units, um, baseU);
    const uSel = rowEl.querySelector('[name=mu]');
    const chosen = keepUnit && opts.some(u => u.symbol === keepUnit) ? keepUnit : baseU;
    uSel.innerHTML = opts.map(u => `<option value="${esc(u.symbol)}" ${u.symbol === chosen ? 'selected' : ''}>${esc(u.symbol)}</option>`).join('');
    uSel.disabled = opts.length <= 1;
  };

  const paintMatCardHeader = (rowEl, pid) => {
    const p = pm[pid];
    const nmEl = rowEl.querySelector('.fm-name');
    const subEl = rowEl.querySelector('.fm-sub');
    if (nmEl) nmEl.textContent = p ? p.name : ('Material #' + pid);
    if (subEl) subEl.textContent = p ? formatPickerSub(p, 'material', st) : '';
  };

  const upd = () => {
    const L = lines();
    const cntEl = $('#fMatCount');
    if (cntEl) cntEl.textContent = `${L.length} ${L.length === 1 ? 'material' : 'materiales'}`;
    if ($('#fEmptyMat')) $('#fEmptyMat').classList.toggle('hidden', L.length > 0);
    if ($('#fMatQ')) {
      $('#fMatQ').placeholder = L.length > 0
        ? '+ Agregar otro material o ingrediente...'
        : 'Buscar material por nombre o código para agregar...';
    }

    L.forEach(i => {
      const hint = i.el.querySelector('.fconv');
      if (!hint) return;
      const p = pm[i.product_id];
      const parts = [];
      if (i.fromU !== i.baseU && i.rawQty > 0) parts.push(`= ${qty(i.quantity)} ${i.baseU}`);
      const subCost = i.quantity * costOf(pm, i.product_id);
      if (subCost > 0) parts.push(`Subtotal: ${fmtCur(subCost, 4)}`);
      if (isUntracked(p)) parts.push('Insumo sin inventario');
      hint.textContent = parts.join(' · ');
    });
    const useB = !!f.use_batch?.checked;
    const selFp = pm[f.product_id.value];
    $('#fBatchBox')?.classList.toggle('hidden', !useB);
    $('#fRendHint')?.classList.toggle('hidden', !useB);
    if ($('#fRendLbl')) $('#fRendLbl').textContent = useB ? 'Resultado estimado de la fórmula' : 'Cantidad que rinde esta fórmula';
    if ($('#fRendUnit')) $('#fRendUnit').textContent = selFp?.unit ? `(${selFp.unit})` : '';
    if (f.batch_size) f.batch_size.required = useB;
    const bs = +f.batch_size?.value || 0;
    const bu = f.batch_unit?.value || 'g';
    const bl = (f.batch_label?.value || '').trim();
    const bSum = $('#fBatchSum');
    if (bSum) {
      bSum.textContent = useB
        ? (bs > 0 ? `Base: ${qty(bs)} ${bu}${bl ? ' de ' + bl : ''}` : 'Activo (indica cantidad)')
        : 'Rendimiento normal';
    }
    const nSum = $('#fNotesSum');
    if (nSum) {
      const nt = (f.notes?.value || '').trim();
      nSum.textContent = nt ? (nt.length > 26 ? nt.slice(0, 26) + '…' : nt) : 'Sin notas';
    }
    const mbh = $('#fMatBatchHint');
    if (mbh) {
      if (useB) {
        mbh.classList.remove('hidden');
        mbh.innerHTML = bs > 0
          ? `Indica el consumo real de inventario para 1 lote base de <b>${qty(bs)} ${esc(bu)}${bl ? ' de ' + esc(bl) : ''}</b> (ej: fruta entera con cáscara/semilla).`
          : 'Indica arriba el tamaño del lote base y agrega abajo el consumo real de inventario para ese lote.';
      } else {
        mbh.classList.add('hidden');
        mbh.textContent = '';
      }
    }

    const tot = L.reduce((a, i) => a + i.quantity * costOf(pm, i.product_id), 0), y = +f.rend.value || 1;
    const missCost = L.some(i => i.quantity > 0 && !costOf(pm, i.product_id) && !isUntracked(pm[i.product_id]));
    $('#fCost').innerHTML = costLine(tot, tot / y, selFp, pm)
      + (missCost ? '<br><span class="warn">Algún material con inventario no tiene costo registrado.</span>' : '');
  };

  const closeSwapBox = (rowEl) => {
    const box = rowEl.querySelector('.fm-swap');
    if (!box) return;
    box.classList.add('hidden');
    box.innerHTML = '';
  };

  const openSwapBox = (rowEl) => {
    const box = rowEl.querySelector('.fm-swap');
    if (!box) return;
    if (!box.classList.contains('hidden')) { closeSwapBox(rowEl); return; }
    // Cerrar otros buscadores de cambio abiertos
    document.querySelectorAll('#fLines .fln').forEach(x => { if (x !== rowEl) closeSwapBox(x); });
    box.classList.remove('hidden');
    box.innerHTML = `<div class="row0" style="gap:.4rem">
        <input type="search" class="fm-swap-q" placeholder="Buscar material de reemplazo (ej: otra fragancia o color)..." autocomplete="off" style="flex:1;margin:0">
        <button type="button" class="lnk fm-swap-cancel" style="padding:0 .25rem;font-size:.82rem">Cancelar</button>
      </div>
      <div class="list fp-res fm-swap-res" style="gap:.3rem"></div>
      <div class="fm-swap-qc"></div>`;
    const qInp = box.querySelector('.fm-swap-q');
    const resEl = box.querySelector('.fm-swap-res');
    const qcEl = box.querySelector('.fm-swap-qc');
    const applySwap = (newPid) => {
      const mp = rowEl.querySelector('[name=mp]');
      if (!mp || !pm[newPid]) return;
      const curUnit = rowEl.querySelector('[name=mu]')?.value || null;
      mp.value = String(newPid);
      paintMatCardHeader(rowEl, newPid);
      fillUnitSel(rowEl, curUnit);
      closeSwapBox(rowEl);
      upd();
      toast(`Material cambiado a "${pm[newPid].name}"`);
    };
    const openSwapCreate = (prefillTxt) => {
      resEl.innerHTML = '';
      openInlineQuickProduct({
        containerEl: qcEl,
        mode: 'material',
        prefill: prefillTxt,
        D,
        onCreated: (newP) => applySwap(newP.id),
        onCancel: () => qInp.focus()
      });
    };
    const paintSwap = (query) => {
      const t = String(query || '').trim();
      if (!t) { resEl.innerHTML = ''; return; }
      const {shown, total} = searchProdMatches(products, t, 'material', 6);
      const createHtml = !hasExactProdName(products, t)
        ? `<button type="button" class="item fp-create-opt" data-swcreate="1">
            <span><b>+ Crear "${esc(t)}"</b><small>Guardar ingrediente nuevo y usarlo aquí</small></span>
            <span class="badge ok" style="font-size:.7rem">Nuevo</span>
          </button>`
        : '';
      if (!shown.length) {
        resEl.innerHTML = createHtml || '<small class="mut" style="display:block;padding:.3rem .15rem">Sin materiales con esa búsqueda.</small>';
        return;
      }
      resEl.innerHTML = shown.map(p => `<button type="button" class="item fp-opt" data-swpid="${p.id}">
          <span><b>${esc(p.name)}</b><small>${esc(formatPickerSub(p, 'material', st))}</small></span>
          <span class="mut">Usar</span>
        </button>`).join('') + (total > shown.length
        ? `<small class="mut" style="display:block;text-align:center;padding:.15rem 0">Hay ${total - shown.length} más · escribe más letras</small>`
        : '') + createHtml;
    };
    qInp.oninput = (e) => { if (qcEl.innerHTML) qcEl.innerHTML = ''; paintSwap(e.target.value); };
    qInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const first = resEl.querySelector('[data-swpid]');
        if (first) { applySwap(+first.dataset.swpid); return; }
        if (resEl.querySelector('[data-swcreate]')) openSwapCreate(qInp.value.trim());
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeSwapBox(rowEl);
      }
    });
    box.querySelector('.fm-swap-cancel').onclick = () => closeSwapBox(rowEl);
    resEl.onclick = (e) => {
      if (e.target.closest('[data-swcreate]')) { openSwapCreate(qInp.value.trim()); return; }
      const b = e.target.closest('[data-swpid]');
      if (b) applySwap(+b.dataset.swpid);
    };
    setTimeout(() => qInp.focus(), 30);
  };

  const addLine = (pid, qv = '', focusQty = false) => {
    const p = pm[+pid];
    if (!p) return null;
    const d = document.createElement('div');
    d.className = 'fln fm-card stack';
    d.innerHTML = `
      <input type="hidden" name="mp" value="${p.id}">
      <div class="fm-head">
        <div style="flex:1;min-width:120px">
          <b class="fm-name">${esc(p.name)}</b>
          <small class="mut fm-sub" style="display:block">${esc(formatPickerSub(p, 'material', st))}</small>
        </div>
        <div class="row0" style="gap:.35rem;flex:none">
          <button type="button" class="lnk fm-chg" data-nodelay="1" style="padding:0 .2rem;font-size:.8rem">Cambiar</button>
          <button type="button" class="lnk bad" data-rm="1" title="Quitar material" style="padding:0 .25rem;font-size:1.05rem;line-height:1">&times;</button>
        </div>
      </div>
      <div class="fm-swap stack hidden" style="gap:.35rem"></div>
      <div class="fm-qty-row">
        <label style="margin:0">Cantidad<input name="mq" type="number" step="0.0001" min="0.0001" value="${qv !== '' && qv != null ? qv : ''}" placeholder="Ej: 1" required></label>
        <label style="margin:0">Unidad<select name="mu"></select></label>
      </div>
      <small class="mut fconv"></small>`;
    $('#fLines').appendChild(d);
    fillUnitSel(d);
    if (focusQty) {
      setTimeout(() => {
        const inp = d.querySelector('[name=mq]');
        if (inp) {
          inp.focus();
          inp.select();
          if (typeof inp.scrollIntoView === 'function') inp.scrollIntoView({behavior: 'smooth', block: 'center'});
        }
      }, 30);
    }
    return d;
  };

  const openMatQuickCreate = (prefillTxt = '') => {
    $('#fMatRes').innerHTML = '';
    openInlineQuickProduct({
      containerEl: $('#fMatQc'),
      mode: 'material',
      prefill: prefillTxt,
      D,
      onCreated: (newP) => pickMaterialFromSearch(newP.id),
      onCancel: () => $('#fMatQ')?.focus()
    });
  };

  const paintMatSearch = (query = '') => {
    const resEl = $('#fMatRes');
    if (!resEl) return;
    const t = String(query || '').trim();
    if (!t) { resEl.innerHTML = ''; return; }
    const {shown, total} = searchProdMatches(products, t, 'material', 6);
    const createHtml = !hasExactProdName(products, t)
      ? `<button type="button" class="item fp-create-opt" data-fcreatem="1">
          <span><b>+ Crear "${esc(t)}"</b><small>Guardar ingrediente nuevo en inventario y agregarlo</small></span>
          <span class="badge ok" style="font-size:.7rem">Nuevo</span>
        </button>`
      : '';
    if (!shown.length) {
      resEl.innerHTML = createHtml || '<small class="mut" style="display:block;padding:.35rem .2rem">Sin materiales que coincidan con esa búsqueda.</small>';
      return;
    }
    const existingIds = new Set(lines().map(x => Number(x.product_id)));
    resEl.innerHTML = shown.map(p => {
      const added = existingIds.has(Number(p.id));
      return `<button type="button" class="item fp-opt" data-faddm="${p.id}">
        <span><b>${esc(p.name)}</b><small>${esc(formatPickerSub(p, 'material', st))}</small></span>
        <span class="${added ? 'badge ok' : 'mut'}" style="${added ? 'font-size:.7rem' : ''}">${added ? 'En lista' : '+ Agregar'}</span>
      </button>`;
    }).join('') + (total > shown.length
      ? `<small class="mut" style="display:block;text-align:center;padding:.2rem 0">Hay ${total - shown.length} más · escribe más letras para afinar</small>`
      : '') + createHtml;
  };

  const pickMaterialFromSearch = (pid) => {
    const existingRow = [...document.querySelectorAll('#fLines .fln')].find(l => +l.querySelector('[name=mp]').value === Number(pid));
    $('#fMatQ').value = '';
    $('#fMatRes').innerHTML = '';
    if ($('#fMatQc')) $('#fMatQc').innerHTML = '';
    if (existingRow) {
      const inp = existingRow.querySelector('[name=mq]');
      if (inp) { inp.focus(); inp.select(); }
      toast(`"${pm[pid]?.name || 'Material'}" ya está en la fórmula`);
      return;
    }
    addLine(pid, '', true);
    upd();
  };

  $('#fMatQ').oninput = (e) => {
    if ($('#fMatQc')?.innerHTML) $('#fMatQc').innerHTML = '';
    paintMatSearch(e.target.value);
  };
  $('#fMatQ').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const first = $('#fMatRes')?.querySelector('[data-faddm]');
      if (first) { pickMaterialFromSearch(+first.dataset.faddm); return; }
      if ($('#fMatRes')?.querySelector('[data-fcreatem]')) openMatQuickCreate($('#fMatQ').value.trim());
    }
  });
  $('#fMatRes').onclick = (e) => {
    if (e.target.closest('[data-fcreatem]')) { openMatQuickCreate($('#fMatQ').value.trim()); return; }
    const b = e.target.closest('[data-faddm]');
    if (b) pickMaterialFromSearch(+b.dataset.faddm);
  };
  if ($('#fMatNewBtn')) $('#fMatNewBtn').onclick = () => openMatQuickCreate($('#fMatQ').value.trim());

  const checkSameProdWarn = (picked) => {
    const w = $('#fSameProdWarn');
    if (!w) return;
    if (isCopy && picked && Number(picked.id) === Number(copyFrom.product_id)) {
      w.textContent = 'Nota: seleccionaste el mismo producto de la fórmula original. Si quieres fabricar otro producto, pulsa "Cambiar".';
      w.classList.remove('hidden');
    } else {
      w.classList.add('hidden');
      w.textContent = '';
    }
  };

  const prodPicker = mountProductPicker({
    wrapEl: $('#fProdPicker'),
    hiddenInput: f.product_id,
    products,
    pm,
    st,
    mode: 'manufacture',
    quickCreateData: D,
    initialId: isCopy ? null : (src?.product_id || null),
    placeholder: isCopy ? 'Escribe para buscar el otro producto a fabricar...' : 'Escribe para buscar el producto que se fabrica...',
    onChange: (picked) => {
      checkSameProdWarn(picked);
      if (picked) {
        const curName = f.fname.value.trim();
        if (!curName || curName === autoSuggestedName) {
          f.fname.value = picked.name;
          autoSuggestedName = picked.name;
        }
      }
      upd();
    }
  });

  if (src) {
    f.fname.value = isCopy ? '' : src.name;
    f.rend.value = src.yield_qty;
    f.notes.value = src.notes || '';
    (src.recipe_items || []).forEach(i => addLine(i.product_id, i.quantity));
  }
  upd();

  if (isCopy) {
    prodPicker.focus();
  }

  $('#fLines').addEventListener('click', (e) => {
    const row = e.target.closest('.fln');
    if (!row) return;
    if (e.target.closest('.fm-chg')) { openSwapBox(row); return; }
    if (e.target.closest('[data-rm]')) {
      row.remove();
      upd();
    }
  });
  $('#fLines').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target.name !== 'mq') return;
    e.preventDefault();
    const qInp = $('#fMatQ');
    if (qInp) {
      qInp.focus();
      if (typeof qInp.scrollIntoView === 'function') qInp.scrollIntoView({behavior: 'smooth', block: 'center'});
    }
  });
  $('#fForm').addEventListener('input', (e) => {
    if (e.target.id === 'fMatQ' || e.target.classList.contains('fm-swap-q') || e.target.classList.contains('fp-q') || e.target.closest('.qp-inline')) return;
    upd();
  });
  $('#fForm').addEventListener('change', (e) => {
    if (e.target.id === 'fMatQ' || e.target.classList.contains('fm-swap-q') || e.target.classList.contains('fp-q') || e.target.closest('.qp-inline')) return;
    upd();
  });
  $('#fForm').onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const prodId = +f.product_id.value;
      if (!prodId || !pm[prodId]) throw new Error('Busca y selecciona el producto que se fabrica');
      const useB = !!f.use_batch?.checked;
      const bSize = useB ? (+f.batch_size.value || 0) : null;
      if (useB && !(bSize > 0)) throw new Error('Indica un tamaño de lote base mayor que cero');
      const clean = lines().filter(i => i.quantity > 0).map(i => ({product_id: i.product_id, quantity: i.quantity}));
      if (!clean.length) throw new Error('Busca y agrega al menos un material con cantidad');
      await q(db.rpc('guardar_formula', {
        p_id: r ? r.id : null,
        p_product_id: prodId,
        p_name: f.fname.value.trim(),
        p_yield: +f.rend.value,
        p_calc_mode: useB ? 'batch' : 'yield',
        p_batch_size: useB ? bSize : null,
        p_batch_unit: useB ? (f.batch_unit.value || 'g') : null,
        p_batch_label: useB ? (f.batch_label.value.trim() || null) : null,
        p_notes: f.notes.value.trim() || null,
        p_items: clean
      }));
      closeSheet(); toast(isCopy ? 'Fórmula duplicada y guardada' : 'Fórmula guardada'); render();
    });
  };
  if (r && $('#fDupBtn')) $('#fDupBtn').onclick = () => {
    formulaForm(null, D, r);
    toast('Fórmula duplicada: elige el nuevo producto y cambia fragancia/color');
  };
  if (r && $('#fDel')) $('#fDel').onclick = () => run(async () => {
    if (!confirm('¿Desactivar esta fórmula?')) return;
    await q(db.from('recipes').update({active: false}).eq('id', r.id)); closeSheet(); toast('Fórmula desactivada'); render();
  });
}

// ---------- Producir (buscador de fórmulas + soporte para fórmulas por lote base / resultado separado + insumos flexibles) ----------
async function viewProducir() {
  const D = await prData();
  const {products, recipes, units, pm, um, st} = D;
  const hasRecipes = recipes.length > 0;
  const preRecId = PR_PRE_REC_ID;
  PR_PRE_REC_ID = null;
  const preRec = preRecId ? (recipes.find(x => Number(x.id) === Number(preRecId)) || null) : null;
  let mode = (preRec || hasRecipes) ? 'formula' : 'free'; // 'formula' | 'free'
  let curRec = preRec;
  let rows = []; // {uid, pid, baseRecipeQty, planned, rawQty, unit, isExtra, touched}
  let rowSeq = 1;
  let outTouched = false;

  $('#view').innerHTML = `
    <div class="card stack">
      <div class="stack" style="gap:.35rem">
        <span style="font-size:.86rem;font-weight:700;color:var(--mut)">Tipo de producción</span>
        <div class="chips" id="pModeChips">
          <button type="button" data-pmode="formula" class="${mode === 'formula' ? 'on' : ''}">Usar fórmula guardada (${recipes.length})</button>
          <button type="button" data-pmode="free" class="${mode === 'free' ? 'on' : ''}">Fórmula de una sola vez</button>
        </div>
      </div>

      <div id="pRecW" class="stack ${mode === 'formula' ? '' : 'hidden'}" style="gap:.35rem">
        <span style="font-size:.86rem;font-weight:700;color:var(--mut)">Fórmula a fabricar</span>
        <input type="hidden" id="pRec" value="">
        ${hasRecipes
          ? '<div id="pRecPicker"></div>'
          : '<p class="mut" style="margin:0;font-size:.86rem">Aún no tienes fórmulas guardadas. Crea una en la pestaña <b>Fórmulas</b> o usa <b>Fórmula de una sola vez</b>.</p>'}
      </div>

      <div id="pProdW" class="stack ${mode === 'free' ? '' : 'hidden'}" style="gap:.35rem">
        <span style="font-size:.86rem;font-weight:700;color:var(--mut)">Producto que se fabrica</span>
        <input type="hidden" id="pProd" value="">
        <div id="pProdPicker"></div>
      </div>

      <div id="pBatchW" class="cat-inline stack hidden" style="gap:.4rem">
        <div class="title-row" style="gap:.4rem">
          <b style="font-size:.88rem" id="pBatchTitle">Tamaño del lote / Base</b>
          <span class="badge ok" style="font-size:.66rem">Escala insumos</span>
        </div>
        <div class="fm-qty-row">
          <label style="margin:0">Cantidad del lote hoy<input id="pBatchQty" type="number" step="0.001" min="0.001" placeholder="Ej: 800"></label>
          <label style="margin:0">Unidad<select id="pBatchUnit"></select></label>
        </div>
        <small class="mut" id="pBatchHint" style="display:block"></small>
      </div>

      <div class="stack" style="gap:.35rem">
        <div class="title-row" style="gap:.4rem">
          <label for="pQty" style="margin:0"><span id="pQtyLbl">Cantidad a producir</span> <span id="pUnit" class="mut"></span></label>
          <span id="pOutBadge" class="badge hidden" style="font-size:.66rem">Solo inventario y costo</span>
        </div>
        <input id="pQty" type="number" step="0.001" min="0.001" placeholder="Ej: 10" style="margin:0">
        <small class="mut hidden" id="pEstYield" style="display:block"></small>
        <small class="mut hidden" id="pFinStock" style="display:block"></small>
      </div>
    </div>

    <div class="card stack hidden" id="pBox">
      <div class="title-row">
        <h2 style="margin:0">Materiales del lote</h2>
        <small class="mut" id="pMatCount">0 materiales</small>
      </div>
      <p class="mut" id="pHint" style="margin:0;font-size:.85rem"></p>

      <div id="pLines" class="stack" style="gap:.5rem"></div>

      <div id="pMatSearchW" class="stack" style="gap:.35rem">
        <div class="row0" style="gap:.4rem">
          <input id="pMatQ" type="search" placeholder="+ Buscar material para agregar a este lote..." autocomplete="off" style="flex:1;margin:0">
          <button type="button" class="btn ghost" id="pMatNewBtn" data-nodelay="1" style="min-height:42px;padding:.25rem .65rem;font-size:.82rem;white-space:nowrap">+ Nuevo</button>
        </div>
        <div class="list fp-res" id="pMatRes" style="gap:.35rem"></div>
        <div id="pMatQc"></div>
      </div>
      <div id="pResetW" class="hidden" style="text-align:right">
        <button type="button" class="lnk" id="pResetBtn" style="padding:0;font-size:.82rem">Restablecer insumos según la fórmula</button>
      </div>

      <div id="pSum" class="pf-auto-cost" style="display:block;line-height:1.45"></div>

      <div id="pUpdRecW" class="hidden">
        <label class="chk" style="margin:0">
          <input type="checkbox" id="pUpdRec">
          <span><b>Actualizar también la fórmula guardada</b><br><small class="mut">Guarda estos materiales y proporciones para futuras producciones (si lo dejas sin marcar, solo aplica a este lote).</small></span>
        </label>
      </div>

      <div id="pSaveW" class="stack hidden" style="gap:.45rem">
        <label class="chk" style="margin:0"><input type="checkbox" id="pSave"> Guardar como fórmula para usarla otra vez</label>
        <label id="pNameW" class="hidden" style="margin:0">Nombre de la fórmula<input id="pName" placeholder="Ej: Desinfectante Pino 20L"></label>
      </div>

      <label style="margin:0">Nota / N.° de lote (opcional)<input id="pNotes" placeholder="Ej: lote 12"></label>
      <div class="row" style="margin:0">
        <button type="button" class="btn" id="pDraft">Crear orden (en proceso)</button>
        <button type="button" class="btn ghost" id="pGo">Producir y finalizar</button>
      </div>
    </div>`;

  const fin = () => pm[mode === 'free' ? +$('#pProd').value : curRec?.product_id];
  const isBatchMode = () => mode === 'formula' && isBatchRecipe(curRec);

  const batchQtyInRecipeUnit = () => {
    if (!isBatchMode()) return 0;
    const raw = +$('#pBatchQty').value || 0;
    const fromU = $('#pBatchUnit').value || curRec.batch_unit || 'g';
    const toU = curRec.batch_unit || fromU;
    return Math.round(convertQtyUnit(raw, fromU, toU, um) * 1000000) / 1000000;
  };

  const getScaleFactor = () => {
    if (mode !== 'formula' || !curRec) return 1;
    if (isBatchMode()) {
      const bVal = batchQtyInRecipeUnit();
      return bVal > 0 ? bVal / (Number(curRec.batch_size) || 1) : 0;
    }
    const n = +$('#pQty').value || 0;
    return n > 0 ? n / (Number(curRec.yield_qty) || 1) : 0;
  };

  const baseQtyOfRow = (row) => {
    const p = pm[row.pid];
    const baseU = p?.unit || row.unit || 'und';
    return Math.round(convertQtyUnit(Number(row.rawQty || 0), row.unit || baseU, baseU, um) * 1000000) / 1000000;
  };

  const hasRecipeDiff = () => {
    if (mode !== 'formula' || !curRec) return false;
    const factor = getScaleFactor();
    const n = +$('#pQty').value || 0;
    if (!(factor > 0) || !(n > 0)) return false;
    const orig = curRec.recipe_items || [];
    const activeRows = rows.filter(r => baseQtyOfRow(r) > 0.000001);
    if (rows.some(r => r.isExtra) || activeRows.length !== orig.length) return true;
    if (isBatchMode()) {
      const estOut = Math.round(factor * Number(curRec.yield_qty || 1) * 1000) / 1000;
      if (Math.abs(n - estOut) > 0.0005) return true;
    }
    return orig.some((oi, idx) => {
      const r = rows[idx];
      if (!r || Number(r.pid) !== Number(oi.product_id)) return true;
      const expected = Math.round(Number(oi.quantity || 0) * factor * 10000) / 10000;
      return Math.abs(baseQtyOfRow(r) - expected) > 0.0005;
    });
  };

  const paintHeaderPreview = () => {
    const fp = fin();
    const n = +$('#pQty').value || 0;
    const bm = isBatchMode();

    $('#pBatchW').classList.toggle('hidden', !bm);
    $('#pOutBadge').classList.toggle('hidden', !bm);
    $('#pQtyLbl').textContent = bm ? 'Resultado obtenido' : 'Cantidad a producir';
    $('#pUnit').textContent = fp ? `(${fp.unit})` : '';

    if (bm) {
      const factor = getScaleFactor();
      const bTitle = curRec.batch_label ? `Tamaño del lote · ${curRec.batch_label}` : 'Tamaño del lote / Base';
      $('#pBatchTitle').textContent = bTitle;
      const bInRecU = batchQtyInRecipeUnit();
      const chosenU = $('#pBatchUnit').value || curRec.batch_unit || 'g';
      const convNote = (chosenU !== (curRec.batch_unit || 'g') && bInRecU > 0) ? ` (= ${qty(bInRecU)} ${esc(curRec.batch_unit || 'g')})` : '';
      $('#pBatchHint').innerHTML = `Fórmula base: <b>${esc(recipeBatchTxt(curRec))}</b>${factor > 0 ? ` · Factor: <b>${fmt(factor, 2)}×</b>${convNote}` : ''}`;

      const est = factor > 0 ? Math.round(factor * Number(curRec.yield_qty || 1) * 1000) / 1000 : 0;
      const ey = $('#pEstYield');
      if (est > 0) {
        ey.classList.remove('hidden');
        const diffEst = Math.abs(n - est) > 0.0005;
        ey.innerHTML = `Estimado según este lote: <b>${qty(est)} ${esc(fp?.unit || 'und')}</b>${diffEst ? ` · <button type="button" class="lnk" id="pApplyEst" style="padding:0;font-size:.82rem">Usar estimado</button>` : ' · Puedes cambiar el resultado real sin mover los insumos'}`;
        if ($('#pApplyEst')) {
          $('#pApplyEst').onclick = () => {
            $('#pQty').value = est;
            outTouched = false;
            paintHeaderPreview();
            calc();
          };
        }
      } else {
        ey.classList.add('hidden');
        ey.innerHTML = '';
      }
    } else {
      $('#pEstYield').classList.add('hidden');
      $('#pEstYield').innerHTML = '';
    }

    // Vista previa de stock del producto terminado
    const fs = $('#pFinStock');
    if (fp) {
      fs.classList.remove('hidden');
      if (isUntracked(fp)) {
        fs.innerHTML = `Producto sin control de inventario`;
      } else {
        const curSt = Number(st[fp.id] || 0);
        const nextSt = Math.round((curSt + Math.max(0, n)) * 1000) / 1000;
        fs.innerHTML = n > 0
          ? `Stock actual de <b>${esc(fp.name)}</b>: <b>${qty(curSt)} ${esc(fp.unit)}</b> → quedará en <b class="in">${qty(nextSt)} ${esc(fp.unit)}</b>`
          : `Stock actual de <b>${esc(fp.name)}</b>: <b>${qty(curSt)} ${esc(fp.unit)}</b>`;
      }
    } else {
      fs.classList.add('hidden');
      fs.innerHTML = '';
    }
  };

  const calc = () => {
    const fp = fin();
    if (!fp) return 0;
    let tot = 0, theo = 0, miss = false;
    const lack = [];
    const n = +$('#pQty').value || 1;

    rows.forEach(r => {
      const p = pm[r.pid];
      const untracked = isUntracked(p);
      const c = costOf(pm, r.pid);
      const actualBase = baseQtyOfRow(r);
      const planBase = Number(r.planned || 0);
      tot += actualBase * c;
      theo += planBase * c;
      if (!c && !untracked && actualBase > 0) miss = true;

      let sh = 0;
      if (!untracked) {
        sh = actualBase - (st[r.pid] || 0);
        if (sh > 0.0005) lack.push(`${p?.name} (faltan ${qty(sh)} ${p?.unit || ''})`);
      }

      // Actualizar texto en vivo de la tarjeta sin destruir el foco del input
      const card = document.querySelector(`#pLines .fm-card[data-ruid="${r.uid}"]`);
      if (card) {
        const convEl = card.querySelector('.fconv');
        const dispEl = card.querySelector('.pm-disp');
        const baseU = p?.unit || 'und';
        if (dispEl) {
          if (untracked) {
            dispEl.innerHTML = 'Insumo sin inventario';
          } else if (sh > 0.0005) {
            dispEl.innerHTML = `Disp: ${qty(st[r.pid] || 0)} ${esc(baseU)} · <span class="bad"><b>Faltan ${qty(sh)} ${esc(baseU)}</b></span>`;
          } else {
            dispEl.innerHTML = `Disp: <b>${qty(st[r.pid] || 0)} ${esc(baseU)}</b>`;
          }
        }
        if (convEl) {
          const parts = [];
          if ((r.unit || baseU) !== baseU && Number(r.rawQty || 0) > 0) parts.push(`= ${qty(actualBase)} ${baseU}`);
          if (mode === 'formula' && !r.isExtra) parts.push(`Teórico: ${qty(planBase)} ${baseU}`);
          const subCost = actualBase * c;
          if (subCost > 0) parts.push(`Subtotal: ${fmtCur(subCost, 4)}`);
          convEl.textContent = parts.join(' · ');
        }
      }
    });

    const cntEl = $('#pMatCount');
    if (cntEl) {
      const extras = rows.filter(r => r.isExtra).length;
      cntEl.textContent = `${rows.length} ${rows.length === 1 ? 'material' : 'materiales'}${extras ? ` (${extras} extra)` : ''}`;
    }

    const diff = tot - theo;
    const isDiff = hasRecipeDiff();
    $('#pResetW').classList.toggle('hidden', !(mode === 'formula' && curRec && isDiff));
    $('#pUpdRecW').classList.toggle('hidden', !(mode === 'formula' && curRec && isDiff));
    if (!isDiff && $('#pUpdRec')) $('#pUpdRec').checked = false;

    $('#pSum').innerHTML = costLine(tot, tot / n, fp, pm)
      + (mode === 'free' ? '' : `<br><span class="mut">Según la fórmula: ${fmtCur(theo)} | Diferencia: ${diff >= 0 ? '+' : ''}${fmtCur(diff)}</span>`)
      + (miss ? '<br><span class="warn">Algún material con inventario no tiene costo: el costo puede estar incompleto.</span>' : '')
      + (lack.length ? `<br><span class="warn">Inventario insuficiente: ${esc(lack.join(', '))}</span>` : '');
    return lack.length;
  };

  const closeSwapBox = (cardEl) => {
    const box = cardEl?.querySelector('.fm-swap');
    if (!box) return;
    box.classList.add('hidden');
    box.innerHTML = '';
  };

  const openSwapBox = (cardEl, row) => {
    const box = cardEl?.querySelector('.fm-swap');
    if (!box) return;
    if (!box.classList.contains('hidden')) { closeSwapBox(cardEl); return; }
    document.querySelectorAll('#pLines .fm-card').forEach(x => { if (x !== cardEl) closeSwapBox(x); });
    box.classList.remove('hidden');
    box.innerHTML = `<div class="row0" style="gap:.4rem">
        <input type="search" class="fm-swap-q" placeholder="Buscar insumo de reemplazo para este lote..." autocomplete="off" style="flex:1;margin:0">
        <button type="button" class="lnk fm-swap-cancel" style="padding:0 .25rem;font-size:.82rem">Cancelar</button>
      </div>
      <div class="list fp-res fm-swap-res" style="gap:.3rem"></div>`;
    const qInp = box.querySelector('.fm-swap-q');
    const resEl = box.querySelector('.fm-swap-res');
    const paintSwap = (query) => {
      const t = String(query || '').trim();
      if (!t) { resEl.innerHTML = ''; return; }
      const {shown, total} = searchProdMatches(products, t, 'material', 6);
      if (!shown.length) {
        resEl.innerHTML = '<small class="mut" style="display:block;padding:.3rem .15rem">Sin materiales con esa búsqueda.</small>';
        return;
      }
      resEl.innerHTML = shown.map(p => `<button type="button" class="item fp-opt" data-swpid="${p.id}">
          <span><b>${esc(p.name)}</b><small>${esc(formatPickerSub(p, 'material', st))}</small></span>
          <span class="mut">Usar</span>
        </button>`).join('') + (total > shown.length
        ? `<small class="mut" style="display:block;text-align:center;padding:.15rem 0">Hay ${total - shown.length} más · escribe más letras</small>`
        : '');
    };
    const applySwap = (newPid) => {
      const np = pm[newPid];
      if (!np) return;
      row.pid = newPid;
      row.touched = true;
      const opts = compatibleUnits(units, um, np.unit || 'und');
      if (!opts.some(u => u.symbol === row.unit)) row.unit = np.unit || 'und';
      drawRows();
      toast(`Material sustituido por "${np.name}" en este lote`);
    };
    qInp.oninput = (e) => paintSwap(e.target.value);
    qInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const first = resEl.querySelector('[data-swpid]');
        if (first) applySwap(+first.dataset.swpid);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeSwapBox(cardEl);
      }
    });
    box.querySelector('.fm-swap-cancel').onclick = () => closeSwapBox(cardEl);
    resEl.onclick = (e) => {
      const b = e.target.closest('[data-swpid]');
      if (b) applySwap(+b.dataset.swpid);
    };
    setTimeout(() => qInp.focus(), 30);
  };

  const drawRows = (focusUid = null) => {
    const wrap = $('#pLines');
    if (!rows.length) {
      wrap.innerHTML = '<p class="mut" style="margin:.1rem 0;font-size:.86rem">Busca un material arriba y tócalo para agregarlo a este lote.</p>';
      calc();
      return;
    }
    wrap.innerHTML = rows.map(r => {
      const p = pm[r.pid];
      const baseU = p?.unit || 'und';
      const opts = compatibleUnits(units, um, baseU);
      const chosenU = opts.some(u => u.symbol === r.unit) ? r.unit : baseU;
      r.unit = chosenU;
      const tag = mode === 'formula'
        ? (r.isExtra ? '<span class="badge prep" style="font-size:.68rem;margin-left:.35rem">Extra</span>' : '<span class="badge ok" style="font-size:.68rem;margin-left:.35rem">Fórmula</span>')
        : '';
      return `<div class="fm-card stack" data-ruid="${r.uid}">
        <div class="fm-head">
          <div style="flex:1;min-width:120px">
            <b>${esc(p?.name || ('Material #' + r.pid))}</b>${tag}
            <small class="mut pm-disp" style="display:block"></small>
          </div>
          <div class="row0" style="gap:.35rem;flex:none">
            <button type="button" class="lnk pm-chg" data-nodelay="1" style="padding:0 .2rem;font-size:.8rem">Cambiar</button>
            <button type="button" class="lnk bad" data-rm="1" title="Quitar del lote" style="padding:0 .25rem;font-size:1.05rem;line-height:1">&times;</button>
          </div>
        </div>
        <div class="fm-swap stack hidden" style="gap:.35rem"></div>
        <div class="fm-qty-row">
          <label style="margin:0">Real usado<input name="mq" type="number" step="0.0001" min="0" value="${r.rawQty !== '' && r.rawQty != null ? r.rawQty : ''}" placeholder="Ej: 1"></label>
          <label style="margin:0">Unidad<select name="mu" ${opts.length <= 1 ? 'disabled' : ''}>${opts.map(u => `<option value="${esc(u.symbol)}" ${u.symbol === chosenU ? 'selected' : ''}>${esc(u.symbol)}</option>`).join('')}</select></label>
        </div>
        <small class="mut fconv"></small>
      </div>`;
    }).join('');
    calc();
    if (focusUid != null) {
      setTimeout(() => {
        const inp = document.querySelector(`#pLines .fm-card[data-ruid="${focusUid}"] [name=mq]`);
        if (inp) { inp.focus(); inp.select(); }
      }, 30);
    }
  };

  const loadRowsFromRecipe = (factor) => {
    if (!curRec || !(factor > 0)) { rows = []; return; }
    rows = (curRec.recipe_items || []).map(i => {
      const p = pm[i.product_id];
      const plan = Math.round(Number(i.quantity || 0) * factor * 10000) / 10000;
      return {
        uid: rowSeq++,
        pid: Number(i.product_id),
        baseRecipeQty: Number(i.quantity || 0),
        planned: plan,
        rawQty: plan,
        unit: p?.unit || 'und',
        isExtra: false,
        touched: false
      };
    });
  };

  const rescaleRecipeRows = (factor) => {
    if (mode !== 'formula' || !curRec || !(factor > 0)) return;
    rows.forEach(r => {
      if (r.isExtra || r.baseRecipeQty == null) return;
      const plan = Math.round(r.baseRecipeQty * factor * 10000) / 10000;
      r.planned = plan;
      if (!r.touched) {
        const p = pm[r.pid];
        const baseU = p?.unit || 'und';
        r.rawQty = Math.round(convertQtyUnit(plan, baseU, r.unit || baseU, um) * 10000) / 10000;
      }
    });
  };

  const fillBatchUnitSelector = (rec) => {
    const sel = $('#pBatchUnit');
    if (!sel) return;
    const baseU = rec?.batch_unit || 'g';
    const opts = compatibleUnits(units, um, baseU);
    sel.innerHTML = opts.map(u => `<option value="${esc(u.symbol)}" ${u.symbol === baseU ? 'selected' : ''}>${esc(u.symbol)}</option>`).join('');
    sel.disabled = opts.length <= 1;
  };

  const addMatToBatch = (pid) => {
    const p = pm[+pid];
    if (!p) return;
    const existing = rows.find(r => Number(r.pid) === Number(pid));
    if (existing) {
      const inp = document.querySelector(`#pLines .fm-card[data-ruid="${existing.uid}"] [name=mq]`);
      if (inp) { inp.focus(); inp.select(); }
      toast(`"${p.name}" ya está en este lote`);
      return;
    }
    const nr = {
      uid: rowSeq++,
      pid: Number(p.id),
      baseRecipeQty: null,
      planned: 0,
      rawQty: '',
      unit: p.unit || 'und',
      isExtra: mode === 'formula',
      touched: true
    };
    rows.push(nr);
    drawRows(nr.uid);
  };

  const syncView = ({reloadRecipe = false, rescale = true} = {}) => {
    const n = +$('#pQty').value || 0;
    const bm = isBatchMode();
    const factor = getScaleFactor();
    $('#pRecW').classList.toggle('hidden', mode !== 'formula');
    $('#pProdW').classList.toggle('hidden', mode !== 'free');
    $('#pSaveW').classList.toggle('hidden', mode !== 'free');
    paintHeaderPreview();

    const ok = mode === 'formula'
      ? (!!curRec && (bm ? (factor > 0 && n > 0) : n > 0))
      : (!!fin() && n > 0);
    $('#pBox').classList.toggle('hidden', !ok);
    if (!ok) return;

    $('#pHint').textContent = mode === 'free'
      ? 'Agrega los materiales abajo y escribe la cantidad usada (acepta g/kg y ml/L).'
      : bm
        ? 'Los insumos se escalan con el Tamaño del lote. Si hoy la fruta o materia prima tuvo otra merma, corrige su Real usado aquí.'
        : 'Puedes corregir las cantidades reales, cambiar un insumo o agregar materiales extra abajo solo para este lote.';

    if (mode === 'formula') {
      if (reloadRecipe || (!rows.length && curRec)) loadRowsFromRecipe(factor);
      else if (rescale) rescaleRecipeRows(factor);
    }
    drawRows();
  };

  const applyPickedRecipe = (picked) => {
    curRec = picked;
    rows = [];
    outTouched = false;
    if (picked && isBatchRecipe(picked)) {
      fillBatchUnitSelector(picked);
      $('#pBatchQty').value = Number(picked.batch_size);
      $('#pQty').value = Number(picked.yield_qty || 1);
    } else {
      $('#pBatchQty').value = '';
      $('#pQty').value = picked ? Number(picked.yield_qty || 1) : '';
    }
    syncView({reloadRecipe: true});
  };

  if (hasRecipes) {
    mountRecipePicker({
      wrapEl: $('#pRecPicker'),
      hiddenInput: $('#pRec'),
      recipes,
      pm,
      initialId: preRec ? preRec.id : null,
      placeholder: 'Escribe para buscar la fórmula o producto...',
      onChange: applyPickedRecipe
    });
    if (preRec) applyPickedRecipe(preRec);
  }

  mountProductPicker({
    wrapEl: $('#pProdPicker'),
    hiddenInput: $('#pProd'),
    products,
    pm,
    st,
    mode: 'manufacture',
    quickCreateData: D,
    initialId: null,
    placeholder: 'Escribe para buscar el producto que se fabrica...',
    onChange: (picked) => {
      if (picked && !$('#pQty').value) $('#pQty').value = '1';
      syncView();
    }
  });

  $('#pModeChips').onclick = (e) => {
    const b = e.target.closest('[data-pmode]'); if (!b) return;
    const next = b.dataset.pmode;
    if (next === mode) return;
    mode = next;
    rows = [];
    outTouched = false;
    document.querySelectorAll('#pModeChips button').forEach(x => x.classList.toggle('on', x === b));
    if (mode === 'formula' && curRec) {
      if (isBatchRecipe(curRec)) {
        fillBatchUnitSelector(curRec);
        if (!$('#pBatchQty').value) $('#pBatchQty').value = Number(curRec.batch_size);
      }
      if (!$('#pQty').value) $('#pQty').value = Number(curRec.yield_qty || 1);
    }
    syncView({reloadRecipe: mode === 'formula'});
  };

  const onBatchSizeInput = () => {
    if (!isBatchMode()) return;
    const factor = getScaleFactor();
    if (!outTouched && factor > 0) {
      $('#pQty').value = Math.round(factor * Number(curRec.yield_qty || 1) * 1000) / 1000;
    }
    syncView({rescale: true});
  };
  $('#pBatchQty').oninput = onBatchSizeInput;
  $('#pBatchUnit').onchange = onBatchSizeInput;

  $('#pQty').oninput = () => {
    if (isBatchMode()) {
      outTouched = true;
      const n = +$('#pQty').value || 0;
      const factor = getScaleFactor();
      paintHeaderPreview();
      const ok = !!curRec && factor > 0 && n > 0;
      $('#pBox').classList.toggle('hidden', !ok);
      if (ok) {
        if (!rows.length) { loadRowsFromRecipe(factor); drawRows(); }
        else calc();
      }
      return;
    }
    syncView({rescale: true});
  };

  const openPMatCreate = (prefillTxt = '') => {
    $('#pMatRes').innerHTML = '';
    openInlineQuickProduct({
      containerEl: $('#pMatQc'),
      mode: 'material',
      prefill: prefillTxt,
      D,
      onCreated: (newP) => {
        $('#pMatQ').value = '';
        $('#pMatRes').innerHTML = '';
        addMatToBatch(newP.id);
      },
      onCancel: () => $('#pMatQ')?.focus()
    });
  };
  $('#pMatQ').oninput = (e) => {
    if ($('#pMatQc')?.innerHTML) $('#pMatQc').innerHTML = '';
    const t = e.target.value.trim();
    if (!t) { $('#pMatRes').innerHTML = ''; return; }
    const {shown, total} = searchProdMatches(products, t, 'material', 6);
    const createHtml = !hasExactProdName(products, t)
      ? `<button type="button" class="item fp-create-opt" data-pcreatem="1">
          <span><b>+ Crear "${esc(t)}"</b><small>Guardar ingrediente nuevo en inventario y agregarlo</small></span>
          <span class="badge ok" style="font-size:.7rem">Nuevo</span>
        </button>`
      : '';
    if (!shown.length) {
      $('#pMatRes').innerHTML = createHtml || '<small class="mut" style="display:block;padding:.3rem .15rem">Sin materiales con esa búsqueda.</small>';
      return;
    }
    const existingIds = new Set(rows.map(r => Number(r.pid)));
    $('#pMatRes').innerHTML = shown.map(p => {
      const added = existingIds.has(Number(p.id));
      return `<button type="button" class="item fp-opt" data-paddm="${p.id}">
        <span><b>${esc(p.name)}</b><small>${esc(formatPickerSub(p, 'material', st))}</small></span>
        <span class="${added ? 'badge ok' : 'mut'}" style="${added ? 'font-size:.7rem' : ''}">${added ? 'En lote' : '+ Agregar'}</span>
      </button>`;
    }).join('') + (total > shown.length ? `<small class="mut" style="display:block;text-align:center;padding:.15rem 0">Hay ${total - shown.length} más · escribe más letras</small>` : '') + createHtml;
  };
  $('#pMatQ').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const first = $('#pMatRes')?.querySelector('[data-paddm]');
      if (first) { addMatToBatch(+first.dataset.paddm); $('#pMatQ').value = ''; $('#pMatRes').innerHTML = ''; return; }
      if ($('#pMatRes')?.querySelector('[data-pcreatem]')) openPMatCreate($('#pMatQ').value.trim());
    }
  });
  $('#pMatRes').onclick = (e) => {
    if (e.target.closest('[data-pcreatem]')) { openPMatCreate($('#pMatQ').value.trim()); return; }
    const b = e.target.closest('[data-paddm]');
    if (b) { addMatToBatch(+b.dataset.paddm); $('#pMatQ').value = ''; $('#pMatRes').innerHTML = ''; }
  };
  if ($('#pMatNewBtn')) $('#pMatNewBtn').onclick = () => openPMatCreate($('#pMatQ').value.trim());

  $('#pLines').addEventListener('input', (e) => {
    if (e.target.name !== 'mq') return;
    const card = e.target.closest('.fm-card');
    const r = rows.find(x => String(x.uid) === card?.dataset.ruid);
    if (!r) return;
    r.rawQty = e.target.value;
    r.touched = true;
    calc();
  });
  $('#pLines').addEventListener('change', (e) => {
    if (e.target.name !== 'mu') return;
    const card = e.target.closest('.fm-card');
    const r = rows.find(x => String(x.uid) === card?.dataset.ruid);
    if (!r) return;
    r.unit = e.target.value;
    calc();
  });
  $('#pLines').addEventListener('click', (e) => {
    const card = e.target.closest('.fm-card');
    if (!card) return;
    const r = rows.find(x => String(x.uid) === card.dataset.ruid);
    if (!r) return;
    if (e.target.closest('.pm-chg')) { openSwapBox(card, r); return; }
    if (e.target.closest('[data-rm]')) {
      rows = rows.filter(x => x.uid !== r.uid);
      drawRows();
    }
  });
  $('#pLines').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target.name !== 'mq') return;
    e.preventDefault();
    const allInps = [...document.querySelectorAll('#pLines [name=mq]')];
    const idx = allInps.indexOf(e.target);
    if (mode === 'formula' && idx >= 0 && idx < allInps.length - 1) {
      allInps[idx + 1].focus();
      allInps[idx + 1].select();
      return;
    }
    const qInp = $('#pMatQ');
    if (qInp) {
      qInp.focus();
      if (typeof qInp.scrollIntoView === 'function') qInp.scrollIntoView({behavior: 'smooth', block: 'center'});
    }
  });

  $('#pResetBtn').onclick = () => {
    const factor = getScaleFactor() || 1;
    outTouched = false;
    if (isBatchMode()) {
      $('#pQty').value = Math.round(factor * Number(curRec.yield_qty || 1) * 1000) / 1000;
      paintHeaderPreview();
    }
    loadRowsFromRecipe(factor);
    drawRows();
    toast('Insumos restablecidos según la fórmula');
  };

  $('#pSave').onchange = () => $('#pNameW').classList.toggle('hidden', !$('#pSave').checked);

  const goProd = (finish) => run(async () => {
    const n = +$('#pQty').value || 0;
    const bm = isBatchMode();
    const factor = getScaleFactor();
    if (bm && !(factor > 0)) throw new Error('Indica un tamaño de lote mayor que cero');
    if (!(n > 0)) throw new Error(bm ? 'Indica el resultado obtenido mayor que cero' : 'Indica una cantidad a producir mayor que cero');
    const it = rows
      .map(r => {
        const act = baseQtyOfRow(r);
        return {product_id: Number(r.pid), planned: mode === 'free' ? act : Number(r.planned || 0), actual: act};
      })
      .filter(i => i.product_id > 0 && (i.actual > 0.000001 || (mode === 'formula' && i.planned > 0.000001)));

    if (!it.some(i => i.actual > 0.000001)) throw new Error('Agrega al menos un material con cantidad usada mayor que cero');
    const saveF = mode === 'free' && $('#pSave').checked;
    if (saveF && !$('#pName').value.trim()) throw new Error('Escribe un nombre para la fórmula');
    if (calc() && !confirm('Hay materiales con inventario insuficiente. ¿Registrar la producción de todos modos?')) return;

    let rid = curRec?.id;
    if (mode === 'free') {
      if (!(+$('#pProd').value)) throw new Error('Busca y selecciona el producto que se fabrica');
      const freeItems = it.filter(i => i.actual > 0.000001).map(i => ({product_id: i.product_id, quantity: i.actual}));
      rid = await q(db.rpc('guardar_formula', {
        p_id: null,
        p_product_id: +$('#pProd').value,
        p_name: saveF ? $('#pName').value.trim() : 'Una sola vez ' + new Date().toLocaleDateString('es-VE'),
        p_yield: n,
        p_notes: null,
        p_items: freeItems
      }));
      if (!saveF) await q(db.from('recipes').update({active: false}).eq('id', rid));
    } else if (curRec && $('#pUpdRec')?.checked) {
      // Actualizar la fórmula guardada respetando el modo (normal o por lote base)
      const scaleBack = bm ? (1 / factor) : (Number(curRec.yield_qty || 1) / n);
      const nextYield = bm ? Math.round((n / factor) * 1000) / 1000 : Number(curRec.yield_qty || 1);
      const updItems = it
        .filter(i => i.actual > 0.000001)
        .map(i => ({product_id: i.product_id, quantity: Math.round(i.actual * scaleBack * 1000000) / 1000000}));
      if (updItems.length) {
        await q(db.rpc('guardar_formula', {
          p_id: curRec.id,
          p_product_id: curRec.product_id,
          p_name: curRec.name,
          p_yield: nextYield,
          p_calc_mode: bm ? 'batch' : 'yield',
          p_batch_size: bm ? Number(curRec.batch_size) : null,
          p_batch_unit: bm ? (curRec.batch_unit || 'g') : null,
          p_batch_label: bm ? (curRec.batch_label || null) : null,
          p_notes: curRec.notes || null,
          p_items: updItems
        }));
      }
    }

    const id = await q(db.rpc('crear_orden_produccion', {
      p_recipe_id: rid,
      p_qty: n,
      p_batch_size: bm ? (+$('#pBatchQty').value || null) : null,
      p_batch_unit: bm ? ($('#pBatchUnit').value || curRec.batch_unit || 'g') : null,
      p_batch_label: bm ? (curRec.batch_label || null) : null,
      p_notes: $('#pNotes').value.trim() || null,
      p_items: it,
      p_finish: finish
    }));
    toast(finish ? 'Producción #' + id + ' finalizada. Inventario y costos actualizados.' : 'Orden #' + id + ' creada en proceso. Puedes modificarla en Historial.');
    render();
  });

  $('#pGo').onclick = () => goProd(true);
  $('#pDraft').onclick = () => goProd(false);
}

// ---------- Hoja de lote en foto (WhatsApp / Descargar / Imprimir) ----------
async function showProdSheet(o, L, pm) {
  const set = await q(db.from('settings').select('*').eq('id', 1).single()).catch(() => ({}));
  const stLabel = (PST[o.status]?.[0] || o.status || '').toUpperCase();
  const buildDoc = () => {
    const qProd = Number($('#oQty')?.value || o.qty_produced || 1);
    const items = L.map(l => {
      const p = pm[l.pid];
      return {
        name: p?.name || ('Material #' + l.pid),
        unit: p?.unit || 'und',
        untracked: isUntracked(p),
        planned: l.plan,
        actual: l.act,
        costUsd: l.act * costOf(pm, l.pid)
      };
    });
    const tot = items.reduce((a, x) => a + x.costUsd, 0);
    return {
      id: Number(o.id) < 0 ? 'LOC-' + Math.abs(o.id) : o.id,
      status: stLabel,
      dateStr: fdate(o.produced_at || o.created_at),
      productName: o.products?.name || pm[o.product_id]?.name || ('Producto #' + o.product_id),
      unit: o.products?.unit || pm[o.product_id]?.unit || 'und',
      qty: qProd,
      batchInfo: orderBatchTxt(o),
      items,
      totalCostUsd: tot,
      unitCostUsd: qProd > 0 ? tot / qProd : 0,
      notes: ($('#oNotes')?.value ?? o.notes ?? '').trim()
    };
  };

  let curBlob = null;
  const doc = buildDoc();
  openSheet('Hoja de lote #' + doc.id, `
    <label class="chk" style="margin-bottom:.6rem"><input type="checkbox" id="psShowCost"> Incluir costos en la hoja (solo administración)</label>
    <div id="psPrev"><p class="mut">Generando hoja de producción...</p></div>
    <div class="row">
      <button type="button" class="btn" id="psShare">Enviar por WhatsApp</button>
      <button type="button" class="btn ghost" id="psDown">Descargar foto</button>
    </div>
    <div class="row"><button type="button" class="btn ghost" id="psPrint">Imprimir</button></div>`);

  const paint = async () => {
    const withCosts = !!$('#psShowCost')?.checked;
    try {
      curBlob = await prodOrderBlob(doc, set, withCosts);
      if ($('#psPrev')) $('#psPrev').innerHTML = `<img class="rimg" src="${URL.createObjectURL(curBlob)}" alt="Hoja de producción">`;
    } catch (e) {
      if ($('#psPrev')) $('#psPrev').innerHTML = '<p class="mut">No se pudo generar la hoja de producción.</p>';
    }
  };
  paint();
  $('#psShowCost').onchange = paint;
  $('#psShare').onclick = () => run(async () => shareImage(curBlob, '', 'produccion-' + doc.id));
  $('#psDown').onclick = () => run(async () => { if (!curBlob) throw new Error('Generando imagen...'); downloadBlob(curBlob, 'produccion-' + doc.id + '.png'); });
  $('#psPrint').onclick = () => {
    const withCosts = !!$('#psShowCost')?.checked;
    const lines = [
      `${(set.business_name || 'MI NEGOCIO').toUpperCase()}`,
      `HOJA DE PRODUCCIÓN #${doc.id} [${doc.status}]`,
      `Fecha: ${doc.dateStr}`,
      ...(doc.batchInfo ? [`Lote base: ${doc.batchInfo}`] : []),
      `Fabricar: ${qty(doc.qty)} ${doc.unit} de ${doc.productName}`,
      '----------------------------------------',
      ...doc.items.map(i => `[ ] ${i.name}${i.untracked ? ' (libre)' : ''}: ${qty(i.actual)} ${i.unit}${withCosts ? ' · ' + fmtCur(i.costUsd) : ''}`),
      ...(withCosts ? ['----------------------------------------', `Costo total: ${fmtCur(doc.totalCostUsd)} (${fmtCur(doc.unitCostUsd)}/${doc.unit})`] : []),
      ...(doc.notes ? ['----------------------------------------', 'Nota: ' + doc.notes] : [])
    ].join('\n');
    printTicket(lines, '80mm');
  };
}

// ---------- Historial con buscador, filtros y comparación de lotes ----------
const PST = {en_proceso: ['En proceso', 'low'], completada: ['Completada', 'ok'], anulada: ['Anulada', 'out'], borrador: ['Borrador', 'low']};

async function viewHistorialProd() {
  const rows = await q(db.from('production_orders')
    .select('id,recipe_id,product_id,qty_produced,batch_size,batch_unit,batch_label,status,total_cost_usd,notes,produced_at,created_at,products(name,unit)')
    .order('id', {ascending: false})
    .limit(200));

  const counts = {
    all: rows.length,
    en_proceso: rows.filter(o => o.status === 'en_proceso').length,
    completada: rows.filter(o => o.status === 'completada').length,
    anulada: rows.filter(o => o.status === 'anulada').length
  };

  $('#view').innerHTML = `
    <div class="card stack" style="margin-bottom:.8rem;gap:.55rem">
      <input id="phQ" type="search" placeholder="Buscar lote por producto, #, base o nota..." value="${esc(PH.q)}" style="margin:0">
      <div class="chips" id="phSt">
        <button type="button" data-st="all" class="${PH.status === 'all' ? 'on' : ''}">Todos (${counts.all})</button>
        <button type="button" data-st="en_proceso" class="${PH.status === 'en_proceso' ? 'on' : ''}">En proceso (${counts.en_proceso})</button>
        <button type="button" data-st="completada" class="${PH.status === 'completada' ? 'on' : ''}">Completadas (${counts.completada})</button>
        ${counts.anulada ? `<button type="button" data-st="anulada" class="${PH.status === 'anulada' ? 'on' : ''}">Anuladas (${counts.anulada})</button>` : ''}
      </div>
      <div class="title-row" style="gap:.5rem">
        <small class="mut" id="phSum"></small>
        <button type="button" class="lnk hidden" id="phClr" style="font-size:.82rem;padding:0">Limpiar filtros</button>
      </div>
    </div>
    <div class="list" id="hList"></div>`;

  const draw = () => {
    const t = normTxt(PH.q.trim());
    const hasFilter = !!(t || PH.status !== 'all');
    if ($('#phClr')) $('#phClr').classList.toggle('hidden', !hasFilter);

    const list = rows.filter(o => {
      if (PH.status !== 'all' && o.status !== PH.status) return false;
      if (!t) return true;
      return normTxt(`#${o.id} ${o.products?.name || ''} ${o.batch_label || ''} ${o.notes || ''}`).includes(t);
    });

    if (PH.status === 'all') {
      list.sort((a, b) => (b.status === 'en_proceso') - (a.status === 'en_proceso') || Number(b.id) - Number(a.id));
    }

    const activeTot = list.filter(o => o.status !== 'anulada').reduce((a, o) => a + Number(o.total_cost_usd || 0), 0);
    $('#phSum').innerHTML = `Mostrando <b>${list.length}</b> ${list.length === 1 ? 'lote' : 'lotes'}${activeTot > 0 ? ` · Costo acumulado: <b>${fmtCur(activeTot)}</b>` : ''}`;

    $('#hList').innerHTML = list.map(o => {
      const st = PST[o.status] || [o.status, 'low'];
      const bt = orderBatchTxt(o);
      const uCost = Number(o.qty_produced) > 0 ? Number(o.total_cost_usd || 0) / Number(o.qty_produced) : 0;
      return `<button class="item" data-id="${o.id}">
        <span>
          <b>${Number(o.id) < 0 ? 'LOC-' + Math.abs(o.id) : '#' + o.id} ${esc(o.products?.name)}</b>
          <small>${bt ? `Base: ${esc(bt)} → ` : ''}${qty(o.qty_produced)} ${esc(o.products?.unit)} | ${fdate(o.produced_at || o.created_at)}</small>
          <small>${o.status === 'en_proceso' ? 'Orden abierta: puedes seguir modificando el consumo' : 'Costo: ' + fmtCur(o.total_cost_usd) + ' (' + fmtCur(uCost) + ' por ' + esc(o.products?.unit || 'und') + ')'}${o.notes ? ' · ' + esc(o.notes) : ''}</small>
        </span>
        <span class="badge ${st[1]}">${st[0]}</span>
      </button>`;
    }).join('') || `<p class="mut">${hasFilter ? 'No hay lotes que coincidan con esos filtros.' : 'Aún no hay producciones registradas.'}</p>`;
  };
  draw();

  $('#phQ').oninput = (e) => { PH.q = e.target.value; draw(); };
  $('#phSt').onclick = (e) => {
    const b = e.target.closest('[data-st]'); if (!b) return;
    PH.status = b.dataset.st;
    document.querySelectorAll('#phSt button').forEach(x => x.classList.toggle('on', x === b));
    draw();
  };
  $('#phClr').onclick = () => {
    PH.q = ''; PH.status = 'all';
    $('#phQ').value = '';
    document.querySelectorAll('#phSt button').forEach(x => x.classList.toggle('on', x.dataset.st === 'all'));
    draw();
  };
  $('#hList').onclick = (e) => {
    const b = e.target.closest('[data-id]');
    if (b) run(() => prDetail(rows.find(o => String(o.id) === b.dataset.id)));
  };
}

// Comparador lado a lado entre dos lotes del mismo producto
async function compareProdSheet(o, curItems, peers, D) {
  const {pm} = D;
  const prod = pm[o.product_id];
  const unit = o.products?.unit || prod?.unit || 'und';
  const prodName = o.products?.name || prod?.name || ('Producto #' + o.product_id);
  const idA = Number(o.id) < 0 ? 'LOC-' + Math.abs(o.id) : '#' + o.id;

  // Preferir el lote inmediatamente anterior al actual como selección por defecto
  const earlier = peers.find(x => Number(x.id) < Number(o.id) && x.status !== 'anulada');
  const firstValid = earlier || peers.find(x => x.status !== 'anulada') || peers[0];
  let selPeerId = firstValid?.id;

  const optLabel = (x) => {
    const idLbl = Number(x.id) < 0 ? 'LOC-' + Math.abs(x.id) : '#' + x.id;
    const bt = orderBatchTxt(x);
    const uC = Number(x.qty_produced) > 0 ? Number(x.total_cost_usd || 0) / Number(x.qty_produced) : 0;
    return `${idLbl} · ${fdate(x.produced_at || x.created_at)} · ${bt ? bt + ' → ' : ''}${qty(x.qty_produced)} ${unit} (${fmtCur(uC)}/${unit})`;
  };

  openSheet(`Comparar lotes · ${esc(prodName)}`, `
    <div class="stack">
      <div class="pf-sec stack" style="gap:.4rem">
        <div class="pf-sec-title">Comparando Lote ${esc(idA)} contra:</div>
        <select id="cmpPeerSel">${peers.map(x => `<option value="${x.id}" ${String(x.id) === String(selPeerId) ? 'selected' : ''}>${esc(optLabel(x))}</option>`).join('')}</select>
      </div>
      <div id="cmpBody" class="stack"><p class="mut">Cargando comparación...</p></div>
      <div class="row" style="margin:0">
        <button type="button" class="btn ghost" id="cmpBack" data-nodelay="1">&lsaquo; Volver al lote ${esc(idA)}</button>
      </div>
    </div>`);

  const paintCmp = async () => {
    const peer = peers.find(x => String(x.id) === String(selPeerId));
    if (!peer || !$('#cmpBody')) return;
    const peerItemsRaw = await q(db.from('production_items').select('product_id,planned_qty,actual_qty').eq('production_id', peer.id).order('id'));
    const idB = Number(peer.id) < 0 ? 'LOC-' + Math.abs(peer.id) : '#' + peer.id;

    const qtyA = Number(o.qty_produced || 0);
    const qtyB = Number(peer.qty_produced || 0);
    const totA = Number(o.total_cost_usd || 0) || curItems.reduce((a, l) => a + Number(l.act || 0) * costOf(pm, l.pid), 0);
    const totB = Number(peer.total_cost_usd || 0) || peerItemsRaw.reduce((a, l) => a + Number(l.actual_qty || 0) * costOf(pm, l.product_id), 0);
    const uA = qtyA > 0 ? totA / qtyA : 0;
    const uB = qtyB > 0 ? totB / qtyB : 0;
    const diffU = uA - uB;
    const diffPct = uB > 0 ? ((uA - uB) / uB) * 100 : null;
    const diffCls = Math.abs(diffU) < 0.0005 ? 'mut' : (diffU > 0 ? 'bad' : 'in');
    const btA = orderBatchTxt(o), btB = orderBatchTxt(peer);

    const mapA = new Map(curItems.map(l => [Number(l.pid), Number(l.act || 0)]));
    const mapB = new Map(peerItemsRaw.map(l => [Number(l.product_id), Number(l.actual_qty || 0)]));
    const allPids = [...new Set([...mapA.keys(), ...mapB.keys()])];

    const matRows = allPids.map(pid => {
      const p = pm[pid];
      const aQ = mapA.get(pid) || 0;
      const bQ = mapB.get(pid) || 0;
      const dQ = Math.round((aQ - bQ) * 10000) / 10000;
      const pU = p?.unit || 'und';
      const dCls = Math.abs(dQ) < 0.0001 ? 'mut' : (dQ > 0 ? 'outq' : 'in');
      return `<tr>
        <td><b>${esc(p?.name || ('Material #' + pid))}</b></td>
        <td class="n">${aQ > 0 ? `${qty(aQ)} ${esc(pU)}` : '<span class="mut">—</span>'}</td>
        <td class="n">${bQ > 0 ? `${qty(bQ)} ${esc(pU)}` : '<span class="mut">—</span>'}</td>
        <td class="n ${dCls}">${Math.abs(dQ) < 0.0001 ? '0' : `${dQ > 0 ? '+' : ''}${qty(dQ)} ${esc(pU)}`}</td>
      </tr>`;
    }).join('');

    $('#cmpBody').innerHTML = `
      <div class="card" style="margin:0;padding:.75rem .9rem;background:var(--bg)">
        <div class="rl"><span>Variación costo por ${esc(unit)}</span><b class="${diffCls}">${diffU > 0 ? '+' : ''}${fmtCur(diffU, 4)}${diffPct != null ? ` (${diffPct > 0 ? '+' : ''}${fmt(diffPct, 1)}%)` : ''}</b></div>
        <small class="mut" style="display:block;margin-top:.15rem">${Math.abs(diffU) < 0.0005 ? 'Ambos lotes tuvieron prácticamente el mismo costo unitario.' : diffU > 0 ? `El lote ${esc(idA)} resultó más costoso por ${esc(unit)} que el ${esc(idB)}.` : `El lote ${esc(idA)} resultó más económico por ${esc(unit)} que el ${esc(idB)}.`}</small>
      </div>

      <div class="scroll">
        <table>
          <thead><tr><th>Indicador</th><th class="n">Lote ${esc(idA)}</th><th class="n">Lote ${esc(idB)}</th></tr></thead>
          <tbody>
            <tr><td>Fecha</td><td class="n">${esc(fdate(o.produced_at || o.created_at))}</td><td class="n">${esc(fdate(peer.produced_at || peer.created_at))}</td></tr>
            ${(btA || btB) ? `<tr><td>Lote base</td><td class="n">${esc(btA || '—')}</td><td class="n">${esc(btB || '—')}</td></tr>` : ''}
            <tr><td>Resultado</td><td class="n"><b>${qty(qtyA)} ${esc(unit)}</b></td><td class="n">${qty(qtyB)} ${esc(unit)}</td></tr>
            <tr><td>Costo total</td><td class="n"><b>${fmtCur(totA)}</b></td><td class="n">${fmtCur(totB)}</td></tr>
            <tr><td>Costo / ${esc(unit)}</td><td class="n"><b>${fmtCur(uA, 4)}</b></td><td class="n">${fmtCur(uB, 4)}</td></tr>
          </tbody>
        </table>
      </div>

      <div class="stack" style="gap:.35rem">
        <b style="font-size:.88rem">Comparación de insumos usados</b>
        <div class="scroll">
          <table>
            <thead><tr><th>Material</th><th class="n">${esc(idA)}</th><th class="n">${esc(idB)}</th><th class="n">Dif.</th></tr></thead>
            <tbody>${matRows || '<tr><td colspan="4" class="mut">Sin materiales registrados.</td></tr>'}</tbody>
          </table>
        </div>
      </div>`;
  };

  await paintCmp();
  $('#cmpPeerSel').onchange = (e) => { selPeerId = e.target.value; run(paintCmp); };
  $('#cmpBack').onclick = () => run(() => prDetail(o));
}

async function prDetail(o) {
  const [items, D, sameProdOrds] = await Promise.all([
    q(db.from('production_items').select('product_id,planned_qty,actual_qty').eq('production_id', o.id).order('id')),
    prData(),
    db.from('production_orders')
      .select('id,product_id,qty_produced,batch_size,batch_unit,batch_label,status,total_cost_usd,notes,produced_at,created_at')
      .eq('product_id', o.product_id)
      .order('id', {ascending: false})
      .limit(40)
      .then(r => r.error ? [] : (r.data || []))
  ]);
  const {products, pm, st} = D, off = o.status === 'anulada', L = items.map(i => ({pid: i.product_id, plan: +i.planned_qty, act: +i.actual_qty})), ps = PST[o.status] || [o.status, 'low'];
  const peers = sameProdOrds.filter(x => Number(x.id) !== Number(o.id));
  const bt = orderBatchTxt(o);
  openSheet('Producción #' + (Number(o.id) < 0 ? 'LOC-' + Math.abs(o.id) : o.id), `<p><b>${esc(o.products?.name)}</b> | <span class="badge ${ps[1]}">${ps[0]}</span>${bt ? `<br><small class="mut">Lote base: <b>${esc(bt)}</b></small>` : ''}</p><div class="stack">
    <label>${bt ? 'Resultado obtenido' : 'Cantidad producida'} (${esc(o.products?.unit)})<input id="oQty" type="number" step="0.001" min="0.001" value="${o.qty_produced}" ${off ? 'disabled' : ''}></label>
    <h2>Materiales usados</h2><div id="oL"></div>
    ${off ? '' : `<div class="pf-sec stack" style="gap:.45rem">
      <div class="pf-sec-title">Agregar material adicional</div>
      <input type="hidden" id="oAddS" value="">
      <div id="oAddPicker"></div>
      <div class="row0" style="gap:.45rem;align-items:flex-end">
        <label style="flex:1;margin:0">Cantidad usada<input id="oAddQ" type="number" step="0.0001" min="0" placeholder="Ej: 1"></label>
        <button class="btn ghost" type="button" id="oAdd" data-nodelay="1" style="min-height:46px;white-space:nowrap">+ Agregar</button>
      </div>
    </div>`}
    <p id="oSum"></p><label>Nota<input id="oNotes" value="${esc(o.notes || '')}" ${off ? 'disabled' : ''}></label>
    <div class="row">
      <button type="button" class="btn ghost" id="oSheet">Hoja de lote</button>
      ${peers.length ? '<button type="button" class="btn ghost" id="oCmp" data-nodelay="1">Comparar</button>' : ''}
      ${off ? '' : `<button class="btn" id="oSave">Guardar cambios</button>${o.status === 'en_proceso' ? '<button class="btn ghost" id="oFin">Finalizar</button>' : ''}<button class="btn ghost" id="oAnu" style="color:var(--bad)">Anular</button>`}
    </div>
    ${off ? '' : `<p class="mut">${o.status === 'completada' ? 'Al guardar, se rehace el consumo en el inventario y se recalcula el costo.' : 'Mientras esté en proceso no se mueve el inventario. Al finalizar se descuentan los materiales con stock y entra el producto terminado.'}</p>`}</div>`);
  const sum = () => { const tot = L.reduce((a, l) => a + l.act * costOf(pm, l.pid), 0), n = +$('#oQty').value || 1; $('#oSum').innerHTML = costLine(tot, tot / n, pm[o.product_id], pm) + '<br><span class="mut">Calculado con los costos actuales.</span>'; };
  const draw = () => {
    $('#oL').innerHTML = L.map((l, i) => {
      const p = pm[l.pid];
      const dispTxt = isUntracked(p) ? 'Insumo sin inventario' : `Disponible: ${qty(st[l.pid] || 0)}`;
      return `<div class="pl" data-i="${i}"><div><b>${esc(p?.name)}</b><small>Teórico: ${qty(l.plan)} ${esc(p?.unit)} | ${dispTxt}</small>${off ? '' : `<button class="lnk bad" data-rm="${i}">Quitar</button>`}</div>
        <label>Real usado<input data-a="${i}" type="number" step="0.0001" min="0" value="${l.act}" ${off ? 'disabled' : ''}></label></div>`;
    }).join('') || '<p class="mut">Sin materiales.</p>';
    sum();
  };
  draw();
  $('#oSheet').onclick = () => run(() => showProdSheet(o, L, pm));
  if ($('#oCmp') && peers.length) $('#oCmp').onclick = () => run(() => compareProdSheet(o, L, peers, D));
  if (off) return;
  $('#oL').addEventListener('input', (e) => { if (e.target.dataset.a !== undefined) { L[+e.target.dataset.a].act = +e.target.value || 0; sum(); } });
  $('#oL').addEventListener('click', (e) => { if (e.target.dataset.rm !== undefined && L.length > 1) { L.splice(+e.target.dataset.rm, 1); draw(); } });
  $('#oQty').oninput = sum;
  const oPicker = mountProductPicker({
    wrapEl: $('#oAddPicker'),
    hiddenInput: $('#oAddS'),
    products,
    pm,
    st,
    mode: 'material',
    quickCreateData: D,
    initialId: null,
    placeholder: 'Escribe para buscar el material...'
  });
  $('#oAdd').onclick = () => {
    const pid = +$('#oAddS').value, a = +$('#oAddQ').value || 0;
    if (!pid || !pm[pid]) return toast('Busca y elige un material primero', true);
    if (!(a > 0)) return toast('Indica una cantidad mayor que cero', true);
    const ex = L.find(l => l.pid === pid);
    if (ex) ex.act = Math.round((ex.act + a) * 10000) / 10000;
    else L.push({pid, plan: 0, act: a});
    $('#oAddQ').value = '';
    oPicker.setSelected(null);
    draw();
  };
  const save = () => q(db.rpc('actualizar_orden_produccion', {p_id: o.id, p_qty: +$('#oQty').value, p_notes: $('#oNotes').value.trim() || null, p_items: L.map(l => ({product_id: l.pid, planned: l.plan, actual: l.act}))}));
  $('#oSave').onclick = () => run(async () => { await save(); closeSheet(); toast('Producción actualizada'); render(); });
  if (o.status === 'en_proceso') $('#oFin').onclick = () => run(async () => {
    if (L.some(l => !isUntracked(pm[l.pid]) && l.act > (st[l.pid] || 0)) && !confirm('Hay materiales con inventario insuficiente. ¿Finalizar de todos modos?')) return;
    await save(); await q(db.rpc('finalizar_produccion', {p_id: o.id})); closeSheet(); toast('Producción finalizada. Inventario y costos actualizados.'); render();
  });
  $('#oAnu').onclick = () => run(async () => {
    if (!confirm('¿Anular esta producción?' + (o.status === 'completada' ? ' Se devuelven los materiales y se descuenta el producto terminado.' : ''))) return;
    await q(db.rpc('anular_produccion', {p_id: o.id})); closeSheet(); toast('Producción anulada'); render();
  });
}
