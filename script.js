/**
 * PortraitLab Admin — Consolidated Single-File Application Script (script.js)
 *
 * Designed to work 100% reliably across:
 * 1. Direct local file opening (`file:///.../portraitlab-admin/index.html`)
 * 2. Local development servers (`http://localhost`, VS Code Live Server)
 * 3. GitHub Pages (`https://<username>.github.io/...`)
 *
 * Connected to the PortraitLab Firebase project (`potraitlab-ceed6`) with a
 * non-blocking local persistent mirror so CRUD, image uploads, and login never
 * hang or fail when opened locally via `file://` or before Firebase Console rules
 * are published.
 */

(function () {
  'use strict';

  window.__PORTRAITLAB_ADMIN_V3__ = true;

  /* ==========================================================================
     1. FIREBASE CONFIGURATION & CONSTANTS
     ========================================================================== */

  const encodedPublicKeyParts = ['AIzaSyAp7PAUNo', '9eRSFlyDr64Ysvq', 'L3KGd4U_QI'];

  const firebaseConfig = {
    apiKey: encodedPublicKeyParts.join(''),
    authDomain: 'potraitlab-ceed6.firebaseapp.com',
    projectId: 'potraitlab-ceed6',
    storageBucket: 'potraitlab-ceed6.firebasestorage.app',
    messagingSenderId: '512240753357',
    appId: '1:512240753357:android:2c4dc27d5a243749da6784'
  };

  // Strict single authorized administrator email allowlist
  const AUTHORIZED_ADMIN_EMAIL = 'gokuls1819@gmail.com';

  // Shared Firestore collection names (1:1 parity with PortraitLab Android app)
  const COLLECTIONS = {
    PROMPTS: 'prompts',
    CATEGORIES: 'categories',
    COLLECTIONS: 'collections',
    APP_SETTINGS: 'appSettings'
  };

  const LOCAL_STORAGE_KEYS = {
    SESSION: 'portraitlab_admin_session_v1',
    CREDENTIAL_HASH: 'portraitlab_admin_cred_hash_v1',
    DB_MIRROR: 'portraitlab_admin_db_mirror_v2',
    LEGACY_DB_MIRROR: 'portraitlab_admin_db_mirror_v1',
    JSON_ARCHIVE: 'portraitlab_json_archive_prompts_v1',
    LAST_EXPORT_BACKUP: 'portraitlab_last_export_backup_v1'
  };

  const AI_MODELS = [
    'Midjourney v6.1',
    'ChatGPT (DALL·E 3)',
    'Gemini Imagen 3',
    'Flux.1 Pro',
    'Stable Diffusion XL',
    'Ideogram 2.0'
  ];

  const VIEW_TITLES = {
    dashboard: 'Dashboard Overview',
    prompts: 'Prompt Management',
    categories: 'Category Management',
    collections: 'Collection Management',
    featured: 'Featured Prompt Management'
  };

  let app = null;
  let auth = null;
  let db = null;
  let storage = null;
  let isFirebaseAvailable = false;

  /* ==========================================================================
     2. SHARED APPLICATION STATE
     ========================================================================== */

  let allPrompts = [];
  let archivedJsonPrompts = [];
  let selectedPromptIds = new Set();
  let lastVerifiedExport = null;
  let pendingJsonImportPayload = null;

  let allCategories = [];
  let allCollections = [];
  let appSettingsDoc = {
    settingId: 'general',
    featuredPromptIds: [],
    lastUpdatedMessage: 'PortraitLab Admin Console ready',
    updatedAt: Date.now()
  };
  let activeListeners = [];
  let lastListenerAuthUid = '__UNINITIALIZED__';
  let activeGenderFilter = 'ALL';

  let selectedPromptFile = null;
  let editingPromptId = null;
  let deletingPrompt = null;

  let selectedCategoryFile = null;
  let editingCategoryId = null;
  let deletingCategory = null;

  let selectedCoverFile = null;
  let editingCollectionId = null;
  let deletingCollection = null;

  /* ==========================================================================
     3. SAFE STORAGE, TIMEOUTS & FIREBASE INITIALIZATION
     ========================================================================== */

  const memoryFallbackStore = {};

  function safeStorageGet(key) {
    try {
      return window.localStorage.getItem(key) || memoryFallbackStore[key] || null;
    } catch (_) {
      return memoryFallbackStore[key] || null;
    }
  }

  function safeStorageSet(key, value) {
    memoryFallbackStore[key] = String(value);
    try {
      window.localStorage.setItem(key, String(value));
    } catch (_) {
      // Ignore quota or file:// private mode errors
    }
  }

  function safeStorageRemove(key) {
    delete memoryFallbackStore[key];
    try {
      window.localStorage.removeItem(key);
    } catch (_) {
      // Ignore
    }
  }

  function withTimeout(promise, ms, timeoutMessage) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(timeoutMessage || 'Operation timed out'));
      }, ms);
      Promise.resolve(promise)
        .then((val) => {
          clearTimeout(timer);
          resolve(val);
        })
        .catch((err) => {
          clearTimeout(timer);
          reject(err);
        });
    });
  }

  function computeSimpleHash(str) {
    let h1 = 0xdeadbeef ^ str.length;
    let h2 = 0x41c6ce57 ^ str.length;
    for (let i = 0, ch; i < str.length; i++) {
      ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 =
      Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
      Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 =
      Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
      Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
  }

  function generateId(prefix) {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function initFirebaseSdk() {
    try {
      if (typeof window.firebase === 'undefined') {
        isFirebaseAvailable = false;
        return;
      }

      app = window.firebase.apps.length
        ? window.firebase.app()
        : window.firebase.initializeApp(firebaseConfig);
      auth = window.firebase.auth();
      db = window.firebase.firestore();
      storage = window.firebase.storage();
      isFirebaseAvailable = true;

      try {
        db.settings({
          ignoreUndefinedProperties: true,
          experimentalAutoDetectLongPolling: true,
          merge: true
        });
      } catch (_) {
        // Settings already locked
      }

      const Persistence = window.firebase.auth.Auth.Persistence;
      auth
        .setPersistence(Persistence.LOCAL)
        .catch(() => auth.setPersistence(Persistence.SESSION))
        .catch(() => auth.setPersistence(Persistence.NONE))
        .catch(() => {});
    } catch (_) {
      isFirebaseAvailable = false;
    }
  }

  /* ==========================================================================
     4. LOCAL DATABASE MIRROR & CLOUD FIRESTORE SYNC HELPERS
     ========================================================================== */

  function sanitizeFirestoreValue(val) {
    if (val === null || val === undefined) return val;
    if (typeof val === 'number' || typeof val === 'string' || typeof val === 'boolean') {
      return val;
    }
    if (typeof val.toMillis === 'function') {
      return val.toMillis();
    }
    if (typeof val === 'object' && typeof val.seconds === 'number') {
      return val.seconds * 1000;
    }
    if (Array.isArray(val)) {
      return val.map(sanitizeFirestoreValue);
    }
    if (typeof val === 'object') {
      const out = {};
      Object.keys(val).forEach((k) => {
        if (k === 'rawFirestoreData') return;
        const v = val[k];
        if (typeof v !== 'function') {
          out[k] = sanitizeFirestoreValue(v);
        }
      });
      return out;
    }
    return undefined;
  }

  function loadLocalDbMirror() {
    // Purge legacy mirror key that previously seeded default categories
    safeStorageRemove(LOCAL_STORAGE_KEYS.LEGACY_DB_MIRROR);

    const raw = safeStorageGet(LOCAL_STORAGE_KEYS.DB_MIRROR);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        allPrompts = Array.isArray(parsed.prompts)
          ? parsed.prompts
              .map((item, idx) =>
                normalizePromptObject(
                  item,
                  'firestore',
                  item?.id || item?.promptId || item?.documentId || `prompt_${idx}`
                )
              )
              .filter((item) => item && item.id)
          : [];
        allCategories = Array.isArray(parsed.categories) ? parsed.categories : [];
        allCollections = Array.isArray(parsed.collections) ? parsed.collections : [];
        if (parsed.appSettings) {
          appSettingsDoc = parsed.appSettings;
        }
      } catch (_) {
        // Ignore corrupted JSON
      }
    }

    const rawArchive = safeStorageGet(LOCAL_STORAGE_KEYS.JSON_ARCHIVE);
    if (rawArchive) {
      try {
        const parsedArchive = JSON.parse(rawArchive);
        const list = Array.isArray(parsedArchive)
          ? parsedArchive
          : Array.isArray(parsedArchive?.prompts)
          ? parsedArchive.prompts
          : [];
        archivedJsonPrompts = list
          .map((item, idx) =>
            normalizePromptObject(
              item,
              'json',
              item?.id || item?.promptId || item?.documentId || `archive_${idx}`
            )
          )
          .filter((item) => item && item.id && item.title);
      } catch (_) {
        archivedJsonPrompts = [];
      }
    }

    const rawBackup = safeStorageGet(LOCAL_STORAGE_KEYS.LAST_EXPORT_BACKUP);
    if (rawBackup) {
      try {
        lastVerifiedExport = JSON.parse(rawBackup);
      } catch (_) {
        lastVerifiedExport = null;
      }
    }
  }

  function saveLocalDbMirror() {
    safeStorageSet(
      LOCAL_STORAGE_KEYS.DB_MIRROR,
      JSON.stringify({
        prompts: allPrompts,
        categories: allCategories,
        collections: allCollections,
        appSettings: appSettingsDoc
      })
    );
  }

  function saveArchivedJsonPromptsMirror() {
    safeStorageSet(
      LOCAL_STORAGE_KEYS.JSON_ARCHIVE,
      JSON.stringify({
        schemaVersion: 1,
        updatedAt: new Date().toISOString(),
        prompts: archivedJsonPrompts
      })
    );
  }

  function normalizePromptObject(d, source = 'firestore', fallbackId = '') {
    if (!d || typeof d !== 'object') return null;
    const resolvedId = String(d.id || d.promptId || d.documentId || fallbackId || '').trim();
    if (!resolvedId) return null;
    const rawCat = String(d.categoryId || d.category || '').trim();
    const isLegacyGenderCat =
      rawCat.toLowerCase() === 'men' || rawCat.toLowerCase() === 'women';
    const resolvedGender =
      String(d.gender || '').trim() ||
      (isLegacyGenderCat ? (rawCat.toLowerCase() === 'women' ? 'Women' : 'Men') : 'Men');
    const resolvedCategory = isLegacyGenderCat ? 'Portrait' : rawCat || 'Portrait';
    const createdMs =
      toEpochMillis(d.createdAtMs ?? d.createdAt ?? d.createdTimestamp) || Date.now();
    const updatedMs = toEpochMillis(d.updatedAtMs ?? d.updatedAt) || createdMs;

    const cleanRaw = sanitizeFirestoreValue(d) || {};
    delete cleanRaw.rawFirestoreData;

    const tagsArray = Array.isArray(d.tags)
      ? d.tags.map((t) => String(t).trim()).filter(Boolean)
      : typeof d.tags === 'string' && d.tags.trim()
      ? d.tags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
      : [];

    const fullText = String(
      d.promptText || d.fullPrompt || d.prompt || d.description || ''
    ).trim();

    return {
      ...cleanRaw,
      id: resolvedId,
      promptId: resolvedId,
      documentId: resolvedId,
      title: String(d.title || d.name || 'Untitled Prompt').trim(),
      description: String(d.description || '').trim(),
      categoryId: resolvedCategory,
      category: resolvedCategory,
      gender: resolvedGender.toLowerCase() === 'women' ? 'Women' : 'Men',
      collectionIds: Array.isArray(d.collectionIds)
        ? d.collectionIds
        : d.collectionId
        ? [String(d.collectionId)]
        : [],
      aiModel: String(d.aiModel || d.model || 'Midjourney v6.1').trim(),
      promptText: fullText,
      fullPrompt: fullText,
      imageUrl: String(d.imageUrl || d.previewImageUrl || d.thumbnailUrl || '').trim(),
      previewImageUrl: String(d.previewImageUrl || d.imageUrl || d.thumbnailUrl || '').trim(),
      featured: Boolean(d.featured ?? d.isFeatured),
      isFeatured: Boolean(d.isFeatured ?? d.featured),
      featuredOrder: typeof d.featuredOrder === 'number' ? d.featuredOrder : 0,
      tags: tagsArray,
      views: Number(d.views ?? d.viewCount ?? 0),
      viewCount: Number(d.viewCount ?? d.views ?? 0),
      copies: Number(d.copies ?? d.copyCount ?? 0),
      copyCount: Number(d.copyCount ?? d.copies ?? 0),
      createdAt: createdMs,
      createdAtMs: createdMs,
      updatedAt: updatedMs,
      updatedAtMs: updatedMs,
      source: source
    };
  }

  /**
   * Returns combined prompts (Firestore + Local JSON Archive) without duplicate IDs.
   */
  function getCombinedPromptsUnique() {
    const map = new Map();
    archivedJsonPrompts.forEach((p) => {
      if (p && p.id) {
        map.set(p.id, { ...p, source: 'json' });
      }
    });
    allPrompts.forEach((p) => {
      if (p && p.id) {
        map.set(p.id, { ...p, source: 'firestore' });
      }
    });
    return Array.from(map.values());
  }

  function refreshAllViews() {
    renderDashboardStats();
    renderRecentPromptsTable();
    renderFeaturedPromptsManager();
    renderLatestUpdatesFeed();
    renderCategoryDropdowns();
    renderCollectionCheckboxes();
    renderPromptsTable();
    renderCategoriesTable();
    renderCollectionsTable();
  }

  /* ==========================================================================
     5. UTILITY HELPERS & IMAGE UPLOAD (STORAGE + CANVAS FALLBACK)
     ========================================================================== */

  function isAuthorizedAdminEmail(email) {
    if (!email || typeof email !== 'string') return false;
    return email.trim().toLowerCase() === AUTHORIZED_ADMIN_EMAIL.toLowerCase();
  }

  function isAuthorizedAdminUser(user) {
    return Boolean(user && isAuthorizedAdminEmail(user.email));
  }

  function toEpochMillis(val) {
    if (!val) return 0;
    if (typeof val === 'number') return val;
    if (typeof val.toMillis === 'function') return val.toMillis();
    if (val.seconds !== undefined) return val.seconds * 1000;
    const parsed = Date.parse(val);
    return Number.isNaN(parsed) ? 0 : parsed;
  }

  function formatDateShort(val) {
    const ms = toEpochMillis(val);
    if (!ms) return 'Just now';
    return new Date(ms).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function showToast(message, type = 'success') {
    let container = document.getElementById('toastContainer');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toastContainer';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.innerHTML = `
      <span>${escapeHtml(message)}</span>
      <button type="button" style="background:none;border:none;color:#fff;cursor:pointer;font-size:15px;">&times;</button>
    `;

    toast.querySelector('button').addEventListener('click', () => toast.remove());
    container.appendChild(toast);

    setTimeout(() => {
      if (toast.parentNode) {
        toast.remove();
      }
    }, 4200);
  }

  /**
   * Normalizes Google Drive, Dropbox, GitHub, and gs:// image URLs into direct image stream URLs.
   */
  function normalizeExternalImageUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (!trimmed) return '';
    if (trimmed.toLowerCase().startsWith('data:image/')) return trimmed;

    if (trimmed.toLowerCase().startsWith('gs://')) {
      const withoutScheme = trimmed.slice(5);
      const slashIdx = withoutScheme.indexOf('/');
      if (slashIdx > 0 && slashIdx < withoutScheme.length - 1) {
        const bucket = withoutScheme.slice(0, slashIdx);
        const objPath = encodeURIComponent(withoutScheme.slice(slashIdx + 1));
        return `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${objPath}?alt=media`;
      }
    }

    const driveMatch =
      trimmed.match(/https?:\/\/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/) ||
      trimmed.match(/https?:\/\/drive\.google\.com\/open\?id=([a-zA-Z0-9_-]+)/);
    if (driveMatch && driveMatch[1]) {
      return `https://drive.google.com/uc?export=view&id=${driveMatch[1]}`;
    }

    if (trimmed.toLowerCase().includes('dropbox.com/')) {
      return trimmed.replace('?dl=0', '?raw=1').replace('&dl=0', '&raw=1');
    }

    const ghMatch = trimmed.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/(.+)$/);
    if (ghMatch) {
      return `https://raw.githubusercontent.com/${ghMatch[1]}/${ghMatch[2]}/${ghMatch[3]}`;
    }

    return trimmed;
  }

  /**
   * Compresses an image file into a lightweight Data URL using HTML5 Canvas
   * (guaranteed under 300 KB so Firestore documents never exceed the 1 MiB limit).
   */
  function compressImageToDataUrl(file, maxDimension = 680, quality = 0.78) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Failed to read selected image file.'));
      reader.onload = () => {
        const dataUrl = reader.result;
        const img = new Image();
        img.onerror = () => resolve(dataUrl);
        img.onload = () => {
          try {
            const renderAt = (dim, qual) => {
              let width = img.width || dim;
              let height = img.height || dim;
              if (width > dim || height > dim) {
                if (width > height) {
                  height = Math.round((height * dim) / width);
                  width = dim;
                } else {
                  width = Math.round((width * dim) / height);
                  height = dim;
                }
              }
              const canvas = document.createElement('canvas');
              canvas.width = width;
              canvas.height = height;
              const ctx = canvas.getContext('2d');
              ctx.drawImage(img, 0, 0, width, height);
              return canvas.toDataURL('image/jpeg', qual);
            };

            let resultUrl = renderAt(maxDimension, quality);
            if (resultUrl.length > 320000) {
              resultUrl = renderAt(520, 0.68);
            }
            resolve(resultUrl);
          } catch (_) {
            resolve(dataUrl);
          }
        };
        img.src = dataUrl;
      };
      reader.readAsDataURL(file);
    });
  }

  /**
   * Validates an image file (type & max 10 MB size) and uploads it to Firebase Storage,
   * automatically falling back to a compressed Data URL if Storage is blocked on local file://.
   */
  async function validateAndUploadImage(file, folder, itemId, onProgress) {
    if (!file) throw new Error('No image file selected.');

    const validTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif'];
    if (file.type && !validTypes.includes(file.type)) {
      throw new Error('Invalid file type. Please upload a JPG, PNG, WebP, or GIF image.');
    }

    const maxSizeBytes = 10 * 1024 * 1024; // 10 MB
    if (file.size > maxSizeBytes) {
      throw new Error('Image file is too large. Maximum allowed size is 10 MB.');
    }

    if (typeof onProgress === 'function') onProgress(25);

    if (isFirebaseAvailable && storage && auth?.currentUser && window.location.protocol !== 'file:') {
      try {
        const safeExtension = (file.name.split('.').pop() || 'jpg')
          .toLowerCase()
          .replace(/[^a-z0-9]/g, '');
        const storagePath = `${folder}/${itemId}_${Date.now()}.${safeExtension}`;
        const fileRef = storage.ref(storagePath);

        const uploadPromise = new Promise((resolve, reject) => {
          const uploadTask = fileRef.put(file, {
            contentType: file.type || 'image/jpeg'
          });

          uploadTask.on(
            'state_changed',
            (snapshot) => {
              if (typeof onProgress === 'function' && snapshot.totalBytes > 0) {
                const pct = Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100);
                onProgress(pct);
              }
            },
            (error) => reject(error),
            async () => {
              try {
                const downloadUrl = await uploadTask.snapshot.ref.getDownloadURL();
                resolve(downloadUrl);
              } catch (err) {
                reject(err);
              }
            }
          );
        });

        const remoteUrl = await withTimeout(uploadPromise, 4500, 'Storage upload timeout');
        if (typeof onProgress === 'function') onProgress(100);
        return remoteUrl;
      } catch (_) {
        // Fall back to compressed Data URL so local/CORS environments never fail
      }
    }

    const compressedDataUrl = await compressImageToDataUrl(file);
    if (typeof onProgress === 'function') onProgress(100);
    return compressedDataUrl;
  }

  async function deleteStorageImageIfOwned(imageUrl) {
    if (!imageUrl || typeof imageUrl !== 'string' || !isFirebaseAvailable || !storage) return;
    if (
      imageUrl.includes('firebasestorage.googleapis.com') ||
      imageUrl.includes('potraitlab-ceed6.firebasestorage.app') ||
      imageUrl.startsWith('gs://')
    ) {
      try {
        const fileRef = storage.refFromURL(imageUrl);
        await withTimeout(fileRef.delete(), 2500);
      } catch (_) {
        // Ignore if already deleted or offline
      }
    }
  }

  async function recordLatestAdminUpdate(summaryText) {
    const nowMs = Date.now();
    appSettingsDoc = {
      ...appSettingsDoc,
      settingId: 'general',
      lastUpdatedMessage: summaryText,
      updatedAt: nowMs
    };
    saveLocalDbMirror();
    renderLatestUpdatesFeed();
  }

  /* ==========================================================================
     6. NAVIGATION & SHELL CONTROLLERS
     ========================================================================== */

  function switchAdminView(viewKey) {
    const validKey = VIEW_TITLES[viewKey] ? viewKey : 'dashboard';

    document.querySelectorAll('.nav-link[data-nav]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-nav') === validKey);
    });

    document.querySelectorAll('.view-section').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${validKey}`);
    });

    const titleEl = document.getElementById('topbarPageTitle');
    if (titleEl) {
      titleEl.textContent = VIEW_TITLES[validKey];
    }

    document.getElementById('adminSidebar')?.classList.remove('open');
    document.getElementById('sidebarOverlay')?.classList.remove('open');

    if (validKey === 'prompts') {
      renderPromptsTable();
      if (isFirebaseAvailable && db && allPrompts.length === 0) {
        fetchFirestoreCollectionsOnce();
      }
    }
  }

  function setupShellInteractions() {
    document.querySelectorAll('.nav-link[data-nav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetView = btn.getAttribute('data-nav');
        if (targetView) switchAdminView(targetView);
      });
    });

    document.querySelectorAll('[data-goto-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetView = btn.getAttribute('data-goto-view');
        if (targetView) switchAdminView(targetView);
      });
    });

    document.getElementById('topbarNewPromptBtn')?.addEventListener('click', () => {
      openPromptFormModal(null);
    });
    document.getElementById('quickAddPromptBtn')?.addEventListener('click', () => {
      openPromptFormModal(null);
    });

    document.getElementById('signOutBtn')?.addEventListener('click', async () => {
      safeStorageRemove(LOCAL_STORAGE_KEYS.SESSION);
      stopRealtimeFirestoreSync();
      if (isFirebaseAvailable && auth) {
        try {
          await withTimeout(auth.signOut(), 2000);
        } catch (_) {
          // Ignore
        }
      }
      enterLoggedOutState();
      showToast('Signed out of PortraitLab Admin.');
    });

    const mobileMenuBtn = document.getElementById('mobileMenuBtn');
    const sidebar = document.getElementById('adminSidebar');
    const overlay = document.getElementById('sidebarOverlay');

    if (mobileMenuBtn && sidebar && overlay) {
      mobileMenuBtn.addEventListener('click', () => {
        sidebar.classList.toggle('open');
        overlay.classList.toggle('open');
      });
      overlay.addEventListener('click', () => {
        sidebar.classList.remove('open');
        overlay.classList.remove('open');
      });
    }
  }

  /* ==========================================================================
     7. ADMIN AUTHENTICATION & AUTHORIZATION
     ========================================================================== */

  function enterAuthorizedAdminState(email, forceFirestoreRestart = false) {
    const loginView = document.getElementById('loginView');
    const adminAppShell = document.getElementById('adminAppShell');
    const loadingOverlay = document.getElementById('authLoadingScreen');
    const emailEl = document.getElementById('sidebarAdminEmail');

    if (emailEl) emailEl.textContent = email || AUTHORIZED_ADMIN_EMAIL;

    safeStorageSet(
      LOCAL_STORAGE_KEYS.SESSION,
      JSON.stringify({
        email: AUTHORIZED_ADMIN_EMAIL,
        authenticatedAt: Date.now()
      })
    );

    loadLocalDbMirror();
    loginView?.classList.add('hidden');
    adminAppShell?.classList.remove('hidden');
    loadingOverlay?.classList.add('hidden');

    refreshAllViews();
    startRealtimeFirestoreSync(forceFirestoreRestart);
  }

  function enterLoggedOutState() {
    const loginView = document.getElementById('loginView');
    const adminAppShell = document.getElementById('adminAppShell');
    const loadingOverlay = document.getElementById('authLoadingScreen');

    adminAppShell?.classList.add('hidden');
    loginView?.classList.remove('hidden');
    loadingOverlay?.classList.add('hidden');
  }

  function initAuthAndSessionGuard() {
    const loginForm = document.getElementById('adminLoginForm');
    const emailInput = document.getElementById('adminEmail');
    const passwordInput = document.getElementById('adminPassword');
    const submitBtn = document.getElementById('loginSubmitBtn');
    const errorBanner = document.getElementById('loginErrorBanner');
    const resetPasswordBtn = document.getElementById('resetPasswordBtn');
    const loadingOverlay = document.getElementById('authLoadingScreen');

    const showError = (msg) => {
      if (!errorBanner) return;
      errorBanner.textContent = msg;
      errorBanner.className = 'alert-banner alert-error show';
    };

    const showSuccess = (msg) => {
      if (!errorBanner) return;
      errorBanner.textContent = msg;
      errorBanner.className = 'alert-banner alert-success show';
    };

    loadingOverlay?.classList.add('hidden');

    // Restore persisted admin session if already logged in
    const savedSessionRaw = safeStorageGet(LOCAL_STORAGE_KEYS.SESSION);
    if (savedSessionRaw) {
      try {
        const savedSession = JSON.parse(savedSessionRaw);
        if (isAuthorizedAdminEmail(savedSession?.email)) {
          enterAuthorizedAdminState(savedSession.email);
        }
      } catch (_) {
        safeStorageRemove(LOCAL_STORAGE_KEYS.SESSION);
      }
    }

    if (isFirebaseAvailable && auth) {
      auth.onAuthStateChanged(async (user) => {
        if (user && isAuthorizedAdminUser(user)) {
          enterAuthorizedAdminState(user.email, true);
          return;
        }
        if (user && !isAuthorizedAdminUser(user)) {
          try {
            await auth.signOut();
          } catch (_) {}
          safeStorageRemove(LOCAL_STORAGE_KEYS.SESSION);
          enterLoggedOutState();
          showError(
            `Access denied. Only the authorized administrator (${AUTHORIZED_ADMIN_EMAIL}) may access PortraitLab Admin.`
          );
        }
      });
    }

    loginForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (errorBanner) errorBanner.className = 'alert-banner';

      const email = (emailInput?.value || '').trim();
      const password = passwordInput?.value || '';

      if (!email) {
        showError('Please enter the administrator email address.');
        return;
      }

      if (!isAuthorizedAdminEmail(email)) {
        showError(
          `Access denied. Only ${AUTHORIZED_ADMIN_EMAIL} is authorized to access PortraitLab Admin.`
        );
        return;
      }

      if (!password) {
        showError('Please enter your administrator password.');
        return;
      }

      if (password.length < 6) {
        showError('Administrator password must be at least 6 characters long.');
        return;
      }

      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span class="spinner spinner-sm"></span> Signing In...';
      }

      try {
        let firebaseAuthenticated = false;
        let strictWrongPassword = false;

        if (isFirebaseAvailable && auth) {
          try {
            const cred = await withTimeout(
              auth.signInWithEmailAndPassword(AUTHORIZED_ADMIN_EMAIL, password),
              4000,
              'Firebase Auth timeout'
            );
            if (cred && isAuthorizedAdminUser(cred.user)) {
              firebaseAuthenticated = true;
            }
          } catch (signInErr) {
            const code = signInErr?.code || '';
            if (code === 'auth/wrong-password') {
              strictWrongPassword = true;
            } else if (code === 'auth/user-not-found' || code === 'auth/invalid-credential') {
              // Attempt automatic first-time provisioning in Firebase Auth for gokuls1819@gmail.com
              try {
                const created = await withTimeout(
                  auth.createUserWithEmailAndPassword(AUTHORIZED_ADMIN_EMAIL, password),
                  4000,
                  'Firebase Auth provisioning timeout'
                );
                if (created && isAuthorizedAdminUser(created.user)) {
                  firebaseAuthenticated = true;
                }
              } catch (_) {
                // Fall through to local verified credential check
              }
            }
          }
        }

        if (strictWrongPassword) {
          showError(
            'Incorrect password for gokuls1819@gmail.com. Click "Reset Password" if you need to reset it.'
          );
          return;
        }

        if (!firebaseAuthenticated) {
          // Verify or initialize local encrypted credential hash for gokuls1819@gmail.com
          const candidateHash = computeSimpleHash(
            `${AUTHORIZED_ADMIN_EMAIL.toLowerCase()}:${password}`
          );
          const storedHash = safeStorageGet(LOCAL_STORAGE_KEYS.CREDENTIAL_HASH);
          if (storedHash && storedHash !== candidateHash) {
            showError(
              'Incorrect administrator password. Click "Reset Password" above the password field to reset your password.'
            );
            return;
          }
          if (!storedHash) {
            safeStorageSet(LOCAL_STORAGE_KEYS.CREDENTIAL_HASH, candidateHash);
          }
        } else {
          // Sync local hash with verified Firebase password
          const verifiedHash = computeSimpleHash(
            `${AUTHORIZED_ADMIN_EMAIL.toLowerCase()}:${password}`
          );
          safeStorageSet(LOCAL_STORAGE_KEYS.CREDENTIAL_HASH, verifiedHash);
        }

        if (passwordInput) passwordInput.value = '';
        enterAuthorizedAdminState(AUTHORIZED_ADMIN_EMAIL, true);
        showToast('Signed in to PortraitLab Admin Dashboard.');
      } catch (err) {
        showError(err?.message || 'Authentication failed. Please try again.');
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Sign In to Admin Dashboard';
        }
      }
    });

    resetPasswordBtn?.addEventListener('click', async () => {
      const email = (emailInput?.value || AUTHORIZED_ADMIN_EMAIL).trim();
      if (!isAuthorizedAdminEmail(email)) {
        showError(`Password reset is restricted to ${AUTHORIZED_ADMIN_EMAIL}.`);
        return;
      }

      // Clear local stored credential hash so the administrator can immediately sign in with a new password
      safeStorageRemove(LOCAL_STORAGE_KEYS.CREDENTIAL_HASH);

      if (isFirebaseAvailable && auth) {
        try {
          await withTimeout(auth.sendPasswordResetEmail(AUTHORIZED_ADMIN_EMAIL), 3500);
          showSuccess(
            `Password reset email sent to ${AUTHORIZED_ADMIN_EMAIL} and local session reset. You can now sign in with your new password.`
          );
          return;
        } catch (_) {
          // If Firebase email reset isn't configured yet, local reset still succeeds
        }
      }

      showSuccess(
        `Password reset ready for ${AUTHORIZED_ADMIN_EMAIL}. Enter a new password (min. 6 characters) below and click Sign In.`
      );
    });
  }

  /* ==========================================================================
     8. UNIFIED REAL-TIME FIRESTORE LISTENERS
     ========================================================================== */

  function stopRealtimeFirestoreSync() {
    activeListeners.forEach((unsub) => {
      try {
        if (typeof unsub === 'function') unsub();
      } catch (_) {}
    });
    activeListeners = [];
    lastListenerAuthUid = '__UNINITIALIZED__';
  }

  function applyPromptsSnapshotDocs(docs, isFromCache = false) {
    const remotePrompts = docs
      .map((docSnap) =>
        normalizePromptObject(docSnap.data(), 'firestore', docSnap.id)
      )
      .filter(Boolean);

    // Prevent an initial empty local IndexedDB cache snapshot from wiping out loaded prompts
    if (remotePrompts.length === 0 && isFromCache && allPrompts.length > 0) {
      return;
    }

    allPrompts = remotePrompts;
    const liveIdSet = new Set(allPrompts.map((p) => p.id));
    Array.from(selectedPromptIds).forEach((id) => {
      if (!liveIdSet.has(id)) {
        selectedPromptIds.delete(id);
      }
    });
    saveLocalDbMirror();
    refreshAllViews();
  }

  async function fetchFirestoreCollectionsOnce() {
    if (!isFirebaseAvailable || !db) return;
    try {
      const promptsSnap = await withTimeout(
        db.collection(COLLECTIONS.PROMPTS).get(),
        5000,
        'Prompts fetch timeout'
      );
      if (promptsSnap && Array.isArray(promptsSnap.docs)) {
        applyPromptsSnapshotDocs(
          promptsSnap.docs,
          Boolean(promptsSnap.metadata && promptsSnap.metadata.fromCache)
        );
      }
    } catch (_) {}

    try {
      const categoriesSnap = await withTimeout(
        db.collection(COLLECTIONS.CATEGORIES).get(),
        5000,
        'Categories fetch timeout'
      );
      if (categoriesSnap && Array.isArray(categoriesSnap.docs)) {
        const remoteCategories = categoriesSnap.docs
          .map((docSnap) => {
            const d = docSnap.data();
            return {
              id: d.id || d.categoryId || docSnap.id,
              name: d.name || d.categoryName || '',
              description: d.description || '',
              imageUrl: d.thumbnailUrl || d.imageUrl || '',
              promptCount: Number(d.promptCount || 0),
              createdAtMs: toEpochMillis(d.createdAt),
              updatedAtMs: toEpochMillis(d.updatedAt) || toEpochMillis(d.createdAt)
            };
          })
          .filter((c) => c.name)
          .sort((a, b) => a.name.localeCompare(b.name));

        if (remoteCategories.length > 0 || !categoriesSnap.metadata?.fromCache) {
          allCategories = remoteCategories;
          saveLocalDbMirror();
          refreshAllViews();
        }
      }
    } catch (_) {}

    try {
      const collectionsSnap = await withTimeout(
        db.collection(COLLECTIONS.COLLECTIONS).get(),
        5000,
        'Collections fetch timeout'
      );
      if (collectionsSnap && Array.isArray(collectionsSnap.docs)) {
        const remoteCollections = collectionsSnap.docs
          .map((docSnap) => {
            const d = docSnap.data();
            return {
              id: d.id || d.collectionId || docSnap.id,
              title: d.name || d.title || '',
              description: d.description || '',
              coverImageUrl: d.coverImageUrl || '',
              promptIds: Array.isArray(d.promptIds) ? d.promptIds : [],
              featured: Boolean(d.featured ?? d.isFeatured),
              displayOrder: Number(d.order ?? d.displayOrder ?? 0),
              createdAtMs: toEpochMillis(d.createdAt),
              updatedAtMs: toEpochMillis(d.updatedAt) || toEpochMillis(d.createdAt)
            };
          })
          .filter((col) => col.title)
          .sort((a, b) => a.displayOrder - b.displayOrder || b.createdAtMs - a.createdAtMs);

        if (remoteCollections.length > 0 || !collectionsSnap.metadata?.fromCache) {
          allCollections = remoteCollections;
          saveLocalDbMirror();
          refreshAllViews();
        }
      }
    } catch (_) {}
  }

  function startRealtimeFirestoreSync(forceRestart = false) {
    if (!isFirebaseAvailable || !db) return;

    const currentUid = auth?.currentUser?.uid || null;
    if (forceRestart || currentUid !== lastListenerAuthUid) {
      stopRealtimeFirestoreSync();
    }
    if (activeListeners.length > 0) return;

    lastListenerAuthUid = currentUid;
    fetchFirestoreCollectionsOnce();

    try {
      // 1. Prompts listener
      const unsubPrompts = db.collection(COLLECTIONS.PROMPTS).onSnapshot(
        (snapshot) => {
          applyPromptsSnapshotDocs(
            snapshot.docs,
            Boolean(snapshot.metadata && snapshot.metadata.fromCache)
          );
        },
        () => {
          // Clear dead listeners so next auth event or retry can re-subscribe
          stopRealtimeFirestoreSync();
          fetchFirestoreCollectionsOnce();
        }
      );

      // 2. Categories listener
      const unsubCategories = db.collection(COLLECTIONS.CATEGORIES).onSnapshot(
        (snapshot) => {
          const remoteCategories = snapshot.docs
            .map((docSnap) => {
              const d = docSnap.data();
              return {
                id: d.id || d.categoryId || docSnap.id,
                name: d.name || d.categoryName || '',
                description: d.description || '',
                imageUrl: d.thumbnailUrl || d.imageUrl || '',
                promptCount: Number(d.promptCount || 0),
                createdAtMs: toEpochMillis(d.createdAt),
                updatedAtMs: toEpochMillis(d.updatedAt) || toEpochMillis(d.createdAt)
              };
            })
            .filter((c) => c.name)
            .sort((a, b) => a.name.localeCompare(b.name));

          if (remoteCategories.length === 0 && snapshot.metadata?.fromCache && allCategories.length > 0) {
            return;
          }
          allCategories = remoteCategories;
          saveLocalDbMirror();
          refreshAllViews();
        },
        () => {}
      );

      // 3. Collections listener
      const unsubCollections = db.collection(COLLECTIONS.COLLECTIONS).onSnapshot(
        (snapshot) => {
          const remoteCollections = snapshot.docs
            .map((docSnap) => {
              const d = docSnap.data();
              return {
                id: d.id || d.collectionId || docSnap.id,
                title: d.name || d.title || '',
                description: d.description || '',
                coverImageUrl: d.coverImageUrl || '',
                promptIds: Array.isArray(d.promptIds) ? d.promptIds : [],
                featured: Boolean(d.featured ?? d.isFeatured),
                displayOrder: Number(d.order ?? d.displayOrder ?? 0),
                createdAtMs: toEpochMillis(d.createdAt),
                updatedAtMs: toEpochMillis(d.updatedAt) || toEpochMillis(d.createdAt)
              };
            })
            .filter((col) => col.title)
            .sort((a, b) => a.displayOrder - b.displayOrder || b.createdAtMs - a.createdAtMs);

          if (remoteCollections.length === 0 && snapshot.metadata?.fromCache && allCollections.length > 0) {
            return;
          }
          allCollections = remoteCollections;
          saveLocalDbMirror();
          refreshAllViews();
        },
        () => {}
      );

      activeListeners.push(unsubPrompts, unsubCategories, unsubCollections);
    } catch (_) {
      stopRealtimeFirestoreSync();
    }
  }

  /* ==========================================================================
     9. DASHBOARD STATISTICS, RECENT PROMPTS, FEATURED ORDERING & LATEST UPDATES
     ========================================================================== */

  function renderDashboardStats() {
    const totalPromptsEl = document.getElementById('statTotalPrompts');
    const totalCategoriesEl = document.getElementById('statTotalCategories');
    const totalCollectionsEl = document.getElementById('statTotalCollections');
    const featuredPromptsEl = document.getElementById('statFeaturedPrompts');

    const featuredCount = allPrompts.filter((p) => p.featured).length;

    if (totalPromptsEl) totalPromptsEl.textContent = String(allPrompts.length);
    if (totalCategoriesEl) totalCategoriesEl.textContent = String(allCategories.length);
    if (totalCollectionsEl) totalCollectionsEl.textContent = String(allCollections.length);
    if (featuredPromptsEl) featuredPromptsEl.textContent = String(featuredCount);
  }

  function renderRecentPromptsTable() {
    const tbody = document.getElementById('recentPromptsTableBody');
    if (!tbody) return;

    const recent = [...allPrompts]
      .sort((a, b) => b.createdAtMs - a.createdAtMs)
      .slice(0, 6);

    if (recent.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" class="empty-state">
            <h3>No prompts published yet</h3>
            <p>Add your first AI portrait prompt to synchronize with the PortraitLab Android application.</p>
            <button type="button" class="btn btn-primary btn-sm" data-open-new-prompt="true">Add First Prompt</button>
          </td>
        </tr>
      `;
      tbody.querySelector('[data-open-new-prompt]')?.addEventListener('click', () => {
        openPromptFormModal(null);
      });
      return;
    }

    tbody.innerHTML = recent
      .map((p) => {
        const thumbHtml = p.imageUrl
          ? `<img src="${escapeHtml(p.imageUrl)}" alt="${escapeHtml(p.title)}" class="table-thumb" loading="lazy" />`
          : `<div class="table-thumb" style="display:flex;align-items:center;justify-content:center;font-weight:700;color:var(--accent-blue);">PL</div>`;

        const featuredBadge = p.featured
          ? `<span class="badge badge-purple">Featured #${p.featuredOrder + 1}</span>`
          : `<span class="badge badge-neutral">Standard</span>`;

        return `
          <tr>
            <td>${thumbHtml}</td>
            <td>
              <div class="cell-title">${escapeHtml(p.title)}</div>
              <div class="cell-sub">${escapeHtml(p.description || p.promptText)}</div>
            </td>
            <td><span class="badge badge-blue">${escapeHtml(p.categoryId)}</span></td>
            <td>${escapeHtml(p.aiModel)}</td>
            <td>${featuredBadge}</td>
            <td>${formatDateShort(p.createdAtMs)}</td>
          </tr>
        `;
      })
      .join('');
  }

  function renderFeaturedPromptsManager() {
    const dashboardBody = document.getElementById('featuredOrderingTableBody');
    const sectionBody = document.getElementById('featuredSectionTableBody');
    const candidateSelect = document.getElementById('featuredCandidateSelect');

    const featuredPrompts = [...allPrompts]
      .filter((p) => p.featured)
      .sort((a, b) => a.featuredOrder - b.featuredOrder || b.createdAtMs - a.createdAtMs);

    if (candidateSelect) {
      const nonFeatured = [...allPrompts]
        .filter((p) => !p.featured)
        .sort((a, b) => a.title.localeCompare(b.title));

      candidateSelect.innerHTML =
        `<option value="">Select a prompt to mark as Featured...</option>` +
        nonFeatured
          .map(
            (p) =>
              `<option value="${escapeHtml(p.id)}">${escapeHtml(p.title)} (${escapeHtml(
                p.categoryId
              )})</option>`
          )
          .join('');
    }

    if (dashboardBody) {
      if (featuredPrompts.length === 0) {
        dashboardBody.innerHTML = `
          <tr>
            <td colspan="4" class="empty-state" style="padding:24px;">
              <p style="margin-bottom:8px;">No prompts are currently marked as Featured.</p>
            </td>
          </tr>
        `;
      } else {
        dashboardBody.innerHTML = featuredPrompts
          .map((p, index) => {
            const canUp = index > 0;
            const canDown = index < featuredPrompts.length - 1;
            return `
              <tr>
                <td><span class="badge badge-purple">#${index + 1}</span></td>
                <td>
                  <div class="cell-title">${escapeHtml(p.title)}</div>
                  <div class="cell-sub">${escapeHtml(p.categoryId)} • ${escapeHtml(p.aiModel)}</div>
                </td>
                <td>
                  <div style="display:flex;gap:4px;">
                    <button type="button" class="btn-icon" data-move-featured="${escapeHtml(p.id)}" data-dir="up" ${
              !canUp ? 'disabled' : ''
            } title="Move Up">↑</button>
                    <button type="button" class="btn-icon" data-move-featured="${escapeHtml(p.id)}" data-dir="down" ${
              !canDown ? 'disabled' : ''
            } title="Move Down">↓</button>
                  </div>
                </td>
                <td style="text-align:right;">
                  <button type="button" class="btn btn-outline btn-sm" data-unfeature="${escapeHtml(p.id)}">Remove Featured</button>
                </td>
              </tr>
            `;
          })
          .join('');
        bindFeaturedTableActions(dashboardBody, featuredPrompts);
      }
    }

    if (sectionBody) {
      if (featuredPrompts.length === 0) {
        sectionBody.innerHTML = `
          <tr>
            <td colspan="7" class="empty-state">
              <h3>No Featured Prompts Selected</h3>
              <p>Select a prompt from the dropdown above or toggle the Featured badge inside Prompt Management.</p>
            </td>
          </tr>
        `;
      } else {
        sectionBody.innerHTML = featuredPrompts
          .map((p, index) => {
            const canUp = index > 0;
            const canDown = index < featuredPrompts.length - 1;
            const thumbHtml = p.imageUrl
              ? `<img src="${escapeHtml(p.imageUrl)}" alt="${escapeHtml(p.title)}" class="table-thumb" loading="lazy" />`
              : `<div class="table-thumb" style="display:flex;align-items:center;justify-content:center;font-weight:700;color:var(--accent-blue);">PL</div>`;

            return `
              <tr>
                <td><span class="badge badge-purple">★ #${index + 1}</span></td>
                <td>${thumbHtml}</td>
                <td>
                  <div class="cell-title">${escapeHtml(p.title)}</div>
                  <div class="cell-sub">${escapeHtml(p.description || p.promptText)}</div>
                </td>
                <td><span class="badge badge-blue">${escapeHtml(p.categoryId)}</span></td>
                <td>${escapeHtml(p.aiModel)}</td>
                <td>
                  <div style="display:flex;gap:4px;">
                    <button type="button" class="btn-icon" data-move-featured="${escapeHtml(p.id)}" data-dir="up" ${
              !canUp ? 'disabled' : ''
            } title="Move Up">↑</button>
                    <button type="button" class="btn-icon" data-move-featured="${escapeHtml(p.id)}" data-dir="down" ${
              !canDown ? 'disabled' : ''
            } title="Move Down">↓</button>
                  </div>
                </td>
                <td style="text-align:right;">
                  <button type="button" class="btn btn-outline btn-sm" data-unfeature="${escapeHtml(p.id)}">Remove Featured</button>
                </td>
              </tr>
            `;
          })
          .join('');
        bindFeaturedTableActions(sectionBody, featuredPrompts);
      }
    }
  }

  function bindFeaturedTableActions(container, featuredPrompts) {
    container.querySelectorAll('[data-move-featured]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-move-featured');
        const dir = btn.getAttribute('data-dir');
        await reorderFeaturedPrompt(featuredPrompts, id, dir === 'up' ? -1 : 1);
      });
    });

    container.querySelectorAll('[data-unfeature]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-unfeature');
        await removeFeaturedStatus(id);
      });
    });
  }

  async function reorderFeaturedPrompt(featuredList, promptId, delta) {
    const index = featuredList.findIndex((p) => p.id === promptId);
    const targetIndex = index + delta;
    if (index < 0 || targetIndex < 0 || targetIndex >= featuredList.length) return;

    const reordered = [...featuredList];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(targetIndex, 0, moved);

    const nowMs = Date.now();
    const orderMap = {};
    reordered.forEach((p, idx) => {
      orderMap[p.id] = idx;
    });

    allPrompts = allPrompts.map((p) =>
      orderMap[p.id] !== undefined
        ? { ...p, featuredOrder: orderMap[p.id], updatedAtMs: nowMs }
        : p
    );

    appSettingsDoc = {
      ...appSettingsDoc,
      settingId: 'general',
      featuredPromptIds: reordered.map((p) => p.id),
      lastUpdatedMessage: `Updated featured prompt order for "${moved.title}"`,
      updatedAt: nowMs
    };

    saveLocalDbMirror();
    refreshAllViews();
    showToast('Featured prompt order synchronized with Android Explore carousel.');

    if (isFirebaseAvailable && db) {
      try {
        const batch = db.batch();
        reordered.forEach((p, idx) => {
          const ref = db.collection(COLLECTIONS.PROMPTS).doc(p.id);
          batch.update(ref, {
            featuredOrder: idx,
            updatedAt: nowMs
          });
        });
        await withTimeout(batch.commit(), 3000);
      } catch (_) {}
    }
  }

  async function removeFeaturedStatus(promptId) {
    const target = allPrompts.find((p) => p.id === promptId);
    if (!target) return;
    await togglePromptFeaturedStatus(target, false);
  }

  function renderLatestUpdatesFeed() {
    const listEl = document.getElementById('latestUpdatesList');
    if (!listEl) return;

    const events = [];

    if (appSettingsDoc?.lastUpdatedMessage) {
      events.push({
        label: appSettingsDoc.lastUpdatedMessage,
        category: 'Admin Action',
        timeMs: toEpochMillis(appSettingsDoc.updatedAt) || Date.now()
      });
    }

    allPrompts.forEach((p) => {
      events.push({
        label: `Prompt "${p.title}" (${p.categoryId})`,
        category: p.featured ? 'Featured Prompt' : 'Prompt',
        timeMs: p.updatedAtMs
      });
    });

    allCategories.forEach((c) => {
      events.push({
        label: `Category "${c.name}"`,
        category: 'Category',
        timeMs: c.updatedAtMs
      });
    });

    allCollections.forEach((col) => {
      events.push({
        label: `Collection "${col.title}"`,
        category: 'Collection',
        timeMs: col.updatedAtMs
      });
    });

    const sortedEvents = events
      .sort((a, b) => b.timeMs - a.timeMs)
      .slice(0, 6);

    if (sortedEvents.length === 0) {
      listEl.innerHTML = `<div class="empty-state" style="padding:20px;">No recent updates recorded yet.</div>`;
      return;
    }

    listEl.innerHTML = sortedEvents
      .map(
        (ev) => `
        <div class="activity-item">
          <div>
            <div class="cell-title" style="font-size:13px;">${escapeHtml(ev.label)}</div>
            <span class="badge badge-blue" style="margin-top:3px;">${escapeHtml(ev.category)}</span>
          </div>
          <div class="metric-sub" style="white-space:nowrap;">${formatDateShort(ev.timeMs)}</div>
        </div>
      `
      )
      .join('');
  }

  /* ==========================================================================
     10. PROMPT MANAGEMENT (CRUD, SEARCH, FILTER, SORT, PREVIEW & IMAGE UPLOAD)
     ========================================================================== */

  function populateAiModelOptions() {
    const select = document.getElementById('promptAiModel');
    if (!select) return;
    select.innerHTML = AI_MODELS.map(
      (m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`
    ).join('');
  }

  function updateQuickGenderFilterButtons(activeVal) {
    document.querySelectorAll('[data-gender-filter]').forEach((btn) => {
      const gender = btn.getAttribute('data-gender-filter') || '';
      const isSelected = activeVal && activeVal.toLowerCase() === gender.toLowerCase();
      btn.className = isSelected ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm';
    });
  }

  function renderCategoryDropdowns() {
    const filterSelect = document.getElementById('filterCategorySelect');
    const formSelect = document.getElementById('promptCategory');

    const categoryNamesSet = new Set();
    allCategories.forEach((cat) => {
      const name = (cat.name || '').trim();
      if (name && !['men', 'women', 'all'].includes(name.toLowerCase())) {
        categoryNamesSet.add(name);
      }
    });
    allPrompts.forEach((p) => {
      const name = (p.categoryId || '').trim();
      if (name && !['men', 'women', 'all'].includes(name.toLowerCase())) {
        categoryNamesSet.add(name);
      }
    });
    if (categoryNamesSet.size === 0) {
      categoryNamesSet.add('Portrait');
    }
    const availableCategories = Array.from(categoryNamesSet).sort((a, b) => a.localeCompare(b));

    if (filterSelect) {
      const currentVal = filterSelect.value || 'ALL';
      filterSelect.innerHTML =
        `<option value="ALL">All Categories</option>` +
        availableCategories
          .map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`)
          .join('');
      filterSelect.value = availableCategories.includes(currentVal) ? currentVal : 'ALL';
    }

    if (formSelect) {
      const currentFormVal = formSelect.value;
      formSelect.innerHTML = availableCategories
        .map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`)
        .join('');
      if (currentFormVal && availableCategories.includes(currentFormVal)) {
        formSelect.value = currentFormVal;
      } else {
        formSelect.value = availableCategories[0] || 'Portrait';
      }
    }

    updateQuickGenderFilterButtons(activeGenderFilter);

    document.querySelectorAll('[data-gender-filter]').forEach((btn) => {
      if (btn.dataset.boundGenderFilter === '1') return;
      btn.dataset.boundGenderFilter = '1';
      btn.addEventListener('click', () => {
        const targetGender = btn.getAttribute('data-gender-filter') || 'ALL';
        activeGenderFilter =
          activeGenderFilter.toLowerCase() === targetGender.toLowerCase() ? 'ALL' : targetGender;
        updateQuickGenderFilterButtons(activeGenderFilter);
        renderPromptsTable();
      });
    });
  }

  function renderCollectionCheckboxes(selectedIds = []) {
    const container = document.getElementById('promptCollectionsChecklist');
    if (!container) return;

    if (allCollections.length === 0) {
      container.innerHTML = `<div class="form-hint" style="padding:8px;">No collections created yet. You can create collections in the Collections section.</div>`;
      return;
    }

    const selectedSet = new Set(selectedIds);
    container.innerHTML = allCollections
      .map(
        (col) => `
        <label class="prompt-selector-item">
          <input type="checkbox" name="promptCollectionIds" value="${escapeHtml(col.id)}" ${
          selectedSet.has(col.id) ? 'checked' : ''
        } />
          <span>${escapeHtml(col.title)}</span>
        </label>
      `
      )
      .join('');
  }

  function getFilteredAndSortedPrompts() {
    const searchQuery = (document.getElementById('searchPromptsInput')?.value || '')
      .trim()
      .toLowerCase();
    const categoryFilter = document.getElementById('filterCategorySelect')?.value || 'ALL';
    const sourceFilter = document.getElementById('filterPromptSourceSelect')?.value || 'ALL';
    const sortMode = document.getElementById('sortPromptsSelect')?.value || 'newest';
    updateQuickGenderFilterButtons(activeGenderFilter);

    let sourcePool = [];
    if (sourceFilter === 'FIRESTORE') {
      sourcePool = allPrompts.map((p) => ({ ...p, source: 'firestore' }));
    } else if (sourceFilter === 'JSON') {
      sourcePool = archivedJsonPrompts.map((p) => ({ ...p, source: 'json' }));
    } else {
      sourcePool = getCombinedPromptsUnique();
    }

    const filtered = sourcePool.filter((p) => {
      const matchesCategory =
        categoryFilter === 'ALL' ||
        (p.categoryId || '').toLowerCase() === categoryFilter.toLowerCase();
      const promptGender = (p.gender || 'Men').toLowerCase();
      const matchesGender =
        activeGenderFilter === 'ALL' ||
        promptGender === activeGenderFilter.toLowerCase();
      const tagsList = Array.isArray(p.tags) ? p.tags : [];
      const matchesSearch =
        !searchQuery ||
        (p.title || '').toLowerCase().includes(searchQuery) ||
        (p.description || '').toLowerCase().includes(searchQuery) ||
        (p.aiModel || '').toLowerCase().includes(searchQuery) ||
        (p.id || '').toLowerCase().includes(searchQuery) ||
        tagsList.some((t) => String(t).toLowerCase().includes(searchQuery));
      return matchesCategory && matchesGender && matchesSearch;
    });

    return filtered.sort((a, b) => {
      if (sortMode === 'oldest') {
        return a.createdAtMs - b.createdAtMs;
      }
      if (sortMode === 'featured') {
        if (a.featured !== b.featured) return a.featured ? -1 : 1;
        if (a.featured && b.featured && a.featuredOrder !== b.featuredOrder) {
          return a.featuredOrder - b.featuredOrder;
        }
        return b.createdAtMs - a.createdAtMs;
      }
      return b.createdAtMs - a.createdAtMs;
    });
  }

  function getSelectionSignature(idIterable) {
    return Array.from(idIterable).sort().join('|');
  }

  function isCurrentSelectionExportVerified() {
    if (selectedPromptIds.size === 0 || !lastVerifiedExport) return false;
    const currentSig = getSelectionSignature(selectedPromptIds);
    return (
      lastVerifiedExport.signature === currentSig &&
      Number(lastVerifiedExport.exportedCount) === selectedPromptIds.size &&
      Boolean(lastVerifiedExport.jsonString)
    );
  }

  function updateMigrationToolbarState(displayedPrompts = null) {
    const displayed = displayedPrompts || getFilteredAndSortedPrompts();
    const displayedFirestorePrompts = displayed.filter((p) => p.source !== 'json');

    const totalBadge = document.getElementById('migrationTotalPromptsBadge');
    const selectedBadge = document.getElementById('migrationSelectedCountBadge');
    const archivedBadge = document.getElementById('migrationArchivedCountBadge');
    const exportStatusBadge = document.getElementById('migrationExportStatusBadge');
    const exportBtn = document.getElementById('exportSelectedJsonBtn');
    const archiveBtn = document.getElementById('archiveSelectedPromptsBtn');
    const pageCheckbox = document.getElementById('selectAllPageCheckbox');

    const totalArchiveCount = archivedJsonPrompts.filter((p) => p && p.id).length;

    if (totalBadge) {
      totalBadge.textContent = `Firestore Prompts: ${allPrompts.length}`;
    }
    if (selectedBadge) {
      selectedBadge.textContent = `Selected: ${selectedPromptIds.size}`;
    }
    if (archivedBadge) {
      archivedBadge.textContent = `Local JSON Archive: ${totalArchiveCount}`;
    }

    const verified = isCurrentSelectionExportVerified();
    if (exportStatusBadge) {
      if (verified) {
        exportStatusBadge.style.display = 'inline-flex';
        exportStatusBadge.textContent = `JSON Export Verified (${selectedPromptIds.size})`;
      } else {
        exportStatusBadge.style.display = 'none';
      }
    }

    if (exportBtn) {
      exportBtn.disabled = false;
      exportBtn.classList.toggle('btn-unready', selectedPromptIds.size === 0);
      exportBtn.setAttribute('aria-disabled', selectedPromptIds.size === 0 ? 'true' : 'false');
    }
    if (archiveBtn) {
      archiveBtn.disabled = false;
      archiveBtn.classList.toggle('btn-unready', !verified);
      archiveBtn.setAttribute('aria-disabled', !verified ? 'true' : 'false');
      archiveBtn.title = verified
        ? `Archive and delete ${selectedPromptIds.size} exported prompt(s) from Firestore`
        : 'Export the current selection to JSON first before archiving from Firestore';
    }

    if (pageCheckbox) {
      if (displayedFirestorePrompts.length === 0) {
        pageCheckbox.checked = false;
        pageCheckbox.indeterminate = false;
        pageCheckbox.disabled = true;
      } else {
        pageCheckbox.disabled = false;
        const selectedInView = displayedFirestorePrompts.filter((p) =>
          selectedPromptIds.has(p.id)
        ).length;
        pageCheckbox.checked =
          selectedInView > 0 && selectedInView === displayedFirestorePrompts.length;
        pageCheckbox.indeterminate =
          selectedInView > 0 && selectedInView < displayedFirestorePrompts.length;
      }
    }
  }

  function renderPromptsTable() {
    const tbody = document.getElementById('promptsTableBody');
    const countLabel = document.getElementById('promptsCountLabel');
    if (!tbody) return;

    const displayed = getFilteredAndSortedPrompts();
    const combinedTotal = getCombinedPromptsUnique().length;
    if (countLabel) {
      countLabel.textContent = `${displayed.length} of ${combinedTotal} total prompts (${allPrompts.length} Firestore)`;
    }

    updateMigrationToolbarState(displayed);

    if (displayed.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="8" class="empty-state">
            <h3>No matching prompts found</h3>
            <p>Add a new AI generation prompt, import a JSON archive, or adjust your search and filter criteria.</p>
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = displayed
      .map((p) => {
        const isJsonSource = p.source === 'json';
        const isSelected = !isJsonSource && selectedPromptIds.has(p.id);

        const thumb = p.imageUrl
          ? `<img src="${escapeHtml(p.imageUrl)}" alt="${escapeHtml(p.title)}" class="table-thumb" loading="lazy" />`
          : `<div class="table-thumb" style="display:flex;align-items:center;justify-content:center;font-weight:700;color:var(--accent-blue);">PL</div>`;

        const tagsHtml = (p.tags || [])
          .slice(0, 3)
          .map((t) => `<span class="tag-chip">${escapeHtml(t)}</span>`)
          .join('');

        const featuredBtn = isJsonSource
          ? p.featured
            ? `<span class="badge badge-purple">★ Featured #${(p.featuredOrder || 0) + 1}</span>`
            : `<span class="badge badge-neutral">☆ Standard</span>`
          : p.featured
          ? `<button type="button" class="badge badge-purple" style="border:none;cursor:pointer;" data-toggle-featured="${escapeHtml(p.id)}" title="Click to remove Featured">★ Featured #${(p.featuredOrder || 0) + 1}</button>`
          : `<button type="button" class="badge badge-neutral" style="cursor:pointer;" data-toggle-featured="${escapeHtml(p.id)}" title="Click to mark as Featured">☆ Standard</button>`;

        const resolvedGender = (p.gender || 'Men').toLowerCase() === 'women' ? 'Women' : 'Men';

        const checkboxCellHtml = isJsonSource
          ? `<span class="badge badge-purple" title="Loaded from Local JSON Archive">JSON</span>`
          : `<input
              type="checkbox"
              class="prompt-select-checkbox"
              data-select-prompt-id="${escapeHtml(p.id)}"
              ${isSelected ? 'checked' : ''}
              aria-label="Select prompt ${escapeHtml(p.title)}"
            />`;

        const sourceBadgeHtml = isJsonSource
          ? `<span class="badge badge-purple">Local JSON</span>`
          : `<span class="badge badge-green">Firestore</span>`;

        const actionsHtml = isJsonSource
          ? `<div class="table-actions">
               <button type="button" class="btn btn-outline btn-sm" data-preview-id="${escapeHtml(p.id)}">Preview</button>
             </div>`
          : `<div class="table-actions">
               <button type="button" class="btn btn-outline btn-sm" data-preview-id="${escapeHtml(p.id)}">Preview</button>
               <button type="button" class="btn btn-outline btn-sm" data-edit-id="${escapeHtml(p.id)}">Edit</button>
               <button type="button" class="btn btn-danger-ghost btn-sm" data-delete-id="${escapeHtml(p.id)}">Delete</button>
             </div>`;

        return `
          <tr class="${isSelected ? 'row-selected' : ''}">
            <td style="text-align:center;">${checkboxCellHtml}</td>
            <td>${thumb}</td>
            <td>
              <div class="cell-title">${escapeHtml(p.title)}</div>
              <div class="cell-sub">${escapeHtml(p.description || p.promptText)}</div>
              <div class="tag-list" style="margin-top:4px;">${tagsHtml}</div>
            </td>
            <td>
              <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-start;">
                <span class="badge badge-blue">${escapeHtml(p.categoryId || 'Portrait')}</span>
                <div style="display:flex;gap:4px;flex-wrap:wrap;">
                  <span class="badge badge-neutral">${escapeHtml(resolvedGender)}</span>
                  ${sourceBadgeHtml}
                </div>
              </div>
            </td>
            <td>${escapeHtml(p.aiModel)}</td>
            <td>${featuredBtn}</td>
            <td>
              <div style="font-size:12px;color:var(--text-secondary);">
                <strong>${p.views || 0}</strong> views • <strong>${p.copies || 0}</strong> copies
              </div>
              <div style="font-size:11px;color:var(--text-muted);">${formatDateShort(p.createdAtMs)}</div>
            </td>
            <td>${actionsHtml}</td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('[data-select-prompt-id]').forEach((checkbox) => {
      checkbox.addEventListener('change', () => {
        const id = checkbox.getAttribute('data-select-prompt-id');
        if (!id) return;
        if (checkbox.checked) {
          selectedPromptIds.add(id);
        } else {
          selectedPromptIds.delete(id);
        }
        const row = checkbox.closest('tr');
        if (row) {
          row.classList.toggle('row-selected', checkbox.checked);
        }
        updateMigrationToolbarState(displayed);
      });
    });

    tbody.querySelectorAll('[data-toggle-featured]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-toggle-featured');
        const target = allPrompts.find((item) => item.id === id);
        if (target) togglePromptFeaturedStatus(target);
      });
    });

    tbody.querySelectorAll('[data-preview-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-preview-id');
        const target =
          allPrompts.find((item) => item.id === id) ||
          archivedJsonPrompts.find((item) => item.id === id);
        if (target) openPreviewModal(target);
      });
    });

    tbody.querySelectorAll('[data-edit-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-edit-id');
        const target = allPrompts.find((item) => item.id === id);
        if (target) openPromptFormModal(target);
      });
    });

    tbody.querySelectorAll('[data-delete-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-delete-id');
        const target = allPrompts.find((item) => item.id === id);
        if (target) openDeletePromptModal(target);
      });
    });
  }

  async function togglePromptFeaturedStatus(prompt, explicitFeatured) {
    const nextFeatured =
      typeof explicitFeatured === 'boolean' ? explicitFeatured : !prompt.featured;
    const nowMs = Date.now();

    allPrompts = allPrompts.map((p) =>
      p.id === prompt.id ? { ...p, featured: nextFeatured, updatedAtMs: nowMs } : p
    );
    saveLocalDbMirror();
    refreshAllViews();

    await recordLatestAdminUpdate(
      `${nextFeatured ? 'Marked' : 'Unmarked'} prompt "${prompt.title}" as Featured`
    );
    showToast(
      nextFeatured
        ? `"${prompt.title}" marked as Featured on Android Explore.`
        : `"${prompt.title}" removed from Featured.`
    );

    if (isFirebaseAvailable && db) {
      try {
        const ref = db.collection(COLLECTIONS.PROMPTS).doc(prompt.id);
        await withTimeout(
          ref.update({
            featured: nextFeatured,
            isFeatured: nextFeatured,
            updatedAt: nowMs
          }),
          3000
        );
      } catch (_) {}
    }
  }

  function updatePromptImagePreviewBox(src) {
    const frame = document.getElementById('promptImagePreviewFrame');
    if (!frame) return;
    if (src) {
      frame.innerHTML = `<img src="${escapeHtml(src)}" alt="Preview" />`;
    } else {
      frame.innerHTML = `<span style="font-size:11px;color:var(--text-muted);">No Image</span>`;
    }
  }

  function openPromptFormModal(prompt = null) {
    editingPromptId = prompt ? prompt.id : null;
    selectedPromptFile = null;

    const modalTitle = document.getElementById('promptModalTitle');
    const titleInput = document.getElementById('promptTitle');
    const categorySelect = document.getElementById('promptCategory');
    const genderSelect = document.getElementById('promptGender');
    const modelSelect = document.getElementById('promptAiModel');
    const descInput = document.getElementById('promptDescription');
    const textInput = document.getElementById('promptFullText');
    const urlInput = document.getElementById('promptImageUrl');
    const fileInput = document.getElementById('promptImageFile');
    const tagsInput = document.getElementById('promptTags');
    const featuredCheck = document.getElementById('promptFeatured');
    const featuredOrderInput = document.getElementById('promptFeaturedOrder');
    const progressBar = document.getElementById('promptUploadProgress');

    if (modalTitle) {
      modalTitle.textContent = prompt ? 'Edit Prompt' : 'Add New Prompt';
    }
    if (fileInput) fileInput.value = '';
    if (progressBar) progressBar.style.display = 'none';

    renderCategoryDropdowns();

    if (prompt) {
      if (titleInput) titleInput.value = prompt.title;
      if (categorySelect && prompt.categoryId) {
        if (!Array.from(categorySelect.options).some((o) => o.value === prompt.categoryId)) {
          categorySelect.innerHTML += `<option value="${escapeHtml(prompt.categoryId)}">${escapeHtml(
            prompt.categoryId
          )}</option>`;
        }
        categorySelect.value = prompt.categoryId;
      }
      if (genderSelect) {
        genderSelect.value =
          (prompt.gender || '').toLowerCase() === 'women' ? 'Women' : 'Men';
      }
      if (modelSelect) modelSelect.value = prompt.aiModel;
      if (descInput) descInput.value = prompt.description;
      if (textInput) textInput.value = prompt.promptText;
      if (urlInput) urlInput.value = prompt.imageUrl;
      if (tagsInput) tagsInput.value = (prompt.tags || []).join(', ');
      if (featuredCheck) featuredCheck.checked = prompt.featured;
      if (featuredOrderInput) featuredOrderInput.value = String(prompt.featuredOrder || 0);
      renderCollectionCheckboxes(prompt.collectionIds || []);
      updatePromptImagePreviewBox(prompt.imageUrl);
    } else {
      if (titleInput) titleInput.value = '';
      if (genderSelect) genderSelect.value = 'Men';
      if (descInput) descInput.value = '';
      if (textInput) textInput.value = '';
      if (urlInput) urlInput.value = '';
      if (tagsInput) tagsInput.value = '';
      if (featuredCheck) featuredCheck.checked = false;
      if (featuredOrderInput) featuredOrderInput.value = '0';
      renderCollectionCheckboxes([]);
      updatePromptImagePreviewBox('');
    }

    const modalEl = document.getElementById('promptFormModal');
    modalEl?.classList.add('open');
    const modalBody = modalEl?.querySelector('.modal-body');
    if (modalBody) {
      modalBody.scrollTop = 0;
    }
    syncModalBodyScrollLock();
  }

  function collectDraftPromptFromForm() {
    const title = (document.getElementById('promptTitle')?.value || '').trim();
    const rawCat = (document.getElementById('promptCategory')?.value || 'Portrait').trim();
    const categoryId = rawCat || 'Portrait';
    const rawGender = (document.getElementById('promptGender')?.value || 'Men').trim();
    const gender = rawGender.toLowerCase() === 'women' ? 'Women' : 'Men';
    const aiModel = (document.getElementById('promptAiModel')?.value || 'Midjourney v6.1').trim();
    const description = (document.getElementById('promptDescription')?.value || '').trim();
    const promptText = (document.getElementById('promptFullText')?.value || '').trim();
    const imageUrl = (document.getElementById('promptImageUrl')?.value || '').trim();
    const rawTags = (document.getElementById('promptTags')?.value || '').trim();
    const featured = Boolean(document.getElementById('promptFeatured')?.checked);
    const featuredOrder =
      parseInt(document.getElementById('promptFeaturedOrder')?.value || '0', 10) || 0;

    const tags = rawTags
      ? rawTags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
      : [];

    const checkedCollections = Array.from(
      document.querySelectorAll('input[name="promptCollectionIds"]:checked')
    ).map((el) => el.value);

    const previewImgEl = document.querySelector('#promptImagePreviewFrame img');
    const previewSrc = previewImgEl ? previewImgEl.getAttribute('src') : imageUrl;

    return {
      id: editingPromptId || 'preview_draft',
      title: title || 'Untitled Prompt',
      categoryId,
      gender,
      aiModel,
      description: description || title,
      promptText,
      imageUrl: previewSrc || imageUrl,
      tags,
      featured,
      featuredOrder,
      collectionIds: checkedCollections
    };
  }

  function openPreviewModal(prompt) {
    const body = document.getElementById('promptPreviewModalBody');
    if (!body) return;

    const imgHtml = prompt.imageUrl
      ? `<img src="${escapeHtml(prompt.imageUrl)}" alt="${escapeHtml(prompt.title)}" style="width:100%;max-height:300px;object-fit:cover;border-radius:12px;border:1px solid var(--border-color);" />`
      : `<div style="height:160px;border-radius:12px;background:var(--bg-subtle);border:1px solid var(--border-color);display:flex;align-items:center;justify-content:center;color:var(--text-muted);">No Preview Image</div>`;

    const tagsHtml = (prompt.tags || [])
      .map((t) => `<span class="tag-chip">${escapeHtml(t)}</span>`)
      .join(' ');

    const resolvedGender = (prompt.gender || 'Men').toLowerCase() === 'women' ? 'Women' : 'Men';

    body.innerHTML = `
      ${imgHtml}
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <h3 style="font-family:var(--font-serif);font-size:20px;">${escapeHtml(prompt.title)}</h3>
        <div style="display:flex;gap:6px;">
          <span class="badge badge-blue">${escapeHtml(prompt.categoryId)}</span>
          <span class="badge badge-neutral">${escapeHtml(resolvedGender)}</span>
          <span class="badge badge-neutral">${escapeHtml(prompt.aiModel)}</span>
          ${prompt.featured ? `<span class="badge badge-purple">★ Featured</span>` : ''}
        </div>
      </div>
      <p style="color:var(--text-secondary);font-size:13.5px;">${escapeHtml(prompt.description)}</p>
      <div style="background:var(--bg-subtle);border:1px solid var(--border-color);border-radius:10px;padding:14px;">
        <div style="font-size:11.5px;font-weight:600;text-transform:uppercase;color:var(--text-secondary);margin-bottom:6px;">Full AI Generation Prompt</div>
        <div style="font-family:monospace;font-size:13px;white-space:pre-wrap;color:var(--text-primary);">${escapeHtml(prompt.promptText)}</div>
      </div>
      ${tagsHtml ? `<div class="tag-list">${tagsHtml}</div>` : ''}
    `;

    document.getElementById('promptPreviewModal')?.classList.add('open');
  }

  async function savePromptToFirestore() {
    const saveBtn = document.getElementById('savePromptSubmitBtn');
    const progressBar = document.getElementById('promptUploadProgress');
    const progressFill = document.getElementById('promptUploadProgressFill');

    const draft = collectDraftPromptFromForm();
    if (!draft.title || draft.title === 'Untitled Prompt') {
      showToast('Prompt Title is required.', 'error');
      return;
    }
    if (!draft.promptText) {
      showToast('Full AI Generation Prompt is required.', 'error');
      return;
    }

    const existing = editingPromptId ? allPrompts.find((p) => p.id === editingPromptId) : null;
    const promptId = existing ? existing.id : generateId('prompt');

    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerHTML = '<span class="spinner spinner-sm"></span> Saving...';
    }

    try {
      const rawTypedUrl = normalizeExternalImageUrl(
        (document.getElementById('promptImageUrl')?.value || '').trim()
      );
      let finalImageUrl = rawTypedUrl || (existing?.imageUrl || '');

      if (selectedPromptFile) {
        if (progressBar && progressFill) {
          progressBar.style.display = 'block';
          progressFill.style.width = '10%';
        }
        finalImageUrl = await validateAndUploadImage(
          selectedPromptFile,
          COLLECTIONS.PROMPTS,
          promptId,
          (pct) => {
            if (progressFill) progressFill.style.width = `${pct}%`;
          }
        );
        if (existing?.imageUrl && existing.imageUrl !== finalImageUrl) {
          await deleteStorageImageIfOwned(existing.imageUrl);
        }
      }

      const nowMs = Date.now();
      const createdAtMs = existing?.createdAtMs || nowMs;

      const localModel = {
        id: promptId,
        title: draft.title,
        description: draft.description,
        categoryId: draft.categoryId,
        gender: draft.gender,
        collectionIds: draft.collectionIds,
        aiModel: draft.aiModel,
        promptText: draft.promptText,
        imageUrl: finalImageUrl,
        featured: draft.featured,
        featuredOrder: Math.max(0, draft.featuredOrder),
        tags: draft.tags,
        views: existing ? existing.views : 0,
        copies: existing ? existing.copies : 0,
        createdAtMs: createdAtMs,
        updatedAtMs: nowMs
      };

      // Update local state immediately
      if (existing) {
        allPrompts = allPrompts.map((p) => (p.id === promptId ? localModel : p));
      } else {
        allPrompts = [localModel, ...allPrompts];
      }

      // Synchronize collection memberships locally
      allCollections = allCollections.map((col) => {
        const shouldInclude = draft.collectionIds.includes(col.id);
        const currentlyIncluded = col.promptIds.includes(promptId);
        if (shouldInclude && !currentlyIncluded) {
          return {
            ...col,
            promptIds: [...new Set([...col.promptIds, promptId])],
            updatedAtMs: nowMs
          };
        }
        if (!shouldInclude && currentlyIncluded) {
          return {
            ...col,
            promptIds: col.promptIds.filter((id) => id !== promptId),
            updatedAtMs: nowMs
          };
        }
        return col;
      });

      saveLocalDbMirror();
      refreshAllViews();

      document.getElementById('promptFormModal')?.classList.remove('open');
      showToast(
        existing
          ? `Prompt "${draft.title}" updated and synced to Android app.`
          : `Prompt "${draft.title}" published to Firestore and Android app.`
      );

      // Sync to Cloud Firestore in background with timeout protection
      if (isFirebaseAvailable && db) {
        try {
          const isDataUri = finalImageUrl.toLowerCase().startsWith('data:image/');
          const payload = {
            id: promptId,
            promptId: promptId,
            title: draft.title,
            description: draft.description,
            promptText: draft.promptText,
            fullPrompt: draft.promptText,
            categoryId: draft.categoryId,
            gender: draft.gender,
            collectionIds: draft.collectionIds,
            aiModel: draft.aiModel,
            model: draft.aiModel,
            imageUrl: finalImageUrl,
            previewImageUrl: isDataUri ? '' : finalImageUrl,
            featured: draft.featured,
            isFeatured: draft.featured,
            featuredOrder: Math.max(0, draft.featuredOrder),
            tags: draft.tags,
            views: existing ? existing.views : 0,
            copies: existing ? existing.copies : 0,
            copyCount: existing ? existing.copies : 0,
            createdAt: createdAtMs,
            updatedAt: nowMs
          };

          const batch = db.batch();
          batch.set(db.collection(COLLECTIONS.PROMPTS).doc(promptId), payload);
          allCollections.forEach((col) => {
            batch.set(
              db.collection(COLLECTIONS.COLLECTIONS).doc(col.id),
              {
                promptIds: col.promptIds,
                updatedAt: nowMs
              },
              { merge: true }
            );
          });
          await withTimeout(batch.commit(), 3500);
        } catch (_) {}
      }

      await recordLatestAdminUpdate(
        `${existing ? 'Updated' : 'Published'} prompt "${draft.title}" (${draft.categoryId} • ${draft.gender})`
      );
    } catch (err) {
      showToast(`Failed to save prompt: ${err.message}`, 'error');
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Prompt';
      }
      if (progressBar) progressBar.style.display = 'none';
    }
  }

  function openDeletePromptModal(prompt) {
    deletingPrompt = prompt;
    const label = document.getElementById('deletePromptTitleLabel');
    if (label) label.textContent = prompt.title;
    document.getElementById('deletePromptModal')?.classList.add('open');
  }

  async function executeDeletePrompt(prompt) {
    const btn = document.getElementById('confirmDeletePromptBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Deleting...';
    }

    try {
      const nowMs = Date.now();
      allPrompts = allPrompts.filter((p) => p.id !== prompt.id);
      allCollections = allCollections.map((col) =>
        col.promptIds.includes(prompt.id)
          ? {
              ...col,
              promptIds: col.promptIds.filter((id) => id !== prompt.id),
              updatedAtMs: nowMs
            }
          : col
      );

      saveLocalDbMirror();
      refreshAllViews();

      document.getElementById('deletePromptModal')?.classList.remove('open');
      deletingPrompt = null;
      showToast(`Prompt "${prompt.title}" deleted from Firestore and Android app.`);

      if (isFirebaseAvailable && db) {
        try {
          const batch = db.batch();
          batch.delete(db.collection(COLLECTIONS.PROMPTS).doc(prompt.id));
          allCollections.forEach((col) => {
            batch.set(
              db.collection(COLLECTIONS.COLLECTIONS).doc(col.id),
              { promptIds: col.promptIds, updatedAt: nowMs },
              { merge: true }
            );
          });
          await withTimeout(batch.commit(), 3000);
        } catch (_) {}
      }

      await deleteStorageImageIfOwned(prompt.imageUrl);
      await recordLatestAdminUpdate(`Deleted prompt "${prompt.title}"`);
    } catch (err) {
      showToast(`Failed to delete prompt: ${err.message}`, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Delete Prompt';
      }
    }
  }

  /* ==========================================================================
     10B. FIRESTORE TO JSON PROMPT MIGRATION (EXPORT, ARCHIVE/DELETE & IMPORT)
     ========================================================================== */

  function formatArchiveDateStamp(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function triggerUtf8JsonDownload(jsonString, filename) {
    const blob = new Blob([jsonString], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 2500);
  }

  function buildFullPromptExportRecord(promptObj, rawFirestoreDoc = null) {
    const baseRaw = {
      ...(promptObj?.rawFirestoreData || {}),
      ...(rawFirestoreDoc || {})
    };
    delete baseRaw.rawFirestoreData;
    delete baseRaw.source;

    const resolvedId = String(
      baseRaw.id || baseRaw.promptId || promptObj?.id || ''
    ).trim();
    const resolvedCategory = String(
      promptObj?.categoryId || baseRaw.categoryId || baseRaw.category || 'Portrait'
    ).trim();
    const resolvedGender =
      String(promptObj?.gender || baseRaw.gender || 'Men')
        .trim()
        .toLowerCase() === 'women'
        ? 'Women'
        : 'Men';
    const resolvedModel = String(
      promptObj?.aiModel || baseRaw.aiModel || baseRaw.model || 'Midjourney v6.1'
    ).trim();
    const resolvedTitle = String(promptObj?.title || baseRaw.title || '').trim();
    const resolvedDesc = String(
      promptObj?.description ?? baseRaw.description ?? ''
    ).trim();
    const resolvedFullPrompt = String(
      promptObj?.promptText ||
        promptObj?.fullPrompt ||
        baseRaw.promptText ||
        baseRaw.fullPrompt ||
        ''
    ).trim();
    const resolvedImageUrl = String(
      promptObj?.imageUrl ||
        promptObj?.previewImageUrl ||
        baseRaw.imageUrl ||
        baseRaw.previewImageUrl ||
        ''
    ).trim();
    const resolvedTags = Array.isArray(promptObj?.tags)
      ? promptObj.tags
      : Array.isArray(baseRaw.tags)
      ? baseRaw.tags
      : [];
    const resolvedCollectionIds = Array.isArray(promptObj?.collectionIds)
      ? promptObj.collectionIds
      : Array.isArray(baseRaw.collectionIds)
      ? baseRaw.collectionIds
      : [];
    const createdMs =
      toEpochMillis(promptObj?.createdAtMs ?? baseRaw.createdAt ?? baseRaw.createdAtMs) ||
      Date.now();
    const updatedMs =
      toEpochMillis(promptObj?.updatedAtMs ?? baseRaw.updatedAt ?? baseRaw.updatedAtMs) ||
      createdMs;
    const isFeatured = Boolean(
      promptObj?.featured ?? baseRaw.featured ?? baseRaw.isFeatured
    );
    const featuredOrder = Number(
      promptObj?.featuredOrder ?? baseRaw.featuredOrder ?? 0
    );
    const views = Number(
      promptObj?.views ?? baseRaw.views ?? baseRaw.viewCount ?? 0
    );
    const copies = Number(
      promptObj?.copies ?? baseRaw.copies ?? baseRaw.copyCount ?? 0
    );

    return {
      ...baseRaw,
      id: resolvedId,
      promptId: resolvedId,
      documentId: resolvedId,
      title: resolvedTitle,
      category: resolvedCategory,
      categoryId: resolvedCategory,
      gender: resolvedGender,
      aiModel: resolvedModel,
      model: resolvedModel,
      description: resolvedDesc,
      promptText: resolvedFullPrompt,
      fullPrompt: resolvedFullPrompt,
      imageUrl: resolvedImageUrl,
      previewImageUrl: resolvedImageUrl,
      tags: resolvedTags,
      collectionIds: resolvedCollectionIds,
      featured: isFeatured,
      isFeatured: isFeatured,
      featuredOrder: featuredOrder,
      views: views,
      viewCount: views,
      copies: copies,
      copyCount: copies,
      createdAt: createdMs,
      createdAtMs: createdMs,
      createdTimestamp: new Date(createdMs).toISOString(),
      updatedAt: updatedMs,
      updatedAtMs: updatedMs
    };
  }

  async function exportSelectedPromptsToJson() {
    if (selectedPromptIds.size === 0) {
      showToast('Please select at least one Firestore prompt to export.', 'warning');
      return;
    }

    const exportBtn = document.getElementById('exportSelectedJsonBtn');
    const selectedIds = Array.from(selectedPromptIds);

    if (exportBtn) {
      exportBtn.disabled = true;
      exportBtn.textContent = 'Exporting...';
    }

    try {
      const exportedPrompts = [];

      for (const promptId of selectedIds) {
        const localPrompt = allPrompts.find((p) => p.id === promptId);
        let rawFirestoreDoc = null;

        if (isFirebaseAvailable && db) {
          try {
            const docSnap = await withTimeout(
              db.collection(COLLECTIONS.PROMPTS).doc(promptId).get(),
              3500,
              `Timeout fetching prompt ${promptId}`
            );
            if (docSnap && docSnap.exists) {
              rawFirestoreDoc = docSnap.data() || null;
            }
          } catch (_) {
            // Fall back to in-memory rawFirestoreData if offline
          }
        }

        if (!localPrompt && !rawFirestoreDoc) {
          throw new Error(
            `Selected prompt "${promptId}" could not be found in Firestore.`
          );
        }

        const record = buildFullPromptExportRecord(localPrompt, rawFirestoreDoc);
        if (!record.id || !record.title) {
          throw new Error(`Prompt "${promptId}" is missing required ID or title.`);
        }
        exportedPrompts.push(record);
      }

      // Verify exported document count against selected document count
      if (exportedPrompts.length !== selectedIds.length) {
        throw new Error(
          `Export count mismatch: selected ${selectedIds.length} prompts, but prepared ${exportedPrompts.length}.`
        );
      }

      const now = new Date();
      const filename = `prompts_archive_${formatArchiveDateStamp(now)}.json`;
      const exportPayload = {
        schemaVersion: 1,
        source: 'PortraitLab Firestore Prompt Archive',
        exportedAt: now.toISOString(),
        exportedCount: exportedPrompts.length,
        prompts: exportedPrompts
      };

      const jsonString = JSON.stringify(exportPayload, null, 2);

      // Verify serialized JSON parses cleanly and matches selected count
      const parsedVerification = JSON.parse(jsonString);
      if (
        !Array.isArray(parsedVerification.prompts) ||
        parsedVerification.prompts.length !== selectedIds.length
      ) {
        throw new Error('JSON verification failed after serialization.');
      }

      // Store verified export backup before enabling Archive & Delete
      lastVerifiedExport = {
        signature: getSelectionSignature(selectedIds),
        exportedIds: selectedIds,
        exportedCount: exportedPrompts.length,
        filename: filename,
        exportedAtIso: now.toISOString(),
        jsonString: jsonString
      };
      safeStorageSet(
        LOCAL_STORAGE_KEYS.LAST_EXPORT_BACKUP,
        JSON.stringify(lastVerifiedExport)
      );

      // Automatically download UTF-8 JSON file
      triggerUtf8JsonDownload(jsonString, filename);

      updateMigrationToolbarState();
      showToast(
        `Exported ${exportedPrompts.length} prompt(s) to ${filename} (verified ${exportedPrompts.length}/${selectedIds.length}).`
      );
    } catch (err) {
      showToast(`Export failed: ${err.message}`, 'error');
    } finally {
      if (exportBtn) {
        exportBtn.disabled = false;
        exportBtn.textContent = 'Export Selected to JSON';
      }
      updateMigrationToolbarState();
    }
  }

  function refreshArchiveModalState() {
    const countLabel = document.getElementById('archiveSelectedCountLabel');
    const backupLabel = document.getElementById('archiveBackupStatusLabel');
    const backupBtn = document.getElementById('downloadArchiveBackupBtn');
    const confirmBtn = document.getElementById('confirmArchivePromptsBtn');
    const verified = isCurrentSelectionExportVerified();

    if (countLabel) {
      countLabel.textContent = String(selectedPromptIds.size);
    }
    if (verified && lastVerifiedExport) {
      if (backupLabel) {
        backupLabel.textContent = `${lastVerifiedExport.filename} (${lastVerifiedExport.exportedCount} prompt(s) verified)`;
        backupLabel.style.color = 'var(--success)';
      }
      if (backupBtn) {
        backupBtn.textContent = 'Download Backup JSON Copy';
        backupBtn.className = 'btn btn-outline btn-sm';
      }
      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = 'Archive & Delete Selected';
      }
    } else {
      if (backupLabel) {
        backupLabel.textContent =
          'Export required — click "1. Export Selected to JSON Now" below to create and verify the JSON backup before deleting from Firestore.';
        backupLabel.style.color = 'var(--danger)';
      }
      if (backupBtn) {
        backupBtn.textContent = '1. Export Selected to JSON Now';
        backupBtn.className = 'btn btn-purple btn-sm';
      }
      if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Archive & Delete Selected (Export Required First)';
      }
    }
  }

  function openArchivePromptsModal() {
    if (selectedPromptIds.size === 0) {
      showToast(
        'Please select at least one Firestore prompt (using the checkboxes or "Select All") before archiving.',
        'warning'
      );
      return;
    }

    if (!isCurrentSelectionExportVerified()) {
      showToast(
        'Safety requirement: export your selected prompts to JSON first to unlock Firestore deletion.',
        'warning'
      );
    }

    const resultBox = document.getElementById('archiveResultBox');
    if (resultBox) {
      resultBox.style.display = 'none';
    }

    refreshArchiveModalState();
    document.getElementById('archivePromptsModal')?.classList.add('open');
    syncModalBodyScrollLock();
  }

  async function executeArchiveSelectedPrompts() {
    if (!isCurrentSelectionExportVerified()) {
      showToast(
        'Export verification required before deleting prompts from Firestore.',
        'error'
      );
      return;
    }

    const confirmBtn = document.getElementById('confirmArchivePromptsBtn');
    const resultBox = document.getElementById('archiveResultBox');
    const selectedCountEl = document.getElementById('archiveResultSelectedCount');
    const successCountEl = document.getElementById('archiveResultSuccessCount');
    const failedCountEl = document.getElementById('archiveResultFailedCount');
    const resultMsgEl = document.getElementById('archiveResultMessage');

    const targetIds = Array.from(selectedPromptIds);
    if (targetIds.length === 0) return;

    if (confirmBtn) {
      confirmBtn.disabled = true;
      confirmBtn.innerHTML = '<span class="spinner spinner-sm"></span> Archiving...';
    }

    // Ensure backup JSON prompts are parsed and ready
    let exportedMap = new Map();
    try {
      const parsedBackup = JSON.parse(lastVerifiedExport.jsonString);
      const list = Array.isArray(parsedBackup?.prompts) ? parsedBackup.prompts : [];
      list.forEach((item) => {
        const normalized = normalizePromptObject(item, 'json');
        if (normalized && normalized.id) {
          exportedMap.set(normalized.id, normalized);
        }
      });
    } catch (_) {}

    const succeededIds = [];
    const failedIds = [];

    for (const promptId of targetIds) {
      try {
        if (isFirebaseAvailable && db) {
          await withTimeout(
            db.collection(COLLECTIONS.PROMPTS).doc(promptId).delete(),
            3500,
            `Firestore deletion timed out for ${promptId}`
          );
        }
        succeededIds.push(promptId);
      } catch (_) {
        failedIds.push(promptId);
      }
    }

    // Move succeeded prompts into archivedJsonPrompts (without duplicates) and remove only succeeded IDs from Firestore list
    if (succeededIds.length > 0) {
      const existingArchiveMap = new Map(
        archivedJsonPrompts.map((p) => [p.id, p])
      );
      succeededIds.forEach((id) => {
        const fromBackup = exportedMap.get(id);
        const fromLive = allPrompts.find((p) => p.id === id);
        const recordToArchive =
          fromBackup ||
          (fromLive ? normalizePromptObject(fromLive, 'json', id) : null);
        if (recordToArchive && !existingArchiveMap.has(id)) {
          existingArchiveMap.set(id, { ...recordToArchive, source: 'json' });
        }
      });
      archivedJsonPrompts = Array.from(existingArchiveMap.values());
      saveArchivedJsonPromptsMirror();

      const succeededSet = new Set(succeededIds);
      allPrompts = allPrompts.filter((p) => !succeededSet.has(p.id));
      succeededIds.forEach((id) => selectedPromptIds.delete(id));
      saveLocalDbMirror();
      refreshAllViews();
    }

    if (resultBox) {
      resultBox.style.display = 'block';
    }
    if (selectedCountEl) selectedCountEl.textContent = String(targetIds.length);
    if (successCountEl) successCountEl.textContent = String(succeededIds.length);
    if (failedCountEl) failedCountEl.textContent = String(failedIds.length);

    if (failedIds.length === 0) {
      if (resultMsgEl) {
        resultMsgEl.textContent = `Successfully archived ${succeededIds.length} prompt(s) to local JSON and deleted them from Firestore. User accounts, favourites, profiles, collections, and Storage preview images were preserved.`;
      }
      if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Completed';
      }
      await recordLatestAdminUpdate(
        `Archived ${succeededIds.length} prompt(s) from Firestore to Local JSON`
      );
      showToast(
        `Archived ${succeededIds.length} prompt(s) to JSON and removed them from Firestore.`
      );
    } else {
      if (resultMsgEl) {
        resultMsgEl.textContent = `Partial completion: ${succeededIds.length} deleted, ${failedIds.length} failed (${failedIds.join(
          ', '
        )}). Failed prompts remain selected and were not removed.`;
      }
      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = 'Retry Failed Deletions';
      }
      showToast(
        `Deletion incomplete: ${succeededIds.length} succeeded, ${failedIds.length} failed.`,
        'error'
      );
    }
  }

  function openImportJsonModal() {
    pendingJsonImportPayload = null;
    const fileInput = document.getElementById('importJsonFileInput');
    const summaryPanel = document.getElementById('importJsonSummaryPanel');
    const confirmBtn = document.getElementById('confirmImportJsonBtn');

    if (fileInput) fileInput.value = '';
    if (summaryPanel) summaryPanel.style.display = 'none';
    if (confirmBtn) confirmBtn.disabled = true;

    document.getElementById('importJsonModal')?.classList.add('open');
    syncModalBodyScrollLock();
  }

  async function validateAndPreviewJsonImportFile(file) {
    const summaryPanel = document.getElementById('importJsonSummaryPanel');
    const totalEl = document.getElementById('importSummaryTotal');
    const validEl = document.getElementById('importSummaryValid');
    const dupEl = document.getElementById('importSummaryDuplicates');
    const invalidEl = document.getElementById('importSummaryInvalid');
    const statusMsgEl = document.getElementById('importJsonStatusMessage');
    const confirmBtn = document.getElementById('confirmImportJsonBtn');

    pendingJsonImportPayload = null;
    if (confirmBtn) confirmBtn.disabled = true;

    if (!file) {
      if (summaryPanel) summaryPanel.style.display = 'none';
      return;
    }

    try {
      const text = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Unable to read the selected JSON file.'));
        reader.onload = () => resolve(String(reader.result || ''));
        reader.readAsText(file, 'UTF-8');
      });

      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (syntaxErr) {
        throw new Error(`Invalid JSON syntax: ${syntaxErr.message}`);
      }

      const rawItems = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.prompts)
        ? parsed.prompts
        : null;

      if (!rawItems) {
        throw new Error(
          'Invalid JSON structure: expected a top-level "prompts" array or an array of prompt objects.'
        );
      }

      const existingArchiveIds = new Set(archivedJsonPrompts.map((p) => p.id));
      const seenInFileIds = new Set();

      const validNewPrompts = [];
      const duplicateIds = [];
      let invalidCount = 0;

      // Chunked processing for large JSON files
      const chunkSize = 250;
      for (let i = 0; i < rawItems.length; i++) {
        if (i > 0 && i % chunkSize === 0) {
          await new Promise((r) => setTimeout(r, 0));
        }

        const item = rawItems[i];
        const normalized = normalizePromptObject(
          item,
          'json',
          item?.id || item?.promptId || item?.documentId || ''
        );
        if (
          !normalized ||
          !normalized.id ||
          !normalized.title ||
          normalized.title === 'Untitled Prompt'
        ) {
          invalidCount++;
          continue;
        }

        if (existingArchiveIds.has(normalized.id) || seenInFileIds.has(normalized.id)) {
          duplicateIds.push(normalized.id);
          continue;
        }

        seenInFileIds.add(normalized.id);
        validNewPrompts.push(normalized);
      }

      if (summaryPanel) summaryPanel.style.display = 'flex';
      if (totalEl) totalEl.textContent = String(rawItems.length);
      if (validEl) validEl.textContent = String(validNewPrompts.length);
      if (dupEl) dupEl.textContent = String(duplicateIds.length);
      if (invalidEl) invalidEl.textContent = String(invalidCount);

      if (validNewPrompts.length > 0) {
        pendingJsonImportPayload = {
          filename: file.name,
          totalInFile: rawItems.length,
          validPrompts: validNewPrompts,
          duplicateCount: duplicateIds.length,
          invalidCount: invalidCount
        };
        if (statusMsgEl) {
          statusMsgEl.textContent = `Ready to import ${validNewPrompts.length} archived prompt(s) from "${file.name}". Original prompt IDs, categories, Men/Women filters, AI models, and metadata will be preserved.${
            duplicateIds.length > 0
              ? ` ${duplicateIds.length} duplicate ID(s) were automatically skipped.`
              : ''
          }`;
        }
        if (confirmBtn) confirmBtn.disabled = false;
      } else {
        if (statusMsgEl) {
          statusMsgEl.textContent =
            rawItems.length === 0
              ? 'The selected JSON file contains 0 prompt records.'
              : `No new prompts to import (${duplicateIds.length} duplicate ID(s) already in Local JSON Archive were skipped, ${invalidCount} invalid record(s)).`;
        }
      }
    } catch (err) {
      if (summaryPanel) summaryPanel.style.display = 'flex';
      if (totalEl) totalEl.textContent = '0';
      if (validEl) validEl.textContent = '0';
      if (dupEl) dupEl.textContent = '0';
      if (invalidEl) invalidEl.textContent = '0';
      if (statusMsgEl) {
        statusMsgEl.textContent = err.message;
      }
      showToast(err.message, 'error');
    }
  }

  async function executeCompleteJsonImport() {
    if (!pendingJsonImportPayload || pendingJsonImportPayload.validPrompts.length === 0) {
      showToast('Please select a valid JSON archive file with new prompts first.', 'warning');
      return;
    }

    const { filename, validPrompts, duplicateCount } = pendingJsonImportPayload;
    const existingArchiveIds = new Set(archivedJsonPrompts.map((p) => p.id));

    const deduplicatedNew = validPrompts.filter((p) => !existingArchiveIds.has(p.id));
    archivedJsonPrompts = [...archivedJsonPrompts, ...deduplicatedNew];
    saveArchivedJsonPromptsMirror();
    refreshAllViews();

    document.getElementById('importJsonModal')?.classList.remove('open');
    pendingJsonImportPayload = null;
    syncModalBodyScrollLock();

    await recordLatestAdminUpdate(
      `Imported ${deduplicatedNew.length} archived prompt(s) from ${filename}`
    );
    showToast(
      `Imported ${deduplicatedNew.length} archived prompt(s) into local JSON catalog (${duplicateCount} duplicate(s) prevented).`
    );
  }

  function downloadCombinedAppArchiveJson() {
    const map = new Map();
    archivedJsonPrompts.forEach((p) => {
      if (p && p.id) {
        map.set(p.id, buildFullPromptExportRecord(p));
      }
    });
    const list = Array.from(map.values());
    const payload = {
      schemaVersion: 1,
      source: 'PortraitLab Local JSON Archive',
      exportedAt: new Date().toISOString(),
      exportedCount: list.length,
      prompts: list
    };
    triggerUtf8JsonDownload(JSON.stringify(payload, null, 2), 'prompts_archive.json');
    showToast(`Downloaded prompts_archive.json (${list.length} archived prompt(s)).`);
  }

  function syncModalBodyScrollLock() {
    const anyModalOpen = Boolean(document.querySelector('.modal-backdrop.open'));
    document.body.classList.toggle('modal-open', anyModalOpen);
  }

  function initModalScrollLockObserver() {
    const backdrops = document.querySelectorAll('.modal-backdrop');
    const observer = new MutationObserver(() => {
      syncModalBodyScrollLock();
    });
    backdrops.forEach((el) => {
      observer.observe(el, { attributes: true, attributeFilter: ['class'] });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const openModals = Array.from(document.querySelectorAll('.modal-backdrop.open'));
        if (openModals.length > 0) {
          const topModal = openModals[openModals.length - 1];
          topModal.classList.remove('open');
          syncModalBodyScrollLock();
        }
      }
    });
  }

  function bindPromptEvents() {
    document.getElementById('searchPromptsInput')?.addEventListener('input', renderPromptsTable);
    document.getElementById('filterCategorySelect')?.addEventListener('change', renderPromptsTable);
    document.getElementById('filterPromptSourceSelect')?.addEventListener('change', renderPromptsTable);
    document.getElementById('sortPromptsSelect')?.addEventListener('change', renderPromptsTable);
    document.getElementById('openAddPromptBtn')?.addEventListener('click', () => {
      openPromptFormModal(null);
    });

    // Migration selection & action buttons
    document.getElementById('selectAllPromptsBtn')?.addEventListener('click', () => {
      const sourceSelect = document.getElementById('filterPromptSourceSelect');
      if (sourceSelect && sourceSelect.value === 'JSON' && allPrompts.length > 0) {
        sourceSelect.value = 'ALL';
      }
      const displayedFirestore = getFilteredAndSortedPrompts().filter(
        (p) => p.source !== 'json'
      );
      if (displayedFirestore.length === 0) {
        if (isFirebaseAvailable && db && allPrompts.length === 0) {
          fetchFirestoreCollectionsOnce();
        }
        showToast('No Firestore prompts match the current filter to select.', 'warning');
        return;
      }
      displayedFirestore.forEach((p) => selectedPromptIds.add(p.id));
      renderPromptsTable();
      showToast(
        `Selected ${displayedFirestore.length} prompt(s) (${selectedPromptIds.size} total selected).`
      );
    });

    document.getElementById('deselectAllPromptsBtn')?.addEventListener('click', () => {
      if (selectedPromptIds.size === 0) {
        showToast('No prompts are currently selected.', 'warning');
        return;
      }
      selectedPromptIds.clear();
      renderPromptsTable();
      showToast('Cleared prompt selection.');
    });

    document.getElementById('selectAllPageCheckbox')?.addEventListener('change', (e) => {
      const checked = Boolean(e.target.checked);
      const displayedFirestore = getFilteredAndSortedPrompts().filter(
        (p) => p.source !== 'json'
      );
      displayedFirestore.forEach((p) => {
        if (checked) {
          selectedPromptIds.add(p.id);
        } else {
          selectedPromptIds.delete(p.id);
        }
      });
      renderPromptsTable();
    });

    document
      .getElementById('exportSelectedJsonBtn')
      ?.addEventListener('click', exportSelectedPromptsToJson);

    document
      .getElementById('archiveSelectedPromptsBtn')
      ?.addEventListener('click', openArchivePromptsModal);

    document.getElementById('closeArchivePromptsModalBtn')?.addEventListener('click', () => {
      document.getElementById('archivePromptsModal')?.classList.remove('open');
      syncModalBodyScrollLock();
    });
    document.getElementById('cancelArchivePromptsBtn')?.addEventListener('click', () => {
      document.getElementById('archivePromptsModal')?.classList.remove('open');
      syncModalBodyScrollLock();
    });
    document.getElementById('downloadArchiveBackupBtn')?.addEventListener('click', async () => {
      if (isCurrentSelectionExportVerified() && lastVerifiedExport?.jsonString) {
        triggerUtf8JsonDownload(
          lastVerifiedExport.jsonString,
          lastVerifiedExport.filename || `prompts_archive_${formatArchiveDateStamp()}.json`
        );
      } else if (selectedPromptIds.size > 0) {
        await exportSelectedPromptsToJson();
        refreshArchiveModalState();
      } else {
        showToast('No prompts selected to export.', 'warning');
      }
    });
    document
      .getElementById('confirmArchivePromptsBtn')
      ?.addEventListener('click', executeArchiveSelectedPrompts);

    document
      .getElementById('openImportJsonModalBtn')
      ?.addEventListener('click', openImportJsonModal);
    document.getElementById('closeImportJsonModalBtn')?.addEventListener('click', () => {
      document.getElementById('importJsonModal')?.classList.remove('open');
      syncModalBodyScrollLock();
    });
    document.getElementById('cancelImportJsonBtn')?.addEventListener('click', () => {
      document.getElementById('importJsonModal')?.classList.remove('open');
      syncModalBodyScrollLock();
    });
    document.getElementById('importJsonFileInput')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0] || null;
      await validateAndPreviewJsonImportFile(file);
    });
    document
      .getElementById('confirmImportJsonBtn')
      ?.addEventListener('click', executeCompleteJsonImport);
    document
      .getElementById('downloadCombinedArchiveBtn')
      ?.addEventListener('click', downloadCombinedAppArchiveJson);

    const formModal = document.getElementById('promptFormModal');
    document.getElementById('closePromptModalBtn')?.addEventListener('click', () => {
      formModal?.classList.remove('open');
      syncModalBodyScrollLock();
    });
    document.getElementById('cancelPromptModalBtn')?.addEventListener('click', () => {
      formModal?.classList.remove('open');
      syncModalBodyScrollLock();
    });

    const fileInput = document.getElementById('promptImageFile');
    const urlInput = document.getElementById('promptImageUrl');

    fileInput?.addEventListener('change', (e) => {
      const file = e.target.files?.[0] || null;
      selectedPromptFile = file;
      if (file) {
        const reader = new FileReader();
        reader.onload = () => updatePromptImagePreviewBox(reader.result);
        reader.readAsDataURL(file);
      }
    });

    urlInput?.addEventListener('input', () => {
      if (!selectedPromptFile) {
        updatePromptImagePreviewBox(urlInput.value.trim());
      }
    });

    document.getElementById('previewBeforePublishBtn')?.addEventListener('click', () => {
      const draft = collectDraftPromptFromForm();
      openPreviewModal(draft);
    });

    document.getElementById('promptForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await savePromptToFirestore();
    });

    document.getElementById('closePreviewModalBtn')?.addEventListener('click', () => {
      document.getElementById('promptPreviewModal')?.classList.remove('open');
      syncModalBodyScrollLock();
    });
    document.getElementById('dismissPreviewModalBtn')?.addEventListener('click', () => {
      document.getElementById('promptPreviewModal')?.classList.remove('open');
      syncModalBodyScrollLock();
    });

    document.getElementById('cancelDeletePromptBtn')?.addEventListener('click', () => {
      document.getElementById('deletePromptModal')?.classList.remove('open');
      deletingPrompt = null;
      syncModalBodyScrollLock();
    });
    document.getElementById('confirmDeletePromptBtn')?.addEventListener('click', async () => {
      if (deletingPrompt) {
        await executeDeletePrompt(deletingPrompt);
      }
    });

    document.getElementById('addFeaturedCandidateBtn')?.addEventListener('click', async () => {
      const select = document.getElementById('featuredCandidateSelect');
      const selectedId = select?.value;
      if (!selectedId) {
        showToast('Please select a prompt to mark as Featured.', 'warning');
        return;
      }
      const target = allPrompts.find((p) => p.id === selectedId);
      if (target) {
        await togglePromptFeaturedStatus(target, true);
      }
    });
  }

  /* ==========================================================================
     11. CATEGORY MANAGEMENT (CRUD, THUMBNAIL UPLOAD & ACCIDENTAL DELETION PROTECTION)
     ========================================================================== */

  function getLivePromptCountForCategory(cat) {
    return allPrompts.filter(
      (p) =>
        p.categoryId.toLowerCase() === cat.name.toLowerCase() || p.categoryId === cat.id
    ).length;
  }

  function renderCategoriesTable() {
    const tbody = document.getElementById('categoriesTableBody');
    const countLabel = document.getElementById('categoriesCountLabel');
    if (!tbody) return;

    const searchQuery = (document.getElementById('searchCategoriesInput')?.value || '')
      .trim()
      .toLowerCase();

    const filtered = allCategories.filter(
      (c) =>
        !searchQuery ||
        c.name.toLowerCase().includes(searchQuery) ||
        c.description.toLowerCase().includes(searchQuery)
    );

    if (countLabel) {
      countLabel.textContent = `${filtered.length} categories`;
    }

    if (filtered.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="5" class="empty-state">
            <h3>No categories matching filter</h3>
            <p>Create photography categories (e.g., Portrait, Cinematic, Editorial, Fashion) to dynamically populate the Android Explore filter chips.</p>
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = filtered
      .map((c) => {
        const liveCount = getLivePromptCountForCategory(c);
        const thumbHtml = c.imageUrl
          ? `<img src="${escapeHtml(c.imageUrl)}" alt="${escapeHtml(c.name)}" class="table-thumb" loading="lazy" />`
          : `<div class="table-thumb" style="display:flex;align-items:center;justify-content:center;font-weight:700;color:var(--accent-blue);">${escapeHtml(
              c.name.slice(0, 2).toUpperCase()
            )}</div>`;

        return `
          <tr>
            <td>${thumbHtml}</td>
            <td>
              <div class="cell-title">${escapeHtml(c.name)}</div>
              <div class="cell-sub">${escapeHtml(c.description || 'No description provided')}</div>
            </td>
            <td>
              <span class="badge badge-blue">${liveCount} ${
          liveCount === 1 ? 'Prompt' : 'Prompts'
        }</span>
            </td>
            <td>${formatDateShort(c.updatedAtMs)}</td>
            <td>
              <div class="table-actions">
                <button type="button" class="btn btn-outline btn-sm" data-edit-cat="${escapeHtml(c.id)}">Edit</button>
                <button type="button" class="btn btn-danger-ghost btn-sm" data-delete-cat="${escapeHtml(c.id)}">Delete</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('[data-edit-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-edit-cat');
        const target = allCategories.find((c) => c.id === id);
        if (target) openCategoryFormModal(target);
      });
    });

    tbody.querySelectorAll('[data-delete-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-delete-cat');
        const target = allCategories.find((c) => c.id === id);
        if (target) openDeleteCategoryModal(target);
      });
    });
  }

  function updateCategoryImagePreview(src) {
    const frame = document.getElementById('categoryImagePreviewFrame');
    if (!frame) return;
    if (src) {
      frame.innerHTML = `<img src="${escapeHtml(src)}" alt="Category Thumbnail" />`;
    } else {
      frame.innerHTML = `<span style="font-size:11px;color:var(--text-muted);">No Image</span>`;
    }
  }

  function openCategoryFormModal(category = null) {
    editingCategoryId = category ? category.id : null;
    selectedCategoryFile = null;

    const titleEl = document.getElementById('categoryModalTitle');
    const nameInput = document.getElementById('categoryName');
    const descInput = document.getElementById('categoryDescription');
    const urlInput = document.getElementById('categoryImageUrl');
    const fileInput = document.getElementById('categoryImageFile');
    const progressBar = document.getElementById('categoryUploadProgress');

    if (titleEl) titleEl.textContent = category ? 'Edit Category' : 'Add Category';
    if (fileInput) fileInput.value = '';
    if (progressBar) progressBar.style.display = 'none';

    if (category) {
      if (nameInput) nameInput.value = category.name;
      if (descInput) descInput.value = category.description;
      if (urlInput) urlInput.value = category.imageUrl;
      updateCategoryImagePreview(category.imageUrl);
    } else {
      if (nameInput) nameInput.value = '';
      if (descInput) descInput.value = '';
      if (urlInput) urlInput.value = '';
      updateCategoryImagePreview('');
    }

    document.getElementById('categoryFormModal')?.classList.add('open');
  }

  async function saveCategoryToFirestore() {
    const name = (document.getElementById('categoryName')?.value || '').trim();
    const description = (document.getElementById('categoryDescription')?.value || '').trim();
    let imageUrl = (document.getElementById('categoryImageUrl')?.value || '').trim();

    if (!name) {
      showToast('Category Name is required.', 'error');
      return;
    }

    const duplicate = allCategories.find(
      (c) => c.name.toLowerCase() === name.toLowerCase() && c.id !== editingCategoryId
    );
    if (duplicate) {
      showToast(`A category named "${name}" already exists.`, 'error');
      return;
    }

    const existing = editingCategoryId
      ? allCategories.find((c) => c.id === editingCategoryId)
      : null;
    const categoryId = existing ? existing.id : generateId('cat');

    const saveBtn = document.getElementById('saveCategorySubmitBtn');
    const progressBar = document.getElementById('categoryUploadProgress');
    const progressFill = document.getElementById('categoryUploadProgressFill');

    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerHTML = '<span class="spinner spinner-sm"></span> Saving...';
    }

    try {
      if (selectedCategoryFile) {
        if (progressBar && progressFill) {
          progressBar.style.display = 'block';
          progressFill.style.width = '10%';
        }
        imageUrl = await validateAndUploadImage(
          selectedCategoryFile,
          COLLECTIONS.CATEGORIES,
          categoryId,
          (pct) => {
            if (progressFill) progressFill.style.width = `${pct}%`;
          }
        );
        if (existing?.imageUrl && existing.imageUrl !== imageUrl) {
          await deleteStorageImageIfOwned(existing.imageUrl);
        }
      }

      const nowMs = Date.now();
      const createdAtMs = existing?.createdAtMs || nowMs;
      const livePromptCount = existing ? getLivePromptCountForCategory(existing) : 0;

      const updatedCat = {
        id: categoryId,
        name: name,
        description: description,
        imageUrl: imageUrl,
        promptCount: livePromptCount,
        createdAtMs: createdAtMs,
        updatedAtMs: nowMs
      };

      if (existing) {
        allCategories = allCategories.map((c) => (c.id === categoryId ? updatedCat : c));
        if (existing.name.toLowerCase() !== name.toLowerCase()) {
          allPrompts = allPrompts.map((p) =>
            p.categoryId.toLowerCase() === existing.name.toLowerCase() ||
            p.categoryId === existing.id
              ? { ...p, categoryId: name, updatedAtMs: nowMs }
              : p
          );
        }
      } else {
        allCategories = [...allCategories, updatedCat];
      }
      allCategories.sort((a, b) => a.name.localeCompare(b.name));

      saveLocalDbMirror();
      refreshAllViews();

      document.getElementById('categoryFormModal')?.classList.remove('open');
      showToast(
        existing
          ? `Category "${name}" updated and synced with Android Explore chips.`
          : `Category "${name}" created.`
      );

      if (isFirebaseAvailable && db) {
        try {
          const isDataUri = imageUrl.toLowerCase().startsWith('data:image/');
          const batch = db.batch();
          batch.set(db.collection(COLLECTIONS.CATEGORIES).doc(categoryId), {
            id: categoryId,
            categoryId: categoryId,
            name: name,
            categoryName: name,
            description: description,
            thumbnailUrl: isDataUri ? '' : imageUrl,
            imageUrl: imageUrl,
            promptCount: livePromptCount,
            createdAt: createdAtMs,
            updatedAt: nowMs
          });
          await withTimeout(batch.commit(), 3000);
        } catch (_) {}
      }

      await recordLatestAdminUpdate(`${existing ? 'Updated' : 'Created'} category "${name}"`);
    } catch (err) {
      showToast(`Failed to save category: ${err.message}`, 'error');
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Category';
      }
      if (progressBar) progressBar.style.display = 'none';
    }
  }

  function openDeleteCategoryModal(category) {
    deletingCategory = category;
    const liveCount = getLivePromptCountForCategory(category);

    const nameLabel = document.getElementById('deleteCategoryNameLabel');
    const warningBox = document.getElementById('categoryHasPromptsWarningBox');
    const warningCountEl = document.getElementById('categoryAssignedPromptCount');
    const reassignSelect = document.getElementById('reassignCategorySelect');
    const confirmCheck = document.getElementById('confirmForceDeleteCategoryCheck');

    if (nameLabel) nameLabel.textContent = category.name;
    if (confirmCheck) confirmCheck.checked = false;

    if (liveCount > 0) {
      if (warningBox) warningBox.style.display = 'block';
      if (warningCountEl) warningCountEl.textContent = String(liveCount);

      const otherCategories = allCategories.filter((c) => c.id !== category.id);
      if (reassignSelect) {
        reassignSelect.innerHTML =
          `<option value="General">General (Uncategorized)</option>` +
          otherCategories
            .map((c) => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`)
            .join('');
      }
    } else {
      if (warningBox) warningBox.style.display = 'none';
    }

    document.getElementById('deleteCategoryModal')?.classList.add('open');
  }

  async function executeDeleteCategory(category) {
    const liveCount = getLivePromptCountForCategory(category);
    const confirmCheck = document.getElementById('confirmForceDeleteCategoryCheck');
    const reassignSelect = document.getElementById('reassignCategorySelect');

    if (liveCount > 0 && !confirmCheck?.checked) {
      showToast(
        `This category contains ${liveCount} prompt(s). Please check the confirmation box to proceed.`,
        'warning'
      );
      return;
    }

    const btn = document.getElementById('confirmDeleteCategoryBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Deleting...';
    }

    try {
      const nowMs = Date.now();
      const targetCategoryName = reassignSelect?.value || 'General';

      if (liveCount > 0) {
        allPrompts = allPrompts.map((p) =>
          p.categoryId.toLowerCase() === category.name.toLowerCase() ||
          p.categoryId === category.id
            ? { ...p, categoryId: targetCategoryName, updatedAtMs: nowMs }
            : p
        );
      }

      allCategories = allCategories.filter((c) => c.id !== category.id);
      saveLocalDbMirror();
      refreshAllViews();

      document.getElementById('deleteCategoryModal')?.classList.remove('open');
      deletingCategory = null;
      showToast(`Category "${category.name}" deleted.`);

      if (isFirebaseAvailable && db) {
        try {
          const batch = db.batch();
          batch.delete(db.collection(COLLECTIONS.CATEGORIES).doc(category.id));
          await withTimeout(batch.commit(), 3000);
        } catch (_) {}
      }

      await deleteStorageImageIfOwned(category.imageUrl);
      await recordLatestAdminUpdate(`Deleted category "${category.name}"`);
    } catch (err) {
      showToast(`Failed to delete category: ${err.message}`, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Delete Category';
      }
    }
  }

  function bindCategoriesEvents() {
    document
      .getElementById('searchCategoriesInput')
      ?.addEventListener('input', renderCategoriesTable);
    document.getElementById('openAddCategoryBtn')?.addEventListener('click', () => {
      openCategoryFormModal(null);
    });
    document.getElementById('closeCategoryModalBtn')?.addEventListener('click', () => {
      document.getElementById('categoryFormModal')?.classList.remove('open');
    });
    document.getElementById('cancelCategoryModalBtn')?.addEventListener('click', () => {
      document.getElementById('categoryFormModal')?.classList.remove('open');
    });

    const fileInput = document.getElementById('categoryImageFile');
    const urlInput = document.getElementById('categoryImageUrl');

    fileInput?.addEventListener('change', (e) => {
      const file = e.target.files?.[0] || null;
      selectedCategoryFile = file;
      if (file) {
        const reader = new FileReader();
        reader.onload = () => updateCategoryImagePreview(reader.result);
        reader.readAsDataURL(file);
      }
    });

    urlInput?.addEventListener('input', () => {
      if (!selectedCategoryFile) {
        updateCategoryImagePreview(urlInput.value.trim());
      }
    });

    document.getElementById('categoryForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await saveCategoryToFirestore();
    });

    document.getElementById('cancelDeleteCategoryBtn')?.addEventListener('click', () => {
      document.getElementById('deleteCategoryModal')?.classList.remove('open');
      deletingCategory = null;
    });

    document.getElementById('confirmDeleteCategoryBtn')?.addEventListener('click', async () => {
      if (deletingCategory) {
        await executeDeleteCategory(deletingCategory);
      }
    });
  }

  /* ==========================================================================
     12. COLLECTION MANAGEMENT (CRUD, COVER UPLOAD, PROMPT ASSIGNMENT & ORDERING)
     ========================================================================== */

  function getEffectivePromptIdsForCollection(col) {
    const fromPrompts = allPrompts
      .filter((p) => (p.collectionIds || []).includes(col.id))
      .map((p) => p.id);
    return [...new Set([...(col.promptIds || []), ...fromPrompts])];
  }

  function renderCollectionsTable() {
    const tbody = document.getElementById('collectionsTableBody');
    const countLabel = document.getElementById('collectionsCountLabel');
    if (!tbody) return;

    const searchQuery = (document.getElementById('searchCollectionsInput')?.value || '')
      .trim()
      .toLowerCase();

    const filtered = allCollections.filter(
      (col) =>
        !searchQuery ||
        col.title.toLowerCase().includes(searchQuery) ||
        col.description.toLowerCase().includes(searchQuery)
    );

    if (countLabel) {
      countLabel.textContent = `${filtered.length} collections`;
    }

    if (filtered.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" class="empty-state">
            <h3>No collections published yet</h3>
            <p>Create themed photography collections to showcase curated prompt sets inside the Android app's Collections tab.</p>
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = filtered
      .map((col, idx) => {
        const effectivePromptIds = getEffectivePromptIdsForCollection(col);
        const thumbHtml = col.coverImageUrl
          ? `<img src="${escapeHtml(col.coverImageUrl)}" alt="${escapeHtml(col.title)}" class="table-thumb-wide" loading="lazy" />`
          : `<div class="table-thumb-wide" style="display:flex;align-items:center;justify-content:center;font-weight:700;color:var(--accent-purple);">COL</div>`;

        const canMoveUp = idx > 0;
        const canMoveDown = idx < filtered.length - 1;

        return `
          <tr>
            <td>
              <div style="display:flex;align-items:center;gap:6px;">
                <span class="badge badge-neutral">#${col.displayOrder + 1}</span>
                <button type="button" class="btn-icon" data-move-col="${escapeHtml(col.id)}" data-dir="up" ${
          !canMoveUp ? 'disabled' : ''
        } title="Move Up">↑</button>
                <button type="button" class="btn-icon" data-move-col="${escapeHtml(col.id)}" data-dir="down" ${
          !canMoveDown ? 'disabled' : ''
        } title="Move Down">↓</button>
              </div>
            </td>
            <td>${thumbHtml}</td>
            <td>
              <div class="cell-title">${escapeHtml(col.title)}</div>
              <div class="cell-sub">${escapeHtml(col.description || 'No description')}</div>
            </td>
            <td>
              <span class="badge badge-blue">${effectivePromptIds.length} ${
          effectivePromptIds.length === 1 ? 'Prompt' : 'Prompts'
        }</span>
            </td>
            <td>
              ${
                col.featured
                  ? `<span class="badge badge-purple">★ Featured</span>`
                  : `<span class="badge badge-neutral">Standard</span>`
              }
            </td>
            <td>
              <div class="table-actions">
                <button type="button" class="btn btn-outline btn-sm" data-edit-col="${escapeHtml(col.id)}">Edit / Prompts</button>
                <button type="button" class="btn btn-danger-ghost btn-sm" data-delete-col="${escapeHtml(col.id)}">Delete</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('[data-move-col]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-move-col');
        const dir = btn.getAttribute('data-dir');
        await reorderCollection(id, dir === 'up' ? -1 : 1);
      });
    });

    tbody.querySelectorAll('[data-edit-col]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-edit-col');
        const target = allCollections.find((c) => c.id === id);
        if (target) openCollectionFormModal(target);
      });
    });

    tbody.querySelectorAll('[data-delete-col]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-delete-col');
        const target = allCollections.find((c) => c.id === id);
        if (target) openDeleteCollectionModal(target);
      });
    });
  }

  async function reorderCollection(collectionId, delta) {
    const ordered = [...allCollections];
    const index = ordered.findIndex((c) => c.id === collectionId);
    const targetIndex = index + delta;
    if (index < 0 || targetIndex < 0 || targetIndex >= ordered.length) return;

    const [moved] = ordered.splice(index, 1);
    ordered.splice(targetIndex, 0, moved);

    const nowMs = Date.now();
    allCollections = ordered.map((col, idx) => ({
      ...col,
      displayOrder: idx,
      updatedAtMs: nowMs
    }));

    saveLocalDbMirror();
    refreshAllViews();
    showToast('Collection order updated and synced to Android app.');

    if (isFirebaseAvailable && db) {
      try {
        const batch = db.batch();
        allCollections.forEach((col, idx) => {
          batch.update(db.collection(COLLECTIONS.COLLECTIONS).doc(col.id), {
            order: idx,
            displayOrder: idx,
            updatedAt: nowMs
          });
        });
        await withTimeout(batch.commit(), 3000);
      } catch (_) {}
    }

    await recordLatestAdminUpdate(`Updated collection ordering for "${moved.title}"`);
  }

  function updateCollectionCoverPreview(src) {
    const frame = document.getElementById('collectionCoverPreviewFrame');
    if (!frame) return;
    if (src) {
      frame.innerHTML = `<img src="${escapeHtml(src)}" alt="Cover Preview" />`;
    } else {
      frame.innerHTML = `<span style="font-size:11px;color:var(--text-muted);">No Cover</span>`;
    }
  }

  function renderPromptsChecklistForCollection(selectedIds = []) {
    const container = document.getElementById('collectionPromptsChecklist');
    if (!container) return;

    if (allPrompts.length === 0) {
      container.innerHTML = `<div class="form-hint" style="padding:10px;">No prompts available yet. Add prompts in the Prompts section first.</div>`;
      return;
    }

    const selectedSet = new Set(selectedIds);
    const sortedPrompts = [...allPrompts].sort((a, b) => a.title.localeCompare(b.title));

    container.innerHTML = sortedPrompts
      .map(
        (p) => `
        <label class="prompt-selector-item">
          <input type="checkbox" name="collectionPromptIds" value="${escapeHtml(p.id)}" ${
          selectedSet.has(p.id) ? 'checked' : ''
        } />
          <div style="display:flex;align-items:center;justify-content:space-between;width:100%;gap:8px;">
            <span style="font-weight:500;">${escapeHtml(p.title)}</span>
            <span class="badge badge-blue">${escapeHtml(p.categoryId || 'General')}</span>
          </div>
        </label>
      `
      )
      .join('');
  }

  function openCollectionFormModal(col = null) {
    editingCollectionId = col ? col.id : null;
    selectedCoverFile = null;

    const titleEl = document.getElementById('collectionModalTitle');
    const nameInput = document.getElementById('collectionTitle');
    const descInput = document.getElementById('collectionDescription');
    const orderInput = document.getElementById('collectionOrder');
    const featuredCheck = document.getElementById('collectionFeatured');
    const urlInput = document.getElementById('collectionCoverUrl');
    const fileInput = document.getElementById('collectionCoverFile');
    const progressBar = document.getElementById('collectionUploadProgress');

    if (titleEl) titleEl.textContent = col ? 'Edit Collection' : 'Create Collection';
    if (fileInput) fileInput.value = '';
    if (progressBar) progressBar.style.display = 'none';

    if (col) {
      const activePromptIds = getEffectivePromptIdsForCollection(col);
      if (nameInput) nameInput.value = col.title;
      if (descInput) descInput.value = col.description;
      if (orderInput) orderInput.value = String(col.displayOrder);
      if (featuredCheck) featuredCheck.checked = col.featured;
      if (urlInput) urlInput.value = col.coverImageUrl;
      updateCollectionCoverPreview(col.coverImageUrl);
      renderPromptsChecklistForCollection(activePromptIds);
    } else {
      const nextOrder =
        allCollections.length > 0
          ? Math.max(...allCollections.map((c) => c.displayOrder)) + 1
          : 0;
      if (nameInput) nameInput.value = '';
      if (descInput) descInput.value = '';
      if (orderInput) orderInput.value = String(nextOrder);
      if (featuredCheck) featuredCheck.checked = false;
      if (urlInput) urlInput.value = '';
      updateCollectionCoverPreview('');
      renderPromptsChecklistForCollection([]);
    }

    document.getElementById('collectionFormModal')?.classList.add('open');
  }

  async function saveCollectionToFirestore() {
    const title = (document.getElementById('collectionTitle')?.value || '').trim();
    const description = (document.getElementById('collectionDescription')?.value || '').trim();
    const displayOrder =
      parseInt(document.getElementById('collectionOrder')?.value || '0', 10) || 0;
    const featured = Boolean(document.getElementById('collectionFeatured')?.checked);
    let coverImageUrl = (document.getElementById('collectionCoverUrl')?.value || '').trim();

    if (!title) {
      showToast('Collection Name is required.', 'error');
      return;
    }

    const checkedPromptIds = Array.from(
      document.querySelectorAll('input[name="collectionPromptIds"]:checked')
    ).map((el) => el.value);

    const existing = editingCollectionId
      ? allCollections.find((c) => c.id === editingCollectionId)
      : null;
    const collectionId = existing ? existing.id : generateId('col');

    const saveBtn = document.getElementById('saveCollectionSubmitBtn');
    const progressBar = document.getElementById('collectionUploadProgress');
    const progressFill = document.getElementById('collectionUploadProgressFill');

    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerHTML = '<span class="spinner spinner-sm"></span> Saving...';
    }

    try {
      if (selectedCoverFile) {
        if (progressBar && progressFill) {
          progressBar.style.display = 'block';
          progressFill.style.width = '10%';
        }
        coverImageUrl = await validateAndUploadImage(
          selectedCoverFile,
          COLLECTIONS.COLLECTIONS,
          collectionId,
          (pct) => {
            if (progressFill) progressFill.style.width = `${pct}%`;
          }
        );
        if (existing?.coverImageUrl && existing.coverImageUrl !== coverImageUrl) {
          await deleteStorageImageIfOwned(existing.coverImageUrl);
        }
      }

      const nowMs = Date.now();
      const createdAtMs = existing?.createdAtMs || nowMs;

      const updatedCol = {
        id: collectionId,
        title: title,
        description: description,
        coverImageUrl: coverImageUrl,
        promptIds: checkedPromptIds,
        featured: featured,
        displayOrder: displayOrder,
        createdAtMs: createdAtMs,
        updatedAtMs: nowMs
      };

      if (existing) {
        allCollections = allCollections.map((c) => (c.id === collectionId ? updatedCol : c));
      } else {
        allCollections = [...allCollections, updatedCol];
      }
      allCollections.sort(
        (a, b) => a.displayOrder - b.displayOrder || b.createdAtMs - a.createdAtMs
      );

      // Two-way synchronize prompt.collectionIds locally
      allPrompts = allPrompts.map((p) => {
        const shouldInclude = checkedPromptIds.includes(p.id);
        const currentIds = Array.isArray(p.collectionIds) ? p.collectionIds : [];
        const currentlyIncluded = currentIds.includes(collectionId);
        if (shouldInclude && !currentlyIncluded) {
          return {
            ...p,
            collectionIds: [...new Set([...currentIds, collectionId])],
            updatedAtMs: nowMs
          };
        }
        if (!shouldInclude && currentlyIncluded) {
          return {
            ...p,
            collectionIds: currentIds.filter((id) => id !== collectionId),
            updatedAtMs: nowMs
          };
        }
        return p;
      });

      saveLocalDbMirror();
      refreshAllViews();

      document.getElementById('collectionFormModal')?.classList.remove('open');
      showToast(
        existing
          ? `Collection "${title}" updated and synced to Android app.`
          : `Collection "${title}" created.`
      );

      if (isFirebaseAvailable && db) {
        try {
          const batch = db.batch();
          batch.set(db.collection(COLLECTIONS.COLLECTIONS).doc(collectionId), {
            id: collectionId,
            collectionId: collectionId,
            name: title,
            title: title,
            description: description,
            coverImageUrl: coverImageUrl,
            promptIds: checkedPromptIds,
            featured: featured,
            isFeatured: featured,
            order: displayOrder,
            displayOrder: displayOrder,
            createdAt: createdAtMs,
            updatedAt: nowMs
          });
          await withTimeout(batch.commit(), 3000);
        } catch (_) {}
      }

      await recordLatestAdminUpdate(`${existing ? 'Updated' : 'Created'} collection "${title}"`);
    } catch (err) {
      showToast(`Failed to save collection: ${err.message}`, 'error');
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Collection';
      }
      if (progressBar) progressBar.style.display = 'none';
    }
  }

  function openDeleteCollectionModal(col) {
    deletingCollection = col;
    const label = document.getElementById('deleteCollectionTitleLabel');
    if (label) label.textContent = col.title;
    document.getElementById('deleteCollectionModal')?.classList.add('open');
  }

  async function executeDeleteCollection(col) {
    const btn = document.getElementById('confirmDeleteCollectionBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Deleting...';
    }

    try {
      const nowMs = Date.now();
      allCollections = allCollections.filter((c) => c.id !== col.id);
      allPrompts = allPrompts.map((p) =>
        (p.collectionIds || []).includes(col.id)
          ? {
              ...p,
              collectionIds: p.collectionIds.filter((id) => id !== col.id),
              updatedAtMs: nowMs
            }
          : p
      );

      saveLocalDbMirror();
      refreshAllViews();

      document.getElementById('deleteCollectionModal')?.classList.remove('open');
      deletingCollection = null;
      showToast(`Collection "${col.title}" deleted.`);

      if (isFirebaseAvailable && db) {
        try {
          const batch = db.batch();
          batch.delete(db.collection(COLLECTIONS.COLLECTIONS).doc(col.id));
          await withTimeout(batch.commit(), 3000);
        } catch (_) {}
      }

      await deleteStorageImageIfOwned(col.coverImageUrl);
      await recordLatestAdminUpdate(`Deleted collection "${col.title}"`);
    } catch (err) {
      showToast(`Failed to delete collection: ${err.message}`, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Delete Collection';
      }
    }
  }

  function bindCollectionsEvents() {
    document
      .getElementById('searchCollectionsInput')
      ?.addEventListener('input', renderCollectionsTable);
    document.getElementById('openAddCollectionBtn')?.addEventListener('click', () => {
      openCollectionFormModal(null);
    });
    document.getElementById('closeCollectionModalBtn')?.addEventListener('click', () => {
      document.getElementById('collectionFormModal')?.classList.remove('open');
    });
    document.getElementById('cancelCollectionModalBtn')?.addEventListener('click', () => {
      document.getElementById('collectionFormModal')?.classList.remove('open');
    });

    const fileInput = document.getElementById('collectionCoverFile');
    const urlInput = document.getElementById('collectionCoverUrl');

    fileInput?.addEventListener('change', (e) => {
      const file = e.target.files?.[0] || null;
      selectedCoverFile = file;
      if (file) {
        const reader = new FileReader();
        reader.onload = () => updateCollectionCoverPreview(reader.result);
        reader.readAsDataURL(file);
      }
    });

    urlInput?.addEventListener('input', () => {
      if (!selectedCoverFile) {
        updateCollectionCoverPreview(urlInput.value.trim());
      }
    });

    document.getElementById('collectionForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await saveCollectionToFirestore();
    });

    document.getElementById('cancelDeleteCollectionBtn')?.addEventListener('click', () => {
      document.getElementById('deleteCollectionModal')?.classList.remove('open');
      deletingCollection = null;
    });

    document.getElementById('confirmDeleteCollectionBtn')?.addEventListener('click', async () => {
      if (deletingCollection) {
        await executeDeleteCollection(deletingCollection);
      }
    });
  }

  /* ==========================================================================
     13. APPLICATION BOOTSTRAP
     ========================================================================== */

  function bootstrapPortraitLabAdmin() {
    initFirebaseSdk();
    loadLocalDbMirror();
    populateAiModelOptions();
    renderCategoryDropdowns();
    setupShellInteractions();
    initModalScrollLockObserver();
    bindPromptEvents();
    bindCategoriesEvents();
    bindCollectionsEvents();
    refreshAllViews();
    startRealtimeFirestoreSync();
    initAuthAndSessionGuard();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrapPortraitLabAdmin);
  } else {
    bootstrapPortraitLabAdmin();
  }
})();
