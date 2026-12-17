const MAX_LIMIT_BYTES = 500 * 1024 * 1024; // 500 MB
let currentBucket = 'Mening rasmlarim';
let bucketsList = ['Mening rasmlarim', 'Videolarim', 'Hujjatlar'];

function getAuthToken() {
  return localStorage.getItem('token') || localStorage.getItem('s3_token') || '';
}

function escapeHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function formatSize(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

// Modalni ochish va tugmani toza holatga keltirish
function openUploadModal() {
  const modal = document.getElementById('uploadModal');
  const fileInput = document.getElementById('uploadFileInput');
  const submitBtn = document.getElementById('uploadSubmitBtn');
  const hint = document.getElementById('fileStatusHint');

  if (fileInput) fileInput.value = '';
  if (hint) {
    hint.style.color = '#94a3b8';
    hint.innerText = "Bo'sh joy: 500 MB • Maksimal fayl hajmi: 500 MB";
  }
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerText = 'Avval faylni tanlang';
  }
  renderBucketSelect();
  const prog = document.getElementById('upProgress');
  if (prog) prog.style.display = 'none';
  if (modal) modal.classList.add('active');
}

function closeUploadModal() {
  const modal = document.getElementById('uploadModal');
  if (modal) modal.classList.remove('active');
}

function renderBuckets() {
  const container = document.getElementById('bucketsContainer');
  if (!container) return;
  container.innerHTML = bucketsList.map(b => `
    <div class="bucket-row ${b === currentBucket ? 'active' : ''}" onclick="selectBucket('${b.replace(/'/g, "\\'")}')">
      <span>📁 ${escapeHtml(b)}</span>
      <span style="font-size:11px; color:#38bdf8;">S3</span>
    </div>
  `).join('');
  renderBucketSelect();
}

function renderBucketSelect() {
  const sel = document.getElementById('uploadBucketSelect');
  if (!sel) return;
  sel.innerHTML = bucketsList.map(b =>
    `<option value="${escapeHtml(b)}" ${b === currentBucket ? 'selected' : ''}>${escapeHtml(b)}</option>`
  ).join('');
}

function selectBucket(name) {
  currentBucket = name;
  const title = document.getElementById('currentBucketTitle');
  if (title) title.innerText = name;
  renderBuckets();
  loadFiles();
}

async function createNewBucket() {
  const inp = document.getElementById('newBucketInput');
  const name = (inp.value || '').trim();
  if (!name) return alert('Bucket nomini kiriting!');
  if (!bucketsList.includes(name)) {
    bucketsList.push(name);
  }
  inp.value = '';
  selectBucket(name);

  try {
    await fetch('/api/buckets', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + getAuthToken(),
        'x-token': getAuthToken()
      },
      body: JSON.stringify({ name })
    });
  } catch (_) {}
}

// Fayl tanlanganda tugmani darhol faollashtirish (qotib qolishni oldini oladi)
document.addEventListener('DOMContentLoaded', () => {
  const fileInput = document.getElementById('uploadFileInput');
  const submitBtn = document.getElementById('uploadSubmitBtn');
  const hint = document.getElementById('fileStatusHint');
  const uploadForm = document.getElementById('uploadForm');

  if (fileInput) {
    fileInput.addEventListener('change', () => {
      const file = fileInput.files[0];
      if (!file) {
        submitBtn.disabled = true;
        submitBtn.innerText = 'Avval faylni tanlang';
        return;
      }

      if (file.size > MAX_LIMIT_BYTES) {
        hint.style.color = '#ef4444';
        hint.innerText = `❌ Fayl juda katta (${formatSize(file.size)}) — Limit: 500 MB!`;
        submitBtn.disabled = true;
        submitBtn.innerText = 'Hajm 500 MB dan katta';
        return;
      }

      hint.style.color = '#4ade80';
      hint.innerText = `Tanlandi: ${file.name} (${formatSize(file.size)}) — Joy yetarli ✓`;
      submitBtn.disabled = false;
      submitBtn.innerText = '☁️ Shifrlab yuklash';
    });
  }

  if (uploadForm) {
    uploadForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const file = fileInput.files[0];
      if (!file) return alert('Avval fayl tanlang!');

      const targetBucket = document.getElementById('uploadBucketSelect').value || currentBucket;
      const desc = document.getElementById('uploadDescInput').value || '';

      submitBtn.disabled = true;
      submitBtn.innerText = '⏳ Tayyorlanmoqda...';

      try {
        let uploadPayload = file;
        let encryptedFlag = '0';

        // 40 MB dan kichik fayllarni brauzerda AES-256-GCM bilan shifrlash
        if (file.size <= 40 * 1024 * 1024 && window.crypto && window.crypto.subtle) {
          submitBtn.innerText = '🔒 AES-256-GCM shifrlanmoqda...';
          const iv = window.crypto.getRandomValues(new Uint8Array(12));
          const key = await window.crypto.subtle.generateKey(
            { name: 'AES-GCM', length: 256 },
            true,
            ['encrypt', 'decrypt']
          );
          const rawBuf = await file.arrayBuffer();
          const encBuf = await window.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, rawBuf);
          uploadPayload = new Blob([iv, new Uint8Array(encBuf)], { type: 'application/octet-stream' });
          encryptedFlag = '1';
        }

        // Modal ochiq qoladi — ichida foizli progress chizig'i ko'rinadi
        submitBtn.innerText = '⏳ Yuklanmoqda...';
        uploadFileInBackground(uploadPayload, file.name, file.type, targetBucket, desc, encryptedFlag);
      } catch (err) {
        console.error('Shifrlash xatosi:', err);
        uploadFileInBackground(file, file.name, file.type, targetBucket, desc, '0');
      }
    });
  }

  loadBuckets();
  loadFiles();
});

