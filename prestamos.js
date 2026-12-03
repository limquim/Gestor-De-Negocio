// Módulo opcional: Préstamos del negocio (créditos bancarios/terceros y dinero prestado desde caja)
// Separa abono a capital vs intereses, soporta cuentas en moneda principal o Bs, y proyecta próximas cuotas.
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

// Estima desglose capital + interés por cuota cuando el usuario define cuota fija y número total de cuotas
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
    return {cap: capPart, intr: intPart, total: Math.round((capPart + intPart) * 100) / 100};
  }
  if (inst > 0) {
    if (inst <= rem + 0.01) return {cap: Math.min(rem, inst), intr: 0, total: Math.min(rem, inst)};
    return {cap: rem, intr: Math.round((inst - rem) * 100) / 100, total: inst};
  }
  if (leftN > 0) {
    const capPart = Math.min(rem, Math.round((rem / leftN) * 100) / 100);
    return {cap: capPart, intr: 0, total: capPart};
  }
  return {cap: rem, intr: 0, total: rem};
}

// Genera tabla proyectada de las próximas cuotas (hasta 12) para préstamos activos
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
  const [loans, accs] = await Promise.all([
    q(db.from('loans').select('*, accounts(name,currency)').order('id', {ascending: false})),
    loadActiveAccounts()
  ]);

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
        <button type="button" class="btn" id="lnAddTop" style="flex:1">+ Registrar préstamo</button>
      </div>
      <p class="mut" style="margin:0">Lleva el control de tus créditos bancarios o préstamos de caja cuota a cuota. El abono a capital baja tu deuda y solo los intereses se contabilizan como gasto.</p>
      <input id="lnQ" type="search" placeholder="Buscar banco, entidad o persona..." value="${esc(LN.q)}">
      <div class="chips" id="lnF">
        <button type="button" data-f="activos" class="${LN.f === 'activos' ? 'on' : ''}">Activos (${actLoans.length})</button>
        <button type="button" data-f="recibido" class="${LN.f === 'recibido' ? 'on' : ''}">Recibidos (Banco/Deuda)</button>
        <button type="button" data-f="otorgado" class="${LN.f === 'otorgado' ? 'on' : ''}">Otorgados (Prestado)</button>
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
      const due = loanDueInfo(l);
      const badgeCls = l.status === 'pagado' ? 'ok' : l.status === 'anulado' ? 'out' : (due && due.state !== 'ok' ? due.cls : 'prep');
      const badgeTxt = l.status === 'pagado' ? 'Saldado' : l.status === 'anulado' ? 'Anulado' : (due ? due.txt : (isRec ? 'Por pagar' : 'Por cobrar'));
      const cuoTxt = l.total_installments > 0 ? ` · Cuota ${l.paid_installments || 0}/${l.total_installments}` : (l.paid_installments > 0 ? ` · ${l.paid_installments} ${l.paid_installments === 1 ? 'abono' : 'abonos'}` : '');
      return `<button type="button" class="item loan-card ${due && due.state === 'late' ? 'ord-late' : due && (due.state === 'today' || due.state === 'soon') ? 'ord-today' : ''}" data-lid="${l.id}">
        <span style="flex:1;min-width:160px">
          <b>${esc(l.lender_name)}</b>
          <small>${isRec ? 'Crédito recibido' : 'Dinero prestado'} · ${LN_FREQ[l.frequency] || l.frequency}${cuoTxt}</small>
          <div class="loan-bar"><i style="width:${pct}%"></i></div>
          <small>Pagado: <b>${fmtCur(paid)}</b> de ${fmtCur(cap)} (${pct}%)${Number(l.paid_interest_usd || 0) > 0.005 ? ` · Intereses: ${fmtCur(l.paid_interest_usd)}` : ''}</small>
        </span>
        <span class="n" style="flex:none">
          <b class="${rem > 0.01 ? (isRec ? 'warn' : 'pos') : 'in'}">${rem > 0.01 ? fmtCur(rem) : 'Pagado'}</b>
          <small><span class="badge ${badgeCls}" style="font-size:.7rem">${esc(badgeTxt)}</span></small>
        </span>
      </button>`;
    }).join('') || '<p class="mut">No hay préstamos en esta vista. Pulsa <b>+ Registrar préstamo</b> para agregar un crédito bancario o préstamo de caja.</p>';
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
  $('#lnL').onclick = (e) => { const b = e.target.closest('[data-lid]'); if (b) run(() => loanSheet(+b.dataset.lid)); };
}

