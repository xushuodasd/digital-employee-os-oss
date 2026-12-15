# Only sourced by formal-linux.ps1 for the isolated scheduled-brief profile.
function New-FormalFixtureCertificate([string]$Directory) {
    New-Item -ItemType Directory -Path $Directory -Force | Out-Null
    $certFile = Join-Path $Directory 'ca.pem'
    $keyFile = Join-Path $Directory 'key.pem'
    if ((Test-Path -LiteralPath $certFile) -and (Test-Path -LiteralPath $keyFile)) { return }

    $key = [Security.Cryptography.RSA]::Create(2048)
    try {
        $request = [Security.Cryptography.X509Certificates.CertificateRequest]::new(
            'CN=deos-formal-fixture', $key, [Security.Cryptography.HashAlgorithmName]::SHA256,
            [Security.Cryptography.RSASignaturePadding]::Pkcs1
        )
        $names = [Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
        $names.AddDnsName('deos-formal-fixture')
        $request.CertificateExtensions.Add($names.Build())
        $now = [DateTimeOffset]::UtcNow
        $certificate = $request.CreateSelfSigned($now.AddMinutes(-5), $now.AddYears(1))
        try {
            [IO.File]::WriteAllText($certFile, $certificate.ExportCertificatePem())
            [IO.File]::WriteAllText($keyFile, $key.ExportPkcs8PrivateKeyPem())
        } finally {
            $certificate.Dispose()
        }
    } finally {
        $key.Dispose()
    }
}

function Publish-FormalFixtureModel(
    [int]$Port, [string]$InternalToken, [switch]$IncludeVideo, [switch]$IncludeTranscription
) {
    $origin = "http://127.0.0.1:$Port"
    $headers = @{ 'X-Internal-Token' = $InternalToken }
    $operations = "$origin/internal/v1/model-operations"
    $snapshot = Invoke-RestMethod $operations -Headers $headers -TimeoutSec 5
    $briefModel = @($snapshot.models | Where-Object { $_.id -eq 'formal-brief' }) | Select-Object -First 1
    $fastModel = @($snapshot.models | Where-Object { $_.id -eq 'deos-fast' }) | Select-Object -First 1
    $fastRoute = if ($fastModel) {
        @($fastModel.routes | Where-Object { $_.id -eq 'fixture-fast-route' }) | Select-Object -First 1
    }
    $briefReady = $snapshot.models.Count -ge 2 -and $snapshot.channels.Count -ge 1 -and
        $briefModel -and $briefModel.enabled -and $snapshot.models[0].id -eq 'formal-brief' -and
        $fastModel -and $fastModel.enabled -and $fastRoute -and
        $fastRoute.channelId -eq 'formal-fixture' -and $fastRoute.endpointId -eq 'fixture-origin' -and
        $fastRoute.credentialId -eq 'fixture-key' -and $fastRoute.upstreamModel -eq 'formal-fixture' -and
        $snapshot.channels[0].endpoints[0].url -eq 'https://deos-formal-fixture:8443/v1'
    $videoReady = @($snapshot.models | Where-Object { $_.id -eq 'formal-video' -and $_.enabled }).Count -eq 1 -and
        @($snapshot.channels | Where-Object { $_.id -eq 'formal-minimax' -and
            $_.endpoints[0].url -eq 'https://deos-formal-fixture:8443' }).Count -eq 1
    $transcriptionReady = @($snapshot.models | Where-Object { $_.id -eq 'formal-transcription' -and $_.enabled }).Count -eq 1 -and
        @($snapshot.channels | Where-Object { $_.id -eq 'formal-asr' -and
            $_.endpoints[0].url -eq 'https://deos-formal-fixture:8443' }).Count -eq 1
    $expectedModels = 2 + [int][bool]$IncludeVideo + [int][bool]$IncludeTranscription
    $expectedChannels = 1 + [int][bool]$IncludeVideo + [int][bool]$IncludeTranscription
    if ($briefReady -and $snapshot.models.Count -eq $expectedModels -and
        $snapshot.channels.Count -eq $expectedChannels -and
        (-not $IncludeVideo -or $videoReady) -and (-not $IncludeTranscription -or $transcriptionReady)) { return }
    $config = @{
        revision = $snapshot.revision
        channels = @(@{
            id = 'formal-fixture'
            name = 'Local brief fixture'
            protocol = 'openai_compatible'
            endpoints = @(@{ id = 'fixture-origin'; url = 'https://deos-formal-fixture:8443/v1' })
            credentials = @(@{ id = 'fixture-key'; label = 'Fixture key'; endpointId = 'fixture-origin' })
        })
        models = @(
            @{
                id = 'formal-brief'
                displayName = 'Local brief fixture'
                enabled = $false
                maxOutputTokens = 256
                contextTokens = 4096
                capabilities = @('chat')
                prices = @(
                    @{ capability = 'chat'; unit = 'input_tokens_1k'; pointsMicros = 1000000 }
                    @{ capability = 'chat'; unit = 'output_tokens_1k'; pointsMicros = 1000000 }
                )
                routes = @(@{
                    id = 'fixture-route'
                    channelId = 'formal-fixture'
                    endpointId = 'fixture-origin'
                    credentialId = 'fixture-key'
                    upstreamModel = 'formal-fixture'
                    capabilities = @('chat')
                    prices = @()
                })
            },
            @{
                id = 'deos-fast'
                displayName = 'Local fast task fixture'
                enabled = $false
                maxOutputTokens = 256
                contextTokens = 4096
                capabilities = @('chat')
                prices = @(
                    @{ capability = 'chat'; unit = 'input_tokens_1k'; pointsMicros = 1000000 }
                    @{ capability = 'chat'; unit = 'output_tokens_1k'; pointsMicros = 1000000 }
                )
                routes = @(@{
                    id = 'fixture-fast-route'
                    channelId = 'formal-fixture'
                    endpointId = 'fixture-origin'
                    credentialId = 'fixture-key'
                    upstreamModel = 'formal-fixture'
                    capabilities = @('chat')
                    prices = @()
                })
            }
        )
    }
    if ($IncludeVideo) {
        $config.channels += @{
            id = 'formal-minimax'
            name = 'Local MiniMax video fixture'
            protocol = 'minimax'
            endpoints = @(@{ id = 'video-fixture-origin'; url = 'https://deos-formal-fixture:8443' })
            credentials = @(@{ id = 'video-fixture-key'; label = 'Fixture key'; endpointId = 'video-fixture-origin' })
        }
        $videoIndex = $config.models.Count
        $config.models += @{
            id = 'formal-video'
            displayName = 'MiniMax H3 本地模拟'
            enabled = $false
            capabilities = @('video_generation')
            prices = @(
                @{ capability = 'video_generation'; unit = 'video_768p_second'; pointsMicros = 1000000 }
                @{ capability = 'video_generation'; unit = 'video_2k_second'; pointsMicros = 2000000 }
            )
            routes = @(@{
                id = 'video-fixture-route'
                channelId = 'formal-minimax'
                endpointId = 'video-fixture-origin'
                credentialId = 'video-fixture-key'
                upstreamModel = 'MiniMax-H3'
                capabilities = @('video_generation')
                prices = @()
            })
        }
    }
    if ($IncludeTranscription) {
        $config.channels += @{
            id = 'formal-asr'
            name = 'Local meeting audio fixture'
            protocol = 'openai'
            endpoints = @(@{ id = 'asr-fixture-origin'; url = 'https://deos-formal-fixture:8443' })
            credentials = @(@{ id = 'asr-fixture-key'; label = 'Fixture key'; endpointId = 'asr-fixture-origin' })
        }
        $transcriptionIndex = $config.models.Count
        $config.models += @{
            id = 'formal-transcription'
            displayName = '会议转写本地模拟'
            enabled = $false
            capabilities = @('transcription')
            prices = @(@{ capability = 'transcription'; unit = 'minute'; pointsMicros = 500000 })
            routes = @(@{
                id = 'asr-fixture-route'
                channelId = 'formal-asr'
                endpointId = 'asr-fixture-origin'
                credentialId = 'asr-fixture-key'
                upstreamModel = 'formal-asr-fixture'
                capabilities = @('transcription')
                prices = @()
            })
        }
    }
    $saved = Invoke-RestMethod $operations -Method Put -Headers $headers -ContentType 'application/json' `
        -Body (ConvertTo-Json $config -Depth 12 -Compress) -TimeoutSec 5
    $syntheticCredential = @{ revision = $saved.revision; apiKey = 'local-formal-fixture-only' }
    Invoke-RestMethod "$operations/credentials/fixture-key" -Method Put -Headers $headers -ContentType 'application/json' `
        -Body (ConvertTo-Json $syntheticCredential -Compress) -TimeoutSec 5 | Out-Null
    Invoke-RestMethod "$operations/test" -Method Post -Headers $headers -ContentType 'application/json' `
        -Body '{"routeId":"fixture-route","capability":"chat"}' -TimeoutSec 15 | Out-Null
    Invoke-RestMethod "$operations/test" -Method Post -Headers $headers -ContentType 'application/json' `
        -Body '{"routeId":"fixture-fast-route","capability":"chat"}' -TimeoutSec 15 | Out-Null
    if ($IncludeVideo) {
        $current = Invoke-RestMethod $operations -Headers $headers -TimeoutSec 5
        $syntheticCredential.revision = $current.revision
        Invoke-RestMethod "$operations/credentials/video-fixture-key" -Method Put -Headers $headers -ContentType 'application/json' `
            -Body (ConvertTo-Json $syntheticCredential -Compress) -TimeoutSec 5 | Out-Null
        $current = Invoke-RestMethod $operations -Headers $headers -TimeoutSec 5
        $probeInput = @{
            routeId = 'video-fixture-route'
            capability = 'video_generation'
            expectedRevision = $current.revision
        } | ConvertTo-Json -Compress
        $probe = $null
        for ($attempt = 0; $attempt -lt 6; $attempt++) {
            $probe = Invoke-RestMethod "$operations/test" -Method Post -Headers $headers `
                -ContentType 'application/json' -Body $probeInput -TimeoutSec 15 -ResponseHeadersVariable probeHeaders
            if ($probe.status -eq 'verified') { break }
            if ($probe.status -ne 'running') { throw 'The local MiniMax video route did not start.' }
            $seconds = [int]($probeHeaders['Retry-After'] | Select-Object -First 1)
            if ($seconds -le 0 -or $seconds -gt 5) { throw 'The local video retry interval was invalid.' }
            Start-Sleep -Seconds $seconds
        }
        if ($probe.status -ne 'verified') { throw 'The local MiniMax video route never verified.' }
        $config.models[$videoIndex].enabled = $true
    }
    if ($IncludeTranscription) {
        $current = Invoke-RestMethod $operations -Headers $headers -TimeoutSec 5
        $syntheticCredential.revision = $current.revision
        Invoke-RestMethod "$operations/credentials/asr-fixture-key" -Method Put -Headers $headers -ContentType 'application/json' `
            -Body (ConvertTo-Json $syntheticCredential -Compress) -TimeoutSec 5 | Out-Null
        Invoke-RestMethod "$operations/test" -Method Post -Headers $headers -ContentType 'application/json' `
            -Body '{"routeId":"asr-fixture-route","capability":"transcription"}' -TimeoutSec 15 | Out-Null
        $config.models[$transcriptionIndex].enabled = $true
    }
    $verified = Invoke-RestMethod $operations -Headers $headers -TimeoutSec 5
    $config.revision = $verified.revision
    $config.models[0].enabled = $true
    $config.models[0].default = $true
    $config.models[1].enabled = $true
    Invoke-RestMethod $operations -Method Put -Headers $headers -ContentType 'application/json' `
        -Body (ConvertTo-Json $config -Depth 12 -Compress) -TimeoutSec 5 | Out-Null
}
