[CmdletBinding()]
param(
  [Parameter(Mandatory)]
  [ValidatePattern('^[a-fA-F0-9]{64}$')]
  [string]$CandidateSha256,
  [Parameter(Mandatory)]
  [ValidatePattern('^[a-fA-F0-9]{64}$')]
  [string]$BaselineSha256,
  [Parameter(Mandatory)]
  [ValidatePattern('^[a-fA-F0-9]{64}$')]
  [string]$NodeSha256,
  [Parameter(Mandatory)]
  [string]$ArtifactRoot,
  [switch]$Apply
)

$ErrorActionPreference = 'Stop'
$programFiles = 'C:\Program Files'
$stage = Join-Path $programFiles 'VEX Stage9 Qualification'
$baselinePin = $BaselineSha256
$ArtifactRoot = (Resolve-Path -LiteralPath $ArtifactRoot).Path
$commit = '38bb5845efd24021ed6a1c0ebf128b83ff2b9041'
$overlay = @{
  'stage9-live.ps1' = Join-Path $PSScriptRoot 'collector.ps1'
  'probe-transport.js' = Join-Path $PSScriptRoot '../probe-transport.js'
  'window-surface-reader.js' = Join-Path $PSScriptRoot '../window-surface-reader.js'
  'VexFixtureWindowSurface.exe' = Join-Path $ArtifactRoot 'VexFixtureWindowSurface.exe'
  'VexFixtureUiaProbe/VexFixtureUiaProbe.dll' = Join-Path $ArtifactRoot 'VexFixtureUiaProbe.dll'
}

function Read-PinnedManifest([string]$Path, [string]$Digest) {
  $absolute = Assert-PlainPath $Path $true
  $input = [IO.File]::Open($absolute, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
  try {
    if ($input.Length -lt 1 -or $input.Length -gt 262144) { throw "Manifest size outside reviewed bounds: $Path" }
    $bytes = [byte[]]::new([int]$input.Length)
    $input.ReadExactly($bytes)
  } finally { $input.Dispose() }
  if ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)) -ne $Digest) {
    throw "Manifest pin mismatch: $Path"
  }
  $rows = @([Text.UTF8Encoding]::new($false, $true).GetString($bytes) | ConvertFrom-Csv)
  $map = @{}
  foreach ($row in $rows) {
    if ($row.Path -cnotmatch '\A[a-zA-Z0-9_.-]+(?:/[a-zA-Z0-9_.-]+)*\z' -or
        ($row.Path -split '/') -match '(?:\.$|^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$))' -or
        $row.SHA256 -notmatch '\A[a-fA-F0-9]{64}\z' -or $map.ContainsKey($row.Path)) {
      throw 'Malformed or duplicate manifest row.'
    }
    $map.Add($row.Path, $row.SHA256)
  }
  [pscustomobject]@{ Bytes = $bytes; Files = $map }
}

function Assert-SurfaceInventory([hashtable]$Baseline, [hashtable]$Candidate, [hashtable]$Overlay) {
  if ($Baseline.Count -ne 489 -or $Candidate.Count -ne 491 -or $Overlay.Count -ne 5) {
    throw 'Unexpected baseline, candidate, or overlay inventory count.'
  }
  foreach ($path in $Baseline.Keys) {
    if (!$Candidate.ContainsKey($path)) { throw "Baseline payload missing: $path" }
    if (!$Overlay.ContainsKey($path) -and $Baseline[$path] -ne $Candidate[$path]) {
      throw "Unreviewed baseline change: $path"
    }
  }
  foreach ($path in $Candidate.Keys) {
    if (!$Baseline.ContainsKey($path) -and !$Overlay.ContainsKey($path)) { throw "Unexpected addition: $path" }
  }
  foreach ($path in $Overlay.Keys) {
    if (!$Candidate.ContainsKey($path) -or
        ($Baseline.ContainsKey($path) -and $Baseline[$path] -eq $Candidate[$path])) {
      throw "Missing reviewed change: $path"
    }
  }
}

