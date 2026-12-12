#!/usr/bin/env python3
"""Permission-gated direct UFCStats acquisition; never bypass access controls."""
import argparse
from datetime import datetime, timezone
from pathlib import Path
import re
import sqlite3
import subprocess
import time
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

from scripts.ufcstats_html_import import MAX_BYTES, Tree, detail_link, extract, d1_snapshot_sql

HOST = "https://www.ufcstats.com"
SOURCE = "https://ufcstats.com"
ID = re.compile(r"[0-9a-f]{16}")
MAX_REQUESTS = 80
ROOT = Path(__file__).resolve().parents[1]
MIGRATION = ROOT / "apps/web/migrations/0003_ufcstats_snapshots.sql"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def source_url(kind, provider_id):
    if kind not in ("event", "fighter", "fight") or not ID.fullmatch(provider_id):
        raise ValueError("Invalid UFCStats detail identity")
    return f"{SOURCE}/{kind}-details/{provider_id}"


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def direct_get(kind, provider_id):
    source = source_url(kind, provider_id)
    request = Request(source.replace(SOURCE, HOST, 1), headers={
        "User-Agent": "iLoreto-Sports-Radar/1.0 (authorized UFCStats ingestion)",
        "Accept": "text/html",
    })
    try:
        with build_opener(NoRedirect()).open(request, timeout=20) as response:
            if response.status != 200 or response.headers.get_content_type() != "text/html":
                raise ValueError("UFCStats did not return HTML")
            raw = response.read(MAX_BYTES + 1)
    except HTTPError as exc:
        raise ValueError(f"UFCStats HTTP {exc.code}; acquisition stopped without retry") from exc
    if len(raw) > MAX_BYTES:
        raise ValueError("UFCStats HTML exceeds limit")
    body = raw.decode("utf-8-sig")
    if re.search(r"checking your browser|this site requires javascript|verify you are human|cf-chl-|challenge-platform", body, re.I):
        raise ValueError("UFCStats browser verification; acquisition stopped")
    return raw, utc_now()


def event_fights(raw):
    tree = Tree()
    tree.feed(raw.decode("utf-8-sig"))
    tree.close()
    # UFCStats event rows carry data-link; accept only canonical fight IDs.
    found = []
    for node in tree.root.walk("tr"):
        item = detail_link(node.attrs.get("data-link"))
        if item and item["type"] == "fight":
            found.append(item["id"])
        for anchor in node.walk("a"):
            item = detail_link(anchor.attrs.get("href"))
            if item and item["type"] == "fight":
                found.append(item["id"])
    result = list(dict.fromkeys(found))
    if not result:
        raise ValueError("No recognized fight links on UFCStats event page")
    return result


def harvest(seeds, permission_reference, fetch=direct_get, pause=time.sleep):
    """All-or-nothing acquisition and normalization; no writes on source failure."""
    if not permission_reference or not permission_reference.strip():
        raise ValueError("Documented source authorization is required")
    queue = list(dict.fromkeys(seeds))
    if not queue or len(queue) > MAX_REQUESTS:
        raise ValueError("Invalid request count")
    seen, snapshots = set(), []
    while queue:
        kind, provider_id = queue.pop(0)
        source = source_url(kind, provider_id)
        if (kind, provider_id) in seen:
            continue
        if len(seen) >= MAX_REQUESTS:
            raise ValueError("UFCStats request budget exhausted")
        if seen:
            pause(2)
        seen.add((kind, provider_id))
        raw, captured_at = fetch(kind, provider_id)
        if kind == "event":
            queue.extend(("fight", x) for x in event_fights(raw))
            continue
        data = extract(raw, source, captured_at)
        if kind == "fighter":
            if not any(m["value"] is not None for m in data["normalizedMetrics"].values()):
                raise ValueError("No recognized fighter statistics")
        else:
            queue.extend(("fighter", f["id"]) for f in data["fighters"])
            if data["statisticsAvailable"] and not data["normalizedStatistics"]["rows"]:
                raise ValueError("Fight statistics layout could not be normalized")
        snapshots.append(data)
    if not snapshots:
        raise ValueError("No UFCStats snapshots acquired")
    return snapshots


def validated_sql(snapshots):
    migration = MIGRATION.read_text(encoding="utf-8")
    sql = migration + "\n" + "\n".join(d1_snapshot_sql(data) for data in snapshots) + "\n"
    with sqlite3.connect(":memory:") as db:
        db.executescript(sql)
        if db.execute("SELECT count(*) FROM ufcstats_snapshots").fetchone()[0] != len(snapshots):
            raise ValueError("Snapshot SQL validation failed")
    return sql


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for kind in ("event", "fighter", "fight"):
        parser.add_argument(f"--{kind}-id", action="append", default=[])
    parser.add_argument("--permission-reference", required=True,
                        help="Reference to actual permission covering collection and storage; not a permission grant")
    parser.add_argument("--output", type=Path, required=True, help="New local SQL output file")
    parser.add_argument("--publish", action="store_true",
                        help="Explicitly publish validated SQL through existing authorized Wrangler session")
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Output already exists; refusing overwrite")
    seeds = [(kind, value) for kind in ("event", "fighter", "fight")
             for value in getattr(args, kind + "_id")]
    try:
        snapshots = harvest(seeds, args.permission_reference)
        sql = validated_sql(snapshots)
        with args.output.open("x", encoding="utf-8") as out:
            out.write(sql)
        if args.publish:
            subprocess.run(["npx", "--no-install", "wrangler", "d1", "execute", "DB",
                            "--remote", "--file", str(args.output.resolve())],
                           cwd=ROOT / "apps/web", check=True)
        print(f"Validated {len(snapshots)} UFCStats snapshots; " +
              ("D1 command succeeded" if args.publish else "local SQL only"))
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
