// Directorios organizados (Hub con buscador, filtro interno y Ficha / Estado de cuenta de contactos)
const ROLES = {admin: 'Administrador', vendedor: 'Vendedor', almacen: 'Almacén', contador: 'Contador'};
const DIRS = {
  terceros: {label: 'Clientes y proveedores', desc: 'Agenda comercial, RIF, teléfonos y estado de cuenta', table: 'parties', order: 'name', fields: [
    {k: 'name', l: 'Nombre o razón social', req: 1}, {k: 'rif', l: 'RIF o cédula'}, {k: 'phone', l: 'Teléfono (WhatsApp)', type: 'tel'},
    {k: 'email', l: 'Correo', type: 'email'}, {k: 'address', l: 'Dirección'},
    {k: 'is_customer', l: 'Es cliente', type: 'check', def: true}, {k: 'is_supplier', l: 'Es proveedor', type: 'check'}],
    title: r => r.name, sub: r => [r.is_customer && 'Cliente', r.is_supplier && 'Proveedor', r.rif, r.phone].filter(Boolean).join(' | ')},
  empleados: {label: 'Empleados', desc: 'Personal activo, cargos, frecuencia y sueldo base', table: 'employees', order: 'name', fields: [
    {k: 'name', l: 'Nombre completo', req: 1}, {k: 'id_number', l: 'Cédula'}, {k: 'phone', l: 'Teléfono (WhatsApp)', type: 'tel'},
    {k: 'position', l: 'Cargo'}, {k: 'pay_type', l: 'Cada cuánto se le paga', type: 'select', opts: {semanal: 'Semanal', quincenal: 'Quincenal', mensual: 'Mensual'}},
    {k: 'salary_usd', l: 'Sueldo por período', type: 'number', req: 1}, {k: 'hire_date', l: 'Fecha de ingreso', type: 'date'}],
    title: r => r.name, sub: r => [r.position, r.pay_type, fmtCur(r.salary_usd)].filter(Boolean).join(' | ')},
  usuarios: {label: 'Usuarios y roles', desc: 'Accesos y permisos de administrador, vendedor, almacén y contador', table: 'profiles', order: 'created_at', all: 1, noAdd: 1, noDel: 1, fields: [
    {k: 'full_name', l: 'Nombre', req: 1}, {k: 'role', l: 'Rol', type: 'select', opts: ROLES}, {k: 'active', l: 'Usuario activo', type: 'check'}],
    title: r => r.full_name || 'Sin nombre', sub: r => ROLES[r.role] + (r.active ? '' : ' | inactivo')},
  categorias: {label: 'Categorías de producto', desc: 'Clasificación del inventario y control de rotación', table: 'product_categories', order: 'name', fields: [
    {k: 'name', l: 'Nombre', req: 1}, {k: 'sells_regularly', l: 'Se vende al público (si lo desmarcas, es insumo/materia prima y no genera alertas de "precio menor al costo" ni "sin vender en 30 días")', type: 'check', def: true}],
    title: r => r.name, sub: r => r.sells_regularly === false ? 'Insumo / no venta regular' : 'Venta regular'},
  unidades: {label: 'Unidades de medida', desc: 'Unidades, peso y volumen (und, kg, L, g, ml)', table: 'units', order: 'name', fields: [
    {k: 'name', l: 'Nombre', req: 1}, {k: 'symbol', l: 'Símbolo (kg, L, und)', req: 1},
    {k: 'kind', l: 'Tipo', type: 'select', opts: {unidad: 'Unidad', masa: 'Masa (base: gramo)', volumen: 'Volumen (base: mililitro)'}},
    {k: 'factor_to_base', l: 'Equivale a (g, ml o und)', type: 'number', req: 1}],
    title: r => `${r.name} (${r.symbol})`, sub: r => `1 ${r.symbol} = ${qty(r.factor_to_base)} de la unidad base`},
  listas: {label: 'Listas de precios', desc: 'Precios fijos por producto o porcentajes (ej: Mayor, Distribuidor)', table: 'price_lists', order: 'name', fields: [
    {k: 'name', l: 'Nombre (ej: Mayor)', req: 1}, {k: 'adjust_percent', l: 'Ajuste sobre el precio de venta, en % (ej: -10 para 10% menos)', type: 'number', req: 1}],
    title: r => r.name, sub: r => {
      const n = r.custom_prices && typeof r.custom_prices === 'object'
        ? Object.keys(r.custom_prices).filter(k => Number(r.custom_prices[k]) > 0).length
        : 0;
      if (r.mode === 'custom') return `Precios fijos por producto · ${n} ${n === 1 ? 'asignado' : 'asignados'}`;
      const pct = Number(r.adjust_percent || 0);
      return `${pct > 0 ? '+' : ''}${qty(pct)}% sobre precio normal${n ? ` · ${n} ${n === 1 ? 'precio fijo' : 'precios fijos'}` : ''}`;
    }},
  plantillas: {label: 'Plantillas de mensajes', desc: 'Mensajes editables compartidos entre Marketing y Cuentas por cobrar', table: 'message_templates', order: 'id', fields: [
    {k: 'name', l: 'Nombre', req: 1}, {k: 'body', l: 'Mensaje', type: 'textarea', req: 1}],
    title: r => r.name, sub: r => (r.body || '').replace(/\s+/g, ' ').slice(0, 75)},
  metodos: {label: 'Métodos de pago', desc: 'Efectivo, Pago móvil, Zelle, Binance, Cashea, etc.', table: 'payment_methods', order: 'name', fields: [
    {k: 'name', l: 'Nombre (ej: Pago móvil, Binance, Cheque)', req: 1}],
    title: r => r.name, sub: () => 'Se asigna a cada cuenta en Finanzas > Cuentas'},
  cuentas: {label: 'Tipos de cuenta', desc: 'Efectivo, Banco nacional, Divisas, Billetera digital', table: 'account_types', order: 'name', fields: [
    {k: 'name', l: 'Nombre', req: 1}], title: r => r.name, sub: () => ''},
  gastos: {label: 'Tipos de gasto', desc: 'Categorías de gastos fijos, variables o costos de venta', table: 'expense_types', order: 'name', fields: [
    {k: 'name', l: 'Nombre', req: 1}, {k: 'is_fixed', l: 'Es un gasto fijo', type: 'check'}, {k: 'in_sales_cost', l: 'Es costo de servicios de ventas (ej: delivery). Ya está en el costo de lo vendido, no se cuenta otra vez como gasto', type: 'check'}],
    title: r => r.name, sub: r => [r.is_fixed ? 'Gasto fijo' : 'Gasto variable', r.in_sales_cost ? 'Costo de venta' : ''].filter(Boolean).join(' | ')},
  impuestos: {label: 'Impuestos', desc: 'Alícuotas de IVA y valor por defecto en facturas', table: 'taxes', order: 'name', fields: [
    {k: 'name', l: 'Nombre', req: 1}, {k: 'percent', l: 'Porcentaje', type: 'number', req: 1}, {k: 'is_default', l: 'Aplicar por defecto', type: 'check'}],
    title: r => r.name, sub: r => `${qty(r.percent)}%${r.is_default ? ' | por defecto' : ''}`},
  monedas: {label: 'Monedas', desc: 'Divisas del sistema (Dólar, Euro, Bolívar) y moneda predeterminada', table: 'currencies', order: 'code', fields: [
    {k: 'code', l: 'Código (ej: USD, EUR)', req: 1}, {k: 'name', l: 'Nombre', req: 1}, {k: 'symbol', l: 'Símbolo (ej: $, €)'},
    {k: 'is_base', l: 'Usar como moneda y tasa predeterminada (barra superior)', type: 'check'}],
    title: r => `${r.code} - ${r.name}${r.symbol ? ' (' + r.symbol + ')' : ''}`, sub: r => r.is_base ? 'Predeterminada · Tasa superior activa' : (String(r.code || '').toUpperCase() === 'VES' ? 'Moneda secundaria (Bs)' : 'Disponible')}
};
const DIR_LABELS = Object.fromEntries(Object.entries(DIRS).map(([k, c]) => [k, c.label]));
const DIR_STATE = {hubQ: '', q: '', pType: 'all', tCat: 'all'};

const DIR_GROUPS = [
  {title: 'Contactos y Equipo', keys: ['terceros', 'empleados']},
  {title: 'Catálogo, Precios y Mensajes', keys: ['categorias', 'unidades', 'listas', 'plantillas']},
  {title: 'Finanzas y Parámetros', keys: ['metodos', 'cuentas', 'gastos', 'impuestos', 'monedas']}
];

function allowedDirKeys() {
  const ok = {vendedor: ['terceros', 'categorias', 'unidades', 'listas', 'plantillas'], almacen: ['terceros', 'unidades', 'categorias'], contador: ['terceros']}[S.role];
  return Object.keys(DIRS).filter(k => !ok || ok.includes(k));
}

// ---------- Hub organizado de Directorios ----------
async function viewDirectorios() {
  const allowed = allowedDirKeys();
  const cur = SUB.dir;
  if (cur && cur !== 'menu' && DIRS[cur] && allowed.includes(cur)) {
    await viewDir(cur);
    $('#view').insertAdjacentHTML('afterbegin', `
      <div class="title-row" style="margin-bottom:.8rem">
        <h1 class="pt">${esc(DIRS[cur].label)}</h1>
        <button class="lnk" id="dirBack">&lsaquo; Directorios</button>
      </div>`);
    $('#dirBack').onclick = () => { SUB.dir = 'menu'; DIR_STATE.q = ''; render(); };
    return;
  }

  SUB.dir = 'menu';
  const counts = {};
  let custCnt = 0, supCnt = 0;
  await Promise.all(allowed.map(async (k) => {
    const c = DIRS[k];
    try {
      let qb = db.from(c.table).select(k === 'terceros' ? 'id,is_customer,is_supplier' : 'id');
      if (!c.all) qb = qb.eq('active', true);
      const r = await q(qb);
      counts[k] = r.length;
      if (k === 'terceros') {
        custCnt = r.filter(x => x.is_customer).length;
        supCnt = r.filter(x => x.is_supplier).length;
      }
    } catch (e) { counts[k] = null; }
  }));

  $('#view').innerHTML = `
    <div class="title-row" style="margin-bottom:.8rem">
      <h1 class="pt">Directorios</h1>
      <button class="lnk" data-go="mas">Volver a Más</button>
    </div>
    <input id="dirHubQ" type="search" placeholder="Buscar directorio (ej: clientes, proveedores, categorías, impuestos...)" value="${esc(DIR_STATE.hubQ)}" style="margin-bottom:.9rem">
    <div id="dirHub"></div>`;

  const drawHub = () => {
    const t = DIR_STATE.hubQ.trim().toLowerCase();
    const html = DIR_GROUPS.map(g => {
      const items = g.keys.filter(k => allowed.includes(k)).map(k => ({k, ...DIRS[k]}))
        .filter(it => !t || (it.label + ' ' + it.desc + ' ' + g.title).toLowerCase().includes(t));
      if (!items.length) return '';
      return `<div class="cfg-sec">
        <h2 class="sec" style="margin-top:.9rem">${esc(g.title)}</h2>
        <div class="list">${items.map(it => {
          const pill = it.k === 'terceros' && counts[it.k] != null
            ? `${custCnt} cli · ${supCnt} prov`
            : (counts[it.k] != null ? `${counts[it.k]}` : '');
          return `<button class="item cfg-item" data-dir="${it.k}">
            <span style="flex:1">
              <b>${esc(it.label)}</b>
              <small>${esc(it.desc)}</small>
            </span>
            <span class="row0" style="gap:.45rem;flex:none">
              ${pill ? `<span class="badge">${esc(pill)}</span>` : ''}
              <span class="mut">&rsaquo;</span>
            </span>
          </button>`;
        }).join('')}</div>
      </div>`;
    }).join('');
    $('#dirHub').innerHTML = html || '<p class="mut">No se encontró ningún directorio con esa búsqueda.</p>';
  };
  drawHub();

  $('#dirHubQ').oninput = (e) => { DIR_STATE.hubQ = e.target.value; drawHub(); };
  $('#dirHub').onclick = (e) => {
    const b = e.target.closest('[data-dir]'); if (!b) return;
    SUB.dir = b.dataset.dir;
    DIR_STATE.q = '';
    render();
  };
}

