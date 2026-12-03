"""Trace a synthetic comparison result back to the original CSV rows."""

import argparse
import csv
from decimal import Decimal
from pathlib import Path


EXAMPLES = Path(__file__).resolve().parent / "examples"


def load_rows(filename):
    with (EXAMPLES / filename).open(encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream)
        return {reader.line_num: row for row in reader}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("payment_id", nargs="?", default="PAY-202")
    payment_id = parser.parse_args().payment_id
    report = {row["payment_id"]: row for row in load_rows("comparison.csv").values()}
    if payment_id not in report:
        parser.error("Choose one of " + ", ".join(sorted(report)))
    finding = report[payment_id]
    print(f"{payment_id} ({finding['status']})")

    amounts = {}
    for side in ("expected", "recorded"):
        filename = f"{side}.csv"
        location = finding[f"{side}_row"]
        if not location:
            print(f"{filename} has no corresponding row.")
            continue
        original = load_rows(filename)[int(location)]
        if (original["Payment ID"] != payment_id
                or original["Currency"] != finding["currency"]
                or original["Amount"] != finding[f"{side}_amount"]):
            raise ValueError(f"Row {location} of {filename} disagrees with the report.")
        amounts[side] = Decimal(original["Amount"])
        print(f"{filename}, row {location} | {original['Amount']} {original['Currency']}")

    if "expected" in amounts and "recorded" in amounts:
        delta = amounts["recorded"] - amounts["expected"]
        if delta != Decimal(finding["difference"]):
            raise ValueError("Source amounts disagree with the reported difference.")
        print(f"Recorded minus expected | {delta:.2f} {finding['currency']}")
    else:
        print("The difference is unknown.")


if __name__ == "__main__":
    main()
