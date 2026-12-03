// Módulo opcional: Préstamos del negocio (créditos bancarios/terceros y dinero prestado desde caja)
// Separa abono a capital vs intereses, opera nativamente en USD o Bs según la cuenta y proyecta próximas cuotas.
const LN = {f: 'activos', q: ''};

const LN_FREQ = {
  mensual: 'Mensual',
  quincenal: 'Quincenal',
  semanal: 'Semanal',
  libre: 'Pagos libres (sin fecha fija)'
};

function nextLoanDate(baseDate, freq, steps = 1) {
  if (!baseDate || freq === 'libre') return '';
  const d = new Date(String(baseDate).slice(0, 10) + 'T12:00:00');
  if (isNaN(d.getTime())) return '';
  const n = Math.max(1, Number(steps) || 1);
  if (freq === 'semanal') d.setDate(d.getDate() + 7 * n);
  else if (freq === 'quincenal') d.setDate(d.getDate() + 15 * n);
  else d.setMonth(d.getMonth() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function loanDueInfo(loan) {
  if (!loan || loan.status !== 'activo' || !loan.next_due_date) return null;
  const hoy = caracasDate();
  const d1 = new Date(hoy + 'T12:00:00');
  const d2 = new Date(String(loan.next_due_date).slice(0, 10) + 'T12:00:00');
  if (isNaN(d2.getTime())) return null;
  const diff = Math.round((d2 - d1) / 86400000);
  if (diff < 0) return {state: 'late', cls: 'out', txt: `Vencido (${dmy(loan.next_due_date)})`, days: diff};
  if (diff === 0) return {state: 'today', cls: 'out', txt: 'Cuota HOY', days: 0};
  if (diff <= 3) return {state: 'soon', cls: 'low', txt: `Vence en ${diff}d (${dmy(loan.next_due_date)})`, days: diff};
  return {state: 'ok', cls: '', txt: `Próx: ${dmy(loan.next_due_date)}`, days: diff};
}

// Estima desglose capital + interés por cuota cuando el usuario define cuota fija o total de cuotas
function estimateInstallmentSplit(loan) {
  const cap = Number(loan.principal_usd || 0);
  const paid = Number(loan.paid_principal_usd || 0);
  const rem = Math.max(0, Math.round((cap - paid) * 100) / 100);
  const inst = Number(loan.installment_usd || 0);
  const totN = Number(loan.total_installments || 0);
  const paidN = Number(loan.paid_installments || 0);
  const leftN = totN > paidN ? (totN - paidN) : 0;

  if (inst > 0 && leftN > 0) {
    const capPart = Math.min(rem, Math.round((rem / leftN) * 100) / 100);
    const intPart = Math.max(0, Math.round((inst - capPart) * 100) / 100);
    return {cap: capPart, intr: intPart, total: Math.round((capPart + intPart) * 100) / 100, hasSug: true};
  }
  if (inst > 0) {
    if (inst <= rem + 0.01) return {cap: Math.min(rem, inst), intr: 0, total: Math.min(rem, inst), hasSug: true};
    return {cap: rem, intr: Math.round((inst - rem) * 100) / 100, total: inst, hasSug: true};
  }
  if (leftN > 0) {
    const capPart = Math.min(rem, Math.round((rem / leftN) * 100) / 100);
    return {cap: capPart, intr: 0, total: capPart, hasSug: true};
  }
  return {cap: 0, intr: 0, total: 0, hasSug: false};
}

function buildProjectedSchedule(loan) {
  if (!loan || loan.status !== 'activo') return [];
  const cap = Number(loan.principal_usd || 0);
  const paid = Number(loan.paid_principal_usd || 0);
  let rem = Math.max(0, Math.round((cap - paid) * 100) / 100);
  if (rem <= 0.01) return [];

  const totN = Number(loan.total_installments || 0);
  const paidN = Number(loan.paid_installments || 0);
  const inst = Number(loan.installment_usd || 0);
  const freq = loan.frequency || 'mensual';
  const startDate = loan.next_due_date || '';
  if (!startDate && !(totN > paidN) && !(inst > 0)) return [];

  let count = 0;
  if (totN > paidN) count = Math.min(12, totN - paidN);
  else if (inst > 0) count = Math.min(12, Math.max(1, Math.ceil(rem / inst)));
  else count = 1;

  const baseSplit = estimateInstallmentSplit(loan);
  if (!baseSplit.hasSug) return [];

  const rows = [];
  for (let i = 0; i < count && rem > 0.01; i++) {
    const numCuota = paidN + i + 1;
    const isLast = (totN > 0 && numCuota >= totN) || (rem <= baseSplit.cap + 0.02);
    const capPart = isLast ? rem : Math.min(rem, baseSplit.cap);
    const intPart = baseSplit.intr;
    const totPart = Math.round((capPart + intPart) * 100) / 100;
    rem = Math.max(0, Math.round((rem - capPart) * 100) / 100);
    const dueDate = startDate ? (i === 0 ? startDate : nextLoanDate(startDate, freq, i)) : '';
    rows.push({num: numCuota, date: dueDate, cap: capPart, intr: intPart, total: totPart, remAfter: rem});
  }
  return rows;
}

async function viewPrestamos() {
  const loans = await q(db.from('loans').select('*, accounts(name,currency)').order('id', {ascending: false}));

  const actLoans = loans.filter(l => l.status === 'activo');
  const deudaBanco = actLoans.filter(l => l.kind === 'recibido').reduce((s, l) => s + Math.max(0, Number(l.principal_usd || 0) - Number(l.paid_principal_usd || 0)), 0);
  const meDeben = actLoans.filter(l => l.kind === 'otorgado').reduce((s, l) => s + Math.max(0, Number(l.principal_usd || 0) - Number(l.paid_principal_usd || 0)), 0);
  const dueSoon = actLoans.filter(l => { const d = loanDueInfo(l); return d && d.state !== 'ok'; }).length;
  const hasGranted = loans.some(l => l.kind === 'otorgado');

  $('#view').innerHTML = `
    <div class="stats">
      <div class="stat ${deudaBanco > 0.01 ? 'warn' : ''}">
        <span>Debo en préstamos</span>
        <b>${fmtCur(deudaBanco)}</b>
        <span>${S.bimoneda !== false && S.rate ? fmtSec(deudaBanco * S.rate) + ' hoy' : actLoans.filter(l => l.kind === 'recibido').length + ' activos'}</span>
      </div>
      ${hasGranted || meDeben > 0.01 ? `<div class="stat">
        <span>Prestado (por cobrar)</span>
        <b>${fmtCur(meDeben)}</b>
        <span>${S.bimoneda !== false && S.rate ? fmtSec(meDeben * S.rate) + ' hoy' : actLoans.filter(l => l.kind === 'otorgado').length + ' activos'}</span>
      </div>` : ''}
      <div class="stat ${dueSoon ? 'bad' : ''}">
        <span>Préstamos activos</span>
        <b>${actLoans.length}</b>
        <span>${dueSoon ? `${dueSoon} ${dueSoon === 1 ? 'cuota pronta/vencida' : 'cuotas prontas/vencidas'}` : 'Todos al día'}</span>
      </div>
    </div>

    <div class="card stack" style="margin-bottom:.8rem">
      <div class="row0" style="gap:.5rem">
        <button type="button" class="btn" id="lnAddTop" data-nodelay="1" style="flex:1">+ Registrar préstamo</button>
      </div>
      <p class="mut" style="margin:0">Lleva tus créditos bancarios o préstamos de caja cuota a cuota. El abono a capital baja tu deuda y solo los intereses cuentan como gasto.</p>
      <input id="lnQ" type="search" placeholder="Buscar banco, entidad o persona..." value="${esc(LN.q)}">
      <div class="chips" id="lnF">
        <button type="button" data-f="activos" class="${LN.f === 'activos' ? 'on' : ''}">Activos (${actLoans.length})</button>
        <button type="button" data-f="recibido" class="${LN.f === 'recibido' ? 'on' : ''}">Recibidos</button>
        <button type="button" data-f="otorgado" class="${LN.f === 'otorgado' ? 'on' : ''}">Otorgados</button>
        <button type="button" data-f="pagado" class="${LN.f === 'pagado' ? 'on' : ''}">Pagados</button>
        <button type="button" data-f="anulado" class="${LN.f === 'anulado' ? 'on' : ''}">Anulados</button>
      </div>
    </div>

    <div class="list" id="lnL"></div>
    <button class="fab" id="lnAdd" aria-label="Nuevo préstamo">+</button>`;

  const draw = () => {
    const t = LN.q.trim().toLowerCase();
    const list = loans.filter(l => {
      if (LN.f === 'activos' && l.status !== 'activo') return false;
      if (LN.f === 'recibido' && !(l.kind === 'recibido' && l.status === 'activo')) return false;
      if (LN.f === 'otorgado' && !(l.kind === 'otorgado' && l.status === 'activo')) return false;
      if (LN.f === 'pagado' && l.status !== 'pagado') return false;
      if (LN.f === 'anulado' && l.status !== 'anulado') return false;
      if (!t) return true;
      return (`#${l.id} ${l.lender_name || ''} ${l.notes || ''}`).toLowerCase().includes(t);
    });

    $('#lnL').innerHTML = list.map(l => {
      const cap = Number(l.principal_usd || 0);
      const paid = Number(l.paid_principal_usd || 0);
      const rem = Math.max(0, cap - paid);
      const pct = cap > 0 ? Math.min(100, Math.round((paid / cap) * 100)) : 0;
      const isRec = l.kind === 'recibido';
      const isAct = l.status === 'activo';
      const due = loanDueInfo(l);
      const badgeCls = l.status === 'pagado' ? 'ok' : l.status === 'anulado' ? 'out' : (due && due.state !== 'ok' ? due.cls : 'prep');
      const badgeTxt = l.status === 'pagado' ? 'Saldado' : l.status === 'anulado' ? 'Anulado' : (due ? due.txt : (isRec ? 'Por pagar' : 'Por cobrar'));
      const cuoTxt = l.total_installments > 0 ? ` · Cuota ${l.paid_installments || 0}/${l.total_installments}` : (l.paid_installments > 0 ? ` · ${l.paid_installments} ${l.paid_installments === 1 ? 'abono' : 'abonos'}` : '');
      return `<div class="loan-item ${due && due.state === 'late' ? 'ord-late' : due && (due.state === 'today' || due.state === 'soon') ? 'ord-today' : ''}">
        <button type="button" class="loan-item-main" data-lid="${l.id}">
          <span style="flex:1;min-width:140px">
            <b>${esc(l.lender_name)}</b>
            <small style="display:block;color:var(--mut)">${isRec ? 'Crédito recibido' : 'Dinero prestado'} · ${LN_FREQ[l.frequency] || l.frequency}${cuoTxt}</small>
            <div class="loan-bar"><i style="width:${pct}%"></i></div>
            <small style="display:block;color:var(--mut)">Amortizado: <b>${fmtCur(paid)}</b> de ${fmtCur(cap)} (${pct}%)${Number(l.paid_interest_usd || 0) > 0.005 ? ` · Intereses: ${fmtCur(l.paid_interest_usd)}` : ''}</small>
          </span>
          <span class="n" style="flex:none">
            <b class="${rem > 0.01 ? (isRec ? 'warn' : 'pos') : 'in'}" style="display:block">${rem > 0.01 ? fmtCur(rem) : 'Pagado'}</b>
            <span class="badge ${badgeCls}" style="font-size:.7rem">${esc(badgeTxt)}</span>
          </span>
        </button>
        ${isAct ? `<div class="loan-item-foot">
          <small class="mut">${l.installment_usd > 0 ? 'Cuota ref: <b>' + fmtCur(l.installment_usd) + '</b>' : 'Toca para ver historial'}</small>
          <div class="row0" style="gap:.4rem">
            <button type="button" class="lnk" data-lid="${l.id}" style="font-size:.82rem">Ver detalle</button>
            <button type="button" class="btn" data-lpay="${l.id}" data-nodelay="1" style="min-height:36px;padding:.25rem .75rem;font-size:.84rem">${isRec ? 'Pagar cuota' : 'Cobrar abono'}</button>
          </div>
        </div>` : ''}
      </div>`;
    }).join('') || '<p class="mut">No hay préstamos en esta vista. Pulsa <b>+ Registrar préstamo</b> para agregar uno.</p>';
  };
  draw();

  $('#lnQ').oninput = (e) => { LN.q = e.target.value; draw(); };
  $('#lnF').onclick = (e) => {
    const b = e.target.closest('[data-f]'); if (!b) return;
    LN.f = b.dataset.f;
    document.querySelectorAll('#lnF button').forEach(x => x.classList.toggle('on', x === b));
    draw();
  };
  $('#lnAdd').onclick = () => run(() => loanForm(null));
  if ($('#lnAddTop')) $('#lnAddTop').onclick = () => run(() => loanForm(null));
  $('#lnL').onclick = (e) => {
    const payB = e.target.closest('[data-lpay]');
    if (payB) {
      const l = loans.find(x => String(x.id) === payB.dataset.lpay);
      if (l) run(() => loanPayForm(l, null));
      return;
    }
    const b = e.target.closest('[data-lid]');
    if (b) run(() => loanSheet(+b.dataset.lid));
  };
}

async function loanSheet(id) {
  const [loan, pays, set] = await Promise.all([
    q(db.from('loans').select('*, accounts(name,currency)').eq('id', id).single()),
    q(db.from('loan_payments').select('*, accounts(name,currency)').eq('loan_id', id).order('id', {ascending: false})),
    q(db.from('settings').select('business_name').eq('id', 1).single()).catch(() => ({}))
  ]);

  const cap = Number(loan.principal_usd || 0);
  const paid = Number(loan.paid_principal_usd || 0);
  const intPaid = Number(loan.paid_interest_usd || 0);
  const rem = Math.max(0, Math.round((cap - paid) * 100) / 100);
  const pct = cap > 0 ? Math.min(100, Math.round((paid / cap) * 100)) : 0;
  const isRec = loan.kind === 'recibido';
  const isAct = loan.status === 'activo';
  const showBs = S.bimoneda !== false && S.rate > 0;
  const activePaysCount = pays.filter(p => p.status !== 'anulado').length;
  const schedule = isAct ? buildProjectedSchedule(loan) : [];
  const hoy = caracasDate();
  const hasSchedInt = schedule.some(x => x.intr > 0.005);

  openSheet(`${isRec ? 'Crédito' : 'Préstamo'} #${loan.id} · ${esc(loan.lender_name)}`, `
    <div class="stack">
      <div class="card" style="margin:0;padding:.85rem .95rem;background:var(--bg)">
        <div class="title-row">
          <b>${isRec ? 'Préstamo recibido (Deuda)' : 'Préstamo otorgado (Por cobrar)'}</b>
          <span class="badge ${loan.status === 'pagado' ? 'ok' : loan.status === 'anulado' ? 'out' : 'prep'}">${loan.status === 'pagado' ? 'Saldado' : loan.status === 'anulado' ? 'Anulado' : 'Activo'}</span>
        </div>
        <div class="loan-bar" style="height:10px;margin:.55rem 0"><i style="width:${pct}%"></i></div>
        <div class="rl" style="border:0;padding:.15rem 0"><span>Capital original</span><b>${fmtCur(cap)}</b></div>
        <div class="rl" style="border:0;padding:.15rem 0"><span>Capital amortizado (${pct}%)</span><b class="in">${fmtCur(paid)}</b></div>
        ${intPaid > 0.005 ? `<div class="rl" style="border:0;padding:.15rem 0"><span>${isRec ? 'Intereses pagados (gasto)' : 'Intereses cobrados'}</span><b>${fmtCur(intPaid)}</b></div>` : ''}
        <div class="rl tot" style="padding:.3rem 0 0"><span>Saldo pendiente de capital</span><b class="${rem > 0.01 ? (isRec ? 'neg' : 'pos') : 'in'}">${fmtCur(rem)}${showBs && rem > 0.01 ? ' (' + fmtSec(rem * S.rate) + ')' : ''}</b></div>
        <small class="mut" style="display:block;margin-top:.35rem">
          Inicio: ${dmy(loan.start_date)} · Frecuencia: ${LN_FREQ[loan.frequency] || loan.frequency}
          ${loan.installment_usd > 0 ? ` · Cuota ref: ${fmtCur(loan.installment_usd)}` : ''}
          ${loan.total_installments > 0 ? ` · Cuotas: ${loan.paid_installments || 0} de ${loan.total_installments}` : ''}
          ${loan.next_due_date ? `<br><b>Próximo pago: ${dmy(loan.next_due_date)}</b>` : ''}
          ${loan.notes ? `<br>Nota: ${esc(loan.notes)}` : ''}
        </small>
      </div>

      ${isAct ? `<div class="row" style="margin:0">
        <button type="button" class="btn" id="lsPay" data-nodelay="1">${isRec ? 'Registrar pago / cuota' : 'Registrar cobro / abono'}</button>
      </div>` : ''}

      <div class="row" style="margin:0">
        <button type="button" class="btn ghost" id="lsWa">Resumen WhatsApp</button>
        ${loan.status !== 'anulado' ? '<button type="button" class="btn ghost" id="lsEdit">Editar</button>' : ''}
        ${loan.status !== 'anulado' ? '<button type="button" class="btn ghost bad" id="lsAnu">Anular</button>' : '<button type="button" class="btn ghost bad" id="lsDel">Eliminar</button>'}
      </div>

      ${schedule.length ? `<details class="card" style="margin:0;padding:.75rem .9rem;background:var(--bg)" ${schedule.length <= 4 ? 'open' : ''}>
        <summary style="font-weight:800;cursor:pointer">Próximas cuotas proyectadas (${schedule.length})</summary>
        <div class="scroll" style="margin-top:.55rem">
          <table>
            <thead><tr><th>#</th><th>Fecha</th><th class="n">Capital</th>${hasSchedInt ? '<th class="n">Interés</th>' : ''}<th class="n">Total</th><th></th></tr></thead>
            <tbody id="lsSched">
              ${schedule.map((s, idx) => {
                const late = s.date && s.date < hoy;
                const todayHit = s.date && s.date === hoy;
                return `<tr>
                  <td><b>${s.num}</b></td>
                  <td class="${late ? 'bad' : todayHit ? 'warn' : ''}">${s.date ? dmy(s.date) : '-'}</td>
                  <td class="n">${fmtCur(s.cap)}</td>
                  ${hasSchedInt ? `<td class="n">${fmtCur(s.intr)}</td>` : ''}
                  <td class="n"><b>${fmtCur(s.total)}</b></td>
                  <td class="n">${idx === 0 ? `<button type="button" class="lnk" data-paysched="0" style="padding:.1rem .3rem">Pagar</button>` : ''}</td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
      </details>` : ''}

      <h2 style="margin:.4rem 0 0;font-size:1rem">Historial de cuotas / abonos (${activePaysCount})</h2>
      <div class="list" id="lsPays">
        ${pays.map(p => {
          const anul = p.status === 'anulado';
          return `<div class="item" style="gap:.5rem;align-items:center;${anul ? 'opacity:.6' : ''}">
            <span style="flex:1;min-width:0">
              <b>${dmy(p.payment_date)} · ${fmtCur(p.total_usd)}${anul ? ' <span class="badge out" style="font-size:.68rem">Anulada</span>' : ''}</b>
              <small>Capital: ${fmtCur(p.principal_usd)}${Number(p.interest_usd || 0) > 0.005 ? ' · Interés: ' + fmtCur(p.interest_usd) : ''}</small>
              <small>${esc(p.accounts?.name || 'Cuenta')} (${money(p.amount_orig, p.currency)})${p.reference ? ' · Ref: ' + esc(p.reference) : ''}${p.note ? ' · ' + esc(p.note) : ''}</small>
            </span>
            ${!anul ? `<button type="button" class="lnk bad" data-anupay="${p.id}" style="font-size:.82rem">Anular</button>` : ''}
          </div>`;
        }).join('') || '<p class="mut" style="margin:0">Aún no se han registrado cuotas en este préstamo.</p>'}
      </div>
    </div>`);

  if (isAct && $('#lsPay')) $('#lsPay').onclick = () => run(() => loanPayForm(loan, null));
  if ($('#lsSched')) {
    $('#lsSched').onclick = (e) => {
      const b = e.target.closest('[data-paysched]'); if (!b) return;
      const item = schedule[+b.dataset.paysched];
      if (item) run(() => loanPayForm(loan, item));
    };
  }
  if ($('#lsEdit')) $('#lsEdit').onclick = () => run(() => loanForm(loan, activePaysCount === 0));
  if ($('#lsAnu')) $('#lsAnu').onclick = () => run(async () => {
    if (!confirm('¿Anular este préstamo? Se revertirán los movimientos de caja y gastos de intereses asociados.')) return;
    await q(db.rpc('anular_prestamo', {p_id: loan.id}));
    closeSheet(); toast('Préstamo anulado'); render();
  });
  if ($('#lsDel')) $('#lsDel').onclick = () => run(async () => {
    if (!confirm('¿Eliminar definitivamente este préstamo anulado de la lista?')) return;
    await q(db.rpc('eliminar_prestamo', {p_id: loan.id}));
    closeSheet(); toast('Préstamo eliminado'); render();
  });

  $('#lsWa').onclick = () => {
    const lines = [
      `*RESUMEN DE PRÉSTAMO #${loan.id} — ${String(set?.business_name || 'MI NEGOCIO').toUpperCase()}*`,
      `${isRec ? 'Entidad / Acreedor' : 'Beneficiario'}: ${loan.lender_name}`,
      `Fecha: ${dmy(caracasDate())}`,
      '',
      `• Capital original: ${fmtCur(cap)}`,
      `• Capital pagado: ${fmtCur(paid)} (${pct}%)`,
      intPaid > 0.005 ? `• Intereses acumulados: ${fmtCur(intPaid)}` : '',
      `*• Saldo pendiente: ${fmtCur(rem)}*${showBs && rem > 0.01 ? ' (' + fmtSec(rem * S.rate) + ')' : ''}`,
      loan.next_due_date ? `• Próxima cuota: ${dmy(loan.next_due_date)}` : ''
    ].filter(Boolean);
    window.open(`https://wa.me/${waDigits(loan.phone || '')}?text=${encodeURIComponent(lines.join('\n'))}`, '_blank');
  };

  $('#lsPays').onclick = (e) => {
    const b = e.target.closest('[data-anupay]'); if (!b) return;
    run(async () => {
      if (!confirm('¿Anular esta cuota? El dinero volverá a la cuenta y el saldo del préstamo se restaurará.')) return;
      await q(db.rpc('anular_cuota_prestamo', {p_id: +b.dataset.anupay}));
      toast('Cuota anulada');
      render();
      await loanSheet(loan.id);
    });
  };
}

async function loanForm(loan, allowCoreEdit = false) {
  const accs = await loadActiveAccounts();
  const isEdit = !!loan;
  const canEditCore = !isEdit || (allowCoreEdit && !loan.moved_cash_on_create);
  const hoy = caracasDate();
  const defNext = nextLoanDate(hoy, 'mensual');
  const bi = S.bimoneda !== false;

  openSheet(isEdit ? `Editar préstamo #${loan.id}` : 'Registrar préstamo', `<form id="lnF" class="stack">
    ${canEditCore ? `
      <label>Tipo de préstamo
        <select name="kind">
          <option value="recibido" ${(loan?.kind || 'recibido') === 'recibido' ? 'selected' : ''}>Préstamo recibido (Banco, financiera, familiar — debo pagarlo)</option>
          <option value="otorgado" ${loan?.kind === 'otorgado' ? 'selected' : ''}>Préstamo otorgado (Dinero que el negocio presta — me deben pagar)</option>
        </select>
      </label>
    ` : ''}
    <div class="grid">
      <label>Banco, entidad o persona<input name="lender" value="${esc(loan?.lender_name || '')}" placeholder="Ej: Banco de Venezuela, Banesco" required></label>
      <label>Teléfono / WhatsApp (opcional)<input name="phone" type="tel" value="${esc(loan?.phone || '')}" placeholder="Ej: 0414-0000000"></label>
    </div>

    ${!isEdit ? `
      <div class="card stack" style="margin:0;padding:.75rem .85rem;background:var(--bg)">
        <label style="margin:0">¿Cómo deseas registrar este préstamo?
          <select name="move_cash">
            <option value="0">Ya venía en curso (solo llevar control sin alterar mi saldo actual)</option>
            <option value="1">Préstamo nuevo hoy (sumar/restar el dinero en una cuenta)</option>
          </select>
        </label>
        <div id="lnAccW" class="stack hidden" style="gap:.45rem">
          ${accs.length ? `
            <label style="margin:0">Cuenta donde entra / sale el dinero<select name="acc">${acctOpts(accs)}</select></label>
            <div id="lnRateW" class="hidden">
              <label style="margin:0">Tasa (${esc(secSym())}/${esc(curLabel())})<input name="rate" type="number" step="any" min="0.0001" value="${S.rate || ''}"></label>
            </div>
            <small id="lnAccBal" class="mut"></small>
          ` : '<small class="bad">No tienes cuentas creadas aún. Crea una en Finanzas &gt; Cuentas o selecciona "Ya venía en curso".</small>'}
        </div>
      </div>
    ` : ''}

    ${canEditCore ? `
      <div class="grid">
        <label>Monto capital del préstamo (${esc(curLabel())})<input name="principal" type="number" step="0.01" min="0.01" value="${loan?.principal_usd || ''}" placeholder="Ej: 1000" required></label>
        <div id="lnAlreadyW">
          <label>Capital ya pagado antes de hoy<input name="already" type="number" step="0.01" min="0" value="${loan?.paid_principal_usd || 0}"></label>
        </div>
      </div>
    ` : ''}

    <div class="grid">
      <label>Cuota estimada (${esc(curLabel())}, opcional)<input name="inst" type="number" step="0.01" min="0" value="${loan?.installment_usd || ''}" placeholder="Ej: 95"></label>
      <label>N.° total de cuotas (opcional)<input name="tot_inst" type="number" min="0" step="1" value="${loan?.total_installments || ''}" placeholder="Ej: 12"></label>
    </div>
    ${canEditCore ? `<div id="lnPaidInstW"><label>Cuotas ya pagadas antes de hoy (opcional)<input name="paid_inst" type="number" min="0" step="1" value="${loan?.paid_installments || 0}"></label></div>` : ''}
    <div id="lnProjInfo" class="mut" style="font-size:.84rem"></div>

    <div class="grid">
      <label>Frecuencia de pago
        <select name="freq">
          ${Object.entries(LN_FREQ).map(([k, v]) => `<option value="${k}" ${(loan?.frequency || 'mensual') === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}
        </select>
      </label>
      <label>Próxima fecha de pago (opcional)<input name="next_due" type="date" value="${esc(loan ? (loan.next_due_date || '') : defNext)}"></label>
    </div>
    ${!isEdit ? `<label>Fecha de inicio<input name="start_date" type="date" value="${hoy}"></label>` : ''}
    <label>Notas (N.° de crédito, tasa, detalles)<textarea name="notes" rows="2" placeholder="Ej: Crédito comercial 12 cuotas...">${esc(loan?.notes || '')}</textarea></label>
    <button class="btn" type="submit">${isEdit ? 'Guardar cambios' : 'Guardar préstamo'}</button>
  </form>`);

  const f = $('#lnF'), el = f.elements;
  const paintProj = () => {
    const mv = !isEdit && el.move_cash?.value === '1';
    const cap = canEditCore ? (num(el.principal?.value) || 0) : Number(loan?.principal_usd || 0);
    const alr = mv ? 0 : (canEditCore ? (num(el.already?.value) || 0) : Number(loan?.paid_principal_usd || 0));
    const rem = Math.max(0, cap - alr);
    const inst = num(el.inst?.value) || 0;
    const totN = parseInt(el.tot_inst?.value || 0, 10) || 0;
    const paidN = mv ? 0 : (canEditCore ? (parseInt(el.paid_inst?.value || 0, 10) || 0) : Number(loan?.paid_installments || 0));
    const leftN = totN > paidN ? (totN - paidN) : 0;
    const parts = [];
    if (cap > 0) parts.push(`Saldo inicial pendiente: <b>${fmtCur(rem)}</b>`);
    if (inst > 0 && leftN > 0) {
      const totalRest = inst * leftN;
      const intEst = Math.max(0, totalRest - rem);
      parts.push(`Total en ${leftN} cuotas: <b>${fmtCur(totalRest)}</b>${intEst > 0.01 ? ` (≈ ${fmtCur(intEst)} intereses)` : ''}`);
    }
    if ($('#lnProjInfo')) $('#lnProjInfo').innerHTML = parts.join(' · ');
  };

  if (!isEdit) {
    const syncCash = () => {
      const mv = el.move_cash.value === '1';
      $('#lnAccW').classList.toggle('hidden', !mv);
      if ($('#lnAlreadyW')) $('#lnAlreadyW').classList.toggle('hidden', mv);
      if ($('#lnPaidInstW')) $('#lnPaidInstW').classList.toggle('hidden', mv);
      if (el.already) { el.already.disabled = mv; if (mv) el.already.value = 0; }
      if (el.paid_inst) { el.paid_inst.disabled = mv; if (mv) el.paid_inst.value = 0; }
      if (el.acc) el.acc.disabled = !mv;

      const selAcc = (mv && el.acc) ? accs.find(x => String(x.id) === el.acc.value) : null;
      const needRate = mv && selAcc?.currency === 'VES';
      if ($('#lnRateW')) $('#lnRateW').classList.toggle('hidden', !needRate);
      if (el.rate) el.rate.disabled = !needRate;

      if (mv && selAcc) {
        const netCap = Math.max(0, num(el.principal.value) || 0);
        const rt = needRate ? (num(el.rate?.value) || S.rate || 0) : 1;
        const amt = needRate ? netCap * rt : netCap;
        if ($('#lnAccBal')) {
          $('#lnAccBal').innerHTML = needRate && !(rt > 0)
            ? '<span class="bad">Indica una tasa válida para convertir a bolívares.</span>'
            : accBalanceLine(selAcc, amt, el.kind.value === 'otorgado');
        }
      }
      paintProj();
    };
    el.move_cash.onchange = syncCash;
    el.kind.onchange = syncCash;
    el.principal.oninput = syncCash;
    if (el.already) el.already.oninput = syncCash;
    if (el.acc) el.acc.onchange = syncCash;
    if (el.rate) el.rate.oninput = syncCash;
    el.freq.onchange = () => { el.next_due.value = nextLoanDate(el.start_date.value || hoy, el.freq.value); };
    syncCash();
  }
  ['inst', 'tot_inst', 'paid_inst', 'principal', 'already'].forEach(k => {
    if (el[k]) el[k].addEventListener('input', paintProj);
  });
  paintProj();

  f.onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      if (isEdit) {
        const upd = {
          lender_name: el.lender.value.trim(),
          phone: el.phone.value.trim() || null,
          installment_usd: Math.max(0, num(el.inst.value) || 0),
          total_installments: Math.max(0, parseInt(el.tot_inst.value || 0, 10) || 0),
          frequency: el.freq.value,
          next_due_date: el.next_due.value || null,
          notes: el.notes.value.trim() || null
        };
        if (canEditCore) {
          const np = Math.max(0.01, num(el.principal.value) || 0);
          const na = Math.min(np, Math.max(0, num(el.already.value) || 0));
          upd.kind = el.kind.value;
          upd.principal_usd = Math.round(np * 100) / 100;
          upd.paid_principal_usd = Math.round(na * 100) / 100;
          upd.paid_installments = Math.max(0, parseInt(el.paid_inst?.value || 0, 10) || 0);
          upd.status = (np - na) <= 0.01 ? 'pagado' : 'activo';
        }
        await q(db.from('loans').update(upd).eq('id', loan.id));
        closeSheet(); toast('Préstamo actualizado'); render();
        await loanSheet(loan.id);
        return;
      }
      const mv = el.move_cash.value === '1';
      const principalVal = num(el.principal.value) || 0;
      const alreadyVal = mv ? 0 : (num(el.already?.value) || 0);
      if (!(principalVal > 0)) throw new Error('El monto capital debe ser mayor que cero');
      if (alreadyVal >= principalVal - 0.005) throw new Error('El monto ya pagado debe ser menor al capital total del préstamo');
      if (mv && !accs.length) throw new Error('Crea una cuenta en Finanzas > Cuentas o elige "Ya venía en curso"');
      const selAcc = mv ? accs.find(x => String(x.id) === el.acc?.value) : null;
      const needRate = mv && selAcc?.currency === 'VES';
      const rt = needRate ? (num(el.rate?.value) || S.rate || 0) : (bi ? (S.rate || 1) : 1);
      if (needRate && !(rt > 0)) throw new Error('Indica una tasa de cambio válida para mover dinero en bolívares');

      const lid = await q(db.rpc('registrar_prestamo', {
        p_kind: el.kind.value,
        p_lender_name: el.lender.value.trim(),
        p_phone: el.phone.value.trim() || null,
        p_principal_usd: principalVal,
        p_already_paid_usd: alreadyVal,
        p_installment_usd: num(el.inst.value) || 0,
        p_total_installments: parseInt(el.tot_inst.value || 0, 10) || 0,
        p_paid_installments: mv ? 0 : (parseInt(el.paid_inst?.value || 0, 10) || 0),
        p_frequency: el.freq.value,
        p_start_date: el.start_date.value || hoy,
        p_next_due_date: el.next_due.value || null,
        p_move_cash: mv,
        p_account_id: mv ? +el.acc.value : null,
        p_rate: rt || 1,
        p_notes: el.notes.value.trim() || null
      }));
      LN.f = 'activos';
      closeSheet(); toast('Préstamo registrado'); render();
      await loanSheet(lid);
    });
  };
}

async function loanPayForm(loan, preSched = null) {
  const accs = await loadActiveAccounts();
  if (!accs.length) return toast('Primero crea al menos una cuenta en Finanzas > Cuentas', true);
  const isRec = loan.kind === 'recibido';
  const rem = Math.max(0, Math.round((Number(loan.principal_usd || 0) - Number(loan.paid_principal_usd || 0)) * 100) / 100);
  const split = preSched
    ? {cap: preSched.cap, intr: preSched.intr, total: preSched.total, hasSug: true}
    : estimateInstallmentSplit(loan);
  const hoy = caracasDate();
  const baseForNext = preSched?.date || loan.next_due_date || hoy;
  const sugNext = nextLoanDate(baseForNext, loan.frequency || 'mensual', 1);
  const bi = S.bimoneda !== false;

  const defAccObj = accs.find(a => String(a.id) === String(loan.account_id)) || accs[0];
  const initIsVes = defAccObj?.currency === 'VES';
  const initRate = Number(S.rate || 0);
  const initTotVal = split.hasSug
    ? (initIsVes ? (initRate > 0 ? (split.total * initRate).toFixed(2) : '') : split.total.toFixed(2))
    : '';
  const initIntVal = split.hasSug && split.intr > 0.005
    ? (initIsVes ? (initRate > 0 ? (split.intr * initRate).toFixed(2) : '0') : split.intr.toFixed(2))
    : '0';

  openSheet(isRec ? `Pagar cuota · ${esc(loan.lender_name)}` : `Cobrar abono · ${esc(loan.lender_name)}`, `<form id="lpF" class="stack">
    <p class="mut" style="margin:0">Saldo actual de capital: <b>${fmtCur(rem)}</b>${bi && S.rate ? ` (${fmtSec(rem * S.rate)})` : ''}</p>
    <div class="grid">
      <label>${isRec ? 'Pagar desde la cuenta' : 'Recibir en la cuenta'}<select name="acc">${acctOpts(accs, defAccObj?.id)}</select></label>
      <label>Fecha<input name="pdate" type="date" value="${hoy}" required></label>
    </div>
    <small id="lpAccBal" style="display:block;margin-top:-.45rem"></small>

    <div id="lpRateW" class="${initIsVes ? '' : 'hidden'}">
      <label>Tasa de cambio (${esc(secSym())} por ${esc(curLabel())})<input name="rate" type="number" step="any" min="0.0001" value="${S.rate || ''}" ${initIsVes ? '' : 'disabled'}></label>
    </div>

    <div class="grid">
      <label id="lpTotLbl">Monto total ${isRec ? 'pagado' : 'cobrado'} (${initIsVes ? esc(secSym()) : esc(curLabel())})<input name="tot" type="number" step="0.01" min="0.01" value="${initTotVal}" placeholder="Ej: 50" required></label>
      <label id="lpIntLbl">De eso, ¿cuánto es interés? (${initIsVes ? esc(secSym()) : esc(curLabel())})<input name="intr" type="number" step="0.01" min="0" value="${initIntVal}"></label>
    </div>
    <div class="row" style="margin:-.35rem 0 0">
      ${split.hasSug ? `<button type="button" class="btn ghost" id="lpSug" data-nodelay="1" style="min-height:38px;font-size:.84rem">Cuota sugerida (${fmtCur(split.total)})</button>` : ''}
      <button type="button" class="btn ghost" id="lpFull" data-nodelay="1" style="min-height:38px;font-size:.84rem">Saldar capital (${fmtCur(rem)})</button>
    </div>

    <div id="lpSum" class="card" style="margin:0;padding:.75rem .9rem;background:var(--bg)"></div>

    <div class="grid">
      <label>Próxima fecha de pago (opcional)<input name="next_due" type="date" value="${esc(sugNext)}"></label>
      <label>Referencia bancaria<input name="ref" placeholder="Ej: 482910"></label>
    </div>
    <label>Nota (opcional)<input name="note" value="${preSched?.num ? 'Cuota #' + preSched.num : ''}" placeholder="Ej: Cuota del mes"></label>
    <button class="btn" type="submit">${isRec ? 'Registrar pago de cuota' : 'Registrar cobro'}</button>
  </form>`);

  const f = $('#lpF'), el = f.elements;
  const curAcc = () => accs.find(x => String(x.id) === el.acc.value);
  let prevCur = defAccObj?.currency || 'USD';

  const computeSplit = () => {
    const a = curAcc();
    const isVes = a?.currency === 'VES';
    const rt = isVes ? (num(el.rate?.value) || 0) : (bi ? (S.rate || 1) : 1);
    const rawTot = Math.max(0, num(el.tot.value) || 0);
    const rawInt = Math.max(0, num(el.intr.value) || 0);
    const totUsd = isVes ? (rt > 0 ? Math.round((rawTot / rt) * 100) / 100 : 0) : Math.round(rawTot * 100) / 100;
    let intUsd = isVes ? (rt > 0 ? Math.round((rawInt / rt) * 100) / 100 : 0) : Math.round(rawInt * 100) / 100;
    if (intUsd > totUsd) intUsd = totUsd;
    let capUsd = Math.round((totUsd - intUsd) * 100) / 100;
    let autoMovedExcess = false;
    if (capUsd > rem + 0.005) {
      const excess = Math.round((capUsd - rem) * 100) / 100;
      capUsd = rem;
      intUsd = Math.round((intUsd + excess) * 100) / 100;
      autoMovedExcess = true;
    }
    return {a, isVes, rt, rawTot, totUsd, capUsd, intUsd, autoMovedExcess};
  };

  const paint = () => {
    const c = computeSplit();
    const sym = c.isVes ? secSym() : curLabel();
    $('#lpRateW').classList.toggle('hidden', !c.isVes);
    el.rate.disabled = !c.isVes;
    $('#lpTotLbl').firstChild.textContent = `Monto total ${isRec ? 'pagado' : 'cobrado'} (${sym})`;
    $('#lpIntLbl').firstChild.textContent = `De eso, ¿cuánto es interés? (${sym})`;

    $('#lpAccBal').innerHTML = c.isVes && !(c.rt > 0)
      ? '<span class="bad">Escribe una tasa de cambio válida para pagar desde esta cuenta en bolívares.</span>'
      : accBalanceLine(c.a, c.rawTot, isRec);

    const newRem = Math.max(0, Math.round((rem - c.capUsd) * 100) / 100);
    $('#lpSum').innerHTML = `
      <div class="rl" style="border:0;padding:.15rem 0"><span>Total que ${isRec ? 'sale' : 'entra'} de la cuenta</span><b>${c.isVes ? fmtSec(c.rawTot) + (c.rt > 0 ? ' (≈ ' + fmtCur(c.totUsd) + ')' : '') : fmtCur(c.totUsd)}</b></div>
      <div class="rl" style="border:0;padding:.15rem 0"><span>Abono a capital (baja deuda)</span><b class="in">${fmtCur(c.capUsd)}</b></div>
      <div class="rl" style="border:0;padding:.15rem 0"><span>${isRec ? 'Intereses (se registra como gasto)' : 'Intereses cobrados'}</span><b>${fmtCur(c.intUsd)}</b></div>
      <div class="rl" style="border:0;padding:.2rem 0 0"><span>Nuevo saldo de capital</span><b class="${newRem <= 0.01 ? 'in' : 'warn'}">${newRem <= 0.01 ? '¡Préstamo saldado!' : fmtCur(newRem)}</b></div>
      ${c.autoMovedExcess ? `<small class="mut" style="display:block;margin-top:.25rem">El excedente sobre el saldo de capital (${fmtCur(rem)}) se aplicó automáticamente a intereses.</small>` : ''}`;
  };

  el.acc.onchange = () => {
    const a = curAcc();
    const nextCur = a?.currency || 'USD';
    const rt = num(el.rate?.value) || S.rate || 0;
    if (nextCur !== prevCur && rt > 0) {
      const tVal = num(el.tot.value) || 0;
      const iVal = num(el.intr.value) || 0;
      if (tVal > 0) el.tot.value = (nextCur === 'VES' ? tVal * rt : tVal / rt).toFixed(2);
      if (iVal > 0) el.intr.value = (nextCur === 'VES' ? iVal * rt : iVal / rt).toFixed(2);
    }
    prevCur = nextCur;
    paint();
  };

  ['rate', 'tot', 'intr'].forEach(k => {
    if (el[k]) {
      el[k].addEventListener('input', paint);
      el[k].addEventListener('change', paint);
    }
  });

  if ($('#lpSug')) {
    $('#lpSug').onclick = () => {
      const a = curAcc(), isVes = a?.currency === 'VES', rt = num(el.rate?.value) || S.rate || 0;
      if (isVes && !(rt > 0)) return toast('Indica una tasa de cambio primero', true);
      el.tot.value = (isVes ? split.total * rt : split.total).toFixed(2);
      el.intr.value = (isVes ? split.intr * rt : split.intr).toFixed(2);
      paint();
    };
  }
  $('#lpFull').onclick = () => {
    const a = curAcc(), isVes = a?.currency === 'VES', rt = num(el.rate?.value) || S.rate || 0;
    if (isVes && !(rt > 0)) return toast('Indica una tasa de cambio primero', true);
    const curInt = Math.max(0, num(el.intr.value) || 0);
    const capInCur = isVes ? rem * rt : rem;
    el.tot.value = (capInCur + curInt).toFixed(2);
    el.next_due.value = '';
    paint();
  };
  paint();

  f.onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const c = computeSplit();
      if (c.isVes && !(c.rt > 0)) throw new Error('Escribe una tasa de cambio válida para operar en bolívares');
      if (!(c.rawTot > 0) || !(c.totUsd > 0)) throw new Error('Escribe el monto pagado');
      const res = await q(db.rpc('registrar_cuota_prestamo', {
        p_loan_id: loan.id,
        p_account_id: +el.acc.value,
        p_date: el.pdate.value || hoy,
        p_rate: c.rt || 1,
        p_principal_usd: c.capUsd,
        p_interest_usd: c.intUsd,
        p_amount_orig: c.rawTot,
        p_reference: el.ref.value.trim() || null,
        p_note: el.note.value.trim() || null,
        p_next_due_date: el.next_due.value || null
      }));
      toast(res.status === 'pagado' ? '¡Préstamo saldado por completo!' : `Cuota registrada · Saldo restante: ${fmtCur(res.remaining_usd)}`);
      render();
      await loanSheet(loan.id);
    });
  };
}
