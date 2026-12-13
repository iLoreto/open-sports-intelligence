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
                          "links": links(cell),
                          **({"colspan": cell.attrs["colspan"]} if "colspan" in cell.attrs else {})})
        if cells:
            rows.append({"cells": cells, "links": links(row)})
    return rows


# Explicit display-label mapping. No fallback to ESPN, inferred zero or
# automatic attribution of unlabeled statistical rows to totals/rounds.
MISSING = {"", "--", "---", "-", "n/a"}
PROFILE_METRICS = {
    "SLpM": ("significantStrikesLandedPerMinute", "per_minute"),
    "SApM": ("significantStrikesAbsorbedPerMinute", "per_minute"),
    "Str. Acc.": ("significantStrikeAccuracy", "percent"),
    "Str. Def.": ("significantStrikeDefense", "percent"),
    "TD Avg.": ("takedownsPer15Minutes", "per_15_minutes"),
    "TD Acc.": ("takedownAccuracy", "percent"),
    "TD Def.": ("takedownDefense", "percent"),
    "Sub. Avg.": ("submissionAttemptsPer15Minutes", "per_15_minutes"),
}
PAIRS = {"sig. str.": "significantStrikes", "sig. str": "significantStrikes", "total str.": "totalStrikes",
         "td": "takedowns", "head": "headSignificantStrikes",
         "body": "bodySignificantStrikes", "leg": "legSignificantStrikes",
         "distance": "distanceSignificantStrikes",
         "clinch": "clinchSignificantStrikes", "ground": "groundSignificantStrikes"}
COUNTS = {"kd": "knockdowns", "sub. att": "submissionAttempts", "rev.": "reversals"}
PERCENTS = {"sig. str. %": "significantStrikeAccuracy", "td %": "takedownAccuracy"}


def metric_value(display, kind):
    """Return value and reason without treating missing or malformed as zero."""
    v = display.strip()
    if v.casefold() in MISSING:
        return None, "not_reported"
    if kind == "percent":
        m = re.fullmatch(r"(\d+(?:\.\d+)?)\s*%", v)
        if m and 0 <= float(m[1]) <= 100:
            return float(m[1]), None
    elif kind in ("per_minute", "per_15_minutes"):
        if re.fullmatch(r"\d{1,6}(?:\.\d{1,6})?", v):
            return float(v), None
    elif kind == "count":
        if re.fullmatch(r"\d{1,6}", v):
            return int(v), None
    elif kind == "landed_attempted":
        m = re.fullmatch(r"(\d{1,6})\s+of\s+(\d{1,6})", v, re.I)
        if m and int(m[1]) <= int(m[2]):
            return {"landed": int(m[1]), "attempted": int(m[2])}, None
    elif kind == "seconds":
        m = re.fullmatch(r"(\d{1,3}):([0-5]\d)", v)
        if m:
            return int(m[1]) * 60 + int(m[2]), None
    return None, "invalid_display"


def metric(display, unit):
    value, reason = metric_value(display, unit)
    return {"display": display, "value": value, "unit": unit, "missingReason": reason}


def profile_metrics(labels):
    result = {}
    for label, (key, unit) in PROFILE_METRICS.items():
        # UFCStats currently renders "Str. Def:" (without the final period).
        # Accept only the explicit punctuation variant, and reject conflicts.
        aliases = (label, "Str. Def") if label == "Str. Def." else (label,)
        displays = {labels[a] for a in aliases if a in labels}
        if len(displays) > 1:
            raise ValueError("Conflicting profile metric: " + label)
        result[key] = metric(next(iter(displays), ""), unit)
    return result


