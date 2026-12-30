// Nómina: pago y edición por periodo, adelantos (editar/anular), recibos de pago e historial
const NOM = {freq: 'quincenal', editRunId: null};
const PAYT = {semanal: 'Semanal', quincenal: 'Quincenal', mensual: 'Mensual', todos: 'Todos'};
function periodDefaults(freq) {
  const t = new Date(caracasDate() + 'T12:00:00'), y = t.getFullYear(), m = t.getMonth(), d = t.getDate();
  if (freq === 'mensual' || freq === 'todos') return [dstr(new Date(y, m, 1)), dstr(new Date(y, m + 1, 0))];
  if (freq === 'quincenal') return d <= 15 ? [dstr(new Date(y, m, 1)), dstr(new Date(y, m, 15))] : [dstr(new Date(y, m, 16)), dstr(new Date(y, m + 1, 0))];
  const dow = (t.getDay() + 6) % 7;
  return [dstr(new Date(y, m, d - dow)), dstr(new Date(y, m, d - dow + 6))];
}

// Recibo de pago en foto (usa el mismo diseño de los tickets)
async function showPayslip(run, it, emp) {
  const set = await q(db.from('settings').select('*').eq('id', 1).single()), rate = +run.exchange_rate || S.rate || 1;
  const doc = {title: 'RECIBO DE PAGO', number: run.id, date: run.pay_date, partyLabel: 'EMPLEADO', customer: emp?.name || ('Empleado #' + it.employee_id), phone: emp?.phone || '', rate, pays: [], balance: 0, status: 'PAGADO', notes: it.note || '',
    items: [{name: `Sueldo del ${dmy(run.period_start)} al ${dmy(run.period_end)}`, qty: 1, price: +it.base_usd}, +it.bonus_usd ? {name: 'Bonos', qty: 1, price: +it.bonus_usd} : null,
      +it.deduction_usd ? {name: 'Descuentos', qty: 1, price: -it.deduction_usd} : null, +it.advance_usd ? {name: 'Adelantos descontados', qty: 1, price: -it.advance_usd} : null].filter(Boolean),
    subtotal: +it.net_usd, discount: 0, tax: 0, total: +it.net_usd};
  const blob = await receiptBlob(doc, set);
  openSheet('Recibo de ' + esc(doc.customer), `<img class="rimg" src="${URL.createObjectURL(blob)}" alt="Recibo de pago"><div class="row"><button class="btn" id="rcS">Enviar como foto</button><button class="btn ghost" id="rcD">Descargar</button></div>`);
  $('#rcS').onclick = () => run(() => shareImage(blob, doc.phone, `recibo-${run.id}-${emp?.id || it.employee_id}`));
  $('#rcD').onclick = () => downloadBlob(blob, `recibo-${run.id}-${emp?.id || it.employee_id}.png`);
}

