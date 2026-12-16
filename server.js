const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const DB_PATH = path.join(__dirname, 's3_db.json');
const STORAGE_DIR = path.join(__dirname, 's3_storage');

if (!fs.existsSync(STORAGE_DIR)) {
  fs.mkdirSync(STORAGE_DIR, { recursive: true });
}

if (!fs.existsSync(DB_PATH)) {
  const initialDb = {
    users: [
      {
        id: 'admin-1',
        name: 'Admin',
        email: 'admin@buluts3.uz',
        password: 'admin123',
        role: 'admin',
        plan: 'Enterprise',
        quotaBytes: 0
      }
    ],
    files: []
  };
  fs.writeFileSync(DB_PATH, JSON.stringify(initialDb, null, 2));
}

function readDb() {
  return JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
}

function writeDb(data) {
  fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2));
}

// 1. RO'YXATDAN O'TISH (Har bir yangi foydalanuvchiga 500 MB bonus ajratiladi)
app.post('/api/auth/register', (req, res) => {
  const { name, email, password, plan } = req.body;
  if (!name || !email || !password) {
    return res.status(400).json({ error: 'Barcha maydonlarni to‘ldiring!' });
  }

  const db = readDb();
  if (db.users.find(u => u.email === email)) {
    return res.status(400).json({ error: 'Bu email allaqachon ro‘yxatdan o‘tgan!' });
  }

  const BONUS_500_MB = 500 * 1024 * 1024; // 524,288,000 bayt
  const newUser = {
    id: 'user-' + Date.now(),
    name,
    email,
    password,
    role: 'user',
    plan: plan || 'S3 Standard (500 MB Bonus)',
    quotaBytes: BONUS_500_MB,
    createdAt: new Date().toISOString()
  };

  db.users.push(newUser);
  writeDb(db);

  const token = Buffer.from(`${newUser.id}:${newUser.email}`).toString('base64');
  res.json({
    message: 'Muvaffaqiyatli ro‘yxatdan o‘tdingiz! Sizga 500 MB bonus ajratildi.',
    token,
    user: { id: newUser.id, name: newUser.name, email: newUser.email, role: newUser.role, plan: newUser.plan }
  });
});

// 2. KIRISH (LOGIN)
app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body;
  const db = readDb();
  const user = db.users.find(u => u.email === email && u.password === password);

  if (!user) {
    return res.status(401).json({ error: 'Email yoki parol noto‘g‘ri!' });
  }

  const token = Buffer.from(`${user.id}:${user.email}`).toString('base64');
  res.json({
    token,
    user: { id: user.id, name: user.name, email: user.email, role: user.role, plan: user.plan }
  });
});

// 3. TARIF SOTIB OLISH (Uzcard va Humo kartalari uchun CVV talab qilinmaydi)
app.post('/api/billing/pay', (req, res) => {
  const { email, planName, cardNumber, expiry, cvv, paymentSystem } = req.body;
  if (!cardNumber || !expiry) {
    return res.status(400).json({ error: 'Karta raqami va amal qilish muddatini kiriting!' });
  }

  const cleanCard = cardNumber.replace(/\s+/g, '');
  const isUzcardOrHumo =
    paymentSystem === 'uzcard' ||
    paymentSystem === 'humo' ||
    cleanCard.startsWith('8600') ||
    cleanCard.startsWith('5614') ||
    cleanCard.startsWith('9860');

  if (cleanCard.length !== 16) {
    return res.status(400).json({ error: 'Karta raqami 16 xonali bo‘lishi kerak!' });
  }

  // Faqat xalqaro kartalar (Visa/Mastercard) uchun CVV majburiy
  if (!isUzcardOrHumo && (!cvv || cvv.length < 3)) {
    return res.status(400).json({ error: 'Visa/Mastercard uchun 3 xonali CVV kodini kiriting!' });
  }

  const db = readDb();
  const user = db.users.find(u => u.email === email);
  if (user && planName) {
    user.plan = planName;
    writeDb(db);
  }

  res.json({
    success: true,
    message: 'To‘lov tasdiqlandi va xotira tarifi faollashtirildi!'
  });
});

