import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import time
import unittest


CLOUD = Path(__file__).resolve().parent
REPOSITORY = 'Example/Deos'
IMAGES = {
    name: f'ghcr.io/example/deos/{name}@sha256:{character * 64}'
    for name, character in zip(('postgres', 'services', 'web'), 'abc')
}
# A distinct workspace digest so an assertion on the exported image proves the
# fourth entry is used rather than aliasing one of the three required images.
WORKSPACE_IMAGES = dict(IMAGES, workspace='ghcr.io/example/deos/services@sha256:' + '1' * 64)
# Distinct approved digests for the rollback target so tests can prove the
# images actually switch.
ROLLBACK_IMAGES = {
    name: f'ghcr.io/example/deos/{name}@sha256:{character * 64}'
    for name, character in zip(('postgres', 'services', 'web'), 'def')
}
MOCK_DOCKER = '''#!/usr/bin/env python3
import json, os, subprocess, sys

args = sys.argv[1:]
with open(os.environ['TEST_DOCKER_LOG'], 'a') as log:
    head = subprocess.check_output(['git', '-C', os.environ['TEST_CHECKOUT'], 'rev-parse', 'HEAD'], text=True).strip()
    log.write(json.dumps([head, args]) + '\\n')
if args[0] == 'pull':
    failed = os.environ.get('TEST_FAIL_PULL')
    sys.exit(1 if failed and failed in args[-1] else 0)
if args[0] == 'create':
    print('f' * 64)
    sys.exit(0)
if args[0] == 'rm':
    sys.exit(0)
if args[0] == 'tag':
    sys.exit(0)
if args[0] == 'network' and args[1] == 'inspect':
    print(os.environ.get('TEST_DOCKER_GATEWAY', '10.42.0.8'))
    sys.exit(0)
if args[0] == 'save':
    target = args[args.index('-o') + 1] if '-o' in args else args[-1]
    with open(target, 'w') as archive:
        archive.write('workspace archive fixture\\n')
    sys.exit(0)
if args[0] == 'cp':
    source, target = args[1], args[2]
    failure = os.environ.get('TEST_FAIL_CP', '')
    if failure and failure in source:
        sys.exit(1)
    if source.endswith('/cni/.'):
        os.makedirs(target, exist_ok=True)
        for plugin in ('bridge', 'host-local', 'portmap'):
            with open(os.path.join(target, plugin), 'w') as stub:
                stub.write(plugin + ' plugin fixture\\n')
        for document in ('LICENSE', 'README.md'):
            with open(os.path.join(target, document), 'w') as stub:
                stub.write(document + ' fixture\\n')
    else:
        parent = os.path.dirname(target)
        if parent:
            os.makedirs(parent, exist_ok=True)
        with open(target, 'w') as stub:
            stub.write('runtime binary fixture\\n')
    sys.exit(0)
if args[0] == 'inspect':
    if any('Health' in arg for arg in args):
        print(os.environ.get('TEST_DIALOG_WORKER_STATE', 'running healthy'))
    else:
        print(os.environ.get('TEST_MIGRATION_STATE', 'exited 0'))
    sys.exit(0)

profile = None
if '--profile' in args:
    index = args.index('--profile')
    profile = args[index + 1]
    del args[index:index + 2]
operation = args[[index for index, arg in enumerate(args) if arg == '-f'][-1] + 2]
if operation == 'config':
    images = {
        'postgres': os.environ['DEOS_RELEASE_POSTGRES_IMAGE'],
        'migrate': os.environ['DEOS_RELEASE_SERVICES_IMAGE'],
        'control-plane': os.environ['DEOS_RELEASE_SERVICES_IMAGE'],
        'ai-gateway': os.environ['DEOS_RELEASE_SERVICES_IMAGE'],
        'qiyao-worker': os.environ['DEOS_RELEASE_SERVICES_IMAGE'],
        'web': os.environ['DEOS_RELEASE_WEB_IMAGE'],
    }
    render_worker = (
        (profile == 'xunxing-dialog' and not os.environ.get('TEST_DIALOG_PROFILE_MISSING'))
        or os.environ.get('TEST_DIALOG_WORKER_ALWAYS')
    )
    if render_worker:
        images['cloud-agent-worker'] = os.environ['DEOS_RELEASE_SERVICES_IMAGE']
    if '--images' in args:
        rendered = set(images.values())
        workspace = os.environ.get('DEOS_RELEASE_WORKSPACE_IMAGE', '')
        if workspace:
            rendered.add(workspace)
        print('\\n'.join(sorted(rendered)))
    else:
        services = {name: {'image': image, 'pull_policy': 'never'} for name, image in images.items()}
        if 'control-plane' in services:
            services['control-plane']['environment'] = {
                'DEOS_CLOUD_AGENT_DIALOG_ENABLED': os.environ.get('DEOS_CLOUD_AGENT_DIALOG_ENABLED', 'false'),
                'DEOS_CLOUD_AGENT_ENABLED': os.environ.get('DEOS_CLOUD_AGENT_ENABLED', 'false'),
                'NODE_AGENT_URL': os.environ.get('NODE_AGENT_URL', ''),
            }
        if render_worker:
            services['cloud-agent-worker']['environment'] = {
                'DEOS_CLOUD_AGENT_MODE': os.environ.get('DEOS_DIALOG_WORKER_MODE', 'dialog'),
                'DEOS_CLOUD_AGENT_MODEL_ROUTE': 'official',
                'DEOS_CLOUD_AGENT_MODEL_ID': os.environ.get('DEOS_CLOUD_AGENT_MODEL_ID', ''),
                'DEOS_CLOUD_AGENT_IMAGE': os.environ.get('DEOS_CLOUD_AGENT_IMAGE', ''),
                'DEOS_CLOUD_AGENT_RUNTIME': os.environ.get('DEOS_CLOUD_AGENT_RUNTIME', 'nerdctl'),
                'DEOS_CLOUD_AGENT_SOURCES': os.environ.get('DEOS_CLOUD_AGENT_SOURCES', ''),
                'SCHEDULER_DATABASE_URL': 'postgres://deos:fixture@postgres:5432/deos?sslmode=disable',
                'NODE_AGENT_URL': os.environ.get('NODE_AGENT_URL', ''),
                'INTERNAL_API_TOKEN': 'fixture-internal',
                'AI_GATEWAY_URL': 'http://ai-gateway:8082',
            }
        if os.environ.get('TEST_UNEXPECTED_BUILD'):
            services['web']['build'] = {'context': '.'}
        print(json.dumps({'services': services}))
elif operation == 'ps':
    if 'cloud-agent-worker' in args:
        running = os.environ.get('TEST_DIALOG_WORKER_RUNNING')
        if not running and os.environ.get('TEST_DIALOG_WORKER_STARTS_ON_UP'):
            log_path = os.environ.get('TEST_DOCKER_LOG')
            if log_path and os.path.exists(log_path):
                with open(log_path) as log:
                    running = any('up' in json.loads(line)[1] for line in log)
        if running:
            print('e' * 64)
    else:
        print('d' * 64)
elif operation not in ('up', 'stop'):
    sys.exit(1)
'''


# nerdctl and systemctl log the arguments they receive in the same format as
# the Docker mock so tests can assert the runtime import and service start.
MOCK_LOGGED = '''#!/usr/bin/env python3
import json, os, subprocess, sys

name = os.path.basename(sys.argv[0])
args = sys.argv[1:]
with open(os.environ['TEST_DOCKER_LOG'], 'a') as log:
    head = subprocess.check_output(['git', '-C', os.environ['TEST_CHECKOUT'], 'rev-parse', 'HEAD'], text=True).strip()
    log.write(json.dumps([head, [name] + args]) + '\\n')
sys.exit(0)
'''

# systemctl logs like the other mocks and can fail on a named subcommand so the
# install failure path can be exercised.
MOCK_SYSTEMCTL = '''#!/usr/bin/env python3
import json, os, subprocess, sys

args = sys.argv[1:]
with open(os.environ['TEST_DOCKER_LOG'], 'a') as log:
    head = subprocess.check_output(['git', '-C', os.environ['TEST_CHECKOUT'], 'rev-parse', 'HEAD'], text=True).strip()
    log.write(json.dumps([head, ['systemctl'] + args]) + '\\n')
failure = os.environ.get('TEST_FAIL_SYSTEMCTL', '')
if failure and failure in args:
    sys.stderr.write('systemctl mock failed on ' + failure + '\\n')
    sys.exit(1)
sys.exit(0)
'''


BOTH_WORKER_ENV = {
    'DEOS_DIALOG_WORKER_ENABLED': '1',
    'DEOS_CLOUD_AGENT_ENABLED': 'true',
    'DEOS_DIALOG_WORKER_MODE': 'both',
    'DEOS_CLOUD_AGENT_MODEL_ID': 'qiyao-official-chat',
    'DEOS_CLOUD_AGENT_IMAGE': 'deos/cloud-agent-runner:approved',
    'DEOS_CLOUD_AGENT_SOURCES': json.dumps([
        {'name': 'Approved feed', 'url': 'https://feeds.example.invalid/rss.xml'},
    ]),
    'NODE_AGENT_URL': 'http://10.42.0.8:8083',
}