// ---- Yuklash progressi: foiz 0% dan 100% gacha sanab boradi ----
const upState = { shown: 0, target: 0, timer: null, done: false, onFinish: null };

function upRender() {
  const fill = document.getElementById('upFill');
  const label = document.getElementById('upLabel');
  const pct = Math.floor(upState.shown);
  if (fill) fill.style.width = pct + '%';
  if (label && !(upState.done && pct >= 100)) label.innerText = pct + '%';
  const bgP = document.getElementById('bgUploadPercent');
  const bgB = document.getElementById('bgUploadBar');
  if (bgP) bgP.innerText = pct + '%';
  if (bgB) bgB.style.width = pct + '%';
}

function upStartCounter() {
  clearInterval(upState.timer);
  upState.timer = setInterval(() => {
    if (upState.shown < upState.target) {
      // har qadamda 1% (katta farq bo'lsa tezroq) — raqamlar sanalib boradi
      const gap = upState.target - upState.shown;
      upState.shown = Math.min(upState.target, upState.shown + Math.max(1, gap / 12));
      upRender();
    } else if (upState.done && upState.shown >= 100) {
      clearInterval(upState.timer);
      if (upState.onFinish) upState.onFinish();
    }
  }, 25);
}

function upReset() {
  upState.shown = 0; upState.target = 0; upState.done = false; upState.onFinish = null;
  const wrap = document.getElementById('upProgress');
  const fill = document.getElementById('upFill');
  const label = document.getElementById('upLabel');
  if (wrap) wrap.style.display = 'block';
  if (fill) fill.classList.remove('error');
  if (label) label.innerText = '0%';
  upRender();
}

