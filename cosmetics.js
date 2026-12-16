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
    user: null,      // { username, equippedCosmetic, wardrobe, entitlements, hasSkin }
    wardrobe: {},    // slot -> itemKey (item-level equipment, website-only)
  };

  const SLOT_LABELS = {
    head: 'Head', chest: 'Chest', legs: 'Legs', feet: 'Feet',
    back: 'Back', mainhand: 'Main hand', offhand: 'Off hand', balloon: 'Balloon',
  };
  const ITEM_BY_KEY = new Map();
  const PACK_ITEMS = new Map();
  COSMETICS.forEach((cosmetic) => {
    const list = cosmetic.items || [];
    PACK_ITEMS.set(cosmetic.id, list);
    list.forEach((item) => ITEM_BY_KEY.set(item.key, { ...item, setId: cosmetic.id, category: cosmetic.category }));
  });

  function setWardrobe(wardrobe) {
    state.wardrobe = wardrobe || {};
    window.dispatchEvent(new CustomEvent('dice:wardrobe-change', { detail: { wardrobe: state.wardrobe } }));
  }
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
        err.data = data;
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

  // A set can contain many weapons but only one item per slot can be worn.
  // Pack equip uses one deterministic representative per slot; keep this in
  // sync with packTargets() in worker/src/index.js.
  function primaryPackItems(setId) {
    const items = PACK_ITEMS.get(setId) || [];
    const pick = (slot, preferredStem) => {
      const inSlot = items.filter((i) => i.slot === slot);
      if (!inSlot.length) return null;
      if (preferredStem) {
        const hit = inSlot.find((i) => i.key.split(':')[1] === preferredStem);
        if (hit) return hit;
      }
      return inSlot[0];
    };
    const preferred = { back: 'wings', mainhand: 'sword', offhand: 'shield' };
    return ['back', 'head', 'mainhand', 'offhand', 'balloon']
      .map((slot) => pick(slot, preferred[slot]))
      .filter(Boolean);
  }

  function packItemsEquippedCount(setId) {
    return primaryPackItems(setId).filter((i) => state.wardrobe[i.slot] === i.key).length;
  }

  function refreshEquipUI() {
    $$('[data-equip]').forEach((button) => {
      const id = button.getAttribute('data-equip');
      const pack = byId.get(id);
      if (!pack) return;
      const items = primaryPackItems(id);
      const done = items.length > 0 && packItemsEquippedCount(id) === items.length;
      const some = (PACK_ITEMS.get(id) || []).some((i) => state.wardrobe[i.slot] === i.key);
      button.classList.toggle('is-equipped', done);
      button.classList.remove('is-locked');
      if (pack.category === 'unreleased') {
        button.textContent = 'Unreleased';
        button.disabled = true;
        button.title = 'This set is not released for equipping yet.';
      } else if (state.apiOnline !== true) {
        button.textContent = 'Equip pack';
        button.disabled = true;
        button.title = state.apiOnline === null
          ? 'Checking the wardrobe connection…'
          : 'The wardrobe API is not connected yet — browsing and previews still work.';
      } else if (done) {
        button.textContent = 'Equipped ✓';
        button.disabled = false;
        button.title = 'Click to unequip this pack’s items';
      } else if (state.user && !entitles(pack)) {
        button.textContent = 'Locked';
        button.disabled = false;
        button.title = `${CAT_AVAILABILITY[pack.category]} on your account.`;
        button.classList.add('is-locked');
      } else {
        button.textContent = items.length ? (some ? 'Equip pack (partial)' : 'Equip pack') : 'No 3D items';
        button.disabled = !items.length;
        button.title = items.length ? '' : 'This set has no equippable 3D items yet.';
      }
      const card = button.closest('.cosmetic-card');
      const badge = card ? $('[data-equipped-badge]', card) : null;
      if (badge) badge.hidden = !some;
    });

    $$('[data-item-equip]').forEach((button) => {
      const key = button.getAttribute('data-item-equip');
      const item = ITEM_BY_KEY.get(key);
      if (!item) return;
      const pack = byId.get(item.setId);
      const equipped = state.wardrobe[item.slot] === key;
      button.classList.toggle('is-equipped', equipped);
      button.classList.remove('is-locked');
      if (pack && pack.category === 'unreleased') {
        button.textContent = 'Unreleased'; button.disabled = true; button.title = 'Not released yet.';
      } else if (state.apiOnline !== true) {
        button.textContent = equipped ? 'Unequip' : 'Equip';
        button.disabled = true;
        button.title = state.apiOnline === null ? 'Checking the wardrobe connection…' : 'The wardrobe API is not connected yet.';
      } else if (equipped) {
        button.textContent = 'Unequip'; button.disabled = false; button.title = '';
      } else if (state.user && pack && !entitles(pack)) {
        button.textContent = 'Locked'; button.disabled = false;
        button.title = `${CAT_AVAILABILITY[pack.category]} on your account.`;
        button.classList.add('is-locked');
      } else {
        button.textContent = 'Equip'; button.disabled = false; button.title = '';
      }
    });

    const slots = $('#wardrobe-slots');
    if (slots) {
      slots.innerHTML = '';
      Object.entries(state.wardrobe).forEach(([slot, key]) => {
        const item = ITEM_BY_KEY.get(key);
        const li = document.createElement('li');
        const label = document.createElement('span');
        label.textContent = `${SLOT_LABELS[slot] || slot}: ${item ? item.label : key}`;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cosmetic-btn cosmetic-btn-view wardrobe-slot-remove';
        btn.textContent = 'Unequip';
        btn.setAttribute('data-unequip-slot', slot);
        li.append(label, btn);
        slots.append(li);
      });
    }
    const clearBtn = $('#wardrobe-clear');
    if (clearBtn) clearBtn.hidden = Object.keys(state.wardrobe).length === 0;

    if (wardrobeEquipped) {
      const n = Object.keys(state.wardrobe).length;
      if (n > 0) wardrobeEquipped.textContent = `${n} item${n === 1 ? '' : 's'} equipped`;
      else if (state.user && state.user.equippedCosmetic) wardrobeEquipped.textContent = titleOf(state.user.equippedCosmetic) || 'None';
      else wardrobeEquipped.textContent = 'None';
    }
    if (wardrobeEntitlements && state.user) {
      const ent = state.user.entitlements || {};
      const parts = ['Free: yes'];
      parts.push(`Premium: ${ent.premium ? 'yes' : 'no'}`);
      parts.push(`VIP Premium: ${ent.vip ? 'yes' : 'no'}`);
      parts.push(`Limited: ${(ent.limited || []).length ? (ent.limited || []).map(titleOf).filter(Boolean).join(', ') : 'none'}`);
      wardrobeEntitlements.textContent = parts.join(' · ');
    }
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
      setWardrobe(state.user.wardrobe || {});
    } catch (error) {
      // Session expired or was revoked: drop the previous account's wardrobe
      // so badges, slot list and 3D preview never show stale items.
      state.user = null;
      setWardrobe({});
    }
    setWardrobePanel();
  }

  function requireLinked() {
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
    return true;
  }

  async function wardrobePut(body) {
    const res = await apiFetch('/api/me/wardrobe', { method: 'PUT', body });
    setWardrobe(res.wardrobe || {});
    setWardrobePanel();
    return res;
  }

  // Equip one item. On slot conflict, asks before replacing — never silent.
  async function equipItem(key, { replace = false, quiet = false, expected } = {}) {
    const item = ITEM_BY_KEY.get(key);
    if (!item) return { ok: false };
    const pack = byId.get(item.setId);
    if (pack && !entitles(pack)) {
      if (!quiet) showToast(`Locked: ${CAT_AVAILABILITY[pack.category]} on your account.`, false);
      return { ok: false, locked: true };
    }
    try {
      await wardrobePut({
        itemKey: key,
        ...(replace ? { replace: true } : {}),
        ...(replace && expected !== undefined ? { expected } : {}),
      });
      if (!quiet) showToast(`Equipped ${item.label}`);
      return { ok: true };
    } catch (error) {
      if (error.status === 409 && error.data && error.data.currentItem) {
        // Resync with the server: local state may be stale (another tab).
        await refreshMe();
        const current = ITEM_BY_KEY.get(error.data.currentItem);
        if (!quiet && window.confirm(`${SLOT_LABELS[item.slot] || item.slot} already has “${current ? current.label : error.data.currentItem}” equipped. Replace it with “${item.label}”?`)) {
          // Send the item we just showed, so a concurrent change cannot be
          // silently overwritten: the server returns 409 instead.
          return equipItem(key, { replace: true, quiet, expected: error.data.currentItem });
        }
        return { ok: false, conflict: true };
      }
      if (!quiet) showToast(error.message || 'Could not save your cosmetic. Try again.', false);
      return { ok: false };
    }
  }

  async function unequipSlot(slot, expected, { quiet = false } = {}) {
    if (!requireLinked()) return false;
    try {
      await wardrobePut({
        slot,
        itemKey: null,
        ...(typeof expected === 'string' ? { expected } : {}),
      });
      if (!quiet) showToast(`${SLOT_LABELS[slot] || slot} cleared`);
      return true;
    } catch (error) {
      if (error.status === 409) await refreshMe();
      if (!quiet) showToast(error.message || 'Could not unequip. Try again.', false);
      return false;
    }
  }

  async function unequipAllItems() {
    if (!requireLinked()) return false;
    if (!window.confirm('Unequip every item in your website wardrobe?')) return false;
    try {
      await wardrobePut({ clear: true });
      showToast('Wardrobe cleared');
      return true;
    } catch (error) {
      showToast(error.message || 'Could not clear your wardrobe. Try again.', false);
      return false;
    }
  }

  async function equipPack(setId) {
    if (!requireLinked()) return false;
    const pack = byId.get(setId);
    const targets = primaryPackItems(setId);
    if (!targets.length) { showToast('This set has no equippable 3D items yet.', false); return false; }
    if (pack && !entitles(pack)) {
      showToast(`Locked: ${CAT_AVAILABILITY[pack.category]} on your account.`, false);
      return false;
    }
    const packName = pack ? pack.title : setId;
    const apply = async (replace, expected) => {
      await wardrobePut({
        packId: setId,
        ...(replace ? { replace: true } : {}),
        ...(expected ? { expected } : {}),
      });
      showToast(`Equipped ${targets.length} item${targets.length === 1 ? '' : 's'} from ${packName}`);
      return true;
    };
    try {
      return await apply(false);
    } catch (error) {
      if (error.status === 409 && error.data && Array.isArray(error.data.conflicts) && error.data.conflicts.length) {
        // The server rejected the whole pack and changed nothing. Resync so
        // the confirmation lists the items that are actually equipped now.
        await refreshMe();
        const lines = error.data.conflicts.map((c) => {
          const from = ITEM_BY_KEY.get(c.currentItem);
          const to = ITEM_BY_KEY.get(c.itemKey);
          return `${SLOT_LABELS[c.slot] || c.slot}: ${from ? from.label : c.currentItem} → ${to ? to.label : c.itemKey}`;
        });
        if (window.confirm(`${packName} needs these occupied slots:\n\n${lines.join('\n')}\n\nReplace them and equip the whole set? Nothing has been changed yet.`)) {
          // Pin the replace to the items the player just saw. If another tab
          // changes one of them, the server returns 409 and writes nothing.
          const expected = {};
          error.data.conflicts.forEach((c) => { expected[c.slot] = c.currentItem; });
          try { return await apply(true, expected); }
          catch (retryError) {
            if (retryError.status === 409) await refreshMe();
            showToast(retryError.message || 'Could not equip the set. Nothing was changed.', false);
            return false;
          }
        }
        return false;
      }
      showToast(error.message || 'Could not equip the set. Nothing was changed.', false);
      return false;
    }
  }

  async function unequipPackItems(setId) {
    if (!requireLinked()) return false;
    const items = PACK_ITEMS.get(setId) || [];
    let changed = false;
    for (const item of items) {
      if (state.wardrobe[item.slot] === item.key) {
        const ok = await unequipSlot(item.slot, item.key, { quiet: true });
        if (!ok) {
          // Earlier slots were unequipped; refresh so the UI matches the
          // server, and say so instead of claiming nothing changed.
          await refreshMe();
          showToast(changed
            ? 'Some pack items could not be unequipped — your wardrobe was refreshed.'
            : 'Could not unequip the pack items. Your wardrobe was refreshed.', false);
          return false;
        }
        changed = true;
      }
    }
    showToast(changed ? 'Pack items unequipped' : 'No items from this pack are equipped');
    return changed;
  }

  document.addEventListener('click', (event) => {
    const itemButton = event.target.closest('[data-item-equip]');
    if (itemButton && !itemButton.disabled) {
      const key = itemButton.getAttribute('data-item-equip');
      const item = ITEM_BY_KEY.get(key);
      if (item) {
        if (state.wardrobe[item.slot] === key) unequipSlot(item.slot, key);
        else if (requireLinked()) equipItem(key);
      }
      return;
    }
    const slotButton = event.target.closest('[data-unequip-slot]');
    if (slotButton) {
      const slot = slotButton.getAttribute('data-unequip-slot');
      unequipSlot(slot, state.wardrobe[slot]);
      return;
    }
    const equipButton = event.target.closest('[data-equip]');
    if (equipButton && !equipButton.disabled) {
      const id = equipButton.getAttribute('data-equip');
      const items = primaryPackItems(id);
      const allDone = items.length > 0 && items.every((i) => state.wardrobe[i.slot] === i.key);
      if (allDone) unequipPackItems(id);
      else equipPack(id);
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
    setWardrobe({});
    setWardrobePanel();
    showToast('Signed out of the wardrobe.');
  });
  $('#wardrobe-clear')?.addEventListener('click', () => unequipAllItems());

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
    const packItems = primaryPackItems(item.id);
    const equippedCount = packItems.filter((i) => state.wardrobe[i.slot] === i.key).length;
    const allEquipped = packItems.length > 0 && equippedCount === packItems.length;
    const anyEquipped = (PACK_ITEMS.get(item.id) || []).some((i) => state.wardrobe[i.slot] === i.key);
    const btn = dialogEls.equip;
    btn.disabled = false;
    btn.classList.remove('is-locked');
    if (dialogEls.equippedBadge) dialogEls.equippedBadge.hidden = !anyEquipped;
    if (item.category === 'unreleased') {
      btn.textContent = 'Unreleased';
      btn.disabled = true;
      if (dialogEls.status) dialogEls.status.textContent = 'This set is catalogued but not released yet. Its item list below is preserved from the server packs.';
    } else if (!packItems.length) {
      btn.textContent = 'No 3D items';
      btn.disabled = true;
      if (dialogEls.status) dialogEls.status.textContent = 'This set has no equippable 3D items yet — showing catalogue artwork only.';
    } else if (state.apiOnline !== true) {
      btn.textContent = 'Equip pack';
      btn.disabled = true;
      if (dialogEls.status) dialogEls.status.textContent = state.apiOnline === null
        ? 'Checking the wardrobe connection…'
        : 'The wardrobe API isn’t connected yet, so equipping is paused here. Browsing and previews still work.';
    } else if (allEquipped) {
      btn.textContent = 'Unequip pack';
      if (dialogEls.status) dialogEls.status.textContent = 'All equippable items of this set are equipped in your website wardrobe.';
    } else if (state.user && !entitles(item)) {
      btn.textContent = 'Locked';
      btn.classList.add('is-locked');
      if (dialogEls.status) dialogEls.status.textContent = `${CAT_AVAILABILITY[item.category]}. You don’t own this set yet — it isn’t granted by viewing it here.`;
    } else if (!state.user) {
      btn.textContent = 'Equip pack';
      if (dialogEls.status) dialogEls.status.textContent = 'Link your account above to equip items from this set.';
    } else {
      btn.textContent = equippedCount > 0 ? `Equip pack (${equippedCount}/${packItems.length} equipped)` : 'Equip pack';
      if (dialogEls.status) dialogEls.status.textContent = 'Equip individual items below, or apply the whole set here. Saved to your website wardrobe — it previews on your character.';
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
      const registryItems = item.items || [];
      const byLabel = new Map();
      registryItems.forEach((reg) => {
        byLabel.set(reg.label, reg);
        (reg.aliases || []).forEach((alias) => {
          if (!byLabel.has(alias)) byLabel.set(alias, reg);
        });
      });
      const usedKeys = new Set();
      const makeRow = (name, reg) => {
        const li = document.createElement('li');
        li.className = 'cosmetic-item-row';
        const label = document.createElement('span');
        label.textContent = name;
        li.append(label);
        if (reg) {
          usedKeys.add(reg.key);
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'cosmetic-btn cosmetic-btn-view item-equip-btn';
          btn.setAttribute('data-item-equip', reg.key);
          btn.textContent = 'Equip';
          li.append(btn);
        } else {
          const tag = document.createElement('span');
          tag.className = 'item-unsupported';
          tag.textContent = 'No 3D model';
          li.append(tag);
        }
        return li;
      };
      const groups = item.groups || [];
      if (groups.length || registryItems.length) {
        const wrap = document.createElement('div');
        wrap.className = 'cosmetic-groups';
        groups.forEach((group) => {
          const section = document.createElement('section');
          const h = document.createElement('h4');
          h.textContent = `${group.title} `;
          const count = document.createElement('span');
          count.textContent = String(group.items.length);
          h.append(count);
          const ul = document.createElement('ul');
          group.items.forEach((name) => ul.append(makeRow(name, byLabel.get(name))));
          section.append(h, ul);
          wrap.append(section);
        });
        const remaining = registryItems.filter((i) => !usedKeys.has(i.key));
        if (remaining.length) {
          const section = document.createElement('section');
          const h = document.createElement('h4');
          h.textContent = 'Cosmetic items ';
          const count = document.createElement('span');
          count.textContent = String(remaining.length);
          h.append(count);
          const ul = document.createElement('ul');
          remaining.forEach((reg) => ul.append(makeRow(reg.label, reg)));
          section.append(h, ul);
          wrap.append(section);
        }
        dialogEls.contents.append(wrap);
      } else {
        const p2 = document.createElement('p');
        p2.className = 'dialog-contents-empty';
        p2.textContent = 'The full item list for this 26.3 set is being catalogued — the server pack already contains its models and textures.';
        dialogEls.contents.append(p2);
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
    const packItems = primaryPackItems(dialogItem.id);
    const allEquipped = packItems.length > 0 && packItems.every((i) => state.wardrobe[i.slot] === i.key);
    if (allEquipped) await unequipPackItems(dialogItem.id);
    else await equipPack(dialogItem.id);
    renderDialogEquip();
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
