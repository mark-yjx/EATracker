"""Make and verify the single Software Quality source ZIP (Python standard library)."""

import argparse
import hashlib
import io
import json
import os
import posixpath
import re
import stat
import subprocess
import sys
import tarfile
import tempfile
import unicodedata
from collections import Counter
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from zipfile import ZIP_STORED, BadZipFile, ZipFile, ZipInfo

MANUAL = "Installation-Manual.pdf"
MANIFEST = "SUBMISSION-MANIFEST.json"
SIZE_LIMIT = 200_000_000  # Conservative decimal interpretation of the 200 MB archive limit.
EXPANDED_LIMIT = 600_000_000
TIME = (1980, 1, 1, 0, 0, 0)  # No local timestamps or owner details in ZIP bytes.
PRIVATE_DOCS = {"docs/installation-manual.pdf": "manual supplied once at archive root"}
PRIVATE_DIRS = {}
REQUIRED = {
    "README.md",
    "docs/installation-manual.md",
    "docs/installation-images/01-workspace.png",
    "docs/installation-images/02-file-review.png",
    "docs/installation-images/03-comparison.png",
    "scripts/runtime.sh",
    "deploy/.env.example",
    "deploy/compose.dev.yaml",
    "deploy/compose.integration.yaml",
    "backend/Dockerfile",
    "backend/pyproject.toml",
    "backend/uv.lock",
    "backend/alembic.ini",
    "backend/app/main.py",
    "backend/scripts/prepare_demo_a.py",
    "backend/tests/fixtures/phase3/catalog.json",
    "backend/tests/fixtures/cf08/scenarios.json",
    "frontend/package.json",
    "frontend/pnpm-lock.yaml",
    "frontend/vite.config.ts",
    "frontend/index.html",
    "frontend/src/main.tsx",
    "frontend/public/import-templates/example-cases.csv",
    "frontend/e2e/fixtures/file-comparison/actual-payments.pdf",
    "frontend/e2e/fixtures/file-comparison/expected-payments.xlsx",
    "docs/case-import/example-cases.csv",
    "docs/case-import/example-cases.xlsx",
    "docs/client-feedback-2026-11-06/acceptance-matrix.json",
    "docs/phase3/acceptance-matrix.json",
    ".gitlab-ci.yml",
}
RESERVED = {MANUAL.casefold(), MANIFEST.casefold()}
PATH_BAD = {
    ".git",
    ".hg",
    ".svn",
    ".ssh",
    ".aws",
    ".codex",
    ".ds_store",
    "__macosx",
    ".venv",
    "node_modules",
    "__pycache__",
    ".pytest_cache",
    ".coverage",
    "test-results",
    "playwright-report",
    ".idea",
    ".vscode",
    "dist",
}
DEVICE = re.compile(r"^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)", re.IGNORECASE)
DENY_CONTENT = {
    "private key": rb"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----",
    "provider access token": rb"(?:gh[pousr]_[A-Za-z0-9]{30,}|glpat-[\w-]{20,}|xox[bapsr]-[A-Za-z0-9-]{22,}|AKIA[A-Z0-9]{16})",
    "private network host address": rb"(?i)(?:https?://|ssh\s+)(?:[^ /@\r\n]+@)?(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d{1,3}){2}|[a-z0-9.-]+\.ts\.net)(?=[:/\s\x22\x27])",
    "private channel / temporary trial link": rb"(?i)https?://[^ /\x22\x27<>]+(?:/[^ /\x22\x27<>]+)?/(?:staff-trial|staff-guide|login.html|access-cards)|https?://[a-z0-9.-]+\.trycloudflare\.com|https?://(?:[^/\s\x22\x27]+\.sharepoint\.com|teams\.microsoft\.com/l/)",
    "access-bearing link": rb"(?i)https?://[^\s\x22\x27<>]{1,500}[?&](?:access_token|sig|X-Amz-Signature|password)=[^\s\x22\x27<>&]{8,}",
}
CONTENT_RULES = [(k, re.compile(v)) for k, v in DENY_CONTENT.items()]
PRIVATE_BIN = {
    ".pem",
    ".pfx",
    ".p12",
    ".key",
    ".db",
    ".sqlite",
    ".sqlite3",
    ".log",
    ".pyc",
    ".kdbx",
}
LFS = b"version https://git-lfs.github.com/spec/v1\n"


@dataclass(frozen=True)
class Entry:
    data: bytes
    mode: int
    origin: str


def digest(data):
    return hashlib.sha256(data).hexdigest()


def fail(msg):
    raise ValueError(msg)


