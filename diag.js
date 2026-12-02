'use strict';
// Registro diagnostico dell'avvio, solo se esiste %LOCALAPPDATA%\RoboDust\diag\attiva (poi si spegne da solo).
// 1) annota ogni programma lanciato da WinRoboDust; 2) per 120 s annota i processi nuovi del PC
// (con chi li ha lanciati) e le finestre visibili. Va caricato PRIMA degli altri moduli.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const DIR = path.join(process.env.LOCALAPPDATA || '', 'RoboDust', 'diag');
const FLAG = path.join(DIR, 'attiva');
let on = false;
try { on = fs.existsSync(FLAG); } catch {}

if (on) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const LOG = path.join(DIR, `app-${stamp}.log`);
  const t0 = Date.now();
  const w = (s) => { try { fs.appendFileSync(LOG, `${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s ${s}\n`); } catch {} };
  w(`avvio WinRoboDust pid=${process.pid} uptime PC=${Math.round(require('os').uptime())}s`);
  for (const fn of ['spawn', 'execFile', 'exec', 'fork']) {
    const orig = cp[fn];
    cp[fn] = function (...a) {
      const opts = a.find((x) => x && typeof x === 'object' && !Array.isArray(x)) || {};
      const args = Array.isArray(a[1]) ? a[1].join(' ') : '';
      const child = orig.apply(this, a);
      w(`LANCIA ${fn} pid=${child && child.pid} hide=${!!opts.windowsHide} detached=${!!opts.detached} :: ${a[0]} ${args}`.slice(0, 400));
      return child;
    };
  }
  try { fs.unlinkSync(FLAG); } catch {}   // una volta sola
  // osservatore esterno: niente Add-Type (compilare C# aprirebbe a sua volta delle console)
  const ps1 = path.join(DIR, 'osserva.ps1');
  fs.writeFileSync(ps1, `
$out = '${path.join(DIR, `pc-${stamp}.log`).replace(/'/g, "''")}'
$t0 = Get-Date; $seen = @{}; $wins = @{}
"uptime PC: " + [int]((Get-Date) - (Get-CimInstance Win32_OperatingSystem).LastBootUpTime).TotalSeconds + "s" | Out-File $out -Encoding utf8
foreach ($p in Get-CimInstance Win32_Process) { $seen[[int]$p.ProcessId] = 1 }
while (((Get-Date) - $t0).TotalSeconds -lt 120) {
  $s = '{0,6:N1}s' -f ((Get-Date) - $t0).TotalSeconds
  $all = Get-CimInstance Win32_Process; $by = @{}; foreach ($p in $all) { $by[[int]$p.ProcessId] = $p }
  foreach ($p in $all) { if (-not $seen[[int]$p.ProcessId]) { $seen[[int]$p.ProcessId] = 1
    $par = $by[[int]$p.ParentProcessId]; $gp = if ($par) { $by[[int]$par.ParentProcessId] } else { $null }
    "$s NUOVO $($p.Name) [$($p.ProcessId)] <- $($par.Name) [$($p.ParentProcessId)] <- $($gp.Name) :: $($p.CommandLine)" | Out-File $out -Append -Encoding utf8 } }
  foreach ($g in Get-Process | Where-Object { $_.MainWindowHandle -ne 0 }) { $k = "$($g.Id)|$($g.MainWindowTitle)"
    if (-not $wins[$k]) { $wins[$k] = 1; "$s FINESTRA $($g.ProcessName) [$($g.Id)] '$($g.MainWindowTitle)'" | Out-File $out -Append -Encoding utf8 } }
  Start-Sleep -Milliseconds 200
}
"fine" | Out-File $out -Append -Encoding utf8
`);
  cp.spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], { windowsHide: true, stdio: 'ignore' }).unref();
}
module.exports = { on };