// ---------- Pagar / Editar nómina ----------
async function viewNomina() {
  const editId = NOM.editRunId ? Number(NOM.editRunId) : null;
  const [allEmps, allAdvs, accs, editRun, editItems] = await Promise.all([
    q(db.from('employees').select('*').order('name')),
    q(db.from('employee_advances').select('id,employee_id,amount_usd,discounted_run_id,status')),
    loadActiveAccounts(),
    editId ? db.from('payroll_runs').select('*').eq('id', editId).single().then(r => r.error ? null : r.data) : Promise.resolve(null),
    editId ? db.from('payroll_items').select('*').eq('run_id', editId).order('id').then(r => r.error ? [] : (r.data || [])) : Promise.resolve([])
  ]);

  const isEdit = !!(editRun && editRun.status === 'pagada');
  if (editId && !isEdit) NOM.editRunId = null;

  const activeEmps = allEmps.filter(e => e.active !== false);
  const empById = Object.fromEntries(allEmps.map(e => [Number(e.id), e]));
  const editItemByEmp = Object.fromEntries((editItems || []).map(i => [Number(i.employee_id), i]));

  const availAdvs = (allAdvs || []).filter(a =>
    a.status !== 'anulado' && (a.discounted_run_id == null || (isEdit && Number(a.discounted_run_id) === Number(editRun.id)))
  );
  const advOf = (id) => availAdvs.filter(a => Number(a.employee_id) === Number(id));
  const advSum = (id) => advOf(id).reduce((a, x) => a + +x.amount_usd, 0);

  const curFreq = isEdit ? (editRun.pay_type || NOM.freq || 'quincenal') : NOM.freq;
  const [defP0, defP1] = periodDefaults(curFreq);
  const p0 = isEdit ? (editRun.period_start || defP0) : defP0;
  const p1 = isEdit ? (editRun.period_end || defP1) : defP1;
  const pPayDate = isEdit ? (editRun.pay_date || caracasDate()) : caracasDate();
  const pAccId = isEdit ? editRun.account_id : accs[0]?.id;
  const pRate = isEdit ? (Number(editRun.exchange_rate || S.rate || 0) || '') : (S.rate || '');
  const pNotes = isEdit ? (editRun.notes || '') : '';

  const shownEmps = isEdit
    ? editItems.map(it => empById[Number(it.employee_id)] || {id: Number(it.employee_id), name: 'Empleado #' + it.employee_id, position: '', pay_type: curFreq, salary_usd: it.base_usd})
    : activeEmps.filter(e => curFreq === 'todos' || e.pay_type === curFreq);

  const renderEmpRow = (e, preIt = null) => {
    const eid = Number(e.id);
    const advsE = advOf(eid);
    const adv = advsE.reduce((a, x) => a + +x.amount_usd, 0);
    const baseVal = preIt ? Number(preIt.base_usd || 0) : Number(e.salary_usd || 0);
    const bonVal = preIt ? Number(preIt.bonus_usd || 0) : 0;
    const dedVal = preIt ? Number(preIt.deduction_usd || 0) : 0;
    const advChk = isEdit
      ? (advsE.some(x => Number(x.discounted_run_id) === Number(editRun.id)) || (preIt && Number(preIt.advance_usd || 0) > 0))
      : true;
    return `<div class="pl nrow" data-e="${eid}">
      <div>
        <b>${esc(e.name)}</b>
        <small>${esc(e.position || 'Sin cargo')} | ${PAYT[e.pay_type] || ''}</small>
        <small class="nt"></small>
        ${isEdit ? `<button type="button" class="lnk bad nm-rm" data-nodelay="1" style="padding:.15rem 0 0;font-size:.78rem">Quitar de esta nómina</button>` : ''}
      </div>
      <div class="stack" style="gap:.3rem">
        <label>Sueldo (${esc(curLabel())})<input data-f="base" type="number" step="0.01" min="0" value="${baseVal}"></label>
        <label>Bono (${esc(curLabel())})<input data-f="bonus" type="number" step="0.01" min="0" value="${bonVal}"></label>
        <label>Descuento (${esc(curLabel())})<input data-f="ded" type="number" step="0.01" min="0" value="${dedVal}"></label>
        ${adv ? `<label class="chk"><input type="checkbox" data-f="adv" ${advChk ? 'checked' : ''}> Descontar adelantos (${fmtCur(adv)})</label>` : ''}
      </div>
    </div>`;
  };

  $('#view').innerHTML = `
  ${isEdit ? `<div class="card title-row" style="border-left:4px solid var(--pri);padding:.75rem .95rem;margin-bottom:.75rem">
    <span><b>Editando Nómina #${editRun.id}</b><small class="mut" style="display:block">Al guardar se actualizan montos, adelantos descontados y el saldo de la cuenta.</small></span>
    <button type="button" class="lnk" id="nmCancelEdit" data-nodelay="1">Cancelar</button>
  </div>` : `<div class="chips sub" id="nmF">${Object.entries(PAYT).map(([k, v]) => `<button data-f="${k}" class="${k === NOM.freq ? 'on' : ''}">${v}</button>`).join('')}</div>`}
  ${shownEmps.length || isEdit ? `<div class="card stack"><h2>${isEdit ? 'Periodo y pago (edición)' : 'Periodo y pago'}</h2>
    <div class="grid"><label>Desde<input id="nmS" type="date" value="${esc(p0)}"></label><label>Hasta<input id="nmE" type="date" value="${esc(p1)}"></label><label>Fecha de pago<input id="nmD" type="date" value="${esc(pPayDate)}"></label></div>
    <div class="grid"><label>Pagar desde<select id="nmA">${acctOpts(accs, pAccId)}</select></label><label>Tasa (${esc(secSym())} por ${esc(curLabel())})<input id="nmR" type="number" step="0.0001" min="0.0001" value="${esc(pRate)}"></label></div>
    <small id="nmAccBal" style="display:block;margin-top:-.35rem"></small></div>
  <div class="card stack">
    <div class="title-row"><h2 style="margin:0">Empleados (<span id="nmEmpCnt">${shownEmps.length}</span>)</h2></div>
    <div id="nmL">${shownEmps.map(e => renderEmpRow(e, isEdit ? editItemByEmp[Number(e.id)] : null)).join('')}</div>
    ${isEdit ? `<div id="nmAddW" class="row" style="margin:.2rem 0 0"></div>` : ''}
  </div>
  <div class="card"><div id="nmT"></div></div>
  <label>Nota<input id="nmN" value="${esc(pNotes)}"></label>
  <div class="row">
    <button type="button" class="btn" id="nmGo">${isEdit ? `Guardar cambios en nómina #${editRun.id}` : 'Pagar nómina'}</button>
    ${isEdit ? '<button type="button" class="btn ghost" id="nmCancelBtn" data-nodelay="1">Cancelar</button>' : ''}
  </div>`
  : '<p class="mut">No hay empleados con este tipo de pago. Agrégalos en la pestaña Empleados.</p>'}`;

  if ($('#nmF')) $('#nmF').onclick = (e) => { const b = e.target.closest('button'); if (b) { NOM.freq = b.dataset.f; render(); } };
  const cancelEdit = () => { NOM.editRunId = null; SUB.nom = 'historial'; render(); };
  if ($('#nmCancelEdit')) $('#nmCancelEdit').onclick = cancelEdit;
  if ($('#nmCancelBtn')) $('#nmCancelBtn').onclick = cancelEdit;

  if (!shownEmps.length && !isEdit) return;

  const paintAddEmpPicker = () => {
    const w = $('#nmAddW');
    if (!w) return;
    const present = new Set([...document.querySelectorAll('#nmL .nrow')].map(r => Number(r.dataset.e)));
    const extra = activeEmps.filter(e => !present.has(Number(e.id)));
    if (!extra.length) { w.innerHTML = ''; return; }
    w.innerHTML = `<select id="nmAddSel" style="flex:1;margin:0"><option value="">+ Agregar otro empleado a esta nómina...</option>${extra.map(e => `<option value="${e.id}">${esc(e.name)} (${fmtCur(e.salary_usd)})</option>`).join('')}</select>
      <button type="button" class="btn ghost" id="nmAddBtn" data-nodelay="1" style="flex:none">Agregar</button>`;
    $('#nmAddBtn').onclick = () => {
      const pid = +$('#nmAddSel').value;
      if (!pid || !empById[pid]) return;
      $('#nmL').insertAdjacentHTML('beforeend', renderEmpRow(empById[pid], null));
      paintAddEmpPicker();
      calc();
    };
  };

  const oldRunPaidCur = isEdit
    ? (editRun.amount_paid != null ? Number(editRun.amount_paid) : (accs.find(a => String(a.id) === String(editRun.account_id))?.currency === 'VES' ? Number(editRun.net_usd || 0) * Number(editRun.exchange_rate || S.rate || 1) : Number(editRun.net_usd || 0)))
    : 0;

  const calc = () => {
    let g = 0, d = 0, a = 0, n = 0; const rt = +$('#nmR').value || 0;
    const rowsDom = [...document.querySelectorAll('#nmL .nrow')];
    if ($('#nmEmpCnt')) $('#nmEmpCnt').textContent = rowsDom.length;
    const res = rowsDom.map(r => {
      const id = +r.dataset.e, v = (f) => +r.querySelector(`[data-f=${f}]`).value || 0, ac = r.querySelector('[data-f=adv]'), adv = ac && ac.checked ? advSum(id) : 0;
      const base = v('base'), bonus = v('bonus'), ded = v('ded'), net = base + bonus - ded - adv;
      r.querySelector('.nt').textContent = 'Neto a pagar: ' + fmtCur(net) + (rt ? ' (' + fmt(net * rt) + ' Bs)' : '');
      g += base + bonus; d += ded; a += adv; n += net;
      return {id, base, bonus, ded, net, advIds: ac && ac.checked ? advOf(id).map(x => x.id) : []};
    });
    $('#nmT').innerHTML = `Sueldos y bonos: <b>${fmtCur(g)}</b> | Descuentos: ${fmt(d)} | Adelantos descontados: ${fmt(a)}<br><span class="big">${fmtCur(n)}</span> <span class="mut">${rt ? fmt(n * rt) + ' Bs a pagar ahora' : ''}</span>`;
    const selA = accs.find(x => String(x.id) === $('#nmA').value);
    const effA = (isEdit && selA && String(selA.id) === String(editRun.account_id))
      ? {...selA, balance: Number(selA.balance || 0) + oldRunPaidCur}
      : selA;
    const payInCur = selA?.currency === 'VES' ? n * rt : n;
    if ($('#nmAccBal')) $('#nmAccBal').innerHTML = accBalanceLine(effA, payInCur, true);
    return {res, n};
  };
  paintAddEmpPicker();
  calc();
  $('#nmL').addEventListener('input', calc);
  $('#nmL').addEventListener('change', calc);
  $('#nmL').addEventListener('click', (e) => {
    const rm = e.target.closest('.nm-rm');
    if (!rm) return;
    const row = rm.closest('.nrow');
    if (document.querySelectorAll('#nmL .nrow').length <= 1) return toast('Debe quedar al menos un empleado en la nómina', true);
    row?.remove();
    paintAddEmpPicker();
    calc();
  });
  $('#nmR').addEventListener('input', calc);
  $('#nmA').onchange = calc;

  $('#nmGo').onclick = () => run(async () => {
    const {res, n} = calc(), items = res.filter(r => r.base + r.bonus > 0).map(r => ({employee_id: r.id, base: r.base, bonus: r.bonus, deduction: r.ded, advance_ids: r.advIds, note: ''}));
    if (!items.length) throw new Error('No hay montos para pagar');
    if (isEdit) {
      if (!confirm(`¿Guardar la corrección de la Nómina #${editRun.id} por ${fmtCur(n)} (${items.length} ${items.length === 1 ? 'empleado' : 'empleados'})? Se ajustará el saldo de la cuenta y los adelantos.`)) return;
      await q(db.rpc('actualizar_nomina', {
        p_id: editRun.id,
        p_start: $('#nmS').value,
        p_end: $('#nmE').value,
        p_pay_date: $('#nmD').value,
        p_pay_type: curFreq,
        p_account_id: +$('#nmA').value,
        p_rate: +$('#nmR').value || null,
        p_notes: $('#nmN').value.trim() || null,
        p_items: items
      }));
      const savedId = editRun.id;
      NOM.editRunId = null;
      SUB.nom = 'historial';
      toast(`Nómina #${savedId} actualizada`);
      render();
      await runSheet(savedId);
    } else {
      if (!confirm(`Se pagarán ${fmtCur(n)} a ${items.length} ${items.length === 1 ? 'empleado' : 'empleados'}. ¿Continuar?`)) return;
      const id = await q(db.rpc('registrar_nomina', {p_start: $('#nmS').value, p_end: $('#nmE').value, p_pay_date: $('#nmD').value, p_pay_type: NOM.freq, p_account_id: +$('#nmA').value, p_rate: +$('#nmR').value || null, p_notes: $('#nmN').value.trim() || null, p_items: items}));
      toast('Nómina registrada'); render(); await runSheet(id);
    }
  });
}

