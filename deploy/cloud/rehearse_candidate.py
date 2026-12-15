"""Rehearse already-built production candidates on a local Docker Engine."""

import argparse
import ipaddress
import json
import os
import posixpath
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from rehearse_workspace import rehearse_workspace

IMAGE_BY_SERVICE = {
    "postgres": "postgres",
    "migrate": "services",
    "control-plane": "services",
    "ai-gateway": "services",
    "qiyao-worker": "services",
    "web": "web",
}
IMAGES = {service: f"deos/release-{image}:ci" for service, image in IMAGE_BY_SERVICE.items()}
CLOUD_ROOT = Path(__file__).resolve().parent
SERVICES = ("migrate", "control-plane", "ai-gateway", "qiyao-worker")
REHEARSAL_NETWORKS = ("backend", "frontend", "egress", "node")
# The default profile starts no cloud-agent-worker, so Compose prunes its node
# network from the rendered model. backend/frontend/egress are always active.
ACTIVE_REHEARSAL_NETWORKS = frozenset(("backend", "frontend", "egress"))
RFC1918 = tuple(
    ipaddress.ip_network(value) for value in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
)
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
PLATFORM_MANIFESTS = frozenset(
    (
        "application/vnd.oci.image.manifest.v1+json",
        "application/vnd.docker.distribution.manifest.v2+json",
    )
)
INDEX_MANIFESTS = frozenset(
    (
        "application/vnd.oci.image.index.v1+json",
        "application/vnd.docker.distribution.manifest.list.v2+json",
    )
)
COMPOSE_PLUGIN = "docker-compose.exe"

# Only local endpoints are accepted. A remote Docker host or an implicitly
# selected Docker context is never inherited by the rehearsal.
LINUX_DOCKER_HOST = "unix:///var/run/docker.sock"
LOCAL_DOCKER_HOST = re.compile(
    r"^(?:unix:///var/run/docker\.sock"
    r"|npipe:////\./pipe/(?:docker_engine|dockerDesktopLinuxEngine))$"
)
# Windows needs a small set of system directories to load executables and DLLs.
# Everything else, including credentials and Docker context settings, is dropped.
WINDOWS_SYSTEM_ENVIRONMENT = (
    "SYSTEMROOT",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
    "SystemDrive",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "ProgramData",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "PROGRAMW6432",
)


def local_docker_host(platform, requested=None):
    """Return a validated local Docker endpoint, rejecting remote hosts/contexts."""
    if not (platform.startswith("linux") or platform == "win32"):
        raise ValueError("run on Linux or Windows with a local Docker Engine")
    if requested is None:
        if platform.startswith("linux"):
            return LINUX_DOCKER_HOST
        raise ValueError(
            "--docker-host is required on Windows; use a local Docker Desktop named pipe"
        )
    if not LOCAL_DOCKER_HOST.fullmatch(requested):
        raise ValueError(
            "--docker-host must be the local Docker Unix socket or local named pipe; "
            "remote Docker hosts and contexts are not supported"
        )
    if platform == "win32" and not requested.startswith("npipe:"):
        raise ValueError("Windows rehearsals require a local Docker named pipe.")
    if platform.startswith("linux") and not requested.startswith("unix:"):
        raise ValueError("Linux rehearsals require the local Docker Unix socket.")
    return requested


def local_image_reference(value):
    if not isinstance(value, str) or not value or any(char.isspace() for char in value):
        raise ValueError("Image tags must be non-empty local Docker references.")
    if value.startswith("-") or "://" in value:
        raise ValueError("Image tags must be local Docker references, not remote URLs.")
    return value


def candidate_images(postgres=None, services=None, web=None):
    """Return the six service images, optionally overridden with exact local tags."""
    images = dict(IMAGES)
    if postgres is not None:
        images["postgres"] = local_image_reference(postgres)
    if services is not None:
        services = local_image_reference(services)
        for service in SERVICES:
            images[service] = services
    if web is not None:
        images["web"] = local_image_reference(web)
    return images


def rehearsal_network_subnets(value):
    """Split one unused RFC1918 /24 into the four scoped rehearsal subnets."""
    try:
        network = ipaddress.ip_network(value, strict=True)
    except ValueError as error:
        raise ValueError(
            "--network-subnet must be an RFC1918 IPv4 /24 such as 10.213.7.0/24"
        ) from error
    if network.version != 4 or network.prefixlen != 24 or not any(
        network.subnet_of(private) for private in RFC1918
    ):
        raise ValueError("--network-subnet must be an unused RFC1918 IPv4 /24 network.")
    return dict(zip(REHEARSAL_NETWORKS, map(str, network.subnets(new_prefix=28))))


