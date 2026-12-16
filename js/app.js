// Eredi — App PWA Local-First
import {
  isCryptoAvailable,
  generateDEK,
  wrapDEK,
  unwrapDEK,
  encryptVault,
  decryptVault,
  generateRecoveryKey,
  normalizeRecoveryKey,
  evaluatePasswordStrength
} from './crypto.js';
import {
  loadEnvelope,
  saveEnvelope,
  deleteVault,
  validateEnvelope,
  downloadEncryptedBackup
} from './storage.js';
import {
  ASSET_CATEGORIES,
  DIGITAL_CATEGORIES,
  CONTACT_ROLES,
  CHECKLIST_PHASES,
  createId,
  createDefaultVault,
  calculateCompletion,
  formatDateIT
} from './schema.js';
import {
  escapeHtml,
  buildDossierHtml,
  buildRecoverySheetHtml
} from './print.js';
import {
  loadGitHubConfig,
  saveGitHubConfig,
  clearGitHubToken,
  fetchRemoteEnvelope,
  publishEnvelopeToGitHub
} from './github.js';

const appEl = document.getElementById('app');
const modalRoot = document.getElementById('modal-root');
const toastRoot = document.getElementById('toast-root');
const printArea = document.getElementById('print-area');

const state = {
  screen: 'boot', // 'boot' | 'insecure' | 'setup' | 'setup-recovery' | 'lock' | 'main'
  envelope: null,
  dek: null,
  vault: null,
  pendingRecoveryKey: null,
  unlockMode: 'password', // 'password' | 'heir' | 'recovery'
  unlockedViaRecovery: false,
  activeSection: 'dashboard',
  heirMode: false,
  heirLocked: false,
  remoteSynced: false,
  hasUnpublishedChanges: false,
  publishing: false,
  syncStatus: 'local', // 'local' | 'pending' | 'syncing' | 'synced' | 'error'
  searchQuery: '',
  categoryFilter: 'all',
  primi7Tab: 'checklist', // 'checklist' | 'contacts'
  volontaTab: 'wishes',   // 'wishes' | 'letters'
  revealedDigitalIds: new Set(),
  saving: false,
  lastSavedAt: null
};

let autoLockTimer = null;
let autoSyncTimer = null;
let publishQueued = false;

// --- Service Worker ---
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// --- Toast ---
function showToast(message, type = 'default') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  toastRoot.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

// --- Auto-Lock ---
function resetAutoLock() {
  if (autoLockTimer) clearTimeout(autoLockTimer);
  if (state.screen !== 'main' || !state.vault) return;
  const mins = Number(state.vault.settings?.autoLockMinutes ?? 15);
  if (!mins || mins <= 0) return;
  autoLockTimer = setTimeout(() => {
    lockVault('Archivio bloccato automaticamente per inattività.');
  }, mins * 60 * 1000);
}

['pointerdown', 'keydown'].forEach((evt) => {
  window.addEventListener(evt, resetAutoLock, { passive: true });
});

function lockVault(reason = 'Archivio bloccato.') {
  if (autoLockTimer) clearTimeout(autoLockTimer);
  if (autoSyncTimer) clearTimeout(autoSyncTimer);
  publishQueued = false;
  state.dek = null;
  state.vault = null;
  state.heirMode = false;
  state.heirLocked = false;
  state.syncStatus = 'local';
  state.revealedDigitalIds.clear();
  state.unlockedViaRecovery = false;
  state.unlockMode = 'password';
  state.screen = 'lock';
  closeModal();
  render();
  if (reason) showToast(reason);
}

// --- Persistenza cifrata + Auto-Sync GitHub ---
async function persistVault() {
  if (!state.dek || !state.vault || !state.envelope || state.heirLocked) return;
  state.saving = true;
  updateSaveIndicator();
  state.vault.updatedAt = new Date().toISOString();
  const vaultPayload = await encryptVault(state.vault, state.dek);
  state.envelope = {
    ...state.envelope,
    updatedAt: state.vault.updatedAt,
    vaultPayload
  };
  await saveEnvelope(state.envelope);
  state.saving = false;
  state.lastSavedAt = state.vault.updatedAt;
  state.hasUnpublishedChanges = true;
  scheduleAutoSync();
  updateSaveIndicator();
}

function getSaveIndicatorInfo() {
  if (state.heirLocked) return { text: 'Accesso Eredi · Sola lettura', cls: 'amber' };
  if (state.saving) return { text: 'Cifratura in corso…', cls: '' };
  if (state.syncStatus === 'pending' || state.syncStatus === 'syncing') {
    return { text: 'Salvataggio su GitHub…', cls: 'amber' };
  }
  if (state.syncStatus === 'synced') return { text: 'Sincronizzato su GitHub ✓', cls: 'success' };
  if (state.syncStatus === 'error') return { text: 'Salvato in locale (sync non riuscito)', cls: 'amber' };
  return { text: 'Salvato cifrato in locale', cls: 'success' };
}

function updateSaveIndicator() {
  const el = document.getElementById('save-indicator');
  if (el) {
    const info = getSaveIndicatorInfo();
    el.className = `pill-badge ${info.cls}`.trim();
    el.textContent = info.text;
  }
  const topBtn = document.getElementById('btn-publish-top');
  const sideBtn = document.getElementById('btn-publish-side');
  [topBtn, sideBtn].forEach((btn) => {
    if (!btn) return;
    btn.disabled = state.publishing;
    if (state.publishing) {
      btn.textContent = 'Salvataggio…';
    } else if (state.syncStatus === 'error') {
      btn.textContent = 'Riprova sync GitHub';
      btn.classList.add('btn-accent');
    } else if (state.hasUnpublishedChanges) {
      btn.textContent = '● Salva su GitHub';
    } else {
      btn.textContent = 'Sincronizzato ✓';
      btn.classList.remove('btn-accent');
    }
  });
}

function scheduleAutoSync() {
  const cfg = loadGitHubConfig();
  if (state.heirLocked || !cfg.repo || !cfg.token) {
    state.syncStatus = 'local';
    return;
  }
  state.syncStatus = 'pending';
  updateSaveIndicator();
  if (autoSyncTimer) clearTimeout(autoSyncTimer);
  autoSyncTimer = setTimeout(() => {
    autoSyncTimer = null;
    handlePublishToGitHub(null, true);
  }, 1500);
}

async function handlePublishToGitHub(configOverride = null, isAuto = false) {
  if (!state.envelope || state.heirLocked) return;
  if (state.publishing) {
    publishQueued = true;
    return;
  }
  if (autoSyncTimer) {
    clearTimeout(autoSyncTimer);
    autoSyncTimer = null;
  }

  state.publishing = true;
  state.syncStatus = 'syncing';
  updateSaveIndicator();

  try {
    await publishEnvelopeToGitHub(state.envelope, configOverride);
    state.hasUnpublishedChanges = false;
    state.remoteSynced = true;
    state.syncStatus = 'synced';
    if (!isAuto) {
      showToast('Archivio cifrato pubblicato su GitHub!', 'success');
    }
  } catch (err) {
    state.syncStatus = 'error';
    showToast(err?.message || 'Errore durante la sincronizzazione su GitHub (dati comunque salvati in locale).', 'error');
  } finally {
    state.publishing = false;
    updateSaveIndicator();
    if (publishQueued) {
      publishQueued = false;
      handlePublishToGitHub(null, true);
    }
  }
}

// --- Modal helpers ---
function openModal(html, onBind) {
  modalRoot.innerHTML = `<div class="modal-backdrop" id="modal-backdrop"><div class="modal-card" role="dialog" aria-modal="true">${html}</div></div>`;
  const backdrop = document.getElementById('modal-backdrop');
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeModal();
  });
  modalRoot.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', closeModal);
  });
  if (onBind) onBind(modalRoot);
}

function closeModal() {
  modalRoot.innerHTML = '';
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && modalRoot.innerHTML) closeModal();
});

// --- Boot ---
async function syncRemoteIfNewer(localEnv) {
  const remoteEnv = await fetchRemoteEnvelope();
  if (!remoteEnv || !validateEnvelope(remoteEnv)) {
    return { envelope: localEnv, syncedFromRemote: false };
  }
  const localValid = Boolean(localEnv && validateEnvelope(localEnv));
  const remoteTs = new Date(remoteEnv.updatedAt || 0).getTime();
  const localTs = localValid ? new Date(localEnv.updatedAt || 0).getTime() : 0;

  if (!localValid || remoteTs > localTs) {
    await saveEnvelope(remoteEnv);
    return { envelope: remoteEnv, syncedFromRemote: true };
  }
  return { envelope: localEnv, syncedFromRemote: false };
}

async function init() {
  if (!isCryptoAvailable()) {
    state.screen = 'insecure';
    render();
    return;
  }
  try {
    const localEnv = await loadEnvelope();
    const { envelope, syncedFromRemote } = await syncRemoteIfNewer(localEnv);
    if (envelope && validateEnvelope(envelope)) {
      state.envelope = envelope;
      state.remoteSynced = syncedFromRemote;
      state.screen = 'lock';
    } else {
      state.screen = 'setup';
    }
  } catch (err) {
    console.error(err);
    state.screen = 'setup';
  }
  render();
}

// --- Render Dispatcher ---
function render() {
  if (state.screen === 'insecure') return renderInsecure();
  if (state.screen === 'setup') return renderSetup();
  if (state.screen === 'setup-recovery') return renderSetupRecovery();
  if (state.screen === 'lock') return renderLock();
  if (state.screen === 'main') return renderMain();
}

// --- Schermata Contesto non sicuro ---
function renderInsecure() {
  appEl.innerHTML = `
    <div class="auth-screen">
      <div class="auth-card">
        <div class="brand-mark">E</div>
        <h1>Apri l'app tramite server locale</h1>
        <p class="auth-subtitle">Per motivi di sicurezza del browser, la crittografia locale (Web Crypto API) richiede <code>http://localhost</code> o <code>https://</code> e non funziona aprendo direttamente il file <code>index.html</code>.</p>
        <div class="callout info">
          <strong>Come avviare Eredi in 1 clic:</strong><br>
          Fai doppio clic sul file <code>avvia.bat</code> nella cartella del progetto oppure esegui nel terminale:<br>
          <code>py -m http.server 8080 --bind 127.0.0.1</code><br>
          e apri <code>http://127.0.0.1:8080</code>.
        </div>
      </div>
    </div>
  `;
}

