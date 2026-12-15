<#
.SYNOPSIS
Run the local Windows Docker Desktop workspace and retain its named volumes.

.DESCRIPTION
Start reuses the selected host images if present. After changing their Dockerfiles,
select unused image tags and a fresh instance to keep previous containers and
volumes available. Start builds missing tags from the checked-out Dockerfiles.

.EXAMPLE
pwsh -File deploy/local/formal-linux.ps1 -Action Start -Instance refresh-1 -WorkspaceImage deos/formal-workspace:refresh-1 -DatabaseImage deos/formal-postgres:refresh-1 -WebPort 16375 -ApiPort 16381 -NodePort 16383 -DatabasePort 16579 -NetworkMode isolated -EgressAllow "172.16.0.0/12:tcp:9090"
#>
param(
    [ValidateSet('Start', 'Status', 'RestartNode', 'Stop')][string]$Action = 'Start',
    [ValidatePattern('^[a-z0-9][a-z0-9-]{0,35}$')][string]$Instance = 'local',
    [ValidateRange(1024, 65535)][int]$WebPort = 15375,
    [ValidateRange(1024, 65535)][int]$ApiPort = 15381,
    [ValidateRange(1024, 65535)][int]$NodePort = 15383,
    [ValidateRange(1024, 65535)][int]$DatabasePort = 15579,
    [ValidateRange(1024, 65535)][int]$GatewayPort = 15382,
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._:/@-]+$')][string]$WorkspaceImage = 'deos/linux-workspace:local',
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._:/@-]+$')][string]$DatabaseImage = 'deos/postgres:16-hardened',
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._:/@-]+$')][string]$ProgramImage,
    [ValidateSet('isolated', 'shared')][string]$NetworkMode = 'isolated',
    [string]$NetworkSubnet,
    [switch]$WorkspaceIdle,
    [string]$EgressAllow = '',
    [string]$ArtifactCacheDirectory,
    [string]$GoModuleCache,
    [switch]$ScheduledBrief,
    [switch]$VideoFixture,
    [switch]$TranscriptionFixture,
    [switch]$WorkspaceStartTrace
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'This launcher requires PowerShell 7 on Windows with Docker Desktop.' }
if (($VideoFixture -or $TranscriptionFixture) -and -not $ScheduledBrief -and $Action -eq 'Start') {
    throw 'The isolated media fixtures require the scheduled-brief gateway.'
}

$dockerExe = (Get-Command docker.exe -CommandType Application | Select-Object -First 1).Source
if ($env:DOCKER_HOST -and -not $env:DOCKER_CONTEXT) {
    $dockerEndpoint = $env:DOCKER_HOST
} else {
    $context = & $dockerExe context show
    if ($LASTEXITCODE -ne 0) { throw 'Could not resolve the selected Docker context.' }
    $dockerEndpoint = & $dockerExe context inspect --format '{{ (index .Endpoints "docker").Host }}' -- $context
    if ($LASTEXITCODE -ne 0) { throw 'Could not inspect the selected Docker context.' }
}
if ($dockerEndpoint -notmatch '^npipe:////\./pipe/[A-Za-z0-9_.-]+$') {
    throw 'Select a local Windows named-pipe Docker context before running this launcher.'
}

$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$runtimeRoot = Join-Path $env:LOCALAPPDATA "DeosFormalRuntime/$Instance"
$artifacts = Join-Path $runtimeRoot 'artifacts'
$label = "deos.formal.instance=$Instance"
$network = "deos-formal-net-$Instance"
$node = "deos-formal-node-$Instance"
$db = "deos-formal-db-$Instance"
$api = "deos-formal-api-$Instance"
$web = "deos-formal-web-$Instance"
$gateway = "deos-formal-gateway-$Instance"
$fixtureContainer = "deos-formal-fixture-$Instance"
$containers = @($web, $node, $gateway, $fixtureContainer, $api, $db)
$stateVolume = "deos-formal-state-$Instance"
$dbVolume = "deos-formal-db-data-$Instance"
$gatewayVolume = "deos-formal-gateway-data-$Instance"
$goImage = 'golang:1.27.5-bookworm@sha256:d4287285014a0f2664e06158c254c19ac707abbdc2120e66cf6a5b6b6d29ed8f'
$dindImage = 'docker:29-dind@sha256:fbbc96e0af32cdc190aff92ba97a1281a115351a723afe21af78879cc55126b0'
$caddyImage = 'caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0'
$fixtureImage = 'node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f'
$runnerImage = "deos/formal-cloud-agent-runner:$Instance"
$nodeServerImage = $dindImage
$started = [Collections.Generic.List[string]]::new()

