$ErrorActionPreference = 'Stop'

$startInfo = [System.Diagnostics.ProcessStartInfo]::new()
$startInfo.FileName = Join-Path $PSScriptRoot 'runtime\node.exe'
$startInfo.WorkingDirectory = $ExecutionContext.SessionState.Path.CurrentFileSystemLocation.ProviderPath
$startInfo.UseShellExecute = $false
$startInfo.RedirectStandardOutput = $true
$startInfo.StandardOutputEncoding = [System.Text.Encoding]::UTF8

# Windows requires doubled backslashes before a literal quote or the closing delimiter.
$arguments = @((Join-Path $PSScriptRoot 'src\cli.mjs')) + $args
$quotedArguments = foreach ($argument in $arguments) {
    $escaped = [string] $argument -replace '(\\*)"', '$1$1\"' -replace '(\\+)\z', '$1$1'
    '"' + $escaped + '"'
}
$startInfo.Arguments = $quotedArguments -join ' '

$node = [System.Diagnostics.Process]::Start($startInfo)
try {
    while ($null -ne ($line = $node.StandardOutput.ReadLine())) {
        Write-Output $line
    }
    $node.WaitForExit()
    exit $node.ExitCode
} finally {
    $node.Dispose()
}
