// Struttura dati, categorie italiane, checklist precompilata e calcolo completezza

export const ASSET_CATEGORIES = [
  'Conto corrente / Carta',
  'Investimenti / Risparmio',
  'Immobile / Mutuo',
  'Polizza assicurativa',
  'Veicolo',
  'Documento / Cassetta di sicurezza'
];

export const DIGITAL_CATEGORIES = [
  'Dispositivo (Smartphone / PC)',
  'Password Manager',
  'Email / PEC',
  'Identità Digitale (SPID / CIE)',
  'Abbonamento da disdire',
  'Cloud / Social / Crypto'
];

export const CONTACT_ROLES = [
  'Persona di fiducia / Fiduciario',
  'Notaio',
  'Commercialista',
  'Assicuratore',
  'Medico di base',
  'Amministratore condominio',
  'Avvocato',
  'Altro'
];

export const CHECKLIST_PHASES = [
  { id: 'subito', label: 'Prime 24–48 ore' },
  { id: 'settimana', label: 'Entro i primi 7 giorni' },
  { id: 'mesi', label: 'Entro 1–12 mesi' }
];

export function createId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

export function createDefaultVault(fullName = '') {
  const now = new Date().toISOString();
  return {
    schemaVersion: 1,
    createdAt: now,
    updatedAt: now,
    profile: {
      fullName: fullName.trim(),
      fiscalCode: '',
      birthDate: '',
      address: '',
      emergencyNote: 'Questo fascicolo raccoglie tutto ciò che serve per orientarsi con calma. Inizia dalla sezione "I Primi 7 Giorni" e contatta la persona di fiducia indicata in rubrica.',
      lastReviewedAt: now
    },
    settings: {
      enableBusiness: false,
      autoLockMinutes: 15
    },
    assetCategories: [...ASSET_CATEGORIES],
    assets: [],
    digital: [],
    contacts: [],
    checklist: [
      {
        id: createId(),
        phase: 'subito',
        title: 'Richiedere il certificato di constatazione di decesso (medico) e contattare le onoranze funebri',
        note: 'Verificare le preferenze nella sezione "Volontà e Disposizioni".',
        done: false
      },
      {
        id: createId(),
        phase: 'subito',
        title: 'Avvisare la persona di fiducia / fiduciario e i familiari stretti',
        note: 'Consultare la Rubrica d\'Emergenza per i recapiti prioritari.',
        done: false
      },
      {
        id: createId(),
        phase: 'subito',
        title: 'Mettere al sicuro chiavi di casa, documenti originali, smartphone e dispositivi principali',
        note: 'Non formattare né disattivare subito la SIM: serve per eventuali codici SMS bancari o di recupero.',
        done: false
      },
      {
        id: createId(),
        phase: 'settimana',
        title: 'Richiedere più copie del certificato di morte e dell\'estratto per riassunto al Comune',
        note: 'Serviranno per banche, assicurazioni, INPS e volture utenze.',
        done: false
      },
      {
        id: createId(),
        phase: 'settimana',
        title: 'Verificare l\'esistenza di un testamento (olografo in casa o depositato dal notaio)',
        note: 'Controllare la voce dedicata in "Volontà e Disposizioni".',
        done: false
      },
      {
        id: createId(),
        phase: 'settimana',
        title: 'Comunicare il decesso alle banche e richiedere la lettera di sussistenza',
        note: 'Attenzione: i conti monointestati vengono congelati fino alla successione; verificare prima eventuali addebiti automatici.',
        done: false
      },
      {
        id: createId(),
        phase: 'settimana',
        title: 'Verificare polizze vita, infortuni o coperture collegate a mutui/carte',
        note: 'Le polizze vita spesso non rientrano nell\'asse ereditario e vanno richieste direttamente alla compagnia.',
        done: false
      },
      {
        id: createId(),
        phase: 'mesi',
        title: 'Gestire INPS (pensione di reversibilità / ratei maturati) e datore di lavoro (TFR)',
        note: 'Possibile farsi assistere da un patronato o dal commercialista.',
        done: false
      },
      {
        id: createId(),
        phase: 'mesi',
        title: 'Volturare o disdire utenze domestiche, affitti, abbonamenti digitali e telefonia',
        note: 'Usare l\'elenco in "Eredità Digitale" per evitare addebiti ricorrenti.',
        done: false
      },
      {
        id: createId(),
        phase: 'mesi',
        title: 'Presentare la Dichiarazione di Successione all\'Agenzia delle Entrate (entro 12 mesi)',
        note: 'Obbligatoria in presenza di immobili o patrimoni mobiliari sopra soglia; rivolgersi a CAF, commercialista o notaio.',
        done: false
      }
    ],
    wishes: {
      funeralWishes: '',
      willLocation: '',
      datLocation: '',
      organDonation: '',
      petsCare: '',
      keysLocation: '',
      otherWishes: ''
    },
    letters: [],
    business: {
      companyName: '',
      vatNumber: '',
      accountantInfo: '',
      pecAndInvoicing: '',
      recurringDeadlines: '',
      contractsAndClients: '',
      closureInstructions: ''
    }
  };
}

