"""Build stage-local Web contacts from a verified offline navigation pack.

The survey PTN files already live in the map asset store. Keep every foot,
walk, jump, relay and climbing curve that connects two feet. A hanging-only
hand subtree is used by Unity's live collision casts, which browsers cannot do.
Drop only those subtrees. No ZIP entries are extracted to disk.
"""
import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import struct
import zipfile

import numpy as np


def require(ok, name):
    if not ok:
        raise ValueError("Invalid ascent data " + name)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def bounded(z, name, limit):
    info = z.getinfo("PeakTrailNavigator/Routes/" + name)
    require(0 < info.file_size <= 524288, name)
    raw = z.read(info)
    with gzip.GzipFile(fileobj=io.BytesIO(raw)) as stream:
        data = stream.read(limit + 1)
    require(len(data) <= limit, name)
    return data, sha(raw)


def reduce_contacts(buf, key):
    magic, build, slot, stage, kind, n, count, links = struct.unpack_from("<4s7I", buf)
    require(magic in (b"PTX2", b"PTX3") and 0 < n <= 250000 and count <= 1000000 and links <= 2400, key)
    width = 7 if kind == 8 else 5
    end = 64 + n + (width + 1) * count
    tail = end + 8 * links
    require(tail <= len(buf) and (tail == len(buf)) == (magic == b"PTX2"), key)
    children = np.frombuffer(buf, "u1", n + count, 64)
    planes = np.frombuffer(buf, "u1", width * count, 64 + n + count).reshape(width, count)
    require(children.sum() == count and (planes[0] <= 4).all(), key)
    parents = np.repeat(np.arange(n + count), children)
    require((parents < n + np.arange(count)).all(), key)
    # The old ID of each foot relative to the other feet never changes.
    # Only contact IDs in the raw portal list include hand nodes.
    feet = planes[0] != 1
    keep = feet.copy()
    work = np.flatnonzero(keep)
    for _ in range(65):
        rows = parents[work] - n
        rows = rows[rows >= 0]
        work = np.unique(rows[~keep[rows]])
        if not work.size:
            break
        keep[work] = True
    require(not work.size, key)
    all_rows = np.concatenate((np.ones(n, dtype=bool), keep))
    new_id = np.cumsum(all_rows, dtype=np.int64) - 1
    incoming = parents[keep]
    require(all_rows[incoming].all(), key)
    by_parent = np.bincount(new_id[incoming], minlength=int(all_rows.sum()))
    require((by_parent <= 255).all(), key)
    portals = np.frombuffer(buf, "<u4", links * 2, end)
    require((portals < n + count).all() and all_rows[portals].all(), key)
    require((planes[0, portals[portals >= n] - n] != 1).all(), key)
    rebuilt = b"".join((buf[:24], struct.pack("<I", int(keep.sum())), buf[28:64],
                         by_parent.astype("u1").tobytes(), planes[:, keep].tobytes(),
                         new_id[portals].astype("<u4").tobytes(), buf[tail:]))
    return rebuilt, int(feet.sum()), int(count - keep.sum())


def pack(z, spec, key):
    source, digest = bounded(z, key + ".ptn", 5 << 20)
    walk, _ = bounded(z, key + ".ptg", 512 << 10)
    contacts, _ = bounded(z, key + ".ptx", 4 << 20)
    identity = (27441198, spec["slot"], spec["stage"], spec["kind"])
    require(digest == spec["graph"] and source[:4] == b"PTN3"
            and struct.unpack_from("<4I", source, 4) == identity, key)
    require(walk[:4] == b"PTG1" and walk[4:24] == contacts[4:24] == source[4:24]
            and walk[28:60].hex() == contacts[32:64].hex() == digest, key)
    trimmed, feet, pruned = reduce_contacts(contacts, key)
    # Both inner headers also carry SHA-256 of the original compressed tree.
    raw = struct.pack("<4sI", b"PWC1", len(walk)) + walk + trimmed
    body = gzip.compress(raw, compresslevel=9, mtime=0)
    require(len(raw) <= 2 << 20 and len(body) <= 512 << 10, key)
    return body, feet, pruned


def write(path, body):
    if path.is_file() and path.read_bytes() == body:
        return
    tmp = path.with_suffix(path.suffix + ".building")
    with tmp.open("xb") as out:
        out.write(body)
    tmp.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pack", type=Path)
    parser.add_argument("maps", type=Path)
    args = parser.parse_args()
    manifest = json.loads((args.maps / "ascent.27441198.json").read_bytes())
    rows = manifest["stages"]
    require(len(rows) == 1040 and str(manifest["gameBuildId"]) == "27441198", "manifest")
    out = args.maps / "footing" / "27441198"
    out.mkdir(exist_ok=True, parents=True)
    entries = []
    removed = 0
    with zipfile.ZipFile(args.pack) as z:
        require(len(set(z.namelist())) == len(z.namelist()), "duplicate archive names")
        for i, spec in enumerate(rows):
            slot, stage = divmod(i, 5)
            key = f"{slot:03}-{stage}"
            require((slot, stage) == (spec["slot"], spec["stage"]), key)
            body, feet, drop = pack(z, spec, key)
            write(out / (key + ".pwc"), body)
            entries.append(dict(graph=spec["graph"], bytes=len(body), sha256=sha(body), feet=feet))
            removed += drop
            if i % 200 == 199:
                print("Built", i + 1, flush=True)
    report = dict(schemaVersion=1, gameBuildId="27441198", format="PWC1", stages=entries)
    write(args.maps / "footing.27441198.json", (json.dumps(report, separators=(",", ":")) + "\n").encode())
    print("Stages", len(entries), "extra feet", sum(r["feet"] for r in entries),
          "hanging-only samples removed", removed, "bytes", sum(r["bytes"] for r in entries),
          "max", max(r["bytes"] for r in entries))


if __name__ == "__main__":
    main()
