<#
.SYNOPSIS
Run the real Linux workspace browser smoke test in a new local instance.

.DESCRIPTION
Builds the current checkout, uses the seeded demo account and an internal
model fixture, then stops this instance with its diagnostic volumes intact.
Requires Windows Docker Desktop in Linux container mode and Playwright Chromium.
#>
param(
    [string]$ArtifactCacheDirectory,
    [string]$GoModuleCache,
    [string]$ChromiumExecutable,
    [string]$NetworkSubnet,
    [switch]$VerifyScheduledBrief,
    [switch]$VerifyEnterpriseDemo,
    [switch]$VideoFixture,
    [switch]$TranscriptionFixture,
    [ValidateSet('scheduled-brief.spec.ts', 'document-apps.spec.ts', 'daily-apps.spec.ts',
        'knowledge-apps.spec.ts', 'operations-apps.spec.ts', 'practice-apps.spec.ts',
        'video-generation-app.spec.ts', 'whiteboard-app.spec.ts', 'team-apps.spec.ts',
        'meeting-app.spec.ts', 'media-interoperability.spec.ts', 'workflow-apps.spec.ts',
        'creative-apps.spec.ts', 'final-apps.spec.ts')]
    [string[]]$OfficialAppSpec,
    [ValidateSet('first-run.spec.ts', 'enterprise-qa-escalation.spec.ts', 'night-order.spec.ts',
        'weekly-policy.spec.ts', 'scheduled-no-news.spec.ts', 'scheduled-retry.spec.ts')]
    [string[]]$EnterpriseDemoSpec,
    [switch]$VerifyAccessAndProgramSwitch,
    [switch]$VerifyStopRecovery,
    [switch]$VerifyRevocation,
    [switch]$VerifyWorkspaceIdle
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'This smoke test requires PowerShell 7 on Windows with Docker Desktop.' }
if (($VideoFixture -or $TranscriptionFixture -or $OfficialAppSpec) -and -not $VerifyScheduledBrief) {
    throw 'The official app suites and media fixtures require -VerifyScheduledBrief.'
}
if ($VerifyEnterpriseDemo -and -not $VerifyScheduledBrief) {
    throw '-VerifyEnterpriseDemo requires -VerifyScheduledBrief.'
}
if ($EnterpriseDemoSpec -and -not $VerifyEnterpriseDemo) {
    throw '-EnterpriseDemoSpec requires -VerifyEnterpriseDemo.'
}

$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$launcher = Join-Path $PSScriptRoot 'formal-linux.ps1'
$playwright = Join-Path $repo 'node_modules/@playwright/test/cli.js'
if (-not (Test-Path -LiteralPath $playwright -PathType Leaf)) {
    throw 'Run npm ci and npx playwright install chromium from the repository root first.'
}
$enterpriseDemoSpecs = @()
if ($VerifyEnterpriseDemo) {
    $enterpriseDemoSpecs = @(
        'first-run.spec.ts', 'enterprise-qa-escalation.spec.ts', 'night-order.spec.ts',
        'weekly-policy.spec.ts', 'scheduled-no-news.spec.ts', 'scheduled-retry.spec.ts'
    )
    if ($EnterpriseDemoSpec) {
        $selectedEnterpriseDemoSpecs = @($EnterpriseDemoSpec | Select-Object -Unique)
        if ($selectedEnterpriseDemoSpecs.Count -ne $EnterpriseDemoSpec.Count) {
            Write-Output 'Repeated -EnterpriseDemoSpec selectors were collapsed; each selected spec runs once.'
        }
        $enterpriseDemoSpecs = $selectedEnterpriseDemoSpecs
    }
    $missingEnterpriseDemoSpecs = @($enterpriseDemoSpecs | Where-Object {
        -not (Test-Path -LiteralPath (Join-Path $repo "tests/formal-workspace/$_") -PathType Leaf)
    })
    if ($missingEnterpriseDemoSpecs.Count -gt 0) {
        throw "Enterprise demo spec not found: $($missingEnterpriseDemoSpecs -join ', '). Merge the spec before enabling -VerifyEnterpriseDemo, or select available specs with -EnterpriseDemoSpec."
    }
}
$nodeExe = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$chromiumEnv = @{}
if ($ChromiumExecutable) {
    $browser = Get-Item -LiteralPath $ChromiumExecutable
    if ($browser.PSIsContainer -or $browser.PSProvider.Name -ne 'FileSystem') {
        throw 'Set -ChromiumExecutable to a Chromium executable file.'
    }
    $chromiumEnv.DEOS_FORMAL_WORKSPACE_CHROMIUM_EXECUTABLE = $browser.FullName
}

