"""Convert Server Nexo cosmetic models into browser-ready viewer-assets/.

Reads Minecraft JSON models + textures from ../Server Nexo/assets (untouched),
resolves parent chains and texture references, and writes:
  - viewer-assets/manifest.json          (per-set items: key/slot/label/model)
  - viewer-assets/models/<set>/<stem>.json (converted models, one per item)
  - viewer-assets/textures/**            (copied textures, deduped)
  - viewer-assets/armor/<set>/*.png      (armor layer textures, for reference)
  - worker/src/catalog-items.js          (server-side item registry)
  - cosmetics.html payload `items`       (per-set equippable item list)

Item identity is the canonical model stem (animation stages collapsed).
Catalogue names are matched to model stems by token similarity after
stripping the set-name prefix and variant words (self/normal/dyeable/
blocking/cast/stage numbers). Unmatched catalogue names are reported and
rendered in the UI as unsupported (no Equip button) — no phantom items
are created from unmapped model files.

Run from the repository root:  python tools/convert-viewer-assets.py
"""
import json, pathlib, shutil, re
from collections import defaultdict

try:
    from PIL import Image
except ImportError:  # only needed when cropping animated textures
    Image = None

ROOT = pathlib.Path(__file__).resolve().parent.parent
ASSETS = ROOT / "Server Nexo" / "assets"
OUT = ROOT / "viewer-assets"
MODELS_OUT = OUT / "models"
TEX_OUT = OUT / "textures"
ARMOR_OUT = OUT / "armor"

PACKS = {
 "set-starlight": ("starlight", "models"), "set-voidtech": ("voidtech_pack", "models"),
 "set-demon-lord": ("demon_lord", "models"), "set-radiance": ("radiance_collection", "models"),
 "set-cardael": ("plny_cardael_set", "models"), "set-loki": ("elitecreatures", "models/loki_animated"),
 "set-mariposa-requiem": ("mariposa_requiem", "models"), "set-luxentura-zeraphylex": ("luxentura_zeraphylex", "models"),
 "set-phoenix-mecha-sovereign": ("phoenixmechasovereign", "models"), "set-darkflame": ("elitecreatures", "models/darkflame_animated_weapon_set"),
 "set-voidfang-paragon": ("voidfang_paragon", "models"), "set-valentine": ("valentineset", "models"),
 "set-pi-ata-party": ("plny_pinata_party_set", "models"), "set-aetherburn": ("aetherburn_pack", "models"),
 "set-oni-no-noroi": ("oni_no_noroi", "models"), "set-frostfang-mecha-imperium": ("frostfang_mecha_imperium", "models"),
 "set-celestial-fox-arsenal": ("celestial_fox_arsenal", "models"), "set-moonveil-fairy": ("moonveil_fairy_set", "models"),
 "set-crystalline-core": ("crystalline_core_pack", "models"), "set-optimus-awakens": ("optimus_awakens", "models"),
 "set-malevolent-shrine": ("elitecreatures", "models/malevolent_shrine_animated_weapon_set"),
 "set-halloween-candlelight": ("halloween_candlelight", "models"), "set-asura": ("elitecreatures", "models/asura_animated_weapon"),
 "set-bloodrose-vampire": ("bloodrose_vampire", "models"), "set-chronicles": ("chronicles_animated_weapon_set", "models"),
 "set-cosmo": ("cosmo_pack", "models"), "set-eagle-ascendant": ("eagle_ascendant", "models"),
 "set-eternal-bones": ("plny_eternal_bones_set", "models"), "set-furnace-gearworks": ("furnace_gearworks", "models"),
 "set-golden-christmas": ("golden_christmas", "models"), "set-magic-paw": ("plny_magicpawset", "models"),
 "set-moondark": ("moondark", "models"), "set-soul-skull": ("3b_soul_skull", "models"),
 "set-thunderbolt": ("thunderboltset", "models"), "set-twilight-of-ender": (None, None),
 "set-unicorn-cosmetics": ("unicorn_cosmetics", "models/cosmetics"),
 "set-abyssal-knight": ("abyssal_knight", "models"), "set-frostbite": ("frostbite", "models"),
 "set-parasitic-roots": ("parasitic_roots", "models"), "set-steampunk": (None, None),
}

