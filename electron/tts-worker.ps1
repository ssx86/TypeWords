# TypeWords TTS 常驻工作进程(System.Speech / SAPI)
# 协议:stdin 每行一条 JSON 命令,stdout 每行一条 JSON 事件
# 命令: {"op":"voices"}                        -> {"event":"voices","voices":[{name,lang,gender}]}
#       {"op":"speak","id":1,"text":"..","voice":"..","rate":0,"volume":100}
#                                                  -> {"event":"start","id":1}
#       {"op":"state"}                           -> {"event":"state","state":"Speaking|Ready"}
#       {"op":"cancel"}                          -> {"event":"cancelled"}
$ErrorActionPreference = 'Stop'
try {
  [Console]::InputEncoding = [System.Text.Encoding]::UTF8
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
} catch {}

Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.SetOutputToDefaultAudioDevice()

function Emit($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}

while ($null -ne ($line = [Console]::In.ReadLine())) {
  if (-not $line.Trim()) { continue }
  try {
    $cmd = $line | ConvertFrom-Json
    switch ($cmd.op) {
      'voices' {
        $list = @()
        foreach ($v in $synth.GetInstalledVoices()) {
          if ($v.Enabled) {
            $list += @{ name = [string]$v.VoiceInfo.Name; lang = [string]$v.VoiceInfo.Culture; gender = [string]$v.VoiceInfo.Gender }
          }
        }
        Emit @{ event = 'voices'; id = $cmd.id; voices = $list }
        break
      }
      'speak' {
        $synth.SpeakAsyncCancelAll()
        if ($cmd.voice) {
          try { $synth.SelectVoice([string]$cmd.voice) } catch {}
        }
        $synth.Rate = [int]$cmd.rate
        $synth.Volume = [int]$cmd.volume
        $null = $synth.SpeakAsync([string]$cmd.text)
        Emit @{ event = 'start'; id = $cmd.id }
        break
      }
      'state' {
        Emit @{ event = 'state'; id = $cmd.id; state = [string]$synth.State }
        break
      }
      'cancel' {
        $synth.SpeakAsyncCancelAll()
        Emit @{ event = 'cancelled'; id = $cmd.id }
        break
      }
      default {
        Emit @{ event = 'error'; id = $cmd.id; message = ('unknown op: ' + $cmd.op) }
      }
    }
  } catch {
    Emit @{ event = 'error'; message = $_.Exception.Message }
  }
}
