# BulutS3 — End-to-End Shifrlangan Bulutli Xotira Tizimi

Amazon S3 arxitekturasi asosida yaratilgan zamonaviy, zero-knowledge shifrlangan bulutli xotira tizimi.

## Asosiy Imkoniyatlar

- **Zero-Knowledge End-to-End Shifrlash (AES-256-GCM + PBKDF2-SHA256)**:
  - Foydalanuvchi yuklaydigan barcha fayllar, ularning nomlari, tavsiflari hamda bucket nomlari brauzerning o'zida shifrlanadi.
  - Server va tizim administratori foydalanuvchi ma'lumotlarini ko'ra olmaydi va shifrdan chiqara olmaydi.
- **500 MB Bepul Bonus (1 oy muddatga)**:
  - Har bir yangi ro'yxatdan o'tgan foydalanuvchiga avtomatik ravishda 30 kunlik 500 MB bonus beriladi va kabinetda aniq ko'rsatiladi.
- **S3-uslubidagi Bucketlar va Fayl Tavsiflari**:
  - Foydalanuvchi "Mening rasmlarim", "Mening fayllarim" kabi cheksiz bucketlar yaratishi, har bir faylga maxsus tavsif yozishi, tahrirlashi, qidirishi, ko'rishi va yuklab olishi mumkin.
- **Jonli Xotira Diagrammasi**:
  - Band va bo'sh joyni ko'rsatuvchi doiraviy (donut) diagramma, bonus/oylik/doimiy xotira tarkibi va bucketlar bo'yicha taqsimot.
- **Oylik va Doimiy Xotira Tariflari**:
  - **Oylik (30 kun)**: 1 GB — \$1, 5 GB — \$4, 10 GB — \$7, 25 GB — \$15, 50 GB — \$25
  - **Doimiy (Umrbod)**: 1 GB — \$4, 5 GB — \$15, 10 GB — \$25, 25 GB — \$45, 50 GB — \$75
- **Alohida Admin Panel (`/admin`)**:
  - Foydalanuvchi sahifasidan butunlay alohida.
  - Tayyor administrator login va paroli:
    - **Manzil**: `http://127.0.0.1:3000/admin`
    - **Login**: `admin`
    - **Parol**: `Admin@BulutS3!2026`
  - Administrator har bir ro'yxatdan o'tgan foydalanuvchi va unda mavjud xotira hajmini (bonus, oylik, doimiy, band va bo'sh joy) ko'ra oladi, lekin foydalanuvchi fayllarini ko'ra olmaydi.

## Ishga tushirish

```bash
npm start
```

-- Foydalanuvchi bosh sahifasi: [https://mini-s3.onrender.com](https://mini-s3.onrender.com)
- Foydalanuvchi shaxsiy kabineti: [https://mini-s3.onrender.com/dashboard](https://mini-s3.onrender.com/dashboard)
- Alohida Admin Panel: [https://mini-s3.onrender.com/admin](https://mini-s3.onrender.com/admin)