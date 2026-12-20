[CmdletBinding()]
param(
  [Parameter(Mandatory)]
  [ValidatePattern('^[A-Fa-f0-9]{64}$')]
  [string]$ApprovedManifestSha256,
  [Parameter(Mandatory)]
  [switch]$CaptureWindowSurface
)

$ErrorActionPreference = 'Stop'
if (!$CaptureWindowSurface) { throw 'Explicit window-surface capture mode is required.' }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (![Environment]::UserInteractive -or $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Open a separate non-elevated interactive PowerShell under the enrolled account.'
}
if (!(whoami /groups /fo csv | Select-String '"S-1-16-8192"')) { throw 'Medium integrity required.' }
$stage = $PSScriptRoot
if ($stage -ne (Join-Path $env:ProgramFiles 'VEX Stage9 Qualification')) { throw 'Use the protected staged copy.' }
$enrollment = Get-Content -Raw -LiteralPath (Join-Path $stage 'enrollment.json') | ConvertFrom-Json
$sessionId = (Get-Process -Id $PID).SessionId
if ($enrollment.AccountSid -ne $identity.User.Value -or $enrollment.SessionId -ne $sessionId -or $sessionId -eq 0 -or
    $enrollment.ManifestSha256 -ne $ApprovedManifestSha256) { throw 'Account, session, or manifest differs from enrollment.' }