// 4. FAYL YUKLASH (500 MB gacha Stream orqali)
app.post('/api/storage/upload', (req, res) => {
  const fileName = req.query.name || 'fayl_' + Date.now();
  const bucket = req.query.bucket || 'asosiy-bucket';
  const ownerEmail = req.query.email || 'user@buluts3.uz';

  const MAX_BYTES = 500 * 1024 * 1024;
  const contentLength = parseInt(req.headers['content-length'] || '0', 10);

  if (contentLength > MAX_BYTES) {
    return res.status(413).json({ error: 'Fayl hajmi 500 MB limitdan oshib ketdi!' });
  }

  const fileId = crypto.randomUUID();
  const storedFileName = `${fileId}_${path.basename(fileName)}`;
  const filePath = path.join(STORAGE_DIR, storedFileName);

  const writeStream = fs.createWriteStream(filePath);
  let uploadedBytes = 0;

  req.on('data', chunk => {
    uploadedBytes += chunk.length;
    if (uploadedBytes > MAX_BYTES) {
      writeStream.destroy();
      fs.unlink(filePath, () => {});
      return res.status(413).json({ error: '500 MB limitdan oshdi!' });
    }
  });

  req.pipe(writeStream);

  writeStream.on('finish', () => {
    const db = readDb();
    const fileRecord = {
      id: fileId,
      name: fileName,
      storedName: storedFileName,
      bucket,
      ownerEmail,
      size: uploadedBytes,
      uploadedAt: new Date().toISOString()
    };
    db.files.push(fileRecord);
    writeDb(db);

    res.json({ message: 'Fayl muvaffaqiyatli yuklandi', file: fileRecord });
  });

  writeStream.on('error', err => {
    res.status(500).json({ error: 'Faylni saqlashda xatolik: ' + err.message });
  });
});

// 5. FAYLLAR RO'YXATI
app.get('/api/storage/files', (req, res) => {
  const db = readDb();
  res.json(db.files || []);
});

// 6. FAYLNI YUKLAB OLISH
app.get('/api/storage/download/:id', (req, res) => {
  const db = readDb();
  const file = db.files.find(f => f.id === req.params.id);
  if (!file) return res.status(404).json({ error: 'Fayl topilmadi' });

  const filePath = path.join(STORAGE_DIR, file.storedName);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Server diskida fayl yo‘q' });

  res.download(filePath, file.name);
});

// 7. FAYLNI O'CHIRISH
app.delete('/api/storage/files/:id', (req, res) => {
  const db = readDb();
  const idx = db.files.findIndex(f => f.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Fayl topilmadi' });

  const [deleted] = db.files.splice(idx, 1);
  const filePath = path.join(STORAGE_DIR, deleted.storedName);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);

  writeDb(db);
  res.json({ message: 'Fayl o‘chirildi' });
});

// 8. ADMIN PANEL STATISTIKASI (Har bir foydalanuvchi uchun 500 MB bonus umumiy xotiradan ayiriladi)
app.get('/api/admin/stats', (req, res) => {
  const db = readDb();
  const users = db.users || [];
  const files = db.files || [];

  const TOTAL_SERVER_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB
  const BONUS_BYTES_PER_USER = 500 * 1024 * 1024;    // 500 MB = 524,288,000 bayt

  const regularUsers = users.filter(u => u.role !== 'admin');
  const usersCount = regularUsers.length;

  // Ishlatsa ham, ishlatmasa ham umumiy server xotirasidan ayiriladigan 500 MB lar
  const reservedBonusBytes = usersCount * BONUS_BYTES_PER_USER;
  const actualUploadedBytes = files.reduce((sum, f) => sum + (f.size || 0), 0);
  const remainingFreeBytes = Math.max(0, TOTAL_SERVER_BYTES - reservedBonusBytes);

  res.json({
    usersCount,
    users: regularUsers.map(u => ({
      id: u.id,
      name: u.name,
      email: u.email,
      plan: u.plan,
      bonusMB: 500
    })),
    totalServerMB: Math.round(TOTAL_SERVER_BYTES / (1024 * 1024)),
    reservedBonusMB: Math.round(reservedBonusBytes / (1024 * 1024)),
    actualUploadedMB: +(actualUploadedBytes / (1024 * 1024)).toFixed(2),
    remainingFreeMB: Math.round(remainingFreeBytes / (1024 * 1024))
  });
});

// Sahifa marshrutlari (/dashboard va /admin kengaytmasiz ham ochilishi uchun)
app.get('/dashboard', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'dashboard.html'));
});

app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.listen(PORT, () => {
  console.log(`BulutS3 serveri http://localhost:${PORT} portida ishga tushdi`);
});