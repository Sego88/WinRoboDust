# desktop-icons.ps1 — legge e sposta le icone del desktop di Windows (mai i file: solo la loro posizione).
# Senza parametri: stampa una volta il JSON delle icone.
# Con -Serve: resta acceso e risponde a un comando JSON per riga su stdin (read | set | fg | usage).
# Come funziona: la scrivania e' una ListView ("SysListView32") di Esplora risorse;
# le parliamo con i messaggi standard LVM_* (gli stessi che usa Esplora quando trascini un'icona).
# Con -Build: compila solo la DLL accanto allo script (la usa "npm run dist" per metterla nell'installer).
param([switch]$Serve, [switch]$Build)
$ErrorActionPreference = 'Stop'
$utf8 = New-Object Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8

$src = @'
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class DeskIcons {
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string c, string t);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr p, IntPtr after, string c, string t);
  [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern int MapWindowPoints(IntPtr from, IntPtr to, ref RECT r, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr VirtualAllocEx(IntPtr p, IntPtr a, UIntPtr size, uint type, uint prot);
  [DllImport("kernel32.dll")] static extern bool VirtualFreeEx(IntPtr p, IntPtr a, UIntPtr size, uint type);
  [DllImport("kernel32.dll")] static extern bool WriteProcessMemory(IntPtr p, IntPtr a, byte[] b, UIntPtr n, out UIntPtr w);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr p, IntPtr a, byte[] b, UIntPtr n, out UIntPtr r);

  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }

  const uint LVM_FIRST = 0x1000, LVM_GETITEMCOUNT = LVM_FIRST + 4, LVM_GETITEMRECT = LVM_FIRST + 14, LVM_GETITEMTEXTW = LVM_FIRST + 115;
  const uint LVM_GETITEMPOSITION = LVM_FIRST + 16, LVM_SETITEMPOSITION32 = LVM_FIRST + 49, LVM_GETITEMSPACING = LVM_FIRST + 51, LVM_GETEXTENDEDLISTVIEWSTYLE = LVM_FIRST + 55;
  const uint PROC = 0x0008 | 0x0010 | 0x0020 | 0x0400; // VM_OPERATION | VM_READ | VM_WRITE | QUERY_INFORMATION

  static IntPtr lv = IntPtr.Zero, hp = IntPtr.Zero, mem = IntPtr.Zero;
  static bool dpi = false;

  static IntPtr FindListView() {
    IntPtr def = FindWindowEx(FindWindow("Progman", null), IntPtr.Zero, "SHELLDLL_DefView", null);
    if (def == IntPtr.Zero) {
      // con lo sfondo a presentazione la scrivania sta dentro una finestra "WorkerW"
      EnumWindows((h, l) => { IntPtr d = FindWindowEx(h, IntPtr.Zero, "SHELLDLL_DefView", null); if (d != IntPtr.Zero) { def = d; return false; } return true; }, IntPtr.Zero);
    }
    return def == IntPtr.Zero ? IntPtr.Zero : FindWindowEx(def, IntPtr.Zero, "SysListView32", null);
  }

  // apre (o riapre, se Esplora e' ripartito) il collegamento con la ListView
  static string Open() {
    if (!dpi) { SetProcessDPIAware(); dpi = true; }
    if (lv != IntPtr.Zero && IsWindow(lv) && hp != IntPtr.Zero) return null;
    Close();
    lv = FindListView();
    if (lv == IntPtr.Zero) return "scrivania non trovata";
    uint pid; GetWindowThreadProcessId(lv, out pid);
    hp = OpenProcess(PROC, false, pid);
    if (hp == IntPtr.Zero) { lv = IntPtr.Zero; return "accesso negato"; }
    mem = VirtualAllocEx(hp, IntPtr.Zero, (UIntPtr)4096, 0x1000 | 0x2000, 0x04);
    return null;
  }
  public static void Close() {
    if (hp != IntPtr.Zero) { if (mem != IntPtr.Zero) VirtualFreeEx(hp, mem, UIntPtr.Zero, 0x8000); CloseHandle(hp); }
    hp = mem = lv = IntPtr.Zero;
  }

  static UIntPtr io;
  static int Count() { return (int)SendMessage(lv, LVM_GETITEMCOUNT, IntPtr.Zero, IntPtr.Zero); }
  // rettangolo dell'immagine dell'icona (LVIR_ICON = 1) in pixel fisici dello schermo
  static RECT IconRect(int i) {
    byte[] r = new byte[16]; BitConverter.GetBytes(1).CopyTo(r, 0);
    WriteProcessMemory(hp, mem, r, (UIntPtr)16, out io);
    SendMessage(lv, LVM_GETITEMRECT, (IntPtr)i, mem);
    ReadProcessMemory(hp, mem, r, (UIntPtr)16, out io);
    RECT rc = new RECT { L = BitConverter.ToInt32(r, 0), T = BitConverter.ToInt32(r, 4), R = BitConverter.ToInt32(r, 8), B = BitConverter.ToInt32(r, 12) };
    MapWindowPoints(lv, IntPtr.Zero, ref rc, 2);
    return rc;
  }
  // testo (LVITEMW a 64 bit: mask@0, iItem@4, iSubItem@8, pszText@24, cchTextMax@32)
  static string Text(int i) {
    byte[] it = new byte[88];
    BitConverter.GetBytes(1).CopyTo(it, 0);
    BitConverter.GetBytes(i).CopyTo(it, 4);
    BitConverter.GetBytes((long)mem + 512).CopyTo(it, 24);
    BitConverter.GetBytes(260).CopyTo(it, 32);
    WriteProcessMemory(hp, mem + 128, it, (UIntPtr)88, out io);
    int len = (int)SendMessage(lv, LVM_GETITEMTEXTW, (IntPtr)i, mem + 128);
    byte[] tb = new byte[Math.Max(0, Math.Min(len, 259)) * 2];
    if (tb.Length > 0) ReadProcessMemory(hp, mem + 512, tb, (UIntPtr)tb.Length, out io);
    return Encoding.Unicode.GetString(tb);
  }
  static string Esc(string s) {
    var sb = new StringBuilder();
    foreach (char c in s) { if (c == '\\') sb.Append("\\\\"); else if (c == '"') sb.Append("\\\""); else if (c < 32) sb.Append(' '); else sb.Append(c); }
    return sb.ToString();
  }
  static string Err(string e) { return "{\"error\":\"" + Esc(e) + "\",\"items\":[]}"; }

  public static string Read() {
    string e = Open(); if (e != null) return Err(e);
    bool visible = IsWindowVisible(lv);
    long style = (long)GetWindowLongPtr(lv, -16);
    long ex = (long)SendMessage(lv, LVM_GETEXTENDEDLISTVIEWSTYLE, IntPtr.Zero, IntPtr.Zero);
    long sp = (long)SendMessage(lv, LVM_GETITEMSPACING, IntPtr.Zero, IntPtr.Zero);
    int n = Count();
    var sb = new StringBuilder("{\"visible\":" + (visible ? "true" : "false"));
    sb.Append(",\"autoArrange\":").Append((style & 0x100) != 0 ? "true" : "false");
    sb.Append(",\"snap\":").Append((ex & 0x80000) != 0 ? "true" : "false");
    sb.Append(",\"spacing\":{\"cx\":").Append(sp & 0xFFFF).Append(",\"cy\":").Append((sp >> 16) & 0xFFFF).Append('}');
    sb.Append(",\"items\":[");
    for (int i = 0; i < n; i++) {
      RECT rc = IconRect(i);
      if (i > 0) sb.Append(',');
      sb.Append("{\"i\":").Append(i)
        .Append(",\"name\":\"").Append(Esc(Text(i))).Append('"')
        .Append(",\"x\":").Append(rc.L).Append(",\"y\":").Append(rc.T)
        .Append(",\"w\":").Append(rc.R - rc.L).Append(",\"h\":").Append(rc.B - rc.T).Append('}');
    }
    return sb.Append("]}").ToString();
  }

  // sposta l'icona "name" (indice i, se nel frattempo non e' cambiato) perche' la sua immagine
  // abbia l'angolo in alto a sinistra in (x, y), pixel fisici dello schermo
  public static string Set(int i, string name, int x, int y) {
    string e = Open(); if (e != null) return "{\"ok\":false,\"error\":\"" + Esc(e) + "\"}";
    int n = Count();
    if (i < 0 || i >= n || Text(i) != name) { i = -1; for (int k = 0; k < n; k++) if (Text(k) == name) { i = k; break; } }
    if (i < 0) return "{\"ok\":false,\"error\":\"icona non trovata\"}";
    RECT r = IconRect(i);
    byte[] p = new byte[8];
    SendMessage(lv, LVM_GETITEMPOSITION, (IntPtr)i, mem);
    ReadProcessMemory(hp, mem, p, (UIntPtr)8, out io);
    int px = BitConverter.ToInt32(p, 0) + (x - r.L), py = BitConverter.ToInt32(p, 4) + (y - r.T);
    BitConverter.GetBytes(px).CopyTo(p, 0); BitConverter.GetBytes(py).CopyTo(p, 4);
    WriteProcessMemory(hp, mem, p, (UIntPtr)8, out io);
    SendMessage(lv, LVM_SETITEMPOSITION32, (IntPtr)i, mem);
    return "{\"ok\":true,\"i\":" + i + "}";
  }

  // quale finestra e' in primo piano (per mostrare zone e polvere solo quando si vede il desktop)
  public static string Foreground() {
    IntPtr h = GetForegroundWindow();
    var c = new StringBuilder(128); if (h != IntPtr.Zero) GetClassName(h, c, 128);
    uint pid = 0; if (h != IntPtr.Zero) GetWindowThreadProcessId(h, out pid);
    return "{\"cls\":\"" + Esc(c.ToString()) + "\",\"pid\":" + pid + "}";
  }
}
'@

