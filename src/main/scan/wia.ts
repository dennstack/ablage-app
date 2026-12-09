import { spawn } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ScanOptions } from '@shared/types'

const PRELUDE = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
`

const LIST_SCRIPT = `
$dm = New-Object -ComObject WIA.DeviceManager
$out = @()
foreach ($d in $dm.DeviceInfos) {
  if ($d.Type -eq 1) { $out += [pscustomobject]@{ id = $d.DeviceID; name = $d.Properties.Item('Name').Value } }
}
ConvertTo-Json -InputObject @($out) -Compress
`

// Property ids: 3088 document handling select, 3096 pages, 6146 colour intent, 6147/6148 dpi.
// Avoids WIA.ImageProcess: pages are taken as BMP and converted with System.Drawing.
const SCAN_SCRIPT = `
Add-Type -AssemblyName System.Drawing
$BMP = '{B96B3CAB-0728-11D3-9D7B-0000F81EF32E}'
$PAPER_EMPTY = -2145320957
function Set-Prop($props, $id, $value) {
  try { if ($props.Exists("$id")) { $props.Item("$id").Value = $value } } catch {}
}
function Get-HResult($err) {
  $e = $err.Exception
  while ($e) { if ($e.HResult -eq $PAPER_EMPTY) { return $PAPER_EMPTY }; $e = $e.InnerException }
  return 0
}
function Save-Jpeg($img, $path) {
  $tmp = "$path.$($img.FileExtension)"
  $img.SaveFile($tmp)
  $bmp = [System.Drawing.Image]::FromFile($tmp)
  try {
    $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
    $params = New-Object System.Drawing.Imaging.EncoderParameters 1
    $params.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality, [long]90)
    $bmp.Save($path, $codec, $params)
  } finally {
    $bmp.Dispose()
    Remove-Item -LiteralPath $tmp -ErrorAction SilentlyContinue
  }
}
try {
  $dm = New-Object -ComObject WIA.DeviceManager
  $info = $null
  foreach ($d in $dm.DeviceInfos) { if ($d.DeviceID -eq $env:ABLAGE_WIA_DEVICE) { $info = $d } }
  if (-not $info) { throw 'Scanner nicht gefunden' }
  $dev = $info.Connect()
  $feeder = $env:ABLAGE_WIA_SOURCE -eq 'adf'
  if ($feeder) {
    $handling = 1
    if ($env:ABLAGE_WIA_DUPLEX -eq '1') { $handling = 5 }
    Set-Prop $dev.Properties 3088 $handling
    Set-Prop $dev.Properties 3096 1
  } else {
    Set-Prop $dev.Properties 3088 2
  }
  $item = $dev.Items.Item(1)
  $intent = 1
  if ($env:ABLAGE_WIA_COLOR -eq 'gray') { $intent = 2 }
  $dpi = [int]$env:ABLAGE_WIA_DPI
  Set-Prop $item.Properties 6146 $intent
  Set-Prop $item.Properties 6147 $dpi
  Set-Prop $item.Properties 6148 $dpi
  $n = 0
  while ($true) {
    try { $img = $item.Transfer($BMP) } catch {
      if ($n -gt 0) { break }
      if ((Get-HResult $_) -eq $PAPER_EMPTY) { [Console]::Error.WriteLine('PAPER_EMPTY'); exit 2 }
      throw
    }
    $n++
    Save-Jpeg $img (Join-Path $env:ABLAGE_WIA_OUT ('page{0:D4}.jpg' -f $n))
    [Console]::Out.WriteLine("PAGE $n")
    if (-not $feeder) { break }
  }
} catch {
  $e = $_.Exception
  while ($e.InnerException) { $e = $e.InnerException }
  $where = ''
  try { $where = ' [Zeile {0}: {1}]' -f $_.InvocationInfo.ScriptLineNumber, "$($_.InvocationInfo.Line)".Trim() } catch {}
  [Console]::Error.WriteLine(('{0} (0x{1:X8}){2}' -f "$($e.Message)".Trim(), $e.HResult, $where)); exit 1
}
`

function runPowerShell(script: string, env: Record<string, string>, onLine?: (line: string) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Sta', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(PRELUDE + script, 'utf16le').toString('base64')],
      { env: { ...process.env, ...env }, windowsHide: true }
    )
    let out = ''
    let err = ''
    let pending = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d: string) => {
      out += d
      pending += d
      const lines = pending.split(/\r?\n/)
      pending = lines.pop() ?? ''
      for (const l of lines) onLine?.(l)
    })
    child.stderr.on('data', (d: string) => (err += d))
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) return resolve(out)
      const msg = cleanStderr(err)
      if (msg === 'PAPER_EMPTY') return reject(new Error('Kein Papier im Einzug'))
      reject(new Error(msg || `WIA-Scan fehlgeschlagen (Code ${code})`))
    })
  })
}

/**
 * Non-interactive PowerShell serializes its streams as CLIXML on stderr;
 * keeps only the error lines.
 */
export function cleanStderr(raw: string): string {
  const text = raw.trim()
  if (!text.startsWith('#< CLIXML')) return text
  const decode = (s: string): string =>
    s
      .replace(/_x([0-9A-F]{4})_/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, dec: string) => String.fromCharCode(Number(dec)))
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&')
  return [...text.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)]
    .map((m) => decode(m[1]!))
    .join('')
    .trim()
}

export const wiaAvailable = process.platform === 'win32'

export async function listWia(): Promise<{ id: string; name: string }[]> {
  if (!wiaAvailable) return []
  const out = await runPowerShell(LIST_SCRIPT, {})
  const parsed: unknown = JSON.parse(out.trim() || '[]')
  return (Array.isArray(parsed) ? parsed : []).filter(
    (d): d is { id: string; name: string } => typeof d?.id === 'string' && typeof d?.name === 'string'
  )
}

export async function scanWia(deviceId: string, opts: ScanOptions, onPage: (pages: number) => void): Promise<Buffer[]> {
  if (!wiaAvailable) throw new Error('WIA gibt es nur unter Windows')
  const dir = await mkdtemp(join(tmpdir(), 'ablage-wia-'))
  try {
    await runPowerShell(
      SCAN_SCRIPT,
      {
        ABLAGE_WIA_DEVICE: deviceId,
        ABLAGE_WIA_SOURCE: opts.source,
        ABLAGE_WIA_DUPLEX: opts.duplex ? '1' : '0',
        ABLAGE_WIA_COLOR: opts.color,
        ABLAGE_WIA_DPI: String(opts.resolution),
        ABLAGE_WIA_OUT: dir
      },
      (line) => {
        const m = /^PAGE (\d+)$/.exec(line.trim())
        if (m) onPage(Number(m[1]))
      }
    )
    const files = (await readdir(dir)).filter((f) => f.endsWith('.jpg')).sort()
    if (!files.length) throw new Error('Der Scanner hat keine Seite geliefert')
    return Promise.all(files.map((f) => readFile(join(dir, f))))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
