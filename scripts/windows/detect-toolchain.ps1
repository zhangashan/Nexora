<#
.SYNOPSIS
  Nexora Windows 本地 ESP-IDF / esptool 工具链自动探测。
.DESCRIPTION
  扫描环境变量、注册表与常见安装路径，输出 UTF-8 JSON 检测结果。
  兼容 Windows PowerShell 5.1 与 PowerShell 7+。
  目标版本默认 v5.5.7（与仓库 toolchain.lock.json 一致）。
.PARAMETER Pretty
  以缩进格式输出 JSON。
.PARAMETER TargetVersion
  目标 ESP-IDF 版本，默认 v5.5.7。
.PARAMETER WriteConfig
  将检测结果写入 Nexora 本地工具链配置（默认 %USERPROFILE%\.nexora\toolchain.json）。
.PARAMETER ConfigPath
  自定义配置文件路径。
.PARAMETER Quiet
  不向 stdout 输出 JSON（仍会写配置）。
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\detect-toolchain.ps1 -Pretty
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\detect-toolchain.ps1 -WriteConfig
#>
[CmdletBinding()]
param(
  [switch]$Pretty,
  [string]$TargetVersion = "v5.5.7",
  [switch]$WriteConfig,
  [string]$ConfigPath,
  [switch]$Quiet
)

$ErrorActionPreference = "Continue"
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }

$LockedTools = [ordered]@{
  xtensaGcc = "esp-14.4.0_20261030"
  cmake     = "3.31.6"
  ninja     = "1.12.1"
  python    = "3.13.5"
  esptool   = "4.14.0"
}

function Normalize-Version([string]$v) {
  if (-not $v) { return $null }
  $m = [regex]::Match($v, "(\d+)\.(\d+)(?:\.(\d+))?")
  if (-not $m.Success) { return $null }
  $patch = "0"
  if ($m.Groups[3].Success) { $patch = $m.Groups[3].Value }
  return ("{0}.{1}.{2}" -f $m.Groups[1].Value, $m.Groups[2].Value, $patch)
}

# Windows 使用 python_env\<env>\Scripts；在非 Windows 上调试时兼容 bin。
$PyBinNames = @("Scripts")
if ($env:OS -ne "Windows_NT") { $PyBinNames += "bin" }
$ExeSuffixes = @(".exe")
if ($env:OS -ne "Windows_NT") { $ExeSuffixes += "" }

function Get-PyBinDir([string]$envDir) {
  if (-not $envDir) { return $null }
  foreach ($n in $PyBinNames) {
    $d = Join-Path -ErrorAction SilentlyContinue $envDir $n
    if (Test-DirSafe $d) { return $d }
  }
  return $null
}

function Test-DirSafe([string]$p) {
  if ([string]::IsNullOrWhiteSpace($p)) { return $false }
  try { return (Test-Path -LiteralPath $p -PathType Container) } catch { return $false }
}

function Test-FileSafe([string]$p) {
  if ([string]::IsNullOrWhiteSpace($p)) { return $false }
  try { return (Test-Path -LiteralPath $p -PathType Leaf) } catch { return $false }
}

function Test-IdfRoot([string]$p) {
  if (-not (Test-DirSafe $p)) { return $false }
  return (Test-FileSafe (Join-Path -ErrorAction SilentlyContinue $p "tools\idf.py"))
}