def normalized_fight_rows(tables, fighters):
    """Normalize only explicit headers and exact fighter name/order mapping.

    Real UFCStats tables use full-width Round N separator headers and
    may display Td % twice. Keep the column schema across round headers
    and distinguish duplicate TD columns only by unambiguous value units.
    Unlabeled rows remain unclassified; never guess aggregate scope.
    """
    names = {f["name"]: f["id"] for f in fighters}
    rows, rejected = [], []
    if len(names) != 2:
        return {"rows": [], "rejectedRows": [{"reason": "ambiguous_fighter_names"}]}
    for ti, table in enumerate(tables):
        headers = None
        section_round = None
        for ri, row in enumerate(table):
            cells = row["cells"]
            if all(c["header"] for c in cells):
                marker = re.fullmatch(r"round\s+([1-5])", cells[0]["values"][0], re.I) if len(cells) == 1 and len(cells[0]["values"]) == 1 else None
                if marker and headers and cells[0].get("colspan") == str(len(headers)):
                    section_round = int(marker[1])
                    continue
                headers = [c["values"][0].strip().casefold()
                           if len(c["values"]) == 1 else "" for c in cells]
                section_round = None
                continue
            if not headers or len(headers) != len(cells) or headers.count("fighter") != 1:
                rejected.append({"table": ti, "row": ri, "reason": "unrecognized_headers"})
                continue
            order = cells[headers.index("fighter")]["values"]
            if len(order) != 2 or set(order) != set(names):
                rejected.append({"table": ti, "row": ri, "reason": "fighter_identity_mismatch"})
                continue
            fields = [{}, {}]
            scope, round_number = ("round", section_round) if section_round is not None else ("unclassified", None)
            invalid = False
            for header, cell in zip(headers, cells):
                if header == "round":
                    v = cell["values"]
                    m = re.fullmatch(r"(?:round\s+)?([1-5])", v[0], re.I) if len(v) == 1 else None
                    if m:
                        scope, round_number = "round", int(m[1])
                    elif len(v) == 1 and v[0].casefold() in {"total", "totals"}:
                        scope = "total"
                    else:
                        invalid = True
                    continue
                if header == "td %" and headers.count("td %") == 2 and "td" not in headers:
                    # Both headers are identical on the live page. Only identify
                    # a column when its displayed values prove the unit.
                    values = cell["values"]
                    units = [u for u in ("landed_attempted", "percent")
                             if any(metric_value(v, u)[0] is not None for v in values)
                             and all(metric_value(v, u)[1] in (None, "not_reported") for v in values)]
                    if len(units) != 1:
                        invalid = True
                        continue
                    unit = units[0]
                    key = "takedowns" if unit == "landed_attempted" else "takedownAccuracy"
                elif header in PAIRS:
                    key, unit = PAIRS[header], "landed_attempted"
                elif header in COUNTS:
                    key, unit = COUNTS[header], "count"
                elif header in PERCENTS:
                    key, unit = PERCENTS[header], "percent"
                elif header == "ctrl":
                    key, unit = "controlTime", "seconds"
                else:
                    continue
                if len(cell["values"]) != 2 or key in fields[0]:
                    invalid = True
                    continue
                for i, display in enumerate(cell["values"]):
                    fields[i][key] = metric(display, unit)
            if invalid or not fields[0]:
                rejected.append({"table": ti, "row": ri, "reason": "ambiguous_or_no_metrics"})
                continue
            rows.append({"table": ti, "row": ri, "scope": scope, "round": round_number,
                         "fighters": [{"id": names[name], "name": name, "metrics": fields[i]}
                                      for i, name in enumerate(order)]})
    return {"rows": rows, "rejectedRows": rejected}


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
            "normalizationVersion": "ufcstats-offline-v1",
            "coverage": "Offline captured HTML only; displayed values, not verified live or complete."}
    if source["type"] == "fighter":
        name = next(root.walk(cls="b-content__title-highlight"), None)
        record = next(root.walk(cls="b-content__title-record"), None)
        if not name or not name.text() or not labels or not tables:
            raise ValueError("Unrecognized UFCStats fighter structure")
        data.update(fullName=name.text(), recordDisplay=record.text() if record else None,
                    profileFields=labels, historyTables=tables,
                    normalizedMetrics=profile_metrics(labels))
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
                    normalizedStatistics=normalized_fight_rows(tables, fighters),
                    statisticsAvailable=any(any(not c["header"] and len(c["values"]) == 2 for c in row["cells"][1:])
                                            for table in tables for row in table))
    return data


def d1_snapshot_sql(data):
    """Generate one immutable INSERT for the operator; never connect to D1."""
    kind, provider_id = data["type"], data["id"]
    if kind not in ("fighter", "fight") or not re.fullmatch(r"[0-9a-f]{16}", provider_id):
        raise ValueError("Invalid snapshot identity")
    source = f"https://ufcstats.com/{kind}-details/{provider_id}"
    if data["source"] not in (source, source + "/", source.replace("://", "://www."), source.replace("://", "://www.") + "/"):
        raise ValueError("D1 snapshots require canonical HTTPS source")
    captured = datetime.fromisoformat(data["capturedAt"].replace("Z", "+00:00"))
    if captured.microsecond % 1000:
        raise ValueError("Capture timestamp precision must be milliseconds or less")
    captured_at = captured.isoformat(timespec="milliseconds").replace("+00:00", "Z")
    fields = ("fullName", "recordDisplay", "profileFields", "normalizedMetrics") if kind == "fighter" else (
        "fighters", "resultFields", "normalizedStatistics", "statisticsAvailable")
    # Never store raw HTML, history tables or links. Retain normalized fields only.
    payload = {k: data[k] for k in fields}
    payload.update(type=kind, id=provider_id, source=source, capturedAt=captured_at,
                   importedAt=data["importedAt"], sha256=data["sha256"],
                   normalizationVersion=data["normalizationVersion"])
    encoded = json.dumps(payload, ensure_ascii=True, separators=(",", ":"), allow_nan=False)
    if len(encoded.encode("utf-8")) > 61440:
        raise ValueError("Normalized snapshot exceeds 60 KiB")
    def quote(s):
        return "'" + s.replace("'", "''") + "'"
    values = ", ".join(quote(s) for s in (kind, provider_id, captured_at, data["sha256"], encoded))
    sql = ("INSERT INTO ufcstats_snapshots "
           "(kind, provider_id, captured_at, snapshot_sha256, payload) VALUES (" + values + ");")
    if len(sql.encode("utf-8")) > 95000:
        raise ValueError("Snapshot SQL exceeds safe statement limit")
    return sql


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("html", type=Path)
    p.add_argument("--source", required=True)
    p.add_argument("--captured-at", required=True)
    p.add_argument("--d1-sql", action="store_true", help="Emit one operator-reviewed snapshot INSERT instead of JSON")
    args = p.parse_args()
    if args.html.stat().st_size > MAX_BYTES:
        p.error("HTML exceeds 2 MiB")
    try:
        data = extract(args.html.read_bytes(), args.source, args.captured_at)
        print(d1_snapshot_sql(data) if args.d1_sql else json.dumps(data, ensure_ascii=False, indent=2))
    except (ValueError, UnicodeError) as exc:
        p.error(str(exc))


if __name__ == "__main__":
    main()
