// Módulo opcional: Préstamos sencillos (entradas/salidas de dinero por préstamo en $ o solo en Bs)
const LN = {f: 'activos', q: ''};

function loanDebtCur(l) {
  return l?.debt_currency === 'VES' ? 'VES' : 'USD';
}
function loanPrincipal(l) {
  return Number(l?.principal_amount ?? l?.principal_usd ?? 0);
}
function loanPaidPrincipal(l) {
  return Number(l?.paid_principal_amount ?? l?.paid_principal_usd ?? 0);
}
function loanPaidInterest(l) {
  return Number(l?.paid_interest_amount ?? l?.paid_interest_usd ?? 0);
}
function loanRemaining(l) {
  return Math.max(0, Math.round((loanPrincipal(l) - loanPaidPrincipal(l)) * 100) / 100);
}
function loanFmt(amount, debtCur) {
  return debtCur === 'VES' ? fmtSec(amount) : fmtCur(amount);
}
function loanRemainingUsd(l) {
  const rem = loanRemaining(l);
  if (loanDebtCur(l) === 'VES') {
    const rt = Number(S.rate || l?.exchange_rate || 0);
    return rt > 0 ? Math.round((rem / rt) * 100) / 100 : 0;
  }
  return rem;
}

function loanDueInfo(loan) {
  if (!loan || loan.status !== 'activo' || !loan.next_due_date) return null;
  const hoy = caracasDate();
  const d1 = new Date(hoy + 'T12:00:00');
  const d2 = new Date(String(loan.next_due_date).slice(0, 10) + 'T12:00:00');
  if (isNaN(d2.getTime())) return null;
  const diff = Math.round((d2 - d1) / 86400000);
  if (diff < 0) return {state: 'late', cls: 'out', txt: `Vencido (${dmy(loan.next_due_date)})`, days: diff};
  if (diff === 0) return {state: 'today', cls: 'out', txt: 'Pago HOY', days: 0};
  if (diff <= 3) return {state: 'soon', cls: 'low', txt: `En ${diff}d (${dmy(loan.next_due_date)})`, days: diff};
  return {state: 'ok', cls: '', txt: `Próx: ${dmy(loan.next_due_date)}`, days: diff};
}

