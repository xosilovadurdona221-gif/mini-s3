const userEmail = localStorage.getItem('userEmail') || 'foydalanuvchi@buluts3.uz';
const emailSpan = document.getElementById('userEmailDisplay');
if (emailSpan) emailSpan.innerText = userEmail;

function startUpload() {
  const fileInput = document.getElementById('fileInput');
  const file = fileInput.files[0];
  if (!file) {
    alert('Iltimos, avval faylni tanlang!');
    return;
  }
  uploadFileInBackground(file, 'asosiy-bucket');
}

function uploadFileInBackground(file, bucketName) {
  const MAX_FILE_MB = 500;
  const fileSizeMB = file.size / (1024 * 1024);

  if (fileSizeMB > MAX_FILE_MB) {
    alert(`❌ Xatolik: Fayl hajmi (${fileSizeMB.toFixed(1)} MB) 500 MB limitdan katta!`);
    return;
  }

  const box = document.getElementById('bgUploadBox');
  const titleEl = document.getElementById('bgUploadTitle');
  const percentEl = document.getElementById('bgUploadPercent');
  const nameEl = document.getElementById('bgUploadFileName');
  const barEl = document.getElementById('bgUploadBar');
  const sizeInfoEl = document.getElementById('bgUploadSizeInfo');
  const uploadBtn = document.getElementById('uploadBtn');

  if (uploadBtn) uploadBtn.disabled = true;

  if (box) {
    box.style.display = 'block';
    titleEl.innerText = '⏳ Yuklanmoqda...';
    titleEl.style.color = '#38bdf8';
    nameEl.innerText = file.name;
    percentEl.innerText = '0%';
    barEl.style.width = '0%';
    barEl.style.background = '#38bdf8';
    sizeInfoEl.innerText = `0 MB / ${fileSizeMB.toFixed(2)} MB`;
  }

  const originalTitle = document.title;
  const xhr = new XMLHttpRequest();
  xhr.open(
    'POST',
    `/api/storage/upload?bucket=${encodeURIComponent(bucketName)}&name=${encodeURIComponent(file.name)}&email=${encodeURIComponent(userEmail)}`,
    true
  );

  // Har bir bayt yuborilganda jonli foizni (0% - 100%) ko'rsatish
  xhr.upload.onprogress = function (e) {
    if (e.lengthComputable) {
      const percent = Math.round((e.loaded / e.total) * 100);
      const loadedMB = (e.loaded / (1024 * 1024)).toFixed(2);
      const totalMB = (e.total / (1024 * 1024)).toFixed(2);

      if (percentEl) percentEl.innerText = percent + '%';
      if (barEl) barEl.style.width = percent + '%';
      if (sizeInfoEl) sizeInfoEl.innerText = `${loadedMB} MB / ${totalMB} MB`;
      document.title = `(${percent}%) Yuklanmoqda... - BulutS3`;
    }
  };

  xhr.onload = function () {
    document.title = originalTitle;
    if (uploadBtn) uploadBtn.disabled = false;
    document.getElementById('fileInput').value = '';

    if (xhr.status >= 200 && xhr.status < 300) {
      titleEl.innerText = '✅ Yuklandi (100%)';
      titleEl.style.color = '#4ade80';
      percentEl.innerText = '100%';
      barEl.style.width = '100%';
      barEl.style.background = '#4ade80';
      loadFiles();
      setTimeout(() => { if (box) box.style.display = 'none'; }, 4000);
    } else {
      titleEl.innerText = '❌ Yuklashda xatolik!';
      titleEl.style.color = '#ef4444';
      barEl.style.background = '#ef4444';
    }
  };

  xhr.onerror = function () {
    document.title = originalTitle;
    if (uploadBtn) uploadBtn.disabled = false;
    titleEl.innerText = '❌ Tarmoq uzildi!';
    titleEl.style.color = '#ef4444';
  };

  window.onbeforeunload = function () {
    if (xhr.readyState !== 4) return "Fayl hali yuklanmoqda!";
  };

  xhr.send(file);
}

async function loadFiles() {
  const res = await fetch('/api/storage/files');
  const files = await res.json();
  const tbody = document.getElementById('filesTableBody');

  if (!files.length) {
    tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; color:#94a3b8;">Hozircha fayllar yo‘q</td></tr>';
    return;
  }

  tbody.innerHTML = files.map(f => {
    const sizeMB = (f.size / (1024 * 1024)).toFixed(2);
    const date = new Date(f.uploadedAt).toLocaleString('uz-UZ');
    return `
      <tr>
        <td>📄 ${f.name}</td>
        <td>${sizeMB} MB</td>
        <td>${date}</td>
        <td>
          <a href="/api/storage/download/${f.id}" class="btn" style="text-decoration:none; padding:6px 12px; font-size:12px;">Yuklab olish</a>
          <button class="btn btn-danger" onclick="deleteFile('${f.id}')">O‘chirish</button>
        </td>
      </tr>
    `;
  }).join('');
}

async function deleteFile(id) {
  if (!confirm('Faylni o‘chirmoqchimisiz?')) return;
  await fetch(`/api/storage/files/${id}`, { method: 'DELETE' });
  loadFiles();
}

function logout() {
  localStorage.clear();
  window.location.href = '/';
}

loadFiles();