$manifest = Join-Path $stage 'manifest.csv'
if ((Get-FileHash -LiteralPath $manifest).Hash -ne $ApprovedManifestSha256) { throw 'Staged manifest differs from the approved digest.' }
$items = @(Get-Item -LiteralPath $stage) + @(Get-ChildItem -LiteralPath $stage -Recurse -Force)
$expectedSids = 'S-1-5-32-544','S-1-5-18',$identity.User.Value
$readExecute = [Security.AccessControl.FileSystemRights]::ReadAndExecute -bor [Security.AccessControl.FileSystemRights]::Synchronize
foreach ($item in $items) {
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Reparse point in staging: $($item.Name)" }
  $acl = Get-Acl -LiteralPath $item.FullName
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne 'S-1-5-32-544') { throw "Unexpected owner: $($item.Name)" }
  $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
  if ($rules.Count -ne 3) { throw "Unexpected ACL rule count: $($item.Name)" }
  foreach ($sid in $expectedSids) {
    $rule = @($rules | Where-Object { $_.IdentityReference.Value -eq $sid })
    $rights = if ($sid -eq $identity.User.Value) { $readExecute } else { [Security.AccessControl.FileSystemRights]::FullControl }
    if ($rule.Count -ne 1 -or $rule[0].AccessControlType -ne 'Allow' -or $rule[0].FileSystemRights -ne $rights -or
        $rule[0].PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) {
      throw "Unexpected ACL rights: $($item.Name)"
    }
  }
}
$entries = @(Import-Csv -LiteralPath $manifest)
if (@($items | Where-Object { !$_.PSIsContainer }).Count -ne ($entries.Count + 2)) { throw 'Unexpected staged payload count.' }
if (Get-Process VexNativeTestFixture,VexFixtureUiaProbe,VexFixtureWindowSurface -ErrorAction SilentlyContinue) { throw 'An existing fixture or probe process was found.' }
$fixture = Join-Path $stage 'VexNativeTestFixture/VexNativeTestFixture.exe'
$probe = Join-Path $stage 'VexFixtureUiaProbe/VexFixtureUiaProbe.exe'
$pin = 'D1B845107DBBFEF47C844FDC7F85041C5A73C03E34B97E178F055C134221B959'
foreach ($entry in $entries) {
  if ((Get-FileHash -LiteralPath (Join-Path $stage $entry.Path)).Hash -ne $entry.SHA256) { throw "Modified staged file: $($entry.Path)" }
}
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.IO;
using System.Text;
using System.Threading.Tasks;
public static class Stage9Foreground {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("kernel32.dll")] public static extern uint WTSGetActiveConsoleSessionId();
    public static async Task<string> ReadBounded(Stream stream, int maximum) {
        var buffer = new byte[maximum + 1];
        int bytes = 0;
        while (true) {
            int read = await stream.ReadAsync(buffer.AsMemory(bytes)).ConfigureAwait(false);
            if (read == 0) return new UTF8Encoding(false, true).GetString(buffer, 0, bytes);
            bytes += read;
            if (bytes > maximum) throw new InvalidDataException("Runner output exceeds its limit.");
        }
    }
}
"@
if ([Stage9Foreground]::WTSGetActiveConsoleSessionId() -ne $sessionId) { throw 'The enrolled session is not the active physical console.' }
$node = 'C:\Program Files\nodejs\node.exe'
foreach ($nodePath in 'C:\Program Files', 'C:\Program Files\nodejs', $node) {
  if ((Get-Item -LiteralPath $nodePath -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Node path is redirected.' }
}
if ((Get-AuthenticodeSignature -LiteralPath $node).Status -ne 'Valid') { throw 'Node signature verification failed.' }

function New-FixtureStartInfo {
  param([string]$Executable, [string]$RuntimeRoot)

  $windowsDirectory = [Environment]::GetFolderPath([Environment+SpecialFolder]::Windows)
  if (!$windowsDirectory -or !(Test-Path -LiteralPath (Join-Path $windowsDirectory 'Fonts') -PathType Container)) {
    throw 'The Windows Fonts directory is unavailable.'
  }

  $startInfo = [Diagnostics.ProcessStartInfo]::new($Executable)
  $startInfo.UseShellExecute = $false
  $startInfo.WorkingDirectory = Split-Path -Parent $Executable
  $startInfo.Environment.Clear()
  foreach ($name in 'WINDIR','SystemRoot') {
    $value = [Environment]::GetEnvironmentVariable($name)
    if (!$value -or ![IO.Path]::IsPathFullyQualified($value) -or
        ![string]::Equals([IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($value)),
                         [IO.Path]::TrimEndingDirectorySeparator($windowsDirectory),
                         [StringComparison]::OrdinalIgnoreCase)) {
      throw "$name does not identify the Windows installation directory."
    }
    $startInfo.Environment[$name] = $value
  }
  $startInfo.Environment['DOTNET_ROOT_X64'] = $RuntimeRoot
  return $startInfo
}

function Read-ConfirmedProbeFrame {
  param(
    [string]$Frame,
    [int]$FixturePid,
    [string]$CreationFileTime,
    [string]$FixturePath,
    [string]$ObservedPath,
    [int]$SessionId,
    [int]$ObservedSessionId,
    [IntPtr]$Window,
    [IntPtr]$ForegroundWindow
  )

  if ($Frame -cnotmatch '\A\{[^\r\n]*\}\r?\n\z') {
    throw 'Probe validation failed: frame (expected one newline-terminated JSON object).'
  }

  # JsonDocument rejects malformed JSON and preserves duplicate fields for inspection.
  try { $document = [Text.Json.JsonDocument]::Parse([string]$Frame) }
  catch { throw 'Probe validation failed: json (malformed JSON).' }
  try {
    $root = $document.RootElement
    $nested = [Text.Json.JsonElement]::new()
    $hasEvidence = $root.TryGetProperty('evidence', [ref]$nested)
    if (!$hasEvidence -or $nested.ValueKind -ne [Text.Json.JsonValueKind]::Object) {
      throw 'Probe validation failed: evidence (expected an object).'
    }
    foreach ($object in $root,$nested) {
      $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
      foreach ($property in $object.EnumerateObject()) {
        if (!$seen.Add($property.Name)) {
          throw 'Probe validation failed: duplicateField.'
        }
      }
    }
  } finally { $document.Dispose() }

  $record = ConvertFrom-Json -InputObject $Frame -AsHashtable -DateKind String
  $evidence = $record['evidence']
  $failures = @(
    if ($evidence['pid'] -isnot [long] -or $evidence['pid'] -ne $FixturePid) { 'pid' }
    if ($evidence['creationFileTime'] -isnot [string] -or $evidence['creationFileTime'] -cne $CreationFileTime) { 'creationFileTime' }
    if ($FixturePath -ine $ObservedPath) { 'imagePath' }
    if ($ObservedSessionId -ne $SessionId) { 'windowsSession' }
    if ($Window -eq [IntPtr]::Zero -or $ForegroundWindow -ne $Window) { 'foregroundWindow' }
    if ($record['platform'] -isnot [string] -or $record['platform'] -cne 'win32') { 'platform' }
    if ($record['qualified'] -isnot [bool] -or $record['qualified']) { 'qualified' }
    if ($evidence['loadedImageAttested'] -isnot [bool] -or $evidence['loadedImageAttested']) { 'loadedImageAttested' }
    if ($evidence['diskImageMatched'] -isnot [bool] -or !$evidence['diskImageMatched']) { 'diskImageMatched' }
    if ($record['requestId'] -isnot [string] -or $record['requestId'] -cnotmatch '\A[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\z') { 'requestId' }
    $start = $record['captureStartUs']
    $end = $record['captureEndUs']
    if ($start -isnot [long] -or $start -lt 0) { 'captureStartUs' }
    if ($end -isnot [long] -or $end -lt 0) { 'captureEndUs' }
    if ($start -is [long] -and $end -is [long] -and $start -ge 0 -and $end -ge 0) {
      if ($end -lt $start) { 'captureOrder' }
      elseif ($end - $start -gt 500000) { 'captureDuration' }
    }
    if ($evidence['elapsedUs'] -isnot [long] -or $evidence['elapsedUs'] -lt 0) { 'elapsedUs' }
    if ($evidence['marker'] -isnot [string] -or $evidence['marker'] -cnotmatch '\Amarker-[a-f0-9]{24}\z') { 'marker' }
    if ($evidence['status'] -isnot [string] -or $evidence['status'] -cne "Ready · $($evidence['marker']) · 0") { 'readyStatus' }
    if ($evidence['session'] -isnot [string] -or $evidence['session'] -cnotmatch '\Asession-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\z') { 'fixtureSession' }
    if ($evidence['count'] -isnot [long] -or $evidence['count'] -ne 0) { 'count' }
    if ($evidence['matchCount'] -isnot [long] -or $evidence['matchCount'] -ne 1) { 'matchCount' }
  )
  if ($failures.Count) { throw "Probe validation failed: $($failures -join ', ')." }
  return $record
}

function Read-ProbeWindowScope {
  param([Collections.IDictionary]$Record, [string]$Hwnd, [int]$Session)
  $scope = $Record.evidence.windowScope
  if ($scope -isnot [Collections.IDictionary] -or $scope.Count -ne 5 -or
      $scope.hwnd -isnot [string] -or $scope.hwnd -cne $Hwnd -or
      $scope.windowsSession -isnot [long] -or $scope.windowsSession -ne $Session -or
      $scope.monitor -isnot [string] -or $scope.monitor -cnotmatch '\A[1-9][0-9]{0,19}\z') {
    throw 'Prior probe did not establish the enrolled window and monitor.'
  }
  foreach ($rect in @($scope.bounds, $scope.display)) {
    if ($rect -isnot [Collections.IDictionary] -or $rect.Count -ne 4 -or
        $rect.x -isnot [long] -or $rect.y -isnot [long] -or
        [Math]::Abs([decimal]$rect.x) -gt 65536 -or [Math]::Abs([decimal]$rect.y) -gt 65536 -or
        $rect.width -isnot [long] -or $rect.width -lt 1 -or $rect.width -gt 16384 -or
        $rect.height -isnot [long] -or $rect.height -lt 1 -or $rect.height -gt 16384) {
      throw 'Prior probe rectangle is invalid.'
    }
  }
  $b = $scope.bounds
  $d = $scope.display
  if ($b.width -gt 1024 -or $b.height -gt 768 -or $b.x -lt $d.x -or $b.y -lt $d.y -or
      $b.x + $b.width -gt $d.x + $d.width -or $b.y + $b.height -gt $d.y + $d.height) {
    throw 'Prior probe window is outside the bounded display scope.'
  }
  return $scope
}

function Get-Qpc100ns {
  [long][decimal]::Floor(([decimal][Diagnostics.Stopwatch]::GetTimestamp() * 10000000) / [Diagnostics.Stopwatch]::Frequency)
}

function Read-BoundSurfaceFrame {
  param([string]$Frame, [int]$FixturePid, [string]$CreationFileTime, [string]$Hwnd,
        [int]$Session, [string]$Observation, [int]$Width, [int]$Height,
        [long]$NotBeforeQpc100ns, [long]$NotAfterQpc100ns)
  if ($Frame.Length -gt 4096 -or $Frame -cnotmatch '\A\{[^\r\n]*\}\r?\n\z') {
    throw 'Surface evidence was not a bounded single JSON frame.'
  }
  $value = ConvertFrom-Json -InputObject $Frame -AsHashtable -DateKind String
  $ticket = $value['ticket']
  $surface = $value['surface']
  $captureTicks = 0L
  if ($value -isnot [Collections.IDictionary] -or $value.Count -ne 2 -or
      $ticket -isnot [Collections.IDictionary] -or $ticket.Count -ne 4 -or
      $surface -isnot [Collections.IDictionary] -or $surface.Count -ne 10 -or
      $ticket['launch'] -cne "launch-$Observation" -or $ticket['observationId'] -cne "observation-$Observation" -or
      $ticket['generation'] -isnot [long] -or $ticket['generation'] -ne 1 -or
      $ticket['captureSequence'] -isnot [long] -or $ticket['captureSequence'] -ne 1 -or
      $surface['source'] -cne 'window-surface' -or $surface['pid'] -isnot [long] -or $surface['pid'] -ne $FixturePid -or
      $surface['creationFileTime'] -isnot [string] -or $surface['creationFileTime'] -cne $CreationFileTime -or
      $surface['hwnd'] -isnot [string] -or $surface['hwnd'] -cne $Hwnd -or
      $surface['windowsSession'] -isnot [long] -or $surface['windowsSession'] -ne $Session -or
      $surface['width'] -isnot [long] -or ($Width -lt 1 -or $Width -gt 1024 -or $surface['width'] -ne $Width) -or
      $surface['height'] -isnot [long] -or ($Height -lt 1 -or $Height -gt 768 -or $surface['height'] -ne $Height) -or
      $surface['nonce'] -isnot [string] -or $surface['nonce'] -cnotmatch '\A[a-f0-9]{32}\z' -or
      $surface['sha256'] -isnot [string] -or $surface['sha256'] -cnotmatch '\A[a-f0-9]{64}\z' -or
      $surface['captureQpc100ns'] -isnot [string] -or $surface['captureQpc100ns'] -cnotmatch '\A[1-9][0-9]{0,19}\z' -or
      ![long]::TryParse($surface['captureQpc100ns'], [ref]$captureTicks) -or
      $NotBeforeQpc100ns -le 0 -or $NotAfterQpc100ns -lt $NotBeforeQpc100ns -or
      $captureTicks -lt $NotBeforeQpc100ns -or $captureTicks -gt $NotAfterQpc100ns -or
      $captureTicks - $NotBeforeQpc100ns -gt 5000000) {
    throw 'Surface evidence failed fixture or observation binding.'
  }
  return $value
}

$fixtureStart = New-FixtureStartInfo -Executable $fixture -RuntimeRoot (Join-Path $stage 'dotnet')

$owned = $null
$runner = $null
$report = $null
$nodeLock = [IO.File]::Open($node, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
try {
  if ($enrollment.NodeSha256 -notmatch '\A[0-9A-Fa-f]{64}\z' -or
      (Get-FileHash -InputStream $nodeLock -Algorithm SHA256).Hash -ne $enrollment.NodeSha256) { throw 'Node executable pin differs from the reviewed build.' }
  $owned = [Diagnostics.Process]::Start($fixtureStart)
  $null = $owned.Handle
  $startup = [Diagnostics.Stopwatch]::StartNew()
  do {
    Start-Sleep -Milliseconds 100
    $owned.Refresh()
    if ($owned.HasExited) { throw "Fixture exited: $($owned.ExitCode)" }
    $window = $owned.MainWindowHandle
  } until (($window -ne [IntPtr]::Zero -and [Stage9Foreground]::GetForegroundWindow() -eq $window) -or $startup.ElapsedMilliseconds -ge 8000)
  if ($window -eq [IntPtr]::Zero -or [Stage9Foreground]::GetForegroundWindow() -ne $window) { throw 'Fixture did not become foreground through normal launch.' }
  $creation = $owned.StartTime.ToFileTimeUtc().ToString()
  $runnerStart = [Diagnostics.ProcessStartInfo]::new($node)
  $runnerStart.UseShellExecute = $false
  $runnerStart.CreateNoWindow = $true
  $runnerStart.WorkingDirectory = $stage
  $runnerStart.Environment.Clear()
  $runnerStart.Environment['SystemRoot'] = $env:SystemRoot
  $runnerStart.RedirectStandardOutput = $true
  $runnerStart.StandardOutputEncoding = [Text.UTF8Encoding]::new($false, $true)
  $runnerStart.RedirectStandardError = $true
  foreach ($argument in (Join-Path $stage 'run-probe.js'), $probe, $fixture, $pin) {
    $runnerStart.ArgumentList.Add($argument)
  }
  $runner = [Diagnostics.Process]::Start($runnerStart)
  $null = $runner.Handle
  $stdout = [Stage9Foreground]::ReadBounded($runner.StandardOutput.BaseStream, 8192)
  $stderr = [Stage9Foreground]::ReadBounded($runner.StandardError.BaseStream, 4096)
  if (!$runner.WaitForExit(5000)) { throw 'Outer runner watchdog expired. Treat probe drainage as uncertain.' }
  if (![Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($stdout, $stderr), 1000)) {
    throw 'Runner pipes did not drain. Treat probe drainage as uncertain.'
  }
  $probeClosedQpc = Get-Qpc100ns
  if ($runner.ExitCode -ne 0) { throw "Probe runner refused the sample: $($stderr.Result.Trim())" }
  if ($owned.HasExited) { throw 'Probe validation failed: fixtureExited.' }
  $observedPath = $owned.Path
  $record = Read-ConfirmedProbeFrame -Frame $stdout.Result -FixturePid $owned.Id -CreationFileTime $creation `
    -FixturePath $fixture -ObservedPath $observedPath -SessionId $sessionId -ObservedSessionId $owned.SessionId `
    -Window $window -ForegroundWindow ([Stage9Foreground]::GetForegroundWindow())
  # The first runner has exited and both streams drained. Reuse the same
  # owned-child cleanup slot for the single HWND-bound surface request.
  $runner.Dispose()
  $runner = $null
  $scope = Read-ProbeWindowScope -Record $record -Hwnd $window.ToInt64().ToString() -Session $sessionId
  $runnerStart.ArgumentList.Clear()
  foreach ($argument in (Join-Path $stage 'window-surface-reader.js'), '--fixture-surface-v1',
      $owned.Id.ToString(), $creation, $window.ToInt64().ToString(), $sessionId.ToString(),
      $scope.monitor, $scope.bounds.x.ToString(), $scope.bounds.y.ToString(),
      $scope.bounds.width.ToString(), $scope.bounds.height.ToString(), $record.requestId) {
    $runnerStart.ArgumentList.Add($argument)
  }
  if ($owned.HasExited -or [Stage9Foreground]::GetForegroundWindow() -ne $window) {
    throw 'Fixture scope changed before the surface observation.'
  }
  $surfaceStartQpc = Get-Qpc100ns
  if ($surfaceStartQpc -lt $probeClosedQpc -or $surfaceStartQpc - $probeClosedQpc -gt 5000000) {
    throw 'UIA scope expired before surface launch.'
  }
  $runner = [Diagnostics.Process]::Start($runnerStart)
  $null = $runner.Handle
  $stdout = [Stage9Foreground]::ReadBounded($runner.StandardOutput.BaseStream, 8192)
  $stderr = [Stage9Foreground]::ReadBounded($runner.StandardError.BaseStream, 4096)
  if (!$runner.WaitForExit(2500)) { throw 'Outer surface watchdog expired. Treat helper drainage as uncertain.' }
  if (![Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($stdout, $stderr), 1000)) {
    throw 'Surface streams did not drain. Treat helper drainage as uncertain.'
  }
  $surfaceClosedQpc = Get-Qpc100ns
  if ($runner.ExitCode -ne 0) { throw "Surface reader refused: $($stderr.Result.Trim())" }
  if ($owned.HasExited -or [Stage9Foreground]::GetForegroundWindow() -ne $window) {
    throw 'Fixture scope changed after the surface observation.'
  }
  $surface = Read-BoundSurfaceFrame -Frame $stdout.Result -FixturePid $owned.Id -CreationFileTime $creation `
    -Hwnd $window.ToInt64().ToString() -Session $sessionId -Observation $record.requestId `
    -Width $scope.bounds.width -Height $scope.bounds.height -NotBeforeQpc100ns $surfaceStartQpc -NotAfterQpc100ns $surfaceClosedQpc
  $report = [pscustomobject]@{
    Evidence = $record; ProcessPath = $observedPath; ProcessId = $owned.Id
    CreationFileTime = $creation; WindowsSession = $owned.SessionId; ForegroundHwnd = $window.ToInt64()
    ReadAtUtc = [DateTime]::UtcNow
    WindowSurface = $surface
    IndependentReadySessionVerified = $false
    DesktopVisibilityVerified = $false
  }
} finally {
  try {
    if ($runner) {
      try {
        if (!$runner.HasExited) {
          # Target only the owned runner and its descendants; never kill by name.
          try { $runner.Kill($true) }
          catch [InvalidOperationException] { if (!$runner.HasExited) { throw } }
          if (!$runner.WaitForExit(3000)) { throw 'Owned runner did not exit.' }
        }
      } finally { $runner.Dispose() }
    }
  } finally {
    $nodeLock.Dispose()
    if ($owned) {
      try {
        if (!$owned.HasExited) {
          try { $owned.Kill() }
          catch [InvalidOperationException] { if (!$owned.HasExited) { throw } }
          if (!$owned.WaitForExit(5000)) { throw 'Owned fixture did not exit.' }
        }
      } finally { $owned.Dispose() }
    }
    if (Get-Process VexNativeTestFixture,VexFixtureUiaProbe,VexFixtureWindowSurface -ErrorAction SilentlyContinue) {
      throw 'A same-name process remains. Inspect ownership and drainage before retrying.'
    }
  }
}
$report | ConvertTo-Json -Depth 8