// --- Schermata Setup (Primo Avvio) ---
function renderSetup() {
  appEl.innerHTML = `
    <div class="auth-screen">
      <div class="auth-card">
        <div class="brand-row">
          <div class="brand-mark">E</div>
          <div>
            <h1 style="margin:0;font-size:22px;">Eredi</h1>
            <div style="font-size:13px;color:var(--ink-muted);">Custodia Familiare · 100% Locale e Cifrata</div>
          </div>
        </div>
        <p class="auth-subtitle">
          Crea il tuo archivio personale. Tutti i dati restano esclusivamente su questo dispositivo, cifrati con <strong>AES-256</strong>. Nessun account, nessun server esterno.
        </p>

        <form id="setup-form">
          <div class="field">
            <label for="setup-name">Il tuo nome e cognome (opzionale)</label>
            <input id="setup-name" type="text" placeholder="Es. Mario Rossi" autocomplete="name" />
          </div>
          <div class="field">
            <label for="setup-pw">Scegli una Master Password</label>
            <input id="setup-pw" type="password" required minlength="8" placeholder="Almeno 8 caratteri" autocomplete="new-password" />
            <div class="strength-bar"><div id="pw-strength-fill" class="strength-fill weak" style="width:0%"></div></div>
            <div id="pw-strength-label" class="field-hint">Usa una frase lunga e facile da ricordare per te.</div>
          </div>
          <div class="field">
            <label for="setup-pw2">Conferma Master Password</label>
            <input id="setup-pw2" type="password" required minlength="8" placeholder="Ripeti la password" autocomplete="new-password" />
          </div>
          <div id="setup-error" class="callout error" style="display:none;"></div>
          <button type="submit" class="btn btn-primary btn-full" id="setup-submit">Crea Archivio Cifrato</button>
        </form>

        <div style="margin-top:18px;padding-top:16px;border-top:1px solid var(--border);text-align:center;">
          <button type="button" class="btn btn-ghost btn-sm" id="btn-import-setup">Hai già un backup? Ripristina file .eredi.json</button>
          <input type="file" id="import-file-setup" accept=".json,.eredi.json" style="display:none;" />
        </div>
      </div>
    </div>
  `;

  const pwInput = document.getElementById('setup-pw');
  const fill = document.getElementById('pw-strength-fill');
  const label = document.getElementById('pw-strength-label');

  pwInput.addEventListener('input', () => {
    const res = evaluatePasswordStrength(pwInput.value);
    fill.className = `strength-fill ${res.level}`;
    fill.style.width = `${pwInput.value ? res.percent : 0}%`;
    label.textContent = pwInput.value ? res.label : 'Usa una frase lunga e facile da ricordare per te.';
  });

  document.getElementById('setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('setup-error');
    const name = document.getElementById('setup-name').value;
    const pw = pwInput.value;
    const pw2 = document.getElementById('setup-pw2').value;
    errEl.style.display = 'none';

    if (pw.length < 8) {
      errEl.textContent = 'La Master Password deve avere almeno 8 caratteri.';
      errEl.style.display = 'block';
      return;
    }
    if (pw !== pw2) {
      errEl.textContent = 'Le due password non coincidono.';
      errEl.style.display = 'block';
      return;
    }

    const submitBtn = document.getElementById('setup-submit');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Generazione chiavi cifrate…';

    try {
      const dek = await generateDEK();
      const recoveryKey = generateRecoveryKey();
      const vault = createDefaultVault(name);
      const [wrappedByPassword, wrappedByRecovery, vaultPayload] = await Promise.all([
        wrapDEK(dek, pw),
        wrapDEK(dek, normalizeRecoveryKey(recoveryKey)),
        encryptVault(vault, dek)
      ]);

      const envelope = {
        app: 'eredi-vault',
        version: 1,
        createdAt: vault.createdAt,
        updatedAt: vault.updatedAt,
        wrappedByPassword,
        wrappedByRecovery,
        vaultPayload
      };

      await saveEnvelope(envelope);
      state.envelope = envelope;
      state.dek = dek;
      state.vault = vault;
      state.pendingRecoveryKey = recoveryKey;
      state.lastSavedAt = vault.updatedAt;
      state.screen = 'setup-recovery';
      render();
    } catch (err) {
      console.error(err);
      errEl.textContent = 'Errore durante la creazione dell\'archivio.';
      errEl.style.display = 'block';
      submitBtn.disabled = false;
      submitBtn.textContent = 'Crea Archivio Cifrato';
    }
  });

  bindImportTrigger('btn-import-setup', 'import-file-setup');
}

// --- Schermata Salvataggio Chiave di Recupero ---
function renderSetupRecovery() {
  const key = state.pendingRecoveryKey;
  appEl.innerHTML = `
    <div class="auth-screen">
      <div class="auth-card" style="max-width:540px;">
        <span class="pill-badge amber" style="margin-bottom:10px;">Passaggio fondamentale</span>
        <h1>Salva la tua Chiave di Recupero</h1>
        <p class="auth-subtitle">
          Questa chiave è l'unico modo per aprire l'archivio se dimentichi la Master Password — ed è anche ciò che permetterà ai tuoi familiari di consultarlo in caso di necessità.
        </p>

        <div class="recovery-box" id="recovery-code">${escapeHtml(key)}</div>

        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:18px;">
          <button type="button" class="btn" id="btn-copy-recovery" style="flex:1;">Copia chiave</button>
          <button type="button" class="btn btn-accent" id="btn-print-recovery" style="flex:1;">Stampa Foglio di Emergenza</button>
        </div>

        <label class="checkbox-row" style="margin-bottom:16px;">
          <input type="checkbox" id="chk-saved-recovery" />
          <span>Ho annotato o stampato la Chiave di Recupero in un luogo sicuro.</span>
        </label>

        <button type="button" class="btn btn-primary btn-full" id="btn-enter-vault" disabled>Apri il mio archivio</button>
      </div>
    </div>
  `;

  document.getElementById('btn-copy-recovery').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(key);
      showToast('Chiave di Recupero copiata negli appunti.', 'success');
    } catch {
      showToast('Seleziona e copia manualmente il codice.', 'error');
    }
  });

  document.getElementById('btn-print-recovery').addEventListener('click', () => {
    printArea.innerHTML = buildRecoverySheetHtml(key, state.vault?.profile?.fullName);
    window.print();
  });

  const chk = document.getElementById('chk-saved-recovery');
  const enterBtn = document.getElementById('btn-enter-vault');
  chk.addEventListener('change', () => {
    enterBtn.disabled = !chk.checked;
  });

  enterBtn.addEventListener('click', () => {
    state.pendingRecoveryKey = null;
    state.screen = 'main';
    state.activeSection = 'dashboard';
    resetAutoLock();
    render();
  });
}

// --- Schermata Sblocco ---
function renderLock() {
  const hasHeirPw = Boolean(state.envelope?.wrappedByHeirPassword);
  if (state.unlockMode === 'heir' && !hasHeirPw) {
    state.unlockMode = 'password';
  }
  const isRecovery = state.unlockMode === 'recovery';
  const isHeir = state.unlockMode === 'heir';

  appEl.innerHTML = `
    <div class="auth-screen">
      <div class="auth-card">
        <div class="brand-row">
          <div class="brand-mark">E</div>
          <div>
            <h1 style="margin:0;font-size:22px;">Eredi</h1>
            <div style="font-size:13px;color:var(--ink-muted);">Archivio familiare cifrato</div>
          </div>
        </div>

        ${state.remoteSynced ? `<div style="margin-bottom:14px;"><span class="pill-badge success">Sincronizzato con GitHub</span></div>` : ''}

        <div class="tabs" style="width:100%;">
          <button type="button" class="tab-btn ${!isRecovery && !isHeir ? 'active' : ''}" id="tab-pw" style="flex:1;">Titolare</button>
          ${hasHeirPw ? `<button type="button" class="tab-btn ${isHeir ? 'active' : ''}" id="tab-heir" style="flex:1;">Accesso Eredi</button>` : ''}
          <button type="button" class="tab-btn ${isRecovery ? 'active' : ''}" id="tab-rec" style="flex:1;">Recupero</button>
        </div>

        <form id="unlock-form">
          ${isRecovery ? `
            <div class="field">
              <label for="unlock-secret">Chiave di Recupero</label>
              <input id="unlock-secret" type="text" required placeholder="EREDI-XXXX-XXXX-XXXX-XXXX-XXXX" autocomplete="off" style="font-family:var(--font-mono);" />
              <div class="field-hint">Puoi inserirla con o senza trattini. Apre l'archivio in Vista Erede.</div>
            </div>
          ` : isHeir ? `
            <div class="field">
              <label for="unlock-secret">Password Eredi (Sola lettura)</label>
              <input id="unlock-secret" type="password" required placeholder="Inserisci la password di sola lettura" autocomplete="current-password" />
              <div class="field-hint">Consente di leggere tutte le informazioni e stampare il Fascicolo PDF senza poter modificare nulla.</div>
            </div>
          ` : `
            <div class="field">
              <label for="unlock-secret">Master Password (Titolare)</label>
              <input id="unlock-secret" type="password" required placeholder="Inserisci la tua Master Password" autocomplete="current-password" />
            </div>
          `}
          <div id="unlock-error" class="callout error" style="display:none;"></div>
          <button type="submit" class="btn btn-primary btn-full" id="unlock-submit">
            ${isHeir ? 'Apri in Sola Lettura' : 'Sblocca Archivio'}
          </button>
        </form>

        <div style="margin-top:18px;padding-top:16px;border-top:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            <button type="button" class="btn btn-ghost btn-sm" id="btn-sync-lock">Aggiorna online</button>
            <button type="button" class="btn btn-ghost btn-sm" id="btn-import-lock">Importa file</button>
            <input type="file" id="import-file-lock" accept=".json,.eredi.json" style="display:none;" />
          </div>
          <span style="font-size:12px;color:var(--ink-muted);">Aggiornato: ${escapeHtml(formatDateIT(state.envelope?.updatedAt))}</span>
        </div>
      </div>
    </div>
  `;

  document.getElementById('tab-pw').addEventListener('click', () => {
    state.unlockMode = 'password';
    render();
  });
  document.getElementById('tab-heir')?.addEventListener('click', () => {
    state.unlockMode = 'heir';
    render();
  });
  document.getElementById('tab-rec').addEventListener('click', () => {
    state.unlockMode = 'recovery';
    render();
  });

  document.getElementById('btn-sync-lock').addEventListener('click', async () => {
    const btn = document.getElementById('btn-sync-lock');
    btn.disabled = true;
    btn.textContent = 'Verifica…';
    try {
      const { envelope, syncedFromRemote } = await syncRemoteIfNewer(state.envelope);
      if (syncedFromRemote && envelope) {
        state.envelope = envelope;
        state.remoteSynced = true;
        render();
        showToast('Archivio aggiornato dalla versione online.', 'success');
      } else {
        showToast('Hai già l\'ultima versione disponibile.');
        btn.disabled = false;
        btn.textContent = 'Aggiorna online';
      }
    } catch {
      showToast('Impossibile contattare il server online.', 'error');
      btn.disabled = false;
      btn.textContent = 'Aggiorna online';
    }
  });

  const input = document.getElementById('unlock-secret');
  input.focus();

  document.getElementById('unlock-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('unlock-error');
    const submitBtn = document.getElementById('unlock-submit');
    errEl.style.display = 'none';
    submitBtn.disabled = true;
    submitBtn.textContent = 'Decifratura in corso…';

    try {
      const secret = isRecovery ? normalizeRecoveryKey(input.value) : input.value;
      const wrapped = isRecovery
        ? state.envelope.wrappedByRecovery
        : isHeir
          ? state.envelope.wrappedByHeirPassword
          : state.envelope.wrappedByPassword;
      const dek = await unwrapDEK(wrapped, secret);
      const vault = await decryptVault(state.envelope.vaultPayload, dek);

      state.dek = dek;
      state.vault = vault;
      state.unlockedViaRecovery = isRecovery;
      state.heirLocked = isHeir;
      state.heirMode = isHeir || isRecovery;
      state.lastSavedAt = state.envelope.updatedAt;
      state.screen = 'main';
      state.activeSection = 'dashboard';
      resetAutoLock();
      render();
      if (isHeir) {
        showToast('Benvenuto nella Vista Erede (sola lettura).', 'success');
      } else if (isRecovery) {
        showToast('Archivio aperto con Chiave di Recupero in Vista Erede.', 'success');
      }
    } catch {
      errEl.textContent = isRecovery
        ? 'Chiave di Recupero non valida. Controlla i caratteri inseriti.'
        : isHeir
          ? 'Password Eredi non valida.'
          : 'Master Password errata.';
      errEl.style.display = 'block';
      submitBtn.disabled = false;
      submitBtn.textContent = isHeir ? 'Apri in Sola Lettura' : 'Sblocca Archivio';
    }
  });

  bindImportTrigger('btn-import-lock', 'import-file-lock');
}

function bindImportTrigger(btnId, inputId) {
  const btn = document.getElementById(btnId);
  const input = document.getElementById(inputId);
  if (!btn || !input) return;
  btn.addEventListener('click', () => input.click());
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!validateEnvelope(parsed)) {
        showToast('File di backup non valido o corrotto.', 'error');
        return;
      }
      await saveEnvelope(parsed);
      state.envelope = parsed;
      state.dek = null;
      state.vault = null;
      state.screen = 'lock';
      state.unlockMode = 'password';
      render();
      showToast('Backup cifrato importato. Sbloccalo con la Master Password o Chiave di Recupero.', 'success');
    } catch {
      showToast('Impossibile leggere il file selezionato.', 'error');
    } finally {
      input.value = '';
    }
  });
}

// --- Shell Principale ---
function getNavItems() {
  const v = state.vault;
  const items = [
    { id: 'dashboard', icon: '◈', label: 'Panoramica', count: null },
    { id: 'primi7', icon: '✓', label: 'Primi 7 Giorni & Rubrica', count: (v.contacts || []).length },
    { id: 'patrimonio', icon: '⌂', label: 'Patrimonio & Documenti', count: (v.assets || []).length },
    { id: 'digitale', icon: '⌘', label: 'Eredità Digitale', count: (v.digital || []).length },
    { id: 'volonta', icon: '✎', label: 'Volontà & Lettere', count: (v.letters || []).length }
  ];
  if (v.settings?.enableBusiness) {
    items.push({ id: 'attivita', icon: '▣', label: 'Partita IVA / Attività', count: null });
  }
  if (!state.heirMode) {
    items.push({ id: 'impostazioni', icon: '⚙', label: 'Impostazioni & Sicurezza', count: null });
  }
  return items;
}

