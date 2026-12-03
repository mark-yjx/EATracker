#!/usr/bin/env python3
"""Build, validate and promote the same Docker images on the dedicated T14s runner."""

import argparse
import contextlib
import fcntl
import gzip
import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import time
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

REPO = Path(__file__).resolve().parents[1]
FILES = (
    "compose.app.yaml",
    "smoke.py",
    "bootstrap_runtime.py",
    "seed_validation_rule.py",
    "verify_runtime.py",
)
LEGACY_BACKUP_FILES = ("compose.app.yaml", "smoke.py", "bootstrap_runtime.py")
SHA = re.compile(r"[0-9a-f]{40}")
IMAGE_ID = re.compile(r"sha256:[0-9a-f]{64}")
PROJECT = "donut-demo-app"


def run(args, *, env=None, capture=False, stdin=None):
    result = subprocess.run(
        [str(arg) for arg in args],
        env=env,
        input=stdin,
        text=True,
        check=True,
        stdout=subprocess.PIPE if capture else None,
    )
    return result.stdout.strip() if capture else ""


def checksum(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def write_json(path, value):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(value, indent=2) + "\n")
    temporary.chmod(0o600)
    temporary.replace(path)


def validate_origin(value):
    parts = urlsplit(value)
    if (
        parts.scheme != "https"
        or not parts.hostname
        or parts.username
        or parts.password
        or parts.path
        or parts.query
        or parts.fragment
    ):
        raise ValueError(
            "DONUT_DEMO_URL must be an exact HTTPS origin without a trailing slash"
        )
    return value


def read_env(path):
    if not path.is_absolute() or not path.is_file() or path.is_symlink():
        raise ValueError("Use an absolute path to a private regular environment file")
    if path.stat().st_mode & 0o077:
        raise ValueError("The deployment environment file must have mode 600")
    values = {}
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        key, separator, value = line.partition("=")
        if not separator or key not in {
            "DONUT_DB_PASSWORD",
            "DONUT_RUNTIME_DB_PASSWORD",
            "DONUT_DB_VOLUME",
            "DONUT_EDGE_NETWORK",
            "DONUT_EMAIL_INTAKE_MOCK_ENABLED",
            "DONUT_POLICY_PUBLICATION_REQUIRED",
            "DONUT_DEMO_ACCESS_DIR",
        }:
            raise ValueError("Unexpected deployment environment field")
        values[key] = value
    for key in ("DONUT_DB_PASSWORD", "DONUT_RUNTIME_DB_PASSWORD"):
        if not re.fullmatch(r"[0-9a-f]{64}", values.get(key, "")):
            raise ValueError(
                "Use separate generated 64-character hexadecimal database passwords"
            )
    if values["DONUT_DB_PASSWORD"] == values["DONUT_RUNTIME_DB_PASSWORD"]:
        raise ValueError("Owner and runtime database passwords must differ")
    if values.get("DONUT_DB_VOLUME") != "donut-demo-app-postgres":
        raise ValueError(
            "Shared deployment must use the dedicated donut-demo-app-postgres volume"
        )
    if values.get("DONUT_EDGE_NETWORK") != "donut-demo_edge":
        raise ValueError(
            "Shared deployment must join the existing donut-demo_edge network"
        )
    if values.get("DONUT_EMAIL_INTAKE_MOCK_ENABLED", "false") not in {"true", "false"}:
        raise ValueError("Mock mailbox setting must be true or false")
    if values.get("DONUT_POLICY_PUBLICATION_REQUIRED", "false") not in {"true", "false"}:
        raise ValueError("Policy publication setting must be true or false")
    if "DONUT_DEMO_ACCESS_DIR" in values:
        directory = Path(values["DONUT_DEMO_ACCESS_DIR"])
        if (
            not directory.is_absolute()
            or directory.is_symlink()
            or not directory.is_dir()
        ):
            raise ValueError(
                "Demo login directory must be an existing absolute directory"
            )
    return values