def network_override(subnets):
    """Render the single scratch Compose override that pins only rehearsal networks."""
    if set(subnets) != set(REHEARSAL_NETWORKS):
        raise ValueError("The network override must cover exactly the four rehearsal networks.")
    return {
        "networks": {
            name: {"ipam": {"config": [{"subnet": subnets[name]}]}}
            for name in REHEARSAL_NETWORKS
        }
    }


def windows_local_path(value):
    """Return a local Windows drive path, rejecting UNC, device, and relative paths."""
    path = os.fspath(value)
    if not re.fullmatch(r"[A-Za-z]:[\\/].*", path) or path.startswith(("\\\\", "//")):
        raise ValueError(
            "The docker.exe path must be a local absolute drive path; "
            "UNC, device, and relative paths are not supported."
        )
    return path


def compose_plugin_directory(platform, docker_executable):
    """Find Compose v2 beside the trusted docker.exe without reading caller config."""
    if platform != "win32":
        return None
    executable_path = os.fspath(docker_executable)
    if os.name == "nt":
        # Validate the resolved path before any filesystem access can reach a
        # UNC share or device path supplied through PATH.
        executable_path = windows_local_path(executable_path)
    executable = Path(executable_path)
    if (
        not executable.is_absolute()
        or executable.name.lower() != "docker.exe"
        or not executable.is_file()
    ):
        raise ValueError("The actual docker.exe path could not be resolved.")
    # Docker Desktop keeps Compose beside the resources directory that holds
    # the trusted docker.exe used for every rehearsal command.
    candidates = (
        executable.parent / "cli-plugins",
        executable.parent.parent / "cli-plugins",
    )
    for directory in candidates:
        if directory.is_dir() and (directory / COMPOSE_PLUGIN).is_file():
            return directory.resolve()
    raise ValueError(
        "Docker Compose v2 was not found beside the trusted docker.exe; "
        "install the plugin next to the Docker CLI."
    )


def write_docker_config(directory, plugin_directory):
    """Write only the scratch plugin path; never copy caller config or credentials."""
    (Path(directory) / "config.json").write_text(
        json.dumps({"cliPluginsExtraDirs": [str(plugin_directory)]}) + "\n",
        encoding="utf-8",
    )


def linux_amd64_manifest_digest(descriptor, label):
    """Validate an OCI image manifest descriptor and return its exact digest."""
    digest = descriptor.get("digest")
    platform = descriptor.get("platform") or {}
    if descriptor.get("mediaType") not in PLATFORM_MANIFESTS or not DIGEST.fullmatch(
        digest or ""
    ) or (
        platform and (platform.get("os") != "linux" or platform.get("architecture") != "amd64")
    ):
        raise ValueError(f"{label} does not reference a linux/amd64 image manifest.")
    return digest


def image_index_digest(inspect, image):
    """Return the top-level index digest when the daemon stores an image index.

    Docker Desktop's indexed store reports the index digest as the plain image
    ID. Legacy Linux CI engines report no Descriptor at all and fall back to the
    image ID as the exact identity.
    """
    descriptor = inspect.get("Descriptor")
    if descriptor is None or descriptor.get("mediaType") not in INDEX_MANIFESTS:
        return None
    digest = descriptor.get("digest")
    if not DIGEST.fullmatch(digest or "") or inspect.get("Id") != digest:
        raise ValueError(f"{image} does not report a consistent top-level image index.")
    return digest


def inspected_image_id(inspect, sha, image):
    """Validate linux/amd64 candidate metadata and return the inspected image ID."""
    image_id = inspect.get("Id", "")
    labels = (inspect.get("Config") or {}).get("Labels") or {}
    if inspect.get("Os") != "linux" or inspect.get("Architecture") != "amd64" or (
        labels.get("org.opencontainers.image.revision") != sha
    ) or not DIGEST.fullmatch(image_id):
        raise ValueError(f"{image} is not a linux/amd64 candidate for {sha}.")
    return image_id


