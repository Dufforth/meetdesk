# Samples MeetDesk CPU per process type and GPU engine use for a few seconds.
# Run it while sharing your screen (and once while not sharing) to compare.
#   powershell -File scripts\perf-sample.ps1 [-Seconds 15]
param([int]$Seconds = 15)
$cores = [Environment]::ProcessorCount
$procs = @{}
Get-CimInstance Win32_Process -Filter "Name='MeetDesk.exe'" | ForEach-Object {
  $t = if ($_.CommandLine -match '--type=([\w-]+)') { $matches[1] } else { 'browser' }
  if ($t -eq 'renderer' -and $_.CommandLine -match '--app-path') { $t = 'renderer' }
  $procs[[int]$_.ProcessId] = $t
}
if (-not $procs.Count) { 'MeetDesk is not running.'; return }
$before = @{}; foreach ($id in $procs.Keys) { $p = Get-Process -Id $id -ErrorAction SilentlyContinue; if ($p) { $before[$id] = $p.TotalProcessorTime.TotalMilliseconds } }
$gpu = (Get-Counter '\GPU Engine(*)\Utilization Percentage' -SampleInterval 1 -MaxSamples $Seconds -ErrorAction SilentlyContinue).CounterSamples
$cpu = @{}
foreach ($id in $before.Keys) {
  $p = Get-Process -Id $id -ErrorAction SilentlyContinue; if (-not $p) { continue }
  $pct = ($p.TotalProcessorTime.TotalMilliseconds - $before[$id]) / ($Seconds * 10 * $cores)
  $key = $procs[$id]; $cpu[$key] = ($cpu[$key] + $pct)
  if ($pct -ge 2) { "  pid $id ($key): {0:N1}% CPU, {1:N0} MB" -f $pct, ($p.WorkingSet64 / 1MB) }
}
"MeetDesk CPU by process type (% of whole PC, $cores logical cores, $Seconds s):"
$cpu.GetEnumerator() | Sort-Object Value -Descending | ForEach-Object { "  {0,-12} {1,5:N1}%" -f $_.Key, $_.Value }
"  total        {0,5:N1}%" -f (($cpu.Values | Measure-Object -Sum).Sum)
"MeetDesk GPU engines (average %):"
$gpu | Where-Object { $_.InstanceName -match 'pid_(\d+)_.*engtype_(\w+)' -and $procs.ContainsKey([int]$matches[1]) } |
  Group-Object { $null = $_.InstanceName -match 'engtype_(\w+)'; $matches[1] } |
  ForEach-Object { $a = ($_.Group | Measure-Object CookedValue -Sum).Sum / $Seconds; if ($a -ge 0.1) { "  {0,-12} {1,5:N1}%" -f $_.Name, $a } }
$tot = (Get-Counter '\Processor(_Total)\% Processor Time' -ErrorAction SilentlyContinue).CounterSamples.CookedValue
"Whole PC CPU right now: {0:N0}%" -f $tot
