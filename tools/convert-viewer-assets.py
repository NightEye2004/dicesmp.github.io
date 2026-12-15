"""Convert Server Nexo cosmetic models into browser-ready viewer-assets/.

Reads Minecraft JSON models + textures from ../Server Nexo/assets (untouched),
resolves parent chains and texture references, and writes simplified JSON
models + copied textures + manifest.json under ../viewer-assets/.
Run from the repository root:  python tools/convert-viewer-assets.py
"""
import json, pathlib, shutil, re
ROOT = pathlib.Path(__file__).resolve().parent.parent
ASSETS = ROOT / "Server Nexo" / "assets"
OUT = ROOT / "viewer-assets"
MODELS_OUT = OUT / "models"
TEX_OUT = OUT / "textures"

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

def pick_slot(names, slot):
    stems = [n[:-5] for n in names if n.endswith(".json")]
    def score_wing(s):
        if s in ("wing", "wings"): return 0
        if s.endswith("wings") or s.endswith("wing"): return 1
        if "wing" in s: return 2
        return 99
    def score_hat(s):
        if s == "hat": return 0
        if s.endswith("_hat") or s.endswith("hat"): return 1
        if "hat" in s and "thirdperson" not in s and "self" not in s: return 2
        return 99
    def bad_variant(s):
        return any(x in s for x in ("thirdperson", "_self", "dyeable", "normal"))
    def score_backpack(s):
        if "backpack" not in s: return 99
        if bad_variant(s): return 50
        return len(s)
    def score_balloon(s):
        if "balloon" not in s: return 99
        if bad_variant(s): return 50
        return len(s)
    def score_sword(s):
        if s == "sword": return 0
        if s.endswith("_sword"): return 1
        if s == "greatsword": return 2
        return 99
    scorers = {"wing": score_wing, "hat": score_hat, "backpack": score_backpack, "balloon": score_balloon, "sword": score_sword}
    fn = scorers[slot]
    ranked = sorted(stems, key=lambda s: (fn(s), len(s), s))
    best = ranked[0] if ranked else None
    return (best + ".json") if best and fn(best) < 90 else None

def load_model(ns, rel_path, seen=None):
    """rel_path like 'models/x/y.json' under namespace ns. Returns merged dict."""
    seen = seen or set()
    p = ASSETS / ns / rel_path
    if not p.exists() or str(p) in seen: return None
    seen.add(str(p))
    try: d = json.loads(p.read_text(encoding="utf-8", errors="ignore"))
    except Exception: return None
    parent = d.get("parent")
    merged = {}
    if parent:
        if ":" in parent:
            pns, ppath = parent.split(":", 1)
        else:
            pns, ppath = ns, parent
        prel = f"models/{ppath}.json" if not ppath.endswith(".json") else f"models/{ppath}"
        base = load_model(pns, prel, seen)
        if base: merged.update(base)
    # child overrides: textures merge (child wins), texture_size wins, elements win if present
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

copied = {}  # (ns,path) -> out rel path
def copy_texture(ns, path):
    key = (ns, path)
    if key in copied: return copied[key]
    src = ASSETS / ns / "textures" / (path + ".png")
    if not src.exists(): return None
    dst = TEX_OUT / ns / (path + ".png")
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, dst)
    rel = f"textures/{ns}/{path}.png"
    copied[key] = rel
    return rel

manifest = {}
warnings = []
for sid, (ns, sub) in PACKS.items():
    if ns is None: continue
    ddir = ASSETS / ns / sub
    if not ddir.exists(): continue
    names = [f.name for f in ddir.glob("*.json")]
    entry = {}
    for slot in ("wing", "hat", "backpack", "balloon", "sword"):
        fname = pick_slot(names, slot)
        if not fname: continue
        model = load_model(ns, f"{sub}/{fname}")
        if not model or not model.get("elements"): continue
        textures = model.get("textures", {})
        # collect used texture refs
        used = {}
        ok_faces = 0; total_faces = 0
        out_elements = []
        for el in model["elements"]:
            faces_out = {}
            for dirn, face in el.get("faces", {}).items():
                total_faces += 1
                tref = face.get("texture")
                resolved = resolve_tex_ref(tref, textures)
                if not resolved or ":" not in resolved:
                    continue
                tns, tpath = resolved.split(":", 1)
                rel = copy_texture(tns, tpath)
                if not rel: continue
                uv = face.get("uv")
                if not uv or len(uv) != 4: continue
                key = f"{tns}:{tpath}"
                used[key] = rel
                f_out = {"uv": uv, "texture": key}
                if face.get("rotation"): f_out["rotation"] = face["rotation"]
                if face.get("tintindex") is not None: f_out["tintindex"] = face["tintindex"]
                faces_out[dirn] = f_out; ok_faces += 1
            if not faces_out: continue
            e_out = {"from": el["from"], "to": el["to"], "faces": faces_out}
            if "rotation" in el: e_out["rotation"] = el["rotation"]
            if "shade" in el: e_out["shade"] = el["shade"]
            out_elements.append(e_out)
        if not out_elements:
            warnings.append(f"{sid}/{slot}: no usable faces ({fname})"); continue
        out_model = {
            "textureSize": model.get("texture_size") or [16, 16],
            "textures": used,
            "elements": out_elements,
            "source": f"{ns}:{sub}/{fname}",
        }
        odir = MODELS_OUT / sid; odir.mkdir(parents=True, exist_ok=True)
        (odir / f"{slot}.json").write_text(json.dumps(out_model), encoding="utf-8")
        entry[slot] = {"model": f"models/{sid}/{slot}.json", "sourceFile": fname, "faces": ok_faces}
    if entry: manifest[sid] = entry

(OUT / "manifest.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")
n_models = sum(len(v) for v in manifest.values())
print("sets with 3D:", len(manifest), "| models converted:", n_models)
for sid, e in manifest.items():
    print(sid, sorted(e.keys()))
print("textures copied:", len(copied))
print("warnings:", warnings[:10])
total = sum(f.stat().st_size for f in OUT.rglob("*") if f.is_file())
print("viewer-assets total MB:", round(total/1048576, 2))
