import importlib.util
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import yaml

DEPLOY = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("donut_cd", DEPLOY / "cd.py")
cd = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cd)
REVISION = "a" * 40


class DeliveryTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.release = self.root / "release"
        self.release.mkdir()
        for name in cd.FILES:
            (self.release / name).write_text((DEPLOY / name).read_text())
        (self.release / "images.tar.gz").write_bytes(b"synthetic archive")
        self.manifest = {
            "revision": REVISION,
            "images": {"api": "sha256:" + "a" * 64, "web": "sha256:" + "b" * 64},
            "archive_sha256": cd.checksum(self.release / "images.tar.gz"),
            "files": {name: cd.checksum(self.release / name) for name in cd.FILES},
            "migration_head": "0001_authentication",
            "platform": "linux/amd64",
        }
        cd.write_json(self.release / "manifest.json", self.manifest)

    def test_release_rejects_archive_tampering(self):
        (self.release / "images.tar.gz").write_bytes(b"tampered")
        with self.assertRaisesRegex(ValueError, "archive checksum"):
            cd.verify_release(self.release, REVISION)

    def test_release_rejects_configuration_tampering(self):
        (self.release / "compose.app.yaml").write_text("services: {}")
        with self.assertRaisesRegex(ValueError, "configuration checksum"):
            cd.verify_release(self.release, REVISION)

    def test_revision_must_match_requested_commit(self):
        with self.assertRaisesRegex(ValueError, "revision"):
            cd.verify_release(self.release, "b" * 40)

    def test_extra_release_paths_are_rejected(self):
        self.manifest["files"]["../outside"] = "anything"
        cd.write_json(self.release / "manifest.json", self.manifest)
        with self.assertRaisesRegex(ValueError, "file list"):
            cd.verify_release(self.release)

    def legacy_release(self, directory=None, revision=REVISION):
        directory = directory or self.release
        directory.mkdir(parents=True, exist_ok=True)
        for name in cd.LEGACY_BACKUP_FILES:
            (directory / name).write_text((DEPLOY / name).read_text())
        manifest = {
            **self.manifest,
            "revision": revision,
            "files": {
                name: cd.checksum(directory / name) for name in cd.LEGACY_BACKUP_FILES
            },
        }
        cd.write_json(directory / "manifest.json", manifest)
        return manifest

    def test_legacy_release_is_accepted_only_for_installed_backup(self):
        manifest = self.legacy_release()
        original = (self.release / "manifest.json").read_bytes()
        with self.assertRaisesRegex(ValueError, "file list"):
            cd.verify_release(self.release, REVISION)
        self.assertEqual(
            cd.verify_release(self.release, REVISION, allow_legacy_backup=True),
            manifest,
        )
        self.assertEqual((self.release / "manifest.json").read_bytes(), original)
        with self.assertRaisesRegex(ValueError, "revision"):
            cd.verify_release(self.release, "b" * 40, allow_legacy_backup=True)

    def test_legacy_backup_does_not_allow_legacy_promotion(self):
        self.legacy_release()
        cd.write_json(
            self.release / "validation.json",
            {
                "status": "passed",
                "cleanup": "completed",
                "manifest_sha256": cd.checksum(self.release / "manifest.json"),
            },
        )
        with self.assertRaisesRegex(ValueError, "file list"):
            cd.verify_release(
                self.release,
                REVISION,
                require_validation=True,
                allow_legacy_backup=True,
            )

    def test_legacy_backup_rejects_partial_and_extra_file_lists(self):
        legacy = self.legacy_release()
        invalid_lists = (
            {
                name: value
                for name, value in legacy["files"].items()
                if name != "smoke.py"
            },
            {
                **legacy["files"],
                "seed_validation_rule.py": self.manifest["files"][
                    "seed_validation_rule.py"
                ],
            },
            {**legacy["files"], "../outside": "anything"},
        )
        for files in invalid_lists:
            with self.subTest(files=files):
                cd.write_json(
                    self.release / "manifest.json", {**legacy, "files": files}
                )
                with self.assertRaisesRegex(ValueError, "file list"):
                    cd.verify_release(self.release, allow_legacy_backup=True)

    def test_legacy_backup_still_rejects_configuration_tampering(self):
        self.legacy_release()
        (self.release / "compose.app.yaml").write_text("services: {}")
        with self.assertRaisesRegex(ValueError, "configuration checksum"):
            cd.verify_release(self.release, allow_legacy_backup=True)

    def test_legacy_backup_still_rejects_archive_tampering(self):
        self.legacy_release()
        (self.release / "images.tar.gz").write_bytes(b"tampered")
        with self.assertRaisesRegex(ValueError, "archive checksum"):
            cd.verify_release(self.release, allow_legacy_backup=True)

    def test_deploy_backs_up_legacy_installation_before_migration(self):
        application = self.root / "application"
        old_revision = "b" * 40
        installed = application / "releases" / old_revision
        old_manifest = self.legacy_release(installed, old_revision)
        current = {"revision": old_revision, "migration_head": "0004_audit"}
        cd.write_json(application / "current.json", current)
        cd.write_json(
            self.release / "validation.json",
            {
                "status": "passed",
                "cleanup": "completed",
                "manifest_sha256": cd.checksum(self.release / "manifest.json"),
            },
        )
        before = (installed / "manifest.json").read_bytes()
        order = []
        private = {"DONUT_EDGE_NETWORK": "donut-demo_edge"}
        with (
            patch.object(cd, "read_env", return_value=private),
            patch.object(cd, "load_images"),
            patch.object(cd, "run"),
            patch.object(cd, "provision_runtime"),
            patch.object(cd, "check_public"),
            patch.object(
                cd,
                "backup_database",
                side_effect=lambda *args: order.append("backup") or "backup.sql.gz",
            ) as backup,
            patch.object(
                cd, "compose", side_effect=lambda *args, **kwargs: order.append(args[3])
            ) as composed,
        ):
            cd.deploy(
                self.release,
                application,
                self.root / "private.env",
                "https://demo.example",
                REVISION,
                mock_mailbox=True,
            )
        self.assertEqual(
            composed.call_args.args[2]["DONUT_EMAIL_INTAKE_MOCK_ENABLED"], "true"
        )
        self.assertLess(order.index("backup"), order.index("run"))
        self.assertEqual(backup.call_args.args[0], installed)
        self.assertEqual(
            backup.call_args.args[1]["DONUT_API_IMAGE"], old_manifest["images"]["api"]
        )
        self.assertEqual((installed / "manifest.json").read_bytes(), before)
        self.assertEqual(
            json.loads((application / "previous.json").read_text()), current
        )
        promoted = json.loads((application / "current.json").read_text())
        self.assertEqual(promoted["revision"], REVISION)
        self.assertEqual(promoted["backup"], "backup.sql.gz")
        self.assertIs(promoted["mock_mailbox"], True)

    def test_validation_is_bound_to_exact_manifest(self):
        cd.write_json(
            self.release / "validation.json",
            {"status": "passed", "manifest_sha256": "wrong"},
        )
        with self.assertRaisesRegex(ValueError, "not passed"):
            cd.verify_release(self.release, require_validation=True)

    def test_mutable_image_tags_are_rejected(self):
        self.manifest["images"]["api"] = "donut-api:latest"
        cd.write_json(self.release / "manifest.json", self.manifest)
        with self.assertRaisesRegex(ValueError, "content IDs"):
            cd.verify_release(self.release)

    def test_smtp_requires_a_packaged_content_addressed_image(self):
        with self.assertRaisesRegex(ValueError, "no validated SMTP"):
            cd.enable_smtp({}, self.manifest, "existing-ops")
        self.manifest["images"]["mailpit"] = "mailpit:latest"
        cd.write_json(self.release / "manifest.json", self.manifest)
        with self.assertRaisesRegex(ValueError, "content IDs"):
            cd.verify_release(self.release)
        self.manifest["images"]["mailpit"] = "sha256:" + "c" * 64
        cd.write_json(self.release / "manifest.json", self.manifest)
        manifest = cd.verify_release(self.release)
        environment = cd.image_environment(manifest, "https://demo.example")
        cd.enable_smtp(environment, manifest, "existing-ops")
        self.assertEqual(environment["DONUT_MAILPIT_IMAGE"], "sha256:" + "c" * 64)
        self.assertEqual(environment["COMPOSE_PROFILES"], "smtp-mailbox")
        self.assertEqual(environment["DONUT_SMTP_TEAM_USER"], "existing-ops")

    def test_smtp_setup_failure_prevents_application_promotion(self):
        self.manifest["images"]["mailpit"] = "sha256:" + "c" * 64
        cd.write_json(self.release / "manifest.json", self.manifest)
        cd.write_json(
            self.release / "validation.json",
            {
                "status": "passed",
                "cleanup": "completed",
                "manifest_sha256": cd.checksum(self.release / "manifest.json"),
            },
        )
        application = self.root / "application"
        with (
            patch.object(
                cd,
                "read_env",
                return_value={
                    "DONUT_EDGE_NETWORK": "donut-demo_edge",
                    "DONUT_DB_VOLUME": "donut-demo-app-postgres",
                },
            ),
            patch.object(cd, "load_images"),
            patch.object(cd, "run", return_value=""),
            patch.object(cd, "provision_runtime"),
            patch.object(cd, "compose") as composed,
            patch.object(cd, "setup_smtp", side_effect=ValueError("wrong team")),
            patch.object(cd, "check_public") as public,
            self.assertRaisesRegex(ValueError, "wrong team"),
        ):
            cd.deploy(
                self.release,
                application,
                self.root / "private.env",
                "https://demo.example",
                REVISION,
                smtp_mailbox=True,
                smtp_team_user="existing-ops",
            )
        self.assertFalse((application / "current.json").exists())
        public.assert_not_called()
        self.assertFalse(
            any(
                "up" in call.args[3:] and "api" in call.args[3:]
                for call in composed.call_args_list
            )
        )

    def test_validation_cleanup_must_finish_before_promotion(self):
        report = {
            "status": "passed",
            "manifest_sha256": cd.checksum(self.release / "manifest.json"),
        }
        cd.write_json(self.release / "validation.json", report)
        with self.assertRaisesRegex(ValueError, "not passed"):
            cd.verify_release(self.release, require_validation=True)
        report["cleanup"] = "completed"
        cd.write_json(self.release / "validation.json", report)
        self.assertEqual(
            cd.verify_release(self.release, require_validation=True)["revision"],
            REVISION,
        )

    def test_data_snapshot_ignores_random_psql_dump_guard_tokens(self):
        dumps = iter(
            (
                "\\restrict first-token\nINSERT INTO public.calculation_results VALUES (1);\n"
                "\\unrestrict first-token",
                "\\restrict second-token\nINSERT INTO public.calculation_results VALUES (1);\n"
                "\\unrestrict second-token",
            )
        )
        with patch.object(
            cd, "compose", side_effect=lambda *args, **kwargs: next(dumps)
        ):
            first = cd.validation_data_snapshot(self.release, "isolated", {})
            second = cd.validation_data_snapshot(self.release, "isolated", {})
        self.assertEqual(first, second)

    def test_https_origin_has_no_credentials_or_extra_path(self):
        for value in (
            "http://demo",
            "https://user:secret@demo",
            "https://demo/",
            "https://demo?q=1",
        ):
            with self.subTest(value=value), self.assertRaises(ValueError):
                cd.validate_origin(value)
        self.assertEqual(
            cd.validate_origin("https://demo.example"), "https://demo.example"
        )

    def test_private_environment_permissions_and_fixed_volume(self):
        path = self.root / "private.env"
        path.write_text(
            "DONUT_DB_PASSWORD="
            + "a" * 64
            + "\nDONUT_RUNTIME_DB_PASSWORD="
            + "b" * 64
            + "\nDONUT_DB_VOLUME=donut-demo-app-postgres\nDONUT_EDGE_NETWORK=donut-demo_edge\n"
        )
        path.chmod(0o644)
        with self.assertRaisesRegex(ValueError, "mode 600"):
            cd.read_env(path)
        path.chmod(0o600)
        self.assertEqual(cd.read_env(path)["DONUT_EDGE_NETWORK"], "donut-demo_edge")
        path.write_text(
            path.read_text().replace("donut-demo-app-postgres", "another-project-data")
        )
        with self.assertRaisesRegex(ValueError, "dedicated"):
            cd.read_env(path)

    def test_owner_and_runtime_cannot_share_a_password(self):
        path = self.root / "private.env"
        path.write_text(
            f"DONUT_DB_PASSWORD={'a' * 64}\nDONUT_RUNTIME_DB_PASSWORD={'a' * 64}\n"
            "DONUT_DB_VOLUME=donut-demo-app-postgres\nDONUT_EDGE_NETWORK=donut-demo_edge\n"
        )
        path.chmod(0o600)
        with self.assertRaisesRegex(ValueError, "must differ"):
            cd.read_env(path)

    def test_optional_deployment_controls_are_explicit_and_boolean(self):
        path = self.root / "private.env"
        base = (
            f"DONUT_DB_PASSWORD={'a' * 64}\nDONUT_RUNTIME_DB_PASSWORD={'b' * 64}\n"
            "DONUT_DB_VOLUME=donut-demo-app-postgres\nDONUT_EDGE_NETWORK=donut-demo_edge\n"
        )
        path.write_text(base)
        path.chmod(0o600)
        for key in ("DONUT_EMAIL_INTAKE_MOCK_ENABLED", "DONUT_POLICY_PUBLICATION_REQUIRED"):
            path.write_text(base)
            self.assertNotIn(key, cd.read_env(path))
            for value in ("true", "false"):
                path.write_text(base + f"{key}={value}\n")
                self.assertEqual(cd.read_env(path)[key], value)
            path.write_text(base + f"{key}=typo\n")
            with self.assertRaisesRegex(ValueError, "true or false"):
                cd.read_env(path)

    def test_failed_provisioning_prevents_api_start_and_cleans_validation(self):
        with (
            patch.object(cd, "load_images"),
            patch.object(cd, "run"),
            patch.object(cd, "compose") as compose,
            patch.object(
                cd, "provision_runtime", side_effect=RuntimeError("unsafe role")
            ),
        ):
            with self.assertRaisesRegex(RuntimeError, "unsafe role"):
                cd.validate(self.release, REVISION)
            startup = [c.args for c in compose.call_args_list if c.args[3] == "up"]
            self.assertEqual(len(startup), 1)
            self.assertEqual(startup[0][-1], "db")
            report = json.loads((self.release / "validation.json").read_text())
            self.assertEqual(report["status"], "failed")
            self.assertEqual(report["cleanup"], "completed")

    def test_demo_login_directory_requires_explicit_existing_absolute_path(self):
        path = self.root / "private.env"
        base = (
            f"DONUT_DB_PASSWORD={'a' * 64}\nDONUT_RUNTIME_DB_PASSWORD={'b' * 64}\n"
            "DONUT_DB_VOLUME=donut-demo-app-postgres\nDONUT_EDGE_NETWORK=donut-demo_edge\n"
        )
        path.write_text(base)
        path.chmod(0o600)
        self.assertNotIn("DONUT_DEMO_ACCESS_DIR", cd.read_env(path))
        for value in ("relative", str(self.root / "missing")):
            path.write_text(base + f"DONUT_DEMO_ACCESS_DIR={value}\n")
            with self.assertRaisesRegex(ValueError, "existing absolute"):
                cd.read_env(path)
        directory = self.root / "demo-access"
        directory.mkdir()
        path.write_text(base + f"DONUT_DEMO_ACCESS_DIR={directory}\n")
        self.assertEqual(cd.read_env(path)["DONUT_DEMO_ACCESS_DIR"], str(directory))

    def test_compose_does_not_inherit_ambient_secrets_or_project(self):
        with (
            patch.dict(
                os.environ,
                {"DONUT_DB_PASSWORD": "ambient", "COMPOSE_PROJECT_NAME": "other"},
            ),
            patch.object(cd, "run") as run,
        ):
            cd.compose(
                self.release,
                "donut-cd-test",
                {"DONUT_DB_PASSWORD": "explicit"},
                "config",
                "--quiet",
            )
            environment = run.call_args.kwargs["env"]
            self.assertEqual(environment["DONUT_DB_PASSWORD"], "explicit")
            self.assertNotIn("COMPOSE_PROJECT_NAME", environment)

    def test_failed_validation_cleans_only_its_unique_project(self):
        with (
            patch.object(cd, "load_images"),
            patch.object(cd, "run"),
            patch.object(cd, "compose") as compose,
        ):

            def action(directory, project, environment, *args, **kwargs):
                if args[0] == "up":
                    raise RuntimeError("Synthetic failure")
                self.assertTrue(project.startswith("donut-cd-"))
                self.assertEqual(environment["DONUT_DB_VOLUME"], project + "-postgres")

            compose.side_effect = action
            with self.assertRaisesRegex(RuntimeError, "Synthetic failure"):
                cd.validate(self.release, REVISION)
            cleanup = [
                call for call in compose.call_args_list if call.args[3] == "down"
            ]
            self.assertEqual(len(cleanup), 1)
            self.assertIn("--volumes", cleanup[0].args)
            report = json.loads((self.release / "validation.json").read_text())
            self.assertEqual(report["status"], "failed")
            self.assertEqual(report["cleanup"], "completed")

    def test_pipeline_limits_t14s_jobs_to_protected_main_outside_schedules(self):
        pipeline = yaml.safe_load((DEPLOY.parent / ".gitlab-ci.yml").read_text())
        for name in ("cd-validate-t14s", "deploy-demo", "prepare-demo-data"):
            job = pipeline[name]
            self.assertEqual(job["tags"], ["donut-cd"])
            self.assertEqual(job["resource_group"], "donut-t14s")
            self.assertEqual(len(job["rules"]), 2)
            self.assertEqual(
                job["rules"][0],
                {"if": '$CI_PIPELINE_SOURCE == "schedule"', "when": "never"},
            )
            rule = job["rules"][1]
            self.assertIn("$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH", rule["if"])
            self.assertIn('$CI_COMMIT_REF_PROTECTED == "true"', rule["if"])

    def test_automatic_deployment_requires_successful_validation(self):
        pipeline = yaml.safe_load((DEPLOY.parent / ".gitlab-ci.yml").read_text())
        validation = pipeline["cd-validate-t14s"]
        self.assertEqual(validation["rules"][1]["when"], "on_success")
        self.assertIs(validation["rules"][1]["allow_failure"], False)
        self.assertEqual(
            validation["needs"],
            [
                {"job": "backend-coverage", "artifacts": False},
                {"job": "browser-integration", "artifacts": False},
                {"job": "phase3-acceptance", "artifacts": False},
            ],
        )
        acceptance = pipeline["phase3-acceptance"]
        self.assertIs(acceptance.get("allow_failure", False), False)
        self.assertEqual(
            acceptance["rules"],
            [
                {"if": '$CI_PIPELINE_SOURCE == "merge_request_event"'},
                {"if": "$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH"},
            ],
        )
        browser_needs = {
            need["job"]: need for need in pipeline["browser-integration"]["needs"]
        }
        self.assertEqual(
            set(browser_needs),
            {
                "frontend-checks",
                "delivery-checks",
                "checkpoint-mock-checks",
            },
        )
        shard_count = pipeline["backend-checks"]["parallel"]
        self.assertEqual(shard_count, 16)
        self.assertIn(
            f"uv run python -m scripts.ci_tests verify --total {shard_count}",
            pipeline["backend-coverage"]["script"],
        )
        self.assertEqual(
            pipeline["backend-coverage"]["needs"],
            [{"job": "backend-checks", "artifacts": True}],
        )
        for name in ("backend-checks", "backend-coverage"):
            self.assertIs(pipeline[name].get("allow_failure", False), False)
        # The change-scoped mock job may be absent, but must pass when present.
        self.assertIs(browser_needs["checkpoint-mock-checks"]["optional"], True)
        self.assertIs(
            pipeline["checkpoint-mock-checks"].get("allow_failure", False), False
        )
        deployment = pipeline["deploy-demo"]
        self.assertEqual(deployment["rules"][1]["when"], "on_success")
        self.assertIs(deployment["rules"][1]["allow_failure"], False)
        self.assertEqual(
            deployment["needs"],
            [{"job": "cd-validate-t14s", "artifacts": True}],
        )

    def test_shared_compose_has_no_host_ports_or_docker_socket(self):
        compose = yaml.safe_load((DEPLOY / "compose.app.yaml").read_text())
        for service in compose["services"].values():
            self.assertNotIn("ports", service)
            self.assertNotIn("privileged", service)
            self.assertNotIn("/var/run/docker.sock", str(service))
        self.assertTrue(compose["networks"]["edge"]["external"])
        self.assertTrue(compose["networks"]["data"]["internal"])
        api = compose["services"]["api"]["environment"]
        migration = compose["services"]["migrate"]["environment"]
        self.assertNotIn("DONUT_DB_PASSWORD", str(api))
        self.assertIn("donut_runtime:", api["DONUT_DATABASE_URL"])
        self.assertIn("//donut:", migration["DONUT_DATABASE_URL"])
        self.assertEqual(compose["services"]["migrate"]["profiles"], ["maintenance"])

    def test_demo_data_is_an_explicit_action_after_deployment(self):
        pipeline = yaml.safe_load((DEPLOY.parent / ".gitlab-ci.yml").read_text())
        job = pipeline["prepare-demo-data"]
        self.assertEqual(job["rules"][1]["when"], "manual")
        self.assertEqual(job["needs"], [{"job": "deploy-demo", "artifacts": False}])

    def test_demo_data_rejects_a_release_that_is_not_current(self):
        application = self.root / "application"
        application.mkdir()
        cd.write_json(
            application / "current.json", {"revision": "b" * 40, "status": "passed"}
        )
        with (
            patch.object(cd, "read_env", return_value={}),
            patch.object(cd, "verify_release", return_value=self.manifest),
            patch.object(cd, "backup_database") as backup,
            patch.object(cd, "compose") as compose,
        ):
            with self.assertRaisesRegex(ValueError, "currently deployed"):
                cd.prepare_demo(
                    self.release,
                    application,
                    self.root / "private.env",
                    "https://demo.example",
                    REVISION,
                    "demo-ops",
                )
        backup.assert_not_called()
        compose.assert_not_called()

    def test_demo_data_backup_precedes_additive_preparation(self):
        application = self.root / "application"
        application.mkdir()
        cd.write_json(
            application / "current.json", {"revision": REVISION, "status": "passed"}
        )
        order = []
        report = {
            "dataset": "progressive-demo-a-v1",
            "created": 8,
            "existing": 0,
            "cases": [],
        }
        with (
            patch.object(cd, "read_env", return_value={}),
            patch.object(cd, "verify_release", return_value=self.manifest),
            patch.object(cd, "check_public"),
            patch.object(
                cd,
                "backup_database",
                side_effect=lambda *a: order.append("backup") or "b.sql.gz",
            ),
            patch.object(
                cd,
                "compose",
                side_effect=lambda *a, **k: order.append("seed") or json.dumps(report),
            ) as compose,
        ):
            cd.prepare_demo(
                self.release,
                application,
                self.root / "private.env",
                "https://demo.example",
                REVISION,
                "demo-ops",
            )
        self.assertEqual(order, ["backup", "seed"])
        self.assertIn("scripts.prepare_demo_a", compose.call_args.args)
        saved = json.loads((self.release / "demo-data.json").read_text())
        self.assertEqual(saved["backup"], "b.sql.gz")
        self.assertEqual(saved["revision"], REVISION)


if __name__ == "__main__":
    unittest.main()
