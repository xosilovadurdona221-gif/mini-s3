const MAX_LIMIT_BYTES = 500 * 1024 * 1024; // 500 MB
let currentBucket = 'Mening rasmlarim';
let bucketsList = ['Mening rasmlarim', 'Videolarim', 'Hujjatlar'];

function getAuthToken() {
  return localStorage.getItem('token') || localStorage.getItem('s3_token') || '';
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
      <span>📁 ${b}</span>
      <span style="font-size:11px; color:#38bdf8;">S3</span>
    </div>
  `).join('');
  renderBucketSelect();
}

function renderBucketSelect() {
  const sel = document.getElementById('uploadBucketSelect');
  if (!sel) return;
  sel.innerHTML = bucketsList.map(b =>
    `<option value="${b}" ${b === currentBucket ? 'selected' : ''}>${b}</option>`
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

        // Modalni yopib, orqa fonda yuklashni boshlash
        closeUploadModal();
        document.getElementById('uploadDescInput').value = '';
        uploadFileInBackground(uploadPayload, file.name, file.type, targetBucket, desc, encryptedFlag);
      } catch (err) {
        console.error('Shifrlash xatosi:', err);
        closeUploadModal();
        uploadFileInBackground(file, file.name, file.type, targetBucket, desc, '0');
      } finally {
        submitBtn.disabled = false;
        submitBtn.innerText = '☁️ Shifrlab yuklash';
      }
    });
  }

  loadBuckets();
  loadFiles();
});

// Orqa fonda yuklash (Background Upload Manager)
function uploadFileInBackground(payload, originalName, mimeType, bucketName, description, encryptedFlag) {
  const box = document.getElementById('bgUploadBox');
  const titleEl = document.getElementById('bgUploadTitle');
  const percentEl = document.getElementById('bgUploadPercent');
  const nameEl = document.getElementById('bgUploadFileName');
  const barEl = document.getElementById('bgUploadBar');

  if (box) {
    box.style.display = 'block';
    titleEl.innerText = '⏳ Orqa fonda yuklanmoqda...';
    titleEl.style.color = '#38bdf8';
    nameEl.innerText = originalName;
    percentEl.innerText = '0%';
    barEl.style.width = '0%';
    barEl.style.background = '#38bdf8';
  }

  const originalTitle = document.title;
  const xhr = new XMLHttpRequest();
  const query = `bucket=${encodeURIComponent(bucketName)}&name=${encodeURIComponent(originalName)}&encrypted=${encryptedFlag}`;
  xhr.open('POST', `/api/storage/upload?${query}`, true);

  const token = getAuthToken();
  if (token) {
    xhr.setRequestHeader('Authorization', 'Bearer ' + token);
    xhr.setRequestHeader('x-token', token);
  }
  xhr.setRequestHeader('x-file-type', mimeType || 'application/octet-stream');
  xhr.setRequestHeader('x-description', encodeURIComponent(description || ''));

  xhr.upload.onprogress = function (e) {
    if (e.lengthComputable) {
      const percent = Math.round((e.loaded / e.total) * 100);
      if (percentEl) percentEl.innerText = percent + '%';
      if (barEl) barEl.style.width = percent + '%';
      document.title = `(${percent}%) Yuklanmoqda... - BulutS3`;
    }
  };

  xhr.onload = function () {
    document.title = originalTitle;
    if (xhr.status >= 200 && xhr.status < 300) {
      if (titleEl) {
        titleEl.innerText = '✅ Muvaffaqiyatli yuklandi!';
        titleEl.style.color = '#4ade80';
      }
      if (barEl) barEl.style.background = '#4ade80';
      currentBucket = bucketName;
      renderBuckets();
      loadFiles();
      setTimeout(() => { if (box) box.style.display = 'none'; }, 4000);
    } else {
      let errMsg = `Xatolik (${xhr.status})`;
      try {
        const res = JSON.parse(xhr.responseText);
        if (res.error) errMsg = res.error;
      } catch (_) {}
      if (titleEl) {
        titleEl.innerText = '❌ ' + errMsg;
        titleEl.style.color = '#ef4444';
      }
      if (barEl) barEl.style.background = '#ef4444';
    }
  };

  xhr.onerror = function () {
    document.title = originalTitle;
    if (titleEl) {
      titleEl.innerText = '❌ Server bilan aloqa uzildi!';
      titleEl.style.color = '#ef4444';
    }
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
        <td>📄 <b>${f.name}</b></td>
        <td style="color:#94a3b8;">${f.description || '—'}</td>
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

function logoutUser() {
  localStorage.removeItem('token');
  localStorage.removeItem('s3_token');
  window.location.href = '/';
}