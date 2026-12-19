#!/usr/bin/env python3
"""Check that the site, 3D manifest and Worker item registry agree.

Run from anywhere:

    python tools/audit-registry.py

It verifies:
  * every Worker registry item exists in the cosmetics payload with the same
    key, slot and label, and in the same order;
  * every payload item has a model file, and every texture referenced by a
    model exists;
  * every catalogue display name maps to an item (label or alias) or is
    explicitly listed as unsupported;
  * unsupported names are actually displayed, and labels are unique per set.

Exit code 0 means parity is clean. No network access and no writes.
"""

import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SLOTS = {"head", "chest", "legs", "feet", "back", "mainhand", "offhand", "balloon"}


def load_registry():
    src = (ROOT / "worker/src/catalog-items.js").read_text(encoding="utf-8")
    marker = "export const ITEMS = {"
    body = src[src.index(marker) + len(marker):]
    body = body[:body.rindex("};")]
    return json.loads("{" + body + "}")


def main():
    html = (ROOT / "cosmetics.html").read_text(encoding="utf-8")
    match = re.search(r'<script id="cosmetic-data" type="application/json">(.*?)</script>', html, re.S)
    if not match:
        print("cosmetic-data payload not found in cosmetics.html")
        return 1
    payload = json.loads(match.group(1))
    by_id = {c["id"]: c for c in payload}
    registry = load_registry()
    manifest = json.loads((ROOT / "viewer-assets/manifest.json").read_text(encoding="utf-8"))

    problems = []
    stats = {"sets": 0, "items": 0, "payloadItems": 0, "modelsChecked": 0,
             "texturesChecked": 0, "unsupportedNames": 0, "dupeLabels": 0}

    # 1) Worker registry <-> site payload.
    for key, reg in registry.items():
        set_id = reg["setId"]
        stats["items"] += 1
        if set_id not in by_id:
            problems.append("registry set missing from payload: %s (%s)" % (set_id, key))
            continue
        hit = next((i for i in by_id[set_id].get("items") or [] if i["key"] == key), None)
        if not hit:
            problems.append("payload missing item %s" % key)
        else:
            if hit["slot"] != reg["slot"]:
                problems.append("slot mismatch %s: payload=%s worker=%s" % (key, hit["slot"], reg["slot"]))
            if hit["label"] != reg["label"]:
                problems.append("label mismatch %s: %r vs %r" % (key, hit["label"], reg["label"]))
        if reg["slot"] not in SLOTS:
            problems.append("bad slot %s: %s" % (key, reg["slot"]))
        if not re.fullmatch(r"[a-z0-9-]+:[a-z0-9_]+", key):
            problems.append("unexpected key shape: %s" % key)

    # 2) payload sets, duplicates, and registry order.
    for cosmetic in payload:
        stats["sets"] += 1
        items = cosmetic.get("items") or []
        stats["payloadItems"] += len(items)
        stats["unsupportedNames"] += len(cosmetic.get("unsupportedItems") or [])
        keys = [i["key"] for i in items]
        if len(keys) != len(set(keys)):
            problems.append("duplicate keys in payload set %s" % cosmetic["id"])
        labels = [i["label"] for i in items]
        if len(labels) != len(set(labels)):
            stats["dupeLabels"] += 1
            dupes = sorted({label for label in labels if labels.count(label) > 1})
            problems.append("duplicate item labels in %s: %s" % (cosmetic["id"], dupes))
        reg_keys = [k for k, v in registry.items() if v["setId"] == cosmetic["id"]]
        if reg_keys != keys:
            problems.append("registry order differs from payload for %s" % cosmetic["id"])

    # 3) payload <-> manifest, model + texture files.
    textures = set()
    for cosmetic in payload:
        man = manifest["sets"].get(cosmetic["id"]) or {}
        mitems = man.get("items") or []
        pitems = cosmetic.get("items") or []
        if [i["key"] for i in mitems] != [i["key"] for i in pitems]:
            problems.append("order/key divergence manifest vs payload for %s" % cosmetic["id"])
        for item in mitems:
            stats["modelsChecked"] += 1
            model_path = ROOT / "viewer-assets" / item["model"]
            if not model_path.is_file():
                problems.append("missing model file %s -> %s" % (item["key"], item["model"]))
                continue
            try:
                doc = json.loads(model_path.read_text(encoding="utf-8"))
            except Exception as exc:
                problems.append("unreadable model %s: %s" % (item["model"], exc))
                continue
            for tex in (doc.get("textures") or {}).values():
                tex = pathlib.PurePosixPath(tex).as_posix()
                textures.add(tex)
                if not (ROOT / "viewer-assets" / tex).is_file():
                    problems.append("missing texture for %s: %s" % (item["key"], tex))
        for item in pitems:
            if "model" not in item:
                problems.append("payload item has no model reference: %s" % item["key"])

    # 4) Every displayed catalogue name is equippable (label/alias) or unsupported.
    for cosmetic in payload:
        names = [n for g in (cosmetic.get("groups") or []) for n in g.get("items") or []]
        items = cosmetic.get("items") or []
        display_map = {i["label"]: i["key"] for i in items}
        for item in items:
            for alias in item.get("aliases") or []:
                if alias in display_map and display_map[alias] != item["key"]:
                    problems.append("alias collides with another label: %s / %s" % (cosmetic["id"], alias))
                display_map.setdefault(alias, item["key"])
        unsupported = set(cosmetic.get("unsupportedItems") or [])
        for name in names:
            if name not in display_map and name not in unsupported:
                problems.append("displayed name neither equippable nor unsupported: %s / %s"
                                % (cosmetic["id"], name))
        for name in unsupported:
            if name not in names:
                problems.append("unsupported name not displayed: %s / %s" % (cosmetic["id"], name))
            if name in display_map:
                problems.append("name both equippable and unsupported: %s / %s" % (cosmetic["id"], name))

    # 5) Registry set ids exist in both catalogue and manifest.
    for set_id in {r["setId"] for r in registry.values()}:
        if set_id not in manifest["sets"]:
            problems.append("registry set not in manifest: %s" % set_id)
        if set_id not in by_id:
            problems.append("registry set not in payload: %s" % set_id)

    stats["texturesChecked"] = len(textures)
    print(json.dumps(stats, indent=1))
    print("registry items: %d | payload items: %d | unsupported: %d | textures: %d"
          % (len(registry), stats["payloadItems"], stats["unsupportedNames"], len(textures)))
    if problems:
        print("PROBLEMS: %d" % len(problems))
        for problem in problems[:40]:
            print(" -", problem)
        return 1
    print("REGISTRY PARITY OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
