"""Publish the approved v1.0.2 tester files to their own GitLab project."""

import hashlib
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

import package

TAG = "v1.0.2"
ZIP = f"EA-Tracker-Software-Quality-{TAG}.zip"
DIGEST_LINE = re.compile(r"^Software-Quality-ZIP-SHA256: ([0-9a-f]{64})$", re.MULTILINE)
ASSET_LINE = re.compile(
    r"^Software-Quality-Asset-Commit: ([0-9a-f]{40})$", re.MULTILINE
)
LIMIT = package.SIZE_LIMIT + 1


def git(repo, *args):
    return subprocess.check_output(
        ["git", "-C", str(repo), *args], stderr=subprocess.PIPE
    )


def ensure(condition, reason):
    if not condition:
        raise ValueError(reason)


def tagged_value(message, pattern, field):
    matches = pattern.findall(message or "")
    ensure(len(matches) == 1, f"Annotated tag requires exactly one {field} line.")
    return matches[0]


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Never forward the job token, package bytes or downloads to another origin.
        return None


class ReleaseAPI:
    def __init__(self, env):
        server = env["CI_SERVER_URL"].rstrip("/")
        parsed = urlsplit(server)
        ensure(
            parsed.scheme == "https"
            and parsed.hostname and server == env["RELEASE_SERVER_URL"].rstrip("/")
            and not parsed.username
            and not parsed.password
            and not parsed.query
            and not parsed.fragment,
            "Publisher must run on the GitLab HTTPS origin.",
        )
        self.base = env["CI_API_V4_URL"].rstrip("/")
        ensure(
            self.base == server + "/api/v4"
            and env["CI_PROJECT_URL"] == server + "/" + env["RELEASE_PROJECT_PATH"],
            "Project/API origin mismatch.",
        )
        # The numeric project ID is stable on the GitLab instance.
        project_id = env["CI_PROJECT_ID"]
        ensure(project_id.isdecimal() and project_id == env["RELEASE_PROJECT_ID"], "Unexpected release project ID.")
        self.project = self.base + "/projects/" + project_id
        self.web_url = env["CI_PROJECT_URL"]
        self.token = env["CI_JOB_TOKEN"]
        ensure(bool(self.token), "Missing CI job token.")
        self.opener = build_opener(NoRedirect())

    def call(self, method, path, *, body=None, json_body=None):
        headers = {"JOB-TOKEN": self.token}
        if json_body is not None:
            body = json.dumps(json_body).encode()
            headers["Content-Type"] = "application/json"
        elif body is not None:
            headers["Content-Type"] = "application/octet-stream"
        req = Request(self.project + path, data=body, headers=headers, method=method)
        try:
            with self.opener.open(req, timeout=120) as resp:
                result = resp.read(LIMIT)
                ensure(len(result) < LIMIT, "Unexpectedly large GitLab response.")
                return resp.status, result
        except HTTPError as exc:
            # Never print HTTP response bodies; they may include private server details.
            return exc.code, b""


def checked_json(api, path, *, optional=False):
    status, body = api.call("GET", path)
    if status == 404 and optional:
        return None
    ensure(status == 200, f"GET {path} returned {status}.")
    return json.loads(body)


def check_remote_tag(api, sha, approved, asset_commit):
    tag = checked_json(api, "/repository/tags/" + TAG)
    ensure(
        tag["name"] == TAG
        and tag["commit"]["id"] == sha
        and tagged_value(tag["message"], DIGEST_LINE, "ZIP digest") == approved
        and tagged_value(tag["message"], ASSET_LINE, "asset commit") == asset_commit,
        "Live annotated tag does not match the tested commit and ZIP digest.",
    )


def check_release(found, sha, description, links):
    if found is None:
        return
    expect = {(x["name"], x["url"], x["link_type"]) for x in links}
    actual = [(x["name"], x["url"], x["link_type"]) for x in found["assets"]["links"]]
    ensure(
        found["tag_name"] == TAG
        and found["commit"]["id"] == sha
        and found["name"] == f"EA Tracker {TAG}"
        and found["description"] == description
        and len(actual) == len(expect)
        and set(actual) == expect,
        "Existing release differs; no release or links were replaced.",
    )