def verify_release(
    directory, expected=None, require_validation=False, *, allow_legacy_backup=False
):
    manifest = json.loads((directory / "manifest.json").read_text())
    revision = manifest.get("revision", "")
    if not SHA.fullmatch(revision) or (expected and revision != expected):
        raise ValueError("Release revision does not match the requested commit")
    if set(manifest.get("images", {})) not in (
        {"api", "web"},
        {"api", "web", "mailpit"},
    ):
        raise ValueError("Release must contain API, gateway and optionally Mailpit")
    if not all(IMAGE_ID.fullmatch(value) for value in manifest["images"].values()):
        raise ValueError("Release images must use content IDs")
    files = set(manifest.get("files", {}))
    if files != set(FILES) and not (
        allow_legacy_backup
        and not require_validation
        and files == set(LEGACY_BACKUP_FILES)
    ):
        raise ValueError("Unexpected release file list")
    for name in files:
        if checksum(directory / name) != manifest["files"][name]:
            raise ValueError("Release configuration checksum mismatch")
    if (directory / "images.tar.gz").exists() and (
        checksum(directory / "images.tar.gz") != manifest["archive_sha256"]
    ):
        raise ValueError("Image archive checksum mismatch")
    if require_validation:
        report = json.loads((directory / "validation.json").read_text())
        if (
            report.get("status") != "passed"
            or report.get("cleanup") != "completed"
            or report.get("manifest_sha256") != checksum(directory / "manifest.json")
        ):
            raise ValueError("This exact release has not passed isolated CD validation")
    return manifest


def compose(directory, project, environment, *args, capture=False, stdin=None):
    # Ignore ambient Compose and application variables; use only explicit configuration.
    clean = {
        k: v for k, v in os.environ.items() if not k.startswith(("DONUT_", "COMPOSE_"))
    }
    clean.update(environment)
    return run(
        [
            "docker",
            "compose",
            "--project-name",
            project,
            "--env-file",
            "/dev/null",
            "-f",
            directory / "compose.app.yaml",
            *args,
        ],
        env=clean,
        capture=capture,
        stdin=stdin,
    )


def image_environment(manifest, origin):
    return {
        "DONUT_API_IMAGE": manifest["images"]["api"],
        "DONUT_WEB_IMAGE": manifest["images"]["web"],
        "DONUT_ALLOWED_ORIGINS": json.dumps([validate_origin(origin)]),
        **(
            {"DONUT_MAILPIT_IMAGE": manifest["images"]["mailpit"]}
            if "mailpit" in manifest["images"]
            else {}
        ),
    }


def enable_smtp(environment, manifest, team_user=None):
    if "mailpit" not in manifest["images"]:
        raise ValueError("This release has no validated SMTP mailbox image")
    environment["COMPOSE_PROFILES"] = "smtp-mailbox"
    environment["DONUT_SMTP_MAILBOX_CONFIG_FILE"] = "/run/donut-mailbox/config.json"
    if team_user:
        environment["DONUT_SMTP_TEAM_USER"] = team_user


def setup_smtp(directory, project, environment):
    compose(
        directory, project, environment, "run", "--rm", "--no-deps", "mailbox-setup"
    )


def load_images(directory, manifest):
    if (directory / "images.tar.gz").exists():
        run(["docker", "load", "--input", directory / "images.tar.gz"])
    for service, image in manifest["images"].items():
        revision = run(
            [
                "docker",
                "image",
                "inspect",
                "--format",
                '{{index .Config.Labels "org.opencontainers.image.revision"}}',
                image,
            ],
            capture=True,
        )
        if revision != manifest["revision"]:
            raise ValueError(f"{service} image revision mismatch")


