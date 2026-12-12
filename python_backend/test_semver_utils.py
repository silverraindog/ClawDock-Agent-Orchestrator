import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import semver_utils


OFFICIAL_PRECEDENCE_CHAIN = [
    "1.0.0-alpha",
    "1.0.0-alpha.1",
    "1.0.0-alpha.beta",
    "1.0.0-beta",
    "1.0.0-beta.2",
    "1.0.0-beta.11",
    "1.0.0-rc.1",
    "1.0.0",
]


class TestSemverUtils(unittest.TestCase):
    def test_valid_and_invalid_versions(self):
        for version in (
            "0.0.4",
            "1.2.3",
            "1.0.0-alpha.1",
            "1.0.0-0.3.7",
            "1.0.0-x-y-z.--",
            "1.0.0+20130313144700",
            "1.0.0-beta+exp.sha.5114f85",
            "2.0.0+build.001",
        ):
            self.assertTrue(semver_utils.is_valid_semver(version, allow_leading_v=False), version)
            self.assertTrue(semver_utils.is_valid_semver(f"v{version}", allow_leading_v=True), version)

        for version in ("", "1", "1.2", "01.2.3", "1.02.3", "1.2.03", "1.2.3-01", "1.2.3-", "1.2.3+", "v1.2.3"):
            self.assertFalse(semver_utils.is_valid_semver(version, allow_leading_v=False), version)

        self.assertTrue(semver_utils.is_docker_safe_semver("1.2.3-rc.1"))
        self.assertFalse(semver_utils.is_docker_safe_semver("1.2.3+build.1"))

    def test_section_11_precedence_and_sorting(self):
        for i, left in enumerate(OFFICIAL_PRECEDENCE_CHAIN):
            for j, right in enumerate(OFFICIAL_PRECEDENCE_CHAIN):
                expected = -1 if i < j else (1 if i > j else 0)
                self.assertEqual(semver_utils.compare_semver(left, right), expected)

        self.assertEqual(semver_utils.compare_semver("1.0.0-1", "1.0.0-alpha"), -1)
        self.assertEqual(semver_utils.compare_semver("1.0.0+build.1", "1.0.0+build.2"), 0)
        self.assertEqual(
            semver_utils.sort_semver(["1.0.0-beta.2", "latest", "1.0.0", "1.0.0-beta.11"]),
            ["1.0.0", "1.0.0-beta.11", "1.0.0-beta.2", "latest"],
        )

    def test_bump_diff_and_metadata(self):
        self.assertEqual(semver_utils.bump_semver("0.1.144", "patch"), "0.1.145")
        self.assertEqual(semver_utils.bump_semver("0.1.144", "minor"), "0.2.0")
        self.assertEqual(semver_utils.bump_semver("0.1.144", "major"), "1.0.0")
        self.assertEqual(semver_utils.bump_semver("1.2.0-rc.1", "minor"), "1.2.0")
        self.assertEqual(semver_utils.bump_semver("1.2.3", "preminor", preid="rc"), "1.3.0-rc.0")
        self.assertEqual(semver_utils.bump_semver("1.3.0-rc.0", "prerelease", preid="rc"), "1.3.0-rc.1")
        self.assertEqual(semver_utils.bump_semver("1.3.0-rc.1", "prerelease", preid="alpha"), "1.3.1-alpha.0")
        self.assertEqual(semver_utils.diff_semver("0.9.4", "1.2.0"), "major")
        self.assertEqual(semver_utils.diff_semver("1.1.0", "1.2.0"), "minor")
        self.assertEqual(semver_utils.diff_semver("1.1.0", "1.1.1"), "patch")
        self.assertEqual(semver_utils.diff_semver("1.1.0-rc.1", "1.1.0"), "prerelease")
        self.assertEqual(
            semver_utils.determine_release_bump_from_commits(["fix: ok", "feat: add"]),
            "minor",
        )
        self.assertEqual(
            semver_utils.determine_release_bump_from_commits(["feat!: break"]),
            "major",
        )
        self.assertEqual(
            semver_utils.to_semver_metadata("v1.4.2-beta.1"),
            {
                "valid": True,
                "major": 1,
                "minor": 4,
                "patch": 2,
                "prerelease": ["beta", "1"],
                "build": [],
                "version": "1.4.2-beta.1",
                "isPrerelease": True,
                "spec": "2.0.0",
            },
        )


if __name__ == "__main__":
    unittest.main()
