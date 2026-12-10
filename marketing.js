// Marketing y Campañas WhatsApp — conectado al mismo motor de Plantillas de Mensajes que Cuentas por cobrar
if (typeof diasDesde !== 'function') {
  window.diasDesde = function diasDesde(d) {
    if (!d) return null;
    const s = String(d).slice(0, 10);
    const t = new Date(s + 'T12:00:00').getTime();
    if (isNaN(t)) return null;
    const hoy = new Date(caracasDate() + 'T12:00:00').getTime();
    return Math.max(0, Math.floor((hoy - t) / 86400000));
  };
}

const MK_STATE = {seg: 'all', q: '', tplId: null, showAllTpls: false, incSales: true, incPay: true};
const MK_SENT_LS = 'gdn_mk_sent_v1';

function mkSentMap() {
  try {
    const j = JSON.parse(localStorage.getItem(MK_SENT_LS) || '{}');
    return j && j.day === caracasDate() ? (j.sent || {}) : {};
  } catch (e) { return {}; }
}
function mkMarkSent(cid) {
  try {
    const m = mkSentMap();
    m[String(cid)] = new Date().toLocaleTimeString('es-VE', {hour: '2-digit', minute: '2-digit'});
    localStorage.setItem(MK_SENT_LS, JSON.stringify({day: caracasDate(), sent: m}));
  } catch (e) {}
}

