$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = Resolve-Path (Join-Path $scriptDir "..\..")
$sdkDir = Join-Path $scriptDir "webview2-sdk"
$releaseDir = Join-Path $scriptDir "release"
$buildDir = Join-Path $scriptDir "build"

New-Item -ItemType Directory -Force -Path $releaseDir, $buildDir | Out-Null

# 1. Embed offline-ui.html into native/shared/offline_ui_embedded.h
Push-Location $rootDir
node "native/shared/embed-ui.mjs"
if ($LASTEXITCODE -ne 0) { throw "Failed to embed offline UI" }
Pop-Location

# 2. Download Microsoft.Web.WebView2 SDK (1.0.4443.33) if missing
$wvInclude = Join-Path $sdkDir "build\native\include"
$wvLib = Join-Path $sdkDir "build\native\x64\WebView2LoaderStatic.lib"
if (!(Test-Path $wvLib)) {
  Write-Host "Downloading Microsoft.Web.WebView2 SDK..."
  $nupkg = Join-Path $buildDir "webview2.zip"
  Invoke-WebRequest -UseBasicParsing -Uri "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4443.33/microsoft.web.webview2.1.0.4443.33.nupkg" -OutFile $nupkg
  New-Item -ItemType Directory -Force -Path $sdkDir | Out-Null
  Expand-Archive -Path $nupkg -DestinationPath $sdkDir -Force
  Remove-Item $nupkg -Force
}
if (!(Test-Path $wvLib)) { throw "WebView2LoaderStatic.lib not found at $wvLib" }

# 3. Locate Visual Studio Build Tools via vswhere
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if (!(Test-Path $vswhere)) { throw "vswhere.exe not found" }
$vsPath = (& $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath | Select-Object -First 1)
if (!$vsPath) { $vsPath = (& $vswhere -all -products * -property installationPath | Select-Object -First 1) }
$vcvars = Join-Path $vsPath "VC\Auxiliary\Build\vcvars64.bat"
if (!(Test-Path $vcvars)) { throw "vcvars64.bat not found at $vcvars" }

$msvcRoot = Join-Path $vsPath "VC\Tools\MSVC"
$msvcVer = (Get-ChildItem $msvcRoot | Sort-Object Name -Descending | Select-Object -First 1).FullName
$msvcBin = Join-Path $msvcVer "bin\Hostx64\x64"

$sdkBinRoot = "${env:ProgramFiles(x86)}\Windows Kits\10\bin"
$rcExePath = Get-ChildItem -Path $sdkBinRoot -Filter "rc.exe" -Recurse -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match '\\x64\\rc\.exe$' } |
  Sort-Object FullName -Descending |
  Select-Object -First 1
if (!$rcExePath) { throw "Windows SDK rc.exe not found under $sdkBinRoot" }
$sdkBin = $rcExePath.DirectoryName

$resFile = Join-Path $buildDir "resource.res"
$outExe = Join-Path $releaseDir "LocalShare-Windows.exe"
$rcFile = Join-Path $scriptDir "resource.rc"
$cppFile = Join-Path $scriptDir "main.cpp"

$cmd = "`"$vcvars`" && set PATH=$msvcBin;$sdkBin;%PATH% && rc.exe /nologo /fo `"$resFile`" `"$rcFile`" && cl.exe /nologo /O2 /MT /utf-8 /std:c++17 /EHsc /DUNICODE /D_UNICODE /I`"$wvInclude`" `"$cppFile`" `"$resFile`" /Fe:`"$outExe`" /Fo:`"$buildDir\\`" /link /SUBSYSTEM:WINDOWS `"$wvLib`" ws2_32.lib iphlpapi.lib winhttp.lib dwmapi.lib ole32.lib shell32.lib user32.lib gdi32.lib advapi32.lib shlwapi.lib version.lib"
cmd /c $cmd
if ($LASTEXITCODE -ne 0) { throw "Native Windows build failed with exit code $LASTEXITCODE" }

# 4. Build real Windows Setup Installer via NSIS (makensis.exe)
$makensis = $null
$nsisCmd = Get-Command makensis.exe -ErrorAction SilentlyContinue
if ($nsisCmd) { $makensis = $nsisCmd.Source }
if (!$makensis) {
  $candidates = @(
    "${env:ProgramFiles(x86)}\NSIS\makensis.exe",
    "${env:ProgramFiles}\NSIS\makensis.exe",
    "$env:LOCALAPPDATA\electron-builder\Cache\nsis\nsis-3.0.4.1\makensis.exe"
  )
  foreach ($c in $candidates) {
    if (Test-Path $c) { $makensis = $c; break }
  }
}
if (!$makensis) { throw "makensis.exe not found. Install NSIS to build LocalShare-Windows-Setup.exe." }

& $makensis /V2 (Join-Path $scriptDir "installer.nsi")
if ($LASTEXITCODE -ne 0) { throw "NSIS installer build failed with exit code $LASTEXITCODE" }

Get-Item $outExe, (Join-Path $releaseDir "LocalShare-Windows-Setup.exe") | Select-Object Name, Length