function Invoke-Docker([string[]]$DockerArgs) {
    & $dockerExe --host $dockerEndpoint @DockerArgs
    if ($LASTEXITCODE -ne 0) { throw "Docker $($DockerArgs[0]) failed (exit $LASTEXITCODE)." }
}

function Find-OwnedResource([string]$Kind, [string]$Name) {
    $format = if ($Kind -eq 'container') {
        '{{index .Config.Labels "deos.formal.instance"}}'
    } else {
        '{{index .Labels "deos.formal.instance"}}'
    }
    $owner = & $dockerExe --host $dockerEndpoint $Kind inspect --format $format $Name 2>$null
    if ($LASTEXITCODE -ne 0) { return $false }
    if ($owner -ne $Instance) { throw "$Kind $Name is not owned by this instance." }
    return $true
}

function Wait-Until([string]$Description, [scriptblock]$Probe) {
    $deadline = (Get-Date).AddSeconds(45)
    do {
        try { if (& $Probe) { return } } catch {
            # A just-started service may not accept connections yet.
        }
        Start-Sleep -Milliseconds 450
    } while ((Get-Date) -lt $deadline)
    throw "$Description did not become ready."
}

function Get-ReleaseArchive([string]$Name, [string]$Uri, [string]$Digest) {
    $target = Join-Path $artifacts $Name
    if ((Test-Path -LiteralPath $target) -and
        (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -eq $Digest) { return }
    $partial = "$target.partial"
    if ($ArtifactCacheDirectory) {
        $cached = Join-Path $ArtifactCacheDirectory $Name
        if (-not (Test-Path -LiteralPath $cached -PathType Leaf)) { throw "The archive cache is missing $Name." }
        if ((Get-FileHash -LiteralPath $cached -Algorithm SHA256).Hash -ne $Digest) {
            throw "Cached $Name did not match its pinned SHA-256."
        }
        Copy-Item -LiteralPath $cached -Destination $partial -Force
    } else {
        Invoke-WebRequest -Uri $Uri -OutFile $partial
    }
    if ((Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash -ne $Digest) {
        throw "$Name did not match its pinned SHA-256."
    }
    Move-Item -LiteralPath $partial -Destination $target -Force
}

function Resolve-CacheDirectory([string]$Path) {
    $directory = Get-Item -LiteralPath $Path
    if (-not $directory.PSIsContainer -or $directory.PSProvider.Name -ne 'FileSystem') {
        throw 'The cache path must be an existing filesystem directory.'
    }
    return $directory.FullName
}

function Start-Container([string]$Name, [string[]]$Options) {
    $args = @('run', '--detach', '--rm', '--name', $Name, '--label', $label, '--network', $network)
    Invoke-Docker ($args + $Options) | Out-Null
    $started.Add($Name)
}

function Write-RuntimeEnv([string]$File, [string[]]$Lines) {
    [IO.File]::WriteAllLines((Join-Path $runtimeRoot $File), $Lines, [Text.UTF8Encoding]::new($false))
}

if ((Invoke-Docker @('version', '--format', '{{.Server.Os}}/{{.Server.Arch}}')) -ne 'linux/amd64') {
    throw 'Use the Linux amd64 engine in Docker Desktop.'
}

switch ($Action) {
    'Status' {
        Invoke-Docker @('ps', '--filter', "label=$label", '--format', '{{.Names}} {{.Ports}}')
        return
    }
    'Stop' {
        foreach ($container in $containers) {
            if (Find-OwnedResource 'container' $container) {
                Invoke-Docker @('stop', '--timeout', '15', $container) | Out-Null
            }
        }
        if ($ScheduledBrief -and (Find-OwnedResource 'network' $network)) {
            Invoke-Docker @('network', 'rm', $network) | Out-Null
        }
        Write-Output "Stopped $Instance. Persistent volumes were retained."
        return
    }
    'RestartNode' {
        if (-not (Find-OwnedResource 'container' $node)) { throw 'The node container is not running.' }
        $previousPid = Invoke-Docker @('exec', $node, 'cat', '/run/deos-formal/node-agent.pid')
        Invoke-Docker @('exec', $node, 'sh', '-c', 'kill -TERM $(cat /run/deos-formal/node-agent.pid)')
        Wait-Until 'Replacement node-agent' {
            $newPid = & $dockerExe --host $dockerEndpoint exec $node cat /run/deos-formal/node-agent.pid 2>$null
            $LASTEXITCODE -eq 0 -and $newPid -ne $previousPid -and
                (Invoke-RestMethod "http://127.0.0.1:$NodePort/readyz" -TimeoutSec 2).backend -eq 'nerdctl'
        }
        Write-Output "Node-agent restarted at http://127.0.0.1:$NodePort."
        return
    }
}

foreach ($container in $containers) {
    if (Find-OwnedResource 'container' $container) {
        throw "Instance $Instance is already running. Use Status, RestartNode, or Stop."
    }
}

if ($ScheduledBrief) {
    if ($NetworkMode -ne 'isolated' -or $EgressAllow) { throw 'The scheduled fixture requires an isolated workspace network without egress.' }
    if (@($WebPort, $ApiPort, $NodePort, $DatabasePort, $GatewayPort | Sort-Object -Unique).Count -ne 5) {
        throw 'Choose distinct ports for the scheduled fixture profile.'
    }
    . (Join-Path $PSScriptRoot 'formal-scheduled-gateway.ps1')
}

if ($ArtifactCacheDirectory) { $ArtifactCacheDirectory = Resolve-CacheDirectory $ArtifactCacheDirectory }
if ($GoModuleCache) { $GoModuleCache = Resolve-CacheDirectory $GoModuleCache }
New-Item -ItemType Directory -Path $artifacts -Force | Out-Null
Get-ReleaseArchive 'containerd.tar.gz' 'https://github.com/containerd/containerd/releases/download/v2.2.0/containerd-static-2.2.0-linux-amd64.tar.gz' '2d20037947cbb0def12b8ac0c572b212284c1832bf3c921df1e58975515d1d08'
Get-ReleaseArchive 'nerdctl.tar.gz' 'https://github.com/containerd/nerdctl/releases/download/v2.2.0/nerdctl-2.2.0-linux-amd64.tar.gz' '1b3390a832eaeaa1459cf42357da983205da2dd72300a015ad018b3499fc455e'
Get-ReleaseArchive 'cni-plugins.tgz' 'https://github.com/containernetworking/plugins/releases/download/v1.7.1/cni-plugins-linux-amd64-v1.7.1.tgz' '1a28a0506bfe5bcdc981caf1a49eeab7e72da8321f1119b7be85f22621013098'
$entrypoint = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'formal-node.sh') -Raw
[IO.File]::WriteAllText(
    (Join-Path $artifacts 'formal-node.sh'),
    $entrypoint.Replace([string][char]13, ''),
    [Text.UTF8Encoding]::new($false)
)

Push-Location -LiteralPath $repo
try {
    if (-not (Test-Path -LiteralPath 'node_modules/vite/bin/vite.js')) {
        & npm.cmd ci
        if ($LASTEXITCODE -ne 0) { throw 'Installing frontend dependencies failed.' }
    }
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'Building the frontend failed.' }
    $dist = Join-Path $artifacts 'dist'
    New-Item -ItemType Directory -Path $dist -Force | Out-Null
    Copy-Item -Path 'apps/shell/dist/*' -Destination $dist -Recurse -Force

    $imageSources = @{
        $DatabaseImage = 'deploy/images/postgres-hardened.Dockerfile'
        $WorkspaceImage = 'deploy/images/linux-workspace.Dockerfile'
    }
    foreach ($image in $imageSources.Keys) {
        & $dockerExe --host $dockerEndpoint image inspect $image 2>$null | Out-Null
        if ($LASTEXITCODE -ne 0) {
            Invoke-Docker @('build', '--builder', 'default', '-t', $image, '-f', $imageSources[$image], '.')
        }
    }
    Invoke-Docker @('image', 'save', '--output', (Join-Path $artifacts 'workspace.tar'), $WorkspaceImage)
    if ($ProgramImage) {
        Invoke-Docker @('image', 'save', '--output', (Join-Path $artifacts 'program.tar'), $ProgramImage)
    }
    $buildArgs = @(
        'run', '--rm', '--mount', "type=bind,source=$repo,target=/src,readonly",
        '--mount', "type=bind,source=$artifacts,target=/artifacts", '-w', '/src',
        '-e', 'CGO_ENABLED=0'
    )
    if ($GoModuleCache) {
        $cacheMount = 'type=bind,"source=' + $GoModuleCache + '",target=/go-cache,readonly'
        $buildArgs += @('--network', 'none', '--mount', $cacheMount,
            '-e', 'GOMODCACHE=/go-cache', '-e', 'GOPROXY=off')
    }
    $build = 'go build -o /artifacts/node-agent ./apps/node-agent/cmd/node-agent && go build -o /artifacts/control-plane ./apps/control-plane/cmd/server && go build -o /artifacts/migrate ./apps/control-plane/cmd/migrate'
    if ($ScheduledBrief) {
        $buildCache = Join-Path $runtimeRoot 'go-build-cache'
        New-Item -ItemType Directory -Path $buildCache -Force | Out-Null
        $buildArgs += @('--mount', "type=bind,source=$buildCache,target=/go-build-cache", '-e', 'GOCACHE=/go-build-cache')
        $build += ' && go build -o /artifacts/cloud-agent-worker ./apps/control-plane/cmd/cloud-agent-worker && go build -tags formal_local -o /artifacts/ai-gateway ./apps/ai-gateway/cmd/server'
        $nodeServerImage = "deos/formal-node-with-ai:$Instance"
        Invoke-Docker @('build', '--builder', 'default', '--pull=false', '--network', 'none',
            '--build-arg', "DIND_IMAGE=$dindImage", '--build-arg', "DEOS_BASE_IMAGE_PREFIX=$env:DEOS_BASE_IMAGE_PREFIX",
            '-t', $nodeServerImage, '-f', 'deploy/local/formal-node-with-ai.Dockerfile', 'deploy/local')
        Invoke-Docker @('build', '--builder', 'default', '--pull=false', '--network', 'none', '-t', $runnerImage,
            '-f', 'deploy/images/cloud-agent-runner.Dockerfile', '.')
        Invoke-Docker @('image', 'save', '--output', (Join-Path $artifacts 'runner.tar'), $runnerImage)
    }
    Invoke-Docker ($buildArgs + @($goImage, 'sh', '-ec', $build))
} finally {
    Pop-Location
}