def git(path, *args):
    return subprocess.check_output(['git', '-C', str(path), *args], stderr=subprocess.PIPE, text=True).strip()


@unittest.skipUnless(os.name == 'posix', 'the production deployer uses Linux utilities')
class ProductionDeployTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.remote = self.root / 'origin'
        self.checkout = self.root / 'source'
        self.state = self.root / 'state'
        self.log = self.root / 'docker.log'
        self.deployer = self.root / 'deos-deploy'

        self.remote.mkdir()
        git(self.remote, 'init', '-q', '-b', 'deploy/production')
        git(self.remote, 'config', 'user.email', 'fixture@example.invalid')
        git(self.remote, 'config', 'user.name', 'Deploy fixture')
        git(self.remote, 'commit', '-q', '--allow-empty', '-m', 'deployed release')
        self.old_sha = git(self.remote, 'rev-parse', 'HEAD')
        git(self.root, 'clone', '-q', str(self.remote), str(self.checkout))
        self.state.mkdir()
        (self.state / 'last-successful-sha').write_text(self.old_sha + '\n')
        cloud = self.remote / 'deploy/cloud'
        cloud.mkdir(parents=True)
        (cloud / 'compose.yaml').write_text('services: {}\n')
        (cloud / 'compose.production.yaml').write_text('services: {}\n')
        git(self.remote, 'add', 'deploy')
        git(self.remote, 'commit', '-q', '-m', 'candidate release')
        self.candidate = git(self.remote, 'rev-parse', 'HEAD')

        cloud_env = self.fixture_file('cloud.env')
        cloud_env.write_text('DEOS_INTERNAL_TOKEN=fixture-internal-token\n')
        self.cloud_env = cloud_env
        deploy_env = self.fixture_file('deploy.env')
        deploy_env.write_text(f'DEOS_GITHUB_REPOSITORY={REPOSITORY}\n'
                              'DEOS_DEPLOY_HEALTH_URL=https://production.example.invalid/readyz\n')
        deploy_key = self.fixture_file('deploy-key')
        known_hosts = self.fixture_file('known-hosts')
        gateway = self.fixture_file('gateway.json')
        (self.root / 'catalog').mkdir()
        self.fixture_file('catalog/catalog.json')
        (self.root / 'registry').mkdir(mode=0o700)
        self.fixture_file('registry/config.json')

        # Relocate the installed script into a temporary filesystem and Git remote.
        code = (CLOUD / 'host/deos-deploy').read_text()
        substitutions = {
            '/opt/deos/source': str(self.checkout),
            '/var/lib/deos-deploy': str(self.state),
            '/etc/deos/cloud.env': str(cloud_env),
            '/etc/deos/deploy.env': str(deploy_env),
            '/etc/deos/github_ed25519': str(deploy_key),
            '/etc/deos/github_known_hosts': str(known_hosts),
            '/etc/deos/gateway.json': str(gateway),
            '/var/lib/deos/catalog': str(self.root / 'catalog'),
            '/etc/deos/registry': str(self.root / 'registry'),
            # The generic paths are added last so the specific files above are
            # already relocated; install stays inside the temporary root.
            '/usr/local/bin': str(self.root / 'usr/local/bin'),
            '/opt/cni/bin': str(self.root / 'opt/cni/bin'),
            '/etc/cni': str(self.root / 'etc/cni'),
            '/etc/systemd/system': str(self.root / 'etc/systemd/system'),
            '/var/lib/deos/node': str(self.root / 'var/lib/deos/node'),
            '/var/lib/deos/workspaces': str(self.root / 'var/lib/deos/workspaces'),
            '/etc/deos': str(self.root / 'etc/deos'),
            'remote="ssh://git@$endpoint/$DEOS_GITHUB_REPOSITORY.git"': f'remote={shlex.quote(str(self.remote))}',
            '[[ $EUID == 0 ]]': f'[[ $EUID == {os.geteuid()} ]]',
            '== 0:600': f'== {os.geteuid()}:600',
            '== 0:700': f'== {os.geteuid()}:700',
        }
        for source, replacement in substitutions.items():
            code = code.replace(source, replacement)
        self.deployer.write_text(code)
        self.deployer.chmod(0o700)

        bin_path = self.root / 'bin'
        bin_path.mkdir()
        for name, code in {
            'docker': MOCK_DOCKER,
            'nerdctl': MOCK_LOGGED,
            'systemctl': MOCK_SYSTEMCTL,
            'hostname': '#!/bin/sh\nprintf \'%s\\n\' "${TEST_HOSTNAME:-deos-node-1}"\n',
            'curl': ('#!/bin/sh\n'
                     'if [ -n "${TEST_CURL_LOG:-}" ]; then\n'
                     '  printf \'%s\\n\' "$*" >>"$TEST_CURL_LOG"\n'
                     'fi\n'
                     'if [ -n "${TEST_HEALTH_FAIL:-}" ]; then\n'
                     '  printf \'{"status":"starting"}\\n503\'\n'
                     '  exit 1\n'
                     'else\n'
                     '  printf \'{"status":"ready"}\\n200\'\n'
                     'fi\n'),
            # The deployer retries readiness with sleep 5; keep failed probes
            # fast in the test harness.
            'sleep': '#!/bin/sh\nexit 0\n',
        }.items():
            executable = bin_path / name
            executable.write_text(code)
            executable.chmod(0o700)
        self.env = dict(os.environ, PATH=f'{bin_path}:{os.environ["PATH"]}',
                        DEOS_GITHUB_REPOSITORY=REPOSITORY,
                        DEOS_DEPLOY_HEALTH_URL='https://production.example.invalid/readyz',
                        TEST_DOCKER_LOG=str(self.log), TEST_CHECKOUT=str(self.checkout),
                        TEST_CURL_LOG=str(self.root / 'curl.log'),
                        DEOS_DIALOG_WORKER_MODE='dialog', DEOS_CLOUD_AGENT_ENABLED='false',
                        DEOS_CLOUD_AGENT_DIALOG_ENABLED='false', DEOS_CLOUD_AGENT_MODEL_ID='',
                        DEOS_CLOUD_AGENT_IMAGE='', DEOS_CLOUD_AGENT_SOURCES='')

    def fixture_file(self, filename):
        file = self.root / filename
        file.write_text('fixture only\n')
        file.chmod(0o600)
        return file

    def annotate_release(self, *, sha=None, body=None, target=None, local=False):
        sha = sha or self.candidate
        if body is None:
            body = json.dumps(dict(schema=1, source_sha=sha, platform='linux/amd64', images=IMAGES))
        tag = f'deos-release/{sha}'
        git(self.remote, 'tag', '-a', '--cleanup=verbatim', '-m', body, tag, target or sha)
        if local:
            # A previously applied release already has its approval tag locally.
            git(self.checkout, 'fetch', '-q', str(self.remote),
                f'+refs/tags/{tag}:refs/tags/{tag}')

    def prepare_install_release(self, *, images=None):
        """Approve the checkout HEAD and record it as the successful release."""
        sha = git(self.checkout, 'rev-parse', 'HEAD')
        body = json.dumps(dict(schema=1, source_sha=sha, platform='linux/amd64',
                               images=images or WORKSPACE_IMAGES))
        self.annotate_release(sha=sha, body=body, local=True)
        (self.state / 'last-successful-sha').write_text(sha + '\n')
        return sha

    @property
    def node_env(self):
        return self.root / 'etc/deos/node-agent.env'

    @property
    def node_unit(self):
        return self.root / 'etc/systemd/system/deos-node-agent.service'

    def deploy_newer_release(self):
        """Create and successfully deploy a commit newer than self.candidate."""
        (self.remote / 'newer.txt').write_text('newer release\n')
        git(self.remote, 'add', 'newer.txt')
        git(self.remote, 'commit', '-q', '-m', 'newer release')
        newer = git(self.remote, 'rev-parse', 'HEAD')
        self.annotate_release(sha=newer)
        result = self.deploy()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return newer

    def fetch_production(self):
        git(self.checkout, 'fetch', '-q', str(self.remote),
            '+refs/heads/deploy/production:refs/remotes/origin/deploy/production')

    def deploy(self, *args, **env):
        return subprocess.run([str(self.deployer), *args], env=dict(self.env, **env),
                              capture_output=True, text=True, timeout=25, check=False)

    def commands(self):
        return [tuple(json.loads(line)) for line in self.log.read_text().splitlines()] if self.log.exists() else []

    def curl_calls(self):
        log = self.root / 'curl.log'
        return log.read_text().splitlines() if log.exists() else []

    def assert_untouched(self):
        self.assertEqual(git(self.checkout, 'rev-parse', 'HEAD'), self.old_sha)
        self.assertEqual((self.state / 'last-successful-sha').read_text().strip(), self.old_sha)
        self.assertFalse(any('up' in args for _, args in self.commands()))

    def test_missing_approval_tag_does_not_touch_live_services(self):
        result = self.deploy()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('approval tag', result.stderr)
        self.assertEqual(self.commands(), [])
        self.assert_untouched()

    def test_incorrect_approval_target_does_not_pull_images(self):
        self.annotate_release(target=self.old_sha)
        result = self.deploy()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('approval tag', result.stderr)
        self.assertEqual(self.commands(), [])
        self.assert_untouched()

    def test_manifest_rejects_duplicate_keys(self):
        body = json.dumps(dict(schema=1, source_sha=self.candidate,
                               platform='linux/amd64', images=IMAGES))
        self.annotate_release(body=body[:-1] + ', "schema": 1}')
        result = self.deploy()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('release manifest', result.stderr)
        self.assertEqual(self.commands(), [])
        self.assert_untouched()

    def test_manifest_rejects_mutable_or_substituted_image(self):
        for image in ('ghcr.io/example/deos/web:latest', IMAGES['web'].replace('/web@', '/other@')):
            with self.subTest(image=image):
                self.annotate_release(body=json.dumps(dict(schema=1, source_sha=self.candidate,
                    platform='linux/amd64', images=dict(IMAGES, web=image))))
                result = self.deploy()
                git(self.remote, 'tag', '-d', f'deos-release/{self.candidate}')
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('release manifest', result.stderr)
                self.assertEqual(self.commands(), [])
                self.assert_untouched()

    def test_old_three_image_manifest_still_deploys(self):
        self.annotate_release()
        result = self.deploy()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual((self.state / 'last-successful-sha').read_text().strip(), self.candidate)
        ops = self.deploy('compose', 'config', '--images')
        self.assertEqual(ops.returncode, 0, ops.stdout + ops.stderr)
        self.assertEqual(set(ops.stdout.split()), set(IMAGES.values()))

    def test_four_image_manifest_exports_workspace_image(self):
        self.annotate_release(body=json.dumps(dict(schema=1, source_sha=self.candidate,
            platform='linux/amd64', images=WORKSPACE_IMAGES)))
        result = self.deploy()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual((self.state / 'last-successful-sha').read_text().strip(), self.candidate)
        # The mock renders the workspace digest only from DEOS_RELEASE_WORKSPACE_IMAGE,
        # so this proves the optional entry is exported for the installer rather
        # than merely tolerated by the manifest validator.
        ops = self.deploy('compose', 'config', '--images')
        self.assertEqual(ops.returncode, 0, ops.stdout + ops.stderr)
        self.assertEqual(set(ops.stdout.split()), set(WORKSPACE_IMAGES.values()))
        self.assertIn(WORKSPACE_IMAGES['workspace'], ops.stdout.split())

    def test_manifest_rejects_workspace_image_from_another_repository(self):
        self.annotate_release(body=json.dumps(dict(schema=1, source_sha=self.candidate,
            platform='linux/amd64',
            images=dict(WORKSPACE_IMAGES, workspace='ghcr.io/example/other/services@sha256:' + 'a' * 64))))
        result = self.deploy()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('release manifest', result.stderr)
        self.assertEqual(self.commands(), [])
        self.assert_untouched()

    def test_manifest_rejects_workspace_image_in_its_own_package(self):
        self.annotate_release(body=json.dumps(dict(schema=1, source_sha=self.candidate,
            platform='linux/amd64',
            images=dict(WORKSPACE_IMAGES, workspace='ghcr.io/example/deos/workspace@sha256:' + 'a' * 64))))
        result = self.deploy()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('release manifest', result.stderr)
        self.assertEqual(self.commands(), [])
        self.assert_untouched()

    def test_manifest_rejects_partial_workspace_entry(self):
        self.annotate_release(body=json.dumps(dict(schema=1, source_sha=self.candidate,
            platform='linux/amd64',
            images=dict(WORKSPACE_IMAGES, workspace='ghcr.io/example/deos/services@sha256:' + 'a' * 63))))
        result = self.deploy()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('release manifest', result.stderr)
        self.assertEqual(self.commands(), [])
        self.assert_untouched()

    def test_unexpected_compose_build_is_a_preflight_failure(self):
        self.annotate_release()
        result = self.deploy(TEST_UNEXPECTED_BUILD='1')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('production Compose', result.stderr)
        self.assertFalse(any(args[0] == 'pull' for _, args in self.commands()))
        self.assert_untouched()

    def test_failed_pull_never_switches_checkout_or_services(self):
        self.annotate_release()
        result = self.deploy(TEST_FAIL_PULL='/web@')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('pull', result.stderr)
        self.assert_untouched()

    def test_retry_refuses_a_replaced_tag_for_same_source_commit(self):
        self.annotate_release()
        first = self.deploy(TEST_FAIL_PULL='/web@')
        self.assertIn('pull', first.stderr)
        first_calls = self.commands()
        git(self.remote, 'tag', '-d', f'deos-release/{self.candidate}')
        body = dict(schema=1, source_sha=self.candidate, platform='linux/amd64',
                    images=dict(IMAGES, web=IMAGES['web'].replace('c' * 64, 'f' * 64)))
        self.annotate_release(body=json.dumps(body))
        retry = self.deploy()
        self.assertNotEqual(retry.returncode, 0)
        self.assertIn('approval tag', retry.stderr)
        self.assertIn('changed', retry.stderr)
        self.assertEqual(self.commands(), first_calls)
        self.assert_untouched()

    def test_retry_accepts_same_tag_after_transient_pull_failure(self):
        self.annotate_release()
        failed = self.deploy(TEST_FAIL_PULL='/web@')
        self.assertIn('pull', failed.stderr)
        self.assert_untouched()
        retry = self.deploy()
        self.assertEqual(retry.returncode, 0, retry.stdout + retry.stderr)
        self.assertEqual((self.state / 'last-successful-sha').read_text().strip(), self.candidate)

    def test_pulls_all_approved_images_before_starting_migration_and_services(self):
        self.annotate_release()
        result = self.deploy()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        commands = self.commands()
        pulls = [(head, args) for head, args in commands if args[0] == 'pull']
        self.assertEqual(pulls, [(self.old_sha, ['pull', '--platform', 'linux/amd64', image])
                                 for image in IMAGES.values()])
        (start_index, (start_sha, start)), = [(index, entry) for index, entry in enumerate(commands)
                                              if 'up' in entry[1]]
        self.assertEqual(start_sha, self.candidate)
        self.assertEqual(start[start.index('up'):],
                         ['up', '-d', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '180'])
        self.assertLess(max(commands.index(pull) for pull in pulls), start_index)
        self.assertFalse(any('build' in args for _, args in commands))
        self.assertEqual((self.state / 'last-successful-sha').read_text().strip(), self.candidate)
        self.assertIn('migration completed successfully', result.stdout)
        ops = self.deploy('compose', 'config', '--images')
        self.assertEqual(ops.returncode, 0, ops.stdout + ops.stderr)
        self.assertEqual(set(ops.stdout.split()), set(IMAGES.values()))

    def test_unconfigured_workspace_runtime_warns_after_deploy(self):
        self.annotate_release()
        result = self.deploy(NODE_AGENT_URL='')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('deos-deploy: workspace runtime is not configured; personal workspaces stay disabled',
                      result.stderr.splitlines())

    def test_configured_workspace_runtime_does_not_warn(self):
        self.annotate_release()
        result = self.deploy(NODE_AGENT_URL='http://10.42.0.8:8083')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn('workspace runtime is not configured', result.stderr)

    def test_dialog_worker_enabled_requires_and_waits_for_healthy_worker(self):
        self.annotate_release()
        result = self.deploy(DEOS_DIALOG_WORKER_ENABLED='1', TEST_DIALOG_WORKER_RUNNING='1',
                             DEOS_CLOUD_AGENT_DIALOG_ENABLED='true')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        commands = self.commands()
        profile_calls = [args for _, args in commands if '--profile' in args]
        self.assertTrue(profile_calls)
        for args in profile_calls:
            index = args.index('--profile')
            self.assertEqual(args[index:index + 2], ['--profile', 'xunxing-dialog'])
        self.assertTrue(any(args[0] == 'inspect' and any('Health' in arg for arg in args)
                            for _, args in commands))
        self.assertFalse(any('--remove-orphans' in args for _, args in commands))
        self.assertEqual(set(self.deploy('compose', 'config', '--images',
                                        DEOS_DIALOG_WORKER_ENABLED='1',
                                        DEOS_CLOUD_AGENT_DIALOG_ENABLED='true').stdout.split()),
                         set(IMAGES.values()))
        self.assertEqual((self.state / 'last-successful-sha').read_text().strip(), self.candidate)

    def test_dialog_worker_enabled_without_rendered_worker_fails_closed(self):
        self.annotate_release()
        result = self.deploy(DEOS_DIALOG_WORKER_ENABLED='1', TEST_DIALOG_PROFILE_MISSING='1')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('cloud-agent-worker', result.stderr)
        self.assertFalse(any(args[0] == 'pull' for _, args in self.commands()))
        self.assert_untouched()

    def test_dialog_worker_disabled_rejects_unexpected_rendered_worker(self):
        self.annotate_release()
        result = self.deploy(TEST_DIALOG_WORKER_ALWAYS='1')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('cloud-agent-worker', result.stderr)
        self.assertFalse(any(args[0] == 'pull' for _, args in self.commands()))
        self.assert_untouched()

    def test_dialog_worker_opt_out_stops_only_the_named_service(self):
        self.annotate_release()
        result = self.deploy(TEST_DIALOG_WORKER_RUNNING='1')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        commands = self.commands()
        stops = [args for _, args in commands if 'stop' in args]
        self.assertEqual(len(stops), 1)
        self.assertEqual(stops[0][stops[0].index('stop'):], ['stop', 'cloud-agent-worker'])
        for _, args in commands:
            self.assertNotIn('--remove-orphans', args)
        self.assertFalse(any('--profile' in args for _, args in commands if 'up' in args))
        self.assertEqual((self.state / 'last-successful-sha').read_text().strip(), self.candidate)

    def test_same_sha_enabled_worker_must_be_healthy_before_accepting(self):
        self.annotate_release(local=True)
        (self.state / 'last-successful-sha').write_text(self.candidate + '\n')
        result = self.deploy(DEOS_DIALOG_WORKER_ENABLED='1', TEST_DIALOG_WORKER_STARTS_ON_UP='1',
                             DEOS_CLOUD_AGENT_DIALOG_ENABLED='true')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(any('up' in args for _, args in self.commands()))

    def test_same_sha_enabled_healthy_worker_shortcuts(self):
        self.annotate_release(local=True)
        (self.state / 'last-successful-sha').write_text(self.candidate + '\n')
        result = self.deploy(DEOS_DIALOG_WORKER_ENABLED='1', TEST_DIALOG_WORKER_RUNNING='1',
                             DEOS_CLOUD_AGENT_DIALOG_ENABLED='true')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('already healthy', result.stdout)
        commands = self.commands()
        self.assertTrue(any('config' in args for _, args in commands))
        self.assertFalse(any(args[0] == 'pull' for _, args in commands))
        self.assertFalse(any('up' in args for _, args in commands))

    def test_same_sha_opt_out_stops_only_worker(self):
        self.annotate_release()
        (self.state / 'last-successful-sha').write_text(self.candidate + '\n')
        result = self.deploy(TEST_DIALOG_WORKER_RUNNING='1')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        commands = self.commands()
        stops = [args for _, args in commands if 'stop' in args]
        self.assertEqual(len(stops), 1)
        self.assertEqual(stops[0][stops[0].index('stop'):], ['stop', 'cloud-agent-worker'])
        self.assertFalse(any('up' in args for _, args in commands))

    def test_invalid_dialog_worker_switch_is_a_preflight_failure(self):
        self.annotate_release()
        result = self.deploy(DEOS_DIALOG_WORKER_ENABLED='true')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('DEOS_DIALOG_WORKER_ENABLED', result.stderr)
        self.assertEqual(self.commands(), [])
        self.assert_untouched()

    def test_enabled_worker_requires_matching_control_plane_dialog_switch(self):
        self.annotate_release()
        result = self.deploy(DEOS_DIALOG_WORKER_ENABLED='1', TEST_DIALOG_WORKER_RUNNING='1')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('DEOS_CLOUD_AGENT_DIALOG_ENABLED', result.stderr)
        self.assertFalse(any(args[0] == 'pull' for _, args in self.commands()))
        self.assert_untouched()

    def test_both_mode_with_valid_settings_is_rejected_before_pull(self):
        self.annotate_release()
        result = self.deploy(**dict(BOTH_WORKER_ENV, DEOS_CLOUD_AGENT_DIALOG_ENABLED='true'))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('DEOS_DIALOG_WORKER_MODE=both', result.stderr)
        self.assertIn('separately managed private node-host worker', result.stderr)
        self.assertNotIn('10.42.0.8', result.stderr)
        self.assertFalse(any(args[0] == 'pull' for _, args in self.commands()))
        self.assert_untouched()

    def test_unknown_worker_mode_is_rejected_before_pull(self):
        self.annotate_release()
        result = self.deploy(DEOS_DIALOG_WORKER_ENABLED='1', DEOS_DIALOG_WORKER_MODE='full',
                             DEOS_CLOUD_AGENT_DIALOG_ENABLED='true')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('DEOS_DIALOG_WORKER_MODE=dialog', result.stderr)
        self.assertNotIn('full', result.stderr)
        self.assertFalse(any(args[0] == 'pull' for _, args in self.commands()))
        self.assert_untouched()

    def test_plain_dialog_mode_still_starts_the_worker(self):
        self.annotate_release()
        result = self.deploy(DEOS_DIALOG_WORKER_ENABLED='1', DEOS_DIALOG_WORKER_MODE='dialog',
                             DEOS_CLOUD_AGENT_DIALOG_ENABLED='true', TEST_DIALOG_WORKER_RUNNING='1')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(any('--profile' in args for _, args in self.commands()))
        self.assertTrue(any('up' in args for _, args in self.commands()))
        self.assertEqual((self.state / 'last-successful-sha').read_text().strip(), self.candidate)

    def test_same_sha_both_mode_is_rejected_before_the_healthy_shortcut(self):
        self.annotate_release(local=True)
        (self.state / 'last-successful-sha').write_text(self.candidate + '\n')
        result = self.deploy(**dict(BOTH_WORKER_ENV, TEST_DIALOG_WORKER_RUNNING='1',
                                    DEOS_CLOUD_AGENT_DIALOG_ENABLED='true'))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('separately managed private node-host worker', result.stderr)
        commands = self.commands()
        self.assertTrue(any('config' in args for _, args in commands))
        self.assertFalse(any('up' in args for _, args in commands))
        self.assertFalse(any('stop' in args for _, args in commands))
        self.assertEqual((self.state / 'last-successful-sha').read_text().strip(), self.candidate)

    def test_same_sha_explicit_apply_both_mode_is_rejected_before_start(self):
        self.annotate_release()
        applied = self.deploy(DEOS_DIALOG_WORKER_ENABLED='1', DEOS_DIALOG_WORKER_MODE='dialog',
                              DEOS_CLOUD_AGENT_DIALOG_ENABLED='true', TEST_DIALOG_WORKER_RUNNING='1')
        self.assertEqual(applied.returncode, 0, applied.stdout + applied.stderr)
        before = len(self.commands())
        reapply = self.deploy('compose', 'up', '-d', '--no-deps', 'cloud-agent-worker',
                              **dict(BOTH_WORKER_ENV, TEST_DIALOG_WORKER_RUNNING='1',
                                     DEOS_CLOUD_AGENT_DIALOG_ENABLED='true'))
        self.assertNotEqual(reapply.returncode, 0)
        self.assertIn('separately managed private node-host worker', reapply.stderr)
        rejected = self.commands()[before:]
        self.assertTrue(any('config' in args for _, args in rejected))
        self.assertFalse(any('up' in args for _, args in rejected))
        allowed = self.deploy('compose', 'up', '-d', '--no-deps', 'cloud-agent-worker',
                              DEOS_DIALOG_WORKER_ENABLED='1', DEOS_DIALOG_WORKER_MODE='dialog',
                              DEOS_CLOUD_AGENT_DIALOG_ENABLED='true')
        self.assertEqual(allowed.returncode, 0, allowed.stdout + allowed.stderr)
        self.assertTrue(any('up' in args for _, args in self.commands()[before:]))

    def test_disabled_worker_rejects_dialog_switch_without_legacy_external_worker(self):
        self.annotate_release()
        result = self.deploy(DEOS_CLOUD_AGENT_DIALOG_ENABLED='true', TEST_DIALOG_WORKER_RUNNING='1')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('DEOS_CLOUD_AGENT_DIALOG_ENABLED', result.stderr)
        self.assertFalse(any('stop' in args for _, args in self.commands()))
        self.assert_untouched()

    def test_legacy_control_plane_switch_permits_external_dialog_worker(self):
        self.annotate_release()
        result = self.deploy(DEOS_CLOUD_AGENT_ENABLED='true', DEOS_CLOUD_AGENT_DIALOG_ENABLED='true')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        commands = self.commands()
        self.assertTrue(any('up' in args for _, args in commands))
        self.assertFalse(any('--profile' in args for _, args in commands if 'up' in args))

    def test_migration_failure_keeps_previous_success_and_blocks_unsafe_ops(self):
        self.annotate_release()
        result = self.deploy(TEST_MIGRATION_STATE='exited 3')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('migration', result.stderr)
        self.assertEqual((self.state / 'last-successful-sha').read_text().strip(), self.old_sha)
        self.assertNotEqual(self.deploy('compose', 'config', '--images').returncode, 0)

    # --- workspace node install ------------------------------------------

    def install(self, *args, **env):
        return self.deploy('workspace-node', 'install', *args, **env)

    def test_workspace_node_install_requires_workspace_image(self):
        self.prepare_install_release(images=IMAGES)
        result = self.install('--bind', '10.42.0.8:8083')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('workspace image', result.stderr)
        self.assertFalse(any(args[0] == 'create' for _, args in self.commands()))

    def test_workspace_node_install_extracts_and_imports(self):
        self.prepare_install_release()
        result = self.install('--bind', '10.42.0.8:8083', '--node-id', 'deos-node-1')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        commands = [args for _, args in self.commands()]
        self.assertEqual(len([args for args in commands if args[0] == 'create']), 1)
        self.assertEqual(len([args for args in commands if args[0] == 'cp']), 3)
        saves = [args for args in commands if args[0] == 'save']
        self.assertEqual(len(saves), 1)
        self.assertIn('-o', saves[0])
        self.assertEqual(saves[0][-1], 'deos/linux-workspace:local')
        self.assertEqual([args for args in commands if args[0] == 'tag'],
                         [['tag', WORKSPACE_IMAGES['workspace'], 'deos/linux-workspace:local']])
        loads = [args for args in commands if args[0] == 'nerdctl' and 'load' in args]
        self.assertEqual(len(loads), 1)
        self.assertIn('-i', loads[0])
        self.assertTrue(any(args[0] == 'nerdctl' and 'image' in args and 'inspect' in args
                            and args[-1] == 'deos/linux-workspace:local' for args in commands))
        for relative in ('usr/local/bin/nerdctl', 'usr/local/bin/deos-node-agent',
                         'opt/cni/bin/bridge', 'etc/deos/node-agent.env',
                         'etc/systemd/system/deos-node-agent.service'):
            self.assertTrue((self.root / relative).exists(), relative)
        # LICENSE/README ship beside the plugins but are not installed.
        self.assertFalse((self.root / 'opt/cni/bin/LICENSE').exists())
        self.assertFalse((self.root / 'opt/cni/bin/README.md').exists())
        self.assertEqual((self.root / 'usr/local/bin/nerdctl').stat().st_mode & 0o777, 0o755)
        self.assertEqual(self.node_env.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.node_unit.stat().st_mode & 0o777, 0o644)
        environment = self.node_env.read_text()
        self.assertIn('NODE_AGENT_HTTP_ADDR=10.42.0.8:8083', environment)
        self.assertIn('NODE_ID=deos-node-1', environment)
        self.assertIn('INTERNAL_API_TOKEN=fixture-internal-token', environment)
        self.assertNotIn('fixture-internal-token', result.stdout + result.stderr)
        # restart, not enable --now, replaces a running agent after an upgrade.
        self.assertEqual([args for args in commands if args[0] == 'systemctl'],
                         [['systemctl', 'daemon-reload'],
                          ['systemctl', 'enable', 'deos-node-agent'],
                          ['systemctl', 'restart', 'deos-node-agent']])
        self.assertIn('--noproxy *', self.curl_calls()[-1])
        self.assertIn('http://10.42.0.8:8083/readyz', self.curl_calls()[-1])

    def test_workspace_node_install_derives_bind_and_hostname(self):
        self.prepare_install_release()
        result = self.install(TEST_HOSTNAME='derived-node')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        environment = self.node_env.read_text()
        self.assertIn('NODE_AGENT_HTTP_ADDR=10.42.0.8:8083', environment)
        self.assertIn('NODE_ID=derived-node', environment)
        self.assertTrue(any(args[0] == 'network' and 'inspect' in args
                            for _, args in self.commands()))

    def test_workspace_node_install_rejects_wildcard_bind(self):
        self.prepare_install_release()
        for bind in ('0.0.0.0:8083', '[::]:8083', 'localhost:8083', '10.42.0.8:70000',
                     '127.0.0.1:8083', '[::1]:8083', '169.254.1.1:8083',
                     '[fe80::1]:8083', '224.0.0.1:8083', '[ff02::1]:8083'):
            with self.subTest(bind=bind):
                result = self.install('--bind', bind, '--node-id', 'deos-node-1')
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('bind address', result.stderr)
                self.assertFalse(self.node_env.exists())

    def test_workspace_node_install_carries_split_node_agent_token(self):
        self.prepare_install_release()
        self.cloud_env.write_text('DEOS_INTERNAL_TOKEN=fixture-internal-token\n'
                                  'NODE_AGENT_TOKEN=fixture-node-token\n'
                                  'DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS=1\n')
        result = self.install('--bind', '10.42.0.8:8083', '--node-id', 'deos-node-1')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        environment = self.node_env.read_text()
        self.assertIn('INTERNAL_API_TOKEN=fixture-internal-token', environment)
        self.assertIn('NODE_AGENT_TOKEN=fixture-node-token', environment)
        self.assertIn('DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS=1', environment)
        self.assertNotIn('fixture-node-token', result.stdout + result.stderr)

    def test_workspace_node_install_requires_split_token_before_any_write(self):
        self.prepare_install_release()
        self.cloud_env.write_text('DEOS_INTERNAL_TOKEN=fixture-internal-token\n'
                                  'DEOS_REQUIRE_SPLIT_INTERNAL_TOKENS=1\n')
        result = self.install('--bind', '10.42.0.8:8083', '--node-id', 'deos-node-1')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('NODE_AGENT_TOKEN', result.stderr)
        # The check happens before extraction, so no Docker work and no config.
        self.assertEqual(self.commands(), [])
        self.assertFalse(self.node_env.exists())
        self.assertFalse(self.node_unit.exists())

    def test_workspace_node_install_kept_env_token_mismatch_dies(self):
        self.prepare_install_release()
        first = self.install('--bind', '10.42.0.8:8083', '--node-id', 'deos-node-1')
        self.assertEqual(first.returncode, 0, first.stdout + first.stderr)
        environment = self.node_env.read_text()
        self.cloud_env.write_text('DEOS_INTERNAL_TOKEN=rotated-internal-token\n')
        result = self.install()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('different node-agent token', result.stderr)
        self.assertIn('--force', result.stderr)
        # Neither the stale nor the expected token is printed.
        self.assertNotIn('fixture-internal-token', result.stdout + result.stderr)
        self.assertNotIn('rotated-internal-token', result.stdout + result.stderr)
        self.assertEqual(self.node_env.read_text(), environment)

    def test_workspace_node_install_rejects_unsafe_internal_token(self):
        self.prepare_install_release()
        self.cloud_env.write_text('DEOS_INTERNAL_TOKEN=bad"token\n')
        result = self.install('--bind', '10.42.0.8:8083', '--node-id', 'deos-node-1')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('DEOS_INTERNAL_TOKEN', result.stderr)
        self.assertFalse(self.node_env.exists())
        self.assertNotIn('bad"token', result.stdout + result.stderr)

    def test_workspace_node_install_rejects_a_flag_as_option_value(self):
        self.prepare_install_release()
        result = self.install('--bind', '--force')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('usage:', result.stderr)

    def test_workspace_node_install_is_idempotent(self):
        self.prepare_install_release()
        first = self.install('--bind', '10.42.0.8:8083', '--node-id', 'deos-node-1')
        self.assertEqual(first.returncode, 0, first.stdout + first.stderr)
        environment = self.node_env.read_text()
        unit = self.node_unit.read_text()
        before = len(self.commands())
        second = self.install('--bind', '10.9.9.9:8083', '--node-id', 'other-node')
        self.assertEqual(second.returncode, 0, second.stdout + second.stderr)
        # The kept environment supplies the bind, so no network inspect is needed.
        self.assertFalse(any(args[0] == 'network' for _, args in self.commands()[before:]))
        self.assertEqual(self.node_env.read_text(), environment)
        self.assertEqual(self.node_unit.read_text(), unit)
        self.assertIn('NODE_ID=deos-node-1', environment)
        self.assertIn('NODE_AGENT_HTTP_ADDR=10.42.0.8:8083', environment)
        # The existing environment file supplies the effective values for the
        # readiness check and the apply upsert.
        self.assertIn('10.42.0.8:8083', second.stdout)
        self.assertNotIn('10.9.9.9', second.stdout)
        self.assertIn('http://10.42.0.8:8083/readyz', self.curl_calls()[-1])
        self.assertNotIn('10.9.9.9', self.curl_calls()[-1])
        applied = self.install('--apply', '--bind', '10.9.9.9:8083', '--node-id', 'other-node')
        self.assertEqual(applied.returncode, 0, applied.stdout + applied.stderr)
        self.assertIn('NODE_AGENT_URL=http://10.42.0.8:8083', self.cloud_env.read_text())
        time.sleep(1.1)  # the backup name is timestamped to the second
        reapplied = self.install('--apply', '--bind', '10.9.9.9:8083', '--node-id', 'other-node')
        self.assertEqual(reapplied.returncode, 0, reapplied.stdout + reapplied.stderr)
        cloud = self.cloud_env.read_text()
        self.assertEqual(cloud.count('NODE_AGENT_URL='), 1)
        self.assertIn('NODE_AGENT_URL=http://10.42.0.8:8083', cloud)
        self.assertEqual(cloud.count('WORKSPACE_NODE_ID='), 1)
        self.assertIn('WORKSPACE_NODE_ID=deos-node-1', cloud)

    def test_workspace_node_install_failure_leaves_no_config(self):
        self.prepare_install_release()
        result = self.install('--bind', '10.42.0.8:8083', TEST_FAIL_CP='node-agent')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('usage:', result.stderr)
        self.assertTrue(any(args[0] == 'cp' for _, args in self.commands()))
        self.assertFalse(self.node_env.exists())
        self.assertFalse(self.node_unit.exists())
        # The EXIT trap removes the extraction container and staging directory.
        self.assertTrue(any(args[0] == 'rm' and args[1:3] == ['-f', '--']
                            for _, args in self.commands()))
        self.assertEqual(list(self.state.glob('workspace-node.*')), [])

    def test_workspace_node_install_failure_after_config_reports_systemctl_error(self):
        self.prepare_install_release()
        result = self.install('--bind', '10.42.0.8:8083', '--node-id', 'deos-node-1',
                              TEST_FAIL_SYSTEMCTL='restart')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('deos-node-agent', result.stderr)
        self.assertTrue(self.node_env.exists())
        self.assertTrue(self.node_unit.exists())
        self.assertEqual(list(self.state.glob('workspace-node.*')), [])

    def test_workspace_node_install_apply_aborts_when_node_unhealthy(self):
        self.prepare_install_release()
        before = self.cloud_env.read_text()
        result = self.install('--apply', '--bind', '10.42.0.8:8083', '--node-id', 'deos-node-1',
                              TEST_HEALTH_FAIL='1')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('usage:', result.stderr)
        self.assertIn('ready', result.stderr)
        # Readiness is retried rather than probed once.
        self.assertEqual(len(self.curl_calls()), 12)
        self.assertTrue(self.node_env.exists())
        self.assertEqual(self.cloud_env.read_text(), before)
        self.assertFalse(any('up' in args for _, args in self.commands()))

    def test_workspace_node_install_apply_updates_env_and_restarts_control_plane(self):
        self.prepare_install_release()
        result = self.install('--apply', '--bind', '10.42.0.8:8083', '--node-id', 'deos-node-1')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        environment = self.cloud_env.read_text()
        self.assertIn('NODE_AGENT_URL=http://10.42.0.8:8083', environment)
        self.assertIn('WORKSPACE_NODE_ID=deos-node-1', environment)
        self.assertIn('WORKSPACE_IMAGE=deos/linux-workspace:local', environment)
        self.assertIn('DEOS_INTERNAL_TOKEN=fixture-internal-token', environment)
        backups = list(self.cloud_env.parent.glob(self.cloud_env.name + '.bak.*'))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].stat().st_mode & 0o777, 0o600)
        ups = [args for _, args in self.commands() if 'up' in args]
        self.assertEqual(len(ups), 1)
        self.assertEqual(ups[0][ups[0].index('up'):],
                         ['up', '-d', '--no-deps', 'control-plane'])

    def test_workspace_node_install_apply_restarts_enabled_dialog_worker(self):
        self.prepare_install_release()
        result = self.install('--apply', '--bind', '10.42.0.8:8083', '--node-id', 'deos-node-1',
                              DEOS_DIALOG_WORKER_ENABLED='1',
                              DEOS_CLOUD_AGENT_DIALOG_ENABLED='true')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        ups = [args for _, args in self.commands() if 'up' in args]
        self.assertEqual([args[args.index('up'):] for args in ups],
                         [['up', '-d', '--no-deps', 'control-plane'],
                          ['up', '-d', '--no-deps', 'cloud-agent-worker']])
        worker = [args for args in ups if 'cloud-agent-worker' in args][0]
        self.assertIn('--profile', worker)
        self.assertIn('xunxing-dialog', worker)
        # The production overlay pins the approved image; dropping it would
        # leave the worker on the local tag and fail after cloud.env changed.
        files = [worker[index + 1] for index, arg in enumerate(worker) if arg == '-f']
        self.assertTrue(any(path.endswith('compose.production.yaml') for path in files), files)

    # --- rollback -------------------------------------------------------

    def rollback(self, sha, **env):
        env.setdefault('DEOS_DEPLOY_ROLLBACK_CONFIRM', sha)
        return self.deploy('rollback', sha, **env)

    def invalid_manifest(self):
        return json.dumps(dict(schema=1, source_sha=self.candidate, platform='linux/amd64',
                               images=dict(IMAGES, web='ghcr.io/example/deos/web:latest')))

    def test_rollback_requires_confirmation_before_any_change(self):
        (self.state / 'last-successful-sha').write_text(self.candidate + '\n')
        result = self.deploy('rollback', self.old_sha)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('DEOS_DEPLOY_ROLLBACK_CONFIRM', result.stderr)
        self.assertEqual(self.commands(), [])
        self.assertEqual((self.state / 'last-successful-sha').read_text().strip(), self.candidate)
        self.assertEqual(git(self.checkout, 'rev-parse', 'HEAD'), self.old_sha)
        self.assertFalse((self.state / 'rollback-hold').exists())

    def test_rollback_rejects_mismatched_confirmation(self):
        (self.state / 'last-successful-sha').write_text(self.candidate + '\n')
        result = self.deploy('rollback', self.old_sha, DEOS_DEPLOY_ROLLBACK_CONFIRM='0' * 40)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('DEOS_DEPLOY_ROLLBACK_CONFIRM', result.stderr)
        self.assertEqual(self.commands(), [])
        self.assertFalse((self.state / 'rollback-hold').exists())

    def test_rollback_requires_a_full_sha(self):
        (self.state / 'last-successful-sha').write_text(self.candidate + '\n')
        short = self.old_sha[:12]
        result = self.deploy('rollback', short, DEOS_DEPLOY_ROLLBACK_CONFIRM=short)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('40-hex', result.stderr)
        self.assertEqual(self.commands(), [])

    def test_rollback_requires_checkout_to_match_recorded_release(self):
        (self.state / 'last-successful-sha').write_text(self.candidate + '\n')
        result = self.rollback(self.old_sha)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('checkout does not match', result.stderr)
        self.assertEqual(self.commands(), [])
        self.assertFalse((self.state / 'rollback-hold').exists())

    def test_rollback_rejects_the_current_release(self):
        newer = self.deploy_newer_release()
        before = len(self.commands())
        result = self.rollback(newer)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('current release', result.stderr)
        self.assertFalse(any(args[0] == 'pull' for _, args in self.commands()[before:]))
        self.assertEqual((self.state / 'last-successful-sha').read_text().strip(), newer)
        self.assertFalse((self.state / 'rollback-hold').exists())

    def test_rollback_rejects_a_forward_target(self):
        newer = self.deploy_newer_release()
        (self.remote / 'future.txt').write_text('future release\n')
        git(self.remote, 'add', 'future.txt')
        git(self.remote, 'commit', '-q', '-m', 'future release')
        future = git(self.remote, 'rev-parse', 'HEAD')
        self.fetch_production()
        before = len(self.commands())
        result = self.rollback(future)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('ancestor', result.stderr)
        self.assertFalse(any(args[0] == 'pull' for _, args in self.commands()[before:]))
        self.assertEqual((self.state / 'last-successful-sha').read_text().strip(), newer)
        self.assertEqual(git(self.checkout, 'rev-parse', 'HEAD'), newer)
        self.assertFalse((self.state / 'rollback-hold').exists())

    def test_rollback_requires_an_approved_release_tag(self):
        newer = self.deploy_newer_release()
        before = len(self.commands())
        result = self.rollback(self.candidate)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('approval tag', result.stderr)
        self.assertFalse(any(args[0] == 'pull' for _, args in self.commands()[before:]))
        self.assertEqual((self.state / 'last-successful-sha').read_text().strip(), newer)
        self.assertFalse((self.state / 'rollback-hold').exists())

    def test_rollback_rejects_an_invalid_release_manifest(self):
        newer = self.deploy_newer_release()
        self.annotate_release(body=self.invalid_manifest())
        before = len(self.commands())
        result = self.rollback(self.candidate)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('release manifest', result.stderr)
        self.assertFalse(any(args[0] == 'pull' for _, args in self.commands()[before:]))
        self.assertEqual((self.state / 'last-successful-sha').read_text().strip(), newer)
        self.assertFalse((self.state / 'rollback-hold').exists())

    def test_rollback_hold_blocks_scheduled_deploy(self):
        (self.state / 'rollback-hold').write_text(self.old_sha + ' 2026-01-01T00:00:00Z\n')
        result = self.deploy()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('rollback-hold', result.stderr)
        self.assertIn('resume', result.stderr)
        self.assertEqual(self.commands(), [])
        self.assertEqual((self.state / 'last-successful-sha').read_text().strip(), self.old_sha)

    def test_resume_requires_confirmation_and_clears_the_hold(self):
        hold = self.state / 'rollback-hold'
        hold.write_text(self.old_sha + ' 2026-01-01T00:00:00Z\n')
        missing = self.deploy('resume')
        self.assertNotEqual(missing.returncode, 0)
        self.assertIn('DEOS_DEPLOY_RESUME_CONFIRM', missing.stderr)
        self.assertTrue(hold.exists())
        wrong = self.deploy('resume', DEOS_DEPLOY_RESUME_CONFIRM='true')
        self.assertNotEqual(wrong.returncode, 0)
        self.assertIn('DEOS_DEPLOY_RESUME_CONFIRM', wrong.stderr)
        self.assertTrue(hold.exists())
        cleared = self.deploy('resume', DEOS_DEPLOY_RESUME_CONFIRM='yes')
        self.assertEqual(cleared.returncode, 0, cleared.stdout + cleared.stderr)
        self.assertIn('resume', cleared.stdout)
        self.assertFalse(hold.exists())

    def test_resume_without_a_hold_is_rejected(self):
        result = self.deploy('resume', DEOS_DEPLOY_RESUME_CONFIRM='yes')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('no rollback hold', result.stderr)

    def test_successful_rollback_switches_records_and_appends_history(self):
        newer = self.deploy_newer_release()
        self.annotate_release(body=json.dumps(dict(schema=1, source_sha=self.candidate,
                                                   platform='linux/amd64', images=ROLLBACK_IMAGES)))
        before = len(self.commands())
        result = self.rollback(self.candidate)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

        self.assertEqual(git(self.checkout, 'rev-parse', 'HEAD'), self.candidate)
        self.assertEqual((self.state / 'last-successful-sha').read_text().strip(), self.candidate)
        hold = self.state / 'rollback-hold'
        self.assertTrue(hold.exists())
        self.assertIn(self.candidate, hold.read_text())

        # The forward-only production branch and accepted ref are not rewound.
        self.assertEqual(git(self.checkout, 'rev-parse', 'refs/deos/accepted'), newer)
        self.assertEqual(git(self.remote, 'rev-parse', 'deploy/production'), newer)

        history = (self.state / 'release-history').read_text().splitlines()
        self.assertEqual([line.split()[1] for line in history], [newer, self.candidate])
        for line in history:
            self.assertRegex(line, r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z [0-9a-f]{40}$')
        self.assertEqual((self.state / 'release-history').stat().st_mode & 0o777, 0o600)

        # Exactly the target manifest was pulled, before the checkout switched.
        rollback_pulls = [entry for entry in self.commands()[before:] if entry[1][0] == 'pull']
        self.assertEqual(rollback_pulls, [(newer, ['pull', '--platform', 'linux/amd64', image])
                                          for image in ROLLBACK_IMAGES.values()])
        self.assertTrue(any('up' in args and head == self.candidate
                            for head, args in self.commands()[before:]))
        ops = self.deploy('compose', 'config', '--images')
        self.assertEqual(ops.returncode, 0, ops.stdout + ops.stderr)
        self.assertEqual(set(ops.stdout.split()), set(ROLLBACK_IMAGES.values()))

    def test_failed_rollback_pull_keeps_success_record_and_hold(self):
        newer = self.deploy_newer_release()
        self.annotate_release(body=json.dumps(dict(schema=1, source_sha=self.candidate,
                                                   platform='linux/amd64', images=ROLLBACK_IMAGES)))
        before = len(self.commands())
        result = self.rollback(self.candidate, TEST_FAIL_PULL='/web@')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('pull', result.stderr)
        self.assertEqual(git(self.checkout, 'rev-parse', 'HEAD'), newer)
        self.assertEqual((self.state / 'last-successful-sha').read_text().strip(), newer)
        self.assertTrue((self.state / 'rollback-hold').exists())
        self.assertFalse(any('up' in args for _, args in self.commands()[before:]))
        self.assertEqual([line.split()[1] for line in
                          (self.state / 'release-history').read_text().splitlines()], [newer])

    def test_failed_rollback_readiness_keeps_success_record_and_hold(self):
        newer = self.deploy_newer_release()
        self.annotate_release(body=json.dumps(dict(schema=1, source_sha=self.candidate,
                                                   platform='linux/amd64', images=ROLLBACK_IMAGES)))
        before = len(self.commands())
        result = self.rollback(self.candidate, TEST_HEALTH_FAIL='1')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('readiness', result.stderr)
        # The code checkout has already switched, but the success record still
        # points at the last verified release and the hold keeps the timer paused.
        self.assertEqual(git(self.checkout, 'rev-parse', 'HEAD'), self.candidate)
        self.assertEqual((self.state / 'last-successful-sha').read_text().strip(), newer)
        self.assertTrue((self.state / 'rollback-hold').exists())
        self.assertTrue(any('up' in args for _, args in self.commands()[before:]))
        self.assertEqual([line.split()[1] for line in
                          (self.state / 'release-history').read_text().splitlines()], [newer])


@unittest.skipUnless(shutil.which('docker'), 'Docker CLI is needed to render the Compose model')
class ProductionComposeTest(unittest.TestCase):
    compose = ['docker', 'compose', '--project-directory', str(CLOUD), '--env-file',
               str(CLOUD / '.env.example'), '-f', str(CLOUD / 'compose.yaml')]

    def fixture(self, **overrides):
        fixture = dict(os.environ, DEOS_DB_PASSWORD='fixture-db', DEOS_APP_PASSWORD='fixture-app',
                       DEOS_JWT_SECRET='fixture-jwt', DEOS_INTERNAL_TOKEN='fixture-internal',
                       QIYAO_WORKER_TOKEN='fixture-worker', DEOS_SITE='production.example.invalid',
                       NODE_AGENT_URL='http://10.42.0.8:8083', WORKSPACE_NODE_ID='deos-node-1',
                       WORKSPACE_IMAGE='deos/linux-workspace:local',
                       WORKSPACE_NETWORK_MODE='isolated', WORKSPACE_EGRESS_ALLOWLIST='',
                       WORKSPACE_WEB_ORIGIN='', PERSONAL_PROGRAM_FRAME_ORIGIN='',
                       DEOS_QIYAO_PROGRAM_IMAGE='',
                       DEOS_PERSONAL_APP_BUILD_ENABLED='',
                       DEOS_DIALOG_WORKER_MODE='dialog', DEOS_CLOUD_AGENT_ENABLED='',
                       DEOS_CLOUD_AGENT_DIALOG_ENABLED='', DEOS_CLOUD_AGENT_MODEL_ID='',
                       DEOS_CLOUD_AGENT_IMAGE='', DEOS_CLOUD_AGENT_SOURCES='',
                       DEOS_CLOUD_AGENT_RUNTIME='nerdctl',
                       COMPOSE_PROFILES='',
                       DEOS_RELEASE_POSTGRES_IMAGE=IMAGES['postgres'],
                       DEOS_RELEASE_SERVICES_IMAGE=IMAGES['services'],
                       DEOS_RELEASE_WEB_IMAGE=IMAGES['web'])
        fixture.update(overrides)
        return fixture

    def render(self, fixture, *overlay, profile=None):
        profile_args = ['--profile', profile] if profile else []
        output = subprocess.check_output([*self.compose, *profile_args, *overlay, 'config', '--format', 'json'],
                                         env=fixture, text=True)
        return json.loads(output)['services']

    def test_overlay_has_only_pinned_production_images_and_preserves_local_builds(self):
        fixture = self.fixture()
        local = self.render(fixture)
        self.assertEqual({name for name, service in local.items() if 'build' in service},
                         {'postgres', 'migrate', 'web'})
        self.assertNotIn('cloud-agent-worker', local)
        production = self.render(fixture, '-f', str(CLOUD / 'compose.production.yaml'))
        self.assertEqual(set(production), set(local))
        self.assertNotIn('cloud-agent-worker', production)
        approved = dict.fromkeys(('migrate', 'control-plane', 'ai-gateway', 'qiyao-worker'), IMAGES['services'])
        approved.update(postgres=IMAGES['postgres'], web=IMAGES['web'])
        for name, service in production.items():
            self.assertEqual(service['image'], approved[name])
            self.assertEqual(service['pull_policy'], 'never')
            self.assertNotIn('build', service)

        dialog_services = self.render(fixture, profile='xunxing-dialog')
        dialog = dialog_services['cloud-agent-worker']
        self.assertEqual(dialog['profiles'], ['xunxing-dialog'])
        self.assertFalse(dialog.get('ports'))
        self.assertFalse(dialog.get('volumes'))
        self.assertNotIn('cap_add', dialog)
        self.assertEqual(dialog.get('cap_drop'), ['ALL'])
        self.assertEqual(dialog.get('security_opt'), ['no-new-privileges:true'])
        self.assertIs(dialog.get('read_only'), True)
        self.assertEqual(dialog.get('tmpfs'), ['/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777'])
        self.assertNotEqual(dialog.get('network_mode'), 'host')
        self.assertNotIn('pid', dialog)
        self.assertNotIn('privileged', dialog)
        self.assertIn('healthcheck', dialog)
        self.assertEqual(dialog['healthcheck']['test'][:2], ['CMD', 'cloud-agent-worker'])
        environment = dialog['environment']
        self.assertEqual(environment['DEOS_CLOUD_AGENT_MODE'], 'dialog')
        # The dialog worker's read-only search still uses the same approved feed
        # list; only the execution runtime settings were removed from the stock
        # profile.
        self.assertIn('DEOS_CLOUD_AGENT_SOURCES', environment)
        # The stock profile is dialog-only; execution-runtime and both-mode
        # model settings belong to the external node-host worker.
        for omitted in ('DEOS_CLOUD_AGENT_MODEL_ROUTE', 'DEOS_CLOUD_AGENT_MODEL_ID',
                        'DEOS_CLOUD_AGENT_IMAGE', 'DEOS_CLOUD_AGENT_RUNTIME',
                        'JWT_SECRET', 'DEOS_DIALOG_ACCOUNT_FILE', 'DEEPSEEK_API_KEY',
                        'DEOS_CLOUD_AGENT_ALLOW_HTTP'):
            self.assertNotIn(omitted, environment)
        self.assertEqual(environment['AI_GATEWAY_URL'], 'http://ai-gateway:8082')

        # The control plane and the dialog worker must resolve the same node.
        control_plane = dialog_services['control-plane']['environment']
        self.assertEqual(environment['NODE_AGENT_URL'], 'http://10.42.0.8:8083')
        self.assertEqual(control_plane['NODE_AGENT_URL'], environment['NODE_AGENT_URL'])
        self.assertEqual(control_plane['WORKSPACE_NODE_ID'], 'deos-node-1')
        self.assertEqual(control_plane['WORKSPACE_IMAGE'], 'deos/linux-workspace:local')
        # The dialog worker reconciles user containers on profile drift, so its
        # workspace image must be the same value as the control plane's.
        self.assertEqual(environment['WORKSPACE_IMAGE'], control_plane['WORKSPACE_IMAGE'])

        # Explicit workspace and personal-program settings reach both services
        # with unchanged defaults when unset.
        self.assertEqual(control_plane['WORKSPACE_NETWORK_MODE'], 'isolated')
        self.assertEqual(control_plane.get('WORKSPACE_EGRESS_ALLOWLIST', ''), '')
        self.assertEqual(control_plane.get('WORKSPACE_WEB_ORIGIN', ''), '')
        self.assertEqual(control_plane.get('PERSONAL_PROGRAM_FRAME_ORIGIN', ''), '')
        self.assertEqual(control_plane.get('DEOS_QIYAO_PROGRAM_IMAGE', ''), '')
        self.assertEqual(environment['WORKSPACE_NETWORK_MODE'], 'isolated')
        self.assertEqual(environment.get('WORKSPACE_EGRESS_ALLOWLIST', ''), '')
        self.assertEqual(environment.get('DEOS_QIYAO_PROGRAM_IMAGE', ''), '')
        self.assertEqual(control_plane['DEOS_PERSONAL_APP_BUILD_ENABLED'], 'false')
        self.assertEqual(environment['DEOS_PERSONAL_APP_BUILD_ENABLED'], 'false')

        dialog_production = self.render(fixture, '-f', str(CLOUD / 'compose.production.yaml'),
                                        profile='xunxing-dialog')['cloud-agent-worker']
        self.assertEqual(dialog_production['image'], IMAGES['services'])
        self.assertEqual(dialog_production['pull_policy'], 'never')
        self.assertNotIn('build', dialog_production)
        self.assertIn('healthcheck', dialog_production)

    def test_optional_profile_has_no_runtime_access_and_preserves_defaults(self):
        fixture = self.fixture()
        default = self.render(fixture)
        self.assertEqual(set(default), {'postgres', 'migrate', 'control-plane',
                                        'ai-gateway', 'qiyao-worker', 'web'})
        services = self.render(fixture, profile='xunxing-dialog')
        worker = services['cloud-agent-worker']
        environment = worker['environment']

        # Defaults remain dialog-only with the existing internal gateway, node,
        # and shared workspace settings.
        self.assertEqual(environment['DEOS_CLOUD_AGENT_MODE'], 'dialog')
        self.assertEqual(environment['AI_GATEWAY_URL'], 'http://ai-gateway:8082')
        self.assertEqual(environment['NODE_AGENT_URL'], 'http://10.42.0.8:8083')
        self.assertEqual(environment['DEOS_PERSONAL_APP_BUILD_ENABLED'], 'false')
        control_plane = services['control-plane']['environment']
        self.assertEqual(control_plane['DEOS_CLOUD_AGENT_ENABLED'], 'false')
        self.assertEqual(environment['DEOS_CLOUD_AGENT_ENABLED'], 'false')
        enabled = self.render(dict(fixture, DEOS_CLOUD_AGENT_ENABLED='true'), profile='xunxing-dialog')
        for target in ('control-plane', 'cloud-agent-worker'):
            self.assertEqual(enabled[target]['environment']['DEOS_CLOUD_AGENT_ENABLED'], 'true')
        self.assertEqual(control_plane['DEOS_CLOUD_AGENT_DIALOG_ENABLED'], 'false')

        # Explicit modes still render so the deployer can reject anything except
        # dialog for this approved stock profile.
        explicit = self.render(dict(fixture, DEOS_DIALOG_WORKER_MODE='both'),
                               profile='xunxing-dialog')['cloud-agent-worker']
        self.assertEqual(explicit['environment']['DEOS_CLOUD_AGENT_MODE'], 'both')

        # Do not grant host runtime access, sockets, namespaces, or privileges.
        self.assertFalse(worker.get('ports'))
        self.assertFalse(worker.get('volumes'))
        self.assertNotIn('cap_add', worker)
        self.assertEqual(worker.get('cap_drop'), ['ALL'])
        self.assertEqual(worker.get('security_opt'), ['no-new-privileges:true'])
        self.assertIs(worker.get('read_only'), True)
        self.assertNotEqual(worker.get('network_mode'), 'host')
        self.assertNotIn('pid', worker)
        self.assertNotIn('privileged', worker)
        self.assertEqual(set(worker.get('networks') or {}), {'backend', 'node'})


class ProductionResponseHeadersTest(unittest.TestCase):
    """Static checks for the Caddy headers applied to every production response."""

    def setUp(self):
        self.routes = (CLOUD / 'routes.caddy').read_text()
        self.lines = self.routes.splitlines()

    def block(self, opener):
        start = self.lines.index(opener)
        return [line.strip() for line in self.lines[start + 1:self.lines.index('}', start)]]

    def csp(self):
        matches = [line.strip() for line in self.lines
                   if line.strip().startswith('Content-Security-Policy ')]
        self.assertEqual(len(matches), 1, 'exactly one CSP header is expected')
        return matches[0][len('Content-Security-Policy'):].strip().strip('"')

    def directives(self):
        return dict(part.strip().split(None, 1) for part in self.csp().split(';') if part.strip())

    def test_csp_is_set_unconditionally(self):
        # The top-level header block applies to every response, including the SPA.
        self.assertTrue(any(line.startswith('Content-Security-Policy ') for line in self.block('header {')))

    def test_csp_pins_required_directives(self):
        directives = self.directives()
        self.assertEqual(directives['default-src'], "'self'")
        self.assertEqual(directives['script-src'], "'self'")
        self.assertEqual(directives['object-src'], "'none'")
        self.assertEqual(directives['base-uri'], "'self'")
        self.assertEqual(directives['frame-ancestors'], "'none'")

    def test_csp_allows_the_application_capabilities(self):
        directives = self.directives()
        self.assertIn("'unsafe-inline'", directives['style-src'])
        self.assertIn('blob:', directives['img-src'])
        self.assertIn('blob:', directives['media-src'])
        self.assertEqual(directives['connect-src'], "'self'")
        self.assertEqual(directives['frame-src'], "'self' https:")
        self.assertIn('blob:', directives['worker-src'])

    def test_csp_forbids_inline_and_dynamic_scripts(self):
        csp = self.csp()
        self.assertNotIn("script-src 'unsafe-inline'", csp)
        self.assertNotIn("script-src 'unsafe-eval'", csp)
        self.assertNotIn('default-src *', csp)
        scripts = self.directives()['script-src']
        self.assertNotIn("'unsafe-inline'", scripts)
        self.assertNotIn("'unsafe-eval'", scripts)

    def test_legacy_frame_denial_is_retained(self):
        self.assertIn('X-Frame-Options DENY', self.block('header {'))

    def test_api_responses_remain_uncacheable(self):
        self.assertIn('@api path /v1/* /healthz /readyz', self.lines)
        block = self.block('handle @api {')
        self.assertIn('header Cache-Control "no-store"', block)
        self.assertIn('reverse_proxy control-plane:8081', block)


if __name__ == '__main__':
    unittest.main()
