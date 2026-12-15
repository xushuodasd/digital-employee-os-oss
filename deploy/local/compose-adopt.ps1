# Run locally after stopping the old writers. Docker copies into a named Linux
# volume directly. No archive or configuration containing secrets is written to Windows.
param([string]$LegacyApi = 'deos-local-dev-api-df03518')

$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or $PSVersionTable.PSVersion -lt [version]'7.4') {
    throw 'Use PowerShell 7.4+ on Windows with the local Docker Desktop Linux engine.'
}
$PSNativeCommandUseErrorActionPreference = $true
$stateVolume = if ($env:DEOS_LOCAL_API_STATE_VOLUME) { $env:DEOS_LOCAL_API_STATE_VOLUME } else { 'qiyao-local-dev-api-state' }
$image = if ($env:DEOS_LOCAL_GO_IMAGE) { $env:DEOS_LOCAL_GO_IMAGE } else { 'golang:1.27.5-bookworm' }
$protectedVolumes = @(
    $(if ($env:DEOS_LOCAL_POSTGRES_VOLUME) { $env:DEOS_LOCAL_POSTGRES_VOLUME } else { 'deos-local-dev-db-data-df03518' }),
    $(if ($env:DEOS_LOCAL_NODE_STATE_VOLUME) { $env:DEOS_LOCAL_NODE_STATE_VOLUME } else { 'deos-local-dev-node-state-df03518' }),
    $stateVolume
)
$endpoint = if ($env:DOCKER_HOST -and -not $env:DOCKER_CONTEXT) {
    $env:DOCKER_HOST
} else {
    $context = & docker context show
    & docker context inspect --format '{{ (index .Endpoints "docker").Host }}' -- $context
}
if ($endpoint -notmatch '^npipe:////\./pipe/[A-Za-z0-9_.-]+$' -or
    (& docker version --format '{{.Server.Os}}/{{.Server.Arch}}') -ne 'linux/amd64') {
    throw 'Select the local Docker Desktop Linux amd64 engine.'
}
if ((& docker inspect --type container --format '{{.State.Running}}' -- $LegacyApi) -ne 'false') {
    throw "Stop the existing API container before adopting its private runtime."
}
foreach ($volume in $protectedVolumes) {
    if (& docker ps --filter "volume=$volume" --format '{{.Names}}') {
        throw "Stop all running containers using volume $volume before adoption."
    }
}

& docker volume create -- $stateVolume | Out-Null
$scriptMount = "type=bind,source=$PSScriptRoot,target=/local,readonly"
$stateMount = "type=volume,source=$stateVolume,target=/local-state"
$stage = '/local-state/.adopt-' + [Guid]::NewGuid().ToString('N')
$helper = @('run', '--rm', '--network', 'none', '--mount', $stateMount)
& docker @helper $image sh -ec 'test ! -e /local-state/runtime; umask 077; mkdir -p "$1/config" "$1/bin"' local $stage
& docker cp "${LegacyApi}:/app/config/." - |
    & docker @helper -i $image tar -xpf - -C "$stage/config"
& docker cp "${LegacyApi}:/app/bin/." - |
    & docker @helper -i $image tar -xpf - -C "$stage/bin"
& docker @helper --mount $scriptMount $image python3 -B /local/compose-adopt-api.py $stage
Write-Output "Adopted the existing local API runtime into $stateVolume."
