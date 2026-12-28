import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml


ROOT = Path(__file__).resolve().parent.parent


class ReleaseGuardTests(unittest.TestCase):
    def setUp(self):
        workflow = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())
        self.script = workflow["jobs"]["release-guard"]["steps"][1]["run"]
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.git("init", "-q")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.com")
        (self.root / "docker-compose.yml").write_text("old\n")
        self.git("add", ".")
        self.git("commit", "-qm", "base")
        self.before = self.git("rev-parse", "HEAD")
        (self.root / "docker-compose.yml").write_text("new\n")
        (self.root / "gh").write_text('#!/bin/sh\nprintf "%s" "$FAKE_RESPONSE"\n')
        (self.root / "gh").chmod(0o700)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True).strip()

    def check_guard(self, prs, event="push"):
        self.git("add", "docker-compose.yml")
        if (self.root / "feature.txt").exists():
            self.git("add", "feature.txt")
        self.git("commit", "-qm", "change")
        output = self.root / "output"
        env = {
            **os.environ,
            "PATH": f"{self.root}:{os.environ['PATH']}",
            "EVENT_NAME": event,
            "RELEASE_BRANCH": "main",
            "GITHUB_REPOSITORY": "owner/repo",
            "BEFORE_SHA": self.before,
            "COMMIT_SHA": self.git("rev-parse", "HEAD"),
            "GITHUB_OUTPUT": str(output),
            "FAKE_RESPONSE": json.dumps(prs),
        }
        subprocess.run(["bash", "-eo", "pipefail", "-c", self.script], cwd=self.root, env=env, check=True)
        return output.read_text().strip()

    def test_metadata_pull_request_merge_does_not_release_again(self):
        pr = {"merged_at": "2026-01-01", "base": {"ref": "main"},
              "head": {"ref": "automation/release-version-main", "repo": {"full_name": "owner/repo"}}}
        self.assertEqual(self.check_guard([pr]), "release=false")

    def test_ordinary_push_still_releases(self):
        self.assertEqual(self.check_guard([]), "release=true")

    def test_release_merge_with_other_changes_still_releases(self):
        (self.root / "feature.txt").write_text("feature\n")
        pr = {"merged_at": "2026-01-01", "base": {"ref": "main"},
              "head": {"ref": "automation/release-version-main", "repo": {"full_name": "owner/repo"}}}
        self.assertEqual(self.check_guard([pr]), "release=true")

    def test_manual_release_is_not_suppressed(self):
        self.assertEqual(self.check_guard([], event="workflow_dispatch"), "release=true")


