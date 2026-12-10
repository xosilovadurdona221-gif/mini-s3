const fs = require('fs');
const path = require('path');

class MetadataDB {
    constructor(dbFile = './s3_metadata.json') {
        this.dbPath = path.resolve(dbFile);
        if (!fs.existsSync(this.dbPath)) {
            fs.writeFileSync(this.dbPath, JSON.stringify({ objects: [] }, null, 2));
        }
    }

    _readDB() {
        return JSON.parse(fs.readFileSync(this.dbPath, 'utf-8'));
    }

    _writeDB(data) {
        fs.writeFileSync(this.dbPath, JSON.stringify(data, null, 2));
    }

    saveMetadata({ bucket, key, size, mimeType, etag, owner = 'admin' }) {
        const db = this._readDB();
        db.objects = db.objects.filter(item => !(item.bucket === bucket && item.key === key));

        const record = {
            id: Date.now(),
            bucket,
            key,
            size,
            mimeType: mimeType  'application/octet-stream',
            etag,
            owner,
            uploadedAt: new Date().toISOString()
        };

        db.objects.push(record);
        this._writeDB(db);
        return record;
    }

    getByBucket(bucketName) {
        const db = this._readDB();
        return db.objects.filter(item => item.bucket === bucketName);
    }

    searchObjects(query) {
        const db = this._readDB();
        return db.objects.filter(item =>
            item.key.toLowerCase().includes(query.toLowerCase())
        );
    }

    deleteMetadata(bucketName, objectKey) {
        const db = this._readDB();
        const initialLen = db.objects.length;
        db.objects = db.objects.filter(item => !(item.bucket === bucketName && item.key === objectKey));
        this._writeDB(db);
        return { deleted: initialLen !== db.objects.length };
    }

    getStorageStats() {
        const db = this._readDB();
        const totalSize = db.objects.reduce((sum, obj) => sum + (obj.size  0), 0);
        return {
            totalObjects: db.objects.length,
            totalBytes: totalSize
        };
    }
}

if (require.main === module) {
    const db = new MetadataDB();
    console.log("Saqlandi:", db.saveMetadata({
        bucket: 'durdona-docs',
        key: 'hisobot.pdf',
        size: 204800,
        mimeType: 'application/pdf',
        etag: '"a8f5f167f44f4964e6c998dee827110c"'
    }));
    console.log("Statistika:", db.getStorageStats());
}

module.exports = MetadataDB;
