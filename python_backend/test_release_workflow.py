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
        self.assertEqual(compose["services"]["clawdock-orchestrator"]["image"],
                         f"ghcr.io/silverraindog/clawdock-agent-orchestrator:{version}")
        self.assertEqual(compose["services"]["everos"]["image"],
                         f"ghcr.io/silverraindog/everos:{version}")
        self.assertEqual(compose["services"]["everos-mcp"]["image"],
                         f"ghcr.io/silverraindog/everos-mcp:{version}")

        expected_agents = {
            "hermes": ("ghcr.io/silverraindog/clawdock-hermes-agent", "docker/Dockerfile.hermes"),
            "zeroclaw": ("ghcr.io/silverraindog/clawdock-zeroclaw", "docker/Dockerfile.zeroclaw"),
            "openclaw": ("ghcr.io/silverraindog/clawdock-openclaw", "docker/Dockerfile.openclaw"),
            "picoclaw-launcher": ("ghcr.io/silverraindog/clawdock-picoclaw", "docker/Dockerfile.picoclaw"),
        }
        for agent, (image_repo, _) in expected_agents.items():
            self.assertEqual(compose["services"][agent]["image"], f"{image_repo}:{version}")

        versioning = next(step for step in self.steps if step.get("id") == "versioning")["run"]
        script = versioning[versioning.index("IMAGE_PATTERNS="):versioning.index("git add package.json")]
        original = (ROOT / "docker-compose.yml").read_text()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "docker-compose.yml"
            path.write_text(original)
            command = ["bash", "-eo", "pipefail", "-c", script]
            env = {**os.environ, "NEW_VERSION": "1.2.3"}
            if sys.platform == "darwin":
                sed = Path(directory) / "sed"
                sed.write_text('#!/bin/sh\n[ "$1" != "-i" ] || { shift; set -- -i "" "$@"; }\nexec /usr/bin/sed "$@"\n')
                sed.chmod(0o700)
                env["PATH"] = f"{directory}:{env['PATH']}"
            subprocess.run(command, cwd=directory, env=env, check=True, capture_output=True)
            updated = yaml.safe_load(path.read_text())
            self.assertEqual(updated["services"]["clawdock-orchestrator"]["image"],
                             "ghcr.io/silverraindog/clawdock-agent-orchestrator:1.2.3")
            self.assertEqual(updated["services"]["everos"]["image"],
                             "ghcr.io/silverraindog/everos:1.2.3")
            self.assertEqual(updated["services"]["everos-mcp"]["image"],
                             "ghcr.io/silverraindog/everos-mcp:1.2.3")
            for agent, (image_repo, dockerfile) in expected_agents.items():
                self.assertEqual(updated["services"][agent]["image"], f"{image_repo}:1.2.3")
                self.assertEqual(updated["services"][agent]["build"]["dockerfile"], dockerfile)
                self.assertIn("EVEROS_MCP_TRANSPORT=stdio", updated["services"][agent]["environment"])

            for invalid in (
                original.replace("ghcr.io/silverraindog/everos:", "ghcr.io/silverraindog/missing:"),
                original + "\n  image: ghcr.io/silverraindog/everos:latest\n",
            ):
                path.write_text(invalid)
                result = subprocess.run(command, cwd=directory, env=env, capture_output=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(path.read_text(), invalid)


if __name__ == "__main__":
    unittest.main()