$secretPath = Join-Path $runtimeRoot 'runtime.env'
if (-not (Test-Path -LiteralPath $secretPath)) {
    Write-RuntimeEnv 'runtime.env' @(
        "INTERNAL_API_TOKEN=$([Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)))"
        "JWT_SECRET=$([Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)))"
        "POSTGRES_PASSWORD=$([Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(24)))"
    )
}
$secrets = Get-Content -LiteralPath $secretPath -Raw | ConvertFrom-StringData
if ($secrets.POSTGRES_PASSWORD -notmatch '^[a-fA-F0-9]{48}$') { throw 'The saved local database password is invalid.' }
Write-RuntimeEnv 'db.env' @('POSTGRES_USER=deos', 'POSTGRES_DB=deos', "POSTGRES_PASSWORD=$($secrets.POSTGRES_PASSWORD)")
$nodeEnv = @("INTERNAL_API_TOKEN=$($secrets.INTERNAL_API_TOKEN)")
if ($WorkspaceStartTrace) { $nodeEnv += 'DEOS_NODE_WORKSPACE_START_TRACE=1' }
Write-RuntimeEnv 'node.env' $nodeEnv
$dsn = "postgres://deos:$($secrets.POSTGRES_PASSWORD)@$($db):5432/deos?sslmode=disable"
Write-RuntimeEnv 'migrate.env' @("DATABASE_URL=$dsn")
$controlEnv = @(
    "DATABASE_URL=$($dsn.Replace('://deos:', '://deos_app:'))",
    "INTERNAL_API_TOKEN=$($secrets.INTERNAL_API_TOKEN)", "JWT_SECRET=$($secrets.JWT_SECRET)",
    'DEOS_PRODUCTION=0', 'HTTP_ADDR=:8081', "WORKSPACE_NODE_ID=deos-formal-$Instance",
    "NODE_AGENT_URL=http://$($node):8083", "WORKSPACE_IMAGE=$WorkspaceImage",
    "WORKSPACE_WEB_ORIGIN=http://ws-{id}.localhost:$WebPort",
    "WORKSPACE_NETWORK_MODE=$NetworkMode",
    "WORKSPACE_EGRESS_ALLOWLIST=$EgressAllow",
    "AI_GATEWAY_URL=http://$($web):8082", 'QIYAO_PILOT_ENFORCE=false'
)
if ($ProgramImage) {
    $controlEnv += @("DEOS_QIYAO_PROGRAM_IMAGE=$ProgramImage", "PERSONAL_PROGRAM_FRAME_ORIGIN=http://127.0.0.1:$WebPort")
}
if ($WorkspaceIdle) { $controlEnv += "SCHEDULER_DATABASE_URL=$dsn" }
if ($ScheduledBrief) {
    $controlEnv = $controlEnv | Where-Object { -not $_.StartsWith('AI_GATEWAY_URL=') }
    $controlEnv += @("AI_GATEWAY_URL=http://${gateway}:8082", 'DEOS_CLOUD_AGENT_ENABLED=true')
    $tlsDirectory = Join-Path $runtimeRoot 'scheduled-fixture-tls'
    New-FormalFixtureCertificate $tlsDirectory
    $modelKeyPath = Join-Path $runtimeRoot 'scheduled-model-key'
    if (-not (Test-Path -LiteralPath $modelKeyPath)) {
        [IO.File]::WriteAllText($modelKeyPath, [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)))
    }
    Write-RuntimeEnv 'scheduled-gateway.env' @(
        "INTERNAL_API_TOKEN=$($secrets.INTERNAL_API_TOKEN)", "JWT_SECRET=$($secrets.JWT_SECRET)",
        'AI_GATEWAY_CONFIG=/artifacts/scheduled-gateway.json',
        'AI_GATEWAY_OFFICIAL_MODELS_FILE=/var/lib/deos-formal-gateway/official-models.json',
        "AI_GATEWAY_OFFICIAL_MODEL_MASTER_KEY=$([IO.File]::ReadAllText($modelKeyPath))"
    )
    $gatewayConfig = @{
        billing = @{ mode = 'enforce'; control_plane_url = "http://${api}:8081" }
        upstreams = @(@{ id = 'legacy-fixture'; kind = 'mock' })
        models = @(
            @{ id = 'unused-legacy-fixture'; candidates = @(@{ upstream = 'legacy-fixture'; model = 'unused-legacy-fixture' }) },
            @{ id = 'deos-fast'; candidates = @(@{ upstream = 'legacy-fixture'; model = 'deos-fast' }) }
        )
    }
    [IO.File]::WriteAllText((Join-Path $artifacts 'scheduled-gateway.json'), (ConvertTo-Json $gatewayConfig -Depth 8))
    $workerSources = '[{"name":"巡星验收通讯","url":"http://deos-formal-fixture:8080/feed.xml"}]'
    Write-RuntimeEnv 'scheduled-worker.env' @(
        "SCHEDULER_DATABASE_URL=$dsn", 'NODE_AGENT_URL=http://127.0.0.1:8083', "AI_GATEWAY_URL=http://${gateway}:8082",
        'DEOS_CLOUD_AGENT_ENABLED=true', 'DEOS_CLOUD_AGENT_MODEL_ROUTE=official', 'DEOS_CLOUD_AGENT_MODEL_ID=formal-brief', 'DEOS_DIALOG_MODEL_ID=formal-brief',
        'DEOS_CLOUD_AGENT_MODEL_RETRY_503_BEFORE_ACCEPTANCE=true',
        "DEOS_CLOUD_AGENT_IMAGE=$runnerImage", 'DEOS_CLOUD_AGENT_ALLOW_HTTP=1', "DEOS_CLOUD_AGENT_SOURCES=$workerSources",
        'DEOS_FORMAL_SCHEDULED_WORKERS=2'
    )
}
Write-RuntimeEnv 'control.env' $controlEnv

