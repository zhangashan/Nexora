<#
.SYNOPSIS
  Nexora Windows 一键引导安装 ESP-IDF v5.5.7 + esptool。
.DESCRIPTION
  先调用 detect-toolchain.ps1 检查是否已就绪；未就绪时按 -Mode 安装：
    installer：下载并启动 Espressif 官方离线安装器 esp-idf-tools-setup-offline-5.5.7.exe
    git      ：git clone --branch v5.5.7 --recursive，然后执行 install.ps1 esp32s3
  -Mirror cn 使用 Espressif 中国镜像（dl.espressif.cn / Gitee），official 使用官方源。
  结束后重新探测并写入 %USERPROFILE%\.nexora\toolchain.json（除非 -SkipConfigWrite）。
  兼容 Windows PowerShell 5.1 与 PowerShell 7+。
.PARAMETER InstallDir
  ESP-IDF 安装目录，默认 C:\Espressif\frameworks\esp-idf-v5.5.7。
.PARAMETER ToolsDir
  工具链目录（IDF_TOOLS_PATH），默认 C:\Espressif。
.PARAMETER Mirror
  cn 或 official，默认 official。
.PARAMETER Mode
  installer 或 git，默认 git。
.PARAMETER DryRun
  只打印将执行的步骤，不做任何下载、安装或写配置。
.PARAMETER Force
  即使已检测到就绪的 ESP-IDF v5.5.7 也重新安装/修复。
.PARAMETER SkipConfigWrite
  结束时不写入本地工具链配置。
.PARAMETER ConfigPath
  自定义配置文件路径。
#>
[CmdletBinding()]
param(
  [string]$InstallDir = "C:\Espressif\frameworks\esp-idf-v5.5.7",
  [string]$ToolsDir = "C:\Espressif",
  [ValidateSet("cn", "official")]
  [string]$Mirror = "official",
  [ValidateSet("installer", "git")]
  [string]$Mode = "git",
  [switch]$DryRun,
  [switch]$Force,
  [switch]$SkipConfigWrite,
  [string]$ConfigPath
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

$TargetVersion = "v5.5.7"
$DetectScript = Join-Path -ErrorAction SilentlyContinue $PSScriptRoot "detect-toolchain.ps1"
$steps = New-Object System.Collections.ArrayList

function Write-Step([string]$msg) {
  Write-Host ("[Nexora] " + $msg)
  [void]$steps.Add($msg)
}

function Invoke-Detect([switch]$Write) {
  if (-not (Test-Path -LiteralPath $DetectScript)) { throw "找不到 detect-toolchain.ps1：$DetectScript" }
  $a = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $DetectScript, "-TargetVersion", $TargetVersion)
  if ($Write) {
    $a += "-WriteConfig"
    if ($ConfigPath) { $a += @("-ConfigPath", $ConfigPath) }
  }
  $exe = "powershell.exe"
  try {
    $cur = (Get-Process -Id $PID).Path
    if ($cur) { $exe = $cur }
  } catch { }
  $out = & $exe @a 2>$null | Out-String
  try { return ($out | ConvertFrom-Json) } catch { throw "detect-toolchain.ps1 输出不是合法 JSON：$out" }
}

function Invoke-External([string]$exe, [string[]]$argv, [string]$cwd) {
  Write-Step ("执行: " + $exe + " " + ($argv -join " "))
  if ($DryRun) { return 0 }
  $prev = Get-Location
  try {
    if ($cwd) { Set-Location -LiteralPath $cwd }
    & $exe @argv
    return $LASTEXITCODE
  } finally { Set-Location -LiteralPath $prev }
}

