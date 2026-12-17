'use strict';

const { generateId } = require('../crypto');
const { PLANS, getPlanById, calculateUserQuota } = require('../pricing');
const { getAuthenticatedUser, sendJson, readJsonBody } = require('../auth');
const { getServerCapacity } = require('../db');

function luhnOk(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/**
 * VISA karta tekshiruvi. CVV va amal qilish muddati faqat tekshiriladi,
 * hech qachon bazaga yozilmaydi (faqat oxirgi 4 raqam saqlanadi).
 */
function validateVisa(cardNumber, expiry, cvv) {
  const digits = String(cardNumber || '').replace(/\D/g, '');
  if (!/^4\d{15}$/.test(digits)) {
    return { ok: false, error: "Faqat VISA karta qabul qilinadi: 4 bilan boshlanuvchi 16 ta raqam kiriting" };
  }
  if (!luhnOk(digits)) {
    return { ok: false, error: "Karta raqami noto'g'ri (tekshiruv raqami mos kelmadi)" };
  }
  const m = String(expiry || '').match(/^(\d{2})\/(\d{2})$/);
  if (!m || Number(m[1]) < 1 || Number(m[1]) > 12) {
    return { ok: false, error: "Amal qilish muddatini OO/YY ko'rinishida kiriting" };
  }
  const expEnd = new Date(2000 + Number(m[2]), Number(m[1]), 1); // oy oxiridan keyingi kun
  if (expEnd <= new Date()) {
    return { ok: false, error: "Kartaning amal qilish muddati tugagan" };
  }
  if (!/^\d{3}$/.test(String(cvv || ''))) {
    return { ok: false, error: "CVV kodi 3 ta raqamdan iborat bo'lishi kerak" };
  }
  return { ok: true, digits };
}

async function handleBillingRoutes(db, req, res, pathname) {
  // Public endpoint to list all monthly & permanent storage plans
  if (req.method === 'GET' && pathname === '/api/plans') {
    return sendJson(res, 200, { plans: PLANS });
  }

  if (!pathname.startsWith('/api/billing')) return false;

  const user = getAuthenticatedUser(db, req);
  if (!user) {
    return sendJson(res, 401, { error: 'Avtorizatsiya talab qilinadi' });
  }

  // Purchase a monthly or permanent storage plan
  if (req.method === 'POST' && pathname === '/api/billing/purchase') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { error: "Noto'g'ri so'rov formati" });
    }

    const plan = getPlanById(body.planId);
    if (!plan) {
      return sendJson(res, 404, { error: 'Tanlangan tarif topilmadi' });
    }

    // Faqat VISA kartalari qabul qilinadi (Uzcard / Humo o'chirilgan)
    const paymentMethod = 'visa';
    const check = validateVisa(body.cardNumber, body.expiry, body.cvv);
    if (!check.ok) {
      return sendJson(res, 400, { error: check.error });
    }
    const rawCard = check.digits;

    // Server xotirasida bu tarif uchun joy bormi?
    if (getServerCapacity(db).freeBytes < plan.bytes) {
      return sendJson(res, 507, { error: "Serverda bu tarif uchun yetarli bo'sh joy qolmadi" });
    }
    const cardLast4 = rawCard.slice(-4);

    const now = new Date();
    const expiresAt =
      plan.type === 'monthly'
        ? new Date(now.getTime() + plan.durationDays * 24 * 60 * 60 * 1000).toISOString()
        : null;

    const purchaseId = generateId();

    db.prepare(
      `INSERT INTO storage_purchases
       (id, user_id, plan_id, plan_type, plan_label, storage_bytes, price_usd, payment_method, card_last4, purchased_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      purchaseId,
      user.id,
      plan.id,
      plan.type,
      plan.label,
      plan.bytes,
      plan.priceUsd,
      paymentMethod,
      cardLast4,
      now.toISOString(),
      expiresAt
    );

    const quota = calculateUserQuota(db, user.id);

    return sendJson(res, 201, {
      message: `${plan.label} tarifi muvaffaqiyatli faollashtirildi!`,
      purchase: {
        id: purchaseId,
        planId: plan.id,
        planType: plan.type,
        planLabel: plan.label,
        storageBytes: plan.bytes,
        priceUsd: plan.priceUsd,
        paymentMethod,
        cardLast4,
        purchasedAt: now.toISOString(),
        expiresAt,
      },
      quota,
    });
  }

  // Get purchase history
  if (req.method === 'GET' && pathname === '/api/billing/history') {
    const quota = calculateUserQuota(db, user.id);
    return sendJson(res, 200, {
      purchases: quota.purchases,
      totalSpentUsd: quota.totalSpentUsd,
    });
  }

  return false;
}

module.exports = { handleBillingRoutes };
