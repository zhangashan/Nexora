<#
.SYNOPSIS
  Nexora ESP32-S3 + 2.0 寸 ST7789 真机硬件验收自检。
.DESCRIPTION
  1. 通过 Win32_PnPEntity 自动探测 ESP32-S3 串口（USB-Serial/JTAG 303A:1001、CH340 1A86:7523、
     CH9102 1A86:55D4、CP210x 10C4:EA60、FTDI 0403:6001）。
  2. 校验构建目录中的固件产物（flasher_args.json / flash_args / 标准路径），检查文件大小与镜像魔数 0xE9。
  3. 通过 detect-toolchain.ps1 定位 esptool，执行 chip_id 探测与 write_flash 烧录。
  4. 以 System.IO.Ports.SerialPort 读取启动日志，检查 ROM/bootloader、Nexora 启动、ST7789 显示初始化与崩溃标记。
  兼容 Windows PowerShell 5.1 与 PowerShell 7+。
.PARAMETER BuildDir
  ESP-IDF 构建目录，默认查找当前目录下 generated\firmware\build 或 build。
.PARAMETER Port
  指定串口，如 COM5；不指定时自动探测。
.PARAMETER Baud
  烧录波特率，默认 460800。
.PARAMETER MonitorBaud
  日志监视波特率，默认 115200。
.PARAMETER MonitorSeconds
  读取启动日志的秒数，默认 15。
.PARAMETER EsptoolPath
  指定 esptool 可执行文件或 esptool.py。
.PARAMETER SkipFlash
  跳过烧录，只做探测、产物校验与日志读取。
.PARAMETER DryRun
  不烧录、不打开串口，只打印将执行的命令。
.PARAMETER ReportPath
  将 JSON 报告写入该路径。
#>
[CmdletBinding()]
param(
  [string]$BuildDir,
  [string]$Port,
  [int]$Baud = 460800,
  [int]$MonitorBaud = 115200,
  [int]$MonitorSeconds = 15,
  [string]$EsptoolPath,
  [switch]$SkipFlash,
  [switch]$DryRun,
  [string]$ReportPath
)

$ErrorActionPreference = "Continue"
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }

$checks = New-Object System.Collections.ArrayList
function Add-Check([string]$name, [string]$status, [string]$detail) {
  [void]$checks.Add([ordered]@{ name = $name; status = $status; detail = $detail })
  $mark = "[ ]"
  if ($status -eq "PASS") { $mark = "[PASS]" }
  elseif ($status -eq "FAIL") { $mark = "[FAIL]" }
  elseif ($status -eq "SKIP") { $mark = "[SKIP]" }
  elseif ($status -eq "WARN") { $mark = "[WARN]" }
  Write-Host ("{0} {1} - {2}" -f $mark, $name, $detail)
}

function Test-FileSafe([string]$p) {
  if ([string]::IsNullOrWhiteSpace($p)) { return $false }
  try { return (Test-Path -LiteralPath $p -PathType Leaf) } catch { return $false }
}

Write-Host "================ Nexora 真机硬件验收 ================"