def build(directory, revision, platform):
    if not SHA.fullmatch(revision):
        raise ValueError("Use a full Git commit SHA")
    if directory.exists():
        manifest = verify_release(directory, revision)
        if manifest["platform"] != platform:
            raise ValueError("Existing release targets a different platform")
        load_images(directory, manifest)
        print(f"Reusing immutable release {revision}")
        return
    directory.mkdir(parents=True, mode=0o700)
    images = {}
    tags = []
    for service, context, dockerfile in (
        ("api", REPO / "backend", REPO / "backend/Dockerfile"),
        ("web", REPO, REPO / "deploy/gateway/Dockerfile"),
        ("mailpit", REPO / "deploy/mailpit", REPO / "deploy/mailpit/Dockerfile"),
    ):
        tag = f"donut-{service}:{revision}"
        run(
            [
                "docker",
                "build",
                "--platform",
                platform,
                "--label",
                f"org.opencontainers.image.revision={revision}",
                "--build-arg",
                f"DONUT_REVISION={revision}",
                "--tag",
                tag,
                "--file",
                dockerfile,
                context,
            ]
        )
        images[service] = run(
            ["docker", "image", "inspect", "--format", "{{.Id}}", tag], capture=True
        )
        tags.append(tag)
    with gzip.open(directory / "images.tar.gz", "wb") as archive:
        process = subprocess.Popen(["docker", "save", *tags], stdout=subprocess.PIPE)
        try:
            shutil.copyfileobj(process.stdout, archive)
        finally:
            process.stdout.close()
        if process.wait():
            raise RuntimeError("Docker image export failed")
    for name in FILES:
        shutil.copyfile(REPO / "deploy" / name, directory / name)
    migration = run(
        [
            "docker",
            "run",
            "--rm",
            "--network",
            "none",
            images["api"],
            "/app/.venv/bin/python",
            "-c",
            (
                "from alembic.config import Config; from alembic.script import ScriptDirectory; "
                "print(ScriptDirectory.from_config(Config('alembic.ini')).get_current_head())"
            ),
        ],
        capture=True,
    )
    write_json(
        directory / "manifest.json",
        {
            "revision": revision,
            "platform": platform,
            "images": images,
            "archive_sha256": checksum(directory / "images.tar.gz"),
            "files": {name: checksum(directory / name) for name in FILES},
            "migration_head": migration,
        },
    )
    print(f"Built immutable release {revision}")


