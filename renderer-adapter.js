/* renderer-adapter.js - one small model-loading seam over two backends.
 *
 * `createModelLoader({ backend, assetRoot })` returns:
 *   loadItem(item, { parent, display })  -> Promise<THREE.Group>
 *   disposeItem(group)                  -> void
 *   disposeAll()                        -> void
 *
 * Backends:
 *   legacy - the existing DiceSMP `buildCosmeticGroup(entry)` path (either the
 *            function passed in by cosmetics-3d.js, or the built-in copy).
 *   bmr    - block-model-renderer (ewanhowell5195), fed by a read-only static
 *            Minecraft asset tree: prepareAssets([staticEntry], {
 *            ignoreAtlases: true }) once, then loadModel() per item.
 *   auto   - bmr with a legacy fallback (default).
 *
 * This module is written to sit in the site root next to cosmetics-3d.js:
 *   import { createModelLoader } from './renderer-adapter.js'
 * In the integration harness the vendor files live under ./vendor/.
 */
import * as THREE from 'three';
import {
  configure,
  prepareAssets,
  resolveModelData,
  loadModel,
  disposeCache,
} from './vendor/block-model-renderer.min.js';
import { createStaticAssetSource, assetText } from './bmr-model-loader.js';

// The bundled vanilla asset pack lives in vendor/assets.zip. BMR defaults to
// ../assets.zip relative to its own bundle URL, which misses when the bundle is
// served from vendor/; point it at the deployment's copy explicitly.
configure({ assetsUrl: new URL('./vendor/assets.zip', import.meta.url) });

/* ---------------- default legacy backend (verbatim core of cosmetics-3d.js) ---------------- */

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
function rotateUvPairs(pairs, rotation) {
  let steps = ((Math.round((rotation || 0) / 90) % 4) + 4) % 4;
  let out = pairs;
  while (steps-- > 0) out = [out[1], out[2], out[3], out[0]];
  return out;
}
const MC_UV_SPACE = 16;