function Invoke-PlaywrightNode([string[]]$Arguments, [string]$Failure, [hashtable]$Variables = @{}) {
    $startInfo = [Diagnostics.ProcessStartInfo]::new($nodeExe)
    $startInfo.WorkingDirectory = $repo
    $startInfo.UseShellExecute = $false
    foreach ($argument in $Arguments) { $startInfo.ArgumentList.Add($argument) }
    $startInfo.Environment.Remove('DEOS_FORMAL_WORKSPACE_CHROMIUM_EXECUTABLE') | Out-Null
    foreach ($name in $Variables.Keys) { $startInfo.Environment[$name] = $Variables[$name] }

    $process = [Diagnostics.Process]::Start($startInfo)
    try {
        $process.WaitForExit()
        if ($process.ExitCode -ne 0) { throw "$Failure (exit $($process.ExitCode))." }
    } finally {
        $process.Dispose()
    }
}

$checkChromium = @'
const { chromium } = require('@playwright/test');
const executablePath = process.env.DEOS_FORMAL_WORKSPACE_CHROMIUM_EXECUTABLE;
chromium.launch({ executablePath }).then((browser) => browser.close()).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
'@
Invoke-PlaywrightNode @('--eval', $checkChromium) 'Could not open Chromium. Run npx playwright install chromium or set -ChromiumExecutable' $chromiumEnv

# Hold the reservations together so the instance gets distinct loopback ports.
$portCount = if ($VerifyScheduledBrief) { 5 } else { 4 }
$listeners = [Collections.Generic.List[Net.Sockets.TcpListener]]::new()
try {
    $ports = @(for ($index = 0; $index -lt $portCount; $index++) {
        $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
        $listeners.Add($listener)
        $listener.Start()
        $listener.LocalEndpoint.Port
    })
} finally {
    foreach ($listener in $listeners) { $listener.Stop() }
}

$launch = @{
    Instance = "smoke-$([Guid]::NewGuid().ToString('N').Substring(0, 12))"
    WebPort = $ports[0]
    ApiPort = $ports[1]
    NodePort = $ports[2]
    DatabasePort = $ports[3]
}
$cacheOptions = @{}
if ($ArtifactCacheDirectory) { $cacheOptions.ArtifactCacheDirectory = $ArtifactCacheDirectory }
if ($GoModuleCache) { $cacheOptions.GoModuleCache = $GoModuleCache }
if ($NetworkSubnet) { $launch.NetworkSubnet = $NetworkSubnet }
if ($VerifyScheduledBrief) {
    $launch.Instance = "qiyao-scheduled-$([Guid]::NewGuid().ToString('N').Substring(0, 12))"
    $launch.GatewayPort = $ports[4]
    $launch.ScheduledBrief = $true
    $launch.VideoFixture = [bool]$VideoFixture
    $launch.TranscriptionFixture = [bool]$TranscriptionFixture
}
if ($VerifyWorkspaceIdle) { $launch.WorkspaceIdle = $true }
if ($VerifyAccessAndProgramSwitch) { $cacheOptions.ProgramImage = 'python:3.12-alpine' }

$browserEnv = $chromiumEnv + @{
    DEOS_WORKSPACE_E2E_URL = "http://127.0.0.1:$($launch.WebPort)"
    DEOS_WORKSPACE_E2E_NODE_URL = "http://127.0.0.1:$($launch.NodePort)"
    DEOS_WORKSPACE_E2E_EMAIL = 'demo@deos.local'
    DEOS_WORKSPACE_E2E_PASSWORD = 'demo1234'
}

