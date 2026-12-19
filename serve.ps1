# Simple static server for KML viewer (Windows PowerShell, no Python needed)
$ErrorActionPreference = 'Stop'
$root = [System.IO.Path]::GetFullPath((Split-Path -Parent $MyInvocation.MyCommand.Path))
$listener = $null
$port = 0
foreach ($candidate in 18765..18785) {
    try {
        $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $candidate)
        $listener.Start()
        $port = $candidate
        break
    } catch {
        $listener = $null
    }
}
if (-not $listener) { throw 'No free port found (18765-18785)' }
Write-Host "KML viewer: http://localhost:$port/"
Write-Host "Press Ctrl+C to stop."
Start-Process "http://localhost:$port/"

$mime = @{
    '.html' = 'text/html; charset=utf-8'
    '.js'   = 'text/javascript; charset=utf-8'
    '.css'  = 'text/css; charset=utf-8'
    '.md'   = 'text/markdown; charset=utf-8'
    '.png'  = 'image/png'
    '.svg'  = 'image/svg+xml'
    '.ico'  = 'image/x-icon'
}
try {
    while ($true) {
        $client = $listener.AcceptTcpClient()
        try {
            $client.ReceiveTimeout = 5000
            $stream = $client.GetStream()
            $reader = New-Object System.IO.StreamReader($stream)
            $requestLine = $reader.ReadLine()
            if (-not $requestLine) { continue }
            while ($true) {
                $line = $reader.ReadLine()
                if ($null -eq $line -or $line -eq '') { break }
            }
            $parts = $requestLine.Split(' ')
            $rawPath = if ($parts.Length -ge 2) { $parts[1] } else { '/' }
            $path = [System.Uri]::UnescapeDataString(($rawPath -split '\?')[0])
            if ($path -eq '/' -or $path -eq '') { $path = '/index.html' }
            $full = [System.IO.Path]::GetFullPath((Join-Path $root $path.TrimStart('/')))
            $status = '200 OK'
            $bytes = $null
            $contentType = 'application/octet-stream'
            if (-not $full.StartsWith($root)) {
                $status = '403 Forbidden'
                $bytes = [System.Text.Encoding]::UTF8.GetBytes('Forbidden')
            } elseif (Test-Path -LiteralPath $full -PathType Leaf) {
                $ext = [System.IO.Path]::GetExtension($full).ToLower()
                if ($mime.ContainsKey($ext)) { $contentType = $mime[$ext] }
                $bytes = [System.IO.File]::ReadAllBytes($full)
            } else {
                $status = '404 Not Found'
                $bytes = [System.Text.Encoding]::UTF8.GetBytes('Not Found')
            }
            $header = "HTTP/1.1 $status`r`nContent-Type: $contentType`r`n" +
                      "Content-Length: $($bytes.Length)`r`nCache-Control: no-store`r`n" +
                      "Connection: close`r`n`r`n"
            $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
            $stream.Write($headerBytes, 0, $headerBytes.Length)
            $stream.Write($bytes, 0, $bytes.Length)
            $stream.Flush()
        } catch {
            # ignore aborted / speculative connections
        } finally {
            $client.Close()
        }
    }
} finally {
    $listener.Stop()
}