def candidate_image_identity(inspect, sha, image, platform_inspect=None):
    """Return the container's top-level image ID and, when indexed, its child manifest.

    On an indexed daemon the plain inspect ID is the OCI index digest while the
    platform-specific inspect selects the linux/amd64 child manifest. Containers
    report the index in .Image and the child in .ImageManifestDescriptor, so both
    identities are tracked separately and never treated as interchangeable.
    """
    index = image_index_digest(inspect, image)
    if index is None:
        # Legacy engines without indexed storage have no descriptors; the
        # inspected image ID is the exact identity.
        return inspected_image_id(inspect, sha, image), None
    if platform_inspect is None:
        raise ValueError(f"{image} requires a platform-specific image inspect.")
    selected = inspected_image_id(platform_inspect, sha, image)
    descriptor = platform_inspect.get("Descriptor")
    if descriptor is None:
        raise ValueError(f"{image} did not report the selected linux/amd64 image manifest.")
    manifest = linux_amd64_manifest_digest(descriptor, image)
    if selected != manifest:
        raise ValueError(f"{image} selected image manifest does not match its image ID.")
    return index, manifest


def container_uses_candidate(deployed, image_id, manifest, name):
    """Reject a container that is not running the exact inspected linux/amd64 image."""
    if deployed.get("Image") != image_id:
        raise ValueError(f"{name} did not start from the inspected candidate image.")
    if manifest is None:
        # Legacy engines without indexed storage expose only the image ID.
        return
    descriptor = deployed.get("ImageManifestDescriptor")
    if descriptor is None:
        raise ValueError(
            f"{name} did not report the indexed linux/amd64 image manifest."
        )
    if linux_amd64_manifest_digest(descriptor, name) != manifest:
        raise ValueError(
            f"{name} did not start from the inspected linux/amd64 image manifest."
        )


def candidate_environment(scratch, images=IMAGES, windows=None, docker_host=None):
    # Never pass the caller's Compose settings, credentials, or Docker context to a child.
    windows = os.name == "nt" if windows is None else windows
    if set(images) != set(IMAGE_BY_SERVICE) or len({images[name] for name in SERVICES}) != 1:
        raise ValueError("Expected one image per service and one shared services image.")
    env = {
        "PATH": os.environ.get("PATH", os.defpath),
        "DOCKER_CONFIG": str(scratch / "docker"),
        "DEOS_RELEASE_POSTGRES_IMAGE": images["postgres"],
        "DEOS_RELEASE_SERVICES_IMAGE": images["migrate"],
        "DEOS_RELEASE_WEB_IMAGE": images["web"],
        "DEOS_SITE": ":80",
        "DEOS_BIND_ADDRESS": "127.0.0.1",
        "DEOS_CATALOG_DIR": str(scratch / "catalog"),
        "DEOS_GATEWAY_CONFIG": str(scratch / "gateway.json"),
        **{
            name: secrets.token_hex(32)
            for name in (
                "DEOS_DB_PASSWORD", "DEOS_APP_PASSWORD", "DEOS_JWT_SECRET",
                "DEOS_INTERNAL_TOKEN", "QIYAO_WORKER_TOKEN",
            )
        },
    }
    if docker_host is not None:
        # The Compose plugin may ignore the CLI's --host flag, so pin the
        # already-validated local endpoint in the scoped environment.
        if not LOCAL_DOCKER_HOST.fullmatch(docker_host):
            raise ValueError("Docker endpoints must be local.")
        env["DOCKER_HOST"] = docker_host
    if windows:
        env.update(
            {
                name: os.environ[name]
                for name in WINDOWS_SYSTEM_ENVIRONMENT
                if os.environ.get(name)
            }
        )
        # Keep temporary files inside the isolated rehearsal directory too.
        env["TEMP"] = env["TMP"] = str(scratch / "tmp")
    return env


def normalized_bind_path(value):
    """Normalize a host path so Compose's Windows rendering matches the scratch path."""
    path = os.fspath(value).replace("\\", "/")
    if path.startswith("//?/"):
        path = path[4:]
    windows_drive = bool(re.match(r"^[A-Za-z]:", path))
    if re.fullmatch(r"/+[A-Za-z](?:/.*)?", path):
        path = path.lstrip("/")
        path = f"{path[0]}:{path[1:]}"
        windows_drive = True
    path = posixpath.normpath(path)
    # Windows drive paths are case-insensitive; POSIX paths are not.
    return path.casefold() if windows_drive else path


