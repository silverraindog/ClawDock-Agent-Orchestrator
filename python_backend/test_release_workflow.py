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


class ReleaseMetadataTests(unittest.TestCase):
    def test_release_metadata_pull_request_is_left_for_review(self):
        workflow = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())
        steps = workflow["jobs"]["release"]["steps"]
        create = next(step for step in steps if step.get("id") == "release-pr")
        self.assertIn("Review and merge", create["with"]["body"])
        self.assertEqual(create["with"]["branch"], "automation/release-version-${{ github.ref_name }}")
        self.assertTrue(any(step["name"] == "Push Release Git Tag" for step in steps))
        self.assertTrue(any(step["name"] == "Promote Published Image to Latest" for step in steps))
        self.assertFalse(any("gh pr merge" in step.get("run", "") for step in steps))


if __name__ == "__main__":
    unittest.main()
