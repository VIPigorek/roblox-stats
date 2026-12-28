param(
    [Parameter(Mandatory)] [string] $BuildTools,
    [Parameter(Mandatory)] [string] $AndroidJar,
    [Parameter(Mandatory)] [string] $Keystore,
    [Parameter(Mandatory)] [string] $BuildDirectory,
    [Parameter(Mandatory)] [string] $OutputApk,
    [string] $KeyAlias = 'low-end-lab'
)

$ErrorActionPreference = 'Stop'
if (-not $env:LOW_END_LAB_KEYSTORE_PASSWORD) {
    throw 'Set LOW_END_LAB_KEYSTORE_PASSWORD before signing the APK.'
}
$project = Split-Path $PSScriptRoot -Parent
$buildToolsPath = (Resolve-Path -LiteralPath $BuildTools).Path
$androidPlatform = (Resolve-Path -LiteralPath $AndroidJar).Path
$signingKey = (Resolve-Path -LiteralPath $Keystore).Path
$buildParent = (New-Item -ItemType Directory -Force $BuildDirectory).FullName
$build = (New-Item -ItemType Directory (Join-Path $buildParent ([guid]::NewGuid().ToString()))).FullName
$output = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputApk)

function Invoke-BuildTool([string] $Executable, [string[]] $ToolArguments) {
    & $Executable @ToolArguments
    if ($LASTEXITCODE -ne 0) { throw "$Executable exited with code $LASTEXITCODE" }
}

$assets = Join-Path $build 'assets'
$siteAssets = Join-Path $assets 'site'
$vendor = Join-Path $siteAssets 'vendor'
$res = Join-Path $build 'res'
$drawable = Join-Path $res 'drawable-nodpi'
$classes = Join-Path $build 'classes'
New-Item -ItemType Directory -Force $vendor, $drawable, $classes | Out-Null
$siteFiles = @(
    'index.html', 'styles.css','studio.css', 'app.js', 'audio-worker.js', 'excursion.js',
    'analysis-tools.js', 'analysis-tools.css',
    'playback.js', 'microphone.js', 'favicon.svg', 'manifest.json', 'icon-192.png', 'icon-512.png', 'sundown-angle.png', 'speaker.js'
)
foreach ($file in $siteFiles) {
    Copy-Item -LiteralPath (Join-Path $project $file) -Destination $siteAssets
}
foreach ($file in @('three.js', 'three-LICENSE.txt', 'lame.min.js', 'lamejs-LICENSE.txt')) {
    Copy-Item -LiteralPath (Join-Path $project "vendor/$file") -Destination $vendor
}
Copy-Item -LiteralPath (Join-Path $project 'icon-192.png') -Destination (Join-Path $drawable 'app_icon.png')

$flatResources = Join-Path $build 'resources.zip'
$unsigned = Join-Path $build 'unsigned.apk'
$aligned = Join-Path $build 'aligned.apk'
$bytecode = Join-Path $build 'classes.jar'
$aapt2 = Join-Path $buildToolsPath 'aapt2.exe'
Invoke-BuildTool $aapt2 @('compile', '--dir', $res, '-o', $flatResources)
Invoke-BuildTool $aapt2 @('link', '-I', $androidPlatform, '--manifest', (Join-Path $PSScriptRoot 'AndroidManifest.xml'),
    '-o', $unsigned, $flatResources)
Invoke-BuildTool 'javac' @('--release', '11', '-classpath', $androidPlatform, '-d', $classes,
    (Join-Path $PSScriptRoot 'MainActivity.java'))
Invoke-BuildTool 'jar' @('--create', '--file', $bytecode, '-C', $classes, '.')
Invoke-BuildTool (Join-Path $buildToolsPath 'd8.bat') @('--release', '--min-api', '30',
    '--lib', $androidPlatform, '--output', $build, $bytecode)
Invoke-BuildTool 'jar' @('--update', '--file', $unsigned, '-C', $build, 'classes.dex', '-C', $build, 'assets')
Invoke-BuildTool (Join-Path $buildToolsPath 'zipalign.exe') @('-f', '4', $unsigned, $aligned)
New-Item -ItemType Directory -Force (Split-Path $output -Parent) | Out-Null
$signer = Join-Path $buildToolsPath 'apksigner.bat'
Invoke-BuildTool $signer @('sign', '--ks', $signingKey, '--ks-key-alias', $KeyAlias,
    '--ks-pass', 'env:LOW_END_LAB_KEYSTORE_PASSWORD', '--v4-signing-enabled', 'false', '--out', $output, $aligned)
Invoke-BuildTool $signer @('verify', '--verbose', '--print-certs', $output)