function Assert-PlainPath([string]$Path, [bool]$File) {
  $item = Get-Item -LiteralPath $Path -Force
  if ($item.PSIsContainer -eq $File) { throw "Unexpected file type: $Path" }
  for ($part = $item; $part; $part = $parent) {
    if ($part.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Reparse point: $($part.FullName)" }
    $parent = if ($part -is [IO.FileInfo]) { $part.Directory } else { $part.Parent }
  }
  return $item.FullName
}

function Open-PinnedFile([string]$Path, [string]$Digest) {
  $absolute = Assert-PlainPath $Path $true
  $stream = [IO.File]::Open($absolute, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
  try {
    if ((Get-FileHash -InputStream $stream -Algorithm SHA256).Hash -ne $Digest) { throw "SHA-256 mismatch: $Path" }
    $stream.Position = 0
    return $stream
  } catch { $stream.Dispose(); throw }
}

function Assert-FilePin([string]$Path, [string]$Digest) {
  $stream = Open-PinnedFile $Path $Digest
  $stream.Dispose()
}

function Copy-PinnedFile([string]$Source, [string]$Destination, [string]$Digest) {
  $sourceStream = Open-PinnedFile $Source $Digest
  try {
    $null = Assert-PlainPath (Split-Path -Parent $Destination) $false
    $output = [IO.File]::Open($Destination, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $sourceStream.CopyTo($output) } finally { $output.Dispose() }
  } finally { $sourceStream.Dispose() }
  Assert-FilePin $Destination $Digest
}

function Assert-ProtectedTree([string]$Root, [string]$AccountSid, [int]$PayloadCount) {
  $null = Assert-PlainPath $Root $false
  $items = @(Get-Item -LiteralPath $Root -Force) + @(Get-ChildItem -LiteralPath $Root -Recurse -Force)
  if (@($items | Where-Object { !$_.PSIsContainer }).Count -ne ($PayloadCount + 2)) {
    throw "Unexpected protected file count: $Root"
  }
  $rights = @{
    'S-1-5-32-544' = [Security.AccessControl.FileSystemRights]::FullControl
    'S-1-5-18' = [Security.AccessControl.FileSystemRights]::FullControl
  }
  $rights[$AccountSid] = [Security.AccessControl.FileSystemRights]::ReadAndExecute -bor [Security.AccessControl.FileSystemRights]::Synchronize
  foreach ($item in $items) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Protected reparse point: $($item.FullName)" }
    $acl = Get-Acl -LiteralPath $item.FullName
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne 'S-1-5-32-544' -or
        ($item.FullName -eq $Root -and !$acl.AreAccessRulesProtected)) { throw "Unexpected owner or inheritance: $($item.FullName)" }
    $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    if ($rules.Count -ne 3 -or @($rules.IdentityReference.Value | Sort-Object -Unique).Count -ne 3) {
      throw "Unexpected ACL principals: $($item.FullName)"
    }
    foreach ($rule in $rules) {
      if ($rule.AccessControlType -ne 'Allow' -or $rights[$rule.IdentityReference.Value] -ne $rule.FileSystemRights -or
          $rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) {
        throw "Unexpected protected access: $($item.FullName)"
      }
    }
  }
}

