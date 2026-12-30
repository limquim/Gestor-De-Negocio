// Motor Local-First v1 (Edición Emprendedores):
// Toda la base de datos vive en el dispositivo del emprendedor (IndexedDB).
// Cero dependencias de Supabase, IDs positivos limpios, vistas calculadas en vivo y respaldo JSON completo.

const LDB_BASE_TABLES = [
  'settings', 'exchange_rates', 'profiles', 'payment_methods', 'account_types',
  'accounts', 'expense_types', 'product_categories', 'units', 'taxes',
  'currencies', 'price_lists', 'message_templates', 'catalog_presets',
  'products', 'parties', 'employees', 'employee_advances',
  'recipes', 'recipe_items', 'production_orders', 'production_items',
  'quotes', 'quote_items', 'orders', 'order_items', 'sales', 'sale_items', 'sale_returns', 'sale_return_items',
  'purchases', 'purchase_items', 'payments', 'expenses', 'recurring_expenses',
  'account_movements', 'inventory_movements', 'inventory_adjustments',
  'cash_closings', 'payroll_runs', 'payroll_items', 'loans', 'loan_payments', 'audit_log'
];

const LDB_REL = {
  products: {product_categories: ['category_id', 'id'], taxes: ['tax_id', 'id']},
  payments: {accounts: ['account_id', 'id'], sales: ['sale_id', 'id'], purchases: ['purchase_id', 'id']},
  purchase_items: {products: ['product_id', 'id'], purchases: ['purchase_id', 'id']},
  purchases: {parties: ['supplier_id', 'id']},
  quote_items: {products: ['product_id', 'id'], quotes: ['quote_id', 'id']},
  quotes: {parties: ['customer_id', 'id']},
  orders: {parties: ['customer_id', 'id']},
  order_items: {orders: ['order_id', 'id'], products: ['product_id', 'id']},
  sale_return_items: {products: ['product_id', 'id'], sale_returns: ['return_id', 'id']},
  sale_returns: {sales: ['sale_id', 'id']},
  account_movements: {accounts: ['account_id', 'id']},
  expenses: {expense_types: ['expense_type_id', 'id'], accounts: ['account_id', 'id']},
  recurring_expenses: {expense_types: ['expense_type_id', 'id'], accounts: ['account_id', 'id']},
  inventory_movements: {products: ['product_id', 'id']},
  employee_advances: {employees: ['employee_id', 'id']},
  payroll_items: {employees: ['employee_id', 'id'], payroll_runs: ['run_id', 'id']},
  payroll_runs: {accounts: ['account_id', 'id']},
  sale_items: {products: ['product_id', 'id'], sales: ['sale_id', 'id']},
  production_items: {products: ['product_id', 'id'], production_orders: ['production_id', 'id']},
  production_orders: {products: ['product_id', 'id']},
  recipes: {recipe_items: ['id', 'recipe_id', true]},
  sales: {parties: ['customer_id', 'id']},
  loans: {accounts: ['account_id', 'id']},
  loan_payments: {loans: ['loan_id', 'id'], accounts: ['account_id', 'id']}
};

const LDB_PREF_KEYS = [
  'gdn_owner_pin_v1', 'gdn_owner_pin_rec_v1', 'gdn_staff_perms_v1',
  'gdn_rules_v25', 'gdn_etq_prefs_v1', 'gdn_held_sales_v1', 'gdn_tut_seen_v1', 'tema'
];

const LDB_READONLY_RPCS = new Set(['current_rate', 'reporte_resumen', 'recalcular_costos', 'estado_sistema']);

const LDB_RPC_RESULT_TABLE = {
  registrar_venta: 'sales',
  registrar_cobro: 'payments',
  registrar_devolucion: 'sale_returns',
  registrar_compra: 'purchases',
  registrar_pago_compra: 'payments',
  registrar_gasto: 'expenses',
  abrir_caja: 'cash_closings',
  registrar_cierre_caja: 'cash_closings',
  crear_metodo_pago: 'payment_methods',
  ajuste_masivo2: 'inventory_adjustments',
  guardar_cotizacion: 'quotes',
  guardar_formula: 'recipes',
  crear_orden_produccion: 'production_orders',
  registrar_adelanto: 'employee_advances',
  registrar_nomina: 'payroll_runs',
  registrar_prestamo: 'loans',
  registrar_cuota_prestamo: 'loan_payments'
};

const LDB_WRITE_FK_MAP = {
  products: {category_id: 'product_categories', tax_id: 'taxes'},
  parties: {price_list_id: 'price_lists'},
  accounts: {type_id: 'account_types'},
  payments: {account_id: 'accounts', sale_id: 'sales', purchase_id: 'purchases'},
  purchase_items: {product_id: 'products', purchase_id: 'purchases'},
  purchases: {supplier_id: 'parties'},
  quote_items: {product_id: 'products', quote_id: 'quotes'},
  quotes: {customer_id: 'parties', sale_id: 'sales'},
  orders: {customer_id: 'parties', sale_id: 'sales'},
  order_items: {order_id: 'orders', product_id: 'products'},
  sale_items: {product_id: 'products', sale_id: 'sales'},
  sale_returns: {sale_id: 'sales'},
  sale_return_items: {product_id: 'products', return_id: 'sale_returns'},
  account_movements: {account_id: 'accounts'},
  expenses: {expense_type_id: 'expense_types', account_id: 'accounts'},
  recurring_expenses: {expense_type_id: 'expense_types', account_id: 'accounts'},
  inventory_movements: {product_id: 'products'},
  employee_advances: {employee_id: 'employees', discounted_run_id: 'payroll_runs'},
  payroll_items: {employee_id: 'employees', run_id: 'payroll_runs'},
  payroll_runs: {account_id: 'accounts'},
  recipes: {product_id: 'products'},
  recipe_items: {recipe_id: 'recipes', product_id: 'products'},
  production_orders: {recipe_id: 'recipes', product_id: 'products'},
  production_items: {production_id: 'production_orders', product_id: 'products'},
  sales: {customer_id: 'parties'},
  loans: {account_id: 'accounts'},
  loan_payments: {loan_id: 'loans', account_id: 'accounts'},
  cash_closings: {account_id: 'accounts'}
};