export function buildLegacyFacesGeometry(elements, textureKeyOf, texW = MC_UV_SPACE, texH = MC_UV_SPACE) {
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

/** Built-in legacy backend: the existing buildCosmeticGroup(entry) logic. */
export function createLegacyBuilder({ viewerAssetRoot, onTextureError = null } = {}) {
  if (!viewerAssetRoot) throw new Error('createLegacyBuilder requires viewerAssetRoot');
  const base = new URL(viewerAssetRoot, document.baseURI);
  const textureCache = new Map();
  function loadTexture(url) {
    if (textureCache.has(url)) return textureCache.get(url);
    const tex = new THREE.TextureLoader().load(url, undefined, undefined, (err) => {
      if (onTextureError) onTextureError(url, String(err?.message || err));
    });
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestMipmapLinearFilter;
    textureCache.set(url, tex);
    return tex;
  }
  async function buildCosmeticGroup(entry) {
    // Entries may carry either `models/x.json` (manifest) or
    // `viewer-assets/models/x.json` (corpus paths relative to the site root).
    const rel = String(entry.model).replace(/^\.?\/?viewer-assets\//, '');
    const modelUrl = new URL(rel, base).href;
    const res = await fetch(modelUrl);
    if (!res.ok) throw new Error(`Model missing: ${entry.model}`);
    const model = await res.json();
    const group = new THREE.Group();
    for (const [key, rel] of Object.entries(model.textures)) {
      const keyOf = (face) => face.texture;
      keyOf.__key = key;
      const geo = buildLegacyFacesGeometry(model.elements, keyOf);
      if (!geo) continue;
      const mat = new THREE.MeshLambertMaterial({
        map: loadTexture(new URL(rel, base).href),
        transparent: true, alphaTest: 0.5, side: THREE.FrontSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      group.add(mesh);
    }
    if (!group.children.length) throw new Error('No renderable faces');
    return group;
  }
  buildCosmeticGroup.dispose = () => {
    for (const tex of textureCache.values()) tex.dispose();
    textureCache.clear();
  };
  return buildCosmeticGroup;
}

/* ---------------- display contexts ---------------- */

/** The display context each wardrobe slot would use in game. */
export function displayForSlot(slot) {
  switch (slot) {
    case 'head': return 'head';
    case 'mainhand': return 'thirdperson_righthand';
    case 'offhand': return 'thirdperson_lefthand';
    default: return 'gui';
  }
}

/* ---------------- adapter ---------------- */

function normalizeAssetRoot(root) {
  if (!root) return null;
  const url = new URL(root, document.baseURI);
  return url.pathname.endsWith('/') ? url : new URL(url.href + '/');
}

/** `starlight:models/sword.json` -> { namespace: 'starlight', path: 'models/sword.json' } */
export function splitSourceRef(ref) {
  if (!ref || typeof ref !== 'string') throw new Error('Missing source model reference');
  const idx = ref.indexOf(':');
  const namespace = idx === -1 ? 'minecraft' : ref.slice(0, idx);
  const path = (idx === -1 ? ref : ref.slice(idx + 1)).replace(/\\/g, '/').replace(/^\.?\//, '');
  if (!path) throw new Error(`Bad source model reference: ${ref}`);
  return { namespace, path };
}

/** `starlight:models/sword.json` -> `starlight:sword` (BMR model id). */
export function bmrModelId(sourceRef) {
  const { namespace, path } = splitSourceRef(sourceRef);
  const rel = path.replace(/^models\//, '').replace(/\.json$/i, '');
  return `${namespace}:${rel}`;
}

/** `starlight:models/sword.json` -> `assets/starlight/models/sword.json` */
export function sourceRefPath(sourceRef) {
  const { namespace, path } = splitSourceRef(sourceRef);
  return `assets/${namespace}/${path}`;
}

function collectMeshes(root) {
  const meshes = [];
  root.traverse((o) => { if (o.isMesh || o.isLineSegments) meshes.push(o); });
  return meshes;
}

function materialList(material) {
  return Array.isArray(material) ? material : [material];
}

// Optional Minecraft metadata absent from the deployed asset subset:
// 13 vanilla atlas JSONs + 3 .mcmeta files. BMR already falls back to its
// bundled pack for them, so skipping the fetch only removes console 404s.
const OPTIONAL_ASSET_METADATA = [/^assets\/minecraft\/atlases\/.*\.json$/i, /\.mcmeta$/i];

export function createModelLoader({
  backend = 'auto',
  assetRoot = null,
  viewerAssetRoot = './viewer-assets/',
  legacyBuilder = null,
  pathMap = undefined,
  animate = true,
  version = undefined,
  displayForSlot: displayForSlotFn = displayForSlot,
  fetchImpl = null,
  cacheReads = true,
  onTextureError = null,
} = {}) {
  const mode = ['auto', 'legacy', 'bmr'].includes(backend) ? backend : 'auto';
  const viewerRoot = new URL(viewerAssetRoot, document.baseURI);
  const legacy = legacyBuilder || createLegacyBuilder({ viewerAssetRoot: viewerRoot.href, onTextureError });

  let assetSource = null;
  let assetsPromise = null;
  const liveGroups = new Set();
  const reports = [];

  function prepareBmr() {
    if (!assetsPromise) {
      assetsPromise = (async () => {
        if (!assetRoot) throw new Error('createModelLoader: assetRoot is required for the bmr backend');
        assetSource = createStaticAssetSource({
          rootUrl: normalizeAssetRoot(assetRoot),
          pathMap,
          fetchImpl,
          cache: cacheReads,
          skipPaths: OPTIONAL_ASSET_METADATA,
        });
        return prepareAssets([assetSource.entry], { ignoreAtlases: true });
      })();
    }
    return assetsPromise;
  }

  async function convertedModel(item) {
    if (item?.convertedModel && item.convertedModel.source) return item.convertedModel;
    const modelPath = item?.model || item?.converted?.model;
    if (!modelPath) throw new Error('Item has no converted model');
    const rel = String(modelPath).replace(/^\.?\/?viewer-assets\//, '');
    const res = await fetch(new URL(rel, viewerRoot));
    if (!res.ok) throw new Error(`Converted model missing: ${modelPath}`);
    return res.json();
  }

  async function sourceRefFor(item) {
    if (item?.sourceRef) return item.sourceRef;
    if (item?.converted?.sourceRef) return item.converted.sourceRef;
    const model = await convertedModel(item);
    if (!model?.source) throw new Error(`Converted model has no source field: ${item?.model}`);
    return model.source;
  }

  function describeGroup(group) {
    let meshes = 0, triangles = 0;
    for (const o of collectMeshes(group)) {
      meshes += 1;
      const geo = o.geometry;
      if (!geo) continue;
      const pos = geo.attributes?.position;
      const idx = geo.index;
      triangles += (idx ? idx.count : pos ? pos.count : 0) / 3;
    }
    return { meshes, triangles: Math.round(triangles) };
  }

  function finish(group, backendUsed, report) {
    group.userData = { ...(group.userData || {}), dicesmpBackend: backendUsed, dicesmpReport: report };
    liveGroups.add(group);
    reports.push(report);
    return group;
  }

  async function loadBmr(item, { parent, display } = {}) {
    const assets = await prepareBmr();
    const started = performance.now();
    const sourceRef = await sourceRefFor(item);
    const rawPath = sourceRefPath(sourceRef);
    assetSource.beginItem(sourceRef);
    try {
      const bytes = await assetSource.read(rawPath);
      if (!bytes) throw new Error(`Source model not found: ${rawPath}`);
      const raw = JSON.parse(assetText(bytes));
      const id = bmrModelId(sourceRef);
      const resolved = await resolveModelData(assets, id);
      const group = await loadModel(assets, resolved, {
        parent,
        display,
        animate,
        ...(version ? { version } : {}),
      });
      const itemStats = assetSource.endItem() || { reads: 0, requests: 0, netBytes: 0, paths: new Map() };
      const geom = describeGroup(group);
      return finish(group, 'bmr', {
        id: item.key || item.id || id,
        backend: 'bmr',
        bmrAttempted: true,
        bmrError: null,
        display: display === undefined ? 'gui (default)' : display,
        modelId: id,
        sourceRef,
        ms: +(performance.now() - started).toFixed(1),
        ...geom,
        assetReads: itemStats.reads,
        assetRequests: itemStats.requests,
        netBytes: itemStats.netBytes,
        paths: [...itemStats.paths.entries()].map(([path, s]) => ({ path, ...s })),
      });
    } catch (e) {
      assetSource.endItem();
      throw e;
    }
  }

  async function loadLegacy(item, { parent, display } = {}) {
    const started = performance.now();
    const modelPath = item.model || item.converted?.model;
    const group = await legacy({ ...item, model: modelPath });
    if (parent) parent.add(group);
    const geom = describeGroup(group);
    return finish(group, 'legacy', {
      id: item.key || item.id || item.model,
      backend: 'legacy',
      bmrAttempted: false,
      bmrError: null,
      display: display === undefined ? null : display,
      ms: +(performance.now() - started).toFixed(1),
      ...geom,
    });
  }

  /** Load one wardrobe/corpus item. Returns a THREE.Group; never rejects for
   *  BMR failures when a legacy fallback exists (the report says what ran). */
  async function loadItem(item, { parent, display } = {}) {
    if (item == null) throw new Error('loadItem requires an item');
    let bmrError = null;
    if (mode !== 'legacy') {
      try {
        return await loadBmr(item, { parent, display });
      } catch (e) {
        bmrError = String(e?.message || e);
        if (!legacy) throw e;
      }
    }
    const group = await loadLegacy(item, { parent, display });
    group.userData.dicesmpReport.bmrAttempted = mode !== 'legacy';
    group.userData.dicesmpReport.bmrError = bmrError;
    return group;
  }

  /** Dispose one loaded group: geometries, materials, uncached textures. */
  function disposeItem(group) {
    if (!group) return;
    for (const o of collectMeshes(group)) {
      o.geometry?.dispose();
      for (const m of materialList(o.material)) {
        if (!m) continue;
        for (const u of Object.values(m.uniforms || {})) {
          if (u?.value?.isTexture && !u.value.userData?.cached) u.value.dispose();
        }
        m.dispose();
      }
    }
    group.removeFromParent();
    group.clear();
    liveGroups.delete(group);
  }

  /** Dispose every loaded group, then the BMR asset cache. */
  function disposeAll() {
    for (const g of [...liveGroups]) disposeItem(g);
    if (assetsPromise) {
      assetsPromise.then((assets) => {
        try { disposeCache(assets); } catch { /* already disposed */ }
      }).catch(() => {});
      assetsPromise = null;
    }
    if (legacy?.dispose) legacy.dispose();
  }

  return {
    mode,
    viewerRoot,
    loadItem,
    disposeItem,
    disposeAll,
    reports,
    prepare: prepareBmr,
    get lastReport() { return reports[reports.length - 1] || null; },
    get assetStats() { return assetSource?.stats || null; },
  };
}
