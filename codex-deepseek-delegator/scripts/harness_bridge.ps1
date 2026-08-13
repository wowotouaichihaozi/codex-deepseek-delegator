[CmdletBinding()]
param(
    [Parameter(Position = 0, Mandatory = $true)]
    [ValidateSet('submit', 'status', 'wait', 'result', 'continue', 'ensure', 'daemon', 'lookup')]
    [string]$Command,

    [string]$ProjectPath,
    [string]$TaskFile,
    [string]$Title = 'Codex delegated task',
    [string]$SessionId,
    [string]$JobId,
    [string]$CodexThreadId = $env:CODEX_THREAD_ID,
    [string]$Provider = 'deepseek-official',
    [string]$Model = 'deepseek-v4-flash',
    [ValidateSet('off', 'high', 'max')]
    [string]$ReasoningEffort = 'high',
    [ValidateSet('simple', 'full')]
    [string]$ReviewMode = 'simple',
    [string]$HarnessUrl = 'http://127.0.0.1:3080',
    [string]$HarnessHome = "$env:USERPROFILE\Documents\DeepSeek-Harness",
    [string]$CodexPath,
    [ValidateRange(2, 3600)]
    [int]$PollSeconds = 30,
    [ValidateRange(1, 1440)]
    [int]$TimeoutMinutes = 120,
    [switch]$NoBackground,
    [switch]$NoWake,
    [switch]$Once
)

$ErrorActionPreference = 'Stop'
$nodeScript = Join-Path $PSScriptRoot 'harness_bridge.mjs'
if (-not (Test-Path -LiteralPath $nodeScript -PathType Leaf)) {
    throw "Bridge runtime not found: $nodeScript"
}

$node = (Get-Command node -ErrorAction Stop).Source
$arguments = [System.Collections.Generic.List[string]]::new()
$arguments.Add($nodeScript)
$arguments.Add($Command)

function Add-Arg([string]$Name, [object]$Value) {
    if ($null -ne $Value -and -not [string]::IsNullOrWhiteSpace([string]$Value)) {
        $arguments.Add("--$Name")
        $arguments.Add([string]$Value)
    }
}

Add-Arg 'project-path' $ProjectPath
Add-Arg 'task-file' $TaskFile
Add-Arg 'title' $Title
Add-Arg 'session-id' $SessionId
Add-Arg 'job-id' $JobId
Add-Arg 'codex-thread-id' $CodexThreadId
Add-Arg 'provider' $Provider
Add-Arg 'model' $Model
Add-Arg 'reasoning-effort' $ReasoningEffort
Add-Arg 'review-mode' $ReviewMode
Add-Arg 'harness-url' $HarnessUrl
Add-Arg 'harness-home' $HarnessHome
Add-Arg 'codex-path' $CodexPath
Add-Arg 'poll-seconds' $PollSeconds
Add-Arg 'timeout-minutes' $TimeoutMinutes
if ($NoBackground) { $arguments.Add('--no-background') }
if ($NoWake) { $arguments.Add('--no-wake') }
if ($Once) { $arguments.Add('--once') }

& $node @arguments
exit $LASTEXITCODE