Write-Step "检测现有 ESP-IDF / esptool ..."
$before = Invoke-Detect
if ($before.ready -and -not $Force) {
  Write-Step ("已检测到就绪的 ESP-IDF " + $before.idfVersion + "：" + $before.idfPath + "（使用 -Force 可重新安装）")
} else {
  if ($before.ready) { Write-Step "已就绪，但指定了 -Force，继续执行安装/修复。" }
  else {
    Write-Step "当前工具链未就绪："
    foreach ($i in @($before.issues)) { if ($i) { Write-Host ("    - " + $i) } }
  }

  $env:IDF_TOOLS_PATH = $ToolsDir
  if ($Mirror -eq "cn") {
    $env:IDF_GITHUB_ASSETS = "dl.espressif.cn/github_assets"
    if (-not $env:PIP_INDEX_URL) { $env:PIP_INDEX_URL = "https://pypi.tuna.tsinghua.edu.cn/simple" }
    Write-Step "使用中国镜像：IDF_GITHUB_ASSETS=$env:IDF_GITHUB_ASSETS，PIP_INDEX_URL=$env:PIP_INDEX_URL"
  }

  if ($Mode -eq "installer") {
    $name = "esp-idf-tools-setup-offline-5.5.7.exe"
    if ($Mirror -eq "cn") {
      $url = "https://dl.espressif.cn/github_assets/espressif/idf-installer/releases/download/offline-5.5.7/" + $name
    } else {
      $url = "https://github.com/espressif/idf-installer/releases/download/offline-5.5.7/" + $name
    }
    $tmpDir = $env:TEMP
    if (-not $tmpDir) { $tmpDir = [System.IO.Path]::GetTempPath() }
    $dest = Join-Path -ErrorAction SilentlyContinue $tmpDir $name
    Write-Step ("下载官方离线安装器：" + $url)
    Write-Step ("保存到：" + $dest)
    if (-not $DryRun) {
      if (-not (Test-Path -LiteralPath $dest)) {
        Invoke-WebRequest -Uri $url -OutFile $dest -UseBasicParsing
      }
      Write-Step "启动安装器，请在向导中选择 ESP-IDF v5.5.7，安装目录建议为 $ToolsDir。"
      $p = Start-Process -FilePath $dest -PassThru -Wait
      Write-Step ("安装器退出码：" + $p.ExitCode)
    } else {
      Write-Step "DryRun：跳过下载与启动安装器。"
    }
  } else {
    if ($Mirror -eq "cn") { $repo = "https://gitee.com/EspressifSystems/esp-idf.git" }
    else { $repo = "https://github.com/espressif/esp-idf.git" }

    $git = Get-Command git -ErrorAction SilentlyContinue
    if (-not $git -and -not $DryRun) { throw "未找到 git，请先安装 Git for Windows：https://git-scm.com/download/win" }

    if (Test-Path -LiteralPath (Join-Path -ErrorAction SilentlyContinue $InstallDir "tools\idf.py")) {
      Write-Step ("目录已存在 ESP-IDF，跳过克隆：" + $InstallDir)
    } else {
      $parent = Split-Path -Parent $InstallDir
      if ($parent -and -not (Test-Path -LiteralPath $parent)) {
        Write-Step ("创建目录：" + $parent)
        if (-not $DryRun) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
      }
      $code = Invoke-External "git" @("clone", "--branch", $TargetVersion, "--recursive", "--depth", "1", "--shallow-submodules", $repo, $InstallDir) $null
      if ($code -ne 0 -and -not $DryRun) { throw "git clone 失败（退出码 $code）。可尝试 -Mirror cn 或检查网络/代理。" }
    }

    $installPs1 = Join-Path -ErrorAction SilentlyContinue $InstallDir "install.ps1"
    Write-Step ("安装 ESP32-S3 工具链（IDF_TOOLS_PATH=" + $ToolsDir + "）")
    if ($DryRun) {
      Write-Step ("DryRun：将执行 powershell -ExecutionPolicy Bypass -File " + $installPs1 + " esp32s3")
    } else {
      if (-not (Test-Path -LiteralPath $installPs1)) { throw "找不到 install.ps1：$installPs1" }
      $env:IDF_PATH = $InstallDir
      $code = Invoke-External "powershell.exe" @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $installPs1, "esp32s3") $InstallDir
      if ($code -ne 0) { throw "install.ps1 失败（退出码 $code）。" }
    }
  }
}

# ---------- 确认 esptool ----------
Write-Step "检查 esptool ..."
$mid = Invoke-Detect
if ($mid.pythonPath) {
  if ($DryRun) {
    Write-Step ("DryRun：将执行 " + $mid.pythonPath + " -m esptool version；若缺失则 " + $mid.pythonPath + " -m pip install esptool")
  } else {
    $ver = & $mid.pythonPath -m esptool version 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) {
      Write-Step "ESP-IDF Python 环境中未找到 esptool，尝试安装 ..."
      & $mid.pythonPath -m pip install esptool
      $ver = & $mid.pythonPath -m esptool version 2>&1 | Out-String
    }
    Write-Step ("esptool：" + ($ver.Trim() -replace "\s+", " "))
  }
} else {
  Write-Step "未找到 ESP-IDF Python 环境，跳过 esptool 校验。"
}

# ---------- 写配置 ----------
$writeNow = -not $SkipConfigWrite -and -not $DryRun
$after = Invoke-Detect -Write:$writeNow
Write-Host ""
Write-Host "================ Nexora 工具链安装结果 ================"
Write-Host ("ESP-IDF 路径   : " + $after.idfPath)
Write-Host ("ESP-IDF 版本   : " + $after.idfVersion + "（目标 " + $TargetVersion + "，匹配：" + $after.versionMatchesTarget + "）")
Write-Host ("IDF_TOOLS_PATH : " + $after.idfToolsPath)
Write-Host ("Python 环境    : " + $after.pythonEnvPath)
Write-Host ("esptool        : " + $after.esptoolPath + " " + $after.esptoolVersion)
Write-Host ("就绪           : " + $after.ready)
if ($after.configWritten) { Write-Host ("配置文件       : " + $after.configPath) }
elseif ($DryRun) { Write-Host "配置文件       : DryRun 未写入" }
elseif ($SkipConfigWrite) { Write-Host "配置文件       : 已按 -SkipConfigWrite 跳过" }
foreach ($i in @($after.issues)) { if ($i) { Write-Host ("  ! " + $i) } }
Write-Host ""
Write-Host "后续步骤："
Write-Host "  1. 重新打开终端，或在 ESP-IDF PowerShell 中执行 <IDF_PATH>\export.ps1。"
Write-Host "  2. 运行 detect-toolchain.ps1 -Pretty 复查检测结果。"
Write-Host "  3. 连接 ESP32-S3 开发板后运行 verify-hardware.ps1 进行真机验收。"
if ($after.idfPath) {
  Write-Host ("  可选：设置用户环境变量 IDF_PATH=" + $after.idfPath)
}
if (-not $after.ready -and -not $DryRun) { exit 2 }
exit 0
