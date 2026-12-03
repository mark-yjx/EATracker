import json

import pytest

from scripts.ci_tests import verify_shards


def manifests(tmp_path, total=4):
    paths = []
    collected = list("abcdefghi")
    for index in range(1, total + 1):
        output = tmp_path / f"backend-shard-{index}"
        output.mkdir()
        (output / ".coverage").write_bytes(b"synthetic coverage fixture")
        path = output / "manifest.json"
        path.write_text(
            json.dumps(
                {
                    "index": index,
                    "total": total,
                    "commit": "synthetic-commit",
                    "collected": collected,
                    "selected": collected[index - 1 :: total],
                }
            )
        )
        paths.append(path)
    return paths


@pytest.mark.parametrize("total", [1, 2, 4])
def test_verifies_all_collected_tests_once(tmp_path, total):
    manifests(tmp_path, total)
    assert verify_shards(tmp_path, total, "synthetic-commit") == 9


@pytest.mark.parametrize(
    "change",
    [
        {"selected": ["a"]},
        {"selected": []},
        {"collected": ["a", "b"]},
        {"commit": "other"},
        {"total": 2},
    ],
)
def test_rejects_incomplete_or_mismatched_results(tmp_path, change):
    paths = manifests(tmp_path)
    result = json.loads(paths[1].read_text())
    paths[1].write_text(json.dumps({**result, **change}))
    with pytest.raises(ValueError):
        verify_shards(tmp_path, 4, "synthetic-commit")


def test_rejects_missing_coverage(tmp_path):
    manifests(tmp_path)
    (tmp_path / "backend-shard-4" / ".coverage").unlink()
    with pytest.raises(ValueError, match="coverage"):
        verify_shards(tmp_path, 4, "synthetic-commit")
