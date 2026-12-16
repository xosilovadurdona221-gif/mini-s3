/**
 * BulutS3 Client-Side Zero-Knowledge Cryptography (Web Crypto API)
 *
 * Architecture:
 * - Each user has a randomly generated 256-bit AES-GCM Vault Key.
 * - On registration, the Vault Key is wrapped (encrypted) using a Key Encryption Key (KEK)
 *   derived from the user's password via PBKDF2-HMAC-SHA256 (150,000 iterations) + random salt.
 * - Only the wrapped vault key & salt are stored on the server.
 * - Every bucket name, bucket description, filename, file description, MIME type, and file binary
 *   is encrypted in the browser with AES-256-GCM + unique 96-bit random IV before leaving the device.
 * - Neither the server nor any administrator can decrypt or inspect user files.
 */
(function (global) {
  'use strict';

  const VAULT_SESSION_KEY = 'buluts3_vault_key_b64';
  const PBKDF2_ITERATIONS = 150000;

  function bytesToBase64(bytes) {
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < arr.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, arr.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  function base64ToBytes(b64) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function randomBytes(len) {
    const buf = new Uint8Array(len);
    crypto.getRandomValues(buf);
    return buf;
  }

  async function deriveKek(password, saltBytes) {
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey(
      'raw',
      enc.encode(password),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    return crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: saltBytes,
        iterations: PBKDF2_ITERATIONS,
        hash: 'SHA-256',
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  /**
   * Generate a brand new 256-bit vault key for registration and wrap it with the user's password.
   */
  async function createWrappedVaultKey(password) {
    const encSaltBytes = randomBytes(16);
    const wrapIvBytes = randomBytes(12);
    const rawVaultKey = randomBytes(32); // 256-bit master vault key

    const kek = await deriveKek(password, encSaltBytes);
    const wrappedBuf = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: wrapIvBytes },
      kek,
      rawVaultKey
    );

    const rawVaultKeyB64 = bytesToBase64(rawVaultKey);
    sessionStorage.setItem(VAULT_SESSION_KEY, rawVaultKeyB64);

    return {
      encSalt: bytesToBase64(encSaltBytes),
      wrappedVaultKey: bytesToBase64(new Uint8Array(wrappedBuf)),
      wrapIv: bytesToBase64(wrapIvBytes),
    };
  }

  /**
   * Unwrap the user's vault key on login / unlock and store it in sessionStorage for the current tab.
   */
  async function unlockVaultKey(password, encSaltB64, wrappedVaultKeyB64, wrapIvB64) {
    const saltBytes = base64ToBytes(encSaltB64);
    const wrappedBytes = base64ToBytes(wrappedVaultKeyB64);
    const wrapIvBytes = base64ToBytes(wrapIvB64);

    const kek = await deriveKek(password, saltBytes);
    const rawBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: wrapIvBytes },
      kek,
      wrappedBytes
    );

    const rawVaultKeyB64 = bytesToBase64(new Uint8Array(rawBuf));
    sessionStorage.setItem(VAULT_SESSION_KEY, rawVaultKeyB64);
    return getSessionVaultKey();
  }

  function hasSessionVaultKey() {
    return Boolean(sessionStorage.getItem(VAULT_SESSION_KEY));
  }

  function clearSessionVaultKey() {
    sessionStorage.removeItem(VAULT_SESSION_KEY);
  }

  async function getSessionVaultKey() {
    const b64 = sessionStorage.getItem(VAULT_SESSION_KEY);
    if (!b64) return null;
    const rawBytes = base64ToBytes(b64);
    return crypto.subtle.importKey(
      'raw',
      rawBytes,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function encryptText(vaultKey, plaintext) {
    const iv = randomBytes(12);
    const data = new TextEncoder().encode(String(plaintext || ''));
    const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, vaultKey, data);
    return {
      ciphertext: bytesToBase64(new Uint8Array(cipherBuf)),
      iv: bytesToBase64(iv),
    };
  }

  async function decryptText(vaultKey, ciphertextB64, ivB64) {
    if (!ciphertextB64 || !ivB64) return '';
    try {
      const iv = base64ToBytes(ivB64);
      const cipherBytes = base64ToBytes(ciphertextB64);
      const plainBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv },
        vaultKey,
        cipherBytes
      );
      return new TextDecoder().decode(plainBuf);
    } catch {
      return '[Shifrlangan ma\'lumot]';
    }
  }

  async function encryptBuffer(vaultKey, arrayBuffer) {
    const iv = randomBytes(12);
    const cipherBuf = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      vaultKey,
      arrayBuffer
    );
    return {
      ciphertextBuffer: cipherBuf,
      iv: bytesToBase64(iv),
    };
  }

  async function decryptBuffer(vaultKey, cipherArrayBuffer, ivB64) {
    const iv = base64ToBytes(ivB64);
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv }, vaultKey, cipherArrayBuffer);
  }

  global.BulutCrypto = {
    bytesToBase64,
    base64ToBytes,
    createWrappedVaultKey,
    unlockVaultKey,
    hasSessionVaultKey,
    clearSessionVaultKey,
    getSessionVaultKey,
    encryptText,
    decryptText,
    encryptBuffer,
    decryptBuffer,
  };
})(window);