WEAPON_STEMS = {
 "sword","axe","battle_axe","bow","crossbow","dagger","hammer","mace","rapier_sword","scythe",
 "spear","staff","trident","blade","greatsword","greataxe","baton","gauntlet","halberd","sickle",
 "claw","claws","bouquet","gun",
}
TOOL_STEMS = {"pickaxe","shovel","hoe","fishing_rod"}
# stage/variant suffixes collapsed into the canonical item
STAGE_SUFFIX = re.compile(r"(_0|_1|_2|_cast|_charged|_blocking|_throwing)$")

VARIANT_TOKENS = {"thirdperson", "self", "dyeable", "normal", "normal2", "cosmetics"}

def canonical_stem(stem, set_id):
    s = stem.lower()
    # set-specific prefixes (golden christmas gold_* files, unicorn_*)
    for pref in ("gold_", "unicorn_"):
        if s.startswith(pref): s = s[len(pref):]
    # collapse animation stages for bows/crossbows/fishing rods only;
    # wing_1 stays distinct (catalogue lists Wings + Wings 1 separately)
    base = re.sub(r"(_0|_1|_2)$", "", s)
    if base in ("bow", "crossbow"):
        s = base
    if s.endswith("_cast"): s = s[:-5]
    if s.endswith("_charged"): s = s[:-8]
    if s.endswith("_throwing"): s = s[:-9]
    if s.endswith("_blocking"): s = s[:-9]
    # collapse render/dye variants onto the base item (thirdperson/self/dyeable files)
    parts = s.split("_")
    while parts and parts[-1] in VARIANT_TOKENS:
        parts.pop()
    parts = [p for p in parts if p not in ("cosmetics",)]
    return "_".join(parts) if parts else s

def classify(stem):
    s = stem.lower()
    c = canonical_stem(s, None)
    if "wing" in s: return ("back", c)
    if "backpack" in s or s == "back": return ("back", c)
    if "balloon" in s: return ("balloon", c)
    if "shield" in s: return ("offhand", "shield")
    if "hat" in s or s in ("helmet_cosmetics", "crown", "winged_helm") or s.endswith("_hat"): return ("head", c)
    if c in WEAPON_STEMS or c in TOOL_STEMS: return ("mainhand", c)
    if any(s == w or s.endswith("_" + w) for w in WEAPON_STEMS): return ("mainhand", c)
    if s in ("chest", "chest_opening", "key", "crate") or "crate" in s: return (None, c)
    return (None, c)

def load_model(ns, rel_path, seen=None):
    seen = seen or set()
    p = ASSETS / ns / rel_path
    if not p.exists() or str(p) in seen: return None
    seen.add(str(p))
    try: d = json.loads(p.read_text(encoding="utf-8", errors="ignore"))
    except Exception: return None
    parent = d.get("parent")
    merged = {}
    if parent:
        if ":" in parent: pns, ppath = parent.split(":", 1)
        else: pns, ppath = ns, parent
        prel = f"models/{ppath}.json" if not ppath.endswith(".json") else f"models/{ppath}"
        base = load_model(pns, prel, seen)
        if base: merged.update(base)
    if "textures" in d:
        t = dict(merged.get("textures", {})); t.update(d["textures"]); merged["textures"] = t
    if "texture_size" in d: merged["texture_size"] = d["texture_size"]
    if "elements" in d: merged["elements"] = d["elements"]
    return merged

def resolve_tex_ref(ref, textures, depth=0):
    if depth > 6 or ref is None: return None
    if isinstance(ref, str) and ref.startswith("#"):
        nxt = textures.get(ref[1:])
        return resolve_tex_ref(nxt, textures, depth + 1) if nxt else None
    return ref

copied = {}
animated_cropped = set()

