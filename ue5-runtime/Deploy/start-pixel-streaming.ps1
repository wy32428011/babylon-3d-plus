<#
.SYNOPSIS
    Starts UE5 Pixel Streaming 2 signaling + packaged ZendingTwinRuntime GPU render instances.
.EXAMPLE
    .\start-pixel-streaming.ps1 -PackagedExe "C:\UE5Builds\Windows\ZendingTwinRuntime.exe" -BundleDir "C:\Bundles\Factory-ue5-bundle" -Instances 2
#>
param(
    [Parameter(Mandatory = $true)]
    [string]$PackagedExe,

    [Parameter(Mandatory = $true)]
    [string]$BundleDir,

    [string]$SignalingHost = "127.0.0.1",
    [int]$StreamerBasePort = 8888,
    [int]$Instances = 1,
    [int]$ResX = 3840,
    [int]$ResY = 2160,
    [switch]$RenderOffscreen = $true
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $PackagedExe -PathType Leaf)) {
    throw "Packaged UE5 executable not found: $PackagedExe"
}
if (-not (Test-Path -LiteralPath (Join-Path $BundleDir "ue5-scene-manifest.json") -PathType Leaf)) {
    throw "ue5-scene-manifest.json not found in BundleDir: $BundleDir"
}

Write-Host "[Zending UE5] Launching $Instances Pixel Streaming 2 render instance(s) at ${ResX}x${ResY}..."

for ($i = 0; $i -lt $Instances; $i++) {
    $port = $StreamerBasePort + $i
    $streamId = "zending-stream-$($i + 1)"
    $argsList = @(
        "-AudioMixer",
        "-PixelStreamingURL=ws://${SignalingHost}:${port}",
        "-PixelStreamingID=${streamId}",
        "-ResX=${ResX}",
        "-ResY=${ResY}",
        "-ZendingBundleDir=`"${BundleDir}`""
    )
    if ($RenderOffscreen) {
        $argsList += "-RenderOffscreen"
    }
    Write-Host "[Zending UE5] Starting instance #$($i + 1) -> ws://${SignalingHost}:${port} (${streamId})"
    Start-Process -FilePath $PackagedExe -ArgumentList $argsList -NoNewWindow
}

Write-Host "[Zending UE5] Launch commands dispatched. Pair with Pixel Streaming 2 Signaling Server and src/ue5-player/."