// ---------- Vista genérica de un directorio (con búsqueda interna y ficha para clientes/proveedores) ----------
async function viewDir(key) {
  const c = DIRS[key];
  let qb = db.from(c.table).select('*');
  if (!c.all) qb = qb.eq('active', true);
  const rows = await q(qb.order(c.order));
  const isParties = key === 'terceros';
  const isLists = key === 'listas';
  const isCurrs = key === 'monedas';
  const isTpls = key === 'plantillas';

  let debtMap = {};
  if (isParties) {
    try {
      const [dc, cp] = await Promise.all([
        q(db.from('deudas_clientes').select('customer_id,debt_usd')),
        q(db.from('compras_resumen').select('supplier_id,total_usd,paid_usd,status').eq('status', 'registrada'))
      ]);
      dc.forEach(x => { if (x.customer_id != null) debtMap[x.customer_id] = {...(debtMap[x.customer_id] || {}), cxc: Number(x.debt_usd || 0)}; });
      cp.forEach(x => {
        if (x.supplier_id == null) return;
        const bal = Math.max(0, Number(x.total_usd || 0) - Number(x.paid_usd || 0));
        if (bal > 0.01) debtMap[x.supplier_id] = {...(debtMap[x.supplier_id] || {}), cxp: (debtMap[x.supplier_id]?.cxp || 0) + bal};
      });
    } catch (e) {}
  }

  $('#view').innerHTML = `
    <div class="card stack" style="margin-bottom:.8rem">
      <input id="dSearch" type="search" placeholder="Buscar en ${esc(c.label)}..." value="${esc(DIR_STATE.q)}">
      ${isParties ? `<div class="chips" id="dPF">
        <button type="button" data-pt="all" class="${DIR_STATE.pType === 'all' ? 'on' : ''}">Todos (${rows.length})</button>
        <button type="button" data-pt="cli" class="${DIR_STATE.pType === 'cli' ? 'on' : ''}">Clientes (${rows.filter(r => r.is_customer).length})</button>
        <button type="button" data-pt="prov" class="${DIR_STATE.pType === 'prov' ? 'on' : ''}">Proveedores (${rows.filter(r => r.is_supplier).length})</button>
        <button type="button" data-pt="debt" class="${DIR_STATE.pType === 'debt' ? 'on' : ''}">Con saldo</button>
      </div>` : ''}
      ${isTpls ? `<div class="chips" id="dTF">
        <button type="button" data-tc="all" class="${DIR_STATE.tCat === 'all' ? 'on' : ''}">Todas (${rows.length})</button>
        <button type="button" data-tc="cobro" class="${DIR_STATE.tCat === 'cobro' ? 'on' : ''}">Cobros (${rows.filter(r => tplCategoryOf(r) === 'cobro' || tplCategoryOf(r) === 'ambos').length})</button>
        <button type="button" data-tc="marketing" class="${DIR_STATE.tCat === 'marketing' ? 'on' : ''}">Marketing (${rows.filter(r => tplCategoryOf(r) === 'marketing' || tplCategoryOf(r) === 'ambos').length})</button>
      </div>` : ''}
      <small class="mut" id="dCount"></small>
    </div>
    <div class="list" id="dList"></div>
    ${c.noAdd ? '<p class="mut" style="margin-top:.8rem">Para crear un usuario nuevo usa Supabase (Authentication &gt; Users). Aquí le asignas su rol.</p>' : '<button class="fab" id="dAdd" aria-label="Agregar">+</button>'}`;

  const draw = () => {
    const t = normTxt(DIR_STATE.q.trim());
    const list = rows.filter(r => {
      if (isParties) {
        if (DIR_STATE.pType === 'cli' && !r.is_customer) return false;
        if (DIR_STATE.pType === 'prov' && !r.is_supplier) return false;
        if (DIR_STATE.pType === 'debt' && !debtMap[r.id]?.cxc && !debtMap[r.id]?.cxp) return false;
      }
      if (isTpls && DIR_STATE.tCat !== 'all') {
        const tc = tplCategoryOf(r);
        if (DIR_STATE.tCat === 'cobro' && tc !== 'cobro' && tc !== 'ambos') return false;
        if (DIR_STATE.tCat === 'marketing' && tc !== 'marketing' && tc !== 'ambos') return false;
      }
      if (!t) return true;
      return normTxt(`${c.title(r) || ''} ${c.sub(r) || ''} ${r.rif || ''} ${r.phone || ''} ${r.email || ''}`).includes(t);
    });
    $('#dCount').textContent = `Mostrando ${list.length} de ${rows.length} ${rows.length === 1 ? 'registro' : 'registros'}`;
    $('#dList').innerHTML = list.map(r => {
      if (isLists) {
        const nFixed = r.custom_prices && typeof r.custom_prices === 'object'
          ? Object.keys(r.custom_prices).filter(k => Number(r.custom_prices[k]) > 0).length
          : 0;
        const badgeTxt = r.mode === 'custom'
          ? 'Precios fijos'
          : `${Number(r.adjust_percent || 0) > 0 ? '+' : ''}${qty(r.adjust_percent || 0)}%`;
        return `<div class="loan-item">
          <button type="button" class="loan-item-main" data-plprices="${r.id}">
            <span style="flex:1;min-width:140px">
              <b>${esc(c.title(r))}</b>
              <small style="display:block;color:var(--mut)">${esc(c.sub(r))}</small>
            </span>
            <span class="badge ${r.mode === 'custom' ? 'ok' : 'prep'}" style="flex:none">${esc(badgeTxt)}</span>
          </button>
          <div class="loan-item-foot">
            <button type="button" class="lnk" data-pledit="${r.id}" style="font-size:.82rem;padding:0">Editar lista</button>
            <button type="button" class="btn" data-plprices="${r.id}" data-nodelay="1" style="min-height:34px;padding:.2rem .75rem;font-size:.82rem">${nFixed ? `Asignar precios (${nFixed})` : 'Asignar precios'}</button>
          </div>
        </div>`;
      }
      if (isCurrs) {
        const codeUp = String(r.code || '').toUpperCase();
        const isVes = codeUp === 'VES';
        return `<div class="loan-item">
          <button type="button" class="loan-item-main" data-id="${r.id}">
            <span style="flex:1;min-width:140px">
              <b>${esc(c.title(r))}</b>
              <small style="display:block;color:var(--mut)">${esc(c.sub(r))}</small>
            </span>
            <span class="badge ${r.is_base ? 'ok' : (isVes ? '' : 'prep')}" style="flex:none">${r.is_base ? 'Predeterminada' : (isVes ? 'Secundaria' : 'Activa')}</span>
          </button>
          <div class="loan-item-foot">
            <button type="button" class="lnk" data-id="${r.id}" style="font-size:.82rem;padding:0">Editar</button>
            ${!r.is_base && !(isVes && S.bimoneda !== false) ? `<button type="button" class="btn ghost" data-curbase="${r.id}" data-nodelay="1" style="min-height:34px;padding:.2rem .75rem;font-size:.82rem">Usar como predeterminada</button>` : ''}
          </div>
        </div>`;
      }
      if (isTpls) {
        const tc = tplCategoryOf(r);
        const catLbl = tc === 'cobro' ? 'Cobros' : tc === 'ambos' ? 'Ambos' : 'Marketing';
        const catCls = tc === 'cobro' ? 'low' : tc === 'ambos' ? 'ok' : 'prep';
        return `<button class="item" data-id="${r.id}">
          <span style="flex:1;min-width:0">
            <span class="row0" style="gap:.35rem;flex-wrap:wrap;margin-bottom:.1rem">
              <b>${esc(r.name)}</b>
              <span class="badge ${catCls}" style="font-size:.66rem;padding:.08rem .42rem">${catLbl}</span>
            </span>
            <small>${esc(c.sub(r))}</small>
          </span>
          <span class="mut">&rsaquo;</span>
        </button>`;
      }
      const dm = isParties ? debtMap[r.id] : null;
      const right = dm && (dm.cxc || dm.cxp)
        ? `<span class="n" style="flex:none">
            ${dm.cxc ? `<b class="warn">Te debe ${fmtCur(dm.cxc)}</b>` : ''}
            ${dm.cxp ? `<small class="bad" style="display:block">Debes ${fmtCur(dm.cxp)}</small>` : ''}
          </span>`
        : '<span class="mut">&rsaquo;</span>';
      return `<button class="item" data-id="${r.id}"><span><b>${esc(c.title(r))}</b><small>${esc(c.sub(r))}</small></span>${right}</button>`;
    }).join('') || '<p class="mut">No hay registros con ese filtro.</p>';
  };
  draw();

  $('#dSearch').oninput = (e) => { DIR_STATE.q = e.target.value; draw(); };
  if (isParties && $('#dPF')) {
    $('#dPF').onclick = (e) => {
      const b = e.target.closest('button'); if (!b) return;
      DIR_STATE.pType = b.dataset.pt;
      document.querySelectorAll('#dPF button').forEach(x => x.classList.toggle('on', x === b));
      draw();
    };
  }
  if (isTpls && $('#dTF')) {
    $('#dTF').onclick = (e) => {
      const b = e.target.closest('button'); if (!b) return;
      DIR_STATE.tCat = b.dataset.tc;
      document.querySelectorAll('#dTF button').forEach(x => x.classList.toggle('on', x === b));
      draw();
    };
  }
  if (!c.noAdd) $('#dAdd').onclick = () => run(() => isLists ? priceListForm(null) : isTpls ? openTemplateForm(null) : dirForm(c, null));
  $('#dList').onclick = (e) => {
    if (isCurrs) {
      const cb = e.target.closest('[data-curbase]');
      if (cb) {
        const row = rows.find(r => String(r.id) === cb.dataset.curbase);
        if (row) run(async () => {
          if (typeof setDefaultBaseCurrency === 'function') {
            await setDefaultBaseCurrency({code: row.code, symbol: row.symbol, name: row.name});
          }
          toast(`Moneda y tasa predeterminada: ${row.name} (${row.symbol || row.code})`);
          render();
        });
        return;
      }
    }
    if (isLists) {
      const edB = e.target.closest('[data-pledit]');
      if (edB) {
        const row = rows.find(r => String(r.id) === edB.dataset.pledit);
        if (row) run(() => priceListForm(row));
        return;
      }
      const prB = e.target.closest('[data-plprices]');
      if (prB) {
        const row = rows.find(r => String(r.id) === prB.dataset.plprices);
        if (row) run(() => priceListItemsSheet(row));
        return;
      }
    }
    const b = e.target.closest('[data-id]'); if (!b) return;
    const row = rows.find(r => String(r.id) === b.dataset.id);
    if (!row) return;
    if (isParties) run(() => partySheet(row, c));
    else if (isTpls) run(() => openTemplateForm(row));
    else run(() => dirForm(c, row));
  };
}