def validate(directory, expected):
    manifest = verify_release(directory, expected)
    load_images(directory, manifest)
    project = "donut-cd-" + secrets.token_hex(8)
    environment = {
        **image_environment(manifest, "https://cd-validation.invalid"),
        "DONUT_DB_PASSWORD": secrets.token_hex(32),
        "DONUT_RUNTIME_DB_PASSWORD": secrets.token_hex(32),
        "DONUT_DB_VOLUME": project + "-postgres",
        "DONUT_EDGE_NETWORK": project + "-edge",
        "DONUT_CD_VALIDATION": project,
    }
    smtp_mailbox = "mailpit" in manifest["images"]
    if smtp_mailbox:
        enable_smtp(environment, manifest, "smtp-cd-owner")
    run(
        [
            "docker",
            "network",
            "create",
            "--label",
            f"donut.cd.validation={project}",
            environment["DONUT_EDGE_NETWORK"],
        ]
    )
    started = time.time()
    report = {
        "revision": manifest["revision"],
        "manifest_sha256": checksum(directory / "manifest.json"),
        "status": "failed",
    }
    try:
        compose(directory, project, environment, "config", "--quiet")
        compose(
            directory,
            project,
            environment,
            "up",
            "-d",
            "--wait",
            "--wait-timeout",
            "120",
            "db",
        )
        compose(
            directory,
            project,
            environment,
            "run",
            "--rm",
            "--no-deps",
            "migrate",
            "/app/.venv/bin/alembic",
            "upgrade",
            "head",
        )
        compose(
            directory,
            project,
            environment,
            "run",
            "--rm",
            "--no-deps",
            "migrate",
            "/app/.venv/bin/alembic",
            "check",
        )
        compose(
            directory,
            project,
            environment,
            "run",
            "--rm",
            "--no-deps",
            "-T",
            "migrate",
            "/app/.venv/bin/python",
            "-",
            stdin=(directory / "seed_validation_rule.py").read_text(),
        )
        provision_runtime(directory, project, environment)
        if smtp_mailbox:
            setup_smtp(directory, project, environment)
        compose(
            directory,
            project,
            environment,
            "up",
            "-d",
            "--wait",
            "--wait-timeout",
            "120",
            "api",
            "web",
            *(["mailpit", "email-worker"] if smtp_mailbox else []),
        )
        compose(
            directory,
            project,
            environment,
            "exec",
            "-T",
            "api",
            "/app/.venv/bin/python",
            "-",
            stdin=(directory / "smoke.py").read_text(),
        )
        if smtp_mailbox:
            compose(
                directory,
                project,
                environment,
                "exec",
                "-T",
                "api",
                "/app/.venv/bin/python",
                "-m",
                "scripts.smoke_smtp_mailbox",
            )
        original_data = validation_data_snapshot(directory, project, environment)
        provision_runtime(directory, project, environment)
        if smtp_mailbox:
            setup_smtp(directory, project, environment)
        repeated_data = validation_data_snapshot(directory, project, environment)
        if original_data != repeated_data:
            raise ValueError(
                "Repeated runtime bootstrap changed existing database data"
            )
        verify_runtime(directory, project, environment)
        compose(
            directory,
            project,
            environment,
            "exec",
            "-T",
            "db",
            "psql",
            "-v",
            "ON_ERROR_STOP=1",
            "-U",
            "donut",
            "-d",
            "donut",
            "-c",
            "GRANT UPDATE (above_ea) ON TABLE public.calculation_results TO donut_runtime",
        )
        verify_runtime(directory, project, environment, unsafe=True)
        provision_runtime(directory, project, environment)
        verify_runtime(directory, project, environment)
        actual = compose(
            directory,
            project,
            environment,
            "exec",
            "-T",
            "web",
            "wget",
            "-qO-",
            "http://127.0.0.1:8080/__version",
            capture=True,
        )
        if actual != manifest["revision"]:
            raise ValueError("Gateway reports a different deployed commit")
        report.update(
            status="passed",
            checks=[
                "migration",
                "model drift",
                "fresh and repeated real runtime bootstrap",
                "business data and calculation history preserved on repeat",
                "non-owner production permission verifier and API startup",
                "unsafe calculation grants rejected by verifier and API startup",
                "runtime grants repaired by real bootstrap",
                "readiness",
                "gateway revision",
                "login",
                "secure cookies",
                "CSRF",
                "logout replay",
                "frontend and static assets",
                "case, calculation and append-only histories",
                *(
                    [
                        "SMTP, retained MIME, durable forwarding, duplicate replay and mailbox team access"
                    ]
                    if smtp_mailbox
                    else []
                ),
            ],
        )
    finally:
        # This randomly named project and volume were created by this command only.
        # The shared project, database and Tailscale volume are never passed here.
        try:
            compose(
                directory, project, environment, "down", "--volumes", "--remove-orphans"
            )
            run(["docker", "network", "rm", environment["DONUT_EDGE_NETWORK"]])
            report["cleanup"] = "completed"
        finally:
            report["duration_seconds"] = round(time.time() - started, 2)
            write_json(directory / "validation.json", report)
    print("Isolated CD validation passed; disposable project removed")


def provision_runtime(directory, project, environment):
    compose(
        directory,
        project,
        environment,
        "run",
        "--rm",
        "--no-deps",
        "-T",
        "migrate",
        "/app/.venv/bin/python",
        "-",
        stdin=(directory / "bootstrap_runtime.py").read_text(),
    )


def validation_data_snapshot(directory, project, environment):
    data = compose(
        directory,
        project,
        environment,
        "exec",
        "-T",
        "db",
        "pg_dump",
        "--data-only",
        "--column-inserts",
        "--schema=public",
        "-U",
        "donut",
        "donut",
        capture=True,
    )
    if "INSERT INTO public.calculation_results" not in data:
        raise ValueError("CD smoke did not create calculation history")
    stable_data = "\n".join(
        line
        for line in data.splitlines()
        if not line.startswith(("\\restrict ", "\\unrestrict "))
    )
    return hashlib.sha256(stable_data.encode()).hexdigest()


