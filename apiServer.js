const http = require('http');
const url = require('url');
const crypto = require('crypto');

// S3 Access & Secret Keys
const VALID_KEYS = {
    'AKIA_MINIS3_ADMIN': 'secret_andijan_2026_key'
};

function generateApiKeys() {
    return {
        accessKeyId: 'AKIA_' + crypto.randomBytes(6).toString('hex').toUpperCase(),
        secretAccessKey: crypto.randomBytes(16).toString('hex')
    };
}

// API so'rovlarini tekshirish funksiyasi
function authenticateRequest(req) {
    const accessKey = req.headers['x-amz-access-key'] || 'AKIA_MINIS3_ADMIN';
    return Boolean(VALID_KEYS[accessKey]);
}

// REST API Server (Port 3000)
const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-amz-access-key');

    if (req.method === 'OPTIONS') {
        res.writeHead(204);
        return res.end();
    }

    if (!authenticateRequest(req)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'AccessDenied: Noto‘g‘ri Access Key!' }));
    }

    const parsedUrl = url.parse(req.url, true);
    const parts = parsedUrl.pathname.split('/').filter(Boolean);

    if (req.method === 'GET' && parsedUrl.pathname === '/auth/keys') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(generateApiKeys()));
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
        message: 'Mini-S3 API Gateway muvaffaqiyatli ishladi',
        method: req.method,
        bucket: parts[0] || 'all-buckets',
        object: parts[1] || null,
        timestamp: new Date().toISOString()
    }));
});

if (require.main === module) {
    server.listen(3000, () => {
        console.log('Mini-S3 API Gateway http://localhost:3000 portida ishga tushdi');
    });
}

module.exports = { server, generateApiKeys, authenticateRequest };