# Compilare il C# (Add-Type) lancia csc.exe e cvtres.exe, che aprono ognuno una finestra di console
# per un attimo. Per non farlo a ogni avvio, la DLL compilata si tiene e si riusa: prima quella
# inclusa nell'installer, poi quella in %LOCALAPPDATA%\WinRoboDust; si compila solo se mancano.
# Il nome contiene l'impronta del codice, cosi se il codice cambia si ricompila da solo.
$src = $src -replace "`r", ''
$sha = [Security.Cryptography.SHA256]::Create()
$tag = -join ($sha.ComputeHash($utf8.GetBytes($src))[0..5] | ForEach-Object { $_.ToString('x2') })
$name = "DeskIcons-$tag.dll"
$cacheDir = Join-Path $env:LOCALAPPDATA 'WinRoboDust'
function Build-Dll([string]$dll) {
  $tmp = "$dll.$PID.tmp"
  Add-Type -TypeDefinition $src -OutputAssembly $tmp -OutputType Library
  Move-Item -LiteralPath $tmp -Destination $dll -Force
}
if ($Build) { Build-Dll (Join-Path $PSScriptRoot $name); exit }
$dll = @((Join-Path $PSScriptRoot $name), (Join-Path $cacheDir $name)) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $dll) {
  try {
    New-Item -ItemType Directory -Force -Path $cacheDir | Out-Null
    $dll = Join-Path $cacheDir $name
    Build-Dll $dll
  } catch { $dll = $null }
}
if ($dll) { Add-Type -Path $dll } else { Add-Type -TypeDefinition $src }