// ---------- Ficha completa y Estado de cuenta de Cliente / Proveedor ----------
async function partySheet(p, dirCfg) {
  const [sales, purchases, payTxt, set] = await Promise.all([
    p.is_customer ? q(db.from('ventas_resumen').select('*').eq('customer_id', p.id).order('id', {ascending: false}).limit(50)) : Promise.resolve([]),
    p.is_supplier ? q(db.from('compras_resumen').select('*').eq('supplier_id', p.id).order('id', {ascending: false}).limit(50)) : Promise.resolve([]),
    typeof getPaymentDetailsText === 'function' ? getPaymentDetailsText() : Promise.resolve(''),
    q(db.from('settings').select('business_name').eq('id', 1).single()).catch(() => ({business_name: 'Mi negocio'}))
  ]);

  const actSales = sales.filter(s => s.status !== 'anulada');
  const pendSales = actSales.filter(s => s.status === 'pendiente' && (Number(s.total_usd) - Number(s.paid_usd)) > 0.01);
  const totSold = actSales.reduce((a, s) => a + Number(s.total_usd || 0), 0);
  const cxc = pendSales.reduce((a, s) => a + Math.max(0, Number(s.total_usd || 0) - Number(s.paid_usd || 0)), 0);

  const actPurs = purchases.filter(x => x.status !== 'anulada');
  const pendPurs = actPurs.filter(x => x.status === 'registrada' && (Number(x.total_usd) - Number(x.paid_usd)) > 0.01);
  const totBought = actPurs.reduce((a, x) => a + Number(x.total_usd || 0), 0);
  const cxp = pendPurs.reduce((a, x) => a + Math.max(0, Number(x.total_usd || 0) - Number(x.paid_usd || 0)), 0);

  const badges = [p.is_customer ? '<span class="badge ok">Cliente</span>' : '', p.is_supplier ? '<span class="badge">Proveedor</span>' : ''].filter(Boolean).join(' ');
  const contactMeta = [p.rif && 'RIF/CI: ' + p.rif, p.phone && 'Tlf: ' + p.phone, p.email, p.address].filter(Boolean).join(' · ');

  openSheet(esc(p.name), `
    <div class="stack">
      <div>${badges}${contactMeta ? `<p class="mut" style="margin:.4rem 0 0">${esc(contactMeta)}</p>` : ''}</div>
      <div class="row" style="margin:0">
        <button type="button" class="btn ghost" id="psEdit">Editar datos</button>
        ${p.phone ? '<button type="button" class="btn ghost" id="psWa">Chat WhatsApp</button>' : ''}
        ${(cxc > 0.01 || cxp > 0.01) ? '<button type="button" class="btn" id="psStmt">Enviar estado de cuenta</button>' : ''}
      </div>

      ${p.is_customer ? `<div class="card" style="background:var(--bg);margin:0">
        <h2 style="font-size:.98rem">Cuenta como cliente</h2>
        <div class="rl"><span>Ventas registradas</span><b>${actSales.length} (${fmtCur(totSold)})</b></div>
        <div class="rl tot ${cxc > 0.01 ? 'neg' : 'pos'}"><span>Por cobrar</span><b>${fmtCur(cxc)}${S.rate && cxc > 0.01 ? ' (' + fmtSec(cxc * S.rate) + ')' : ''}</b></div>
        ${actSales.length ? `<div class="list" id="psSales" style="margin-top:.6rem">${actSales.slice(0, 8).map(s => {
          const bal = Math.max(0, Number(s.total_usd) - Number(s.paid_usd));
          return `<button type="button" class="item" data-sid="${s.id}">
            <span><b>Venta #${s.id}</b><small>${dmy(s.sale_date)}${s.due_date && bal > 0.01 ? ' · vence ' + dmy(s.due_date) : ''}</small></span>
            <span class="n"><b>${bal > 0.01 ? 'Debe ' + fmtCur(bal) : fmtCur(s.total_usd)}</b><small class="${bal > 0.01 ? 'warn' : 'in'}">${bal > 0.01 ? 'Pendiente' : 'Pagada'}</small></span>
          </button>`;
        }).join('')}</div>` : '<p class="mut" style="margin:.5rem 0 0">Sin ventas registradas aún.</p>'}
      </div>` : ''}

      ${p.is_supplier ? `<div class="card" style="background:var(--bg);margin:0">
        <h2 style="font-size:.98rem">Cuenta como proveedor</h2>
        <div class="rl"><span>Compras registradas</span><b>${actPurs.length} (${fmtCur(totBought)})</b></div>
        <div class="rl tot ${cxp > 0.01 ? 'neg' : 'pos'}"><span>Por pagar</span><b>${fmtCur(cxp)}${S.rate && cxp > 0.01 ? ' (' + fmtSec(cxp * S.rate) + ')' : ''}</b></div>
        ${actPurs.length ? `<div class="list" id="psPurs" style="margin-top:.6rem">${actPurs.slice(0, 8).map(x => {
          const bal = Math.max(0, Number(x.total_usd) - Number(x.paid_usd));
          return `<button type="button" class="item" data-pid="${x.id}">
            <span><b>Compra #${x.id}</b><small>${dmy(x.purchase_date)}${x.due_date && bal > 0.01 ? ' · vence ' + dmy(x.due_date) : ''}</small></span>
            <span class="n"><b>${bal > 0.01 ? 'Debes ' + fmtCur(bal) : fmtCur(x.total_usd)}</b><small class="${bal > 0.01 ? 'warn' : 'in'}">${bal > 0.01 ? 'Por pagar' : 'Pagada'}</small></span>
          </button>`;
        }).join('')}</div>` : '<p class="mut" style="margin:.5rem 0 0">Sin compras registradas aún.</p>'}
      </div>` : ''}
    </div>`);

  $('#psEdit').onclick = () => run(() => dirForm(dirCfg, p));
  if (p.phone && $('#psWa')) $('#psWa').onclick = () => window.open('https://wa.me/' + waDigits(p.phone), '_blank');

  if ($('#psStmt')) {
    $('#psStmt').onclick = () => {
      const bName = String(set?.business_name || 'Mi negocio').toUpperCase();
      const lines = [`*ESTADO DE CUENTA — ${bName}*`, `Contacto: ${p.name}`, `Fecha: ${dmy(caracasDate())}${S.rate ? ' | Tasa: ' + fmt(S.rate, 4) + ' ' + secSym() + '/' + curLabel() : ''}`, ''];
      if (cxc > 0.01) {
        lines.push('*Ventas pendientes por pagar:*');
        pendSales.forEach(s => {
          const bal = Math.max(0, Number(s.total_usd) - Number(s.paid_usd));
          lines.push(`• Venta #${s.id} (${dmy(s.sale_date)}): ${fmtCur(bal)}${s.due_date ? ' [vence ' + dmy(s.due_date) + ']' : ''}`);
        });
        lines.push(`*Total pendiente: ${fmtCur(cxc)}*${S.rate ? ' (' + fmtSec(cxc * S.rate) + ' hoy)' : ''}`);
        if (payTxt) lines.push('', payTxt);
      } else if (cxp > 0.01) {
        lines.push('*Facturas / Compras pendientes de pago:*');
        pendPurs.forEach(x => {
          const bal = Math.max(0, Number(x.total_usd) - Number(x.paid_usd));
          lines.push(`• Compra #${x.id} (${dmy(x.purchase_date)}): ${fmtCur(bal)}${x.due_date ? ' [vence ' + dmy(x.due_date) + ']' : ''}`);
        });
        lines.push(`*Total por pagar: ${fmtCur(cxp)}*${S.rate ? ' (' + fmtSec(cxp * S.rate) + ' hoy)' : ''}`);
      }
      window.open(`https://wa.me/${waDigits(p.phone || '')}?text=${encodeURIComponent(lines.join('\n'))}`, '_blank');
    };
  }

  if ($('#psSales')) {
    $('#psSales').onclick = (e) => {
      const b = e.target.closest('[data-sid]');
      if (b && typeof saleSheet === 'function') run(() => saleSheet(+b.dataset.sid));
    };
  }
  if ($('#psPurs')) {
    $('#psPurs').onclick = (e) => {
      const b = e.target.closest('[data-pid]');
      if (b && typeof purchaseSheet === 'function') run(() => purchaseSheet(+b.dataset.pid));
    };
  }
}

