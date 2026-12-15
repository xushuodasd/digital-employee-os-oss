import base64
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).with_name("catalog.py")
EXAMPLES_DIR = SCRIPT.resolve().parents[2] / "apps" / "shell" / "public" / "dlc-examples"
EXAMPLE_NAMES = ("customer-follow-up", "meeting-actions", "weekly-outline")
ORG_ID = "00000000-0000-0000-0000-000000000001"


class PublishExamplesTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name)
        self.catalog = self.directory / "catalog"
        self.index = self.catalog / "catalog.json"

    def cli(self, *args, success=True):
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "--root", str(self.catalog), *map(str, args)],
            capture_output=True,
            text=True,
            check=False,
        )
        if success:
            self.assertEqual(result.returncode, 0, result.stderr)
        else:
            self.assertNotEqual(result.returncode, 0)
        return result

    def test_publishes_exact_examples_and_leaves_identical_rerun_untouched(self):
        self.cli("publish-examples")
        initial_index = self.index.read_bytes()
        initial_modified = self.index.stat().st_mtime_ns
        items = json.loads(initial_index)["items"]
        self.assertEqual([item["id"] for item in items], [
            f"qiyao-demo.{name}" for name in EXAMPLE_NAMES
        ])
        for item, name in zip(items, EXAMPLE_NAMES):
            data = (EXAMPLES_DIR / f"{name}.qydlc").read_bytes()
            manifest = json.loads(data)["manifest"]
            self.assertEqual(item, {
                **{key: manifest[key] for key in ("id", "version", "name", "description")},
                "kind": "dlc",
                "sha256": hashlib.sha256(data).hexdigest(),
            })
            package = self.catalog / "packages" / item["id"] / f"{item['version']}.qydlc"
            self.assertEqual(package.read_bytes(), data)

        self.cli("publish-examples")
        self.assertEqual(self.index.read_bytes(), initial_index)
        self.assertEqual(self.index.stat().st_mtime_ns, initial_modified)

    def test_preserves_other_releases_and_manual_unpublish(self):
        bundle = json.loads((EXAMPLES_DIR / "meeting-actions.qydlc").read_bytes())
        bundle["manifest"]["id"] = "private.release"
        bundle["manifest"]["publisher"] = "private"
        custom = self.directory / "private.qydlc"
        custom.write_text(json.dumps(bundle), encoding="utf-8")
        self.cli("publish", custom, "--kind", "extension", "--org", ORG_ID)
        private = json.loads(self.index.read_bytes())["items"][0]
        self.cli("publish-examples")
        self.assertIn(private, json.loads(self.index.read_bytes())["items"])
        self.assertEqual(private["orgIds"], [ORG_ID])

        self.cli("unpublish", "qiyao-demo.meeting-actions")
        remaining = json.loads(self.index.read_bytes())["items"]
        self.assertNotIn("qiyao-demo.meeting-actions", [item["id"] for item in remaining])
        self.assertIn(private, remaining)

    def test_does_not_widen_existing_private_example(self):
        self.cli("publish", EXAMPLES_DIR / "weekly-outline.qydlc", "--kind", "dlc", "--org", ORG_ID)
        initial_index = self.index.read_bytes()
        result = self.cli("publish-examples", success=False)
        self.assertIn("qiyao-demo.weekly-outline has a different publication", result.stderr)
        self.assertEqual(self.index.read_bytes(), initial_index)
        self.assertFalse((self.catalog / "packages" / "qiyao-demo.meeting-actions").exists())

    def test_does_not_change_existing_version_or_replace_staged_bytes(self):
        bundle = json.loads((EXAMPLES_DIR / "weekly-outline.qydlc").read_bytes())
        bundle["manifest"]["version"] = "1.0.0"
        changed = self.directory / "changed.qydlc"
        changed.write_text(json.dumps(bundle), encoding="utf-8")
        self.cli("publish", changed, "--kind", "dlc", "--all-orgs")
        initial_index = self.index.read_bytes()
        result = self.cli("publish-examples", success=False)
        self.assertIn("qiyao-demo.weekly-outline has a different publication", result.stderr)
        self.assertEqual(self.index.read_bytes(), initial_index)
        self.assertFalse((self.catalog / "packages" / "qiyao-demo.meeting-actions").exists())

        self.cli("unpublish", "qiyao-demo.weekly-outline")
        initial_index = self.index.read_bytes()
        staged = self.catalog / "packages" / "qiyao-demo.weekly-outline" / "0.1.0.qydlc"
        staged.write_bytes(b"different bytes")
        result = self.cli("publish-examples", success=False)
        self.assertIn("qiyao-demo.weekly-outline 0.1.0 already exists with different content", result.stderr)
        self.assertEqual(self.index.read_bytes(), initial_index)
        self.assertEqual(staged.read_bytes(), b"different bytes")
        self.assertFalse((self.catalog / "packages" / "qiyao-demo.meeting-actions").exists())


    def test_rejects_packages_outside_the_frozen_contract(self):
        def example():
            return json.loads((EXAMPLES_DIR / "meeting-actions.qydlc").read_bytes())

        namespace = example()
        namespace["manifest"]["id"] = "other.briefing"
        permission = example()
        permission["manifest"]["permissions"] = [{
            "action": "read", "resource": "file", "scope": "workspace", "execution": "desktop",
        }]
        digest = example()
        digest["files"][0]["sha256"] = "0" * 64
        extra = example()
        extra["files"].append({"path": "extra.json", "sha256": "0" * 64, "data": ""})
        workflow = example()
        flow = json.loads(base64.b64decode(workflow["files"][0]["data"]))
        flow["format"] = "other.workflow"
        raw = json.dumps(flow).encode("utf-8")
        workflow["files"][0]["data"] = base64.b64encode(raw).decode("ascii")
        workflow["files"][0]["sha256"] = hashlib.sha256(raw).hexdigest()

        cases = (
            (namespace, "publisher namespace"),
            (permission, "Permissions must declare action, resource, scope, execution and destination"),
            (digest, "digest does not match"),
            (extra, "undeclared or repeated file"),
            (workflow, "Workflow content is invalid"),
        )
        for number, (bundle, message) in enumerate(cases):
            with self.subTest(message=message):
                path = self.directory / f"rejected-{number}.qydlc"
                path.write_text(json.dumps(bundle), encoding="utf-8")
                result = self.cli("publish", path, "--kind", "dlc", "--all-orgs", success=False)
                self.assertIn(message, result.stderr)
                self.assertFalse(self.index.exists())


if __name__ == "__main__":
    unittest.main()
