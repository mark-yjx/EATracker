"""Partition the collected pytest suite and verify its complete coverage in CI."""

import argparse
import json
import os
from pathlib import Path

import pytest

RESULTS = Path("test-results")


class ShardCollection:
    def __init__(self, index: int, total: int, output: Path):
        self.index, self.total, self.output = index, total, output

    @pytest.hookimpl(trylast=True)
    def pytest_collection_modifyitems(self, config, items):
        ordered = sorted(items, key=lambda item: item.nodeid)
        selected = ordered[self.index - 1 :: self.total]
        if not selected:
            raise pytest.UsageError("The CI test shard must not be empty.")
        manifest = {
            "commit": os.environ.get("CI_COMMIT_SHA", "local"),
            "index": self.index,
            "total": self.total,
            "collected": [item.nodeid for item in ordered],
            "selected": [item.nodeid for item in selected],
        }
        (self.output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
        selected_ids = set(manifest["selected"])
        config.hook.pytest_deselected(
            items=[item for item in ordered if item.nodeid not in selected_ids]
        )
        items[:] = selected


def verify_shards(root: Path, total: int, commit: str) -> int:
    expected = None
    seen: set[str] = set()
    for index in range(1, total + 1):
        output = root / f"backend-shard-{index}"
        manifest = json.loads((output / "manifest.json").read_text())
        if (manifest["index"], manifest["total"], manifest["commit"]) != (index, total, commit):
            raise ValueError("Shard identity or source commit does not match.")
        collected = manifest["collected"]
        if expected is None:
            expected = collected
        if collected != expected or len(set(collected)) != len(collected):
            raise ValueError("Shards must collect the same unique test suite.")
        selected = manifest["selected"]
        if not selected or selected != collected[index - 1 :: total]:
            raise ValueError("Shard selection is missing, overlapping or out of order.")
        if seen.intersection(selected):
            raise ValueError("A test was assigned to more than one shard.")
        seen.update(selected)
        if not (output / ".coverage").is_file():
            raise ValueError("A shard did not produce coverage data.")
    if not expected or seen != set(expected):
        raise ValueError("The shards do not cover the entire collected suite.")
    return len(seen)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["run", "verify"])
    parser.add_argument("--index", type=int)
    parser.add_argument("--total", type=int, required=True)
    args = parser.parse_args()
    if args.total < 1:
        parser.error("--total must be positive")
    if args.mode == "verify":
        count = verify_shards(RESULTS, args.total, os.environ.get("CI_COMMIT_SHA", "local"))
        print(f"Verified all {count} collected tests across {args.total} disjoint shards.")
        return 0
    if args.index is None or not 1 <= args.index <= args.total:
        parser.error("--index must be between 1 and --total")
    output = RESULTS / f"backend-shard-{args.index}"
    output.mkdir(parents=True, exist_ok=True)
    os.environ["COVERAGE_FILE"] = str(output / ".coverage")
    return int(
        pytest.main(
            [f"--junitxml={output / 'junit.xml'}", "--cov", "--cov-report=", "--cov-fail-under=0"],
            plugins=[ShardCollection(args.index, args.total, output)],
        )
    )


if __name__ == "__main__":
    raise SystemExit(main())