// ---------- Historial ----------
async function viewNominaHist() {
  NOM.editRunId = null;
  const rows = await q(db.from('payroll_runs').select('id,period_start,period_end,pay_date,pay_type,net_usd,exchange_rate,status,updated_at').order('id', {ascending: false}).limit(40));
  $('#view').innerHTML = `<div class="list" id="nhL">${rows.map(r => `<button class="item" data-id="${r.id}"><span><b>Nómina #${r.id} | ${PAYT[r.pay_type] || ''}</b>${r.updated_at && r.status === 'pagada' ? ' <span class="badge" style="font-size:.66rem;vertical-align:middle">Editada</span>' : ''}<small>${dmy(r.period_start)} al ${dmy(r.period_end)} | pagada el ${dmy(r.pay_date)}</small>
    <small>${fmtCur(r.net_usd)}${S.bimoneda !== false && r.exchange_rate ? ` (${fmt(r.net_usd * r.exchange_rate)} Bs)` : ''}</small></span><span class="badge ${r.status === 'pagada' ? 'ok' : 'out'}">${r.status === 'pagada' ? 'Pagada' : 'Anulada'}</span></button>`).join('') || '<p class="mut">Aún no has pagado ninguna nómina.</p>'}</div>`;
  $('#nhL').onclick = (e) => { const b = e.target.closest('[data-id]'); if (b) run(() => runSheet(+b.dataset.id)); };
}