def validate_compose(config, project, env, images=IMAGES, subnets=None):
    services = config["services"]
    if config["name"] != project or set(services) != set(images):
        raise ValueError("Expected the six default production services in the rehearsal project.")
    expected_images = {
        "DEOS_RELEASE_POSTGRES_IMAGE": images["postgres"],
        "DEOS_RELEASE_SERVICES_IMAGE": images["migrate"],
        "DEOS_RELEASE_WEB_IMAGE": images["web"],
    }
    if any(env.get(name) != value for name, value in expected_images.items()):
        raise ValueError("Expected the rehearsal environment to select the inspected image tags.")

    networks = config.get("networks", {})
    volumes = config.get("volumes", {})
    for resources in (networks, volumes):
        for name, resource in resources.items():
            if resource.get("name") != f"{project}_{name}" or resource.get("external") or (
                resource.get("driver_opts")
            ):
                raise ValueError("Rehearsal resources must be local and scoped to this project.")
    if (
        not networks
        or set(networks) - set(REHEARSAL_NETWORKS)
        or not ACTIVE_REHEARSAL_NETWORKS <= set(networks)
    ):
        raise ValueError("Expected only the active default-profile rehearsal networks.")
    if any(
        not entry.get("internal") or entry.get("driver", "bridge") != "bridge"
        for entry in networks.values()
    ):
        raise ValueError("All rehearsal networks must be internal Docker bridges.")
    if subnets is not None:
        if set(subnets) != set(REHEARSAL_NETWORKS):
            raise ValueError("Expected scoped subnets for the four rehearsal networks.")
        for name, entry in networks.items():
            configs = (entry.get("ipam") or {}).get("config") or []
            if len(configs) != 1 or configs[0].get("subnet") != subnets[name]:
                raise ValueError("Expected the scratch override to pin exact rehearsal subnets.")
    if any(entry.get("driver", "local") != "local" for entry in volumes.values()):
        raise ValueError("Rehearsal volumes must use the local driver.")

    expected_binds = {
        ("control-plane", "/catalog"): env["DEOS_CATALOG_DIR"],
        ("ai-gateway", "/gateway.json"): env["DEOS_GATEWAY_CONFIG"],
    }
    seen_binds = set()
    for name, service in services.items():
        if service.get("image") != images[name] or "build" in service or (
            service.get("pull_policy") != "never"
        ):
            raise ValueError(f"Expected the already-built candidate image for {name}.")
        if any(
            service.get(option)
            for option in (
                "ports", "network_mode", "container_name", "privileged", "volumes_from",
                "devices", "pid", "ipc", "env_file",
            )
        ):
            raise ValueError(f"Unexpected exposure or host access in {name}.")
        for mount in service.get("volumes", []):
            source = mount.get("source")
            if mount["type"] == "volume" and source in volumes:
                continue
            bind = (name, mount["target"])
            expected = expected_binds.get(bind)
            if mount["type"] != "bind" or expected is None or source is None or (
                normalized_bind_path(source) != normalized_bind_path(expected)
            ) or not mount.get("read_only"):
                raise ValueError(f"Unexpected mount in {name}.")
            seen_binds.add(bind)
    if seen_binds != set(expected_binds):
        raise ValueError("Expected the mock gateway and empty catalog mounts.")

    control = services["control-plane"].get("environment", {})
    gateway = services["ai-gateway"].get("environment", {})
    migration = services["migrate"].get("environment", {})
    if control.get("DATABASE_URL") != (
        f"postgres://deos_app:{env['DEOS_APP_PASSWORD']}@postgres:5432/deos?sslmode=disable"
    ) or migration.get("MIGRATION_DATABASE_URL") != (
        f"postgres://deos:{env['DEOS_DB_PASSWORD']}@postgres:5432/deos?sslmode=disable"
    ):
        raise ValueError("Expected both database roles to connect to the fresh local database.")
    if any(
        control.get(key) for key in ("SCHEDULER_DATABASE_URL", "NODE_AGENT_URL", "DEOS_BRIEF_SMTP_ADDR")
    ) or any(
        control.get(flag, "false") != "false"
        for flag in ("DEOS_CLOUD_AGENT_ENABLED", "DEOS_CLOUD_AGENT_DIALOG_ENABLED")
    ) or any(
        gateway.get(key)
        for key in ("DEEPSEEK_API_KEY", "AI_GATEWAY_OFFICIAL_MODELS_FILE", "AI_GATEWAY_OFFICIAL_MODEL_MASTER_KEY")
    ) or services["web"].get("environment", {}).get("DEOS_SITE") != ":80":
        raise ValueError("Expected a local HTTP site with remote integrations and the dialog profile off.")