const LDB = {
  dbPromise: null,
  readyPromise: null,
  mem: {},           // { [tableName]: Array<Object> }
  seqs: {},          // { [tableName]: lastPositiveId }
  meta: {rev: 0, updatedAt: null, lastBackupAt: null, lastDriveSyncAt: null, dirtySinceBackup: 0, deviceId: null},
  sync: {epoch: '', pendingOps: [], appliedOpIds: [], remoteIdMap: {}, lastPullAt: null, stats: {pulled: 0, pushed: 0}},
  _replayCtx: null,
  _syncBarDismissed: false,
  blobUrls: {},      // temporal map for storage.upload -> getPublicUrl
  installPrompt: null,
  DB_NAME: 'gestor_emprendedores_db_v1',

  r2(n) { return Math.round((Number(n) || 0) * 100) / 100; },
  r3(n) { return Math.round((Number(n) || 0) * 1000) / 1000; },
  r4(n) { return Math.round((Number(n) || 0) * 10000) / 10000; },

  todayStr() {
    if (typeof caracasDate === 'function') return caracasDate();
    return new Date().toISOString().slice(0, 10);
  },

  toUsdLocal(amt, cur, rateOverride) {
    const r = Number(rateOverride || (typeof S !== 'undefined' ? S.rate : 1) || 1) || 1;
    return cur === 'USD' ? Number(amt || 0) : Number(amt || 0) / r;
  },

  // ---------- IndexedDB ----------
  openDB() {
    if (this.dbPromise) return this.dbPromise;
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    this.dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(this.DB_NAME, 1);
        req.onupgradeneeded = (e) => {
          const idb = e.target.result;
          if (!idb.objectStoreNames.contains('tables')) idb.createObjectStore('tables');
          if (!idb.objectStoreNames.contains('kv')) idb.createObjectStore('kv');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (e) { resolve(null); }
    });
    return this.dbPromise;
  },

  async idbPut(store, val, key) {
    const idb = await this.openDB();
    if (!idb) return;
    try {
      await new Promise((res, rej) => {
        const tx = idb.transaction(store, 'readwrite');
        tx.objectStore(store).put(val, key);
        tx.oncomplete = res;
        tx.onerror = () => rej(tx.error);
      });
    } catch (e) {}
  },

  async idbGetAllWithKeys(store) {
    const idb = await this.openDB();
    if (!idb) return {};
    try {
      return await new Promise((res, rej) => {
        const out = {};
        const tx = idb.transaction(store, 'readonly');
        const req = tx.objectStore(store).openCursor();
        req.onsuccess = (e) => {
          const cur = e.target.result;
          if (cur) { out[cur.key] = cur.value; cur.continue(); } else res(out);
        };
        req.onerror = () => rej(req.error);
      });
    } catch (e) { return {}; }
  },

  ensureReady() {
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = (async () => {
      const [tables, kv] = await Promise.all([
        this.idbGetAllWithKeys('tables'),
        this.idbGetAllWithKeys('kv')
      ]);
      this.mem = {};
      LDB_BASE_TABLES.forEach(t => {
        this.mem[t] = Array.isArray(tables[t]) ? tables[t] : [];
      });
      this.seqs = kv?.seqs || {};
      this.meta = {
        rev: 0, updatedAt: null, lastBackupAt: null, lastDriveSyncAt: null, dirtySinceBackup: 0,
        deviceId: 'dev-' + Math.random().toString(36).slice(2, 10),
        ...(kv?.meta || {})
      };
      // Sincronizar secuencias con el ID máximo existente en cada tabla
      for (const t of LDB_BASE_TABLES) {
        const maxId = (this.mem[t] || []).reduce((m, r) => Math.max(m, Number(r.id) || 0), 0);
        if (maxId > (this.seqs[t] || 0)) this.seqs[t] = maxId;
      }
      // Migración única y no destructiva: asegurar categorías predeterminadas (Producto terminado, Materia prima, Sub producto)
      if ((this.mem.settings || []).length > 0 && !this.meta.defaultCatsV48) {
        const cats = this.mem.product_categories || (this.mem.product_categories = []);
        const normC = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
        let changedCats = false;
        const defaults = [
          {name: 'Producto terminado', rx: /^productos?\s*terminados?$/, sells: true},
          {name: 'Materia prima', rx: /^materias?\s*primas?$/, sells: false},
          {name: 'Sub producto', rx: /^sub[\s-]*productos?$/, sells: false}
        ];
        defaults.forEach(def => {
          const hit = cats.find(c => c.active !== false && def.rx.test(normC(c.name)));
          if (!hit) {
            cats.push({id: this.nextId('product_categories'), name: def.name, sells_regularly: def.sells, active: true});
            changedCats = true;
          } else if (!def.sells && hit.sells_regularly !== false) {
            hit.sells_regularly = false;
            changedCats = true;
          }
        });
        this.meta.defaultCatsV48 = true;
        if (changedCats) {
          await this.idbPut('tables', cats, 'product_categories');
          await this.idbPut('kv', this.seqs, 'seqs');
        }
      }
      // Migración única y no destructiva: incluir Euro (EUR) en la lista de monedas sin alterar la moneda predeterminada actual
      if ((this.mem.settings || []).length > 0 && !this.meta.euroCurV415) {
        const currs = this.mem.currencies || (this.mem.currencies = []);
        const isBi = this.mem.settings[0]?.bimoneda !== false;
        const hasCode = (cd) => currs.some(c => String(c.code || '').toUpperCase() === cd);
        let changedCur = false;
        if (!hasCode('EUR')) {
          currs.push({id: this.nextId('currencies'), _uid: 'base_currencies_eur', code: 'EUR', name: 'Euro', symbol: '€', is_base: false, active: true});
          changedCur = true;
        }
        if (isBi && !hasCode('USD')) {
          currs.push({id: this.nextId('currencies'), _uid: 'base_currencies_usd', code: 'USD', name: 'Dólar estadounidense', symbol: '$', is_base: false, active: true});
          changedCur = true;
        }
        if (isBi && !hasCode('VES')) {
          currs.push({id: this.nextId('currencies'), _uid: 'base_currencies_ves', code: 'VES', name: 'Bolívar', symbol: 'Bs', is_base: false, active: true});
          changedCur = true;
        }
        this.meta.euroCurV415 = true;
        if (changedCur) {
          await this.idbPut('tables', currs, 'currencies');
          await this.idbPut('kv', this.seqs, 'seqs');
        }
      }
      // Migración única y no destructiva: unificar plantillas de cobro (Cordial, Estado de cuenta, Saldo vencido) y marketing
      if ((this.mem.settings || []).length > 0 && !this.meta.msgTemplatesV421) {
        const tpls = this.mem.message_templates || (this.mem.message_templates = []);
        let changedTpl = false;
        const guessCat = (t) => {
          if (t.category && ['cobro', 'marketing', 'ambos'].includes(t.category)) return t.category;
          const txt = `${t.name || ''} ${t.body || ''}`.toLowerCase();
          return /(cobro|saldo|deuda|vencid|estado de cuenta|pendiente|abono)/.test(txt) ? 'cobro' : 'marketing';
        };
        tpls.forEach(t => {
          if (!t.category) {
            t.category = guessCat(t);
            changedTpl = true;
          }
        });
        const sysDefaults = [
          {
            _uid: 'base_msg_tpl_cobro_cordial',
            system_key: 'cobro_cordial',
            category: 'cobro',
            name: 'Cordial',
            body: '¡Hola {nombre}! Te saludamos de *{negocio}* 😊\nTe escribimos con un recordatorio cordial de tu saldo pendiente por *{saldo_completo}*.\n\n{detalle_ventas}\n\n{datos_pago}\n\nCuando realices el pago, por favor envíanos el comprobante por aquí para actualizar tu cuenta. ¡Gracias por tu preferencia!'
          },
          {
            _uid: 'base_msg_tpl_cobro_estado',
            system_key: 'cobro_estado',
            category: 'cobro',
            name: 'Estado de cuenta',
            body: '*ESTADO DE CUENTA — {negocio_mayus}*\nFecha: {fecha}\nCliente: {cliente}\n\nHola {nombre}, te compartimos el detalle actualizado de tu saldo pendiente:\n\n{detalle_ventas}\n\n{datos_pago}\n\nCuando realices el pago, por favor envíanos el comprobante por aquí para actualizar tu cuenta. ¡Gracias por tu preferencia!'
          },
          {
            _uid: 'base_msg_tpl_cobro_vencida',
            system_key: 'cobro_vencida',
            category: 'cobro',
            name: 'Saldo vencido',
            body: 'Hola {nombre}, te saludamos de *{negocio}*.\nNotamos que tienes un saldo vencido pendiente de pago por *{saldo_completo}*{nota_vencido}.\n\n{detalle_ventas}\n\n{datos_pago}\n\nAgradecemos nos envíes tu comprobante apenas realices el pago o nos indiques cuándo puedes ponerte al día. ¡Muchas gracias!'
          }
        ];
        sysDefaults.forEach(def => {
          const hit = tpls.find(t => t.system_key === def.system_key || t._uid === def._uid);
          if (!hit) {
            tpls.push({id: this.nextId('message_templates'), ...def, active: true});
            changedTpl = true;
          }
        });
        this.meta.msgTemplatesV421 = true;
        if (changedTpl) {
          await this.idbPut('tables', tpls, 'message_templates');
          await this.idbPut('kv', this.seqs, 'seqs');
        }
      }
      // Cargar estado del motor Append-Only Log (epoch, cola pendiente, opIds aplicados y mapa de IDs)
      const savedSync = kv?.sync_state && typeof kv.sync_state === 'object' ? kv.sync_state : {};
      this.sync = {
        epoch: savedSync.epoch || ('ep_' + String(this.meta.deviceId || 'dev').replace(/[^a-z0-9]/gi, '') + '_' + Date.now().toString(36)),
        pendingOps: Array.isArray(savedSync.pendingOps) ? savedSync.pendingOps : [],
        appliedOpIds: Array.isArray(savedSync.appliedOpIds) ? savedSync.appliedOpIds.slice(-2000) : [],
        remoteIdMap: (savedSync.remoteIdMap && typeof savedSync.remoteIdMap === 'object') ? savedSync.remoteIdMap : {},
        lastPullAt: savedSync.lastPullAt || null,
        stats: (savedSync.stats && typeof savedSync.stats === 'object') ? savedSync.stats : {pulled: 0, pushed: 0}
      };
      // Asegurar _uid determinista en registros existentes para emparejarlos entre dispositivos sin colisiones
      for (const t of LDB_BASE_TABLES) {
        if (t === 'audit_log') continue;
        let touched = false;
        (this.mem[t] || []).forEach(r => {
          if (r && r.id != null && !r._uid) {
            r._uid = `base_${t}_${r.id}`;
            touched = true;
          }
        });
        if (touched) await this.idbPut('tables', this.mem[t], t);
      }
      // Migración única y no destructiva: recalcular costos con promedio móvil real (sin mezclar stock agotado) / FIFO
      if ((this.mem.settings || []).length > 0 && !this.meta.costAvgFifoV437) {
        await this.recalcularCostos();
        this.meta.costAvgFifoV437 = true;
      }
      await this.idbPut('kv', this.sync, 'sync_state');
      await this.idbPut('kv', this.meta, 'meta');
    })();
    return this.readyPromise;
  },

  genUid(prefix = 'u') {
    const dev = String(this.meta?.deviceId || 'dev').replace(/[^a-z0-9]/gi, '').slice(-8);
    return `${prefix}_${dev}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  },

  async saveSyncState() {
    if (this.sync.appliedOpIds.length > 2000) {
      this.sync.appliedOpIds = this.sync.appliedOpIds.slice(-2000);
    }
    await this.idbPut('kv', this.sync, 'sync_state');
  },

  getPendingOps() {
    return Array.isArray(this.sync?.pendingOps) ? [...this.sync.pendingOps] : [];
  },

  async markOpsFlushed(opIds) {
    const flushed = new Set((opIds || []).map(String));
    if (!flushed.size) return;
    this.sync.pendingOps = (this.sync.pendingOps || []).filter(o => !flushed.has(String(o.opId)));
    this.sync.stats = this.sync.stats || {pulled: 0, pushed: 0};
    this.sync.stats.pushed = Number(this.sync.stats.pushed || 0) + flushed.size;
    this.meta.dirtySinceBackup = this.sync.pendingOps.length;
    await this.saveSyncState();
    await this.idbPut('kv', this.meta, 'meta');
    this.paintBar();
  },

  getRowUid(table, id) {
    if (id == null || id === '') return null;
    const r = (this.mem[table] || []).find(x => Number(x.id) === Number(id));
    if (!r) return null;
    if (!r._uid) r._uid = `base_${table}_${r.id}`;
    return r._uid;
  },

  findLocalIdByRef(table, remoteId, refs, deviceId) {
    if (remoteId == null || remoteId === '') return remoteId;
    const key = `${table}:${remoteId}`;
    const refUid = refs && refs[key];
    if (refUid) {
      const hit = (this.mem[table] || []).find(x => x && x._uid === refUid);
      if (hit) return Number(hit.id);
    }
    const devMap = deviceId && this.sync.remoteIdMap?.[deviceId]?.[table];
    if (devMap && devMap[String(remoteId)] != null) {
      return Number(devMap[String(remoteId)]);
    }
    return Number(remoteId);
  },

  recordRemoteIdMap(deviceId, table, remoteId, localId) {
    if (!deviceId || !table || remoteId == null || localId == null) return;
    if (!this.sync.remoteIdMap[deviceId]) this.sync.remoteIdMap[deviceId] = {};
    if (!this.sync.remoteIdMap[deviceId][table]) this.sync.remoteIdMap[deviceId][table] = {};
    this.sync.remoteIdMap[deviceId][table][String(remoteId)] = Number(localId);
  },

  collectRpcRefs(fnName, P) {
    const refs = {};
    const add = (table, id) => {
      if (id == null || id === '') return;
      const uid = this.getRowUid(table, id);
      if (uid) refs[`${table}:${id}`] = uid;
    };
    const p = P || {};
    if (fnName === 'registrar_venta') {
      add('sales', p.p_id); add('parties', p.p_customer_id);
      (p.p_items || []).forEach(i => add('products', i.product_id));
      (p.p_payments || []).forEach(y => add('accounts', y.account_id));
    } else if (fnName === 'anular_venta') { add('sales', p.p_id); }
    else if (fnName === 'registrar_cobro') { add('sales', p.p_sale_id); add('accounts', p.p_account_id); }
    else if (fnName === 'actualizar_pago') { add('payments', p.p_id); add('accounts', p.p_account_id); add('sales', p.p_sale_id); add('purchases', p.p_purchase_id); }
    else if (fnName === 'anular_pago') { add('payments', p.p_id); add('sales', p.p_sale_id); add('purchases', p.p_purchase_id); }
    else if (fnName === 'cobrar_ventas') { (p.p_sale_ids || []).forEach(id => add('sales', id)); add('accounts', p.p_account_id); }
    else if (fnName === 'registrar_devolucion') { add('sales', p.p_sale_id); add('accounts', p.p_account_id); (p.p_items || []).forEach(i => add('products', i.product_id)); }
    else if (fnName === 'anular_devolucion') { add('sale_returns', p.p_id); }
    else if (fnName === 'registrar_compra') { add('parties', p.p_supplier_id); (p.p_items || []).forEach(i => add('products', i.product_id)); }
    else if (fnName === 'registrar_pago_compra') { add('purchases', p.p_purchase_id); add('accounts', p.p_account_id); }
    else if (fnName === 'anular_compra') { add('purchases', p.p_id); }
    else if (fnName === 'pagar_compras') { (p.p_purchase_ids || []).forEach(id => add('purchases', id)); add('accounts', p.p_account_id); }
    else if (fnName === 'actualizar_compra') {
      add('purchases', p.p_id); add('parties', p.p_supplier_id);
      (p.p_items || []).forEach(i => add('products', i.product_id));
      (p.p_payments || []).forEach(y => add('accounts', y.account_id));
    }
    else if (fnName === 'registrar_gasto') { add('accounts', p.p_account_id); add('expense_types', p.p_type_id); }
    else if (fnName === 'actualizar_gasto') { add('expenses', p.p_id); add('accounts', p.p_account_id); add('expense_types', p.p_type_id); }
    else if (fnName === 'anular_gasto') { add('expenses', p.p_id); }
    else if (fnName === 'registrar_transferencia') { add('accounts', p.p_from_id); add('accounts', p.p_to_id); }
    else if (['registrar_ajuste_cuenta', 'registrar_movimiento_capital'].includes(fnName)) { add('accounts', p.p_account_id); }
    else if (fnName === 'abrir_caja') { (p.p_opening_details || []).forEach(d => add('accounts', d.account_id)); }
    else if (fnName === 'registrar_cierre_caja') {
      add('cash_closings', p.p_session_id);
      add('accounts', p.p_account_id);
      (p.p_details || []).forEach(d => add('accounts', d.account_id));
    }
    else if (fnName === 'anular_cierre_caja') { add('cash_closings', p.p_id); }
    else if (fnName === 'marcar_cuenta_predeterminada') { add('accounts', p.p_id); }
    else if (fnName === 'ajuste_masivo2') { (p.p_items || []).forEach(i => add('products', i.product_id)); add('accounts', p.p_account_id); add('expense_types', p.p_expense_type_id); }
    else if (fnName === 'actualizar_ajuste_inventario') { add('inventory_adjustments', p.p_id); (p.p_items || []).forEach(i => add('products', i.product_id)); add('accounts', p.p_account_id); add('expense_types', p.p_expense_type_id); }
    else if (fnName === 'anular_ajuste_inventario') { add('inventory_adjustments', p.p_id); }
    else if (fnName === 'guardar_cotizacion') { add('quotes', p.p_id); add('parties', p.p_customer_id); (p.p_items || []).forEach(i => add('products', i.product_id)); }
    else if (fnName === 'guardar_formula') { add('recipes', p.p_id); add('products', p.p_product_id); (p.p_items || []).forEach(i => add('products', i.product_id)); }
    else if (fnName === 'crear_orden_produccion') { add('recipes', p.p_recipe_id); add('products', p.p_product_id); (p.p_items || []).forEach(i => add('products', i.product_id)); }
    else if (fnName === 'actualizar_orden_produccion') { add('production_orders', p.p_id); (p.p_items || []).forEach(i => add('products', i.product_id)); }
    else if (['finalizar_produccion', 'anular_produccion'].includes(fnName)) { add('production_orders', p.p_id); }
    else if (fnName === 'registrar_adelanto') { add('employees', p.p_employee_id); add('accounts', p.p_account_id); }
    else if (fnName === 'actualizar_adelanto') { add('employee_advances', p.p_id); add('employees', p.p_employee_id); add('accounts', p.p_account_id); }
    else if (fnName === 'anular_adelanto') { add('employee_advances', p.p_id); }
    else if (fnName === 'registrar_nomina') {
      add('accounts', p.p_account_id);
      (p.p_items || []).forEach(i => { add('employees', i.employee_id); (i.advance_ids || []).forEach(aid => add('employee_advances', aid)); });
    }
    else if (fnName === 'actualizar_nomina') {
      add('payroll_runs', p.p_id);
      add('accounts', p.p_account_id);
      (p.p_items || []).forEach(i => { add('employees', i.employee_id); (i.advance_ids || []).forEach(aid => add('employee_advances', aid)); });
    }
    else if (fnName === 'anular_nomina') { add('payroll_runs', p.p_id); }
    else if (fnName === 'guardar_apertura_negocio') {
      (p.p_cuentas || []).forEach(c => add('accounts', c.id));
      (p.p_inventario || []).forEach(inv => add('products', inv.product_id));
      (p.p_por_cobrar || p.p_cxc || []).forEach(x => { add('parties', x.customer_id); add('parties', x.party_id); });
      (p.p_por_pagar || p.p_cxp || []).forEach(x => { add('parties', x.supplier_id); add('parties', x.party_id); });
    }
    else if (fnName === 'registrar_prestamo') { add('accounts', p.p_account_id); }
    else if (fnName === 'registrar_cuota_prestamo') { add('loans', p.p_loan_id); add('accounts', p.p_account_id); }
    else if (fnName === 'anular_cuota_prestamo') { add('loan_payments', p.p_id); }
    else if (['anular_prestamo', 'eliminar_prestamo'].includes(fnName)) { add('loans', p.p_id); }
    return refs;
  },

  remapRpcParams(fnName, rawParams, refs, deviceId) {
    const p = JSON.parse(JSON.stringify(rawParams || {}));
    const mapId = (table, val) => (val == null || val === '') ? val : this.findLocalIdByRef(table, val, refs, deviceId);
    if (fnName === 'registrar_venta') {
      if (p.p_id != null) p.p_id = mapId('sales', p.p_id);
      if (p.p_customer_id != null) p.p_customer_id = mapId('parties', p.p_customer_id);
      (p.p_items || []).forEach(i => { if (i.product_id != null) i.product_id = mapId('products', i.product_id); });
      (p.p_payments || []).forEach(y => { if (y.account_id != null) y.account_id = mapId('accounts', y.account_id); });
    } else if (fnName === 'anular_venta') { p.p_id = mapId('sales', p.p_id); }
    else if (fnName === 'registrar_cobro') { p.p_sale_id = mapId('sales', p.p_sale_id); p.p_account_id = mapId('accounts', p.p_account_id); }
    else if (fnName === 'actualizar_pago') {
      p.p_id = mapId('payments', p.p_id);
      if (p.p_account_id != null) p.p_account_id = mapId('accounts', p.p_account_id);
      if (p.p_sale_id != null) p.p_sale_id = mapId('sales', p.p_sale_id);
      if (p.p_purchase_id != null) p.p_purchase_id = mapId('purchases', p.p_purchase_id);
    }
    else if (fnName === 'anular_pago') {
      p.p_id = mapId('payments', p.p_id);
      if (p.p_sale_id != null) p.p_sale_id = mapId('sales', p.p_sale_id);
      if (p.p_purchase_id != null) p.p_purchase_id = mapId('purchases', p.p_purchase_id);
    }
    else if (fnName === 'cobrar_ventas') { p.p_sale_ids = (p.p_sale_ids || []).map(id => mapId('sales', id)); p.p_account_id = mapId('accounts', p.p_account_id); }
    else if (fnName === 'registrar_devolucion') {
      p.p_sale_id = mapId('sales', p.p_sale_id);
      if (p.p_account_id != null) p.p_account_id = mapId('accounts', p.p_account_id);
      (p.p_items || []).forEach(i => { if (i.product_id != null) i.product_id = mapId('products', i.product_id); });
    }
    else if (fnName === 'anular_devolucion') { p.p_id = mapId('sale_returns', p.p_id); }
    else if (fnName === 'registrar_compra') {
      if (p.p_supplier_id != null) p.p_supplier_id = mapId('parties', p.p_supplier_id);
      (p.p_items || []).forEach(i => { if (i.product_id != null) i.product_id = mapId('products', i.product_id); });
    }
    else if (fnName === 'registrar_pago_compra') { p.p_purchase_id = mapId('purchases', p.p_purchase_id); p.p_account_id = mapId('accounts', p.p_account_id); }
    else if (fnName === 'anular_compra') { p.p_id = mapId('purchases', p.p_id); }
    else if (fnName === 'pagar_compras') { p.p_purchase_ids = (p.p_purchase_ids || []).map(id => mapId('purchases', id)); p.p_account_id = mapId('accounts', p.p_account_id); }
    else if (fnName === 'actualizar_compra') {
      p.p_id = mapId('purchases', p.p_id);
      if (p.p_supplier_id != null) p.p_supplier_id = mapId('parties', p.p_supplier_id);
      (p.p_items || []).forEach(i => { if (i.product_id != null) i.product_id = mapId('products', i.product_id); });
      (p.p_payments || []).forEach(y => { if (y.account_id != null) y.account_id = mapId('accounts', y.account_id); });
    }
    else if (fnName === 'registrar_gasto') { p.p_account_id = mapId('accounts', p.p_account_id); if (p.p_type_id != null) p.p_type_id = mapId('expense_types', p.p_type_id); }
    else if (fnName === 'actualizar_gasto') {
      p.p_id = mapId('expenses', p.p_id);
      if (p.p_account_id != null) p.p_account_id = mapId('accounts', p.p_account_id);
      if (p.p_type_id != null) p.p_type_id = mapId('expense_types', p.p_type_id);
    }
    else if (fnName === 'anular_gasto') { p.p_id = mapId('expenses', p.p_id); }
    else if (fnName === 'registrar_transferencia') { p.p_from_id = mapId('accounts', p.p_from_id); p.p_to_id = mapId('accounts', p.p_to_id); }
    else if (['registrar_ajuste_cuenta', 'registrar_movimiento_capital'].includes(fnName)) { p.p_account_id = mapId('accounts', p.p_account_id); }
    else if (fnName === 'abrir_caja') {
      (p.p_opening_details || []).forEach(d => { if (d.account_id != null) d.account_id = mapId('accounts', d.account_id); });
    }
    else if (fnName === 'registrar_cierre_caja') {
      if (p.p_session_id != null) p.p_session_id = mapId('cash_closings', p.p_session_id);
      if (p.p_account_id != null) p.p_account_id = mapId('accounts', p.p_account_id);
      (p.p_details || []).forEach(d => { if (d.account_id != null) d.account_id = mapId('accounts', d.account_id); });
    }
    else if (fnName === 'anular_cierre_caja') { p.p_id = mapId('cash_closings', p.p_id); }
    else if (fnName === 'marcar_cuenta_predeterminada') { p.p_id = mapId('accounts', p.p_id); }
    else if (fnName === 'ajuste_masivo2') {
      (p.p_items || []).forEach(i => { if (i.product_id != null) i.product_id = mapId('products', i.product_id); });
      if (p.p_account_id != null) p.p_account_id = mapId('accounts', p.p_account_id);
      if (p.p_expense_type_id != null) p.p_expense_type_id = mapId('expense_types', p.p_expense_type_id);
    }
    else if (fnName === 'actualizar_ajuste_inventario') {
      p.p_id = mapId('inventory_adjustments', p.p_id);
      (p.p_items || []).forEach(i => { if (i.product_id != null) i.product_id = mapId('products', i.product_id); });
      if (p.p_account_id != null) p.p_account_id = mapId('accounts', p.p_account_id);
      if (p.p_expense_type_id != null) p.p_expense_type_id = mapId('expense_types', p.p_expense_type_id);
    }
    else if (fnName === 'anular_ajuste_inventario') {
      p.p_id = mapId('inventory_adjustments', p.p_id);
    }
    else if (fnName === 'guardar_cotizacion') {
      if (p.p_id != null) p.p_id = mapId('quotes', p.p_id);
      if (p.p_customer_id != null) p.p_customer_id = mapId('parties', p.p_customer_id);
      (p.p_items || []).forEach(i => { if (i.product_id != null) i.product_id = mapId('products', i.product_id); });
    }
    else if (fnName === 'guardar_formula') {
      if (p.p_id != null) p.p_id = mapId('recipes', p.p_id);
      if (p.p_product_id != null) p.p_product_id = mapId('products', p.p_product_id);
      (p.p_items || []).forEach(i => { if (i.product_id != null) i.product_id = mapId('products', i.product_id); });
    }
    else if (fnName === 'crear_orden_produccion') {
      if (p.p_recipe_id != null) p.p_recipe_id = mapId('recipes', p.p_recipe_id);
      if (p.p_product_id != null) p.p_product_id = mapId('products', p.p_product_id);
      (p.p_items || []).forEach(i => { if (i.product_id != null) i.product_id = mapId('products', i.product_id); });
    }
    else if (fnName === 'actualizar_orden_produccion') {
      p.p_id = mapId('production_orders', p.p_id);
      (p.p_items || []).forEach(i => { if (i.product_id != null) i.product_id = mapId('products', i.product_id); });
    }
    else if (['finalizar_produccion', 'anular_produccion'].includes(fnName)) { p.p_id = mapId('production_orders', p.p_id); }
    else if (fnName === 'registrar_adelanto') { p.p_employee_id = mapId('employees', p.p_employee_id); p.p_account_id = mapId('accounts', p.p_account_id); }
    else if (fnName === 'actualizar_adelanto') {
      p.p_id = mapId('employee_advances', p.p_id);
      if (p.p_employee_id != null) p.p_employee_id = mapId('employees', p.p_employee_id);
      if (p.p_account_id != null) p.p_account_id = mapId('accounts', p.p_account_id);
    }
    else if (fnName === 'anular_adelanto') { p.p_id = mapId('employee_advances', p.p_id); }
    else if (fnName === 'registrar_nomina') {
      p.p_account_id = mapId('accounts', p.p_account_id);
      (p.p_items || []).forEach(i => {
        if (i.employee_id != null) i.employee_id = mapId('employees', i.employee_id);
        if (Array.isArray(i.advance_ids)) i.advance_ids = i.advance_ids.map(aid => mapId('employee_advances', aid));
      });
    }
    else if (fnName === 'actualizar_nomina') {
      p.p_id = mapId('payroll_runs', p.p_id);
      if (p.p_account_id != null) p.p_account_id = mapId('accounts', p.p_account_id);
      (p.p_items || []).forEach(i => {
        if (i.employee_id != null) i.employee_id = mapId('employees', i.employee_id);
        if (Array.isArray(i.advance_ids)) i.advance_ids = i.advance_ids.map(aid => mapId('employee_advances', aid));
      });
    }
    else if (fnName === 'anular_nomina') { p.p_id = mapId('payroll_runs', p.p_id); }
    else if (fnName === 'guardar_apertura_negocio') {
      (p.p_cuentas || []).forEach(c => { if (c.id != null) c.id = mapId('accounts', c.id); });
      (p.p_inventario || []).forEach(inv => { if (inv.product_id != null) inv.product_id = mapId('products', inv.product_id); });
      (p.p_por_cobrar || p.p_cxc || []).forEach(x => {
        if (x.customer_id != null) x.customer_id = mapId('parties', x.customer_id);
        if (x.party_id != null) x.party_id = mapId('parties', x.party_id);
      });
      (p.p_por_pagar || p.p_cxp || []).forEach(x => {
        if (x.supplier_id != null) x.supplier_id = mapId('parties', x.supplier_id);
        if (x.party_id != null) x.party_id = mapId('parties', x.party_id);
      });
    }
    else if (fnName === 'registrar_prestamo') { if (p.p_account_id != null) p.p_account_id = mapId('accounts', p.p_account_id); }
    else if (fnName === 'registrar_cuota_prestamo') { p.p_loan_id = mapId('loans', p.p_loan_id); p.p_account_id = mapId('accounts', p.p_account_id); }
    else if (fnName === 'anular_cuota_prestamo') { p.p_id = mapId('loan_payments', p.p_id); }
    else if (['anular_prestamo', 'eliminar_prestamo'].includes(fnName)) { p.p_id = mapId('loans', p.p_id); }
    return p;
  },

  collectWriteRefs(table, payload, filters) {
    const refs = {};
    const add = (t, id) => {
      if (id == null || id === '') return;
      const uid = this.getRowUid(t, id);
      if (uid) refs[`${t}:${id}`] = uid;
    };
    const fk = LDB_WRITE_FK_MAP[table] || {};
    const arr = Array.isArray(payload) ? payload : (payload && typeof payload === 'object' ? [payload] : []);
    arr.forEach(item => {
      if (!item || typeof item !== 'object') return;
      Object.entries(fk).forEach(([col, refTable]) => {
        if (item[col] != null) add(refTable, item[col]);
      });
      if (table === 'products' && Array.isArray(item.combo_items)) {
        item.combo_items.forEach(ci => add('products', ci.product_id));
      }
      if (table === 'price_lists' && item.custom_prices && typeof item.custom_prices === 'object') {
        Object.keys(item.custom_prices).forEach(pid => add('products', pid));
      }
    });
    (filters || []).forEach(f => {
      if (f.col === 'id' && f.val != null) add(table, f.val);
      else if (fk[f.col] && f.val != null) add(fk[f.col], f.val);
    });
    return refs;
  },

  remapWritePayload(table, rawPayload, refs, deviceId) {
    if (!rawPayload || typeof rawPayload !== 'object') return rawPayload;
    const fk = LDB_WRITE_FK_MAP[table] || {};
    const remapObj = (src) => {
      const o = JSON.parse(JSON.stringify(src));
      Object.entries(fk).forEach(([col, refTable]) => {
        if (o[col] != null && o[col] !== '') o[col] = this.findLocalIdByRef(refTable, o[col], refs, deviceId);
      });
      if (table === 'products' && Array.isArray(o.combo_items)) {
        o.combo_items = o.combo_items.map(ci => ({...ci, product_id: this.findLocalIdByRef('products', ci.product_id, refs, deviceId)}));
      }
      if (table === 'price_lists' && o.custom_prices && typeof o.custom_prices === 'object') {
        const nextCp = {};
        Object.entries(o.custom_prices).forEach(([pid, val]) => {
          const localPid = this.findLocalIdByRef('products', pid, refs, deviceId);
          nextCp[String(localPid)] = val;
        });
        o.custom_prices = nextCp;
      }
      return o;
    };
    return Array.isArray(rawPayload) ? rawPayload.map(remapObj) : remapObj(rawPayload);
  },

  extractRpcCreatedId(fnName, data) {
    if (data == null) return null;
    if (typeof data === 'number') return data;
    if (typeof data === 'object') {
      if (fnName === 'registrar_cuota_prestamo' && data.payment_id != null) return Number(data.payment_id);
      if (fnName === 'ajuste_masivo2' && data.adjustment_id != null) return Number(data.adjustment_id);
      if (data.id != null) return Number(data.id);
    }
    return null;
  },

  async applyRemoteOp(op) {
    await this.ensureReady();
    if (!op || !op.opId) return {applied: false, reason: 'invalid'};
    if ((this.sync.appliedOpIds || []).includes(op.opId)) return {applied: false, reason: 'duplicate'};
    if (op.epoch && this.sync.epoch && op.epoch !== this.sync.epoch) return {applied: false, reason: 'epoch_mismatch'};

    this._replayCtx = op;
    try {
      if (op.kind === 'rpc') {
        if (op.created && op.created[0]) {
          const c0 = op.created[0];
          const exists = (this.mem[c0.table] || []).find(x => x && x._uid === c0.uid);
          if (exists) {
            this.recordRemoteIdMap(op.deviceId, c0.table, c0.id, exists.id);
            this.sync.appliedOpIds.push(op.opId);
            await this.saveSyncState();
            return {applied: false, reason: 'uid_exists'};
          }
        }
        const remappedP = this.remapRpcParams(op.fn, op.params, op.refs, op.deviceId);
        const res = await this._execRpcCore(op.fn, remappedP, {
          now: op.at || new Date().toISOString(),
          today: op.origDate || this.todayStr(),
          rate: op.origRate || 1
        });
        if (res && res.error) {
          return {applied: false, error: res.error?.message || String(res.error)};
        }
        if (res && !res.error && op.created && op.created[0]) {
          const c0 = op.created[0];
          const localId = this.extractRpcCreatedId(op.fn, res.data);
          if (localId != null) {
            const row = (this.mem[c0.table] || []).find(x => Number(x.id) === Number(localId));
            if (row) {
              row._uid = c0.uid;
              await this.saveTable(c0.table, this.mem[c0.table], false);
            }
            this.recordRemoteIdMap(op.deviceId, c0.table, c0.id, localId);
          }
        }
      } else if (op.kind === 'write') {
        const remappedPayload = this.remapWritePayload(op.table, op.payload, op.refs, op.deviceId);
        const remappedFilters = (op.filters || []).map(f => {
          const fk = LDB_WRITE_FK_MAP[op.table] || {};
          if (f.col === 'id' && f.val != null) return {...f, val: this.findLocalIdByRef(op.table, f.val, op.refs, op.deviceId)};
          if (fk[f.col] && f.val != null) return {...f, val: this.findLocalIdByRef(fk[f.col], f.val, op.refs, op.deviceId)};
          return f;
        });
        const spec = {
          table: op.table,
          op: op.op,
          payload: remappedPayload,
          filters: remappedFilters,
          _targetUids: Array.isArray(op.targetUids) && op.targetUids.length ? op.targetUids : null,
          _createdMeta: Array.isArray(op.created) ? op.created : null,
          _remoteDeviceId: op.deviceId
        };
        const wres = await this._execWriteCore(spec, {now: op.at || new Date().toISOString()});
        if (wres && wres.error) {
          return {applied: false, error: wres.error?.message || String(wres.error)};
        }
      }
      this.sync.appliedOpIds.push(op.opId);
      this.sync.stats = this.sync.stats || {pulled: 0, pushed: 0};
      this.sync.stats.pulled = Number(this.sync.stats.pulled || 0) + 1;
      this.sync.lastPullAt = new Date().toISOString();
      await this.saveSyncState();
      return {applied: true};
    } catch (err) {
      console.error('Error aplicando operación remota:', op.opId, err);
      return {applied: false, error: err?.message || String(err)};
    } finally {
      this._replayCtx = null;
    }
  },

  async applyRemoteBatch(ops) {
    let applied = 0, skipped = 0, errors = 0;
    const errorMsgs = [];
    const sorted = [...(ops || [])].sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
    for (const op of sorted) {
      const r = await this.applyRemoteOp(op);
      if (r.applied) applied++;
      else if (r.error) {
        errors++;
        if (errorMsgs.length < 5) errorMsgs.push(`${op.fn || op.table || 'op'}: ${r.error}`);
      } else skipped++;
    }
    if (applied > 0) {
      await this.recalcularCostos();
      this.meta.dirtySinceBackup = this.sync.pendingOps.length;
      await this.idbPut('kv', this.meta, 'meta');
    }
    return {applied, skipped, errors, errorMsgs};
  },

  nextId(table) {
    const cur = Number(this.seqs[table] || 0) + 1;
    this.seqs[table] = cur;
    return cur;
  },

  async saveTable(name, rows, bumpRev = true) {
    this.mem[name] = Array.isArray(rows) ? rows : [];
    await this.idbPut('tables', this.mem[name], name);
    await this.idbPut('kv', this.seqs, 'seqs');
    if (bumpRev && name !== 'audit_log') {
      this.meta.rev = (Number(this.meta.rev) || 0) + 1;
      this.meta.updatedAt = new Date().toISOString();
      if (!this._replayCtx) {
        this.meta.dirtySinceBackup = Math.max((Number(this.meta.dirtySinceBackup) || 0) + 1, (this.sync?.pendingOps?.length || 0));
      }
      await this.idbPut('kv', this.meta, 'meta');
      if (!this._replayCtx && typeof this.onDirty === 'function') this.onDirty();
    }
  },

  async addAudit(action, tableName, rowId, oldData = null, newData = null) {
    const logs = this.mem.audit_log || [];
    const user = this.mem.settings?.[0]?.owner_name || (typeof S !== 'undefined' && S.userName) || 'Dueño';
    logs.unshift({
      id: this.nextId('audit_log'),
      at: new Date().toISOString(),
      user_name: user,
      action,
      table_name: tableName,
      row_id: rowId,
      old_data: oldData,
      new_data: newData
    });
    if (logs.length > 400) logs.length = 400;
    await this.saveTable('audit_log', logs, false);
  },


  // Cuenta todos los registros de ejemplo activos (marca is_demo o nombre con "(Ejemplo)")
  getDemoStats() {
    const isDemoNm = (n) => /\(ejemplo\)/i.test(String(n || ''));
    const isDemo = (r, nmField = 'name') => !!(r && (r.is_demo === true || (nmField && isDemoNm(r[nmField]))));
    const productos = (this.mem.products || []).filter(r => r.active !== false && isDemo(r, 'name')).length;
    const contactos = (this.mem.parties || []).filter(r => r.active !== false && isDemo(r, 'name')).length;
    const formulas = (this.mem.recipes || []).filter(r => r.active !== false && isDemo(r, 'name')).length;
    const producciones = (this.mem.production_orders || []).filter(r => isDemo(r, 'notes')).length;
    const ventas = (this.mem.sales || []).filter(r => isDemo(r, 'notes')).length;
    const compras = (this.mem.purchases || []).filter(r => isDemo(r, 'notes')).length;
    const gastos = (this.mem.expenses || []).filter(r => isDemo(r, 'description')).length + (this.mem.recurring_expenses || []).filter(r => r.active !== false && isDemo(r, 'name')).length;
    const cotizaciones = (this.mem.quotes || []).filter(r => isDemo(r, 'notes')).length;
    const pedidos = (this.mem.orders || []).filter(r => isDemo(r, 'notes')).length;
    const empleados = (this.mem.employees || []).filter(r => r.active !== false && isDemo(r, 'name')).length;
    const prestamos = (this.mem.loans || []).filter(r => r.status !== 'anulado' && isDemo(r, 'lender_name')).length;
    const movs = (this.mem.account_movements || []).filter(r => r.is_demo === true).length + (this.mem.inventory_movements || []).filter(r => r.is_demo === true).length;
    const total = productos + contactos + formulas + producciones + ventas + compras + gastos + cotizaciones + pedidos + empleados + prestamos + (movs > 0 ? 1 : 0);
    return {productos, contactos, formulas, producciones, ventas, compras, gastos, cotizaciones, pedidos, empleados, prestamos, total};
  },

  isInitialized() {
    return !!(this.mem.settings && this.mem.settings[0] && this.mem.settings[0].onboarding_done);
  },

  // ---------- Seed inicial limpio (para nuevos emprendedores o tras reiniciar todo) ----------
  async seedDefaults(opts = {}) {
    await this.ensureReady();
    const now = new Date().toISOString();
    const today = this.todayStr();
    const bimoneda = opts.bimoneda !== false;
    const baseCur = opts.baseCurrency || 'USD';
    const rate = bimoneda ? Math.max(1, Number(opts.rate || 0) || 40) : 1;
    const mods = opts.modules || {
      inventory: true, purchases: true, production: false, planning: false,
      quotes: true, marketing: true, payroll: false, catalog: true
    };
    const bizName = (opts.businessName || 'Mi negocio').trim();
    const ownerName = (opts.ownerName || 'Emprendedor').trim();
    const phone = (opts.phone || '').trim() || null;

    // Limpiar todas las tablas y secuencias
    for (const t of LDB_BASE_TABLES) { this.mem[t] = []; this.seqs[t] = 0; }

    this.mem.settings = [{
      id: 1,
      business_name: bizName,
      owner_name: ownerName,
      business_rif: null,
      business_phone: phone,
      business_email: null,
      business_address: null,
      rate_mode: bimoneda ? (opts.rateMode || 'auto') : 'manual',
      rate_weekend_policy: 'friday',
      rate_weekend_override: null,
      bimoneda,
      base_currency: baseCur,
      currency_symbol: opts.baseCurrencySymbol || '$',
      currency_display: 'prefix',
      business_profile: opts.profile || 'tienda',
      modules_config: mods,
      enable_product_photos: true,
      enable_planning: !!mods.planning,
      enable_payroll: !!mods.payroll,
      cost_method: 'avg',
      ticket_style: 'moderno',
      ticket_color: '#0b7285',
      ticket_paper: '58mm',
      ticket_header: null,
      ticket_footer: '¡Gracias por tu compra!',
      ticket_show_logo: true,
      ticket_show_info: true,
      ticket_show_customer: true,
      ticket_show_payments: true,
      ticket_show_rate: bimoneda,
      ticket_show_bs: bimoneda,
      ticket_config: {currency_mode: bimoneda ? 'both' : 'usd'},
      apertura_completada: !opts.showApertura,
      fecha_apertura: today,
      capital_inicial_usd: 0,
      monthly_sales_goal_usd: 0,
      min_margin_percent: 30,
      default_credit_days: 7,
      default_doc_type: 'nota_entrega',
      max_discount_percent: 0,
      block_negative_stock: false,
      allow_seller_price_edit: true,
      onboarding_done: true,
      updated_at: now
    }];

    this.mem.profiles = [{
      id: 1, full_name: ownerName, role: 'admin', active: true, created_at: now
    }];

    const baseCodeUp = String(baseCur || 'USD').toUpperCase();
    this.mem.currencies = bimoneda
      ? [
          {id: 1, code: 'USD', name: 'Dólar estadounidense', symbol: '$', is_base: baseCodeUp === 'USD', active: true},
          {id: 2, code: 'EUR', name: 'Euro', symbol: '€', is_base: baseCodeUp === 'EUR', active: true},
          {id: 3, code: 'VES', name: 'Bolívar', symbol: 'Bs', is_base: false, active: true},
          ...(!['USD', 'EUR', 'VES'].includes(baseCodeUp) ? [{id: 4, code: baseCodeUp, name: opts.baseCurrencyName || baseCodeUp, symbol: opts.baseCurrencySymbol || '$', is_base: true, active: true}] : [])
        ]
      : [
          {id: 1, code: baseCodeUp, name: opts.baseCurrencyName || baseCodeUp, symbol: opts.baseCurrencySymbol || '$', is_base: true, active: true},
          ...(baseCodeUp !== 'EUR' ? [{id: 2, code: 'EUR', name: 'Euro', symbol: '€', is_base: false, active: true}] : [{id: 2, code: 'USD', name: 'Dólar estadounidense', symbol: '$', is_base: false, active: true}])
        ];

    this.mem.exchange_rates = [{
      id: 1, currency: baseCodeUp, rate, rate_date: today, source: bimoneda ? (opts.rateSource || 'manual') : 'fixed', created_at: now
    }];

    this.mem.units = [
      {id: 1, name: 'Unidad', symbol: 'und', kind: 'unidad', factor_to_base: 1, active: true},
      {id: 2, name: 'Kilogramo', symbol: 'kg', kind: 'masa', factor_to_base: 1000, active: true},
      {id: 3, name: 'Gramo', symbol: 'g', kind: 'masa', factor_to_base: 1, active: true},
      {id: 4, name: 'Litro', symbol: 'L', kind: 'volumen', factor_to_base: 1000, active: true},
      {id: 5, name: 'Mililitro', symbol: 'ml', kind: 'volumen', factor_to_base: 1, active: true},
      {id: 6, name: 'Paquete', symbol: 'paq', kind: 'unidad', factor_to_base: 1, active: true}
    ];

    this.mem.taxes = [
      {id: 1, name: 'Exento', percent: 0, is_default: true, active: true},
      {id: 2, name: 'IVA 16%', percent: 16, is_default: false, active: true}
    ];

    this.mem.account_types = [
      {id: 1, name: 'Efectivo', active: true},
      {id: 2, name: 'Banco', active: true},
      {id: 3, name: 'Billetera digital', active: true}
    ];

    this.mem.payment_methods = [
      {id: 1, code: 'efectivo', name: 'Efectivo', active: true},
      {id: 2, code: 'pago_movil', name: 'Pago móvil', active: true},
      {id: 3, code: 'transferencia', name: 'Transferencia', active: true},
      {id: 4, code: 'zelle', name: 'Zelle', active: true},
      {id: 5, code: 'punto', name: 'Punto de venta', active: true},
      {id: 6, code: 'otro', name: 'Otro', active: true}
    ];

    this.mem.accounts = bimoneda
      ? [
          {id: 1, name: 'Caja USD', type_id: 1, currency: 'USD', opening_balance: 0, methods: ['efectivo'], is_default: true, payment_details: null, active: true},
          {id: 2, name: 'Banco / Pago Móvil (Bs)', type_id: 2, currency: 'VES', opening_balance: 0, methods: ['pago_movil', 'transferencia', 'punto'], is_default: false, payment_details: null, active: true},
          {id: 3, name: 'Zelle / Digital USD', type_id: 3, currency: 'USD', opening_balance: 0, methods: ['zelle', 'transferencia'], is_default: false, payment_details: null, active: true}
        ]
      : [
          {id: 1, name: 'Caja Efectivo', type_id: 1, currency: 'USD', opening_balance: 0, methods: ['efectivo'], is_default: true, payment_details: null, active: true},
          {id: 2, name: 'Cuenta Bancaria', type_id: 2, currency: 'USD', opening_balance: 0, methods: ['transferencia', 'punto'], is_default: false, payment_details: null, active: true}
        ];

    this.mem.expense_types = [
      {id: 1, name: 'Alquiler', is_fixed: true, in_sales_cost: false, active: true},
      {id: 2, name: 'Servicios (Luz / Internet / Agua)', is_fixed: true, in_sales_cost: false, active: true},
      {id: 3, name: 'Transporte y envíos', is_fixed: false, in_sales_cost: false, active: true},
      {id: 4, name: 'Publicidad y marketing', is_fixed: false, in_sales_cost: false, active: true},
      {id: 5, name: 'Insumos y papelería', is_fixed: false, in_sales_cost: false, active: true},
      {id: 6, name: 'Pérdida de inventario', is_fixed: false, in_sales_cost: false, active: true},
      {id: 7, name: 'Delivery (costo de venta)', is_fixed: false, in_sales_cost: true, active: true}
    ];

    this.mem.product_categories = opts.profile === 'servicios'
      ? [
          {id: 1, name: 'Producto terminado', sells_regularly: true, active: true},
          {id: 2, name: 'Materia prima', sells_regularly: false, active: true},
          {id: 3, name: 'Sub producto', sells_regularly: false, active: true},
          {id: 4, name: 'Servicios', sells_regularly: true, active: true}
        ]
      : [
          {id: 1, name: 'Producto terminado', sells_regularly: true, active: true},
          {id: 2, name: 'Materia prima', sells_regularly: false, active: true},
          {id: 3, name: 'Sub producto', sells_regularly: false, active: true}
        ];
    this.meta.defaultCatsV48 = true;

    this.mem.price_lists = [
      {id: 1, name: 'Mayorista', mode: 'percent', adjust_percent: -10, custom_prices: {}, active: true}
    ];

    this.mem.message_templates = [
      {id: 1, _uid: 'base_msg_tpl_cobro_cordial', system_key: 'cobro_cordial', category: 'cobro', name: 'Cordial', body: '¡Hola {nombre}! Te saludamos de *{negocio}* 😊\nTe escribimos con un recordatorio cordial de tu saldo pendiente por *{saldo_completo}*.\n\n{detalle_ventas}\n\n{datos_pago}\n\nCuando realices el pago, por favor envíanos el comprobante por aquí para actualizar tu cuenta. ¡Gracias por tu preferencia!', active: true},
      {id: 2, _uid: 'base_msg_tpl_cobro_estado', system_key: 'cobro_estado', category: 'cobro', name: 'Estado de cuenta', body: '*ESTADO DE CUENTA — {negocio_mayus}*\nFecha: {fecha}\nCliente: {cliente}\n\nHola {nombre}, te compartimos el detalle actualizado de tu saldo pendiente:\n\n{detalle_ventas}\n\n{datos_pago}\n\nCuando realices el pago, por favor envíanos el comprobante por aquí para actualizar tu cuenta. ¡Gracias por tu preferencia!', active: true},
      {id: 3, _uid: 'base_msg_tpl_cobro_vencida', system_key: 'cobro_vencida', category: 'cobro', name: 'Saldo vencido', body: 'Hola {nombre}, te saludamos de *{negocio}*.\nNotamos que tienes un saldo vencido pendiente de pago por *{saldo_completo}*{nota_vencido}.\n\n{detalle_ventas}\n\n{datos_pago}\n\nAgradecemos nos envíes tu comprobante apenas realices el pago o nos indiques cuándo puedes ponerte al día. ¡Muchas gracias!', active: true},
      {id: 4, category: 'marketing', name: 'Seguimiento / Reactivación', body: 'Hola {nombre}, ¡te saludamos desde *{negocio}*! Hace {dias} días de tu última visita. Tenemos novedades en {producto} para ti.', active: true},
      {id: 5, category: 'marketing', name: 'Promoción clientes VIP', body: '¡Hola {nombre}! Gracias por tu preferencia en *{negocio}*. Por ser cliente frecuente tienes atención especial esta semana en {producto}.', active: true}
    ];
    this.meta.msgTemplatesV421 = true;

    // Paquete completo de datos de ejemplo (adaptado al perfil y módulos activos; todos marcados con is_demo: true para borrado limpio)
    if (opts.loadDemo) {
      const shiftDate = (days) => {
        const d = new Date(today + 'T12:00:00');
        d.setDate(d.getDate() + days);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      };
      const shiftIso = (days, hh = '10:30:00') => {
        const d = shiftDate(days);
        return new Date(`${d}T${hh}-04:00`).toISOString();
      };
      const isSrv = opts.profile === 'servicios';
      const hasProdMod = !isSrv && (opts.profile === 'fabricante' || !!mods.production);
      const hasPurMod = !isSrv && mods.purchases !== false;
      const packsEnabled = !!mods.packs;
      const secAccId = 2;
      const secAccCur = bimoneda ? 'VES' : 'USD';
      const secAccMet = bimoneda ? 'pago_movil' : 'transferencia';

      // 1. Clientes y Proveedor de ejemplo
      this.mem.parties = [
        {id: 1, name: 'María González (Ejemplo)', rif: 'V-18500123', phone: '04141234567', email: 'maria.ejemplo@correo.com', address: 'Centro', is_customer: true, is_supplier: false, price_list_id: null, active: true, is_demo: true},
        {id: 2, name: 'Carlos Pérez (Ejemplo)', rif: 'V-20456789', phone: '04127654321', email: null, address: 'Av. Principal', is_customer: true, is_supplier: false, price_list_id: null, active: true, is_demo: true},
        {id: 3, name: 'Distribuidora Central (Ejemplo)', rif: 'J-40123456-0', phone: '04149876543', email: null, address: 'Zona Industrial', is_customer: false, is_supplier: true, price_list_id: null, active: true, is_demo: true}
      ];

      // 2. Base de caja inicial de ejemplo (aporte demo para mantener saldos positivos sin tocar opening_balance)
      let amId = 1, imId = 1, payId = 1;
      this.mem.account_movements = [
        {id: amId++, account_id: 1, amount: 220, kind: 'aporte', note: 'Capital inicial (Ejemplo)', created_at: shiftIso(-5, '08:30:00'), is_demo: true},
        ...(bimoneda
          ? [{id: amId++, account_id: 2, amount: this.r2(25 * rate), kind: 'aporte', note: 'Fondo inicial Bs (Ejemplo)', created_at: shiftIso(-5, '08:35:00'), is_demo: true}]
          : [{id: amId++, account_id: 2, amount: 50, kind: 'aporte', note: 'Fondo inicial banco (Ejemplo)', created_at: shiftIso(-5, '08:35:00'), is_demo: true}])
      ];

      // 3. Productos, materias primas, combos, fórmulas y compras según perfil
      if (isSrv) {
        this.mem.products = [
          {id: 1, sku: 'SRV-01', name: 'Servicio estándar (Ejemplo)', category_id: 4, unit: 'und', manual_cost_usd: 2, avg_cost_usd: 2, auto_cost_usd: null, sale_price_usd: 12, min_stock: 0, is_service: true, track_inventory: false, tax_id: 1, image_url: null, active: true, is_demo: true},
          {id: 2, sku: 'SRV-02', name: 'Servicio premium (Ejemplo)', category_id: 4, unit: 'und', manual_cost_usd: 5, avg_cost_usd: 5, auto_cost_usd: null, sale_price_usd: 25, min_stock: 0, is_service: true, track_inventory: false, tax_id: 1, image_url: null, active: true, is_demo: true},
          {id: 3, sku: 'SRV-03', name: 'Asesoría express (Ejemplo)', category_id: 4, unit: 'und', manual_cost_usd: 0, avg_cost_usd: 0, auto_cost_usd: null, sale_price_usd: 8, min_stock: 0, is_service: true, track_inventory: false, tax_id: 1, image_url: null, active: true, is_demo: true}
        ];
      } else if (hasProdMod) {
        this.mem.products = [
          {id: 1, sku: 'PRD-01', name: 'Desinfectante Lavanda 1L (Ejemplo)', category_id: 1, unit: 'L', manual_cost_usd: 1.01, avg_cost_usd: 1.01, auto_cost_usd: 1.01, last_cost_usd: 1.01, sale_price_usd: 2.5, min_stock: 5, is_service: false, track_inventory: true, units_per_pack: packsEnabled ? 12 : 0, pack_name: packsEnabled ? 'caja' : null, pack_price_usd: packsEnabled ? 27 : 0, tax_id: 1, image_url: null, active: true, is_demo: true},
          {id: 2, sku: 'PRD-02', name: 'Desinfectante Pino 1L (Ejemplo)', category_id: 1, unit: 'L', manual_cost_usd: 1.05, avg_cost_usd: 1.05, auto_cost_usd: 1.05, last_cost_usd: 1.05, sale_price_usd: 2.5, min_stock: 5, is_service: false, track_inventory: true, tax_id: 1, image_url: null, active: true, is_demo: true},
          {id: 3, sku: 'PRD-03', name: 'Cloro Concentrado 1L (Ejemplo)', category_id: 1, unit: 'L', manual_cost_usd: 0.75, avg_cost_usd: 0.75, auto_cost_usd: 0.75, last_cost_usd: 0.75, sale_price_usd: 1.8, min_stock: 8, is_service: false, track_inventory: true, tax_id: 1, image_url: null, active: true, is_demo: true},
          {id: 4, sku: 'MP-01', name: 'Envase plástico 1L con tapa (Ejemplo)', category_id: 2, unit: 'und', manual_cost_usd: 0.35, avg_cost_usd: 0.35, auto_cost_usd: 0.35, last_cost_usd: 0.35, sale_price_usd: 0, min_stock: 15, is_service: false, track_inventory: true, tax_id: 1, image_url: null, active: true, is_demo: true},
          {id: 5, sku: 'MP-02', name: 'Base desinfectante (Ejemplo)', category_id: 2, unit: 'L', manual_cost_usd: 2.8, avg_cost_usd: 2.8, auto_cost_usd: 2.8, last_cost_usd: 2.8, sale_price_usd: 0, min_stock: 3, is_service: false, track_inventory: true, tax_id: 1, image_url: null, active: true, is_demo: true},
          {id: 6, sku: 'MP-03', name: 'Fragancia Lavanda (Ejemplo)', category_id: 2, unit: 'ml', manual_cost_usd: 0.02, avg_cost_usd: 0.02, auto_cost_usd: 0.02, last_cost_usd: 0.02, sale_price_usd: 0, min_stock: 50, is_service: false, track_inventory: true, tax_id: 1, image_url: null, active: true, is_demo: true},
          {id: 7, sku: 'MP-04', name: 'Agua filtrada (Ejemplo)', category_id: 2, unit: 'L', manual_cost_usd: 0, avg_cost_usd: 0, auto_cost_usd: null, sale_price_usd: 0, min_stock: 0, is_service: false, track_inventory: false, tax_id: 1, image_url: null, active: true, is_demo: true},
          {id: 8, sku: 'CMB-01', name: 'Combo Hogar Limpio (Ejemplo)', category_id: 1, unit: 'und', manual_cost_usd: 1.76, avg_cost_usd: 1.76, auto_cost_usd: null, sale_price_usd: 3.9, min_stock: 0, is_service: false, track_inventory: false, is_combo: true, combo_items: [{product_id: 1, quantity: 1}, {product_id: 3, quantity: 1}], tax_id: 1, image_url: null, active: true, is_demo: true}
        ];

        // Stock inicial de productos listos + compra de materias primas
        this.mem.inventory_movements.push(
          {id: imId++, product_id: 2, movement_type: 'ajuste', quantity: 14, unit_cost_usd: 1.05, ref_type: 'apertura', ref_id: null, notes: 'Stock inicial (Ejemplo)', created_at: shiftIso(-5, '09:00:00'), is_demo: true},
          {id: imId++, product_id: 3, movement_type: 'ajuste', quantity: 18, unit_cost_usd: 0.75, ref_type: 'apertura', ref_id: null, notes: 'Stock inicial (Ejemplo)', created_at: shiftIso(-5, '09:00:00'), is_demo: true}
        );

        if (hasPurMod) {
          // Compra #1 de materias primas (total $43.50, pagado $30, debe $13.50)
          this.mem.purchases.push({
            id: 1, supplier_id: 3, purchase_date: shiftDate(-4), currency: 'USD', exchange_rate: rate,
            subtotal_usd: 43.5, tax_usd: 0, apply_iva: false, iva_percent: 0, total_usd: 43.5,
            status: 'registrada', due_date: shiftDate(5), notes: 'Compra de materias primas (Ejemplo)',
            created_at: shiftIso(-4, '09:30:00'), is_demo: true
          });
          this.mem.purchase_items.push(
            {id: 1, purchase_id: 1, product_id: 4, quantity: 30, unit_cost_usd: 0.35, is_demo: true},
            {id: 2, purchase_id: 1, product_id: 5, quantity: 10, unit_cost_usd: 2.8, is_demo: true},
            {id: 3, purchase_id: 1, product_id: 6, quantity: 250, unit_cost_usd: 0.02, is_demo: true}
          );
          this.mem.inventory_movements.push(
            {id: imId++, product_id: 4, movement_type: 'compra', quantity: 30, unit_cost_usd: 0.35, ref_type: 'purchase', ref_id: 1, notes: 'Compra (Ejemplo)', created_at: shiftIso(-4, '09:30:00'), is_demo: true},
            {id: imId++, product_id: 5, movement_type: 'compra', quantity: 10, unit_cost_usd: 2.8, ref_type: 'purchase', ref_id: 1, notes: 'Compra (Ejemplo)', created_at: shiftIso(-4, '09:30:00'), is_demo: true},
            {id: imId++, product_id: 6, movement_type: 'compra', quantity: 250, unit_cost_usd: 0.02, ref_type: 'purchase', ref_id: 1, notes: 'Compra (Ejemplo)', created_at: shiftIso(-4, '09:30:00'), is_demo: true}
          );
          this.mem.payments.push({
            id: payId++, sale_id: null, purchase_id: 1, account_id: 1, method: 'efectivo', currency: 'USD',
            amount: 30, amount_usd: 30, exchange_rate: rate, reference: 'ABONO-EJ', paid_at: shiftIso(-4, '09:35:00'),
            created_at: shiftIso(-4, '09:35:00'), is_demo: true
          });
          this.mem.account_movements.push({
            id: amId++, account_id: 1, amount: -30, kind: 'pago', note: 'Pago compra #1 (Ejemplo)', created_at: shiftIso(-4, '09:35:00'), is_demo: true
          });
        } else {
          this.mem.inventory_movements.push(
            {id: imId++, product_id: 4, movement_type: 'ajuste', quantity: 30, unit_cost_usd: 0.35, ref_type: 'apertura', ref_id: null, notes: 'Stock inicial (Ejemplo)', created_at: shiftIso(-4, '09:30:00'), is_demo: true},
            {id: imId++, product_id: 5, movement_type: 'ajuste', quantity: 10, unit_cost_usd: 2.8, ref_type: 'apertura', ref_id: null, notes: 'Stock inicial (Ejemplo)', created_at: shiftIso(-4, '09:30:00'), is_demo: true},
            {id: imId++, product_id: 6, movement_type: 'ajuste', quantity: 250, unit_cost_usd: 0.02, ref_type: 'apertura', ref_id: null, notes: 'Stock inicial (Ejemplo)', created_at: shiftIso(-4, '09:30:00'), is_demo: true}
          );
        }

        // Fórmula + Lote de producción completado (fabrica 10L de Desinfectante Lavanda)
        this.mem.recipes = [
          {id: 1, product_id: 1, name: 'Desinfectante Lavanda 10L (Ejemplo)', yield_qty: 10, notes: 'Fórmula base de ejemplo; puedes duplicarla para otras fragancias.', active: true, is_demo: true}
        ];
        this.mem.recipe_items = [
          {id: 1, recipe_id: 1, product_id: 4, quantity: 10, is_demo: true},
          {id: 2, recipe_id: 1, product_id: 5, quantity: 2, is_demo: true},
          {id: 3, recipe_id: 1, product_id: 6, quantity: 50, is_demo: true},
          {id: 4, recipe_id: 1, product_id: 7, quantity: 8, is_demo: true}
        ];
        this.mem.production_orders = [
          {id: 1, recipe_id: 1, product_id: 1, qty_produced: 10, status: 'completada', total_cost_usd: 10.1, notes: 'Lote inicial de ejemplo', produced_at: shiftIso(-3, '11:00:00'), created_at: shiftIso(-3, '11:00:00'), is_demo: true}
        ];
        this.mem.production_items = [
          {id: 1, production_id: 1, product_id: 4, planned_qty: 10, actual_qty: 10, is_demo: true},
          {id: 2, production_id: 1, product_id: 5, planned_qty: 2, actual_qty: 2, is_demo: true},
          {id: 3, production_id: 1, product_id: 6, planned_qty: 50, actual_qty: 50, is_demo: true},
          {id: 4, production_id: 1, product_id: 7, planned_qty: 8, actual_qty: 8, is_demo: true}
        ];
        this.mem.inventory_movements.push(
          {id: imId++, product_id: 4, movement_type: 'produccion_consumo', quantity: -10, unit_cost_usd: 0.35, ref_type: 'production', ref_id: 1, notes: 'Lote #1 (Ejemplo)', created_at: shiftIso(-3, '11:00:00'), is_demo: true},
          {id: imId++, product_id: 5, movement_type: 'produccion_consumo', quantity: -2, unit_cost_usd: 2.8, ref_type: 'production', ref_id: 1, notes: 'Lote #1 (Ejemplo)', created_at: shiftIso(-3, '11:00:00'), is_demo: true},
          {id: imId++, product_id: 6, movement_type: 'produccion_consumo', quantity: -50, unit_cost_usd: 0.02, ref_type: 'production', ref_id: 1, notes: 'Lote #1 (Ejemplo)', created_at: shiftIso(-3, '11:00:00'), is_demo: true},
          {id: imId++, product_id: 1, movement_type: 'produccion_entrada', quantity: 10, unit_cost_usd: 1.01, ref_type: 'production', ref_id: 1, notes: 'Lote #1 (Ejemplo)', created_at: shiftIso(-3, '11:00:00'), is_demo: true}
        );
      } else {
        // Perfil Tienda / Comercio
        this.mem.products = [
          {id: 1, sku: 'PRD-01', name: 'Producto estrella 1 (Ejemplo)', category_id: 1, unit: 'und', manual_cost_usd: 3, avg_cost_usd: 3, auto_cost_usd: 3, last_cost_usd: 3, sale_price_usd: 5.5, min_stock: 5, is_service: false, track_inventory: true, units_per_pack: packsEnabled ? 12 : 0, pack_name: packsEnabled ? 'bulto' : null, pack_price_usd: packsEnabled ? 60 : 0, tax_id: 1, image_url: null, active: true, is_demo: true},
          {id: 2, sku: 'PRD-02', name: 'Producto estrella 2 (Ejemplo)', category_id: 1, unit: 'und', manual_cost_usd: 6, avg_cost_usd: 6, auto_cost_usd: 6, last_cost_usd: 6, sale_price_usd: 10, min_stock: 3, is_service: false, track_inventory: true, tax_id: 1, image_url: null, active: true, is_demo: true},
          {id: 3, sku: 'PRD-03', name: 'Producto económico (Ejemplo)', category_id: 1, unit: 'und', manual_cost_usd: 1.2, avg_cost_usd: 1.2, auto_cost_usd: 1.2, last_cost_usd: 1.2, sale_price_usd: 2.5, min_stock: 10, is_service: false, track_inventory: true, tax_id: 1, image_url: null, active: true, is_demo: true},
          {id: 4, sku: 'CMB-01', name: 'Combo Ahorro (Ejemplo)', category_id: 1, unit: 'und', manual_cost_usd: 4.2, avg_cost_usd: 4.2, auto_cost_usd: null, sale_price_usd: 7.2, min_stock: 0, is_service: false, track_inventory: false, is_combo: true, combo_items: [{product_id: 1, quantity: 1}, {product_id: 3, quantity: 1}], tax_id: 1, image_url: null, active: true, is_demo: true}
        ];

        if (hasPurMod) {
          // Compra #1 de reposición (total $162, pagado $120, debe $42)
          this.mem.purchases.push({
            id: 1, supplier_id: 3, purchase_date: shiftDate(-4), currency: 'USD', exchange_rate: rate,
            subtotal_usd: 162, tax_usd: 0, apply_iva: false, iva_percent: 0, total_usd: 162,
            status: 'registrada', due_date: shiftDate(5), notes: 'Compra de mercancía (Ejemplo)',
            created_at: shiftIso(-4, '09:30:00'), is_demo: true
          });
          this.mem.purchase_items.push(
            {id: 1, purchase_id: 1, product_id: 1, quantity: 20, unit_cost_usd: 3, is_demo: true},
            {id: 2, purchase_id: 1, product_id: 2, quantity: 12, unit_cost_usd: 6, is_demo: true},
            {id: 3, purchase_id: 1, product_id: 3, quantity: 25, unit_cost_usd: 1.2, is_demo: true}
          );
          this.mem.inventory_movements.push(
            {id: imId++, product_id: 1, movement_type: 'compra', quantity: 20, unit_cost_usd: 3, ref_type: 'purchase', ref_id: 1, notes: 'Compra (Ejemplo)', created_at: shiftIso(-4, '09:30:00'), is_demo: true},
            {id: imId++, product_id: 2, movement_type: 'compra', quantity: 12, unit_cost_usd: 6, ref_type: 'purchase', ref_id: 1, notes: 'Compra (Ejemplo)', created_at: shiftIso(-4, '09:30:00'), is_demo: true},
            {id: imId++, product_id: 3, movement_type: 'compra', quantity: 25, unit_cost_usd: 1.2, ref_type: 'purchase', ref_id: 1, notes: 'Compra (Ejemplo)', created_at: shiftIso(-4, '09:30:00'), is_demo: true}
          );
          this.mem.payments.push({
            id: payId++, sale_id: null, purchase_id: 1, account_id: 1, method: 'efectivo', currency: 'USD',
            amount: 120, amount_usd: 120, exchange_rate: rate, reference: 'ABONO-EJ', paid_at: shiftIso(-4, '09:35:00'),
            created_at: shiftIso(-4, '09:35:00'), is_demo: true
          });
          this.mem.account_movements.push({
            id: amId++, account_id: 1, amount: -120, kind: 'pago', note: 'Pago compra #1 (Ejemplo)', created_at: shiftIso(-4, '09:35:00'), is_demo: true
          });
        } else {
          this.mem.inventory_movements.push(
            {id: imId++, product_id: 1, movement_type: 'ajuste', quantity: 20, unit_cost_usd: 3, ref_type: 'apertura', ref_id: null, notes: 'Stock inicial (Ejemplo)', created_at: shiftIso(-4, '09:30:00'), is_demo: true},
            {id: imId++, product_id: 2, movement_type: 'ajuste', quantity: 12, unit_cost_usd: 6, ref_type: 'apertura', ref_id: null, notes: 'Stock inicial (Ejemplo)', created_at: shiftIso(-4, '09:30:00'), is_demo: true},
            {id: imId++, product_id: 3, movement_type: 'ajuste', quantity: 25, unit_cost_usd: 1.2, ref_type: 'apertura', ref_id: null, notes: 'Stock inicial (Ejemplo)', created_at: shiftIso(-4, '09:30:00'), is_demo: true}
          );
        }
      }

      // 4. Ventas de ejemplo (3 ventas: 1 pagada hace 2 días, 1 a crédito vencida para probar Por Cobrar, 1 pagada hoy)
      const p1 = this.mem.products[0], p2 = this.mem.products[1], p3 = this.mem.products[2];
      const c1 = Number(p1.avg_cost_usd || 0), c2 = Number(p2.avg_cost_usd || 0), c3 = Number(p3.avg_cost_usd || 0);
      const pr1 = Number(p1.sale_price_usd || 0), pr2 = Number(p2.sale_price_usd || 0), pr3 = Number(p3.sale_price_usd || 0);
      let siId = 1;

      // Venta #1: Pagada en Caja USD hace 2 días (2x p1 + 1x p2)
      const s1Tot = this.r2(2 * pr1 + pr2);
      this.mem.sales.push({
        id: 1, customer_id: 1, sale_date: shiftDate(-2), doc_type: 'nota_entrega', iva_percent: 0,
        exchange_rate: rate, subtotal_usd: s1Tot, discount_usd: 0, tax_usd: 0, total_usd: s1Tot,
        status: 'pagada', due_date: null, notes: 'Venta de contado (Ejemplo)', created_at: shiftIso(-2, '10:15:00'), is_demo: true
      });
      this.mem.sale_items.push(
        {id: siId++, sale_id: 1, product_id: p1.id, custom_name: null, quantity: 2, unit_price_usd: pr1, unit_cost_usd: c1, tax_percent: 0, is_demo: true},
        {id: siId++, sale_id: 1, product_id: p2.id, custom_name: null, quantity: 1, unit_price_usd: pr2, unit_cost_usd: c2, tax_percent: 0, is_demo: true}
      );
      if (!isSrv) {
        this.mem.inventory_movements.push(
          {id: imId++, product_id: p1.id, movement_type: 'venta', quantity: -2, unit_cost_usd: c1, ref_type: 'sale', ref_id: 1, notes: 'Venta #1 (Ejemplo)', created_at: shiftIso(-2, '10:15:00'), is_demo: true},
          {id: imId++, product_id: p2.id, movement_type: 'venta', quantity: -1, unit_cost_usd: c2, ref_type: 'sale', ref_id: 1, notes: 'Venta #1 (Ejemplo)', created_at: shiftIso(-2, '10:15:00'), is_demo: true}
        );
      }
      this.mem.payments.push({
        id: payId++, sale_id: 1, purchase_id: null, account_id: 1, method: 'efectivo', currency: 'USD',
        amount: s1Tot, amount_usd: s1Tot, exchange_rate: rate, reference: null, paid_at: shiftIso(-2, '10:15:00'),
        created_at: shiftIso(-2, '10:15:00'), is_demo: true
      });
      this.mem.account_movements.push({
        id: amId++, account_id: 1, amount: s1Tot, kind: 'cobro', note: 'Cobro venta #1 (Ejemplo)', created_at: shiftIso(-2, '10:15:00'), is_demo: true
      });

      // Venta #2: A crédito vencida (Carlos Pérez, 2x p2 + 2x p3, abono parcial para probar Por Cobrar y WhatsApp)
      const s2Tot = this.r2(2 * pr2 + 2 * pr3);
      const s2Paid = this.r2(Math.min(s2Tot * 0.4, s2Tot - 1));
      this.mem.sales.push({
        id: 2, customer_id: 2, sale_date: shiftDate(-3), doc_type: 'nota_entrega', iva_percent: 0,
        exchange_rate: rate, subtotal_usd: s2Tot, discount_usd: 0, tax_usd: 0, total_usd: s2Tot,
        status: 'pendiente', due_date: shiftDate(-1), notes: 'Venta a crédito (Ejemplo)', created_at: shiftIso(-3, '15:20:00'), is_demo: true
      });
      this.mem.sale_items.push(
        {id: siId++, sale_id: 2, product_id: p2.id, custom_name: null, quantity: 2, unit_price_usd: pr2, unit_cost_usd: c2, tax_percent: 0, is_demo: true},
        {id: siId++, sale_id: 2, product_id: p3.id, custom_name: null, quantity: 2, unit_price_usd: pr3, unit_cost_usd: c3, tax_percent: 0, is_demo: true}
      );
      if (!isSrv) {
        this.mem.inventory_movements.push(
          {id: imId++, product_id: p2.id, movement_type: 'venta', quantity: -2, unit_cost_usd: c2, ref_type: 'sale', ref_id: 2, notes: 'Venta #2 (Ejemplo)', created_at: shiftIso(-3, '15:20:00'), is_demo: true},
          {id: imId++, product_id: p3.id, movement_type: 'venta', quantity: -2, unit_cost_usd: c3, ref_type: 'sale', ref_id: 2, notes: 'Venta #2 (Ejemplo)', created_at: shiftIso(-3, '15:20:00'), is_demo: true}
        );
      }
      if (s2Paid > 0.01) {
        this.mem.payments.push({
          id: payId++, sale_id: 2, purchase_id: null, account_id: 1, method: 'efectivo', currency: 'USD',
          amount: s2Paid, amount_usd: s2Paid, exchange_rate: rate, reference: null, paid_at: shiftIso(-3, '15:20:00'),
          created_at: shiftIso(-3, '15:20:00'), is_demo: true
        });
        this.mem.account_movements.push({
          id: amId++, account_id: 1, amount: s2Paid, kind: 'cobro', note: 'Abono venta #2 (Ejemplo)', created_at: shiftIso(-3, '15:20:00'), is_demo: true
        });
      }

      // Venta #3: Pagada HOY (en Banco Bs si bimoneda o Cuenta Bancaria si moneda única)
      const s3Tot = this.r2(3 * pr1 + pr3);
      const s3AmtOrig = secAccCur === 'VES' ? this.r2(s3Tot * rate) : s3Tot;
      this.mem.sales.push({
        id: 3, customer_id: 1, sale_date: today, doc_type: 'nota_entrega', iva_percent: 0,
        exchange_rate: rate, subtotal_usd: s3Tot, discount_usd: 0, tax_usd: 0, total_usd: s3Tot,
        status: 'pagada', due_date: null, notes: 'Venta de hoy (Ejemplo)', created_at: now, is_demo: true
      });
      this.mem.sale_items.push(
        {id: siId++, sale_id: 3, product_id: p1.id, custom_name: null, quantity: 3, unit_price_usd: pr1, unit_cost_usd: c1, tax_percent: 0, is_demo: true},
        {id: siId++, sale_id: 3, product_id: p3.id, custom_name: null, quantity: 1, unit_price_usd: pr3, unit_cost_usd: c3, tax_percent: 0, is_demo: true}
      );
      if (!isSrv) {
        this.mem.inventory_movements.push(
          {id: imId++, product_id: p1.id, movement_type: 'venta', quantity: -3, unit_cost_usd: c1, ref_type: 'sale', ref_id: 3, notes: 'Venta #3 (Ejemplo)', created_at: now, is_demo: true},
          {id: imId++, product_id: p3.id, movement_type: 'venta', quantity: -1, unit_cost_usd: c3, ref_type: 'sale', ref_id: 3, notes: 'Venta #3 (Ejemplo)', created_at: now, is_demo: true}
        );
      }
      this.mem.payments.push({
        id: payId++, sale_id: 3, purchase_id: null, account_id: secAccId, method: secAccMet, currency: secAccCur,
        amount: s3AmtOrig, amount_usd: s3Tot, exchange_rate: rate, reference: 'PM-001', paid_at: now,
        created_at: now, is_demo: true
      });
      this.mem.account_movements.push({
        id: amId++, account_id: secAccId, amount: s3AmtOrig, kind: 'cobro', note: 'Cobro venta #3 (Ejemplo)', created_at: now, is_demo: true
      });

      // 5. Gasto operativo + gasto fijo recurrente de ejemplo
      this.mem.expenses.push({
        id: 1, expense_type_id: 2, description: 'Internet y electricidad (Ejemplo)', account_id: 1,
        currency: 'USD', amount: 8, amount_usd: 8, exchange_rate: rate, expense_date: shiftDate(-1),
        status: 'registrado', created_at: shiftIso(-1, '14:00:00'), is_demo: true
      });
      this.mem.account_movements.push({
        id: amId++, account_id: 1, amount: -8, kind: 'gasto', note: 'Internet y electricidad (Ejemplo)', created_at: shiftIso(-1, '14:00:00'), is_demo: true
      });
      this.mem.recurring_expenses.push({
        id: 1, name: 'Internet del local (Ejemplo)', expense_type_id: 2, account_id: 1,
        currency: 'USD', amount: 15, due_day: 25, last_paid_ym: null, last_paid_at: null, active: true, is_demo: true
      });

      // 6. Cotización abierta (si el módulo Cotizaciones está activo)
      if (mods.quotes !== false) {
        const qTot = this.r2(4 * pr1 + 2 * pr2);
        this.mem.quotes.push({
          id: 1, customer_id: 1, quote_date: today, valid_until: shiftDate(7), doc_type: 'nota_entrega',
          iva_percent: 0, exchange_rate: rate, subtotal_usd: qTot, discount_usd: 0, tax_usd: 0, total_usd: qTot,
          status: 'abierta', notes: 'Presupuesto de prueba (Ejemplo)', created_at: now, is_demo: true
        });
        this.mem.quote_items.push(
          {id: 1, quote_id: 1, product_id: p1.id, quantity: 4, unit_price_usd: pr1, is_demo: true},
          {id: 2, quote_id: 1, product_id: p2.id, quantity: 2, unit_price_usd: pr2, is_demo: true}
        );
      }

      // 7. Módulos opcionales (solo si están activos)
      if (mods.orders) {
        const ordTot = this.r2(4 * pr1);
        const ordDep = this.r2(Math.min(5, ordTot / 2));
        this.mem.orders.push({
          id: 1, customer_id: 1, customer_name: 'María González (Ejemplo)', customer_phone: '04141234567',
          order_date: today, delivery_date: shiftDate(1), delivery_time: '15:00', status: 'preparacion',
          total_usd: ordTot, deposit_usd: ordDep, exchange_rate: rate, notes: 'Encargo para entrega mañana (Ejemplo)',
          sale_id: null, created_at: now, is_demo: true
        });
        this.mem.order_items.push({
          id: 1, order_id: 1, product_id: p1.id, name: p1.name, quantity: 4, unit_price_usd: pr1, is_demo: true
        });
      }
      if (mods.payroll) {
        this.mem.employees.push({
          id: 1, name: 'Luis Ramírez (Ejemplo)', position: 'Vendedor', phone: '04140000001',
          pay_type: 'quincenal', salary_usd: 80, hire_date: shiftDate(-30), active: true, is_demo: true
        });
      }
      if (mods.loans) {
        this.mem.loans.push({
          id: 1, kind: 'recibido', debt_currency: 'USD', lender_name: 'Banco Venezuela (Ejemplo)',
          phone: null, principal_amount: 200, paid_principal_amount: 50, paid_interest_amount: 0,
          principal_usd: 200, paid_principal_usd: 50, paid_interest_usd: 0, exchange_rate: rate,
          start_date: shiftDate(-20), next_due_date: shiftDate(10), account_id: null,
          moved_cash_on_create: false, initial_cash_amount: 0, initial_cash_currency: null,
          status: 'activo', notes: 'Crédito comercial en curso (Ejemplo)', created_at: shiftIso(-20, '10:00:00'), is_demo: true
        });
      }
    }

    // Actualizar secuencias, _uid deterministas y persistir todo en IndexedDB
    for (const t of LDB_BASE_TABLES) {
      if (t !== 'audit_log') {
        (this.mem[t] || []).forEach(r => { if (r && r.id != null && !r._uid) r._uid = `base_${t}_${r.id}`; });
      }
      const maxId = (this.mem[t] || []).reduce((m, r) => Math.max(m, Number(r.id) || 0), 0);
      this.seqs[t] = maxId;
      await this.idbPut('tables', this.mem[t], t);
    }
    this.sync = {
      epoch: this.genUid('ep'),
      pendingOps: [],
      appliedOpIds: [],
      remoteIdMap: {},
      lastPullAt: null,
      stats: {pulled: 0, pushed: 0}
    };
    this.meta.rev = 1;
    this.meta.updatedAt = now;
    this.meta.dirtySinceBackup = 0;
    await this.idbPut('kv', this.seqs, 'seqs');
    await this.idbPut('kv', this.sync, 'sync_state');
    await this.idbPut('kv', this.meta, 'meta');
  },

  // ---------- Vistas calculadas en vivo (siempre 100% consistentes) ----------
  computeView(name) {
    if (name === 'stock_actual') {
      const prods = this.mem.products || [];
      const cats = new Map((this.mem.product_categories || []).map(c => [Number(c.id), c]));
      const stockMap = {};
      (this.mem.inventory_movements || []).forEach(m => {
        const pid = Number(m.product_id);
        stockMap[pid] = (stockMap[pid] || 0) + Number(m.quantity || 0);
      });
      return prods
        .filter(p => p.active !== false && !p.is_service && !p.is_combo && p.track_inventory !== false)
        .map(p => {
          const cat = cats.get(Number(p.category_id));
          const st = this.r3(stockMap[Number(p.id)] || 0);
          const minSt = Number(p.min_stock || 0);
          const cost = Number(p.auto_cost_usd ?? p.avg_cost_usd ?? p.manual_cost_usd ?? 0);
          const isFifo = (this.mem.settings?.[0]?.cost_method || 'avg') === 'fifo';
          const valUsd = (isFifo && p.fifo_value_usd != null && st > 0)
            ? this.r2(p.fifo_value_usd)
            : this.r2(Math.max(st, 0) * cost);
          return {
            product_id: p.id,
            sku: p.sku || null,
            name: p.name,
            category_id: p.category_id || null,
            category: cat?.name || null,
            sells_regularly: cat ? cat.sells_regularly !== false : true,
            unit: p.unit || 'und',
            stock: st,
            min_stock: minSt,
            avg_cost_usd: cost,
            sale_price_usd: Number(p.sale_price_usd || 0),
            valor_usd: valUsd,
            bajo_minimo: minSt > 0 && st <= minSt,
            expiry_date: p.expiry_date || null,
            units_per_pack: Number(p.units_per_pack || 0),
            pack_name: p.pack_name || 'bulto',
            pack_price_usd: Number(p.pack_price_usd || 0)
          };
        });
    }

    if (name === 'cuentas_saldo') {
      const accs = this.mem.accounts || [];
      const types = new Map((this.mem.account_types || []).map(t => [Number(t.id), t.name]));
      const mvMap = {};
      (this.mem.account_movements || []).forEach(m => {
        const aid = Number(m.account_id);
        mvMap[aid] = (mvMap[aid] || 0) + Number(m.amount || 0);
      });
      return accs.map(a => ({
        id: a.id,
        name: a.name,
        type_id: a.type_id || null,
        type: types.get(Number(a.type_id)) || 'Cuenta',
        currency: a.currency || 'USD',
        opening_balance: Number(a.opening_balance || 0),
        balance: this.r2(Number(a.opening_balance || 0) + (mvMap[Number(a.id)] || 0)),
        methods: a.methods || ['efectivo'],
        active: a.active !== false
      }));
    }

    if (name === 'ventas_resumen') {
      const sales = this.mem.sales || [];
      const parties = new Map((this.mem.parties || []).map(p => [Number(p.id), p]));
      const payMap = {};
      (this.mem.payments || []).forEach(p => {
        if (p.sale_id != null) payMap[Number(p.sale_id)] = (payMap[Number(p.sale_id)] || 0) + Number(p.amount_usd || 0);
      });
      (this.mem.sale_returns || []).filter(r => r.status === 'activa').forEach(r => {
        const cred = Math.max(0, Number(r.total_usd || 0) - Number(r.refund_usd || 0));
        payMap[Number(r.sale_id)] = (payMap[Number(r.sale_id)] || 0) + cred;
      });
      return sales.map(s => {
        const cust = s.customer_id != null ? parties.get(Number(s.customer_id)) : null;
        return {
          id: s.id,
          customer_id: s.customer_id ?? null,
          customer: cust?.name || 'Cliente general',
          sale_date: s.sale_date,
          doc_type: s.doc_type,
          exchange_rate: Number(s.exchange_rate || 1),
          total_usd: Number(s.total_usd || 0),
          paid_usd: this.r2(payMap[Number(s.id)] || 0),
          status: s.status,
          due_date: s.due_date || null
        };
      });
    }

    if (name === 'compras_resumen') {
      const purs = this.mem.purchases || [];
      const parties = new Map((this.mem.parties || []).map(p => [Number(p.id), p]));
      const payMap = {};
      (this.mem.payments || []).forEach(p => {
        if (p.purchase_id != null) payMap[Number(p.purchase_id)] = (payMap[Number(p.purchase_id)] || 0) + Number(p.amount_usd || 0);
      });
      return purs.map(b => {
        const sup = b.supplier_id != null ? parties.get(Number(b.supplier_id)) : null;
        return {
          id: b.id,
          supplier_id: b.supplier_id ?? null,
          supplier: sup?.name || 'Sin proveedor',
          purchase_date: b.purchase_date,
          exchange_rate: Number(b.exchange_rate || 1),
          total_usd: Number(b.total_usd || 0),
          paid_usd: this.r2(payMap[Number(b.id)] || 0),
          status: b.status,
          due_date: b.due_date || null
        };
      });
    }

    if (name === 'deudas_clientes') {
      const vr = this.computeView('ventas_resumen');
      const parties = new Map((this.mem.parties || []).map(p => [Number(p.id), p]));
      const hoy = this.todayStr();
      const map = {};
      vr.filter(v => v.status === 'pendiente').forEach(v => {
        const bal = this.r2(Number(v.total_usd || 0) - Number(v.paid_usd || 0));
        if (bal <= 0.01) return;
        const key = v.customer_id == null ? 'null' : String(v.customer_id);
        const p = v.customer_id != null ? parties.get(Number(v.customer_id)) : null;
        if (!map[key]) {
          map[key] = {
            customer_id: v.customer_id ?? null,
            customer: v.customer || p?.name || 'Cliente general',
            phone: p?.phone || null,
            num_ventas: 0,
            debt_usd: 0,
            vencidas: 0,
            vencido_usd: 0,
            proxima_vence: null,
            desde: v.sale_date
          };
        }
        map[key].num_ventas++;
        map[key].debt_usd = this.r2(map[key].debt_usd + bal);
        if (v.due_date && v.due_date < hoy) {
          map[key].vencidas++;
          map[key].vencido_usd = this.r2(map[key].vencido_usd + bal);
        }
        if (v.due_date && (!map[key].proxima_vence || v.due_date < map[key].proxima_vence)) {
          map[key].proxima_vence = v.due_date;
        }
        if (v.sale_date && (!map[key].desde || v.sale_date < map[key].desde)) map[key].desde = v.sale_date;
      });
      return Object.values(map);
    }

    if (name === 'deudas_proveedores') {
      const cr = this.computeView('compras_resumen');
      const parties = new Map((this.mem.parties || []).map(p => [Number(p.id), p]));
      const hoy = this.todayStr();
      const map = {};
      cr.filter(c => c.status === 'registrada').forEach(c => {
        const bal = this.r2(Number(c.total_usd || 0) - Number(c.paid_usd || 0));
        if (bal <= 0.01) return;
        const key = c.supplier_id == null ? 'null' : String(c.supplier_id);
        const p = c.supplier_id != null ? parties.get(Number(c.supplier_id)) : null;
        if (!map[key]) {
          map[key] = {supplier_id: c.supplier_id ?? null, supplier: c.supplier || p?.name || 'Sin proveedor', phone: p?.phone || null, num_compras: 0, debt_usd: 0, vencidas: 0, vencido_usd: 0, proxima_vence: null, desde: c.purchase_date};
        }
        map[key].num_compras++;
        map[key].debt_usd = this.r2(map[key].debt_usd + bal);
        if (c.due_date && c.due_date < hoy) {
          map[key].vencidas++;
          map[key].vencido_usd = this.r2(map[key].vencido_usd + bal);
        }
        if (c.due_date && (!map[key].proxima_vence || c.due_date < map[key].proxima_vence)) {
          map[key].proxima_vence = c.due_date;
        }
        if (c.purchase_date && (!map[key].desde || c.purchase_date < map[key].desde)) map[key].desde = c.purchase_date;
      });
      return Object.values(map);
    }

    if (name === 'clientes_resumen') {
      const parties = (this.mem.parties || []).filter(p => p.is_customer);
      const sales = (this.mem.sales || []).filter(s => s.status !== 'anulada' && s.customer_id != null);
      const saleById = new Map(sales.map(s => [Number(s.id), s]));
      const prodMap = new Map((this.mem.products || []).map(p => [Number(p.id), p.name]));
      const stats = {};
      sales.forEach(s => {
        const cid = Number(s.customer_id);
        const st = stats[cid] || (stats[cid] = {n: 0, tot: 0, last: null, prods: {}});
        st.n++;
        st.tot += Number(s.total_usd || 0);
        if (s.sale_date && (!st.last || s.sale_date > st.last)) st.last = s.sale_date;
      });
      (this.mem.sale_items || []).forEach(it => {
        const s = saleById.get(Number(it.sale_id));
        if (!s) return;
        const cid = Number(s.customer_id);
        const st = stats[cid];
        if (!st) return;
        const pn = prodMap.get(Number(it.product_id));
        if (pn) st.prods[pn] = (st.prods[pn] || 0) + Number(it.quantity || 0);
      });
      return parties.map(p => {
        const st = stats[Number(p.id)];
        let fav = null, maxQ = 0;
        if (st) {
          for (const [pn, qv] of Object.entries(st.prods)) {
            if (qv > maxQ) { maxQ = qv; fav = pn; }
          }
        }
        return {
          id: p.id,
          name: p.name,
          phone: p.phone || null,
          active: p.active !== false,
          num_ventas: st ? st.n : 0,
          total_usd: st ? this.r2(st.tot) : 0,
          ultima_compra: st ? st.last : null,
          producto_favorito: fav
        };
      });
    }

    return null;
  },

  getRows(table) {
    const viewRows = this.computeView(table);
    if (viewRows !== null) return viewRows;
    return this.mem[table] || [];
  },

  // ---------- Motor de consultas PostgREST ----------
  parseSelect(str) {
    const s = String(str || '*').trim();
    const parts = [];
    let cur = '', depth = 0;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { if (cur.trim()) parts.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    if (cur.trim()) parts.push(cur.trim());
    const fields = [], rels = [];
    for (const p of parts) {
      const idx = p.indexOf('(');
      if (idx > 0 && p.endsWith(')')) {
        const head = p.slice(0, idx).trim();
        rels.push({name: head.split('!')[0].trim(), inner: head.includes('!inner'), sub: this.parseSelect(p.slice(idx + 1, -1).trim())});
      } else fields.push(p.trim());
    }
    return {fields, rels};
  },

  attachRelations(table, row, parsed) {
    const out = {...row};
    const relDefs = LDB_REL[table] || {};
    for (const r of parsed.rels) {
      const def = relDefs[r.name];
      if (!def) { out[r.name] = null; continue; }
      const [localCol, foreignCol, isMany] = def;
      const targetRows = this.getRows(r.name);
      const val = row[localCol];
      if (isMany) {
        const matches = val == null ? [] : targetRows.filter(x => String(x[foreignCol]) === String(val));
        out[r.name] = matches.map(m => this.attachRelations(r.name, m, r.sub));
      } else {
        const match = val == null ? null : targetRows.find(x => String(x[foreignCol]) === String(val)) || null;
        if (r.inner && !match) return null;
        out[r.name] = match ? this.attachRelations(r.name, match, r.sub) : null;
      }
    }
    return out;
  },

  getPathVal(obj, col) {
    if (!col.includes('.')) return obj?.[col];
    return col.split('.').reduce((acc, k) => (acc == null ? undefined : acc[k]), obj);
  },

  cmpVal(a, b) {
    if (a == null && b == null) return 0;
    if (a == null) return -1;
    if (b == null) return 1;
    if (typeof a === 'string' && typeof b === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(a) && /^\d{4}-\d{2}-\d{2}T/.test(b)) {
      const ta = Date.parse(a), tb = Date.parse(b);
      if (!isNaN(ta) && !isNaN(tb)) return ta - tb;
    }
    const na = Number(a), nb = Number(b);
    if (typeof a !== 'boolean' && typeof b !== 'boolean' && a !== '' && b !== '' && !isNaN(na) && !isNaN(nb) && !/^\d{4}-\d{2}-\d{2}/.test(String(a))) {
      return na - nb;
    }
    return String(a).localeCompare(String(b), 'es');
  },

  matchFilter(row, f) {
    const v = this.getPathVal(row, f.col);
    switch (f.op) {
      case 'eq': return v != null && f.val != null ? String(v) === String(f.val) : v === f.val;
      case 'neq': return v != null && f.val != null ? String(v) !== String(f.val) : v !== f.val;
      case 'gt': return v != null && this.cmpVal(v, f.val) > 0;
      case 'gte': return v != null && this.cmpVal(v, f.val) >= 0;
      case 'lt': return v != null && this.cmpVal(v, f.val) < 0;
      case 'lte': return v != null && this.cmpVal(v, f.val) <= 0;
      case 'is': return f.val === null ? (v === null || v === undefined) : v === f.val;
      case 'in': return Array.isArray(f.val) && f.val.some(x => String(x) === String(v));
      case 'ilike': {
        const rx = new RegExp('^' + String(f.val || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.') + '$', 'i');
        return v != null && rx.test(String(v));
      }
      case 'like': {
        const rx = new RegExp('^' + String(f.val || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.') + '$');
        return v != null && rx.test(String(v));
      }
      default: return true;
    }
  },

  execSelect(spec) {
    const base = this.getRows(spec.table);
    const parsed = this.parseSelect(spec.selectCols || '*');
    let rows = [];
    for (const raw of base) {
      const hydrated = this.attachRelations(spec.table, raw, parsed);
      if (hydrated === null) continue;
      if (spec.filters.every(f => this.matchFilter(hydrated, f))) rows.push(hydrated);
    }
    if (spec.orders.length) {
      rows.sort((a, b) => {
        for (const o of spec.orders) {
          const d = this.cmpVal(this.getPathVal(a, o.col), this.getPathVal(b, o.col));
          if (d !== 0) return o.asc ? d : -d;
        }
        return 0;
      });
    }
    if (spec.range) rows = rows.slice(spec.range[0], spec.range[1] + 1);
    else if (spec.limit != null) rows = rows.slice(0, spec.limit);

    if (spec.single) {
      if (!rows.length) return {data: null, error: {code: 'PGRST116', message: 'Registro no encontrado'}};
      return {data: JSON.parse(JSON.stringify(rows[0])), error: null};
    }
    if (spec.maybeSingle) return {data: rows[0] ? JSON.parse(JSON.stringify(rows[0])) : null, error: null};
    return {data: JSON.parse(JSON.stringify(rows)), error: null};
  },

  // ---------- Utilidades de inventario, costos y caja ----------
  getComboCost(prod) {
    if (!prod || !prod.is_combo || !Array.isArray(prod.combo_items) || !prod.combo_items.length) {
      return Number(prod?.auto_cost_usd ?? prod?.avg_cost_usd ?? prod?.manual_cost_usd ?? 0);
    }
    const prods = this.mem.products || [];
    let total = 0;
    for (const ci of prod.combo_items) {
      const cp = prods.find(x => Number(x.id) === Number(ci.product_id));
      const uc = Number(cp?.auto_cost_usd ?? cp?.avg_cost_usd ?? cp?.manual_cost_usd ?? 0);
      total += uc * Number(ci.quantity || 0);
    }
    return this.r4(total);
  },

  _buildCostReplayContext() {
    const method = (this.mem.settings?.[0]?.cost_method) || 'avg';
    const voidedPurs = new Set((this.mem.purchases || []).filter(x => x.status === 'anulada').map(x => Number(x.id)));
    const voidedProds = new Set((this.mem.production_orders || []).filter(x => x.status === 'anulada').map(x => Number(x.id)));
    const sortedMoves = [...(this.mem.inventory_movements || [])].sort(
      (a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')) || Number(a.id) - Number(b.id)
    );
    return {method, voidedPurs, voidedProds, sortedMoves};
  },

  computeProductCostState(productId, ctx = null) {
    const c = ctx || this._buildCostReplayContext();
    const pid = Number(productId);
    const pr = (this.mem.products || []).find(x => Number(x.id) === pid);
    const manualC = Number(pr?.manual_cost_usd || 0);
    const pMoves = c.sortedMoves.filter(m => {
      if (Number(m.product_id) !== pid) return false;
      if (m.ref_type === 'purchase' && m.ref_id != null && c.voidedPurs.has(Number(m.ref_id))) return false;
      if (m.ref_type === 'production' && m.ref_id != null && c.voidedProds.has(Number(m.ref_id))) return false;
      return true;
    });

    let runStock = 0;
    let runAvg = null;
    let lastC = null;
    let maxC = null;
    let hasCostedIn = false;

    // Cola FIFO (PEPS): capas más antiguas primero [{qty, cost}]
    const layers = [];
    let debtQty = 0;

    for (const m of pMoves) {
      const qv = Number(m.quantity || 0);
      if (Math.abs(qv) < 0.000001) continue;
      const hasValidCost = m.unit_cost_usd != null && m.unit_cost_usd !== '' && Number(m.unit_cost_usd) >= 0;
      const mc = hasValidCost ? Number(m.unit_cost_usd) : null;

      if (qv > 0) {
        const isPrimaryIn = ['compra', 'produccion_entrada', 'ajuste'].includes(m.movement_type) && hasValidCost;
        if (isPrimaryIn) {
          hasCostedIn = true;
          lastC = mc;
          maxC = maxC == null ? mc : Math.max(maxC, mc);
          // Promedio ponderado móvil real: si el stock estaba en 0 (o negativo), NO promedia con el inventario agotado anterior
          if (runStock <= 0.0004) {
            runAvg = mc;
          } else {
            const prevC = runAvg != null ? runAvg : mc;
            runAvg = (runStock * prevC + qv * mc) / (runStock + qv);
          }
        } else if (m.movement_type === 'devolucion' && hasValidCost) {
          if (runStock <= 0.0004) {
            if (runAvg == null || mc > 0) runAvg = mc;
          } else if (runAvg != null) {
            runAvg = (runStock * runAvg + qv * mc) / (runStock + qv);
          } else {
            runAvg = mc;
          }
        }
        runStock = this.r3(runStock + qv);

        // Actualizar capas FIFO
        const layerCost = hasValidCost ? mc : (lastC != null ? lastC : manualC);
        let rem = qv;
        if (debtQty > 0.0004) {
          const cover = Math.min(debtQty, rem);
          debtQty = this.r3(debtQty - cover);
          rem = this.r3(rem - cover);
        }
        if (rem > 0.0004) {
          if (m.movement_type === 'devolucion') layers.unshift({qty: rem, cost: layerCost});
          else layers.push({qty: rem, cost: layerCost});
        }
      } else {
        // Salida (venta, consumo de producción, merma, ajuste de salida)
        runStock = this.r3(runStock + qv);

        let need = Math.abs(qv);
        while (need > 0.0004 && layers.length) {
          const take = Math.min(layers[0].qty, need);
          layers[0].qty = this.r3(layers[0].qty - take);
          need = this.r3(need - take);
          if (layers[0].qty <= 0.0004) layers.shift();
        }
        if (need > 0.0004) debtQty = this.r3(debtQty + need);
      }
    }

    const fifoVal = this.r2(layers.reduce((s, l) => s + l.qty * l.cost, 0));
    const fifoNextCost = layers.length ? layers[0].cost : (lastC != null ? lastC : manualC);
    let autoC = manualC;
    if (hasCostedIn) {
      if (c.method === 'last') autoC = lastC;
      else if (c.method === 'max') autoC = maxC;
      else if (c.method === 'fifo') autoC = fifoNextCost;
      else autoC = runAvg != null ? runAvg : lastC;
    }
    return {
      method: c.method,
      hasCostedIn,
      autoC: hasCostedIn ? this.r4(autoC) : null,
      lastC: lastC != null ? this.r4(lastC) : null,
      fifoNextCost: this.r4(fifoNextCost),
      fifoVal,
      layers,
      runStock
    };
  },

  getOutgoingUnitCost(productId, qtyOut = 1, ctx = null) {
    const pid = Number(productId);
    const pr = (this.mem.products || []).find(x => Number(x.id) === pid);
    if (!pr) return 0;
    const method = (this.mem.settings?.[0]?.cost_method) || 'avg';
    const fallback = Number(pr.auto_cost_usd ?? pr.avg_cost_usd ?? pr.manual_cost_usd ?? 0);
    if (method !== 'fifo' || pr.is_service || pr.track_inventory === false) return fallback;

    const qNeed = Math.abs(Number(qtyOut || 0));
    if (!(qNeed > 0.000001)) return fallback;
    const st = this.computeProductCostState(pid, ctx);
    if (!st.layers.length) return st.lastC != null ? st.lastC : fallback;

    let rem = qNeed, totCost = 0;
    for (const lay of st.layers) {
      if (rem <= 0.000001) break;
      const take = Math.min(lay.qty, rem);
      totCost += take * lay.cost;
      rem -= take;
    }
    if (rem > 0.000001) {
      const remCost = st.lastC != null ? st.lastC : fallback;
      totCost += rem * remCost;
    }
    return this.r4(totCost / qNeed);
  },

  async recalcularCostos(onlyPids = null) {
    const ctx = this._buildCostReplayContext();
    const prods = this.mem.products || [];
    let filterSet = null;
    if (onlyPids != null) {
      if (onlyPids instanceof Set) filterSet = new Set([...onlyPids].map(Number).filter(Boolean));
      else if (Array.isArray(onlyPids)) filterSet = new Set(onlyPids.map(Number).filter(Boolean));
      else filterSet = new Set([Number(onlyPids)]);
      if (!filterSet.size) return;
    }
    for (const p of prods) {
      if (p.is_combo) continue;
      if (filterSet && !filterSet.has(Number(p.id))) continue;
      const st = this.computeProductCostState(p.id, ctx);
      if (!st.hasCostedIn) {
        p.auto_cost_usd = null;
        p.avg_cost_usd = Number(p.manual_cost_usd || 0);
        p.fifo_value_usd = null;
        continue;
      }
      p.auto_cost_usd = st.autoC;
      p.avg_cost_usd = st.autoC;
      p.last_cost_usd = st.lastC;
      p.fifo_value_usd = ctx.method === 'fifo' ? st.fifoVal : null;
    }
    for (const p of prods) {
      if (!p.is_combo) continue;
      const cc = this.getComboCost(p);
      p.manual_cost_usd = cc;
      p.avg_cost_usd = cc;
      p.auto_cost_usd = null;
      p.fifo_value_usd = null;
    }
    await this.saveTable('products', prods, false);
  },

  // Identifica el inventario inicial de un producto:
  // 1) Filas explícitas con ref_type === 'apertura'
  // 2) Si no existen, ajustes iniciales previos (Existencias / Importar / Ajuste masivo) anteriores a cualquier venta, compra o producción
  getInitialInvMeta(productId) {
    const pid = Number(productId);
    const moves = (this.mem.inventory_movements || [])
      .filter(m => Number(m.product_id) === pid)
      .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')) || Number(a.id) - Number(b.id));

    const apRows = moves.filter(m => m.ref_type === 'apertura');
    if (apRows.length) {
      const qty = this.r3(apRows.reduce((s, m) => s + Number(m.quantity || 0), 0));
      const cRow = apRows.find(m => m.unit_cost_usd != null && Number(m.unit_cost_usd) >= 0);
      return {
        mode: 'apertura',
        rows: apRows,
        qty: Math.max(0, qty),
        cost: cRow ? Number(cRow.unit_cost_usd) : null
      };
    }

    const opRefs = new Set(['sale', 'purchase', 'production']);
    const opMovs = new Set(['venta', 'compra', 'produccion_entrada', 'produccion_consumo', 'devolucion', 'merma']);
    const lead = [];
    for (const m of moves) {
      if (opRefs.has(m.ref_type) || opMovs.has(m.movement_type)) break;
      lead.push(m);
    }
    const leadQty = this.r3(lead.reduce((s, m) => s + Number(m.quantity || 0), 0));
    if (lead.length && leadQty > 0.0004) {
      const cRow = lead.find(m => m.unit_cost_usd != null && Number(m.unit_cost_usd) >= 0);
      return {
        mode: 'legacy',
        rows: lead,
        qty: leadQty,
        cost: cRow ? Number(cRow.unit_cost_usd) : null
      };
    }
    return {mode: 'none', rows: [], qty: 0, cost: null};
  },

  async addInvMove(productId, delta, unitCost, movementType, refType, refId, notes, recalcCost = false) {
    const pid = Number(productId);
    const prod = (this.mem.products || []).find(p => Number(p.id) === pid);
    if (prod && (prod.track_inventory === false || prod.is_service || prod.is_combo)) return;
    const moves = this.mem.inventory_movements || [];
    moves.push({
      id: this.nextId('inventory_movements'),
      product_id: pid,
      movement_type: movementType || 'ajuste',
      quantity: this.r3(delta),
      unit_cost_usd: unitCost != null ? this.r4(unitCost) : Number(prod?.avg_cost_usd ?? prod?.manual_cost_usd ?? 0),
      ref_type: refType || null,
      ref_id: refId ?? null,
      notes: notes || null,
      created_at: new Date().toISOString()
    });
    await this.saveTable('inventory_movements', moves);
    if (recalcCost) await this.recalcularCostos(pid);
  },

  async addAccMove(accountId, signedAmount, kind, note, extra = null) {
    const aid = Number(accountId);
    if (!aid) return null;
    const moves = this.mem.account_movements || [];
    const mv = {
      id: this.nextId('account_movements'),
      account_id: aid,
      kind: kind || 'ajuste',
      amount: this.r2(signedAmount),
      note: note || null,
      created_at: new Date().toISOString(),
      ...(extra && typeof extra === 'object' ? extra : {})
    };
    moves.push(mv);
    await this.saveTable('account_movements', moves);
    return mv;
  },

  // ---------- Escrituras directas (INSERT / UPDATE / DELETE) ----------
  async execWrite(spec) {
    const isReplay = !!this._replayCtx;
    const t = spec.table;
    if (isReplay || t === 'audit_log') return this._execWriteCore(spec);

    const origNow = new Date().toISOString();
    const refs = this.collectWriteRefs(t, spec.payload, spec.filters);
    let targetUids = [];
    if (spec.op === 'update' || spec.op === 'delete') {
      const curRows = this.mem[t] || [];
      targetUids = curRows
        .filter(r => (spec.filters || []).every(f => this.matchFilter(r, f)))
        .map(r => { if (!r._uid && r.id != null) r._uid = `base_${t}_${r.id}`; return r._uid; })
        .filter(Boolean);
    }
    const res = await this._execWriteCore(spec, {now: origNow});
    if (res && !res.error) {
      let created = [];
      if ((spec.op === 'insert' || spec.op === 'upsert') && res.data) {
        const list = Array.isArray(res.data) ? res.data : [res.data];
        created = list.filter(r => r && r.id != null).map(r => ({table: t, id: Number(r.id), uid: r._uid}));
      }
      const opId = this.genUid('op');
      this.sync.pendingOps.push({
        opId,
        at: origNow,
        epoch: this.sync.epoch,
        deviceId: this.meta.deviceId,
        kind: 'write',
        table: t,
        op: spec.op,
        payload: JSON.parse(JSON.stringify(spec.payload ?? null)),
        filters: JSON.parse(JSON.stringify(spec.filters || [])),
        refs,
        targetUids,
        created
      });
      this.sync.appliedOpIds.push(opId);
      await this.saveSyncState();
      if (typeof this.onDirty === 'function') this.onDirty();
    }
    return res;
  },

  async _execWriteCore(spec, ctx = {}) {
    const t = spec.table;
    const rows = this.mem[t] || (this.mem[t] = []);
    const now = ctx.now || new Date().toISOString();

    if (spec.op === 'insert' || spec.op === 'upsert') {
      const arr = Array.isArray(spec.payload) ? spec.payload : [spec.payload];
      const inserted = [];
      for (let idx = 0; idx < arr.length; idx++) {
        const raw = arr[idx];
        if (t === 'inventory_movements') {
          const pr = (this.mem.products || []).find(p => Number(p.id) === Number(raw.product_id));
          if (pr && (pr.track_inventory === false || pr.is_service || pr.is_combo)) continue;
        }
        const metaC = spec._createdMeta && spec._createdMeta[idx] ? spec._createdMeta[idx] : null;
        if (metaC && metaC.uid) {
          const dupRow = rows.find(x => x && x._uid === metaC.uid);
          if (dupRow) {
            if (spec._remoteDeviceId) this.recordRemoteIdMap(spec._remoteDeviceId, t, metaC.id, dupRow.id);
            inserted.push(dupRow);
            continue;
          }
        }
        let id;
        if (metaC && metaC.id != null) {
          const taken = rows.some(x => Number(x.id) === Number(metaC.id));
          id = taken ? this.nextId(t) : Number(metaC.id);
          if (spec._remoteDeviceId) this.recordRemoteIdMap(spec._remoteDeviceId, t, metaC.id, id);
        } else {
          id = raw.id != null ? Number(raw.id) : this.nextId(t);
        }
        if (id > (this.seqs[t] || 0)) this.seqs[t] = id;
        const uid = (metaC && metaC.uid) || raw._uid || this.genUid(t);
        const rec = {active: true, created_at: now, ...raw, id, _uid: uid};
        if (t === 'price_lists') {
          rec.mode = rec.mode === 'custom' ? 'custom' : 'percent';
          rec.adjust_percent = rec.mode === 'custom' ? 0 : Number(rec.adjust_percent || 0);
          const cleanCp = {};
          if (rec.custom_prices && typeof rec.custom_prices === 'object') {
            Object.entries(rec.custom_prices).forEach(([k, v]) => {
              const nv = Number(v);
              if (Number.isFinite(nv) && nv > 0) cleanCp[String(k)] = this.r4(nv);
            });
          }
          rec.custom_prices = cleanCp;
        }
        if (t === 'products') {
          rec.is_combo = !!rec.is_combo;
          rec.combo_items = rec.is_combo && Array.isArray(rec.combo_items)
            ? rec.combo_items.map(ci => ({product_id: Number(ci.product_id), quantity: Number(ci.quantity || 0)})).filter(ci => ci.product_id && ci.quantity > 0)
            : [];
          rec.track_inventory = (rec.is_service || rec.is_combo) ? false : (rec.track_inventory !== false);
          rec.expiry_date = (!rec.is_service && !rec.is_combo && rec.expiry_date) ? String(rec.expiry_date) : null;
          const upk = (!rec.is_service && !rec.is_combo && Number(rec.units_per_pack) > 1) ? this.r3(Number(rec.units_per_pack)) : 0;
          rec.units_per_pack = upk;
          rec.pack_name = upk > 1 ? (String(rec.pack_name || 'bulto').trim() || 'bulto') : null;
          rec.pack_price_usd = upk > 1 ? this.r4(Math.max(0, Number(rec.pack_price_usd || 0))) : 0;
          if (rec.is_combo) {
            const cc = this.getComboCost(rec);
            rec.manual_cost_usd = cc;
            rec.avg_cost_usd = cc;
            rec.auto_cost_usd = null;
          } else {
            rec.manual_cost_usd = Number(rec.manual_cost_usd ?? rec.avg_cost_usd ?? 0);
            rec.avg_cost_usd = Number(rec.avg_cost_usd ?? rec.manual_cost_usd ?? 0);
            rec.auto_cost_usd = rec.auto_cost_usd ?? null;
          }
        }
        rows.push(rec);
        inserted.push(rec);
        if (t === 'inventory_movements' && Number(rec.quantity) > 0 && rec.unit_cost_usd != null) {
          await this.recalcularCostos(rec.product_id);
        }
      }
      await this.saveTable(t, rows);
      if (['products', 'accounts', 'employees', 'parties'].includes(t) && inserted[0]) {
        await this.addAudit('INSERT', t, inserted[0].id, null, inserted[0]);
      }
      const res = spec.single ? inserted[0] : spec.maybeSingle ? (inserted[0] || null) : inserted;
      return {data: res ? JSON.parse(JSON.stringify(res)) : res, error: null};
    }

    if (spec.op === 'update') {
      const updated = [];
      const uidSet = spec._targetUids ? new Set(spec._targetUids) : null;
      for (const r of rows) {
        const hit = uidSet ? uidSet.has(r._uid) : spec.filters.every(f => this.matchFilter(r, f));
        if (hit) {
          const oldSnap = {...r};
          Object.assign(r, spec.payload);
          if (t === 'price_lists') {
            r.mode = r.mode === 'custom' ? 'custom' : 'percent';
            if (r.mode === 'custom') r.adjust_percent = 0;
            else r.adjust_percent = Number(r.adjust_percent || 0);
            const cleanCp = {};
            if (r.custom_prices && typeof r.custom_prices === 'object') {
              Object.entries(r.custom_prices).forEach(([k, v]) => {
                const nv = Number(v);
                if (Number.isFinite(nv) && nv > 0) cleanCp[String(k)] = this.r4(nv);
              });
            }
            r.custom_prices = cleanCp;
          }
          if (t === 'products') {
            if (r.is_combo) {
              r.combo_items = Array.isArray(r.combo_items)
                ? r.combo_items.map(ci => ({product_id: Number(ci.product_id), quantity: Number(ci.quantity || 0)})).filter(ci => ci.product_id && ci.quantity > 0)
                : [];
              r.is_service = false;
              r.track_inventory = false;
              r.expiry_date = null;
              const cc = this.getComboCost(r);
              r.manual_cost_usd = cc;
              r.avg_cost_usd = cc;
              r.auto_cost_usd = null;
            } else {
              if (r.is_service) { r.expiry_date = null; r.units_per_pack = 0; r.pack_name = null; r.pack_price_usd = 0; }
              else if (spec.payload.units_per_pack !== undefined) {
                const upk = Number(r.units_per_pack) > 1 ? this.r3(Number(r.units_per_pack)) : 0;
                r.units_per_pack = upk;
                r.pack_name = upk > 1 ? (String(r.pack_name || 'bulto').trim() || 'bulto') : null;
                r.pack_price_usd = upk > 1 ? this.r4(Math.max(0, Number(r.pack_price_usd || 0))) : 0;
              }
              if (r.auto_cost_usd == null && spec.payload.manual_cost_usd !== undefined) {
                r.avg_cost_usd = Number(r.manual_cost_usd || 0);
              }
            }
          }
          updated.push(r);
          if (['products', 'accounts', 'settings', 'employees'].includes(t)) {
            await this.addAudit('UPDATE', t, r.id, oldSnap, spec.payload);
          }
        }
      }
      await this.saveTable(t, rows);
      const res = spec.single ? (updated[0] || null) : spec.maybeSingle ? (updated[0] || null) : updated;
      return {data: res ? JSON.parse(JSON.stringify(res)) : res, error: null};
    }

    if (spec.op === 'delete') {
      const kept = [], deleted = [];
      const uidSet = spec._targetUids ? new Set(spec._targetUids) : null;
      for (const r of rows) {
        const hit = uidSet ? uidSet.has(r._uid) : spec.filters.every(f => this.matchFilter(r, f));
        if (hit) deleted.push(r);
        else kept.push(r);
      }
      await this.saveTable(t, kept);
      return {data: deleted, error: null};
    }
    return {data: null, error: null};
  },

  // ---------- Reporte Resumen en vivo ----------
  computeReport(p_from, p_to) {
    const from = String(p_from || '1900-01-01').slice(0, 10);
    const to = String(p_to || '2999-12-31').slice(0, 10);
    const sales = (this.mem.sales || []).filter(s => s.status !== 'anulada' && s.sale_date >= from && s.sale_date <= to);
    const saleMap = new Map(sales.map(s => [Number(s.id), s]));
    const saleItems = (this.mem.sale_items || []).filter(i => saleMap.has(Number(i.sale_id)));
    const prodMap = new Map((this.mem.products || []).map(p => [Number(p.id), p]));

    const returns = (this.mem.sale_returns || []).filter(r => r.status === 'activa' && r.return_date >= from && r.return_date <= to);
    const retSet = new Set(returns.map(r => Number(r.id)));
    const retItems = (this.mem.sale_return_items || []).filter(ri => retSet.has(Number(ri.return_id)));

    let ingresos = 0, iva = 0, costo_ventas = 0;
    const byDay = {}, byProd = {};

    sales.forEach(s => {
      ingresos += Number(s.subtotal_usd || 0) - Number(s.discount_usd || 0);
      iva += Number(s.tax_usd || 0);
      byDay[s.sale_date] = (byDay[s.sale_date] || 0) + Number(s.total_usd || 0);
    });

    saleItems.forEach(i => {
      const s = saleMap.get(Number(i.sale_id));
      const ratio = Number(s?.subtotal_usd || 0) > 0 ? Math.max(0, 1 - Number(s.discount_usd || 0) / Number(s.subtotal_usd || 1)) : 1;
      const qn = Number(i.quantity || 0);
      const rev = qn * Number(i.unit_price_usd || 0) * ratio;
      const p = prodMap.get(Number(i.product_id));
      const ucost = Number(i.unit_cost_usd ?? p?.avg_cost_usd ?? 0);
      const cost = qn * ucost;
      costo_ventas += cost;
      const pname = i.custom_name || p?.name || ('Producto #' + i.product_id);
      if (!byProd[pname]) byProd[pname] = {name: pname, ingreso: 0, utilidad: 0};
      byProd[pname].ingreso += rev;
      byProd[pname].utilidad += (rev - cost);
    });

    retItems.forEach(ri => {
      const qn = Number(ri.quantity || 0);
      ingresos -= qn * Number(ri.unit_price_usd || 0);
      if (ri.restock) costo_ventas -= qn * Number(ri.unit_cost_usd || 0);
    });

    const expTypes = new Map((this.mem.expense_types || []).map(t => [Number(t.id), t]));
    const expenses = (this.mem.expenses || []).filter(e => e.status !== 'anulado' && e.expense_date >= from && e.expense_date <= to);
    let gastos = 0;
    const gByType = {};
    expenses.forEach(e => {
      const et = expTypes.get(Number(e.expense_type_id));
      if (et?.in_sales_cost) return;
      const amt = Number(e.amount_usd || 0);
      gastos += amt;
      const label = et?.name || 'Otros gastos';
      if (!gByType[label]) gByType[label] = {tipo: label, fijo: !!et?.is_fixed, total: 0};
      gByType[label].total += amt;
    });

    const compras = (this.mem.purchases || [])
      .filter(p => p.status !== 'anulada' && p.purchase_date >= from && p.purchase_date <= to)
      .reduce((a, p) => a + Number(p.total_usd || 0), 0);

    const payRuns = (this.mem.payroll_runs || [])
      .filter(r => r.status !== 'anulada' && r.pay_date >= from && r.pay_date <= to);
    const payAdvs = (this.mem.employee_advances || [])
      .filter(a => a.status !== 'anulado' && a.advance_date >= from && a.advance_date <= to);
    const sueldos = payRuns.reduce((a, r) => a + Number(r.net_usd || 0), 0)
      + payAdvs.reduce((a, x) => a + Number(x.amount_usd || 0), 0);

    const costo_produccion = (this.mem.production_orders || [])
      .filter(o => o.status === 'completada' && String(o.produced_at || o.created_at || '').slice(0, 10) >= from && String(o.produced_at || o.created_at || '').slice(0, 10) <= to)
      .reduce((a, o) => a + Number(o.total_cost_usd || 0), 0);

    const por_cobrar = this.computeView('ventas_resumen')
      .filter(v => v.status === 'pendiente')
      .reduce((a, v) => a + Math.max(0, Number(v.total_usd || 0) - Number(v.paid_usd || 0)), 0);

    const por_pagar = this.computeView('compras_resumen')
      .filter(c => c.status === 'registrada')
      .reduce((a, c) => a + Math.max(0, Number(c.total_usd || 0) - Number(c.paid_usd || 0)), 0);

    return {
      ingresos: this.r2(ingresos),
      costo_ventas: this.r2(costo_ventas),
      costo_produccion: this.r2(costo_produccion),
      gastos: this.r2(gastos),
      sueldos: this.r2(sueldos),
      iva: this.r2(iva),
      compras: this.r2(compras),
      num_ventas: sales.length,
      por_cobrar: this.r2(por_cobrar),
      por_pagar: this.r2(por_pagar),
      gastos_por_tipo: Object.values(gByType).map(x => ({...x, total: this.r2(x.total)})).sort((a, b) => b.total - a.total),
      top_productos: Object.values(byProd).map(x => ({...x, ingreso: this.r2(x.ingreso), utilidad: this.r2(x.utilidad)})).sort((a, b) => b.ingreso - a.ingreso).slice(0, 10),
      por_dia: Object.entries(byDay).map(([dia, total]) => ({dia, total: this.r2(total)})).sort((a, b) => a.dia.localeCompare(b.dia))
    };
  },

  // ---------- Ejecución completa de todas las RPCs (con captura Append-Only Log) ----------
  async execRpc(fnName, params) {
    const P = params || {};
    if (this._replayCtx || LDB_READONLY_RPCS.has(fnName)) {
      return this._execRpcCore(fnName, P);
    }
    if (fnName === 'reiniciar_sistema') {
      const res = await this._execRpcCore(fnName, P);
      if (res && !res.error) {
        this.sync = {
          epoch: this.genUid('ep'),
          pendingOps: [],
          appliedOpIds: [],
          remoteIdMap: {},
          lastPullAt: null,
          stats: {pulled: 0, pushed: 0}
        };
        await this.saveSyncState();
      }
      return res;
    }

    const origNow = new Date().toISOString();
    const origDate = this.todayStr();
    const origRate = Number(P.p_rate || (typeof S !== 'undefined' ? S.rate : 1) || 1) || 1;
    const refs = this.collectRpcRefs(fnName, P);
    const isEditRpc = (['registrar_venta', 'guardar_cotizacion', 'guardar_formula'].includes(fnName) && P.p_id != null) || (fnName === 'registrar_cierre_caja' && P.p_session_id != null);
    const res = await this._execRpcCore(fnName, P, {now: origNow, today: origDate, rate: origRate});
    if (res && !res.error) {
      const created = [];
      const resTable = LDB_RPC_RESULT_TABLE[fnName];
      if (resTable && !isEditRpc) {
        const cid = this.extractRpcCreatedId(fnName, res.data);
        if (cid != null) {
          const row = (this.mem[resTable] || []).find(x => Number(x.id) === Number(cid));
          if (row) {
            if (!row._uid) {
              row._uid = this.genUid(resTable);
              await this.saveTable(resTable, this.mem[resTable], false);
            }
            created.push({table: resTable, id: Number(cid), uid: row._uid});
          }
        }
      }
      const opId = this.genUid('op');
      this.sync.pendingOps.push({
        opId,
        at: origNow,
        origDate,
        origRate,
        epoch: this.sync.epoch,
        deviceId: this.meta.deviceId,
        kind: 'rpc',
        fn: fnName,
        params: JSON.parse(JSON.stringify(P)),
        refs,
        created
      });
      this.sync.appliedOpIds.push(opId);
      await this.saveSyncState();
      if (typeof this.onDirty === 'function') this.onDirty();
    }
    return res;
  },

  async _execRpcCore(fnName, params, ctx = {}) {
    const P = params || {};
    const now = ctx.now || new Date().toISOString();
    const today = ctx.today || this.todayStr();
    const rate = Number(P.p_rate || ctx.rate || (typeof S !== 'undefined' ? S.rate : 1) || 1) || 1;
    const accById = (id) => (this.mem.accounts || []).find(a => Number(a.id) === Number(id));
    const prodById = (id) => (this.mem.products || []).find(p => Number(p.id) === Number(id));
    const taxes = this.mem.taxes || [];

    if (fnName === 'current_rate') {
      const set = this.mem.settings?.[0] || {};
      const target = String(P.p_currency || set.base_currency || 'USD').toUpperCase();
      const rates = (this.mem.exchange_rates || []).filter(r => String(r.currency || 'USD').toUpperCase() === target);
      if (!rates.length) return {data: null, error: null};
      const today = this.todayStr();
      const activePool = rates
        .filter(r => String(r.rate_date || '') <= today)
        .sort((a, b) => String(b.rate_date).localeCompare(String(a.rate_date)) || Number(b.id) - Number(a.id));
      const futurePool = rates
        .filter(r => String(r.rate_date || '') > today)
        .sort((a, b) => String(a.rate_date).localeCompare(String(b.rate_date)) || Number(b.id) - Number(a.id));
      const curRow = activePool[0] || null;
      const nextRow = futurePool[0] || null;
      if (!curRow) return {data: Number(nextRow.rate), error: null};
      if (!nextRow) return {data: Number(curRow.rate), error: null};
      const isDefCur = target === String(set.base_currency || 'USD').toUpperCase();
      if (isDefCur && set.rate_mode === 'manual' && String(curRow.source || '') === 'manual') {
        return {data: Number(curRow.rate), error: null};
      }
      const policy = set.rate_weekend_policy || 'friday';
      const ovr = set.rate_weekend_override || null;
      const ovrOn = !!(ovr && ovr.until && today < String(ovr.until) && (!ovr.currency || String(ovr.currency).toUpperCase() === target));
      const useNext = ovrOn ? (ovr.use === 'next') : (policy === 'monday');
      return {data: Number(useNext ? nextRow.rate : curRow.rate), error: null};
    }

    if (fnName === 'reporte_resumen') return {data: this.computeReport(P.p_from, P.p_to), error: null};
    if (fnName === 'recalcular_costos') { await this.recalcularCostos(); return {data: true, error: null}; }
    if (fnName === 'estado_sistema') return {data: [{paso: 'Local', item: 'Base de datos local IndexedDB', ok: true}], error: null};

    // ---- VENTAS ----
    if (fnName === 'registrar_venta') {
      const isEdit = P.p_id != null;
      const saleId = isEdit ? Number(P.p_id) : this.nextId('sales');
      const items = P.p_items || [], pays = P.p_payments || [], docType = P.p_doc_type || 'nota_entrega';

      const touchedSalePids = new Set();
      if (isEdit) {
        (this.mem.inventory_movements || [])
          .filter(m => m.ref_type === 'sale' && Number(m.ref_id) === saleId)
          .forEach(m => touchedSalePids.add(Number(m.product_id)));
        await this.saveTable('inventory_movements', (this.mem.inventory_movements || []).filter(m => !(m.ref_type === 'sale' && Number(m.ref_id) === saleId)), false);
        if (touchedSalePids.size) await this.recalcularCostos(touchedSalePids);
        const oldPays = (this.mem.payments || []).filter(p => Number(p.sale_id) === saleId);
        for (const op of oldPays) await this.addAccMove(op.account_id, -Number(op.amount), 'anulacion', 'Corrección venta #' + saleId);
        await this.saveTable('sale_items', (this.mem.sale_items || []).filter(i => Number(i.sale_id) !== saleId), false);
        await this.saveTable('payments', (this.mem.payments || []).filter(p => Number(p.sale_id) !== saleId), false);
      }

      let sub = 0, rawTax = 0;
      const newItems = [];
      const hasExplicitIva = P.p_iva_percent !== undefined && P.p_iva_percent !== null;
      for (const it of items) {
        const hasPid = it.product_id != null && Number(it.product_id) > 0;
        const pr = hasPid ? prodById(it.product_id) : null;
        const tx = taxes.find(x => Number(x.id) === Number(pr?.tax_id));
        const pct = docType === 'factura' ? (hasExplicitIva ? Math.max(0, Number(P.p_iva_percent || 0)) : Number(tx?.percent || 0)) : 0;
        const ls = Number(it.quantity) * Number(it.unit_price_usd);
        sub += ls; rawTax += ls * pct / 100;
        const isCombo = !!(pr?.is_combo && Array.isArray(pr.combo_items) && pr.combo_items.length);
        let ucost = 0;
        const itemRow = {
          id: this.nextId('sale_items'),
          sale_id: saleId,
          product_id: hasPid ? Number(it.product_id) : null,
          custom_name: it.custom_name ? String(it.custom_name) : null,
          quantity: Number(it.quantity),
          unit_price_usd: Number(it.unit_price_usd),
          unit_cost_usd: 0,
          tax_percent: pct
        };
        if (isCombo) {
          itemRow.combo_snapshot = pr.combo_items.map(ci => ({product_id: Number(ci.product_id), quantity: Number(ci.quantity)}));
          let comboUnitCost = 0;
          for (const ci of itemRow.combo_snapshot) {
            const cQty = this.r3(Number(it.quantity) * Number(ci.quantity));
            const cCost = this.getOutgoingUnitCost(ci.product_id, cQty);
            comboUnitCost += Number(ci.quantity) * cCost;
            touchedSalePids.add(Number(ci.product_id));
            await this.addInvMove(ci.product_id, -cQty, cCost, 'venta', 'sale', saleId, 'Combo: ' + (pr?.name || ('#' + it.product_id)));
          }
          ucost = this.r4(comboUnitCost);
        } else if (hasPid) {
          ucost = this.getOutgoingUnitCost(it.product_id, Number(it.quantity));
          touchedSalePids.add(Number(it.product_id));
          await this.addInvMove(it.product_id, -Number(it.quantity), ucost, 'venta', 'sale', saleId, null);
        }
        itemRow.unit_cost_usd = ucost;
        newItems.push(itemRow);
      }
      if (touchedSalePids.size) await this.recalcularCostos(touchedSalePids);
      const disc = Math.min(Number(P.p_discount_usd || 0), sub);
      const tax = sub > 0 ? this.r2(rawTax * (sub - disc) / sub) : 0;
      const total = this.r2(sub - disc + tax);

      let paidUsd = 0;
      const newPays = [];
      for (const py of pays) {
        const acc = accById(py.account_id), cur = acc?.currency || 'USD';
        const amt = this.r2(py.amount), usd = this.r2(this.toUsdLocal(amt, cur, rate));
        if (amt <= 0) continue;
        paidUsd += usd;
        newPays.push({id: this.nextId('payments'), sale_id: saleId, purchase_id: null, account_id: Number(py.account_id), method: py.method || 'efectivo', currency: cur, amount: amt, amount_usd: usd, exchange_rate: rate, reference: py.reference || null, paid_at: now, created_at: now});
        await this.addAccMove(py.account_id, amt, 'cobro', 'Venta #' + saleId);
      }
      const status = paidUsd >= total - 0.01 ? 'pagada' : 'pendiente';
      const oldSale = isEdit ? (this.mem.sales || []).find(s => Number(s.id) === saleId) : null;
      const saleRow = {
        id: saleId, customer_id: P.p_customer_id || null, sale_date: P.p_sale_date || oldSale?.sale_date || today, doc_type: docType,
        iva_percent: docType === 'factura' ? (hasExplicitIva ? Math.max(0, Number(P.p_iva_percent || 0)) : 16) : 0,
        exchange_rate: rate, subtotal_usd: this.r2(sub), discount_usd: this.r2(disc), tax_usd: tax, total_usd: total,
        status, due_date: P.p_due_date || null, notes: P.p_notes || null, created_at: oldSale?.created_at || now
      };
      const salesArr = (this.mem.sales || []).filter(s => Number(s.id) !== saleId);
      salesArr.unshift(saleRow);
      await this.saveTable('sales', salesArr);
      await this.saveTable('sale_items', [...(this.mem.sale_items || []), ...newItems], false);
      await this.saveTable('payments', [...(this.mem.payments || []), ...newPays], false);
      await this.addAudit(isEdit ? 'UPDATE' : 'INSERT', 'sales', saleId, oldSale, saleRow);
      return {data: saleId, error: null};
    }

    if (fnName === 'anular_venta') {
      const id = Number(P.p_id);
      const s = (this.mem.sales || []).find(x => Number(x.id) === id);
      if (s && s.status !== 'anulada') {
        s.status = 'anulada';
        await this.saveTable('sales', this.mem.sales);
        for (const it of (this.mem.sale_items || []).filter(x => Number(x.sale_id) === id)) {
          const pr = prodById(it.product_id);
          const compList = (Array.isArray(it.combo_snapshot) && it.combo_snapshot.length)
            ? it.combo_snapshot
            : (pr?.is_combo && Array.isArray(pr.combo_items) && pr.combo_items.length ? pr.combo_items : null);
          if (compList) {
            for (const ci of compList) {
              const cp = prodById(ci.product_id);
              const cCost = Number(cp?.auto_cost_usd ?? cp?.avg_cost_usd ?? cp?.manual_cost_usd ?? 0);
              const cQty = this.r3(Number(it.quantity) * Number(ci.quantity));
              await this.addInvMove(ci.product_id, cQty, cCost, 'devolucion', 'sale', id, 'Anulación venta #' + id + ' (Combo: ' + (pr?.name || ('#' + it.product_id)) + ')');
            }
          } else if (it.product_id != null && Number(it.product_id) > 0) {
            await this.addInvMove(it.product_id, Number(it.quantity), it.unit_cost_usd, 'devolucion', 'sale', id, 'Anulación venta #' + id);
          }
        }
        for (const py of (this.mem.payments || []).filter(x => Number(x.sale_id) === id)) {
          await this.addAccMove(py.account_id, -Number(py.amount), 'anulacion', 'Anulación venta #' + id);
        }
        const avPids = (this.mem.inventory_movements || []).filter(m => m.ref_type === 'sale' && Number(m.ref_id) === id).map(m => Number(m.product_id));
        if (avPids.length) await this.recalcularCostos(avPids);
        await this.addAudit('UPDATE', 'sales', id, {status: 'activa'}, {status: 'anulada'});
      }
      return {data: true, error: null};
    }

    if (fnName === 'registrar_cobro') {
      const sid = Number(P.p_sale_id), acc = accById(P.p_account_id), cur = acc?.currency || 'USD';
      const amt = this.r2(P.p_amount), usd = this.r2(this.toUsdLocal(amt, cur, rate));
      const pays = this.mem.payments || [];
      const payId = this.nextId('payments');
      pays.push({id: payId, sale_id: sid, purchase_id: null, account_id: Number(P.p_account_id), method: P.p_method || 'efectivo', currency: cur, amount: amt, amount_usd: usd, exchange_rate: rate, reference: P.p_reference || null, paid_at: now, created_at: now});
      await this.saveTable('payments', pays);
      await this.addAccMove(P.p_account_id, amt, 'cobro', 'Cobro venta #' + sid);
      const vr = this.computeView('ventas_resumen').find(x => Number(x.id) === sid);
      const s = (this.mem.sales || []).find(x => Number(x.id) === sid);
      if (s && vr && vr.paid_usd >= vr.total_usd - 0.01) { s.status = 'pagada'; await this.saveTable('sales', this.mem.sales, false); }
      return {data: payId, error: null};
    }

    if (fnName === 'actualizar_pago' || fnName === 'anular_pago') {
      const pays = this.mem.payments || [];
      let py = pays.find(x => Number(x.id) === Number(P.p_id));
      if (!py && (P.p_sale_id != null || P.p_purchase_id != null) && P.p_match_at) {
        py = pays.find(x =>
          (P.p_sale_id != null ? Number(x.sale_id) === Number(P.p_sale_id) : Number(x.purchase_id) === Number(P.p_purchase_id)) &&
          String(x.created_at || x.paid_at || '') === String(P.p_match_at) &&
          (P.p_match_amount == null || Math.abs(Number(x.amount || 0) - Number(P.p_match_amount)) < 0.01)
        );
      }
      if (!py) return {data: null, error: new Error('Pago no encontrado')};

      const isSale = py.sale_id != null;
      const isPur = py.purchase_id != null;
      const parentSale = isSale ? (this.mem.sales || []).find(s => Number(s.id) === Number(py.sale_id)) : null;
      const parentPur = isPur ? (this.mem.purchases || []).find(b => Number(b.id) === Number(py.purchase_id)) : null;
      if (parentSale && parentSale.status === 'anulada') return {data: null, error: new Error('No se puede modificar un cobro de una venta anulada')};
      if (parentPur && parentPur.status === 'anulada') return {data: null, error: new Error('No se puede modificar un pago de una compra anulada')};

      const docLabel = isSale ? ('venta #' + py.sale_id) : (isPur ? ('compra #' + py.purchase_id) : ('pago #' + py.id));
      const oldSnap = {...py};
      const oldAccId = Number(py.account_id);
      const oldAmt = this.r2(py.amount);
      const sign = isSale ? 1 : -1;

      if (fnName === 'anular_pago') {
        const kept = pays.filter(x => Number(x.id) !== Number(py.id));
        await this.saveTable('payments', kept);
        if (oldAccId && oldAmt > 0) {
          await this.addAccMove(oldAccId, -sign * oldAmt, 'anulacion', `Anulación ${isSale ? 'cobro' : 'pago'} ${docLabel}`);
        }
        if (parentSale) {
          const vr = this.computeView('ventas_resumen').find(x => Number(x.id) === Number(parentSale.id));
          parentSale.status = (vr && vr.paid_usd >= vr.total_usd - 0.01) ? 'pagada' : 'pendiente';
          await this.saveTable('sales', this.mem.sales || [], false);
        }
        if (parentPur) {
          const cr = this.computeView('compras_resumen').find(x => Number(x.id) === Number(parentPur.id));
          parentPur.status = (cr && cr.paid_usd >= cr.total_usd - 0.01) ? 'pagada' : 'registrada';
          await this.saveTable('purchases', this.mem.purchases || [], false);
        }
        await this.addAudit('DELETE', 'payments', py.id, oldSnap, null);
        return {data: {ok: true, sale_id: py.sale_id ?? null, purchase_id: py.purchase_id ?? null}, error: null};
      }

      // actualizar_pago
      const newAccId = Number(P.p_account_id ?? oldAccId);
      const newAcc = accById(newAccId);
      if (!newAcc) return {data: null, error: new Error('Cuenta no encontrada')};
      const newCur = newAcc.currency || 'USD';
      const newAmt = this.r2(P.p_amount);
      if (!(newAmt > 0)) return {data: null, error: new Error('El monto debe ser mayor que cero')};
      const newRate = Number(P.p_rate || py.exchange_rate || rate || 1);
      if (newCur === 'VES' && !(newRate > 0)) return {data: null, error: new Error('Indica una tasa de cambio válida')};
      const newUsd = this.r2(this.toUsdLocal(newAmt, newCur, newRate));

      if (oldAccId === newAccId) {
        const diff = this.r2(sign * (newAmt - oldAmt));
        if (Math.abs(diff) >= 0.005) {
          await this.addAccMove(newAccId, diff, 'ajuste', `Corrección ${isSale ? 'cobro' : 'pago'} ${docLabel}`);
        }
      } else {
        if (oldAccId && oldAmt > 0) {
          await this.addAccMove(oldAccId, -sign * oldAmt, 'anulacion', `Cambio de cuenta (${isSale ? 'cobro' : 'pago'} ${docLabel})`);
        }
        await this.addAccMove(newAccId, sign * newAmt, isSale ? 'cobro' : 'pago', `Corrección ${isSale ? 'cobro' : 'pago'} ${docLabel}`);
      }

      py.account_id = newAccId;
      py.method = P.p_method || py.method || 'efectivo';
      py.currency = newCur;
      py.amount = newAmt;
      py.amount_usd = newUsd;
      py.exchange_rate = newRate;
      py.reference = P.p_reference !== undefined ? (P.p_reference ? String(P.p_reference).trim() : null) : py.reference;
      await this.saveTable('payments', pays);

      if (parentSale) {
        const vr = this.computeView('ventas_resumen').find(x => Number(x.id) === Number(parentSale.id));
        parentSale.status = (vr && vr.paid_usd >= vr.total_usd - 0.01) ? 'pagada' : 'pendiente';
        await this.saveTable('sales', this.mem.sales || [], false);
      }
      if (parentPur) {
        const cr = this.computeView('compras_resumen').find(x => Number(x.id) === Number(parentPur.id));
        parentPur.status = (cr && cr.paid_usd >= cr.total_usd - 0.01) ? 'pagada' : 'registrada';
        await this.saveTable('purchases', this.mem.purchases || [], false);
      }
      await this.addAudit('UPDATE', 'payments', py.id, oldSnap, {...py});
      return {data: {ok: true, id: py.id, sale_id: py.sale_id ?? null, purchase_id: py.purchase_id ?? null}, error: null};
    }

    if (fnName === 'cobrar_ventas') {
      const ids = (P.p_sale_ids || []).map(Number), acc = accById(P.p_account_id), cur = acc?.currency || 'USD';
      const amt = this.r2(P.p_amount);
      let remUsd = this.r2(this.toUsdLocal(amt, cur, rate)), pagadas = 0, abonadas = 0, pendUsd = 0;
      const pays = this.mem.payments || [], vrList = this.computeView('ventas_resumen');
      const batchPays = [];
      for (const sid of ids) {
        const vr = vrList.find(x => Number(x.id) === sid);
        if (!vr || vr.status !== 'pendiente') continue;
        const bal = Math.max(0, Number(vr.total_usd) - Number(vr.paid_usd));
        const app = Math.min(bal, Math.max(0, remUsd));
        remUsd = this.r2(remUsd - app);
        if (app > 0.004) {
          const origAmt = cur === 'USD' ? this.r2(app) : this.r2(app * rate);
          batchPays.push({id: this.nextId('payments'), sale_id: sid, purchase_id: null, account_id: Number(P.p_account_id), method: P.p_method || 'efectivo', currency: cur, amount: origAmt, amount_usd: this.r2(app), exchange_rate: rate, reference: P.p_reference || null, paid_at: now, created_at: now});
          if (app >= bal - 0.01) {
            pagadas++;
            const s = (this.mem.sales || []).find(x => Number(x.id) === sid);
            if (s) s.status = 'pagada';
          } else abonadas++;
        }
        pendUsd += Math.max(0, bal - app);
      }
      if (batchPays.length > 1) {
        const batchId = this.genUid('pbg');
        batchPays.forEach(bp => { bp.batch_id = batchId; });
      }
      pays.push(...batchPays);
      await this.saveTable('payments', pays);
      await this.saveTable('sales', this.mem.sales || [], false);
      const docTag = batchPays.length ? (' (' + batchPays.map(bp => '#' + bp.sale_id).join(', ') + ')') : '';
      await this.addAccMove(P.p_account_id, amt, 'cobro', batchPays.length > 1 ? ('Cobro múltiple' + docTag) : ('Cobro venta' + docTag));
      return {data: {pagadas, abonadas, pendiente_usd: this.r2(pendUsd)}, error: null};
    }

    // ---- DEVOLUCIONES ----
    if (fnName === 'registrar_devolucion') {
      const retId = this.nextId('sale_returns'), sid = Number(P.p_sale_id);
      const s = (this.mem.sales || []).find(x => Number(x.id) === sid);
      const sItems = (this.mem.sale_items || []).filter(x => Number(x.sale_id) === sid);
      const ratio = Number(s?.subtotal_usd || 0) > 0 ? Math.max(0, 1 - Number(s.discount_usd || 0) / Number(s.subtotal_usd || 1)) : 1;
      let totalUsd = 0, refundUsd = 0;
      const rItems = [];
      for (const it of (P.p_items || [])) {
        const si = sItems.find(x => Number(x.product_id) === Number(it.product_id));
        const up = Number(si?.unit_price_usd || 0), uc = Number(si?.unit_cost_usd || 0), pct = Number(si?.tax_percent || 0);
        totalUsd += Number(it.quantity) * up * ratio * (1 + pct / 100);
        const pr = prodById(it.product_id);
        const compList = (Array.isArray(si?.combo_snapshot) && si.combo_snapshot.length)
          ? si.combo_snapshot
          : (pr?.is_combo && Array.isArray(pr.combo_items) && pr.combo_items.length ? pr.combo_items : null);
        const rRow = {id: this.nextId('sale_return_items'), return_id: retId, product_id: Number(it.product_id), quantity: Number(it.quantity), unit_price_usd: up, unit_cost_usd: uc, restock: !!it.restock};
        if (compList) rRow.combo_snapshot = compList.map(ci => ({product_id: Number(ci.product_id), quantity: Number(ci.quantity)}));
        rItems.push(rRow);
        if (it.restock) {
          if (compList) {
            for (const ci of compList) {
              const cp = prodById(ci.product_id);
              const cCost = Number(cp?.auto_cost_usd ?? cp?.avg_cost_usd ?? cp?.manual_cost_usd ?? 0);
              const cQty = this.r3(Number(it.quantity) * Number(ci.quantity));
              await this.addInvMove(ci.product_id, cQty, cCost, 'devolucion', 'sale', sid, 'Devolución #' + retId + ' (Combo: ' + (pr?.name || ('#' + it.product_id)) + ')');
            }
          } else {
            await this.addInvMove(it.product_id, Number(it.quantity), uc, 'devolucion', 'sale', sid, 'Devolución #' + retId);
          }
        }
      }
      const savedRefunds = [];
      for (const rf of (P.p_refund || [])) {
        const acc = accById(rf.account_id), cur = acc?.currency || 'USD', amt = this.r2(rf.amount);
        if (!(amt > 0)) continue;
        refundUsd += this.toUsdLocal(amt, cur, rate);
        savedRefunds.push({account_id: Number(rf.account_id), amount: amt, currency: cur});
        await this.addAccMove(rf.account_id, -amt, 'reembolso', 'Reembolso devolución #' + retId);
      }
      const rets = this.mem.sale_returns || [];
      rets.unshift({id: retId, sale_id: sid, return_date: today, reason: P.p_reason || null, notes: P.p_notes || null, total_usd: this.r2(totalUsd), refund_usd: this.r2(refundUsd), refunds: savedRefunds, status: 'activa', created_at: now});
      await this.saveTable('sale_returns', rets);
      await this.saveTable('sale_return_items', [...(this.mem.sale_return_items || []), ...rItems], false);
      const rdPids = rItems.filter(x => x.restock).flatMap(x => x.combo_snapshot ? x.combo_snapshot.map(c => Number(c.product_id)) : [Number(x.product_id)]);
      if (rdPids.length) await this.recalcularCostos(rdPids);
      const vr = this.computeView('ventas_resumen').find(x => Number(x.id) === sid);
      if (s && vr && vr.paid_usd >= vr.total_usd - 0.01) { s.status = 'pagada'; await this.saveTable('sales', this.mem.sales, false); }
      return {data: retId, error: null};
    }

    if (fnName === 'anular_devolucion') {
      const id = Number(P.p_id), r = (this.mem.sale_returns || []).find(x => Number(x.id) === id);
      if (r && r.status === 'activa') {
        r.status = 'anulada';
        await this.saveTable('sale_returns', this.mem.sale_returns);
        for (const it of (this.mem.sale_return_items || []).filter(x => Number(x.return_id) === id && x.restock)) {
          const pr = prodById(it.product_id);
          const compList = (Array.isArray(it.combo_snapshot) && it.combo_snapshot.length)
            ? it.combo_snapshot
            : (pr?.is_combo && Array.isArray(pr.combo_items) && pr.combo_items.length ? pr.combo_items : null);
          if (compList) {
            for (const ci of compList) {
              const cp = prodById(ci.product_id);
              const cCost = Number(cp?.auto_cost_usd ?? cp?.avg_cost_usd ?? cp?.manual_cost_usd ?? 0);
              const cQty = this.r3(Number(it.quantity) * Number(ci.quantity));
              await this.addInvMove(ci.product_id, -cQty, cCost, 'ajuste', 'sale', r.sale_id, 'Anulación devolución #' + id + ' (Combo: ' + (pr?.name || ('#' + it.product_id)) + ')');
            }
          } else {
            await this.addInvMove(it.product_id, -Number(it.quantity), it.unit_cost_usd, 'ajuste', 'sale', r.sale_id, 'Anulación devolución #' + id);
          }
        }
        for (const rf of (r.refunds || [])) {
          await this.addAccMove(rf.account_id, Math.abs(Number(rf.amount)), 'anulacion', 'Anulación devolución #' + id);
        }
        const adPids = (this.mem.sale_return_items || []).filter(x => Number(x.return_id) === id && x.restock)
          .flatMap(x => x.combo_snapshot ? x.combo_snapshot.map(c => Number(c.product_id)) : [Number(x.product_id)]);
        if (adPids.length) await this.recalcularCostos(adPids);
        const s = (this.mem.sales || []).find(x => Number(x.id) === Number(r.sale_id));
        if (s && s.status !== 'anulada') {
          const vr = this.computeView('ventas_resumen').find(x => Number(x.id) === Number(r.sale_id));
          s.status = (vr && vr.paid_usd >= vr.total_usd - 0.01) ? 'pagada' : 'pendiente';
          await this.saveTable('sales', this.mem.sales, false);
        }
      }
      return {data: true, error: null};
    }

    // ---- COMPRAS ----
    if (fnName === 'registrar_compra') {
      const pid = this.nextId('purchases'), cur = P.p_currency || 'USD', items = P.p_items || [];
      const applyIva = !!P.p_apply_iva, ivaPct = applyIva ? Math.max(0, Number(P.p_iva_percent || 0)) : 0, ivaMult = 1 + ivaPct / 100;
      let subUsd = 0;
      const pItems = [];
      for (const it of items) {
        const uUsd = this.r4(this.toUsdLocal(it.unit_cost, cur, rate));
        const landedUsd = this.r4(uUsd * ivaMult);
        subUsd += Number(it.quantity) * uUsd;
        pItems.push({id: this.nextId('purchase_items'), purchase_id: pid, product_id: Number(it.product_id), quantity: Number(it.quantity), unit_cost_usd: uUsd});
        await this.addInvMove(it.product_id, Number(it.quantity), landedUsd, 'compra', 'purchase', pid, P.p_notes || null, true);
        if (it.expiry_date) {
          const pr = prodById(it.product_id);
          if (pr && !pr.is_service && !pr.is_combo) {
            pr.expiry_date = String(it.expiry_date).slice(0, 10);
            await this.saveTable('products', this.mem.products, false);
          }
        }
      }
      subUsd = this.r2(subUsd);
      const taxUsd = applyIva ? this.r2(subUsd * ivaPct / 100) : 0;
      const totalUsd = this.r2(subUsd + taxUsd);
      const purs = this.mem.purchases || [];
      const pDate = P.p_purchase_date ? String(P.p_purchase_date).slice(0, 10) : today;
      purs.unshift({id: pid, supplier_id: P.p_supplier_id || null, purchase_date: pDate, currency: cur, exchange_rate: rate, subtotal_usd: subUsd, tax_usd: taxUsd, apply_iva: applyIva, iva_percent: ivaPct, total_usd: totalUsd, status: 'registrada', due_date: null, notes: P.p_notes || null, created_at: now});
      await this.saveTable('purchases', purs);
      await this.saveTable('purchase_items', [...(this.mem.purchase_items || []), ...pItems], false);
      return {data: pid, error: null};
    }

    if (fnName === 'registrar_pago_compra') {
      const pid = Number(P.p_purchase_id), acc = accById(P.p_account_id), cur = acc?.currency || 'USD';
      const amt = this.r2(P.p_amount), usd = this.r2(this.toUsdLocal(amt, cur, rate));
      const pays = this.mem.payments || [];
      const payId = this.nextId('payments');
      pays.push({id: payId, sale_id: null, purchase_id: pid, account_id: Number(P.p_account_id), method: P.p_method || 'efectivo', currency: cur, amount: amt, amount_usd: usd, exchange_rate: rate, reference: P.p_reference || null, paid_at: now, created_at: now});
      await this.saveTable('payments', pays);
      await this.addAccMove(P.p_account_id, -amt, 'pago', 'Pago compra #' + pid);
      const cr = this.computeView('compras_resumen').find(x => Number(x.id) === pid);
      const b = (this.mem.purchases || []).find(x => Number(x.id) === pid);
      if (b && cr && cr.paid_usd >= cr.total_usd - 0.01) { b.status = 'pagada'; await this.saveTable('purchases', this.mem.purchases, false); }
      return {data: payId, error: null};
    }

    if (fnName === 'anular_compra') {
      const id = Number(P.p_id), b = (this.mem.purchases || []).find(x => Number(x.id) === id);
      if (b && b.status !== 'anulada') {
        b.status = 'anulada';
        if (P.p_reason) b.notes = b.notes ? `${b.notes} | Anulación: ${P.p_reason}` : `Anulación: ${P.p_reason}`;
        await this.saveTable('purchases', this.mem.purchases);
        for (const it of (this.mem.purchase_items || []).filter(x => Number(x.purchase_id) === id)) {
          await this.addInvMove(it.product_id, -Math.abs(Number(it.quantity)), it.unit_cost_usd, 'ajuste', 'purchase', id, 'Anulación compra #' + id);
        }
        for (const py of (this.mem.payments || []).filter(x => Number(x.purchase_id) === id)) {
          await this.addAccMove(py.account_id, Math.abs(Number(py.amount)), 'anulacion', 'Anulación compra #' + id);
        }
        await this.recalcularCostos();
        await this.addAudit('UPDATE', 'purchases', id, {status: 'activa'}, {status: 'anulada'});
      }
      return {data: {ok: true, id}, error: null};
    }

    if (fnName === 'pagar_compras') {
      const ids = (P.p_purchase_ids || []).map(Number), acc = accById(P.p_account_id), cur = acc?.currency || 'USD';
      const amt = this.r2(P.p_amount);
      let remUsd = this.r2(this.toUsdLocal(amt, cur, rate)), pagadas = 0, abonadas = 0, pendUsd = 0;
      const pays = this.mem.payments || [], crList = this.computeView('compras_resumen');
      const batchPays = [];
      for (const pid of ids) {
        const cr = crList.find(x => Number(x.id) === pid);
        if (!cr || cr.status !== 'registrada') continue;
        const bal = Math.max(0, Number(cr.total_usd) - Number(cr.paid_usd));
        const app = Math.min(bal, Math.max(0, remUsd));
        remUsd = this.r2(remUsd - app);
        if (app > 0.004) {
          const origAmt = cur === 'USD' ? this.r2(app) : this.r2(app * rate);
          batchPays.push({id: this.nextId('payments'), sale_id: null, purchase_id: pid, account_id: Number(P.p_account_id), method: P.p_method || 'efectivo', currency: cur, amount: origAmt, amount_usd: this.r2(app), exchange_rate: rate, reference: P.p_reference || null, paid_at: now, created_at: now});
          if (app >= bal - 0.01) {
            pagadas++;
            const b = (this.mem.purchases || []).find(x => Number(x.id) === pid);
            if (b) b.status = 'pagada';
          } else abonadas++;
        }
        pendUsd += Math.max(0, bal - app);
      }
      if (batchPays.length > 1) {
        const batchId = this.genUid('pbg');
        batchPays.forEach(bp => { bp.batch_id = batchId; });
      }
      pays.push(...batchPays);
      await this.saveTable('payments', pays);
      await this.saveTable('purchases', this.mem.purchases || [], false);
      const docTag = batchPays.length ? (' (' + batchPays.map(bp => '#' + bp.purchase_id).join(', ') + ')') : '';
      await this.addAccMove(P.p_account_id, -amt, 'pago', batchPays.length > 1 ? ('Pago múltiple' + docTag) : ('Pago compra' + docTag));
      return {data: {pagadas, abonadas, pendiente_usd: this.r2(pendUsd)}, error: null};
    }

    if (fnName === 'actualizar_compra') {
      const pid = Number(P.p_id), cur = P.p_currency || 'USD', items = P.p_items || [];
      const b = (this.mem.purchases || []).find(x => Number(x.id) === pid);
      if (!b) return {data: null, error: new Error('Compra no encontrada')};
      const applyIva = P.p_apply_iva !== undefined ? !!P.p_apply_iva : !!b.apply_iva;
      const ivaPct = applyIva ? Math.max(0, Number(P.p_iva_percent ?? b.iva_percent ?? 0)) : 0;
      const ivaMult = 1 + ivaPct / 100;
      let subUsd = Number(b.subtotal_usd ?? b.total_usd ?? 0), taxUsd = Number(b.tax_usd || 0), totalUsd = Number(b.total_usd || 0);
      if (items.length > 0) {
        await this.saveTable('inventory_movements', (this.mem.inventory_movements || []).filter(m => !(m.ref_type === 'purchase' && Number(m.ref_id) === pid)), false);
        subUsd = 0;
        const newItems = [];
        for (const it of items) {
          const uUsd = this.r4(this.toUsdLocal(it.unit_cost, cur, rate));
          const landedUsd = this.r4(uUsd * ivaMult);
          subUsd += Number(it.quantity) * uUsd;
          newItems.push({id: this.nextId('purchase_items'), purchase_id: pid, product_id: Number(it.product_id), quantity: Number(it.quantity), unit_cost_usd: uUsd});
          await this.addInvMove(it.product_id, Number(it.quantity), landedUsd, 'compra', 'purchase', pid, P.p_notes || null, false);
          if (it.expiry_date) {
            const pr = prodById(it.product_id);
            if (pr && !pr.is_service && !pr.is_combo) {
              pr.expiry_date = String(it.expiry_date).slice(0, 10);
              await this.saveTable('products', this.mem.products, false);
            }
          }
        }
        subUsd = this.r2(subUsd);
        taxUsd = applyIva ? this.r2(subUsd * ivaPct / 100) : 0;
        totalUsd = this.r2(subUsd + taxUsd);
        await this.saveTable('purchase_items', [...(this.mem.purchase_items || []).filter(x => Number(x.purchase_id) !== pid), ...newItems], false);
      }
      if (P.p_replace_payments) {
        for (const op of (this.mem.payments || []).filter(p => Number(p.purchase_id) === pid)) {
          await this.addAccMove(op.account_id, Math.abs(Number(op.amount)), 'anulacion', 'Corrección compra #' + pid);
        }
        const kept = (this.mem.payments || []).filter(p => Number(p.purchase_id) !== pid);
        for (const py of (P.p_payments || [])) {
          const acc = accById(py.account_id), pcur = acc?.currency || 'USD', amt = this.r2(py.amount), usd = this.r2(this.toUsdLocal(amt, pcur, rate));
          if (amt <= 0) continue;
          kept.push({id: this.nextId('payments'), sale_id: null, purchase_id: pid, account_id: Number(py.account_id), method: py.method || 'efectivo', currency: pcur, amount: amt, amount_usd: usd, exchange_rate: rate, reference: py.reference || null, paid_at: now, created_at: now});
          await this.addAccMove(py.account_id, -amt, 'pago', 'Pago compra #' + pid);
        }
        await this.saveTable('payments', kept, false);
      }
      const paidUsd = this.r2((this.mem.payments || []).filter(p => Number(p.purchase_id) === pid).reduce((s, p) => s + Number(p.amount_usd || 0), 0));
      if (paidUsd > totalUsd + 0.02) return {data: null, error: new Error(`Los pagos (${paidUsd} USD) superan el nuevo total (${totalUsd} USD).`)};
      Object.assign(b, {
        supplier_id: P.p_supplier_id || null, purchase_date: P.p_purchase_date || b.purchase_date,
        currency: cur, exchange_rate: rate, subtotal_usd: subUsd, tax_usd: taxUsd, apply_iva: applyIva, iva_percent: ivaPct, total_usd: totalUsd, due_date: P.p_due_date || null, notes: P.p_notes || null,
        status: paidUsd >= totalUsd - 0.01 ? 'pagada' : 'registrada'
      });
      await this.saveTable('purchases', this.mem.purchases);
      await this.recalcularCostos();
      return {data: pid, error: null};
    }

    // ---- FINANZAS ----
    if (fnName === 'registrar_gasto') {
      const gid = this.nextId('expenses'), acc = accById(P.p_account_id), cur = acc?.currency || 'USD';
      const amt = this.r2(P.p_amount), usd = this.r2(this.toUsdLocal(amt, cur, rate));
      const exps = this.mem.expenses || [];
      exps.unshift({id: gid, expense_type_id: P.p_type_id || null, description: P.p_desc || null, account_id: Number(P.p_account_id), currency: cur, amount: amt, amount_usd: usd, exchange_rate: rate, expense_date: P.p_date || today, status: 'registrado', created_at: now});
      await this.saveTable('expenses', exps);
      await this.addAccMove(P.p_account_id, -amt, 'gasto', P.p_desc || 'Gasto', {ref_type: 'expense', ref_id: gid});
      return {data: gid, error: null};
    }

    if (fnName === 'actualizar_gasto') {
      const gid = Number(P.p_id);
      const exps = this.mem.expenses || [];
      const g = exps.find(x => Number(x.id) === gid);
      if (!g) return {data: null, error: new Error('Gasto no encontrado')};
      if (g.status === 'anulado') return {data: null, error: new Error('No se puede editar un gasto anulado')};
      if (g.loan_payment_id) return {data: null, error: new Error('Este gasto pertenece a una cuota de préstamo. Edítalo o anúlalo desde Finanzas > Préstamos.')};
      if (g.ref_type === 'ajuste_masivo') return {data: null, error: new Error('Este gasto proviene de un ajuste de inventario. Edítalo desde Inventario > Ajustes > Historial.')};

      const newAccId = Number(P.p_account_id ?? g.account_id);
      const newAcc = accById(newAccId);
      if (!newAcc) return {data: null, error: new Error('Cuenta no encontrada')};
      const newCur = newAcc.currency || 'USD';
      const newAmt = this.r2(P.p_amount);
      if (!(newAmt > 0)) return {data: null, error: new Error('El monto debe ser mayor que cero')};
      const newRate = Number(P.p_rate || g.exchange_rate || rate || 1);
      if (newCur === 'VES' && !(newRate > 0)) return {data: null, error: new Error('Indica una tasa de cambio válida')};
      const newUsd = this.r2(this.toUsdLocal(newAmt, newCur, newRate));

      const oldSnap = {...g};
      const oldAccId = Number(g.account_id || 0);
      const oldAmt = this.r2(g.amount || 0);

      if (oldAccId === newAccId) {
        const diff = this.r2(-(newAmt - oldAmt));
        if (Math.abs(diff) >= 0.005) {
          await this.addAccMove(newAccId, diff, 'ajuste', `Corrección gasto #${gid}`, {ref_type: 'expense', ref_id: gid});
        }
      } else {
        if (oldAccId && oldAmt > 0) {
          await this.addAccMove(oldAccId, oldAmt, 'anulacion', `Cambio de cuenta (gasto #${gid})`, {ref_type: 'expense', ref_id: gid});
        }
        await this.addAccMove(newAccId, -newAmt, 'gasto', P.p_desc || `Corrección gasto #${gid}`, {ref_type: 'expense', ref_id: gid});
      }

      g.expense_type_id = P.p_type_id != null && P.p_type_id !== '' ? Number(P.p_type_id) : null;
      g.description = P.p_desc != null ? (String(P.p_desc).trim() || null) : g.description;
      g.account_id = newAccId;
      g.currency = newCur;
      g.amount = newAmt;
      g.amount_usd = newUsd;
      g.exchange_rate = newRate;
      g.expense_date = P.p_date || g.expense_date || today;
      g.updated_at = now;
      await this.saveTable('expenses', exps);
      await this.addAudit('UPDATE', 'expenses', gid, oldSnap, {account_id: newAccId, amount: newAmt, amount_usd: newUsd, expense_date: g.expense_date});
      return {data: {ok: true, id: gid}, error: null};
    }

    if (fnName === 'anular_gasto') {
      const id = Number(P.p_id), g = (this.mem.expenses || []).find(x => Number(x.id) === id);
      if (g && g.status !== 'anulado') {
        g.status = 'anulado';
        g.voided_at = now;
        await this.saveTable('expenses', this.mem.expenses);
        if (g.account_id) await this.addAccMove(g.account_id, Number(g.amount), 'anulacion', 'Anulación gasto #' + id, {ref_type: 'expense', ref_id: id});
      }
      return {data: true, error: null};
    }

    if (fnName === 'registrar_transferencia') {
      await this.addAccMove(P.p_from, -Number(P.p_out), 'transferencia', P.p_note || 'Transferencia enviada');
      await this.addAccMove(P.p_to, Number(P.p_in), 'transferencia', P.p_note || 'Transferencia recibida');
      return {data: true, error: null};
    }

    if (fnName === 'registrar_ajuste_cuenta') {
      const cs = this.computeView('cuentas_saldo').find(a => Number(a.id) === Number(P.p_account_id));
      const diff = this.r2(Number(P.p_new_balance) - Number(cs?.balance || 0));
      await this.addAccMove(P.p_account_id, diff, 'ajuste', P.p_note || 'Ajuste de saldo');
      return {data: true, error: null};
    }

    if (fnName === 'registrar_movimiento_capital') {
      const signed = P.p_kind === 'aporte' ? Math.abs(Number(P.p_amount)) : -Math.abs(Number(P.p_amount));
      await this.addAccMove(P.p_account_id, signed, P.p_kind, P.p_note || (P.p_kind === 'aporte' ? 'Aporte de capital' : 'Retiro del dueño'));
      return {data: {ok: true, kind: P.p_kind, amount: signed}, error: null};
    }

    if (fnName === 'abrir_caja') {
      const cls = this.mem.cash_closings || [];
      const already = cls.find(x => x.status === 'abierta');
      if (already) return {data: null, error: new Error('Ya hay una caja abierta. Ciérrala o cancélala antes de abrir otra.')};
      const cid = this.nextId('cash_closings');
      const openDet = (P.p_opening_details || []).map(d => {
        const sys = this.r2(Number(d.system_balance || 0));
        const opn = this.r2(Number(d.opening_balance ?? sys));
        const diff = this.r2(opn - sys);
        return {
          account_id: Number(d.account_id),
          name: d.name || 'Cuenta',
          currency: d.currency || 'USD',
          is_cash: d.is_cash !== false,
          system_balance: sys,
          opening_balance: opn,
          diff
        };
      });
      let openTotUsd = 0;
      for (const d of openDet) {
        openTotUsd += this.toUsdLocal(d.opening_balance, d.currency || 'USD', rate);
        if (P.p_apply_opening_adjustments && Math.abs(d.diff) >= 0.01) {
          await this.addAccMove(d.account_id, d.diff, 'ajuste', 'Ajuste apertura de caja (' + today + ')', {ref_type: 'cash_opening', ref_id: cid});
        }
      }
      const actor = this.mem.settings?.[0]?.owner_name || 'Dueño';
      cls.unshift({
        id: cid,
        kind: 'turno',
        status: 'abierta',
        label: P.p_label || null,
        opening_date: today,
        opened_at: now,
        opened_by: actor,
        opening_rate: rate,
        opening_details: openDet,
        opening_total_usd: this.r2(openTotUsd),
        opening_adjustments_applied: !!P.p_apply_opening_adjustments,
        opening_note: P.p_note || null,
        include_banks: !!P.p_include_banks,
        closing_date: today,
        closed_at: null,
        closed_by: null,
        exchange_rate: rate,
        total_system_usd: 0,
        total_counted_usd: 0,
        diff_usd: 0,
        inflows_usd: 0,
        outflows_usd: 0,
        details: [],
        by_method: [],
        adjustments_applied: false,
        note: null,
        created_at: now
      });
      await this.saveTable('cash_closings', cls);
      return {data: cid, error: null};
    }

    if (fnName === 'registrar_cierre_caja') {
      const cls = this.mem.cash_closings || [];
      const sess = P.p_session_id != null ? cls.find(x => Number(x.id) === Number(P.p_session_id)) : null;
      if (P.p_session_id != null && (!sess || sess.status !== 'abierta')) {
        return {data: null, error: new Error('La caja abierta no fue encontrada o ya fue cerrada.')};
      }
      const cid = sess ? Number(sess.id) : this.nextId('cash_closings');
      const det = P.p_details || [];
      let tSys = 0, tCnt = 0;
      for (const d of det) {
        tSys += this.toUsdLocal(d.system_balance, d.currency || 'USD', rate);
        tCnt += this.toUsdLocal(d.counted_balance, d.currency || 'USD', rate);
        const diff = this.r2(Number(d.counted_balance) - Number(d.system_balance));
        if (P.p_apply_adjustments && Math.abs(diff) >= 0.01) {
          await this.addAccMove(d.account_id, diff, 'ajuste', 'Arqueo cierre de caja (' + (P.p_date || today) + ')', {ref_type: 'cash_closing', ref_id: cid});
        }
      }
      const actor = this.mem.settings?.[0]?.owner_name || 'Dueño';
      if (sess) {
        sess.kind = 'turno';
        sess.status = 'cerrada';
        sess.closing_date = P.p_date || today;
        sess.closed_at = now;
        sess.closed_by = actor;
        sess.exchange_rate = rate;
        sess.total_system_usd = this.r2(tSys);
        sess.total_counted_usd = this.r2(tCnt);
        sess.diff_usd = this.r2(tCnt - tSys);
        sess.inflows_usd = this.r2(Number(P.p_inflows_usd || 0));
        sess.outflows_usd = this.r2(Number(P.p_outflows_usd || 0));
        sess.include_banks = !!P.p_include_banks;
        sess.details = det;
        sess.by_method = P.p_by_method || [];
        sess.adjustments_applied = !!P.p_apply_adjustments;
        sess.note = P.p_note || null;
      } else {
        cls.unshift({
          id: cid,
          kind: 'diario',
          status: 'cerrada',
          label: null,
          opening_date: null,
          opened_at: null,
          opened_by: null,
          opening_details: [],
          opening_total_usd: 0,
          closing_date: P.p_date || today,
          closed_at: now,
          closed_by: actor,
          exchange_rate: rate,
          total_system_usd: this.r2(tSys),
          total_counted_usd: this.r2(tCnt),
          diff_usd: this.r2(tCnt - tSys),
          inflows_usd: this.r2(Number(P.p_inflows_usd || 0)),
          outflows_usd: this.r2(Number(P.p_outflows_usd || 0)),
          include_banks: !!P.p_include_banks,
          details: det,
          by_method: P.p_by_method || [],
          adjustments_applied: !!P.p_apply_adjustments,
          note: P.p_note || null,
          created_at: now
        });
      }
      await this.saveTable('cash_closings', cls);
      return {data: {id: cid, total_system_usd: this.r2(tSys), total_counted_usd: this.r2(tCnt), diff_usd: this.r2(tCnt - tSys)}, error: null};
    }

    if (fnName === 'anular_cierre_caja') {
      const cid = Number(P.p_id);
      const cls = this.mem.cash_closings || [];
      const c = cls.find(x => Number(x.id) === cid);
      if (!c) return {data: null, error: new Error('Registro de caja no encontrado')};
      if (c.status === 'anulada') return {data: {ok: true, id: cid}, error: null};
      const wasOpen = c.status === 'abierta';
      const ams = this.mem.account_movements || [];
      const closeTs = (c.closed_at || c.created_at) ? new Date(c.closed_at || c.created_at).getTime() : 0;
      const keepAms = ams.filter(m => {
        if ((m.ref_type === 'cash_closing' || m.ref_type === 'cash_opening') && Number(m.ref_id) === cid) return false;
        // Respaldo para cierres antiguos anteriores a v4.36 con ajuste de arqueo
        if (!wasOpen && c.adjustments_applied && !m.ref_type && m.kind === 'ajuste' && String(m.note || '').startsWith('Arqueo cierre de caja') && closeTs && m.created_at) {
          const mt = new Date(m.created_at).getTime();
          if (Number.isFinite(mt) && Math.abs(mt - closeTs) <= 6000) return false;
        }
        return true;
      });
      if (keepAms.length !== ams.length) {
        await this.saveTable('account_movements', keepAms, false);
      }
      c.status = 'anulada';
      c.voided_at = now;
      await this.saveTable('cash_closings', cls);
      await this.addAudit('UPDATE', 'cash_closings', cid, {status: wasOpen ? 'abierta' : 'cerrada'}, {status: 'anulada'});
      return {data: {ok: true, id: cid, wasOpen}, error: null};
    }

    if (fnName === 'crear_metodo_pago') {
      const name = String(P.p_name || '').trim();
      const code = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || ('metodo_' + Date.now());
      const pms = this.mem.payment_methods || [];
      let row = pms.find(m => m.code === code || String(m.name).toLowerCase() === name.toLowerCase());
      if (!row) { row = {id: this.nextId('payment_methods'), code, name, active: true}; pms.push(row); }
      else row.active = true;
      await this.saveTable('payment_methods', pms);
      return {data: row, error: null};
    }

    if (fnName === 'marcar_cuenta_predeterminada') {
      for (const a of (this.mem.accounts || [])) a.is_default = Number(a.id) === Number(P.p_account_id);
      await this.saveTable('accounts', this.mem.accounts || []);
      return {data: true, error: null};
    }

    // ---- AJUSTE MASIVO ----
    const revertAdjFinance = async (adj) => {
      if (!adj) return;
      const aid = Number(adj.id);
      const adjTs = adj.created_at ? new Date(adj.created_at).getTime() : 0;
      const nearTs = (iso) => {
        if (!adjTs || !iso) return false;
        const t = new Date(iso).getTime();
        return Number.isFinite(t) && Math.abs(t - adjTs) <= 6000;
      };

      // Revertir gasto automático de pérdida vinculado
      const exps = this.mem.expenses || [];
      let expMatched = exps.filter(e =>
        (adj.expense_id != null && Number(e.id) === Number(adj.expense_id)) ||
        (e.ref_type === 'ajuste_masivo' && Number(e.ref_id) === aid)
      );
      if (!expMatched.length && adj.fin_effect === 'gasto' && Number(adj.out_usd || 0) > 0.004) {
        const leg = exps.find(e =>
          e.status !== 'anulado' &&
          (e.account_id == null || e.account_id === '') &&
          Math.abs(Number(e.amount_usd || 0) - Number(adj.out_usd || 0)) <= 0.02 &&
          (!adj.expense_type_id || Number(e.expense_type_id) === Number(adj.expense_type_id)) &&
          nearTs(e.created_at)
        );
        if (leg) expMatched = [leg];
      }
      if (expMatched.length) {
        const rmExpIds = new Set(expMatched.map(e => Number(e.id)));
        await this.saveTable('expenses', exps.filter(e => !rmExpIds.has(Number(e.id))), false);
      }

      // Revertir movimiento de cuenta vinculado (pago desde cuenta)
      const ams = this.mem.account_movements || [];
      let amMatched = ams.filter(m =>
        (adj.acc_move_id != null && Number(m.id) === Number(adj.acc_move_id)) ||
        (m.ref_type === 'ajuste_masivo' && Number(m.ref_id) === aid)
      );
      if (!amMatched.length && adj.fin_effect === 'pago' && adj.account_id && Number(adj.in_usd || 0) > 0.004) {
        const legM = ams.find(m =>
          Number(m.account_id) === Number(adj.account_id) &&
          m.kind === 'pago' &&
          Number(m.amount) < 0 &&
          nearTs(m.created_at)
        );
        if (legM) amMatched = [legM];
      }
      if (amMatched.length) {
        const rmAmIds = new Set(amMatched.map(m => Number(m.id)));
        await this.saveTable('account_movements', ams.filter(m => !rmAmIds.has(Number(m.id))), false);
      }
    };

    const applyAdjFinance = async (adjId, fin, outUsd, inUsd, expTypeId, accId, noteTxt, expDate) => {
      let expense_id = null, acc_move_id = null;
      if (fin === 'gasto' && outUsd > 0.004) {
        const exps = this.mem.expenses || [];
        expense_id = this.nextId('expenses');
        exps.unshift({
          id: expense_id,
          expense_type_id: expTypeId || null,
          description: noteTxt || 'Pérdida de inventario',
          account_id: null,
          currency: 'USD',
          amount: this.r2(outUsd),
          amount_usd: this.r2(outUsd),
          exchange_rate: rate,
          expense_date: expDate || today,
          status: 'registrado',
          ref_type: 'ajuste_masivo',
          ref_id: adjId,
          created_at: now
        });
        await this.saveTable('expenses', exps);
      } else if (fin === 'pago' && inUsd > 0.004 && accId) {
        const acc = accById(accId);
        const amt = acc?.currency === 'USD' ? this.r2(inUsd) : this.r2(inUsd * rate);
        const mv = await this.addAccMove(accId, -amt, 'pago', noteTxt || 'Pago ajuste ingreso', {ref_type: 'ajuste_masivo', ref_id: adjId});
        acc_move_id = mv ? mv.id : null;
      }
      return {expense_id, acc_move_id};
    };

    if (fnName === 'ajuste_masivo2') {
      const mode = P.p_mode || 'conteo', adjId = this.nextId('inventory_adjustments');
      const stList = this.computeView('stock_actual');
      let n = 0, inUsd = 0, outUsd = 0;
      const logItems = [];
      const touchedAdjPids = new Set();
      for (const it of (P.p_items || [])) {
        const st = stList.find(x => Number(x.product_id) === Number(it.product_id));
        const pr = prodById(it.product_id);
        const curSt = Number(st?.stock || 0), curCost = Number(st?.avg_cost_usd || pr?.avg_cost_usd || 0);
        const delta = mode === 'conteo' ? this.r3(Number(it.qty) - curSt) : mode === 'ingreso' ? this.r3(Math.abs(Number(it.qty))) : this.r3(-Math.abs(Number(it.qty)));
        if (Math.abs(delta) < 0.0004) continue;
        const uc = delta > 0 ? Number(it.unit_cost_usd ?? curCost) : this.getOutgoingUnitCost(it.product_id, Math.abs(delta));
        await this.addInvMove(it.product_id, delta, uc, (delta < 0 && P.p_reason === 'merma') ? 'merma' : 'ajuste', 'ajuste_masivo', adjId, P.p_note || null, false);
        touchedAdjPids.add(Number(it.product_id));
        if (delta > 0) inUsd += delta * uc; else outUsd += Math.abs(delta) * uc;
        logItems.push({product_id: Number(it.product_id), name: pr?.name || st?.name || ('Producto #' + it.product_id), sku: pr?.sku || null, unit: pr?.unit || 'und', prev_stock: curSt, new_stock: this.r3(curSt + delta), delta, unit_cost_usd: this.r4(uc), total_usd: this.r2(Math.abs(delta) * uc)});
        n++;
      }
      if (touchedAdjPids.size) await this.recalcularCostos(touchedAdjPids);
      const finLinks = n > 0
        ? await applyAdjFinance(adjId, P.p_fin || 'none', outUsd, inUsd, P.p_expense_type_id, P.p_account_id, P.p_note, today)
        : {expense_id: null, acc_move_id: null};
      if (n > 0) {
        const adjs = this.mem.inventory_adjustments || [];
        adjs.unshift({id: adjId, status: 'activo', mode, reason: P.p_reason || 'otro', note: P.p_note || null, fin_effect: P.p_fin || 'none', account_id: P.p_account_id || null, expense_type_id: P.p_expense_type_id || null, expense_id: finLinks.expense_id, acc_move_id: finLinks.acc_move_id, items_count: n, in_usd: this.r2(inUsd), out_usd: this.r2(outUsd), items: logItems, created_by: this.mem.settings?.[0]?.owner_name || 'Dueño', created_at: now});
        await this.saveTable('inventory_adjustments', adjs);
      }
      return {data: {n, ingreso_usd: this.r2(inUsd), perdida_usd: this.r2(outUsd), adjustment_id: n > 0 ? adjId : null}, error: null};
    }

    if (fnName === 'actualizar_ajuste_inventario') {
      const adjId = Number(P.p_id);
      const adjs = this.mem.inventory_adjustments || [];
      const adj = adjs.find(x => Number(x.id) === adjId);
      if (!adj) return {data: null, error: new Error('Ajuste no encontrado')};
      if (adj.status === 'anulado') return {data: null, error: new Error('No se puede editar un ajuste anulado')};

      const oldMoves = (this.mem.inventory_movements || []).filter(m => m.ref_type === 'ajuste_masivo' && Number(m.ref_id) === adjId);
      const touchedPids = new Set([
        ...oldMoves.map(m => Number(m.product_id)),
        ...((adj.items || []).map(i => Number(i.product_id))),
        ...((P.p_items || []).map(i => Number(i.product_id)))
      ].filter(Boolean));

      // 1) Revertir movimientos y efecto financiero previos
      await revertAdjFinance(adj);
      await this.saveTable('inventory_movements', (this.mem.inventory_movements || []).filter(m => !(m.ref_type === 'ajuste_masivo' && Number(m.ref_id) === adjId)), false);
      for (const pid of touchedPids) await this.recalcularCostos(pid);

      // 2) Aplicar nuevos ítems sobre el stock limpio (sin el ajuste anterior)
      const mode = P.p_mode || adj.mode || 'conteo';
      const fin = P.p_fin || 'none';
      const reason = P.p_reason || 'otro';
      const noteTxt = P.p_note || null;
      const stList = this.computeView('stock_actual');
      let n = 0, inUsd = 0, outUsd = 0;
      const logItems = [];

      for (const it of (P.p_items || [])) {
        const st = stList.find(x => Number(x.product_id) === Number(it.product_id));
        const pr = prodById(it.product_id);
        const curSt = Number(st?.stock || 0), curCost = Number(st?.avg_cost_usd || pr?.avg_cost_usd || 0);
        const delta = mode === 'conteo' ? this.r3(Number(it.qty) - curSt) : mode === 'ingreso' ? this.r3(Math.abs(Number(it.qty))) : this.r3(-Math.abs(Number(it.qty)));
        if (Math.abs(delta) < 0.0004) continue;
        const uc = delta > 0 ? Number(it.unit_cost_usd ?? curCost) : this.getOutgoingUnitCost(it.product_id, Math.abs(delta));
        await this.addInvMove(it.product_id, delta, uc, (delta < 0 && reason === 'merma') ? 'merma' : 'ajuste', 'ajuste_masivo', adjId, noteTxt, false);
        if (delta > 0) inUsd += delta * uc; else outUsd += Math.abs(delta) * uc;
        logItems.push({product_id: Number(it.product_id), name: pr?.name || st?.name || ('Producto #' + it.product_id), sku: pr?.sku || null, unit: pr?.unit || 'und', prev_stock: curSt, new_stock: this.r3(curSt + delta), delta, unit_cost_usd: this.r4(uc), total_usd: this.r2(Math.abs(delta) * uc)});
        n++;
      }

      if (!n) {
        // Restaurar estado si el usuario dejó 0 cambios efectivos (protegido por la UI, pero seguro aquí también)
        for (const om of oldMoves) (this.mem.inventory_movements || []).push(om);
        await this.saveTable('inventory_movements', this.mem.inventory_movements || [], false);
        for (const pid of touchedPids) await this.recalcularCostos(pid);
        const origExpDate = adj.created_at ? String(adj.created_at).slice(0, 10) : today;
        const restoredFin = await applyAdjFinance(adjId, adj.fin_effect || 'none', Number(adj.out_usd || 0), Number(adj.in_usd || 0), adj.expense_type_id, adj.account_id, adj.note, origExpDate);
        adj.expense_id = restoredFin.expense_id;
        adj.acc_move_id = restoredFin.acc_move_id;
        await this.saveTable('inventory_adjustments', adjs);
        return {data: null, error: new Error('Debe quedar al menos un producto con cambio efectivo. Si quieres deshacer todo el ajuste, usa "Anular ajuste".')};
      }

      for (const pid of touchedPids) await this.recalcularCostos(pid);

      const origExpDate = adj.created_at ? String(adj.created_at).slice(0, 10) : today;
      const finLinks = await applyAdjFinance(adjId, fin, outUsd, inUsd, P.p_expense_type_id, P.p_account_id, noteTxt, origExpDate);

      adj.status = 'activo';
      adj.mode = mode;
      adj.reason = reason;
      adj.note = noteTxt;
      adj.fin_effect = fin;
      adj.account_id = fin === 'pago' ? (P.p_account_id || null) : null;
      adj.expense_type_id = fin === 'gasto' ? (P.p_expense_type_id || null) : null;
      adj.expense_id = finLinks.expense_id;
      adj.acc_move_id = finLinks.acc_move_id;
      adj.items_count = n;
      adj.in_usd = this.r2(inUsd);
      adj.out_usd = this.r2(outUsd);
      adj.items = logItems;
      adj.updated_at = now;
      await this.saveTable('inventory_adjustments', adjs);
      await this.addAudit('UPDATE', 'inventory_adjustments', adjId, null, {mode, items_count: n, in_usd: adj.in_usd, out_usd: adj.out_usd});
      return {data: {n, ingreso_usd: adj.in_usd, perdida_usd: adj.out_usd, adjustment_id: adjId}, error: null};
    }

    if (fnName === 'anular_ajuste_inventario') {
      const adjId = Number(P.p_id);
      const adjs = this.mem.inventory_adjustments || [];
      const adj = adjs.find(x => Number(x.id) === adjId);
      if (!adj) return {data: null, error: new Error('Ajuste no encontrado')};
      if (adj.status === 'anulado') return {data: {ok: true, id: adjId}, error: null};

      const oldMoves = (this.mem.inventory_movements || []).filter(m => m.ref_type === 'ajuste_masivo' && Number(m.ref_id) === adjId);
      const touchedPids = new Set([
        ...oldMoves.map(m => Number(m.product_id)),
        ...((adj.items || []).map(i => Number(i.product_id)))
      ].filter(Boolean));

      await revertAdjFinance(adj);
      await this.saveTable('inventory_movements', (this.mem.inventory_movements || []).filter(m => !(m.ref_type === 'ajuste_masivo' && Number(m.ref_id) === adjId)), false);
      for (const pid of touchedPids) await this.recalcularCostos(pid);

      adj.status = 'anulado';
      adj.voided_at = now;
      adj.void_reason = P.p_reason || null;
      adj.expense_id = null;
      adj.acc_move_id = null;
      await this.saveTable('inventory_adjustments', adjs);
      await this.addAudit('UPDATE', 'inventory_adjustments', adjId, {status: 'activo'}, {status: 'anulado'});
      return {data: {ok: true, id: adjId}, error: null};
    }

    // ---- COTIZACIONES ----
    if (fnName === 'guardar_cotizacion') {
      const isEdit = P.p_id != null, qid = isEdit ? Number(P.p_id) : this.nextId('quotes'), docType = P.p_doc_type || 'nota_entrega';
      const hasExplicitIva = P.p_iva_percent !== undefined && P.p_iva_percent !== null;
      let sub = 0, rawTax = 0;
      const qItems = (P.p_items || []).map(it => {
        const pr = prodById(it.product_id), tx = taxes.find(x => Number(x.id) === Number(pr?.tax_id));
        const pct = docType === 'factura' ? (hasExplicitIva ? Math.max(0, Number(P.p_iva_percent || 0)) : Number(tx?.percent || 0)) : 0;
        const ls = Number(it.quantity) * Number(it.unit_price_usd);
        sub += ls; rawTax += ls * pct / 100;
        return {id: this.nextId('quote_items'), quote_id: qid, product_id: Number(it.product_id), quantity: Number(it.quantity), unit_price_usd: Number(it.unit_price_usd)};
      });
      const disc = Math.min(Number(P.p_discount_usd || 0), sub), tax = sub > 0 ? this.r2(rawTax * (sub - disc) / sub) : 0, total = this.r2(sub - disc + tax);
      const qRow = {id: qid, customer_id: P.p_customer_id || null, quote_date: today, valid_until: P.p_valid_until || null, doc_type: docType, iva_percent: docType === 'factura' ? (hasExplicitIva ? Math.max(0, Number(P.p_iva_percent || 0)) : 16) : 0, exchange_rate: rate, subtotal_usd: this.r2(sub), discount_usd: this.r2(disc), tax_usd: tax, total_usd: total, status: 'abierta', notes: P.p_notes || null, created_at: now};
      const qs = (this.mem.quotes || []).filter(x => Number(x.id) !== qid); qs.unshift(qRow);
      await this.saveTable('quotes', qs);
      await this.saveTable('quote_items', [...(this.mem.quote_items || []).filter(x => Number(x.quote_id) !== qid), ...qItems], false);
      return {data: qid, error: null};
    }

    // ---- PRODUCCIÓN ----
    if (fnName === 'guardar_formula') {
      const isEdit = P.p_id != null, rid = isEdit ? Number(P.p_id) : this.nextId('recipes');
      const oldRec = isEdit ? (this.mem.recipes || []).find(x => Number(x.id) === rid) : null;
      const calcMode = (P.p_calc_mode === 'batch' && Number(P.p_batch_size) > 0) ? 'batch' : 'yield';
      const recRow = {
        ...(oldRec?._uid ? {_uid: oldRec._uid} : {}),
        id: rid,
        product_id: Number(P.p_product_id),
        name: P.p_name,
        yield_qty: Number(P.p_yield || 1),
        calc_mode: calcMode,
        batch_size: calcMode === 'batch' ? Number(P.p_batch_size) : null,
        batch_unit: calcMode === 'batch' ? (String(P.p_batch_unit || 'g').trim() || 'g') : null,
        batch_label: calcMode === 'batch' ? (String(P.p_batch_label || '').trim() || null) : null,
        notes: P.p_notes || null,
        active: true
      };
      const recs = (this.mem.recipes || []).filter(x => Number(x.id) !== rid); recs.push(recRow);
      await this.saveTable('recipes', recs);
      const rItems = (P.p_items || []).map(i => ({id: this.nextId('recipe_items'), recipe_id: rid, product_id: Number(i.product_id), quantity: Number(i.quantity)}));
      await this.saveTable('recipe_items', [...(this.mem.recipe_items || []).filter(x => Number(x.recipe_id) !== rid), ...rItems], false);
      return {data: rid, error: null};
    }

    if (fnName === 'crear_orden_produccion') {
      const oid = this.nextId('production_orders');
      const rec = (this.mem.recipes || []).find(r => Number(r.id) === Number(P.p_recipe_id));
      const prodId = Number(rec?.product_id || P.p_product_id || 0), qtyP = Number(P.p_qty || 1);
      let totCost = 0;
      const pItems = (P.p_items || []).map(i => {
        const aq = Number(i.actual || 0);
        const uc = this.getOutgoingUnitCost(i.product_id, aq > 0 ? aq : 1);
        totCost += aq * uc;
        return {id: this.nextId('production_items'), production_id: oid, product_id: Number(i.product_id), planned_qty: Number(i.planned || 0), actual_qty: aq, _uc: uc};
      });
      const finish = !!P.p_finish;
      if (finish) {
        const prTouched = new Set();
        for (const it of pItems) {
          if (!(Number(it.actual_qty) > 0.000001)) continue;
          await this.addInvMove(it.product_id, -it.actual_qty, it._uc, 'produccion_consumo', 'production', oid, P.p_notes || null);
          prTouched.add(Number(it.product_id));
        }
        if (prodId) {
          await this.addInvMove(prodId, qtyP, qtyP > 0 ? totCost / qtyP : 0, 'produccion_entrada', 'production', oid, P.p_notes || null, false);
          prTouched.add(Number(prodId));
        }
        if (prTouched.size) await this.recalcularCostos(prTouched);
      }
      pItems.forEach(it => { delete it._uc; });
      const orders = this.mem.production_orders || [];
      const bSize = Number(P.p_batch_size) > 0 ? Number(P.p_batch_size) : null;
      const bUnit = bSize ? (String(P.p_batch_unit || rec?.batch_unit || 'g').trim() || null) : null;
      const bLabel = bSize ? (String(P.p_batch_label ?? rec?.batch_label ?? '').trim() || null) : null;
      orders.unshift({id: oid, recipe_id: P.p_recipe_id, product_id: prodId, qty_produced: qtyP, batch_size: bSize, batch_unit: bUnit, batch_label: bLabel, status: finish ? 'completada' : 'en_proceso', total_cost_usd: this.r2(totCost), notes: P.p_notes || null, produced_at: finish ? now : null, created_at: now});
      await this.saveTable('production_orders', orders);
      await this.saveTable('production_items', [...(this.mem.production_items || []), ...pItems], false);
      return {data: oid, error: null};
    }

    if (fnName === 'actualizar_orden_produccion') {
      const oid = Number(P.p_id), o = (this.mem.production_orders || []).find(x => Number(x.id) === oid);
      let tot = 0;
      const pItems = (P.p_items || []).map(i => {
        const pr = prodById(i.product_id);
        tot += Number(i.actual || 0) * Number(pr?.avg_cost_usd || 0);
        return {id: this.nextId('production_items'), production_id: oid, product_id: Number(i.product_id), planned_qty: Number(i.planned || 0), actual_qty: Number(i.actual || 0)};
      });
      if (o) {
        o.qty_produced = Number(P.p_qty); o.notes = P.p_notes || null; o.total_cost_usd = this.r2(tot);
        if (P.p_batch_size !== undefined) {
          o.batch_size = Number(P.p_batch_size) > 0 ? Number(P.p_batch_size) : null;
          if (P.p_batch_unit !== undefined) o.batch_unit = o.batch_size ? (String(P.p_batch_unit || '').trim() || null) : null;
          if (P.p_batch_label !== undefined) o.batch_label = o.batch_size ? (String(P.p_batch_label || '').trim() || null) : null;
        }
        if (o.status === 'completada') {
          const prTouched = new Set((this.mem.inventory_movements || []).filter(m => m.ref_type === 'production' && Number(m.ref_id) === oid).map(m => Number(m.product_id)));
          await this.saveTable('inventory_movements', (this.mem.inventory_movements || []).filter(m => !(m.ref_type === 'production' && Number(m.ref_id) === oid)), false);
          if (prTouched.size) await this.recalcularCostos(prTouched);
          tot = 0;
          for (const it of pItems) {
            if (!(Number(it.actual_qty) > 0.000001)) continue;
            const uc = this.getOutgoingUnitCost(it.product_id, it.actual_qty);
            tot += Number(it.actual_qty) * uc;
            await this.addInvMove(it.product_id, -it.actual_qty, uc, 'produccion_consumo', 'production', oid, o.notes);
            prTouched.add(Number(it.product_id));
          }
          o.total_cost_usd = this.r2(tot);
          await this.addInvMove(o.product_id, o.qty_produced, o.qty_produced > 0 ? tot / o.qty_produced : 0, 'produccion_entrada', 'production', oid, o.notes, false);
          prTouched.add(Number(o.product_id));
          if (prTouched.size) await this.recalcularCostos(prTouched);
        }
        await this.saveTable('production_orders', this.mem.production_orders);
      }
      await this.saveTable('production_items', [...(this.mem.production_items || []).filter(x => Number(x.production_id) !== oid), ...pItems], false);
      return {data: true, error: null};
    }

    if (fnName === 'finalizar_produccion') {
      const oid = Number(P.p_id), o = (this.mem.production_orders || []).find(x => Number(x.id) === oid);
      if (o && o.status === 'en_proceso') {
        const items = (this.mem.production_items || []).filter(x => Number(x.production_id) === oid);
        let tot = 0;
        const prTouched = new Set();
        for (const it of items) {
          const aq = Number(it.actual_qty || 0);
          const uc = this.getOutgoingUnitCost(it.product_id, aq > 0 ? aq : 1);
          tot += aq * uc;
          if (aq > 0.000001) {
            await this.addInvMove(it.product_id, -aq, uc, 'produccion_consumo', 'production', oid, o.notes);
            prTouched.add(Number(it.product_id));
          }
        }
        await this.addInvMove(o.product_id, Number(o.qty_produced), o.qty_produced > 0 ? tot / o.qty_produced : 0, 'produccion_entrada', 'production', oid, o.notes, false);
        prTouched.add(Number(o.product_id));
        if (prTouched.size) await this.recalcularCostos(prTouched);
        o.status = 'completada'; o.total_cost_usd = this.r2(tot); o.produced_at = now;
        await this.saveTable('production_orders', this.mem.production_orders);
      }
      return {data: true, error: null};
    }

    if (fnName === 'anular_produccion') {
      const oid = Number(P.p_id), o = (this.mem.production_orders || []).find(x => Number(x.id) === oid);
      if (o && o.status !== 'anulada') {
        if (o.status === 'completada') {
          for (const it of (this.mem.production_items || []).filter(x => Number(x.production_id) === oid)) {
            if (!(Number(it.actual_qty) > 0.000001)) continue;
            await this.addInvMove(it.product_id, Number(it.actual_qty), null, 'ajuste', 'production', oid, 'Anulación producción #' + oid);
          }
          await this.addInvMove(o.product_id, -Number(o.qty_produced), null, 'ajuste', 'production', oid, 'Anulación producción #' + oid);
        }
        o.status = 'anulada';
        await this.saveTable('production_orders', this.mem.production_orders);
        await this.recalcularCostos();
      }
      return {data: true, error: null};
    }

    // ---- NÓMINA ----
    const findLegacyAdvanceMove = (adv) => {
      if (!adv) return null;
      const ams = this.mem.account_movements || [];
      const direct = ams.find(m => m.ref_type === 'advance' && Number(m.ref_id) === Number(adv.id));
      if (direct) return direct;
      const ts = adv.created_at ? new Date(adv.created_at).getTime() : 0;
      if (!ts) return null;
      return ams.find(m => m.kind === 'adelanto' && Number(m.amount) < 0 && m.created_at && Math.abs(new Date(m.created_at).getTime() - ts) <= 6000) || null;
    };

    if (fnName === 'registrar_adelanto') {
      const aid = this.nextId('employee_advances'), acc = accById(P.p_account_id), usd = this.r2(P.p_amount_usd);
      if (!(usd > 0)) return {data: null, error: new Error('El monto del adelanto debe ser mayor que cero')};
      const cur = acc?.currency || 'USD';
      const amt = cur === 'USD' ? usd : this.r2(usd * rate);
      const advs = this.mem.employee_advances || [];
      advs.unshift({
        id: aid,
        employee_id: Number(P.p_employee_id),
        advance_date: P.p_date || today,
        amount_usd: usd,
        account_id: Number(P.p_account_id),
        currency: cur,
        amount_paid: amt,
        exchange_rate: rate,
        note: P.p_note || null,
        status: 'activo',
        discounted_run_id: null,
        created_at: now
      });
      await this.saveTable('employee_advances', advs);
      await this.addAccMove(P.p_account_id, -amt, 'adelanto', P.p_note || 'Adelanto de nómina', {ref_type: 'advance', ref_id: aid});
      return {data: aid, error: null};
    }

    if (fnName === 'actualizar_adelanto') {
      const aid = Number(P.p_id);
      const advs = this.mem.employee_advances || [];
      const a = advs.find(x => Number(x.id) === aid);
      if (!a) return {data: null, error: new Error('Adelanto no encontrado')};
      if (a.status === 'anulado') return {data: null, error: new Error('No se puede editar un adelanto anulado')};
      if (a.discounted_run_id != null) return {data: null, error: new Error('Este adelanto ya fue descontado en la nómina #' + a.discounted_run_id + '. Edita o anula esa nómina primero.')};

      const newUsd = this.r2(P.p_amount_usd);
      if (!(newUsd > 0)) return {data: null, error: new Error('El monto debe ser mayor que cero')};
      const legMv = findLegacyAdvanceMove(a);
      const oldAccId = Number(a.account_id || legMv?.account_id || 0);
      const oldAcc = accById(oldAccId);
      const oldRate = Number(a.exchange_rate || rate || 1);
      const oldAmtPaid = a.amount_paid != null
        ? this.r2(a.amount_paid)
        : (legMv ? this.r2(Math.abs(Number(legMv.amount || 0))) : (oldAcc?.currency === 'VES' ? this.r2(Number(a.amount_usd || 0) * oldRate) : this.r2(a.amount_usd || 0)));

      const newAccId = Number(P.p_account_id || oldAccId);
      const newAcc = accById(newAccId);
      if (!newAcc) return {data: null, error: new Error('Cuenta no encontrada')};
      const newCur = newAcc.currency || 'USD';
      const newRate = Number(P.p_rate || a.exchange_rate || rate || 1);
      const newAmtPaid = newCur === 'USD' ? newUsd : this.r2(newUsd * newRate);

      if (oldAccId === newAccId) {
        const diff = this.r2(-(newAmtPaid - oldAmtPaid));
        if (Math.abs(diff) >= 0.005) {
          await this.addAccMove(newAccId, diff, 'ajuste', `Corrección adelanto #${aid}`, {ref_type: 'advance', ref_id: aid});
        }
      } else {
        if (oldAccId && oldAmtPaid > 0) {
          await this.addAccMove(oldAccId, oldAmtPaid, 'anulacion', `Cambio de cuenta (adelanto #${aid})`, {ref_type: 'advance', ref_id: aid});
        }
        await this.addAccMove(newAccId, -newAmtPaid, 'adelanto', P.p_note || `Corrección adelanto #${aid}`, {ref_type: 'advance', ref_id: aid});
      }

      const oldSnap = {...a};
      if (P.p_employee_id != null) a.employee_id = Number(P.p_employee_id);
      a.advance_date = P.p_date || a.advance_date || today;
      a.amount_usd = newUsd;
      a.account_id = newAccId;
      a.currency = newCur;
      a.amount_paid = newAmtPaid;
      a.exchange_rate = newRate;
      a.note = P.p_note !== undefined ? (String(P.p_note || '').trim() || null) : a.note;
      a.updated_at = now;
      await this.saveTable('employee_advances', advs);
      await this.addAudit('UPDATE', 'employee_advances', aid, oldSnap, {employee_id: a.employee_id, amount_usd: newUsd, account_id: newAccId});
      return {data: {ok: true, id: aid}, error: null};
    }

    if (fnName === 'anular_adelanto') {
      const aid = Number(P.p_id);
      const advs = this.mem.employee_advances || [];
      const a = advs.find(x => Number(x.id) === aid);
      if (!a) return {data: null, error: new Error('Adelanto no encontrado')};
      if (a.status === 'anulado') return {data: {ok: true, id: aid}, error: null};
      if (a.discounted_run_id != null) return {data: null, error: new Error('Este adelanto ya fue descontado en la nómina #' + a.discounted_run_id + '. Edita o anula esa nómina primero.')};

      const legMv = findLegacyAdvanceMove(a);
      const oldAccId = Number(a.account_id || legMv?.account_id || 0);
      const oldAcc = accById(oldAccId);
      const oldRate = Number(a.exchange_rate || rate || 1);
      const oldAmtPaid = a.amount_paid != null
        ? this.r2(a.amount_paid)
        : (legMv ? this.r2(Math.abs(Number(legMv.amount || 0))) : (oldAcc?.currency === 'VES' ? this.r2(Number(a.amount_usd || 0) * oldRate) : this.r2(a.amount_usd || 0)));

      a.status = 'anulado';
      a.voided_at = now;
      await this.saveTable('employee_advances', advs);
      if (oldAccId && oldAmtPaid > 0) {
        await this.addAccMove(oldAccId, oldAmtPaid, 'anulacion', `Anulación adelanto #${aid}`, {ref_type: 'advance', ref_id: aid});
      }
      await this.addAudit('UPDATE', 'employee_advances', aid, {status: 'activo'}, {status: 'anulado'});
      return {data: {ok: true, id: aid}, error: null};
    }

    if (fnName === 'registrar_nomina') {
      const rid = this.nextId('payroll_runs'), acc = accById(P.p_account_id);
      let netUsd = 0;
      const pItems = [];
      for (const it of (P.p_items || [])) {
        let advSum = 0;
        for (const adId of (it.advance_ids || [])) {
          const a = (this.mem.employee_advances || []).find(x => Number(x.id) === Number(adId) && x.status !== 'anulado');
          if (a && (a.discounted_run_id == null || Number(a.discounted_run_id) === rid)) {
            advSum += Number(a.amount_usd || 0);
            a.discounted_run_id = rid;
          }
        }
        const net = this.r2(Number(it.base || 0) + Number(it.bonus || 0) - Number(it.deduction || 0) - advSum);
        netUsd += net;
        pItems.push({id: this.nextId('payroll_items'), run_id: rid, employee_id: Number(it.employee_id), base_usd: Number(it.base || 0), bonus_usd: Number(it.bonus || 0), deduction_usd: Number(it.deduction || 0), advance_usd: this.r2(advSum), net_usd: net, note: it.note || null});
      }
      netUsd = this.r2(netUsd);
      const cur = acc?.currency || 'USD';
      const amt = cur === 'USD' ? netUsd : this.r2(netUsd * rate);
      const runs = this.mem.payroll_runs || [];
      runs.unshift({
        id: rid,
        period_start: P.p_start,
        period_end: P.p_end,
        pay_date: P.p_pay_date || today,
        pay_type: P.p_pay_type,
        account_id: Number(P.p_account_id),
        account_currency: cur,
        amount_paid: amt,
        exchange_rate: rate,
        net_usd: netUsd,
        status: 'pagada',
        notes: P.p_notes || null,
        created_at: now
      });
      await this.saveTable('payroll_runs', runs);
      await this.saveTable('payroll_items', [...(this.mem.payroll_items || []), ...pItems], false);
      await this.saveTable('employee_advances', this.mem.employee_advances || [], false);
      await this.addAccMove(P.p_account_id, -amt, 'nomina', 'Nómina #' + rid, {ref_type: 'payroll', ref_id: rid});
      return {data: rid, error: null};
    }

    if (fnName === 'actualizar_nomina') {
      const rid = Number(P.p_id);
      const runs = this.mem.payroll_runs || [];
      const r = runs.find(x => Number(x.id) === rid);
      if (!r) return {data: null, error: new Error('Nómina no encontrada')};
      if (r.status !== 'pagada') return {data: null, error: new Error('No se puede editar una nómina anulada')};
      const itemsIn = Array.isArray(P.p_items) ? P.p_items : [];
      if (!itemsIn.length) return {data: null, error: new Error('Debe quedar al menos un empleado en la nómina')};

      const newAccId = Number(P.p_account_id ?? r.account_id);
      const newAcc = accById(newAccId);
      if (!newAcc) return {data: null, error: new Error('Cuenta no encontrada')};
      const newRate = Number(P.p_rate || r.exchange_rate || rate || 1);
      if (newAcc.currency === 'VES' && !(newRate > 0)) return {data: null, error: new Error('Indica una tasa de cambio válida')};

      const oldSnap = {...r};
      const oldAccId = Number(r.account_id || 0);
      const oldAcc = accById(oldAccId);
      const oldAmtPaid = r.amount_paid != null
        ? this.r2(r.amount_paid)
        : (oldAcc?.currency === 'VES' ? this.r2(Number(r.net_usd || 0) * Number(r.exchange_rate || rate || 1)) : this.r2(r.net_usd || 0));

      for (const a of (this.mem.employee_advances || [])) {
        if (Number(a.discounted_run_id) === rid) a.discounted_run_id = null;
      }

      let newNetUsd = 0;
      const newItems = [];
      for (const it of itemsIn) {
        let advSum = 0;
        for (const adId of (it.advance_ids || [])) {
          const a = (this.mem.employee_advances || []).find(x => Number(x.id) === Number(adId) && x.status !== 'anulado');
          if (a && (a.discounted_run_id == null || Number(a.discounted_run_id) === rid)) {
            advSum += Number(a.amount_usd || 0);
            a.discounted_run_id = rid;
          }
        }
        const net = this.r2(Number(it.base || 0) + Number(it.bonus || 0) - Number(it.deduction || 0) - advSum);
        newNetUsd += net;
        newItems.push({
          id: this.nextId('payroll_items'),
          run_id: rid,
          employee_id: Number(it.employee_id),
          base_usd: Number(it.base || 0),
          bonus_usd: Number(it.bonus || 0),
          deduction_usd: Number(it.deduction || 0),
          advance_usd: this.r2(advSum),
          net_usd: net,
          note: it.note || null
        });
      }
      newNetUsd = this.r2(newNetUsd);
      const newCur = newAcc.currency || 'USD';
      const newAmtPaid = newCur === 'USD' ? newNetUsd : this.r2(newNetUsd * newRate);

      if (oldAccId === newAccId) {
        const diff = this.r2(-(newAmtPaid - oldAmtPaid));
        if (Math.abs(diff) >= 0.005) {
          await this.addAccMove(newAccId, diff, 'ajuste', `Corrección nómina #${rid}`, {ref_type: 'payroll', ref_id: rid});
        }
      } else {
        if (oldAccId && Math.abs(oldAmtPaid) >= 0.005) {
          await this.addAccMove(oldAccId, oldAmtPaid, 'anulacion', `Cambio de cuenta (nómina #${rid})`, {ref_type: 'payroll', ref_id: rid});
        }
        await this.addAccMove(newAccId, -newAmtPaid, 'nomina', `Corrección nómina #${rid}`, {ref_type: 'payroll', ref_id: rid});
      }

      r.period_start = P.p_start || r.period_start;
      r.period_end = P.p_end || r.period_end;
      r.pay_date = P.p_pay_date || r.pay_date || today;
      r.pay_type = P.p_pay_type || r.pay_type;
      r.account_id = newAccId;
      r.account_currency = newCur;
      r.amount_paid = newAmtPaid;
      r.exchange_rate = newRate;
      r.net_usd = newNetUsd;
      r.notes = P.p_notes !== undefined ? (String(P.p_notes || '').trim() || null) : r.notes;
      r.updated_at = now;

      await this.saveTable('payroll_runs', runs);
      await this.saveTable('payroll_items', [...(this.mem.payroll_items || []).filter(i => Number(i.run_id) !== rid), ...newItems], false);
      await this.saveTable('employee_advances', this.mem.employee_advances || [], false);
      await this.addAudit('UPDATE', 'payroll_runs', rid, oldSnap, {net_usd: newNetUsd, account_id: newAccId, items: newItems.length});
      return {data: {ok: true, id: rid, net_usd: newNetUsd}, error: null};
    }

    if (fnName === 'anular_nomina') {
      const rid = Number(P.p_id), r = (this.mem.payroll_runs || []).find(x => Number(x.id) === rid);
      if (r && r.status === 'pagada') {
        r.status = 'anulada';
        r.voided_at = now;
        await this.saveTable('payroll_runs', this.mem.payroll_runs);
        for (const a of (this.mem.employee_advances || [])) if (Number(a.discounted_run_id) === rid) a.discounted_run_id = null;
        await this.saveTable('employee_advances', this.mem.employee_advances || [], false);
        const acc = accById(r.account_id);
        const amt = r.amount_paid != null
          ? this.r2(r.amount_paid)
          : (acc?.currency === 'USD' ? Number(r.net_usd) : this.r2(Number(r.net_usd) * Number(r.exchange_rate || rate)));
        await this.addAccMove(r.account_id, amt, 'anulacion', 'Anulación nómina #' + rid, {ref_type: 'payroll', ref_id: rid});
      }
      return {data: true, error: null};
    }

    // ---- APERTURA DE NEGOCIO (edición directa de saldos iniciales sin generar movimientos de ajuste extra) ----
    if (fnName === 'guardar_apertura_negocio') {
      const fecha = P.p_fecha || this.mem.settings?.[0]?.fecha_apertura || today;
      for (const c of (P.p_cuentas || [])) {
        const a = accById(c.id);
        if (a) a.opening_balance = this.r2(c.opening_balance);
      }
      await this.saveTable('accounts', this.mem.accounts || [], false);

      const curStock = this.computeView('stock_actual');
      let prodsDirty = false;
      let invDirty = false;
      const recalcPids = new Set();
      let moves = this.mem.inventory_movements || [];
      const apAnchorIso = (() => {
        try {
          const d = new Date(fecha + 'T00:05:00-04:00');
          return isNaN(d.getTime()) ? now : d.toISOString();
        } catch (e) { return now; }
      })();

      for (const inv of (P.p_inventario || [])) {
        const pid = Number(inv.product_id);
        const pr = prodById(pid);
        if (pr) {
          if (inv.sale_price_usd != null && Number(inv.sale_price_usd) >= 0) {
            pr.sale_price_usd = this.r4(inv.sale_price_usd);
            prodsDirty = true;
          }
          if (inv.unit_cost_usd != null && Number(inv.unit_cost_usd) >= 0) {
            pr.manual_cost_usd = this.r4(inv.unit_cost_usd);
            if (pr.auto_cost_usd == null) pr.avg_cost_usd = pr.manual_cost_usd;
            prodsDirty = true;
          }
        }
        if (pr && (pr.track_inventory === false || pr.is_service || pr.is_combo)) continue;

        const hasDirectInit = inv.initial_stock !== undefined && inv.initial_stock !== null;
        if (hasDirectInit || P.p_replace_initial) {
          // Modo edición directa: modifica el registro de apertura existente in-place (sin crear un movimiento adicional)
          const targetInit = this.r3(Math.max(0, Number(hasDirectInit ? inv.initial_stock : inv.stock) || 0));
          const hasCost = inv.unit_cost_usd != null && Number(inv.unit_cost_usd) >= 0;
          const targetCost = hasCost ? this.r4(Number(inv.unit_cost_usd)) : Number(pr?.manual_cost_usd ?? pr?.avg_cost_usd ?? 0);

          this.mem.inventory_movements = moves;
          const initMeta = this.getInitialInvMeta(pid);
          const apRows = initMeta.rows || [];

          if (targetInit < 0.0004) {
            if (apRows.length) {
              const delIds = new Set(apRows.map(m => Number(m.id)));
              moves = moves.filter(m => !delIds.has(Number(m.id)));
              invDirty = true;
              recalcPids.add(pid);
            }
          } else if (apRows.length) {
            // Actualizar el registro original (apertura o ajuste inicial previo) in-place y colapsar duplicados
            const keep = apRows[0];
            const extraIds = new Set(apRows.slice(1).map(m => Number(m.id)));
            if (extraIds.size) {
              moves = moves.filter(m => !extraIds.has(Number(m.id)));
              invDirty = true;
            }
            if (Math.abs(Number(keep.quantity) - targetInit) >= 0.0004) {
              keep.quantity = targetInit;
              invDirty = true;
            }
            if (hasCost && Math.abs(Number(keep.unit_cost_usd ?? -1) - targetCost) >= 0.00005) {
              keep.unit_cost_usd = targetCost;
              invDirty = true;
            }
            if (keep.ref_type !== 'apertura') {
              keep.ref_type = 'apertura';
              keep.ref_id = null;
              invDirty = true;
            }
            keep.notes = 'Inventario inicial';
            if (invDirty) recalcPids.add(pid);
          } else {
            // Primer dato de inventario inicial para este producto: crear un único registro de apertura
            moves.push({
              id: this.nextId('inventory_movements'),
              _uid: this.genUid('inventory_movements'),
              product_id: pid,
              movement_type: 'ajuste',
              quantity: targetInit,
              unit_cost_usd: targetCost,
              ref_type: 'apertura',
              ref_id: null,
              notes: 'Inventario inicial',
              created_at: apAnchorIso
            });
            invDirty = true;
            recalcPids.add(pid);
          }
        } else if (inv.stock != null) {
          // Compatibilidad hacia atrás con sincronizaciones previas
          const st = curStock.find(s => Number(s.product_id) === pid);
          const delta = this.r3(Number(inv.stock) - Number(st?.stock || 0));
          if (Math.abs(delta) >= 0.0004) {
            await this.addInvMove(pid, delta, inv.unit_cost_usd, 'ajuste', 'apertura', null, 'Inventario inicial', inv.unit_cost_usd != null);
            moves = this.mem.inventory_movements || [];
          }
        }
      }
      if (invDirty) {
        this.mem.inventory_movements = moves;
        await this.saveTable('inventory_movements', moves, false);
      }
      if (prodsDirty) await this.saveTable('products', this.mem.products || [], false);
      for (const pid of recalcPids) {
        await this.recalcularCostos(pid);
      }

      const findOrCreateParty = async (name, isCust, isSup) => {
        const nm = String(name || '').trim();
        if (!nm) return null;
        let p = (this.mem.parties || []).find(x => x.name.toLowerCase() === nm.toLowerCase());
        if (!p) {
          p = {id: this.nextId('parties'), _uid: this.genUid('parties'), name: nm, is_customer: isCust, is_supplier: isSup, active: true, created_at: now};
          this.mem.parties.push(p);
          await this.saveTable('parties', this.mem.parties, false);
        } else {
          if (isCust) p.is_customer = true;
          if (isSup) p.is_supplier = true;
        }
        return p.id;
      };

      const cxcList = P.p_por_cobrar || P.p_cxc || [];
      let salesAdded = false;
      for (const cxc of cxcList) {
        const amt = this.r2(cxc.amount_usd); if (!(amt > 0)) continue;
        const cid = cxc.customer_id || cxc.party_id || await findOrCreateParty(cxc.customer_name || cxc.party_name, true, false);
        this.mem.sales.unshift({id: this.nextId('sales'), _uid: this.genUid('sales'), customer_id: cid, sale_date: fecha, doc_type: 'nota_entrega', iva_percent: 0, exchange_rate: rate, subtotal_usd: amt, discount_usd: 0, tax_usd: 0, total_usd: amt, status: 'pendiente', due_date: cxc.due_date || null, notes: 'Saldo inicial por cobrar' + (cxc.note ? ': ' + cxc.note : ''), created_at: now});
        salesAdded = true;
      }
      const cxpList = P.p_por_pagar || P.p_cxp || [];
      let pursAdded = false;
      for (const cxp of cxpList) {
        const amt = this.r2(cxp.amount_usd); if (!(amt > 0)) continue;
        const sid = cxp.supplier_id || cxp.party_id || await findOrCreateParty(cxp.supplier_name || cxp.party_name, false, true);
        this.mem.purchases.unshift({id: this.nextId('purchases'), _uid: this.genUid('purchases'), supplier_id: sid, purchase_date: fecha, currency: 'USD', exchange_rate: rate, subtotal_usd: amt, tax_usd: 0, apply_iva: false, iva_percent: 0, total_usd: amt, status: 'registrada', due_date: cxp.due_date || null, notes: 'Saldo inicial por pagar' + (cxp.note ? ': ' + cxp.note : ''), created_at: now});
        pursAdded = true;
      }
      if (salesAdded) await this.saveTable('sales', this.mem.sales || [], false);
      if (pursAdded) await this.saveTable('purchases', this.mem.purchases || [], false);

      // Calcular el Capital Inicial REAL usando solo datos de apertura (sin mezclar ventas/ganancias posteriores)
      const initCajaUsd = (this.mem.accounts || [])
        .filter(a => a.active !== false)
        .reduce((s, a) => s + this.toUsdLocal(Number(a.opening_balance || 0), a.currency, rate), 0);
      const initInvUsd = (this.mem.products || [])
        .filter(pr => pr && pr.active !== false && !pr.is_service && !pr.is_combo && pr.track_inventory !== false)
        .reduce((s, pr) => {
          const im = this.getInitialInvMeta(pr.id);
          if (!(im.qty > 0)) return s;
          const uc = Number(im.cost ?? pr.manual_cost_usd ?? pr.avg_cost_usd ?? 0);
          return s + im.qty * uc;
        }, 0);
      const initCxcUsd = (this.mem.sales || [])
        .filter(v => v.status !== 'anulada' && /^saldo inicial por cobrar/i.test(String(v.notes || '')))
        .reduce((s, v) => s + Number(v.total_usd || 0), 0);
      const initCxpUsd = (this.mem.purchases || [])
        .filter(b => b.status !== 'anulada' && /^saldo inicial por pagar/i.test(String(b.notes || '')))
        .reduce((s, b) => s + Number(b.total_usd || 0), 0);

      const cap = this.r2(initCajaUsd + initInvUsd + initCxcUsd - initCxpUsd);
      if (this.mem.settings?.[0]) {
        Object.assign(this.mem.settings[0], {apertura_completada: true, fecha_apertura: fecha, capital_inicial_usd: cap, updated_at: now});
        await this.saveTable('settings', this.mem.settings);
      }
      return {data: {capital_inicial_usd: cap, caja_usd: this.r2(initCajaUsd), inv_usd: this.r2(initInvUsd), cxc_usd: this.r2(initCxcUsd), cxp_usd: this.r2(initCxpUsd)}, error: null};
    }


    // ---- PRÉSTAMOS DEL NEGOCIO (Recibidos de bancos/terceros y Otorgados desde caja) ----
    if (fnName === 'registrar_prestamo') {
      const lid = this.nextId('loans');
      const kind = P.p_kind === 'otorgado' ? 'otorgado' : 'recibido';
      const debtCur = P.p_debt_currency === 'VES' ? 'VES' : 'USD';
      const principal = this.r2(Math.max(0, Number(P.p_principal_amount ?? P.p_principal_usd ?? 0)));
      const alreadyPaid = this.r2(Math.min(principal, Math.max(0, Number(P.p_already_paid_amount ?? P.p_already_paid_usd ?? 0))));
      if (!(principal > 0)) return {data: null, error: new Error('El monto del préstamo debe ser mayor que cero')};
      const lender = String(P.p_lender_name || '').trim() || (kind === 'recibido' ? 'Préstamo recibido' : 'Préstamo otorgado');
      const moveCash = !!P.p_move_cash;
      let initAmt = 0, initCur = null, accId = P.p_account_id ? Number(P.p_account_id) : null;
      const effRate = Number(P.p_rate || (typeof S !== 'undefined' ? S.rate : 0) || 0);

      if (moveCash) {
        const acc = accById(accId);
        if (!acc) return {data: null, error: new Error('Selecciona una cuenta válida para registrar el movimiento de caja')};
        initCur = acc.currency || 'USD';
        const netCap = Math.max(0, principal - alreadyPaid);
        if (initCur !== debtCur) {
          if (!(effRate > 0)) return {data: null, error: new Error('Indica una tasa de cambio válida para convertir entre moneda principal y bolívares')};
          initAmt = initCur === 'VES' ? this.r2(netCap * effRate) : this.r2(netCap / effRate);
        } else {
          initAmt = this.r2(netCap);
        }
        if (initAmt > 0) {
          const signed = kind === 'recibido' ? initAmt : -initAmt;
          await this.addAccMove(acc.id, signed, 'prestamo', (kind === 'recibido' ? 'Préstamo recibido: ' : 'Préstamo otorgado: ') + lender);
        }
      }

      const rem = this.r2(principal - alreadyPaid);
      const safeRate = effRate > 0 ? effRate : 1;
      const principalUsd = debtCur === 'VES' ? this.r2(principal / safeRate) : principal;
      const alreadyUsd = debtCur === 'VES' ? this.r2(alreadyPaid / safeRate) : alreadyPaid;

      const row = {
        id: lid,
        kind,
        debt_currency: debtCur,
        lender_name: lender,
        phone: P.p_phone ? String(P.p_phone).trim() : null,
        principal_amount: principal,
        paid_principal_amount: alreadyPaid,
        paid_interest_amount: 0,
        principal_usd: principalUsd,
        paid_principal_usd: alreadyUsd,
        paid_interest_usd: 0,
        exchange_rate: safeRate,
        start_date: P.p_start_date || today,
        next_due_date: rem <= 0.01 ? null : (P.p_next_due_date || null),
        account_id: accId,
        moved_cash_on_create: moveCash,
        initial_cash_amount: initAmt,
        initial_cash_currency: initCur,
        status: rem <= 0.01 ? 'pagado' : 'activo',
        notes: P.p_notes ? String(P.p_notes).trim() : null,
        created_at: now
      };
      const loans = this.mem.loans || [];
      loans.unshift(row);
      await this.saveTable('loans', loans);
      await this.addAudit('INSERT', 'loans', lid, null, row);
      return {data: lid, error: null};
    }

    if (fnName === 'registrar_cuota_prestamo') {
      const lid = Number(P.p_loan_id);
      const loan = (this.mem.loans || []).find(x => Number(x.id) === lid);
      if (!loan || loan.status === 'anulado') return {data: null, error: new Error('Préstamo no encontrado o anulado')};
      const acc = accById(P.p_account_id);
      if (!acc) return {data: null, error: new Error('Selecciona una cuenta válida')};

      const debtCur = loan.debt_currency === 'VES' ? 'VES' : 'USD';
      const accCur = acc.currency || 'USD';
      const needRate = (accCur !== debtCur) || (accCur === 'VES') || (debtCur === 'VES');
      const effRate = Number(P.p_rate || (typeof S !== 'undefined' ? S.rate : 0) || 0);
      if (accCur !== debtCur && !(effRate > 0)) {
        return {data: null, error: new Error('Indica una tasa de cambio válida para convertir entre moneda principal y bolívares')};
      }
      const safeRate = effRate > 0 ? effRate : (Number(loan.exchange_rate || 1) || 1);

      const capDebt = this.r2(Math.max(0, Number(P.p_principal_debt ?? P.p_principal_usd ?? 0)));
      const intDebt = this.r2(Math.max(0, Number(P.p_interest_debt ?? P.p_interest_usd ?? 0)));
      const totDebt = this.r2(capDebt + intDebt);
      if (!(totDebt > 0)) return {data: null, error: new Error('Indica un monto mayor que cero')};

      const loanPrincipal = Number(loan.principal_amount ?? loan.principal_usd ?? 0);
      const loanPaid = Number(loan.paid_principal_amount ?? loan.paid_principal_usd ?? 0);
      const remBefore = this.r2(Math.max(0, loanPrincipal - loanPaid));
      if (capDebt > remBefore + 0.02) {
        return {data: null, error: new Error(`El abono a capital (${capDebt}) supera el saldo pendiente (${remBefore}).`)};
      }

      const amtOrig = (P.p_amount_orig != null && Number(P.p_amount_orig) > 0)
        ? this.r2(Number(P.p_amount_orig))
        : (accCur === debtCur ? totDebt : (accCur === 'VES' ? this.r2(totDebt * safeRate) : this.r2(totDebt / safeRate)));

      const capUsd = debtCur === 'VES' ? this.r2(capDebt / safeRate) : capDebt;
      const intUsd = debtCur === 'VES' ? this.r2(intDebt / safeRate) : intDebt;
      const totUsd = this.r2(capUsd + intUsd);
      const payDate = P.p_date || today;
      const payId = this.nextId('loan_payments');

      // Movimiento real de dinero en la cuenta elegida
      const signedCash = loan.kind === 'recibido' ? -amtOrig : amtOrig;
      const mvNote = (loan.kind === 'recibido' ? 'Pago préstamo: ' : 'Cobro préstamo: ') + loan.lender_name + (P.p_reference ? ' (Ref: ' + P.p_reference + ')' : '');
      await this.addAccMove(acc.id, signedCash, 'prestamo', mvNote);

      // Si es préstamo recibido con interés opcional, registrar SOLO el interés como gasto financiero (sin mover caja doble)
      let expenseId = null;
      if (loan.kind === 'recibido' && intDebt > 0.004 && intUsd > 0.004) {
        const etypes = this.mem.expense_types || [];
        let intType = etypes.find(t => /inter[eé]s/i.test(String(t.name || '')) && t.active !== false);
        if (!intType) {
          intType = {id: this.nextId('expense_types'), name: 'Intereses de préstamos', is_fixed: false, in_sales_cost: false, active: true};
          etypes.push(intType);
          await this.saveTable('expense_types', etypes, false);
        }
        expenseId = this.nextId('expenses');
        const exps = this.mem.expenses || [];
        const intOrigAcc = accCur === debtCur ? intDebt : (accCur === 'VES' ? this.r2(intDebt * safeRate) : this.r2(intDebt / safeRate));
        exps.unshift({
          id: expenseId,
          expense_type_id: intType.id,
          description: `Interés préstamo #${lid} (${loan.lender_name})`,
          account_id: null,
          currency: accCur,
          amount: intOrigAcc,
          amount_usd: intUsd,
          exchange_rate: safeRate,
          expense_date: payDate,
          status: 'registrado',
          loan_id: lid,
          loan_payment_id: payId,
          created_at: now
        });
        await this.saveTable('expenses', exps, false);
      }

      const payRow = {
        id: payId,
        loan_id: lid,
        payment_date: payDate,
        account_id: acc.id,
        currency: accCur,
        debt_currency: debtCur,
        exchange_rate: safeRate,
        principal_debt: capDebt,
        interest_debt: intDebt,
        total_debt: totDebt,
        principal_usd: capUsd,
        interest_usd: intUsd,
        total_usd: totUsd,
        amount_orig: amtOrig,
        expense_id: expenseId,
        reference: P.p_reference ? String(P.p_reference).trim() : null,
        note: P.p_note ? String(P.p_note).trim() : null,
        status: 'activo',
        created_at: now
      };
      const lp = this.mem.loan_payments || [];
      lp.unshift(payRow);
      await this.saveTable('loan_payments', lp, false);

      loan.debt_currency = debtCur;
      loan.principal_amount = loanPrincipal;
      loan.paid_principal_amount = this.r2(Math.min(loanPrincipal, loanPaid + capDebt));
      loan.paid_interest_amount = this.r2(Number(loan.paid_interest_amount ?? loan.paid_interest_usd ?? 0) + intDebt);
      loan.paid_principal_usd = debtCur === 'USD'
        ? loan.paid_principal_amount
        : this.r2(Number(loan.paid_principal_usd || 0) + capUsd);
      loan.paid_interest_usd = this.r2(Number(loan.paid_interest_usd || 0) + intUsd);
      loan.paid_installments = (Number(loan.paid_installments) || 0) + 1;

      const remAfter = this.r2(Math.max(0, loanPrincipal - loan.paid_principal_amount));
      if (remAfter <= 0.01) {
        loan.status = 'pagado';
        loan.next_due_date = null;
      } else {
        loan.status = 'activo';
        if (P.p_next_due_date !== undefined) loan.next_due_date = P.p_next_due_date || null;
      }
      await this.saveTable('loans', this.mem.loans);
      await this.addAudit('INSERT', 'loan_payments', payId, null, {loan_id: lid, principal: capDebt, interest: intDebt, currency: debtCur});
      return {data: {payment_id: payId, remaining: remAfter, debt_currency: debtCur, status: loan.status}, error: null};
    }

    if (fnName === 'anular_cuota_prestamo') {
      const pid = Number(P.p_id);
      const p = (this.mem.loan_payments || []).find(x => Number(x.id) === pid);
      if (!p || p.status === 'anulado') return {data: true, error: null};
      const loan = (this.mem.loans || []).find(x => Number(x.id) === Number(p.loan_id));
      p.status = 'anulado';
      await this.saveTable('loan_payments', this.mem.loan_payments, false);

      if (p.account_id && Number(p.amount_orig || 0) > 0) {
        const revSigned = loan?.kind === 'recibido' ? Number(p.amount_orig) : -Number(p.amount_orig);
        await this.addAccMove(p.account_id, revSigned, 'anulacion', 'Anulación pago préstamo #' + (p.loan_id || ''));
      }
      if (p.expense_id) {
        const ex = (this.mem.expenses || []).find(x => Number(x.id) === Number(p.expense_id));
        if (ex) { ex.status = 'anulado'; await this.saveTable('expenses', this.mem.expenses, false); }
      }
      if (loan) {
        const capBack = Number(p.principal_debt ?? p.principal_usd ?? 0);
        const intBack = Number(p.interest_debt ?? p.interest_usd ?? 0);
        const curPaidAmt = Number(loan.paid_principal_amount ?? loan.paid_principal_usd ?? 0);
        const curPaidInt = Number(loan.paid_interest_amount ?? loan.paid_interest_usd ?? 0);
        loan.paid_principal_amount = this.r2(Math.max(0, curPaidAmt - capBack));
        loan.paid_interest_amount = this.r2(Math.max(0, curPaidInt - intBack));
        loan.paid_principal_usd = this.r2(Math.max(0, Number(loan.paid_principal_usd || 0) - Number(p.principal_usd || 0)));
        loan.paid_interest_usd = this.r2(Math.max(0, Number(loan.paid_interest_usd || 0) - Number(p.interest_usd || 0)));
        loan.paid_installments = Math.max(0, (Number(loan.paid_installments) || 0) - 1);
        if (loan.status === 'pagado') loan.status = 'activo';
        await this.saveTable('loans', this.mem.loans);
      }
      return {data: true, error: null};
    }

    if (fnName === 'anular_prestamo') {
      const lid = Number(P.p_id);
      const loan = (this.mem.loans || []).find(x => Number(x.id) === lid);
      if (!loan || loan.status === 'anulado') return {data: true, error: null};
      const activePays = (this.mem.loan_payments || []).filter(p => Number(p.loan_id) === lid && p.status !== 'anulado');
      for (const p of activePays) {
        await this.execRpc('anular_cuota_prestamo', {p_id: p.id});
      }
      if (loan.moved_cash_on_create && loan.account_id && Number(loan.initial_cash_amount || 0) > 0) {
        const revInit = loan.kind === 'recibido' ? -Number(loan.initial_cash_amount) : Number(loan.initial_cash_amount);
        await this.addAccMove(loan.account_id, revInit, 'anulacion', 'Anulación préstamo #' + lid + ' (' + loan.lender_name + ')');
      }
      loan.status = 'anulado';
      loan.next_due_date = null;
      await this.saveTable('loans', this.mem.loans);
      await this.addAudit('UPDATE', 'loans', lid, {status: 'activo'}, {status: 'anulado'});
      return {data: true, error: null};
    }

    if (fnName === 'eliminar_prestamo') {
      const lid = Number(P.p_id);
      const loan = (this.mem.loans || []).find(x => Number(x.id) === lid);
      if (!loan) return {data: true, error: null};
      if (loan.status !== 'anulado') {
        await this.execRpc('anular_prestamo', {p_id: lid});
      }
      this.mem.loan_payments = (this.mem.loan_payments || []).filter(p => Number(p.loan_id) !== lid);
      this.mem.loans = (this.mem.loans || []).filter(x => Number(x.id) !== lid);
      await this.saveTable('loan_payments', this.mem.loan_payments, false);
      await this.saveTable('loans', this.mem.loans);
      return {data: true, error: null};
    }

    // ---- BORRAR SOLO DATOS DE EJEMPLO (limpieza integral sin romper datos reales) ----
    if (fnName === 'borrar_ejemplos') {
      const isDemoName = (n) => /\(ejemplo\)/i.test(String(n || ''));
      const isD = (r, nmField = '') => !!(r && (r.is_demo === true || (nmField && isDemoName(r[nmField]))));

      // 1. Identificar y borrar transacciones demo (ventas, compras, producciones, cotizaciones, pedidos, gastos, préstamos, pagos, movimientos)
      const demoSaleIds = new Set((this.mem.sales || []).filter(r => isD(r, 'notes')).map(r => Number(r.id)));
      const demoPurIds = new Set((this.mem.purchases || []).filter(r => isD(r, 'notes')).map(r => Number(r.id)));
      const demoProdOrdIds = new Set((this.mem.production_orders || []).filter(r => isD(r, 'notes')).map(r => Number(r.id)));
      const demoQuoteIds = new Set((this.mem.quotes || []).filter(r => isD(r, 'notes')).map(r => Number(r.id)));
      const demoOrderIds = new Set((this.mem.orders || []).filter(r => isD(r, 'notes')).map(r => Number(r.id)));
      const demoLoanIds = new Set((this.mem.loans || []).filter(r => isD(r, 'lender_name')).map(r => Number(r.id)));
      const demoExpIds = new Set((this.mem.expenses || []).filter(r => isD(r, 'description')).map(r => Number(r.id)));
      const demoRecExpIds = new Set((this.mem.recurring_expenses || []).filter(r => isD(r, 'name')).map(r => Number(r.id)));
      const demoRetIds = new Set((this.mem.sale_returns || []).filter(r => r.is_demo === true || demoSaleIds.has(Number(r.sale_id))).map(r => Number(r.id)));

      this.mem.sales = (this.mem.sales || []).filter(r => !demoSaleIds.has(Number(r.id)));
      this.mem.sale_items = (this.mem.sale_items || []).filter(r => r.is_demo !== true && !demoSaleIds.has(Number(r.sale_id)));
      this.mem.sale_returns = (this.mem.sale_returns || []).filter(r => !demoRetIds.has(Number(r.id)));
      this.mem.sale_return_items = (this.mem.sale_return_items || []).filter(r => r.is_demo !== true && !demoRetIds.has(Number(r.return_id)));

      this.mem.purchases = (this.mem.purchases || []).filter(r => !demoPurIds.has(Number(r.id)));
      this.mem.purchase_items = (this.mem.purchase_items || []).filter(r => r.is_demo !== true && !demoPurIds.has(Number(r.purchase_id)));

      this.mem.production_orders = (this.mem.production_orders || []).filter(r => !demoProdOrdIds.has(Number(r.id)));
      this.mem.production_items = (this.mem.production_items || []).filter(r => r.is_demo !== true && !demoProdOrdIds.has(Number(r.production_id)));

      this.mem.quotes = (this.mem.quotes || []).filter(r => !demoQuoteIds.has(Number(r.id)));
      this.mem.quote_items = (this.mem.quote_items || []).filter(r => r.is_demo !== true && !demoQuoteIds.has(Number(r.quote_id)));

      this.mem.orders = (this.mem.orders || []).filter(r => !demoOrderIds.has(Number(r.id)));
      this.mem.order_items = (this.mem.order_items || []).filter(r => r.is_demo !== true && !demoOrderIds.has(Number(r.order_id)));

      this.mem.loans = (this.mem.loans || []).filter(r => !demoLoanIds.has(Number(r.id)));
      this.mem.loan_payments = (this.mem.loan_payments || []).filter(r => r.is_demo !== true && !demoLoanIds.has(Number(r.loan_id)));

      this.mem.expenses = (this.mem.expenses || []).filter(r => !demoExpIds.has(Number(r.id)));
      this.mem.recurring_expenses = (this.mem.recurring_expenses || []).filter(r => !demoRecExpIds.has(Number(r.id)));

      this.mem.payments = (this.mem.payments || []).filter(r =>
        r.is_demo !== true &&
        !(r.sale_id != null && demoSaleIds.has(Number(r.sale_id))) &&
        !(r.purchase_id != null && demoPurIds.has(Number(r.purchase_id)))
      );
      this.mem.account_movements = (this.mem.account_movements || []).filter(r => r.is_demo !== true && !isDemoName(r.note));
      this.mem.inventory_movements = (this.mem.inventory_movements || []).filter(r =>
        r.is_demo !== true &&
        !isDemoName(r.notes) &&
        !/stock de ejemplo/i.test(String(r.notes || '')) &&
        !(r.ref_type === 'sale' && demoSaleIds.has(Number(r.ref_id))) &&
        !(r.ref_type === 'purchase' && demoPurIds.has(Number(r.ref_id))) &&
        !(r.ref_type === 'production' && demoProdOrdIds.has(Number(r.ref_id)))
      );

      // 2. Borrar fórmulas demo (si una fórmula demo tiene órdenes reales, solo desactivarla)
      const realRecIds = new Set((this.mem.production_orders || []).map(o => Number(o.recipe_id)).filter(Boolean));
      const demoRecipes = (this.mem.recipes || []).filter(r => isD(r, 'name'));
      let removedFormulas = 0, hiddenRefs = 0;
      const delRecIds = new Set();
      demoRecipes.forEach(r => {
        if (realRecIds.has(Number(r.id))) {
          r.active = false; r.is_demo = false; hiddenRefs++;
        } else {
          delRecIds.add(Number(r.id)); removedFormulas++;
        }
      });
      this.mem.recipes = (this.mem.recipes || []).filter(r => !delRecIds.has(Number(r.id)));
      this.mem.recipe_items = (this.mem.recipe_items || []).filter(r => r.is_demo !== true && !delRecIds.has(Number(r.recipe_id)));

      // 3. Borrar productos demo (si algún producto demo fue usado en una operación REAL, desactivarlo sin romper historial)
      const realProdIds = new Set();
      (this.mem.sale_items || []).forEach(x => { if (x.product_id) realProdIds.add(Number(x.product_id)); });
      (this.mem.purchase_items || []).forEach(x => { if (x.product_id) realProdIds.add(Number(x.product_id)); });
      (this.mem.quote_items || []).forEach(x => { if (x.product_id) realProdIds.add(Number(x.product_id)); });
      (this.mem.order_items || []).forEach(x => { if (x.product_id) realProdIds.add(Number(x.product_id)); });
      (this.mem.recipe_items || []).forEach(x => { if (x.product_id) realProdIds.add(Number(x.product_id)); });
      (this.mem.recipes || []).forEach(x => { if (x.product_id) realProdIds.add(Number(x.product_id)); });
      (this.mem.production_orders || []).forEach(x => { if (x.product_id) realProdIds.add(Number(x.product_id)); });
      (this.mem.production_items || []).forEach(x => { if (x.product_id) realProdIds.add(Number(x.product_id)); });
      (this.mem.inventory_movements || []).forEach(x => { if (x.product_id) realProdIds.add(Number(x.product_id)); });

      const delProdIds = new Set();
      let removedProds = 0;
      (this.mem.products || []).forEach(p => {
        if (!isD(p, 'name')) return;
        if (realProdIds.has(Number(p.id))) {
          p.active = false; p.is_demo = false; hiddenRefs++;
        } else {
          delProdIds.add(Number(p.id)); removedProds++;
        }
      });
      this.mem.products = (this.mem.products || []).filter(p => !delProdIds.has(Number(p.id)));
      this.mem.inventory_movements = (this.mem.inventory_movements || []).filter(m => !delProdIds.has(Number(m.product_id)));
      if (delProdIds.size && Array.isArray(this.mem.price_lists)) {
        let plChanged = false;
        this.mem.price_lists.forEach(pl => {
          if (pl.custom_prices && typeof pl.custom_prices === 'object') {
            delProdIds.forEach(pid => {
              if (Object.prototype.hasOwnProperty.call(pl.custom_prices, String(pid))) {
                delete pl.custom_prices[String(pid)];
                plChanged = true;
              }
            });
          }
        });
        if (plChanged) await this.saveTable('price_lists', this.mem.price_lists, false);
      }

      // 4. Borrar clientes / proveedores demo (si tienen operación real, solo desactivar)
      const realPartyIds = new Set();
      (this.mem.sales || []).forEach(x => { if (x.customer_id) realPartyIds.add(Number(x.customer_id)); });
      (this.mem.purchases || []).forEach(x => { if (x.supplier_id) realPartyIds.add(Number(x.supplier_id)); });
      (this.mem.quotes || []).forEach(x => { if (x.customer_id) realPartyIds.add(Number(x.customer_id)); });
      (this.mem.orders || []).forEach(x => { if (x.customer_id) realPartyIds.add(Number(x.customer_id)); });

      const delPartyIds = new Set();
      let removedParties = 0;
      (this.mem.parties || []).forEach(p => {
        if (!isD(p, 'name')) return;
        if (realPartyIds.has(Number(p.id))) {
          p.active = false; p.is_demo = false; hiddenRefs++;
        } else {
          delPartyIds.add(Number(p.id)); removedParties++;
        }
      });
      this.mem.parties = (this.mem.parties || []).filter(p => !delPartyIds.has(Number(p.id)));

      // 5. Borrar empleados demo (si tienen nómina/adelanto real, solo desactivar)
      const realEmpIds = new Set();
      (this.mem.payroll_items || []).forEach(x => { if (x.employee_id) realEmpIds.add(Number(x.employee_id)); });
      (this.mem.employee_advances || []).forEach(x => { if (x.employee_id) realEmpIds.add(Number(x.employee_id)); });
      const delEmpIds = new Set();
      let removedEmps = 0;
      (this.mem.employees || []).forEach(e => {
        if (!isD(e, 'name')) return;
        if (realEmpIds.has(Number(e.id))) {
          e.active = false; e.is_demo = false; hiddenRefs++;
        } else {
          delEmpIds.add(Number(e.id)); removedEmps++;
        }
      });
      this.mem.employees = (this.mem.employees || []).filter(e => !delEmpIds.has(Number(e.id)));

      // 6. Si el negocio quedó sin operaciones reales, re-habilitar la tarjeta de Saldos Iniciales (Apertura)
      const hasRealOps = (this.mem.sales || []).length > 0 || (this.mem.purchases || []).length > 0 || (this.mem.products || []).filter(p => p.active !== false).length > 0;
      if (!hasRealOps && this.mem.settings?.[0]) {
        this.mem.settings[0].apertura_completada = false;
        this.mem.settings[0].capital_inicial_usd = 0;
      }

      // 7. Recalcular costos, ajustar secuencias limpias (para empezar en #1 si quedó vacío) y persistir todo
      await this.recalcularCostos();
      const touchedTables = [
        'products', 'parties', 'employees', 'recipes', 'recipe_items',
        'production_orders', 'production_items', 'sales', 'sale_items', 'sale_returns', 'sale_return_items',
        'purchases', 'purchase_items', 'payments', 'expenses', 'recurring_expenses',
        'quotes', 'quote_items', 'orders', 'order_items', 'loans', 'loan_payments',
        'account_movements', 'inventory_movements'
      ];
      for (const t of touchedTables) {
        this.seqs[t] = (this.mem[t] || []).reduce((m, r) => Math.max(m, Number(r.id) || 0), 0);
        await this.saveTable(t, this.mem[t] || [], false);
      }
      await this.saveTable('settings', this.mem.settings || []);

      return {
        data: {
          productos: removedProds,
          contactos: removedParties,
          formulas: removedFormulas,
          ventas: demoSaleIds.size,
          compras: demoPurIds.size,
          gastos: demoExpIds.size + demoRecExpIds.size,
          cotizaciones: demoQuoteIds.size,
          pedidos: demoOrderIds.size,
          producciones: demoProdOrdIds.size,
          empleados: removedEmps,
          prestamos: demoLoanIds.size,
          ocultos_con_historial: hiddenRefs
        },
        error: null
      };
    }

    // ---- REINICIAR SISTEMA ----
    if (fnName === 'reiniciar_sistema') {
      if (String(P.p_frase || '').trim() !== 'BORRAR TODO') return {data: null, error: new Error('Frase de confirmación incorrecta')};

      if (P.p_nivel === 'todo') {
        // Borrado total de fábrica: elimina TODAS las tablas, ejemplos, configuraciones y PIN local (conserva tu licencia)
        for (const t of LDB_BASE_TABLES) {
          this.mem[t] = [];
          this.seqs[t] = 0;
          await this.idbPut('tables', [], t);
        }
        this.meta.rev = 0;
        this.meta.updatedAt = now;
        this.meta.dirtySinceBackup = 0;
        await this.idbPut('kv', this.seqs, 'seqs');
        await this.idbPut('kv', this.meta, 'meta');
        try {
          ['gdn_owner_pin_v1', 'gdn_owner_pin_rec_v1', 'gdn_staff_mode_v1', 'gdn_staff_perms_v1', 'gdn_rules_v25', 'gdn_last_backup_at'].forEach(k => localStorage.removeItem(k));
        } catch (e) {}
        return {data: true, error: null};
      }

      const movTables = ['sales', 'sale_items', 'sale_returns', 'sale_return_items', 'purchases', 'purchase_items', 'payments', 'expenses', 'account_movements', 'inventory_movements', 'inventory_adjustments', 'production_orders', 'production_items', 'quotes', 'quote_items', 'orders', 'order_items', 'employee_advances', 'payroll_runs', 'payroll_items', 'cash_closings', 'loans', 'loan_payments', 'audit_log'];
      for (const t of movTables) { this.mem[t] = []; this.seqs[t] = 0; await this.idbPut('tables', [], t); }
      (this.mem.accounts || []).forEach(a => { a.opening_balance = 0; });

      // También limpiar cualquier producto, fórmula, contacto, empleado o gasto fijo de ejemplo
      const isDemoName = (n) => /\(ejemplo\)/i.test(String(n || ''));
      const keepReal = (r, f = 'name') => !(r && (r.is_demo === true || isDemoName(r[f])));
      this.mem.products = (this.mem.products || []).filter(p => keepReal(p, 'name'));
      this.mem.parties = (this.mem.parties || []).filter(p => keepReal(p, 'name'));
      const keptRecIds = new Set((this.mem.recipes || []).filter(r => keepReal(r, 'name')).map(r => Number(r.id)));
      this.mem.recipes = (this.mem.recipes || []).filter(r => keptRecIds.has(Number(r.id)));
      this.mem.recipe_items = (this.mem.recipe_items || []).filter(ri => ri.is_demo !== true && keptRecIds.has(Number(ri.recipe_id)));
      this.mem.employees = (this.mem.employees || []).filter(e => keepReal(e, 'name'));
      this.mem.recurring_expenses = (this.mem.recurring_expenses || []).filter(e => keepReal(e, 'name'));
      await this.saveTable('recipes', this.mem.recipes || [], false);
      await this.saveTable('recipe_items', this.mem.recipe_items || [], false);
      await this.saveTable('employees', this.mem.employees || [], false);
      this.mem.products.forEach(p => { p.auto_cost_usd = null; p.avg_cost_usd = Number(p.manual_cost_usd || 0); });
      (this.mem.recurring_expenses || []).forEach(r => { r.last_paid_ym = null; r.last_paid_at = null; });

      if (this.mem.settings?.[0]) {
        this.mem.settings[0].apertura_completada = false;
        this.mem.settings[0].capital_inicial_usd = 0;
      }
      await this.saveTable('accounts', this.mem.accounts || [], false);
      await this.saveTable('products', this.mem.products || [], false);
      await this.saveTable('parties', this.mem.parties || [], false);
      await this.saveTable('recurring_expenses', this.mem.recurring_expenses || [], false);
      await this.saveTable('settings', this.mem.settings || []);
      return {data: true, error: null};
    }

    return {data: true, error: null};
  },

  // ---------- Exportación y Restauración 100% FULL (44 tablas + fotos + logo + PIN/permisos/preferencias + sync) ----------
  async exportFullJson() {
    await this.ensureReady();
    const tablas = {};
    LDB_BASE_TABLES.forEach(t => { tablas[t] = this.mem[t] || []; });
    const preferencias = {};
    LDB_PREF_KEYS.forEach(k => {
      try {
        const val = localStorage.getItem(k);
        if (val !== null) preferencias[k] = val;
      } catch (e) {}
    });
    const nowIso = new Date().toISOString();
    this.meta.lastBackupAt = nowIso;
    this.meta.dirtySinceBackup = 0;
    await this.idbPut('kv', this.meta, 'meta');
    try { localStorage.setItem('gdn_last_backup_at', nowIso); } catch (e) {}
    return {
      format: 'gestor_emprendedor_v2_full',
      fecha: nowIso,
      rev: this.meta.rev || 1,
      deviceId: this.meta.deviceId,
      sync: {
        epoch: this.sync.epoch,
        appliedOpIds: (this.sync.appliedOpIds || []).slice(-1500)
      },
      preferencias,
      tablas
    };
  },

  async importFullJson(data, opts = {}) {
    await this.ensureReady();
    if (!data || typeof data !== 'object' || !data.tablas || typeof data.tablas !== 'object') {
      throw new Error('El archivo no es un respaldo válido de Gestor de Negocio');
    }
    if (!Array.isArray(data.tablas.settings) || !data.tablas.settings.length) {
      throw new Error('El respaldo no contiene la configuración del negocio');
    }
    for (const t of LDB_BASE_TABLES) {
      const arr = Array.isArray(data.tablas[t]) ? data.tablas[t] : [];
      if (t !== 'audit_log') {
        arr.forEach(r => { if (r && r.id != null && !r._uid) r._uid = `base_${t}_${r.id}`; });
      }
      this.mem[t] = arr;
      this.seqs[t] = arr.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0);
      await this.idbPut('tables', arr, t);
    }
    if (this.mem.settings[0]) this.mem.settings[0].onboarding_done = true;
    await this.idbPut('tables', this.mem.settings, 'settings');

    // Restaurar preferencias locales (PIN de dueño, permisos empleado, reglas, etiquetas, ventas en espera, tema) sin tocar la licencia ni el deviceId
    if (data.preferencias && typeof data.preferencias === 'object') {
      LDB_PREF_KEYS.forEach(k => {
        if (Object.prototype.hasOwnProperty.call(data.preferencias, k) && data.preferencias[k] != null) {
          try { localStorage.setItem(k, String(data.preferencias[k])); } catch (e) {}
        }
      });
      try {
        const tm = data.preferencias.tema;
        if (tm) document.documentElement.setAttribute('data-theme', tm);
      } catch (e) {}
    }

    const nextEpoch = opts.newEpoch
      ? this.genUid('ep')
      : (data.sync?.epoch || this.genUid('ep'));
    this.sync = {
      epoch: nextEpoch,
      pendingOps: [],
      appliedOpIds: Array.isArray(data.sync?.appliedOpIds) ? data.sync.appliedOpIds.slice(-1500) : [],
      remoteIdMap: {},
      lastPullAt: new Date().toISOString(),
      stats: {pulled: 0, pushed: 0}
    };
    this.meta.rev = Math.max(Number(this.meta.rev || 0) + 1, Number(data.rev || 1));
    this.meta.updatedAt = new Date().toISOString();
    this.meta.lastBackupAt = data.fecha || new Date().toISOString();
    this.meta.dirtySinceBackup = 0;
    await this.idbPut('kv', this.seqs, 'seqs');
    await this.idbPut('kv', this.sync, 'sync_state');
    await this.idbPut('kv', this.meta, 'meta');
    return true;
  },

  // Limpia únicamente los datos locales de este dispositivo para volver a la pantalla de inicio.
  // NO borra nada en Google Drive y conserva intactos la licencia (gdn_license_v3), el deviceId y el tema.
  async clearLocalSession() {
    await this.ensureReady();
    const now = new Date().toISOString();
    for (const t of LDB_BASE_TABLES) {
      this.mem[t] = [];
      this.seqs[t] = 0;
      await this.idbPut('tables', [], t);
    }
    this.sync = {
      epoch: this.genUid('ep'),
      pendingOps: [],
      appliedOpIds: [],
      remoteIdMap: {},
      lastPullAt: null,
      stats: {pulled: 0, pushed: 0}
    };
    this.meta.rev = 0;
    this.meta.updatedAt = now;
    this.meta.lastBackupAt = null;
    this.meta.lastDriveSyncAt = null;
    this.meta.dirtySinceBackup = 0;
    this._syncBarDismissed = false;
    await this.idbPut('kv', this.seqs, 'seqs');
    await this.idbPut('kv', this.sync, 'sync_state');
    await this.idbPut('kv', this.meta, 'meta');
    try {
      [
        'gdn_owner_pin_v1', 'gdn_owner_pin_rec_v1', 'gdn_staff_mode_v1', 'gdn_staff_perms_v1',
        'gdn_rules_v25', 'gdn_last_backup_at', 'gdn_etq_prefs_v1', 'gdn_held_sales_v1', 'gdn_tut_seen_v1'
      ].forEach(k => localStorage.removeItem(k));
    } catch (e) {}
    return true;
  },

  // ---------- Cliente compatible con db.from() / db.rpc() / db.storage / db.auth ----------
  createClient() {
    const self = this;
    const buildQuery = (table) => {
      const spec = {table, op: 'select', selectCols: '*', payload: null, filters: [], orders: [], limit: null, range: null, single: false, maybeSingle: false};
      const execute = async () => {
        await self.ensureReady();
        if (spec.op === 'select') return self.execSelect(spec);
        return self.execWrite(spec);
      };
      const api = {
        select(cols = '*') { spec.selectCols = cols; return api; },
        insert(payload) { spec.op = 'insert'; spec.payload = payload; return api; },
        update(payload) { spec.op = 'update'; spec.payload = payload; return api; },
        delete() { spec.op = 'delete'; return api; },
        upsert(payload) { spec.op = 'upsert'; spec.payload = payload; return api; },
        order(col, opts = {}) { spec.orders.push({col, asc: opts.ascending !== false}); return api; },
        limit(n) { spec.limit = n; return api; },
        range(a, b) { spec.range = [a, b]; return api; },
        single() { spec.single = true; return api; },
        maybeSingle() { spec.maybeSingle = true; return api; },
        then(onFulfilled, onRejected) { return execute().then(onFulfilled, onRejected); },
        catch(onRejected) { return execute().catch(onRejected); },
        finally(onFinally) { return execute().finally(onFinally); }
      };
      ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'is', 'in', 'ilike', 'like'].forEach(op => {
        api[op] = (col, val) => { spec.filters.push({op, col, val}); return api; };
      });
      return api;
    };

    const storage = {
      from() {
        return {
          upload(path, blob) {
            return new Promise((resolve) => {
              const reader = new FileReader();
              reader.onload = () => { self.blobUrls[path] = reader.result; resolve({data: {path}, error: null}); };
              reader.onerror = () => resolve({data: null, error: new Error('No se pudo guardar la imagen localmente')});
              reader.readAsDataURL(blob);
            });
          },
          getPublicUrl(path) { return {data: {publicUrl: self.blobUrls[path] || ''}}; },
          remove() { return Promise.resolve({data: true, error: null}); }
        };
      }
    };

    const auth = {
      async getUser() {
        await self.ensureReady();
        const owner = self.mem.settings?.[0]?.owner_name || 'Dueño';
        return {data: {user: {id: 1, email: owner}}, error: null};
      },
      async getSession() { return {data: {session: {user: {id: 1}}}, error: null}; },
      async signInWithPassword() { return {data: {user: {id: 1}}, error: null}; },
      async signOut() { return {error: null}; },
      onAuthStateChange() { return {data: {subscription: {unsubscribe() {}}}}; }
    };

    return {from: buildQuery, rpc: (fn, p) => self.ensureReady().then(() => self.execRpc(fn, p)), storage, auth};
  },

  async triggerInstall() {
    if (!this.installPrompt) return false;
    try {
      this.installPrompt.prompt();
      const choice = await this.installPrompt.userChoice;
      if (choice?.outcome === 'accepted') {
        this.installPrompt = null;
        if (typeof toast === 'function') toast('Instalando la aplicación en tu dispositivo...');
      }
    } catch (e) {}
    this.paintBar();
    if (typeof paintOnboardingInstall === 'function') paintOnboardingInstall();
    return true;
  },

  paintBar() {
    const bar = document.querySelector('#netBar');
    if (!bar) return;
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;
    const dirty = Number(this.meta?.dirtySinceBackup || 0);
    const gd = typeof GDRIVE !== 'undefined' ? GDRIVE : null;
    const isStaff = typeof S !== 'undefined' && S.role === 'vendedor';

    if (isStaff) {
      bar.className = 'netbar off';
      bar.innerHTML = `<span><b>Modo Empleado activo</b> · Configuración protegida</span><button type="button" class="netbar-btn" id="nbUnlock">Desbloquear Dueño</button>`;
      const u = document.querySelector('#nbUnlock');
      if (u && typeof promptUnlockOwner === 'function') u.onclick = () => promptUnlockOwner();
      return;
    }
    const pendOps = (this.sync?.pendingOps?.length || 0);
    if (gd?.syncing) {
      bar.className = 'netbar sync';
      bar.innerHTML = '<span>Sincronizando cambios con tu Google Drive...</span>';
      return;
    }
    if (gd?.remoteNewer && online) {
      bar.className = 'netbar pend';
      bar.innerHTML = `<span><b>Desfase de sincronización con Drive</b> (época distinta)</span><span class="row0" style="gap:.35rem"><button type="button" class="netbar-btn" id="nbGdPull">Resolver ahora</button><button type="button" class="netbar-btn" id="nbGdIgn" style="padding:.28rem .5rem">&times;</button></span>`;
      const pull = document.querySelector('#nbGdPull'), ign = document.querySelector('#nbGdIgn');
      if (pull) pull.onclick = () => run(() => gd.openConflictSheet(gd.remoteNewer));
      if (ign) ign.onclick = () => { gd.remoteNewer = null; this.paintBar(); };
      return;
    }
    if (!online) {
      const waitCnt = pendOps || dirty;
      bar.className = 'netbar off';
      bar.innerHTML = `<span><b>Sin internet</b> · Trabajando 100% local${gd?.state?.connected && waitCnt ? ` · ${waitCnt} en cola para Drive` : ''}</span>`;
      return;
    }
    if (gd?.state?.connected && (pendOps > 0 || dirty > 0) && !gd.hasValidToken()) {
      const cnt = pendOps || dirty;
      bar.className = 'netbar pend';
      bar.innerHTML = `<span><b>${cnt} ${cnt === 1 ? 'cambio' : 'cambios'}</b> pendientes por sincronizar con Drive</span><button type="button" class="netbar-btn" id="nbGdSync">Sincronizar</button>`;
      const b = document.querySelector('#nbGdSync');
      if (b) b.onclick = () => run(async () => { await gd.syncNow({manual: true}); render(); });
      return;
    }
    if (gd?.state?.connected && !gd.hasValidToken() && !this._syncBarDismissed) {
      bar.className = 'netbar sync';
      bar.innerHTML = `<span>Drive vinculado · Revisa cambios del otro equipo</span><span class="row0" style="gap:.35rem"><button type="button" class="netbar-btn" id="nbGdCheck">Sincronizar</button><button type="button" class="netbar-btn" id="nbGdCheckX" style="padding:.28rem .5rem">&times;</button></span>`;
      const b = document.querySelector('#nbGdCheck'), bx = document.querySelector('#nbGdCheckX');
      if (b) b.onclick = () => run(async () => { await gd.syncNow({manual: true}); render(); });
      if (bx) bx.onclick = () => { this._syncBarDismissed = true; this.paintBar(); };
      return;
    }
    const licSt = typeof LIC !== 'undefined' ? LIC.getStatus() : null;
    if (licSt && licSt.active && licSt.warn && licSt.mode !== 'free') {
      bar.className = 'netbar off';
      bar.innerHTML = `<span><b>${licSt.mode === 'trial' ? 'Prueba gratis' : 'Tu plan'}:</b> quedan ${licSt.daysLeft} ${licSt.daysLeft === 1 ? 'día' : 'días'}</span><button type="button" class="netbar-btn" id="nbLic">Activar / Renovar</button>`;
      const b = document.querySelector('#nbLic');
      if (b) b.onclick = () => { SUB.cfg = 'suscripcion'; go('configuracion'); };
      return;
    }
    if (!gd?.state?.connected && dirty >= 25) {
      bar.className = 'netbar pend';
      bar.innerHTML = `<span><b>${dirty} cambios</b> desde tu último respaldo</span><button type="button" class="netbar-btn" id="nbBk">Respaldar</button>`;
      const b = document.querySelector('#nbBk');
      if (b) b.onclick = () => { SUB.cfg = 'respaldo'; go('configuracion'); };
      return;
    }
    if (this.installPrompt && !this.installDismissed) {
      bar.className = 'netbar sync';
      bar.innerHTML = `<span>Instala la app en tu teléfono para abrirla en 1 toque</span><span class="row0" style="gap:.35rem"><button type="button" class="netbar-btn" id="nbInst">Instalar</button><button type="button" class="netbar-btn" id="nbInstX" style="padding:.28rem .5rem">&times;</button></span>`;
      const bi = document.querySelector('#nbInst'), bx = document.querySelector('#nbInstX');
      if (bi) bi.onclick = () => this.triggerInstall();
      if (bx) bx.onclick = () => { this.installDismissed = true; this.paintBar(); };
      return;
    }
    bar.className = 'hidden';
    bar.innerHTML = '';
  },

  initSW() {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
      });
    }
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.installPrompt = e;
      this.paintBar();
      if (typeof paintOnboardingInstall === 'function') paintOnboardingInstall();
    });
    window.addEventListener('appinstalled', () => {
      this.installPrompt = null;
      this.paintBar();
      if (typeof paintOnboardingInstall === 'function') paintOnboardingInstall();
      if (typeof toast === 'function') toast('¡Aplicación instalada en tu dispositivo!');
    });
    window.addEventListener('online', () => this.paintBar());
    window.addEventListener('offline', () => {
      this.paintBar();
      if (typeof toast === 'function') toast('Sin internet: sigues trabajando normalmente en tu teléfono');
    });
  }
};

// Fachada compatible OFF para módulos que consulten OFF.*
const OFF = {
  ops: [],
  get mem() { return LDB.mem; },
  isOffline: () => typeof navigator !== 'undefined' && navigator.onLine === false,
  isNetError: () => false,
  withTimeout: (p) => p,
  ensureReady: () => LDB.ensureReady(),
  loadBoot: () => null,
  saveBoot: () => {},
  clearSessionHint: () => {},
  paintBar: () => LDB.paintBar(),
  refreshAll: async () => true,
  syncNow: async () => ({synced: 0, failed: 0, remaining: 0}),
  renderOfflineHome: async () => {}
};

LDB.initSW();