async function runSheet(id) {
  const [r, items] = await Promise.all([
    q(db.from('payroll_runs').select('*, accounts(name)').eq('id', id).single()),
    q(db.from('payroll_items').select('*, employees(id,name,phone)').eq('run_id', id).order('id'))
  ]);
  openSheet('Nómina #' + id, `<p>${dmy(r.period_start)} al ${dmy(r.period_end)} | pagada el ${dmy(r.pay_date)} desde ${esc(r.accounts?.name || '')}<br><b>Neto pagado: ${fmtCur(r.net_usd)}</b>${S.bimoneda !== false && r.exchange_rate ? ` (${fmt(r.net_usd * r.exchange_rate)} Bs a tasa ${fmt(r.exchange_rate, 2)})` : ''}${r.notes ? '<br><small class="mut">Nota: ' + esc(r.notes) + '</small>' : ''}${r.updated_at && r.status === 'pagada' ? `<br><small class="mut">Última edición: ${fdate(r.updated_at)}</small>` : ''}</p>
    <div class="list">${items.map((i, k) => `<div class="item"><span style="flex:1"><b>${esc(i.employees?.name || ('Empleado #' + i.employee_id))}</b><small>Sueldo ${fmt(i.base_usd)} | bono ${fmt(i.bonus_usd)} | desc. ${fmt(i.deduction_usd)} | adelantos ${fmt(i.advance_usd)}</small><small>Neto: ${fmtCur(i.net_usd)}</small></span><button class="btn ghost" data-k="${k}">Recibo</button></div>`).join('')}</div>
    ${r.status === 'pagada' ? '<div class="row"><button type="button" class="btn" id="nhEdit" data-nodelay="1">Editar nómina</button><button type="button" class="btn ghost" id="nhAnu" style="color:var(--bad)">Anular nómina</button></div>' : '<p class="warn">Nómina anulada</p>'}`);
  document.querySelector('#sheet .list').onclick = (e) => { const b = e.target.closest('[data-k]'); if (b) { const i = items[+b.dataset.k]; run(() => showPayslip(r, i, i.employees)); } };
  if (r.status === 'pagada') {
    if ($('#nhEdit')) $('#nhEdit').onclick = () => {
      closeSheet();
      NOM.editRunId = id;
      SUB.nom = 'pagar';
      if (tab !== 'nomina') go('nomina');
      else render();
    };
    if ($('#nhAnu')) $('#nhAnu').onclick = () => run(async () => {
      if (!confirm('¿Anular esta nómina? El dinero vuelve a la cuenta y los adelantos quedan pendientes otra vez.')) return;
      await q(db.rpc('anular_nomina', {p_id: id})); closeSheet(); toast('Nómina anulada'); render();
    });
  }
}