def norm(name):
    return unicodedata.normalize("NFKC", name).casefold()


def check_path(name):
    parts = name.split("/")
    if (
        not name
        or any(norm(i) in ("", ".", "..") for i in parts)
        or re.search(r'[\\:"<>|?*\x00-\x1f\x7f]', unicodedata.normalize("NFKC", name))
        or any("/" in unicodedata.normalize("NFKC", i) for i in parts)
    ):
        fail("Unsafe archive member: " + repr(name))
    if any(part.endswith((".", " ")) or DEVICE.match(part) for part in parts):
        fail("Nonportable archive member: " + repr(name))
    if any(norm(p) in PATH_BAD or p.startswith("~$") for p in parts):
        fail("Private, generated or temporary path: " + name)
    base = parts[-1].lower()
    if (
        base == ".env"
        or base.endswith((".env", ".tar", ".tar.gz", ".tgz", ".7z", ".zip"))
        or (base.startswith(".env.") and not base.endswith(".example"))
        or base in {"id_rsa", "id_ed25519", "id_ecdsa", "id_dsa"}
        or PurePosixPath(base).suffix in PRIVATE_BIN
    ):
        fail("Credential, database, log or nested archive path: " + name)


def excluded(name):
    if name in PRIVATE_DOCS:
        return PRIVATE_DOCS[name]
    for prefix, reason in PRIVATE_DIRS.items():
        if name.startswith(prefix):
            return reason
    if name.startswith("docs/client-feedback-2026-11-06/"):
        sub = name.split("/", 2)[-1]
        if sub.startswith(("evidence-", "CF08-")):
            return "archived client handovers, deployment receipts and visual evidence"
    return None


def check_content(name, data):
    if data.startswith(LFS):
        fail("Git LFS pointer, materialized content required: " + name)
    for reason, pat in CONTENT_RULES:
        if pat.search(data):
            fail(f"Content requires review ({reason}): {name}")


def pdf_bytes(path):
    f = Path(path)
    if not f.is_file() or f.is_symlink():
        fail("Supply an ordinary installation-manual PDF file.")
    data = f.read_bytes()
    if not data.startswith(b"%PDF-") or b"%%EOF" not in data[-1024:]:
        fail("Installation manual is not a complete PDF file.")
    check_content(MANUAL, data)
    return data


def check_names(names):
    names = set(names)
    seen = {}
    tree = {}
    for n in sorted(names):
        check_path(n)
        parts = n.split("/")
        for idx in range(1, len(parts) + 1):
            v = "/".join(parts[:idx])
            k = norm(v)
            if k in seen and seen[k] != v:
                fail("Case or Unicode collision: " + v + " / " + seen[k])
            seen[k] = v
            typ = "file" if idx == len(parts) else "dir"
            if k in tree and tree[k] != typ:
                fail("Path is both file and directory: " + v)
            tree[k] = typ


def source_entries(repo, ref):
    if not re.fullmatch(r"[0-9a-f]{40}", ref):
        fail("--ref must be a full lowercase 40-character commit SHA.")
    repo = Path(repo)

    def git(*args):
        return subprocess.check_output(["git", "-C", str(repo), *args], stderr=subprocess.PIPE)

    if git("rev-parse", "--verify", ref + "^{commit}").decode().strip() != ref:
        fail("Not a commit object.")
    tracked = {}
    for item in git("ls-tree", "-rz", ref).split(b"\0"):
        if not item:
            continue
        meta, name = item.split(b"\t", 1)
        bits, kind, _ = meta.split()
        n = name.decode()
        if kind != b"blob" or bits not in (b"100644", b"100755"):
            fail("Unsupported tracked mode or submodule: " + n)
        tracked[n] = int(bits, 8) & 0o777
    exp = {p for p in tracked if not excluded(p)}
    removed = Counter(excluded(p) for p in tracked if excluded(p))
    entries = {}
    with tarfile.open(fileobj=io.BytesIO(git("archive", "--format=tar", ref)), mode="r:") as ar:
        for m in ar:
            if m.isdir():
                continue
            if excluded(m.name):
                continue
            if m.name not in exp or not m.isfile():
                fail("Unexpected archive member: " + m.name)
            if norm(m.name) in RESERVED:
                fail("Tracked file collides with reserved root name: " + m.name)
            check_path(m.name)
            data = ar.extractfile(m).read()
            check_content(m.name, data)
            entries[m.name] = Entry(data, tracked[m.name], "git")
    if set(entries) != exp:
        fail(
            "git archive omitted tracked files; examine export-ignore: "
            + ", ".join(sorted(exp - set(entries))[:12])
        )
    missing = REQUIRED - set(entries)
    if missing:
        fail("Missing required runtime/test assets: " + ", ".join(sorted(missing)))
    # Repository guides also describe private deployment. Keep the text but do
    # not leave dead links to deliberately excluded documents in the tester ZIP.
    for name, entry in list(entries.items()):
        if not name.endswith(".md"):
            continue

        def local_link(match, name=name):
            label, href = match.groups()
            if ":" in href or href.startswith(("/", "#")):
                return match.group()
            target = posixpath.normpath(posixpath.join(posixpath.dirname(name), href.split("#")[0]))
            if target == "docs/installation-manual.pdf":
                return f"[{label}]({posixpath.relpath(MANUAL, posixpath.dirname(name) or '.')})"
            if target not in entries and excluded(target):
                return label
            return match.group()

        rewritten = re.sub(
            r"\[([^\]\n]*)\]\(([^()\s]+)\)", local_link, entry.data.decode("utf-8")
        ).encode()
        if rewritten != entry.data:
            entries[name] = Entry(rewritten, entry.mode, "git-document-links")
    return entries, removed


