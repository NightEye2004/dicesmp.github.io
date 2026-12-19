(() => {
  'use strict';

  /* Cosmetics catalogue: category/type/search filters, detail dialog,
     in-memory wardrobe preview and the browser-only skin upload. */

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
    free: 'Free for everyone',
    premium: 'Premium set',
    vip: 'VIP Premium set',
    limited: 'Limited Edition set',
    unreleased: 'Unreleased - preview only'
  };

  const normalize = (value) => (value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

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
  /* Wardrobe (in memory only - never persisted)                          */
  /* ------------------------------------------------------------------ */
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

  let wardrobe = {}; // slot -> item key
  function setWardrobe(next) {
    wardrobe = next || {};
    window.dispatchEvent(new CustomEvent('dice:wardrobe-change', { detail: { wardrobe: { ...wardrobe } } }));
  }
  let dialogItem = null; // cosmetic currently shown in the detail dialog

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
  /* Equip / unequip (local preview only)                                 */
  /* ------------------------------------------------------------------ */

  // A set can contain many weapons but only one item per slot can be worn.
  // Pack equip uses one deterministic representative per slot.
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
    return primaryPackItems(setId).filter((i) => wardrobe[i.slot] === i.key).length;
  }

  function refreshEquipUI() {
    $$('[data-equip]').forEach((button) => {
      const id = button.getAttribute('data-equip');
      const pack = byId.get(id);
      if (!pack) return;
      const items = primaryPackItems(id);
      const done = items.length > 0 && packItemsEquippedCount(id) === items.length;
      const some = (PACK_ITEMS.get(id) || []).some((i) => wardrobe[i.slot] === i.key);
      button.classList.toggle('is-equipped', done);
      button.classList.remove('is-locked');
      if (!items.length) {
        button.textContent = 'No 3D items';
        button.disabled = true;
        button.title = 'This set has no equippable 3D items yet.';
      } else if (done) {
        button.textContent = 'Equipped ✓';
        button.disabled = false;
        button.title = 'Click to unequip this pack’s items';
      } else {
        button.textContent = 'Equip pack';
        button.disabled = false;
        button.title = '';
      }
      const card = button.closest('.cosmetic-card');
      const badge = card ? $('[data-equipped-badge]', card) : null;
      if (badge) badge.hidden = !some;
    });

    $$('[data-item-equip]').forEach((button) => {
      const key = button.getAttribute('data-item-equip');
      const item = ITEM_BY_KEY.get(key);
      if (!item) return;
      const equipped = wardrobe[item.slot] === key;
      button.classList.toggle('is-equipped', equipped);
      button.textContent = equipped ? 'Unequip' : 'Equip';
      button.disabled = false;
      button.title = '';
    });

    const slots = $('#wardrobe-slots');
    if (slots) {
      slots.innerHTML = '';
      Object.entries(wardrobe).forEach(([slot, key]) => {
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
    if (clearBtn) clearBtn.hidden = Object.keys(wardrobe).length === 0;

    renderDialogEquip();
  }

  function equipItem(key) {
    const item = ITEM_BY_KEY.get(key);
    if (!item) return false;
    const previousKey = wardrobe[item.slot];
    if (previousKey === key) return true;
    setWardrobe({ ...wardrobe, [item.slot]: key });
    const previous = ITEM_BY_KEY.get(previousKey);
    showToast(previous ? `Replaced ${previous.label} with ${item.label}` : `Equipped ${item.label}`);
    refreshEquipUI();
    return true;
  }

  function unequipSlot(slot) {
    if (!(slot in wardrobe)) return false;
    const next = { ...wardrobe };
    delete next[slot];
    setWardrobe(next);
    showToast(`${SLOT_LABELS[slot] || slot} cleared`);
    refreshEquipUI();
    return true;
  }

  function equipPack(setId) {
    const pack = byId.get(setId);
    const targets = primaryPackItems(setId);
    if (!targets.length) { showToast('This set has no equippable 3D items yet.', false); return false; }
    const next = { ...wardrobe };
    targets.forEach((item) => { next[item.slot] = item.key; });
    setWardrobe(next);
    showToast(`Equipped ${targets.length} item${targets.length === 1 ? '' : 's'} from ${pack ? pack.title : setId}`);
    refreshEquipUI();
    return true;
  }

  function unequipPackItems(setId) {
    const next = { ...wardrobe };
    let changed = false;
    (PACK_ITEMS.get(setId) || []).forEach((item) => {
      if (next[item.slot] === item.key) { delete next[item.slot]; changed = true; }
    });
    if (changed) setWardrobe(next);
    showToast(changed ? 'Pack items unequipped' : 'No items from this pack are equipped');
    refreshEquipUI();
    return changed;
  }

  function unequipAll() {
    if (!Object.keys(wardrobe).length) return;
    setWardrobe({});
    showToast('Wardrobe cleared');
    refreshEquipUI();
  }

  document.addEventListener('click', (event) => {
    const itemButton = event.target.closest('[data-item-equip]');
    if (itemButton && !itemButton.disabled) {
      const key = itemButton.getAttribute('data-item-equip');
      const item = ITEM_BY_KEY.get(key);
      if (item) {
        if (wardrobe[item.slot] === key) unequipSlot(item.slot);
        else equipItem(key);
      }
      return;
    }
    const slotButton = event.target.closest('[data-unequip-slot]');
    if (slotButton) {
      unequipSlot(slotButton.getAttribute('data-unequip-slot'));
      return;
    }
    const equipButton = event.target.closest('[data-equip]');
    if (equipButton && !equipButton.disabled) {
      const id = equipButton.getAttribute('data-equip');
      const items = primaryPackItems(id);
      const allDone = items.length > 0 && items.every((i) => wardrobe[i.slot] === i.key);
      if (allDone) unequipPackItems(id);
      else equipPack(id);
    }
  });

  $('#wardrobe-clear')?.addEventListener('click', () => unequipAll());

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
    const equippedCount = packItems.filter((i) => wardrobe[i.slot] === i.key).length;
    const allEquipped = packItems.length > 0 && equippedCount === packItems.length;
    const anyEquipped = (PACK_ITEMS.get(item.id) || []).some((i) => wardrobe[i.slot] === i.key);
    const btn = dialogEls.equip;
    btn.disabled = false;
    btn.classList.remove('is-locked');
    if (dialogEls.equippedBadge) dialogEls.equippedBadge.hidden = !anyEquipped;
    if (!packItems.length) {
      btn.textContent = 'No 3D items';
      btn.disabled = true;
      btn.title = '';
      if (dialogEls.status) dialogEls.status.textContent = 'This set has no equippable 3D items yet - showing catalogue artwork only.';
    } else if (allEquipped) {
      btn.textContent = 'Equipped ✓';
      btn.title = 'Click to unequip this pack’s items';
      if (dialogEls.status) dialogEls.status.textContent = 'All equippable items of this set are in your preview.';
    } else {
      btn.textContent = 'Equip pack';
      btn.title = '';
      if (dialogEls.status) {
        dialogEls.status.textContent = equippedCount > 0
          ? `${equippedCount} of ${packItems.length} items already equipped. Pick individual items below, or apply the whole set here.`
          : 'Equip individual items below, or apply the whole set here.';
      }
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
        p2.textContent = 'The full item list for this 26.3 set is being catalogued - the server pack already contains its models and textures.';
        dialogEls.contents.append(p2);
      }
    }
    refreshEquipUI();
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
    // Let the 3D viewer (module) know which cosmetic is open. Stored too: on
    // deep-link loads the module may register its listener after this first
    // dispatch, so it can also check this flag on startup.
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
  dialogEls.equip?.addEventListener('click', () => {
    if (!dialogItem) return;
    const packItems = primaryPackItems(dialogItem.id);
    const allEquipped = packItems.length > 0 && packItems.every((i) => wardrobe[i.slot] === i.key);
    if (allEquipped) unequipPackItems(dialogItem.id);
    else equipPack(dialogItem.id);
  });

  // Deep link: /cosmetics#set-starlight (or ?cosmetic=) opens that set.
  function openFromHash() {
    const hash = (window.location.hash || '').replace('#', '');
    const params = new URLSearchParams(window.location.search);
    const id = params.get('cosmetic') || hash;
    if (id && byId.has(id)) openDialog(id);
  }
  window.addEventListener('hashchange', openFromHash);

  /* ------------------------------------------------------------------ */
  /* Skin preview (browser only - never uploaded)                        */
  /* ------------------------------------------------------------------ */
  const skinInput = $('#skin-input');
  const skinDrop = $('#skin-drop');
  const skinFile = $('#skin-file');
  const skinFeedback = $('#skin-feedback');

  let mirrorLeftArm = false;
  let skinObjectUrl = null;

  function skinFeedbackMsg(message, ok = true) {
    if (skinFeedback) {
      skinFeedback.textContent = message;
      skinFeedback.classList.toggle('is-error', !ok);
    }
  }

  // Some skins leave the left arm blank, expecting mirroring (legacy
  // 64x32-style exports). Detect an essentially-empty left-arm front region
  // next to a painted right arm and tell the 3D viewer to mirror it.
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
      const leftFront = coverage(36, 52, 4, 12);
      const rightFront = coverage(44, 20, 4, 12);
      return leftFront < 0.1 && rightFront > 0.5;
    } catch (e) { return false; }
  }

  function setSkinImage(img) {
    mirrorLeftArm = detectMirrorLeftArm(img);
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
    if (skinObjectUrl) URL.revokeObjectURL(skinObjectUrl);
    const url = URL.createObjectURL(file);
    skinObjectUrl = url;
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      if (!((w === 64 && h === 64) || (w === 128 && h === 128))) {
        skinFeedbackMsg(`That image is ${w}×${h}. Use a 64×64 (or 128×128 HD) Minecraft skin PNG.`, false);
        showToast('Invalid skin size - use 64×64 or 128×128.', false);
        return;
      }
      setSkinImage(img);
      if (skinFile) skinFile.textContent = `${file.name} · ${w}×${h}`;
      skinFeedbackMsg('Skin loaded into the preview. Nothing is uploaded - it stays in this browser.');
    };
    img.onerror = () => {
      skinFeedbackMsg('Couldn’t read that file as an image. Try exporting the skin again.', false);
      showToast('Could not read that image.', false);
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
    validateAndLoad(event.dataTransfer?.files?.[0]);
  });
  skinInput?.addEventListener('change', () => {
    const file = skinInput.files?.[0];
    validateAndLoad(file);
    skinInput.value = '';
  });

  applyFilters();
  refreshEquipUI();
  openFromHash();
})();