def publish(api, sha, approved, asset_commit, files):
    ensure(
        hashlib.sha256(files[ZIP]).hexdigest() == approved,
        "ZIP differs from the digest in the tag.",
    )
    check_remote_tag(api, sha, approved, asset_commit)
    links = []
    for name, expected in files.items():
        path = f"/repository/files/{quote(name, safe='')}/raw?ref={asset_commit}"
        status, data = api.call("GET", path)
        ensure(
            status == 200 and data == expected,
            f"Asset commit did not yield the verified {name}.",
        )
        links.append(
            {
                "name": name,
                "url": f"{api.web_url}/-/raw/{asset_commit}/{quote(name, safe='')}",
                "link_type": "package",
            }
        )
    description = (
        f"EA Tracker {TAG} adds repeatable proposal acceptance checks, coverage evidence and clearer Case and payment service boundaries. "
        f"Source commit: `{sha}`. Software Quality ZIP SHA-256: `{approved}`. "
        "Installation-Manual.pdf is included at the archive root."
    )
    endpoint = "/releases/" + TAG
    current = checked_json(api, endpoint, optional=True)
    if current is None:
        status, _ = api.call(
            "POST",
            "/releases",
            json_body={
                "tag_name": TAG,
                "name": f"EA Tracker {TAG}",
                "description": description,
                "assets": {"links": links},
            },
        )
        ensure(status in (201, 409), f"Release creation returned {status}.")
    final = checked_json(api, endpoint)
    ensure(isinstance(final, dict), "GitLab returned no release.")
    check_release(final, sha, description, links)
    check_remote_tag(api, sha, approved, asset_commit)


def main():
    env = os.environ
    ensure(
        env["CI_PROJECT_PATH"] == env["RELEASE_PROJECT_PATH"]
        and env["CI_COMMIT_TAG"] == TAG
        and env["CI_PIPELINE_SOURCE"] == "push",
        "Publisher is only for an explicit release-project v1.0.2 tag push.",
    )
    repo = Path(env["CI_PROJECT_DIR"])
    sha = env["CI_COMMIT_SHA"]
    ensure(re.fullmatch(r"[0-9a-f]{40}", sha) is not None, "Invalid CI commit.")
    tagref = "refs/tags/" + TAG
    ensure(
        git(repo, "cat-file", "-t", tagref).strip() == b"tag",
        "A lightweight tag is not a release approval.",
    )
    ensure(
        git(repo, "rev-parse", "HEAD").decode().strip() == sha
        and git(repo, "rev-parse", tagref + "^{commit}").decode().strip() == sha,
        "Checkout/tag/CI commit mismatch.",
    )
    # Only publish the verified revision once it is actually on main.
    # The CI job explicitly fetches this ref; never trust a similarly named local branch.
    ensure(
        env.get("CI_DEFAULT_BRANCH") == "main",
        "Expected the default branch main.",
    )
    on_main = subprocess.run(
        [
            "git",
            "-C",
            str(repo),
            "merge-base",
            "--is-ancestor",
            sha,
            "refs/remotes/origin/main",
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    ensure(
        on_main.returncode == 0,
        "Tagged commit is not reachable from the fetched main.",
    )
    message = git(repo, "for-each-ref", "--format=%(contents)", tagref).decode()
    approved = tagged_value(message, DIGEST_LINE, "ZIP digest")
    asset_commit = tagged_value(message, ASSET_LINE, "asset commit")
    api = ReleaseAPI(env)
    check_remote_tag(api, sha, approved, asset_commit)
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / ZIP
        manual = repo / "docs/installation-manual.pdf"
        from argparse import Namespace

        entries = package.prepare(
            Namespace(repo=repo, ref=sha, manual=manual, overlay=None, replace=[])
        )
        package.write_zip(out, entries)
        package.verify(out, entries)
        files = {ZIP: out.read_bytes(), package.MANUAL: entries[package.MANUAL].data}
        files["SHA256SUMS"] = "".join(
            f"{hashlib.sha256(v).hexdigest()}  {k}\n" for k, v in files.items()
        ).encode()
        publish(api, sha, approved, asset_commit, files)
    print(
        f"Verified GitLab release {TAG}, commit {sha}, tester ZIP SHA-256 {approved}."
    )


if __name__ == "__main__":
    main()