function renderMain() {
  const navItems = getNavItems();
  if (!navItems.some((n) => n.id === state.activeSection)) {
    state.activeSection = 'dashboard';
  }

  const ownerName = state.vault.profile?.fullName || 'Archivio personale';
  const ghCfg = loadGitHubConfig();
  const ghReady = Boolean(!state.heirLocked && ghCfg.repo && ghCfg.token);
  const saveInfo = getSaveIndicatorInfo();

  const navHtml = navItems.map((item) => `
    <button type="button" class="nav-item ${state.activeSection === item.id ? 'active' : ''}" data-nav="${item.id}">
      <span class="nav-item-left">
        <span class="nav-icon">${item.icon}</span>
        <span>${escapeHtml(item.label)}</span>
      </span>
      ${item.count !== null ? `<span class="nav-count">${item.count}</span>` : ''}
    </button>
  `).join('');

  appEl.innerHTML = `
    <div class="shell">
      <aside class="sidebar">
        <div class="sidebar-brand">
          <div class="brand-mark">E</div>
          <div>
            <div class="sidebar-brand-title">Eredi</div>
            <div class="sidebar-brand-sub">${escapeHtml(ownerName)}</div>
          </div>
        </div>
        <nav class="nav-list">${navHtml}</nav>
        <div class="sidebar-footer">
          ${ghReady ? `
            <button type="button" class="btn ${state.syncStatus === 'error' || state.hasUnpublishedChanges ? 'btn-accent' : ''} btn-sm btn-full" id="btn-publish-side" ${state.publishing ? 'disabled' : ''}>
              ${state.publishing ? 'Salvataggio…' : (state.syncStatus === 'error' ? 'Riprova sync GitHub' : (state.hasUnpublishedChanges ? '● Salva su GitHub' : 'Sincronizzato ✓'))}
            </button>
          ` : ''}
          <button type="button" class="btn btn-primary btn-sm btn-full" id="btn-print-side">Stampa Fascicolo PDF</button>
          ${!state.heirLocked ? `<button type="button" class="btn btn-sm btn-full" id="btn-backup-side">Scarica Backup Cifrato</button>` : ''}
        </div>
      </aside>

      <div class="main-col">
        <header class="topbar">
          <div class="topbar-left">
            <span class="pill-badge ${saveInfo.cls}" id="save-indicator">
              ${escapeHtml(saveInfo.text)}
            </span>
          </div>
          <div class="topbar-actions">
            ${ghReady ? `
              <button type="button" class="btn btn-sm ${state.syncStatus === 'error' || state.hasUnpublishedChanges ? 'btn-accent' : ''}" id="btn-publish-top" ${state.publishing ? 'disabled' : ''}>
                ${state.publishing ? 'Salvataggio…' : (state.syncStatus === 'error' ? 'Riprova sync GitHub' : (state.hasUnpublishedChanges ? '● Salva su GitHub' : 'Sincronizzato ✓'))}
              </button>
            ` : ''}
            ${!state.heirLocked ? `
              <button type="button" class="btn btn-sm ${state.heirMode ? 'btn-accent' : ''}" id="btn-heir-mode">
                ${state.heirMode ? 'Esci da Vista Erede' : 'Vista Erede (Sola lettura)'}
              </button>
            ` : ''}
            <button type="button" class="btn btn-sm" id="btn-print-top">Fascicolo PDF</button>
            <button type="button" class="btn btn-sm btn-danger" id="btn-lock">Blocca</button>
          </div>
        </header>

        <nav class="mobile-nav">${navHtml}</nav>

        ${state.heirMode ? `
          <div class="heir-banner">
            <div>
              ${state.heirLocked
                ? '<strong>Accesso Eredi (Sola Lettura):</strong> stai consultando l\'archivio familiare in modalità protetta. Puoi leggere tutte le sezioni e stampare il Fascicolo PDF.'
                : '<strong>Modalità Vista Erede (Sola Lettura):</strong> tutte le modifiche sono disabilitate per consultare il fascicolo con calma e sicurezza.'}
            </div>
            ${!state.heirLocked ? `<button type="button" class="btn btn-sm" id="btn-exit-heir">Torna alla modifica</button>` : ''}
          </div>
        ` : ''}

        ${state.unlockedViaRecovery && !state.heirMode && !state.heirLocked ? `
          <div class="heir-banner" style="background:var(--primary-soft);border-color:#C7DCD7;color:#1A3E38;">
            <div>Hai aperto l'archivio con la <strong>Chiave di Recupero</strong>. Se hai dimenticato la Master Password, puoi impostarne una nuova in Impostazioni.</div>
            <button type="button" class="btn btn-sm btn-primary" id="btn-goto-settings">Imposta nuova password</button>
          </div>
        ` : ''}

        <main class="content" id="section-content"></main>
      </div>
    </div>
  `;

  appEl.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeSection = btn.dataset.nav;
      state.searchQuery = '';
      state.categoryFilter = 'all';
      render();
    });
  });

  document.getElementById('btn-lock').addEventListener('click', () => lockVault());
  document.getElementById('btn-print-top').addEventListener('click', openPrintModal);
  document.getElementById('btn-print-side').addEventListener('click', openPrintModal);
  document.getElementById('btn-publish-top')?.addEventListener('click', () => handlePublishToGitHub());
  document.getElementById('btn-publish-side')?.addEventListener('click', () => handlePublishToGitHub());
  document.getElementById('btn-backup-side')?.addEventListener('click', () => {
    downloadEncryptedBackup(state.envelope);
    showToast('Backup cifrato (.eredi.json) scaricato.', 'success');
  });

  document.getElementById('btn-heir-mode')?.addEventListener('click', () => {
    state.heirMode = !state.heirMode;
    render();
  });

  document.getElementById('btn-exit-heir')?.addEventListener('click', () => {
    state.heirMode = false;
    render();
  });

  document.getElementById('btn-goto-settings')?.addEventListener('click', () => {
    state.activeSection = 'impostazioni';
    render();
  });

  const contentEl = document.getElementById('section-content');
  if (state.activeSection === 'dashboard') renderDashboard(contentEl);
  else if (state.activeSection === 'primi7') renderPrimi7(contentEl);
  else if (state.activeSection === 'patrimonio') renderAssets(contentEl);
  else if (state.activeSection === 'digitale') renderDigital(contentEl);
  else if (state.activeSection === 'volonta') renderVolonta(contentEl);
  else if (state.activeSection === 'attivita') renderBusiness(contentEl);
  else if (state.activeSection === 'impostazioni') renderSettings(contentEl);
}

// --- 1. Dashboard ---
function renderDashboard(el) {
  const { total, sections } = calculateCompletion(state.vault);
  const lastRev = state.vault.profile?.lastReviewedAt || state.vault.updatedAt;
  const daysSinceReview = Math.floor((Date.now() - new Date(lastRev).getTime()) / (1000 * 60 * 60 * 24));
  const needsReview = daysSinceReview >= 180;

  el.innerHTML = `
    <div class="section-header">
      <div>
        <h1>Panoramica</h1>
        <p class="section-desc">
          ${state.heirMode
            ? escapeHtml(state.vault.profile?.emergencyNote || 'Questo fascicolo raccoglie le informazioni essenziali per orientarti con calma.')
            : 'Costruisci il tuo fascicolo con calma, un passo alla volta. Tutto viene salvato e cifrato automaticamente sul tuo dispositivo.'}
        </p>
      </div>
    </div>

    ${needsReview && !state.heirMode ? `
      <div class="callout warn" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
        <div><strong>Promemoria semestrale:</strong> sono passati ${daysSinceReview} giorni dall'ultima revisione. Controlla se hai cambiato banca, polizze o password.</div>
        <button type="button" class="btn btn-sm btn-accent" id="btn-mark-reviewed">Segna come revisionato oggi</button>
      </div>
    ` : ''}

    <div class="card">
      <div class="score-hero">
        <div class="score-ring" style="--pct:${total}">
          <div class="score-ring-inner">${total}%</div>
        </div>
        <div style="flex:1;min-width:220px;">
          <h2 style="margin-bottom:4px;">Indice di preparazione</h2>
          <p style="color:var(--ink-muted);font-size:14px;margin-bottom:10px;">
            Ultima modifica: <strong>${escapeHtml(formatDateIT(state.vault.updatedAt))}</strong> ·
            Ultima revisione: <strong>${escapeHtml(formatDateIT(lastRev))}</strong>
          </p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-primary btn-sm" id="dash-print">Stampa / Salva Fascicolo PDF</button>
            ${!state.heirLocked ? `<button type="button" class="btn btn-sm" id="dash-backup">Esporta Backup Cifrato</button>` : ''}
            ${!state.heirMode ? `<button type="button" class="btn btn-ghost btn-sm" id="dash-review">Conferma revisione oggi</button>` : ''}
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h3 style="margin:0;">Stato delle sezioni</h3>
      </div>
      ${sections.map((s) => `
        <div class="progress-row" data-jump="${s.id}">
          <div style="flex:1;">
            <div style="display:flex;justify-content:space-between;gap:8px;">
              <strong class="progress-title">${escapeHtml(s.label)}</strong>
              <span style="font-size:13px;color:var(--ink-muted);">${s.score}%</span>
            </div>
            <div style="font-size:13px;color:var(--ink-muted);">${escapeHtml(s.detail)}</div>
            <div class="progress-bar"><div class="progress-bar-fill" style="width:${s.score}%"></div></div>
          </div>
        </div>
      `).join('')}
    </div>
  `;

  el.querySelectorAll('[data-jump]').forEach((row) => {
    row.addEventListener('click', () => {
      state.activeSection = row.dataset.jump;
      render();
    });
  });

  document.getElementById('dash-print')?.addEventListener('click', openPrintModal);
  document.getElementById('dash-backup')?.addEventListener('click', () => {
    downloadEncryptedBackup(state.envelope);
    showToast('Backup cifrato (.eredi.json) scaricato.', 'success');
  });

  const markReviewed = async () => {
    state.vault.profile.lastReviewedAt = new Date().toISOString();
    await persistVault();
    render();
    showToast('Data di revisione aggiornata ad oggi.', 'success');
  };
  document.getElementById('btn-mark-reviewed')?.addEventListener('click', markReviewed);
  document.getElementById('dash-review')?.addEventListener('click', markReviewed);
}

