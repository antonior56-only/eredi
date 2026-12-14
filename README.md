# Eredi — Custodia Familiare (PWA Local-First)

Applicazione web progressiva (PWA) **100% locale, offline e cifrata** per organizzare in modo ordinato tutto ciò che può servire ai propri familiari in caso di emergenza o assenza: documenti, patrimonio, eredità digitale, rubrica d'emergenza, checklist italiana dei "Primi 7 giorni", volontà, lettere e (opzionalmente) Partita IVA.

## Caratteristiche principali
- **Zero-Knowledge & Local-First:** tutti i dati sono cifrati nel browser con **AES-256-GCM** e **PBKDF2-SHA256** (310.000 iterazioni) tramite Web Crypto API nativa e salvati in IndexedDB. Nessun server esterno, nessun account, nessuna dipendenza di terze parti.
- **Chiave di Recupero stampabile:** al primo avvio viene generata una chiave `EREDI-XXXX-...` stampabile come *Foglio di Emergenza* da conservare in busta chiusa o cassaforte, che consente ai familiari di aprire l'archivio anche senza conoscere la Master Password.
- **Backup Cifrato (`.eredi.json`):** esporta e importa l'intero archivio in un singolo file cifrato, sicuro da conservare su chiavetta USB, NAS o cloud personale.
- **Fascicolo Stampabile / PDF (A4):** genera un fascicolo pulito e impaginato selezionando le sezioni desiderate, pronto da stampare su carta o salvare come PDF dal browser.
- **Modalità "Vista Erede" (Sola Lettura):** interfaccia semplificata senza pulsanti di modifica per consultare il fascicolo con calma.

## Come avviare l'app su Windows
1. Fai doppio clic su **`avvia.bat`** (apre automaticamente `http://127.0.0.1:8080` nel browser).
2. In alternativa, da terminale nella cartella del progetto:
   ```powershell
   py -m http.server 8080 --bind 127.0.0.1
   ```
   e apri `http://127.0.0.1:8080`.
3. Per installarla come app sul desktop o sul telefono (se pubblicata su HTTPS, es. GitHub Pages privato/locale), usa l'icona **"Installa app"** nella barra del browser.

> **Nota:** non aprire direttamente `index.html` tramite `file://`, perché i browser disattivano la Web Crypto API e il Service Worker fuori da `localhost` o `https://`.
