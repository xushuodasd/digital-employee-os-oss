<#
.SYNOPSIS
Observe an existing isolated qiyao-scheduled-* release candidate for a bounded soak.

.DESCRIPTION
This is a read-only release-candidate diagnostic for the exact local scheduled
fixture created by formal-linux.ps1 -ScheduledBrief. It never starts, stops,
restarts, or mutates the fixture, its accounts, its containers, or its volumes.
It does not read runtime env files, credential files, or container logs.

Preflight verifies the selected local Windows named-pipe Docker context, the
linux/amd64 engine, the deos.formal.instance ownership label on every formal
container plus the isolated network and retained volumes, loopback-only host
port mappings, the pinned synthetic fixture image and network alias, the fixed
RSS source, the two scheduled workers, control-plane readiness and version
contract, node nerdctl readiness, and scheduled-gateway readiness. The optional
fixture /counts metric is used only when the existing synthetic fixture exposes
it; otherwise that source family is skipped and the reason is recorded.

Each sample records UTC, the caller-supplied pinned head, control-plane
readiness and contract, node readiness, gateway readiness, worker and fixed
feed checks, optional scheduled counters, per-container ownership/state/restart
counts, and best-effort RSS/CPU/PID observations. Every sample is written as
one compact JSONL line to a caller-owned report file. The report contains one
header line, one preflight line, one sample line per interval, and one summary
line. The run ends with a JSONL summary and a clear console summary. Any failed
probe or fatal error exits 1.

The report file must be a new .jsonl file inside an existing caller-owned
directory. Existing files are never overwritten. Sampling is bounded: duration
and period are validated, the default is 5 hours at one sample per minute, and
at most 5000 samples (and 64 MiB of JSONL) are permitted.

Only these existing read-only surfaces are used: Docker inspect/stats and fixed
read-only exec commands inside the isolated node (wget GET for the fixed feed
and /counts, plus a cat/readlink check for the two worker processes); HTTP GET
to the control-plane /readyz and /v1/version, node /readyz, and gateway /readyz
on 127.0.0.1. No public network, account mutation, container control, or product
API is used.

.EXAMPLE
# Five-hour default soak (301 samples from t=0 through t=5h at one sample per
# minute). The reports directory must already exist; the .jsonl file must not
# exist.
pwsh -File deploy/local/qiyao-release-soak.ps1 `
  -Instance qiyao-scheduled-996508d1dbcb `
  -PinnedHead 63c82b8 `
  -ReportPath C:\soak-reports\qiyao-scheduled-996508d1dbcb.jsonl

.EXAMPLE
# Short execution for verification: 30 seconds, one sample every 5 seconds.
pwsh -File deploy/local/qiyao-release-soak.ps1 `
  -Instance qiyao-scheduled-996508d1dbcb `
  -PinnedHead 63c82b8 `
  -ReportPath C:\soak-reports\qiyao-scheduled-short.jsonl `
  -DurationSeconds 30 -SampleSeconds 5
#>
#Requires -Version 7.0

param(
    [Parameter(Mandatory)]
    [ValidatePattern('^qiyao-scheduled-[a-z0-9-]{1,20}$')]
    [string]$Instance,

    [Parameter(Mandatory)]
    [ValidatePattern('^[0-9a-fA-F]{7,64}$')]
    [string]$PinnedHead,

    [Parameter(Mandatory)]
    [ValidateNotNullOrEmpty()]
    [string]$ReportPath,

    [ValidateRange(0, 720)]
    [int]$DurationMinutes = 300,

    [ValidateRange(0, 43200)]
    [int]$DurationSeconds = 0,

    [ValidateRange(5, 3600)]
    [int]$SampleSeconds = 60,

    [switch]$FailFast
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$PSNativeCommandUseErrorActionPreference = $false

if (-not $IsWindows) {
    throw 'This soak requires PowerShell 7 on Windows with Docker Desktop.'
}
if ($PSBoundParameters.ContainsKey('DurationSeconds') -and $PSBoundParameters.ContainsKey('DurationMinutes')) {
    throw 'Specify either -DurationMinutes or -DurationSeconds, not both.'
}
$durationSeconds = if ($PSBoundParameters.ContainsKey('DurationSeconds')) { $DurationSeconds } else { $DurationMinutes * 60 }
if ($durationSeconds -le 0) {
    throw 'The soak duration must be positive.'
}
if ($SampleSeconds -gt $durationSeconds) {
    throw 'The sampling period must not exceed the soak duration.'
}
$plannedSamples = [int]([math]::Floor([double]$durationSeconds / [double]$SampleSeconds)) + 1
if ($plannedSamples -gt 5000) {
    throw "The requested plan needs $plannedSamples samples; increase -SampleSeconds or reduce the duration (maximum 5000 samples)."
}

if (-not $ReportPath.EndsWith('.jsonl', [System.StringComparison]::OrdinalIgnoreCase)) {
    throw 'The report path must end in .jsonl.'
}
try {
    $reportFull = [IO.Path]::GetFullPath($ReportPath)
} catch {
    throw "The report path is not valid: $($_.Exception.Message)"
}
$reportDirectory = [IO.Path]::GetDirectoryName($reportFull)
if ([string]::IsNullOrWhiteSpace($reportDirectory) -or -not [IO.Directory]::Exists($reportDirectory)) {
    throw "The report directory '$reportDirectory' does not exist. Create the caller-owned reports directory first."
}
if ([IO.File]::Exists($reportFull)) {
    throw "The report file '$reportFull' already exists; choose a new path so this run stays reproducible."
}

$pinnedHeadNormalized = $PinnedHead.ToLowerInvariant()
$containerNames = [ordered]@{
    web = "deos-formal-web-$Instance"
    node = "deos-formal-node-$Instance"
    gateway = "deos-formal-gateway-$Instance"
    fixture = "deos-formal-fixture-$Instance"
    api = "deos-formal-api-$Instance"
    db = "deos-formal-db-$Instance"
}
$fixtureImageDigest = 'sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f'
$fixtureImageExpectation = "node:24-bookworm-slim@$fixtureImageDigest"
$workerProbeCommand = 'for id in 1 2; do pid=$(cat /run/deos-formal/scheduled-worker-${id}.pid); test "$(readlink "/proc/${pid}/exe")" = /artifacts/cloud-agent-worker; echo "$pid"; done'

$utf8 = [Text.UTF8Encoding]::new($false)
$maxReportBytes = 64MB

function Format-Error([string]$Text) {
    if ([string]::IsNullOrWhiteSpace($Text)) { return $null }
    $single = ($Text -replace '\s+', ' ').Trim()
    if ($single.Length -gt 400) { $single = $single.Substring(0, 400) + '...' }
    return $single
}

function Format-Utc([datetime]$Value) {
    return $Value.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [System.Globalization.CultureInfo]::InvariantCulture)
}

function Write-ReportLine([System.Collections.IDictionary]$Line) {
    $json = $Line | ConvertTo-Json -Depth 12 -Compress
    [IO.File]::AppendAllText($script:reportFull, $json + "`n", $script:utf8)
    $length = (Get-Item -LiteralPath $script:reportFull).Length
    if ($length -gt $script:maxReportBytes) {
        throw "The report exceeded the $($script:maxReportBytes)-byte bound."
    }
}