async function loanSheet(id) {
  const [loan, pays, accs, set] = await Promise.all([
    q(db.from('loans').select('*, accounts(name,currency)').eq('id', id).single()),
    q(db.from('loan_payments').select('*, accounts(name,currency)').eq('loan_id', id).order('id', {ascending: false})),
    loadActiveAccounts(),
    q(db.from('settings').select('business_name').eq('id', 1).single()).catch(() => ({}))
  ]);

  const cap = Number(loan.principal_usd || 0);
  const paid = Number(loan.paid_principal_usd || 0);
  const intPaid = Number(loan.paid_interest_usd || 0);
  const rem = Math.max(0, cap - paid);
  const pct = cap > 0 ? Math.min(100, Math.round((paid / cap) * 100)) : 0;
  const isRec = loan.kind === 'recibido';
  const isAct = loan.status === 'activo';
  const showBs = S.bimoneda !== false && S.rate > 0;
  const activePaysCount = pays.filter(p => p.status !== 'anulado').length;
  const schedule = isAct ? buildProjectedSchedule(loan) : [];
  const hoy = caracasDate();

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
        <button type="button" class="btn" id="lsPay">${isRec ? 'Registrar pago / cuota' : 'Registrar cobro / abono'}</button>
      </div>` : ''}

      <div class="row" style="margin:0">
        <button type="button" class="btn ghost" id="lsWa">Resumen WhatsApp</button>
        ${loan.status !== 'anulado' ? '<button type="button" class="btn ghost" id="lsEdit">Editar</button>' : ''}
        ${loan.status !== 'anulado' ? '<button type="button" class="btn ghost bad" id="lsAnu">Anular</button>' : ''}
      </div>

      ${schedule.length ? `<details class="card" style="margin:0;padding:.75rem .9rem;background:var(--bg)" open>
        <summary style="font-weight:800;cursor:pointer">Próximas cuotas proyectadas (${schedule.length})</summary>
        <div class="scroll" style="margin-top:.55rem">
          <table>
            <thead><tr><th>#</th><th>Fecha</th><th class="n">Capital</th>${schedule.some(x => x.intr > 0.005) ? '<th class="n">Interés</th>' : ''}<th class="n">Total</th><th></th></tr></thead>
            <tbody id="lsSched">
              ${schedule.map((s, idx) => {
                const late = s.date && s.date < hoy;
                const todayHit = s.date && s.date === hoy;
                return `<tr>
                  <td><b>${s.num}</b></td>
                  <td class="${late ? 'bad' : todayHit ? 'warn' : ''}">${s.date ? dmy(s.date) : '-'}</td>
                  <td class="n">${fmtCur(s.cap)}</td>
                  ${schedule.some(x => x.intr > 0.005) ? `<td class="n">${fmtCur(s.intr)}</td>` : ''}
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
            <span style="flex:1">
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
      <label>Banco, entidad o persona<input name="lender" value="${esc(loan?.lender_name || '')}" placeholder="Ej: Banco de Venezuela, Banesco, Juan" required></label>
      <label>Teléfono / WhatsApp (opcional)<input name="phone" type="tel" value="${esc(loan?.phone || '')}" placeholder="Ej: 0414-0000000"></label>
    </div>

    ${canEditCore ? `
      <div class="grid">
        <label>Monto capital del préstamo (${esc(curLabel())})<input name="principal" type="number" step="0.01" min="0.01" value="${loan?.principal_usd || ''}" placeholder="Ej: 1000" required></label>
        <label>Capital ya pagado antes de hoy<input name="already" type="number" step="0.01" min="0" value="${loan?.paid_principal_usd || 0}"></label>
      </div>
    ` : ''}

    ${!isEdit ? `
      <div class="card stack" style="margin:0;padding:.75rem .85rem;background:var(--bg)">
        <label style="margin:0">¿Este préstamo mueve dinero de una cuenta hoy?
          <select name="move_cash">
            <option value="0">No — Ya venía en curso (solo llevar control sin alterar saldo actual)</option>
            <option value="1">Sí — Préstamo nuevo hoy (sumar/restar en una cuenta)</option>
          </select>
        </label>
        <div id="lnAccW" class="stack hidden" style="gap:.4rem">
          ${accs.length ? `
            <label style="margin:0">Cuenta<select name="acc">${acctOpts(accs)}</select></label>
            ${bi ? `<label style="margin:0">Tasa (${esc(secSym())}/${esc(curLabel())})<input name="rate" type="number" step="0.0001" min="0.0001" value="${S.rate || ''}"></label>` : ''}
            <small id="lnAccBal" class="mut"></small>
          ` : '<small class="bad">No tienes cuentas creadas aún. Crea una en Finanzas &gt; Cuentas o selecciona "No — Ya venía en curso".</small>'}
        </div>
      </div>
    ` : ''}

    <div class="grid">
      <label>Cuota estimada (${esc(curLabel())}, opcional)<input name="inst" type="number" step="0.01" min="0" value="${loan?.installment_usd || ''}" placeholder="Ej: 95"></label>
      <label>N.° total de cuotas (opcional)<input name="tot_inst" type="number" min="0" step="1" value="${loan?.total_installments || ''}" placeholder="Ej: 12"></label>
    </div>
    ${canEditCore ? `<label>Cuotas ya pagadas antes de hoy (opcional)<input name="paid_inst" type="number" min="0" step="1" value="${loan?.paid_installments || 0}"></label>` : ''}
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
    <label>Notas (N.° de crédito, tasa de interés, detalles)<textarea name="notes" rows="2" placeholder="Ej: Crédito comercial 12 cuotas, tasa 12% anual...">${esc(loan?.notes || '')}</textarea></label>
    <button class="btn" type="submit">${isEdit ? 'Guardar cambios' : 'Guardar préstamo'}</button>
  </form>`);

  const f = $('#lnF'), el = f.elements;
  const paintProj = () => {
    const cap = canEditCore ? (num(el.principal?.value) || 0) : Number(loan?.principal_usd || 0);
    const alr = canEditCore ? (num(el.already?.value) || 0) : Number(loan?.paid_principal_usd || 0);
    const rem = Math.max(0, cap - alr);
    const inst = num(el.inst?.value) || 0;
    const totN = parseInt(el.tot_inst?.value || 0, 10) || 0;
    const paidN = canEditCore ? (parseInt(el.paid_inst?.value || 0, 10) || 0) : Number(loan?.paid_installments || 0);
    const leftN = totN > paidN ? (totN - paidN) : 0;
    const parts = [];
    if (cap > 0) parts.push(`Saldo inicial pendiente: <b>${fmtCur(rem)}</b>`);
    if (inst > 0 && leftN > 0) {
      const totalRest = inst * leftN;
      const intEst = Math.max(0, totalRest - rem);
      parts.push(`Total en ${leftN} cuotas restantes: <b>${fmtCur(totalRest)}</b>${intEst > 0.01 ? ` (≈ ${fmtCur(intEst)} de intereses)` : ''}`);
    }
    if ($('#lnProjInfo')) $('#lnProjInfo').innerHTML = parts.join(' · ');
  };

  if (!isEdit) {
    const syncCash = () => {
      const mv = el.move_cash.value === '1';
      $('#lnAccW').classList.toggle('hidden', !mv);
      if (mv && el.acc && accs.length) {
        const a = accs.find(x => String(x.id) === el.acc.value);
        const netCap = Math.max(0, (num(el.principal.value) || 0) - (num(el.already.value) || 0));
        const rt = bi ? (num(el.rate?.value) || S.rate || 0) : 1;
        const amt = a?.currency === 'VES' ? netCap * rt : netCap;
        if ($('#lnAccBal')) $('#lnAccBal').innerHTML = accBalanceLine(a, amt, el.kind.value === 'otorgado');
      }
      paintProj();
    };
    el.move_cash.onchange = syncCash;
    el.kind.onchange = syncCash;
    el.principal.oninput = syncCash;
    el.already.oninput = syncCash;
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
      if (mv && !accs.length) throw new Error('Crea una cuenta en Finanzas > Cuentas o elige "No — Ya venía en curso"');
      const selAcc = mv ? accs.find(x => String(x.id) === el.acc?.value) : null;
      const rt = bi ? (num(el.rate?.value) || S.rate || 0) : 1;
      if (mv && selAcc?.currency === 'VES' && !(rt > 0)) {
        throw new Error('Indica una tasa de cambio válida para mover dinero en bolívares');
      }
      const lid = await q(db.rpc('registrar_prestamo', {
        p_kind: el.kind.value,
        p_lender_name: el.lender.value.trim(),
        p_phone: el.phone.value.trim() || null,
        p_principal_usd: num(el.principal.value),
        p_already_paid_usd: num(el.already.value) || 0,
        p_installment_usd: num(el.inst.value) || 0,
        p_total_installments: parseInt(el.tot_inst.value || 0, 10) || 0,
        p_paid_installments: parseInt(el.paid_inst?.value || 0, 10) || 0,
        p_frequency: el.freq.value,
        p_start_date: el.start_date.value || hoy,
        p_next_due_date: el.next_due.value || null,
        p_move_cash: mv,
        p_account_id: mv ? +el.acc.value : null,
        p_rate: rt || 1,
        p_notes: el.notes.value.trim() || null
      }));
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
  const split = preSched || estimateInstallmentSplit(loan);
  const hoy = caracasDate();
  const baseForNext = preSched?.date || loan.next_due_date || hoy;
  const sugNext = nextLoanDate(baseForNext, loan.frequency || 'mensual', 1);
  const bi = S.bimoneda !== false;

  openSheet(isRec ? `Pagar cuota · ${esc(loan.lender_name)}` : `Cobrar abono · ${esc(loan.lender_name)}`, `<form id="lpF" class="stack">
    <p class="mut" style="margin:0">Saldo actual de capital: <b>${fmtCur(rem)}</b>${bi && S.rate ? ` (${fmtSec(rem * S.rate)})` : ''}</p>
    <div class="grid">
      <label>${isRec ? 'Pagar desde la cuenta' : 'Recibir en la cuenta'}<select name="acc">${acctOpts(accs, loan.account_id)}</select></label>
      <label>Fecha<input name="pdate" type="date" value="${hoy}" required></label>
    </div>
    <small id="lpAccBal" style="display:block;margin-top:-.45rem"></small>
    <div id="lpRateW" class="${bi ? '' : 'hidden'}">
      <label>Tasa de cambio (${esc(secSym())} por ${esc(curLabel())})<input name="rate" type="number" step="0.0001" min="0.0001" value="${bi ? (S.rate || '') : 1}"></label>
    </div>

    <div id="lpVesBox" class="card stack hidden" style="margin:0;padding:.7rem .85rem;background:var(--bg)">
      <label style="margin:0">Monto total debitado en ${esc(secSym())} (opcional — convierte solo a ${esc(curLabel())})
        <input id="lpVesTot" type="number" step="0.01" min="0" placeholder="Ej: monto exacto en Bs que debitó el banco">
      </label>
      <small class="mut">Si escribes el monto en ${esc(secSym())}, se calcula automáticamente tu abono a capital/interés en ${esc(curLabel())}.</small>
    </div>

    <div class="grid">
      <div>
        <label style="margin:0">Abono a capital (${esc(curLabel())})</label>
        <div class="row0" style="gap:.35rem;margin-top:.25rem">
          <input name="cap" type="number" step="0.01" min="0" value="${Number(split.cap || 0).toFixed(2)}" style="margin:0;flex:1" required>
          <button type="button" class="btn ghost" id="lpFull" data-nodelay="1" style="min-height:44px;padding:.35rem .65rem;font-size:.82rem;white-space:nowrap">Saldar</button>
        </div>
      </div>
      <label>Intereses / comisiones (${esc(curLabel())})<input name="int" type="number" step="0.01" min="0" value="${Number(split.intr || 0).toFixed(2)}"></label>
    </div>
    <small class="mut" style="margin-top:-.35rem">${isRec ? 'El abono a capital baja tu deuda sin dañar tus ganancias; el monto en Intereses se registra solo como gasto financiero.' : 'El abono a capital reduce el saldo prestado.'}</small>
    <div id="lpSum" class="card" style="margin:0;padding:.7rem .85rem;background:var(--bg)"></div>
    <div class="grid">
      <label>Próxima fecha de pago (opcional)<input name="next_due" type="date" value="${esc(sugNext)}"></label>
      <label>Referencia bancaria<input name="ref" placeholder="Ej: 482910"></label>
    </div>
    <label>Nota (opcional)<input name="note" value="${preSched?.num ? 'Cuota #' + preSched.num : ''}" placeholder="Ej: Cuota del mes"></label>
    <button class="btn" type="submit">${isRec ? 'Registrar pago de cuota' : 'Registrar cobro'}</button>
  </form>`);

  const f = $('#lpF'), el = f.elements;
  const curAcc = () => accs.find(x => String(x.id) === el.acc.value);
  const syncVesBox = () => {
    const a = curAcc();
    const isVes = a?.currency === 'VES';
    $('#lpVesBox').classList.toggle('hidden', !isVes);
    if (!isVes && $('#lpVesTot')) $('#lpVesTot').value = '';
  };

  const paint = () => {
    const a = curAcc();
    const isVes = a?.currency === 'VES';
    const rt = isVes ? (num(el.rate?.value) || S.rate || 0) : (bi ? (num(el.rate?.value) || S.rate || 1) : 1);
    const cap = Math.max(0, num(el.cap.value) || 0);
    const intr = Math.max(0, num(el.int.value) || 0);
    const tot = cap + intr;
    const vesManual = isVes ? (num($('#lpVesTot')?.value) || 0) : 0;
    const orig = isVes ? (vesManual > 0 ? vesManual : tot * rt) : tot;
    const newRem = Math.max(0, Math.round((rem - cap) * 100) / 100);
    $('#lpAccBal').innerHTML = accBalanceLine(a, orig, isRec);
    $('#lpSum').innerHTML = `
      <div class="rl" style="border:0;padding:.15rem 0"><span>Total que ${isRec ? 'sale' : 'entra'} de la cuenta</span><b>${fmtCur(tot)}${isVes ? (rt > 0 ? ' (' + fmtSec(orig) + ')' : ' · <span class="bad">Falta tasa</span>') : ''}</b></div>
      <div class="rl" style="border:0;padding:.15rem 0"><span>Nuevo saldo de capital</span><b class="${newRem <= 0.01 ? 'in' : 'warn'}">${newRem <= 0.01 ? '¡Préstamo saldado!' : fmtCur(newRem)}</b></div>
      ${cap > rem + 0.02 ? `<small class="bad">El abono a capital supera el saldo (${fmtCur(rem)}). <button type="button" class="lnk" id="lpFixCap" style="padding:0 .2rem">Pasar exceso a intereses</button></small>` : ''}`;
    if ($('#lpFixCap')) {
      $('#lpFixCap').onclick = () => {
        const excess = Math.round((cap - rem) * 100) / 100;
        el.cap.value = rem.toFixed(2);
        el.int.value = (intr + excess).toFixed(2);
        paint();
      };
    }
  };

  if ($('#lpVesTot')) {
    $('#lpVesTot').addEventListener('input', () => {
      const ves = num($('#lpVesTot').value) || 0;
      const rt = num(el.rate?.value) || S.rate || 0;
      if (ves > 0 && rt > 0) {
        const totUsd = Math.round((ves / rt) * 100) / 100;
        const curInt = Math.max(0, num(el.int.value) || 0);
        const capPart = Math.min(rem, Math.max(0, Math.round((totUsd - curInt) * 100) / 100));
        const intPart = Math.max(0, Math.round((totUsd - capPart) * 100) / 100);
        el.cap.value = capPart.toFixed(2);
        el.int.value = intPart.toFixed(2);
      }
      paint();
    });
  }

  syncVesBox();
  paint();
  el.acc.onchange = () => { syncVesBox(); paint(); };
  ['rate', 'cap', 'int'].forEach(k => {
    if (el[k]) {
      el[k].addEventListener('input', paint);
      el[k].addEventListener('change', paint);
    }
  });
  $('#lpFull').onclick = () => {
    el.cap.value = rem.toFixed(2);
    el.next_due.value = '';
    if ($('#lpVesTot')) $('#lpVesTot').value = '';
    paint();
  };

  f.onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const a = curAcc();
      const isVes = a?.currency === 'VES';
      const rt = isVes ? (num(el.rate?.value) || S.rate || 0) : (bi ? (num(el.rate?.value) || S.rate || 1) : 1);
      if (isVes && !(rt > 0)) throw new Error('Escribe una tasa de cambio válida para pagar desde una cuenta en bolívares');
      const cap = Math.max(0, num(el.cap.value) || 0);
      const intr = Math.max(0, num(el.int.value) || 0);
      const vesManual = isVes ? (num($('#lpVesTot')?.value) || 0) : 0;
      const res = await q(db.rpc('registrar_cuota_prestamo', {
        p_loan_id: loan.id,
        p_account_id: +el.acc.value,
        p_date: el.pdate.value || hoy,
        p_rate: rt,
        p_principal_usd: cap,
        p_interest_usd: intr,
        p_amount_orig: vesManual > 0 ? vesManual : null,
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
