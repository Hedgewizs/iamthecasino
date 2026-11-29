#!/usr/bin/env python3
"""Read-only freshness and schema check for the Casino Advantage Play Directory.

This script never edits the data file. It cannot refresh a verified date.
It reports fresh, stale, and unknown records, and exits non-zero only when the
caller asks it to (--fail-on-stale / --fail-on-unknown) or when the data is
structurally invalid.

Usage:
  python3 scripts/check_directory_freshness.py
  python3 scripts/check_directory_freshness.py --json
  python3 scripts/check_directory_freshness.py --stale-days 120 --fail-on-stale
  python3 scripts/check_directory_freshness.py --today 2026-11-29
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

DEFAULT_DATA = Path(__file__).resolve().parent.parent / "data" / "casinos.json"
DEFAULT_STALE_DAYS = 180


def _today_utc() -> date:
    return datetime.now(timezone.utc).date()


def _parse_date(value: Any) -> Optional[date]:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        return date.fromisoformat(value.strip())
    except ValueError:
        return None


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def load_data(path: Path) -> Dict[str, Any]:
    with path.open("r", encoding="utf-8") as handle:
        data = json.load(handle)
    if not isinstance(data, dict):
        raise ValueError("Top-level JSON value must be an object.")
    return data


def validate_data(data: Dict[str, Any], today: date) -> Tuple[List[str], List[str]]:
    """Return (errors, warnings). Errors make the exit code 2."""
    errors: List[str] = []
    warnings: List[str] = []

    if not isinstance(data.get("schema_version"), str) or not data.get("schema_version"):
        errors.append("schema_version is required and must be a string.")
    if data.get("currency") != "USD":
        errors.append("currency must be 'USD' (the directory's minimum-bet filter is USD-only).")

    regions = data.get("regions")
    if not isinstance(regions, list) or not regions:
        errors.append("regions must be a non-empty list.")
        regions = []
    region_ids: List[str] = []
    for index, region in enumerate(regions):
        if not isinstance(region, dict):
            errors.append(f"regions[{index}] must be an object.")
            continue
        region_id = region.get("id")
        label = region.get("label")
        if not isinstance(region_id, str) or not region_id:
            errors.append(f"regions[{index}].id is required.")
        elif region_id in region_ids:
            errors.append(f"Duplicate region id: {region_id}")
        else:
            region_ids.append(region_id)
        if not isinstance(label, str) or not label:
            errors.append(f"regions[{index}].label is required.")
    if len(regions) != 5:
        warnings.append(f"Expected 5 regions for the v1 filter, found {len(regions)}.")

    categories = data.get("categories")
    if not isinstance(categories, list) or not categories:
        errors.append("categories must be a non-empty list.")
        categories = []
    category_ids: List[str] = []
    for index, category in enumerate(categories):
        if not isinstance(category, dict):
            errors.append(f"categories[{index}] must be an object.")
            continue
        category_id = category.get("id")
        label = category.get("label")
        if not isinstance(category_id, str) or not category_id:
            errors.append(f"categories[{index}].id is required.")
        elif category_id in category_ids:
            errors.append(f"Duplicate category id: {category_id}")
        else:
            category_ids.append(category_id)
        if not isinstance(label, str) or not label:
            errors.append(f"categories[{index}].label is required.")
    if len(categories) != 5:
        warnings.append(f"Expected 5 categories for the v1 filter, found {len(categories)}.")

    tiers = data.get("tiers")
    if not isinstance(tiers, list) or not tiers:
        warnings.append("tiers is missing; the UI can still compute tiers, but the criteria are not documented in data.")
    else:
        tier_ids = [t.get("id") for t in tiers if isinstance(t, dict)]
        for required in ("good", "better", "best"):
            if required not in tier_ids:
                warnings.append(f"tiers is missing the '{required}' tier definition.")

    properties = data.get("properties")
    if not isinstance(properties, list) or not properties:
        errors.append("properties must be a non-empty list.")
        properties = []

    seen_property_ids: List[str] = []
    for index, prop in enumerate(properties):
        prefix = f"properties[{index}]"
        if not isinstance(prop, dict):
            errors.append(f"{prefix} must be an object.")
            continue
        prop_id = prop.get("id")
        name = prop.get("name")
        region_id = prop.get("region_id")
        if not isinstance(prop_id, str) or not prop_id:
            errors.append(f"{prefix}.id is required.")
        elif prop_id in seen_property_ids:
            errors.append(f"Duplicate property id: {prop_id}")
        else:
            seen_property_ids.append(prop_id)
        if not isinstance(name, str) or not name:
            errors.append(f"{prefix}.name is required.")
        if region_id not in region_ids:
            errors.append(f"{prefix}.region_id '{region_id}' is not a known region.")

        verification = prop.get("verification")
        if not isinstance(verification, dict):
            errors.append(f"{prefix}.verification must be an object.")
        else:
            status = verification.get("status")
            last_verified = verification.get("last_verified")
            evidence = verification.get("evidence")
            if status not in ("source_checked", "unknown"):
                errors.append(f"{prefix}.verification.status must be 'source_checked' or 'unknown'.")
            if status == "source_checked":
                verified_date = _parse_date(last_verified)
                if verified_date is None:
                    errors.append(f"{prefix}.verification.last_verified must be a YYYY-MM-DD date when status is source_checked.")
                elif verified_date > today:
                    errors.append(f"{prefix}.verification.last_verified is in the future: {last_verified}")
                if not isinstance(evidence, list) or not evidence:
                    errors.append(f"{prefix}.verification.evidence must be a non-empty list when status is source_checked.")
                else:
                    for ev_index, item in enumerate(evidence):
                        if not isinstance(item, dict):
                            errors.append(f"{prefix}.verification.evidence[{ev_index}] must be an object.")
                            continue
                        if not isinstance(item.get("url"), str) or not item.get("url"):
                            errors.append(f"{prefix}.verification.evidence[{ev_index}].url is required.")
                        checked = _parse_date(item.get("checked"))
                        if checked is None:
                            errors.append(f"{prefix}.verification.evidence[{ev_index}].checked must be a YYYY-MM-DD date.")
                        elif verified_date and checked != verified_date:
                            errors.append(f"{prefix}.verification.evidence[{ev_index}].checked does not match last_verified.")
            elif status == "unknown":
                if last_verified not in (None, ""):
                    errors.append(f"{prefix}.verification.last_verified must be null when status is unknown.")
                if evidence not in (None, []):
                    errors.append(f"{prefix}.verification.evidence must be empty when status is unknown.")

        options = prop.get("options")
        if not isinstance(options, list) or not options:
            errors.append(f"{prefix}.options must be a non-empty list.")
            continue
        for opt_index, option in enumerate(options):
            opt_prefix = f"{prefix}.options[{opt_index}]"
            if not isinstance(option, dict):
                errors.append(f"{opt_prefix} must be an object.")
                continue
            if not isinstance(option.get("game"), str) or not option.get("game"):
                errors.append(f"{opt_prefix}.game is required.")
            min_bet = option.get("min_bet_usd")
            if min_bet is not None and (not _is_number(min_bet) or min_bet < 0):
                errors.append(f"{opt_prefix}.min_bet_usd must be a non-negative number or null.")
            option_categories = option.get("categories", [])
            if not isinstance(option_categories, list):
                errors.append(f"{opt_prefix}.categories must be a list.")
            else:
                for category_id in option_categories:
                    if category_id not in category_ids:
                        errors.append(f"{opt_prefix}.categories contains unknown category '{category_id}'.")

    leads = data.get("leads", [])
    if not isinstance(leads, list):
        errors.append("leads must be a list.")
    else:
        for index, lead in enumerate(leads):
            if not isinstance(lead, dict):
                errors.append(f"leads[{index}] must be an object.")
                continue
            if lead.get("verified") is not False:
                errors.append(f"leads[{index}].verified must be false (leads are explicitly unverified).")
            if lead.get("last_verified") not in (None, ""):
                errors.append(f"leads[{index}].last_verified must be null; an unverified lead cannot carry a verified date.")

    return errors, warnings


def freshness_rows(data: Dict[str, Any], today: date, stale_days: int) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    for prop in data.get("properties", []):
        if not isinstance(prop, dict):
            continue
        verification = prop.get("verification") if isinstance(prop.get("verification"), dict) else {}
        status = verification.get("status")
        last_verified = verification.get("last_verified")
        verified_date = _parse_date(last_verified)
        if status == "unknown" or verified_date is None:
            freshness = "unknown"
            age = None
        else:
            age = (today - verified_date).days
            freshness = "stale" if age > stale_days else "fresh"
        rows.append({
            "id": prop.get("id"),
            "name": prop.get("name"),
            "region_id": prop.get("region_id"),
            "status": freshness,
            "last_verified": last_verified,
            "age_days": age,
        })
    return rows


def build_report(data: Dict[str, Any], path: Path, today: date, stale_days: int) -> Dict[str, Any]:
    errors, warnings = validate_data(data, today)
    rows = freshness_rows(data, today, stale_days)
    counts = {"fresh": 0, "stale": 0, "unknown": 0}
    for row in rows:
        counts[row["status"]] += 1
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "data_path": str(path),
        "checked_date": today.isoformat(),
        "stale_days": stale_days,
        "counts": counts,
        "properties": rows,
        "errors": errors,
        "warnings": warnings,
    }


def print_human(report: Dict[str, Any]) -> None:
    counts = report["counts"]
    print("Casino Advantage Play Directory — freshness check")
    print(f"Data: {report['data_path']}")
    print(f"Checked: {report['checked_date']} (stale threshold: {report['stale_days']} days)")
    print(f"Properties: {len(report['properties'])}")
    print(f"Fresh: {counts['fresh']} · Stale: {counts['stale']} · Unknown: {counts['unknown']}")
    for row in report["properties"]:
        if row["status"] != "fresh":
            age = "n/a" if row["age_days"] is None else f"{row['age_days']}d"
            print(f"  {row['status'].upper():7} {row['name']} ({row['id']}) — last verified: {row['last_verified'] or 'unknown'}; age: {age}")
    if report["warnings"]:
        print("\nWarnings:")
        for warning in report["warnings"]:
            print(f"  - {warning}")
    if report["errors"]:
        print("\nErrors:", file=sys.stderr)
        for error in report["errors"]:
            print(f"  - {error}", file=sys.stderr)


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Read-only freshness check for the Casino Advantage Play Directory.")
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA, help="Path to casinos.json (default: data/casinos.json).")
    parser.add_argument("--stale-days", type=int, default=None, help="Days before a source-checked record is stale (default: data value or 180).")
    parser.add_argument("--today", type=str, default=None, help="Override today's date (YYYY-MM-DD) for deterministic tests.")
    parser.add_argument("--json", action="store_true", help="Print a machine-readable JSON report.")
    parser.add_argument("--fail-on-stale", action="store_true", help="Exit 1 when any record is stale.")
    parser.add_argument("--fail-on-unknown", action="store_true", help="Exit 1 when any record has an unknown verification date.")
    args = parser.parse_args(argv)

    today = _parse_date(args.today) if args.today else _today_utc()
    if today is None:
        print("--today must be YYYY-MM-DD", file=sys.stderr)
        return 2

    try:
        data = load_data(args.data)
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(f"Could not read {args.data}: {exc}", file=sys.stderr)
        return 2

    stale_days = args.stale_days
    if stale_days is None:
        configured = data.get("stale_days")
        stale_days = configured if isinstance(configured, int) and configured >= 0 else DEFAULT_STALE_DAYS
    if stale_days < 0:
        print("--stale-days must be zero or greater", file=sys.stderr)
        return 2

    report = build_report(data, args.data, today, stale_days)
    if args.json:
        print(json.dumps(report, indent=2, ensure_ascii=False))
    else:
        print_human(report)

    if report["errors"]:
        return 2
    if args.fail_on_stale and report["counts"]["stale"]:
        return 1
    if args.fail_on_unknown and report["counts"]["unknown"]:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