function Resolve-DockerHost {
    $exe = (Get-Command docker.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $source = 'context'
    $contextName = $null
    if ($env:DOCKER_HOST -and -not $env:DOCKER_CONTEXT) {
        $source = 'DOCKER_HOST'
        $endpoint = $env:DOCKER_HOST
    } else {
        $contextReply = & $exe context show
        if ($LASTEXITCODE -ne 0) {
            throw 'Could not resolve the selected Docker context.'
        }
        $contextLines = @($contextReply | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
        if ($contextLines.Count -ne 1) {
            throw 'Could not resolve the selected Docker context.'
        }
        $contextName = ([string]$contextLines[0]).Trim()
        $endpointReply = & $exe context inspect --format '{{ (index .Endpoints "docker").Host }}' -- $contextName
        if ($LASTEXITCODE -ne 0) {
            throw 'Could not inspect the selected Docker context.'
        }
        $endpointLines = @($endpointReply | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
        if ($endpointLines.Count -ne 1) {
            throw 'Could not inspect the selected Docker context.'
        }
        $endpoint = ([string]$endpointLines[0]).Trim()
    }
    if ($endpoint -notmatch '^npipe:////\./pipe/[A-Za-z0-9_.-]+$') {
        throw 'Select a local Windows named-pipe Docker context before running the soak.'
    }
    return [pscustomobject]@{ Exe = $exe; Endpoint = $endpoint; Source = $source; ContextName = $contextName }
}

function Invoke-DockerRaw([string[]]$DockerArgs) {
    $output = & $script:dockerExe --host $script:dockerEndpoint @DockerArgs 2>&1
    $code = $LASTEXITCODE
    return [pscustomobject]@{ ExitCode = $code; Output = ((@($output) -join "`n").Trim()) }
}

function Invoke-NodeExec([string[]]$NodeArgs) {
    return Invoke-DockerRaw (@('exec', ([string]$script:containerNames['node'])) + $NodeArgs)
}

function Test-HttpJson([string]$Uri) {
    try {
        $response = Invoke-WebRequest -Uri $Uri -TimeoutSec 5 -SkipHttpErrorCheck -MaximumRedirection 0 -NoProxy -Headers @{ Accept = 'application/json' } -ErrorAction Stop
        $body = $null
        $parseError = $null
        if (-not [string]::IsNullOrWhiteSpace($response.Content)) {
            try { $body = $response.Content | ConvertFrom-Json -ErrorAction Stop }
            catch { $parseError = 'response was not valid JSON' }
        } else {
            $parseError = 'response body was empty'
        }
        $contentType = ''
        try {
            $headerValue = $response.Headers['Content-Type']
            if ($null -ne $headerValue) {
                $firstHeader = @($headerValue)[0]
                if ($null -ne $firstHeader) { $contentType = [string]$firstHeader }
            }
        } catch {
            $contentType = ''
        }
        return [pscustomobject]@{
            Status = [int]$response.StatusCode
            Body = $body
            ContentType = $contentType
            ParseError = $parseError
            Error = $null
        }
    } catch {
        return [pscustomobject]@{
            Status = 0
            Body = $null
            ContentType = ''
            ParseError = $null
            Error = (Format-Error $_.Exception.Message)
        }
    }
}

function Get-PublishedPorts([string]$Name) {
    $result = Invoke-DockerRaw @('inspect', '--format', '{{json .NetworkSettings.Ports}}', $Name)
    if ($result.ExitCode -ne 0) {
        throw "ports: container $Name cannot be inspected."
    }
    $published = [ordered]@{}
    $text = $result.Output
    if ([string]::IsNullOrWhiteSpace($text) -or $text -eq 'null') { return $published }
    try {
        $parsed = $text | ConvertFrom-Json -ErrorAction Stop
    } catch {
        throw "ports: container $Name returned invalid port data."
    }
    if ($null -eq $parsed) { return $published }
    foreach ($property in @($parsed.PSObject.Properties)) {
        if ($property.Name -notmatch '^(?<containerPort>\d+)/(?<protocol>tcp|udp)$') {
            throw "ports: container $Name reported unexpected port '$($property.Name)'."
        }
        $bindings = @($property.Value | Where-Object { $null -ne $_ })
        if ($bindings.Count -eq 0) { continue }
        foreach ($binding in $bindings) {
            $hostIp = [string]$binding.HostIp
            $hostPort = [string]$binding.HostPort
            if ($hostIp -ne '127.0.0.1') {
                throw "ports: container $Name publishes $($property.Name) on '$hostIp', not 127.0.0.1."
            }
            if ($hostPort -notmatch '^\d+$') {
                throw "ports: container $Name published $($property.Name) without a numeric host port."
            }
            $published[$property.Name] = [int]$hostPort
        }
    }
    return $published
}

function Read-ScheduledMetric {
    $result = Invoke-NodeExec @('wget', '-qO-', 'http://deos-formal-fixture:8080/counts')
    if ($result.ExitCode -ne 0) {
        return [pscustomobject]@{ Ok = $false; Values = $null; Error = (Format-Error $result.Output) }
    }
    try {
        $json = $result.Output | ConvertFrom-Json -ErrorAction Stop
    } catch {
        return [pscustomobject]@{ Ok = $false; Values = $null; Error = 'fixture /counts was not valid JSON' }
    }
    $keys = @('scheduledInvocations', 'videoProbes', 'videoInvocations', 'videoDownloads', 'transcriptionRequests')
    $values = [ordered]@{}
    foreach ($key in $keys) {
        $property = $json.PSObject.Properties[$key]
        if ($null -eq $property -or $null -eq $property.Value -or $property.Value -is [bool] -or $property.Value -isnot [ValueType]) {
            return [pscustomobject]@{ Ok = $false; Values = $null; Error = "fixture /counts is missing metric $key" }
        }
        $number = [double]$property.Value
        if ($number -lt 0 -or $number -ne [math]::Floor($number)) {
            return [pscustomobject]@{ Ok = $false; Values = $null; Error = "fixture /counts metric $key is invalid" }
        }
        $values[$key] = [long]$number
    }
    return [pscustomobject]@{ Ok = $true; Values = $values; Error = $null }
}

function Convert-MemoryToBytes([string]$Raw) {
    if ($Raw -match '^\s*([0-9]+(?:\.[0-9]+)?)\s*([A-Za-z]+B)\s*/') {
        $value = [double]$matches[1]
        $unit = $matches[2]
        $factor = switch -CaseSensitive ($unit) {
            'B' { 1 }
            'kB' { 1000 }
            'KB' { 1024 }
            'KiB' { 1024 }
            'MB' { 1000000 }
            'MiB' { 1048576 }
            'GB' { 1000000000 }
            'GiB' { 1073741824 }
            'TB' { 1000000000000 }
            'TiB' { 1099511627776 }
            'PB' { 1000000000000000 }
            'PiB' { 1125899906842624 }
            default { 0 }
        }
        if ($factor -gt 0) { return [long]($value * $factor) }
    }
    return $null
}

function Convert-Percent([string]$Raw) {
    if ($Raw -match '^\s*([0-9]+(?:\.[0-9]+)?)\s*%\s*$') {
        return [math]::Round([double]$matches[1], 4)
    }
    return $null
}

function Get-ContainerStats([string[]]$Names) {
    if (-not $Names -or $Names.Count -eq 0) { return @{} }
    $result = Invoke-DockerRaw (@('stats', '--no-stream', '--format', '{{json .}}') + $Names)
    $map = @{}
    foreach ($line in ($result.Output -split "`n")) {
        $trimmed = $line.Trim()
        if (-not $trimmed.StartsWith('{')) { continue }
        try { $entry = $trimmed | ConvertFrom-Json -ErrorAction Stop }
        catch { continue }
        $name = ([string]$entry.Name).TrimStart('/')
        if ($name) { $map[$name] = $entry }
    }
    return $map
}

function Get-SoakPreflight {
    $containerRecords = [System.Collections.Generic.List[object]]::new()
    foreach ($role in $script:containerNames.Keys) {
        $name = [string]($script:containerNames[$role])
        $inspect = Invoke-DockerRaw @('inspect', '--format', '{{index .Config.Labels "deos.formal.instance"}}|{{.State.Status}}', $name)
        if ($inspect.ExitCode -ne 0) {
            throw "ownership: container $name is missing or cannot be inspected."
        }
        $parts = $inspect.Output -split '\|', 2
        if ($parts.Count -ne 2) {
            throw "ownership: container $name returned an unexpected inspect result."
        }
        $owner = $parts[0]
        $status = $parts[1]
        if ($owner -ne $script:Instance) {
            throw "ownership: container $name has label deos.formal.instance='$owner', expected '$($script:Instance)'."
        }
        if ($status -ne 'running') {
            throw "ownership: container $name is '$status', expected 'running'."
        }
        $containerRecords.Add([ordered]@{ role = $role; name = $name; status = $status }) | Out-Null
    }

    $networkName = "deos-formal-net-$($script:Instance)"
    $networkResult = Invoke-DockerRaw @('network', 'inspect', '--format', '{{index .Labels "deos.formal.instance"}}', $networkName)
    if ($networkResult.ExitCode -ne 0 -or $networkResult.Output -ne $script:Instance) {
        throw "ownership: network $networkName is missing or not owned by '$($script:Instance)'."
    }

    $volumeNames = [System.Collections.Generic.List[string]]::new()
    foreach ($suffix in @('state', 'db-data', 'gateway-data')) {
        $volumeName = "deos-formal-$suffix-$($script:Instance)"
        $volumeResult = Invoke-DockerRaw @('volume', 'inspect', '--format', '{{index .Labels "deos.formal.instance"}}', $volumeName)
        if ($volumeResult.ExitCode -ne 0 -or $volumeResult.Output -ne $script:Instance) {
            throw "ownership: volume $volumeName is missing or not owned by '$($script:Instance)'."
        }
        $volumeNames.Add($volumeName) | Out-Null
    }

    $expectedPorts = [ordered]@{ web = 8080; api = 8081; gateway = 8082; node = 8083; db = 5432 }
    $publishedByRole = @{}
    foreach ($role in $expectedPorts.Keys) {
        $publishedByRole[$role] = Get-PublishedPorts ([string]($script:containerNames[$role]))
    }
    $fixturePorts = Get-PublishedPorts ([string]($script:containerNames['fixture']))
    if ($fixturePorts.Count -ne 0) {
        throw 'ports: the fixture container must not publish host ports.'
    }
    $hostPorts = [ordered]@{}
    foreach ($role in $expectedPorts.Keys) {
        $key = "$($expectedPorts[$role])/tcp"
        if (-not $publishedByRole[$role].Contains($key)) {
            throw "ports: $role does not publish $key on a loopback host port."
        }
        $hostPorts[$role] = [int]$publishedByRole[$role][$key]
    }

    $fixtureName = [string]($script:containerNames['fixture'])
    $imageResult = Invoke-DockerRaw @('inspect', '--format', '{{.Config.Image}}', $fixtureName)
    $imageIdResult = Invoke-DockerRaw @('inspect', '--format', '{{.Image}}', $fixtureName)
    if ($imageResult.ExitCode -ne 0 -or $imageIdResult.ExitCode -ne 0) {
        throw "fixture: container $fixtureName could not be inspected."
    }
    $fixtureImage = $imageResult.Output
    $fixtureImageId = $imageIdResult.Output
    $pinnedIdResult = Invoke-DockerRaw @('image', 'inspect', '--format', '{{.Id}}', $script:fixtureImageExpectation)
    $pinnedMatches = $false
    if ($pinnedIdResult.ExitCode -eq 0 -and $pinnedIdResult.Output -eq $fixtureImageId) {
        $pinnedMatches = $true
    } elseif ($fixtureImage -eq $script:fixtureImageExpectation -or $fixtureImage -like "*@$($script:fixtureImageDigest)") {
        $pinnedMatches = $true
    }
    if (-not $pinnedMatches) {
        throw "fixture: container $fixtureName does not use the pinned local fixture image."
    }

    $networkJson = Invoke-DockerRaw @('inspect', '--format', '{{json .NetworkSettings.Networks}}', $fixtureName)
    if ($networkJson.ExitCode -ne 0) {
        throw "fixture: container $fixtureName network settings could not be inspected."
    }
    try { $networks = $networkJson.Output | ConvertFrom-Json -ErrorAction Stop }
    catch { throw 'fixture: container network settings were not valid JSON.' }
    if ($null -eq $networks) { throw 'fixture: container network settings were empty.' }
    $networkProperty = $networks.PSObject.Properties[$networkName]
    if ($null -eq $networkProperty) {
        throw "fixture: container $fixtureName is not attached to $networkName."
    }
    $aliases = @($networkProperty.Value.Aliases | Where-Object { $_ })
    if ($aliases -notcontains 'deos-formal-fixture') {
        throw 'fixture: the deos-formal-fixture network alias is missing.'
    }

    $workers = Invoke-NodeExec @('sh', '-ec', $script:workerProbeCommand)
    $pids = @($workers.Output -split '\s+' | Where-Object { $_ -match '^\d+$' })
    if ($workers.ExitCode -ne 0 -or $pids.Count -ne 2 -or @($pids | Sort-Object -Unique).Count -ne 2) {
        throw 'fixture: the two scheduled worker processes are not running.'
    }

    $feed = Invoke-NodeExec @('wget', '-qO-', 'http://deos-formal-fixture:8080/feed.xml')
    if ($feed.ExitCode -ne 0 -or (-not $feed.Output.Contains('https://news.example.test/formal/scheduled-brief')) -or (-not $feed.Output.Contains('<rss'))) {
        throw 'fixture: the fixed local RSS feed is not available from the node.'
    }

    $apiOrigin = "http://127.0.0.1:$($hostPorts['api'])"
    $apiReady = Test-HttpJson "$apiOrigin/readyz"
    if (-not ($apiReady.Status -eq 200 -and $null -ne $apiReady.Body -and [string]$apiReady.Body.status -eq 'ready')) {
        throw "readiness: control plane /readyz returned HTTP $($apiReady.Status)."
    }
    $contract = Test-HttpJson "$apiOrigin/v1/version"
    if (-not ($contract.Status -eq 200 -and $null -ne $contract.Body -and [string]$contract.Body.service -eq 'control-plane')) {
        throw "contract: control plane /v1/version returned HTTP $($contract.Status)."
    }

    $nodeOrigin = "http://127.0.0.1:$($hostPorts['node'])"
    $nodeReady = Test-HttpJson "$nodeOrigin/readyz"
    if (-not ($nodeReady.Status -eq 200 -and $null -ne $nodeReady.Body -and [string]$nodeReady.Body.status -eq 'ready' -and [string]$nodeReady.Body.backend -eq 'nerdctl' -and [string]$nodeReady.Body.nodeId -eq "deos-formal-$($script:Instance)")) {
        throw "readiness: node /readyz did not report the expected nerdctl node."
    }

    $gatewayOrigin = "http://127.0.0.1:$($hostPorts['gateway'])"
    $gatewayReady = Test-HttpJson "$gatewayOrigin/readyz"
    if (-not ($gatewayReady.Status -eq 200 -and $null -ne $gatewayReady.Body -and [string]$gatewayReady.Body.status -eq 'ok' -and [int]$gatewayReady.Body.models -ge 1)) {
        throw "readiness: scheduled gateway /readyz returned HTTP $($gatewayReady.Status)."
    }

    $metric = Read-ScheduledMetric
    $metricAvailable = [bool]$metric.Ok
    $metricReason = if ($metric.Ok) { '' } else { [string]$metric.Error }

    return [pscustomobject]@{
        Ownership = [ordered]@{
            containers = @($containerRecords)
            network = $true
            volumes = @($volumeNames)
        }
        Ports = [ordered]@{
            loopbackOnly = $true
            hostPorts = $hostPorts
            fixturePublished = $false
        }
        Fixture = [ordered]@{
            image = $fixtureImage
            imageId = $fixtureImageId
            imagePinned = $true
            networkAlias = $true
            workers = 2
            feed = $true
        }
        ScheduledMetric = [ordered]@{
            checked = $true
            available = $metricAvailable
            reason = $metricReason
        }
        HostPorts = $hostPorts
    }
}

function Invoke-SoakSample {
    param(
        [int]$Index,
        [datetime]$DueUtc,
        [System.Collections.IDictionary]$HostPorts,
        [bool]$ScheduledMetricAvailable,
        [string]$MetricUnavailableReason,
        [System.Collections.IDictionary]$ContainerNames,
        [datetime]$SamplingStartedUtc
    )

    $utc = [DateTime]::UtcNow
    $failures = [System.Collections.Generic.List[string]]::new()
    $checks = [ordered]@{}

    $apiOrigin = "http://127.0.0.1:$($HostPorts['api'])"
    $nodeOrigin = "http://127.0.0.1:$($HostPorts['node'])"
    $gatewayOrigin = "http://127.0.0.1:$($HostPorts['gateway'])"

    $apiReady = Test-HttpJson "$apiOrigin/readyz"
    $apiReadyOk = ($apiReady.Status -eq 200) -and ($null -ne $apiReady.Body) -and ([string]$apiReady.Body.status -eq 'ready')
    if (-not $apiReadyOk) { $failures.Add('controlPlaneReady') | Out-Null }
    $checks['controlPlaneReady'] = [ordered]@{ ok = $apiReadyOk; httpStatus = $apiReady.Status; error = $apiReady.Error }

    $contract = Test-HttpJson "$apiOrigin/v1/version"
    $service = $null
    $version = $null
    $contractOk = $false
    if ($contract.Status -eq 200 -and $null -ne $contract.Body) {
        $service = [string]$contract.Body.service
        $version = [string]$contract.Body.version
        $contractOk = ($service -eq 'control-plane') -and ($version -match '^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$') -and ($contract.ContentType -match 'application/json')
    }
    if (-not $contractOk) { $failures.Add('controlPlaneContract') | Out-Null }
    $checks['controlPlaneContract'] = [ordered]@{ ok = $contractOk; httpStatus = $contract.Status; service = $service; version = $version; error = $contract.Error }

    $nodeReady = Test-HttpJson "$nodeOrigin/readyz"
    $backend = $null
    $nodeId = $null
    $nodeOk = $false
    if ($nodeReady.Status -eq 200 -and $null -ne $nodeReady.Body) {
        $backend = [string]$nodeReady.Body.backend
        $nodeId = [string]$nodeReady.Body.nodeId
        $nodeOk = ([string]$nodeReady.Body.status -eq 'ready') -and ($backend -eq 'nerdctl') -and ($nodeId -eq "deos-formal-$($script:Instance)")
    }
    if (-not $nodeOk) { $failures.Add('nodeReady') | Out-Null }
    $checks['nodeReady'] = [ordered]@{ ok = $nodeOk; httpStatus = $nodeReady.Status; backend = $backend; nodeId = $nodeId; error = $nodeReady.Error }

    $gatewayReady = Test-HttpJson "$gatewayOrigin/readyz"
    $models = 0
    $upstreams = 0
    $gatewayOk = $false
    if ($gatewayReady.Status -eq 200 -and $null -ne $gatewayReady.Body) {
        $models = [int]$gatewayReady.Body.models
        $upstreams = [int]$gatewayReady.Body.upstreams
        $gatewayOk = ([string]$gatewayReady.Body.status -eq 'ok') -and ($models -ge 1) -and ($upstreams -ge 1)
    }
    if (-not $gatewayOk) { $failures.Add('gatewayReady') | Out-Null }
    $checks['gatewayReady'] = [ordered]@{ ok = $gatewayOk; httpStatus = $gatewayReady.Status; models = $models; upstreams = $upstreams; error = $gatewayReady.Error }

    $workers = Invoke-NodeExec @('sh', '-ec', $script:workerProbeCommand)
    $pids = @($workers.Output -split '\s+' | Where-Object { $_ -match '^\d+$' })
    $workersOk = ($workers.ExitCode -eq 0) -and ($pids.Count -eq 2) -and (@($pids | Sort-Object -Unique).Count -eq 2)
    if (-not $workersOk) { $failures.Add('workers') | Out-Null }
    $checks['workers'] = [ordered]@{ ok = $workersOk; count = $pids.Count }

    $feed = Invoke-NodeExec @('wget', '-qO-', 'http://deos-formal-fixture:8080/feed.xml')
    $feedOk = ($feed.ExitCode -eq 0) -and $feed.Output.Contains('https://news.example.test/formal/scheduled-brief') -and $feed.Output.Contains('<rss')
    if (-not $feedOk) { $failures.Add('fixtureFeed') | Out-Null }
    $checks['fixtureFeed'] = [ordered]@{ ok = $feedOk }

    if ($ScheduledMetricAvailable) {
        $metric = Read-ScheduledMetric
        if (-not $metric.Ok) { $failures.Add('scheduledMetric') | Out-Null }
        $metricEntry = [ordered]@{ checked = $true; ok = $metric.Ok; error = $metric.Error }
        if ($metric.Ok) {
            foreach ($key in $metric.Values.Keys) { $metricEntry[$key] = $metric.Values[$key] }
        }
        $checks['scheduledMetric'] = $metricEntry
    } else {
        $checks['scheduledMetric'] = [ordered]@{ checked = $false; available = $false; reason = $MetricUnavailableReason }
    }

    $containerRows = [System.Collections.Generic.List[object]]::new()
    $stateFormat = '{{index .Config.Labels "deos.formal.instance"}}|{{.State.Status}}|{{.RestartCount}}|{{.State.StartedAt}}'
    foreach ($role in $ContainerNames.Keys) {
        $name = [string]($ContainerNames[$role])
        $row = [ordered]@{
            role = $role
            name = $name
            ok = $false
            status = $null
            restartCount = $null
            startedUtc = $null
            error = $null
            metricsAvailable = $false
            rss = $null
            rssBytes = $null
            memoryPercent = $null
            cpuPercent = $null
            pids = $null
        }
        $state = Invoke-DockerRaw @('inspect', '--format', $stateFormat, $name)
        if ($state.ExitCode -ne 0) {
            $row['error'] = 'container could not be inspected'
            $failures.Add("container:$role") | Out-Null
            $containerRows.Add($row) | Out-Null
            continue
        }
        $parts = $state.Output -split '\|', 4
        if ($parts.Count -ne 4) {
            $row['error'] = 'unexpected inspect output'
            $failures.Add("container:$role") | Out-Null
            $containerRows.Add($row) | Out-Null
            continue
        }
        $owner = $parts[0]
        $status = $parts[1]
        $row['status'] = $status
        $row['startedUtc'] = $parts[3]
        $restartCount = 0
        if ([int]::TryParse($parts[2], [ref]$restartCount)) { $row['restartCount'] = $restartCount }
        if ($owner -ne $script:Instance) {
            $row['error'] = 'ownership label mismatch'
        } elseif ($status -ne 'running') {
            $row['error'] = "state $status"
        } else {
            $row['ok'] = $true
        }
        if (-not $row['ok']) { $failures.Add("container:$role") | Out-Null }
        $containerRows.Add($row) | Out-Null
    }

    $stats = Get-ContainerStats @($ContainerNames.Values)
    foreach ($row in $containerRows) {
        $rowName = [string]$row['name']
        $entry = $stats[$rowName]
        if ($null -ne $entry) {
            $row['metricsAvailable'] = $true
            $row['rss'] = [string]$entry.MemUsage
            $row['rssBytes'] = Convert-MemoryToBytes ([string]$entry.MemUsage)
            $row['memoryPercent'] = Convert-Percent ([string]$entry.MemPerc)
            $row['cpuPercent'] = Convert-Percent ([string]$entry.CPUPerc)
            $pidsText = [string]$entry.PIDs
            if ($pidsText -match '^\d+$') { $row['pids'] = [int]$pidsText }
        }
    }

    $ok = $failures.Count -eq 0
    $line = [ordered]@{
        type = 'sample'
        sample = $Index
        plannedUtc = (Format-Utc $DueUtc)
        utc = (Format-Utc $utc)
        elapsedSeconds = [math]::Round(($utc - $SamplingStartedUtc).TotalSeconds, 3)
        driftSeconds = [math]::Round(($utc - $DueUtc).TotalSeconds, 3)
        pinnedHead = $script:pinnedHeadNormalized
        ok = $ok
        failures = @($failures)
        probes = $checks
        metrics = [ordered]@{
            statsAvailable = ($stats.Count -gt 0)
            containers = @($containerRows)
        }
    }
    return [pscustomobject]@{ Ok = $ok; Failures = @($failures); Line = $line }
}

$runStartedUtc = [DateTime]::UtcNow
try {
    $stream = [IO.File]::Open($reportFull, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
    $stream.Dispose()
} catch {
    throw "Could not create the report file '$reportFull'. Choose an existing directory and a new .jsonl path. $($_.Exception.Message)"
}

$fatal = $null
$completed = $false
$aborted = $false
$collectedSamples = 0
$failedSamples = 0
$firstFailureUtc = $null
$lastFailureUtc = $null
$headerWritten = $false
$preflightReported = $false
$samplingStartedUtc = $null
$exitCode = 1

try {
    $docker = Resolve-DockerHost
    $script:dockerExe = $docker.Exe
    $script:dockerEndpoint = $docker.Endpoint

    $engineResult = Invoke-DockerRaw @('version', '--format', '{{.Server.Os}}/{{.Server.Arch}}')
    if ($engineResult.ExitCode -ne 0) {
        throw 'engine: could not read the Docker server version.'
    }
    $engineValue = $engineResult.Output
    if ($engineValue -ne 'linux/amd64') {
        throw "engine: expected linux/amd64, found '$engineValue'."
    }

    Write-ReportLine ([ordered]@{
        type = 'header'
        schema = 'qiyao-release-soak/v1'
        instance = $Instance
        pinnedHead = $pinnedHeadNormalized
        startedUtc = (Format-Utc $runStartedUtc)
        durationSeconds = $durationSeconds
        sampleSeconds = $SampleSeconds
        plannedSamples = $plannedSamples
        reportPath = $reportFull
        docker = [ordered]@{ source = $docker.Source; endpointKind = 'npipe'; contextName = $docker.ContextName }
        engine = $engineValue
        expectations = [ordered]@{
            instancePattern = '^qiyao-scheduled-[a-z0-9-]{1,20}$'
            nodeBackend = 'nerdctl'
            nodeId = "deos-formal-$Instance"
            fixtureImage = $fixtureImageExpectation
            fixtureFeedOrigin = 'http://deos-formal-fixture:8080'
            controlPlaneContract = 'GET /v1/version'
        }
    })
    $headerWritten = $true

    $preflight = Get-SoakPreflight
    Write-ReportLine ([ordered]@{
        type = 'preflight'
        utc = (Format-Utc ([DateTime]::UtcNow))
        ok = $true
        ownership = $preflight.Ownership
        ports = $preflight.Ports
        fixture = $preflight.Fixture
        scheduledMetric = $preflight.ScheduledMetric
    })
    $preflightReported = $true

    $metricAvailable = [bool]($preflight.ScheduledMetric['available'])
    $metricReason = [string]($preflight.ScheduledMetric['reason'])
    $hostPorts = $preflight.HostPorts

    Write-Output "Soak instance: $Instance"
    Write-Output "Pinned head: $pinnedHeadNormalized"
    Write-Output "Report: $reportFull"
    Write-Output "Duration: $durationSeconds s, sample period: $SampleSeconds s, planned samples: $plannedSamples"
    if ($metricAvailable) {
        Write-Output 'Scheduled fixture metric: /counts available (read-only).'
    } else {
        Write-Output "Scheduled fixture metric: not available, skipped ($metricReason)."
    }

    $samplingStartedUtc = [DateTime]::UtcNow
    for ($index = 0; $index -lt $plannedSamples; $index++) {
        $dueUtc = $samplingStartedUtc.AddSeconds($index * $SampleSeconds)
        $waitMilliseconds = ($dueUtc - [DateTime]::UtcNow).TotalMilliseconds
        if ($waitMilliseconds -gt 0) {
            Start-Sleep -Milliseconds ([int][math]::Ceiling($waitMilliseconds))
        }
        $sample = Invoke-SoakSample -Index ($index + 1) -DueUtc $dueUtc -HostPorts $hostPorts -ScheduledMetricAvailable $metricAvailable -MetricUnavailableReason $metricReason -ContainerNames $containerNames -SamplingStartedUtc $samplingStartedUtc
        Write-ReportLine $sample.Line
        $collectedSamples++
        $sampleUtcText = Format-Utc ([DateTime]::UtcNow)
        if ($sample.Ok) {
            Write-Output "[$sampleUtcText] sample $($index + 1)/$plannedSamples ok"
        } else {
            $failedSamples++
            if ($null -eq $firstFailureUtc) { $firstFailureUtc = $sampleUtcText }
            $lastFailureUtc = $sampleUtcText
            Write-Output "[$sampleUtcText] sample $($index + 1)/$plannedSamples FAILED: $($sample.Failures -join ', ')"
            if ($FailFast) {
                $aborted = $true
                break
            }
        }
    }
    $completed = (-not $aborted) -and ($collectedSamples -eq $plannedSamples)
} catch {
    $fatal = Format-Error $_.Exception.Message
    if ($headerWritten -and -not $preflightReported) {
        try {
            Write-ReportLine ([ordered]@{
                type = 'preflight'
                utc = (Format-Utc ([DateTime]::UtcNow))
                ok = $false
                error = $fatal
            })
            $preflightReported = $true
        } catch {
            # The summary line below records the report write failure.
        }
    }
} finally {
    $finishedUtc = [DateTime]::UtcNow
    $exitCode = if ($null -ne $fatal -or $failedSamples -gt 0 -or -not $completed) { 1 } else { 0 }
    $reportBytes = 0
    try { $reportBytes = (Get-Item -LiteralPath $reportFull).Length } catch {}
    $samplingStartedUtcText = if ($null -eq $samplingStartedUtc) { $null } else { Format-Utc $samplingStartedUtc }
    $summary = [ordered]@{
        type = 'summary'
        schema = 'qiyao-release-soak/v1'
        instance = $Instance
        pinnedHead = $pinnedHeadNormalized
        startedUtc = (Format-Utc $runStartedUtc)
        samplingStartedUtc = $samplingStartedUtcText
        finishedUtc = (Format-Utc $finishedUtc)
        durationSeconds = $durationSeconds
        sampleSeconds = $SampleSeconds
        plannedSamples = $plannedSamples
        collectedSamples = $collectedSamples
        failedSamples = $failedSamples
        firstFailureUtc = $firstFailureUtc
        lastFailureUtc = $lastFailureUtc
        completed = $completed
        aborted = $aborted
        error = $fatal
        reportBytes = $reportBytes
        exitCode = $exitCode
    }
    try {
        Write-ReportLine $summary
        $reportBytes = (Get-Item -LiteralPath $reportFull).Length
    } catch {
        $exitCode = 1
        Write-Output "Could not append the summary line: $(Format-Error $_.Exception.Message)"
    }
    Write-Output ''
    Write-Output 'Qiyao release soak summary'
    Write-Output "  instance: $Instance"
    Write-Output "  pinned head: $pinnedHeadNormalized"
    Write-Output "  report: $reportFull ($reportBytes bytes)"
    Write-Output "  samples: $collectedSamples collected, $plannedSamples planned, $failedSamples failed"
    Write-Output "  completed: $completed, aborted: $aborted"
    if ($fatal) { Write-Output "  error: $fatal" }
    if ($exitCode -eq 0) {
        Write-Output '  result: PASS'
    } else {
        Write-Output '  result: FAIL'
    }
}

exit $exitCode
