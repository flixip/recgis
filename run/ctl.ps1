# minigis 服务启停控制脚本（PowerShell 5.1 / 7.x 通用，不依赖 .cmd）
#
#   .\run\ctl.ps1 start | stop | restart | status | logs  [tiles|gis|all]
#
# 若被执行策略拦住，用：
#   powershell -NoProfile -ExecutionPolicy Bypass -File run\ctl.ps1 status
#
# 进程形态：python -m uvicorn <module>:app --host 127.0.0.1 --port <port>
# PID 落在 run\logs\<name>.pid，输出落 run\logs\<name>.out.log / .err.log。
# 端口被别人占着时不静默跳过：先报出来，让调用者决定。

[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('start', 'stop', 'restart', 'status', 'logs', 'help')]
    [string]$Action = 'status',

    [Parameter(Position = 1)]
    [string]$Target = 'all'
)

$ErrorActionPreference = 'Stop'

# ---------------------------------------------------------------- 服务表
# 加一个服务就在这里加一行，别的地方都不用动。
$Services = @(
    [pscustomobject]@{ name = 'tiles'; module = 'minigis.services.ttserver:app';
                       port = 8000; health = '/healthz'; note = 'titiler 动态切片' },
    [pscustomobject]@{ name = 'gis';   module = 'minigis.services.gisserver:app';
                       port = 8001; health = '/healthz'; note = 'GIS 服务（catalog + 渲染 + 瓦片代理，托管 webui/dist）' }
)

$Root   = Split-Path -Parent $PSScriptRoot      # E:\github\minigis
$LogDir = Join-Path $PSScriptRoot 'logs'

# ---------------------------------------------------------------- 解释器
# 默认 python 3.13 没有 numpy/rasterio，必须用 conda 那个（可用 MINIGIS_PYTHON 覆盖）。
$Python = $env:MINIGIS_PYTHON
if (-not $Python) {
    if (Test-Path 'E:\miniconda3\python.exe') { $Python = 'E:\miniconda3\python.exe' }
    else { $Python = 'python' }
}

function Write-Head([string]$text) { Write-Host $text -ForegroundColor Cyan }
function Fail([string]$text) { Write-Host "  [失败] $text" -ForegroundColor Red; exit 1 }

function Get-Chosen {
    if ($Target -eq 'all') { return $Services }
    $hit = @($Services | Where-Object { $_.name -eq $Target })
    if ($hit.Count -eq 0) { Fail "没有这个服务：$Target（可选：$(($Services.name) -join ' / ') / all）" }
    return $hit
}

function Get-PidPath($svc) { Join-Path $LogDir "$($svc.name).pid" }
function Get-OutLog($svc) { Join-Path $LogDir "$($svc.name).out.log" }
function Get-ErrLog($svc) { Join-Path $LogDir "$($svc.name).err.log" }

function Get-StoredPid($svc) {
    $path = Get-PidPath $svc
    if (-not (Test-Path $path)) { return 0 }
    return [int]((Get-Content $path -Raw).Trim())
}

function Test-Alive([int]$procId) {
    if ($procId -le 0) { return $false }
    return [bool](Get-Process -Id $procId -ErrorAction SilentlyContinue)
}

function Get-PortOwner([int]$port) {
    $conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
            Select-Object -First 1
    if ($conn) { return [int]$conn.OwningProcess }
    return 0
}

function Test-OurProcess([int]$procId, [string]$module) {
    # 认进程不认端口：命令行里得同时有 uvicorn 和本服务的 module
    if ($procId -le 0) { return $false }
    $cmd = (Get-CimInstance Win32_Process -Filter "ProcessId=$procId" -ErrorAction SilentlyContinue).CommandLine
    if (-not $cmd) { return $false }
    return ($cmd -like '*uvicorn*' -and $cmd -like "*$module*")
}

function Test-Health($svc) {
    $url = "http://127.0.0.1:$($svc.port)$($svc.health)"
    try {
        $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2
        return ($r.StatusCode -eq 200)
    } catch { return $false }
}

