$ErrorActionPreference = 'Stop'
function Import-OneFunction([string]$Path, [string]$Name) {
  $tokens = $null; $errors = $null
  $ast = [Management.Automation.Language.Parser]::ParseFile((Resolve-Path $Path), [ref]$tokens, [ref]$errors)
  if ($errors) { throw ($errors | Out-String) }
  $function = $ast.Find({ param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $Name
  }, $false)
  if (!$function) { throw "Function missing: $Name" }
  [scriptblock]::Create($function.Extent.Text)
}
. (Import-OneFunction (Join-Path $PSScriptRoot 'stage.ps1') 'Assert-SurfaceInventory')
. (Import-OneFunction (Join-Path $PSScriptRoot 'collector.ps1') 'Read-BoundSurfaceFrame')
. (Import-OneFunction (Join-Path $PSScriptRoot 'collector.ps1') 'Read-ProbeWindowScope')
foreach ($name in 'Assert-PlainPath','Open-PinnedFile','Assert-FilePin','Copy-PinnedFile','Read-PinnedManifest') {
  . (Import-OneFunction (Join-Path $PSScriptRoot 'stage.ps1') $name)
}

function Assert-Throws([scriptblock]$Action, [string]$Expected) {
  try { $null = & $Action } catch {
    if ($_.Exception.Message -like $Expected) { return }
    throw
  }
  throw "Expected refusal: $Expected"
}
$baseline = @{}
1..489 | ForEach-Object { $baseline["file$_"] = 'unchanged' }
$overlay = @{ file1 = 'collector'; file2 = 'transport'; exe = 'helper'; js = 'reader'; file5 = 'uia-dll' }
$candidate = $baseline.Clone()
foreach ($path in $overlay.Keys) { $candidate[$path] = 'reviewed' }
Assert-SurfaceInventory $baseline $candidate $overlay
Assert-Throws { $bad = $candidate.Clone(); $bad.file3 = 'modified'; Assert-SurfaceInventory $baseline $bad $overlay } 'Unreviewed baseline change:*'
Assert-Throws { $bad = $candidate.Clone(); $bad.Remove('file3'); $bad.other = 'new'; Assert-SurfaceInventory $baseline $bad $overlay } 'Baseline payload missing:*'
Assert-Throws { $bad = $candidate.Clone(); $bad.file1 = 'unchanged'; Assert-SurfaceInventory $baseline $bad $overlay } 'Missing reviewed change:*'
Assert-Throws { $bad = $candidate.Clone(); $bad.Remove('exe'); $bad.other = 'new'; Assert-SurfaceInventory $baseline $bad $overlay } 'Unexpected addition:*'

$fixture = @{
  FixturePid = 77; CreationFileTime = '134422491758655835'; Hwnd = '591862'; Session = 3
  Observation = '460e97a9-8c35-40f5-94c8-6e5a6cf40607'
  Width = 440; Height = 160; NotBeforeQpc100ns = 12300L; NotAfterQpc100ns = 12500L
}
$sample = @{
  ticket = @{ launch = "launch-$($fixture.Observation)"; observationId = "observation-$($fixture.Observation)"; generation = 1; captureSequence = 1 }
  surface = @{
    source = 'window-surface'; nonce = 'A'.ToLower() * 32; width = 440; height = 160; sha256 = 'b' * 64
    pid = 77; creationFileTime = $fixture.CreationFileTime; hwnd = $fixture.Hwnd; windowsSession = 3; captureQpc100ns = '12345'
  }
}
function Frame($value) { ($value | ConvertTo-Json -Depth 5 -Compress) + "`n" }
$actual = Read-BoundSurfaceFrame -Frame (Frame $sample) @fixture
if ($actual.surface.source -ne 'window-surface') { throw 'Valid synthetic evidence was not preserved' }
foreach ($case in @(
  @('pid', 78), @('creationFileTime', '134422491758655836'), @('hwnd', '591863'), @('windowsSession', 4),
  @('source', 'composited-display'), @('width', 1025), @('height', 0), @('sha256', 'invalid'), @('captureQpc100ns', '0'), @('captureQpc100ns', '12299'), @('captureQpc100ns', '12501'), @('width', 441)
)) {
  $bad = $sample.Clone(); $bad.surface = $sample.surface.Clone(); $bad.surface[$case[0]] = $case[1]
  Assert-Throws { Read-BoundSurfaceFrame -Frame (Frame $bad) @fixture } 'Surface evidence failed*'
}
$bad = $sample.Clone(); $bad.ticket = $sample.ticket.Clone(); $bad.ticket.observationId = 'replay'
Assert-Throws { Read-BoundSurfaceFrame -Frame (Frame $bad) @fixture } 'Surface evidence failed*'
Assert-Throws { Read-BoundSurfaceFrame -Frame ((Frame $sample) + (Frame $sample)) @fixture } 'Surface evidence was not*'
'PASS: 20 offline staging inventory and invocation frame cases.'

