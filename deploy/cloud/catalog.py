"""Publish and roll back reviewed Qiyao package releases."""

import argparse
import base64
import binascii
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
import uuid

ID = re.compile(r"[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*")
VERSION = re.compile(
    r"[vV]?(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)"
    r"(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?")
KINDS = {"workflow", "template", "page", "agent", "asset", "tool"}
RESOURCE_KINDS = {"file", "task", "connector", "model"}
ACTIONS = {"read", "write", "send", "run", "background"}
EXECUTIONS = {"desktop", "node"}
MANIFEST_FIELDS = {
    "schemaVersion", "id", "version", "name", "description", "publisher", "license",
    "compatibility", "entrypoints", "content", "dependencies", "permissions",
    "dataVersion", "migration",
}
RESERVED_SEGMENT = re.compile(r"(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|\Z)", re.IGNORECASE)
MANIFEST_FILE = "qiyao.dlc.json"
MAX_PACKAGE_BYTES = 12 * 1024 * 1024
MAX_SOURCE_BYTES = 8 * 1024 * 1024
MAX_MANIFEST_BYTES = 64 * 1024
EXAMPLES_DIR = Path(__file__).resolve().parents[2] / "apps" / "shell" / "public" / "dlc-examples"
EXAMPLE_NAMES = ("customer-follow-up", "meeting-actions", "weekly-outline")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def text(value, maximum=160):
    return isinstance(value, str) and 0 < len(value.strip()) and len(value) <= maximum


def identifier(value):
    return text(value, 96) and ID.fullmatch(value) is not None


def release(value):
    return text(value, 64) and VERSION.fullmatch(value) is not None


def record(value):
    return isinstance(value, dict)


def safe_path(value):
    if not text(value, 180) or value.lower() == MANIFEST_FILE:
        return False
    return all(
        re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9._-]*", part)
        and not part.endswith(".")
        and not RESERVED_SEGMENT.match(part)
        for part in value.split("/")
    )


def validate_manifest(manifest):
    """Validate a suite manifest against the frozen v1 ecosystem contract."""
    require(record(manifest), "Manifest must be an object")
    require(set(manifest) <= MANIFEST_FIELDS, "Manifest contains unknown fields")
    require(manifest.get("schemaVersion") == 1, "Manifest schemaVersion must be 1")
    require(identifier(manifest.get("id")) and "." in manifest["id"], "Manifest id must be namespaced")
    require(release(manifest.get("version")), "Manifest version is invalid")
    require(text(manifest.get("name")) and text(manifest.get("description"), 2000)
            and identifier(manifest.get("publisher")) and text(manifest.get("license")),
            "Manifest name, description, publisher or license is invalid")
    require(manifest["id"].startswith(f"{manifest['publisher']}."),
            "Manifest id must start with the publisher namespace")

    compatibility = manifest.get("compatibility")
    require(record(compatibility) and release(compatibility.get("minQiyaoVersion"))
            and compatibility.get("sdkMajor") == 1
            and compatibility.get("runtimeMajor", 1) == 1,
            "Manifest compatibility is invalid")
    capabilities = []
    for key, maximum in (("requiredCapabilities", 32), ("optionalCapabilities", 32)):
        values = compatibility.get(key, [])
        require(isinstance(values, list) and len(values) <= maximum
                and all(identifier(value) for value in values),
                f"Manifest {key} is invalid")
        capabilities.extend(values)
    require(len(set(capabilities)) == len(capabilities), "Manifest capabilities must not repeat")

    content = manifest.get("content")
    require(isinstance(content, list) and 0 < len(content) <= 128,
            "Manifest must declare content")
    declared = {}
    paths = set()
    for item in content:
        require(record(item) and identifier(item.get("id")) and item.get("kind") in KINDS
                and item["id"] not in declared, "Manifest content id or kind is invalid")
        declared[item["id"]] = item
        if item["kind"] == "tool":
            require(set(item) == {"id", "kind", "ref"} and identifier(item.get("ref")),
                    "Tool content must reference a registered tool id")
            continue
        require(set(item) == {"id", "kind", "path"} and safe_path(item.get("path")),
                "Manifest content path is invalid")
        lower = item["path"].lower()
        require(lower not in paths, "Manifest content paths must be unique")
        paths.add(lower)
        if item["kind"] == "page":
            require(item["path"].lower().endswith(".html"), "Page content must be an HTML file")
        if item["kind"] in ("workflow", "agent"):
            require(item["path"].lower().endswith(".json"),
                    "Workflow and agent content must be JSON files")

    entrypoints = manifest.get("entrypoints")
    require(isinstance(entrypoints, list) and 0 < len(entrypoints) <= 24
            and len(set(entrypoints)) == len(entrypoints), "Manifest entrypoints are invalid")
    for entrypoint in entrypoints:
        require(identifier(entrypoint) and declared.get(entrypoint, {}).get("kind") in ("page", "workflow"),
                "Entrypoints must reference declared page or workflow content")

    dependencies = manifest.get("dependencies")
    require(isinstance(dependencies, list) and len(dependencies) <= 64,
            "Manifest dependencies are invalid")
    dependency_ids = set()
    for dependency in dependencies:
        require(record(dependency) and set(dependency) == {"id", "version"}
                and identifier(dependency.get("id")) and release(dependency.get("version"))
                and dependency["id"] != manifest["id"]
                and dependency["id"] not in dependency_ids,
                "Dependencies must pin distinct suites other than the manifest itself")
        dependency_ids.add(dependency["id"])

    permissions = manifest.get("permissions")
    require(isinstance(permissions, list) and len(permissions) <= 64,
            "Manifest permissions are invalid")
    for permission in permissions:
        require(record(permission)
                and set(permission) == {"action", "resource", "scope", "execution", "destination"}
                and permission.get("action") in ACTIONS
                and permission.get("resource") in RESOURCE_KINDS
                and permission.get("execution") in EXECUTIONS
                and text(permission.get("scope")) and text(permission.get("destination")),
                "Permissions must declare action, resource, scope, execution and destination")

    data_version = manifest.get("dataVersion")
    require(isinstance(data_version, int) and not isinstance(data_version, bool) and data_version >= 1,
            "dataVersion must be a positive integer")
    if data_version > 1 or "migration" in manifest:
        migration = manifest.get("migration")
        require(record(migration) and set(migration) == {"upgrade", "rollback"}
                and text(migration.get("upgrade"), 2000) and text(migration.get("rollback"), 2000),
                "Data migration requires upgrade and rollback notes")
    require(len(json.dumps(manifest).encode("utf-8")) <= MAX_MANIFEST_BYTES,
            "Manifest exceeds 64 KiB")
    return manifest


