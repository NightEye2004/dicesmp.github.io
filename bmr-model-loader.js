/* BMR model loader support: a read-only static asset entry for a
 * Minecraft-style asset tree, plus a small path map.
 *
 * The entry is the minimal `AssetSource` shape block-model-renderer accepts:
 *   { read(file) -> Uint8Array | string | Blob | null }
 *
 * `list()` is deliberately not implemented: with `prepareAssets(..., {
 * ignoreAtlases: true })` the library never needs a directory listing
 * (verified by Agent A's static-source prototype).
 *
 * Dev root:  E:/Coding/DiceSMP website/Server Nexo  (served under the HTTP root)
 * Prod root: a generated subset directory next to the site files, e.g. ./mc-assets
 * Both roots contain `assets/<namespace>/...`, so the pack's own namespaces and
 * the pack's `minecraft` namespace resolve with the identity path map. The map
 * exists for production subsets that flatten or rename directories.
 */

const textDecoder = new TextDecoder();

/** Identity map: the Server Nexo tree already has the `assets/<ns>/...` layout. */
export const IDENTITY_PATH_MAP = Object.freeze({});

/**
 * Apply a path map to a requested asset path.
 * Keys are exact paths or directory prefixes (ending in "/"); values are the
 * replacement path or prefix. Unmapped paths pass through unchanged.
 */
export function mapAssetPath(file, pathMap = IDENTITY_PATH_MAP) {
  let path = String(file).replace(/\\/g, '/').replace(/^\.?\//, '');
  if (Object.prototype.hasOwnProperty.call(pathMap, path)) return pathMap[path];
  // Longest directory prefix wins, so nested overrides are possible.
  let best = null;
  for (const key of Object.keys(pathMap)) {
    if (!key.endsWith('/')) continue;
    if (path.startsWith(key) && (!best || key.length > best.length)) best = key;
  }
  if (best) path = pathMap[best] + path.slice(best.length);
  return path;
}

/**
 * Create a read-only asset entry over a static HTTP directory.
 *
 * @param {object} opts
 * @param {string} opts.rootUrl  Directory that contains `assets/` (trailing slash optional).
 * @param {object} [opts.pathMap] Exact/prefix path aliases (see mapAssetPath).
 * @param {Function} [opts.fetchImpl] Fetch implementation (defaults to global fetch).
 * @param {boolean} [opts.cache=true] Memoize reads for the session.
 * @param {RegExp[]} [opts.skipPaths] Patterns tested against the mapped path: a
 *   match is never fetched and reads as missing (null), exactly like a 404,
 *   so callers fall back to their bundled assets. Memoized like other reads.
 * @returns {{ read: (file: string) => Promise<Uint8Array|null>, entry: {read: Function}, stats: object, beginItem: Function, endItem: Function, reset: Function, root: URL }}
 */
export function createStaticAssetSource({
  rootUrl,
  pathMap = IDENTITY_PATH_MAP,
  fetchImpl = null,
  cache = true,
  skipPaths = [],
} = {}) {
  if (!rootUrl) throw new Error('createStaticAssetSource requires rootUrl');
  let root = new URL(rootUrl, document.baseURI);
  if (!root.pathname.endsWith('/')) root = new URL(root.href + '/');
  const doFetch = fetchImpl || ((...args) => fetch(...args));

  const memo = new Map(); // path -> Promise<Uint8Array|null>
  const stats = {
    requests: 0,   // network fetches (cache misses)
    hits: 0,       // memoized reads
    bytes: 0,      // bytes actually fetched
    missing: 0,    // 404/non-ok responses and skipped paths
    perPath: new Map(), // path -> { requests, bytes, status }
  };
  let current = null; // active per-item record

  function record(path, { netBytes = 0, request = 0, status = 'hit' } = {}) {
    const p = stats.perPath.get(path) || { requests: 0, bytes: 0, reads: 0, status: null };
    p.reads += 1;
    p.requests += request;
    p.bytes += netBytes;
    if (status !== 'hit') p.status = status;
    stats.perPath.set(path, p);
    if (current) {
      current.reads += 1;
      current.requests += request;
      current.netBytes += netBytes;
      if (status !== 'hit') current.paths.set(path, { status, bytes: netBytes });
      else current.paths.set(path, { status: 'hit', bytes: 0 });
    }
  }

  async function read(file) {
    const path = mapAssetPath(file, pathMap);
    if (cache && memo.has(path)) {
      stats.hits += 1;
      record(path, { status: 'hit' });
      return memo.get(path);
    }
    const task = (async () => {
      if (skipPaths.some((pattern) => pattern.test(path))) {
        stats.missing += 1;
        record(path, { status: 'skipped' });
        return null; // never fetched: reads as missing, like a 404.
      }
      const url = new URL(path, root);
      let res;
      try {
        res = await doFetch(url);
      } catch (e) {
        stats.missing += 1;
        record(path, { request: 1, status: 'network-error' });
        return null;
      }
      stats.requests += 1;
      if (!res.ok) {
        stats.missing += 1;
        record(path, { request: 1, status: res.status });
        return null; // 404 (or any non-ok) must read as "missing" so BMR
                     // can fall back to its bundled asset pack.
      }
      const buf = new Uint8Array(await res.arrayBuffer());
      stats.bytes += buf.byteLength;
      record(path, { request: 1, netBytes: buf.byteLength, status: 'ok' });
      return buf;
    })();
    if (cache) memo.set(path, task);
    return task;
  }

  function beginItem(label) {
    current = { label, reads: 0, requests: 0, netBytes: 0, paths: new Map(), started: performance.now() };
    return current;
  }

  function endItem() {
    if (!current) return null;
    const done = current;
    done.ms = performance.now() - done.started;
    current = null;
    return done;
  }

  function reset() {
    stats.requests = 0; stats.hits = 0; stats.bytes = 0; stats.missing = 0; stats.perPath.clear();
    memo.clear();
  }

  const entry = { read };
  return { read, entry, stats, beginItem, endItem, reset, root, pathMap };
}

/** Decode an asset buffer as UTF-8 text. */
export function assetText(buf) {
  return typeof buf === 'string' ? buf : textDecoder.decode(buf);
}