# ---------------- 步骤 1：串口探测 ----------------
$KnownUsb = [ordered]@{
  "303A:1001" = "Espressif USB-Serial/JTAG"
  "1A86:7523" = "WCH CH340"
  "1A86:55D4" = "WCH CH9102"
  "10C4:EA60" = "Silicon Labs CP210x"
  "0403:6001" = "FTDI FT232"
}
$foundPorts = New-Object System.Collections.ArrayList
try {
  if (-not (Get-Command Get-CimInstance -ErrorAction SilentlyContinue)) { throw "当前环境不支持 Get-CimInstance（仅 Windows 可用）" }
  $devs = Get-CimInstance -ClassName Win32_PnPEntity -ErrorAction Stop | Where-Object { $_.Name -match "\(COM\d+\)" -or $_.PNPDeviceID -match "^USB\\VID_" }
  foreach ($d in $devs) {
    $id = [string]$d.PNPDeviceID
    $m = [regex]::Match($id, "VID_([0-9A-Fa-f]{4})&PID_([0-9A-Fa-f]{4})")
    if (-not $m.Success) { continue }
    $vp = ($m.Groups[1].Value + ":" + $m.Groups[2].Value).ToUpperInvariant()
    if (-not $KnownUsb.Contains($vp)) { continue }
    $cm = [regex]::Match([string]$d.Name, "\((COM\d+)\)")
    if (-not $cm.Success) { continue }
    [void]$foundPorts.Add([ordered]@{ port = $cm.Groups[1].Value; vidPid = $vp; chip = $KnownUsb[$vp]; name = [string]$d.Name; status = [string]$d.Status })
  }
} catch {
  Write-Host ("串口枚举失败：" + $_.Exception.Message)
}
$selectedPort = $Port
if (-not $selectedPort -and $foundPorts.Count -gt 0) {
  $pref = @($foundPorts | Where-Object { $_.vidPid -eq "303A:1001" })
  if ($pref.Count -gt 0) { $selectedPort = $pref[0].port } else { $selectedPort = $foundPorts[0].port }
}
$portList = @($foundPorts | ForEach-Object { $_.port + "(" + $_.chip + ")" }) -join ", "
if ($Port) {
  Add-Check "USB 串口探测" "PASS" ("使用指定串口 " + $Port + "；检测到：" + $portList)
} elseif ($selectedPort) {
  $st = "PASS"
  if ($foundPorts.Count -gt 1) { $st = "WARN" }
  Add-Check "USB 串口探测" $st ("选择 " + $selectedPort + "；检测到：" + $portList)
} else {
  $st = "FAIL"
  if ($DryRun) { $st = "WARN" }
  Add-Check "USB 串口探测" $st "未检测到 ESP32-S3 相关串口，请检查 USB 线、驱动或用 -Port 指定。"
}

# ---------------- 步骤 2：固件产物 ----------------
if (-not $BuildDir) {
  foreach ($c in @("generated\firmware\build", "build", "firmware\build")) {
    $p = Join-Path -ErrorAction SilentlyContinue (Get-Location).Path $c
    if (Test-Path -LiteralPath $p -PathType Container) { $BuildDir = $p; break }
  }
}
$images = New-Object System.Collections.ArrayList
$artifactSource = $null
if ($BuildDir -and (Test-Path -LiteralPath $BuildDir -PathType Container)) {
  $BuildDir = (Resolve-Path -LiteralPath $BuildDir).Path
  $fa = Join-Path -ErrorAction SilentlyContinue $BuildDir "flasher_args.json"
  $flashArgs = Join-Path -ErrorAction SilentlyContinue $BuildDir "flash_args"
  if (Test-FileSafe $fa) {
    try {
      $j = Get-Content -LiteralPath $fa -Raw -Encoding UTF8 | ConvertFrom-Json
      $artifactSource = "flasher_args.json"
      if ($j.flash_files) {
        foreach ($prop in $j.flash_files.PSObject.Properties) {
          [void]$images.Add([ordered]@{ offset = $prop.Name; file = [string]$prop.Value })
        }
      } else {
        foreach ($k in @("bootloader", "partition_table", "app")) {
          $node = $j.$k
          if (-not $node -and $k -eq "partition_table") { $node = $j."partition-table" }
          if ($node -and $node.file) { [void]$images.Add([ordered]@{ offset = [string]$node.offset; file = [string]$node.file }) }
        }
      }
    } catch { $artifactSource = $null }
  }
  if ($images.Count -eq 0 -and (Test-FileSafe $flashArgs)) {
    $artifactSource = "flash_args"
    foreach ($line in (Get-Content -LiteralPath $flashArgs -Encoding UTF8)) {
      $m = [regex]::Match($line, "^\s*(0x[0-9A-Fa-f]+)\s+(\S+)\s*$")
      if ($m.Success) { [void]$images.Add([ordered]@{ offset = $m.Groups[1].Value; file = $m.Groups[2].Value }) }
    }
  }
  if ($images.Count -eq 0) {
    $artifactSource = "standard-paths"
    $appBin = $null
    $pd = Join-Path -ErrorAction SilentlyContinue $BuildDir "project_description.json"
    if (Test-FileSafe $pd) {
      try {
        $pj = Get-Content -LiteralPath $pd -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($pj.app_bin) { $appBin = Split-Path -Leaf ([string]$pj.app_bin) }
      } catch { }
    }
    if (-not $appBin) {
      $bins = @(Get-ChildItem -LiteralPath $BuildDir -Filter "*.bin" -File -ErrorAction SilentlyContinue)
      if ($bins.Count -gt 0) { $appBin = $bins[0].Name }
      else { $appBin = "nexora_app.bin" }
    }
    [void]$images.Add([ordered]@{ offset = "0x0"; file = "bootloader\bootloader.bin" })
    [void]$images.Add([ordered]@{ offset = "0x8000"; file = "partition_table\partition-table.bin" })
    [void]$images.Add([ordered]@{ offset = "0x10000"; file = $appBin })
  }
}