def validate_files(manifest, files):
    expected = {item["path"]: item for item in manifest["content"] if item["kind"] != "tool"}
    require(isinstance(files, list) and len(files) <= 128, "Package files are invalid")
    seen = {}
    total = 0
    for item in files:
        require(record(item) and set(item) == {"path", "sha256", "data"},
                "Package file entries are invalid")
        path = item.get("path")
        require(path in expected and path not in seen, "Package contains an undeclared or repeated file")
        data = item.get("data")
        require(isinstance(data, str), f"Package file data must be base64: {path}")
        try:
            raw = base64.b64decode(data, validate=True)
        except (binascii.Error, ValueError) as error:
            raise ValueError(f"Package file data is not base64: {path}") from error
        require(base64.b64encode(raw).decode("ascii") == data,
                f"Package file data is not canonical base64: {path}")
        require(hashlib.sha256(raw).hexdigest() == item.get("sha256"),
                f"Package file digest does not match: {path}")
        total += len(raw)
        require(total <= MAX_SOURCE_BYTES, "Package source files exceed 8 MiB")
        seen[path] = raw
    require(len(seen) == len(expected), "Package is missing a declared content file")

    for item in expected.values():
        raw = seen[item["path"]]
        if item["kind"] == "workflow":
            try:
                flow = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as error:
                raise ValueError(f"Workflow content is not JSON: {item['path']}") from error
            require(record(flow) and flow.get("format") == "qiyao.workflow"
                    and flow.get("version") == 1
                    and text((flow.get("workflow") or {}).get("name"))
                    and (flow.get("workflow") or {}).get("flowMode") in ("chat", "task")
                    and isinstance((flow.get("workflow") or {}).get("graph", {}).get("nodes"), list)
                    and isinstance((flow.get("workflow") or {}).get("graph", {}).get("edges"), list),
                    f"Workflow content is invalid: {item['path']}")
        elif item["kind"] == "agent":
            try:
                agent = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as error:
                raise ValueError(f"Agent content is not JSON: {item['path']}") from error
            require(record(agent), f"Agent content must be a JSON object: {item['path']}")


