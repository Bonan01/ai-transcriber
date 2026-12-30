# Build into a new versioned folder. Existing releases and their user data stay intact.
param(
    [switch]$ReuseVerifiedFrontend,
    [switch]$UseInstalledFrontendDependencies,
    [switch]$CreateDesktopShortcut
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$VenvPython = Join-Path $ProjectRoot "backend\venv\Scripts\python.exe"
$SpecFile = Join-Path $ProjectRoot "AiTranscriber.spec"

if (-not (Test-Path -LiteralPath $VenvPython -PathType Leaf)) {
    throw "Create backend\venv and install requirements-build.txt before building."
}

Push-Location -LiteralPath $ProjectRoot
try {
    & $VenvPython -c "import sys, PyInstaller; assert sys.version_info >= (3, 10)"
    if ($LASTEXITCODE -ne 0) { throw "The build environment is missing or broken. Install requirements-build.txt." }

    $VersionLine = Get-Content -LiteralPath (Join-Path $ProjectRoot "pyproject.toml") |
        Select-String '^version\s*=' | Select-Object -First 1
    $AppVersion = [regex]::Match([string]$VersionLine, '"([^"]+)"').Groups[1].Value
    if ($AppVersion -notmatch '^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$') {
        throw "A valid application version is required in pyproject.toml."
    }

    Write-Host "[1/5] Validating frontend..." -ForegroundColor Cyan
    $FrontendArguments = @((Join-Path $PSScriptRoot "prepare_frontend.py"), "--project", $ProjectRoot)
    if ($ReuseVerifiedFrontend -and $UseInstalledFrontendDependencies) {
        throw "Choose either -ReuseVerifiedFrontend or -UseInstalledFrontendDependencies."
    }
    if ($ReuseVerifiedFrontend) { $FrontendArguments += "--reuse-verified" }
    if ($UseInstalledFrontendDependencies) { $FrontendArguments += "--use-installed-dependencies" }
    & $VenvPython @FrontendArguments
    if ($LASTEXITCODE -ne 0) { throw "Frontend validation failed. No desktop build was started." }

    Write-Host "[2/5] Running backend regression tests..." -ForegroundColor Cyan
    & $VenvPython -m unittest discover -s tests
    if ($LASTEXITCODE -ne 0) { throw "Backend tests failed. No desktop build was started." }

    Write-Host "[3/5] Preparing assets and a fresh output directory..." -ForegroundColor Cyan
    & $VenvPython (Join-Path $PSScriptRoot "make_ico.py")
    if ($LASTEXITCODE -ne 0) { throw "Icon conversion failed." }

    $BuildId = [DateTime]::UtcNow.ToString("yyyyMMdd-HHmmss-fff") + "-" + [Guid]::NewGuid().ToString("N").Substring(0, 8)
    $OutputRoot = Join-Path $ProjectRoot "dist\build-v$AppVersion-$BuildId"
    $WorkDir = Join-Path $ProjectRoot "build\pyinstaller\$BuildId"
    $DistDir = Join-Path $OutputRoot "AiTranscriber"
    if (Test-Path -LiteralPath $OutputRoot) { throw "Refusing to reuse an existing output folder: $OutputRoot" }
    New-Item -ItemType Directory -Path $OutputRoot | Out-Null

    Write-Host "[4/5] Building desktop runtime..." -ForegroundColor Cyan
    # Do not use -y/--noconfirm. Even an unexpected existing output must be kept.
    & $VenvPython -m PyInstaller $SpecFile --distpath $OutputRoot --workpath $WorkDir --clean
    if ($LASTEXITCODE -ne 0) { throw "PyInstaller failed. Its partial output was kept at $OutputRoot" }

    $OldExe = Join-Path $DistDir "AiTranscriber.exe"
    $NewExePath = Join-Path $DistDir "AiTranscriber_v$AppVersion.exe"
    Move-Item -LiteralPath $OldExe -Destination $NewExePath

    Write-Host "[5/5] Checking packaged audio and HTTP server runtime..." -ForegroundColor Cyan
    $PreviousLocalAppData = $env:LOCALAPPDATA
    $PreviousAudioDir = $env:AITRANSCRIBER_AUDIO_DIR
    $ValidationRoot = Join-Path $OutputRoot "validation-state"
    try {
        $env:LOCALAPPDATA = Join-Path $ValidationRoot "local-app-data"
        $env:AITRANSCRIBER_AUDIO_DIR = Join-Path $ValidationRoot "audio-only"
        $HealthCheck = Start-Process -FilePath $NewExePath -ArgumentList @("--health-check-tracks", "--health-check-server") -WorkingDirectory $DistDir -WindowStyle Hidden -PassThru -Wait
    } finally {
        if ($null -eq $PreviousLocalAppData) { Remove-Item Env:\LOCALAPPDATA -ErrorAction SilentlyContinue }
        else { $env:LOCALAPPDATA = $PreviousLocalAppData }
        if ($null -eq $PreviousAudioDir) { Remove-Item Env:\AITRANSCRIBER_AUDIO_DIR -ErrorAction SilentlyContinue }
        else { $env:AITRANSCRIBER_AUDIO_DIR = $PreviousAudioDir }
    }
    if ($HealthCheck.ExitCode -ne 0) { throw "Packaged runtime health check failed. Do not distribute $DistDir" }

    $EnvironmentFile = Join-Path $OutputRoot "build-environment.txt"
    $InstalledPackages = & $VenvPython -m pip freeze
    if ($LASTEXITCODE -ne 0) { throw "Could not record the build environment." }
    $InstalledPackages | Set-Content -LiteralPath $EnvironmentFile -Encoding UTF8
    Copy-Item -LiteralPath (Join-Path $ProjectRoot "build\frontend-verified.json") -Destination (Join-Path $OutputRoot "frontend-verified.json")

    if ($CreateDesktopShortcut) {
        $DesktopPath = [Environment]::GetFolderPath("Desktop")
        $ShortcutPath = Join-Path $DesktopPath "AI Transcriber.lnk"
        $Shell = New-Object -ComObject WScript.Shell
        $Shortcut = $Shell.CreateShortcut($ShortcutPath)
        $Shortcut.TargetPath = $NewExePath
        $Shortcut.WorkingDirectory = $DistDir
        $Shortcut.IconLocation = "$(Join-Path $DistDir '_internal\assets\icon.ico'),0"
        $Shortcut.Description = "AI Transcriber"
        $Shortcut.Save()
    }

    Write-Host "Build verified: $NewExePath" -ForegroundColor Green
    Write-Host "Runtime folder to package: $DistDir" -ForegroundColor Cyan
    Write-Host "Existing releases, models and recordings were kept. Models can be downloaded through the app."
} finally {
    Pop-Location
}