$probe = @{ evidence = @{ windowScope = @{
  hwnd = '591862'; windowsSession = 3L; monitor = '65537'
  bounds = @{ x = -400L; y = 10L; width = 440L; height = 160L }
  display = @{ x = -500L; y = 0L; width = 1000L; height = 800L }
}}}
if ((Read-ProbeWindowScope -Record $probe -Hwnd '591862' -Session 3).monitor -ne '65537') { throw 'Valid scope refused' }
Assert-Throws { Read-ProbeWindowScope -Record $probe -Hwnd '591863' -Session 3 } 'Prior probe did not establish*'
$probe.evidence.windowScope.bounds.x = 400L
Assert-Throws { Read-ProbeWindowScope -Record $probe -Hwnd '591862' -Session 3 } 'Prior probe window is outside*'
$probe.evidence.Remove('windowScope')
Assert-Throws { Read-ProbeWindowScope -Record $probe -Hwnd '591862' -Session 3 } 'Prior probe did not establish*'

$caseRoot = Join-Path ([IO.Path]::GetTempPath()) ("vex-surface-offline-" + [guid]::NewGuid())
$null = New-Item -ItemType Directory -Path $caseRoot
$sourceFile = Join-Path $caseRoot 'source.dat'
$destFile = Join-Path $caseRoot 'dest.dat'
$manifestFile = Join-Path $caseRoot 'candidate.csv'
try {
  'pinned bytes' | Set-Content -LiteralPath $sourceFile
  $digest = (Get-FileHash -LiteralPath $sourceFile).Hash
  Copy-PinnedFile $sourceFile $destFile $digest
  Assert-FilePin $destFile $digest
  Assert-Throws { Copy-PinnedFile $sourceFile $destFile $digest } '*already exists*'
  Assert-Throws { Open-PinnedFile $sourceFile ('0' * 64) } 'SHA-256 mismatch:*'
  foreach ($name in '../escape','file.','NUL.json','dir/COM1','a:b') {
    "Path,SHA256`n$name,$digest" | Set-Content -LiteralPath $manifestFile
    Assert-Throws { Read-PinnedManifest $manifestFile (Get-FileHash -LiteralPath $manifestFile).Hash } 'Malformed or duplicate*'
  }
  "Path,SHA256`nFile,$digest`nfile,$digest" | Set-Content -LiteralPath $manifestFile
  Assert-Throws { Read-PinnedManifest $manifestFile (Get-FileHash -LiteralPath $manifestFile).Hash } 'Malformed or duplicate*'
} finally {
  foreach ($file in $sourceFile,$destFile,$manifestFile) {
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
  }
  Remove-Item -LiteralPath $caseRoot
}

# Compile only the collector's bounded stream class. Do not load its script
# body or call any Win32 declarations. Use synthetic in-memory streams.
$scriptText = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'collector.ps1')
$definition = [regex]::Match($scriptText, '(?s)Add-Type -TypeDefinition @"\r?\n(.*?)\r?\n"@')
if (!$definition.Success) { throw 'Bounded stream class missing' }
Add-Type -TypeDefinition $definition.Groups[1].Value
$small = [IO.MemoryStream]::new([Text.Encoding]::UTF8.GetBytes('hello'))
if ([Stage9Foreground]::ReadBounded($small, 5).GetAwaiter().GetResult() -ne 'hello') { throw 'Exact bound refused' }
$large = [IO.MemoryStream]::new([byte[]]::new(6))
Assert-Throws { [Stage9Foreground]::ReadBounded($large, 5).GetAwaiter().GetResult() } '*exceeds its limit*'
$invalid = [IO.MemoryStream]::new([byte[]]@(255))
Assert-Throws { [Stage9Foreground]::ReadBounded($invalid, 5).GetAwaiter().GetResult() } '*Unable to translate*'
'PASS: additional scope, copy, path and bounded-stream cases.'
