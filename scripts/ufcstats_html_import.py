#!/usr/bin/env python3
"""Offline UFCStats HTML import. No network, browser automation or script execution."""
import argparse
import hashlib
import json
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlparse

MAX_BYTES = 2 * 1024 * 1024
DETAIL = re.compile(r"/(fighter|fight|event)-details/([0-9a-f]{16})/?$")
VOID = set("area base br col embed hr img input link meta param source track wbr".split())


@dataclass
class Node:
    tag: str
    attrs: dict = field(default_factory=dict)
    children: list = field(default_factory=list)

    def text(self):
        return " ".join(" ".join(c.text() if isinstance(c, Node) else c
                                for c in self.children).split())

    def walk(self, tag=None, cls=None):
        for c in self.children:
            if isinstance(c, Node):
                if (tag is None or c.tag == tag) and (cls is None or cls in c.attrs.get("class", "").split()):
                    yield c
                yield from c.walk(tag, cls)


class Tree(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node("root")
        self.stack = [self.root]

    def handle_starttag(self, tag, attrs):
        # UFCStats tables use explicit closing tags; tolerate optional cell/row ends.
        implicit = {"tr": {"td", "th", "tr"}, "td": {"td", "th"}, "th": {"td", "th"},
                    "li": {"li"}, "p": {"p"}}
        while len(self.stack) > 1 and self.stack[-1].tag in implicit.get(tag, set()):
            self.stack.pop()
        if len(self.stack) > 128:
            raise ValueError("HTML nesting exceeds limit")
        n = Node(tag, {k: v or "" for k, v in attrs})
        self.stack[-1].children.append(n)
        if tag not in VOID:
            self.stack.append(n)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in VOID:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                return

    def handle_data(self, text):
        if not any(n.tag in ("script", "style") for n in self.stack):
            self.stack[-1].children.append(text)


def detail_link(value):
    if not value:
        return None
    try:
        u = urlparse(value)
        if u.netloc and (u.scheme not in ("http", "https") or
                         u.hostname not in ("ufcstats.com", "www.ufcstats.com") or
                         u.username or u.password or u.port):
            return None
        if not u.netloc and (u.scheme or not u.path.startswith("/")):
            return None
        if u.query or u.fragment:
            return None
        m = DETAIL.fullmatch(u.path)
        return {"type": m[1], "id": m[2]} if m else None
    except ValueError:
        return None


def links(node):
    found = []
    for a in node.walk("a"):
        item = detail_link(a.attrs.get("href"))
        if item:
            found.append(dict(item, text=a.text()))
    item = detail_link(node.attrs.get("data-link"))
    if item:
        found.append(dict(item, text=None))
    return found


def table_rows(table):
    rows = []
    for row in table.walk("tr"):
        cells = []
        for cell in row.children:
            if not isinstance(cell, Node) or cell.tag not in ("td", "th"):
                continue
            paragraphs = [p.text() for p in cell.walk("p")]
            cells.append({"header": cell.tag == "th",
                          "values": paragraphs or [cell.text()],
                          "links": links(cell)})
        if cells:
            rows.append({"cells": cells, "links": links(row)})
    return rows


def extract(raw, source_url, captured_at):
    if len(raw) > MAX_BYTES:
        raise ValueError("HTML exceeds 2 MiB")
    if not isinstance(captured_at, str) or not captured_at.endswith("Z"):
        raise ValueError("Provide an actual UTC capture timestamp ending in Z")
    captured = datetime.fromisoformat(captured_at.replace("Z", "+00:00"))
    if captured > datetime.now(timezone.utc):
        raise ValueError("Capture timestamp cannot be future")
    source = detail_link(source_url)
    if not urlparse(source_url).netloc or not source or source["type"] not in ("fighter", "fight"):
        raise ValueError("Expected a UFCStats fighter or fight detail URL")
    p = Tree()
    p.feed(raw.decode("utf-8-sig"))
    p.close()
    root = p.root
    if re.search(r"checking your browser|this site requires javascript|verify you are human",
                 root.text(), re.I):
        raise ValueError("Browser verification page; no statistics imported")
    tables = [table_rows(t) for t in root.walk("table", "b-fight-details__table" if source["type"] == "fight" else None)]
    labels = {}
    for item in root.walk("li", "b-list__box-list-item"):
        title = next(item.walk(cls="b-list__box-item-title"), None)
        if title:
            key = title.text().rstrip(":")
            value = item.text()[len(title.text()):].strip(" :")
            if key and value:
                if key in labels and labels[key] != value:
                    raise ValueError("Conflicting field: " + key)
                labels[key] = value
    data = {"source": source_url, "capturedAt": captured_at,
            "importedAt": datetime.now(timezone.utc).isoformat(),
            "sha256": hashlib.sha256(raw).hexdigest(), **source,
            "coverage": "Offline captured HTML only; displayed values, not verified live or complete."}
    if source["type"] == "fighter":
        name = next(root.walk(cls="b-content__title-highlight"), None)
        record = next(root.walk(cls="b-content__title-record"), None)
        if not name or not name.text() or not labels or not tables:
            raise ValueError("Unrecognized UFCStats fighter structure")
        data.update(fullName=name.text(), recordDisplay=record.text() if record else None,
                    profileFields=labels, historyTables=tables)
    else:
        fighters = []
        for person in root.walk(cls="b-fight-details__person"):
            name = next(person.walk(cls="b-fight-details__person-name"), None)
            status = next(person.walk(cls="b-fight-details__person-status"), None)
            if name:
                ids = [a for a in links(name) if a["type"] == "fighter"]
                if len(ids) != 1:
                    raise ValueError("Missing or ambiguous fight athlete ID")
                fighters.append({"id": ids[0]["id"], "name": name.text(),
                                 "status": status.text() if status else None})
        if len(fighters) != 2 or len({f["id"] for f in fighters}) != 2:
            raise ValueError("Unrecognized UFCStats fight identity")
        result_fields = [n.text() for n in root.walk(cls="b-fight-details__text-item")]
        result_fields += [n.text() for n in root.walk(cls="b-fight-details__text-item_first")]
        data.update(fighters=fighters, resultFields=list(dict.fromkeys(result_fields)),
                    statisticalTables=tables,
                    statisticsAvailable=any(any(not c["header"] and len(c["values"]) == 2 for c in row["cells"][1:])
                                            for table in tables for row in table))
    return data


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("html", type=Path)
    p.add_argument("--source", required=True)
    p.add_argument("--captured-at", required=True)
    args = p.parse_args()
    if args.html.stat().st_size > MAX_BYTES:
        p.error("HTML exceeds 2 MiB")
    try:
        print(json.dumps(extract(args.html.read_bytes(), args.source, args.captured_at),
                         ensure_ascii=False, indent=2))
    except (ValueError, UnicodeError) as exc:
        p.error(str(exc))


if __name__ == "__main__":
    main()