def apply_overlay(entries, overlay, replace):
    if not overlay:
        if replace:
            fail("--replace requires --overlay.")
        return
    root = Path(overlay)
    if root.is_symlink() or not root.is_dir():
        fail("Overlay must be an ordinary directory.")
    used = set()
    for path in sorted(root.rglob("*")):
        name = path.relative_to(root).as_posix()
        check_path(name)
        if path.is_symlink():
            fail("Symlink in overlay: " + name)
        if path.is_dir():
            continue
        if not path.is_file() or norm(name) in RESERVED:
            fail("Invalid or reserved overlay member: " + name)
        # Added tester guides may replace obsolete docs. Never restore original client assets.
        if name == "docs/installation-manual.pdf" or (excluded(name) and name not in PRIVATE_DOCS):
            fail("Private-source path in overlay: " + name)
        data = path.read_bytes()
        check_content(name, data)
        prior = entries.get(name)
        mode = prior.mode if prior else (0o755 if path.stat().st_mode & 0o111 else 0o644)
        if prior and prior.data == data and name not in replace:
            continue
        if prior and name not in replace:
            fail("Overlay collision; declare intentionally with --replace: " + name)
        if name in replace:
            used.add(name)
        entries[name] = Entry(
            data, mode, "overlay-replacement" if prior or excluded(name) else "overlay-addition"
        )
    if replace - used:
        fail("Declared overlay replacement not provided: " + ", ".join(sorted(replace - used)))


def prepare(args):
    entries, removed = source_entries(args.repo, args.ref)
    apply_overlay(entries, args.overlay, set(args.replace))
    manual = pdf_bytes(args.manual)
    tracked_manual = subprocess.run(
        ["git", "-C", str(args.repo), "cat-file", "-e", args.ref + ":docs/installation-manual.pdf"],
        capture_output=True,
        check=False,
    )
    if tracked_manual.returncode != 0:
        fail(
            "Commit both docs/installation-manual.pdf and its Markdown source before building a release."
        )
    if manual != subprocess.check_output(
        ["git", "-C", str(args.repo), "show", args.ref + ":docs/installation-manual.pdf"]
    ):
        fail(
            "Installation manual differs from docs/installation-manual.pdf at the specified commit."
        )
    entries[MANUAL] = Entry(manual, 0o644, "installation-manual")
    check_names([*entries, MANIFEST])
    data = {
        "format": 1,
        "source_commit": args.ref,
        "git_source": "Tracked archive of the specified source commit. Private client originals and historical project-only materials are omitted; tester documentation may be supplied as overlays.",
        "excluded_counts": dict(sorted(removed.items())),
        "files": {
            n: {
                "bytes": len(e.data),
                "sha256": digest(e.data),
                "mode": format(e.mode, "04o"),
                "origin": e.origin,
            }
            for n, e in sorted(entries.items())
        },
    }
    entries[MANIFEST] = Entry(
        (json.dumps(data, indent=2, ensure_ascii=False) + "\n").encode(), 0o644, "manifest"
    )
    return entries


def write_zip(path, entries):
    with ZipFile(path, "w", compression=ZIP_STORED, allowZip64=False) as z:
        for name, e in sorted(entries.items()):
            info = ZipInfo(name, TIME)
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | e.mode) << 16
            z.writestr(info, e.data, compress_type=ZIP_STORED)