export function calculateCompletion(vault) {
  const sections = [];

  // 1. Profilo & Contatti
  const profileFilled = Boolean(vault.profile?.fullName);
  const contactsCount = (vault.contacts || []).length;
  const rubricaScore = Math.min(100, (profileFilled ? 30 : 0) + Math.min(contactsCount, 3) * 23 + (contactsCount >= 3 ? 1 : 0));
  sections.push({
    id: 'primi7',
    label: 'Primi 7 Giorni & Rubrica',
    score: rubricaScore,
    detail: contactsCount === 0
      ? 'Aggiungi almeno un referente di fiducia'
      : `${contactsCount} contatt${contactsCount === 1 ? 'o' : 'i'} in rubrica`
  });

  // 2. Patrimonio & Documenti
  const assetsCount = (vault.assets || []).length;
  const assetsScore = Math.min(100, assetsCount * 25);
  sections.push({
    id: 'patrimonio',
    label: 'Patrimonio & Documenti',
    score: assetsScore,
    detail: assetsCount === 0
      ? 'Nessun conto, immobile o polizza registrati'
      : `${assetsCount} element${assetsCount === 1 ? 'o' : 'i'} registrat${assetsCount === 1 ? 'o' : 'i'}`
  });

  // 3. Eredità Digitale
  const digitalCount = (vault.digital || []).length;
  const digitalScore = Math.min(100, digitalCount * 25);
  sections.push({
    id: 'digitale',
    label: 'Eredità Digitale & Accessi',
    score: digitalScore,
    detail: digitalCount === 0
      ? 'Indica almeno telefono, email o password manager'
      : `${digitalCount} access${digitalCount === 1 ? 'o' : 'i'} mappat${digitalCount === 1 ? 'o' : 'i'}`
  });

  // 4. Volontà & Lettere
  const wishesValues = Object.values(vault.wishes || {}).filter((v) => String(v || '').trim().length > 0);
  const lettersCount = (vault.letters || []).length;
  const wishesScore = Math.min(100, wishesValues.length * 25 + (lettersCount > 0 ? 25 : 0));
  sections.push({
    id: 'volonta',
    label: 'Volontà & Lettere',
    score: wishesScore,
    detail: wishesValues.length === 0 && lettersCount === 0
      ? 'Nessuna disposizione o lettera inserita'
      : `${wishesValues.length} disposizion${wishesValues.length === 1 ? 'e' : 'i'}, ${lettersCount} letter${lettersCount === 1 ? 'a' : 'e'}`
  });

  // 5. Partita IVA (opzionale)
  if (vault.settings?.enableBusiness) {
    const bizValues = Object.values(vault.business || {}).filter((v) => String(v || '').trim().length > 0);
    const bizScore = Math.min(100, Math.round((bizValues.length / 4) * 100));
    sections.push({
      id: 'attivita',
      label: 'Attività / Partita IVA',
      score: bizScore,
      detail: bizValues.length === 0
        ? 'Compila i riferimenti dell\'attività'
        : `${bizValues.length} camp${bizValues.length === 1 ? 'o' : 'i'} compilat${bizValues.length === 1 ? 'o' : 'i'}`
    });
  }

  const total = sections.length
    ? Math.round(sections.reduce((acc, s) => acc + s.score, 0) / sections.length)
    : 0;

  return { total, sections };
}

export function formatDateIT(isoString) {
  if (!isoString) return '—';
  try {
    return new Intl.DateTimeFormat('it-IT', {
      day: '2-digit',
      month: 'long',
      year: 'numeric'
    }).format(new Date(isoString));
  } catch {
    return isoString.slice(0, 10);
  }
}
