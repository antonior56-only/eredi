// Generazione Fascicolo Stampabile A4 / PDF e Foglio Chiave di Recupero
import { CHECKLIST_PHASES, formatDateIT } from './schema.js';

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function nl2br(str) {
  return escapeHtml(str).replace(/\n/g, '<br>');
}

export function buildDossierHtml(vault, options = {}) {
  const opts = {
    includePrimi7: true,
    includePatrimonio: true,
    includeDigitale: true,
    includeVolonta: true,
    includeLettere: true,
    includeBusiness: Boolean(vault.settings?.enableBusiness),
    ...options
  };

  const today = formatDateIT(new Date().toISOString());
  const owner = vault.profile?.fullName || 'Titolare non specificato';

  let html = `
    <div class="print-cover">
      <div class="print-badge">DOCUMENTO RISERVATO AD USO FAMILIARE</div>
      <h1>Fascicolo di Custodia Familiare</h1>
      <p class="print-owner">${escapeHtml(owner)}</p>
      <div class="print-meta">
        ${vault.profile?.fiscalCode ? `<div><strong>Codice Fiscale:</strong> ${escapeHtml(vault.profile.fiscalCode)}</div>` : ''}
        ${vault.profile?.birthDate ? `<div><strong>Data di nascita:</strong> ${escapeHtml(vault.profile.birthDate)}</div>` : ''}
        ${vault.profile?.address ? `<div><strong>Indirizzo:</strong> ${escapeHtml(vault.profile.address)}</div>` : ''}
        <div><strong>Aggiornato al:</strong> ${escapeHtml(today)}</div>
      </div>
      ${vault.profile?.emergencyNote ? `<div class="print-intro-box">${nl2br(vault.profile.emergencyNote)}</div>` : ''}
      <p class="print-disclaimer">
        Nota: questo fascicolo ha finalità puramente organizzative e informative per facilitare i familiari. Non sostituisce un testamento olografo o pubblico né gli atti notarili previsti dalla legge italiana.
      </p>
    </div>
  `;

  if (opts.includePrimi7) {
    html += `<section class="print-section"><h2>1. Rubrica d'Emergenza e Primi 7 Giorni</h2>`;
    if ((vault.contacts || []).length > 0) {
      html += `<h3>Contatti Chiave</h3><table class="print-table">
        <thead><tr><th>Ruolo</th><th>Nome / Studio</th><th>Recapiti</th><th>Note</th></tr></thead><tbody>`;
      for (const c of vault.contacts) {
        html += `<tr>
          <td><strong>${escapeHtml(c.role)}</strong></td>
          <td>${escapeHtml(c.name)}</td>
          <td>${escapeHtml([c.phone, c.email].filter(Boolean).join(' · '))}</td>
          <td>${nl2br(c.notes || '')}</td>
        </tr>`;
      }
      html += `</tbody></table>`;
    } else {
      html += `<p class="print-empty">Nessun contatto inserito.</p>`;
    }

    html += `<h3>Checklist Operativa</h3>`;
    for (const phase of CHECKLIST_PHASES) {
      const items = (vault.checklist || []).filter((i) => i.phase === phase.id);
      if (items.length === 0) continue;
      html += `<h4>${escapeHtml(phase.label)}</h4><ul class="print-checklist">`;
      for (const item of items) {
        html += `<li><span class="print-checkbox">${item.done ? '☑' : '☐'}</span><div><strong>${escapeHtml(item.title)}</strong>${item.note ? `<div class="print-sub">${nl2br(item.note)}</div>` : ''}</div></li>`;
      }
      html += `</ul>`;
    }
    html += `</section>`;
  }

  if (opts.includePatrimonio) {
    html += `<section class="print-section"><h2>2. Mappa del Patrimonio e Documenti</h2>`;
    if ((vault.assets || []).length > 0) {
      html += `<table class="print-table">
        <thead><tr><th>Categoria</th><th>Descrizione / Istituto</th><th>Riferimento / Intestatario</th><th>Dove si trova l'originale</th></tr></thead><tbody>`;
      for (const a of vault.assets) {
        html += `<tr>
          <td><strong>${escapeHtml(a.category)}</strong></td>
          <td>${escapeHtml(a.title)}${a.institution ? `<div class="print-sub">${escapeHtml(a.institution)}</div>` : ''}</td>
          <td>${escapeHtml(a.reference || '')}${a.notes ? `<div class="print-sub">${nl2br(a.notes)}</div>` : ''}</td>
          <td>${nl2br(a.location || '—')}${(a.attachments || []).length > 0 ? `<div class="print-sub"><strong>Allegati nell'app:</strong> ${escapeHtml(a.attachments.map((x) => x.name).join(', '))}</div>` : ''}</td>
        </tr>`;
      }
      html += `</tbody></table>`;
    } else {
      html += `<p class="print-empty">Nessun elemento patrimoniale inserito.</p>`;
    }
    html += `</section>`;
  }

  if (opts.includeDigitale) {
    html += `<section class="print-section"><h2>3. Eredità Digitale e Accessi</h2>`;
    if ((vault.digital || []).length > 0) {
      html += `<table class="print-table">
        <thead><tr><th>Categoria</th><th>Servizio / Dispositivo</th><th>Utente / Email</th><th>Istruzioni di accesso / recupero</th></tr></thead><tbody>`;
      for (const d of vault.digital) {
        html += `<tr>
          <td><strong>${escapeHtml(d.category)}</strong></td>
          <td>${escapeHtml(d.title)}</td>
          <td>${escapeHtml(d.identifier || '—')}</td>
          <td>${nl2br(d.accessHint || '')}${d.notes ? `<div class="print-sub">${nl2br(d.notes)}</div>` : ''}</td>
        </tr>`;
      }
      html += `</tbody></table>`;
    } else {
      html += `<p class="print-empty">Nessun elemento digitale inserito.</p>`;
    }
    html += `</section>`;
  }

  if (opts.includeVolonta) {
    html += `<section class="print-section"><h2>4. Volontà e Disposizioni Pratiche</h2>`;
    const wishFields = [
      ['Testamento (dove si trova)', vault.wishes?.willLocation],
      ['DAT / Biotestamento', vault.wishes?.datLocation],
      ['Disposizioni per le esequie', vault.wishes?.funeralWishes],
      ['Donazione organi', vault.wishes?.organDonation],
      ['Chiavi di casa, auto e riserve', vault.wishes?.keysLocation],
      ['Cura di animali domestici', vault.wishes?.petsCare],
      ['Altre disposizioni', vault.wishes?.otherWishes]
    ].filter(([, val]) => String(val || '').trim().length > 0);

    if (wishFields.length > 0) {
      for (const [label, val] of wishFields) {
        html += `<div class="print-card"><h4>${escapeHtml(label)}</h4><p>${nl2br(val)}</p></div>`;
      }
    } else {
      html += `<p class="print-empty">Nessuna disposizione inserita.</p>`;
    }
    html += `</section>`;
  }

  if (opts.includeLettere && (vault.letters || []).length > 0) {
    html += `<section class="print-section"><h2>5. Lettere e Messaggi per chi resta</h2>`;
    for (const l of vault.letters) {
      html += `<div class="print-letter">
        <div class="print-letter-head"><strong>Per: ${escapeHtml(l.recipient || 'Famiglia')}</strong> — ${escapeHtml(l.title || 'Messaggio personale')}</div>
        <div class="print-letter-body">${nl2br(l.body || '')}</div>
      </div>`;
    }
    html += `</section>`;
  }

  if (opts.includeBusiness && vault.settings?.enableBusiness) {
    html += `<section class="print-section"><h2>Attività Professionale / Partita IVA</h2>`;
    const bizFields = [
      ['Denominazione / Ragione sociale', vault.business?.companyName],
      ['Partita IVA / Regime', vault.business?.vatNumber],
      ['Commercialista e Consulenti', vault.business?.accountantInfo],
      ['PEC e Fatturazione Elettronica', vault.business?.pecAndInvoicing],
      ['Scadenze ricorrenti e adempimenti', vault.business?.recurringDeadlines],
      ['Contratti attivi, clienti e fornitori', vault.business?.contractsAndClients],
      ['Istruzioni per gestione o chiusura attività', vault.business?.closureInstructions]
    ].filter(([, val]) => String(val || '').trim().length > 0);

    if (bizFields.length > 0) {
      for (const [label, val] of bizFields) {
        html += `<div class="print-card"><h4>${escapeHtml(label)}</h4><p>${nl2br(val)}</p></div>`;
      }
    } else {
      html += `<p class="print-empty">Nessuna informazione lavorativa inserita.</p>`;
    }
    html += `</section>`;
  }

  return html;
}

export function buildRecoverySheetHtml(recoveryKey, ownerName = '') {
  const today = formatDateIT(new Date().toISOString());
  return `
    <div class="print-recovery-sheet">
      <div class="print-badge">FOGLIO DI EMERGENZA — CONSERVARE IN LUOGO SICURO</div>
      <h1>Chiave di Recupero Archivio "Eredi"</h1>
      ${ownerName ? `<p class="print-owner">Archivio di: ${escapeHtml(ownerName)}</p>` : ''}
      <p>Questa chiave consente di aprire l'archivio digitale cifrato <strong>Eredi</strong> (sia dal dispositivo originale che da un file di backup <code>.eredi.json</code>) anche senza conoscere la Master Password.</p>
      <div class="print-recovery-box">${escapeHtml(recoveryKey)}</div>
      <div class="print-card">
        <h4>Come usarla in caso di necessità</h4>
        <ol>
          <li>Apri l'app <strong>Eredi</strong> sul dispositivo oppure avvia una copia dell'app e importa il file <code>.eredi.json</code>.</li>
          <li>Nella schermata di sblocco scegli <strong>"Usa Chiave di Recupero"</strong>.</li>
          <li>Inserisci il codice qui sopra (con o senza trattini) per accedere all'archivio in sicurezza.</li>
        </ol>
      </div>
      <p class="print-disclaimer">Generato il ${escapeHtml(today)}. Riponi questo foglio in una busta chiusa in cassaforte o affidalo a una persona di fiducia.</p>
    </div>
  `;
}