def verify(path, expected=None):
    path = Path(path)
    if path.stat().st_size > SIZE_LIMIT:
        fail("ZIP exceeds the 200 MB archive limit.")
    with ZipFile(path) as z:
        members = z.infolist()
        if len({m.filename for m in members}) != len(members):
            fail("Duplicate ZIP member.")
        if sum(m.file_size for m in members) > EXPANDED_LIMIT:
            fail("Expanded submission unexpectedly large.")
        check_names(m.filename for m in members)
        names = set(z.namelist())
        missing = (REQUIRED | {MANUAL, MANIFEST}) - names
        if missing:
            fail("Incomplete submission: " + ", ".join(sorted(missing)))
        manifest = json.loads(z.read(MANIFEST))
        if manifest.get("format") != 1 or not re.fullmatch(
            r"[0-9a-f]{40}", manifest.get("source_commit", "")
        ):
            fail("Invalid source manifest.")
        if set(manifest["files"]) != names - {MANIFEST}:
            fail("Manifest/member lists disagree.")
        if expected and set(expected) != names:
            fail("ZIP differs from fresh source+overlay member list.")
        for info in members:
            n = info.filename
            if info.is_dir() or info.flag_bits & 1:
                fail("ZIP is not a flat set of unencrypted tester files: " + n)
            bits = info.external_attr >> 16
            if not stat.S_ISREG(bits) or (bits & 0o777) not in (0o644, 0o755):
                fail("Unexpected ZIP file permissions: " + n)
            data = z.read(info)  # zipfile checks CRC at EOF
            check_content(n, data)
            if n == MANUAL and (not data.startswith(b"%PDF-") or b"%%EOF" not in data[-1024:]):
                fail("Broken manual.")
            if n != MANIFEST:
                m = manifest["files"][n]
                if m.get("origin") not in {
                    "git",
                    "git-document-links",
                    "overlay-addition",
                    "overlay-replacement",
                    "installation-manual",
                }:
                    fail("Invalid manifest origin: " + n)
                if excluded(n) and not (n in PRIVATE_DOCS and m["origin"] == "overlay-replacement"):
                    fail("Excluded source material in ZIP: " + n)
                if (m["origin"] == "installation-manual") != (n == MANUAL):
                    fail("Manual origin/name mismatch.")
                if (
                    m["bytes"] != len(data)
                    or m["sha256"] != digest(data)
                    or m["mode"] != format(bits & 0o777, "04o")
                ):
                    fail("Manifest mismatch: " + n)
            if expected and (expected[n].data != data or expected[n].mode != bits & 0o777):
                fail("Source comparison mismatch: " + n)
    return {
        "source_commit": manifest["source_commit"],
        "file_count": len(members),
        "zip_bytes": path.stat().st_size,
        "zip_sha256": digest(path.read_bytes()),
        "manual": MANUAL,
        "source_rechecked": expected is not None,
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    v = sub.add_parser("verify")
    for parser, required in ((b, True), (v, False)):
        parser.add_argument("--repo", required=required)
        parser.add_argument("--ref", required=required)
        parser.add_argument("--manual", required=required)
        parser.add_argument("--overlay")
        parser.add_argument("--replace", action="append", default=[], metavar="ARCHIVE_PATH")
    b.add_argument("--out", required=True)
    b.add_argument("--overwrite", action="store_true")
    v.add_argument("zip")
    args = p.parse_args()
    if args.cmd == "verify":
        use_source = any([args.repo, args.ref, args.manual, args.overlay, args.replace])
        if use_source and not all([args.repo, args.ref, args.manual]):
            fail("For source verification supply --repo, --ref and --manual together.")
        print(json.dumps(verify(args.zip, prepare(args) if use_source else None), indent=2))
        return
    target = Path(args.out)
    if target.suffix.lower() != ".zip":
        fail("Choose a .zip output.")
    if target.exists() and not args.overwrite:
        fail("Output already exists. Use a new filename or --overwrite.")
    if args.overlay and (Path(args.overlay).resolve() in target.resolve().parents):
        fail("Output must be outside overlay.")
    entries = prepare(args)
    with tempfile.TemporaryDirectory(dir=target.parent, prefix=".software-quality-") as temp:
        interim = Path(temp) / "package.zip"
        write_zip(interim, entries)
        summary = verify(interim, entries)
        if args.overwrite:
            os.replace(interim, target)
        else:
            os.link(interim, target)  # never overwrite an output created concurrently
    print(json.dumps({"output": str(target), **summary}, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (
        OSError,
        ValueError,
        KeyError,
        BadZipFile,
        tarfile.TarError,
        subprocess.CalledProcessError,
    ) as exc:
        print(f"Package error: {exc}", file=sys.stderr)
        sys.exit(1)