def animation_frame0_box(src):
    """Return the crop box for an animated texture's first frame, else None.

    Minecraft animated PNGs are vertical strips of square frames (or frames of
    the size declared in the sibling <name>.png.mcmeta `animation` object).
    The browser viewer renders static textures, so one complete frame must be
    emitted rather than the whole strip. Source files are never modified.
    """
    meta_path = src.with_name(src.name + ".mcmeta")
    if not meta_path.exists():
        return None
    try:
        meta = json.loads(meta_path.read_text(encoding="utf-8-sig"))
    except Exception:
        return None
    anim = meta.get("animation") if isinstance(meta, dict) else None
    if not isinstance(anim, dict):
        return None
    if Image is None:
        raise RuntimeError("Pillow is required to crop animated texture " + str(src))
    with Image.open(src) as im:
        w, h = im.size
    fw = anim.get("width", w)
    fh = anim.get("height", fw)
    if not isinstance(fw, int) or fw <= 0:
        fw = w
    if not isinstance(fh, int) or fh <= 0:
        fh = fw
    if fw != w:
        # Not a full-width vertical strip; leave as-is rather than guess.
        return None
    if fh <= 0 or h < fh or h % fh != 0:
        return None
    frames = anim.get("frames")
    idx = 0
    if isinstance(frames, list) and frames:
        first = frames[0]
        if isinstance(first, int):
            idx = first
        elif isinstance(first, dict) and isinstance(first.get("index"), int):
            idx = first["index"]
    total = h // fh
    idx = max(0, min(idx, total - 1))
    if total == 1 and idx == 0:
        return None  # single-frame sheet: copying the PNG unchanged is exact
    return (0, idx * fh, fw, (idx + 1) * fh)

def copy_texture(ns, path):
    key = (ns, path)
    if key in copied: return copied[key]
    src = ASSETS / ns / "textures" / (path + ".png")
    if not src.exists(): return None
    dst = TEX_OUT / ns / (path + ".png")
    dst.parent.mkdir(parents=True, exist_ok=True)
    frame = animation_frame0_box(src)
    if frame:
        with Image.open(src) as im:
            im.crop(frame).save(dst)
        animated_cropped.add(key)
    else:
        shutil.copyfile(src, dst)
    rel = f"textures/{ns}/{path}.png"
    copied[key] = rel
    return rel

def tokens_of(s):
    return [t for t in re.split(r"[^a-z0-9]+", s.lower()) if t]

STOPWORDS = {"cosmetics", "cosmetic", "self", "normal", "dyeable", "blocking", "cast", "charged", "throwing"}

def name_tokens(name, set_title):
    toks = tokens_of(name)
    title_toks = tokens_of(set_title)
    joined = "".join(title_toks)
    # strip leading set-title words, handling spaced titles ("Star Light"
    # for set "Starlight") by consuming tokens whose concatenation is a
    # prefix of the joined title.
    consumed = ""
    i = 0
    while i < len(toks) and (joined.startswith(consumed + toks[i]) or (consumed + toks[i]) == joined[:len(consumed) + len(toks[i])]):
        if joined.startswith(consumed + toks[i]):
            consumed += toks[i]; i += 1
            if consumed == joined: break
        else:
            break
    toks = toks[i:]
    raw = [t for t in toks if t not in STOPWORDS]
    # "Wings 1" is a distinct catalogue item (wing_1 model), unlike stage
    # numbers on bows/crossbows or render variants ("Wings Cosmetics
    # Normal 2"), so keep its trailing number for exact matching.
    if len(raw) == 2 and raw[0] == "wings" and re.fullmatch(r"\d+", raw[1]):
        return ["wing", raw[1]]
    out = []
    for t in raw:
        if re.fullmatch(r"\d+", t): continue
        out.append("wing" if t in ("wings",) else t)
    return out

def stem_tokens(canon):
    parts = [p for p in canon.split("_") if p]
    return ["wing" if p == "wings" else p for p in parts]

# --- catalogue payload ---
cos_html = ROOT / "cosmetics.html"
html_text = cos_html.read_text(encoding="utf-8")
pm = re.search(r'(<script id="cosmetic-data" type="application/json">\n)(.*?)(\n</script>)', html_text, re.S)
catalogue = {d["id"]: d for d in json.loads(pm.group(2))}

manifest = {"version": 2, "sets": {}, "armor": {}}
report = []
registry = {}  # itemKey -> {setId, slot, label}