// --- 2. Primi 7 Giorni & Rubrica ---
function renderPrimi7(el) {
  const isContacts = state.primi7Tab === 'contacts';
  const contacts = state.vault.contacts || [];
  const checklist = state.vault.checklist || [];

  el.innerHTML = `
    <div class="section-header">
      <div>
        <h1>Primi 7 Giorni & Rubrica</h1>
        <p class="section-desc">Cosa fare nell'immediato secondo la prassi italiana e chi contattare per primo (persona di fiducia, notaio, commercialista, assicuratore).</p>
      </div>
      ${!state.heirMode ? `
        <button type="button" class="btn btn-primary" id="btn-add-primi7">
          ${isContacts ? '+ Aggiungi contatto' : '+ Aggiungi voce checklist'}
        </button>
      ` : ''}
    </div>

    <div class="tabs">
      <button type="button" class="tab-btn ${!isContacts ? 'active' : ''}" id="tab-checklist">Checklist Operativa (${checklist.length})</button>
      <button type="button" class="tab-btn ${isContacts ? 'active' : ''}" id="tab-contacts">Rubrica d'Emergenza (${contacts.length})</button>
    </div>

    <div id="primi7-body"></div>
  `;

  document.getElementById('tab-checklist').addEventListener('click', () => {
    state.primi7Tab = 'checklist';
    render();
  });
  document.getElementById('tab-contacts').addEventListener('click', () => {
    state.primi7Tab = 'contacts';
    render();
  });

  document.getElementById('btn-add-primi7')?.addEventListener('click', () => {
    if (isContacts) openContactModal();
    else openChecklistModal();
  });

  const body = document.getElementById('primi7-body');
  if (!isContacts) {
    body.innerHTML = CHECKLIST_PHASES.map((phase) => {
      const items = checklist.filter((i) => i.phase === phase.id);
      if (items.length === 0) return '';
      return `
        <div class="checklist-group">
          <h3>${escapeHtml(phase.label)}</h3>
          ${items.map((item) => `
            <div class="check-item ${item.done ? 'done' : ''}">
              <input type="checkbox" ${item.done ? 'checked' : ''} data-toggle-check="${item.id}" ${state.heirMode ? '' : ''} />
              <div class="check-body">
                <div class="check-title">${escapeHtml(item.title)}</div>
                ${item.note ? `<div class="check-note">${escapeHtml(item.note)}</div>` : ''}
              </div>
              ${!state.heirMode ? `
                <button type="button" class="btn btn-ghost btn-sm" data-del-check="${item.id}" title="Elimina">✕</button>
              ` : ''}
            </div>
          `).join('')}
        </div>
      `;
    }).join('');

    body.querySelectorAll('[data-toggle-check]').forEach((chk) => {
      chk.addEventListener('change', async () => {
        const item = state.vault.checklist.find((i) => i.id === chk.dataset.toggleCheck);
        if (!item) return;
        item.done = chk.checked;
        if (!state.heirMode) await persistVault();
        render();
      });
    });

    body.querySelectorAll('[data-del-check]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.vault.checklist = state.vault.checklist.filter((i) => i.id !== btn.dataset.delCheck);
        await persistVault();
        render();
      });
    });
  } else {
    if (contacts.length === 0) {
      body.innerHTML = `
        <div class="empty-state">
          <h3>Nessun contatto in rubrica</h3>
          <p>Inizia aggiungendo la tua persona di fiducia, il medico di base, il commercialista o l'assicuratore.</p>
          ${!state.heirMode ? `<button type="button" class="btn btn-primary" id="btn-empty-contact">+ Aggiungi primo contatto</button>` : ''}
        </div>
      `;
      document.getElementById('btn-empty-contact')?.addEventListener('click', () => openContactModal());
      return;
    }

    body.innerHTML = `<div class="item-list">${contacts.map((c) => `
      <div class="item-card">
        <div class="item-card-top">
          <div>
            <span class="pill-badge">${escapeHtml(c.role)}</span>
            <div class="item-title">${escapeHtml(c.name)}</div>
          </div>
          ${!state.heirMode ? `
            <div class="item-actions">
              <button type="button" class="btn btn-sm" data-edit-contact="${c.id}">Modifica</button>
              <button type="button" class="btn btn-sm btn-danger" data-del-contact="${c.id}">Elimina</button>
            </div>
          ` : ''}
        </div>
        <div class="item-meta">
          ${c.phone ? `<div><span class="meta-label">Telefono</span>${escapeHtml(c.phone)}</div>` : ''}
          ${c.email ? `<div><span class="meta-label">Email</span>${escapeHtml(c.email)}</div>` : ''}
          ${c.notes ? `<div><span class="meta-label">Note</span>${escapeHtml(c.notes)}</div>` : ''}
        </div>
      </div>
    `).join('')}</div>`;

    body.querySelectorAll('[data-edit-contact]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const c = state.vault.contacts.find((x) => x.id === btn.dataset.editContact);
        if (c) openContactModal(c);
      });
    });
    body.querySelectorAll('[data-del-contact]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Eliminare questo contatto dalla rubrica?')) return;
        state.vault.contacts = state.vault.contacts.filter((x) => x.id !== btn.dataset.delContact);
        await persistVault();
        render();
        showToast('Contatto eliminato.');
      });
    });
  }
}