function Get-IdfVersion([string]$idf) {
  if (-not $idf) { return $null }
  $vc = Join-Path -ErrorAction SilentlyContinue $idf "tools\cmake\version.cmake"
  if (Test-FileSafe $vc) {
    try {
      $txt = Get-Content -LiteralPath $vc -Raw -ErrorAction Stop
      $maj = [regex]::Match($txt, "IDF_VERSION_MAJOR\s+(\d+)")
      $min = [regex]::Match($txt, "IDF_VERSION_MINOR\s+(\d+)")
      $pat = [regex]::Match($txt, "IDF_VERSION_PATCH\s+(\d+)")
      if ($maj.Success -and $min.Success) {
        $p = "0"; if ($pat.Success) { $p = $pat.Groups[1].Value }
        return ("{0}.{1}.{2}" -f $maj.Groups[1].Value, $min.Groups[1].Value, $p)
      }
    } catch { }
  }
  $vt = Join-Path -ErrorAction SilentlyContinue $idf "version.txt"
  if (Test-FileSafe $vt) {
    try { $v = Normalize-Version (Get-Content -LiteralPath $vt -Raw); if ($v) { return $v } } catch { }
  }
  $leaf = Split-Path -Leaf $idf
  $m = [regex]::Match($leaf, "v?(\d+\.\d+(?:\.\d+)?)")
  if ($m.Success) { return (Normalize-Version $m.Groups[1].Value) }
  return $null
}

function Get-RegistryValue([string]$key, [string]$name) {
  try {
    if (-not (Test-Path -LiteralPath $key)) { return $null }
    $item = Get-ItemProperty -LiteralPath $key -ErrorAction Stop
    $v = $item.$name
    if ($v) { return [Environment]::ExpandEnvironmentVariables([string]$v) }
  } catch { }
  return $null
}

function Get-CommandPath([string]$name) {
  try {
    $c = Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($c) {
      if ($c.Source) { return $c.Source }
      if ($c.Path) { return $c.Path }
    }
  } catch { }
  return $null
}

function Invoke-Capture([string]$exe, [string[]]$argv) {
  try {
    $out = & $exe @argv 2>&1 | Out-String
    return $out
  } catch { return $null }
}

# ---------- 收集候选 ----------
$idfCandidates = New-Object System.Collections.ArrayList
$toolsCandidates = New-Object System.Collections.ArrayList
$pyEnvCandidates = New-Object System.Collections.ArrayList
$esptoolCandidates = New-Object System.Collections.ArrayList

function Add-Candidate($list, [string]$value, [string]$source) {
  if ([string]::IsNullOrWhiteSpace($value)) { return }
  [void]$list.Add([pscustomobject]@{ Value = $value.Trim().Trim('"'); Source = $source })
}

# 1. 环境变量
Add-Candidate $idfCandidates $env:NEXORA_IDF_PATH "env:NEXORA_IDF_PATH"
Add-Candidate $idfCandidates $env:IDF_PATH "env:IDF_PATH"
Add-Candidate $toolsCandidates $env:IDF_TOOLS_PATH "env:IDF_TOOLS_PATH"
Add-Candidate $pyEnvCandidates $env:IDF_PYTHON_ENV_PATH "env:IDF_PYTHON_ENV_PATH"
Add-Candidate $esptoolCandidates $env:NEXORA_ESPTOOL_PATH "env:NEXORA_ESPTOOL_PATH"

# 2. 注册表
$regEnvKeys = @(
  @{ Key = "HKCU:\Environment"; Label = "registry:HKCU\Environment" },
  @{ Key = "HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment"; Label = "registry:HKLM\Session Manager\Environment" }
)
foreach ($rk in $regEnvKeys) {
  Add-Candidate $idfCandidates (Get-RegistryValue $rk.Key "NEXORA_IDF_PATH") ($rk.Label + "\NEXORA_IDF_PATH")
  Add-Candidate $idfCandidates (Get-RegistryValue $rk.Key "IDF_PATH") ($rk.Label + "\IDF_PATH")
  Add-Candidate $toolsCandidates (Get-RegistryValue $rk.Key "IDF_TOOLS_PATH") ($rk.Label + "\IDF_TOOLS_PATH")
  Add-Candidate $pyEnvCandidates (Get-RegistryValue $rk.Key "IDF_PYTHON_ENV_PATH") ($rk.Label + "\IDF_PYTHON_ENV_PATH")
  Add-Candidate $esptoolCandidates (Get-RegistryValue $rk.Key "NEXORA_ESPTOOL_PATH") ($rk.Label + "\NEXORA_ESPTOOL_PATH")
}

