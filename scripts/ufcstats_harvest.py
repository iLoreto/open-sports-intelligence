#!/usr/bin/env python3
"""Permission-gated headless Chromium UFCStats acquisition."""
import argparse
from datetime import datetime, timezone
from pathlib import Path
import re
import sqlite3
import subprocess
import time

from scripts.ufcstats_html_import import MAX_BYTES, Tree, detail_link, extract, d1_snapshot_sql

HOST = "https://www.ufcstats.com"
SOURCE = "https://ufcstats.com"
ID = re.compile(r"[0-9a-f]{16}")
MAX_REQUESTS = 80
ROOT = Path(__file__).resolve().parents[1]
MIGRATION = ROOT / "apps/web/migrations/0003_ufcstats_snapshots.sql"


def source_url(kind, provider_id):
    if kind not in ("event", "fighter", "fight") or not ID.fullmatch(provider_id):
        raise ValueError("Invalid UFCStats detail identity")
    return f"{SOURCE}/{kind}-details/{provider_id}"


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class BrowserAcquirer:
    """Ordinary Chromium navigation, with JavaScript enabled; no challenge solving."""

    def __init__(self):
        self.manager = self.browser = self.context = None

    def __enter__(self):
        try:
            from playwright.sync_api import sync_playwright
        except ImportError as exc:
            raise ValueError("Install Playwright and Chromium before harvesting") from exc
        try:
            self.manager = sync_playwright().start()
            self.browser = self.manager.chromium.launch(headless=True)
            self.context = self.browser.new_context()
            return self
        except Exception:
            self.__exit__(None, None, None)
            raise

    def __exit__(self, *_):
        try:
            if self.browser:
                self.browser.close()
        finally:
            if self.manager:
                self.manager.stop()

    def __call__(self, kind, provider_id):
        from playwright.sync_api import Error as BrowserError
        source = source_url(kind, provider_id)
        allowed = {source, source.replace(SOURCE, HOST, 1)}
        page = self.context.new_page()
        try:
            response = page.goto(source, wait_until="domcontentloaded", timeout=20000)
            if not response or response.status >= 400:
                raise ValueError(f"UFCStats HTTP {response.status if response else 'unavailable'}")
            if page.url.rstrip("/") not in allowed:
                raise ValueError("Unexpected UFCStats destination")
            selector = {
                "event": "tr[data-link*='/fight-details/'], tr a[href*='/fight-details/']",
                "fighter": ".b-content__title-highlight",
                "fight": ".b-fight-details__person-name",
            }[kind]
            # Wait for normal page rendering. No interaction with verification widgets,
            # retries, altered fingerprints, proxies or CAPTCHA solving.
            page.locator(selector).first.wait_for(state="attached", timeout=15000)
            if page.url.rstrip("/") not in allowed:
                raise ValueError("Unexpected UFCStats destination")
            raw = page.content().encode("utf-8")
            if len(raw) > MAX_BYTES:
                raise ValueError("UFCStats HTML exceeds limit")
            return raw, utc_now()
        except BrowserError as exc:
            raise ValueError("UFCStats browser navigation/rendering failed or statistics unavailable") from exc
        finally:
            page.close()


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


def harvest(seeds, permission_reference, fetch=None, pause=time.sleep):
    """All-or-nothing acquisition and normalization; no writes on source failure."""
    if not permission_reference or not permission_reference.strip():
        raise ValueError("Documented source authorization is required")
    if fetch is None:
        with BrowserAcquirer() as browser:
            return harvest(seeds, permission_reference, fetch=browser, pause=pause)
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
