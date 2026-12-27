"""Pair each lightweight ascent with its own audited fallback graph.

Only public navigation coordinates, costs and the digests used to select
them are exported. The DLL, player traces and mesh caches never enter this
directory. Output is a map asset, not an executable plugin.
"""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import struct

BUILD = 27441198
BIOMES = "shore tropics roots mesa alpine caldera swamp kiln temple".split()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def pair(root, slot, stage, item):
    key = f"{slot:03}-{stage}"
    audit = json.loads((root / "release" / "audit" / (key + ".json")).read_bytes())
    scene = json.loads((root / "campaign" / f"{slot}.json").read_bytes())
    source = scene["sourceSceneSha256"]
    kind = BIOMES.index(audit["kind"])
    graph = (root / "release" / "preview" / "PeakTrailNavigator" / "Routes" / (key + ".ptn")).read_bytes()
    summary = (root / "web-lite" / "routes" / (key + ".pwl")).read_bytes()
    data = gzip.decompress(summary)
    g = gzip.decompress(graph)
    index = audit["index"]
    if (len(source) != 64 or len(data) > 256 * 1024 - 32 or len(graph) > 512 * 1024 or
            len(g) > 5 * 1024 * 1024 or scene["build"] != BUILD or scene["mapSlot"] != slot or
            (audit["build"], audit["slot"], audit["stage"], audit["source"]) != (BUILD, slot, stage, source) or
            (item["key"], item["kind"], item["source"], item["digest"]) != (key, audit["kind"], source, sha(summary)) or
            struct.unpack_from("<4sIHBB", data) != (b"PWL1", BUILD, slot, stage, kind) or data[16:48].hex() != source or
            struct.unpack_from("<4s8i", g) != (b"PTN3", BUILD, slot, stage, kind, index["count"],
                                               index["start"], 0, index["alternate"]) or
            sha(graph) != index["sha256"] or index["bytes"] != len(graph) or (kind + 1) // 2 != stage):
        raise ValueError(f"Unbound navigation source {key}")
    # The small file authenticates the companion without a global lookup.
    out = gzip.compress(b"PWL2" + data[4:48] + bytes.fromhex(sha(graph)) + data[48:], compresslevel=9, mtime=0)
    if len(out) > 65536:
        raise ValueError(f"Overview exceeds budget {key}")
    return (out, graph, dict(slot=slot, stage=stage, kind=kind, sceneSha256=source,
                             overview=sha(out), overviewBytes=len(out),
                             graph=sha(graph), graphBytes=len(graph)))


def write(path, data):
    if path.is_file() and path.read_bytes() == data:
        return
    tmp = path.with_suffix(path.suffix + ".writing")
    tmp.write_bytes(data)
    if sha(tmp.read_bytes()) != sha(data):
        raise ValueError("Failed to verify staged navigation asset")
    tmp.replace(path)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("survey", type=Path)
    parser.add_argument("asset_root", type=Path)
    parser.add_argument("catalog", type=Path)
    args = parser.parse_args()
    root = args.survey
    lite = json.loads((root / "web-lite" / "report.json").read_bytes())
    records = {r["key"]: r for r in lite["chapters"]}
    if lite["build"] != BUILD or lite["format"] != "PWL1" or len(records) != 1040 or len(lite["chapters"]) != 1040:
        raise ValueError("Unexpected lightweight map inventory")
    destination = args.asset_root / "maps" / "ascent" / str(BUILD)
    destination.mkdir(exist_ok=True, parents=True)
    rows = []
    for slot in range(208):
        for stage in range(5):
            key = f"{slot:03}-{stage}"
            summary, graph, info = pair(root, slot, stage, records[key])
            write(destination / (key + ".pwl"), summary)
            write(destination / (key + ".ptn"), graph)
            rows.append(info)
        if slot % 20 == 19:
            print("Verified", slot + 1, "map pairs", flush=True)
    manifest = dict(schemaVersion=1, gameBuildId=str(BUILD), overviewFormat="PWL2", graphFormat="PTN3", stages=rows)
    write(args.catalog, (json.dumps(manifest, separators=(",", ":")) + "\n").encode())
    print(len(rows), "stages", sum(row["overviewBytes"] for row in rows),
          "overview bytes", sum(row["graphBytes"] for row in rows), "on-demand bytes")


if __name__ == "__main__":
    main()