async function viewMarketing() {
  const hoy = caracasDate();
  const [clients, debts, pendSales, tplsRaw, set, payTxt] = await Promise.all([
    q(db.from('clientes_resumen').select('*').eq('active', true).order('name')),
    q(db.from('deudas_clientes').select('customer_id,debt_usd,vencido_usd,num_ventas')),
    q(db.from('ventas_resumen').select('id,customer_id,sale_date,total_usd,paid_usd,due_date').eq('status', 'pendiente').order('sale_date').order('id')),
    db.from('message_templates').select('*').eq('active', true).order('id').then(r => r.error ? [] : (r.data || [])),
    q(db.from('settings').select('business_name').eq('id', 1).single()).catch(() => ({})),
    typeof getPaymentDetailsText === 'function' ? getPaymentDetailsText() : Promise.resolve('')
  ]);

  const bizName = set?.business_name || S.bizName || 'Mi negocio';
  const debtMap = Object.fromEntries(debts.filter(d => d.customer_id != null).map(d => [String(d.customer_id), d]));
  const salesByCust = {};
  pendSales.forEach(s => {
    if (s.customer_id == null) return;
    const k = String(s.customer_id);
    if (!salesByCust[k]) salesByCust[k] = [];
    salesByCust[k].push(s);
  });

  const hoyMs = new Date(hoy + 'T12:00:00').getTime();
  const enriched = clients.map(c => {
    const d = debtMap[String(c.id)] || null;
    const lastMs = c.ultima_compra ? new Date(String(c.ultima_compra).slice(0, 10) + 'T12:00:00').getTime() : 0;
    const days = lastMs > 0 ? Math.max(0, Math.floor((hoyMs - lastMs) / 86400000)) : null;
    return {
      ...c,
      days,
      debt_usd: Number(d?.debt_usd || 0),
      vencido_usd: Number(d?.vencido_usd || 0),
      pend_sales: salesByCust[String(c.id)] || []
    };
  });

  const isCobroSeg = MK_STATE.seg === 'deuda';
  const preferCat = isCobroSeg ? 'cobro' : 'marketing';
  const allTpls = typeof sortMessageTemplates === 'function' ? sortMessageTemplates(tplsRaw, preferCat) : tplsRaw;
  const visibleTpls = MK_STATE.showAllTpls
    ? allTpls
    : allTpls.filter(t => {
        const cat = typeof tplCategoryOf === 'function' ? tplCategoryOf(t) : 'marketing';
        return isCobroSeg ? (cat === 'cobro' || cat === 'ambos') : (cat === 'marketing' || cat === 'ambos');
      });
  const tplList = visibleTpls.length ? visibleTpls : allTpls;

  let curTpl = tplList.find(t => String(t.id) === String(MK_STATE.tplId)) || tplList[0] || null;
  if (curTpl) MK_STATE.tplId = curTpl.id;

  const segCounts = {
    all: enriched.length,
    vip: enriched.filter(c => Number(c.num_ventas || 0) >= 3).length,
    inact: enriched.filter(c => c.days != null && c.days >= 30).length,
    deuda: enriched.filter(c => c.debt_usd > 0.01).length,
    nuevos: enriched.filter(c => Number(c.num_ventas || 0) === 0).length
  };

  $('#view').innerHTML = `
    <div class="card stack" style="margin-bottom:.8rem;gap:.6rem">
      <div class="title-row">
        <h2 style="margin:0">Plantilla de campaña / cobro</h2>
        <span class="row0" style="gap:.55rem">
          ${curTpl ? '<button type="button" class="lnk" id="mkEditTpl" data-nodelay="1" style="font-size:.82rem;padding:0">Editar</button>' : ''}
          <button type="button" class="lnk" id="mkNewTpl" data-nodelay="1" style="font-size:.82rem;padding:0">+ Nueva</button>
          <button type="button" class="lnk" id="mkAllTpls" style="font-size:.82rem;padding:0;color:var(--mut)">Todas</button>
        </span>
      </div>

      ${tplList.length ? `<div class="chips" id="mkTplChips">
        ${tplList.map(t => `<button type="button" data-mktpl="${t.id}" class="${curTpl && String(curTpl.id) === String(t.id) ? 'on' : ''}">${esc(t.name)}</button>`).join('')}
      </div>` : '<p class="mut" style="margin:0">No hay plantillas creadas. Pulsa <b>+ Nueva</b> para crear la primera.</p>'}

      <div class="row0" style="justify-content:space-between;flex-wrap:wrap;gap:.4rem">
        <label class="chk" style="margin:0"><input type="checkbox" id="mkShowAll" ${MK_STATE.showAllTpls ? 'checked' : ''}> Mostrar plantillas de cobro y marketing juntas</label>
      </div>

      <label style="margin:0">Mensaje base (usa variables como <code>{nombre}</code>, <code>{negocio}</code>, <code>{producto}</code>, <code>{saldo_completo}</code>)
        <textarea id="mkBody" rows="5">${esc(curTpl?.body || '')}</textarea>
      </label>

      <div class="row0" style="justify-content:space-between;flex-wrap:wrap;gap:.45rem">
        <label class="chk" style="margin:0"><input type="checkbox" id="mkIncPay" ${MK_STATE.incPay ? 'checked' : ''}> Incluir mis datos de pago</label>
        ${isCobroSeg ? `<label class="chk" style="margin:0"><input type="checkbox" id="mkIncSales" ${MK_STATE.incSales ? 'checked' : ''}> Incluir detalle de ventas</label>` : ''}
      </div>

      <div id="mkSaveBar" class="row hidden" style="margin:0">
        <button type="button" class="btn ghost" id="mkSaveTplBtn" data-nodelay="1" style="min-height:38px;font-size:.84rem">Guardar cambios en "${esc(curTpl?.name || 'plantilla')}"</button>
      </div>
    </div>

    <div class="card stack" style="margin-bottom:.8rem;gap:.55rem">
      <h2 style="margin:0">Destinatarios</h2>
      <div class="chips" id="mkSegs">
        <button type="button" data-seg="all" class="${MK_STATE.seg === 'all' ? 'on' : ''}">Todos (${segCounts.all})</button>
        <button type="button" data-seg="vip" class="${MK_STATE.seg === 'vip' ? 'on' : ''}">VIP (${segCounts.vip})</button>
        <button type="button" data-seg="inact" class="${MK_STATE.seg === 'inact' ? 'on' : ''}">Inactivos 30d+ (${segCounts.inact})</button>
        <button type="button" data-seg="deuda" class="${MK_STATE.seg === 'deuda' ? 'on' : ''}">Con deuda (${segCounts.deuda})</button>
        <button type="button" data-seg="nuevos" class="${MK_STATE.seg === 'nuevos' ? 'on' : ''}">Sin compras (${segCounts.nuevos})</button>
      </div>
      <input id="mkQ" type="search" placeholder="Buscar cliente por nombre, teléfono o producto..." value="${esc(MK_STATE.q)}" style="margin:0">
      <small class="mut" id="mkCount" style="display:block"></small>
    </div>

    <div class="list" id="mkList"></div>`;

  const buildMsgFor = (c) => {
    const body = ($('#mkBody')?.value || '').trim();
    const useDebtExtras = c.debt_usd > 0.01 && (isCobroSeg || (curTpl && typeof tplCategoryOf === 'function' && tplCategoryOf(curTpl) === 'cobro'));
    if (typeof renderMessageTemplate === 'function') {
      return renderMessageTemplate(body, {
        customer: c.name,
        bizName,
        totalUsd: c.debt_usd,
        overdueUsd: c.vencido_usd,
        sales: c.pend_sales,
        payTxt,
        product: c.producto_favorito || 'nuestros productos',
        days: c.days != null ? c.days : 0,
        includeSales: isCobroSeg ? !!MK_STATE.incSales : true,
        includePay: !!MK_STATE.incPay,
        includeBs: true,
        autoAppendExtras: useDebtExtras
      });
    }
    return body;
  };

  const drawClients = () => {
    const sent = mkSentMap();
    const t = MK_STATE.q.trim().toLowerCase();
    const list = enriched.filter(c => {
      if (MK_STATE.seg === 'vip' && !(Number(c.num_ventas || 0) >= 3)) return false;
      if (MK_STATE.seg === 'inact' && !(c.days != null && c.days >= 30)) return false;
      if (MK_STATE.seg === 'deuda' && !(c.debt_usd > 0.01)) return false;
      if (MK_STATE.seg === 'nuevos' && Number(c.num_ventas || 0) > 0) return false;
      if (!t) return true;
      return `${c.name || ''} ${c.phone || ''} ${c.producto_favorito || ''}`.toLowerCase().includes(t);
    });

    $('#mkCount').textContent = `Mostrando ${list.length} ${list.length === 1 ? 'cliente' : 'clientes'} · Los mensajes se personalizan automáticamente al tocar WhatsApp`;

    $('#mkList').innerHTML = list.map(c => {
      const sentAt = sent[String(c.id)];
      const meta = [
        c.phone || 'Sin teléfono',
        c.num_ventas ? `${c.num_ventas} ${c.num_ventas === 1 ? 'compra' : 'compras'}` : 'Sin compras',
        c.days != null ? `Hace ${c.days}d` : '',
        c.producto_favorito ? `Fav: ${c.producto_favorito}` : ''
      ].filter(Boolean).join(' · ');
      return `<div class="loan-item">
        <div class="loan-item-main" style="cursor:default">
          <span style="flex:1;min-width:140px">
            <span class="row0" style="gap:.35rem;flex-wrap:wrap">
              <b>${esc(c.name)}</b>
              ${sentAt ? `<span class="badge ok" style="font-size:.66rem">Enviado ${esc(sentAt)}</span>` : ''}
            </span>
            <small style="display:block;color:var(--mut)">${esc(meta)}</small>
            ${c.debt_usd > 0.01 ? `<small class="${c.vencido_usd > 0.01 ? 'bad' : 'warn'}" style="display:block">Saldo pendiente: <b>${fmtCur(c.debt_usd)}</b>${c.vencido_usd > 0.01 ? ` (vencido: ${fmtCur(c.vencido_usd)})` : ''}</small>` : ''}
          </span>
        </div>
        <div class="loan-item-foot">
          <button type="button" class="lnk" data-mkprev="${c.id}" style="font-size:.82rem;padding:0">Ver / Copiar</button>
          <span class="row0" style="gap:.4rem">
            ${c.debt_usd > 0.01 && typeof openDebtReminderSheet === 'function' ? `<button type="button" class="btn ghost" data-mkdebt="${c.id}" data-nodelay="1" style="min-height:34px;padding:.2rem .65rem;font-size:.82rem">Cobrar</button>` : ''}
            <button type="button" class="btn" data-mkwa="${c.id}" data-nodelay="1" style="min-height:34px;padding:.2rem .75rem;font-size:.82rem">WhatsApp</button>
          </span>
        </div>
      </div>`;
    }).join('') || '<p class="mut">No hay clientes en este segmento o búsqueda.</p>';
  };

  drawClients();

  const syncSaveBar = () => {
    const dirty = !!(curTpl && ($('#mkBody')?.value || '').trim() !== String(curTpl.body || '').trim());
    $('#mkSaveBar')?.classList.toggle('hidden', !dirty);
  };
  $('#mkBody').oninput = syncSaveBar;

  if ($('#mkSaveTplBtn')) {
    $('#mkSaveTplBtn').onclick = () => run(async () => {
      if (!curTpl) return;
      const nextBody = ($('#mkBody')?.value || '').trim();
      if (!nextBody) throw new Error('El mensaje no puede estar vacío');
      await q(db.from('message_templates').update({body: nextBody}).eq('id', curTpl.id));
      curTpl.body = nextBody;
      syncSaveBar();
      toast(`Plantilla "${curTpl.name}" actualizada (también en Cobros y Directorios)`);
    });
  }

  if ($('#mkTplChips')) {
    $('#mkTplChips').onclick = (e) => {
      const b = e.target.closest('[data-mktpl]'); if (!b) return;
      const next = tplList.find(t => String(t.id) === b.dataset.mktpl);
      if (!next) return;
      curTpl = next;
      MK_STATE.tplId = next.id;
      $('#mkBody').value = next.body || '';
      if ($('#mkSaveTplBtn')) $('#mkSaveTplBtn').textContent = `Guardar cambios en "${next.name}"`;
      document.querySelectorAll('#mkTplChips button').forEach(x => x.classList.toggle('on', x === b));
      syncSaveBar();
    };
  }

  $('#mkShowAll').onchange = (e) => { MK_STATE.showAllTpls = e.target.checked; render(); };
  $('#mkIncPay').onchange = (e) => { MK_STATE.incPay = e.target.checked; };
  if ($('#mkIncSales')) $('#mkIncSales').onchange = (e) => { MK_STATE.incSales = e.target.checked; };

  if ($('#mkEditTpl') && typeof openTemplateForm === 'function') {
    $('#mkEditTpl').onclick = () => {
      if (!curTpl) return;
      run(() => openTemplateForm(curTpl, {
        onSaved: (saved) => { MK_STATE.tplId = saved?.id ?? curTpl.id; closeSheet(); render(); },
        onDeleted: () => { MK_STATE.tplId = null; closeSheet(); render(); }
      }));
    };
  }
  if ($('#mkNewTpl') && typeof openTemplateForm === 'function') {
    $('#mkNewTpl').onclick = () => {
      run(() => openTemplateForm(null, {
        defaultCategory: isCobroSeg ? 'cobro' : 'marketing',
        onSaved: (saved) => { MK_STATE.tplId = saved?.id ?? null; closeSheet(); render(); }
      }));
    };
  }
  $('#mkAllTpls').onclick = () => { SUB.dir = 'plantillas'; go('directorios'); };

  $('#mkSegs').onclick = (e) => {
    const b = e.target.closest('[data-seg]'); if (!b) return;
    MK_STATE.seg = b.dataset.seg;
    render();
  };
  $('#mkQ').oninput = (e) => { MK_STATE.q = e.target.value; drawClients(); };

  $('#mkList').onclick = (e) => {
    const waB = e.target.closest('[data-mkwa]');
    if (waB) {
      const c = enriched.find(x => String(x.id) === waB.dataset.mkwa);
      if (!c) return;
      const msg = buildMsgFor(c);
      if (!msg) return toast('Escribe un mensaje antes de enviar', true);
      mkMarkSent(c.id);
      const url = c.phone
        ? `https://wa.me/${waDigits(c.phone)}?text=${encodeURIComponent(msg)}`
        : `https://wa.me/?text=${encodeURIComponent(msg)}`;
      window.open(url, '_blank');
      toast(`Abriendo WhatsApp para ${c.name}`);
      drawClients();
      return;
    }
    const debtB = e.target.closest('[data-mkdebt]');
    if (debtB && typeof openDebtReminderSheet === 'function') {
      const c = enriched.find(x => String(x.id) === debtB.dataset.mkdebt);
      if (c) run(() => openDebtReminderSheet({customer_id: c.id, customer: c.name, phone: c.phone}));
      return;
    }
    const prevB = e.target.closest('[data-mkprev]');
    if (prevB) {
      const c = enriched.find(x => String(x.id) === prevB.dataset.mkprev);
      if (!c) return;
      const msg = buildMsgFor(c);
      openSheet(`Vista previa · ${esc(c.name)}`, `
        <div class="stack">
          <textarea id="mkPrevTxt" rows="8">${esc(msg)}</textarea>
          <div class="row" style="margin:0">
            <button type="button" class="btn" id="mkPrevWa" data-nodelay="1">Enviar por WhatsApp</button>
            <button type="button" class="btn ghost" id="mkPrevCp" data-nodelay="1">Copiar</button>
          </div>
        </div>`);
      $('#mkPrevWa').onclick = () => {
        const finalMsg = ($('#mkPrevTxt')?.value || '').trim();
        if (!finalMsg) return;
        mkMarkSent(c.id);
        const url = c.phone
          ? `https://wa.me/${waDigits(c.phone)}?text=${encodeURIComponent(finalMsg)}`
          : `https://wa.me/?text=${encodeURIComponent(finalMsg)}`;
        window.open(url, '_blank');
        closeSheet();
        drawClients();
      };
      $('#mkPrevCp').onclick = () => {
        const finalMsg = ($('#mkPrevTxt')?.value || '').trim();
        if (!finalMsg) return;
        copyText(finalMsg, 'Mensaje copiado');
      };
    }
  };
}
