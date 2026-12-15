import os
import pathlib
import shutil
import tempfile


runtime = pathlib.Path("/local-state/runtime")
bin_dir = runtime / "bin"
names = ("control-plane", "ai-gateway", "cloud-agent-worker", "migrate")
build = pathlib.Path("/build")

for name in names:
    artifact = build / name
    if not artifact.is_file() or not os.access(artifact, os.X_OK):
        raise SystemExit(f"The local build did not produce an executable {name}.")

with tempfile.TemporaryDirectory(dir=runtime, prefix=".replace-bin-") as directory:
    stage = pathlib.Path(directory)
    replacement = stage / "bin"
    previous = stage / "previous"
    shutil.copytree(bin_dir, replacement)
    for name in names:
        shutil.copy2(build / name, replacement / name)
    bin_dir.rename(previous)
    try:
        replacement.rename(bin_dir)
    except OSError:
        previous.rename(bin_dir)
        raise