Write-Output "Starting isolated workspace smoke instance $($launch.Instance)."
& $launcher -Action Start @launch @cacheOptions
$smokeFailed = $false
try {
    if ($VerifyScheduledBrief) {
        $scheduledEnv = $browserEnv + @{ DEOS_FORMAL_SCHEDULED_INSTANCE = $launch.Instance }
        if ($VideoFixture) { $scheduledEnv.DEOS_FORMAL_VIDEO_FIXTURE = '1' }
        if ($TranscriptionFixture) { $scheduledEnv.DEOS_FORMAL_TRANSCRIPTION_FIXTURE = '1' }
        $officialAppSpecs = @(
            'scheduled-brief.spec.ts', 'document-apps.spec.ts', 'daily-apps.spec.ts',
            'knowledge-apps.spec.ts', 'operations-apps.spec.ts', 'practice-apps.spec.ts',
            'whiteboard-app.spec.ts', 'team-apps.spec.ts', 'creative-apps.spec.ts',
            'workflow-apps.spec.ts', 'final-apps.spec.ts', 'media-interoperability.spec.ts'
        )
        if ($VideoFixture) { $officialAppSpecs += 'video-generation-app.spec.ts' }
        if ($TranscriptionFixture) { $officialAppSpecs += 'meeting-app.spec.ts' }
        if ($OfficialAppSpec) { $officialAppSpecs = $OfficialAppSpec }
        $officialAppArguments = @($playwright, 'test', '--config=playwright.formal-workspace.config.ts') + $officialAppSpecs
        Invoke-PlaywrightNode $officialAppArguments 'Official app smoke failed' $scheduledEnv
        if ($VerifyEnterpriseDemo) {
            # Keep the primary install-oriented suite first; these demos tolerate
            # markets that the primary suite already installed from.
            $enterpriseDemoArguments = @($playwright, 'test', '--config=playwright.formal-workspace.config.ts') + $enterpriseDemoSpecs
            Invoke-PlaywrightNode $enterpriseDemoArguments 'Enterprise demo smoke failed' $scheduledEnv
        }
    } else {
        Invoke-PlaywrightNode @($playwright, 'test', '--config=playwright.formal-workspace.config.ts', 'workspace.spec.ts') 'Workspace smoke failed' $browserEnv
    }
    $scenarioEnv = $browserEnv + @{ DEOS_FORMAL_INSTANCE = $launch.Instance }
    if ($VerifyAccessAndProgramSwitch) {
        $p1Tests = Join-Path $repo 'tests/formal-workspace/access-and-program-switch.test.mjs'
        Invoke-PlaywrightNode @('--test', $p1Tests) 'Workspace access and program switch smoke failed' $scenarioEnv
    }
    if ($VerifyStopRecovery) {
        $stopRecoveryTests = Join-Path $repo 'tests/formal-workspace/stop-recovery.test.mjs'
        Invoke-PlaywrightNode @('--test', $stopRecoveryTests) 'Workspace stop recovery smoke failed' $scenarioEnv
    }
    if ($VerifyRevocation) {
        Invoke-PlaywrightNode @($playwright, 'test', '--config=playwright.formal-workspace.config.ts', 'revocation.spec.ts') 'Workspace revocation smoke failed' $scenarioEnv
    }
    if ($VerifyWorkspaceIdle) {
        Invoke-PlaywrightNode @($playwright, 'test', '--config=playwright.formal-workspace.config.ts', 'workspace-idle.spec.ts') 'Workspace idle smoke failed' $scenarioEnv
    }
} catch {
    $smokeFailed = $true
    throw
} finally {
    try {
        & $launcher -Action Stop @launch
    } catch {
        if (-not $smokeFailed) { throw }
        Write-Warning "Could not stop smoke instance $($launch.Instance): $_"
    }
}