function openChecklistModal() {
  openModal(`
    <div class="modal-header">
      <h2>Nuova voce checklist</h2>
      <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
    </div>
    <form id="modal-form">
      <div class="field">
        <label for="f-phase">Tempistica</label>
        <select id="f-phase">
          ${CHECKLIST_PHASES.map((p) => `<option value="${p.id}">${escapeHtml(p.label)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label for="f-title">Attività da svolgere *</label>
        <input id="f-title" type="text" required placeholder="Es. Avvisare il proprietario di casa / condominio" />
      </div>
      <div class="field">
        <label for="f-note">Dettagli o istruzioni</label>
        <textarea id="f-note" placeholder="Indicazioni pratiche per chi dovrà occuparsene"></textarea>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn" data-close-modal>Annulla</button>
        <button type="submit" class="btn btn-primary">Salva</button>
      </div>
    </form>
  `, (root) => {
    root.querySelector('#modal-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      state.vault.checklist.push({
        id: createId(),
        phase: root.querySelector('#f-phase').value,
        title: root.querySelector('#f-title').value.trim(),
        note: root.querySelector('#f-note').value.trim(),
        done: false
      });
      await persistVault();
      closeModal();
      render();
      showToast('Voce aggiunta alla checklist.', 'success');
    });
  });
}

function openContactModal(existing = null) {
  openModal(`
    <div class="modal-header">
      <h2>${existing ? 'Modifica contatto' : 'Nuovo contatto d\'emergenza'}</h2>
      <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
    </div>
    <form id="modal-form">
      <div class="field">
        <label for="f-role">Ruolo</label>
        <select id="f-role">
          ${CONTACT_ROLES.map((r) => `<option value="${escapeHtml(r)}" ${existing?.role === r ? 'selected' : ''}>${escapeHtml(r)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label for="f-name">Nome e Cognome / Studio *</label>
        <input id="f-name" type="text" required value="${escapeHtml(existing?.name || '')}" placeholder="Es. Dott. Luca Bianchi" />
      </div>
      <div class="grid-2">
        <div class="field">
          <label for="f-phone">Telefono</label>
          <input id="f-phone" type="tel" value="${escapeHtml(existing?.phone || '')}" placeholder="+39 ..." />
        </div>
        <div class="field">
          <label for="f-email">Email</label>
          <input id="f-email" type="email" value="${escapeHtml(existing?.email || '')}" placeholder="nome@esempio.it" />
        </div>
      </div>
      <div class="field">
        <label for="f-notes">Note / Indirizzo studio</label>
        <textarea id="f-notes" placeholder="Es. Ha copia delle chiavi di casa / Gestisce la polizza vita">${escapeHtml(existing?.notes || '')}</textarea>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn" data-close-modal>Annulla</button>
        <button type="submit" class="btn btn-primary">Salva contatto</button>
      </div>
    </form>
  `, (root) => {
    root.querySelector('#modal-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const entry = {
        id: existing?.id || createId(),
        role: root.querySelector('#f-role').value,
        name: root.querySelector('#f-name').value.trim(),
        phone: root.querySelector('#f-phone').value.trim(),
        email: root.querySelector('#f-email').value.trim(),
        notes: root.querySelector('#f-notes').value.trim()
      };
      if (existing) {
        const idx = state.vault.contacts.findIndex((x) => x.id === existing.id);
        if (idx >= 0) state.vault.contacts[idx] = entry;
      } else {
        state.vault.contacts.push(entry);
      }
      await persistVault();
      closeModal();
      render();
      showToast('Contatto salvato.', 'success');
    });
  });
}

// --- 3. Patrimonio & Documenti ---
const MAX_ATTACHMENT_BYTES = 3 * 1024 * 1024; // 3 MB per singolo file
const MAX_TOTAL_ATTACHMENTS_BYTES = 15 * 1024 * 1024; // 15 MB totali nell'archivio

function formatBytes(bytes) {
  const b = Number(bytes || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${Math.round(b / 1024)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

function getTotalAttachmentsBytes(excludeAssetId = null) {
  return (state.vault?.assets || []).reduce((sum, a) => {
    if (excludeAssetId && a.id === excludeAssetId) return sum;
    return sum + (a.attachments || []).reduce((s, att) => s + Number(att.size || 0), 0);
  }, 0);
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('Errore lettura file'));
    reader.readAsDataURL(file);
  });
}

function openAttachment(att, forceDownload = false) {
  try {
    const binary = atob(att.dataBase64 || '');
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const blob = new Blob([bytes], { type: att.type || 'application/pdf' });
    const url = URL.createObjectURL(blob);

    if (forceDownload) {
      const a = document.createElement('a');
      a.href = url;
      a.download = att.name || 'documento.pdf';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } else {
      const win = window.open(url, '_blank', 'noopener');
      if (!win) {
        const a = document.createElement('a');
        a.href = url;
        a.download = att.name || 'documento.pdf';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }
    }
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch {
    showToast('Impossibile aprire il documento allegato.', 'error');
  }
}

function getAssetCategories() {
  if (!Array.isArray(state.vault.assetCategories) || state.vault.assetCategories.length === 0) {
    state.vault.assetCategories = [...ASSET_CATEGORIES];
  }
  return state.vault.assetCategories;
}

function renderAssets(el) {
  const categories = getAssetCategories();
  if (state.categoryFilter !== 'all' && !categories.includes(state.categoryFilter)) {
    state.categoryFilter = 'all';
  }
  const q = state.searchQuery.toLowerCase();
  const cat = state.categoryFilter;
  const totalAttBytes = getTotalAttachmentsBytes();
  const filtered = (state.vault.assets || []).filter((a) => {
    const matchCat = cat === 'all' || a.category === cat;
    const attNames = (a.attachments || []).map((x) => x.name).join(' ');
    const hay = `${a.title} ${a.institution} ${a.reference} ${a.location} ${a.notes} ${attNames}`.toLowerCase();
    return matchCat && (!q || hay.includes(q));
  });

  el.innerHTML = `
    <div class="section-header">
      <div>
        <h1>Patrimonio & Documenti</h1>
        <p class="section-desc">Conti, investimenti, immobili, polizze, veicoli e documenti importanti — indicando sempre <strong>dove si trova l'originale</strong> o allegando direttamente il PDF cifrato.</p>
      </div>
      ${!state.heirMode ? `
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn" id="btn-manage-asset-cats">Gestisci categorie</button>
          <button type="button" class="btn btn-primary" id="btn-add-asset">+ Aggiungi elemento</button>
        </div>
      ` : ''}
    </div>

    <div class="toolbar">
      <input type="search" id="search-input" placeholder="Cerca banca, polizza, immobile, PDF…" value="${escapeHtml(state.searchQuery)}" />
      <select id="cat-filter">
        <option value="all">Tutte le categorie</option>
        ${categories.map((c) => `<option value="${escapeHtml(c)}" ${cat === c ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
      </select>
      ${totalAttBytes > 0 ? `<span class="pill-badge" title="Spazio usato dagli allegati cifrati">Allegati: ${formatBytes(totalAttBytes)} / 15 MB</span>` : ''}
    </div>

    ${filtered.length === 0 ? `
      <div class="empty-state">
        <h3>${(state.vault.assets || []).length === 0 ? 'Nessun bene o documento registrato' : 'Nessun risultato trovato'}</h3>
        <p>Inserisci conti correnti, polizze assicurative, atti di proprietà o cassette di sicurezza indicando dove si trovano gli originali o allegando il PDF.</p>
        ${!state.heirMode && (state.vault.assets || []).length === 0 ? `<button type="button" class="btn btn-primary" id="btn-empty-asset">+ Aggiungi il primo elemento</button>` : ''}
      </div>
    ` : `
      <div class="item-list">
        ${filtered.map((a) => `
          <div class="item-card">
            <div class="item-card-top">
              <div>
                <span class="pill-badge">${escapeHtml(a.category)}</span>
                <div class="item-title">${escapeHtml(a.title)}</div>
                ${a.institution ? `<div style="font-size:13.5px;color:var(--ink-muted);">${escapeHtml(a.institution)}</div>` : ''}
              </div>
              ${!state.heirMode ? `
                <div class="item-actions">
                  <button type="button" class="btn btn-sm" data-edit-asset="${a.id}">Modifica</button>
                  <button type="button" class="btn btn-sm btn-danger" data-del-asset="${a.id}">Elimina</button>
                </div>
              ` : ''}
            </div>
            <div class="item-meta">
              ${a.reference ? `<div><span class="meta-label">Riferimento / N. Polizza / IBAN</span>${escapeHtml(a.reference)}</div>` : ''}
              <div><span class="meta-label">Dove si trova l'originale</span><strong>${escapeHtml(a.location || 'Non indicato')}</strong></div>
              ${a.notes ? `<div><span class="meta-label">Note</span>${escapeHtml(a.notes)}</div>` : ''}
            </div>
            ${(a.attachments || []).length > 0 ? `
              <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border);">
                <span class="meta-label" style="margin-bottom:6px;">Documenti allegati (cifrati)</span>
                <div style="display:flex;flex-direction:column;gap:6px;">
                  ${a.attachments.map((att) => `
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;background:var(--surface-alt);border-radius:8px;flex-wrap:wrap;">
                      <div style="font-size:13.5px;min-width:0;word-break:break-word;">
                        <strong>📄 ${escapeHtml(att.name)}</strong>
                        <span style="font-size:12px;color:var(--ink-muted);margin-left:6px;">(${formatBytes(att.size)})</span>
                      </div>
                      <div style="display:flex;gap:6px;flex-shrink:0;">
                        <button type="button" class="btn btn-sm" data-open-att="${a.id}::${att.id}">Apri</button>
                        <button type="button" class="btn btn-sm btn-ghost" data-dl-att="${a.id}::${att.id}">Scarica</button>
                      </div>
                    </div>
                  `).join('')}
                </div>
              </div>
            ` : ''}
          </div>
        `).join('')}
      </div>
    `}
  `;

  document.getElementById('btn-manage-asset-cats')?.addEventListener('click', () => openManageAssetCategoriesModal());
  document.getElementById('btn-add-asset')?.addEventListener('click', () => openAssetModal());
  document.getElementById('btn-empty-asset')?.addEventListener('click', () => openAssetModal());
  document.getElementById('search-input').addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderAssets(el);
    const inp = document.getElementById('search-input');
    inp.focus();
    inp.setSelectionRange(inp.value.length, inp.value.length);
  });
  document.getElementById('cat-filter').addEventListener('change', (e) => {
    state.categoryFilter = e.target.value;
    renderAssets(el);
  });

  el.querySelectorAll('[data-open-att]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [assetId, attId] = btn.dataset.openAtt.split('::');
      const asset = (state.vault.assets || []).find((x) => x.id === assetId);
      const att = (asset?.attachments || []).find((x) => x.id === attId);
      if (att) openAttachment(att, false);
    });
  });

  el.querySelectorAll('[data-dl-att]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [assetId, attId] = btn.dataset.dlAtt.split('::');
      const asset = (state.vault.assets || []).find((x) => x.id === assetId);
      const att = (asset?.attachments || []).find((x) => x.id === attId);
      if (att) openAttachment(att, true);
    });
  });

  el.querySelectorAll('[data-edit-asset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const a = state.vault.assets.find((x) => x.id === btn.dataset.editAsset);
      if (a) openAssetModal(a);
    });
  });
  el.querySelectorAll('[data-del-asset]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Eliminare questo elemento?')) return;
      state.vault.assets = state.vault.assets.filter((x) => x.id !== btn.dataset.delAsset);
      await persistVault();
      render();
      showToast('Elemento eliminato.');
    });
  });
}

function openManageAssetCategoriesModal() {
  const categories = getAssetCategories();
  const assets = state.vault.assets || [];

  const rowsHtml = categories.map((cat, idx) => {
    const count = assets.filter((a) => a.category === cat).length;
    return `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 0;border-bottom:1px solid var(--border);">
        <div style="min-width:0;flex:1;">
          <strong style="word-break:break-word;">${escapeHtml(cat)}</strong>
          <div style="font-size:12px;color:var(--ink-muted);">${count} element${count === 1 ? 'o' : 'i'}</div>
        </div>
        <div style="display:flex;gap:6px;flex-shrink:0;">
          <button type="button" class="btn btn-sm" data-rename-cat="${idx}">Rinomina</button>
          <button type="button" class="btn btn-sm btn-danger" data-delete-cat="${idx}" ${categories.length <= 1 ? 'disabled title="Deve restare almeno una categoria"' : ''}>Elimina</button>
        </div>
      </div>
    `;
  }).join('');

  openModal(`
    <div class="modal-header">
      <h2>Categorie Patrimonio & Documenti</h2>
      <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
    </div>
    <p style="font-size:13.5px;color:var(--ink-muted);">
      Aggiungi nuove categorie, rinomina quelle esistenti (gli elementi già inseriti si aggiornano in automatico) oppure elimina quelle che non ti servono.
    </p>
    <form id="add-cat-form" style="display:flex;gap:8px;margin-bottom:14px;">
      <input id="new-cat-name" type="text" required placeholder="Es. Oggetti di valore / Titoli / Pensione integrativa" style="flex:1;" />
      <button type="submit" class="btn btn-primary btn-sm">+ Aggiungi</button>
    </form>
    <div style="max-height:46vh;overflow-y:auto;">${rowsHtml}</div>
    <div class="modal-footer">
      <button type="button" class="btn btn-primary" data-close-modal>Chiudi</button>
    </div>
  `, (root) => {
    root.querySelector('#add-cat-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = root.querySelector('#new-cat-name');
      const name = input.value.trim();
      if (!name) return;
      const cats = getAssetCategories();
      if (cats.some((c) => c.toLowerCase() === name.toLowerCase())) {
        showToast('Esiste già una categoria con questo nome.', 'error');
        return;
      }
      cats.push(name);
      await persistVault();
      render();
      openManageAssetCategoriesModal();
      showToast(`Categoria "${name}" aggiunta.`, 'success');
    });

    root.querySelectorAll('[data-rename-cat]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.dataset.renameCat);
        const cats = getAssetCategories();
        const oldName = cats[idx];
        const next = prompt('Nuovo nome per la categoria:', oldName);
        if (next === null) return;
        const newName = next.trim();
        if (!newName || newName === oldName) return;
        if (cats.some((c, i) => i !== idx && c.toLowerCase() === newName.toLowerCase())) {
          showToast('Esiste già una categoria con questo nome.', 'error');
          return;
        }
        cats[idx] = newName;
        for (const a of state.vault.assets || []) {
          if (a.category === oldName) a.category = newName;
        }
        if (state.categoryFilter === oldName) state.categoryFilter = newName;
        await persistVault();
        render();
        openManageAssetCategoriesModal();
        showToast(`Categoria rinominata in "${newName}".`, 'success');
      });
    });

    root.querySelectorAll('[data-delete-cat]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.dataset.deleteCat);
        const cats = getAssetCategories();
        if (cats.length <= 1) return;
        const target = cats[idx];
        const fallback = cats.find((_, i) => i !== idx);
        const usedCount = (state.vault.assets || []).filter((a) => a.category === target).length;
        const msg = usedCount > 0
          ? `Eliminare la categoria "${target}"? I ${usedCount} element${usedCount === 1 ? 'o' : 'i'} associati verranno spostati in "${fallback}".`
          : `Eliminare la categoria "${target}"?`;
        if (!confirm(msg)) return;
        cats.splice(idx, 1);
        for (const a of state.vault.assets || []) {
          if (a.category === target) a.category = fallback;
        }
        if (state.categoryFilter === target) state.categoryFilter = 'all';
        await persistVault();
        render();
        openManageAssetCategoriesModal();
        showToast(`Categoria "${target}" eliminata.`);
      });
    });
  });
}

function openAssetModal(existing = null) {
  const categories = [...getAssetCategories()];
  if (existing?.category && !categories.includes(existing.category)) {
    categories.push(existing.category);
  }
  const draftAttachments = (existing?.attachments || []).map((x) => ({ ...x }));
  const otherAssetsBytes = getTotalAttachmentsBytes(existing?.id || null);

  openModal(`
    <div class="modal-header">
      <h2>${existing ? 'Modifica bene / documento' : 'Nuovo bene o documento'}</h2>
      <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
    </div>
    <form id="modal-form">
      <div class="field">
        <label for="f-cat">Categoria</label>
        <select id="f-cat">
          ${categories.map((c) => `<option value="${escapeHtml(c)}" ${existing?.category === c ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label for="f-title">Titolo / Descrizione *</label>
        <input id="f-title" type="text" required value="${escapeHtml(existing?.title || '')}" placeholder="Es. Conto corrente principale / Polizza Vita / Rogito casa" />
      </div>
      <div class="grid-2">
        <div class="field">
          <label for="f-inst">Banca / Compagnia / Ente</label>
          <input id="f-inst" type="text" value="${escapeHtml(existing?.institution || '')}" placeholder="Es. Fineco / Generali" />
        </div>
        <div class="field">
          <label for="f-ref">IBAN / N. Polizza / Intestatario</label>
          <input id="f-ref" type="text" value="${escapeHtml(existing?.reference || '')}" placeholder="Es. Cointestato, n. polizza 12345" />
        </div>
      </div>
      <div class="field">
        <label for="f-loc">Dove si trova l'originale (fisico o digitale)</label>
        <input id="f-loc" type="text" value="${escapeHtml(existing?.location || '')}" placeholder="Es. Cartella blu, studio, secondo cassetto / Google Drive" />
      </div>
      <div class="field">
        <label for="f-notes">Note utili (scadenze, beneficiari, addebiti collegati)</label>
        <textarea id="f-notes" placeholder="Es. Su questo conto sono domiciliate le bollette luce e gas">${escapeHtml(existing?.notes || '')}</textarea>
      </div>
      <div class="field">
        <label>Allegati PDF o Immagini (cifrati AES-256)</label>
        <div id="att-list" style="display:flex;flex-direction:column;gap:6px;margin-bottom:8px;"></div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm" id="btn-pick-att">+ Allega PDF / Immagine</button>
          <input type="file" id="f-att-input" multiple accept=".pdf,application/pdf,image/jpeg,image/png,image/webp" style="display:none;" />
          <span class="field-hint" style="margin:0;">Max 3 MB per file · Totale archivio max 15 MB</span>
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn" data-close-modal>Annulla</button>
        <button type="submit" class="btn btn-primary">Salva</button>
      </div>
    </form>
  `, (root) => {
    const attListEl = root.querySelector('#att-list');
    const fileInput = root.querySelector('#f-att-input');

    function renderDraftAttachments() {
      if (draftAttachments.length === 0) {
        attListEl.innerHTML = `<div style="font-size:12.5px;color:var(--ink-muted);">Nessun documento allegato.</div>`;
        return;
      }
      attListEl.innerHTML = draftAttachments.map((att, idx) => `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;background:var(--surface-alt);border-radius:8px;">
          <span style="font-size:13px;word-break:break-word;">📄 <strong>${escapeHtml(att.name)}</strong> <span style="color:var(--ink-muted);">(${formatBytes(att.size)})</span></span>
          <button type="button" class="btn btn-ghost btn-sm" data-rm-att="${idx}" title="Rimuovi">✕</button>
        </div>
      `).join('');
      attListEl.querySelectorAll('[data-rm-att]').forEach((btn) => {
        btn.addEventListener('click', () => {
          draftAttachments.splice(Number(btn.dataset.rmAtt), 1);
          renderDraftAttachments();
        });
      });
    }

    renderDraftAttachments();

    root.querySelector('#btn-pick-att').addEventListener('click', () => fileInput.click());

    fileInput.addEventListener('change', async () => {
      const files = Array.from(fileInput.files || []);
      for (const file of files) {
        if (file.size > MAX_ATTACHMENT_BYTES) {
          showToast(`"${file.name}" supera il limite di 3 MB per singolo file.`, 'error');
          continue;
        }
        const currentDraftBytes = draftAttachments.reduce((s, a) => s + Number(a.size || 0), 0);
        if (otherAssetsBytes + currentDraftBytes + file.size > MAX_TOTAL_ATTACHMENTS_BYTES) {
          showToast(`Spazio allegati esaurito (max 15 MB totali per mantenere veloce GitHub).`, 'error');
          continue;
        }
        try {
          const dataBase64 = await fileToBase64(file);
          draftAttachments.push({
            id: createId(),
            name: file.name,
            type: file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream'),
            size: file.size,
            dataBase64,
            addedAt: new Date().toISOString()
          });
        } catch {
          showToast(`Impossibile leggere "${file.name}".`, 'error');
        }
      }
      fileInput.value = '';
      renderDraftAttachments();
    });

    root.querySelector('#modal-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const entry = {
        id: existing?.id || createId(),
        category: root.querySelector('#f-cat').value,
        title: root.querySelector('#f-title').value.trim(),
        institution: root.querySelector('#f-inst').value.trim(),
        reference: root.querySelector('#f-ref').value.trim(),
        location: root.querySelector('#f-loc').value.trim(),
        notes: root.querySelector('#f-notes').value.trim(),
        attachments: draftAttachments
      };
      if (existing) {
        const idx = state.vault.assets.findIndex((x) => x.id === existing.id);
        if (idx >= 0) state.vault.assets[idx] = entry;
      } else {
        state.vault.assets.push(entry);
      }
      await persistVault();
      closeModal();
      render();
      showToast('Elemento salvato.', 'success');
    });
  });
}

// --- 4. Eredità Digitale & Accessi ---
function renderDigital(el) {
  const q = state.searchQuery.toLowerCase();
  const cat = state.categoryFilter;
  const filtered = (state.vault.digital || []).filter((d) => {
    const matchCat = cat === 'all' || d.category === cat;
    const hay = `${d.title} ${d.identifier} ${d.accessHint} ${d.notes}`.toLowerCase();
    return matchCat && (!q || hay.includes(q));
  });

  el.innerHTML = `
    <div class="section-header">
      <div>
        <h1>Eredità Digitale & Accessi</h1>
        <p class="section-desc">Smartphone, PC, password manager, email, SPID/CIE e abbonamenti da disdire per evitare blocchi o addebiti ricorrenti.</p>
      </div>
      ${!state.heirMode ? `<button type="button" class="btn btn-primary" id="btn-add-digital">+ Aggiungi accesso</button>` : ''}
    </div>

    <div class="callout info">
      <strong>Buona pratica:</strong> invece di salvare tutte le password una per una, indica come sbloccare lo smartphone principale e dove recuperare la Master Password del tuo Password Manager.
    </div>

    <div class="toolbar">
      <input type="search" id="search-input" placeholder="Cerca dispositivo, email, SPID, abbonamento…" value="${escapeHtml(state.searchQuery)}" />
      <select id="cat-filter">
        <option value="all">Tutte le categorie</option>
        ${DIGITAL_CATEGORIES.map((c) => `<option value="${escapeHtml(c)}" ${cat === c ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
      </select>
    </div>

    ${filtered.length === 0 ? `
      <div class="empty-state">
        <h3>${(state.vault.digital || []).length === 0 ? 'Nessun accesso digitale mappato' : 'Nessun risultato trovato'}</h3>
        <p>Inizia dallo smartphone principale, dalla casella email e dagli abbonamenti mensili da disdire.</p>
        ${!state.heirMode && (state.vault.digital || []).length === 0 ? `<button type="button" class="btn btn-primary" id="btn-empty-digital">+ Aggiungi il primo accesso</button>` : ''}
      </div>
    ` : `
      <div class="item-list">
        ${filtered.map((d) => {
          const revealed = state.revealedDigitalIds.has(d.id);
          return `
            <div class="item-card">
              <div class="item-card-top">
                <div>
                  <span class="pill-badge">${escapeHtml(d.category)}</span>
                  <div class="item-title">${escapeHtml(d.title)}</div>
                </div>
                ${!state.heirMode ? `
                  <div class="item-actions">
                    <button type="button" class="btn btn-sm" data-edit-digital="${d.id}">Modifica</button>
                    <button type="button" class="btn btn-sm btn-danger" data-del-digital="${d.id}">Elimina</button>
                  </div>
                ` : ''}
              </div>
              <div class="item-meta">
                ${d.identifier ? `<div><span class="meta-label">Utente / Email / Numero</span>${escapeHtml(d.identifier)}</div>` : ''}
                ${d.accessHint ? `
                  <div>
                    <span class="meta-label">Istruzioni di accesso / recupero</span>
                    <div class="masked-secret">
                      <span>${revealed ? escapeHtml(d.accessHint) : '••••••••••••'}</span>
                      <button type="button" class="btn btn-ghost btn-sm" style="padding:2px 6px;" data-toggle-reveal="${d.id}">
                        ${revealed ? 'Nascondi' : 'Mostra'}
                      </button>
                    </div>
                  </div>
                ` : ''}
                ${d.notes ? `<div><span class="meta-label">Note / Cosa fare</span>${escapeHtml(d.notes)}</div>` : ''}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `}
  `;

  document.getElementById('btn-add-digital')?.addEventListener('click', () => openDigitalModal());
  document.getElementById('btn-empty-digital')?.addEventListener('click', () => openDigitalModal());
  document.getElementById('search-input').addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderDigital(el);
    const inp = document.getElementById('search-input');
    inp.focus();
    inp.setSelectionRange(inp.value.length, inp.value.length);
  });
  document.getElementById('cat-filter').addEventListener('change', (e) => {
    state.categoryFilter = e.target.value;
    renderDigital(el);
  });

  el.querySelectorAll('[data-toggle-reveal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.toggleReveal;
      if (state.revealedDigitalIds.has(id)) state.revealedDigitalIds.delete(id);
      else state.revealedDigitalIds.add(id);
      renderDigital(el);
    });
  });

  el.querySelectorAll('[data-edit-digital]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const d = state.vault.digital.find((x) => x.id === btn.dataset.editDigital);
      if (d) openDigitalModal(d);
    });
  });
  el.querySelectorAll('[data-del-digital]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Eliminare questa voce digitale?')) return;
      state.vault.digital = state.vault.digital.filter((x) => x.id !== btn.dataset.delDigital);
      await persistVault();
      render();
      showToast('Voce eliminata.');
    });
  });
}