$artifactsOk = $images.Count -gt 0
$artifactDetails = New-Object System.Collections.ArrayList
$imageReport = New-Object System.Collections.ArrayList
foreach ($img in $images) {
  $rel = $img.file -replace "/", "\"
  $full = $rel
  if (-not [System.IO.Path]::IsPathRooted($rel)) { $full = Join-Path -ErrorAction SilentlyContinue $BuildDir $rel }
  $entry = [ordered]@{ offset = $img.offset; file = $full; size = 0; magic = $null; ok = $false }
  if (-not (Test-FileSafe $full)) {
    $artifactsOk = $false
    [void]$artifactDetails.Add($img.offset + " 缺失 " + $rel)
  } else {
    $bytes = [System.IO.File]::ReadAllBytes($full)
    $entry.size = $bytes.Length
    if ($bytes.Length -gt 0) { $entry.magic = ("0x{0:X2}" -f $bytes[0]) }
    $isPartition = ($rel -match "(?i)partition")
    $magicOk = $true
    if (-not $isPartition) { $magicOk = ($bytes.Length -gt 0 -and $bytes[0] -eq 0xE9) }
    if ($bytes.Length -le 0 -or -not $magicOk) {
      $artifactsOk = $false
      [void]$artifactDetails.Add($img.offset + " " + $rel + " 无效（大小 " + $bytes.Length + "，首字节 " + $entry.magic + "）")
    } else {
      $entry.ok = $true
      [void]$artifactDetails.Add($img.offset + " " + $rel + " " + $bytes.Length + "B " + $entry.magic)
    }
  }
  [void]$imageReport.Add($entry)
}
if (-not $BuildDir) { Add-Check "固件产物校验" "FAIL" "未找到构建目录，请用 -BuildDir 指定 <项目>\generated\firmware\build。" }
elseif ($artifactsOk) { Add-Check "固件产物校验" "PASS" ("来源 " + $artifactSource + "：" + (@($artifactDetails) -join "；")) }
else { Add-Check "固件产物校验" "FAIL" ("来源 " + $artifactSource + "：" + (@($artifactDetails) -join "；")) }

# ---------------- 步骤 3：esptool ----------------
$pythonForEsptool = $null
$detect = $null
$detectScript = Join-Path -ErrorAction SilentlyContinue $PSScriptRoot "detect-toolchain.ps1"
if (Test-FileSafe $detectScript) {
  try {
    $exe = "powershell.exe"
    try { $cur = (Get-Process -Id $PID).Path; if ($cur) { $exe = $cur } } catch { }
    $raw = & $exe -NoProfile -ExecutionPolicy Bypass -File $detectScript 2>$null | Out-String
    $detect = $raw | ConvertFrom-Json
  } catch { $detect = $null }
}
if (-not $EsptoolPath -and $detect -and $detect.esptoolPath) { $EsptoolPath = [string]$detect.esptoolPath }
if ($detect -and $detect.pythonPath) { $pythonForEsptool = [string]$detect.pythonPath }
if (-not $pythonForEsptool) {
  $pc = Get-Command python -ErrorAction SilentlyContinue
  if ($pc) { $pythonForEsptool = $pc.Source }
}

function Get-EsptoolInvocation([string[]]$tail) {
  if ($EsptoolPath -and $EsptoolPath -like "*.py") {
    return @{ Exe = $pythonForEsptool; Args = @($EsptoolPath) + $tail }
  }
  return @{ Exe = $EsptoolPath; Args = $tail }
}
function Format-Cmd($inv) {
  return ([string]$inv.Exe + " " + (@($inv.Args) | ForEach-Object { if ($_ -match "\s") { '"' + $_ + '"' } else { $_ } }) -join " ")
}

$chipArgs = @("--chip", "esp32s3", "--port", [string]$selectedPort, "--baud", [string]$Baud, "chip_id")
$writeArgs = @("--chip", "esp32s3", "--port", [string]$selectedPort, "--baud", [string]$Baud, "--before", "default_reset", "--after", "hard_reset", "write_flash", "-z", "--flash_mode", "dio", "--flash_freq", "80m", "--flash_size", "detect")
foreach ($img in $imageReport) { $writeArgs += @([string]$img.offset, [string]$img.file) }
$chipCmd = Format-Cmd (Get-EsptoolInvocation $chipArgs)
$flashCmd = Format-Cmd (Get-EsptoolInvocation $writeArgs)