async function viewPrestamos() {
  const loans = await q(db.from('loans').select('*, accounts(name,currency)').order('id', {ascending: false}));

  const actLoans = loans.filter(l => l.status === 'activo');
  const deudaUsd = actLoans.filter(l => l.kind === 'recibido').reduce((s, l) => s + loanRemainingUsd(l), 0);
  const prestadoUsd = actLoans.filter(l => l.kind === 'otorgado').reduce((s, l) => s + loanRemainingUsd(l), 0);
  const dueSoon = actLoans.filter(l => { const d = loanDueInfo(l); return d && d.state !== 'ok'; }).length;
  const hasGranted = loans.some(l => l.kind === 'otorgado');

  $('#view').innerHTML = `
    <div class="stats">
      <div class="stat ${deudaUsd > 0.01 ? 'warn' : ''}">
        <span>Debo en préstamos</span>
        <b>${fmtCur(deudaUsd)}</b>
        <span>${S.bimoneda !== false && S.rate ? fmtSec(deudaUsd * S.rate) + ' hoy' : actLoans.filter(l => l.kind === 'recibido').length + ' activos'}</span>
      </div>
      ${hasGranted || prestadoUsd > 0.01 ? `<div class="stat">
        <span>Prestado (me deben)</span>
        <b>${fmtCur(prestadoUsd)}</b>
        <span>${S.bimoneda !== false && S.rate ? fmtSec(prestadoUsd * S.rate) + ' hoy' : actLoans.filter(l => l.kind === 'otorgado').length + ' activos'}</span>
      </div>` : ''}
      <div class="stat ${dueSoon ? 'bad' : ''}">
        <span>Activos</span>
        <b>${actLoans.length}</b>
        <span>${dueSoon ? `${dueSoon} con pago próximo/vencido` : 'Al día'}</span>
      </div>
    </div>

    <div class="card stack" style="margin-bottom:.8rem">
      <button type="button" class="btn" id="lnAddTopBtn" data-nodelay="1">+ Registrar préstamo</button>
      <p class="mut" style="margin:0">Registra dinero que entró o salió de tus cuentas por un préstamo (en ${esc(curLabel())} o solo en ${esc(secSym())}) y ve descontando cada abono poco a poco.</p>
      <input id="lnSearch" type="search" placeholder="Buscar banco, entidad o persona..." value="${esc(LN.q)}">
      <div class="chips" id="lnFilterChips">
        <button type="button" data-f="activos" class="${LN.f === 'activos' ? 'on' : ''}">Activos (${actLoans.length})</button>
        <button type="button" data-f="recibido" class="${LN.f === 'recibido' ? 'on' : ''}">Recibidos (Debo)</button>
        <button type="button" data-f="otorgado" class="${LN.f === 'otorgado' ? 'on' : ''}">Otorgados (Presté)</button>
        <button type="button" data-f="pagado" class="${LN.f === 'pagado' ? 'on' : ''}">Pagados</button>
        <button type="button" data-f="anulado" class="${LN.f === 'anulado' ? 'on' : ''}">Anulados</button>
      </div>
    </div>

    <div class="list" id="lnList"></div>
    <button class="fab" id="lnAddBtn" aria-label="Nuevo préstamo">+</button>`;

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

    $('#lnList').innerHTML = list.map(l => {
      const dc = loanDebtCur(l);
      const cap = loanPrincipal(l);
      const paid = loanPaidPrincipal(l);
      const rem = loanRemaining(l);
      const intPaid = loanPaidInterest(l);
      const pct = cap > 0 ? Math.min(100, Math.round((paid / cap) * 100)) : 0;
      const isRec = l.kind === 'recibido';
      const isAct = l.status === 'activo';
      const due = loanDueInfo(l);
      const badgeCls = l.status === 'pagado' ? 'ok' : l.status === 'anulado' ? 'out' : (due && due.state !== 'ok' ? due.cls : 'prep');
      const badgeTxt = l.status === 'pagado' ? 'Saldado' : l.status === 'anulado' ? 'Anulado' : (due ? due.txt : (isRec ? 'Por pagar' : 'Por cobrar'));
      const eqTxt = (S.bimoneda !== false && S.rate > 0 && rem > 0.01)
        ? (dc === 'VES' ? `≈ ${fmtCur(rem / S.rate)}` : `≈ ${fmtSec(rem * S.rate)}`)
        : '';

      return `<div class="loan-item ${due && due.state === 'late' ? 'ord-late' : due && (due.state === 'today' || due.state === 'soon') ? 'ord-today' : ''}">
        <button type="button" class="loan-item-main" data-lid="${l.id}">
          <span style="flex:1;min-width:140px">
            <b>${esc(l.lender_name)}</b>
            <small style="display:block;color:var(--mut)">${isRec ? 'Recibí préstamo' : 'Presté dinero'} · Deuda en <b>${dc === 'VES' ? esc(secSym()) + ' fijos' : esc(curLabel())}</b></small>
            <div class="loan-bar"><i style="width:${pct}%"></i></div>
            <small style="display:block;color:var(--mut)">Pagado: <b>${loanFmt(paid, dc)}</b> de ${loanFmt(cap, dc)} (${pct}%)${intPaid > 0.005 ? ` · Interés: ${loanFmt(intPaid, dc)}` : ''}</small>
          </span>
          <span class="n" style="flex:none">
            <b class="${rem > 0.01 ? (isRec ? 'warn' : 'pos') : 'in'}" style="display:block">${rem > 0.01 ? loanFmt(rem, dc) : 'Pagado'}</b>
            ${eqTxt ? `<small style="display:block;color:var(--mut)">${eqTxt}</small>` : ''}
            <span class="badge ${badgeCls}" style="font-size:.7rem">${esc(badgeTxt)}</span>
          </span>
        </button>
        ${isAct ? `<div class="loan-item-foot">
          <button type="button" class="lnk" data-lid="${l.id}" style="font-size:.82rem;padding:0">Ver historial</button>
          <button type="button" class="btn" data-lpay="${l.id}" data-nodelay="1" style="min-height:36px;padding:.25rem .8rem;font-size:.84rem">${isRec ? 'Registrar pago' : 'Registrar cobro'}</button>
        </div>` : ''}
      </div>`;
    }).join('') || '<p class="mut">No hay préstamos aquí. Pulsa <b>+ Registrar préstamo</b> para anotar uno.</p>';
  };
  draw();

  $('#lnSearch').oninput = (e) => { LN.q = e.target.value; draw(); };
  $('#lnFilterChips').onclick = (e) => {
    const b = e.target.closest('[data-f]'); if (!b) return;
    LN.f = b.dataset.f;
    document.querySelectorAll('#lnFilterChips button').forEach(x => x.classList.toggle('on', x === b));
    draw();
  };
  $('#lnAddBtn').onclick = () => run(() => loanForm(null));
  $('#lnAddTopBtn').onclick = () => run(() => loanForm(null));
  $('#lnList').onclick = (e) => {
    const payB = e.target.closest('[data-lpay]');
    if (payB) {
      const l = loans.find(x => String(x.id) === payB.dataset.lpay);
      if (l) run(() => loanPayForm(l));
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

  const dc = loanDebtCur(loan);
  const cap = loanPrincipal(loan);
  const paid = loanPaidPrincipal(loan);
  const intPaid = loanPaidInterest(loan);
  const rem = loanRemaining(loan);
  const pct = cap > 0 ? Math.min(100, Math.round((paid / cap) * 100)) : 0;
  const isRec = loan.kind === 'recibido';
  const isAct = loan.status === 'activo';
  const showBs = S.bimoneda !== false && S.rate > 0;
  const activePaysCount = pays.filter(p => p.status !== 'anulado').length;
  const remEq = (showBs && rem > 0.01) ? (dc === 'VES' ? ` (≈ ${fmtCur(rem / S.rate)})` : ` (≈ ${fmtSec(rem * S.rate)})`) : '';

  openSheet(`${isRec ? 'Préstamo recibido' : 'Dinero prestado'} #${loan.id}`, `
    <div class="stack">
      <div class="card" style="margin:0;padding:.85rem .95rem;background:var(--bg)">
        <div class="title-row">
          <b>${esc(loan.lender_name)}</b>
          <span class="badge ${loan.status === 'pagado' ? 'ok' : loan.status === 'anulado' ? 'out' : 'prep'}">${loan.status === 'pagado' ? 'Saldado' : loan.status === 'anulado' ? 'Anulado' : 'Activo'}</span>
        </div>
        <small class="mut" style="display:block;margin-top:.15rem">Controlado en: <b>${dc === 'VES' ? `Solo ${esc(secSym())} (fijo en bolívares)` : `${esc(curLabel())} (mantiene monto en divisa)`}</b></small>
        <div class="loan-bar" style="height:10px;margin:.55rem 0"><i style="width:${pct}%"></i></div>
        <div class="rl" style="border:0;padding:.15rem 0"><span>Monto original</span><b>${loanFmt(cap, dc)}</b></div>
        <div class="rl" style="border:0;padding:.15rem 0"><span>Capital pagado (${pct}%)</span><b class="in">${loanFmt(paid, dc)}</b></div>
        ${intPaid > 0.005 ? `<div class="rl" style="border:0;padding:.15rem 0"><span>${isRec ? 'Intereses pagados' : 'Intereses cobrados'}</span><b>${loanFmt(intPaid, dc)}</b></div>` : ''}
        <div class="rl tot" style="padding:.3rem 0 0"><span>Saldo pendiente</span><b class="${rem > 0.01 ? (isRec ? 'neg' : 'pos') : 'in'}">${loanFmt(rem, dc)}${remEq}</b></div>
        <small class="mut" style="display:block;margin-top:.35rem">
          Fecha: ${dmy(loan.start_date)}
          ${loan.moved_cash_on_create && loan.accounts?.name ? ` · Caja inicial: ${esc(loan.accounts.name)} (${money(loan.initial_cash_amount, loan.initial_cash_currency || loan.accounts.currency)})` : ' · Registrado sin mover caja inicial'}
          ${loan.next_due_date ? `<br><b>Próximo pago: ${dmy(loan.next_due_date)}</b>` : ''}
          ${loan.notes ? `<br>Nota: ${esc(loan.notes)}` : ''}
        </small>
      </div>

      ${isAct ? `<div class="row" style="margin:0">
        <button type="button" class="btn" id="lsPayBtn" data-nodelay="1">${isRec ? 'Registrar pago / abono' : 'Registrar cobro / abono'}</button>
      </div>` : ''}

      <div class="row" style="margin:0">
        <button type="button" class="btn ghost" id="lsWaBtn">WhatsApp</button>
        ${loan.status !== 'anulado' ? '<button type="button" class="btn ghost" id="lsEditBtn">Editar</button>' : ''}
        ${loan.status !== 'anulado' ? '<button type="button" class="btn ghost bad" id="lsAnuBtn">Anular</button>' : '<button type="button" class="btn ghost bad" id="lsDelBtn">Eliminar</button>'}
      </div>

      <h2 style="margin:.3rem 0 0;font-size:1rem">Historial de abonos (${activePaysCount})</h2>
      <div class="list" id="lsPaysList">
        ${pays.map(p => {
          const anul = p.status === 'anulado';
          const pCur = p.debt_currency || dc;
          const pCap = Number(p.principal_debt ?? p.principal_usd ?? 0);
          const pInt = Number(p.interest_debt ?? p.interest_usd ?? 0);
          const pTot = Number(p.total_debt ?? p.total_usd ?? 0);
          return `<div class="item" style="gap:.5rem;align-items:center;${anul ? 'opacity:.6' : ''}">
            <span style="flex:1;min-width:0">
              <b>${dmy(p.payment_date)} · ${loanFmt(pTot, pCur)}${anul ? ' <span class="badge out" style="font-size:.68rem">Anulado</span>' : ''}</b>
              <small>Capital: ${loanFmt(pCap, pCur)}${pInt > 0.005 ? ' · Interés: ' + loanFmt(pInt, pCur) : ''}</small>
              <small>${esc(p.accounts?.name || 'Cuenta')}: ${money(p.amount_orig, p.currency)}${p.reference ? ' · Ref: ' + esc(p.reference) : ''}${p.note ? ' · ' + esc(p.note) : ''}</small>
            </span>
            ${!anul ? `<button type="button" class="lnk bad" data-anupay="${p.id}" style="font-size:.82rem">Anular</button>` : ''}
          </div>`;
        }).join('') || '<p class="mut" style="margin:0">Aún no hay abonos registrados.</p>'}
      </div>
    </div>`);

  if (isAct && $('#lsPayBtn')) $('#lsPayBtn').onclick = () => run(() => loanPayForm(loan));
  if ($('#lsEditBtn')) $('#lsEditBtn').onclick = () => run(() => loanForm(loan, activePaysCount === 0));
  if ($('#lsAnuBtn')) $('#lsAnuBtn').onclick = () => run(async () => {
    if (!confirm('¿Anular este préstamo? Se revertirán los movimientos de caja e intereses asociados.')) return;
    await q(db.rpc('anular_prestamo', {p_id: loan.id}));
    closeSheet(); toast('Préstamo anulado'); render();
  });
  if ($('#lsDelBtn')) $('#lsDelBtn').onclick = () => run(async () => {
    if (!confirm('¿Eliminar definitivamente este préstamo anulado?')) return;
    await q(db.rpc('eliminar_prestamo', {p_id: loan.id}));
    closeSheet(); toast('Préstamo eliminado'); render();
  });

  $('#lsWaBtn').onclick = () => {
    const lines = [
      `*ESTADO DE PRÉSTAMO #${loan.id} — ${String(set?.business_name || 'MI NEGOCIO').toUpperCase()}*`,
      `${isRec ? 'Banco / Persona' : 'Persona'}: ${loan.lender_name}`,
      `Fecha: ${dmy(caracasDate())}`,
      '',
      `• Monto original: ${loanFmt(cap, dc)}`,
      `• Pagado a capital: ${loanFmt(paid, dc)} (${pct}%)`,
      intPaid > 0.005 ? `• Intereses: ${loanFmt(intPaid, dc)}` : '',
      `*• Saldo pendiente: ${loanFmt(rem, dc)}*${remEq}`,
      loan.next_due_date ? `• Próximo pago: ${dmy(loan.next_due_date)}` : ''
    ].filter(Boolean);
    window.open(`https://wa.me/${waDigits(loan.phone || '')}?text=${encodeURIComponent(lines.join('\n'))}`, '_blank');
  };

  $('#lsPaysList').onclick = (e) => {
    const b = e.target.closest('[data-anupay]'); if (!b) return;
    run(async () => {
      if (!confirm('¿Anular este abono? El dinero volverá a la cuenta y se restaurará el saldo del préstamo.')) return;
      await q(db.rpc('anular_cuota_prestamo', {p_id: +b.dataset.anupay}));
      toast('Abono anulado');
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
  const bi = S.bimoneda !== false;
  const initDebtCur = loan ? loanDebtCur(loan) : 'USD';
  const defaultMove = !isEdit && accs.length > 0 ? '1' : '0';

  openSheet(isEdit ? `Editar préstamo #${loan.id}` : 'Registrar préstamo', `<form id="loanCreateForm" class="stack">
    ${canEditCore ? `
      <label>¿Qué movimiento es?
        <select name="kind">
          <option value="recibido" ${(loan?.kind || 'recibido') === 'recibido' ? 'selected' : ''}>Recibí un préstamo (entra dinero / debo pagarlo)</option>
          <option value="otorgado" ${loan?.kind === 'otorgado' ? 'selected' : ''}>Presté dinero del negocio (sale dinero / me deben)</option>
        </select>
      </label>
    ` : ''}

    <div class="grid">
      <label>Banco, entidad o persona<input name="lender" value="${esc(loan?.lender_name || '')}" placeholder="Ej: Banco Venezuela, Carlos..." required></label>
      <label>Teléfono / WhatsApp (opcional)<input name="phone" type="tel" value="${esc(loan?.phone || '')}" placeholder="Ej: 0414-0000000"></label>
    </div>

    ${canEditCore && bi ? `
      <label>¿En qué moneda se lleva esta deuda?
        <select name="debt_cur">
          <option value="USD" ${initDebtCur === 'USD' ? 'selected' : ''}>En ${esc(curLabel())} (mantiene el monto en divisa aunque pagues en ${esc(secSym())})</option>
          <option value="VES" ${initDebtCur === 'VES' ? 'selected' : ''}>Solo en ${esc(secSym())} (deuda fija en bolívares)</option>
        </select>
      </label>
    ` : ''}

    ${!isEdit ? `
      <div class="card stack" style="margin:0;padding:.75rem .85rem;background:var(--bg)">
        <label style="margin:0">¿Afectar una caja / cuenta bancaria hoy?
          <select name="move_cash">
            <option value="1" ${defaultMove === '1' ? 'selected' : ''}>Sí — Entró o salió dinero hoy de una cuenta</option>
            <option value="0" ${defaultMove === '0' ? 'selected' : ''}>No — Ya venía de antes (solo anotar control)</option>
          </select>
        </label>
        <div id="lfAccWrap" class="stack ${defaultMove === '1' ? '' : 'hidden'}" style="gap:.45rem">
          ${accs.length ? `
            <label style="margin:0">Cuenta (puede ser en ${esc(curLabel())} o ${esc(secSym())})<select name="acc">${acctOpts(accs)}</select></label>
            <div id="lfRateWrap" class="hidden">
              <label style="margin:0">Tasa de esa fecha (${esc(secSym())} por ${esc(curLabel())})<input name="rate" type="number" step="any" min="0.0001" value="${S.rate || ''}"></label>
            </div>
            <small id="lfAccInfo" class="mut"></small>
          ` : '<small class="bad">No hay cuentas creadas. Crea una en Finanzas &gt; Cuentas o selecciona "No — Ya venía de antes".</small>'}
        </div>
      </div>
    ` : ''}

    ${canEditCore ? `
      <div class="grid">
        <label id="lfAmtLbl">Monto del préstamo (${initDebtCur === 'VES' ? esc(secSym()) : esc(curLabel())})<input name="principal" type="number" step="0.01" min="0.01" value="${loan ? loanPrincipal(loan) : ''}" placeholder="Ej: 100" required></label>
        <div id="lfAlreadyWrap" class="${defaultMove === '1' ? 'hidden' : ''}">
          <label id="lfAlrLbl">Ya pagado antes de hoy (${initDebtCur === 'VES' ? esc(secSym()) : esc(curLabel())})<input name="already" type="number" step="0.01" min="0" value="${loan ? loanPaidPrincipal(loan) : 0}"></label>
        </div>
      </div>
    ` : ''}

    <div class="grid">
      ${!isEdit ? `<label>Fecha del préstamo<input name="start_date" type="date" value="${hoy}"></label>` : ''}
      <label>Próxima fecha de pago (opcional)<input name="next_due" type="date" value="${esc(loan?.next_due_date || '')}"></label>
    </div>

    <label>Nota / detalle (opcional)<input name="notes" value="${esc(loan?.notes || '')}" placeholder="Ej: Préstamo para mercancía, pagar en partes..."></label>
    <button class="btn" type="submit">${isEdit ? 'Guardar cambios' : 'Guardar préstamo'}</button>
  </form>`);

  const f = $('#sheet #loanCreateForm') || $('#loanCreateForm');
  if (!f || !f.elements) return;
  const el = f.elements;

  const getDebtCur = () => (el.debt_cur ? el.debt_cur.value : initDebtCur);

  const syncForm = () => {
    const dc = getDebtCur();
    const sym = dc === 'VES' ? secSym() : curLabel();
    if ($('#lfAmtLbl')) $('#lfAmtLbl').firstChild.textContent = `Monto del préstamo (${sym})`;
    if ($('#lfAlrLbl')) $('#lfAlrLbl').firstChild.textContent = `Ya pagado antes de hoy (${sym})`;

    if (!isEdit && el.move_cash) {
      const mv = el.move_cash.value === '1';
      $('#lfAccWrap')?.classList.toggle('hidden', !mv);
      $('#lfAlreadyWrap')?.classList.toggle('hidden', mv);
      if (el.already) { el.already.disabled = mv; if (mv) el.already.value = 0; }
      if (el.acc) el.acc.disabled = !mv;

      const selAcc = (mv && el.acc) ? accs.find(x => String(x.id) === el.acc.value) : null;
      const accCur = selAcc?.currency || 'USD';
      const diffCur = mv && selAcc && accCur !== dc;
      $('#lfRateWrap')?.classList.toggle('hidden', !diffCur);
      if (el.rate) el.rate.disabled = !diffCur;

      if (mv && selAcc && $('#lfAccInfo')) {
        const cap = Math.max(0, num(el.principal?.value) || 0);
        const rt = diffCur ? (num(el.rate?.value) || 0) : 1;
        if (diffCur && !(rt > 0)) {
          $('#lfAccInfo').innerHTML = `<span class="bad">Indica una tasa de cambio válida para convertir a ${esc(accCur === 'VES' ? secSym() : curLabel())}.</span>`;
        } else {
          const movedAmt = diffCur ? (accCur === 'VES' ? cap * rt : cap / rt) : cap;
          const isOut = el.kind?.value === 'otorgado';
          const dirTxt = isOut ? 'Saldrán' : 'Entrarán';
          const eqLine = cap > 0
            ? `<div style="margin-bottom:.2rem">${dirTxt} <b>${money(movedAmt, accCur)}</b> de/en <b>${esc(selAcc.name)}</b>${diffCur ? ` (deuda queda fija en <b>${loanFmt(cap, dc)}</b>)` : ''}</div>`
            : '';
          $('#lfAccInfo').innerHTML = eqLine + accBalanceLine(selAcc, movedAmt, isOut);
        }
      }
    }
  };

  if (el.move_cash) el.move_cash.onchange = syncForm;
  if (el.kind) el.kind.onchange = syncForm;
  if (el.debt_cur) el.debt_cur.onchange = syncForm;
  if (el.acc) el.acc.onchange = syncForm;
  if (el.principal) el.principal.oninput = syncForm;
  if (el.rate) el.rate.oninput = syncForm;
  syncForm();

  f.onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const dc = getDebtCur();
      if (isEdit) {
        const upd = {
          lender_name: el.lender.value.trim(),
          phone: el.phone.value.trim() || null,
          next_due_date: el.next_due.value || null,
          notes: el.notes.value.trim() || null
        };
        if (canEditCore) {
          const np = Math.max(0.01, num(el.principal.value) || 0);
          const na = Math.min(np, Math.max(0, num(el.already?.value) || 0));
          const rt = Number(S.rate || loan.exchange_rate || 1) || 1;
          upd.kind = el.kind.value;
          upd.debt_currency = dc;
          upd.principal_amount = Math.round(np * 100) / 100;
          upd.paid_principal_amount = Math.round(na * 100) / 100;
          upd.principal_usd = dc === 'VES' ? Math.round((np / rt) * 100) / 100 : upd.principal_amount;
          upd.paid_principal_usd = dc === 'VES' ? Math.round((na / rt) * 100) / 100 : upd.paid_principal_amount;
          upd.status = (np - na) <= 0.01 ? 'pagado' : 'activo';
        }
        await q(db.from('loans').update(upd).eq('id', loan.id));
        closeSheet(); toast('Préstamo actualizado'); render();
        await loanSheet(loan.id);
        return;
      }

      const mv = el.move_cash?.value === '1';
      const principalVal = num(el.principal.value) || 0;
      const alreadyVal = mv ? 0 : (num(el.already?.value) || 0);
      if (!(principalVal > 0)) throw new Error('Escribe el monto del préstamo');
      if (alreadyVal >= principalVal - 0.005) throw new Error('El monto ya pagado debe ser menor al total del préstamo');
      if (mv && !accs.length) throw new Error('Crea una cuenta en Finanzas > Cuentas o selecciona "No — Ya venía de antes"');

      const selAcc = mv ? accs.find(x => String(x.id) === el.acc?.value) : null;
      const diffCur = mv && selAcc && selAcc.currency !== dc;
      const rt = diffCur ? (num(el.rate?.value) || 0) : (bi ? (Number(S.rate) || 1) : 1);
      if (diffCur && !(rt > 0)) throw new Error('Escribe una tasa de cambio válida para la conversión');

      const lid = await q(db.rpc('registrar_prestamo', {
        p_kind: el.kind.value,
        p_debt_currency: dc,
        p_lender_name: el.lender.value.trim(),
        p_phone: el.phone.value.trim() || null,
        p_principal_amount: principalVal,
        p_already_paid_amount: alreadyVal,
        p_start_date: el.start_date?.value || hoy,
        p_next_due_date: el.next_due?.value || null,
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

async function loanPayForm(loan) {
  const accs = await loadActiveAccounts();
  if (!accs.length) return toast('Primero crea al menos una cuenta en Finanzas > Cuentas', true);

  const isRec = loan.kind === 'recibido';
  const dc = loanDebtCur(loan);
  const rem = loanRemaining(loan);
  const hoy = caracasDate();
  const bi = S.bimoneda !== false;
  const defAcc = accs.find(a => String(a.id) === String(loan.account_id)) || accs[0];

  openSheet(isRec ? `Pagar a ${esc(loan.lender_name)}` : `Cobrar a ${esc(loan.lender_name)}`, `<form id="loanPayFormEl" class="stack">
    <p class="mut" style="margin:0">Saldo pendiente: <b>${loanFmt(rem, dc)}</b>${bi && S.rate > 0 ? (dc === 'VES' ? ` (≈ ${fmtCur(rem / S.rate)})` : ` (≈ ${fmtSec(rem * S.rate)})`) : ''}</p>
    <div class="grid">
      <label>${isRec ? 'Pagar desde cuenta' : 'Recibir en cuenta'}<select name="acc">${acctOpts(accs, defAcc?.id)}</select></label>
      <label>Fecha<input name="pdate" type="date" value="${hoy}" required></label>
    </div>
    <small id="lpAccBal" style="display:block;margin-top:-.45rem"></small>

    <div id="lpRateWrap" class="hidden">
      <label>Tasa del día (${esc(secSym())} por ${esc(curLabel())})<input name="rate" type="number" step="any" min="0.0001" value="${S.rate || ''}"></label>
    </div>

    <div class="grid">
      <label id="lpAmtLbl">Monto que ${isRec ? 'pagas' : 'cobras'}<input name="amt" type="number" step="0.01" min="0.01" placeholder="Ej: 20" required></label>
      <label id="lpIntLbl">Interés incluido (opcional)<input name="intr" type="number" step="0.01" min="0" value="0"></label>
    </div>
    <div class="row" style="margin:-.35rem 0 0">
      <button type="button" class="btn ghost" id="lpFullBtn" data-nodelay="1" style="min-height:38px;font-size:.84rem">Saldar todo (${loanFmt(rem, dc)})</button>
    </div>

    <div id="lpSummary" class="card" style="margin:0;padding:.75rem .9rem;background:var(--bg)"></div>

    <div class="grid">
      <label>Próxima fecha (opcional)<input name="next_due" type="date" value="${esc(loan.next_due_date || '')}"></label>
      <label>Referencia (opcional)<input name="ref" placeholder="Ej: 482910"></label>
    </div>
    <label>Nota (opcional)<input name="note" placeholder="Ej: Abono parcial"></label>
    <button class="btn" type="submit">${isRec ? 'Registrar pago' : 'Registrar cobro'}</button>
  </form>`);

  const f = $('#sheet #loanPayFormEl') || $('#loanPayFormEl');
  if (!f || !f.elements) return;
  const el = f.elements;
  const curAcc = () => accs.find(x => String(x.id) === el.acc.value) || accs[0];
  let prevAccCur = defAcc?.currency || 'USD';

  const calcPay = () => {
    const a = curAcc();
    const accCur = a?.currency || 'USD';
    const diffCur = accCur !== dc;
    const rt = diffCur ? (num(el.rate?.value) || 0) : (bi ? (Number(S.rate) || 1) : 1);
    const rawAmt = Math.max(0, num(el.amt.value) || 0);
    const rawInt = Math.max(0, num(el.intr.value) || 0);

    const toDebt = (v) => {
      if (!diffCur) return Math.round(v * 100) / 100;
      if (!(rt > 0)) return 0;
      return dc === 'VES' ? Math.round((v * rt) * 100) / 100 : Math.round((v / rt) * 100) / 100;
    };

    const totDebt = toDebt(rawAmt);
    let intDebt = Math.min(totDebt, toDebt(rawInt));
    let capDebt = Math.round((totDebt - intDebt) * 100) / 100;
    let excessToInt = false;
    if (capDebt > rem + 0.005) {
      const ex = Math.round((capDebt - rem) * 100) / 100;
      capDebt = rem;
      intDebt = Math.round((intDebt + ex) * 100) / 100;
      excessToInt = true;
    }
    return {a, accCur, diffCur, rt, rawAmt, totDebt, capDebt, intDebt, excessToInt};
  };

  const paint = () => {
    const c = calcPay();
    const accSym = c.accCur === 'VES' ? secSym() : curLabel();
    $('#lpRateWrap')?.classList.toggle('hidden', !c.diffCur);
    if (el.rate) el.rate.disabled = !c.diffCur;
    $('#lpAmtLbl').firstChild.textContent = `Monto que ${isRec ? 'pagas' : 'cobras'} (${accSym})`;
    $('#lpIntLbl').firstChild.textContent = `Interés incluido (${accSym}, opcional)`;

    $('#lpAccBal').innerHTML = c.diffCur && !(c.rt > 0)
      ? '<span class="bad">Indica la tasa del día para convertir este abono.</span>'
      : accBalanceLine(c.a, c.rawAmt, isRec);

    const newRem = Math.max(0, Math.round((rem - c.capDebt) * 100) / 100);
    $('#lpSummary').innerHTML = `
      <div class="rl" style="border:0;padding:.15rem 0"><span>${isRec ? 'Sale' : 'Entra'} en ${esc(c.a?.name || 'cuenta')}</span><b>${money(c.rawAmt, c.accCur)}</b></div>
      <div class="rl" style="border:0;padding:.15rem 0"><span>Baja de la deuda (capital)</span><b class="in">${loanFmt(c.capDebt, dc)}</b></div>
      ${c.intDebt > 0.005 ? `<div class="rl" style="border:0;padding:.15rem 0"><span>${isRec ? 'Interés (gasto financiero)' : 'Interés cobrado'}</span><b>${loanFmt(c.intDebt, dc)}</b></div>` : ''}
      <div class="rl" style="border:0;padding:.2rem 0 0"><span>Nuevo saldo</span><b class="${newRem <= 0.01 ? 'in' : 'warn'}">${newRem <= 0.01 ? '¡Préstamo saldado!' : loanFmt(newRem, dc)}</b></div>
      ${c.excessToInt ? `<small class="mut" style="display:block;margin-top:.2rem">Lo que excede el capital pendiente (${loanFmt(rem, dc)}) se anotará como interés.</small>` : ''}`;
  };

  el.acc.onchange = () => {
    const a = curAcc();
    const nextCur = a?.currency || 'USD';
    const rt = num(el.rate?.value) || S.rate || 0;
    if (nextCur !== prevAccCur && rt > 0) {
      const av = num(el.amt.value) || 0, iv = num(el.intr.value) || 0;
      if (av > 0) el.amt.value = (nextCur === 'VES' ? av * rt : av / rt).toFixed(2);
      if (iv > 0) el.intr.value = (nextCur === 'VES' ? iv * rt : iv / rt).toFixed(2);
    }
    prevAccCur = nextCur;
    paint();
  };
  ['rate', 'amt', 'intr'].forEach(k => {
    if (el[k]) {
      el[k].addEventListener('input', paint);
      el[k].addEventListener('change', paint);
    }
  });
  $('#lpFullBtn').onclick = () => {
    const a = curAcc();
    const accCur = a?.currency || 'USD';
    const diffCur = accCur !== dc;
    const rt = diffCur ? (num(el.rate?.value) || S.rate || 0) : 1;
    if (diffCur && !(rt > 0)) return toast('Indica la tasa del día primero', true);
    const remInAcc = diffCur ? (accCur === 'VES' ? rem * rt : rem / rt) : rem;
    const curInt = Math.max(0, num(el.intr.value) || 0);
    el.amt.value = (remInAcc + curInt).toFixed(2);
    el.next_due.value = '';
    paint();
  };
  paint();

  f.onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      const c = calcPay();
      if (c.diffCur && !(c.rt > 0)) throw new Error('Escribe una tasa de cambio válida para la conversión');
      if (!(c.rawAmt > 0) || !(c.totDebt > 0)) throw new Error('Escribe el monto del abono');
      const res = await q(db.rpc('registrar_cuota_prestamo', {
        p_loan_id: loan.id,
        p_account_id: +el.acc.value,
        p_date: el.pdate.value || hoy,
        p_rate: c.rt || 1,
        p_principal_debt: c.capDebt,
        p_interest_debt: c.intDebt,
        p_amount_orig: c.rawAmt,
        p_reference: el.ref.value.trim() || null,
        p_note: el.note.value.trim() || null,
        p_next_due_date: el.next_due.value || null
      }));
      toast(res.status === 'pagado' ? '¡Préstamo saldado por completo!' : `Abono registrado · Saldo: ${loanFmt(res.remaining, res.debt_currency)}`);
      render();
      await loanSheet(loan.id);
    });
  };
}
