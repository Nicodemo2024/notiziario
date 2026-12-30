# Costruisce desktop\Notiziario-widget.exe
# Uso: powershell -ExecutionPolicy Bypass -File desktop\build.ps1
# Serve solo Windows: usa il compilatore C# di .NET Framework 4, già presente nel sistema.
param([string]$out = (Join-Path $PSScriptRoot "Notiziario-widget.exe"))
$ErrorActionPreference = "Stop"
$fw = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319"
if (-not (Test-Path "$fw\csc.exe")) { $fw = Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319" }
if (-not (Test-Path "$fw\csc.exe")) { throw "Compilatore C# di .NET Framework 4 non trovato." }

# Icona: icon-192.png del sito dentro un file .ico
$png = [IO.File]::ReadAllBytes((Join-Path (Split-Path -Parent $PSScriptRoot) "web\icon-192.png"))
$ico = Join-Path $env:TEMP "notiziario-widget.ico"
$w = New-Object IO.BinaryWriter ([IO.File]::Create($ico))
$w.Write([UInt16]0); $w.Write([UInt16]1); $w.Write([UInt16]1)
$w.Write([byte]192); $w.Write([byte]192); $w.Write([byte]0); $w.Write([byte]0)
$w.Write([UInt16]1); $w.Write([UInt16]32); $w.Write([UInt32]$png.Length); $w.Write([UInt32]22)
$w.Write($png); $w.Close()

& "$fw\csc.exe" /nologo /target:winexe /optimize+ /codepage:65001 "/out:$out" "/win32icon:$ico" `
  "/lib:$fw\WPF" /reference:PresentationFramework.dll /reference:PresentationCore.dll /reference:WindowsBase.dll `
  /reference:System.Xaml.dll /reference:System.Web.Extensions.dll `
  "/resource:$(Join-Path $PSScriptRoot 'Widget.xaml'),Widget.xaml" (Join-Path $PSScriptRoot "Widget.cs")
if ($LASTEXITCODE -ne 0) { throw "Compilazione non riuscita." }
Write-Output "Creato $out"
