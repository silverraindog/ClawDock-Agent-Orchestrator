import json
import os
import subprocess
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


class ReleaseMergeTests(unittest.TestCase):
    def test_admin_merge_uses_created_pull_request_and_expected_head(self):
        workflow = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())
        steps = workflow["jobs"]["release"]["steps"]
        create = next(step for step in steps if step.get("id") == "release-pr")
        merge = next(step for step in steps if step["name"] == "Merge Release Metadata Pull Request")
        self.assertIn("steps.release-pr.outputs.pull-request-number", merge["if"])
        self.assertIn("steps.release-pr.outputs.pull-request-head-sha", merge["env"]["PR_HEAD_SHA"])
        self.assertLess(steps.index(create), steps.index(merge))
        self.assertLess(next(i for i, step in enumerate(steps) if step["name"] == "Promote Published Image to Latest"), steps.index(merge))

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            gh = root / "gh"
            gh.write_text('#!/bin/sh\nprintf "%s\\n" "$@" > "$ARGUMENTS_FILE"\n')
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
            subprocess.run(["bash", "-eo", "pipefail", "-c", merge["run"]], env=env, check=True)
            self.assertEqual(output.read_text().splitlines(), [
                "pr", "merge", "42", "--repo", "owner/repo",
                "--admin", "--merge", "--match-head-commit", "abc123",
            ])
            env["PR_HEAD_SHA"] = ""
            self.assertNotEqual(subprocess.run(
                ["bash", "-eo", "pipefail", "-c", merge["run"]],
                env=env, capture_output=True,
            ).returncode, 0)


if __name__ == "__main__":
    unittest.main()
