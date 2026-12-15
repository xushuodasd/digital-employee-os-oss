import json
import unittest
from uuid import uuid4

from rehearse_candidate import rehearse
from rehearse_workspace import check_workspace_lifecycle, workspace_error


class WorkspaceLifecycleTests(unittest.TestCase):
    def test_node_failure_detail_is_bounded_and_omits_rehearsal_credentials(self):
        message = workspace_error({"lastError": "shim failed:\n\x1b[31mcredential\x1b[0m " + "x" * 600}, ["credential"])
        self.assertTrue(message.startswith("shim failed: [redacted] "))
        self.assertEqual(len(message), 480)

    def test_node_image_and_runtime_archive_are_required_together(self):
        for options in ({"workspace_image": "candidate:local"}, {"containerd_archive": "containerd.tar.gz"}):
            with self.subTest(options=options), self.assertRaisesRegex(ValueError, "must be used together"):
                rehearse("0" * 40, **options)

    def run_gate(self, fault=None):
        identity = {key: str(uuid4()) for key in ("id", "workloadId", "volumeId")}
        runtime = "deos-" + identity["workloadId"]
        base = "/workspaces/" + identity["id"]
        transitions = []
        volume = {}

        def api(method, path):
            if (method, path) == ("POST", "/workspaces"):
                return json.dumps({"id": identity["id"]})
            if method == "GET":
                self.assertEqual(transitions, ["start", "stop"])
                return volume["/workspace/" + path.removeprefix(base + "/content?path=")]
            action = path.removeprefix(base + "/")
            self.assertIn(action, ("start", "stop"))
            transitions.append(action)
            state = "ready" if action == "start" else "stopped"
            view = dict(identity, observedState=state)
            if len(transitions) == 3 and fault == "volume":
                view["volumeId"] = str(uuid4())
            return json.dumps(view)

        def nerdctl(*args):
            if args[0] == "ps":
                return runtime if fault == "running" else ""
            self.assertEqual(args[:2], ("exec", runtime))
            if args[2] == "sh":
                volume[args[-1]] = args[-2]
                return ""
            self.assertEqual(args[2], "cat")
            return "" if fault == "contents" else volume[args[-1]]

        check_workspace_lifecycle(api, nerdctl)
        self.assertEqual(transitions, ["start", "stop", "start", "stop"])

    def test_lifecycle(self):
        self.run_gate()

    def test_rejects_false_stop_changed_identity_and_lost_write(self):
        for fault, message in (("running", "remained running"), ("volume", "identity changed"),
                               ("contents", "original volume contents")):
            with self.subTest(fault=fault), self.assertRaisesRegex(ValueError, message):
                self.run_gate(fault)
