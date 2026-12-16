'use strict';

const crypto = require('node:crypto');

/**
 * Hash a password using Node's built-in scrypt with a random 16-byte salt.
 * Returns format: "saltHex:hashHex"
 */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `${salt}:${derived.toString('hex')}`;
}

/**
 * Constant-time verification of a password against a stored "saltHex:hashHex".
 */
function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hashHex] = stored.split(':');
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(hashHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Generate a cryptographically secure random session token.
 */
function generateToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

/**
 * Generate a random object storage key (UUID).
 */
function generateId() {
  return crypto.randomUUID();
}

/**
 * SHA-256 hex digest of a string or buffer.
 */
function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Validate password complexity requirements:
 * - Minimum 8 characters
 * - At least one uppercase letter
 * - At least one lowercase letter
 * - At least one digit
 * - At least one special symbol
 */
function validatePasswordStrength(password) {
  const errors = [];
  if (typeof password !== 'string' || password.length < 8) {
    errors.push("Parol kamida 8 ta belgidan iborat bo'lishi kerak");
  }
  if (!/[A-Z]/.test(password || '')) {
    errors.push("Kamida bitta katta harf (A-Z) bo'lishi kerak");
  }
  if (!/[a-z]/.test(password || '')) {
    errors.push("Kamida bitta kichik harf (a-z) bo'lishi kerak");
  }
  if (!/[0-9]/.test(password || '')) {
    errors.push("Kamida bitta raqam (0-9) bo'lishi kerak");
  }
  if (!/[^A-Za-z0-9]/.test(password || '')) {
    errors.push("Kamida bitta maxsus belgi (!@#$%^&*...) bo'lishi kerak");
  }
  return {
    valid: errors.length === 0,
    errors,
  };
}

function validateEmail(email) {
  if (typeof email !== 'string') return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
}

function validateUsername(username) {
  if (typeof username !== 'string') return false;
  return /^[a-zA-Z0-9_.-]{3,32}$/.test(username.trim());
}

module.exports = {
  hashPassword,
  verifyPassword,
  generateToken,
  generateId,
  sha256,
  validatePasswordStrength,
  validateEmail,
  validateUsername,
};