# quando hai usato per l'ultima volta programmi e documenti, dai dati che Windows tiene gia' sul PC:
# - UserAssist (programmi e collegamenti avviati da Esplora/Start: nomi in ROT13, data a byte 60)
# - Recenti (%APPDATA%\Microsoft\Windows\Recent: un collegamento per ogni documento aperto)
function Get-Rot13([string]$s) {
  -join ($s.ToCharArray() | ForEach-Object {
    $c = [int]$_
    if ($c -ge 65 -and $c -le 90) { [char](65 + ($c - 65 + 13) % 26) }
    elseif ($c -ge 97 -and $c -le 122) { [char](97 + ($c - 97 + 13) % 26) }
    else { $_ }
  })
}
function Get-Usage {
  $map = @{}
  $put = { param($k, $ms) $k = $k.ToLower(); if (-not $map.ContainsKey($k) -or $map[$k] -lt $ms) { $map[$k] = $ms } }
  $ua = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\UserAssist'
  foreach ($g in (Get-ChildItem $ua -ErrorAction SilentlyContinue)) {
    $key = Get-Item (Join-Path $g.PSPath 'Count') -ErrorAction SilentlyContinue
    if (-not $key) { continue }
    foreach ($vn in $key.GetValueNames()) {
      $d = $key.GetValue($vn)
      if (-not ($d -is [byte[]]) -or $d.Length -lt 68) { continue }
      $ft = [BitConverter]::ToInt64($d, 60)
      if ($ft -le 0) { continue }
      try { $ms = [DateTimeOffset]::FromFileTime($ft).ToUnixTimeMilliseconds() } catch { continue }
      $name = Get-Rot13 $vn
      & $put ([IO.Path]::GetFileName($name)) $ms
    }
  }
  $rec = Join-Path $env:APPDATA 'Microsoft\Windows\Recent'
  foreach ($f in (Get-ChildItem $rec -Filter *.lnk -ErrorAction SilentlyContinue)) {
    & $put ($f.Name -replace '\.lnk$', '') ([DateTimeOffset]$f.LastWriteTimeUtc).ToUnixTimeMilliseconds()
  }
  if ($map.Count -eq 0) { return '{}' }
  return ($map | ConvertTo-Json -Compress)
}

if (-not $Serve) { [DeskIcons]::Read(); exit }

$in = New-Object IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$out = New-Object IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$out.AutoFlush = $true
while ($null -ne ($line = $in.ReadLine())) {
  if (-not $line.Trim()) { continue }
  try {
    $q = $line | ConvertFrom-Json
    switch ($q.cmd) {
      'read'  { $r = [DeskIcons]::Read() }
      'set'   { $parts = @(foreach ($m in $q.items) { [DeskIcons]::Set([int]$m.i, [string]$m.name, [int]$m.x, [int]$m.y) }); $r = '[' + ($parts -join ',') + ']' }
      'fg'    { $r = [DeskIcons]::Foreground() }
      'usage' { $r = Get-Usage }
      default { $r = '{"error":"comando sconosciuto"}' }
    }
  } catch { $r = (@{ error = $_.Exception.Message } | ConvertTo-Json -Compress) }
  $out.WriteLine(($r -replace "`r?`n", ' '))
}
[DeskIcons]::Close()
