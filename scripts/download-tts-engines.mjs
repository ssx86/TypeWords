/**
 * 下载/重建本地神经 TTS 引(sherpa-onnx + vits-piper 声学模型)到 electron/tts-engines/
 *
 * 用法:node scripts/download-tts-engines.mjs
 * 网络:优先官方源(HuggingFace/GitHub),失败自动切换 hf-mirror 镜像
 *
 * 目录结构(约 157MB):
 *   electron/tts-engines/sherpa/
 *     bin/sherpa-onnx-offline-tts.exe + onnxruntime*.dll
 *     espeak-ng-data/                 (共享,18MB)
 *     voices/amy|ryan/                (onnx + json + tokens.txt)
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'electron', 'tts-engines', 'sherpa')
const TMP = path.join(ROOT, '.work', 'tts-engines-dl')

const SHERPA_VERSION = '1.13.8'
const VOICES = [
  { key: 'amy', dir: 'vits-piper-en_US-amy-medium', label: 'Amy(英语·神经网络) · 本地' },
  { key: 'ryan', dir: 'vits-piper-en_US-ryan-medium', label: 'Ryan(英语·神经网络) · 本地' },
]

const SHERPA_URLS = [
  `https://github.com/k2-fsa/sherpa-onnx/releases/download/v${SHERPA_VERSION}/sherpa-onnx-v${SHERPA_VERSION}-win-x64-shared-MD-Release.tar.bz2`,
]
const VOICE_URLS = dir => [
  `https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${dir}.tar.bz2`,
]

function download(url, dest) {
  console.log('下载', url)
  execFileSync('curl', ['-sL', '--retry', '3', '--max-time', '900', '-o', dest, url], { stdio: 'inherit' })
}

async function tryDownload(urls, dest) {
  const candidates = [...urls]
  for (const u of urls) {
    if (u.includes('huggingface.co')) candidates.push(u.replace('huggingface.co', 'hf-mirror.com'))
  }
  for (const u of candidates) {
    try {
      download(u, dest)
      if (fs.existsSync(dest) && fs.statSync(dest).size > 10000) return
    } catch (e) {
      console.log('失败,换源:', e.message.slice(0, 80))
    }
  }
  throw new Error('全部下载源失败: ' + path.basename(dest))
}

fs.mkdirSync(TMP, { recursive: true })
fs.mkdirSync(path.join(OUT, 'bin'), { recursive: true })
fs.mkdirSync(path.join(OUT, 'voices'), { recursive: true })

const alreadyOk =
  fs.existsSync(path.join(OUT, 'bin', 'sherpa-onnx-offline-tts.exe')) &&
  VOICES.every(v => fs.existsSync(path.join(OUT, 'voices', v.key)))
if (alreadyOk) {
  console.log('引擎已存在,如需强制重建请先删除 electron/tts-engines/')
}

// 1) sherpa-onnx 运行时(取最小依赖集:tts exe + 两个 onnxruntime dll)
if (!fs.existsSync(path.join(OUT, 'bin', 'sherpa-onnx-offline-tts.exe'))) {
  const tar = path.join(TMP, 'sherpa.tar.bz2')
  await tryDownload(SHERPA_URLS, tar)
  execFileSync('tar', ['-xjf', tar, '-C', TMP], { stdio: 'inherit' })
  const src = path.join(TMP, `sherpa-onnx-v${SHERPA_VERSION}-win-x64-shared-MD-Release`, 'bin')
  for (const f of ['sherpa-onnx-offline-tts.exe', 'onnxruntime.dll', 'onnxruntime_providers_shared.dll']) {
    fs.copyFileSync(path.join(src, f), path.join(OUT, 'bin', f))
  }
}

// 2) 声学模型(espeak-ng-data 共享一份)
for (const { key, dir } of VOICES) {
  const voiceDir = path.join(OUT, 'voices', key)
  if (fs.existsSync(path.join(voiceDir, 'tokens.txt'))) continue
  fs.mkdirSync(voiceDir, { recursive: true })
  const tar = path.join(TMP, dir + '.tar.bz2')
  await tryDownload(VOICE_URLS(dir), tar)
  execFileSync('tar', ['-xjf', tar, '-C', TMP], { stdio: 'inherit' })
  const src = path.join(TMP, dir)
  for (const f of fs.readdirSync(src)) {
    if (f === 'espeak-ng-data') {
      const dst = path.join(OUT, 'espeak-ng-data')
      if (!fs.existsSync(dst)) fs.cpSync(path.join(src, f), dst, { recursive: true })
      continue
    }
    if (f === 'MODEL_CARD') continue
    fs.copyFileSync(path.join(src, f), path.join(voiceDir, f))
  }
}

// 3) 校验
const ok =
  fs.existsSync(path.join(OUT, 'bin', 'sherpa-onnx-offline-tts.exe')) &&
  fs.existsSync(path.join(OUT, 'espeak-ng-data')) &&
  VOICES.every(v => fs.readdirSync(path.join(OUT, 'voices', v.key)).some(f => f.endsWith('.onnx')))
console.log(ok ? '✅ 引擎目录就绪: electron/tts-engines/sherpa/' : '❌ 校验失败,请检查网络后重试')
if (!ok) process.exit(1)
