/* DiceSMP 3D cosmetics viewer (frontend-only, GitHub Pages safe).
 *
 * - Lazy-loads Three.js (vendored in vendor/) and converted Nexo models
 *   (viewer-assets/) only when a viewer is first shown.
 * - Character built from Minecraft skin UV regions (Steve/Alex + uploaded skin).
 * - Cosmetic models are real Server Nexo pack models, converted offline
 *   (see docs/wardrobe-integration.md); geometry/textures unmodified.
 * - Rendering pauses when hidden; cosmetic geometry/disposal on switch.
 */
(() => {
  'use strict';

  const BASE = new URL('./viewer-assets/', import.meta.url);
  const THREE_URL = new URL('./vendor/three.module.min.js', import.meta.url).href;

  let THREE = null;
  let threePromise = null;
  let manifest = null;
  let manifestPromise = null;
  const textureCache = new Map(); // url -> THREE.Texture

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

  /* ---------------- Character ---------------- */

  // UV regions in a 64x64 skin. Face directions use MC naming:
  // east=+x (character left when facing +z), west=-x, south=+z (front), north=-z (back).
  function skinRegions(armW, mirrorLeftArm) {
    const a = armW;
    const regions = {
      head: { east: [16, 8, 8, 8], west: [0, 8, 8, 8], up: [8, 0, 8, 8], down: [16, 0, 8, 8], south: [8, 8, 8, 8], north: [24, 8, 8, 8] },
      headOuter: { east: [48, 8, 8, 8], west: [32, 8, 8, 8], up: [40, 0, 8, 8], down: [48, 0, 8, 8], south: [40, 8, 8, 8], north: [56, 8, 8, 8] },
      torso: { east: [28, 20, 4, 12], west: [16, 20, 4, 12], up: [20, 16, 8, 4], down: [28, 16, 8, 4], south: [20, 20, 8, 12], north: [32, 20, 8, 12] },
      torsoOuter: { east: [28, 36, 4, 12], west: [16, 36, 4, 12], up: [20, 32, 8, 4], down: [28, 32, 8, 4], south: [20, 36, 8, 12], north: [32, 36, 8, 12] },
      armR: { east: [48, 20, a, 12], west: [40, 20, a, 12], up: [44, 16, a, 4], down: [48, 16, a, 4], south: [44, 20, a, 12], north: [52, 20, a, 12] },
      armROuter: { east: [48, 36, a, 12], west: [40, 36, a, 12], up: [44, 32, a, 4], down: [48, 32, a, 4], south: [44, 36, a, 12], north: [52, 36, a, 12] },
      armL: { east: [52, 52, a, 12], west: [44, 52, a, 12], up: [36, 48, a, 4], down: [40, 48, a, 4], south: [48, 52, a, 12], north: [56, 52, a, 12] },
      legR: { east: [12, 20, 4, 12], west: [4, 20, 4, 12], up: [8, 16, 4, 4], down: [12, 16, 4, 4], south: [8, 20, 4, 12], north: [16, 20, 4, 12] },
      legROuter: { east: [12, 36, 4, 12], west: [4, 36, 4, 12], up: [8, 32, 4, 4], down: [12, 32, 4, 4], south: [8, 36, 4, 12], north: [16, 36, 4, 12] },
      legL: { east: [28, 52, 4, 12], west: [20, 52, 4, 12], up: [24, 48, 4, 4], down: [28, 48, 4, 4], south: [24, 52, 4, 12], north: [32, 52, 4, 12] },
    };
    if (mirrorLeftArm) {
      // Legacy/mirrored skins: left arm is blank in the file — sample the
      // right arm's regions flipped (negative UV width flips sampling).
      const flip = (r) => [r[0] + r[2], r[1], -r[2], r[3]];
      regions.armL = {
        east: flip(regions.armR.west), west: flip(regions.armR.east),
        south: flip(regions.armR.south), north: flip(regions.armR.north),
        up: flip(regions.armR.up), down: flip(regions.armR.down),
      };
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
    g.clearRect(16, 32, 32, 16);  // jacket + right sleeve
    g.clearRect(4, 32, 16, 16);   // right pants
    g.fillStyle = '#5b3a1e'; g.fillRect(40, 0, 8, 3); g.fillRect(40, 8, 8, 2); // hat-layer hair
    g.fillStyle = '#3f76c9'; g.fillRect(20, 20, 8, 12);          // torso front (Steve tee)
    g.fillStyle = '#2a4d8f'; g.fillRect(8, 20, 4, 12); g.fillRect(24, 52, 4, 12); // legs front
    g.fillStyle = '#3f76c9'; g.fillRect(44, 20, 4, 12); g.fillRect(48, 52, 4, 12); // arms front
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
      { const [f, t] = inflate([12, 0, 14], [16, 12, 18], 0.5); addBox(this.legR, f, t, R.legROuter, [-14, -12, -16]); }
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
        addBox(g, [x1, 12, 16 - armW / 2], [x2, 24, 16 + armW / 2], regions, [-cx, -24, -16]);
        if (outer) { const [f, t] = inflate([x1, 12, 16 - armW / 2], [x2, 24, 16 + armW / 2], 0.5); addBox(g, f, t, outer, [-cx, -24, -16]); }
        return g;
      };
      this.armR = mkArm(R.armR, R.armROuter, 10);
      this.armL = mkArm(R.armL, null, 22);
      char.add(this.armR, this.armL);

      // head group at neck (y=24)
      this.headGroup = new THREE.Group(); this.headGroup.position.set(16, 24, 16);
      addBox(this.headGroup, [12, 24, 12], [20, 32, 20], R.head, [-16, -24, -16]);
      { const [f, t] = inflate([12, 24, 12], [20, 32, 20], 0.5); addBox(this.headGroup, f, t, R.headOuter, [-16, -24, -16]); }
      char.add(this.headGroup);

      this.charGroup = char;
      this.root.add(char);
      // Root-attached cosmetics re-add; hand-held ones reattach to new arms.
      this.cosmeticGroups.forEach((g) => this.root.add(g));
      held.forEach(([slot, h]) => { (slot === 'mainhand' ? this.armR : this.armL).add(h); });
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

    clearCosmetics() {
      const disposeGroup = (g) => {
        if (g.parent) g.parent.remove(g);
        g.traverse((o) => {
          if (o.geometry) o.geometry.dispose();
          if (o.material) {
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            mats.forEach((m) => m.dispose()); // textures stay cached/shared
          }
        });
      };
      for (const slot of ['mainhand', 'offhand']) {
        if (this.handHolders && this.handHolders[slot]) { disposeGroup(this.handHolders[slot]); this.handHolders[slot] = null; }
      }
      for (const g of this.cosmeticGroups) {
        this.root.remove(g);
        g.traverse((o) => {
          if (o.geometry) o.geometry.dispose();
          if (o.material) {
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            mats.forEach((m) => m.dispose()); // textures stay cached/shared
          }
        });
      }
      this.cosmeticGroups = [];
    }

    // Clear one slot's held item (used by setWardrobeItems).
    clearHandSlot(slot) {
      const h = this.handHolders && this.handHolders[slot];
      if (!h) return;
      if (h.parent) h.parent.remove(h);
      h.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) { (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose()); }
      });
      this.handHolders[slot] = null;
    }

    // Apply an explicit item list (wardrobe state or pack primaries).
    async setWardrobeItems(items) {
      const gen = (this._wardrobeGen = (this._wardrobeGen || 0) + 1);
      const dispose = (g) => g.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
      });
      this.clearCosmetics();
      for (const item of items || []) {
        if (!item || !item.model) continue;
        try {
          const group = await buildCosmeticGroup(item);
          // A newer wardrobe update started while this model loaded: drop the
          // stale model instead of mixing two outfits together.
          if (gen !== this._wardrobeGen) { dispose(group); return; }
          const stem = (item.key || '').split(':')[1] || '';
          if (item.slot === 'mainhand') {
            this.handHolders.mainhand = fitToHand(group, this.armR, false);
          } else if (item.slot === 'offhand') {
            this.handHolders.offhand = fitToHand(group, this.armL, true);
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
      if (this.renderer) this.renderer.dispose();
    }
  }

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function lerp(a, b, t) { return a + (b - a) * t; }

  /* ---------------- Dialog viewer ---------------- */

  const dialog = document.getElementById('cosmetic-dialog');
  const dialogWrap = document.getElementById('dialog-3d');
  const dialogStage = document.getElementById('dialog-3d-stage');
  const dialogImg = document.getElementById('dialog-img');
  const dialogNoArt = document.getElementById('dialog-no-art');
  const dialogNote = document.getElementById('dialog-3d-note');
  let dialogViewer = null;
  let dialogViewerPromise = null;
  let currentCosmeticId = null;

  async function ensureDialogViewer() {
    if (!dialogStage) return null;
    if (!dialogViewerPromise) {
      dialogViewerPromise = (async () => {
        const v = new Viewer(dialogStage);
        dialogViewer = v;
        observeVisibility(v, dialogStage);
        await v.init();
        v.setVisible(!!dialog?.open);
        return v;
      })();
    }
    return dialogViewerPromise;
  }

  function observeVisibility(viewer, el) {
    if (!('IntersectionObserver' in window)) { viewer.setVisible(true); return; }
    const io = new IntersectionObserver((entries) => {
      viewer.setVisible(entries.some((e) => e.isIntersecting));
    }, { threshold: 0.05 });
    io.observe(el);
  }

  async function showDialogCosmetic(id) {
    currentCosmeticId = id;
    if (!dialogWrap) return;
    const man = await loadManifest();
    const setEntry = (man.sets && man.sets[id]) || null;
    const primaries = setEntry ? primariesForSet(setEntry) : [];
    const previewItems = wardrobeList().length ? wardrobeList() : primaries;
    if (!setEntry || !previewItems.length) {
      // Leave the catalogue artwork as openDialog() set it; just note why
      // there is no 3D character for this set.
      dialogWrap.hidden = true;
      if (dialogNote) {
        dialogNote.hidden = false;
        dialogNote.textContent = '3D preview unavailable for this set — showing catalogue artwork.';
      }
      return;
    }
    if (dialogNote) dialogNote.hidden = true;
    dialogWrap.hidden = false;
    if (dialogImg) dialogImg.hidden = true;
    if (dialogNoArt) dialogNoArt.hidden = true;
    const viewer = await ensureDialogViewer();
    if (!viewer || currentCosmeticId !== id) return;
    viewer.setVisible(!!dialog?.open);
    await viewer.setWardrobeItems(previewItems);
    viewer.setView('front');
  }

  async function refreshDialogPreview() {
    if (!dialogViewer || !dialog?.open || !currentCosmeticId) return;
    const man = await loadManifest();
    const setEntry = (man.sets && man.sets[currentCosmeticId]) || null;
    const list = wardrobeList();
    await dialogViewer.setWardrobeItems(list.length ? list : primariesForSet(setEntry));
  }

  window.addEventListener('dice:wardrobe-change', (e) => {
    wardrobeMap = (e.detail && e.detail.wardrobe) || {};
    loadManifest().then(() => {
      if (skinViewer) skinViewer.setWardrobeItems(wardrobeList());
      refreshDialogPreview();
    });
  });

  window.addEventListener('dice:cosmetic-open', (e) => {
    showDialogCosmetic(e.detail && e.detail.id).catch(() => {});
  });
  dialog?.addEventListener('close', () => {
    if (dialogViewer) dialogViewer.setVisible(false);
  });
  dialog?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-dialog-view]');
    if (btn && dialogViewer) dialogViewer.setView(btn.getAttribute('data-dialog-view'));
  });
  document.getElementById('dialog-model-select')?.addEventListener('change', (e) => {
    if (dialogViewer) dialogViewer.setModel(e.target.value);
  });

  /* ---------------- Skin studio viewer ---------------- */

  const skinStage3d = document.getElementById('skin-3d-stage');
  const skinToggle = document.getElementById('skin-3d-toggle');
  let skinViewer = null;
  let skinViewerPromise = null;
  let skin3dActive = false;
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
        v.setVisible(skin3dActive);
        return v;
      })();
    }
    return skinViewerPromise;
  }

  window.addEventListener('dice:skin-image', (e) => {
    pendingSkinImage = e.detail && e.detail.image ? e.detail.image : null;
    pendingMirrorLeftArm = !!(e.detail && e.detail.mirrorLeftArm);
    if (skinViewer && pendingSkinImage) skinViewer.setSkinImage(pendingSkinImage, pendingMirrorLeftArm);
    // cosmetics.js re-shows its 2D canvas on every skin load; while the 3D
    // preview is active it must stay hidden so the two don't overlap.
    if (skin3dActive) {
      const c2d = document.getElementById('skin-canvas');
      const fl = document.getElementById('skin-flat');
      if (c2d) c2d.hidden = true;
      if (fl) fl.hidden = true;
    }
  });

  skinToggle?.addEventListener('click', async () => {
    skin3dActive = !skin3dActive;
    skinToggle.setAttribute('aria-pressed', String(skin3dActive));
    skinToggle.textContent = skin3dActive ? '2D preview' : '3D preview';
    const canvas2d = document.getElementById('skin-canvas');
    const flat = document.getElementById('skin-flat');
    if (skinStage3d) skinStage3d.hidden = !skin3dActive;
    if (canvas2d) canvas2d.hidden = skin3dActive || (flat && !flat.hidden);
    if (flat && skin3dActive) flat.hidden = true;
    if (skin3dActive) {
      const viewer = await ensureSkinViewer();
      if (viewer) {
        viewer.setVisible(true);
        if (pendingSkinImage) viewer.setSkinImage(pendingSkinImage, pendingMirrorLeftArm);
        viewer.setView('front');
      }
    } else if (skinViewer) {
      skinViewer.setVisible(false);
      if (canvas2d) canvas2d.hidden = flat && !flat.hidden ? true : false;
    }
  });

  document.getElementById('skin-model-select')?.addEventListener('change', (e) => {
    if (skinViewer) skinViewer.setModel(e.target.value);
    if (dialogViewer) dialogViewer.setModel(e.target.value);
  });

  // In 3D mode the existing Front/Side/Back buttons drive the camera too.
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-skin-view]');
    if (!btn || !skin3dActive || !skinViewer) return;
    skinViewer.setView(btn.getAttribute('data-skin-view'));
  });

  // Deep-link race: if the dialog was already opened (via #set-…) before
  // this module registered its listener, apply that cosmetic now.
  if (dialog?.open && window.__diceCurrentCosmeticId) {
    showDialogCosmetic(window.__diceCurrentCosmeticId).catch(() => {});
  }
})();