def check_http(compose):
    def request(route):
        response = compose(
            "exec", "-T", "control-plane", "curl", "--silent", "--show-error",
            "--noproxy", "*", "--max-time", "5", "--write-out", "\n%{http_code}\n%{content_type}",
            f"http://web{route}", capture=True,
        )
        body, status, content_type = response.rsplit("\n", 2)
        return body, status, content_type.split(";", 1)[0].strip()

    for attempt in range(10):
        try:
            body, status, mime = request("/readyz")
            if status == "200" and mime == "application/json" and json.loads(body)["status"] == "ready":
                break
        except (subprocess.CalledProcessError, ValueError, KeyError):
            pass
        if attempt == 9:
            raise ValueError("The image stack did not become ready through the web proxy.")
        time.sleep(1)

    body, status, mime = request("/v1/version")
    version = json.loads(body)
    if status != "200" or mime != "application/json" or (
        version.get("service") != "control-plane" or not version.get("version")
    ):
        raise ValueError("Expected control-plane version JSON through the web proxy.")

    body, status, mime = request("/console/os")
    asset = re.search(r'<script\b[^>]*\bsrc="(/assets/[\w./-]+\.js)"', body)
    if status != "200" or mime != "text/html" or 'id="root"' not in body or not asset:
        raise ValueError("The candidate web image did not serve the built WebOS shell.")
    _, status, mime = request(asset[1])
    if status != "200" or mime not in ("text/javascript", "application/javascript"):
        raise ValueError("The WebOS shell module was unavailable from the candidate image.")

    body, status, mime = request("/v1/me")
    if status != "401" or mime != "application/json" or json.loads(body).get("code") != "UNAUTHENTICATED":
        raise ValueError("Expected the authenticated account route to reject an anonymous request.")