for sid, (ns, sub) in PACKS.items():
    entry = catalogue.get(sid, {})
    title = entry.get("title", sid)
    if ns is None:
        no_pack_names = [n for g in entry.get("groups", []) for n in g["items"]]
        manifest["sets"][sid] = {"items": [], "unsupported": no_pack_names}
        report.append(f"{sid}: NO PACK FOLDER")
        continue
    ddir = ASSETS / ns / sub
    files = sorted(f.name for f in ddir.glob("*.json")) if ddir.exists() else []
    # also include models/item/*.json variants (some packs), top-level wins on stem clash
    by_stem = {}
    for fn in files:
        by_stem.setdefault(fn[:-5], (sub, fn))
    item_dir = ddir / "item"
    if item_dir.exists():
        for f in sorted(item_dir.glob("*.json")):
            by_stem.setdefault(f.name[:-5], (f"{sub}/item", f.name))
    # classify + canonicalize
    candidates = {}  # canonical -> {slot, files:[(subp,fn)]}
    for stem, (subp, fn) in by_stem.items():
        slot, canon = classify(stem)
        if slot is None: continue
        # skip thirdperson/self/dyeable duplicate model files when a base exists
        low = stem.lower()
        if any(x in low for x in ("thirdperson", "_self", "dyeable")) and canon not in [c for c in candidates]:
            # keep only if no base file exists at all for this canonical
            if any(classify(s)[1] == canon and not any(x in s.lower() for x in ("thirdperson", "_self", "dyeable")) for s in by_stem):
                continue
        candidates.setdefault(canon, {"slot": slot, "files": []})["files"].append((subp, fn))
    # pick representative file per canonical: exact stem match preferred, else shortest name
    reps = {}
    for canon, info in candidates.items():
        exact = [f for f in info["files"] if f[1][:-5].lower() == canon]
        chosen = exact[0] if exact else sorted(info["files"], key=lambda t: len(t[1]))[0]
        reps[canon] = (info["slot"], chosen)
    # match catalogue names -> canonical stems
    cat_names = []
    for g in entry.get("groups", []):
        for item_name in g["items"]:
            cat_names.append((item_name, g["title"]))
    matched = {}  # canon -> best label
    aliases = {}  # canon -> every catalogue name that maps to it
    unmatched = []
    for item_name, group_title in cat_names:
        ntoks = name_tokens(item_name, title)
        best, best_score = None, -1
        for canon in reps:
            stoks = stem_tokens(canon)
            inter = len(set(ntoks) & set(stoks))
            score = inter * 10 - abs(len(ntoks) - len(stoks))
            if set(ntoks) == set(stoks): score += 100
            if score > best_score:
                best, best_score = canon, score
        if best is not None and best_score >= 5:
            aliases.setdefault(best, []).append(item_name)
            # label preference: shortest catalogue name mapping to this canonical
            cur = matched.get(best)
            if cur is None or len(item_name) < len(cur):
                matched[best] = item_name
        else:
            unmatched.append(item_name)
    # sets with no catalogue item names (Abyssal Knight/Frostbite/Parasitic
    # Roots were added without item lists): derive items from the pack's
    # canonical models directly, with generated labels.
    if not cat_names:
        for canon in reps:
            matched.setdefault(canon, f"{title} " + " ".join(p.capitalize() for p in canon.split("_")))
    # build registry items (only matched), convert representative models
    items = []
    for canon, label in sorted(matched.items(), key=lambda kv: kv[1].lower()):
        slot, (subp, fn) = reps[canon]
        model = load_model(ns, f"{subp}/{fn}")
        if not model or not model.get("elements"):
            unmatched.extend(aliases.get(canon, [label])); continue
        textures = model.get("textures", {})
        used = {}; out_elements = []
        for el in model["elements"]:
            faces_out = {}
            for dirn, face in el.get("faces", {}).items():
                resolved = resolve_tex_ref(face.get("texture"), textures)
                if not resolved or ":" not in resolved: continue
                tns, tpath = resolved.split(":", 1)
                rel = copy_texture(tns, tpath)
                if not rel: continue
                uv = face.get("uv")
                if not uv or len(uv) != 4: continue
                key = f"{tns}:{tpath}"
                used[key] = rel
                fo = {"uv": uv, "texture": key}
                if face.get("rotation"): fo["rotation"] = face["rotation"]
                faces_out[dirn] = fo
            if not faces_out: continue
            eo = {"from": el["from"], "to": el["to"], "faces": faces_out}
            if "rotation" in el: eo["rotation"] = el["rotation"]
            out_elements.append(eo)
        if not out_elements:
            unmatched.extend(aliases.get(canon, [label])); continue
        item_key = f"{sid}:{canon}"
        odir = MODELS_OUT / sid; odir.mkdir(parents=True, exist_ok=True)
        # Minecraft model UVs are always in 0-16 space relative to the full
        # texture, whatever the image resolution. Blockbench's `texture_size`
        # is editor metadata (some sets declare 48, 64, ... while still using
        # 0-16 UVs); forwarding it made the viewer divide UVs by that value
        # and sample only a corner of each texture. Always emit the UV basis.
        out_model = {"textureSize": [16, 16], "textures": used,
                     "elements": out_elements, "source": f"{ns}:{subp}/{fn}"}
        (odir / f"{canon}.json").write_text(json.dumps(out_model), encoding="utf-8")
        item = {"key": item_key, "slot": slot, "label": label, "model": f"models/{sid}/{canon}.json", "sourceFile": fn}
        alias_names = [n for n in aliases.get(canon, []) if n != label]
        if alias_names: item["aliases"] = alias_names
        items.append(item)
        registry[item_key] = {"setId": sid, "slot": slot, "label": label}
    slot_primary = {}
    for it in items:
        slot_primary.setdefault(it["slot"], it["model"])
    manifest["sets"][sid] = {"items": items, "unsupported": unmatched, **{f"primary_{k}": v for k, v in slot_primary.items()}}
    # armor layer textures (copied for future use; no items registered yet)
    armor_dir = ASSETS / ns / "textures" / "armor"
    layers = {}
    if armor_dir.exists():
        for f in sorted(armor_dir.glob("*.png")):
            low = f.name.lower()
            if "icon" in low: continue
            if "layer_1" in low or low.endswith("armor_1.png"): layers["layer1"] = f
            if "layer_2" in low or low.endswith("armor_2.png"): layers["layer2"] = f
    if layers:
        adir = ARMOR_OUT / sid; adir.mkdir(parents=True, exist_ok=True)
        entry_a = {}
        for k, f in layers.items():
            dest = adir / f.name
            shutil.copyfile(f, dest)
            entry_a[k] = f"armor/{sid}/{f.name}"
        manifest["armor"][sid] = entry_a
    report.append(f"{sid}: items={len(items)} unsupported={len(unmatched)} modelsInPack={len(by_stem)}")

