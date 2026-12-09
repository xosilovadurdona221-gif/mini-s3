const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class StorageEngine {
    constructor(baseDir = './s3_buckets') {
        this.baseDir = path.resolve(baseDir);
        if (!fs.existsSync(this.baseDir)) {
            fs.mkdirSync(this.baseDir, { recursive: true });
        }
    }

    // 1. Yangi Bucket yaratish
    createBucket(bucketName) {
        const bucketPath = path.join(this.baseDir, bucketName);
        if (fs.existsSync(bucketPath)) {
            throw new Error(`"${bucketName}" nomli bucket allaqachon mavjud!`);
        }
        fs.mkdirSync(bucketPath, { recursive: true });
        return { status: 'created', bucket: bucketName, path: bucketPath };
    }

    // 2. Barcha Bucketlar ro'yxatini olish
    listBuckets() {
        return fs.readdirSync(this.baseDir).filter(file => {
            return fs.statSync(path.join(this.baseDir, file)).isDirectory();
        });
    }

    // 3. Obyekt (fayl) yuklash va SHA-256 ETag (hash) hisoblash
    putObject(bucketName, objectKey, fileBuffer) {
        const bucketPath = path.join(this.baseDir, bucketName);
        if (!fs.existsSync(bucketPath)) {
            this.createBucket(bucketName);
        }

        const filePath = path.join(bucketPath, objectKey);
        fs.writeFileSync(filePath, fileBuffer);

        // S3 dagi kabi fayl yaxlitligi uchun ETag (SHA-256 hash) yaratish
        const etag = crypto.createHash('sha256').update(fileBuffer).digest('hex');
        const stats = fs.statSync(filePath);

        return {
            bucket: bucketName,
            key: objectKey,
            size: stats.size,
            etag: `"${etag}"`,
            lastModified: stats.mtime
        };
    }

    // 4. Obyektni o'qish (Yuklab olish uchun)
    getObject(bucketName, objectKey) {
        const filePath = path.join(this.baseDir, bucketName, objectKey);
        if (!fs.existsSync(filePath)) {
            throw new Error(`Obyekt topilmadi: ${bucketName}/${objectKey}`);
        }
        return fs.readFileSync(filePath);
    }

    // 5. Obyektni o'chirish
    deleteObject(bucketName, objectKey) {
        const filePath = path.join(this.baseDir, bucketName, objectKey);
        if (!fs.existsSync(filePath)) {
            throw new Error(`O'chiriladigan fayl topilmadi: ${bucketName}/${objectKey}`);
        }
        fs.unlinkSync(filePath);
        return { status: 'deleted', bucket: bucketName, key: objectKey };
    }

    // 6. Bucket ichidagi barcha fayllarni ko'rish
    listObjects(bucketName) {
        const bucketPath = path.join(this.baseDir, bucketName);
        if (!fs.existsSync(bucketPath)) {
            throw new Error(`"${bucketName}" bucketi mavjud emas!`);
        }

        return fs.readdirSync(bucketPath).map(file => {
            const stats = fs.statSync(path.join(bucketPath, file));
            return {
                key: file,
                size: stats.size,
                lastModified: stats.mtime
            };
        });
    }
}

// Modulingizni sinab ko'rish (Test)
if (require.main === module) {
    const s3 = new StorageEngine();
    console.log("1. Bucket yaratilmoqda:", s3.createBucket("durdona-docs"));
    
    const sampleData = Buffer.from("Bu Mini-S3 bulutli xotirasidagi birinchi maxfiy fayl!");
    console.log("2. Fayl yuklandi:", s3.putObject("durdona-docs", "test.txt", sampleData));
    
    console.log("3. Bucket ichidagi fayllar:", s3.listObjects("durdona-docs"));
    console.log("4. O'qilgan matn:", s3.getObject("durdona-docs", "test.txt").toString());
}

module.exports = StorageEngine;