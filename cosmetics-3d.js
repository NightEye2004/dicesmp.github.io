/* DiceSMP 3D cosmetics viewer (frontend-only, GitHub Pages safe).
 *
 * - Lazy-loads Three.js (vendored in vendor/) and converted Nexo models
 *   (viewer-assets/) only when a viewer is first shown.
 * - Character built from Minecraft skin UV regions (Steve/Alex + uploaded skin).
 * - Cosmetic models are real Server Nexo pack models, converted offline
 *   (see docs/wardrobe-integration.md); geometry/textures unmodified.
 * - Rendering pauses when hidden; cosmetic geometry/disposal on switch.
 */
import { createModelLoader, displayForSlot } from './renderer-adapter.js';
import { FIT_CONFIG, HEAD_BOX } from './fit-config.js';

(() => {
  'use strict';

  const BASE = new URL('./viewer-assets/', import.meta.url);
  const THREE_URL = new URL('./vendor/three.module.min.js', import.meta.url).href;

  // Model-loading backend. BMR is the default (it proved 610/610 items);
  // 'auto' falls back to legacy per item on any error. ?renderer=legacy|bmr
  // forces one backend for A/B comparison.
  const REQUESTED_BACKEND = new URLSearchParams(location.search).get('renderer');
  const RENDERER_BACKEND = REQUESTED_BACKEND === 'legacy' || REQUESTED_BACKEND === 'bmr' ? REQUESTED_BACKEND : 'auto';
  // Static Minecraft asset tree: a generated subset in production, the Nexo
  // dump in the integration harness (set with a <meta name="model-assets">).
  const MODEL_ASSET_ROOT = new URL(
    document.querySelector('meta[name="model-assets"]')?.getAttribute('content') || './mc-assets/',
    document.baseURI,
  ).href;
  let modelLoaderPromise = null;
  let activeModelLoader = null;
  function getModelLoader() {
    if (!modelLoaderPromise) {
      modelLoaderPromise = loadThree().then(() => createModelLoader({
        backend: RENDERER_BACKEND,
        assetRoot: MODEL_ASSET_ROOT,
        viewerAssetRoot: BASE.href,
        legacyBuilder: (entry) => buildCosmeticGroup(entry),
        animate: true,
      })).then((loader) => { activeModelLoader = loader; return loader; });
    }
    return modelLoaderPromise;
  }

  // Geometry/material disposal shared by every cosmetic lifecycle path. BMR
  // groups go through the adapter so their uncached textures are freed too;
  // legacy textures stay in textureCache and are disposed with the viewer.
  function disposeCosmeticGroup(group) {
    if (!group) return;
    if (activeModelLoader) { activeModelLoader.disposeItem(group); return; }
    group.removeFromParent();
    group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
    });
  }

  let THREE = null;
  let threePromise = null;
  let manifest = null;
  let manifestPromise = null;
  const textureCache = new Map(); // url -> THREE.Texture
  const armorTextureCache = new Map(); // url -> { texture, scale }

  function loadThree() {
    if (!threePromise) threePromise = import(THREE_URL);
    return threePromise;
  }

  const ITEM_INDEX = new Map(); // itemKey -> manifest item {key, slot, label, model}
  function loadManifest() {
    if (!manifestPromise) {
      manifestPromise = fetch(new URL('manifest.json', BASE).href)
        .then((r) => (r.ok ? r.json() : {}))
        .then((man) => {
          const sets = man.sets || {};
          for (const setEntry of Object.values(sets)) {
            for (const item of setEntry.items || []) ITEM_INDEX.set(item.key, item);
          }
          return man;
        })
        .catch(() => ({}));
    }
    return manifestPromise;
  }

  let wardrobeMap = {};
  function wardrobeList() {
    return Object.values(wardrobeMap).map((k) => ITEM_INDEX.get(k)).filter(Boolean);
  }

  /* ---------------- Minecraft model -> geometry ---------------- */

  // Corner layout per face viewed from outside: BL, BR, TR, TL.
  function faceCorners(dir, x1, y1, z1, x2, y2, z2) {
    switch (dir) {
      case 'south': return [[x1, y1, z2], [x2, y1, z2], [x2, y2, z2], [x1, y2, z2]];
      case 'north': return [[x2, y1, z1], [x1, y1, z1], [x1, y2, z1], [x2, y2, z1]];
      case 'east': return [[x2, y1, z2], [x2, y1, z1], [x2, y2, z1], [x2, y2, z2]];
      case 'west': return [[x1, y1, z1], [x1, y1, z2], [x1, y2, z2], [x1, y2, z1]];
      case 'up': return [[x1, y2, z2], [x2, y2, z2], [x2, y2, z1], [x1, y2, z1]];
      case 'down': return [[x1, y1, z1], [x2, y1, z1], [x2, y1, z2], [x1, y1, z2]];
      default: return null;
    }
  }
  const FACE_NORMALS = {
    south: [0, 0, 1], north: [0, 0, -1], east: [1, 0, 0],
    west: [-1, 0, 0], up: [0, 1, 0], down: [0, -1, 0],
  };

  // Minecraft face rotation turns the texture clockwise in 90° steps.
  // Pairs are in face-corner order [BL, BR, TR, TL].
  function rotateUvPairs(pairs, rotation) {
    let steps = ((Math.round((rotation || 0) / 90) % 4) + 4) % 4;
    let out = pairs;
    while (steps-- > 0) out = [out[1], out[2], out[3], out[0]];
    return out;
  }

  // Minecraft model UVs are always in a fixed 0–16 space relative to the
  // whole texture image, regardless of PNG resolution or Blockbench's
  // `texture_size` editor hint. Converter output uses the same basis.
  const MC_UV_SPACE = 16;

  // Build one BufferGeometry for all faces using a single texture key.
  // Model geometry uses Minecraft's fixed 0–16 UV space (default); character
  // skin boxes pass their 64/128-pixel UV space explicitly.
  function buildFacesGeometry(elements, textureKeyOf, texW = MC_UV_SPACE, texH = MC_UV_SPACE) {
    const positions = [], normals = [], uvs = [], indices = [];
    let vBase = 0;
    for (const el of elements) {
      const [x1, y1, z1] = el.from, [x2, y2, z2] = el.to;
      const rot = el.rotation;
      let matrix = null;
      if (rot && rot.origin && rot.axis && rot.angle) {
        const axisVec = new THREE.Vector3();
        axisVec[rot.axis] = 1;
        const rad = THREE.MathUtils.degToRad(rot.angle);
        const origin = new THREE.Matrix4().makeTranslation(rot.origin[0], rot.origin[1], rot.origin[2]);
        const back = new THREE.Matrix4().makeTranslation(-rot.origin[0], -rot.origin[1], -rot.origin[2]);
        const rotM = new THREE.Matrix4().makeRotationAxis(axisVec, rad);
        matrix = origin.multiply(rotM).multiply(back);
      }
      for (const [dir, face] of Object.entries(el.faces)) {
        if (textureKeyOf(face) !== textureKeyOf.__key) continue;
        const corners = faceCorners(dir, x1, y1, z1, x2, y2, z2);
        if (!corners) continue;
        const [u1, v1, u2, v2] = face.uv;
        let pairs = [
          [u1 / texW, 1 - v2 / texH], [u2 / texW, 1 - v2 / texH],
          [u2 / texW, 1 - v1 / texH], [u1 / texW, 1 - v1 / texH],
        ];
        pairs = rotateUvPairs(pairs, face.rotation);
        const n = FACE_NORMALS[dir];
        const normal = new THREE.Vector3(n[0], n[1], n[2]);
        if (matrix) normal.transformDirection(matrix);
        corners.forEach((c, i) => {
          const v = new THREE.Vector3(c[0], c[1], c[2]);
          if (matrix) v.applyMatrix4(matrix);
          positions.push(v.x, v.y, v.z);
          normals.push(normal.x, normal.y, normal.z);
          uvs.push(pairs[i][0], pairs[i][1]);
        });
        indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
        vBase += 4;
      }
    }
    if (!positions.length) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }

  function loadTexture(url) {
    if (textureCache.has(url)) return textureCache.get(url);
    const tex = new THREE.TextureLoader().load(url);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestMipmapLinearFilter;
    textureCache.set(url, tex);
    return tex;
  }

  // Armor textures use the 64x32 net; HD packs scale the whole net
  // (128x64 = 2x), so UVs scale with image width / 64.
  async function loadArmorTexture(url) {
    if (armorTextureCache.has(url)) return armorTextureCache.get(url);
    const texture = await new THREE.TextureLoader().loadAsync(url);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestMipmapLinearFilter;
    const image = texture.image || {};
    const width = image.naturalWidth || image.width || 64;
    const entry = { texture, scale: width / 64 };
    armorTextureCache.set(url, entry);
    return entry;
  }

  async function buildCosmeticGroup(entry) {
    const modelUrl = new URL(entry.model, BASE).href;
    const res = await fetch(modelUrl);
    if (!res.ok) throw new Error(`Model missing: ${entry.model}`);
    const model = await res.json();
    const group = new THREE.Group();
    for (const [key, rel] of Object.entries(model.textures)) {
      const keyOf = (face) => face.texture;
      keyOf.__key = key;
      const geo = buildFacesGeometry(model.elements, keyOf);
      if (!geo) continue;
      const mat = new THREE.MeshLambertMaterial({
        map: loadTexture(new URL(rel, BASE).href),
        transparent: true, alphaTest: 0.5, side: THREE.FrontSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      group.add(mesh);
    }
    if (!group.children.length) throw new Error('No renderable faces');
    return group;
  }

  function fitGroupToSlot(group, slot, stem) {
    // Viewer-side slot fit: model geometry/textures are untouched; we only
    // center/scale the group to the slot anchor (Nexo equip config is not
    // in this repo, so exact in-game offsets can't be read from assets).
    const fitKey = slot === 'back'
      ? (stem && (stem.includes('backpack') || stem === 'back') ? 'backpack' : 'wing')
      : slot === 'head' ? 'hat'
      : slot === 'mainhand' ? 'sword'
      : slot;
    const FIT = {
      wing: { target: 40, anchor: [16, 21, 9.5] },
      backpack: { target: 15, anchor: [16, 18.5, 9] },
      balloon: { target: 20, anchor: [25, 24, 16] },
      hat: { target: 10, anchor: [16, 30.6, 16] },
      sword: { target: 22, anchor: [9, 13, 17] },
    }[fitKey];
    if (!FIT) return;
    slot = fitKey;
    const box = new THREE.Box3().setFromObject(group, true);
    const size = new THREE.Vector3(); box.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    const s = FIT.target / maxDim;
    group.scale.setScalar(s);
    const box2 = new THREE.Box3().setFromObject(group, true);
    const center = new THREE.Vector3(); box2.getCenter(center);
    if (slot === 'hat') {
      group.position.set(
        FIT.anchor[0] - center.x,
        FIT.anchor[1] - box2.min.y,
        FIT.anchor[2] - center.z,
      );
    } else if (slot === 'sword') {
      group.position.set(
        FIT.anchor[0] - center.x,
        FIT.anchor[1] - center.y,
        FIT.anchor[2] - center.z,
      );
      group.rotation.x = -0.35;
    } else {
      group.position.set(
        FIT.anchor[0] - center.x,
        FIT.anchor[1] - center.y,
        FIT.anchor[2] - center.z,
      );
    }
  }

  // Attach a held item to an arm group at the hand point (arm-local px:
  // shoulder origin, hand at y=-12). Holder follows idle arm swing.
  function fitToHand(group, armGroup, isOffhand) {
    const box = new THREE.Box3().setFromObject(group, true);
    const size = new THREE.Vector3(); box.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    group.scale.setScalar(22 / maxDim);
    const box2 = new THREE.Box3().setFromObject(group, true);
    const center = new THREE.Vector3(); box2.getCenter(center);
    group.position.set(-center.x, -center.y, -center.z);
    const holder = new THREE.Group();
    holder.position.set(0, -12, 2);
    holder.rotation.x = -0.35;
    if (isOffhand) holder.rotation.y = Math.PI;
    holder.add(group);
    holder.userData.armAttached = true;
    armGroup.add(holder);
    return holder;
  }

  /* ---------------- display-transform fitting (BMR groups) ---------------- */
  // The block-model-renderer path loads each model with a Minecraft `display`
  // context already applied to the group (see renderer-adapter.js). These
  // helpers attach that transformed group at the slot origin instead of
  // re-centring its bounding box like the legacy heuristics above.

  function measureBox(object) {
    return new THREE.Box3().setFromObject(object, true);
  }

  function boxSize(box) {
    const size = new THREE.Vector3();
    box.getSize(size);
    return size;
  }

  // Back-slot kind: wings spread behind the shoulders, backpacks sit flat.
  function backKind(stem) {
    return stem && (stem.includes('backpack') || stem === 'back') ? 'backpack' : 'wing';
  }

  // Held item: the display transform defines the grip, so the group origin
  // goes on the hand point and nothing is re-centred.
  function fitHandDisplay(group, armGroup, isOffhand, cfg) {
    const c = cfg.hand;
    const pose = isOffhand ? c.offhand : c;
    const box = measureBox(group);
    const maxDim = Math.max(...boxSize(box).toArray()) || 1;
    if (maxDim < c.fallbackRange[0] || maxDim > c.fallbackRange[1]) {
      // No usable display scale for this model: fit it like the legacy path.
      group.scale.multiplyScalar(c.fallbackTarget / maxDim);
    }
    if (c.scale && c.scale !== 1) group.scale.multiplyScalar(c.scale);
    const holder = new THREE.Group();
    holder.position.fromArray(pose.position);
    holder.rotation.set(pose.rotation[0], pose.rotation[1], pose.rotation[2]);
    holder.add(group);
    holder.userData.armAttached = true;
    armGroup.add(holder);
    return holder;
  }

  // Head item: attach the `head` display at the neck pivot (head group
  // origin). The authored rotation is kept, but the pack's head display is not
  // sized for a player head, so the bbox is clamped into fitBox and centred on
  // the head (bottom-aligned on the head top, or centred when it wraps).
  // The head box is y 0..8 local to this group.
  function fitHeadDisplay(group, headGroup, cfg) {
    const c = cfg.head;
    const holder = new THREE.Group();
    holder.position.fromArray(c.pivot);
    holder.add(group);
    if (c.mode === 'normalize') {
      const box = measureBox(holder);
      const size = boxSize(box);
      const maxDim = Math.max(size.x, size.y, size.z) || 1;
      const s = Math.min(c.target / maxDim, c.maxHeight / (size.y || 1));
      group.scale.multiplyScalar(s);
      const box2 = measureBox(holder);
      const center = new THREE.Vector3(); box2.getCenter(center);
      holder.position.x += -center.x;               // head centre is x = 0 local
      holder.position.z += -center.z;
      holder.position.y += (c.bottomY - HEAD_BOX.min[1]) - box2.min.y;
    }
    if (c.snapDown) {
      const box = measureBox(holder);
      const gap = box.min.y - (HEAD_BOX.max[1] - HEAD_BOX.min[1]);
      if (gap > c.maxGap) holder.position.y -= gap - c.restGap;
    }
    holder.userData.headAttached = true;
    headGroup.add(holder);
    return holder;
  }

  // Back item: no standard display context. Fit the bbox to a slot target and
  // push it fully behind the torso back plane (z = 14), centred on the spine.
  function fitBackDisplay(group, cfg, kind) {
    const c = cfg.back[kind] || cfg.back.wing;
    const box = measureBox(group);
    const maxDim = Math.max(...boxSize(box).toArray()) || 1;
    group.scale.multiplyScalar(c.target / maxDim);
    const box2 = measureBox(group);
    const center = new THREE.Vector3(); box2.getCenter(center);
    group.position.x += c.centerX - center.x;
    group.position.y += c.anchorY - center.y;
    group.position.z += c.maxZ - box2.max.z;
  }

  // Balloon: identity display; keep the whole bbox beside the head box.
  function fitBalloonDisplay(group, cfg) {
    const c = cfg.balloon;
    const box = measureBox(group);
    const maxDim = Math.max(...boxSize(box).toArray()) || 1;
    group.scale.multiplyScalar(c.target / maxDim);
    const box2 = measureBox(group);
    const center = new THREE.Vector3(); box2.getCenter(center);
    group.position.x += c.minX - box2.min.x;
    group.position.y += c.centerY - center.y;
    group.position.z += c.centerZ - center.z;
  }

  /* ---------------- Character ---------------- */

  // UV regions in a 64x64 skin. Face directions use MC naming:
  // east=+x (character left when facing +z), west=-x, south=+z (front), north=-z (back).
  // A box net starts at (u,v) and is laid out as up/down on the first row,
  // then west(right), south(front), east(left), north(back): the side faces
  // are `d` wide (depth) and front/back are `w` wide.
  function boxRegions(u, v, w, h, d) {
    return {
      west: [u, v + d, d, h],
      south: [u + d, v + d, w, h],
      east: [u + d + w, v + d, d, h],
      north: [u + d + w + d, v + d, w, h],
      up: [u + d, v, w, d],
      down: [u + d + w, v, w, d],
    };
  }

  function skinRegions(armW, mirrorLeftArm) {
    const a = armW;
    const regions = {
      head: boxRegions(0, 0, 8, 8, 8),
      headOuter: boxRegions(32, 0, 8, 8, 8),
      torso: boxRegions(16, 16, 8, 12, 4),
      torsoOuter: boxRegions(16, 32, 8, 12, 4),
      armR: boxRegions(40, 16, a, 12, 4),
      armROuter: boxRegions(40, 32, a, 12, 4),
      armL: boxRegions(32, 48, a, 12, 4),
      armLOuter: boxRegions(48, 48, a, 12, 4),
      legR: boxRegions(0, 16, 4, 12, 4),
      legROuter: boxRegions(0, 32, 4, 12, 4),
      legL: boxRegions(16, 48, 4, 12, 4),
      legLOuter: boxRegions(0, 48, 4, 12, 4),
    };
    if (mirrorLeftArm) {
      // Legacy/mirrored skins: left arm is blank in the file — sample the
      // right arm's regions flipped (negative UV width flips sampling).
      const flip = (r) => [r[0] + r[2], r[1], -r[2], r[3]];
      const mirror = (src) => ({
        east: flip(src.west), west: flip(src.east),
        south: flip(src.south), north: flip(src.north),
        up: flip(src.up), down: flip(src.down),
      });
      regions.armL = mirror(regions.armR);
      regions.armLOuter = mirror(regions.armROuter);
    }
    return regions;
  }

  function skinBoxElements(from, to, regions, texScale) {
    const faces = {};
    for (const [dir, r] of Object.entries(regions)) {
      faces[dir] = { uv: [r[0] * texScale, r[1] * texScale, (r[0] + r[2]) * texScale, (r[1] + r[3]) * texScale], texture: 'skin' };
    }
    return [{ from, to, faces }];
  }

  // Worn armor net (64x32). Vanilla 26.3 HumanoidModel.createArmorMeshSet +
  // createBaseArmorMesh: head/hat/body/arm boxes reuse the skin layout, both
  // legs sample the right-leg net at (0,16) and both arms the right-arm net
  // at (40,16) (left limbs mirrored). Layer 1 = helmet/chestplate/boots,
  // layer 2 = leggings.
  const ARMOR_REGIONS = {
    head: boxRegions(0, 0, 8, 8, 8),
    hat: boxRegions(32, 0, 8, 8, 8),
    body: boxRegions(16, 16, 8, 12, 4),
    arm: boxRegions(40, 16, 4, 12, 4),
    leg: boxRegions(0, 16, 4, 12, 4),
  };

  // Mirrored limb net: same rectangles, U reversed per face (west/east swap),
  // matching Minecraft's CubeListBuilder.mirror() for the left arm/leg.
  function mirrorBoxRegions(src) {
    const flip = (r) => [r[0] + r[2], r[1], -r[2], r[3]];
    return {
      east: flip(src.west), west: flip(src.east),
      south: flip(src.south), north: flip(src.north),
      up: flip(src.up), down: flip(src.down),
    };
  }

  function makeDefaultSkinTexture() {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = '#b07a4f'; g.fillRect(0, 0, 64, 64);           // skin base everywhere
    g.fillStyle = '#5b3a1e'; g.fillRect(8, 0, 8, 3); g.fillRect(40, 0, 8, 3); // hair tops
    g.fillRect(0, 8, 8, 2); g.fillRect(16, 8, 8, 2); g.fillRect(24, 8, 8, 2); // hair sides/back
    g.fillRect(8, 8, 8, 2); // hair fringe (front)
    g.fillStyle = '#ffffff'; g.fillRect(9, 12, 2, 1); g.fillRect(13, 12, 2, 1); // eye whites
    g.fillStyle = '#3b2d8f'; g.fillRect(10, 12, 1, 1); g.fillRect(13, 12, 1, 1); // irises
    g.fillStyle = '#7a4a28'; g.fillRect(11, 14, 2, 1); // mouth
    // Overlay (second-layer) regions start transparent — otherwise the
    // inflated hat/jacket/sleeve boxes render as opaque slabs over the face.
    g.clearRect(32, 0, 32, 16);   // hat layer
    g.clearRect(16, 32, 24, 16);  // jacket
    g.clearRect(40, 32, 16, 16);  // right sleeve
    g.clearRect(0, 32, 16, 16);   // right pants
    g.clearRect(0, 48, 16, 16);   // left pants
    g.clearRect(48, 48, 16, 16);  // left sleeve
    g.fillStyle = '#5b3a1e'; g.fillRect(40, 0, 8, 3); g.fillRect(40, 8, 8, 2); // hat-layer hair
    g.fillStyle = '#3f76c9'; g.fillRect(20, 20, 8, 12);          // torso front (Steve tee)
    g.fillStyle = '#2a4d8f'; g.fillRect(4, 20, 4, 12); g.fillRect(20, 52, 4, 12); // legs front
    g.fillStyle = '#3f76c9'; g.fillRect(44, 20, 4, 12); g.fillRect(36, 52, 4, 12); // arms front
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter;
    return tex;
  }

  // Canonical preview items for a set entry (one per slot).
  function primariesForSet(setEntry) {
    const items = (setEntry && setEntry.items) || [];
    const pick = (slot, prefer) => {
      const inSlot = items.filter((i) => i.slot === slot);
      if (!inSlot.length) return null;
      if (prefer) {
        const hit = inSlot.find((i) => prefer(i));
        if (hit) return hit;
      }
      return inSlot[0];
    };
    const out = [];
    const back = pick('back', (i) => (i.key || '').includes('wing'));
    if (back) out.push(back);
    const head = pick('head');
    if (head) out.push(head);
    const mh = pick('mainhand', (i) => (i.key || '').endsWith(':sword'));
    if (mh) out.push(mh);
    const oh = pick('offhand');
    if (oh) out.push(oh);
    const bl = pick('balloon');
    if (bl) out.push(bl);
    return out;
  }

  /* ---------------- Viewer class ---------------- */

  class Viewer {
    constructor(container, options = {}) {
      this.container = container;
      this.onReady = options.onReady || null;
      this.ready = false;
      this.skinImage = null;
      this.mirrorLeftArm = false;
      this.model = 'classic';
      this.cosmeticGroups = [];
      this.armorLayers = null;
      this.armorMeshes = [];
      this.handHolders = { mainhand: null, offhand: null };
      this.disposed = false;
      this.visible = false;
      this.az = 0.4; this.pol = 1.25;
      this.defaultDist = options.defaultDist || 5.1;
      this.dist = this.defaultDist;
      this.tween = null;
      this.pointers = new Map();
      this.lastPinch = 0;
    }

    async init() {
      THREE = await loadThree();
      if (this.disposed) return;
      const w = this.container.clientWidth || 320;
      const h = this.container.clientHeight || 360;
      this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.setSize(w, h);
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.renderer.domElement.className = 'cosmetic-3d-canvas';
      this.container.appendChild(this.renderer.domElement);

      this.scene = new THREE.Scene();
      this.camera = new THREE.PerspectiveCamera(40, w / h, 0.1, 100);
      this.scene.add(new THREE.HemisphereLight(0xffffff, 0x4a3a5e, 0.95));
      const key = new THREE.DirectionalLight(0xffffff, 1.6);
      key.position.set(2.5, 4.5, 3.5);
      key.castShadow = true;
      key.shadow.mapSize.set(1024, 1024);
      this.scene.add(key);
      const fill = new THREE.DirectionalLight(0xcdbcf5, 0.5);
      fill.position.set(-3, 2, -2);
      this.scene.add(fill);

      const ground = new THREE.Mesh(
        new THREE.CircleGeometry(1.6, 40),
        new THREE.ShadowMaterial({ opacity: 0.32 }),
      );
      ground.rotation.x = -Math.PI / 2;
      ground.position.y = 0.001;
      ground.receiveShadow = true;
      this.scene.add(ground);
      const disc = new THREE.Mesh(
        new THREE.CircleGeometry(1.6, 40),
        new THREE.MeshBasicMaterial({ color: 0x2a1e38, transparent: true, opacity: 0.85 }),
      );
      disc.rotation.x = -Math.PI / 2;
      this.scene.add(disc);

      this.root = new THREE.Group();
      this.root.scale.setScalar(1 / 16);
      // Character/cosmetic px space is centered at (16, ·, 16); shift so the
      // character stands at the world origin the camera targets.
      this.root.position.set(-1, 0, -1);
      this.scene.add(this.root);
      this.buildCharacter();
      this.bindControls();
      this.ready = true;
      if (this.onReady) this.onReady(this);
      this.resize();
      this.startLoop();
    }

    buildCharacter() {
      // Detach held items first so their geometry survives the rebuild.
      const held = [];
      for (const slot of ['mainhand', 'offhand']) {
        const h = this.handHolders && this.handHolders[slot];
        if (h && h.parent) { h.parent.remove(h); held.push([slot, h]); }
      }
      // Head-attached cosmetics are children of the old head group; detach
      // them too so the rebuild does not dispose their geometry.
      for (const g of this.cosmeticGroups) {
        if (g.userData && g.userData.headAttached && g.parent) g.parent.remove(g);
      }
      // Armor boxes live inside the character groups: dispose before rebuild.
      this.clearArmor();
      // Clear old character (keep cosmetic slot anchors in root space)
      if (this.charGroup) {
        this.root.remove(this.charGroup);
        this.charGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
      }
      const armW = this.model === 'slim' ? 3 : 4;
      const R = skinRegions(armW, this.mirrorLeftArm);
      const texScale = this.skinTexScale || 1;
      const skinMat = new THREE.MeshLambertMaterial({ map: this.currentSkinTexture(), alphaTest: 0.5, transparent: true });
      this.skinMaterial = skinMat;
      const mat = skinMat;
      const addBox = (parent, from, to, regions, center) => {
        const keyOf = (face) => face.texture; keyOf.__key = 'skin';
        const els = skinBoxElements(from, to, regions, texScale);
        const geo = buildFacesGeometry(els, keyOf, 64 * texScale, 64 * texScale);
        if (!geo) return null;
        const mesh = new THREE.Mesh(geo, mat);
        mesh.castShadow = true;
        mesh.position.set(center[0], center[1], center[2]);
        parent.add(mesh);
        return mesh;
      };
      const inflate = (from, to, px) => [[from[0] - px / 2, from[1] - px / 2, from[2] - px / 2], [to[0] + px / 2, to[1] + px / 2, to[2] + px / 2]];

      const char = new THREE.Group();
      // Character px space: x center 16, ground y=0, front +z. Legs 0-12, torso 12-24, head 24-32.
      // legs (hip pivots at y=12)
      const mkLeg = (regions, cx) => {
        const g = new THREE.Group(); g.position.set(cx, 12, 16);
        addBox(g, [cx - 2, 0, 14], [cx + 2, 12, 18], regions, [-cx, -12, -16]);
        return g;
      };
      this.legR = mkLeg(R.legR, 14);
      this.legL = mkLeg(R.legL, 18);
      // Second layer grows 0.25px per side, like vanilla's CubeDeformation(0.25).
      { const [f, t] = inflate([12, 0, 14], [16, 12, 18], 0.5); addBox(this.legR, f, t, R.legROuter, [-14, -12, -16]); }
      { const [f, t] = inflate([16, 0, 14], [20, 12, 18], 0.5); addBox(this.legL, f, t, R.legLOuter, [-18, -12, -16]); }
      char.add(this.legR, this.legL);

      // torso
      addBox(char, [12, 12, 14], [20, 24, 18], R.torso, [0, 0, 0]);
      { const [f, t] = inflate([12, 12, 14], [20, 24, 18], 0.5); addBox(char, f, t, R.torsoOuter, [0, 0, 0]); }

      // arms: right arm on character right (-x, center 10), left arm +x (center 22)
      const mkArm = (regions, outer, cx) => {
        const g = new THREE.Group(); g.position.set(cx, 24, 16);
        // Align the OUTER edge with the classic arm position (right arm outer
        // edge x=8, left arm outer edge x=24) so slim arms sit flush outside
        // the torso instead of floating centered — and read clearly as Alex.
        const x1 = cx < 16 ? 8 : 24 - armW, x2 = x1 + armW;
        // Slim (Alex) arms are 3 wide but still 4 deep, so the depth is fixed.
        addBox(g, [x1, 12, 14], [x2, 24, 18], regions, [-cx, -24, -16]);
        if (outer) { const [f, t] = inflate([x1, 12, 14], [x2, 24, 18], 0.5); addBox(g, f, t, outer, [-cx, -24, -16]); }
        return g;
      };
      this.armR = mkArm(R.armR, R.armROuter, 10);
      this.armL = mkArm(R.armL, R.armLOuter, 22);
      char.add(this.armR, this.armL);

      // head group at neck (y=24)
      this.headGroup = new THREE.Group(); this.headGroup.position.set(16, 24, 16);
      addBox(this.headGroup, [12, 24, 12], [20, 32, 20], R.head, [-16, -24, -16]);
      // Vanilla's hat is 0.5px per side (HumanoidModel: hat = CubeDeformation(0.5)),
      // unlike the 0.25px sleeves/jacket/pants.
      { const [f, t] = inflate([12, 24, 12], [20, 32, 20], 1.0); addBox(this.headGroup, f, t, R.headOuter, [-16, -24, -16]); }
      char.add(this.headGroup);

      this.charGroup = char;
      this.root.add(char);
      // Root-attached cosmetics re-add; hand-held ones reattach to new arms;
      // head-worn ones follow the new head group.
      this.cosmeticGroups.forEach((g) => {
        if (g.userData && g.userData.headAttached) this.headGroup.add(g); else this.root.add(g);
      });
      held.forEach(([slot, h]) => { (slot === 'mainhand' ? this.armR : this.armL).add(h); });
      this.buildArmor();
    }

    currentSkinTexture() {
      if (this.skinTexture) return this.skinTexture;
      if (!this.defaultSkinTexture) this.defaultSkinTexture = makeDefaultSkinTexture();
      return this.defaultSkinTexture;
    }

    setSkinImage(img, mirrorLeftArm) {
      this.skinImage = img;
      this.mirrorLeftArm = !!mirrorLeftArm;
      const old = this.skinTexture;
      const tex = new THREE.Texture(img);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestMipmapLinearFilter;
      tex.needsUpdate = true;
      this.skinTexture = tex;
      this.skinTexScale = (img.naturalWidth || 64) / 64;
      if (this.skinMaterial) this.skinMaterial.map = tex;
      if (old) old.dispose();
      if (this.charGroup) this.buildCharacter();
    }

    setModel(model) {
      this.model = model === 'slim' ? 'slim' : 'classic';
      if (this.charGroup) this.buildCharacter();
    }

    // Worn armor preview (frontend-only, off by default): pass
    // { layer1, layer2 } texture URLs, or null/{} to remove the armor.
    // layer1 = helmet/chestplate/boots, layer2 = leggings.
    async setArmorLayers(layers) {
      const gen = (this._armorGen = (this._armorGen || 0) + 1);
      const next = layers || null;
      if (!next || (!next.layer1 && !next.layer2)) {
        this.armorLayers = null;
        this.clearArmor();
        return;
      }
      try {
        const [layer1, layer2] = await Promise.all([
          next.layer1 ? loadArmorTexture(next.layer1) : null,
          next.layer2 ? loadArmorTexture(next.layer2) : null,
        ]);
        // A newer set was requested while these textures loaded.
        if (gen !== this._armorGen) return;
        this.armorLayers = { layer1, layer2 };
        this.buildArmor();
      } catch (e) {
        if (gen !== this._armorGen) return;
        this.armorLayers = null;
        this.clearArmor();
      }
    }

    clearArmor() {
      for (const mesh of this.armorMeshes) {
        if (mesh.parent) mesh.parent.remove(mesh);
        if (mesh.geometry) mesh.geometry.dispose();
        if (mesh.material) mesh.material.dispose(); // armor textures stay cached
      }
      this.armorMeshes = [];
    }

    // Vanilla armor shell geometry (26.3, HumanoidArmorModel):
    // - outer armor (helmet/chestplate/boots) inflates 1.0px per side,
    //   helmet hat child +0.5px more;
    // - inner armor (leggings) inflates 0.5px per side;
    // - leg boxes lose 0.1px per side in both sets (CubeDeformation.extend(-0.1));
    // - arms/legs stay classic 4-wide (the armor mesh set is not slim-aware).
    buildArmor() {
      this.clearArmor();
      const L = this.armorLayers;
      if (!this.charGroup || !L) return;
      const inflate = (from, to, px) => [[from[0] - px / 2, from[1] - px / 2, from[2] - px / 2], [to[0] + px / 2, to[1] + px / 2, to[2] + px / 2]];
      const add = (parent, from, to, regions, pivot, layer) => {
        if (!layer) return;
        const texScale = layer.scale;
        const keyOf = (face) => face.texture; keyOf.__key = 'skin';
        const geo = buildFacesGeometry(skinBoxElements(from, to, regions, texScale), keyOf, 64 * texScale, 32 * texScale);
        if (!geo) return;
        const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({
          map: layer.texture, transparent: true, alphaTest: 0.5, side: THREE.FrontSide,
        }));
        mesh.castShadow = true;
        mesh.userData.armor = true;
        mesh.position.set(-pivot[0], -pivot[1], -pivot[2]);
        parent.add(mesh);
        this.armorMeshes.push(mesh);
      };
      const armMirror = mirrorBoxRegions(ARMOR_REGIONS.arm);
      const legMirror = mirrorBoxRegions(ARMOR_REGIONS.leg);
      const headPivot = [16, 24, 16], bodyPivot = [0, 0, 0];
      const armRPivot = [10, 24, 16], armLPivot = [22, 24, 16];
      const legRPivot = [14, 12, 16], legLPivot = [18, 12, 16];
      // Layer 1: helmet (head + hat), chestplate (body + arms), boots.
      {
        const l = L.layer1;
        let f, t;
        [f, t] = inflate([12, 24, 12], [20, 32, 20], 2.0); add(this.headGroup, f, t, ARMOR_REGIONS.head, headPivot, l);
        [f, t] = inflate([12, 24, 12], [20, 32, 20], 3.0); add(this.headGroup, f, t, ARMOR_REGIONS.hat, headPivot, l);
        [f, t] = inflate([12, 12, 14], [20, 24, 18], 2.0); add(this.charGroup, f, t, ARMOR_REGIONS.body, bodyPivot, l);
        [f, t] = inflate([8, 12, 14], [12, 24, 18], 2.0); add(this.armR, f, t, ARMOR_REGIONS.arm, armRPivot, l);
        [f, t] = inflate([20, 12, 14], [24, 24, 18], 2.0); add(this.armL, f, t, armMirror, armLPivot, l);
        [f, t] = inflate([12, 0, 14], [16, 12, 18], 1.8); add(this.legR, f, t, ARMOR_REGIONS.leg, legRPivot, l);
        [f, t] = inflate([16, 0, 14], [20, 12, 18], 1.8); add(this.legL, f, t, legMirror, legLPivot, l);
      }
      // Layer 2: leggings (waist + legs).
      {
        const l = L.layer2;
        let f, t;
        [f, t] = inflate([12, 12, 14], [20, 24, 18], 1.0); add(this.charGroup, f, t, ARMOR_REGIONS.body, bodyPivot, l);
        [f, t] = inflate([12, 0, 14], [16, 12, 18], 0.8); add(this.legR, f, t, ARMOR_REGIONS.leg, legRPivot, l);
        [f, t] = inflate([16, 0, 14], [20, 12, 18], 0.8); add(this.legL, f, t, legMirror, legLPivot, l);
      }
    }

    clearCosmetics() {
      for (const slot of ['mainhand', 'offhand']) {
        if (this.handHolders && this.handHolders[slot]) { disposeCosmeticGroup(this.handHolders[slot]); this.handHolders[slot] = null; }
      }
      for (const g of this.cosmeticGroups) {
        this.root.remove(g);
        disposeCosmeticGroup(g); // textures stay cached/shared
      }
      this.cosmeticGroups = [];
    }

    // Clear one slot's held item (used by setWardrobeItems).
    clearHandSlot(slot) {
      const h = this.handHolders && this.handHolders[slot];
      if (!h) return;
      disposeCosmeticGroup(h);
      this.handHolders[slot] = null;
    }

    // Apply an explicit item list (wardrobe state or pack primaries).
    async setWardrobeItems(items) {
      const gen = (this._wardrobeGen = (this._wardrobeGen || 0) + 1);
      this.clearCosmetics();
      for (const item of items || []) {
        if (!item || !item.model) continue;
        try {
          const loader = await getModelLoader();
          // Back and balloon items have no standard display context: load them
          // with the identity transform and fit by bounding box instead.
          const display = item.slot === 'back' || item.slot === 'balloon' ? {} : displayForSlot(item.slot);
          const group = await loader.loadItem(item, { display });
          // A newer wardrobe update started while this model loaded: drop the
          // stale model instead of mixing two outfits together.
          if (gen !== this._wardrobeGen) { disposeCosmeticGroup(group); return; }
          const stem = (item.key || '').split(':')[1] || '';
          // BMR groups already carry their display transform; legacy groups
          // keep the old bbox heuristics so ?renderer=legacy is unchanged.
          const fromBmr = group.userData.dicesmpBackend === 'bmr';
          if (item.slot === 'mainhand') {
            this.handHolders.mainhand = fromBmr
              ? fitHandDisplay(group, this.armR, false, FIT_CONFIG)
              : fitToHand(group, this.armR, false);
          } else if (item.slot === 'offhand') {
            this.handHolders.offhand = fromBmr
              ? fitHandDisplay(group, this.armL, true, FIT_CONFIG)
              : fitToHand(group, this.armL, true);
          } else if (fromBmr && item.slot === 'head') {
            this.cosmeticGroups.push(fitHeadDisplay(group, this.headGroup, FIT_CONFIG));
          } else if (fromBmr && item.slot === 'back') {
            fitBackDisplay(group, FIT_CONFIG, backKind(stem));
            this.cosmeticGroups.push(group);
            this.root.add(group);
          } else if (fromBmr && item.slot === 'balloon') {
            fitBalloonDisplay(group, FIT_CONFIG);
            this.cosmeticGroups.push(group);
            this.root.add(group);
          } else {
            fitGroupToSlot(group, item.slot, stem);
            this.cosmeticGroups.push(group);
            this.root.add(group);
          }
        } catch (e) { /* missing model: skip slot, artwork fallback remains */ }
      }
    }

    // Legacy entry point (dialog preview): accepts a v2 set entry
    // ({items:[...]}) or an old slot-map ({wing:{model},...}).
    async setCosmetic(entry) {
      if (!entry) { await this.setWardrobeItems([]); return; }
      let items = [];
      if (Array.isArray(entry.items)) {
        items = primariesForSet(entry);
      } else {
        const slotMap = { wing: 'back', backpack: 'back', hat: 'head', balloon: 'balloon', sword: 'mainhand' };
        for (const [slotKey, slotEntry] of Object.entries(entry)) {
          if (slotEntry && slotEntry.model && slotMap[slotKey]) {
            items.push({ key: slotKey, slot: slotMap[slotKey], model: slotEntry.model });
          }
        }
      }
      await this.setWardrobeItems(items);
    }

    setView(name) {
      const d = this.defaultDist;
      const views = {
        front: { az: 0, pol: 1.25, dist: d },
        right: { az: -Math.PI / 2, pol: 1.25, dist: d },
        back: { az: Math.PI, pol: 1.25, dist: d },
        left: { az: Math.PI / 2, pol: 1.25, dist: d },
      };
      const v = views[name] || views.front;
      let az = v.az;
      // shortest-path azimuth
      while (az - this.az > Math.PI) az -= Math.PI * 2;
      while (az - this.az < -Math.PI) az += Math.PI * 2;
      this.tween = { az0: this.az, pol0: this.pol, d0: this.dist, az1: az, pol1: v.pol, d1: v.dist, t: 0 };
    }

    bindControls() {
      window.addEventListener('resize', () => { if (!this.disposed) this.resize(); });
      const el = this.renderer.domElement;
      el.style.touchAction = 'none';
      el.addEventListener('pointerdown', (e) => {
        this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        el.setPointerCapture(e.pointerId);
        this.tween = null;
      });
      el.addEventListener('pointermove', (e) => {
        if (!this.pointers.has(e.pointerId)) return;
        const prev = this.pointers.get(e.pointerId);
        const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
        this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.pointers.size === 2) {
          const pts = [...this.pointers.values()];
          const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
          if (this.lastPinch) this.dist = clamp(this.dist * (this.lastPinch / d), 1.6, 8);
          this.lastPinch = d;
        } else {
          this.az -= dx * 0.008;
          this.pol = clamp(this.pol - dy * 0.006, 0.25, 1.62);
        }
      });
      const release = (e) => { this.pointers.delete(e.pointerId); if (this.pointers.size < 2) this.lastPinch = 0; };
      el.addEventListener('pointerup', release);
      el.addEventListener('pointercancel', release);
      el.addEventListener('wheel', (e) => {
        e.preventDefault();
        this.dist = clamp(this.dist * (e.deltaY > 0 ? 1.09 : 0.92), 1.6, 8);
      }, { passive: false });
    }

    resize() {
      if (!this.renderer) return;
      const w = this.container.clientWidth || 320;
      const h = this.container.clientHeight || 360;
      this.renderer.setSize(w, h);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    }

    startLoop() {
      if (this.raf) return;
      const clock = new THREE.Clock();
      const tick = () => {
        this.raf = requestAnimationFrame(tick);
        if (this.disposed || !this.visible || document.hidden) return;
        const t = clock.getElapsedTime();
        if (this.tween) {
          this.tween.t += 0.045;
          const k = Math.min(1, this.tween.t);
          const e = 1 - Math.pow(1 - k, 3);
          this.az = lerp(this.tween.az0, this.tween.az1, e);
          this.pol = lerp(this.tween.pol0, this.tween.pol1, e);
          this.dist = lerp(this.tween.d0, this.tween.d1, e);
          if (k >= 1) this.tween = null;
        }
        // subtle idle animation
        if (this.armR) this.armR.rotation.x = Math.sin(t * 1.3) * 0.05;
        if (this.armL) this.armL.rotation.x = -Math.sin(t * 1.3) * 0.05;
        if (this.headGroup) this.headGroup.rotation.y = Math.sin(t * 0.45) * 0.07;
        const sp = Math.sin(this.pol), cp = Math.cos(this.pol);
        this.camera.position.set(
          this.dist * sp * Math.sin(this.az),
          1.05 + this.dist * cp * 0.55,
          this.dist * sp * Math.cos(this.az),
        );
        this.camera.lookAt(0, 0.98, 0);
        this.renderer.render(this.scene, this.camera);
      };
      tick();
    }

    setVisible(v) {
      this.visible = v;
      if (v) this.resize();
    }

    dispose() {
      this.disposed = true;
      cancelAnimationFrame(this.raf);
      this.clearCosmetics();
      if (modelLoaderPromise) modelLoaderPromise.then((loader) => loader.disposeAll()).catch(() => {});
      this.clearArmor();
      if (this.renderer) this.renderer.dispose();
    }
  }

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function lerp(a, b, t) { return a + (b - a) * t; }

  // Pauses rendering while the preview is scrolled out of view.
  function observeVisibility(viewer, el) {
    if (!('IntersectionObserver' in window)) { viewer.setVisible(true); return; }
    const io = new IntersectionObserver((entries) => {
      viewer.setVisible(entries.some((e) => e.isIntersecting));
    }, { threshold: 0.05 });
    io.observe(el);
  }

  /* ---------------- Skin studio viewer ---------------- */

  const skinStage3d = document.getElementById('skin-3d-stage');
  let skinViewer = null;
  let skinViewerPromise = null;
  let pendingSkinImage = null;
  let pendingMirrorLeftArm = false;

  async function ensureSkinViewer() {
    if (!skinStage3d) return null;
    if (!skinViewerPromise) {
      skinViewerPromise = (async () => {
        const v = new Viewer(skinStage3d, { defaultDist: 4.1 });
        skinViewer = v;
        observeVisibility(v, skinStage3d);
        await v.init();
        if (pendingSkinImage) v.setSkinImage(pendingSkinImage, pendingMirrorLeftArm);
        const sel = document.getElementById('skin-model-select');
        if (sel) v.setModel(sel.value);
        await loadManifest();
        if (wardrobeList().length) await v.setWardrobeItems(wardrobeList());
        return v;
      })();
    }
    return skinViewerPromise;
  }

  window.addEventListener('dice:skin-image', (e) => {
    pendingSkinImage = e.detail && e.detail.image ? e.detail.image : null;
    pendingMirrorLeftArm = !!(e.detail && e.detail.mirrorLeftArm);
    if (skinViewer && pendingSkinImage) skinViewer.setSkinImage(pendingSkinImage, pendingMirrorLeftArm);
  });

  window.addEventListener('dice:wardrobe-change', (e) => {
    wardrobeMap = (e.detail && e.detail.wardrobe) || {};
    loadManifest().then(() => {
      if (skinViewer) skinViewer.setWardrobeItems(wardrobeList());
    });
  });

  document.getElementById('skin-model-select')?.addEventListener('change', (e) => {
    if (skinViewer) skinViewer.setModel(e.target.value);
  });

  // The existing Front/Side/Back buttons drive the camera.
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-skin-view]');
    if (!btn || !skinViewer) return;
    skinViewer.setView(btn.getAttribute('data-skin-view'));
  });

  // This is the page's single 3D preview: initialize it on load, no toggle.
  ensureSkinViewer().catch(() => {});

  // Test instrumentation (?debug=1): exposes viewer state to the regression
  // page. No rendering or event logic is changed.
  if (new URLSearchParams(location.search).has('debug')) {
    window.__diceViewerDebug = {
      backend: RENDERER_BACKEND,
      get skinViewer() { return skinViewer; },
      get wardrobeMap() { return wardrobeMap; },
      get wardrobeItems() { return wardrobeList(); },
      loaderReports: async () => (modelLoaderPromise ? (await modelLoaderPromise).reports : []),
    };
  }
})();