function Start-One($svc) {
    New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

    $stored = Get-StoredPid $svc
    if (Test-Alive $stored) {
        Write-Host "  $($svc.name): 已在跑 (pid $stored, 端口 $($svc.port))" -ForegroundColor DarkGray
        return
    }
    if (Test-Path (Get-PidPath $svc)) { Remove-Item (Get-PidPath $svc) -Force }

    $owner = Get-PortOwner $svc.port
    if ($owner -gt 0) {
        if (Test-OurProcess $owner $svc.module) {
            # 上次没留 pid 但确实是本服务：认领回来，不重复起
            Set-Content -Path (Get-PidPath $svc) -Value $owner -NoNewline -Encoding ascii
            Write-Host "  $($svc.name): 端口 $($svc.port) 上已是本服务 (pid $owner)，已认领" -ForegroundColor Yellow
            return
        }
        Fail "端口 $($svc.port) 被别的进程占着 (pid $owner)，没敢起 $($svc.name)。先查：Get-Process -Id $owner | Select-Object ProcessName,Path"
    }

    $env:PYTHONPATH = $Root
    $env:GDAL_PAM_ENABLED = 'NO'          # 别在 test_data 旁边写 .aux.xml
    $env:PYTHONUNBUFFERED = '1'

    $cli = @('-m', 'uvicorn', $svc.module, '--host', '127.0.0.1', '--port', "$($svc.port)", '--log-level', 'info')
    $proc = Start-Process -FilePath $Python -ArgumentList $cli -WorkingDirectory $Root `
            -RedirectStandardOutput (Get-OutLog $svc) -RedirectStandardError (Get-ErrLog $svc) `
            -WindowStyle Hidden -PassThru
    Set-Content -Path (Get-PidPath $svc) -Value $proc.Id -NoNewline -Encoding ascii

    for ($i = 0; $i -lt 60; $i++) {
        if ($proc.HasExited) { break }
        if (Test-Health $svc) {
            Write-Host "  $($svc.name): 起来了 pid $($proc.Id) -> http://127.0.0.1:$($svc.port)  [$($svc.note)]" -ForegroundColor Green
            return
        }
        Start-Sleep -Milliseconds 250
    }

    Write-Host "  $($svc.name): 15s 内没过健康检查" -ForegroundColor Red
    if (Test-Path (Get-ErrLog $svc)) {
        Write-Host '  --- 错误日志尾部 -----------------------------------------------------' -ForegroundColor Red
        Get-Content (Get-ErrLog $svc) -Tail 20 | ForEach-Object { Write-Host "  $_" -ForegroundColor DarkRed }
    }
    if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
    Remove-Item (Get-PidPath $svc) -Force -ErrorAction SilentlyContinue
    Fail "$($svc.name) 启动失败"
}

function Stop-One($svc) {
    $stored = Get-StoredPid $svc
    $owner  = Get-PortOwner $svc.port

    if (-not (Test-Alive $stored)) {
        if ($owner -gt 0 -and (Test-OurProcess $owner $svc.module)) { $stored = $owner }
        elseif ($owner -gt 0) {
            Write-Host "  $($svc.name): 端口 $($svc.port) 是别的进程 (pid $owner)，不动它" -ForegroundColor Yellow
            return
        }
        else {
            Write-Host "  $($svc.name): 没在跑" -ForegroundColor DarkGray
            Remove-Item (Get-PidPath $svc) -Force -ErrorAction SilentlyContinue
            return
        }
    }

    Stop-Process -Id $stored -Force
    for ($i = 0; $i -lt 40; $i++) {
        if ((Get-PortOwner $svc.port) -eq 0 -and -not (Test-Alive $stored)) { break }
        Start-Sleep -Milliseconds 100
    }
    Remove-Item (Get-PidPath $svc) -Force -ErrorAction SilentlyContinue
    Write-Host "  $($svc.name): 已停 (pid $stored, 端口 $($svc.port) 已释放)" -ForegroundColor Green
}

function Show-Status($svc) {
    $stored = Get-StoredPid $svc
    $owner  = Get-PortOwner $svc.port
    if ((Test-Alive $stored) -and (Test-Health $svc)) {
        Write-Host ("  {0,-6} 运行中  pid {1,-7} 端口 {2}  http://127.0.0.1:{2}" -f $svc.name, $stored, $svc.port) -ForegroundColor Green
    } elseif (Test-Alive $stored) {
        Write-Host ("  {0,-6} 进程在但健康检查不通  pid {1}  端口 {2}" -f $svc.name, $stored, $svc.port) -ForegroundColor Yellow
    } elseif ($owner -gt 0) {
        Write-Host ("  {0,-6} 未托管（端口 {1} 被 pid {2} 占着）" -f $svc.name, $svc.port, $owner) -ForegroundColor Yellow
    } else {
        Write-Host ("  {0,-6} 未运行  端口 {1} 空闲" -f $svc.name, $svc.port) -ForegroundColor DarkGray
    }
}

# ---------------------------------------------------------------- 主流程
if ($Action -eq 'help') {
    Write-Head '用法: .\run\ctl.ps1 start|stop|restart|status|logs [tiles|gis|all]'
    $Services | ForEach-Object {
        Write-Host ("  {0,-6} 端口 {1}  http://127.0.0.1:{1}  {2}" -f $_.name, $_.port, $_.note)
    }
    exit 0
}

Write-Head "minigis ctl · $Action · 目标 $Target · python $Python"
if ($Action -in @('start', 'restart')) {
    & $Python -c "import uvicorn, fastapi, rio_tiler, titiler.core" 2>$null
    if ($LASTEXITCODE -ne 0) {
        Fail "解释器 $Python 缺 fastapi/uvicorn/rio-tiler/titiler.core，先装：$Python -m pip install titiler.core 'rio-tiler>=9.1,<10'"
    }
}

$chosen = Get-Chosen
switch ($Action) {
    'start' { foreach ($svc in $chosen) { Start-One $svc } }
    'stop'  { foreach ($svc in $chosen) { Stop-One $svc } }
    'restart' {
        foreach ($svc in $chosen) { Stop-One $svc }
        Start-Sleep -Milliseconds 300
        foreach ($svc in $chosen) { Start-One $svc }
    }
    'status' { foreach ($svc in $chosen) { Show-Status $svc } }
    'logs' {
        foreach ($svc in $chosen) {
            foreach ($f in @((Get-OutLog $svc), (Get-ErrLog $svc))) {
                if ((Test-Path $f) -and (Get-Item $f).Length -gt 0) {
                    Write-Head "== $f =="
                    Get-Content $f -Tail 20
                }
            }
        }
    }
}
exit 0