$flashOk = $false
if (-not $EsptoolPath) {
  Add-Check "esptool 定位" "FAIL" "未找到 esptool，请先运行 setup-espidf.ps1 或用 -EsptoolPath 指定。"
} else {
  Add-Check "esptool 定位" "PASS" $EsptoolPath
}

if ($DryRun) {
  Add-Check "芯片探测 chip_id" "SKIP" ("DryRun：" + $chipCmd)
  Add-Check "固件烧录 write_flash" "SKIP" ("DryRun：" + $flashCmd)
} elseif ($SkipFlash) {
  Add-Check "芯片探测 chip_id" "SKIP" "已指定 -SkipFlash"
  Add-Check "固件烧录 write_flash" "SKIP" "已指定 -SkipFlash"
} elseif (-not $EsptoolPath -or -not $selectedPort -or -not $artifactsOk) {
  Add-Check "芯片探测 chip_id" "SKIP" "前置条件不满足（esptool / 串口 / 固件产物）"
  Add-Check "固件烧录 write_flash" "SKIP" "前置条件不满足"
} else {
  $inv = Get-EsptoolInvocation $chipArgs
  $chipOut = & $inv.Exe @($inv.Args) 2>&1 | Out-String
  $chipCode = $LASTEXITCODE
  if ($chipCode -eq 0 -and $chipOut -match "(?i)ESP32-S3|Chip is") {
    Add-Check "芯片探测 chip_id" "PASS" (($chipOut -split "\r?\n" | Where-Object { $_ -match "(?i)chip is|Chip type|Detecting" } | Select-Object -First 2) -join " ")
  } else {
    Add-Check "芯片探测 chip_id" "FAIL" ("退出码 " + $chipCode + "：" + ($chipOut.Trim() -replace "\s+", " "))
  }
  if ($chipCode -eq 0) {
    $inv = Get-EsptoolInvocation $writeArgs
    Write-Host ("烧录命令：" + $flashCmd)
    $flashOut = & $inv.Exe @($inv.Args) 2>&1 | Out-String
    $flashCode = $LASTEXITCODE
    if ($flashCode -eq 0 -and $flashOut -match "(?i)Hash of data verified") {
      $flashOk = $true
      Add-Check "固件烧录 write_flash" "PASS" "写入完成且 Hash of data verified"
    } elseif ($flashCode -eq 0) {
      $flashOk = $true
      Add-Check "固件烧录 write_flash" "WARN" "esptool 退出码 0，但未看到 Hash of data verified"
    } else {
      Add-Check "固件烧录 write_flash" "FAIL" ("退出码 " + $flashCode + "：" + (($flashOut.Trim() -replace "\s+", " ")))
    }
  } else {
    Add-Check "固件烧录 write_flash" "SKIP" "芯片探测失败，未烧录"
  }
}