function openDigitalModal(existing = null) {
  openModal(`
    <div class="modal-header">
      <h2>${existing ? 'Modifica accesso digitale' : 'Nuovo accesso digitale'}</h2>
      <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
    </div>
    <form id="modal-form">
      <div class="field">
        <label for="f-cat">Categoria</label>
        <select id="f-cat">
          ${DIGITAL_CATEGORIES.map((c) => `<option value="${escapeHtml(c)}" ${existing?.category === c ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label for="f-title">Servizio o Dispositivo *</label>
        <input id="f-title" type="text" required value="${escapeHtml(existing?.title || '')}" placeholder="Es. iPhone principale / Bitwarden / Gmail / SPID Poste / Netflix" />
      </div>
      <div class="field">
        <label for="f-ident">Email / Username / Numero associato</label>
        <input id="f-ident" type="text" value="${escapeHtml(existing?.identifier || '')}" placeholder="Es. mario.rossi@gmail.com" />
      </div>
      <div class="field">
        <label for="f-hint">Come accedere o recuperare l'accesso (cifrato e mascherato)</label>
        <textarea id="f-hint" placeholder="Es. Codice sblocco nella busta in cassaforte / Contatto erede Apple già configurato">${escapeHtml(existing?.accessHint || '')}</textarea>
      </div>
      <div class="field">
        <label for="f-notes">Istruzioni (conservare, scaricare foto, disdire abbonamento…)</label>
        <textarea id="f-notes" placeholder="Es. Scaricare tutte le foto prima di chiudere l'account">${escapeHtml(existing?.notes || '')}</textarea>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn" data-close-modal>Annulla</button>
        <button type="submit" class="btn btn-primary">Salva</button>
      </div>
    </form>
  `, (root) => {
    root.querySelector('#modal-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const entry = {
        id: existing?.id || createId(),
        category: root.querySelector('#f-cat').value,
        title: root.querySelector('#f-title').value.trim(),
        identifier: root.querySelector('#f-ident').value.trim(),
        accessHint: root.querySelector('#f-hint').value.trim(),
        notes: root.querySelector('#f-notes').value.trim()
      };
      if (existing) {
        const idx = state.vault.digital.findIndex((x) => x.id === existing.id);
        if (idx >= 0) state.vault.digital[idx] = entry;
      } else {
        state.vault.digital.push(entry);
      }
      await persistVault();
      closeModal();
      render();
      showToast('Accesso digitale salvato.', 'success');
    });
  });
}

// --- 5. Volontà, Disposizioni & Lettere ---
function renderVolonta(el) {
  const isLetters = state.volontaTab === 'letters';
  const w = state.vault.wishes || {};
  const letters = state.vault.letters || [];

  el.innerHTML = `
    <div class="section-header">
      <div>
        <h1>Volontà, Disposizioni & Lettere</h1>
        <p class="section-desc">Indicazioni pratiche su testamento, esequie, chiavi, animali domestici e messaggi personali per i tuoi cari.</p>
      </div>
      ${!state.heirMode && isLetters ? `<button type="button" class="btn btn-primary" id="btn-add-letter">+ Nuova lettera</button>` : ''}
    </div>

    <div class="tabs">
      <button type="button" class="tab-btn ${!isLetters ? 'active' : ''}" id="tab-wishes">Disposizioni Pratiche</button>
      <button type="button" class="tab-btn ${isLetters ? 'active' : ''}" id="tab-letters">Lettere per chi resta (${letters.length})</button>
    </div>

    <div id="volonta-body"></div>
  `;

  document.getElementById('tab-wishes').addEventListener('click', () => {
    state.volontaTab = 'wishes';
    render();
  });
  document.getElementById('tab-letters').addEventListener('click', () => {
    state.volontaTab = 'letters';
    render();
  });
  document.getElementById('btn-add-letter')?.addEventListener('click', () => openLetterModal());

  const body = document.getElementById('volonta-body');
  if (!isLetters) {
    const ro = state.heirMode ? 'disabled' : '';
    body.innerHTML = `
      <div class="callout warn">
        <strong>Nota legale (Italia):</strong> questo spazio serve a indicare <em>dove</em> si trova il tuo testamento o le tue DAT. Per avere validità legale, il testamento olografo deve essere scritto interamente a mano, datato e firmato su carta (oppure depositato presso un notaio).
      </div>
      <form id="wishes-form" class="card">
        <div class="field">
          <label for="w-will">Testamento — Esiste e dove si trova?</label>
          <textarea id="w-will" ${ro} placeholder="Es. Testamento olografo in busta sigillata nella cassaforte di casa / Depositato dal Notaio Rossi">${escapeHtml(w.willLocation || '')}</textarea>
        </div>
        <div class="field">
          <label for="w-dat">DAT / Biotestamento (Disposizioni Anticipate di Trattamento)</label>
          <textarea id="w-dat" ${ro} placeholder="Es. Depositato presso l'Ufficio di Stato Civile del Comune di ... / Fiduciario nominato: ...">${escapeHtml(w.datLocation || '')}</textarea>
        </div>
        <div class="field">
          <label for="w-funeral">Preferenze per le esequie</label>
          <textarea id="w-funeral" ${ro} placeholder="Es. Cerimonia laica o religiosa, cremazione o sepoltura, luogo">${escapeHtml(w.funeralWishes || '')}</textarea>
        </div>
        <div class="grid-2">
          <div class="field">
            <label for="w-organ">Donazione organi</label>
            <input id="w-organ" type="text" ${ro} value="${escapeHtml(w.organDonation || '')}" placeholder="Es. Consenso espresso al rinnovo CIE / AIDO" />
          </div>
          <div class="field">
            <label for="w-keys">Chiavi di riserva (casa, auto, cantina, box)</label>
            <input id="w-keys" type="text" ${ro} value="${escapeHtml(w.keysLocation || '')}" placeholder="Es. Copia da mia sorella Anna" />
          </div>
        </div>
        <div class="field">
          <label for="w-pets">Cura di animali domestici</label>
          <textarea id="w-pets" ${ro} placeholder="Es. Veterinario di riferimento, abitudini, chi se ne prenderà cura">${escapeHtml(w.petsCare || '')}</textarea>
        </div>
        <div class="field">
          <label for="w-other">Altre disposizioni o desideri pratici</label>
          <textarea id="w-other" ${ro} placeholder="Oggetti affettivi, libri, donazioni, persone da avvisare">${escapeHtml(w.otherWishes || '')}</textarea>
        </div>
        ${!state.heirMode ? `<button type="submit" class="btn btn-primary">Salva disposizioni</button>` : ''}
      </form>
    `;

    document.getElementById('wishes-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      state.vault.wishes = {
        willLocation: document.getElementById('w-will').value.trim(),
        datLocation: document.getElementById('w-dat').value.trim(),
        funeralWishes: document.getElementById('w-funeral').value.trim(),
        organDonation: document.getElementById('w-organ').value.trim(),
        keysLocation: document.getElementById('w-keys').value.trim(),
        petsCare: document.getElementById('w-pets').value.trim(),
        otherWishes: document.getElementById('w-other').value.trim()
      };
      await persistVault();
      showToast('Disposizioni salvate e cifrate.', 'success');
    });
  } else {
    if (letters.length === 0) {
      body.innerHTML = `
        <div class="empty-state">
          <h3>Nessuna lettera salvata</h3>
          <p>Puoi lasciare un pensiero, un ringraziamento o una lettera dedicata a una persona cara.</p>
          ${!state.heirMode ? `<button type="button" class="btn btn-primary" id="btn-empty-letter">+ Scrivi una lettera</button>` : ''}
        </div>
      `;
      document.getElementById('btn-empty-letter')?.addEventListener('click', () => openLetterModal());
      return;
    }

    body.innerHTML = `<div class="item-list">${letters.map((l) => `
      <div class="item-card">
        <div class="item-card-top">
          <div>
            <span class="pill-badge amber">Per: ${escapeHtml(l.recipient || 'Famiglia')}</span>
            <div class="item-title">${escapeHtml(l.title || 'Messaggio personale')}</div>
          </div>
          ${!state.heirMode ? `
            <div class="item-actions">
              <button type="button" class="btn btn-sm" data-edit-letter="${l.id}">Modifica</button>
              <button type="button" class="btn btn-sm btn-danger" data-del-letter="${l.id}">Elimina</button>
            </div>
          ` : ''}
        </div>
        <p style="white-space:pre-wrap;margin-top:10px;color:var(--ink);">${escapeHtml(l.body || '')}</p>
      </div>
    `).join('')}</div>`;

    body.querySelectorAll('[data-edit-letter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const l = state.vault.letters.find((x) => x.id === btn.dataset.editLetter);
        if (l) openLetterModal(l);
      });
    });
    body.querySelectorAll('[data-del-letter]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Eliminare questa lettera?')) return;
        state.vault.letters = state.vault.letters.filter((x) => x.id !== btn.dataset.delLetter);
        await persistVault();
        render();
        showToast('Lettera eliminata.');
      });
    });
  }
}

function openLetterModal(existing = null) {
  openModal(`
    <div class="modal-header">
      <h2>${existing ? 'Modifica lettera' : 'Nuova lettera per chi resta'}</h2>
      <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
    </div>
    <form id="modal-form">
      <div class="field">
        <label for="f-rec">Destinatario *</label>
        <input id="f-rec" type="text" required value="${escapeHtml(existing?.recipient || '')}" placeholder="Es. Ai miei figli / A mia moglie" />
      </div>
      <div class="field">
        <label for="f-title">Titolo</label>
        <input id="f-title" type="text" value="${escapeHtml(existing?.title || '')}" placeholder="Es. Un pensiero per voi" />
      </div>
      <div class="field">
        <label for="f-body">Testo della lettera *</label>
        <textarea id="f-body" required style="min-height:180px;" placeholder="Scrivi con calma il tuo messaggio…">${escapeHtml(existing?.body || '')}</textarea>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn" data-close-modal>Annulla</button>
        <button type="submit" class="btn btn-primary">Salva lettera</button>
      </div>
    </form>
  `, (root) => {
    root.querySelector('#modal-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const entry = {
        id: existing?.id || createId(),
        recipient: root.querySelector('#f-rec').value.trim(),
        title: root.querySelector('#f-title').value.trim(),
        body: root.querySelector('#f-body').value.trim(),
        updatedAt: new Date().toISOString()
      };
      if (existing) {
        const idx = state.vault.letters.findIndex((x) => x.id === existing.id);
        if (idx >= 0) state.vault.letters[idx] = entry;
      } else {
        state.vault.letters.push(entry);
      }
      await persistVault();
      closeModal();
      render();
      showToast('Lettera salvata.', 'success');
    });
  });
}

// --- 6. Partita IVA / Attività ---
function renderBusiness(el) {
  const b = state.vault.business || {};
  const ro = state.heirMode ? 'disabled' : '';
  el.innerHTML = `
    <div class="section-header">
      <div>
        <h1>Partita IVA / Attività</h1>
        <p class="section-desc">Istruzioni operative per gestire, trasferire o chiudere l'attività lavorativa senza sanzioni o scadenze mancate.</p>
      </div>
    </div>

    <form id="biz-form" class="card">
      <div class="grid-2">
        <div class="field">
          <label for="b-name">Denominazione / Ragione sociale</label>
          <input id="b-name" type="text" ${ro} value="${escapeHtml(b.companyName || '')}" placeholder="Es. Studio Rossi / Rossi S.r.l." />
        </div>
        <div class="field">
          <label for="b-vat">Partita IVA / Regime fiscale</label>
          <input id="b-vat" type="text" ${ro} value="${escapeHtml(b.vatNumber || '')}" placeholder="Es. IT01234567890 — Forfettario" />
        </div>
      </div>
      <div class="field">
        <label for="b-acc">Commercialista e Consulenti del lavoro</label>
        <textarea id="b-acc" ${ro} placeholder="Nome studio, contatti diretti, credenziali portale clienti">${escapeHtml(b.accountantInfo || '')}</textarea>
      </div>
      <div class="field">
        <label for="b-pec">PEC e Fatturazione Elettronica</label>
        <textarea id="b-pec" ${ro} placeholder="Provider PEC, portale fatturazione (es. Fatture in Cloud, Aruba) e come accedervi">${escapeHtml(b.pecAndInvoicing || '')}</textarea>
      </div>
      <div class="field">
        <label for="b-dead">Scadenze ricorrenti e adempimenti</label>
        <textarea id="b-dead" ${ro} placeholder="F24, INPS/cassa previdenziale, affitto ufficio, leasing">${escapeHtml(b.recurringDeadlines || '')}</textarea>
      </div>
      <div class="field">
        <label for="b-cli">Contratti attivi, clienti e fornitori principali</label>
        <textarea id="b-cli" ${ro} placeholder="Progetti in corso, fatture ancora da incassare, fornitori da avvisare">${escapeHtml(b.contractsAndClients || '')}</textarea>
      </div>
      <div class="field">
        <label for="b-close">Istruzioni per continuità o chiusura attività</label>
        <textarea id="b-close" ${ro} placeholder="Chi può subentrare o come procedere alla cessazione della P.IVA">${escapeHtml(b.closureInstructions || '')}</textarea>
      </div>
      ${!state.heirMode ? `<button type="submit" class="btn btn-primary">Salva sezione attività</button>` : ''}
    </form>
  `;

  document.getElementById('biz-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    state.vault.business = {
      companyName: document.getElementById('b-name').value.trim(),
      vatNumber: document.getElementById('b-vat').value.trim(),
      accountantInfo: document.getElementById('b-acc').value.trim(),
      pecAndInvoicing: document.getElementById('b-pec').value.trim(),
      recurringDeadlines: document.getElementById('b-dead').value.trim(),
      contractsAndClients: document.getElementById('b-cli').value.trim(),
      closureInstructions: document.getElementById('b-close').value.trim()
    };
    await persistVault();
    showToast('Dati attività salvati e cifrati.', 'success');
  });
}

// --- 7. Impostazioni & Sicurezza ---
function renderSettings(el) {
  const p = state.vault.profile || {};
  const s = state.vault.settings || {};
  const gh = loadGitHubConfig();
  const hasHeirPw = Boolean(state.envelope?.wrappedByHeirPassword);

  el.innerHTML = `
    <div class="section-header">
      <div>
        <h1>Impostazioni & Sicurezza</h1>
        <p class="section-desc">Gestisci il profilo, la password di sola lettura per gli eredi, la sincronizzazione su GitHub e i backup cifrati.</p>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <h3 style="margin:0;">Accesso Eredi (Sola Lettura)</h3>
          <span class="pill-badge ${hasHeirPw ? 'success' : 'amber'}">${hasHeirPw ? 'Attiva' : 'Non configurata'}</span>
        </div>
        <p style="font-size:13.5px;color:var(--ink-muted);">
          Crea una password dedicata per tua figlia o i tuoi familiari: aprendo il link GitHub e inserendo questa password potranno leggere tutto e stampare il Fascicolo PDF, <strong>senza poter modificare nulla</strong>.
        </p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;">
          <button type="button" class="btn btn-primary btn-sm" id="btn-set-heir-pw">${hasHeirPw ? 'Cambia Password Eredi' : 'Imposta Password Eredi'}</button>
          ${hasHeirPw ? `<button type="button" class="btn btn-danger btn-sm" id="btn-del-heir-pw">Disattiva</button>` : ''}
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 style="margin:0;">Sincronizzazione GitHub</h3>
          <span class="pill-badge ${gh.repo && gh.token ? 'success' : ''}">${gh.repo && gh.token ? 'Pronta' : 'Da configurare'}</span>
        </div>
        <p style="font-size:13px;color:var(--ink-muted);margin-bottom:10px;">
          Salva il file cifrato <code>data/vault.eredi.json</code> sul tuo repository. Il token resta salvato <strong>solo su questo browser</strong>.
        </p>
        <form id="gh-form">
          <div class="grid-2">
            <div class="field" style="margin-bottom:10px;">
              <label for="gh-repo">Repository (utente/repo)</label>
              <input id="gh-repo" type="text" value="${escapeHtml(gh.repo)}" placeholder="es. antonior56-only/eredi" />
            </div>
            <div class="field" style="margin-bottom:10px;">
              <label for="gh-branch">Branch</label>
              <input id="gh-branch" type="text" value="${escapeHtml(gh.branch)}" placeholder="main" />
            </div>
          </div>
          <div class="field" style="margin-bottom:12px;">
            <label for="gh-token">Token GitHub (github_pat_...)</label>
            <input id="gh-token" type="password" value="${escapeHtml(gh.token)}" placeholder="Incolla il tuo Fine-grained token" autocomplete="off" />
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="submit" class="btn btn-sm">Salva config</button>
            <button type="button" class="btn btn-primary btn-sm" id="btn-gh-publish" ${state.publishing ? 'disabled' : ''}>
              ${state.publishing ? 'Salvataggio…' : 'Pubblica ora su GitHub'}
            </button>
            ${gh.token ? `<button type="button" class="btn btn-ghost btn-sm" id="btn-gh-clear">Rimuovi token</button>` : ''}
          </div>
        </form>
      </div>
    </div>

    <form id="profile-form" class="card">
      <h3>Profilo del Titolare (usato nella copertina del Fascicolo PDF)</h3>
      <div class="grid-2" style="margin-top:12px;">
        <div class="field">
          <label for="p-name">Nome e Cognome</label>
          <input id="p-name" type="text" value="${escapeHtml(p.fullName || '')}" />
        </div>
        <div class="field">
          <label for="p-cf">Codice Fiscale (opzionale)</label>
          <input id="p-cf" type="text" value="${escapeHtml(p.fiscalCode || '')}" />
        </div>
      </div>
      <div class="grid-2">
        <div class="field">
          <label for="p-birth">Data di nascita (opzionale)</label>
          <input id="p-birth" type="date" value="${escapeHtml(p.birthDate || '')}" />
        </div>
        <div class="field">
          <label for="p-addr">Indirizzo di residenza</label>
          <input id="p-addr" type="text" value="${escapeHtml(p.address || '')}" />
        </div>
      </div>
      <div class="field">
        <label for="p-intro">Messaggio introduttivo per i familiari (in copertina e Vista Erede)</label>
        <textarea id="p-intro">${escapeHtml(p.emergencyNote || '')}</textarea>
      </div>
      <div class="grid-2">
        <div class="field">
          <label for="s-lock">Blocco automatico per inattività</label>
          <select id="s-lock">
            <option value="5" ${Number(s.autoLockMinutes) === 5 ? 'selected' : ''}>Dopo 5 minuti</option>
            <option value="15" ${Number(s.autoLockMinutes) === 15 ? 'selected' : ''}>Dopo 15 minuti</option>
            <option value="30" ${Number(s.autoLockMinutes) === 30 ? 'selected' : ''}>Dopo 30 minuti</option>
            <option value="0" ${Number(s.autoLockMinutes) === 0 ? 'selected' : ''}>Disattivato</option>
          </select>
        </div>
        <div class="field" style="display:flex;align-items:flex-end;">
          <label class="checkbox-row">
            <input type="checkbox" id="s-biz" ${s.enableBusiness ? 'checked' : ''} />
            <span>Attiva sezione <strong>Partita IVA / Attività</strong></span>
          </label>
        </div>
      </div>
      <button type="submit" class="btn btn-primary">Salva profilo e preferenze</button>
    </form>

    <div class="grid-2">
      <div class="card">
        <h3>Backup Cifrato (.eredi.json)</h3>
        <p style="font-size:13.5px;color:var(--ink-muted);">Il file esportato rimane <strong>interamente cifrato AES-256</strong>: puoi conservarlo tranquillamente su chiavetta USB, NAS o cloud personale.</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">
          <button type="button" class="btn btn-primary btn-sm" id="btn-export-set">Esporta Backup</button>
          <button type="button" class="btn btn-sm" id="btn-import-set">Importa Backup</button>
          <input type="file" id="import-file-set" accept=".json,.eredi.json" style="display:none;" />
        </div>
      </div>

      <div class="card">
        <h3>Master Password & Chiave di Recupero</h3>
        <p style="font-size:13.5px;color:var(--ink-muted);">Puoi cambiare la Master Password o rigenerare una nuova Chiave di Recupero senza perdere i dati.</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">
          <button type="button" class="btn btn-sm" id="btn-change-pw">Cambia Password</button>
          <button type="button" class="btn btn-accent btn-sm" id="btn-regen-rec">Rigenera Chiave di Recupero</button>
        </div>
      </div>
    </div>

    <div class="card" style="border-color:#E7BEBE;">
      <h3 style="color:var(--danger);">Zona Pericolosa</h3>
      <p style="font-size:13.5px;color:var(--ink-muted);">Elimina definitivamente l'archivio cifrato da questo browser. Assicurati di avere un backup <code>.eredi.json</code> o un Fascicolo PDF prima di procedere.</p>
      <button type="button" class="btn btn-danger btn-sm" id="btn-wipe-vault">Elimina archivio locale</button>
    </div>
  `;

  document.getElementById('btn-set-heir-pw').addEventListener('click', openHeirPasswordModal);
  document.getElementById('btn-del-heir-pw')?.addEventListener('click', async () => {
    if (!confirm('Disattivare la Password Eredi? Gli eredi non potranno più entrare con quella password finché non ne imposti una nuova.')) return;
    delete state.envelope.wrappedByHeirPassword;
    state.envelope.updatedAt = new Date().toISOString();
    await saveEnvelope(state.envelope);
    state.hasUnpublishedChanges = true;
    scheduleAutoSync();
    render();
    showToast('Password Eredi disattivata.');
  });

  document.getElementById('gh-form').addEventListener('submit', (e) => {
    e.preventDefault();
    saveGitHubConfig({
      repo: document.getElementById('gh-repo').value,
      branch: document.getElementById('gh-branch').value,
      token: document.getElementById('gh-token').value
    });
    render();
    showToast('Configurazione GitHub salvata su questo browser.', 'success');
  });

  document.getElementById('btn-gh-publish').addEventListener('click', () => {
    handlePublishToGitHub({
      repo: document.getElementById('gh-repo').value,
      branch: document.getElementById('gh-branch').value,
      token: document.getElementById('gh-token').value
    });
  });

  document.getElementById('btn-gh-clear')?.addEventListener('click', () => {
    clearGitHubToken();
    render();
    showToast('Token GitHub rimosso da questo browser.');
  });

  document.getElementById('profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    state.vault.profile = {
      ...state.vault.profile,
      fullName: document.getElementById('p-name').value.trim(),
      fiscalCode: document.getElementById('p-cf').value.trim().toUpperCase(),
      birthDate: document.getElementById('p-birth').value,
      address: document.getElementById('p-addr').value.trim(),
      emergencyNote: document.getElementById('p-intro').value.trim()
    };
    state.vault.settings = {
      ...state.vault.settings,
      autoLockMinutes: Number(document.getElementById('s-lock').value),
      enableBusiness: document.getElementById('s-biz').checked
    };
    await persistVault();
    resetAutoLock();
    render();
    showToast('Impostazioni salvate.', 'success');
  });

  document.getElementById('btn-export-set').addEventListener('click', () => {
    downloadEncryptedBackup(state.envelope);
    showToast('Backup cifrato (.eredi.json) scaricato.', 'success');
  });

  bindImportTrigger('btn-import-set', 'import-file-set');

  document.getElementById('btn-change-pw').addEventListener('click', openChangePasswordModal);
  document.getElementById('btn-regen-rec').addEventListener('click', openRegenerateRecoveryModal);

  document.getElementById('btn-wipe-vault').addEventListener('click', async () => {
    if (!confirm('ATTENZIONE: vuoi eliminare definitivamente l\'archivio cifrato da questo browser? L\'operazione non è reversibile.')) return;
    await deleteVault();
    state.envelope = null;
    state.dek = null;
    state.vault = null;
    state.screen = 'setup';
    render();
    showToast('Archivio locale eliminato.');
  });
}

function openHeirPasswordModal() {
  openModal(`
    <div class="modal-header">
      <h2>Password Accesso Eredi (Sola Lettura)</h2>
      <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
    </div>
    <p style="font-size:13.5px;color:var(--ink-muted);">
      Scegli una password dedicata (almeno 8 caratteri, consigliati 10+) da dare a tua figlia o ai familiari. Chi entra con questa password potrà <strong>solo leggere e stampare il PDF</strong>.
    </p>
    <form id="modal-form">
      <div class="field">
        <label for="heir-pw">Password Eredi (Sola lettura)</label>
        <input id="heir-pw" type="password" required minlength="8" autocomplete="new-password" placeholder="Almeno 8 caratteri" />
      </div>
      <div class="field">
        <label for="heir-pw2">Conferma Password Eredi</label>
        <input id="heir-pw2" type="password" required minlength="8" autocomplete="new-password" placeholder="Ripeti la password" />
      </div>
      <div id="heir-pw-err" class="callout error" style="display:none;"></div>
      <div class="modal-footer">
        <button type="button" class="btn" data-close-modal>Annulla</button>
        <button type="submit" class="btn btn-primary">Salva Password Eredi</button>
      </div>
    </form>
  `, (root) => {
    root.querySelector('#modal-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pw = root.querySelector('#heir-pw').value;
      const pw2 = root.querySelector('#heir-pw2').value;
      const err = root.querySelector('#heir-pw-err');
      if (pw.length < 8) {
        err.textContent = 'La password deve avere almeno 8 caratteri.';
        err.style.display = 'block';
        return;
      }
      if (pw !== pw2) {
        err.textContent = 'Le due password non coincidono.';
        err.style.display = 'block';
        return;
      }
      state.envelope.wrappedByHeirPassword = await wrapDEK(state.dek, pw);
      state.envelope.updatedAt = new Date().toISOString();
      await saveEnvelope(state.envelope);
      state.hasUnpublishedChanges = true;
      scheduleAutoSync();
      closeModal();
      render();
      showToast('Password Eredi salvata!', 'success');
    });
  });
}

function openChangePasswordModal() {
  openModal(`
    <div class="modal-header">
      <h2>Cambia Master Password</h2>
      <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
    </div>
    <form id="modal-form">
      <div class="field">
        <label for="new-pw">Nuova Master Password (minimo 8 caratteri)</label>
        <input id="new-pw" type="password" required minlength="8" autocomplete="new-password" />
      </div>
      <div class="field">
        <label for="new-pw2">Conferma Nuova Password</label>
        <input id="new-pw2" type="password" required minlength="8" autocomplete="new-password" />
      </div>
      <div id="pw-err" class="callout error" style="display:none;"></div>
      <div class="modal-footer">
        <button type="button" class="btn" data-close-modal>Annulla</button>
        <button type="submit" class="btn btn-primary">Aggiorna Password</button>
      </div>
    </form>
  `, (root) => {
    root.querySelector('#modal-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pw = root.querySelector('#new-pw').value;
      const pw2 = root.querySelector('#new-pw2').value;
      const err = root.querySelector('#pw-err');
      if (pw !== pw2) {
        err.textContent = 'Le due password non coincidono.';
        err.style.display = 'block';
        return;
      }
      state.envelope.wrappedByPassword = await wrapDEK(state.dek, pw);
      state.envelope.updatedAt = new Date().toISOString();
      await saveEnvelope(state.envelope);
      state.hasUnpublishedChanges = true;
      scheduleAutoSync();
      state.unlockedViaRecovery = false;
      closeModal();
      render();
      showToast('Master Password aggiornata con successo.', 'success');
    });
  });
}

function openRegenerateRecoveryModal() {
  openModal(`
    <div class="modal-header">
      <h2>Rigenera Chiave di Recupero</h2>
      <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
    </div>
    <p style="font-size:14px;color:var(--ink-muted);">La vecchia Chiave di Recupero smetterà di funzionare su questo dispositivo e nei nuovi backup. Vuoi generarne una nuova?</p>
    <div id="regen-result"></div>
    <div class="modal-footer" id="regen-actions">
      <button type="button" class="btn" data-close-modal>Annulla</button>
      <button type="button" class="btn btn-accent" id="btn-do-regen">Genera nuova chiave</button>
    </div>
  `, (root) => {
    root.querySelector('#btn-do-regen').addEventListener('click', async () => {
      const newKey = generateRecoveryKey();
      state.envelope.wrappedByRecovery = await wrapDEK(state.dek, normalizeRecoveryKey(newKey));
      state.envelope.updatedAt = new Date().toISOString();
      await saveEnvelope(state.envelope);
      state.hasUnpublishedChanges = true;
      scheduleAutoSync();
      root.querySelector('#regen-result').innerHTML = `
        <div class="recovery-box">${escapeHtml(newKey)}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-sm" id="btn-copy-new-rec" style="flex:1;">Copia</button>
          <button type="button" class="btn btn-accent btn-sm" id="btn-print-new-rec" style="flex:1;">Stampa Foglio di Emergenza</button>
        </div>
      `;
      root.querySelector('#regen-actions').innerHTML = `<button type="button" class="btn btn-primary" data-close-modal>Fatto</button>`;
      root.querySelector('[data-close-modal]').addEventListener('click', closeModal);
      root.querySelector('#btn-copy-new-rec').addEventListener('click', async () => {
        await navigator.clipboard.writeText(newKey).catch(() => {});
        showToast('Nuova chiave copiata.', 'success');
      });
      root.querySelector('#btn-print-new-rec').addEventListener('click', () => {
        printArea.innerHTML = buildRecoverySheetHtml(newKey, state.vault?.profile?.fullName);
        window.print();
      });
      showToast('Nuova Chiave di Recupero salvata.', 'success');
    });
  });
}

// --- Stampa Fascicolo / PDF ---
function openPrintModal() {
  const hasBiz = Boolean(state.vault.settings?.enableBusiness);
  openModal(`
    <div class="modal-header">
      <h2>Stampa / Salva Fascicolo PDF</h2>
      <button type="button" class="btn btn-ghost btn-sm" data-close-modal>✕</button>
    </div>
    <p style="font-size:14px;color:var(--ink-muted);">Scegli quali sezioni includere nel fascicolo A4. Nella finestra di stampa del browser potrai stampare su carta oppure scegliere <strong>"Salva come PDF"</strong>.</p>
    <div style="margin:12px 0;">
      <label class="checkbox-row"><input type="checkbox" id="pr-p7" checked /> <span>Primi 7 Giorni & Rubrica d'Emergenza</span></label>
      <label class="checkbox-row"><input type="checkbox" id="pr-pat" checked /> <span>Mappa del Patrimonio & Documenti</span></label>
      <label class="checkbox-row"><input type="checkbox" id="pr-dig" checked /> <span>Eredità Digitale & Accessi</span></label>
      <label class="checkbox-row"><input type="checkbox" id="pr-vol" checked /> <span>Volontà & Disposizioni Pratiche</span></label>
      <label class="checkbox-row"><input type="checkbox" id="pr-let" checked /> <span>Lettere per chi resta</span></label>
      ${hasBiz ? `<label class="checkbox-row"><input type="checkbox" id="pr-biz" checked /> <span>Attività / Partita IVA</span></label>` : ''}
    </div>
    <div class="callout warn" style="margin-bottom:0;">
      Il PDF generato è leggibile in chiaro: custodisci eventuali copie cartacee o PDF in un luogo sicuro (es. cassaforte o busta sigillata).
    </div>
    <div class="modal-footer">
      <button type="button" class="btn" data-close-modal>Annulla</button>
      <button type="button" class="btn btn-primary" id="btn-confirm-print">Genera e Stampa / PDF</button>
    </div>
  `, (root) => {
    root.querySelector('#btn-confirm-print').addEventListener('click', () => {
      const html = buildDossierHtml(state.vault, {
        includePrimi7: root.querySelector('#pr-p7').checked,
        includePatrimonio: root.querySelector('#pr-pat').checked,
        includeDigitale: root.querySelector('#pr-dig').checked,
        includeVolonta: root.querySelector('#pr-vol').checked,
        includeLettere: root.querySelector('#pr-let').checked,
        includeBusiness: hasBiz && Boolean(root.querySelector('#pr-biz')?.checked)
      });
      printArea.innerHTML = html;
      closeModal();
      setTimeout(() => window.print(), 100);
    });
  });
}

// Avvio
init();
