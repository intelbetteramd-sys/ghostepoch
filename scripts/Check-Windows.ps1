# Run from the project root with PowerShell 5.1 or later.
[CmdletBinding()]
param([string]$BinaryPath)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$reports = Join-Path $root 'artifacts'
[void][IO.Directory]::CreateDirectory($reports)
$log = Join-Path $reports 'windows-check.txt'
Set-Content -LiteralPath $log -Value ('Ghostepoch Windows check  ' + [DateTime]::UtcNow.ToString('u')) -Encoding UTF8

function Write-Check([string]$Text) {
    Add-Content -LiteralPath $log -Value $Text -Encoding UTF8
    Write-Host $Text
}

function Get-SourceDigest([string]$Base) {
    $hashes = foreach ($item in $files) {
        (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $Base $item)).Hash
    }
    return ($hashes -join ',')
}

function Test-CheckOutput([string[]]$Lines, [string]$Pattern, [int]$Count) {
    $found = @($Lines -match $Pattern).Count
    if ($found -ne $Count) { throw "Expected $Count matches for $Pattern but found $found" }
}

$ok = $false
$work = $null
$step = 'preflight'
try {
    if ([Environment]::OSVersion.Platform -ne 'Win32NT') { throw 'Native Windows required' }
    Write-Check ("Windows {0} / {1} / PowerShell {2}" -f [Environment]::OSVersion.Version, $env:PROCESSOR_ARCHITECTURE, $PSVersionTable.PSVersion)
    if (!$BinaryPath) {
        $BinaryPath = Join-Path $root 'ghostepoch.exe'
        if (!(Test-Path -LiteralPath $BinaryPath -PathType Leaf)) { $BinaryPath = Join-Path $root 'target/release/ghostepoch.exe' }
    }
    if (!(Test-Path -LiteralPath $BinaryPath -PathType Leaf)) { throw 'Missing executable. Build with cargo build --release --locked or pass -BinaryPath.' }
    $step = 'Node.js and npm versions'
    $nodeVersion = & node.exe --version
    if ($LASTEXITCODE -ne 0) { throw 'node.exe failed' }
    $npmVersion = & npm.cmd --version
    if ($LASTEXITCODE -ne 0) { throw 'npm.cmd failed' }
    Write-Check "Node $nodeVersion / npm $npmVersion"

    $step = 'clean example copy'
    $name = 'ge ' + [char]0x0442 + [char]0x0435 + [char]0x0441 + [char]0x0442 + ' ' + [guid]::NewGuid().ToString('N').Substring(0,12)
    $work = (New-Item -Path (Join-Path ([IO.Path]::GetTempPath()) $name) -ItemType Directory).FullName
    $example = Join-Path $work 'example'
    [void][IO.Directory]::CreateDirectory((Join-Path $example 'src'))
    $files = 'package.json','package-lock.json','drive.mjs','repro.mjs','src/app.js','src/index.js'
    $source = Join-Path $root 'example'
    $digest = Get-SourceDigest $source
    foreach ($item in $files) {
        Copy-Item -LiteralPath (Join-Path $source $item) -Destination (Join-Path $example $item)
    }
    $cli = Join-Path $work 'ghostepoch.exe'
    Copy-Item -LiteralPath $BinaryPath -Destination $cli
    Write-Check ('Binary SHA256 ' + (Get-FileHash -LiteralPath $cli -Algorithm SHA256).Hash)
    Push-Location -LiteralPath $work
    try {
        $version = & $cli --version
        if ($LASTEXITCODE -ne 0) { throw 'Could not launch ghostepoch.exe' }
        Write-Check "$version / clean install in path containing spaces and Cyrillic"
        foreach ($step in 'Rust demo','Node-only reproduction') {
            if ($step -eq 'Rust demo') { $lines = @(& $cli demo) }
            else { $lines = @(& node.exe example/repro.mjs) }
            $code = $LASTEXITCODE
            Write-Check "$step exit $code"
            if ($code -ne 0) { throw "Process exited with $code" }
            Test-CheckOutput $lines '^\s*Cleanup\s+dispose calls = 0\s*$' 1
            Test-CheckOutput $lines '^\s*Cleanup\s+dispose calls = 1\s*$' 1
            Test-CheckOutput $lines '/version price=15\s+/quote price=10, price=10, price=10\s+/slow price=10' 1
            Test-CheckOutput $lines '/version price=15\s+/quote price=15, price=15, price=15\s+/slow price=10' 1
            if ($step -eq 'Rust demo') {
                Test-CheckOutput $lines '^\s*STALE\s+#\d+ GET /quote\b' 3
                Test-CheckOutput $lines '^\s*CURRENT\s+#\d+ GET /quote\b' 3
                Test-CheckOutput $lines '^\s*IN FLIGHT\s+#\d+ GET /slow\b' 2
                Test-CheckOutput $lines '^\s*UNKNOWN\b' 0
                Test-CheckOutput $lines '^PASS\s+stale responses 3/3 -> 0/3' 1
                Write-Check 'STALE 3 / CURRENT 3 / IN FLIGHT 2 / UNKNOWN 0'
            }
            $hot = Join-Path $example 'node_modules/hot-hook/build/src/hot.js'
            # SHA256 of the original hot.js in the locked hot-hook 1.1.0 package.
            if ((Get-FileHash -LiteralPath $hot -Algorithm SHA256).Hash -ne '8136ea3afca9141ace1ecc83c97166c31df8bad350a0307e40807e9524bbfcbc') {
                throw 'Unexpected installed hot-hook 1.1.0 file'
            }
            if ((Get-SourceDigest $source) -ne $digest -or (Get-SourceDigest $example) -ne $digest) { throw 'Example files changed' }
            if (Get-ChildItem -LiteralPath $example -Force -Filter '.scenario-*') { throw 'Stale scenario directory' }
            Write-Check 'dispose 0 -> 1 / quote 10 -> 15 / slow 10 / sources and hot.js intact'
        }
    } finally { Pop-Location }
    $step = 'temporary directory cleanup'
    Remove-Item -LiteralPath $work -Recurse -Force
    $work = $null
    $ok = $true
} catch {
    Write-Check "FAIL during $step"
    Write-Warning $_.Exception.Message
} finally {
    if ($work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
}
if (!$ok) { exit 1 }
Write-Check 'PASS'
exit 0
