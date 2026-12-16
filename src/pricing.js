'use strict';

const MB = 1024 * 1024;
const GB = 1024 * 1024 * 1024;

const BONUS_BYTES = 500 * MB; // 500 MB
const BONUS_DAYS = 30; // 1 month

const PLANS = [
  // Oylik (Monthly) plans
  {
    id: 'monthly_1gb',
    type: 'monthly',
    label: '1 GB Oylik',
    gb: 1,
    bytes: 1 * GB,
    priceUsd: 1,
    durationDays: 30,
    badge: 'Boshlang\'ich',
    description: 'Kundalik hujjatlar va muhim fayllar uchun qulay oylik tarif',
  },
  {
    id: 'monthly_5gb',
    type: 'monthly',
    label: '5 GB Oylik',
    gb: 5,
    bytes: 5 * GB,
    priceUsd: 4,
    durationDays: 30,
    badge: 'Ommabop',
    description: 'Rasmlar va loyihalar uchun hamyonbop oylik xotira',
  },
  {
    id: 'monthly_10gb',
    type: 'monthly',
    label: '10 GB Oylik',
    gb: 10,
    bytes: 10 * GB,
    priceUsd: 7,
    durationDays: 30,
    badge: 'Tavsiya etiladi',
    description: 'Katta hajmli fayllar va bir nechta bucketlar uchun ideal',
  },
  {
    id: 'monthly_25gb',
    type: 'monthly',
    label: '25 GB Oylik',
    gb: 25,
    bytes: 25 * GB,
    priceUsd: 15,
    durationDays: 30,
    badge: 'Pro',
    description: 'Kreativ media, arxivlar va jamoaviy ishlar uchun kuchli xotira',
  },
  {
    id: 'monthly_50gb',
    type: 'monthly',
    label: '50 GB Oylik',
    gb: 50,
    bytes: 50 * GB,
    priceUsd: 25,
    durationDays: 30,
    badge: 'Biznes',
    description: 'Maksimal tezlik va keng hajmdagi shifrlangan bulut xotirasi',
  },

  // Doimiy (Permanent / Lifetime) plans
  {
    id: 'permanent_1gb',
    type: 'permanent',
    label: '1 GB Doimiy',
    gb: 1,
    bytes: 1 * GB,
    priceUsd: 4,
    durationDays: null,
    badge: 'Umrbod',
    description: 'Bir marta to\'lang — 1 GB shifrlangan xotiradan umrbod foydalaning',
  },
  {
    id: 'permanent_5gb',
    type: 'permanent',
    label: '5 GB Doimiy',
    gb: 5,
    bytes: 5 * GB,
    priceUsd: 15,
    durationDays: null,
    badge: 'Tejamkor',
    description: 'Oylik to\'lovlarsiz 5 GB doimiy bulutli xotira',
  },
  {
    id: 'permanent_10gb',
    type: 'permanent',
    label: '10 GB Doimiy',
    gb: 10,
    bytes: 10 * GB,
    priceUsd: 25,
    durationDays: null,
    badge: 'Eng foydali',
    description: 'Uzoq muddatli shaxsiy arxiv va media fayllar uchun eng zo\'r tanlov',
  },
  {
    id: 'permanent_25gb',
    type: 'permanent',
    label: '25 GB Doimiy',
    gb: 25,
    bytes: 25 * GB,
    priceUsd: 45,
    durationDays: null,
    badge: 'Pro Umrbod',
    description: '25 GB cheklanmagan muddatli shifrlangan S3 xotira',
  },
  {
    id: 'permanent_50gb',
    type: 'permanent',
    label: '50 GB Doimiy',
    gb: 50,
    bytes: 50 * GB,
    priceUsd: 75,
    durationDays: null,
    badge: 'Maksimal',
    description: '50 GB doimiy bulut xotirasi — bir martalik investitsiya, abadiy himoya',
  },
];

function getPlanById(planId) {
  return PLANS.find((p) => p.id === planId) || null;
}

/**
 * Calculate live storage quota breakdown for a user.
 */
function calculateUserQuota(db, userId) {
  const nowIso = new Date().toISOString();
  const user = db
    .prepare(
      'SELECT id, bonus_bytes, bonus_expires_at, created_at FROM users WHERE id = ?'
    )
    .get(userId);

  if (!user) return null;

  const bonusActive = user.bonus_expires_at > nowIso;
  const activeBonusBytes = bonusActive ? Number(user.bonus_bytes) : 0;

  const purchases = db
    .prepare(
      `SELECT id, plan_id, plan_type, plan_label, storage_bytes, price_usd, purchased_at, expires_at
       FROM storage_purchases
       WHERE user_id = ?
       ORDER BY purchased_at DESC`
    )
    .all(userId);

  let monthlyBytes = 0;
  let permanentBytes = 0;
  let totalSpentUsd = 0;
  const activePlans = [];

  for (const p of purchases) {
    totalSpentUsd += Number(p.price_usd);
    const isPermanent = p.plan_type === 'permanent';
    const isActive = isPermanent || (p.expires_at && p.expires_at > nowIso);

    if (isActive) {
      if (isPermanent) {
        permanentBytes += Number(p.storage_bytes);
      } else {
        monthlyBytes += Number(p.storage_bytes);
      }
      activePlans.push({ ...p, active: true });
    }
  }

  const usageRow = db
    .prepare(
      `SELECT COALESCE(SUM(size_bytes), 0) AS used_bytes, COUNT(*) AS object_count
       FROM objects
       WHERE user_id = ?`
    )
    .get(userId);

  const bucketRow = db
    .prepare('SELECT COUNT(*) AS bucket_count FROM buckets WHERE user_id = ?')
    .get(userId);

  const totalBytes = activeBonusBytes + monthlyBytes + permanentBytes;
  const usedBytes = Number(usageRow.used_bytes || 0);
  const freeBytes = Math.max(0, totalBytes - usedBytes);
  const usedPercent = totalBytes > 0 ? Math.min(100, (usedBytes / totalBytes) * 100) : 0;

  const msRemaining = bonusActive
    ? Math.max(0, new Date(user.bonus_expires_at).getTime() - Date.now())
    : 0;
  const bonusDaysRemaining = Math.ceil(msRemaining / (24 * 60 * 60 * 1000));

  return {
    bonusBytes: activeBonusBytes,
    bonusOriginalBytes: Number(user.bonus_bytes),
    bonusActive,
    bonusExpiresAt: user.bonus_expires_at,
    bonusDaysRemaining,
    monthlyBytes,
    permanentBytes,
    totalBytes,
    usedBytes,
    freeBytes,
    usedPercent: Number(usedPercent.toFixed(2)),
    objectCount: Number(usageRow.object_count || 0),
    bucketCount: Number(bucketRow.bucket_count || 0),
    totalSpentUsd: Number(totalSpentUsd.toFixed(2)),
    activePlans,
    purchases,
  };
}

module.exports = {
  MB,
  GB,
  BONUS_BYTES,
  BONUS_DAYS,
  PLANS,
  getPlanById,
  calculateUserQuota,
};