$uninstallRoots = @(
  "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
  "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
  "HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"
)
foreach ($root in $uninstallRoots) {
  try {
    if (-not (Test-Path -LiteralPath $root)) { continue }
    $subs = Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue
    foreach ($sub in $subs) {
      try {
        $p = Get-ItemProperty -LiteralPath $sub.PSPath -ErrorAction Stop
        $name = [string]$p.DisplayName
        if (-not $name) { continue }
        if ($name -notmatch "(?i)esp-?idf|espressif") { continue }
        $loc = [string]$p.InstallLocation
        if (-not $loc -and $p.DisplayIcon) { $loc = Split-Path -Parent ([string]$p.DisplayIcon).Trim('"') }
        if (-not $loc) { continue }
        $loc = [Environment]::ExpandEnvironmentVariables($loc.Trim('"'))
        $label = "registry:" + $root.Replace(":\", "\") + "\" + $sub.PSChildName
        if (Test-IdfRoot $loc) { Add-Candidate $idfCandidates $loc $label }
        else {
          # 安装器通常把 IDF 放在 <InstallLocation>\frameworks\esp-idf-* 或直接是 Espressif 根目录
          $fw = Join-Path -ErrorAction SilentlyContinue $loc "frameworks"
          if (Test-DirSafe $fw) {
            Get-ChildItem -LiteralPath $fw -Directory -Filter "esp-idf*" -ErrorAction SilentlyContinue | ForEach-Object {
              Add-Candidate $idfCandidates $_.FullName $label
            }
          }
          Add-Candidate $toolsCandidates $loc $label
          $parent = Split-Path -Parent $loc
          if ($parent) {
            $fw2 = Join-Path -ErrorAction SilentlyContinue $parent "frameworks"
            if (Test-DirSafe $fw2) {
              Get-ChildItem -LiteralPath $fw2 -Directory -Filter "esp-idf*" -ErrorAction SilentlyContinue | ForEach-Object {
                Add-Candidate $idfCandidates $_.FullName $label
              }
            }
          }
        }
      } catch { }
    }
  } catch { }
}

# 3. 常见路径
$userHome = $env:USERPROFILE
if (-not $userHome) { $userHome = [Environment]::GetFolderPath("UserProfile") }
$commonGlobs = @(
  "C:\Espressif\frameworks\esp-idf-v5.5.7",
  "C:\Espressif\frameworks\esp-idf*",
  "C:\Espressif\esp-idf*",
  "D:\Espressif\frameworks\esp-idf*",
  "D:\Espressif\esp-idf*",
  "C:\esp\esp-idf*",
  "D:\esp\esp-idf*",
  "C:\esp-idf*"
)
if ($userHome) {
  $commonGlobs += (Join-Path -ErrorAction SilentlyContinue $userHome "esp\esp-idf*")
  $commonGlobs += (Join-Path -ErrorAction SilentlyContinue $userHome "Desktop\esp-idf*")
  $commonGlobs += (Join-Path -ErrorAction SilentlyContinue $userHome ".espressif\frameworks\esp-idf*")
}
foreach ($g in $commonGlobs) {
  try {
    $hits = Get-Item -Path $g -ErrorAction SilentlyContinue
    foreach ($h in $hits) {
      if ($h.PSIsContainer) { Add-Candidate $idfCandidates $h.FullName ("path:" + $g) }
    }
  } catch { }
}
$toolsRoots = @("C:\Espressif", "D:\Espressif")
if ($userHome) { $toolsRoots += (Join-Path -ErrorAction SilentlyContinue $userHome ".espressif") }
foreach ($tr in $toolsRoots) { Add-Candidate $toolsCandidates $tr ("path:" + $tr) }

# PATH 中的线索
$pathEntries = @()
if ($env:PATH) { $pathEntries = $env:PATH -split ";" | Where-Object { $_ } }
foreach ($pe in $pathEntries) {
  try {
    $pe2 = $pe.Trim().Trim('"')
    if (-not $pe2) { continue }
    if (Test-FileSafe (Join-Path -ErrorAction SilentlyContinue $pe2 "idf.py")) { Add-Candidate $idfCandidates (Split-Path -Parent $pe2) "env:PATH" }
    if ((Split-Path -Leaf $pe2) -eq "tools" -and (Test-FileSafe (Join-Path -ErrorAction SilentlyContinue $pe2 "idf.py"))) { Add-Candidate $idfCandidates (Split-Path -Parent $pe2) "env:PATH" }
    if ($pe2 -match "(?i)[\\/]python_env[\\/]([^\\/]+_env)[\\/]Scripts") {
      Add-Candidate $pyEnvCandidates (Split-Path -Parent $pe2) "env:PATH"
    }
    if (Test-FileSafe (Join-Path -ErrorAction SilentlyContinue $pe2 "esptool.exe")) { Add-Candidate $esptoolCandidates (Join-Path -ErrorAction SilentlyContinue $pe2 "esptool.exe") "env:PATH" }
    elseif (Test-FileSafe (Join-Path -ErrorAction SilentlyContinue $pe2 "esptool.py")) { Add-Candidate $esptoolCandidates (Join-Path -ErrorAction SilentlyContinue $pe2 "esptool.py") "env:PATH" }
  } catch { }
}

# ---------- 选择 ESP-IDF ----------
$targetNorm = Normalize-Version $TargetVersion
$sources = [ordered]@{}
$idfPath = $null
$idfVersion = $null
$validIdfs = New-Object System.Collections.ArrayList
$seen = @{}
foreach ($c in $idfCandidates) {
  $v = $c.Value
  try { $full = [System.IO.Path]::GetFullPath($v) } catch { $full = $v }
  $key = $full.TrimEnd("\").ToLowerInvariant()
  if ($seen.ContainsKey($key)) { continue }
  $seen[$key] = $true
  if (Test-IdfRoot $full) {
    [void]$validIdfs.Add([pscustomobject]@{ Path = $full; Source = $c.Source; Version = (Get-IdfVersion $full) })
  }
}
# 优先：显式 NEXORA_IDF_PATH；其次版本匹配目标；否则第一个有效候选
$pick = $null
foreach ($v in $validIdfs) { if ($v.Source -like "*NEXORA_IDF_PATH*") { $pick = $v; break } }
if (-not $pick) { foreach ($v in $validIdfs) { if ($v.Version -and $v.Version -eq $targetNorm) { $pick = $v; break } } }
if (-not $pick -and $validIdfs.Count -gt 0) { $pick = $validIdfs[0] }
if ($pick) {
  $idfPath = $pick.Path
  $idfVersion = $pick.Version
  $sources["idfPath"] = $pick.Source
}

$idfPy = $null
if ($idfPath) {
  $cand = Join-Path -ErrorAction SilentlyContinue $idfPath "tools\idf.py"
  if (Test-FileSafe $cand) { $idfPy = $cand; $sources["idfPy"] = "idfPath\tools\idf.py" }
}

# ---------- 工具目录 ----------
$idfToolsPath = $null
foreach ($c in $toolsCandidates) {
  if ((Test-DirSafe (Join-Path -ErrorAction SilentlyContinue $c.Value "tools")) -or (Test-DirSafe (Join-Path -ErrorAction SilentlyContinue $c.Value "python_env"))) {
    $idfToolsPath = $c.Value; $sources["idfToolsPath"] = $c.Source; break
  }
}
if (-not $idfToolsPath -and $userHome) {
  $d = Join-Path -ErrorAction SilentlyContinue $userHome ".espressif"
  if (Test-DirSafe $d) { $idfToolsPath = $d; $sources["idfToolsPath"] = "path:" + $d }
}

# ---------- Python 环境 ----------
$pythonEnvPath = $null
foreach ($c in $pyEnvCandidates) {
  if (Get-PyBinDir $c.Value) { $pythonEnvPath = $c.Value; $sources["pythonEnvPath"] = $c.Source; break }
}
if (-not $pythonEnvPath -and $idfToolsPath) {
  $pyRoot = Join-Path -ErrorAction SilentlyContinue $idfToolsPath "python_env"
  if (Test-DirSafe $pyRoot) {
    $envs = @(Get-ChildItem -LiteralPath $pyRoot -Directory -Filter "*_env" -ErrorAction SilentlyContinue)
    $sorted = $envs | Sort-Object -Property @{ Expression = { if ($_.Name -like "idf5.5_*") { 0 } else { 1 } } }, @{ Expression = { $_.Name }; Descending = $true }
    foreach ($e in $sorted) {
      if (Get-PyBinDir $e.FullName) { $pythonEnvPath = $e.FullName; $sources["pythonEnvPath"] = "path:" + $pyRoot; break }
    }
  }
}
$pythonPath = $null
if ($pythonEnvPath) {
  $binDir = Get-PyBinDir $pythonEnvPath
  foreach ($n in @("python.exe", "python3", "python")) {
    $py = Join-Path -ErrorAction SilentlyContinue $binDir $n
    if ((Test-FileSafe $py) -and -not $pythonPath) { $pythonPath = $py; $sources["pythonPath"] = "pythonEnvPath" }
  }
}
if (-not $pythonPath) {
  $p = Get-CommandPath "python.exe"
  if (-not $p) { $p = Get-CommandPath "python" }
  if ($p -and $p -notmatch "(?i)WindowsApps") { $pythonPath = $p; $sources["pythonPath"] = "env:PATH" }
}
$pythonVersion = $null
if ($pythonPath) {
  $o = Invoke-Capture $pythonPath @("--version")
  if ($o) { $pythonVersion = Normalize-Version $o }
}

# ---------- esptool ----------
$esptoolPath = $null
foreach ($c in $esptoolCandidates) {
  if (Test-FileSafe $c.Value) { $esptoolPath = $c.Value; $sources["esptoolPath"] = $c.Source; break }
  if (Test-DirSafe $c.Value) {
    foreach ($n in @("esptool.exe", "esptool.py")) {
      $f = Join-Path -ErrorAction SilentlyContinue $c.Value $n
      if (Test-FileSafe $f) { $esptoolPath = $f; $sources["esptoolPath"] = $c.Source; break }
    }
  }
  if ($esptoolPath) { break }
}
if (-not $esptoolPath -and $pythonEnvPath) {
  foreach ($n in @("esptool.exe", "esptool.py")) {
    $f = Join-Path -ErrorAction SilentlyContinue (Get-PyBinDir $pythonEnvPath) $n
    if (Test-FileSafe $f) { $esptoolPath = $f; $sources["esptoolPath"] = "pythonEnvPath\Scripts"; break }
  }
}
if (-not $esptoolPath -and $pythonPath) {
  # esptool 作为 Python 包安装时，确认可导入
  $o = Invoke-Capture $pythonPath @("-c", "import esptool, os; print(os.path.dirname(esptool.__file__))")
  if ($o -and $LASTEXITCODE -eq 0 -and $o.Trim()) {
    $esptoolPath = Join-Path -ErrorAction SilentlyContinue $o.Trim() "esptool.py"
    if (-not (Test-FileSafe $esptoolPath)) { $esptoolPath = $o.Trim() }
    $sources["esptoolPath"] = "python:import esptool"
  }
}
if (-not $esptoolPath -and $idfPath) {
  $f = Join-Path -ErrorAction SilentlyContinue $idfPath "components\esptool_py\esptool\esptool.py"
  if (Test-FileSafe $f) { $esptoolPath = $f; $sources["esptoolPath"] = "idfPath\components\esptool_py" }
}
if (-not $esptoolPath) {
  $p = Get-CommandPath "esptool.exe"
  if (-not $p) { $p = Get-CommandPath "esptool.py" }
  if ($p) { $esptoolPath = $p; $sources["esptoolPath"] = "env:PATH" }
}
$esptoolVersion = $null
if ($esptoolPath) {
  $o = $null
  if ($esptoolPath -like "*.py") {
    if ($pythonPath) { $o = Invoke-Capture $pythonPath @($esptoolPath, "version") }
  } else {
    $o = Invoke-Capture $esptoolPath @("version")
  }
  if (-not $o -and $pythonPath) { $o = Invoke-Capture $pythonPath @("-m", "esptool", "version") }
  if ($o) {
    $m = [regex]::Match($o, "v?(\d+\.\d+(?:\.\d+)?)")
    if ($m.Success) { $esptoolVersion = $m.Groups[1].Value }
  }
}

# ---------- 其他工具 ----------
function Find-ToolBin([string]$exeName, [string]$toolDirName) {
  if ($idfToolsPath) {
    $root = Join-Path -ErrorAction SilentlyContinue (Join-Path -ErrorAction SilentlyContinue $idfToolsPath "tools") $toolDirName
    if (Test-DirSafe $root) {
      $hits = $null
      foreach ($suf in $ExeSuffixes) {
        $nm = $exeName
        if ($suf -eq "") { $nm = $exeName -replace "\.exe$", "" }
        $hits = Get-ChildItem -LiteralPath $root -Recurse -Filter $nm -File -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($hits) { break }
      }
      if ($hits) { return @{ Path = $hits.FullName; Source = "idfToolsPath\tools\" + $toolDirName } }
    }
  }
  foreach ($suf in $ExeSuffixes) {
    $nm = $exeName
    if ($suf -eq "") { $nm = $exeName -replace "\.exe$", "" }
    $p = Get-CommandPath $nm
    if ($p) { return @{ Path = $p; Source = "env:PATH" } }
  }
  return $null
}

$gitPath = Get-CommandPath "git.exe"
if (-not $gitPath) { $gitPath = Get-CommandPath "git" }
if ($gitPath) { $sources["gitPath"] = "env:PATH" }
if (-not $gitPath -and $idfToolsPath) {
  $g = Find-ToolBin "git.exe" "idf-git"
  if ($g) { $gitPath = $g.Path; $sources["gitPath"] = $g.Source }
}

$cmake = Find-ToolBin "cmake.exe" "cmake"
$cmakePath = $null; if ($cmake) { $cmakePath = $cmake.Path; $sources["cmakePath"] = $cmake.Source }
$ninja = Find-ToolBin "ninja.exe" "ninja"
$ninjaPath = $null; if ($ninja) { $ninjaPath = $ninja.Path; $sources["ninjaPath"] = $ninja.Source }
$gcc = Find-ToolBin "xtensa-esp-elf-gcc.exe" "xtensa-esp-elf"
$xtensaGccPath = $null; if ($gcc) { $xtensaGccPath = $gcc.Path; $sources["xtensaGccPath"] = $gcc.Source }

# ---------- 结论 ----------
$issues = New-Object System.Collections.ArrayList
$versionMatchesTarget = $false
if ($idfVersion -and $targetNorm -and $idfVersion -eq $targetNorm) { $versionMatchesTarget = $true }
if (-not $idfPath) { [void]$issues.Add("未找到 ESP-IDF（需要包含 tools\idf.py 的目录）。请运行 setup-espidf.ps1 安装 ESP-IDF $TargetVersion。") }
elseif (-not $idfVersion) { [void]$issues.Add("无法识别 ESP-IDF 版本：$idfPath") }
elseif (-not $versionMatchesTarget) { [void]$issues.Add("ESP-IDF 版本 $idfVersion 与目标 $TargetVersion 不一致。") }
if (-not $pythonPath) { [void]$issues.Add("未找到 ESP-IDF Python 虚拟环境（IDF_TOOLS_PATH\python_env\idf5.5_*_env）。") }
if (-not $esptoolPath) { [void]$issues.Add("未找到 esptool。") }
if (-not $cmakePath) { [void]$issues.Add("未找到 cmake。") }
if (-not $ninjaPath) { [void]$issues.Add("未找到 ninja。") }
if (-not $xtensaGccPath) { [void]$issues.Add("未找到 xtensa-esp-elf-gcc（ESP32-S3 编译器）。") }
if (-not $gitPath) { [void]$issues.Add("未找到 git（组件管理器需要）。") }

$ready = [bool]($idfPath -and $versionMatchesTarget -and $pythonPath -and $esptoolPath -and $cmakePath -and $ninjaPath -and $xtensaGccPath)

$candidatesOut = @()
foreach ($v in $validIdfs) { $candidatesOut += [ordered]@{ path = $v.Path; version = $v.Version; source = $v.Source } }

$result = [ordered]@{
  schemaVersion       = 1
  tool                = "nexora-detect-toolchain"
  platform            = "win32"
  detectedAt          = (Get-Date).ToString("o")
  targetVersion       = $TargetVersion
  target              = "esp32s3"
  idfPath             = $idfPath
  idfVersion          = $idfVersion
  versionMatchesTarget = $versionMatchesTarget
  idfToolsPath        = $idfToolsPath
  idfPy               = $idfPy
  pythonEnvPath       = $pythonEnvPath
  pythonPath          = $pythonPath
  pythonVersion       = $pythonVersion
  esptoolPath         = $esptoolPath
  esptoolVersion      = $esptoolVersion
  gitPath             = $gitPath
  cmakePath           = $cmakePath
  ninjaPath           = $ninjaPath
  xtensaGccPath       = $xtensaGccPath
  lockedTools         = $LockedTools
  ready               = $ready
  issues              = @($issues)
  sources             = $sources
  candidates          = $candidatesOut
}

if ($WriteConfig) {
  if (-not $ConfigPath) {
    $base = $userHome
    if (-not $base) { $base = $HOME }
    $ConfigPath = Join-Path -ErrorAction SilentlyContinue (Join-Path -ErrorAction SilentlyContinue $base ".nexora") "toolchain.json"
  }
  $config = [ordered]@{
    schemaVersion        = 1
    generatedBy          = "scripts/windows/detect-toolchain.ps1"
    updatedAt            = (Get-Date).ToString("o")
    target               = "esp32s3"
    targetVersion        = $TargetVersion
    idfPath              = $idfPath
    idfVersion           = $idfVersion
    versionMatchesTarget = $versionMatchesTarget
    idfToolsPath         = $idfToolsPath
    idfPy                = $idfPy
    pythonEnvPath        = $pythonEnvPath
    pythonPath           = $pythonPath
    esptoolPath          = $esptoolPath
    esptoolVersion       = $esptoolVersion
    gitPath              = $gitPath
    cmakePath            = $cmakePath
    ninjaPath            = $ninjaPath
    xtensaGccPath        = $xtensaGccPath
    ready                = $ready
    issues               = @($issues)
    env                  = [ordered]@{
      IDF_PATH            = $idfPath
      IDF_TOOLS_PATH      = $idfToolsPath
      IDF_PYTHON_ENV_PATH = $pythonEnvPath
    }
  }
  try {
    $dir = Split-Path -Parent $ConfigPath
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $json = $config | ConvertTo-Json -Depth 6
    [System.IO.File]::WriteAllText($ConfigPath, $json, (New-Object System.Text.UTF8Encoding($false)))
    $result["configPath"] = $ConfigPath
    $result["configWritten"] = $true
  } catch {
    $result["configPath"] = $ConfigPath
    $result["configWritten"] = $false
    [void]$issues.Add("写入配置失败：" + $_.Exception.Message)
    $result["issues"] = @($issues)
  }
}

if (-not $Quiet) {
  if ($Pretty) { $result | ConvertTo-Json -Depth 6 }
  else { $result | ConvertTo-Json -Depth 6 -Compress }
}
