# Rebuild from the checked-out source without a credential mount, then install
# the complete set of binaries into the adopted local runtime while stopped.
param([ValidateSet('Build', 'Migrate')][string]$Action = 'Build')

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$endpoint = if ($env:DOCKER_HOST -and -not $env:DOCKER_CONTEXT) {
    $env:DOCKER_HOST
} else {
    $context = & docker context show
    & docker context inspect --format '{{ (index .Endpoints "docker").Host }}' -- $context
}
if (-not $IsWindows -or $endpoint -notmatch '^npipe:////\./pipe/[A-Za-z0-9_.-]+$' -or
    (& docker version --format '{{.Server.Os}}/{{.Server.Arch}}') -ne 'linux/amd64') {
    throw 'Select the local Docker Desktop Linux amd64 engine.'
}

$stateVolume = if ($env:DEOS_LOCAL_API_STATE_VOLUME) { $env:DEOS_LOCAL_API_STATE_VOLUME } else { 'qiyao-local-dev-api-state' }
$image = if ($env:DEOS_LOCAL_GO_IMAGE) { $env:DEOS_LOCAL_GO_IMAGE } else { 'golang:1.27.5-bookworm' }
$scriptMount = "type=bind,source=$PSScriptRoot,target=/local,readonly"
$stateMount = "type=volume,source=$stateVolume,target=/local-state"
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
& docker volume inspect -- $stateVolume | Out-Null

function Assert-RuntimeStopped {
    if (& docker ps --filter "volume=$stateVolume" --format '{{.Names}}') {
        throw 'Stop the Compose api and dialog-worker services before changing the local runtime.'
    }
}

Assert-RuntimeStopped
if ($Action -eq 'Migrate') {
    $network = if ($env:DEOS_LOCAL_BACKEND_NETWORK) { $env:DEOS_LOCAL_BACKEND_NETWORK } else { 'deos-local-dev-df03518' }
    $dialog = if ($env:DEOS_LOCAL_DIALOG_CONFIG_VOLUME) { $env:DEOS_LOCAL_DIALOG_CONFIG_VOLUME } else { 'deos-local-dev-dialog-config-df03518' }
    & docker volume inspect -- $dialog | Out-Null
    $dockerArgs = @('run', '--rm', '--network', $network, '--mount', "$stateMount,readonly",
        '--mount', "type=volume,source=$dialog,target=/run/deos-dialog,readonly", $image,
        'sh', '-ec', 'test -x /local-state/runtime/bin/migrate || { echo "Rebuild the local runtime first." >&2; exit 1; }; DATABASE_URL=$(cat /run/deos-dialog/scheduler-url); export DATABASE_URL; exec /local-state/runtime/bin/migrate')
    & docker @dockerArgs
    return
}

$buildVolume = 'qiyao-local-dev-build-' + [Guid]::NewGuid().ToString('N')
$buildMount = "type=volume,source=$buildVolume,target=/build"
$cachePath = '/go-build-cache'
$cacheMount = "type=volume,source=qiyao-local-dev-go-build-cache,target=$cachePath"
& docker volume create -- $buildVolume | Out-Null
try {
    $dockerArgs = @('run', '--rm', '--mount', $scriptMount,
        '--mount', "type=bind,source=$repo,target=/source,readonly", '--mount', $buildMount,
        '--mount', $cacheMount, '--env', "GOCACHE=$cachePath")
    if ($env:DEOS_LOCAL_GO_MODULE_DOWNLOAD) {
        $downloads = (Resolve-Path -LiteralPath $env:DEOS_LOCAL_GO_MODULE_DOWNLOAD).Path
        $dockerArgs += @('--mount', "type=bind,source=$downloads,target=/module-download,readonly",
            '--env', 'GOPROXY=file:///module-download')
    }
    & docker @dockerArgs $image sh /local/compose-build-go.sh
    Assert-RuntimeStopped
    $dockerArgs = @('run', '--rm', '--network', 'none', '--mount', $scriptMount,
        '--mount', "$buildMount,readonly", '--mount', $stateMount, $image,
        'python3', '-B', '/local/compose-install-go.py')
    & docker @dockerArgs
} finally {
    & docker volume rm -- $buildVolume | Out-Null
}
Write-Output 'The local Go runtime was rebuilt. Start the project again when ready.'