// ---------- Adelantos (crear, editar y anular) ----------
async function viewAdelantos() {
  NOM.editRunId = null;
  const [rows, emps, accs] = await Promise.all([
    q(db.from('employee_advances').select('id,employee_id,advance_date,amount_usd,account_id,currency,amount_paid,exchange_rate,note,status,discounted_run_id,updated_at,employees(name)').order('id', {ascending: false}).limit(60)),
    q(db.from('employees').select('id,name').eq('active', true).order('name')),
    loadActiveAccounts()
  ]);

  const openAdvanceForm = (editAdv = null) => {
    const isEdit = !!editAdv;
    if (!emps.length && !isEdit) return toast('Primero agrega empleados', true);
    const empOpts = [...emps];
    if (isEdit && !empOpts.some(e => Number(e.id) === Number(editAdv.employee_id))) {
      empOpts.unshift({id: editAdv.employee_id, name: editAdv.employees?.name || ('Empleado #' + editAdv.employee_id)});
    }
    const defAccId = isEdit && editAdv.account_id ? editAdv.account_id : accs[0]?.id;
    const defDate = isEdit ? (editAdv.advance_date || caracasDate()) : caracasDate();
    const defRate = isEdit ? (Number(editAdv.exchange_rate || S.rate || 0) || '') : (S.rate || '');
    openSheet(isEdit ? `Editar adelanto #${editAdv.id}` : 'Nuevo adelanto', `<form id="adF" class="stack">
      ${isEdit ? '<p class="mut" style="margin:0;font-size:.84rem">Al guardar se actualiza el adelanto y se ajusta el saldo de la cuenta.</p>' : ''}
      <label>Empleado<select name="emp">${empOpts.map(e => `<option value="${e.id}" ${isEdit && Number(e.id) === Number(editAdv.employee_id) ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select></label>
      <label>Monto (${esc(curLabel())})<input name="amt" type="number" step="0.01" min="0.01" value="${isEdit ? Number(editAdv.amount_usd || 0).toFixed(2) : ''}" required></label>
      <label>Entregado desde<select name="acc">${acctOpts(accs, defAccId)}</select></label>
      <small id="adAccBal" style="display:block;margin-top:-.45rem"></small>
      <label>Fecha<input name="date" type="date" value="${esc(defDate)}"></label>
      <label>Nota<input name="note" value="${esc(isEdit ? (editAdv.note || '') : '')}" placeholder="Ej: adelanto para medicinas"></label>
      <p class="mut" style="margin:0">Se descuenta en la próxima nómina. Si la cuenta es en Bs, se convierte con la tasa vigente.</p>
      <button class="btn" type="submit">${isEdit ? 'Guardar cambios' : 'Registrar adelanto'}</button></form>`);
    const adEl = $('#adF').elements;
    const oldPaidCur = isEdit
      ? (editAdv.amount_paid != null ? Number(editAdv.amount_paid) : (accs.find(a => String(a.id) === String(editAdv.account_id))?.currency === 'VES' ? Number(editAdv.amount_usd || 0) * Number(editAdv.exchange_rate || S.rate || 1) : Number(editAdv.amount_usd || 0)))
      : 0;
    const paintAdBal = () => {
      const a = accs.find(x => String(x.id) === adEl.acc.value), u = num(adEl.amt.value) || 0;
      const effA = (isEdit && a && String(a.id) === String(editAdv.account_id)) ? {...a, balance: Number(a.balance || 0) + oldPaidCur} : a;
      $('#adAccBal').innerHTML = accBalanceLine(effA, a?.currency === 'VES' ? u * (Number(defRate) || S.rate || 0) : u, true);
    };
    paintAdBal(); adEl.acc.onchange = paintAdBal; adEl.amt.oninput = paintAdBal;
    $('#adF').onsubmit = (e) => {
      e.preventDefault(); const el = e.target.elements;
      run(async () => {
        if (isEdit) {
          await q(db.rpc('actualizar_adelanto', {
            p_id: editAdv.id,
            p_employee_id: +el.emp.value,
            p_account_id: +el.acc.value,
            p_amount_usd: num(el.amt.value),
            p_date: el.date.value || caracasDate(),
            p_note: el.note.value.trim() || null,
            p_rate: Number(defRate) || S.rate || 1
          }));
          closeSheet(); toast(`Adelanto #${editAdv.id} actualizado`); render();
        } else {
          await q(db.rpc('registrar_adelanto', {
            p_employee_id: +el.emp.value,
            p_account_id: +el.acc.value,
            p_amount_usd: num(el.amt.value),
            p_date: el.date.value || caracasDate(),
            p_note: el.note.value.trim() || null,
            p_rate: S.rate
          }));
          closeSheet(); toast('Adelanto registrado'); render();
        }
      });
    };
  };

  $('#view').innerHTML = `<div class="list" id="adL">${rows.map(a => {
    const isVoid = a.status === 'anulado';
    const tag = isVoid ? 'Anulado' : (a.discounted_run_id ? 'Descontado en nómina #' + a.discounted_run_id : 'Pendiente de descontar');
    return `<button type="button" class="item" data-adid="${a.id}" style="${isVoid ? 'opacity:.62' : ''}"><span style="flex:1"><b style="${isVoid ? 'text-decoration:line-through' : ''}">${esc(a.employees?.name || 'Empleado')}</b>${a.updated_at && !isVoid ? ' <span class="badge" style="font-size:.66rem;vertical-align:middle">Editado</span>' : ''}<small>${dmy(a.advance_date)}${a.note ? ' | ' + esc(a.note) : ''}</small></span>
      <span class="n ${isVoid ? 'mut' : ''}"><b>${fmtCur(a.amount_usd)}</b><small>${esc(tag)}</small></span></button>`;
  }).join('') || '<p class="mut">No hay adelantos registrados. Pulsa + para dar uno.</p>'}</div>
    <button class="fab" id="adAdd" aria-label="Nuevo adelanto">+</button>`;

  $('#adAdd').onclick = () => openAdvanceForm(null);
  $('#adL').onclick = (e) => {
    const b = e.target.closest('[data-adid]'); if (!b) return;
    const a = rows.find(x => String(x.id) === b.dataset.adid); if (!a) return;
    const isVoid = a.status === 'anulado';
    const accName = accs.find(x => String(x.id) === String(a.account_id))?.name || '';
    openSheet(`Adelanto #${a.id}`, `<p><b>${esc(a.employees?.name || 'Empleado')}</b><br>${dmy(a.advance_date)}${accName ? ' | ' + esc(accName) : ''}<br><b>${fmtCur(a.amount_usd)}</b>${a.note ? '<br>Nota: ' + esc(a.note) : ''}${a.updated_at && !isVoid ? `<br><small class="mut">Editado el ${fdate(a.updated_at)}</small>` : ''}</p>
      ${isVoid
        ? '<p class="warn">Adelanto anulado</p>'
        : a.discounted_run_id
          ? `<p class="mut">Ya fue descontado en la <b>Nómina #${a.discounted_run_id}</b>. Si necesitas cambiarlo, edita o anula esa nómina.</p><div class="row"><button type="button" class="btn ghost" id="adGoRun" data-nodelay="1">Ver Nómina #${a.discounted_run_id}</button></div>`
          : '<div class="row"><button type="button" class="btn" id="adEditBtn" data-nodelay="1">Editar adelanto</button><button type="button" class="btn ghost" id="adVoidBtn" style="color:var(--bad)">Anular adelanto</button></div>'}`);
    if ($('#adGoRun')) $('#adGoRun').onclick = () => run(() => runSheet(a.discounted_run_id));
    if ($('#adEditBtn')) $('#adEditBtn').onclick = () => openAdvanceForm(a);
    if ($('#adVoidBtn')) $('#adVoidBtn').onclick = () => run(async () => {
      if (!confirm('¿Anular este adelanto? El dinero vuelve a la cuenta.')) return;
      await q(db.rpc('anular_adelanto', {p_id: a.id}));
      closeSheet(); toast('Adelanto anulado'); render();
    });
  };
}