$caddyFile = Join-Path $runtimeRoot 'Caddyfile'
$caddyConfig = @"
{
    admin off
    auto_https off
}
:8080 {
    @workspace_app host *.localhost
    handle @workspace_app {
        reverse_proxy $($api):8081
    }
    handle /v1/* {
        reverse_proxy $($api):8081
    }
    handle {
        root * /srv
        try_files {path} /index.html
        file_server
    }
}
"@
if (-not $ScheduledBrief) {
    $fixtureBody = '{"id":"formal-local-fixture","object":"chat.completion","created":1,"model":"deos-fast","choices":[{"index":0,"message":{"role":"assistant","content":"七曜本地工作区任务示例。"},"finish_reason":"stop"}],"usage":{"prompt_tokens":8,"completion_tokens":8,"total_tokens":16},"deos":{"trace_id":"formal-local-fixture","cost_micros":200}}' |
        ConvertTo-Json -Compress
    $caddyConfig += @"

:8082 {
    header Content-Type application/json
    respond /v1/chat/completions $fixtureBody
}
"@
}
[IO.File]::WriteAllText($caddyFile, $caddyConfig, [Text.UTF8Encoding]::new($false))

$networkCreated = -not (Find-OwnedResource 'network' $network)
if ($networkCreated) {
    $networkArgs = @('network', 'create', '--label', $label)
    if ($NetworkSubnet) { $networkArgs += @('--subnet', $NetworkSubnet) }
    Invoke-Docker ($networkArgs + $network) | Out-Null
}
$volumes = @($stateVolume, $dbVolume)
if ($ScheduledBrief) { $volumes += $gatewayVolume }
foreach ($volume in $volumes) {
    if (-not (Find-OwnedResource 'volume' $volume)) {
        Invoke-Docker @('volume', 'create', '--label', $label, $volume) | Out-Null
    }
}
$artifactMount = "type=bind,source=$artifacts,target=/artifacts,readonly"

try {
    Start-Container $db @(
        '-p', "127.0.0.1:$($DatabasePort):5432", '--env-file', (Join-Path $runtimeRoot 'db.env'),
        '--mount', "type=volume,source=$dbVolume,target=/var/lib/postgresql/data", $DatabaseImage
    )
    $nodeOptions = @(
        '--privileged', '--cgroupns=private', '-p', "127.0.0.1:$($NodePort):8083",
        '--env-file', (Join-Path $runtimeRoot 'node.env'), '-e', "WORKSPACE_IMAGE=$WorkspaceImage",
        '-e', "NODE_ID=deos-formal-$Instance", '-e', 'NODE_RUNTIME_BACKEND=nerdctl',
        '-e', 'NODE_CONTAINER_BIN=/opt/nerdctl/nerdctl', '-e', 'NODE_AGENT_STATE_DIR=/var/lib/deos/node',
        '-e', 'NODE_VOLUME_ROOT=/var/lib/deos/workspaces', '-e', 'NODE_CGROUP_MODE=off',
        '--mount', $artifactMount, '--mount', "type=volume,source=$stateVolume,target=/var/lib/deos"
    )
    if ($ScheduledBrief) { $nodeOptions += @('--env-file', (Join-Path $runtimeRoot 'scheduled-worker.env')) }
    Start-Container $node ($nodeOptions + @('--entrypoint', '/usr/local/bin/dind', $nodeServerImage, 'sh', '/artifacts/formal-node.sh'))
    Wait-Until 'Local PostgreSQL' {
        & $dockerExe --host $dockerEndpoint exec $db pg_isready -h 127.0.0.1 -U deos -d deos 2>$null | Out-Null
        $LASTEXITCODE -eq 0
    }
    Invoke-Docker @('run', '--rm', '--network', $network, '--env-file', (Join-Path $runtimeRoot 'migrate.env'),
        '--mount', $artifactMount, $goImage, '/artifacts/migrate')
    $roleSql = @'
\getenv role_password POSTGRES_PASSWORD
ALTER ROLE deos_app LOGIN PASSWORD :'role_password';
'@
    $roleSql | & $dockerExe --host $dockerEndpoint exec -i $db psql -X -v ON_ERROR_STOP=1 -U deos -d deos 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not configure the local database role.' }
    Wait-Until 'Native node-agent' {
        (Invoke-RestMethod "http://127.0.0.1:$NodePort/readyz" -TimeoutSec 2).backend -eq 'nerdctl'
    }
    if ($ProgramImage) {
        Invoke-Docker @('exec', $node, '/opt/nerdctl/nerdctl', 'load', '-i', '/artifacts/program.tar') | Out-Null
        Invoke-Docker @('exec', $node, '/opt/nerdctl/nerdctl', 'image', 'inspect', $ProgramImage) | Out-Null
    }
    Start-Container $api @(
        '-p', "127.0.0.1:$($ApiPort):8081", '--env-file', (Join-Path $runtimeRoot 'control.env'),
        '--mount', $artifactMount, $goImage, '/artifacts/control-plane'
    )
    if ($ScheduledBrief) {
        $fixtureOptions = @(
            '--network-alias', 'deos-formal-fixture',
            '--mount', "type=bind,source=$tlsDirectory,target=/tls,readonly",
            '--mount', "type=bind,source=$(Join-Path $PSScriptRoot 'formal-scheduled-fixture.mjs'),target=/fixture.mjs,readonly"
        )
        if ($VideoFixture) {
            $videoPath = Join-Path $repo 'tests/formal-workspace/minimax-local-fixture.mp4'
            $fixtureOptions += @('--mount', "type=bind,source=$videoPath,target=/minimax-local-fixture.mp4,readonly")
        }
        Start-Container $fixtureContainer ($fixtureOptions + @($fixtureImage, 'node', '/fixture.mjs'))
        Start-Container $gateway @(
            '-p', "127.0.0.1:$($GatewayPort):8082", '--env-file', (Join-Path $runtimeRoot 'scheduled-gateway.env'),
            '--mount', $artifactMount,
            '--mount', "type=bind,source=$(Join-Path $tlsDirectory 'ca.pem'),target=/formal-fixture/tls/ca.pem,readonly",
            '--mount', "type=volume,source=$gatewayVolume,target=/var/lib/deos-formal-gateway",
            $goImage, '/artifacts/ai-gateway'
        )
        Wait-Until 'Scheduled fixture gateway' {
            (Invoke-RestMethod "http://127.0.0.1:$GatewayPort/readyz" -TimeoutSec 2).status -eq 'ok'
        }
        Wait-Until 'Fixed RSS source' {
            & $dockerExe --host $dockerEndpoint exec $node wget -q -O /dev/null http://deos-formal-fixture:8080/feed.xml
            $LASTEXITCODE -eq 0
        }
        Publish-FormalFixtureModel $GatewayPort $secrets.INTERNAL_API_TOKEN `
            -IncludeVideo:$VideoFixture -IncludeTranscription:$TranscriptionFixture
        Wait-Until 'Scheduled workers' {
            & $dockerExe --host $dockerEndpoint exec $node sh -ec 'for id in 1 2; do pid=$(cat /run/deos-formal/scheduled-worker-${id}.pid); test "$(readlink "/proc/${pid}/exe")" = /artifacts/cloud-agent-worker; done' 2>$null
            $LASTEXITCODE -eq 0
        }
    }
    Start-Container $web @(
        '-p', "127.0.0.1:$($WebPort):8080",
        '--mount', "type=bind,source=$dist,target=/srv,readonly",
        '--mount', "type=bind,source=$caddyFile,target=/etc/caddy/Caddyfile,readonly", $caddyImage
    )
    Wait-Until 'Control plane' {
        (Invoke-RestMethod "http://127.0.0.1:$ApiPort/readyz" -TimeoutSec 2).status -eq 'ready'
    }
    Wait-Until 'OS preview' {
        (Invoke-WebRequest "http://127.0.0.1:$WebPort/console/os" -TimeoutSec 2).StatusCode -eq 200
    }
    Write-Output "OS ready at http://127.0.0.1:$WebPort/console/os"
    Write-Output "API 127.0.0.1:$ApiPort, node 127.0.0.1:$NodePort, database 127.0.0.1:$DatabasePort"
} catch {
    for ($index = $started.Count - 1; $index -ge 0; $index--) {
        & $dockerExe --host $dockerEndpoint stop --timeout 10 $started[$index] 2>$null | Out-Null
    }
    if ($ScheduledBrief -and $networkCreated) {
        & $dockerExe --host $dockerEndpoint network rm $network 2>$null | Out-Null
    }
    throw
}