def read_package(source, kind, org_ids):
    with source.open("rb") as stream:
        data = stream.read(MAX_PACKAGE_BYTES + 1)
    if len(data) > MAX_PACKAGE_BYTES:
        raise ValueError("Package exceeds 12 MiB")
    bundle = json.loads(data.decode("utf-8"))
    require(record(bundle) and set(bundle) == {"format", "manifest", "files"},
            "Invalid .qydlc package")
    require(bundle.get("format") == "qiyao.dlc/1", "Invalid .qydlc format")
    manifest = validate_manifest(bundle.get("manifest"))
    validate_files(manifest, bundle.get("files"))
    entry = {
        "id": manifest["id"], "version": manifest["version"], "kind": kind,
        "name": manifest["name"], "description": manifest["description"],
        "sha256": hashlib.sha256(data).hexdigest(),
    }
    if org_ids is not None:
        entry["orgIds"] = org_ids
    return entry, data



def atomic_write(path, data):
    fd, name = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(name, 0o644)
        os.replace(name, path)
    finally:
        Path(name).unlink(missing_ok=True)


def stage_packages(root, packages):
    missing = []
    for entry, data in packages:
        package_id, version = entry["id"], entry["version"]
        target = root / "packages" / package_id / f"{version}.qydlc"
        if not target.exists():
            missing.append((target, data))
        elif target.stat().st_size != len(data) or target.read_bytes() != data:
            raise ValueError(f"{package_id} {version} already exists with different content")

    for target, data in missing:
        target.parent.mkdir(parents=True, exist_ok=True)
        atomic_write(target, data)


def publish_examples(root, items):
    published = {item["id"]: item for item in items}
    if len(published) != len(items):
        raise ValueError("Catalog contains duplicate release IDs")

    packages = []
    additions = []
    for name in EXAMPLE_NAMES:
        example_id = f"qiyao-demo.{name}"
        entry, data = read_package(EXAMPLES_DIR / f"{name}.qydlc", "dlc", None)
        if entry["id"] != example_id:
            raise ValueError(f"Unexpected package ID for {name}.qydlc")
        if example_id not in published:
            additions.append(entry)
        elif published[example_id] != entry:
            raise ValueError(f"{example_id} has a different publication; review it before publishing examples")
        packages.append((entry, data))

    stage_packages(root, packages)
    return additions


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).parent / "catalog")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("init")
    release = commands.add_parser("publish", help="Advertise a new or previously staged version")
    release.add_argument("package", type=Path)
    release.add_argument("--kind", choices=["dlc", "extension"], required=True)
    audience = release.add_mutually_exclusive_group(required=True)
    audience.add_argument("--org", action="append", type=uuid.UUID)
    audience.add_argument("--all-orgs", action="store_true")
    commands.add_parser("publish-examples", help="Advertise the public website DLC examples to all organizations")
    unpublish = commands.add_parser("unpublish")
    unpublish.add_argument("id")
    args = parser.parse_args()
    root = args.root
    root.mkdir(parents=True, exist_ok=True)
    lock = root / ".publish.lock"
    try:
        lock.mkdir()
    except FileExistsError as error:
        raise SystemExit("Another publication is active") from error
    try:
        index = root / "catalog.json"
        items = json.loads(index.read_text(encoding="utf-8"))["items"] if index.exists() else []
        if args.command == "publish":
            package = read_package(args.package, args.kind, None if args.all_orgs else
                                   list(dict.fromkeys(str(org) for org in args.org)))
            entry, _ = package
            stage_packages(root, [package])
            items = [item for item in items if item["id"] != entry["id"]]
            items.append(entry)
        elif args.command == "publish-examples":
            additions = publish_examples(root, items)
            if not additions:
                return
            items.extend(additions)
        elif args.command == "unpublish":
            if not any(item["id"] == args.id for item in items):
                raise ValueError("Package is not published")
            items = [item for item in items if item["id"] != args.id]
        payload = {"items": sorted(items, key=lambda item: item["id"])}
        atomic_write(index, (json.dumps(payload, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))
    except (OSError, ValueError, KeyError, AttributeError, TypeError) as error:
        raise SystemExit(str(error)) from error
    finally:
        lock.rmdir()


if __name__ == "__main__":
    run()