async function dirForm(c, row) {
  const v = (f) => row ? row[f.k] : f.def;
  let extraHtml = '';
  let plists = [];
  if (c.table === 'parties') {
    plists = await db.from('price_lists').select('id,name,mode,adjust_percent,custom_prices').eq('active', true).order('name').then(r => r.error ? [] : (r.data || []));
    if (plists.length) {
      extraHtml = `<label>Lista de precios predeterminada (opcional)<select name="price_list_id"><option value="">Precio normal (Detal)</option>${plists.map(l => `<option value="${l.id}" ${String(row?.price_list_id || '') === String(l.id) ? 'selected' : ''}>${esc(typeof priceListLabel === 'function' ? priceListLabel(l) : l.name)}</option>`).join('')}</select></label>`;
    }
  }
  const fields = c.fields.map(f => {
    if (f.type === 'check') return `<label class="chk"><input type="checkbox" name="${f.k}" ${v(f) ? 'checked' : ''}> ${f.l}</label>`;
    if (f.type === 'textarea') return `<label>${f.l}<textarea name="${f.k}" rows="5" ${f.req ? 'required' : ''}>${esc(v(f) ?? '')}</textarea></label>`;
    if (f.type === 'select') return `<label>${f.l}<select name="${f.k}">${Object.entries(f.opts).map(([k, t]) => `<option value="${k}" ${v(f) === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>`;
    return `<label>${f.l}<input name="${f.k}" type="${f.type || 'text'}" ${f.type === 'number' ? 'step="0.0001"' : ''} value="${esc(v(f) ?? '')}" ${f.req ? 'required' : ''}></label>`;
  }).join('');
  openSheet(row ? 'Editar ' + c.label.toLowerCase() : 'Nuevo registro', `<form id="dForm" class="stack">${fields}${extraHtml}<div class="row"><button class="btn" type="submit">Guardar</button>${row && !c.noDel ? '<button type="button" class="btn ghost" id="dDel">Desactivar</button>' : ''}</div></form>`);
  $('#dForm').onsubmit = (e) => {
    e.preventDefault();
    const el = e.target.elements, obj = {};
    c.fields.forEach(f => { const x = el[f.k]; obj[f.k] = f.type === 'check' ? x.checked : f.type === 'number' ? +x.value : (x.value.trim() || null); });
    if (c.table === 'parties' && el.price_list_id) obj.price_list_id = +el.price_list_id.value || null;
    run(async () => {
      try {
        await q(row ? db.from(c.table).update(obj).eq('id', row.id) : db.from(c.table).insert(obj));
      } catch (err) {
        if (/price_list_id/i.test(err.message || '')) {
          delete obj.price_list_id;
          await q(row ? db.from(c.table).update(obj).eq('id', row.id) : db.from(c.table).insert(obj));
        } else {
          throw err;
        }
      }
      if (c.table === 'payment_methods') await loadMethods();
      if (c.table === 'currencies') {
        const codeUp = String(obj.code || '').toUpperCase();
        if (obj.is_base && typeof setDefaultBaseCurrency === 'function') {
          await setDefaultBaseCurrency({code: codeUp, symbol: obj.symbol, name: obj.name});
        } else {
          if (typeof loadModulesConfig === 'function') await loadModulesConfig();
          if (typeof loadRate === 'function') await loadRate();
        }
      }
      closeSheet(); toast('Guardado'); render();
    });
  };
  if (row && !c.noDel) $('#dDel').onclick = () => run(async () => {
    if (c.table === 'currencies' && row.is_base) throw new Error('No puedes desactivar la moneda predeterminada. Elige otra como predeterminada primero.');
    if (c.table === 'currencies' && String(row.code || '').toUpperCase() === 'VES' && S.bimoneda !== false) throw new Error('VES es la moneda secundaria del modo Bimoneda.');
    if (!confirm('¿Desactivar este registro?')) return;
    await q(db.from(c.table).update({active: false}).eq('id', row.id));
    if (c.table === 'payment_methods') await loadMethods();
    if (c.table === 'currencies' && typeof loadModulesConfig === 'function') await loadModulesConfig();
    closeSheet(); toast('Desactivado'); render();
  });
}


// ---------- Listas de precios híbridas (precios fijos por producto o porcentaje con excepciones) ----------
async function priceListForm(list) {
  const isEdit = !!list;
  const initMode = isEdit ? (list.mode === 'custom' ? 'custom' : 'percent') : 'custom';
  const initPct = isEdit ? Number(list.adjust_percent || 0) : -10;
  const nFixed = list?.custom_prices && typeof list.custom_prices === 'object'
    ? Object.keys(list.custom_prices).filter(k => Number(list.custom_prices[k]) > 0).length
    : 0;

  openSheet(isEdit ? 'Editar lista de precios' : 'Nueva lista de precios', `<form id="plCfgForm" class="stack">
    <label>Nombre de la lista<input name="name" value="${esc(list?.name || '')}" placeholder="Ej: Mayor, Distribuidor, VIP..." required></label>
    <label>¿Cómo funciona esta lista?
      <select name="mode">
        <option value="custom" ${initMode === 'custom' ? 'selected' : ''}>Precios fijos por producto (tú asignas el precio exacto a cada uno)</option>
        <option value="percent" ${initMode === 'percent' ? 'selected' : ''}>Porcentaje automático sobre el precio normal (acepta excepciones fijas)</option>
      </select>
    </label>
    <div id="plPctWrap" class="${initMode === 'custom' ? 'hidden' : ''}">
      <label>Ajuste automático en % (ej: -10 para 10% menos, +5 para 5% más)
        <input name="adjust_percent" type="number" step="0.5" value="${initPct}" ${initMode === 'custom' ? 'disabled' : ''}>
      </label>
    </div>
    <p class="mut" id="plModeHint" style="margin:0"></p>
    <div class="row">
      <button type="submit" class="btn">${isEdit ? 'Guardar lista' : 'Crear lista'}</button>
      ${isEdit ? `<button type="button" class="btn ghost" id="plOpenItems" data-nodelay="1">Asignar precios (${nFixed})</button>` : ''}
      ${isEdit ? '<button type="button" class="btn ghost bad" id="plDeactBtn">Desactivar</button>' : ''}
    </div>
  </form>`);

  const f = $('#sheet #plCfgForm') || $('#plCfgForm'), el = f.elements;
  const syncMode = () => {
    const isCustom = el.mode.value === 'custom';
    $('#plPctWrap').classList.toggle('hidden', isCustom);
    el.adjust_percent.disabled = isCustom;
    $('#plModeHint').innerHTML = isCustom
      ? 'Ideal cuando cada producto tiene su propio precio al mayor (ej: detal $1,20 y mayor $0,80). Los productos sin precio asignado conservan su precio normal.'
      : 'Aplica el porcentaje a todos los productos, y si asignas un precio fijo a algún producto específico, ese precio individual tendrá prioridad.';
  };
  el.mode.onchange = syncMode;
  syncMode();

  if (isEdit && $('#plOpenItems')) {
    $('#plOpenItems').onclick = () => run(() => priceListItemsSheet(list));
  }
  if (isEdit && $('#plDeactBtn')) {
    $('#plDeactBtn').onclick = () => run(async () => {
      if (!confirm(`¿Desactivar la lista "${list.name}"?`)) return;
      await q(db.from('price_lists').update({active: false}).eq('id', list.id));
      closeSheet(); toast('Lista desactivada'); render();
    });
  }

  f.onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const mode = el.mode.value === 'custom' ? 'custom' : 'percent';
      const payload = {
        name: el.name.value.trim(),
        mode,
        adjust_percent: mode === 'custom' ? 0 : (Number(el.adjust_percent.value) || 0)
      };
      if (!isEdit) payload.custom_prices = {};
      if (isEdit) {
        const updated = await q(db.from('price_lists').update(payload).eq('id', list.id).select('*').single());
        closeSheet(); toast('Lista actualizada'); render();
        return updated;
      } else {
        const created = await q(db.from('price_lists').insert(payload).select('*').single());
        toast(`Lista "${created.name}" creada`);
        render();
        if (mode === 'custom') {
          await priceListItemsSheet(created);
        } else {
          closeSheet();
        }
      }
    });
  };
}

async function priceListItemsSheet(list) {
  const [freshList, prods, catsRaw] = await Promise.all([
    q(db.from('price_lists').select('*').eq('id', list.id).single()).catch(() => list),
    db.from('products').select('id,sku,name,category_id,unit,sale_price_usd,avg_cost_usd,auto_cost_usd,manual_cost_usd,is_service,is_combo,combo_items,track_inventory,product_categories(name,sells_regularly)').eq('active', true).order('name')
      .then(r => r.error ? q(db.from('products').select('id,sku,name,category_id,unit,sale_price_usd,avg_cost_usd,manual_cost_usd,is_service').eq('active', true).order('name')) : (r.data || [])),
    q(db.from('product_categories').select('id,name,sells_regularly').eq('active', true).order('name'))
  ]);

  const L = freshList || list;
  const cats = typeof sortProductCategories === 'function' ? sortProductCategories(catsRaw) : catsRaw;
  const showCosts = !(S.role === 'vendedor' && typeof staffCan === 'function' && !staffCan('inventario_full'));
  const pmAll = Object.fromEntries(prods.map(p => [Number(p.id), p]));
  const costOfP = (p) => {
    if (p.is_combo && typeof comboCost === 'function') return comboCost(p, pmAll);
    return Number(p.auto_cost_usd ?? p.avg_cost_usd ?? p.manual_cost_usd ?? 0);
  };

  // Mapa mutable de precios asignados en esta sesión
  const draft = {};
  if (L.custom_prices && typeof L.custom_prices === 'object') {
    Object.entries(L.custom_prices).forEach(([k, v]) => {
      const nv = Number(v);
      if (Number.isFinite(nv) && nv > 0) draft[String(k)] = nv;
    });
  }

  // Excluir materias primas / subproductos sin precio de venta ni precio asignado
  const isRawHidden = (p) => {
    if (p.is_combo || p.is_service) return false;
    if (Number(p.sale_price_usd || 0) > 0 || draft[String(p.id)] > 0) return false;
    if (typeof isRawMaterialProd === 'function' && isRawMaterialProd(p)) return true;
    return p.track_inventory === false;
  };
  const allItems = prods.filter(p => !isRawHidden(p));

  const ST = {q: '', cat: 'all', flt: 'all'};
  const isCustom = L.mode === 'custom';
  const pct = Number(L.adjust_percent || 0);
  const autoFallback = (base) => isCustom ? base : Math.max(0, Math.round(base * (1 + pct / 100) * 100) / 100);

  openSheet(`Precios · ${esc(L.name)}`, `
    <div class="stack">
      <div class="card" style="margin:0;padding:.75rem .9rem;background:var(--bg)">
        <div class="title-row">
          <b>${esc(L.name)}</b>
          <span class="badge ${isCustom ? 'ok' : 'prep'}">${isCustom ? 'Precios fijos' : `${pct > 0 ? '+' : ''}${qty(pct)}% + fijos`}</span>
        </div>
        <small class="mut" id="pliCount" style="display:block;margin-top:.2rem"></small>
      </div>

      <input id="pliQ" type="search" placeholder="Buscar producto o código...">
      <div class="grid">
        <label style="margin:0">Categoría
          <select id="pliCat">
            <option value="all">Todas las categorías</option>
            ${cats.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}
            <option value="null">Sin categoría</option>
          </select>
        </label>
        <div class="chips" id="pliFlt" style="align-self:end">
          <button type="button" data-f="all" class="on">Todos</button>
          <button type="button" data-f="set">Con precio fijo</button>
          <button type="button" data-f="empty">Sin asignar</button>
        </div>
      </div>

      <details class="card" style="margin:0;padding:.65rem .8rem;background:var(--bg)">
        <summary style="font-size:.86rem;font-weight:700;cursor:pointer">Atajo opcional: rellenar vacíos con %</summary>
        <div class="stack" style="margin-top:.55rem;gap:.45rem">
          <small class="mut">Calcula un punto de partida sobre el precio normal solo para los productos visibles que estén vacíos, y luego ajusta cada uno a tu gusto.</small>
          <div class="row0" style="gap:.4rem;align-items:flex-end">
            <label style="flex:1;margin:0">Ajuste % (ej: -15)<input id="pliFillPct" type="number" step="0.5" value="-10"></label>
            <button type="button" class="btn ghost" id="pliFillBtn" data-nodelay="1" style="min-height:46px;white-space:nowrap">Rellenar vacíos</button>
          </div>
        </div>
      </details>

      <div class="list" id="pliList"></div>

      <div class="row" style="margin:0">
        <button type="button" class="btn" id="pliSave" data-nodelay="1">Guardar precios</button>
        <button type="button" class="btn ghost" id="pliCfg" data-nodelay="1">Editar lista</button>
      </div>
    </div>`);

  const getVisible = () => {
    const t = ST.q.trim().toLowerCase();
    return allItems.filter(p => {
      if (ST.cat !== 'all') {
        const cid = p.category_id == null ? 'null' : String(p.category_id);
        if (cid !== ST.cat) return false;
      }
      const hasOv = Number(draft[String(p.id)] || 0) > 0;
      if (ST.flt === 'set' && !hasOv) return false;
      if (ST.flt === 'empty' && hasOv) return false;
      if (!t) return true;
      return `${p.name || ''} ${p.sku || ''}`.toLowerCase().includes(t);
    });
  };

  const paintMetaFor = (p, val) => {
    const base = Number(p.sale_price_usd || 0);
    const cost = costOfP(p);
    const eff = val > 0 ? val : autoFallback(base);
    const parts = [];
    if (val > 0) {
      if (base > 0) {
        const diff = Math.round(((val - base) / base) * 100);
        parts.push(`<span class="${diff < 0 ? 'in' : diff > 0 ? 'warn' : 'mut'}">${diff > 0 ? '+' : ''}${diff}% vs normal</span>`);
      }
      if (showCosts && cost > 0) {
        const mg = Math.round(((val - cost) / val) * 100);
        parts.push(`<span class="${val < cost ? 'bad' : 'in'}">Margen: <b>${mg}%</b></span>`);
      }
    } else {
      parts.push(isCustom ? `Usa normal: <b>${fmtCur(base)}</b>` : `Usa auto (${pct > 0 ? '+' : ''}${qty(pct)}%): <b>${fmtCur(eff)}</b>`);
    }
    return parts.join(' · ');
  };

  const paintCount = () => {
    const n = Object.keys(draft).filter(k => Number(draft[k]) > 0).length;
    $('#pliCount').textContent = `${n} ${n === 1 ? 'producto con precio individual asignado' : 'productos con precio individual asignado'} · Deja vacío para usar ${isCustom ? 'el precio normal (Detal)' : `el ajuste de ${pct > 0 ? '+' : ''}${qty(pct)}%`}.`;
    $('#pliSave').textContent = `Guardar precios (${n})`;
  };

  const draw = () => {
    paintCount();
    const listVis = getVisible();
    if (!allItems.length) {
      $('#pliList').innerHTML = '<p class="mut">Aún no tienes productos con precio de venta creados.</p>';
      return;
    }
    $('#pliList').innerHTML = listVis.map(p => {
      const pid = String(p.id);
      const val = Number(draft[pid] || 0);
      const base = Number(p.sale_price_usd || 0);
      const cost = costOfP(p);
      const ph = isCustom ? `Normal: ${fmt(base)}` : `Auto: ${fmt(autoFallback(base))}`;
      return `<div class="loan-item" data-plp="${pid}" style="padding:.7rem .8rem;gap:.45rem">
        <div class="title-row" style="align-items:flex-start;gap:.5rem">
          <div style="flex:1;min-width:140px">
            <b>${esc(p.name)}${p.is_combo ? ' <span class="badge ok" style="font-size:.66rem;padding:.02rem .3rem">Combo</span>' : ''}</b>
            <small class="mut" style="display:block">Detal: <b>${fmtCur(base)}</b>${showCosts && cost > 0 ? ` · Costo: ${fmtCur(cost)}` : ''}</small>
          </div>
          <div class="row0" style="gap:.3rem;align-items:center;flex:none">
            <input type="number" step="0.01" min="0" data-pli="${pid}" value="${val > 0 ? val : ''}" placeholder="${esc(ph)}" style="width:6.8rem;min-height:40px;margin:0;text-align:right;font-weight:700">
            <button type="button" class="lnk bad ${val > 0 ? '' : 'hidden'}" data-plclr="${pid}" title="Quitar precio fijo" style="padding:.25rem .35rem;font-size:1rem">&times;</button>
          </div>
        </div>
        <small class="mut pli-meta" style="display:block">${paintMetaFor(p, val)}</small>
      </div>`;
    }).join('') || '<p class="mut">No hay productos que coincidan con ese filtro.</p>';
  };
  draw();

  $('#pliQ').oninput = (e) => { ST.q = e.target.value; draw(); };
  $('#pliCat').onchange = (e) => { ST.cat = e.target.value; draw(); };
  $('#pliFlt').onclick = (e) => {
    const b = e.target.closest('[data-f]'); if (!b) return;
    ST.flt = b.dataset.f;
    document.querySelectorAll('#pliFlt button').forEach(x => x.classList.toggle('on', x === b));
    draw();
  };

  $('#pliList').addEventListener('input', (e) => {
    const pid = e.target.dataset.pli;
    if (!pid) return;
    const val = Number(e.target.value || 0);
    if (val > 0) draft[pid] = Math.round(val * 10000) / 10000;
    else delete draft[pid];
    const row = e.target.closest('[data-plp]');
    const p = pmAll[+pid];
    if (row && p) {
      const meta = row.querySelector('.pli-meta');
      if (meta) meta.innerHTML = paintMetaFor(p, val > 0 ? val : 0);
      const clr = row.querySelector('[data-plclr]');
      if (clr) clr.classList.toggle('hidden', !(val > 0));
    }
    paintCount();
  });

  $('#pliList').addEventListener('click', (e) => {
    const clr = e.target.closest('[data-plclr]');
    if (!clr) return;
    const pid = clr.dataset.plclr;
    delete draft[pid];
    const row = clr.closest('[data-plp]');
    const inp = row?.querySelector('[data-pli]');
    if (inp) inp.value = '';
    const p = pmAll[+pid];
    const meta = row?.querySelector('.pli-meta');
    if (meta && p) meta.innerHTML = paintMetaFor(p, 0);
    clr.classList.add('hidden');
    paintCount();
  });

  $('#pliFillBtn').onclick = () => {
    const fillPct = Number($('#pliFillPct')?.value || 0);
    let filled = 0;
    getVisible().forEach(p => {
      const pid = String(p.id);
      const base = Number(p.sale_price_usd || 0);
      if (!(draft[pid] > 0) && base > 0) {
        const calc = Math.max(0.01, Math.round(base * (1 + fillPct / 100) * 100) / 100);
        draft[pid] = calc;
        filled++;
      }
    });
    if (!filled) return toast('No hay productos vacíos visibles para rellenar', true);
    draw();
    toast(`${filled} precio(s) sugerido(s) rellenado(s). Ajusta los que necesites y pulsa Guardar.`);
  };

  $('#pliCfg').onclick = () => run(() => priceListForm({...L, custom_prices: {...draft}}));

  $('#pliSave').onclick = () => run(async () => {
    const clean = {};
    Object.entries(draft).forEach(([k, v]) => {
      const nv = Number(v);
      if (Number.isFinite(nv) && nv > 0) clean[String(k)] = Math.round(nv * 10000) / 10000;
    });
    await q(db.from('price_lists').update({custom_prices: clean}).eq('id', L.id));
    closeSheet();
    toast(`Precios guardados en "${L.name}"`);
    render();
  });
}

// Datos del negocio y personalizador avanzado de tickets (tabla settings)
async function viewSettings(kind) {
  const s = await q(db.from('settings').select('*').eq('id', 1).single());

  if (kind === 'negocio') {
    const F = [
      ['business_name', 'Nombre del negocio', 'Ej: Inversiones La Estrella'],
      ['business_rif', 'RIF / Identificación', 'Ej: J-12345678-9'],
      ['business_phone', 'Teléfono / WhatsApp', 'Ej: 0414-0000000'],
      ['business_email', 'Correo electrónico', 'Ej: ventas@minegocio.com'],
      ['business_address', 'Dirección', 'Ej: Av. Principal, Local 4']
    ];
    const inputs = F.map(([k, l, ph]) => `<label>${l}<input name="${k}" value="${esc(s[k] ?? '')}" placeholder="${esc(ph)}"></label>`).join('');

    $('#view').innerHTML = `
      <form id="sForm" class="stack">
        <div class="card stack">
          <h2>Datos del negocio</h2>
          <p class="mut" style="margin:0">Esta información identifica tu negocio en tickets, cotizaciones, catálogo y mensajes de WhatsApp.</p>
          ${inputs}
        </div>

        <div class="card stack">
          <h2>Logo del negocio</h2>
          <p class="mut" style="margin:0">Sube tu logo aquí para usarlo en recibos, cotizaciones, catálogo y hojas de producción.</p>
          ${s.logo_data ? `
            <div class="row0" style="gap:.8rem;align-items:center;flex-wrap:wrap">
              <img class="thumb big" src="${s.logo_data}" alt="Logo del negocio">
              <label class="chk" style="margin:0"><input type="checkbox" name="rmlogo"> Quitar el logo actual</label>
            </div>` : '<small class="mut">Aún no has cargado un logo.</small>'}
          <label style="margin:0">${s.logo_data ? 'Cambiar logo' : 'Subir logo'}<input name="logo" type="file" accept="image/*"></label>
          <div class="row0" style="justify-content:space-between;flex-wrap:wrap;gap:.4rem;padding-top:.2rem">
            <small class="mut">La visibilidad, tamaño y posición del logo en recibos se ajustan en <b>Diseño del ticket</b>.</small>
            <button type="button" class="lnk" id="negGoTk" style="font-size:.82rem;padding:0">Ir a Diseño del ticket &rsaquo;</button>
          </div>
        </div>

        <div class="row">
          <button class="btn" type="submit">Guardar información</button>
        </div>
      </form>`;

    if ($('#negGoTk')) {
      $('#negGoTk').onclick = () => { SUB.cfg = 'ticket'; render(); };
    }
    $('#sForm').onsubmit = (e) => {
      e.preventDefault();
      const el = e.target.elements, obj = {updated_at: new Date().toISOString()};
      F.forEach(([k]) => obj[k] = el[k].value.trim() || null);
      run(async () => {
        if (el.rmlogo?.checked) obj.logo_data = null;
        const lf = el.logo.files[0]; if (lf) obj.logo_data = await logoDataUrl(lf);
        await q(db.from('settings').update(obj).eq('id', 1));
        S.bizName = obj.business_name || (typeof APP_CONFIG !== 'undefined' ? APP_CONFIG.brandName : 'Gestor Emprendedor');
        const hdr = document.querySelector('header strong');
        if (hdr) { hdr.textContent = S.bizName; hdr.title = S.bizName; }
        toast('Información del negocio guardada');
        render();
      });
    };
    return;
  }

  // ---------- Personalizador avanzado de tickets y recibos ----------
  const cfg = typeof ticketCfg === 'function' ? ticketCfg(s) : {};
  const paySample = (typeof getPaymentDetailsText === 'function' ? await getPaymentDetailsText() : '') || 'Pago Móvil: Banco Venezuela (0102)\nTlf: 0414-0000000 · CI: V-12345678';
  const PALETTE = ['#0b7285', '#1b7f4b', '#1e40af', '#7c3aed', '#b4381a', '#1f2937'];
  let prevDocKind = 'nota';

  $('#view').innerHTML = `
    <form id="sForm" class="stack">
      <div class="card stack">
        <h2>1. Estilo visual y formato</h2>
        <div class="grid">
          <label>Estilo del recibo en foto
            <select name="ticket_style">
              <option value="moderno" ${(s.ticket_style || 'moderno') === 'moderno' ? 'selected' : ''}>Moderno (tarjeta con color)</option>
              <option value="minimal" ${s.ticket_style === 'minimal' ? 'selected' : ''}>Minimalista (limpio y elegante)</option>
              <option value="clasico" ${s.ticket_style === 'clasico' ? 'selected' : ''}>Clásico (estilo impresora térmica)</option>
            </select>
          </label>
          <label>Ancho de impresión térmica
            <select name="ticket_paper">
              <option value="58mm" ${s.ticket_paper === '58mm' ? 'selected' : ''}>58 mm (portátil)</option>
              <option value="80mm" ${s.ticket_paper === '80mm' ? 'selected' : ''}>80 mm (caja estándar)</option>
            </select>
          </label>
        </div>

        <label>Color principal del recibo
          <div class="color-picks">
            ${PALETTE.map(c => `<button type="button" class="cswatch" data-col="${c}" style="background:${c}" title="${c}"></button>`).join('')}
            <input name="ticket_color" type="color" value="${esc(s.ticket_color || '#0b7285')}" style="width:48px;height:38px;margin:0;flex:none">
          </div>
        </label>

        <div class="grid">
          <label>Moneda en el ticket
            <select name="currency_mode">
              <option value="both" ${cfg.currency_mode === 'both' ? 'selected' : ''}>${esc(curLabel())} arriba y ${esc(secSym())} abajo</option>
              <option value="bs_first" ${cfg.currency_mode === 'bs_first' ? 'selected' : ''}>${esc(secSym())} arriba y ${esc(curLabel())} abajo</option>
              <option value="usd" ${cfg.currency_mode === 'usd' ? 'selected' : ''}>Solo moneda principal (${esc(curLabel())})</option>
              <option value="bs" ${cfg.currency_mode === 'bs' ? 'selected' : ''}>Solo bolívares (${esc(secSym())})</option>
            </select>
          </label>
          <label>Tamaño de texto
            <select name="font_scale">
              <option value="sm" ${cfg.font_scale === 'sm' ? 'selected' : ''}>Compacto</option>
              <option value="normal" ${(cfg.font_scale || 'normal') === 'normal' ? 'selected' : ''}>Normal</option>
              <option value="lg" ${cfg.font_scale === 'lg' ? 'selected' : ''}>Grande (fácil lectura)</option>
            </select>
          </label>
        </div>

        <div class="grid">
          <label>Posición del logo
            <select name="logo_pos">
              <option value="left" ${cfg.logo_pos !== 'center' ? 'selected' : ''}>A la izquierda</option>
              <option value="center" ${cfg.logo_pos === 'center' ? 'selected' : ''}>Centrado arriba</option>
            </select>
          </label>
          <label>Tamaño del logo
            <select name="logo_size">
              <option value="sm" ${cfg.logo_size === 'sm' ? 'selected' : ''}>Pequeño</option>
              <option value="md" ${(cfg.logo_size || 'md') === 'md' ? 'selected' : ''}>Mediano</option>
              <option value="lg" ${cfg.logo_size === 'lg' ? 'selected' : ''}>Grande</option>
            </select>
          </label>
        </div>
        ${!s.logo_data ? `<div class="row0" style="justify-content:space-between;flex-wrap:wrap;gap:.4rem;padding:.5rem .7rem;background:var(--bg);border:1px dashed var(--line);border-radius:10px">
          <small class="mut">Aún no has cargado un logo para tus recibos.</small>
          <button type="button" class="lnk" id="tkGoLogo" style="font-size:.82rem;padding:0">Subir en Información del negocio &rsaquo;</button>
        </div>` : ''}
      </div>

      <div class="card stack">
        <h2>2. Títulos y mensajes personalizados</h2>
        <div class="grid">
          <label>Título para Nota de entrega<input name="title_nota" value="${esc(cfg.title_nota || 'NOTA DE ENTREGA')}" placeholder="Ej: NOTA DE ENTREGA"></label>
          <label>Título para Factura<input name="title_factura" value="${esc(cfg.title_factura || 'FACTURA')}" placeholder="Ej: FACTURA"></label>
          <label>Título para Cotización<input name="title_cotizacion" value="${esc(cfg.title_cotizacion || 'COTIZACIÓN')}" placeholder="Ej: PRESUPUESTO"></label>
        </div>
        <label>Texto debajo del nombre (eslogan u horario)<input name="ticket_header" value="${esc(s.ticket_header ?? '')}" placeholder="Ej: Productos de limpieza al mayor y detal"></label>
        <label>Redes sociales / web (opcional)<input name="social" value="${esc(cfg.social || '')}" placeholder="Ej: Instagram: @minegocio · Lun-Sáb 8am-6pm"></label>
        <label>Mensaje al final del recibo<textarea name="ticket_footer" rows="2" placeholder="Ej: ¡Gracias por su compra! Cambios dentro de 48h con este recibo.">${esc(s.ticket_footer ?? '')}</textarea></label>
      </div>

      <div class="card stack">
        <h2>3. Qué bloques mostrar</h2>
        <div class="grid">
          <label class="chk"><input type="checkbox" name="ticket_show_logo" ${s.ticket_show_logo ? 'checked' : ''}> Mostrar logo</label>
          <label class="chk"><input type="checkbox" name="ticket_show_info" ${s.ticket_show_info === false ? '' : 'checked'}> RIF, teléfono y dirección</label>
          <label class="chk"><input type="checkbox" name="ticket_show_customer" ${s.ticket_show_customer === false ? '' : 'checked'}> Datos del cliente</label>
          <label class="chk"><input type="checkbox" name="show_time" ${cfg.show_time === false ? '' : 'checked'}> Mostrar hora exacta</label>
          <label class="chk"><input type="checkbox" name="show_sku" ${cfg.show_sku ? 'checked' : ''}> Código (SKU) del producto</label>
          <label class="chk"><input type="checkbox" name="show_unit_price" ${cfg.show_unit_price === false ? '' : 'checked'}> Precios unitarios y subtotal</label>
          <label class="chk"><input type="checkbox" name="ticket_show_rate" ${s.ticket_show_rate ? 'checked' : ''}> Tasa de cambio del día</label>
          <label class="chk"><input type="checkbox" name="ticket_show_payments" ${s.ticket_show_payments === false ? '' : 'checked'}> Pagos y saldo pendiente</label>
          <label class="chk"><input type="checkbox" name="show_status" ${cfg.show_status === false ? '' : 'checked'}> Etiqueta (PAGADO / POR COBRAR)</label>
          <label class="chk"><input type="checkbox" name="show_notes" ${cfg.show_notes === false ? '' : 'checked'}> Notas de la venta</label>
        </div>
      </div>

      <div class="card stack">
        <h2>4. Datos bancarios y espacio de firma</h2>
        <label>Incluir tus datos de pago (Pago Móvil / Cuentas) en el recibo
          <select name="show_pay_details">
            <option value="none" ${cfg.show_pay_details === 'none' ? 'selected' : ''}>No mostrar en el recibo</option>
            <option value="pending" ${cfg.show_pay_details === 'pending' ? 'selected' : ''}>Solo en cotizaciones y ventas por cobrar</option>
            <option value="always" ${cfg.show_pay_details === 'always' ? 'selected' : ''}>Mostrar siempre</option>
          </select>
        </label>
        <p class="mut" style="margin:0">Usa los datos configurados en cada cuenta dentro de <b>Finanzas &gt; Cuentas</b>.</p>
        <label class="chk"><input type="checkbox" name="show_signature" ${cfg.show_signature ? 'checked' : ''}> Agregar línea de firma al pie (ideal para despachos o crédito)</label>
        <label>Texto debajo de la línea de firma<input name="signature_label" value="${esc(cfg.signature_label || 'Recibido conforme / Firma')}"></label>
      </div>

      <div class="row">
        <button class="btn" type="submit">Guardar diseño del ticket</button>
        <button type="button" class="btn ghost" id="tkReset">Restaurar valores base</button>
      </div>
    </form>

    <div class="card stack" style="margin-top:1rem">
      <div class="title-row">
        <h2>Vista previa en vivo</h2>
        <div class="chips" id="tkPrevKind">
          <button type="button" data-pk="nota" class="on">Nota</button>
          <button type="button" data-pk="factura">Factura</button>
          <button type="button" data-pk="cotizacion">Cotización</button>
        </div>
      </div>
      <div id="tkPrev"><p class="mut">Generando vista previa...</p></div>
    </div>`;

  const f = $('#sForm'), e0 = f.elements, rate = S.rate || 100;

  const readConfig = () => {
    const tc = {
      title_nota: e0.title_nota.value.trim() || 'NOTA DE ENTREGA',
      title_factura: e0.title_factura.value.trim() || 'FACTURA',
      title_cotizacion: e0.title_cotizacion.value.trim() || 'COTIZACIÓN',
      currency_mode: e0.currency_mode.value,
      logo_pos: e0.logo_pos.value,
      logo_size: e0.logo_size.value,
      font_scale: e0.font_scale.value,
      show_sku: e0.show_sku.checked,
      show_unit_price: e0.show_unit_price.checked,
      show_time: e0.show_time.checked,
      show_status: e0.show_status.checked,
      show_notes: e0.show_notes.checked,
      show_signature: e0.show_signature.checked,
      signature_label: e0.signature_label.value.trim() || 'Recibido conforme / Firma',
      show_pay_details: e0.show_pay_details.value,
      social: e0.social.value.trim()
    };
    return {
      ...s,
      ticket_header: e0.ticket_header.value.trim() || null,
      ticket_footer: e0.ticket_footer.value.trim() || null,
      ticket_style: e0.ticket_style.value,
      ticket_color: e0.ticket_color.value,
      ticket_paper: e0.ticket_paper.value,
      ticket_show_rate: e0.ticket_show_rate.checked,
      ticket_show_bs: tc.currency_mode !== 'usd',
      ticket_show_logo: e0.ticket_show_logo.checked,
      ticket_show_info: e0.ticket_show_info.checked,
      ticket_show_customer: e0.ticket_show_customer.checked,
      ticket_show_payments: e0.ticket_show_payments.checked,
      ticket_config: tc
    };
  };

  let tmr;
  const paint = () => {
    clearTimeout(tmr);
    tmr = setTimeout(async () => {
      const cur = readConfig(), tc = cur.ticket_config;
      const isFact = prevDocKind === 'factura', isQuote = prevDocKind === 'cotizacion';
      const sub = 12.5, tax = isFact ? 2.0 : 0, tot = sub + tax;
      const sample = {
        kind: prevDocKind,
        title: isFact ? tc.title_factura : isQuote ? tc.title_cotizacion : tc.title_nota,
        number: 128,
        date: caracasDate(),
        created_at: new Date().toISOString(),
        valid: isQuote ? (typeof addDaysISO === 'function' ? addDaysISO(caracasDate(), 7) : caracasDate()) : null,
        customer: 'María Pérez',
        phone: '0414-0000000',
        items: [
          {name: 'Detergente líquido 1L', sku: 'DET-01', qty: 2, price: 3},
          {name: 'Cloro concentrado 1L', sku: 'CLO-01', qty: 1, price: 2},
          {name: 'Jabón lavaplatos 500ml', sku: 'JAB-05', qty: 3, price: 1.5}
        ],
        subtotal: sub,
        discount: 0,
        tax,
        total: tot,
        rate,
        pays: isQuote ? [] : [{label: 'Efectivo', amount: 8, cur: 'USD'}],
        balance: isQuote ? 0 : Math.max(0, tot - 8),
        status: isQuote ? '' : 'POR COBRAR',
        notes: 'Entregar en la tarde.',
        quote: isQuote,
        payDetails: paySample
      };
      try {
        const txt = docText(sample, cur);
        const b = await docBlob(sample, txt, cur);
        if (!$('#tkPrev')) return;
        $('#tkPrev').innerHTML = `<img class="rimg" src="${URL.createObjectURL(b)}" alt="Vista previa del ticket">`;
      } catch (err) {
        if (!$('#tkPrev')) return;
        $('#tkPrev').innerHTML = '<p class="mut">No se pudo generar la vista previa.</p>';
      }
    }, 220);
  };

  if ($('#tkGoLogo')) $('#tkGoLogo').onclick = () => { SUB.cfg = 'negocio'; render(); };
  f.querySelectorAll('.cswatch').forEach(btn => {
    btn.onclick = () => { e0.ticket_color.value = btn.dataset.col; paint(); };
  });
  $('#tkPrevKind').onclick = (e) => {
    const b = e.target.closest('[data-pk]'); if (!b) return;
    prevDocKind = b.dataset.pk;
    document.querySelectorAll('#tkPrevKind button').forEach(x => x.classList.toggle('on', x === b));
    paint();
  };
  $('#tkReset').onclick = () => {
    if (!confirm('¿Restaurar los valores por defecto del diseño de ticket?')) return;
    e0.ticket_style.value = 'moderno'; e0.ticket_color.value = '#0b7285'; e0.ticket_paper.value = '58mm';
    e0.currency_mode.value = 'both'; e0.font_scale.value = 'normal'; e0.logo_pos.value = 'left'; e0.logo_size.value = 'md';
    e0.title_nota.value = 'NOTA DE ENTREGA'; e0.title_factura.value = 'FACTURA'; e0.title_cotizacion.value = 'COTIZACIÓN';
    e0.show_sku.checked = false; e0.show_unit_price.checked = true; e0.show_time.checked = true;
    e0.show_status.checked = true; e0.show_notes.checked = true; e0.show_signature.checked = false;
    e0.show_pay_details.value = 'none'; e0.signature_label.value = 'Recibido conforme / Firma';
    paint();
  };

  f.addEventListener('input', paint);
  f.addEventListener('change', paint);
  paint();

  f.onsubmit = (e) => {
    e.preventDefault();
    const cur = readConfig();
    const baseObj = {
      ticket_header: cur.ticket_header,
      ticket_footer: cur.ticket_footer,
      ticket_paper: cur.ticket_paper,
      ticket_show_rate: cur.ticket_show_rate,
      ticket_show_bs: cur.ticket_show_bs,
      ticket_style: cur.ticket_style,
      ticket_color: cur.ticket_color,
      ticket_show_logo: cur.ticket_show_logo,
      ticket_show_info: cur.ticket_show_info,
      ticket_show_customer: cur.ticket_show_customer,
      ticket_show_payments: cur.ticket_show_payments,
      updated_at: new Date().toISOString()
    };
    run(async () => {
      try {
        await q(db.from('settings').update({...baseObj, ticket_config: cur.ticket_config}).eq('id', 1));
        toast('Diseño del ticket guardado');
      } catch (err) {
        if (/ticket_config/i.test(err.message || '')) {
          await q(db.from('settings').update(baseObj).eq('id', 1));
          toast('Diseño del ticket guardado');
        } else {
          throw err;
        }
      }
      render();
    });
  };
}

// ---------- Buscador compacto reutilizable de Clientes / Proveedores (reemplaza listas desplegables largas) ----------
function mountPartyPicker({
  wrapEl,
  hiddenInput,
  list = [],
  priceLists = null,
  debtMap = null,
  initialId = null,
  emptyLabel = 'Cliente general',
  placeholder = 'Buscar por nombre, teléfono o RIF...',
  kindLabel = 'cliente',
  allowCreate = true,
  onCreate = null,
  onChange = null
}) {
  if (!wrapEl || !hiddenInput) return {setSelected() {}, getSelected() { return null; }, addAndSelect() {}, refresh() {}};
  const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const findById = (id) => (id != null && id !== '') ? (list.find(x => String(x.id) === String(id)) || null) : null;
  const subOf = (p) => {
    if (!p) return '';
    const parts = [];
    if (p.phone) parts.push(p.phone);
    if (p.rif) parts.push(p.rif);
    if (p.price_list_id && Array.isArray(priceLists)) {
      const pl = priceLists.find(l => String(l.id) === String(p.price_list_id));
      if (pl) parts.push('Lista: ' + pl.name);
    }
    return parts.join(' · ');
  };
  const debtBadgeHtml = (p) => {
    if (!p || !debtMap) return '';
    const raw = debtMap[String(p.id)];
    if (!raw) return '';
    const amt = typeof raw === 'object' ? Number(raw.debt || 0) : Number(raw || 0);
    const over = typeof raw === 'object' ? Number(raw.overdue || 0) : 0;
    if (!(amt > 0.01)) return '';
    return `<span class="pp-debt${over > 0.01 ? ' over' : ''}" title="Saldo pendiente anterior">Pend. ${fmtCur(amt)}</span>`;
  };

  let openSearch = !findById(initialId);

  const setVal = (id, opts = {}) => {
    const found = findById(id);
    hiddenInput.value = found ? String(found.id) : '';
    openSearch = !found;
    paint();
    if (!opts.silent && typeof onChange === 'function') onChange(found);
  };

  const triggerCreate = (prefill = '') => {
    if (typeof onCreate !== 'function') return;
    run(async () => {
      const created = await onCreate(prefill);
      if (created && created.id != null) {
        if (!findById(created.id)) {
          list.push(created);
          list.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'es'));
        }
        setVal(created.id);
      }
    });
  };

  const paintResults = (rawQuery = '') => {
    const resEl = wrapEl.querySelector('.fp-res');
    const hintEl = wrapEl.querySelector('.pp-hint');
    if (!resEl) return;
    const raw = String(rawQuery || '').trim();
    const t = norm(raw);
    if (hintEl) hintEl.classList.toggle('hidden', !!t);
    if (!t) {
      resEl.innerHTML = '';
      return;
    }
    const hits = list.filter(p => norm(`${p.name || ''} ${p.phone || ''} ${p.rif || ''}`).includes(t));
    const shown = hits.slice(0, 6);
    if (!shown.length) {
      resEl.innerHTML = `<div class="stack" style="gap:.35rem;padding:.25rem .1rem">
        <small class="mut">No se encontró ningún ${esc(kindLabel)} con "${esc(raw)}".</small>
        ${allowCreate && typeof onCreate === 'function' ? `<button type="button" class="btn ghost pp-quick-new" data-nodelay="1" style="min-height:38px;font-size:.84rem">+ Crear "${esc(raw)}" como ${esc(kindLabel)}</button>` : ''}
      </div>`;
      const qn = resEl.querySelector('.pp-quick-new');
      if (qn) qn.onclick = () => triggerCreate(raw);
      return;
    }
    resEl.innerHTML = shown.map(p => {
      const sub = subOf(p);
      const dbadge = debtBadgeHtml(p);
      return `<button type="button" class="item fp-opt" data-ppid="${p.id}">
        <span style="min-width:0">
          <span class="row0" style="gap:.35rem;flex-wrap:wrap;align-items:center"><b>${esc(p.name)}</b>${dbadge}</span>
          ${sub ? `<small>${esc(sub)}</small>` : ''}
        </span>
        <span class="mut">Elegir</span>
      </button>`;
    }).join('') + (hits.length > shown.length
      ? `<small class="mut" style="display:block;text-align:center;padding:.2rem 0">Hay ${hits.length - shown.length} más · escribe más letras para afinar</small>`
      : '');
  };

  const paint = () => {
    const selP = findById(hiddenInput.value);
    if (selP && !openSearch) {
      const sub = subOf(selP);
      const dbadge = debtBadgeHtml(selP);
      wrapEl.innerHTML = `<div class="fp-sel">
        <div style="flex:1;min-width:130px">
          <span class="row0" style="gap:.35rem;flex-wrap:wrap;align-items:center"><b>${esc(selP.name)}</b>${dbadge}</span>
          ${sub ? `<small class="mut" style="display:block">${esc(sub)}</small>` : ''}
        </div>
        <div class="row0" style="gap:.35rem;flex:none">
          <button type="button" class="btn ghost pp-chg" data-nodelay="1" style="min-height:36px;padding:.25rem .65rem;font-size:.82rem">Cambiar</button>
          <button type="button" class="btn ghost pp-clr" data-nodelay="1" title="Volver a ${esc(emptyLabel)}" aria-label="Quitar selección" style="min-height:36px;min-width:36px;padding:.2rem .5rem">&times;</button>
        </div>
      </div>`;
      const chg = wrapEl.querySelector('.pp-chg');
      const clr = wrapEl.querySelector('.pp-clr');
      if (chg) chg.onclick = () => {
        openSearch = true;
        paint();
        setTimeout(() => wrapEl.querySelector('.fp-q')?.focus(), 30);
      };
      if (clr) clr.onclick = () => setVal('');
    } else {
      wrapEl.innerHTML = `<div class="fp-box stack" style="gap:.35rem">
        <div class="row0" style="gap:.4rem">
          <input type="search" class="fp-q" placeholder="${esc(placeholder)}" autocomplete="off" style="flex:1;margin:0">
          ${allowCreate && typeof onCreate === 'function' ? `<button type="button" class="btn ghost pp-new" data-nodelay="1" title="Nuevo ${esc(kindLabel)}" aria-label="Nuevo ${esc(kindLabel)}" style="min-height:44px;min-width:44px;padding:0 .65rem">+</button>` : ''}
          ${selP ? '<button type="button" class="lnk pp-cancel" style="padding:0 .2rem;font-size:.82rem;white-space:nowrap">Cancelar</button>' : ''}
        </div>
        ${!selP ? `<small class="mut pp-hint" style="display:block">Si lo dejas vacío: <b>${esc(emptyLabel)}</b></small>` : ''}
        <div class="list fp-res" style="gap:.35rem"></div>
      </div>`;
      const qInp = wrapEl.querySelector('.fp-q');
      const newB = wrapEl.querySelector('.pp-new');
      const cancelB = wrapEl.querySelector('.pp-cancel');
      if (qInp) {
        qInp.oninput = (e) => paintResults(e.target.value);
        qInp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            const first = wrapEl.querySelector('.fp-opt');
            if (first) { setVal(first.dataset.ppid); return; }
            const qn = wrapEl.querySelector('.pp-quick-new');
            if (qn) qn.click();
          } else if (e.key === 'Escape' && selP) {
            e.preventDefault();
            openSearch = false;
            paint();
          }
        });
      }
      if (newB) newB.onclick = () => triggerCreate(qInp?.value?.trim() || '');
      if (cancelB) cancelB.onclick = () => { openSearch = false; paint(); };
      wrapEl.querySelector('.fp-res').onclick = (e) => {
        const b = e.target.closest('.fp-opt');
        if (b) setVal(b.dataset.ppid);
      };
    }
  };

  if (initialId && findById(initialId)) {
    hiddenInput.value = String(initialId);
    openSearch = false;
  } else {
    hiddenInput.value = '';
    openSearch = true;
  }
  paint();

  return {
    setSelected: setVal,
    getSelected: () => findById(hiddenInput.value),
    addAndSelect: (party, opts = {}) => {
      if (!party || party.id == null) return;
      if (!findById(party.id)) {
        list.push(party);
        list.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'es'));
      }
      setVal(party.id, opts);
    },
    refresh: paint
  };
}

// ---------- Motor unificado de Plantillas de Mensajes (compartido entre Marketing, Cuentas por cobrar y Directorios) ----------
const DEFAULT_DEBT_TEMPLATES = {
  cobro_cordial: {
    name: 'Cordial',
    category: 'cobro',
    body: '¡Hola {nombre}! Te saludamos de *{negocio}* 😊\nTe escribimos con un recordatorio cordial de tu saldo pendiente por *{saldo_completo}*.\n\n{detalle_ventas}\n\n{datos_pago}\n\nCuando realices el pago, por favor envíanos el comprobante por aquí para actualizar tu cuenta. ¡Gracias por tu preferencia!'
  },
  cobro_estado: {
    name: 'Estado de cuenta',
    category: 'cobro',
    body: '*ESTADO DE CUENTA — {negocio_mayus}*\nFecha: {fecha}\nCliente: {cliente}\n\nHola {nombre}, te compartimos el detalle actualizado de tu saldo pendiente:\n\n{detalle_ventas}\n\n{datos_pago}\n\nCuando realices el pago, por favor envíanos el comprobante por aquí para actualizar tu cuenta. ¡Gracias por tu preferencia!'
  },
  cobro_vencida: {
    name: 'Saldo vencido',
    category: 'cobro',
    body: 'Hola {nombre}, te saludamos de *{negocio}*.\nNotamos que tienes un saldo vencido pendiente de pago por *{saldo_completo}*{nota_vencido}.\n\n{detalle_ventas}\n\n{datos_pago}\n\nAgradecemos nos envíes tu comprobante apenas realices el pago o nos indiques cuándo puedes ponerte al día. ¡Muchas gracias!'
  }
};

const MSG_TEMPLATE_VARS = [
  {tok: '{nombre}', lbl: 'Nombre', grp: 'all'},
  {tok: '{cliente}', lbl: 'Nombre completo', grp: 'all'},
  {tok: '{negocio}', lbl: 'Negocio', grp: 'all'},
  {tok: '{fecha}', lbl: 'Fecha hoy', grp: 'all'},
  {tok: '{saldo}', lbl: 'Saldo ($)', grp: 'cobro'},
  {tok: '{saldo_bs}', lbl: 'Saldo (Bs)', grp: 'cobro'},
  {tok: '{saldo_completo}', lbl: 'Saldo ($ + Bs)', grp: 'cobro'},
  {tok: '{vencido}', lbl: 'Vencido', grp: 'cobro'},
  {tok: '{detalle_ventas}', lbl: 'Detalle ventas', grp: 'cobro'},
  {tok: '{datos_pago}', lbl: 'Datos de pago', grp: 'all'},
  {tok: '{producto}', lbl: 'Prod. favorito', grp: 'marketing'},
  {tok: '{dias}', lbl: 'Días sin venir', grp: 'marketing'},
  {tok: '{tasa}', lbl: 'Tasa hoy', grp: 'all'}
];

function tplCategoryOf(t) {
  if (!t) return 'marketing';
  if (['cobro', 'marketing', 'ambos'].includes(t.category)) return t.category;
  if (t.system_key && String(t.system_key).startsWith('cobro_')) return 'cobro';
  const txt = `${t.name || ''} ${t.body || ''}`.toLowerCase();
  return /(cobro|saldo|deuda|vencid|estado de cuenta|pendiente|abono)/.test(txt) ? 'cobro' : 'marketing';
}

function sortMessageTemplates(list, prefer = 'cobro') {
  const sysOrder = {cobro_cordial: 1, cobro_estado: 2, cobro_vencida: 3};
  const rankCat = (t) => {
    const c = tplCategoryOf(t);
    if (prefer === 'cobro') return c === 'cobro' ? 0 : c === 'ambos' ? 1 : 2;
    if (prefer === 'marketing') return c === 'marketing' ? 0 : c === 'ambos' ? 1 : 2;
    return 0;
  };
  return [...(list || [])].sort((a, b) =>
    rankCat(a) - rankCat(b) ||
    (sysOrder[a.system_key] || 99) - (sysOrder[b.system_key] || 99) ||
    Number(a.id || 0) - Number(b.id || 0)
  );
}

function formatPendingSalesList(sales, totalUsd, showBs, totBs) {
  if (!Array.isArray(sales) || !sales.length) return '';
  const hoy = caracasDate();
  const lines = ['*Detalle de ventas pendientes:*'];
  sales.slice(0, 12).forEach(s => {
    const rem = Math.max(0, Number(s.total_usd || 0) - Number(s.paid_usd || 0));
    const isOver = s.due_date && s.due_date < hoy;
    const dueStr = s.due_date ? (isOver ? ` · Vencida (${dmy(s.due_date)})` : ` · Vence ${dmy(s.due_date)}`) : '';
    lines.push(`• Venta #${s.id} (${dmy(s.sale_date)}): *${fmtCur(rem)}*${dueStr}`);
  });
  if (sales.length > 12) lines.push(`• ...y ${sales.length - 12} venta(s) más.`);
  lines.push(`*Total pendiente: ${fmtCur(totalUsd)}*${showBs ? ` (${totBs})` : ''}`);
  return lines.join('\n');
}

function renderMessageTemplate(templateBody, ctx = {}) {
  const hoy = caracasDate();
  const fullName = String(ctx.customer || 'Cliente general').trim() || 'Cliente general';
  const firstName = fullName.split(/\s+/)[0] || 'cliente';
  const bizName = String(ctx.bizName || S.bizName || 'Mi negocio').trim();
  const totalUsd = Number(ctx.totalUsd || 0);
  const overdueUsd = Number(ctx.overdueUsd || 0);
  const rate = Number(S.rate || 0);
  const showBs = (ctx.includeBs !== false) && S.bimoneda !== false && rate > 0;
  const totBsNum = showBs ? fmt(totalUsd * rate) : '';
  const totBsFmt = showBs ? fmtSec(totalUsd * rate) : '';
  const tasaTxt = showBs ? `${fmt(rate, 2)} ${secSym()}/${curLabel()}` : '';
  const saldoCompleto = `${fmtCur(totalUsd)}${showBs ? ` (${totBsFmt} a la tasa de hoy: ${tasaTxt})` : ''}`;
  const notaVencido = (overdueUsd > 0.01 && overdueUsd < totalUsd - 0.01)
    ? ` (de los cuales ${fmtCur(overdueUsd)} ya están vencidos)`
    : '';
  const detalleVentas = (ctx.includeSales !== false)
    ? formatPendingSalesList(ctx.sales || [], totalUsd, showBs, totBsFmt)
    : '';
  const datosPago = (ctx.includePay !== false && ctx.payTxt && String(ctx.payTxt).trim())
    ? String(ctx.payTxt).trim()
    : '';

  let out = String(templateBody || '');
  const hasDetalleTok = /\{detalle_ventas\}/i.test(out);
  const hasPayTok = /\{datos_pago\}/i.test(out);

  // Compatibilidad con plantillas viejas que escriben "{saldo} USD ({saldo_bs} Bs)"
  if (!showBs) {
    out = out.replace(/\s*\(\s*\{saldo_bs\}\s*(?:Bs|VES)?\s*\)/gi, '');
  } else {
    out = out.replace(/\{saldo_bs\}(\s*(?:Bs|VES)\b)/gi, `${totBsNum}$1`);
  }
  out = out.replace(/\{saldo\}(\s*(?:USD|EUR|US\$|\$)\b)/gi, `${fmt(totalUsd)}$1`);

  const map = {
    '{nombre}': firstName,
    '{cliente}': fullName,
    '{negocio}': bizName,
    '{negocio_mayus}': bizName.toUpperCase(),
    '{fecha}': dmy(hoy),
    '{saldo}': fmtCur(totalUsd),
    '{saldo_bs}': showBs ? totBsFmt : '',
    '{saldo_completo}': saldoCompleto,
    '{vencido}': fmtCur(overdueUsd > 0.01 ? overdueUsd : totalUsd),
    '{nota_vencido}': notaVencido,
    '{detalle_ventas}': detalleVentas,
    '{datos_pago}': datosPago,
    '{producto}': String(ctx.product || 'nuestros productos'),
    '{dias}': ctx.days != null ? String(ctx.days) : 'unos',
    '{tasa}': tasaTxt
  };

  Object.entries(map).forEach(([k, v]) => {
    out = out.replace(new RegExp(k.replace(/[{}]/g, '\\$&'), 'gi'), v);
  });

  // Si la plantilla personalizada no incluye los bloques {detalle_ventas} o {datos_pago} y el usuario marcó las casillas, los añade al final
  if (ctx.autoAppendExtras) {
    const extras = [];
    if (!hasDetalleTok && detalleVentas) extras.push(detalleVentas);
    if (!hasPayTok && datosPago) extras.push(datosPago);
    if (extras.length) out = `${out.trim()}\n\n${extras.join('\n\n')}`;
  }

  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function openTemplateForm(tpl = null, opts = {}) {
  const isEdit = !!(tpl && tpl.id != null);
  const initCat = tpl ? tplCategoryOf(tpl) : (opts.defaultCategory || 'cobro');
  const sysDef = tpl?.system_key ? DEFAULT_DEBT_TEMPLATES[tpl.system_key] : null;
  const initName = tpl?.name || opts.defaultName || '';
  const initBody = tpl?.body || opts.defaultBody || '';
  const [set, payTxt] = await Promise.all([
    q(db.from('settings').select('business_name').eq('id', 1).single()).catch(() => ({})),
    typeof getPaymentDetailsText === 'function' ? getPaymentDetailsText() : Promise.resolve('')
  ]);

  openSheet(isEdit ? 'Editar plantilla de mensaje' : 'Nueva plantilla de mensaje', `
    <form id="tplForm" class="stack">
      <label>Nombre de la plantilla
        <input name="name" value="${esc(initName)}" placeholder="Ej: Cobro amable, Promo fin de semana..." required>
      </label>
      <label>Dónde se usa esta plantilla
        <select name="category">
          <option value="cobro" ${initCat === 'cobro' ? 'selected' : ''}>Cobros y Cuentas por cobrar</option>
          <option value="marketing" ${initCat === 'marketing' ? 'selected' : ''}>Marketing y campañas WhatsApp</option>
          <option value="ambos" ${initCat === 'ambos' ? 'selected' : ''}>Ambos (Marketing y Cuentas por cobrar)</option>
        </select>
      </label>
      <div class="stack" style="gap:.35rem">
        <small class="mut"><b>Insertar dato automático</b> (toca para agregar donde está el cursor):</small>
        <div class="chips" id="tplVars">
          ${MSG_TEMPLATE_VARS.map(v => `<button type="button" data-vtok="${v.tok}" data-nodelay="1" style="font-size:.76rem;padding:.22rem .55rem;min-height:30px">+ ${esc(v.lbl)}</button>`).join('')}
        </div>
      </div>
      <label>Texto del mensaje
        <textarea name="body" id="tplBodyInp" rows="7" required placeholder="Escribe tu mensaje usando *negritas* y variables como {nombre}, {saldo_completo}, {datos_pago}...">${esc(initBody)}</textarea>
      </label>
      <details class="pf-adv">
        <summary>Vista previa con datos de ejemplo</summary>
        <pre id="tplPrevBox" class="ticket" style="max-width:none;margin:.5rem 0 0;white-space:pre-wrap;font-family:inherit;font-size:.84rem;background:var(--bg);padding:.65rem .75rem;border-radius:10px"></pre>
      </details>
      <div class="row" style="margin:.2rem 0 0">
        <button class="btn" type="submit">${isEdit ? 'Guardar cambios' : 'Crear plantilla'}</button>
        ${sysDef ? '<button type="button" class="btn ghost" id="tplResetDef" data-nodelay="1">Restaurar original</button>' : ''}
        ${isEdit && !sysDef ? '<button type="button" class="btn ghost" id="tplDel" style="color:var(--bad)">Desactivar</button>' : ''}
      </div>
      ${opts.onCancel ? '<button type="button" class="lnk" id="tplBack" style="padding:0;font-size:.85rem">&lsaquo; Volver sin guardar</button>' : ''}
    </form>`);

  const f = $('#tplForm'), el = f.elements, ta = $('#tplBodyInp');
  const paintPrev = () => {
    const pv = $('#tplPrevBox');
    if (!pv) return;
    const hoy = caracasDate();
    pv.textContent = renderMessageTemplate(ta.value, {
      customer: 'María González',
      bizName: set?.business_name || S.bizName || 'Mi negocio',
      totalUsd: 45,
      overdueUsd: 20,
      sales: [{id: 108, sale_date: hoy, total_usd: 45, paid_usd: 0, due_date: hoy}],
      payTxt: payTxt || '*Datos de pago:*\nPago Móvil: Banco Venezuela (0102) · 0414-0000000',
      product: 'Producto estrella',
      days: 18,
      includeSales: true,
      includePay: true,
      includeBs: true,
      autoAppendExtras: false
    });
  };
  paintPrev();
  ta.oninput = paintPrev;

  $('#tplVars').onclick = (e) => {
    const b = e.target.closest('[data-vtok]'); if (!b) return;
    const tok = b.dataset.vtok;
    const stPos = ta.selectionStart ?? ta.value.length;
    const enPos = ta.selectionEnd ?? ta.value.length;
    ta.value = ta.value.slice(0, stPos) + tok + ta.value.slice(enPos);
    ta.focus();
    ta.setSelectionRange(stPos + tok.length, stPos + tok.length);
    paintPrev();
  };

  if ($('#tplResetDef') && sysDef) {
    $('#tplResetDef').onclick = () => {
      if (!confirm('¿Restaurar el texto original predeterminado de esta plantilla?')) return;
      el.name.value = sysDef.name;
      el.category.value = sysDef.category;
      ta.value = sysDef.body;
      paintPrev();
      toast('Texto original cargado · pulsa Guardar cambios para aplicarlo');
    };
  }

  if ($('#tplBack') && typeof opts.onCancel === 'function') {
    $('#tplBack').onclick = () => run(() => opts.onCancel());
  }

  f.onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const payload = {
        name: el.name.value.trim(),
        category: el.category.value || 'cobro',
        body: ta.value.trim()
      };
      if (!payload.name || !payload.body) throw new Error('Completa el nombre y el texto del mensaje');
      let saved = null;
      if (isEdit) {
        saved = await q(db.from('message_templates').update(payload).eq('id', tpl.id).select('*').single());
      } else {
        saved = await q(db.from('message_templates').insert({...payload, active: true}).select('*').single());
      }
      toast(isEdit ? 'Plantilla actualizada' : 'Plantilla creada');
      if (typeof opts.onSaved === 'function') {
        await opts.onSaved(saved);
      } else {
        closeSheet();
        render();
      }
    });
  };

  if ($('#tplDel') && isEdit && !sysDef) {
    $('#tplDel').onclick = () => run(async () => {
      if (!confirm('¿Desactivar esta plantilla de mensaje?')) return;
      await q(db.from('message_templates').update({active: false}).eq('id', tpl.id));
      toast('Plantilla desactivada');
      if (typeof opts.onDeleted === 'function') {
        await opts.onDeleted(tpl.id);
      } else {
        closeSheet();
        render();
      }
    });
  }
}