def rehearse(sha, docker_host=None, images=IMAGES, network_subnet=None, workspace_image=None, containerd_archive=None):
    if bool(workspace_image) != bool(containerd_archive):
        raise ValueError("--workspace-image and --containerd-archive must be used together.")
    if containerd_archive and not Path(containerd_archive).is_file():
        raise ValueError("Expected a local containerd release archive.")
    subnets = rehearsal_network_subnets(network_subnet) if network_subnet is not None else None
    docker_host = local_docker_host(sys.platform, docker_host)
    with tempfile.TemporaryDirectory(prefix="deos-release-rehearsal-") as directory:
        scratch = Path(directory)
        project = f"deos-rehearsal-{secrets.token_hex(8)}"
        env = candidate_environment(scratch, images, docker_host=docker_host)
        Path(env["DOCKER_CONFIG"]).mkdir()
        (scratch / "tmp").mkdir()
        docker_executable = "docker"
        if sys.platform == "win32":
            docker_executable = shutil.which("docker") or ""
            if not docker_executable:
                raise ValueError("docker.exe was not found on PATH.")
        plugin_directory = compose_plugin_directory(sys.platform, docker_executable)
        if plugin_directory is not None:
            write_docker_config(env["DOCKER_CONFIG"], plugin_directory)
        # An explicit empty env file prevents Compose from loading an ambient .env.
        compose_environment_file = scratch / "compose.env"
        compose_environment_file.write_text("", encoding="utf-8")
        catalog = Path(env["DEOS_CATALOG_DIR"])
        catalog.mkdir()
        catalog.chmod(0o755)  # The container's unprivileged user needs to read both fixture mounts.
        gateway = Path(env["DEOS_GATEWAY_CONFIG"])
        gateway.write_text(
            json.dumps(
                {
                    "offline": True,
                    "upstreams": [{"id": "fixture", "kind": "mock"}],
                    "models": [{
                        "id": "fixture",
                        "candidates": [{"upstream": "fixture", "model": "fixture"}],
                    }],
                }
            ),
            encoding="utf-8",
        )
        gateway.chmod(0o644)
        compose_files = [
            CLOUD_ROOT / "compose.yaml",
            CLOUD_ROOT / "compose.production.yaml",
            CLOUD_ROOT / "compose.rehearsal.yaml",
        ]
        if subnets is not None:
            # One scratch-only JSON layer keeps the local subnet choice out of the
            # production files and applies it to this Compose invocation alone.
            override = scratch / "networks.json"
            override.write_text(json.dumps(network_override(subnets)), encoding="utf-8")
            compose_files.append(override)

        def docker(*args, capture=False, stdin=None):
            return subprocess.run(
                (docker_executable, "--host", docker_host, *args), env=env, check=True, text=True,
                encoding="utf-8", stdout=subprocess.PIPE if capture else None, timeout=240, input=stdin,
            ).stdout

        def compose(*args, capture=False, stdin=None):
            files = [value for path in compose_files for value in ("--file", str(path))]
            return docker(
                "compose", "--env-file", str(compose_environment_file), "--project-name", project,
                *files, *args, capture=capture, stdin=stdin,
            )

        identities = {}
        candidates = set(images.values())
        if workspace_image:
            candidates.add(workspace_image)
        for image in sorted(candidates):
            # Docker Desktop's indexed store reports the top-level OCI index in
            # a plain image inspect; --platform selects the linux/amd64 child
            # manifest. Containers report both, so inspect both and check each.
            inspect = json.loads(docker("image", "inspect", image, capture=True))[0]
            platform_inspect = None
            if image_index_digest(inspect, image) is not None:
                platform_inspect = json.loads(
                    docker(
                        "image", "inspect", "--platform", "linux/amd64", image, capture=True
                    )
                )[0]
            identities[image] = candidate_image_identity(
                inspect, sha, image, platform_inspect
            )
        validate_compose(
            json.loads(compose("config", "--format", "json", capture=True)),
            project, env, images, subnets,
        )

        print(f"Rehearsing candidate {sha} in {project}.", flush=True)
        try:
            compose("up", "-d", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "180")
            for name, image in images.items():
                container = compose("ps", "--all", "--quiet", name, capture=True).strip()
                if not re.fullmatch(r"[0-9a-f]{12,64}", container):
                    raise ValueError(f"Expected exactly one rehearsal container for {name}.")
                deployed = json.loads(docker("inspect", "--type", "container", container, capture=True))[0]
                image_id, manifest = identities[image]
                container_uses_candidate(deployed, image_id, manifest, name)
                if name == "migrate" and (
                    deployed["State"]["Status"] != "exited" or deployed["State"]["ExitCode"] != 0
                ):
                    raise ValueError("Database migration did not exit successfully.")
            check_http(compose)
            if workspace_image:
                rehearse_workspace(docker, compose, scratch, project, env, identities[workspace_image][0], containerd_archive)
        except (ValueError, KeyError, subprocess.SubprocessError):
            try:
                compose("ps", "--all")
                compose("logs", "--tail", "60", "--no-color")
            except subprocess.SubprocessError:
                pass
            raise
        finally:
            # Remove only this throwaway Compose project; scratch stays inside the temp directory.
            compose("down", "--volumes", "--timeout", "10")
        print("Candidate migration, proxied readiness, version, WebOS shell, and anonymous denial passed.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sha", help="Git SHA recorded in the three CI candidate images")
    parser.add_argument(
        "--docker-host",
        metavar="HOST",
        help="local Docker endpoint; defaults to the Linux Unix socket and is required on Windows",
    )
    parser.add_argument("--postgres-image", help="exact local postgres image reference")
    parser.add_argument("--services-image", help="exact local services image reference")
    parser.add_argument("--web-image", help="exact local web image reference")
    parser.add_argument("--workspace-image", help="run the real node lifecycle gate with this local candidate")
    parser.add_argument("--containerd-archive", type=Path, help="local containerd-static 2.2.0 linux/amd64 archive for the workspace gate")
    parser.add_argument(
        "--network-subnet",
        "--network-cidr",
        dest="network_subnet",
        metavar="CIDR",
        help="unused RFC1918 IPv4 /24 split into four /28 rehearsal network subnets (local only)",
    )
    arguments = parser.parse_args()
    if not re.fullmatch(r"[0-9a-f]{40}", arguments.sha):
        parser.error("sha must be the full 40-character candidate commit")
    try:
        docker_host = local_docker_host(sys.platform, arguments.docker_host)
        images = candidate_images(
            arguments.postgres_image, arguments.services_image, arguments.web_image
        )
        if arguments.network_subnet is not None:
            rehearsal_network_subnets(arguments.network_subnet)
        if arguments.workspace_image is not None:
            local_image_reference(arguments.workspace_image)
    except ValueError as error:
        parser.error(str(error))
    try:
        rehearse(arguments.sha, docker_host, images, arguments.network_subnet, arguments.workspace_image, arguments.containerd_archive)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        raise SystemExit(f"Candidate rehearsal failed: {error}") from None
