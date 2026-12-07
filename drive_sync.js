// Motor de Sincronización Multi-Equipo en Google Drive (Append-Only Log + Respaldo 100% Full)
// - Cada dispositivo sube sus cambios en documentos pequeños separados: ops_<DEVICE>_<FECHA>_<ID>.json
// - Antes de subir cambios locales, SIEMPRE revisa y aplica primero los documentos nuevos del otro teléfono.
// - Mantiene respaldo_actual.json (100% Full: 44 tablas + fotos + logo + PIN/permisos/preferencias) + historial 7 días.
// - Compacta automáticamente cuando se acumulan muchos paquetes de operaciones o 1 vez al día.
// - Costo de servidor: $0 (todo en el Google Drive privado del dueño usando el permiso mínimo drive.file).

const GDRIVE = {
  LS_KEY: 'gdn_gdrive_state_v2',
  SS_TOK: 'gdn_gdrive_tok_v2',
  SCOPE: 'https://www.googleapis.com/auth/drive.file',
  COMPACT_OPS_THRESHOLD: 25,
  syncing: false,
  remoteNewer: null,
  _gisPromise: null,
  _tokenClient: null,
  _autoTimer: null,
  _lastVisCheck: 0,
  _accessToken: null,
  _tokenExp: 0,

  state: {
    connected: false,
    email: '',
    folderId: '',
    autoSync: true,
    intervalMin: 1,
    lastSyncAt: null,
    lastFullSyncAt: null,
    customClientId: '',
    processedFileIds: [],
    duplicateFolders: [],
    lastError: null,
    lastDiag: null
  },

  init() {
    // Cargar estado guardado (con migración transparente desde posibles claves anteriores)
    let saved = null;
    for (const k of [this.LS_KEY, 'gdn_gdrive_state_v1', 'gdn_gdrive_state', 'gdn_gdrive_v1']) {
      try {
        const raw = localStorage.getItem(k);
        if (raw) { saved = JSON.parse(raw); break; }
      } catch (e) {}
    }
    if (saved && typeof saved === 'object') {
      this.state = {
        ...this.state,
        ...saved,
        processedFileIds: Array.isArray(saved.processedFileIds) ? saved.processedFileIds.slice(-600) : [],
        duplicateFolders: Array.isArray(saved.duplicateFolders) ? saved.duplicateFolders : []
      };
    }
    // Recuperar token temporal de sesión si aún no expira
    try {
      const tok = JSON.parse(sessionStorage.getItem(this.SS_TOK) || 'null');
      if (tok && tok.token && Number(tok.exp || 0) > Date.now() + 15000) {
        this._accessToken = tok.token;
        this._tokenExp = Number(tok.exp);
      }
    } catch (e) {}

    // Conectar auto-sincronización al motor localdb
    if (typeof LDB !== 'undefined') {
      LDB.onDirty = () => this.scheduleAutoSync();
    }
  },

  saveState() {
    if (Array.isArray(this.state.processedFileIds) && this.state.processedFileIds.length > 600) {
      this.state.processedFileIds = this.state.processedFileIds.slice(-600);
    }
    try { localStorage.setItem(this.LS_KEY, JSON.stringify(this.state)); } catch (e) {}
  },

  saveSessionToken(token, expiresInSec = 3500) {
    this._accessToken = token || null;
    this._tokenExp = token ? (Date.now() + Math.max(60, Number(expiresInSec || 3500) - 60) * 1000) : 0;
    try {
      if (token) sessionStorage.setItem(this.SS_TOK, JSON.stringify({token, exp: this._tokenExp}));
      else sessionStorage.removeItem(this.SS_TOK);
    } catch (e) {}
  },

  getClientId() {
    if (this.state.customClientId) return String(this.state.customClientId).trim();
    if (typeof APP_CONFIG !== 'undefined' && APP_CONFIG) {
      return String(
        APP_CONFIG.googleDriveClientId ||
        APP_CONFIG.googleClientId ||
        APP_CONFIG.driveClientId ||
        APP_CONFIG.gdriveClientId ||
        ''
      ).trim();
    }
    return '';
  },

  folderName() {
    if (typeof APP_CONFIG !== 'undefined' && APP_CONFIG) {
      if (APP_CONFIG.driveFolderName) return String(APP_CONFIG.driveFolderName).trim();
      if (APP_CONFIG.googleDriveFolder) return String(APP_CONFIG.googleDriveFolder).trim();
      if (APP_CONFIG.brandName) return 'Respaldos ' + String(APP_CONFIG.brandName).trim();
    }
    return 'Respaldos Gestor Emprendedor';
  },

  hasValidToken() {
    return !!(this._accessToken && this._tokenExp > Date.now() + 15000);
  },

  async ensureGis() {
    if (window.google?.accounts?.oauth2) return window.google.accounts.oauth2;
    if (this._gisPromise) return this._gisPromise;
    this._gisPromise = new Promise((res, rej) => {
      const existing = document.querySelector('script[src*="accounts.google.com/gsi/client"]');
      if (existing) {
        existing.addEventListener('load', () => res(window.google?.accounts?.oauth2));
        existing.addEventListener('error', () => rej(new Error('No se pudo cargar Google Identity Services')));
        return;
      }
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.defer = true;
      s.onload = () => window.google?.accounts?.oauth2 ? res(window.google.accounts.oauth2) : rej(new Error('Google Identity Services no disponible'));
      s.onerror = () => { this._gisPromise = null; rej(new Error('Sin conexión para cargar Google Drive')); };
      document.head.appendChild(s);
    });
    return this._gisPromise;
  },

  async requestToken(interactive = true) {
    if (this.hasValidToken()) return this._accessToken;
    if (!navigator.onLine) throw new Error('Sin conexión a internet');
    const cid = this.getClientId();
    if (!cid) throw new Error('Falta configurar el Google Drive Client ID en config.js');
    const oauth2 = await this.ensureGis();
    return new Promise((res, rej) => {
      const client = oauth2.initTokenClient({
        client_id: cid,
        scope: this.SCOPE,
        hint: this.state.email || undefined,
        callback: (resp) => {
          if (resp && resp.access_token) {
            this.saveSessionToken(resp.access_token, resp.expires_in);
            res(resp.access_token);
          } else {
            rej(new Error(resp?.error_description || resp?.error || 'Autorización de Google cancelada'));
          }
        },
        error_callback: (err) => {
          rej(new Error(err?.message || 'No se pudo autorizar Google Drive'));
        }
      });
      client.requestAccessToken({prompt: interactive ? (this.state.connected ? '' : 'select_account') : 'none'});
    });
  },

  async apiFetch(url, opts = {}, interactive = false) {
    const token = await this.requestToken(interactive);
    const headers = {'Authorization': 'Bearer ' + token, ...(opts.headers || {})};
    const r = await fetch(url, {...opts, headers});
    if (r.status === 401) {
      this.saveSessionToken(null);
      throw new Error('Tu sesión de Google Drive venció. Toca "Sincronizar" para renovarla.');
    }
    if (!r.ok) {
      const txt = await r.text().catch(() => '');
      throw new Error(`Error Google Drive (${r.status}): ${txt.slice(0, 140)}`);
    }
    return r;
  },

  async fetchUserEmail(interactive = false) {
    try {
      const r = await this.apiFetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)', {}, interactive);
      const j = await r.json();
      if (j?.user?.emailAddress) {
        this.state.email = j.user.emailAddress;
        this.saveState();
      }
    } catch (e) {}
  },

  shortCode(val, prefix = '') {
    const raw = String(val || '').replace(/[^a-z0-9]/gi, '').toUpperCase();
    if (!raw) return '—';
    const tail = raw.length > 6 ? raw.slice(-6) : raw;
    return prefix ? `${prefix}-${tail}` : tail;
  },

  getDiagnostics() {
    const ep = (typeof LDB !== 'undefined' && LDB.sync?.epoch) ? String(LDB.sync.epoch) : '';
    const dev = (typeof LDB !== 'undefined' && LDB.meta?.deviceId) ? String(LDB.meta.deviceId) : '';
    const fid = String(this.state.folderId || '');
    const remEp = String(this.remoteNewer?.appProperties?.epoch || this.state.lastDiag?.remoteEpoch || '');
    const dups = Array.isArray(this.state.duplicateFolders) ? this.state.duplicateFolders : [];
    const emptyDups = dups.filter(f => !f.active && Number(f.fileCount || 0) === 0);
    return {
      connected: !!this.state.connected,
      email: this.state.email || '',
      folderName: this.folderName(),
      folderId: fid,
      folderShort: this.shortCode(fid, 'DRV'),
      epoch: ep,
      epochShort: this.shortCode(ep, 'EP'),
      remoteEpoch: remEp,
      remoteEpochShort: remEp ? this.shortCode(remEp, 'EP') : '—',
      epochMismatch: !!(this.remoteNewer || (remEp && ep && remEp !== ep)),
      deviceId: dev,
      deviceShort: this.shortCode(dev, 'EQ'),
      pendingOps: (typeof LDB !== 'undefined' && typeof LDB.getPendingOps === 'function') ? LDB.getPendingOps().length : 0,
      duplicateFolders: dups,
      emptyDuplicateCount: emptyDups.length,
      lastSyncAt: this.state.lastSyncAt || null,
      lastFullSyncAt: this.state.lastFullSyncAt || null,
      lastError: this.state.lastError || null,
      lastDiag: this.state.lastDiag || null,
      appVersion: (typeof APP_VERSION !== 'undefined' ? APP_VERSION : '—')
    };
  },

  // Consulta siempre las carpetas con el nombre del negocio para detectar duplicados y unificar ambos teléfonos en la misma carpeta
  async ensureFolder(interactive = false) {
    const prevId = this.state.folderId || '';
    const name = this.folderName().replace(/'/g, "\\'");
    const qStr = `mimeType='application/vnd.google-apps.folder' and name='${name}' and trashed=false`;
    const listR = await this.apiFetch(`https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(qStr)}&fields=files(id,name,createdTime)&orderBy=createdTime%20asc&pageSize=10`, {}, interactive);
    const listJ = await listR.json();
    const folders = Array.isArray(listJ?.files) ? listJ.files : [];

    if (folders.length === 1) {
      const only = folders[0];
      this.state.folderId = only.id;
      this.state.duplicateFolders = [];
      if (prevId && prevId !== only.id) {
        this.state.processedFileIds = [];
      }
      this.saveState();
      return only.id;
    }

    if (folders.length > 1) {
      // Inspeccionar carpetas duplicadas para elegir determinísticamente la misma carpeta activa en todos los dispositivos
      const inspected = [];
      for (const f of folders.slice(0, 6)) {
        let fl = [];
        try { fl = await this.listFolderFiles(f.id, false); } catch (e) {}
        const snap = fl.find(x => x.name === 'respaldo_actual.json') || null;
        let latestAt = '';
        fl.forEach(x => {
          const ts = x.modifiedTime || x.createdTime || '';
          if (ts && (!latestAt || ts > latestAt)) latestAt = ts;
        });
        inspected.push({
          id: f.id,
          name: f.name,
          createdTime: f.createdTime || '',
          fileCount: fl.length,
          hasSnap: !!snap,
          snapEpoch: snap?.appProperties?.epoch || '',
          latestAt
        });
      }
      inspected.sort((a, b) =>
        (b.hasSnap ? 1 : 0) - (a.hasSnap ? 1 : 0) ||
        String(b.latestAt || '').localeCompare(String(a.latestAt || '')) ||
        Number(b.fileCount || 0) - Number(a.fileCount || 0) ||
        String(a.createdTime || '').localeCompare(String(b.createdTime || ''))
      );
      const best = inspected[0];
      this.state.folderId = best.id;
      this.state.duplicateFolders = inspected.map(x => ({
        id: x.id,
        short: this.shortCode(x.id, 'DRV'),
        createdTime: x.createdTime,
        fileCount: x.fileCount,
        hasSnap: x.hasSnap,
        latestAt: x.latestAt,
        active: x.id === best.id
      }));
      if (prevId && prevId !== best.id) {
        this.state.processedFileIds = [];
      }
      this.saveState();
      return best.id;
    }

    // Si no existe ninguna carpeta todavía, crear carpeta privada nueva
    const cr = await this.apiFetch('https://www.googleapis.com/drive/v3/files?fields=id,name', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({name: this.folderName(), mimeType: 'application/vnd.google-apps.folder'})
    }, interactive);
    const cj = await cr.json();
    this.state.folderId = cj.id;
    this.state.duplicateFolders = [];
    this.saveState();
    return cj.id;
  },

  async cleanEmptyDuplicateFolders() {
    await this.requestToken(true);
    await this.ensureFolder(false);
    const empties = (this.state.duplicateFolders || []).filter(f => !f.active && Number(f.fileCount || 0) === 0);
    if (!empties.length) return {deleted: 0};
    let deleted = 0;
    for (const f of empties) {
      await this.deleteFile(f.id, false);
      deleted++;
    }
    await this.ensureFolder(false);
    return {deleted};
  },

  async listFolderFiles(folderId, interactive = false) {
    const qStr = `'${folderId}' in parents and trashed=false and mimeType='application/json'`;
    const fields = 'files(id,name,modifiedTime,createdTime,size,appProperties)';
    const r = await this.apiFetch(`https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(qStr)}&fields=${encodeURIComponent(fields)}&orderBy=createdTime%20asc&pageSize=200`, {}, interactive);
    const j = await r.json();
    return Array.isArray(j?.files) ? j.files : [];
  },

  async downloadJsonFile(fileId, interactive = false) {
    const r = await this.apiFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {}, interactive);
    return r.json();
  },

  async uploadJsonFile({name, data, folderId, existingFileId = null, appProperties = {}}, interactive = false) {
    const metadata = existingFileId
      ? {name, appProperties}
      : {name, parents: [folderId], mimeType: 'application/json', appProperties};
    const boundary = 'gdn_sync_' + Math.random().toString(36).slice(2, 10);
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(data)}\r\n` +
      `--${boundary}--`;
    const url = existingFileId
      ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingFileId)}?uploadType=multipart&fields=id,name,modifiedTime,size,appProperties`
      : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,size,appProperties`;
    const r = await this.apiFetch(url, {
      method: existingFileId ? 'PATCH' : 'POST',
      headers: {'Content-Type': `multipart/related; boundary=${boundary}`},
      body
    }, interactive);
    return r.json();
  },

  async deleteFile(fileId, interactive = false) {
    try {
      await this.apiFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {method: 'DELETE'}, interactive);
    } catch (e) {}
  },

  async connect() {
    await this.requestToken(true);
    this.state.connected = true;
    await this.fetchUserEmail(false);
    const folderId = await this.ensureFolder(false);
    this.saveState();
    // Al conectar por primera vez, revisar si ya existe negocio en Drive antes de subir
    const files = await this.listFolderFiles(folderId, false);
    const latestSnap = files.find(f => f.name === 'respaldo_actual.json');
    const opFiles = files.filter(f => f.name.startsWith('ops_') && f.name.endsWith('.json'));
    const localHasOps = (LDB.mem.sales?.length || 0) + (LDB.mem.purchases?.length || 0) + (LDB.mem.products?.length || 0) > 0;
    if (latestSnap && latestSnap.appProperties?.epoch && latestSnap.appProperties.epoch !== LDB.sync.epoch) {
      if (!localHasOps) {
        // Dispositivo vacío: restaurar automáticamente snapshot + logs nuevos
        await this.restoreSnapshotAndLogs(latestSnap, opFiles, false);
        toast('Google Drive conectado y negocio sincronizado');
      } else {
        this.remoteNewer = latestSnap;
        LDB.paintBar();
        toast('Google Drive conectado. Detectamos una copia previa en Drive.');
        await this.openConflictSheet(latestSnap);
      }
      return true;
    }
    await this.syncNow({manual: true, forceFull: !latestSnap});
    return true;
  },

  disconnect() {
    if (this._autoTimer) { clearTimeout(this._autoTimer); this._autoTimer = null; }
    this.saveSessionToken(null);
    this.state.connected = false;
    this.state.email = '';
    this.state.folderId = '';
    this.state.processedFileIds = [];
    this.state.duplicateFolders = [];
    this.state.lastError = null;
    this.state.lastDiag = null;
    this.remoteNewer = null;
    this.saveState();
    if (typeof LDB !== 'undefined') LDB.paintBar();
  },

  scheduleAutoSync() {
    if (typeof LDB !== 'undefined') LDB.paintBar();
    if (!this.state.connected || !this.state.autoSync || !navigator.onLine) return;
    if (!this.hasValidToken()) return;
    const iv = Number(this.state.intervalMin ?? 1);
    if (iv <= 0) return;
    const delayMs = iv === 1 ? 35000 : iv * 60000;
    if (this._autoTimer) clearTimeout(this._autoTimer);
    this._autoTimer = setTimeout(() => {
      this._autoTimer = null;
      if (navigator.onLine && this.hasValidToken() && !this.syncing) {
        this.syncNow({manual: false, silent: true}).catch(() => {});
      }
    }, delayMs);
  },

  async refreshAppAfterPull() {
    try {
      if (typeof loadModulesConfig === 'function') await loadModulesConfig();
      if (typeof loadRate === 'function') await loadRate();
      if (typeof loadMethods === 'function') await loadMethods();
      if (typeof loadBusinessRules === 'function') await loadBusinessRules();
      if (typeof applyModsUI === 'function') applyModsUI();
      if (typeof render === 'function') render();
    } catch (e) {}
  },

  // ---------- Motor principal Append-Only Log: 1) Recibe primero -> 2) Sube paquete nuevo -> 3) Compacta si aplica ----------
  async syncNow({manual = true, forceFull = false, silent = false, pullOnly = false, overwriteEpoch = false} = {}) {
    if (this.syncing) return {busy: true};
    if (!this.state.connected && !manual) return {skipped: true};
    if (!navigator.onLine) {
      if (manual && typeof toast === 'function') toast('Sin internet: tus cambios siguen guardados en cola local para sincronizar luego', true);
      return {offline: true};
    }

    this.syncing = true;
    LDB.paintBar();
    try {
      await LDB.ensureReady();
      await this.requestToken(manual);
      if (!this.state.connected) {
        this.state.connected = true;
        await this.fetchUserEmail(false);
      }
      const folderId = await this.ensureFolder(false);
      const files = await this.listFolderFiles(folderId, false);

      const snapFile = files.find(f => f.name === 'respaldo_actual.json') || null;
      const dailyFiles = files.filter(f => /^respaldo_\d{4}-\d{2}-\d{2}\.json$/.test(f.name));
      const opFiles = files.filter(f => f.name.startsWith('ops_') && f.name.endsWith('.json'));

      // 0. Detección OBLIGATORIA de desfase de época: si respaldo_actual.json tiene otro epoch, nunca ignorar en silencio
      const remEpoch = snapFile?.appProperties?.epoch || '';
      if (!overwriteEpoch && snapFile && remEpoch && LDB.sync.epoch && remEpoch !== LDB.sync.epoch) {
        this.remoteNewer = snapFile;
        this.state.lastDiag = {
          at: new Date().toISOString(),
          epochMismatch: true,
          remoteEpoch: remEpoch,
          localEpoch: LDB.sync.epoch,
          pulledOps: 0,
          pushedOps: 0,
          pullErrors: 0,
          ignoredEpochFiles: 0
        };
        this.saveState();
        LDB.paintBar();
        if (manual) await this.openConflictSheet(snapFile);
        return {conflict: true, reason: 'epoch_mismatch'};
      }

      // 1. PULL FIRST: Descargar y aplicar en orden cronológico todos los paquetes ops_*.json nuevos de otros equipos
      const processedSet = new Set(this.state.processedFileIds || []);
      let pulledOps = 0;
      let pulledFiles = 0;
      let pullErrors = 0;
      let lastPullErr = '';
      let ignoredEpochFiles = 0;
      for (const f of opFiles) {
        if (processedSet.has(f.id)) continue;
        const fEpoch = f.appProperties?.epoch || '';
        if (fEpoch && LDB.sync.epoch && fEpoch !== LDB.sync.epoch) {
          ignoredEpochFiles++;
          continue;
        }
        try {
          const batch = await this.downloadJsonFile(f.id, false);
          if (batch && batch.format === 'gestor_ops_v1' && Array.isArray(batch.ops)) {
            if (batch.epoch && LDB.sync.epoch && batch.epoch !== LDB.sync.epoch) {
              ignoredEpochFiles++;
              continue;
            }
            const res = await LDB.applyRemoteBatch(batch.ops);
            pulledOps += res.applied;
            if (res.applied > 0) pulledFiles++;
            if (res.errors > 0) {
              pullErrors += res.errors;
              lastPullErr = (res.errorMsgs && res.errorMsgs[0]) || 'Error al aplicar cambio remoto';
              // NO marcar el archivo como procesado para permitir reintento cuando se actualice la app
              continue;
            }
          }
          processedSet.add(f.id);
        } catch (fileErr) {
          pullErrors++;
          lastPullErr = fileErr?.message || 'Error leyendo archivo de cambios en Drive';
        }
      }
      this.state.processedFileIds = [...processedSet].slice(-600);

      // 2. PUSH APPEND-ONLY: Subir mis operaciones pendientes en un documento NUEVO exclusivo de este equipo
      let pushedOps = 0;
      const pending = pullOnly ? [] : LDB.getPendingOps();
      if (pending.length > 0) {
        const nowIso = new Date().toISOString();
        const devClean = String(LDB.meta.deviceId || 'dev').replace(/[^a-z0-9-]/gi, '').toUpperCase();
        const stamp = nowIso.replace(/[-:T.Z]/g, '').slice(0, 14);
        const rand = Math.random().toString(36).slice(2, 6);
        const opName = `ops_${devClean}_${stamp}_${rand}.json`;
        const batchData = {
          format: 'gestor_ops_v1',
          epoch: LDB.sync.epoch,
          deviceId: LDB.meta.deviceId,
          createdAt: nowIso,
          count: pending.length,
          ops: pending
        };
        const up = await this.uploadJsonFile({
          name: opName,
          data: batchData,
          folderId,
          appProperties: {
            kind: 'oplog',
            deviceId: String(LDB.meta.deviceId || ''),
            epoch: String(LDB.sync.epoch || ''),
            count: String(pending.length),
            createdAt: nowIso
          }
        }, false);
        await LDB.markOpsFlushed(pending.map(o => o.opId));
        if (up?.id) {
          this.state.processedFileIds = [...new Set([...this.state.processedFileIds, up.id])].slice(-600);
        }
        pushedOps = pending.length;
        opFiles.push({id: up?.id, name: opName, createdTime: nowIso, appProperties: {kind: 'oplog', epoch: LDB.sync.epoch}});
      }

      // 3. COMPACTACIÓN / RESPALDO 100% FULL (al conectar, 1 vez al día, si hay >=25 paquetes o si el usuario lo pide)
      const todayIso = typeof caracasDate === 'function' ? caracasDate() : new Date().toISOString().slice(0, 10);
      const dailyName = `respaldo_${todayIso}.json`;
      const hasDailyToday = dailyFiles.some(f => f.name === dailyName);
      const needFull = !pullOnly && (
        forceFull ||
        !snapFile ||
        !hasDailyToday ||
        opFiles.length >= this.COMPACT_OPS_THRESHOLD
      );

      let didFull = false;
      if (needFull) {
        const snapshot = await LDB.exportFullJson();
        const snapProps = {
          kind: 'snapshot',
          deviceId: String(LDB.meta.deviceId || ''),
          rev: String(LDB.meta.rev || 1),
          epoch: String(LDB.sync.epoch || ''),
          fecha: snapshot.fecha
        };
        await this.uploadJsonFile({
          name: 'respaldo_actual.json',
          data: snapshot,
          folderId,
          existingFileId: snapFile?.id || null,
          appProperties: snapProps
        }, false);

        const existingDaily = dailyFiles.find(f => f.name === dailyName);
        await this.uploadJsonFile({
          name: dailyName,
          data: snapshot,
          folderId,
          existingFileId: existingDaily?.id || null,
          appProperties: {...snapProps, kind: 'daily'}
        }, false);

        // Mantener los últimos 7 respaldos diarios
        const sortedDaily = [...dailyFiles].sort((a, b) => String(b.name).localeCompare(String(a.name)));
        for (const oldD of sortedDaily.slice(7)) {
          await this.deleteFile(oldD.id, false);
        }

        // Limpiar paquetes ops_*.json antiguos (> 7 días) ya consolidados dentro de respaldo_actual.json
        const cutoffMs = Date.now() - 7 * 86400000;
        for (const oldOp of opFiles) {
          const ts = new Date(oldOp.createdTime || oldOp.modifiedTime || 0).getTime();
          if (ts > 0 && ts < cutoffMs && oldOp.id) {
            await this.deleteFile(oldOp.id, false);
          }
        }
        this.state.lastFullSyncAt = snapshot.fecha;
        didFull = true;
      }

      const doneIso = new Date().toISOString();
      this.state.lastSyncAt = doneIso;
      this.state.lastDiag = {
        at: doneIso,
        epochMismatch: false,
        remoteEpoch: (didFull || !remEpoch) ? LDB.sync.epoch : remEpoch,
        localEpoch: LDB.sync.epoch,
        pulledOps,
        pushedOps,
        pullErrors,
        ignoredEpochFiles
      };
      this.state.lastError = pullErrors > 0
        ? {at: doneIso, message: `${pullErrors} ${pullErrors === 1 ? 'cambio' : 'cambios'} no se pudieron aplicar (${lastPullErr})`}
        : null;
      LDB.meta.lastDriveSyncAt = doneIso;
      LDB._syncBarDismissed = false;
      this.remoteNewer = null;
      this.saveState();
      await LDB.idbPut('kv', LDB.meta, 'meta');

      if (pulledOps > 0) {
        await this.refreshAppAfterPull();
      }

      if (!silent && typeof toast === 'function') {
        const dupNote = (this.state.duplicateFolders?.length || 0) > 1
          ? ` · Aviso: ${this.state.duplicateFolders.length} carpetas en Drive`
          : '';
        if (pullErrors > 0) {
          toast(`Sincronización parcial: ${pullErrors} cambio(s) con error. Revisa que ambos teléfonos tengan la misma versión.`, true);
        } else if (pulledOps > 0 && pushedOps > 0) {
          toast(`Sincronizado: ${pulledOps} recibido(s) y ${pushedOps} enviado(s)${dupNote}`);
        } else if (pulledOps > 0) {
          toast(`Sincronizado: ${pulledOps} ${pulledOps === 1 ? 'cambio recibido' : 'cambios recibidos'} del otro equipo${dupNote}`);
        } else if (pushedOps > 0) {
          toast(`Sincronizado: ${pushedOps} ${pushedOps === 1 ? 'cambio enviado' : 'cambios enviados'} a Drive${dupNote}`);
        } else if (didFull) {
          toast(`Respaldo completo (100% Full) guardado en Google Drive${dupNote}`);
        } else if (manual) {
          toast(dupNote ? `Todo al día en carpeta activa${dupNote}` : 'Todo al día · Sin cambios nuevos en Drive');
        }
      }
      return {ok: true, pulledOps, pushedOps, didFull, pulledFiles, pullErrors, ignoredEpochFiles};
    } catch (err) {
      this.state.lastError = {at: new Date().toISOString(), message: err?.message || 'Error al sincronizar con Google Drive'};
      this.saveState();
      if (manual && typeof toast === 'function') toast(err?.message || 'Error al sincronizar con Google Drive', true);
      throw err;
    } finally {
      this.syncing = false;
      LDB.paintBar();
    }
  },

  async checkRemoteUpdate({interactive = false} = {}) {
    if (!this.state.connected || !navigator.onLine) return null;
    if (!interactive && !this.hasValidToken()) return null;
    try {
      return await this.syncNow({manual: interactive, silent: !interactive, pullOnly: !interactive});
    } catch (e) {
      if (interactive) throw e;
      return null;
    }
  },

  // Restaura un respaldo maestro completo y aplica encima cualquier paquete ops_*.json posterior (salvo retroceso a copia fechada)
  async restoreSnapshotAndLogs(snapFile, allOpFiles = [], fromOnboarding = false, opts = {}) {
    const isRollback = !!opts.isRollback;
    const data = await this.downloadJsonFile(snapFile.id, false);
    await LDB.importFullJson(data, {newEpoch: false});

    const snapTs = new Date(data.fecha || snapFile.modifiedTime || 0).getTime();
    const myEpoch = LDB.sync.epoch;
    let extraOps = 0;
    const processed = new Set(this.state.processedFileIds || []);

    if (isRollback) {
      // Si el usuario eligió retroceder a una copia fechada anterior, marcar los paquetes existentes como ya procesados
      // para que la siguiente sincronización no deshaga el retroceso automáticamente.
      for (const f of (allOpFiles || [])) {
        if (f?.id) processed.add(f.id);
      }
    } else {
      // Aplicar paquetes ops_*.json del mismo epoch creados después del snapshot
      for (const f of (allOpFiles || [])) {
        const fEpoch = f.appProperties?.epoch || '';
        if (fEpoch && myEpoch && fEpoch !== myEpoch) continue;
        const fTs = new Date(f.createdTime || f.modifiedTime || 0).getTime();
        if (snapTs > 0 && fTs > 0 && fTs + 60000 < snapTs) {
          processed.add(f.id);
          continue;
        }
        try {
          const batch = await this.downloadJsonFile(f.id, false);
          if (batch && batch.format === 'gestor_ops_v1' && Array.isArray(batch.ops)) {
            if (!batch.epoch || !myEpoch || batch.epoch === myEpoch) {
              const res = await LDB.applyRemoteBatch(batch.ops);
              extraOps += res.applied;
            }
          }
          processed.add(f.id);
        } catch (e) {}
      }
    }

    this.state.connected = true;
    this.state.processedFileIds = [...processed].slice(-600);
    this.state.lastSyncAt = new Date().toISOString();
    this.state.lastError = null;
    this.state.lastDiag = {
      at: this.state.lastSyncAt,
      epochMismatch: false,
      remoteEpoch: LDB.sync.epoch,
      localEpoch: LDB.sync.epoch,
      pulledOps: extraOps,
      pushedOps: 0,
      pullErrors: 0,
      ignoredEpochFiles: 0
    };
    this.remoteNewer = null;
    this.saveState();
    LDB.meta.lastDriveSyncAt = this.state.lastSyncAt;
    await LDB.idbPut('kv', LDB.meta, 'meta');

    if (fromOnboarding) {
      const ob = document.querySelector('#onboarding');
      if (ob) ob.classList.add('hidden');
      if (typeof enter === 'function') await enter();
    } else {
      await this.refreshAppAfterPull();
    }
    return {extraOps};
  },

  async openRestorePicker(fromOnboarding = false) {
    await this.requestToken(true);
    this.state.connected = true;
    await this.fetchUserEmail(false);
    const folderId = await this.ensureFolder(false);
    const files = await this.listFolderFiles(folderId, false);
    const snaps = files
      .filter(f => f.name === 'respaldo_actual.json' || /^respaldo_\d{4}-\d{2}-\d{2}\.json$/.test(f.name))
      .sort((a, b) => (a.name === 'respaldo_actual.json' ? -1 : b.name === 'respaldo_actual.json' ? 1 : String(b.modifiedTime).localeCompare(String(a.modifiedTime))));
    const opFiles = files.filter(f => f.name.startsWith('ops_') && f.name.endsWith('.json'));

    if (!snaps.length) {
      toast('No se encontraron respaldos todavía en tu carpeta de Google Drive', true);
      return;
    }

    const fmtSize = (b) => {
      const n = Number(b || 0);
      if (n >= 1048576) return (n / 1048576).toFixed(2) + ' MB';
      return Math.max(1, Math.round(n / 1024)) + ' KB';
    };

    // Calcular paquetes de cambios posteriores que se aplicarán encima de respaldo_actual.json y su fecha real más reciente
    const mainSnap = snaps.find(f => f.name === 'respaldo_actual.json') || null;
    const mainEpoch = mainSnap?.appProperties?.epoch || '';
    const mainTs = new Date(mainSnap?.appProperties?.fecha || mainSnap?.modifiedTime || 0).getTime();
    const newerOps = mainSnap ? opFiles.filter(f => {
      const fe = f.appProperties?.epoch || '';
      if (fe && mainEpoch && fe !== mainEpoch) return false;
      const ft = new Date(f.createdTime || f.modifiedTime || 0).getTime();
      return !(mainTs > 0 && ft > 0 && ft + 60000 < mainTs);
    }) : [];
    const newerOpsCount = newerOps.reduce((a, f) => a + Math.max(1, Number(f.appProperties?.count || 0)), 0);
    let latestDriveIso = mainSnap?.modifiedTime || '';
    newerOps.forEach(f => {
      const iso = f.createdTime || f.modifiedTime || '';
      if (iso && (!latestDriveIso || iso > latestDriveIso)) latestDriveIso = iso;
    });

    const pendOps = !fromOnboarding ? LDB.getPendingOps().length : 0;
    const pendGuardHtml = pendOps > 0 ? `
      <div class="card stack" style="margin:0;padding:.8rem .9rem;background:var(--bg);border-left:4px solid var(--bad);gap:.5rem">
        <b class="bad">¡Atención! Tienes ${pendOps} ${pendOps === 1 ? 'cambio local sin subir' : 'cambios locales sin subir'}</b>
        <small class="mut" style="display:block;line-height:1.38">Si restauras una copia ahora, esos ${pendOps} ${pendOps === 1 ? 'movimiento' : 'movimientos'} de este teléfono se perderán. Sube tus cambios primero para conservarlos.</small>
        <button type="button" class="btn" id="gdSyncBeforeRest" data-nodelay="1" style="min-height:40px;font-size:.88rem">Subir mis cambios primero (Sincronizar)</button>
      </div>` : '';

    openSheet('Restaurar desde Google Drive', `
      <div class="stack">
        ${pendGuardHtml}
        <p class="mut" style="margin:0">Elige la copia que quieres cargar en este teléfono. La primera opción restaura el respaldo Full <b>más todos los cambios recientes guardados en Drive</b>; las copias fechadas retroceden a ese día exacto.</p>
        <div class="list" id="gdPickList">
          ${snaps.map((f, i) => {
            const isMain = f.name === 'respaldo_actual.json';
            const title = isMain
              ? (newerOps.length ? 'Respaldo más reciente (Full + cambios)' : 'Respaldo más reciente (Full)')
              : esc(f.name.replace('respaldo_', 'Copia del ').replace('.json', ''));
            const sub = isMain
              ? (newerOps.length
                ? `Al día hasta ${latestDriveIso ? fdate(latestDriveIso) : 'hoy'} · Base Full (${f.modifiedTime ? fdate(f.modifiedTime) : ''}) + ${newerOps.length} ${newerOps.length === 1 ? 'paquete' : 'paquetes'} (~${newerOpsCount} mov.)`
                : `${f.modifiedTime ? fdate(f.modifiedTime) : ''} · ${fmtSize(f.size)}`)
              : `${f.modifiedTime ? fdate(f.modifiedTime) : ''} · ${fmtSize(f.size)} · Solo hasta esa hora`;
            return `
            <button type="button" class="item" data-gdsnap="${i}">
              <span>
                <b>${title}</b>
                <small>${sub}</small>
              </span>
              <span class="badge ${isMain ? 'ok' : 'low'}">${isMain ? 'Al día' : 'Retroceder'}</span>
            </button>`;
          }).join('')}
        </div>
      </div>`);

    if ($('#gdSyncBeforeRest')) {
      $('#gdSyncBeforeRest').onclick = () => run(async () => {
        await this.syncNow({manual: true});
        await this.openRestorePicker(false);
      });
    }

    $('#gdPickList').onclick = (e) => {
      const b = e.target.closest('[data-gdsnap]'); if (!b) return;
      const chosen = snaps[+b.dataset.gdsnap];
      if (!chosen) return;
      run(async () => {
        const isMain = chosen.name === 'respaldo_actual.json';
        const curPend = !fromOnboarding ? LDB.getPendingOps().length : 0;
        if (!fromOnboarding) {
          let msg = '';
          if (!isMain) {
            const dayLbl = chosen.name.replace('respaldo_', '').replace('.json', '');
            msg = `⚠️ Estás eligiendo una copia fechada (${dayLbl}).\n\nEste teléfono retrocederá a esa fecha exacta y NO incluirá ventas ni movimientos posteriores.`;
            if (curPend > 0) msg += `\n\nAdemás, tienes ${curPend} ${curPend === 1 ? 'cambio local sin subir' : 'cambios locales sin subir'} que se perderán.`;
            msg += '\n\n¿Seguro que quieres retroceder a esta copia?';
          } else if (curPend > 0) {
            msg = `⚠️ Tienes ${curPend} ${curPend === 1 ? 'cambio local sin subir' : 'cambios locales sin subir'} a Drive.\n\nSi restauras ahora, esos cambios locales se perderán. Si quieres conservarlos, pulsa Cancelar y toca "Subir mis cambios primero".\n\n¿Deseas restaurar y descartar los cambios locales sin subir?`;
          } else {
            msg = `¿Restaurar el respaldo más reciente${newerOps.length ? ` (+ ${newerOps.length} ${newerOps.length === 1 ? 'paquete' : 'paquetes'} de cambios posteriores)` : ''} en este teléfono?\n\nTu licencia y el ID de este equipo se conservan intactos.`;
          }
          if (!confirm(msg)) return;
        }
        const {extraOps} = await this.restoreSnapshotAndLogs(chosen, opFiles, fromOnboarding, {isRollback: !isMain});
        closeSheet();
        toast(isMain
          ? `Negocio restaurado al día${extraOps ? ` (+${extraOps} cambios recientes aplicados)` : ''}`
          : `Copia del ${chosen.name.replace('respaldo_', '').replace('.json', '')} restaurada`);
      });
    };
  },

  async openConflictSheet(remoteSnap) {
    const f = remoteSnap || this.remoteNewer;
    if (!f) return;
    const pend = LDB.getPendingOps().length;
    const locEp = this.shortCode(LDB.sync?.epoch, 'EP');
    const remEp = this.shortCode(f.appProperties?.epoch, 'EP');
    openSheet('Desfase de época detectado en Drive', `
      <div class="stack">
        <div class="card" style="margin:0;padding:.8rem .9rem;background:var(--bg);border-left:4px solid var(--tag)">
          <b>Este teléfono y Google Drive tienen sesiones (épocas) diferentes</b>
          <small class="mut" style="display:block;margin-top:.25rem;line-height:1.45">
            Época en este teléfono: <b>${esc(locEp)}</b> · Época en Drive: <b>${esc(remEp)}</b><br>
            Última fecha en Drive: <b>${f.modifiedTime ? fdate(f.modifiedTime) : 'Reciente'}</b><br>
            Cambios locales pendientes en este teléfono: <b>${pend}</b>
          </small>
        </div>
        <p class="mut" style="margin:0">Mientras tengan épocas distintas, los teléfonos no cruzan cambios entre sí. Esto ocurre si en un equipo se restauró un respaldo manual o se reinició. Elige cómo unificarlos:</p>
        <button type="button" class="btn ghost" id="gdcRescue" data-nodelay="1">1. Descargar respaldo de seguridad (.json) de este equipo</button>
        <button type="button" class="btn" id="gdcPull" data-nodelay="1">2. Traer la copia de Google Drive a este teléfono (recomendado)</button>
        <button type="button" class="btn ghost bad" id="gdcPush" data-nodelay="1">3. Conservar este teléfono y subirlo como nueva base en Drive</button>
      </div>`);

    $('#gdcRescue').onclick = () => run(descargarRespaldo);
    $('#gdcPull').onclick = () => run(async () => {
      const folderId = await this.ensureFolder(false);
      const files = await this.listFolderFiles(folderId, false);
      const opFiles = files.filter(x => x.name.startsWith('ops_') && x.name.endsWith('.json'));
      const {extraOps} = await this.restoreSnapshotAndLogs(f, opFiles, false);
      closeSheet();
      toast(`Copia de Drive cargada${extraOps ? ` (+${extraOps} cambios aplicados)` : ''} · Épocas alineadas`);
    });
    $('#gdcPush').onclick = () => run(async () => {
      if (!confirm('¿Subir la base actual de este teléfono como el nuevo respaldo maestro en Drive?\n\nLuego, en el otro teléfono deberás aceptar "Traer la copia de Google Drive" para que ambos compartan la misma época.')) return;
      LDB.sync.epoch = LDB.genUid('ep');
      LDB.sync.pendingOps = [];
      await LDB.saveSyncState();
      this.remoteNewer = null;
      await this.syncNow({manual: true, forceFull: true, overwriteEpoch: true});
      closeSheet();
    });
  }
};

GDRIVE.init();