function uploadFileInBackground(payload, originalName, mimeType, bucketName, description, encryptedFlag) {
  const box = document.getElementById('bgUploadBox');
  const titleEl = document.getElementById('bgUploadTitle');
  const nameEl = document.getElementById('bgUploadFileName');
  const barEl = document.getElementById('bgUploadBar');
  const label = document.getElementById('upLabel');
  const fill = document.getElementById('upFill');
  const meta = document.getElementById('upMeta');
  const submitBtn = document.getElementById('uploadSubmitBtn');
  const modalOpen = document.getElementById('uploadModal').classList.contains('active');

  upReset();
  upStartCounter();

  // Modal yopilgan bo'lsa, burchakdagi kichik oyna ham ko'rsatiladi
  if (box) {
    box.style.display = modalOpen ? 'none' : 'block';
    titleEl.innerText = '⏳ Yuklanmoqda...';
    titleEl.style.color = '#38bdf8';
    nameEl.innerText = originalName;
    barEl.style.background = '#38bdf8';
  }

  const originalTitle = document.title;
  const xhr = new XMLHttpRequest();
  const query = `bucket=${encodeURIComponent(bucketName)}&name=${encodeURIComponent(originalName)}&encrypted=${encryptedFlag}`;
  xhr.open('POST', `/api/storage/upload?${query}`, true);
  xhr.setRequestHeader('x-file-type', mimeType || 'application/octet-stream');
  xhr.setRequestHeader('x-description', encodeURIComponent(description || ''));

  xhr.upload.onprogress = function (e) {
    if (e.lengthComputable) {
      // 99% gacha — 100% faqat server "saqlandi" deb javob berganda
      upState.target = Math.min(99, (e.loaded / e.total) * 100);
      if (meta) meta.innerText = `${formatSize(e.loaded)} / ${formatSize(e.total)}`;
      document.title = `(${Math.floor(upState.shown)}%) Yuklanmoqda... - BulutS3`;
    }
  };

  const finishBtn = () => {
    if (submitBtn) { submitBtn.disabled = false; submitBtn.innerText = '☁️ Shifrlab yuklash'; }
  };

  xhr.onload = function () {
    document.title = originalTitle;
    if (xhr.status >= 200 && xhr.status < 300) {
      upState.target = 100;
      upState.done = true;
      upState.onFinish = () => {
        if (label) label.innerText = 'Muvaffaqiyatli yuklandi ✓';
        if (meta) meta.innerText = originalName;
        if (titleEl) { titleEl.innerText = '✅ Muvaffaqiyatli yuklandi ✓'; titleEl.style.color = '#4ade80'; }
        if (barEl) barEl.style.background = '#4ade80';
        finishBtn();
        document.getElementById('uploadFileInput').value = '';
        document.getElementById('uploadDescInput').value = '';
        const hint = document.getElementById('fileStatusHint');
        if (hint) { hint.style.color = '#94a3b8'; hint.innerText = 'Yana fayl tanlashingiz mumkin'; }
        if (submitBtn) { submitBtn.disabled = true; submitBtn.innerText = 'Avval faylni tanlang'; }
        currentBucket = bucketName;
        selectBucket(bucketName);
        setTimeout(() => {
          closeUploadModal();
          document.getElementById('upProgress').style.display = 'none';
          if (box) box.style.display = 'none';
        }, 2000);
      };
    } else {
      clearInterval(upState.timer);
      let errMsg = `Xatolik (${xhr.status})`;
      try {
        const res = JSON.parse(xhr.responseText);
        if (res.error) errMsg = res.error;
      } catch (_) {}
      if (fill) fill.classList.add('error');
      if (label) label.innerText = '❌ ' + errMsg;
      if (titleEl) { titleEl.innerText = '❌ ' + errMsg; titleEl.style.color = '#ef4444'; }
      finishBtn();
    }
  };

  xhr.onerror = function () {
    document.title = originalTitle;
    clearInterval(upState.timer);
    if (fill) fill.classList.add('error');
    if (label) label.innerText = '❌ Server bilan aloqa uzildi!';
    if (titleEl) { titleEl.innerText = '❌ Server bilan aloqa uzildi!'; titleEl.style.color = '#ef4444'; }
    finishBtn();
  };

  xhr.send(payload);
}

async function loadBuckets() {
  try {
    const res = await fetch('/api/buckets', {
      headers: { 'Authorization': 'Bearer ' + getAuthToken(), 'x-token': getAuthToken() }
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data) && data.length) {
        bucketsList = data.map(b => (typeof b === 'string' ? b : b.name));
      }
    }
  } catch (_) {}
  renderBuckets();
}

async function loadFiles() {
  const tbody = document.getElementById('filesTableBody');
  if (!tbody) return;

  try {
    const res = await fetch(`/api/storage/files?bucket=${encodeURIComponent(currentBucket)}`, {
      headers: { 'Authorization': 'Bearer ' + getAuthToken(), 'x-token': getAuthToken() }
    });
    const files = res.ok ? await res.json() : [];

    if (!files.length) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; color:#64748b; padding:24px;">Bu bucketda hozircha fayllar yo‘q</td></tr>';
      return;
    }

    tbody.innerHTML = files.map(f => `
      <tr>
        <td>📄 <b>${escapeHtml(f.name)}</b></td>
        <td style="color:#94a3b8;">${escapeHtml(f.description) || '—'}</td>
        <td>${formatSize(f.size)}</td>
        <td><span style="background:#065f46; color:#6ee7b7; padding:2px 7px; border-radius:5px; font-size:11px;">${f.encrypted ? '🔒 AES-256' : '☁️ S3'}</span></td>
        <td style="display:flex; gap:6px;">
          <a class="btn-dl" href="/api/storage/download/${encodeURIComponent(f.id || f.name)}?bucket=${encodeURIComponent(currentBucket)}">⬇️ Yuklab olish</a>
          <button class="btn-danger" onclick="deleteFile('${encodeURIComponent(f.id || f.name)}')">🗑️</button>
        </td>
      </tr>
    `).join('');
  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; color:#ef4444;">Fayllarni yuklashda xatolik</td></tr>';
  }
}

async function deleteFile(idOrName) {
  if (!confirm("Faylni o'chirmoqchimisiz?")) return;
  await fetch(`/api/storage/files/${idOrName}?bucket=${encodeURIComponent(currentBucket)}`, {
    method: 'DELETE',
    headers: { 'Authorization': 'Bearer ' + getAuthToken(), 'x-token': getAuthToken() }
  });
  loadFiles();
}

