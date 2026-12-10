(function () {
  'use strict';

  const { apiRequest, formatBytes, formatDate, formatShortDate, escapeHtml, showToast } = window.BulutAPI;
  const BulutCrypto = window.BulutCrypto;

  const MAX_SINGLE_FILE_BYTES = 500 * 1024 * 1024; // 500 MB limit
  const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000; // 3 kunlik bepul muddat

  function isTrialExpired() {
    const q = state.quota || {};
    const u = state.user || {};
    const hasPaidPlan = Number(q.monthlyBytes || 0) > 0 || Number(q.permanentBytes || 0) > 0;
    if (hasPaidPlan) return false;
    if (q.bonusActive === false) return true;

    const regStr = u.createdAt || u.created_at;
    if (regStr) {
      const regTime = new Date(regStr).getTime();
      if (Number.isFinite(regTime) && Date.now() - regTime > THREE_DAYS_MS) {
        return true;
      }
    }
    return false;
  }

  const state = {
    user: null,
    vaultKey: null,
    quota: null,
    buckets: [],      // decrypted buckets
    objects: [],      // decrypted objects
    plans: [],
    activeView: 'overview',
    selectedBucketId: null, // null = all files
    activeBillingTab: 'monthly',
    bucketIcon: '📁',
    bucketColor: '#6366f1',
    previewObject: null,
    previewBlobUrl: null,
  };

  function openModal(id) {
    document.getElementById(id)?.classList.add('open');
  }
  function closeModal(id) {
    document.getElementById(id)?.classList.remove('open');
    if (id === 'modal-preview' && state.previewBlobUrl) {
      URL.revokeObjectURL(state.previewBlobUrl);
      state.previewBlobUrl = null;
    }
  }

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close-modal')));
  });
  document.querySelectorAll('.modal-backdrop').forEach((bd) => {
    bd.addEventListener('click', (e) => {
      if (e.target === bd && bd.id !== 'modal-unlock') closeModal(bd.id);
    });
  });

  function getFileEmoji(mime, name) {
    const m = (mime || '').toLowerCase();
    const n = (name || '').toLowerCase();
    if (m.startsWith('image/')) return '🖼️';
    if (m.startsWith('video/')) return '🎬';
    if (m.startsWith('audio/')) return '🎵';
    if (m.includes('pdf') || n.endsWith('.pdf')) return '📕';
    if (m.includes('zip') || m.includes('tar') || n.endsWith('.zip') || n.endsWith('.rar')) return '🗜️';
    if (m.startsWith('text/') || n.endsWith('.txt') || n.endsWith('.md') || n.endsWith('.json')) return '📄';
    return '📎';
  }

  // View Switching
  function switchView(view) {
    state.activeView = view;
    ['overview', 'storage', 'billing'].forEach((v) => {
      document.getElementById(`view-${v}`).classList.toggle('hidden', v !== view);
    });
    document.querySelectorAll('.nav-item[data-view]').forEach((el) => {
      el.classList.toggle('active', el.getAttribute('data-view') === view);
    });
    const titles = {
      overview: ['Bulut Xotira Boshqaruvi', "Band va bo'sh joy diagrammasi hamda faol tariflaringiz"],
      storage: ['S3 Bucketlar va Shifrlangan Fayllar', "Har bir fayl va tavsif qurilmangizda AES-256-GCM bilan shifrlanadi"],
      billing: ['Xotira Sotib Olish va Tariflar', 'Oylik arzonroq yoki umrbod doimiy bulut xotirasi'],
    };
    document.getElementById('page-title').textContent = titles[view][0];
    document.getElementById('page-subtitle').textContent = titles[view][1];
  }

  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.getAttribute('data-view')));
  });
  document.getElementById('btn-go-billing').addEventListener('click', () => switchView('billing'));
  document.getElementById('btn-view-all-storage').addEventListener('click', () => {
    state.selectedBucketId = null;
    switchView('storage');
    renderFiles();
  });

  // Logout
  async function handleLogout() {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    BulutCrypto.clearSessionVaultKey();
    window.location.href = '/';
  }
  document.getElementById('btn-logout').addEventListener('click', handleLogout);
  document.getElementById('btn-unlock-logout').addEventListener('click', handleLogout);

  // Decrypt all buckets & objects from server response
  async function decryptVaultData(rawBuckets, rawObjects) {
    const key = state.vaultKey;
    const buckets = [];
    for (const b of rawBuckets) {
      const name = await BulutCrypto.decryptText(key, b.encrypted_name, b.name_iv);
      const description = b.encrypted_description
        ? await BulutCrypto.decryptText(key, b.encrypted_description, b.desc_iv)
        : '';
      buckets.push({
        id: b.id,
        name,
        description,
        icon: b.icon || '📁',
        color: b.color || '#6366f1',
        createdAt: b.created_at,
        objectCount: Number(b.object_count || 0),
        usedBytes: Number(b.used_bytes || 0),
      });
    }

    const objects = [];
    for (const o of rawObjects) {
      const name = await BulutCrypto.decryptText(key, o.encrypted_name, o.name_iv);
      const description = o.encrypted_description
        ? await BulutCrypto.decryptText(key, o.encrypted_description, o.desc_iv)
        : '';
      const mime = await BulutCrypto.decryptText(key, o.encrypted_mime, o.mime_iv);
      objects.push({
        id: o.id,
        bucketId: o.bucket_id,
        name,
        description,
        mime,
        fileIv: o.file_iv,
        sizeBytes: Number(o.size_bytes),
        ciphertextBytes: Number(o.ciphertext_bytes),
        checksum: o.checksum_sha256,
        createdAt: o.created_at,
        updatedAt: o.updated_at,
      });
    }

    state.buckets = buckets;
    state.objects = objects;
  }

  async function refreshAll() {
    const [overview, plansRes] = await Promise.all([
      apiRequest('/api/storage/overview'),
      apiRequest('/api/plans'),
    ]);
    state.quota = overview.quota;
    state.plans = plansRes.plans || [];
    await decryptVaultData(overview.buckets || [], overview.objects || []);
    renderAll();
  }

  function renderAll() {
    renderSidebarAndKPIs();
    renderCharts();
    renderBuckets();
    renderFiles();
    renderPlans();
    renderBillingHistory();
  }

  function renderSidebarAndKPIs() {
    const q = state.quota;
    const u = state.user;
    if (!q || !u) return;

    document.getElementById('user-avatar').textContent = (u.username[0] || 'U').toUpperCase();
    document.getElementById('sidebar-username').textContent = u.username;
    document.getElementById('sidebar-email').textContent = u.email;
    document.getElementById('nav-obj-count').textContent = q.objectCount;

    // Sidebar mini quota
    document.getElementById('sidebar-quota-pct').textContent = `${q.usedPercent}%`;
    document.getElementById('sidebar-quota-bar').style.width = `${Math.min(100, q.usedPercent)}%`;
    document.getElementById('sidebar-quota-text').textContent = `${formatBytes(q.usedBytes)} / ${formatBytes(q.totalBytes)}`;

    // Welcome 500MB bonus banner
    const bonusBanner = document.getElementById('welcome-bonus-banner');
    if (!u.bonusNoticeSeen && q.bonusActive && !isTrialExpired()) {
      bonusBanner.classList.remove('hidden');
      document.getElementById('welcome-bonus-text').textContent =
        `500 MB bepul bonus xotirangiz ${formatShortDate(q.bonusExpiresAt)} gacha (${q.bonusDaysRemaining} kun) faol. Hoziroq birinchi bucket yaratib fayllaringizni xavfsiz saqlang!`;
    } else {
      bonusBanner.classList.add('hidden');
    }

    // KPI Cards
    document.getElementById('kpi-total').textContent = formatBytes(q.totalBytes);
    document.getElementById('kpi-total-sub').textContent = `${q.bucketCount} ta bucket • ${q.activePlans.length} ta faol tarif`;

    document.getElementById('kpi-used').textContent = formatBytes(q.usedBytes);
    document.getElementById('kpi-used-sub').textContent = `${q.objectCount} ta shifrlangan obyekt`;

    document.getElementById('kpi-free').textContent = formatBytes(q.freeBytes);
    document.getElementById('kpi-free-sub').textContent = `${(100 - q.usedPercent).toFixed(1)}% bo'sh joy mavjud`;

    if (q.bonusActive && !isTrialExpired()) {
      document.getElementById('kpi-bonus').textContent = '500 MB Faol (3 kun)';
      document.getElementById('kpi-bonus-sub').textContent = `${q.bonusDaysRemaining} kun qoldi (${formatShortDate(q.bonusExpiresAt)})`;
    } else {
      document.getElementById('kpi-bonus').textContent = '3 kunlik muddat tugagan';
      document.getElementById('kpi-bonus-sub').textContent = 'Yangi tarif sotib oling';
    }
  }

  function renderCharts() {
    const q = state.quota;
    if (!q) return;

    const circumference = 2 * Math.PI * 48; // ~301.59
    const pct = Math.min(100, Math.max(0, q.usedPercent));
    const offset = circumference * (1 - pct / 100);

    document.getElementById('donut-used-arc').style.strokeDashoffset = offset.toFixed(2);
    document.getElementById('donut-pct').textContent = `${pct.toFixed(pct > 0 && pct < 1 ? 1 : 0)}%`;
    document.getElementById('chart-total-badge').textContent = formatBytes(q.totalBytes);

    document.getElementById('legend-used').textContent = formatBytes(q.usedBytes);
    document.getElementById('legend-free').textContent = formatBytes(q.freeBytes);
    document.getElementById('legend-total').textContent = formatBytes(q.totalBytes);

    // Stacked quota composition bar
    const total = Math.max(1, q.totalBytes);
    document.getElementById('seg-bonus').style.width = `${(q.bonusBytes / total) * 100}%`;
    document.getElementById('seg-monthly').style.width = `${(q.monthlyBytes / total) * 100}%`;
    document.getElementById('seg-permanent').style.width = `${(q.permanentBytes / total) * 100}%`;

    document.getElementById('comp-bonus').textContent = `🎁 Bonus: ${formatBytes(q.bonusBytes)}`;
    document.getElementById('comp-monthly').textContent = `📅 Oylik: ${formatBytes(q.monthlyBytes)}`;
    document.getElementById('comp-permanent').textContent = `♾️ Doimiy: ${formatBytes(q.permanentBytes)}`;

    // Per-bucket usage bars
    const barsEl = document.getElementById('overview-bucket-bars');
    if (state.buckets.length === 0) {
      barsEl.innerHTML = `<div style="font-size:0.84rem; color:var(--text-muted); padding:10px 0;">Hali bucket yaratilmagan. Birinchi bucketni yarating!</div>`;
      return;
    }

    const maxBase = Math.max(q.usedBytes, 1);
    barsEl.innerHTML = state.buckets
      .slice(0, 6)
      .map((b) => {
        const w = q.usedBytes > 0 ? Math.max(3, (b.usedBytes / maxBase) * 100) : 0;
        return `
          <div class="bucket-bar-item">
            <div class="bucket-bar-head">
              <span>${escapeHtml(b.icon)} ${escapeHtml(b.name)} <span style="color:var(--text-muted);">(${b.objectCount} fayl)</span></span>
              <strong>${formatBytes(b.usedBytes)}</strong>
            </div>
            <div class="progress-track">
              <div class="progress-fill" style="width:${w}%; background:${escapeHtml(b.color)};"></div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function renderBucketCardHtml(b) {
    const isSel = state.selectedBucketId === b.id;
    return `
      <div class="bucket-card ${isSel ? 'selected' : ''}" data-open-bucket="${escapeHtml(b.id)}">
        <div class="bucket-card-top">
          <div class="bucket-card-icon" style="background:${escapeHtml(b.color)}24; border:1px solid ${escapeHtml(b.color)}55;">
            ${escapeHtml(b.icon)}
          </div>
          <div style="display:flex; gap:4px;">
            <button class="btn btn-ghost btn-icon" data-edit-bucket="${escapeHtml(b.id)}" title="Tahrirlash">✏️</button>
            <button class="btn btn-ghost btn-icon" data-delete-bucket="${escapeHtml(b.id)}" title="O'chirish">🗑️</button>
          </div>
        </div>
        <h3>${escapeHtml(b.name)}</h3>
        <p>${escapeHtml(b.description || "Shifrlangan S3 bucket")}</p>
        <div class="bucket-card-meta">
          <span>${b.objectCount} ta fayl</span>
          <strong style="color:#fff;">${formatBytes(b.usedBytes)}</strong>
        </div>
      </div>
    `;
  }

  function renderBuckets() {
    // Sidebar quick list
    const sbList = document.getElementById('sidebar-buckets-list');
    if (state.buckets.length === 0) {
      sbList.innerHTML = `<div style="font-size:0.78rem; color:var(--text-muted); padding:6px 10px;">Bucketlar yo'q</div>`;
    } else {
      sbList.innerHTML = state.buckets
        .map(
          (b) => `
          <button class="sidebar-bucket-btn ${state.selectedBucketId === b.id && state.activeView === 'storage' ? 'active' : ''}"
                  data-sb-bucket="${escapeHtml(b.id)}">
            <span style="display:flex; align-items:center; gap:8px; min-width:0;">
              <span class="bucket-dot" style="background:${escapeHtml(b.color)};"></span>
              <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(b.name)}</span>
            </span>
            <span style="font-size:0.74rem; color:var(--text-muted);">${b.objectCount}</span>
          </button>`
        )
        .join('');
    }

    const emptyHtml = `
      <div class="empty-state" style="grid-column:1 / -1;">
        <div class="empty-state-icon">🪣</div>
        <div style="font-weight:700; margin-bottom:6px;">Hali bucket yaratilmagan</div>
        <p style="font-size:0.86rem; margin-bottom:14px;">Masalan: "Mening rasmlarim" yoki "Mening fayllarim" bucketini yarating</p>
        <button class="btn btn-primary btn-sm" data-quick-new-bucket>+ Yangi bucket yaratish</button>
      </div>
    `;

    const overviewGrid = document.getElementById('overview-buckets-grid');
    const storageGrid = document.getElementById('storage-buckets-grid');

    if (state.buckets.length === 0) {
      overviewGrid.innerHTML = emptyHtml;
      storageGrid.innerHTML = emptyHtml;
    } else {
      const cardsHtml = state.buckets.map(renderBucketCardHtml).join('');
      overviewGrid.innerHTML = cardsHtml;
      storageGrid.innerHTML =
        `<div class="bucket-card ${state.selectedBucketId === null ? 'selected' : ''}" data-open-bucket="ALL">
           <div class="bucket-card-top">
             <div class="bucket-card-icon" style="background:rgba(148,163,184,0.16); border:1px solid rgba(148,163,184,0.3);">☁️</div>
           </div>
           <h3>Barcha fayllar</h3>
           <p>Barcha bucketlardagi shifrlangan obyektlar</p>
           <div class="bucket-card-meta">
             <span>${state.objects.length} ta fayl</span>
             <strong style="color:#fff;">${formatBytes(state.quota.usedBytes)}</strong>
           </div>
         </div>` + cardsHtml;
    }

    // Bind bucket interactions
    document.querySelectorAll('[data-quick-new-bucket]').forEach((btn) => {
      btn.addEventListener('click', () => openBucketModal());
    });

    document.querySelectorAll('[data-sb-bucket]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedBucketId = btn.getAttribute('data-sb-bucket');
        switchView('storage');
        renderBuckets();
        renderFiles();
      });
    });

    document.querySelectorAll('[data-open-bucket]').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('[data-edit-bucket]') || e.target.closest('[data-delete-bucket]')) return;
        const id = card.getAttribute('data-open-bucket');
        state.selectedBucketId = id === 'ALL' ? null : id;
        switchView('storage');
        renderBuckets();
        renderFiles();
      });
    });

    document.querySelectorAll('[data-edit-bucket]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const b = state.buckets.find((x) => x.id === btn.getAttribute('data-edit-bucket'));
        if (b) openBucketModal(b);
      });
    });

    document.querySelectorAll('[data-delete-bucket]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-delete-bucket');
        const b = state.buckets.find((x) => x.id === id);
        if (!b) return;
        if (!confirm(`"${b.name}" bucketini va ichidagi barcha (${b.objectCount} ta) fayllarni o'chirishni tasdiqlaysizmi?`)) return;
        try {
          await apiRequest(`/api/storage/buckets/${id}`, { method: 'DELETE' });
          if (state.selectedBucketId === id) state.selectedBucketId = null;
          showToast(`"${b.name}" bucketi o'chirildi`, 'success');
          await refreshAll();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  function renderFiles() {
    const bucketMap = new Map(state.buckets.map((b) => [b.id, b]));
    const activeBucket = state.selectedBucketId ? bucketMap.get(state.selectedBucketId) : null;

    document.getElementById('current-bucket-title').textContent = activeBucket
      ? `${activeBucket.icon} ${activeBucket.name}`
      : '📂 Barcha shifrlangan fayllar';
    document.getElementById('current-bucket-subtitle').textContent = activeBucket
      ? activeBucket.description || `${activeBucket.objectCount} ta shifrlangan obyekt • ${formatBytes(activeBucket.usedBytes)}`
      : "Har bir fayl va uning tavsifi AES-256-GCM bilan himoyalangan";

    const query = (document.getElementById('file-search-input').value || '').trim().toLowerCase();
    let list = state.objects;
    if (state.selectedBucketId) {
      list = list.filter((o) => o.bucketId === state.selectedBucketId);
    }
    if (query) {
      list = list.filter(
        (o) =>
          o.name.toLowerCase().includes(query) ||
          (o.description && o.description.toLowerCase().includes(query))
      );
    }

    const container = document.getElementById('files-list');
    if (list.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">🔐</div>
          <div style="font-weight:700; margin-bottom:4px;">${query ? 'Qidiruv bo\'yicha fayl topilmadi' : 'Bu yerda hali fayllar yo\'q'}</div>
          <p style="font-size:0.84rem;">"Fayl yuklash" tugmasini bosing — fayllaringiz shifrlangan holda bulutga saqlanadi.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = list
      .map((o) => {
        const b = bucketMap.get(o.bucketId);
        const emoji = getFileEmoji(o.mime, o.name);
        return `
          <div class="file-row">
            <div class="file-type-icon">${emoji}</div>
            <div>
              <div class="file-name">${escapeHtml(o.name)}</div>
              <div class="file-meta-line">
                ${b ? `<span class="badge badge-primary" style="padding:2px 8px; font-size:0.72rem;">${escapeHtml(b.icon)} ${escapeHtml(b.name)}</span>` : ''}
                <span>${formatBytes(o.sizeBytes)}</span>
                <span>•</span>
                <span>${formatDate(o.createdAt)}</span>
                <span class="badge badge-emerald" style="padding:2px 7px; font-size:0.68rem;">🔒 AES-256</span>
              </div>
            </div>
            <div class="file-desc-cell ${o.description ? '' : 'file-desc-empty'}">
              ${o.description ? escapeHtml(o.description) : 'Tavsif kiritilmagan'}
            </div>
            <div class="file-actions">
              <button class="btn btn-secondary btn-sm" data-preview-obj="${escapeHtml(o.id)}" title="Ko'rish">👁️</button>
              <button class="btn btn-secondary btn-sm" data-edit-obj="${escapeHtml(o.id)}" title="Tavsifni tahrirlash">✏️</button>
              <button class="btn btn-primary btn-sm" data-download-obj="${escapeHtml(o.id)}" title="Yuklab olish">⬇️</button>
              <button class="btn btn-danger btn-sm" data-delete-obj="${escapeHtml(o.id)}" title="O'chirish">🗑️</button>
            </div>
          </div>
        `;
      })
      .join('');

    // Wire file actions
    container.querySelectorAll('[data-preview-obj]').forEach((btn) => {
      btn.addEventListener('click', () => previewObject(btn.getAttribute('data-preview-obj')));
    });
    container.querySelectorAll('[data-edit-obj]').forEach((btn) => {
      btn.addEventListener('click', () => openEditFileModal(btn.getAttribute('data-edit-obj')));
    });
    container.querySelectorAll('[data-download-obj]').forEach((btn) => {
      btn.addEventListener('click', () => downloadObject(btn.getAttribute('data-download-obj')));
    });
    container.querySelectorAll('[data-delete-obj]').forEach((btn) => {
      btn.addEventListener('click', () => deleteObject(btn.getAttribute('data-delete-obj')));
    });
  }

  document.getElementById('file-search-input').addEventListener('input', renderFiles);

  // Decrypt & Download blob helper
  async function fetchAndDecryptBlob(obj) {
    const cipherBuf = await apiRequest(`/api/storage/objects/${obj.id}/blob`, {
      responseType: 'arrayBuffer',
    });
    const plainBuf = await BulutCrypto.decryptBuffer(state.vaultKey, cipherBuf, obj.fileIv);
    return new Blob([plainBuf], { type: obj.mime || 'application/octet-stream' });
  }

  async function downloadObject(objectId) {
    const obj = state.objects.find((o) => o.id === objectId);
    if (!obj) return;
    try {
      showToast('Fayl shifrdan chiqarilmoqda...', 'info');
      const blob = await fetchAndDecryptBlob(obj);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = obj.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`"${obj.name}" yuklab olindi`, 'success');
    } catch (err) {
      showToast(err.message || 'Faylni yuklab olishda xatolik', 'error');
    }
  }

  async function previewObject(objectId) {
    const obj = state.objects.find((o) => o.id === objectId);
    if (!obj) return;
    state.previewObject = obj;
    document.getElementById('preview-title').textContent = `👁️ ${obj.name}`;
    const body = document.getElementById('preview-body');
    body.innerHTML = `<div style="padding:30px; color:var(--text-secondary);">🔐 Shifrdan chiqarilmoqda...</div>`;
    openModal('modal-preview');

    try {
      const blob = await fetchAndDecryptBlob(obj);
      const url = URL.createObjectURL(blob);
      state.previewBlobUrl = url;
      const m = (obj.mime || '').toLowerCase();

      let contentHtml = '';
      if (m.startsWith('image/')) {
        contentHtml = `<img src="${url}" alt="${escapeHtml(obj.name)}" />`;
      } else if (m.startsWith('video/')) {
        contentHtml = `<video src="${url}" controls style="max-width:100%; max-height:58vh; border-radius:12px;"></video>`;
      } else if (m.startsWith('audio/')) {
        contentHtml = `<audio src="${url}" controls style="width:100%;"></audio>`;
      } else if (m === 'application/pdf') {
        contentHtml = `<iframe src="${url}" style="width:100%; height:55vh; border:1px solid var(--border-subtle); border-radius:12px;"></iframe>`;
      } else if (m.startsWith('text/') || m.includes('json') || m.includes('xml') || obj.sizeBytes < 200000) {
        const text = await blob.text();
        contentHtml = `<pre class="preview-text">${escapeHtml(text.slice(0, 50000))}</pre>`;
      } else {
        contentHtml = `<div style="padding:24px; text-align:center;">
          <div style="font-size:2.4rem; margin-bottom:8px;">${getFileEmoji(obj.mime, obj.name)}</div>
          <div>Ushbu fayl formatini brauzerda bevosita ko'rib bo'lmaydi. Uni yuklab olib ochishingiz mumkin.</div>
        </div>`;
      }

      body.innerHTML = `
        ${contentHtml}
        <div style="width:100%; background:rgba(7,11,20,0.65); border:1px solid var(--border-subtle); border-radius:12px; padding:14px; font-size:0.84rem;">
          <div><strong>Tavsif:</strong> ${escapeHtml(obj.description || 'Kiritilmagan')}</div>
          <div style="margin-top:6px; color:var(--text-secondary); display:flex; gap:14px; flex-wrap:wrap;">
            <span>Hajm: <strong>${formatBytes(obj.sizeBytes)}</strong></span>
            <span>Format: <strong>${escapeHtml(obj.mime || 'noma\'lum')}</strong></span>
            <span>Shifrlash: <strong>AES-256-GCM</strong></span>
            <span>SHA-256: <code style="font-family:var(--font-mono); font-size:0.75rem;">${escapeHtml(obj.checksum.slice(0, 16))}...</code></span>
          </div>
        </div>
      `;
    } catch (err) {
      body.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message || 'Shifrdan chiqarib bo\'lmadi')}</div>`;
    }
  }

  document.getElementById('btn-preview-download').addEventListener('click', () => {
    if (state.previewObject) downloadObject(state.previewObject.id);
  });

  async function deleteObject(objectId) {
    const obj = state.objects.find((o) => o.id === objectId);
    if (!obj) return;
    if (!confirm(`"${obj.name}" faylini bulutdan butunlay o'chirishni tasdiqlaysizmi?`)) return;
    try {
      await apiRequest(`/api/storage/objects/${objectId}`, { method: 'DELETE' });
      showToast(`"${obj.name}" o'chirildi`, 'success');
      await refreshAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // Bucket Create / Edit Modal
  function openBucketModal(existing = null) {
    document.getElementById('modal-bucket-title').textContent = existing
      ? '✏️ Bucketni tahrirlash'
      : '🪣 Yangi Bucket yaratish';
    document.getElementById('bucket-edit-id').value = existing ? existing.id : '';
    document.getElementById('bucket-name').value = existing ? existing.name : '';
    document.getElementById('bucket-desc').value = existing ? existing.description : '';
    document.getElementById('bucket-presets').classList.toggle('hidden', Boolean(existing));

    state.bucketIcon = existing ? existing.icon : '📁';
    state.bucketColor = existing ? existing.color : '#6366f1';
    syncBucketPickerUI();
    openModal('modal-bucket');
  }

  function syncBucketPickerUI() {
    document.querySelectorAll('#bucket-icon-picker [data-icon]').forEach((el) => {
      el.classList.toggle('active', el.getAttribute('data-icon') === state.bucketIcon);
      el.style.borderColor = el.classList.contains('active') ? '#818cf8' : '';
      el.style.background = el.classList.contains('active') ? 'rgba(99,102,241,0.25)' : '';
    });
    document.querySelectorAll('#bucket-color-picker [data-color]').forEach((el) => {
      el.classList.toggle('active', el.getAttribute('data-color') === state.bucketColor);
    });
  }

  document.querySelectorAll('#bucket-presets [data-preset-name]').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.getElementById('bucket-name').value = chip.getAttribute('data-preset-name');
      state.bucketIcon = chip.getAttribute('data-preset-icon');
      state.bucketColor = chip.getAttribute('data-preset-color');
      syncBucketPickerUI();
    });
  });

  document.querySelectorAll('#bucket-icon-picker [data-icon]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.bucketIcon = btn.getAttribute('data-icon');
      syncBucketPickerUI();
    });
  });

  document.querySelectorAll('#bucket-color-picker [data-color]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.bucketColor = btn.getAttribute('data-color');
      syncBucketPickerUI();
    });
  });

  ['btn-sidebar-new-bucket', 'btn-top-new-bucket', 'btn-storage-new-bucket', 'btn-bonus-create-bucket'].forEach((id) => {
    document.getElementById(id)?.addEventListener('click', () => openBucketModal());
  });

  document.getElementById('form-bucket').addEventListener('submit', async (e) => {
    e.preventDefault();
    const editId = document.getElementById('bucket-edit-id').value;
    const name = document.getElementById('bucket-name').value.trim();
    const desc = document.getElementById('bucket-desc').value.trim();
    if (!name) return;

    const btn = document.getElementById('btn-save-bucket');
    btn.disabled = true;

    try {
      const encName = await BulutCrypto.encryptText(state.vaultKey, name);
      const encDesc = desc ? await BulutCrypto.encryptText(state.vaultKey, desc) : null;

      const payload = {
        encryptedName: encName.ciphertext,
        nameIv: encName.iv,
        encryptedDescription: encDesc ? encDesc.ciphertext : null,
        descIv: encDesc ? encDesc.iv : null,
        icon: state.bucketIcon,
        color: state.bucketColor,
      };

      if (editId) {
        await apiRequest(`/api/storage/buckets/${editId}`, { method: 'PATCH', body: payload });
        showToast('Bucket yangilandi', 'success');
      } else {
        const res = await apiRequest('/api/storage/buckets', { method: 'POST', body: payload });
        state.selectedBucketId = res.bucket.id;
        showToast(`"${name}" bucketi yaratildi!`, 'success');
      }

      closeModal('modal-bucket');
      await refreshAll();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  // Upload Modal
  function openUploadModal(preselectedFile = null) {
    // 1. 3 kunlik bepul muddat tugaganini tekshirish
    if (isTrialExpired()) {
      showToast("⏳ 3 kunlik bepul muddatingiz tugagan! Fayl yuklash uchun tarif sotib oling.", 'error');
      switchView('billing');
      return;
    }

    if (state.buckets.length === 0) {
      showToast('Avval kamida bitta bucket yarating (masalan: Mening fayllarim)', 'warning');
      openBucketModal();
      return;
    }
    const sel = document.getElementById('upload-bucket');
    sel.innerHTML = state.buckets
      .map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.icon)} ${escapeHtml(b.name)}</option>`)
      .join('');
    if (state.selectedBucketId) sel.value = state.selectedBucketId;

    document.getElementById('upload-error').classList.add('hidden');
    document.getElementById('upload-desc').value = '';
    const fileInput = document.getElementById('upload-file');
    fileInput.value = '';
    const hint = document.getElementById('upload-file-hint');
    hint.textContent = `Bo'sh joy: ${formatBytes(state.quota.freeBytes)} • Maksimal fayl hajmi: 500 MB`;
    hint.className = 'form-hint';

    if (preselectedFile) {
      const dt = new DataTransfer();
      dt.items.add(preselectedFile);
      fileInput.files = dt.files;
      const tooBig = preselectedFile.size > MAX_SINGLE_FILE_BYTES;
      const fits = !tooBig && preselectedFile.size <= state.quota.freeBytes;
      hint.textContent = tooBig
        ? `❌ Xatolik: ${preselectedFile.name} (${formatBytes(preselectedFile.size)}) 500 MB limitdan katta!`
        : `Tanlandi: ${preselectedFile.name} (${formatBytes(preselectedFile.size)}) • Bo'sh joy: ${formatBytes(state.quota.freeBytes)}`;
      hint.className = `form-hint ${fits ? 'ok' : 'err'}`;
    }

    openModal('modal-upload');
  }

  document.getElementById('btn-top-upload').addEventListener('click', () => openUploadModal());
  document.getElementById('btn-open-upload-modal').addEventListener('click', () => openUploadModal());

  document.getElementById('upload-file').addEventListener('change', (e) => {
    const f = e.target.files[0];
    const hint = document.getElementById('upload-file-hint');
    if (!f) return;
    if (f.size > MAX_SINGLE_FILE_BYTES) {
      hint.textContent = `❌ Fayl hajmi (${formatBytes(f.size)}) 500 MB dan katta! Qabul qilinmaydi.`;
      hint.className = 'form-hint err';
      return;
    }
    const fits = f.size <= state.quota.freeBytes;
    hint.textContent = `Tanlandi: ${f.name} (${formatBytes(f.size)}) — ${fits ? "Joy yetarli ✓" : "Xotira yetarli emas!"}`;
    hint.className = `form-hint ${fits ? 'ok' : 'err'}`;
  });

  // Drag & Drop zone
  const dropzone = document.getElementById('quick-dropzone');
  dropzone.addEventListener('click', () => openUploadModal());
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    const file = e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) openUploadModal(file);
  });

  document.getElementById('form-upload').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = document.getElementById('upload-error');
    errBox.classList.add('hidden');

    // 1. 3 kunlik bepul muddat tekshiruvi
    if (isTrialExpired()) {
      errBox.textContent = "⏳ 3 kunlik bepul sinov muddatingiz tugadi! Kech qolganingiz sababli fayl qabul qilinmaydi. Davom etish uchun tarif sotib oling.";
      errBox.classList.remove('hidden');
      return;
    }

    const bucketId = document.getElementById('upload-bucket').value;
    const fileInput = document.getElementById('upload-file');
    const file = fileInput.files[0];
    const description = document.getElementById('upload-desc').value.trim();

    if (!file) {
      errBox.textContent = 'Yuklash uchun fayl tanlang';
      errBox.classList.remove('hidden');
      return;
    }

    // 2. 500 MB dan katta faylni qabul qilmaslik
    if (file.size > MAX_SINGLE_FILE_BYTES) {
      errBox.textContent = `❌ Fayl hajmi (${formatBytes(file.size)}) ruxsat etilgan 500 MB limitdan katta! Tizim 500 MB dan katta fayllarni qabul qilmaydi.`;
      errBox.classList.remove('hidden');
      return;
    }

    if (file.size > state.quota.freeBytes) {
      errBox.textContent = `Xotirada yetarli bo'sh joy yo'q (Kerak: ${formatBytes(file.size)}, Bo'sh: ${formatBytes(state.quota.freeBytes)}). Yangi tarif sotib oling.`;
      errBox.classList.remove('hidden');
      return;
    }

    const btn = document.getElementById('btn-submit-upload');
    btn.disabled = true;
    btn.textContent = '🔐 Brauzerda shifrlanmoqda...';

    try {
      const arrayBuf = await file.arrayBuffer();
      const [encFile, encName, encMime, encDesc] = await Promise.all([
        BulutCrypto.encryptBuffer(state.vaultKey, arrayBuf),
        BulutCrypto.encryptText(state.vaultKey, file.name),
        BulutCrypto.encryptText(state.vaultKey, file.type || 'application/octet-stream'),
        description ? BulutCrypto.encryptText(state.vaultKey, description) : Promise.resolve(null),
      ]);

      btn.textContent = '☁️ Shifrlangan blok yuklanmoqda...';

      const metaObj = {
        encryptedName: encName.ciphertext,
        nameIv: encName.iv,
        encryptedDescription: encDesc ? encDesc.ciphertext : null,
        descIv: encDesc ? encDesc.iv : null,
        encryptedMime: encMime.ciphertext,
        mimeIv: encMime.iv,
        fileIv: encFile.iv,
        originalSize: file.size,
      };
      const metaHeader = BulutCrypto.bytesToBase64(new TextEncoder().encode(JSON.stringify(metaObj)));

      await apiRequest(`/api/storage/buckets/${bucketId}/objects`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Object-Meta': metaHeader,
        },
        body: encFile.ciphertextBuffer,
      });

      closeModal('modal-upload');
      showToast(`"${file.name}" muvaffaqiyatli shifrlanib yuklandi!`, 'success');
      state.selectedBucketId = bucketId;
      switchView('storage');
      await refreshAll();
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = '🔐 Shifrlash va Bulutga yuklash';
    }
  });

  // Edit File Metadata / Description Modal
  function openEditFileModal(objectId) {
    const obj = state.objects.find((o) => o.id === objectId);
    if (!obj) return;
    document.getElementById('edit-file-id').value = obj.id;
    document.getElementById('edit-file-name').value = obj.name;
    document.getElementById('edit-file-desc').value = obj.description || '';

    const sel = document.getElementById('edit-file-bucket');
    sel.innerHTML = state.buckets
      .map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.icon)} ${escapeHtml(b.name)}</option>`)
      .join('');
    sel.value = obj.bucketId;
    openModal('modal-edit-file');
  }

  document.getElementById('form-edit-file').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('edit-file-id').value;
    const name = document.getElementById('edit-file-name').value.trim();
    const desc = document.getElementById('edit-file-desc').value.trim();
    const bucketId = document.getElementById('edit-file-bucket').value;
    if (!name) return;

    const btn = document.getElementById('btn-save-edit-file');
    btn.disabled = true;

    try {
      const encName = await BulutCrypto.encryptText(state.vaultKey, name);
      const encDesc = desc ? await BulutCrypto.encryptText(state.vaultKey, desc) : null;

      await apiRequest(`/api/storage/objects/${id}`, {
        method: 'PATCH',
        body: {
          bucketId,
          encryptedName: encName.ciphertext,
          nameIv: encName.iv,
          encryptedDescription: encDesc ? encDesc.ciphertext : null,
          descIv: encDesc ? encDesc.iv : null,
        },
      });

      closeModal('modal-edit-file');
      showToast('Fayl ma\'lumotlari va tavsifi yangilandi', 'success');
      await refreshAll();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  // Billing & Plans
  function renderPlans() {
    const grid = document.getElementById('dashboard-plans-grid');
    const filtered = state.plans.filter((p) => p.type === state.activeBillingTab);

    grid.innerHTML = filtered
      .map((p) => {
        const isFeatured = p.gb === 10;
        const periodLabel = p.type === 'monthly' ? '/ oy' : 'doimiy';
        const badgeClass = p.type === 'monthly' ? 'badge-cyan' : 'badge-amber';
        return `
          <div class="plan-card ${isFeatured ? 'featured' : ''}">
            <div><span class="badge ${badgeClass}">${escapeHtml(p.badge)}</span></div>
            <div class="plan-size">${p.gb} GB</div>
            <div class="plan-price">
              <strong>$${p.priceUsd}</strong>
              <span>${periodLabel}</span>
            </div>
            <p class="plan-desc">${escapeHtml(p.description)}</p>
            <button class="btn ${isFeatured ? 'btn-primary' : 'btn-secondary'}" data-buy-plan="${escapeHtml(p.id)}" style="width:100%;">
              Sotib olish
            </button>
          </div>
        `;
      })
      .join('');

    grid.querySelectorAll('[data-buy-plan]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const plan = state.plans.find((x) => x.id === btn.getAttribute('data-buy-plan'));
        if (!plan) return;
        document.getElementById('checkout-plan-id').value = plan.id;
        document.getElementById('checkout-error').classList.add('hidden');
        document.getElementById('checkout-plan-summary').innerHTML = `
          <span>💎</span>
          <div>
            <strong>${escapeHtml(plan.label)}</strong> (${plan.gb} GB) — <strong>$${plan.priceUsd}</strong>
            <div style="font-size:0.8rem; opacity:0.85;">${
              plan.type === 'monthly' ? '30 kunlik faol oylik tarif' : 'Umrbod muddatsiz doimiy xotira'
            }</div>
          </div>
        `;
        openModal('modal-checkout');
      });
    });
  }

  document.querySelectorAll('[data-billing-tab]').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('[data-billing-tab]').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      state.activeBillingTab = tab.getAttribute('data-billing-tab');
      renderPlans();
    });
  });

  // Format card number nicely
  document.getElementById('checkout-card').addEventListener('input', (e) => {
    const digits = e.target.value.replace(/\D/g, '').slice(0, 16);
    e.target.value = digits.replace(/(\d{4})(?=\d)/g, '$1 ');
  });

  document.getElementById('form-checkout').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = document.getElementById('checkout-error');
    errBox.classList.add('hidden');

    const planId = document.getElementById('checkout-plan-id').value;
    const paymentMethod = document.getElementById('checkout-method').value;
    const cardNumber = document.getElementById('checkout-card').value;

    const btn = document.getElementById('btn-confirm-checkout');
    btn.disabled = true;
    btn.textContent = 'To\'lov qayta ishlanmoqda...';

    try {
      const res = await apiRequest('/api/billing/purchase', {
        method: 'POST',
        body: { planId, paymentMethod, cardNumber },
      });
      closeModal('modal-checkout');
      document.getElementById('form-checkout').reset();
      showToast(res.message, 'success');
      await refreshAll();
      switchView('overview');
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = "To'lovni tasdiqlash va xotirani faollashtirish";
    }
  });

  function renderBillingHistory() {
    const q = state.quota;
    if (!q) return;
    document.getElementById('billing-total-spent').textContent = `Jami to'lov: $${q.totalSpentUsd}`;
    const tbody = document.getElementById('billing-history-body');

    if (!q.purchases || q.purchases.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; color:var(--text-muted); padding:24px;">Hali tarif sotib olinmagan. Hozirda 500 MB bepul bonusdan foydalanmoqdasiz.</td></tr>`;
      return;
    }

    tbody.innerHTML = q.purchases
      .map(
        (p) => `
        <tr>
          <td><strong>${escapeHtml(p.plan_label)}</strong></td>
          <td><span class="badge ${p.plan_type === 'permanent' ? 'badge-amber' : 'badge-cyan'}">${p.plan_type === 'permanent' ? 'Doimiy' : 'Oylik'}</span></td>
          <td>${formatBytes(p.storage_bytes)}</td>
          <td><strong>$${p.price_usd}</strong></td>
          <td>${escapeHtml(p.payment_method)} •••• ${escapeHtml(p.card_last4 || '****')}</td>
          <td>${formatDate(p.purchased_at)}</td>
          <td>${p.plan_type === 'permanent' ? '<span class="badge badge-emerald">♾️ Umrbod</span>' : formatShortDate(p.expires_at)}</td>
        </tr>
      `
      )
      .join('');
  }

  // Dismiss welcome bonus notice
  document.getElementById('btn-dismiss-bonus').addEventListener('click', async () => {
    try {
      await apiRequest('/api/auth/ack-bonus', { method: 'POST' });
      state.user.bonusNoticeSeen = true;
      document.getElementById('welcome-bonus-banner').classList.add('hidden');
    } catch {
      document.getElementById('welcome-bonus-banner').classList.add('hidden');
    }
  });

  // Unlock Vault Key modal submit
  document.getElementById('form-unlock').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = document.getElementById('unlock-error');
    errBox.classList.add('hidden');
    const pwd = document.getElementById('unlock-password').value;

    try {
      state.vaultKey = await BulutCrypto.unlockVaultKey(
        pwd,
        state.user.encSalt,
        state.user.wrappedVaultKey,
        state.user.wrapIv
      );
      closeModal('modal-unlock');
      await refreshAll();
    } catch {
      errBox.textContent = "Parol noto'g'ri — shifrlash kalitini ochib bo'lmadi";
      errBox.classList.remove('hidden');
    }
  });

  // Bootstrap Dashboard
  async function init() {
    try {
      const me = await apiRequest('/api/auth/me');
      state.user = me.user;
      state.quota = me.quota;
    } catch {
      window.location.href = '/';
      return;
    }

    const key = await BulutCrypto.getSessionVaultKey();
    if (!key) {
      openModal('modal-unlock');
      return;
    }
    state.vaultKey = key;
    await refreshAll();
  }

  init();
})();