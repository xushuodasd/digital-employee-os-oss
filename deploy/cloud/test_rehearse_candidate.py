import copy
import ipaddress
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from rehearse_candidate import (
    IMAGES,
    candidate_environment,
    candidate_image_identity,
    candidate_images,
    check_http,
    compose_plugin_directory,
    container_uses_candidate,
    local_docker_host,
    network_override,
    normalized_bind_path,
    rehearsal_network_subnets,
    validate_compose,
    windows_local_path,
    write_docker_config,
)


class CandidateRehearsalDockerHostTests(unittest.TestCase):
    def test_linux_default_is_local_and_windows_requires_an_explicit_local_pipe(self):
        self.assertEqual(local_docker_host("linux"), "unix:///var/run/docker.sock")
        self.assertEqual(
            local_docker_host("linux", "unix:///var/run/docker.sock"),
            "unix:///var/run/docker.sock",
        )
        for host in (
            "npipe:////./pipe/docker_engine",
            "npipe:////./pipe/dockerDesktopLinuxEngine",
        ):
            with self.subTest(host=host):
                self.assertEqual(local_docker_host("win32", host), host)
        with self.assertRaises(ValueError):
            local_docker_host("win32")

    def test_rejects_remote_and_cross_platform_sockets(self):
        for platform, host in (
            ("win32", "tcp://127.0.0.1:2375"),
            ("win32", "ssh://docker@example.invalid"),
            ("win32", "http://127.0.0.1:2375"),
            ("win32", "npipe://remote/pipe/docker_engine"),
            ("win32", "npipe:////./pipe/other_engine"),
            ("win32", "npipe:////./pipe/dockerDesktopWindowsEngine"),
            ("win32", "unix:///var/run/docker.sock"),
            ("linux", "npipe:////./pipe/docker_engine"),
            ("linux", "tcp://127.0.0.1:2375"),
            ("darwin", "unix:///var/run/docker.sock"),
        ):
            with self.subTest(platform=platform, host=host):
                with self.assertRaises(ValueError):
                    local_docker_host(platform, host)

    def test_child_environment_pins_only_the_validated_local_endpoint(self):
        with tempfile.TemporaryDirectory() as directory:
            with patch.dict(
                os.environ,
                {"DOCKER_HOST": "tcp://remote.invalid:2375", "DOCKER_CONTEXT": "remote"},
            ):
                env = candidate_environment(
                    Path(directory), docker_host="npipe:////./pipe/docker_engine"
                )
        self.assertEqual(env["DOCKER_HOST"], "npipe:////./pipe/docker_engine")
        self.assertNotIn("DOCKER_CONTEXT", env)

    def test_child_environment_rejects_a_remote_endpoint(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(ValueError):
                candidate_environment(
                    Path(directory), docker_host="tcp://remote.invalid:2375"
                )


class CandidateRehearsalConfigTests(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.project = "deos-rehearsal-1234"
        self.env = candidate_environment(Path(self.scratch.name))
        self.services = {
            "postgres": "postgres",
            "migrate": "services",
            "control-plane": "services",
            "ai-gateway": "services",
            "qiyao-worker": "services",
            "web": "web",
        }
        self.config = {
            "name": self.project,
            "services": {
                name: {"image": f"deos/release-{image}:ci", "pull_policy": "never"}
                for name, image in self.services.items()
            },
            "volumes": {"database": {"name": f"{self.project}_database"}},
            "networks": {
                "backend": {"name": f"{self.project}_backend", "internal": True},
                "frontend": {"name": f"{self.project}_frontend", "internal": True},
                "egress": {"name": f"{self.project}_egress", "internal": True},
            },
        }
        self.config["services"]["postgres"]["volumes"] = [
            {"type": "volume", "source": "database", "target": "/var/lib/postgresql/data"}
        ]
        for service, variable, target in (
            ("ai-gateway", "DEOS_GATEWAY_CONFIG", "/gateway.json"),
            ("control-plane", "DEOS_CATALOG_DIR", "/catalog"),
        ):
            self.config["services"][service]["volumes"] = [
                {"type": "bind", "source": self.env[variable], "target": target, "read_only": True}
            ]
        self.config["services"]["migrate"]["environment"] = {
            "MIGRATION_DATABASE_URL": (
                f"postgres://deos:{self.env['DEOS_DB_PASSWORD']}@postgres:5432/deos?sslmode=disable"
            ),
        }
        self.config["services"]["control-plane"]["environment"] = {
            "DATABASE_URL": (
                f"postgres://deos_app:{self.env['DEOS_APP_PASSWORD']}@postgres:5432/deos?sslmode=disable"
            ),
            "DEOS_CLOUD_AGENT_ENABLED": "false",
            "DEOS_CLOUD_AGENT_DIALOG_ENABLED": "false",
        }
        self.config["services"]["web"]["environment"] = {"DEOS_SITE": ":80"}

    def test_isolation_configuration_passes(self):
        validate_compose(self.config, self.project, self.env)

    def test_environment_does_not_inherit_credentials_context_profiles_or_db(self):
        poison = {
            "DEEPSEEK_API_KEY": "provider-marker",
            "DEOS_SCHEDULER_DATABASE_URL": "database-marker",
            "COMPOSE_PROFILES": "xunxing-dialog",
            "DOCKER_HOST": "tcp://remote.invalid:2375",
            "DOCKER_CONTEXT": "remote",
            "DOCKER_CONFIG": "/ambient/docker",
            "DOCKER_TLS_VERIFY": "1",
            "DOCKER_CERT_PATH": "/ambient/certs",
            "DEOS_JWT_SECRET": "production-marker",
            "DEOS_SITE": "real-service.invalid",
        }
        with patch.dict(os.environ, poison):
            env = candidate_environment(Path(self.scratch.name))
        for variable in set(poison) - {"DEOS_JWT_SECRET", "DEOS_SITE", "DOCKER_CONFIG"}:
            self.assertNotIn(variable, env)
        self.assertEqual(env["DOCKER_CONFIG"], str(Path(self.scratch.name) / "docker"))
        self.assertEqual(env["DEOS_SITE"], ":80")
        self.assertNotEqual(env["DEOS_JWT_SECRET"], "production-marker")

    def test_windows_environment_keeps_system_dirs_but_drops_secrets(self):
        poison = {
            "SYSTEMROOT": r"C:\Windows",
            "WINDIR": r"C:\Windows",
            "COMSPEC": r"C:\Windows\System32\cmd.exe",
            "PATHEXT": ".COM;.EXE;.BAT",
            "SystemDrive": "C:",
            "USERPROFILE": r"C:\Users\Example",
            "DEOS_DB_PASSWORD": "secret-marker",
            "DOCKER_HOST": "tcp://remote.invalid:2375",
            "DOCKER_CONTEXT": "remote",
            "COMPOSE_PROFILES": "xunxing-dialog",
        }
        with patch.dict(os.environ, poison):
            env = candidate_environment(Path(self.scratch.name), windows=True)
        self.assertEqual(env["SYSTEMROOT"], r"C:\Windows")
        self.assertEqual(env["COMSPEC"], r"C:\Windows\System32\cmd.exe")
        self.assertEqual(env["TEMP"], str(Path(self.scratch.name) / "tmp"))
        self.assertEqual(env["TMP"], env["TEMP"])
        self.assertNotEqual(env["DEOS_DB_PASSWORD"], "secret-marker")
        for name in ("DOCKER_HOST", "DOCKER_CONTEXT", "COMPOSE_PROFILES"):
            self.assertNotIn(name, env)

    def test_default_ci_tags_are_unchanged(self):
        self.assertEqual(candidate_images(), IMAGES)
        self.assertEqual(candidate_images()["postgres"], "deos/release-postgres:ci")
        self.assertEqual(candidate_images()["migrate"], "deos/release-services:ci")
        self.assertEqual(candidate_images()["web"], "deos/release-web:ci")

    def test_exact_local_tags_are_preserved_without_retagging(self):
        images = candidate_images(
            "deos/release-postgres:local-exact",
            "deos/release-services:local-exact",
            "deos/release-web:local-exact",
        )
        env = copy.deepcopy(self.env)
        env.update({
            "DEOS_RELEASE_POSTGRES_IMAGE": images["postgres"],
            "DEOS_RELEASE_SERVICES_IMAGE": images["migrate"],
            "DEOS_RELEASE_WEB_IMAGE": images["web"],
        })
        self.assertEqual(images["postgres"], "deos/release-postgres:local-exact")
        for service in ("migrate", "control-plane", "ai-gateway", "qiyao-worker"):
            self.assertEqual(images[service], "deos/release-services:local-exact")
        self.assertEqual(images["web"], "deos/release-web:local-exact")
        self.assertEqual(env["DEOS_RELEASE_POSTGRES_IMAGE"], images["postgres"])
        self.assertEqual(env["DEOS_RELEASE_SERVICES_IMAGE"], images["migrate"])
        self.assertEqual(env["DEOS_RELEASE_WEB_IMAGE"], images["web"])

        config = copy.deepcopy(self.config)
        for name, image in images.items():
            config["services"][name]["image"] = image
        validate_compose(config, self.project, env, images)

        with self.assertRaises(ValueError):
            validate_compose(config, self.project, self.env, images)

        config["services"]["web"]["image"] = "deos/release-web:ci"
        with self.assertRaises(ValueError):
            validate_compose(config, self.project, env, images)

    def test_rejects_remote_image_urls(self):
        with self.assertRaises(ValueError):
            candidate_images("https://registry.invalid/postgres:ci")

    def test_rejects_wrong_images_profiles_and_public_ports(self):
        for name, update in (
            ("postgres", {"image": "postgres:latest"}),
            ("migrate", {"build": {"context": "."}}),
            ("web", {"ports": [{"target": 80, "published": "8080"}]}),
            ("control-plane", {"network_mode": "host"}),
            ("cloud-agent-worker", {"image": "deos/release-services:ci", "pull_policy": "never"}),
        ):
            with self.subTest(name=name, update=update):
                config = copy.deepcopy(self.config)
                config["services"].setdefault(name, {}).update(update)
                with self.assertRaises(ValueError):
                    validate_compose(config, self.project, self.env)

    def test_rejects_external_resources_db_and_provider_secrets(self):
        for section, key, attribute, value in (
            ("networks", "frontend", "internal", False),
            ("volumes", "database", "external", True),
            ("volumes", "database", "name", "production_database"),
        ):
            with self.subTest(attribute=attribute):
                config = copy.deepcopy(self.config)
                config[section][key][attribute] = value
                with self.assertRaises(ValueError):
                    validate_compose(config, self.project, self.env)

        for name, key in (
            ("ai-gateway", "DEEPSEEK_API_KEY"),
            ("control-plane", "SCHEDULER_DATABASE_URL"),
            ("migrate", "MIGRATION_DATABASE_URL"),
        ):
            with self.subTest(name=name, key=key):
                config = copy.deepcopy(self.config)
                config["services"][name].setdefault("environment", {})[key] = "foreign"
                with self.assertRaises(ValueError):
                    validate_compose(config, self.project, self.env)

    def test_rejects_bind_outside_fixture(self):
        config = copy.deepcopy(self.config)
        config["services"]["control-plane"]["volumes"][0]["source"] = "/etc/deos"
        with self.assertRaises(ValueError):
            validate_compose(config, self.project, self.env)

    def test_windows_rendered_bind_paths_are_normalized(self):
        expected = normalized_bind_path(
            r"C:\Users\Example\AppData\Local\Temp\deos\catalog"
        )
        for rendered in (
            "C:/Users/Example/AppData/Local/Temp/deos/catalog",
            "//c/Users/Example/AppData/Local/Temp/deos/catalog",
            r"\\?\C:\Users\Example\AppData\Local\Temp\deos\catalog",
        ):
            with self.subTest(rendered=rendered):
                self.assertEqual(expected, normalized_bind_path(rendered))
        self.assertNotEqual(
            expected,
            normalized_bind_path("C:/Users/Example/AppData/Local/Temp/deos/other"),
        )
        self.assertNotEqual(expected, normalized_bind_path("/etc/deos"))

    def test_windows_rendered_binds_match_the_scratch_paths(self):
        env = copy.deepcopy(self.env)
        env["DEOS_CATALOG_DIR"] = r"C:\Users\Example\AppData\Local\Temp\deos\catalog"
        env["DEOS_GATEWAY_CONFIG"] = r"C:\Users\Example\AppData\Local\Temp\deos\gateway.json"
        config = copy.deepcopy(self.config)
        config["services"]["control-plane"]["volumes"][0]["source"] = (
            "C:/Users/Example/AppData/Local/Temp/deos/catalog"
        )
        config["services"]["ai-gateway"]["volumes"][0]["source"] = (
            "//c/Users/Example/AppData/Local/Temp/deos/gateway.json"
        )
        validate_compose(config, self.project, env)

        config["services"]["control-plane"]["volumes"][0]["source"] = (
            r"\\?\C:\Users\Example\AppData\Local\Temp\deos\catalog"
        )
        validate_compose(config, self.project, env)

        config["services"]["control-plane"]["volumes"][0]["read_only"] = False
        with self.assertRaises(ValueError):
            validate_compose(config, self.project, env)

        config = copy.deepcopy(self.config)
        config["services"]["control-plane"]["volumes"][0]["source"] = (
            "C:/Users/Example/AppData/Local/Temp/deos/other"
        )
        with self.assertRaises(ValueError):
            validate_compose(config, self.project, env)

    def test_network_override_applies_exact_scoped_subnets(self):
        subnets = rehearsal_network_subnets("10.213.7.0/24")

        def scoped(config):
            for name, subnet in subnets.items():
                if name in config["networks"]:
                    config["networks"][name]["ipam"] = {
                        "config": [{"subnet": subnet}]
                    }
            return config

        # The default profile starts no dialog worker, so Compose prunes the
        # inactive node network and renders exactly the three active networks.
        active = scoped(copy.deepcopy(self.config))
        self.assertEqual(set(active["networks"]), {"backend", "frontend", "egress"})
        validate_compose(active, self.project, self.env, subnets=subnets)

        # If the optional inactive node network is still rendered, accept only
        # its known scoped definition.
        with_node = copy.deepcopy(active)
        with_node["networks"]["node"] = {
            "name": f"{self.project}_node",
            "internal": True,
            "ipam": {"config": [{"subnet": subnets["node"]}]},
        }
        validate_compose(with_node, self.project, self.env, subnets=subnets)

        bad_node = copy.deepcopy(with_node)
        bad_node["networks"]["node"]["ipam"]["config"][0]["subnet"] = "10.213.7.64/28"
        with self.assertRaises(ValueError):
            validate_compose(bad_node, self.project, self.env, subnets=subnets)

        non_internal = copy.deepcopy(with_node)
        non_internal["networks"]["node"]["internal"] = False
        with self.assertRaises(ValueError):
            validate_compose(non_internal, self.project, self.env, subnets=subnets)

        # Arbitrary network resources are rejected.
        unknown = copy.deepcopy(active)
        unknown["networks"]["other"] = {"name": f"{self.project}_other", "internal": True}
        with self.assertRaises(ValueError):
            validate_compose(unknown, self.project, self.env, subnets=subnets)

        # Every active network and its scoped subnet remains required.
        for name in ("backend", "frontend", "egress"):
            missing = copy.deepcopy(active)
            del missing["networks"][name]
            with self.subTest(missing=name):
                with self.assertRaises(ValueError):
                    validate_compose(missing, self.project, self.env, subnets=subnets)
        unscoped = copy.deepcopy(active)
        del unscoped["networks"]["egress"]["ipam"]
        with self.assertRaises(ValueError):
            validate_compose(unscoped, self.project, self.env, subnets=subnets)
        with self.assertRaises(ValueError):
            validate_compose(
                active, self.project, self.env,
                subnets={"backend": subnets["backend"]},
            )


class CandidateRehearsalNetworkTests(unittest.TestCase):
    def test_rfc1918_slash_24_is_split_into_four_slash_28_networks(self):
        subnets = rehearsal_network_subnets("10.213.7.0/24")
        self.assertEqual(
            subnets,
            {
                "backend": "10.213.7.0/28",
                "frontend": "10.213.7.16/28",
                "egress": "10.213.7.32/28",
                "node": "10.213.7.48/28",
            },
        )
        self.assertEqual(
            network_override(subnets),
            {
                "networks": {
                    name: {"ipam": {"config": [{"subnet": subnet}]}}
                    for name, subnet in subnets.items()
                }
            },
        )

    def test_rejects_networks_outside_rfc1918_or_not_a_slash_24(self):
        for value in (
            "8.8.8.0/24",
            "172.15.0.0/24",
            "172.32.0.0/24",
            "192.169.0.0/24",
            "100.64.0.0/24",
            "10.213.6.0/23",
            "10.213.7.1/24",
            "0.0.0.0/0",
            "::1/128",
            "not-a-network",
        ):
            with self.subTest(value=value):
                with self.assertRaises(ValueError):
                    rehearsal_network_subnets(value)

    def test_override_covers_exactly_the_four_rehearsal_networks(self):
        subnets = rehearsal_network_subnets("192.168.50.0/24")
        base = ipaddress.ip_network("192.168.50.0/24")
        for subnet in subnets.values():
            self.assertTrue(ipaddress.ip_network(subnet).subnet_of(base))
        override = network_override(subnets)
        self.assertEqual(set(override), {"networks"})
        self.assertEqual(set(override["networks"]), {"backend", "frontend", "egress", "node"})
        self.assertTrue(all(
            len(value["ipam"]["config"]) == 1 for value in override["networks"].values()
        ))
        with self.assertRaises(ValueError):
            network_override({**subnets, "other": "192.168.50.64/28"})
        with self.assertRaises(ValueError):
            network_override({"backend": "192.168.50.0/28"})


class CandidateRehearsalPluginTests(unittest.TestCase):
    def test_windows_plugin_is_discovered_beside_the_trusted_docker_executable(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            executable = root / "bin" / "docker.exe"
            plugin = root / "cli-plugins" / "docker-compose.exe"
            executable.parent.mkdir()
            plugin.parent.mkdir()
            executable.write_text("", encoding="utf-8")
            plugin.write_text("", encoding="utf-8")
            self.assertEqual(
                compose_plugin_directory("win32", str(executable)),
                (root / "cli-plugins").resolve(),
            )
        with self.assertRaises(ValueError):
            compose_plugin_directory("win32", "docker")

    def test_windows_local_docker_executable_paths_are_validated(self):
        executable = r"C:\Program Files\Docker\Docker\resources\bin\docker.exe"
        self.assertEqual(windows_local_path(executable), executable)
        for value in (
            r"\\server\share\docker.exe",
            r"\\?\C:\Docker\docker.exe",
            "//server/share/docker.exe",
            r"C:docker.exe",
            r"docker.exe",
            r"bin\docker.exe",
            "/usr/bin/docker.exe",
        ):
            with self.subTest(value=value):
                with self.assertRaises(ValueError):
                    windows_local_path(value)

    def test_plugin_is_only_discovered_beside_the_trusted_docker_executable(self):
        with self.assertRaises(ValueError):
            compose_plugin_directory("win32", r"\\server\share\docker.exe")

    def test_plugin_config_is_not_loaded_on_linux(self):
        self.assertIsNone(compose_plugin_directory("linux", "docker"))

    def test_scratch_docker_config_contains_only_the_plugin_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            plugin = Path(directory) / "cli-plugins"
            write_docker_config(directory, plugin)
            self.assertEqual(
                json.loads((Path(directory) / "config.json").read_text(encoding="utf-8")),
                {"cliPluginsExtraDirs": [str(plugin)]},
            )


class CandidateRehearsalImageTests(unittest.TestCase):
    sha = "a" * 40
    index_id = "sha256:" + "1" * 64
    manifest = "sha256:" + "2" * 64

    def index_inspect(self, **updates):
        # Plain `docker image inspect TAG` on Docker Desktop's indexed store
        # reports the top-level OCI index as both Id and Descriptor.digest.
        value = {
            "Id": self.index_id,
            "Descriptor": {
                "mediaType": "application/vnd.oci.image.index.v1+json",
                "digest": self.index_id,
            },
        }
        value.update(updates)
        return value

    def platform_inspect(self, **updates):
        # `docker image inspect --platform linux/amd64 TAG` selects the child
        # manifest; Id and Descriptor.digest are that child digest.
        value = {
            "Id": self.manifest,
            "Os": "linux",
            "Architecture": "amd64",
            "Config": {"Labels": {"org.opencontainers.image.revision": self.sha}},
            "Descriptor": {
                "mediaType": "application/vnd.oci.image.manifest.v1+json",
                "digest": self.manifest,
                "platform": {"os": "linux", "architecture": "amd64"},
            },
        }
        value.update(updates)
        return value

    def legacy_inspect(self, **updates):
        # Legacy Linux CI engines expose no descriptors, only the image ID.
        value = {
            "Id": self.index_id,
            "Os": "linux",
            "Architecture": "amd64",
            "Config": {"Labels": {"org.opencontainers.image.revision": self.sha}},
        }
        value.update(updates)
        return value

    def container(self, image=None, manifest=None, **updates):
        # `docker inspect --type container` reports the top-level image ID in
        # .Image and the child manifest the container started from in
        # .ImageManifestDescriptor.
        value = {
            "Image": self.index_id if image is None else image,
            "ImageManifestDescriptor": {
                "mediaType": "application/vnd.oci.image.manifest.v1+json",
                "digest": self.manifest if manifest is None else manifest,
                "platform": {"os": "linux", "architecture": "amd64"},
            },
        }
        value.update(updates)
        return value

    def indexed_identity(self):
        return candidate_image_identity(
            self.index_inspect(), self.sha, "image", self.platform_inspect()
        )

    def test_indexed_image_tracks_the_index_id_and_selected_manifest_separately(self):
        image_id, manifest = self.indexed_identity()
        self.assertEqual((image_id, manifest), (self.index_id, self.manifest))
        self.assertNotEqual(image_id, manifest)
        container_uses_candidate(self.container(), image_id, manifest, "control-plane")

    def test_indexed_image_requires_the_platform_specific_inspect(self):
        with self.assertRaisesRegex(ValueError, "platform-specific"):
            candidate_image_identity(self.index_inspect(), self.sha, "image")

    def test_index_descriptor_must_match_the_plain_image_id(self):
        image_id, _ = self.indexed_identity()
        self.assertEqual(image_id, self.index_id)
        for inspect in (
            self.index_inspect(Id=self.manifest),
            self.index_inspect(Descriptor={
                "mediaType": "application/vnd.oci.image.index.v1+json",
                "digest": "sha256:" + "3" * 64,
            }),
            self.index_inspect(Descriptor={
                "mediaType": "application/vnd.oci.image.index.v1+json",
                "digest": "not-a-digest",
            }),
        ):
            with self.subTest(inspect=inspect):
                with self.assertRaises(ValueError):
                    candidate_image_identity(
                        inspect, self.sha, "image", self.platform_inspect()
                    )

    def test_selected_platform_metadata_is_authoritative(self):
        for inspect in (
            self.platform_inspect(Architecture="arm64"),
            self.platform_inspect(Os="windows"),
            self.platform_inspect(
                Config={"Labels": {"org.opencontainers.image.revision": "b" * 40}}
            ),
            self.platform_inspect(Id="sha256:" + "3" * 64),
            self.platform_inspect(Descriptor={
                "mediaType": "application/vnd.oci.image.manifest.v1+json",
                "digest": self.manifest,
                "platform": {"os": "linux", "architecture": "arm64"},
            }),
            self.platform_inspect(Descriptor={
                "mediaType": "application/vnd.oci.image.index.v1+json",
                "digest": self.manifest,
            }),
            self.platform_inspect(Descriptor=None),
        ):
            with self.subTest(inspect=inspect):
                with self.assertRaises(ValueError):
                    candidate_image_identity(
                        self.index_inspect(), self.sha, "image", inspect
                    )

    def test_indexed_container_must_match_the_plain_id_and_the_selected_manifest(self):
        image_id, manifest = self.indexed_identity()
        for deployed in (
            # A container reporting the child digest as .Image is rejected;
            # the two IDs are never interchangeable on an indexed daemon.
            self.container(image=self.manifest),
            self.container(image="sha256:" + "9" * 64),
            self.container(manifest="sha256:" + "9" * 64),
            self.container(ImageManifestDescriptor=None),
            self.container(ImageManifestDescriptor={
                "mediaType": "application/vnd.oci.image.manifest.v1+json",
                "digest": "sha256:" + "9" * 64,
            }),
            self.container(ImageManifestDescriptor={
                "mediaType": "application/vnd.oci.image.index.v1+json",
                "digest": self.manifest,
            }),
            self.container(ImageManifestDescriptor={
                "mediaType": "application/vnd.oci.image.manifest.v1+json",
                "digest": self.manifest,
                "platform": {"os": "linux", "architecture": "arm64"},
            }),
        ):
            with self.subTest(deployed=deployed):
                with self.assertRaises(ValueError):
                    container_uses_candidate(deployed, image_id, manifest, "web")

    def test_legacy_image_without_descriptor_requires_the_exact_image_id(self):
        image_id, manifest = candidate_image_identity(
            self.legacy_inspect(), self.sha, "web"
        )
        self.assertEqual((image_id, manifest), (self.index_id, None))
        container_uses_candidate({"Image": self.index_id}, image_id, manifest, "web")
        with self.assertRaises(ValueError):
            container_uses_candidate({"Image": self.manifest}, image_id, manifest, "web")

    def test_legacy_image_metadata_still_requires_linux_amd64_and_revision(self):
        for inspect in (
            self.legacy_inspect(Architecture="arm64"),
            self.legacy_inspect(Os="windows"),
            self.legacy_inspect(
                Config={"Labels": {"org.opencontainers.image.revision": "b" * 40}}
            ),
            self.legacy_inspect(Id="not-a-digest"),
        ):
            with self.subTest(inspect=inspect):
                with self.assertRaises(ValueError):
                    candidate_image_identity(inspect, self.sha, "image")


class CandidateRehearsalHTTPTests(unittest.TestCase):
    responses = {
        "/readyz": '{"status":"ready"}\n200\napplication/json; charset=utf-8',
        "/v1/version": '{"service":"control-plane","version":"0.2"}\n200\napplication/json',
        "/console/os": '<div id="root"></div><script src="/assets/index-a1.js"></script>\n200\ntext/html',
        "/assets/index-a1.js": 'console.log("fixture");\n200\ntext/javascript; charset=utf-8',
        "/v1/me": '{"code":"UNAUTHENTICATED"}\n401\napplication/json',
    }

    def test_browser_shell_and_anonymous_request_are_checked_through_web(self):
        requested = []

        def compose(*args, capture):
            self.assertTrue(capture)
            self.assertEqual(args[:4], ("exec", "-T", "control-plane", "curl"))
            self.assertTrue(args[-1].startswith("http://web/"))
            path = args[-1].removeprefix("http://web")
            requested.append(path)
            return self.responses[path]

        check_http(compose)
        self.assertEqual(requested, list(self.responses))

    def test_missing_module_served_as_spa_fallback_fails(self):
        responses = self.responses | {"/assets/index-a1.js": "<html>fallback</html>\n200\ntext/html"}

        def compose(*args, capture):
            return responses[args[-1].removeprefix("http://web")]

        with self.assertRaisesRegex(ValueError, "shell module was unavailable"):
            check_http(compose)