(OUT / "manifest.json").write_text(json.dumps(manifest, indent=1, ensure_ascii=False), encoding="utf-8")
# worker registry
wdir = ROOT / "worker" / "src"; wdir.mkdir(parents=True, exist_ok=True)
(wdir / "catalog-items.js").write_text(
    "// Generated by tools/convert-viewer-assets.py — item registry (key -> {setId, slot, label}).\n"
    "export const ITEMS = " + json.dumps(registry, indent=2, ensure_ascii=False) + ";\n", encoding="utf-8")
# inject items into cosmetics.html payload
for d in json.loads(pm.group(2)):
    ms = manifest["sets"].get(d["id"], {})
    d["items"] = ms.get("items", [])
    d["unsupportedItems"] = ms.get("unsupported", [])
new_json = json.dumps(json.loads(pm.group(2)), ensure_ascii=False, indent=1)
# rebuild from catalogue order with items injected
patched = []
for d in json.loads(pm.group(2)):
    ms = manifest["sets"].get(d["id"], {})
    d = dict(d); d["items"] = ms.get("items", []); d["unsupportedItems"] = ms.get("unsupported", [])
    patched.append(d)
new_json = json.dumps(patched, ensure_ascii=False, indent=1).replace("</script", "<\\/script")
html_text = html_text[:pm.start(2)] + new_json + html_text[pm.end(2):]
cos_html.write_text(html_text, encoding="utf-8")
total_items = sum(len(v["items"]) for v in manifest["sets"].values())
total_unsupported = sum(len(v["unsupported"]) for v in manifest["sets"].values())
report.append(f"\nTOTAL registry items: {total_items} | unsupported catalogue names: {total_unsupported} | textures copied: {len(copied)} | animated textures cropped to frame 0: {len(animated_cropped)}")
(OUT / "convert-report.txt").write_text("\n".join(report), encoding="utf-8")
print("\n".join(report[-3:]))