class ReleaseMetadataTests(unittest.TestCase):
    def setUp(self):
        workflow = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())
        self.steps = workflow["jobs"]["release"]["steps"]
        self.create = next(step for step in self.steps if step.get("id") == "release-pr")
        self.merge = next(step for step in self.steps if step.get("name") == "Approve and Merge Release Metadata Pull Request")

    def test_uses_separate_tokens_and_merges_after_publication(self):
        create = self.create
        merge = self.merge
        checkout = next(step for step in self.steps if step.get("name") == "Checkout Repository")
        self.assertEqual(checkout["with"]["token"], "${{ secrets.GITHUB_TOKEN }}")
        self.assertEqual(create["with"]["token"], "${{ secrets.GITHUB_TOKEN }}")
        self.assertEqual(create["with"]["branch"], "automation/release-version-${{ github.ref_name }}")
        self.assertEqual(merge["env"]["GH_TOKEN"], "${{ secrets.GH_PAT }}")
        self.assertIn("steps.release-pr.outputs.pull-request-number", merge["if"])
        self.assertIn("steps.release-pr.outputs.pull-request-head-sha", merge["env"]["PR_HEAD_SHA"])
        self.assertLess(self.steps.index(create), self.steps.index(merge))
        self.assertLess(next(i for i, step in enumerate(self.steps) if step["name"] == "Promote Published Images to Latest"), self.steps.index(merge))
        check = next(step for step in self.steps if step.get("name") == "Check Release Approval Token")
        self.assertEqual(check["env"]["GH_TOKEN"], "${{ secrets.GH_PAT }}")
        self.assertLess(self.steps.index(check), next(i for i, step in enumerate(self.steps) if step["name"] == "Build and Push Docker Image to GHCR"))

    def test_approval_and_merge_are_pinned_to_created_head(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            gh = root / "gh"
            gh.write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> "$ARGUMENTS_FILE"\n[ "$1" != api ] || [ "${FAIL_APPROVAL:-0}" = 0 ]\n')
            gh.chmod(0o700)
            output = root / "arguments"
            env = {
                **os.environ,
                "PATH": f"{root}:{os.environ['PATH']}",
                "ARGUMENTS_FILE": str(output),
                "GITHUB_REPOSITORY": "owner/repo",
                "PR_NUMBER": "42",
                "PR_HEAD_SHA": "abc123",
            }
            command = ["bash", "-eo", "pipefail", "-c", self.merge["run"]]
            subprocess.run(command, env=env, check=True)
            self.assertEqual(output.read_text().splitlines(), [
                "api --method POST repos/owner/repo/pulls/42/reviews -f event=APPROVE -f commit_id=abc123",
                "pr merge 42 --repo owner/repo --admin --merge --match-head-commit abc123",
            ])
            output.unlink()
            env["PR_HEAD_SHA"] = ""
            self.assertNotEqual(subprocess.run(command, env=env, capture_output=True).returncode, 0)
            self.assertFalse(output.exists())
            env["PR_HEAD_SHA"] = "abc123"
            env["FAIL_APPROVAL"] = "1"
            self.assertNotEqual(subprocess.run(command, env=env, capture_output=True).returncode, 0)
            self.assertEqual(len(output.read_text().splitlines()), 1)

    def test_missing_approval_token_stops_release(self):
        check = next(step for step in self.steps if step.get("name") == "Check Release Approval Token")
        for token, expected in [("", False), ("test-token", True)]:
            result = subprocess.run(
                ["bash", "-eo", "pipefail", "-c", check["run"]],
                env={**os.environ, "GH_TOKEN": token}, capture_output=True,
            )
            self.assertEqual(result.returncode == 0, expected)

    def test_compose_image_tags_follow_release_version(self):
        compose = yaml.safe_load((ROOT / "docker-compose.yml").read_text())
        version = json.loads((ROOT / "package.json").read_text())["version"]
        services = {
            "clawdock-orchestrator": ("ghcr.io/silverraindog/clawdock-agent-orchestrator", "Dockerfile", "meta"),
            "everos": ("ghcr.io/silverraindog/everos", "Dockerfile.evermind", "everos-meta"),
            "everos-mcp": ("ghcr.io/silverraindog/everos-mcp", "docker/Dockerfile.everos-mcp", "everos-mcp-meta"),
            "hermes": ("ghcr.io/silverraindog/clawdock-hermes-agent", "docker/Dockerfile.hermes", "hermes-meta"),
            "zeroclaw": ("ghcr.io/silverraindog/clawdock-zeroclaw", "docker/Dockerfile.zeroclaw", "zeroclaw-meta"),
            "openclaw": ("ghcr.io/silverraindog/clawdock-openclaw", "docker/Dockerfile.openclaw", "openclaw-meta"),
            "picoclaw-launcher": ("ghcr.io/silverraindog/clawdock-picoclaw", "docker/Dockerfile.picoclaw", "picoclaw-meta"),
        }
        for service_name, (image_repo, dockerfile, _) in services.items():
            svc = compose["services"][service_name]
            self.assertEqual(svc["image"], f"{image_repo}:{version}")
            self.assertEqual(svc["build"]["dockerfile"], dockerfile)

        for agent in ("hermes", "zeroclaw", "openclaw", "picoclaw-launcher"):
            self.assertIn("EVEROS_MCP_TRANSPORT=stdio", compose["services"][agent]["environment"])
            self.assertIn("EVEROS_BASE_URL=http://everos:8888", compose["services"][agent]["environment"])

        versioning = next(step for step in self.steps if step.get("id") == "versioning")["run"]
        script = versioning[versioning.index("if grep -q \"LABEL version=\""):versioning.index("git add package.json")]
        original_compose = (ROOT / "docker-compose.yml").read_text()
        original_dockerfile = (ROOT / "Dockerfile").read_text()
        with tempfile.TemporaryDirectory() as directory:
            compose_path = Path(directory) / "docker-compose.yml"
            dockerfile_path = Path(directory) / "Dockerfile"
            compose_path.write_text(original_compose)
            dockerfile_path.write_text(original_dockerfile)
            command = ["bash", "-eo", "pipefail", "-c", script]
            env = {**os.environ, "NEW_VERSION": "1.2.3"}
            if sys.platform == "darwin":
                sed = Path(directory) / "sed"
                sed.write_text('#!/bin/sh\n[ "$1" != "-i" ] || { shift; set -- -i "" "$@"; }\nexec /usr/bin/sed "$@"\n')
                sed.chmod(0o700)
                env["PATH"] = f"{directory}:{env['PATH']}"
            subprocess.run(command, cwd=directory, env=env, check=True, capture_output=True)
            updated = yaml.safe_load(compose_path.read_text())
            self.assertIn('LABEL version="1.2.3"', dockerfile_path.read_text())
            for service_name, (image_repo, dockerfile, _) in services.items():
                self.assertEqual(updated["services"][service_name]["image"], f"{image_repo}:1.2.3")
                self.assertEqual(updated["services"][service_name]["build"]["dockerfile"], dockerfile)

            for invalid in (
                original_compose.replace("ghcr.io/silverraindog/everos:", "ghcr.io/silverraindog/missing:"),
                original_compose.replace("ghcr.io/silverraindog/clawdock-picoclaw:", "ghcr.io/silverraindog/missing:"),
                original_compose + "\n  image: ghcr.io/silverraindog/everos:latest\n",
            ):
                compose_path.write_text(invalid)
                result = subprocess.run(command, cwd=directory, env=env, capture_output=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(compose_path.read_text(), invalid)

    def test_release_and_pr_workflows_tag_and_cache_all_services(self):
        workflow = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())
        pr_steps = workflow["jobs"]["docker-pr-build"]["steps"]
        promote = next(step for step in self.steps if step["name"] == "Promote Published Images to Latest")
        release_pr_body = self.create["with"]["body"]
        promote_index = self.steps.index(promote)
        pr_index = self.steps.index(self.create)

        expected = [
            ("meta", "ghcr.io/${{ env.REPO_LOWER }}", "./Dockerfile", "ghcr.io/$REPO_LOWER", "ghcr.io/${{ env.REPO_LOWER }}"),
            ("everos-meta", "ghcr.io/silverraindog/everos", "./Dockerfile.evermind", "ghcr.io/silverraindog/everos", "ghcr.io/silverraindog/everos"),
            ("everos-mcp-meta", "ghcr.io/silverraindog/everos-mcp", "./docker/Dockerfile.everos-mcp", "ghcr.io/silverraindog/everos-mcp", "ghcr.io/silverraindog/everos-mcp"),
            ("hermes-meta", "ghcr.io/silverraindog/clawdock-hermes-agent", "./docker/Dockerfile.hermes", "ghcr.io/silverraindog/clawdock-hermes-agent", "ghcr.io/silverraindog/clawdock-hermes-agent"),
            ("zeroclaw-meta", "ghcr.io/silverraindog/clawdock-zeroclaw", "./docker/Dockerfile.zeroclaw", "ghcr.io/silverraindog/clawdock-zeroclaw", "ghcr.io/silverraindog/clawdock-zeroclaw"),
            ("openclaw-meta", "ghcr.io/silverraindog/clawdock-openclaw", "./docker/Dockerfile.openclaw", "ghcr.io/silverraindog/clawdock-openclaw", "ghcr.io/silverraindog/clawdock-openclaw"),
            ("picoclaw-meta", "ghcr.io/silverraindog/clawdock-picoclaw", "./docker/Dockerfile.picoclaw", "ghcr.io/silverraindog/clawdock-picoclaw", "ghcr.io/silverraindog/clawdock-picoclaw"),
        ]
        release_scopes = set()
        pr_scopes = set()

        for meta_id, image_ref, df_path, promote_ref, pr_body_ref in expected:
            meta_step = next(s for s in self.steps if s.get("id") == meta_id)
            self.assertEqual(meta_step["uses"], "docker/metadata-action@v6")
            self.assertEqual(meta_step["with"]["images"], image_ref)
            self.assertIn("type=raw,value=${{ env.NEW_VERSION }}", meta_step["with"]["tags"])
            self.assertIn("type=raw,value=v${{ env.NEW_VERSION }}", meta_step["with"]["tags"])
            self.assertIn("type=raw,value=latest,enable=${{ env.IS_PRERELEASE != 'true' }}", meta_step["with"]["tags"])
            self.assertIn("org.opencontainers.image.url=", meta_step["with"]["labels"])
            self.assertIn("org.opencontainers.image.version=${{ env.NEW_VERSION }}", meta_step["with"]["labels"])

            push_step = next(
                s for s in self.steps
                if s.get("uses") == "docker/build-push-action@v6" and s.get("with", {}).get("file") == df_path
            )
            self.assertIs(push_step["with"]["push"], True)
            self.assertEqual(push_step["with"]["tags"], f"${{{{ steps.{meta_id}.outputs.tags }}}}")
            self.assertLess(self.steps.index(push_step), pr_index)
            self.assertLess(self.steps.index(push_step), promote_index)
            release_scopes.add(push_step["with"]["cache-from"])

            pr_step = next(
                s for s in pr_steps
                if s.get("uses") == "docker/build-push-action@v6" and s.get("with", {}).get("file") == df_path
            )
            self.assertIs(pr_step["with"]["push"], False)
            pr_scopes.add(pr_step["with"]["cache-from"])

            self.assertIn(f"{promote_ref}:latest", promote["run"])
            self.assertIn(f"{promote_ref}:$NEW_VERSION", promote["run"])
            self.assertIn(f"{pr_body_ref}:${{{{ env.NEW_VERSION }}}}", release_pr_body)

        self.assertEqual(len(release_scopes), len(expected))
        self.assertEqual(len(pr_scopes), len(expected))

    def test_compose_mounts_and_initialization_have_no_overlaps(self):
        compose = yaml.safe_load((ROOT / "docker-compose.yml").read_text())
        services = compose["services"]

        self.assertEqual(
            services["clawdock-orchestrator"]["depends_on"]["clawdock-socket-relay"]["condition"],
            "service_healthy",
        )
        self.assertIn("healthcheck", services["clawdock-socket-relay"])

        orch_targets = [v.split(":")[1] for v in services["clawdock-orchestrator"]["volumes"]]
        self.assertEqual(len(orch_targets), len(set(orch_targets)))
        for legacy_nested in ("/opt/bots/ClawDock-Agent-Orchestrator", "/opt/bots/home"):
            self.assertNotIn(legacy_nested, orch_targets)
        self.assertIn("/opt/bots", orch_targets)
        self.assertIn("EVEROS_CONFIG_PATH=/opt/bots/home/everos/data/everos.toml", services["clawdock-orchestrator"]["environment"])

        self.assertEqual(services["everos"]["volumes"], ["/opt/bots/home/everos/data:/data/everos"])
        self.assertIn("http://127.0.0.1:8888/health", " ".join(services["everos"]["healthcheck"]["test"]))

        self.assertEqual(
            services["hermes"]["volumes"],
            ["/opt/bots/home/hermes-agent:/home/hermes-agent", "/opt/bots/home/hermes-agent:/opt/data"],
        )


if __name__ == "__main__":
    unittest.main()