def verify_runtime(directory, project, environment, *, unsafe=False):
    command = ["/app/.venv/bin/python", "-"]
    if unsafe:
        command.append("unsafe")
    compose(
        directory,
        project,
        environment,
        "run",
        "--rm",
        "--no-deps",
        "-T",
        "api",
        *command,
        stdin=(directory / "verify_runtime.py").read_text(),
    )


def check_public(origin, revision):
    # Require real HTTPS with normal certificate verification, including on Tailscale.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for path in ("/health/ready", "/__version", "/"):
        with opener.open(origin + path, timeout=15) as response:
            if response.status != 200:
                raise RuntimeError("HTTPS deployment check failed")
            if path == "/__version" and response.read().decode().strip() != revision:
                raise ValueError("HTTPS endpoint serves a different release")
            if path == "/" and b'id="root"' not in response.read():
                raise ValueError("HTTPS endpoint does not serve the built frontend")


@contextlib.contextmanager
def deployment_lock(root):
    if not root.is_absolute() or root.is_symlink():
        raise ValueError("Deployment root must be an absolute private directory")
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (root / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def backup_database(directory, environment, root):
    destination = root / "backups"
    destination.mkdir(mode=0o700, exist_ok=True)
    path = destination / (time.strftime("%Y%m%dT%H%M%S") + ".sql.gz")
    with path.open("xb") as raw:
        path.chmod(0o600)
        with gzip.GzipFile(fileobj=raw, mode="wb") as archive:
            clean = {
                k: v
                for k, v in os.environ.items()
                if not k.startswith(("DONUT_", "COMPOSE_"))
            }
            clean.update(environment)
            process = subprocess.Popen(
                [
                    "docker",
                    "compose",
                    "--project-name",
                    PROJECT,
                    "--env-file",
                    "/dev/null",
                    "-f",
                    str(directory / "compose.app.yaml"),
                    "exec",
                    "-T",
                    "db",
                    "pg_dump",
                    "-U",
                    "donut",
                    "donut",
                ],
                env=clean,
                stdout=subprocess.PIPE,
            )
            try:
                shutil.copyfileobj(process.stdout, archive)
            finally:
                process.stdout.close()
            if process.wait():
                raise RuntimeError("Database backup failed; deployment stopped")
    return path.name


def deploy(
    directory,
    root,
    env_file,
    origin,
    expected,
    *,
    mock_mailbox=False,
    smtp_mailbox=False,
    smtp_team_user=None,
):
    origin = validate_origin(origin)
    private = read_env(env_file)
    manifest = verify_release(directory, expected, require_validation=True)
    with deployment_lock(root):
        load_images(directory, manifest)
        run(
            ["docker", "network", "inspect", private["DONUT_EDGE_NETWORK"]],
            capture=True,
        )
        current_path = root / "current.json"
        current = (
            json.loads(current_path.read_text()) if current_path.exists() else None
        )
        environment = {**private, **image_environment(manifest, origin)}
        if mock_mailbox:
            environment["DONUT_EMAIL_INTAKE_MOCK_ENABLED"] = "true"
        if smtp_mailbox:
            if not smtp_team_user:
                raise ValueError(
                    "SMTP deployment requires an explicit existing team username"
                )
            enable_smtp(environment, manifest, smtp_team_user)
        backup = None
        if current:
            old_directory = root / "releases" / current["revision"]
            # The installed release may predate the two isolated-validation helpers.
            # Accept its exact historical format only to back up the existing DB;
            # candidate validation/promotion still requires the current FILES set.
            old_manifest = verify_release(
                old_directory, current["revision"], allow_legacy_backup=True
            )
            backup = backup_database(
                old_directory,
                {**private, **image_environment(old_manifest, origin)},
                root,
            )
        else:
            # Never treat an existing database or untracked stack as a new deployment.
            existing = run(
                [
                    "docker",
                    "volume",
                    "ls",
                    "--filter",
                    f"name=^{private['DONUT_DB_VOLUME']}$",
                    "--format",
                    "{{.Name}}",
                ],
                capture=True,
            )
            if existing:
                raise ValueError(
                    "Untracked shared database already exists; administrator must reconcile it"
                )
        target = root / "releases" / manifest["revision"]
        target.mkdir(parents=True, exist_ok=True, mode=0o700)
        for name in (*FILES, "manifest.json", "validation.json"):
            shutil.copyfile(directory / name, target / name)
        compose(target, PROJECT, environment, "config", "--quiet")
        compose(
            target,
            PROJECT,
            environment,
            "up",
            "-d",
            "--wait",
            "--wait-timeout",
            "120",
            "db",
        )
        compose(
            target,
            PROJECT,
            environment,
            "run",
            "--rm",
            "--no-deps",
            "migrate",
            "/app/.venv/bin/alembic",
            "upgrade",
            "head",
        )
        provision_runtime(target, PROJECT, environment)
        if smtp_mailbox:
            setup_smtp(target, PROJECT, environment)
        elif current and current.get("smtp_mailbox"):
            compose(target, PROJECT, environment, "stop", "email-worker", "mailpit")
        compose(
            target,
            PROJECT,
            environment,
            "up",
            "-d",
            "--wait",
            "--wait-timeout",
            "120",
            "api",
            "web",
            *(["mailpit", "email-worker"] if smtp_mailbox else []),
        )
        check_public(origin, manifest["revision"])
        state = {
            "revision": manifest["revision"],
            "images": manifest["images"],
            "migration_head": manifest["migration_head"],
            "backup": backup,
            "status": "passed",
            "mock_mailbox": environment.get("DONUT_EMAIL_INTAKE_MOCK_ENABLED", "false")
            == "true",
            "smtp_mailbox": smtp_mailbox,
            "policy_publication_required": environment.get(
                "DONUT_POLICY_PUBLICATION_REQUIRED", "false"
            ) == "true",
        }
        if current and current["revision"] != manifest["revision"]:
            write_json(root / "previous.json", current)
        write_json(current_path, state)
        write_json(directory / "deployment.json", state)
    print(f"Shared HTTPS deployment verified: {manifest['revision']}")


def rollback(root, env_file, origin):
    origin = validate_origin(origin)
    private = read_env(env_file)
    with deployment_lock(root):
        current = json.loads((root / "current.json").read_text())
        previous = json.loads((root / "previous.json").read_text())
        if current["migration_head"] != previous["migration_head"]:
            raise ValueError(
                "Schema differs; administrator must review recovery "
                "instead of automatically downgrading"
            )
        directory = root / "releases" / previous["revision"]
        manifest = verify_release(
            directory, previous["revision"], require_validation=True
        )
        load_images(directory, manifest)
        environment = {**private, **image_environment(manifest, origin)}
        environment["DONUT_EMAIL_INTAKE_MOCK_ENABLED"] = (
            "true" if previous.get("mock_mailbox", False) else "false"
        )
        if previous.get("smtp_mailbox"):
            enable_smtp(environment, manifest)
        actual_schema = compose(
            directory,
            PROJECT,
            environment,
            "run",
            "--rm",
            "--no-deps",
            "api",
            "/app/.venv/bin/python",
            "-c",
            "from app.core.config import Settings; from app.db.session import make_engine; "
            "from sqlalchemy import text; e=make_engine(Settings()); "
            "c=e.connect(); "
            "print(c.execute(text('SELECT version_num FROM alembic_version')).scalar_one())",
            capture=True,
        )
        if actual_schema != previous["migration_head"]:
            raise ValueError("Actual database schema differs from the rollback release")
        if current.get("smtp_mailbox") and not previous.get("smtp_mailbox"):
            current_directory = root / "releases" / current["revision"]
            current_manifest = verify_release(
                current_directory, current["revision"], require_validation=True
            )
            compose(
                current_directory,
                PROJECT,
                {**private, **image_environment(current_manifest, origin)},
                "stop",
                "email-worker",
                "mailpit",
            )
        compose(
            directory,
            PROJECT,
            environment,
            "up",
            "-d",
            "--wait",
            "--wait-timeout",
            "120",
            "api",
            "web",
            *(["mailpit", "email-worker"] if previous.get("smtp_mailbox") else []),
        )
        check_public(origin, previous["revision"])
        write_json(root / "current.json", previous)
        write_json(root / "previous.json", current)
    print(f"Compatible application rollback verified: {previous['revision']}")


def prepare_demo(directory, root, env_file, origin, expected, username):
    """Add synthetic fixtures only to the exact installed, validated Demo release."""
    origin = validate_origin(origin)
    private = read_env(env_file)
    manifest = verify_release(directory, expected, require_validation=True)
    with deployment_lock(root):
        current = json.loads((root / "current.json").read_text())
        if current.get("revision") != expected or current.get("status") != "passed":
            raise ValueError(
                "Demo data must use the currently deployed successful release"
            )
        check_public(origin, expected)
        installed = root / "releases" / expected
        installed_manifest = verify_release(
            installed, expected, require_validation=True
        )
        if installed_manifest != manifest:
            raise ValueError("Installed release differs from the validated candidate")
        environment = {**private, **image_environment(manifest, origin)}
        backup = backup_database(installed, environment, root)
        output = compose(
            installed,
            PROJECT,
            environment,
            "run",
            "--rm",
            "--no-deps",
            "-T",
            "migrate",
            "/app/.venv/bin/python",
            "-m",
            "scripts.prepare_demo_a",
            "--username",
            username,
            "--shared-demo-confirmation",
            "donut-demo-synthetic-data",
            capture=True,
        )
        report = json.loads(output)
        report.update(revision=expected, backup=backup)
        write_json(directory / "demo-data.json", report)
        check_public(origin, expected)
    print(json.dumps(report))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="command", required=True)
    for command in ("build", "validate", "deploy", "rollback", "prepare-demo"):
        subparser = subcommands.add_parser(command)
        if command != "rollback":
            subparser.add_argument("--release", type=Path, required=True)
            subparser.add_argument("--revision", required=True)
        if command == "build":
            subparser.add_argument("--platform", default="linux/amd64")
        if command == "deploy":
            subparser.add_argument("--mock-mailbox", action="store_true")
            subparser.add_argument("--smtp-mailbox", action="store_true")
            subparser.add_argument("--smtp-team-user")
        if command == "prepare-demo":
            subparser.add_argument("--username", required=True)
        if command in {"deploy", "rollback", "prepare-demo"}:
            subparser.add_argument("--root", type=Path, required=True)
            subparser.add_argument("--env-file", type=Path, required=True)
            subparser.add_argument("--url", required=True)
    args = parser.parse_args()
    if args.command == "build":
        build(args.release.resolve(), args.revision, args.platform)
    elif args.command == "validate":
        validate(args.release.resolve(), args.revision)
    elif args.command == "deploy":
        deploy(
            args.release.resolve(),
            args.root,
            args.env_file,
            args.url,
            args.revision,
            mock_mailbox=args.mock_mailbox,
            smtp_mailbox=args.smtp_mailbox,
            smtp_team_user=args.smtp_team_user,
        )
    elif args.command == "prepare-demo":
        prepare_demo(
            args.release.resolve(),
            args.root,
            args.env_file,
            args.url,
            args.revision,
            args.username,
        )
    else:
        rollback(args.root, args.env_file, args.url)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, RuntimeError, OSError, subprocess.CalledProcessError) as error:
        raise SystemExit(f"CD failed: {error}") from None
