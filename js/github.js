// Sincronizzazione archivio cifrato tramite GitHub (solo file AES-256-GCM)

const GH_CONFIG_KEY = 'eredi-gh-config-v1';
export const DEFAULT_VAULT_PATH = 'data/vault.eredi.json';

export function detectGitHubRepoFromUrl() {
  try {
    const host = window.location.hostname || '';
    const match = host.match(/^([^.]+)\.github\.io$/i);
    if (!match) return '';
    const owner = match[1];
    const parts = (window.location.pathname || '').split('/').filter(Boolean);
    const repo = parts[0] || `${owner}.github.io`;
    return `${owner}/${repo}`;
  } catch {
    return '';
  }
}

export function loadGitHubConfig() {
  try {
    const raw = localStorage.getItem(GH_CONFIG_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      repo: parsed.repo || detectGitHubRepoFromUrl() || '',
      branch: parsed.branch || 'main',
      path: parsed.path || DEFAULT_VAULT_PATH,
      token: parsed.token || ''
    };
  } catch {
    return {
      repo: detectGitHubRepoFromUrl() || '',
      branch: 'main',
      path: DEFAULT_VAULT_PATH,
      token: ''
    };
  }
}

export function saveGitHubConfig(cfg) {
  const clean = {
    repo: String(cfg.repo || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, ''),
    branch: String(cfg.branch || 'main').trim() || 'main',
    path: String(cfg.path || DEFAULT_VAULT_PATH).trim().replace(/^\/+/, '') || DEFAULT_VAULT_PATH,
    token: String(cfg.token || '').trim()
  };
  localStorage.setItem(GH_CONFIG_KEY, JSON.stringify(clean));
  return clean;
}

export function clearGitHubToken() {
  const cfg = loadGitHubConfig();
  cfg.token = '';
  saveGitHubConfig(cfg);
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUtf8(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

// Scarica l'archivio cifrato remoto:
// 1) Se il titolare ha il token configurato, legge direttamente dall'API GitHub (istantaneo).
// 2) Altrimenti legge ./data/vault.eredi.json da GitHub Pages (zero configurazione per gli eredi).
export async function fetchRemoteEnvelope() {
  const cfg = loadGitHubConfig();

  if (cfg.token && cfg.repo && cfg.repo.includes('/')) {
    try {
      const apiUrl = `https://api.github.com/repos/${cfg.repo}/contents/${cfg.path}?ref=${encodeURIComponent(cfg.branch)}`;
      const res = await fetch(apiUrl, {
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          Accept: 'application/vnd.github+json'
        },
        cache: 'no-store'
      });
      if (res.ok) {
        const json = await res.json();
        if (json && json.content) {
          return JSON.parse(base64ToUtf8(json.content));
        }
      }
    } catch {
      // Fallback su file statico GitHub Pages
    }
  }

  try {
    const res = await fetch(`./${DEFAULT_VAULT_PATH}?t=${Date.now()}`, {
      cache: 'no-store'
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function publishEnvelopeToGitHub(envelope, configOverride = null) {
  const cfg = configOverride ? saveGitHubConfig(configOverride) : loadGitHubConfig();
  if (!cfg.repo || !cfg.repo.includes('/')) {
    throw new Error('Inserisci il repository nel formato "utente/nome-repo" (es. antonior56-only/eredi).');
  }
  if (!cfg.token) {
    throw new Error('Inserisci il tuo Token GitHub nelle Impostazioni prima di pubblicare.');
  }

  const headers = {
    Authorization: `Bearer ${cfg.token}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json'
  };

  const baseUrl = `https://api.github.com/repos/${cfg.repo}/contents/${cfg.path}`;

  // 1. Verifica se il file esiste già per ottenere lo SHA
  let existingSha = null;
  const getRes = await fetch(`${baseUrl}?ref=${encodeURIComponent(cfg.branch)}`, {
    headers,
    cache: 'no-store'
  });

  if (getRes.ok) {
    const existing = await getRes.json();
    existingSha = existing.sha || null;
  } else if (getRes.status === 401) {
    throw new Error('Token GitHub non valido o scaduto. Controlla il codice inserito.');
  } else if (getRes.status === 403) {
    throw new Error('Permessi insufficienti sul token. Assicurati di aver abilitato Contents: Read and write.');
  } else if (getRes.status !== 404) {
    throw new Error(`Errore GitHub durante la lettura (HTTP ${getRes.status}).`);
  }

  // 2. Carica o aggiorna il file cifrato
  const body = {
    message: `Aggiorna archivio cifrato Eredi (${new Date().toISOString().slice(0, 16).replace('T', ' ')})`,
    content: utf8ToBase64(JSON.stringify(envelope, null, 2)),
    branch: cfg.branch
  };
  if (existingSha) body.sha = existingSha;

  const putRes = await fetch(baseUrl, {
    method: 'PUT',
    headers,
    body: JSON.stringify(body)
  });

  if (!putRes.ok) {
    const errData = await putRes.json().catch(() => ({}));
    if (putRes.status === 401) throw new Error('Token GitHub non valido.');
    if (putRes.status === 403) throw new Error('Il token non ha il permesso "Contents: Read and write" su questo repository.');
    if (putRes.status === 404) throw new Error(`Repository "${cfg.repo}" o branch "${cfg.branch}" non trovato.`);
    throw new Error(errData.message || `Errore GitHub durante il salvataggio (HTTP ${putRes.status}).`);
  }

  return await putRes.json();
}
