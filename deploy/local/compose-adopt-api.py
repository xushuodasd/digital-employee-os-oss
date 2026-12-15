import json
import os
import pathlib
import sys


stage = pathlib.Path(sys.argv[1])
config = stage / "config"
bin_dir = stage / "bin"
vol_root = pathlib.Path("/local-state")

os.umask(0o077)
config.chmod(0o700)
bin_dir.chmod(0o700)
for name in ("runtime.env", "gateway.json", "official-models.json", "model-operator-id"):
    path = config / name
    if not path.is_file() or path.stat().st_size == 0:
        sys.exit(f"The existing local API configuration is missing {name}.")
    path.chmod(0o600)

for name in ("control-plane", "ai-gateway", "cloud-agent-worker"):
    executable = bin_dir / name
    if not executable.is_file() or not os.access(executable, os.X_OK):
        sys.exit(f"The existing local API binary is missing or unexecutable: {name}.")

# Its old IP is replaced by a network-scoped alias. The backing database,
# signing material, and encrypted provider store remain associated with this instance.
path = config / "gateway.json"
try:
    settings = json.loads(path.read_text(encoding="utf-8"))
    settings["billing"]["control_plane_url"] = "http://deos-local-dev-api-df03518:18981"
except (OSError, ValueError, TypeError, KeyError):
    sys.exit("Could not read the existing official gateway settings.")
path.write_text(json.dumps(settings, ensure_ascii=False) + "\n", encoding="utf-8")

if (vol_root / "runtime").exists():
    sys.exit("The destination volume already has an adopted API runtime.")
stage.rename(vol_root / "runtime")