# ---------------- 步骤 4：启动日志 ----------------
$log = ""
$markers = [ordered]@{
  romBoot      = $false
  nexoraBoot   = $false
  displayReady = $false
  demoReady    = $false
  panic        = $false
}
if ($DryRun) {
  Add-Check "串口启动日志" "SKIP" ("DryRun：将以 " + $MonitorBaud + " 打开 " + $selectedPort + " 读取 " + $MonitorSeconds + " 秒")
} elseif (-not $selectedPort) {
  Add-Check "串口启动日志" "SKIP" "没有可用串口"
} else {
  $sp = $null
  try {
    $sp = New-Object System.IO.Ports.SerialPort($selectedPort, $MonitorBaud, [System.IO.Ports.Parity]::None, 8, [System.IO.Ports.StopBits]::One)
    $sp.ReadTimeout = 500
    $sp.DtrEnable = $false
    $sp.RtsEnable = $false
    $sp.Encoding = [System.Text.Encoding]::UTF8
    $opened = $false
    for ($try = 0; $try -lt 10 -and -not $opened; $try++) {
      try { $sp.Open(); $opened = $true } catch { Start-Sleep -Milliseconds 500 }
    }
    if (-not $opened) { throw "无法打开串口 " + $selectedPort + "（可能被占用）" }
    # 通过 RTS 触发复位，确保捕获完整启动日志（USB-Serial/JTAG 与常见 USB 转串口均适用）
    try {
      $sp.DtrEnable = $false
      $sp.RtsEnable = $true
      Start-Sleep -Milliseconds 150
      $sp.RtsEnable = $false
    } catch { }
    $sb = New-Object System.Text.StringBuilder
    $deadline = (Get-Date).AddSeconds($MonitorSeconds)
    while ((Get-Date) -lt $deadline) {
      try {
        $chunk = $sp.ReadExisting()
        if ($chunk) { [void]$sb.Append($chunk) }
      } catch { }
      Start-Sleep -Milliseconds 100
    }
    $log = $sb.ToString()
  } catch {
    Add-Check "串口启动日志" "FAIL" $_.Exception.Message
  } finally {
    if ($sp) { try { if ($sp.IsOpen) { $sp.Close() } } catch { }; try { $sp.Dispose() } catch { } }
  }

  if ($log -or -not (@($checks | Where-Object { $_.name -eq "串口启动日志" }).Count)) {
    $markers.romBoot = [bool]($log -match "(?i)ESP-ROM:esp32s3|rst:0x|boot:0x|esp32s3")
    $markers.nexoraBoot = [bool]($log -match "nexora_main|Booting Nexora project|app_main")
    $markers.displayReady = [bool]($log -match "ST7789 SPI display ready|SPI display ready")
    $markers.demoReady = [bool]($log -match "Nexora motor demo ready|nexora_debug_agent v\d+ ready")
    $markers.panic = [bool]($log -match "(?i)Guru Meditation|abort\(\) was called|Backtrace:|assert failed|ESP_ERROR_CHECK failed|Brownout|Rebooting\.\.\.|stack overflow|CORRUPT HEAP")
    $detail = "收到 " + $log.Length + " 字符；ROM/boot=" + $markers.romBoot + "，Nexora 启动=" + $markers.nexoraBoot + "，ST7789 就绪=" + $markers.displayReady + "，应用就绪=" + $markers.demoReady + "，崩溃=" + $markers.panic
    if ($markers.panic) { Add-Check "串口启动日志" "FAIL" $detail }
    elseif ($markers.nexoraBoot -and $markers.displayReady) { Add-Check "串口启动日志" "PASS" $detail }
    elseif ($log.Length -gt 0) { Add-Check "串口启动日志" "WARN" $detail }
    else { Add-Check "串口启动日志" "FAIL" "未收到任何串口输出" }
  }
}

# ---------------- 汇总 ----------------
Write-Host ""
Write-Host "================ 验收清单汇总 ================"
foreach ($c in $checks) { Write-Host ("  {0,-6} {1}" -f $c.status, $c.name) }
Write-Host "  [人工] 观察 2.0 寸 ST7789 屏幕是否点亮并正确显示中文界面（脚本无法判断屏幕画面）"
$failed = @($checks | Where-Object { $_.status -eq "FAIL" }).Count

$report = [ordered]@{
  schemaVersion = 1
  tool          = "nexora-verify-hardware"
  generatedAt   = (Get-Date).ToString("o")
  dryRun        = [bool]$DryRun
  skipFlash     = [bool]$SkipFlash
  port          = $selectedPort
  detectedPorts = @($foundPorts)
  buildDir      = $BuildDir
  artifactSource = $artifactSource
  images        = @($imageReport)
  esptoolPath   = $EsptoolPath
  chipIdCommand = $chipCmd
  flashCommand  = $flashCmd
  markers       = $markers
  serialLog     = $log
  checks        = @($checks)
  failed        = $failed
  manualChecks  = @("2.0 寸 ST7789 屏幕点亮", "中文界面渲染正常", "屏幕方向与颜色正常")
}
if ($ReportPath) {
  try {
    $rd = Split-Path -Parent $ReportPath
    if ($rd -and -not (Test-Path -LiteralPath $rd)) { New-Item -ItemType Directory -Path $rd -Force | Out-Null }
    [System.IO.File]::WriteAllText($ReportPath, ($report | ConvertTo-Json -Depth 8), (New-Object System.Text.UTF8Encoding($false)))
    Write-Host ("报告已写入：" + $ReportPath)
  } catch { Write-Host ("写入报告失败：" + $_.Exception.Message) }
}
if ($failed -gt 0 -and -not $DryRun) { exit 1 }
exit 0
