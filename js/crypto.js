// Crittografia locale Zero-Knowledge tramite Web Crypto API (AES-256-GCM + PBKDF2-SHA256)

const PBKDF2_ITERATIONS = 310000;
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function isCryptoAvailable() {
  return Boolean(window.crypto && window.crypto.subtle);
}

function toBase64(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function fromBase64(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function generateRecoveryKey() {
  const randomBytes = new Uint8Array(20);
  crypto.getRandomValues(randomBytes);
  let raw = '';
  for (let i = 0; i < randomBytes.length; i++) {
    raw += RECOVERY_ALPHABET[randomBytes[i] % RECOVERY_ALPHABET.length];
  }
  const groups = raw.match(/.{1,4}/g) || [];
  return `EREDI-${groups.join('-')}`;
}

export function normalizeRecoveryKey(input) {
  return String(input || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/^EREDI/, '');
}

async function deriveKEK(secret, saltBytes, iterations = PBKDF2_ITERATIONS) {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations,
      hash: 'SHA-256'
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function generateDEK() {
  return crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
}

export async function wrapDEK(dek, secret) {
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(salt);
  crypto.getRandomValues(iv);

  const kek = await deriveKEK(secret, salt, PBKDF2_ITERATIONS);
  const rawDek = await crypto.subtle.exportKey('raw', dek);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    kek,
    rawDek
  );

  return {
    salt: toBase64(salt),
    iv: toBase64(iv),
    ciphertext: toBase64(ciphertext),
    iterations: PBKDF2_ITERATIONS
  };
}

export async function unwrapDEK(wrapped, secret) {
  const salt = fromBase64(wrapped.salt);
  const iv = fromBase64(wrapped.iv);
  const ciphertext = fromBase64(wrapped.ciphertext);
  const iterations = wrapped.iterations || PBKDF2_ITERATIONS;

  const kek = await deriveKEK(secret, salt, iterations);
  const rawDek = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    kek,
    ciphertext
  );

  return crypto.subtle.importKey(
    'raw',
    rawDek,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
}

export async function encryptVault(dataObj, dek) {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);

  const plaintext = textEncoder.encode(JSON.stringify(dataObj));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    dek,
    plaintext
  );

  return {
    iv: toBase64(iv),
    ciphertext: toBase64(ciphertext)
  };
}

export async function decryptVault(payload, dek) {
  const iv = fromBase64(payload.iv);
  const ciphertext = fromBase64(payload.ciphertext);

  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    dek,
    ciphertext
  );

  return JSON.parse(textDecoder.decode(decrypted));
}

export function evaluatePasswordStrength(password) {
  const p = String(password || '');
  let score = 0;
  if (p.length >= 8) score++;
  if (p.length >= 12) score++;
  if (/[a-z]/.test(p) && /[A-Z]/.test(p)) score++;
  if (/\d/.test(p)) score++;
  if (/[^A-Za-z0-9]/.test(p)) score++;

  if (p.length < 8) return { level: 'weak', label: 'Troppo corta (minimo 8 caratteri)', percent: 20 };
  if (score <= 2) return { level: 'weak', label: 'Debole — aggiungi numeri o simboli', percent: 40 };
  if (score === 3) return { level: 'medium', label: 'Discreta — consigliati 12+ caratteri', percent: 70 };
  return { level: 'strong', label: 'Robusta', percent: 100 };
}