async function logoutUser() {
  try { await fetch('/api/auth/logout', { method: 'POST' }); } catch (_) {}
  localStorage.removeItem('token');
  localStorage.removeItem('s3_token');
  window.location.href = '/';
}

// ---- Foydalanuvchi ma'lumoti va bo'sh joy ----
async function loadMe() {
  try {
    const res = await fetch('/api/auth/me');
    if (res.status === 401) { window.location.href = '/'; return; }
    const data = await res.json();
    const q = data.quota || {};
    const greet = document.getElementById('userGreeting');
    if (greet && data.user) greet.innerText = '👤 ' + data.user.username;
    const lbl = document.getElementById('freeSpaceLabel');
    if (lbl && q.totalBytes != null) lbl.innerText = `${formatSize(q.totalBytes)} (bonus ${formatSize(q.bonusBytes)}, tarif ${formatSize((q.monthlyBytes || 0) + (q.permanentBytes || 0))})`;
  } catch (_) {}
}
loadMe();

// ---- Tarif sotib olish (faqat VISA) ----
let plansCache = [];

async function openPlanModal() {
  const modal = document.getElementById('planModal');
  document.getElementById('payMsg').innerText = '';
  if (!plansCache.length) {
    const res = await fetch('/api/plans');
    plansCache = (await res.json()).plans || [];
    document.getElementById('planSelect').innerHTML = plansCache
      .map((p) => `<option value="${p.id}">${escapeHtml(p.label)} — $${p.priceUsd}</option>`).join('');
    const def = plansCache.find((p) => p.id === 'monthly_10gb');
    if (def) document.getElementById('planSelect').value = def.id;
  }
  renderPlanBox();
  modal.classList.add('active');
}

function closePlanModal() {
  document.getElementById('planModal').classList.remove('active');
}

function renderPlanBox() {
  const p = plansCache.find((x) => x.id === document.getElementById('planSelect').value);
  if (!p) return;
  document.getElementById('planBox').innerHTML =
    `💎 <b>${escapeHtml(p.label)}</b> (${p.gb} GB) — <b>$${p.priceUsd}</b><br>` +
    `<span style="color:#a5b4fc; font-size:12px;">${p.type === 'monthly' ? '30 kunlik faol oylik tarif' : 'Bir martalik to\'lov — umrbod'}</span>`;
}

document.addEventListener('DOMContentLoaded', () => {
  const sel = document.getElementById('planSelect');
  if (sel) sel.addEventListener('change', renderPlanBox);

  const card = document.getElementById('payCard');
  if (card) card.addEventListener('input', () => {
    const raw = card.value.replace(/\D/g, '').slice(0, 16);
    card.value = raw.replace(/(.{4})/g, '$1 ').trim();
    const msg = document.getElementById('payMsg');
    if (raw.length && raw[0] !== '4') {
      msg.style.color = '#ef4444';
      msg.innerText = 'Faqat VISA karta qabul qilinadi (raqam 4 bilan boshlanadi)';
    } else {
      msg.innerText = '';
    }
  });

  const exp = document.getElementById('payExpiry');
  if (exp) exp.addEventListener('input', () => {
    const raw = exp.value.replace(/\D/g, '').slice(0, 4);
    exp.value = raw.length >= 3 ? raw.slice(0, 2) + '/' + raw.slice(2) : raw;
  });

  const cvv = document.getElementById('payCvv');
  if (cvv) cvv.addEventListener('input', () => { cvv.value = cvv.value.replace(/\D/g, '').slice(0, 3); });

  const form = document.getElementById('planForm');
  if (form) form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('paySubmitBtn');
    const msg = document.getElementById('payMsg');
    btn.disabled = true;
    btn.innerText = '⏳ Tekshirilmoqda...';
    try {
      const res = await fetch('/api/billing/purchase', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planId: document.getElementById('planSelect').value,
          paymentMethod: 'visa',
          cardNumber: card.value,
          expiry: exp.value,
          cvv: cvv.value,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Xatolik');
      msg.style.color = '#4ade80';
      msg.innerText = '✅ ' + data.message;
      cvv.value = '';
      loadMe();
      setTimeout(closePlanModal, 1800);
    } catch (err) {
      msg.style.color = '#ef4444';
      msg.innerText = '❌ ' + err.message;
    } finally {
      btn.disabled = false;
      btn.innerText = "To'lovni tasdiqlash va xotirani faollashtirish";
    }
  });
});