function Invoke-StageAcl([string[]]$Arguments) {
  & "$env:SystemRoot\System32\icacls.exe" @Arguments
  if ($LASTEXITCODE -ne 0) { throw 'Candidate ACL operation failed.' }
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$session = (Get-Process -Id $PID).SessionId
$enrollment = Get-Content -LiteralPath (Assert-PlainPath (Join-Path $stage 'enrollment.json') $true) -Raw | ConvertFrom-Json
if ($enrollment.AccountSid -ne $identity.User.Value -or $enrollment.SessionId -ne $session -or
    $session -le 0 -or $enrollment.Commit -cne $commit -or $enrollment.ManifestSha256 -ne $baselinePin) {
  throw 'Baseline enrollment differs from the reviewed account, session, or revision.'
}
if ((Get-Item -LiteralPath $programFiles -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
  throw 'Program Files is redirected.'
}
Assert-ProtectedTree $stage $identity.User.Value 489

$baseline = Read-PinnedManifest (Join-Path $stage 'manifest.csv') $baselinePin
$candidate = Read-PinnedManifest (Join-Path $ArtifactRoot 'candidate.csv') $CandidateSha256
Assert-SurfaceInventory $baseline.Files $candidate.Files $overlay
Assert-FilePin (Join-Path $programFiles 'nodejs/node.exe') $NodeSha256
foreach ($path in $baseline.Files.Keys) { Assert-FilePin (Join-Path $stage $path) $baseline.Files[$path] }
foreach ($path in $overlay.Keys) { Assert-FilePin $overlay[$path] $candidate.Files[$path] }

if (!$Apply) {
  [pscustomobject]@{
    Result = 'Verified only; no staging changes'
    BaselinePayloads = $baseline.Files.Count
    CandidatePayloads = $candidate.Files.Count
    VerifiedOverlayFiles = $overlay.Count
    CandidateSha256 = $CandidateSha256.ToUpperInvariant()
    Session = $session
  }
  return
}

# Mutation begins only under separately approved -Apply, with an already
# elevated token. This script does not request elevation or start any helper.
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or
    ![Environment]::Is64BitProcess -or ![Environment]::UserInteractive -or
    !(& "$env:SystemRoot\System32\whoami.exe" /groups /fo csv | Select-String '"S-1-16-12288"')) {
  throw 'Apply requires the enrolled Administrator x64 PowerShell in the enrolled interactive session.'
}
if (Get-Process VexNativeTestFixture,VexFixtureUiaProbe,VexFixtureWindowSurface -ErrorAction SilentlyContinue) {
  throw 'A qualification process is already present.'
}

$tag = (Get-Date -Format yyyyMMdd-HHmmss) + '-' + [guid]::NewGuid().ToString('N').Substring(0,8)
$incoming = "$stage.incoming-$tag"
$backup = "$stage.previous-$tag"
if ((Test-Path -LiteralPath $incoming) -or (Test-Path -LiteralPath $backup)) { throw 'Candidate or backup path already exists.' }
$null = New-Item -ItemType Directory -Path $incoming
Invoke-StageAcl @($incoming, '/inheritance:r', '/grant:r', '*S-1-5-32-544:(OI)(CI)(F)', '*S-1-5-18:(OI)(CI)(F)', "*$($identity.User.Value):(OI)(CI)(RX)")
Invoke-StageAcl @($incoming, '/setowner', '*S-1-5-32-544')
foreach ($path in $candidate.Files.Keys) {
  $source = if ($overlay.ContainsKey($path)) { $overlay[$path] } else { Join-Path $stage $path }
  $destination = Join-Path $incoming $path
  $null = New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force
  Copy-PinnedFile $source $destination $candidate.Files[$path]
}
[IO.File]::WriteAllBytes((Join-Path $incoming 'manifest.csv'), $candidate.Bytes)
$enrollment.ManifestSha256 = $CandidateSha256.ToUpperInvariant()
$enrollment | Add-Member -NotePropertyName NodeSha256 -NotePropertyValue $NodeSha256.ToUpperInvariant() -Force
$enrollment | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $incoming 'enrollment.json') -Encoding utf8
Invoke-StageAcl @($incoming, '/setowner', '*S-1-5-32-544', '/T')
Assert-ProtectedTree $incoming $identity.User.Value 491
Assert-FilePin (Join-Path $incoming 'manifest.csv') $CandidateSha256
if (Get-Process VexNativeTestFixture,VexFixtureUiaProbe,VexFixtureWindowSurface -ErrorAction SilentlyContinue) {
  throw 'Qualification process appeared. Existing stage was preserved.'
}
Assert-ProtectedTree $stage $identity.User.Value 489
Assert-FilePin (Join-Path $stage 'manifest.csv') $baselinePin
Rename-Item -LiteralPath $stage -NewName (Split-Path -Leaf $backup)
try {
  Rename-Item -LiteralPath $incoming -NewName (Split-Path -Leaf $stage)
} catch {
  if (!(Test-Path -LiteralPath $stage)) { Rename-Item -LiteralPath $backup -NewName (Split-Path -Leaf $stage) }
  throw
}
Assert-ProtectedTree $stage $identity.User.Value 491
Assert-FilePin (Join-Path $stage 'manifest.csv') $CandidateSha256
foreach ($path in $candidate.Files.Keys) { Assert-FilePin (Join-Path $stage $path) $candidate.Files[$path] }
[pscustomobject]@{ Result = 'Staged and verified; no live invocation'; Stage = $stage; PreviousStage = $backup; Payloads = 491 }
