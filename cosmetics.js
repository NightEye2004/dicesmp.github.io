(() => {
  'use strict';

  /* Cosmetics catalogue: category/type/search filters, detail dialog,
     wardrobe equipping (via /api), and the skin upload studio. */

  const $ = (selector, context = document) => context.querySelector(selector);
  const $$ = (selector, context = document) => Array.from(context.querySelectorAll(selector));

  const dataEl = $('#cosmetic-data');
  if (!dataEl) return;
  let COSMETICS = [];
  try { COSMETICS = JSON.parse(dataEl.textContent); } catch (error) { COSMETICS = []; }
  const byId = new Map(COSMETICS.map((item) => [item.id, item]));

  const CAT_LABEL = {
    free: 'Free Cosmetics', premium: 'Premium', vip: 'VIP Premium',
    limited: 'Limited Edition', unreleased: 'Unreleased'
  };
  const CAT_AVAILABILITY = {
    free: 'Free for everyone with a linked account',
    premium: 'Premium entitlement required',
    vip: 'VIP Premium entitlement required',
    limited: 'Limited Edition — entitlement required while available',
    unreleased: 'Not yet released'
  };

  const normalize = (value) => (value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');

  /* ------------------------------------------------------------------ */
  /* Toast                                                               */
  /* ------------------------------------------------------------------ */
  const toast = $('#cosmeticToast');
  const toastText = toast ? $('.cosmetic-toast-text', toast) : null;
  let toastTimer = null;
  function showToast(message, success = true) {
    if (!toast || !toastText) return;
    toastText.textContent = message;
    toast.classList.toggle('is-error', !success);
    toast.classList.add('show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('show'), 3200);
  }

  /* ------------------------------------------------------------------ */
  /* Wardrobe API client                                                 */
  /* ------------------------------------------------------------------ */
  const API_BASE = (window.DICE_API_BASE || '').replace(/\/$/, '');
  // External API origin when configured (wardrobe-config.js); otherwise a
  // page-relative path, so probing fails gracefully on static hosting
  // (GitHub Pages root or subpath) and the UI shows its offline state.
  function apiUrl(path) {
    const clean = String(path).replace(/^\/+/, '');
    return API_BASE ? `${API_BASE}/${clean}` : clean;
  }
  const state = {
    apiOnline: null, // null = checking, true/false once known
    user: null,      // { username, equippedCosmetic, entitlements, hasSkin }
  };
  let dialogItem = null; // cosmetic currently shown in the detail dialog

  async function apiFetch(path, options = {}) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), options.timeout || 12000);
    try {
      const res = await fetch(apiUrl(path), {
        credentials: 'include',
        headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
        signal: controller.signal,
        method: options.method || 'GET',
        body: options.body ? JSON.stringify(options.body) : undefined,
      });
      let data = null;
      try { data = await res.json(); } catch (e) { /* empty body */ }
      if (!res.ok) {
        const err = new Error((data && data.error) || `Request failed (${res.status})`);
        err.status = res.status;
        throw err;
      }
      return data;
    } finally {
      window.clearTimeout(timer);
    }
  }

  function entitles(item) {
    if (!state.user || !item) return false;
    const ent = state.user.entitlements || {};
    if (item.category === 'free') return true;
    if (item.category === 'premium') return Boolean(ent.premium);
    if (item.category === 'vip') return Boolean(ent.vip);
    if (item.category === 'limited') return Array.isArray(ent.limited) && ent.limited.includes(item.id);
    return false;
  }

  /* ------------------------------------------------------------------ */
  /* Filters                                                             */
  /* ------------------------------------------------------------------ */
  const search = $('[data-cosmetic-search]');
  const results = $('[data-cosmetic-results]');
  const empty = $('[data-cosmetic-empty]');
  const reset = $('[data-cosmetic-reset]');
  const catButtons = $$('[data-category-filter]');
  const typeButtons = $$('[data-type-filter]');
  const cards = $$('.cosmetic-card');
  const sections = $$('[data-category-section]');
  let activeCategory = 'all';
  let activeType = 'all';

  function setPressed(buttons, attr, value) {
    buttons.forEach((button) => {
      const selected = button.getAttribute(attr) === value;
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
  }

  function applyFilters() {
    const query = normalize(search ? search.value.trim() : '');
    let visible = 0;
    const sectionVisible = new Map();

    cards.forEach((card) => {
      const cat = card.getAttribute('data-category') || '';
      const tags = (card.getAttribute('data-tags') || '').split(/\s+/).filter(Boolean);
      const matchesCat = activeCategory === 'all' || cat === activeCategory;
      const matchesType = activeType === 'all' || tags.includes(activeType);
      const matchesSearch = !query || normalize(card.textContent).includes(query);
      const show = matchesCat && matchesType && matchesSearch;
      card.hidden = !show;
      if (show) {
        visible += 1;
        sectionVisible.set(cat, true);
      }
    });

    sections.forEach((section) => {
      const cat = section.getAttribute('data-category-section');
      const showSection = (activeCategory === 'all' || cat === activeCategory) && sectionVisible.get(cat);
      section.hidden = !showSection;
    });

    if (results) {
      const scope = activeCategory === 'all' ? '' : ` in ${CAT_LABEL[activeCategory] || activeCategory}`;
      results.textContent = `Showing ${visible} of ${COSMETICS.length} sets${scope}`;
    }
    if (empty) empty.hidden = visible !== 0;
  }

  catButtons.forEach((button) => button.addEventListener('click', () => {
    activeCategory = button.getAttribute('data-category-filter') || 'all';
    setPressed(catButtons, 'data-category-filter', activeCategory);
    applyFilters();
  }));
  typeButtons.forEach((button) => button.addEventListener('click', () => {
    activeType = button.getAttribute('data-type-filter') || 'all';
    setPressed(typeButtons, 'data-type-filter', activeType);
    applyFilters();
  }));
  search?.addEventListener('input', applyFilters);
  search?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { search.value = ''; applyFilters(); }
  });
  reset?.addEventListener('click', () => {
    if (search) search.value = '';
    activeCategory = 'all'; activeType = 'all';
    setPressed(catButtons, 'data-category-filter', 'all');
    setPressed(typeButtons, 'data-type-filter', 'all');
    applyFilters();
    search?.focus();
  });

  /* ------------------------------------------------------------------ */
  /* Equip / unequip                                                     */
  /* ------------------------------------------------------------------ */
  const wardrobeStatus = $('#wardrobe-status');
  const wardrobeOffline = $('#wardrobe-offline');
  const wardrobeForm = $('#wardrobe-form');
  const wardrobeSession = $('#wardrobe-session');
  const wardrobeSessionText = $('#wardrobe-session-text');
  const wardrobeEquipped = $('#wardrobe-equipped');
  const wardrobeEntitlements = $('#wardrobe-entitlements');
  const usernameInput = $('#link-username');
  const codeInput = $('#link-code');

  function titleOf(id) {
    const item = byId.get(id);
    return item ? item.title : null;
  }

  function refreshEquipUI() {
    const equippedId = state.user ? state.user.equippedCosmetic : null;
    $$('[data-equip]').forEach((button) => {
      const id = button.getAttribute('data-equip');
      const item = byId.get(id);
      const isEquipped = equippedId === id;
      button.classList.toggle('is-equipped', isEquipped);
      if (!item) return;
      if (item.category === 'unreleased') {
        button.textContent = 'Unreleased';
        button.disabled = true;
        button.title = 'This set is not released for equipping yet.';
        button.classList.remove('is-locked');
      } else if (state.apiOnline !== true) {
        button.textContent = 'Equip';
        button.disabled = true;
        button.title = state.apiOnline === null
          ? 'Checking the wardrobe connection…'
          : 'The wardrobe API is not connected yet — browsing and previews still work.';
        button.classList.remove('is-locked');
      } else if (isEquipped) {
        button.textContent = 'Equipped ✓';
        button.disabled = false;
        button.title = 'Click to unequip';
        button.classList.remove('is-locked');
      } else if (state.user && !entitles(item)) {
        button.textContent = 'Locked';
        button.disabled = false;
        button.title = `${CAT_AVAILABILITY[item.category]} on your account.`;
        button.classList.add('is-locked');
      } else {
        button.textContent = 'Equip';
        button.disabled = false;
        button.title = '';
        button.classList.remove('is-locked');
      }
      const card = button.closest('.cosmetic-card');
      const badge = card ? $('[data-equipped-badge]', card) : null;
      if (badge) badge.hidden = !isEquipped;
    });

    if (wardrobeEquipped) {
      wardrobeEquipped.textContent = equippedId ? (titleOf(equippedId) || equippedId) : 'None';
    }
    if (wardrobeEntitlements && state.user) {
      const ent = state.user.entitlements || {};
      const parts = ['Free: yes'];
      parts.push(`Premium: ${ent.premium ? 'yes' : 'no'}`);
      parts.push(`VIP Premium: ${ent.vip ? 'yes' : 'no'}`);
      parts.push(`Limited: ${(ent.limited || []).length ? (ent.limited || []).map(titleOf).filter(Boolean).join(', ') : 'none'}`);
      wardrobeEntitlements.textContent = parts.join(' · ');
    }
    // Keep an open detail dialog in sync (hoisted function declaration).
    if (typeof renderDialogEquip === 'function' && dialogItem !== undefined) {
      try { renderDialogEquip(); } catch (e) { /* dialog not ready yet */ }
    }
  }

  function setWardrobePanel() {
    const online = state.apiOnline === true;
    // Only claim "offline" once the probe has actually failed — never flash
    // the warning while the connection check is still running.
    if (wardrobeOffline) wardrobeOffline.hidden = state.apiOnline !== false;
    if (wardrobeForm) {
      $$('input, button', wardrobeForm).forEach((el) => { el.disabled = !online; });
    }
    if (!online && state.apiOnline === false && wardrobeStatus) {
      wardrobeStatus.textContent = 'Browsing works — equipping needs the wardrobe API. See the note below.';
    }
    if (state.user) {
      if (wardrobeForm) wardrobeForm.hidden = true;
      if (wardrobeSession) wardrobeSession.hidden = false;
      if (wardrobeSessionText) {
        wardrobeSessionText.textContent = `Signed in as ${state.user.username}`
          + (state.user.hasSkin ? ' · Skin uploaded' : ' · No custom skin yet');
      }
      if (wardrobeStatus) {
        wardrobeStatus.textContent = 'You’re linked. Pick a set below and hit Equip — it’s saved in your website wardrobe and previews on your character.';
      }
    } else {
      if (wardrobeForm) wardrobeForm.hidden = false;
      if (wardrobeSession) wardrobeSession.hidden = true;
      if (online && wardrobeStatus) {
        wardrobeStatus.textContent = 'Link your Minecraft account to equip cosmetics and upload your skin from this page.';
      }
    }
    refreshEquipUI();
  }

  async function refreshMe() {
    if (state.apiOnline !== true) return;
    try {
      state.user = await apiFetch('/api/me');
    } catch (error) {
      state.user = null;
    }
    setWardrobePanel();
  }

  async function setEquipped(cosmeticId) {
    if (state.apiOnline !== true) {
      showToast(state.apiOnline === null
        ? 'Still checking the wardrobe connection…'
        : 'The wardrobe API isn’t connected yet — browsing and previews still work.', false);
      return false;
    }
    if (!state.user) {
      showToast('Link your account first, then you can equip.', false);
      const panel = $('#wardrobe');
      panel?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      window.setTimeout(() => usernameInput?.focus({ preventScroll: true }), 450);
      return false;
    }
    const item = cosmeticId ? byId.get(cosmeticId) : null;
    if (item && item.category !== 'unreleased' && !entitles(item)) {
      showToast(`Locked: ${CAT_AVAILABILITY[item.category]} on your account.`, false);
      return false;
    }
    try {
      const res = await apiFetch('/api/me/equipped', {
        method: 'PUT',
        body: { cosmeticId: cosmeticId || null },
      });
      state.user.equippedCosmetic = res.equippedCosmetic;
      setWardrobePanel();
      if (cosmeticId) showToast(`Equipped ${item ? item.title : cosmeticId}`);
      else showToast('Cosmetic unequipped');
      return true;
    } catch (error) {
      showToast(error.message || 'Could not save your cosmetic. Try again.', false);
      return false;
    }
  }

  document.addEventListener('click', (event) => {
    const equipButton = event.target.closest('[data-equip]');
    if (equipButton && !equipButton.disabled) {
      const id = equipButton.getAttribute('data-equip');
      const isEquipped = state.user && state.user.equippedCosmetic === id;
      setEquipped(isEquipped ? null : id);
    }
  });

  $('#link-request')?.addEventListener('click', async () => {
    const username = (usernameInput?.value || '').trim();
    if (!/^[A-Za-z0-9_]{3,16}$/.test(username)) {
      showToast('Enter your Minecraft username (3–16 characters).', false);
      usernameInput?.focus();
      return;
    }
    try {
      const res = await apiFetch('/api/link/start', { method: 'POST', body: { username } });
      if (res.devCode) {
        showToast(`Dev mode code for ${username}: ${res.devCode}`);
        if (codeInput) codeInput.value = res.devCode;
      } else {
        showToast(`Code sent for ${username} — check your Discord DMs from Dice Bot.`);
      }
      codeInput?.focus();
    } catch (error) {
      showToast(error.message || 'Could not send a linking code.', false);
    }
  });

  wardrobeForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = (usernameInput?.value || '').trim();
    const code = (codeInput?.value || '').trim();
    if (!code) { showToast('Enter the 6-digit linking code.', false); codeInput?.focus(); return; }
    try {
      await apiFetch('/api/link/verify', { method: 'POST', body: { username, code } });
      await refreshMe();
      if (state.user) showToast(`Linked as ${state.user.username}`);
      else showToast('Linking succeeded but the session check failed — reload and try again.', false);
    } catch (error) {
      showToast(error.message || 'Linking failed. Check the code and try again.', false);
    }
  });

  $('#wardrobe-logout')?.addEventListener('click', async () => {
    try { await apiFetch('/api/link/logout', { method: 'POST' }); } catch (e) { /* already signed out */ }
    state.user = null;
    setWardrobePanel();
    showToast('Signed out of the wardrobe.');
  });
  $('#wardrobe-unequip')?.addEventListener('click', () => setEquipped(null));

  // Probe the API so the page stays honest on a purely static host.
  (async () => {
    try {
      await apiFetch('/api/health', { timeout: 3500 });
      state.apiOnline = true;
    } catch (error) {
      state.apiOnline = false;
    }
    setWardrobePanel();
    syncSkinApplyState();
    if (state.apiOnline === false && skinFeedback && !skinFeedback.textContent) {
      skinFeedbackMsg('Preview works offline, but applying needs the wardrobe API — it isn’t connected yet.', false);
    }
    if (state.apiOnline) await refreshMe();
    applyFilters();
    refreshSkinStatus();
  })();

  /* ------------------------------------------------------------------ */
  /* Detail dialog                                                       */
  /* ------------------------------------------------------------------ */
  const dialog = $('#cosmetic-dialog');

  const dialogEls = {
    img: $('#dialog-img'),
    noArt: $('#dialog-no-art'),
    noArtTitle: $('#dialog-no-art-title'),
    chip: $('#dialog-cat-chip'),
    equippedBadge: $('#dialog-equipped-badge'),
    kicker: $('#dialog-kicker'),
    title: $('#dialog-title'),
    availability: $('#dialog-availability'),
    desc: $('#dialog-desc'),
    badges: $('#dialog-badges'),
    metaCategory: $('#dialog-meta-category'),
    metaAvailability: $('#dialog-meta-availability'),
    metaSource: $('#dialog-meta-source'),
    equip: $('#dialog-equip'),
    artSource: $('#dialog-art-source'),
    status: $('#dialog-status'),
    contents: $('#dialog-contents'),
  };

  function renderDialogEquip() {
    if (!dialogItem || !dialogEls.equip) return;
    const item = dialogItem;
    const isEquipped = state.user && state.user.equippedCosmetic === item.id;
    const btn = dialogEls.equip;
    btn.disabled = false;
    btn.classList.remove('is-locked');
    if (dialogEls.equippedBadge) dialogEls.equippedBadge.hidden = !isEquipped;
    if (item.category === 'unreleased') {
      btn.textContent = 'Unreleased';
      btn.disabled = true;
      if (dialogEls.status) dialogEls.status.textContent = 'This set is catalogued but not released yet. Its item list below is preserved from the server packs.';
    } else if (state.apiOnline !== true) {
      btn.textContent = 'Equip';
      btn.disabled = true;
      if (dialogEls.status) dialogEls.status.textContent = state.apiOnline === null
        ? 'Checking the wardrobe connection…'
        : 'The wardrobe API isn’t connected yet, so equipping is paused here. Browsing and previews still work.';
    } else if (isEquipped) {
      btn.textContent = 'Unequip';
      if (dialogEls.status) dialogEls.status.textContent = 'This cosmetic is currently equipped on your account.';
    } else if (state.user && !entitles(item)) {
      btn.textContent = 'Locked';
      btn.classList.add('is-locked');
      if (dialogEls.status) dialogEls.status.textContent = `${CAT_AVAILABILITY[item.category]}. You don’t own this set yet — it isn’t granted by viewing it here.`;
    } else if (!state.user) {
      btn.textContent = 'Equip';
      if (dialogEls.status) dialogEls.status.textContent = 'Link your account above to equip this cosmetic from the website.';
    } else {
      btn.textContent = 'Equip';
      if (dialogEls.status) dialogEls.status.textContent = 'Equipping saves this cosmetic to your website wardrobe — it previews on your character here.';
    }
  }

  function openDialog(id) {
    const item = byId.get(id);
    if (!item || !dialog) return;
    dialogItem = item;
    if (dialogEls.img) {
      if (item.img) {
        dialogEls.img.src = item.img;
        dialogEls.img.alt = item.alt || item.title;
        dialogEls.img.classList.toggle('cosmetic-texture-art', Boolean(item.texturePreview));
        dialogEls.img.hidden = false;
        if (dialogEls.noArt) dialogEls.noArt.hidden = true;
      } else {
        dialogEls.img.hidden = true;
        if (dialogEls.noArt) dialogEls.noArt.hidden = false;
        if (dialogEls.noArtTitle) dialogEls.noArtTitle.textContent = item.title;
      }
    }
    if (dialogEls.chip) {
      dialogEls.chip.textContent = CAT_LABEL[item.category] || item.category;
      dialogEls.chip.className = `cosmetic-cat-chip cosmetic-cat-${item.category}`;
    }
    if (dialogEls.kicker) {
      dialogEls.kicker.textContent = `${(CAT_LABEL[item.category] || '').toUpperCase()}${item.count ? ` / ${item.count} ITEMS` : ' / 26.3 PACK'}`;
    }
    if (dialogEls.title) dialogEls.title.textContent = item.title;
    if (dialogEls.availability) dialogEls.availability.textContent = CAT_AVAILABILITY[item.category] || '';
    if (dialogEls.desc) dialogEls.desc.textContent = item.desc || '';
    if (dialogEls.badges) {
      dialogEls.badges.innerHTML = '';
      (item.badges || []).forEach((badge) => {
        const span = document.createElement('span');
        span.textContent = badge;
        dialogEls.badges.append(span);
      });
    }
    if (dialogEls.metaCategory) dialogEls.metaCategory.textContent = CAT_LABEL[item.category] || item.category;
    if (dialogEls.metaAvailability) dialogEls.metaAvailability.textContent = CAT_AVAILABILITY[item.category] || '—';
    if (dialogEls.metaSource) dialogEls.metaSource.textContent = item.sourceNote || '—';
    if (dialogEls.artSource) {
      if (item.artSource) {
        dialogEls.artSource.href = item.artSource;
        dialogEls.artSource.hidden = false;
      } else {
        dialogEls.artSource.hidden = true;
      }
    }
    if (dialogEls.contents) {
      dialogEls.contents.innerHTML = '';
      if (item.groups && item.groups.length) {
        const wrap = document.createElement('div');
        wrap.className = 'cosmetic-groups';
        item.groups.forEach((group) => {
          const section = document.createElement('section');
          const h = document.createElement('h4');
          h.textContent = `${group.title} `;
          const count = document.createElement('span');
          count.textContent = String(group.items.length);
          h.append(count);
          const ul = document.createElement('ul');
          group.items.forEach((name) => {
            const li = document.createElement('li');
            li.textContent = name;
            ul.append(li);
          });
          section.append(h, ul);
          wrap.append(section);
        });
        dialogEls.contents.append(wrap);
      } else {
        const p = document.createElement('p');
        p.className = 'dialog-contents-empty';
        p.textContent = 'The full item list for this 26.3 set is being catalogued — the server pack already contains its models and textures.';
        dialogEls.contents.append(p);
      }
    }
    renderDialogEquip();
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
    // Let the 3D viewer (module) preview this cosmetic on the character.
    // Stored too: on deep-link loads the module may register its listener
    // after this first dispatch, so it also checks this flag on startup.
    window.__diceCurrentCosmeticId = item.id;
    window.dispatchEvent(new CustomEvent('dice:cosmetic-open', { detail: { id: item.id } }));
  }

  document.addEventListener('click', (event) => {
    const opener = event.target.closest('[data-open-cosmetic]');
    if (opener) openDialog(opener.getAttribute('data-open-cosmetic'));
  });
  // Clicking a card's artwork also opens its detail view (mouse convenience;
  // the "View details" button remains the keyboard path).
  document.addEventListener('click', (event) => {
    if (event.target.closest('a, button, summary, details, input')) return;
    const figure = event.target.closest('.cosmetic-card .cosmetic-art');
    if (!figure) return;
    const card = figure.closest('.cosmetic-card');
    if (card && card.id) openDialog(card.id);
  });
  $('#dialog-close')?.addEventListener('click', () => dialog?.close());
  dialog?.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialogEls.equip?.addEventListener('click', async () => {
    if (!dialogItem) return;
    const isEquipped = state.user && state.user.equippedCosmetic === dialogItem.id;
    const ok = await setEquipped(isEquipped ? null : dialogItem.id);
    if (ok) renderDialogEquip();
  });
  // refreshEquipUI() re-renders the open dialog via renderDialogEquip().

  // Deep link: /cosmetics#set-starlight (or ?cosmetic=) opens that set.
  function openFromHash() {
    const hash = (window.location.hash || '').replace('#', '');
    const params = new URLSearchParams(window.location.search);
    const id = params.get('cosmetic') || hash;
    if (id && byId.has(id)) openDialog(id);
  }
  window.addEventListener('hashchange', openFromHash);

  /* ------------------------------------------------------------------ */
  /* Skin studio                                                         */
  /* ------------------------------------------------------------------ */
  const skinInput = $('#skin-input');
  const skinDrop = $('#skin-drop');
  const skinFile = $('#skin-file');
  const skinCanvas = $('#skin-canvas');
  const skinFlat = $('#skin-flat');
  const skinEmpty = $('#skin-preview-empty');
  const skinFeedback = $('#skin-feedback');
  const skinApply = $('#skin-apply');
  const skinReplace = $('#skin-replace');
  const flatToggle = $('#skin-flat-toggle');

  let skinImage = null;      // HTMLImageElement of the chosen/uploaded skin
  let skinFileData = null;   // { name, size, dataUrl } for uploads awaiting apply
  let skinView = 'front';
  let flatMode = false;
  // Steve (classic, 4-wide arms) vs Alex (slim, 3-wide arms). The 2D preview
  // must honor this too — previously the selector only reached the 3D viewer,
  // so switching models in the default 2D preview appeared to do nothing.
  const skinModelSelect = $('#skin-model-select');
  let skinModel = skinModelSelect && skinModelSelect.value === 'slim' ? 'slim' : 'classic';
  skinModelSelect?.addEventListener('change', () => {
    skinModel = skinModelSelect.value === 'slim' ? 'slim' : 'classic';
    drawSkinPreview();
  });

  function skinFeedbackMsg(message, ok = true) {
    if (skinFeedback) {
      skinFeedback.textContent = message;
      skinFeedback.classList.toggle('is-error', !ok);
    }
  }

  // Apply is only usable with a chosen skin AND a confirmed API connection;
  // previewing (selection, views, flat texture) always works offline.
  function syncSkinApplyState() {
    if (skinApply) skinApply.disabled = state.apiOnline === false || !skinFileData;
    if (flatToggle) flatToggle.disabled = !skinImage;
  }

  // Standard 64x64 skin UV regions (classic layout), scaled for HD skins.
  const UV = {
    head: { right: [0, 8, 8, 8], front: [8, 8, 8, 8], left: [16, 8, 8, 8], back: [24, 8, 8, 8] },
    hat: { right: [32, 8, 8, 8], front: [40, 8, 8, 8], left: [48, 8, 8, 8], back: [56, 8, 8, 8] },
    torso: { right: [16, 20, 4, 12], front: [20, 20, 8, 12], left: [28, 20, 4, 12], back: [32, 20, 8, 12] },
    armR: { right: [40, 20, 4, 12], front: [44, 20, 4, 12], left: [48, 20, 4, 12], back: [52, 20, 4, 12] },
    armL: { right: [44, 52, 4, 12], front: [48, 52, 4, 12], left: [52, 52, 4, 12], back: [56, 52, 4, 12] }, // top/bottom: [36,48]/[40,48]
    legR: { right: [4, 20, 4, 12], front: [8, 20, 4, 12], left: [12, 20, 4, 12], back: [16, 20, 4, 12] },
    legL: { right: [20, 52, 4, 12], front: [24, 52, 4, 12], left: [28, 52, 4, 12], back: [32, 52, 4, 12] },
  };

  function drawPart(ctx, img, region, dx, dy, dw, dh, scale) {
    const [sx, sy, sw, sh] = region;
    try {
      ctx.drawImage(img, sx * scale, sy * scale, sw * scale, sh * scale, dx, dy, dw, dh);
    } catch (e) { /* region outside a legacy skin — skip */ }
  }

  function drawSkinPreview() {
    if (!skinCanvas || !skinImage) return;
    const ctx = skinCanvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, skinCanvas.width, skinCanvas.height);
    const scale = skinImage.naturalWidth / 64;
    const U = 14; // canvas pixels per skin pixel (x)
    const slim = skinModel === 'slim';
    const armW = slim ? 3 : 4;
    const totalW = slim ? 14 : 16; // arm + torso + arm, in skin pixels
    const ox = (skinCanvas.width - totalW * U) / 2;
    const oy = 36;
    // Slim (Alex) arm UV regions are 3px wide at the same layout offsets.
    const armRegion = (base, f) => (slim ? [base[f][0], base[f][1], 3, base[f][3]] : base[f]);
    // Mirrored left arm (see detectMirrorLeftArm): sample the right arm's
    // regions, horizontally flipped. Outer faces swap sides under mirroring.
    const armLRegion = (f) => {
      if (!mirrorLeftArm) return armRegion(UV.armL, f);
      const srcMap = { front: 'front', back: 'back', left: 'right', right: 'left' };
      return armRegion(UV.armR, srcMap[f] || f);
    };
    const drawArmL = (f, dx, dy, dw, dh) => {
      const r = armLRegion(f);
      if (!mirrorLeftArm) { drawPart(ctx, skinImage, r, dx, dy, dw, dh, scale); return; }
      ctx.save();
      ctx.translate(dx + dw, dy);
      ctx.scale(-1, 1);
      try { ctx.drawImage(skinImage, r[0] * scale, r[1] * scale, r[2] * scale, r[3] * scale, 0, 0, dw, dh); } catch (e) { /* skip */ }
      ctx.restore();
    };

    const face = skinView === 'back' ? 'back' : skinView;
    const isSide = skinView === 'left' || skinView === 'right';
    const sideFace = skinView === 'left' ? 'left' : 'right';

    if (!isSide) {
      const f = face;
      const torsoX = ox + armW * U;
      // legs
      drawPart(ctx, skinImage, UV.legR[f], torsoX, oy + 20 * U, 4 * U, 12 * U, scale);
      drawPart(ctx, skinImage, UV.legL[f], torsoX + 4 * U, oy + 20 * U, 4 * U, 12 * U, scale);
      // torso
      drawPart(ctx, skinImage, UV.torso[f], torsoX, oy + 8 * U, 8 * U, 12 * U, scale);
      // arms (outer edges aligned with the torso block)
      drawPart(ctx, skinImage, armRegion(UV.armR, f), ox, oy + 8 * U, armW * U, 12 * U, scale);
      drawArmL(f, ox + (totalW - armW) * U, oy + 8 * U, armW * U, 12 * U);
      // head + hat
      drawPart(ctx, skinImage, UV.head[f], torsoX, oy + 0 * U, 8 * U, 8 * U, scale);
      drawPart(ctx, skinImage, UV.hat[f], torsoX, oy + 0 * U, 8 * U, 8 * U, scale);
    } else {
      const f = sideFace;
      const torsoX = ox + (slim ? 5 : 6) * U;
      const nearLeg = f === 'left' ? UV.legL : UV.legR;
      // profile: near leg/arm in front, torso side behind them
      drawPart(ctx, skinImage, nearLeg[f], torsoX, oy + 20 * U, 4 * U, 12 * U, scale);
      drawPart(ctx, skinImage, UV.torso[f], torsoX, oy + 8 * U, 4 * U, 12 * U, scale);
      if (f === 'left') drawArmL(f, torsoX, oy + 8 * U, armW * U, 12 * U);
      else drawPart(ctx, skinImage, armRegion(UV.armR, f), torsoX, oy + 8 * U, armW * U, 12 * U, scale);
      drawPart(ctx, skinImage, UV.head[f], torsoX + (slim ? -2 : -2) * U, oy + 0 * U, 8 * U, 8 * U, scale);
      drawPart(ctx, skinImage, UV.hat[f], torsoX + (slim ? -2 : -2) * U, oy + 0 * U, 8 * U, 8 * U, scale);
    }
    ctx.shadowColor = 'rgba(0,0,0,.35)';
  }

  function setSkinView(view) {
    skinView = view;
    $$('[data-skin-view]').forEach((button) => {
      const selected = button.getAttribute('data-skin-view') === view;
      button.setAttribute('aria-pressed', String(selected));
      button.classList.toggle('is-active', selected);
    });
    drawSkinPreview();
  }
  $$('[data-skin-view]').forEach((button) => {
    button.addEventListener('click', () => setSkinView(button.getAttribute('data-skin-view')));
  });

  // Drag to spin (snaps to the four faces).
  (() => {
    if (!skinCanvas) return;
    let dragging = false;
    let startX = 0;
    const order = ['front', 'right', 'back', 'left'];
    skinCanvas.addEventListener('pointerdown', (event) => {
      dragging = true; startX = event.clientX;
      skinCanvas.setPointerCapture(event.pointerId);
    });
    skinCanvas.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      const dx = event.clientX - startX;
      if (Math.abs(dx) < 42) return;
      const step = dx > 0 ? 1 : -1;
      const next = order[(order.indexOf(skinView) + step + 4) % 4];
      setSkinView(next);
      startX = event.clientX;
    });
    ['pointerup', 'pointercancel'].forEach((type) => {
      skinCanvas.addEventListener(type, () => { dragging = false; });
    });
  })();

  flatToggle?.addEventListener('click', () => {
    if (!skinImage) {
      showToast('Choose a skin first to preview it.', false);
      return;
    }
    flatMode = !flatMode;
    flatToggle.setAttribute('aria-pressed', String(flatMode));
    flatToggle.textContent = flatMode ? 'View character' : 'View flat texture';
    if (skinFlat) skinFlat.hidden = !flatMode;
    if (skinCanvas) skinCanvas.hidden = flatMode;
  });

  // Some skins leave the left arm (or leg) blank, expecting mirroring
  // (legacy 64x32-style exports). Detect an essentially-empty left-arm
  // front region next to a painted right arm, and mirror the right arm
  // onto the left in previews instead of showing an invisible arm.
  let mirrorLeftArm = false;
  function detectMirrorLeftArm(img) {
    try {
      const s = (img.naturalWidth || 64) / 64;
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0);
      const coverage = (x, y, w, h) => {
        const data = g.getImageData(Math.round(x * s), Math.round(y * s), Math.round(w * s), Math.round(h * s)).data;
        let opaque = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i] > 10) opaque++;
        return opaque / (data.length / 4);
      };
      const leftFront = coverage(48, 52, 4, 12);
      const rightFront = coverage(44, 20, 4, 12);
      return leftFront < 0.1 && rightFront > 0.5;
    } catch (e) { return false; }
  }

  function setSkinImage(img, label, dataUrl) {
    skinImage = img;
    mirrorLeftArm = detectMirrorLeftArm(img);
    skinFileData = dataUrl ? { name: label, dataUrl } : null;
    if (skinFile) skinFile.textContent = label;
    if (skinEmpty) skinEmpty.hidden = true;
    if (skinCanvas) skinCanvas.hidden = flatMode;
    if (skinFlat && !flatMode) skinFlat.hidden = true;
    if (skinFlat) skinFlat.src = img.src;
    setSkinView('front');
    syncSkinApplyState();
    // Let the 3D viewer (module) wear this skin locally (preview only —
    // applying still goes through the wardrobe API in the handler below).
    window.dispatchEvent(new CustomEvent('dice:skin-image', { detail: { image: img, mirrorLeftArm } }));
  }

  function validateAndLoad(file) {
    skinFeedbackMsg('');
    if (!file) return;
    if (file.type !== 'image/png' && !/\.png$/i.test(file.name)) {
      skinFeedbackMsg('That file isn’t a PNG. Minecraft skins must be PNG images.', false);
      showToast('Skin must be a PNG file.', false);
      return;
    }
    if (file.size > 512 * 1024) {
      skinFeedbackMsg('That file is over 512 KB. Export a standard skin PNG and try again.', false);
      showToast('Skin file is too large (max 512 KB).', false);
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      const ok = (w === 64 && h === 64) || (w === 128 && h === 128);
      if (!ok) {
        skinFeedbackMsg(`That image is ${w}×${h}. Use a 64×64 (or 128×128 HD) Minecraft skin PNG.`, false);
        showToast('Invalid skin size — use 64×64 or 128×128.', false);
        URL.revokeObjectURL(url);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        setSkinImage(img, `${file.name} · ${w}×${h}`, String(reader.result));
        skinFeedbackMsg(state.apiOnline === false
          ? 'Preview ready. Applying needs the wardrobe API — it isn’t connected yet, so “Apply skin” stays disabled.'
          : 'Preview ready. Hit “Apply skin” to save it to your linked account.');
      };
      reader.readAsDataURL(file);
    };
    img.onerror = () => {
      skinFeedbackMsg('Couldn’t read that file as an image. Try exporting the skin again.', false);
      showToast('Could not read that image.', false);
      URL.revokeObjectURL(url);
    };
    img.src = url;
  }

  skinDrop?.addEventListener('click', () => skinInput?.click());
  skinDrop?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); skinInput?.click(); }
  });
  ['dragenter', 'dragover'].forEach((type) => skinDrop?.addEventListener(type, (event) => {
    event.preventDefault();
    skinDrop.classList.add('is-dragging');
  }));
  ['dragleave', 'drop'].forEach((type) => skinDrop?.addEventListener(type, (event) => {
    event.preventDefault();
    skinDrop.classList.remove('is-dragging');
  }));
  skinDrop?.addEventListener('drop', (event) => {
    const file = event.dataTransfer?.files?.[0];
    validateAndLoad(file);
  });
  skinInput?.addEventListener('change', () => validateAndLoad(skinInput.files?.[0]));
  skinReplace?.addEventListener('click', () => {
    skinFileData = null;
    syncSkinApplyState();
    skinInput?.click();
  });

  skinApply?.addEventListener('click', async () => {
    if (!skinFileData) {
      skinFeedbackMsg('Choose a skin first, preview it, then apply.', false);
      skinInput?.click();
      return;
    }
    if (state.apiOnline === false) {
      skinFeedbackMsg('The wardrobe API isn’t connected yet, so skins can’t be applied from the website right now. Your preview above still works.', false);
      showToast('Skin uploads need the wardrobe API — not connected yet.', false);
      return;
    }
    if (!state.user) {
      skinFeedbackMsg('Link your Minecraft account above first, then apply your skin.', false);
      $('#wardrobe')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      showToast('Link your account before applying a skin.', false);
      return;
    }
    const base64 = skinFileData.dataUrl.split(',')[1] || '';
    try {
      await apiFetch('/api/me/skin', { method: 'POST', body: { imageBase64: base64 } });
      state.user.hasSkin = true;
      setWardrobePanel();
      skinFeedbackMsg('Skin saved to your wardrobe. It’ll appear on your character preview whenever you visit.');
      showToast('Skin applied to your account');
    } catch (error) {
      skinFeedbackMsg(error.message || 'Upload failed. Try again.', false);
      showToast(error.message || 'Skin upload failed.', false);
    }
  });

  async function refreshSkinStatus() {
    if (state.apiOnline !== true || !state.user || !state.user.hasSkin) return;
    try {
      const blob = await (await fetch(apiUrl('/api/me/skin'), { credentials: 'include' })).blob();
      if (!blob.size) return;
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        setSkinImage(img, 'Your uploaded skin (saved on your account)');
        skinFileData = null;
        URL.revokeObjectURL(url);
      };
      img.src = url;
    } catch (e) { /* offline skin preview is optional */ }
  }

  /* Initial paint before the API probe resolves. */
  applyFilters();
  setWardrobePanel();
  openFromHash();

  // (Dialog stays in sync through refreshEquipUI -> renderDialogEquip below.)
})();
