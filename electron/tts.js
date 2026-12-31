/**
 * 桌面版 TTS 双引擎:
 * 1) sherpa-onnx 神经引擎(主力,离线):vits-piper 声学模型,质量远超系统 SAPI;
 *    每次调用 spawn 合成 WAV,带磁盘缓存;返回 {audio: dataURL} 由渲染层播放
 * 2) SAPI 桥(兜底,常驻 PowerShell System.Speech):系统声色(如 en-US Zira),
 *    直接在主进程播放,完成后 resolve,返回 {audio: null}
 *
 * 渲染层经 preload 调用:voices() / speak(text, opts) -> {audio} / cancel()
 */
const { spawn } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')
const crypto = require('node:crypto')
const { app } = require('electron')

let baseDir = __dirname
if (baseDir.includes('app.asar')) baseDir = baseDir.replace('app.asar', 'app.asar.unpacked')

const SHERPA_DIR = path.join(baseDir, 'tts-engines', 'sherpa')
const SHERPA_BIN = path.join(SHERPA_DIR, 'bin', 'sherpa-onnx-offline-tts.exe')
const SHERPA_VOICES = path.join(SHERPA_DIR, 'voices')
const SHERPA_DATA = path.join(SHERPA_DIR, 'espeak-ng-data')
const WORKER = path.join(baseDir, 'tts-worker.ps1')

/** sherpa 声色表(display 名 → 模型目录);缺二进制/模型时自动不可用 */
const SHERPA_VOICE_META = {
  amy: { label: 'Amy(英语·神经网络) · 本地', lang: 'en-US', gender: 'Female' },
  ryan: { label: 'Ryan(英语·神经网络) · 本地', lang: 'en-US', gender: 'Male' },
}

function sherpaAvailable() {
  return fs.existsSync(SHERPA_BIN) && fs.existsSync(SHERPA_VOICES)
}

function listSherpaVoices() {
  if (!sherpaAvailable()) return []
  const out = []
  for (const key of Object.keys(SHERPA_VOICE_META)) {
    const dir = path.join(SHERPA_VOICES, key)
    const onnx = fs.readdirSync(dir).find(f => f.endsWith('.onnx'))
    if (!onnx) continue
    out.push({
      name: SHERPA_VOICE_META[key].label,
      lang: SHERPA_VOICE_META[key].lang,
      gender: SHERPA_VOICE_META[key].gender,
      engine: 'sherpa',
      modelDir: key,
      onnx,
    })
  }
  return out
}

// ============ sherpa 神经合成 ============

function cacheDir() {
  // electron 运行时用 userData;纯 node CLI 自测时退到临时目录
  let root
  try {
    root = app.getPath('userData')
  } catch {
    root = path.join(process.env.TEMP || process.env.TMP || '.', 'typewords-tts-cache')
  }
  const dir = path.join(root, 'tts-cache')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** LRU 清理:保留最近 maxFiles 个 */
function pruneCache(dir, maxFiles = 300) {
  try {
    const files = fs
      .readdirSync(dir)
      .map(f => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
    for (const item of files.slice(maxFiles)) fs.unlinkSync(path.join(dir, item.f))
  } catch {}
}

function synthesizeSherpa(text, modelDir, onnx, rate) {
  const wavPath = path.join(cacheDir(), crypto.createHash('sha1').update(`${modelDir}|${rate}|${text}`).digest('hex') + '.wav')
  if (fs.existsSync(wavPath)) return Promise.resolve(wavPath) // 缓存命中,零延迟
  return new Promise((resolve, reject) => {
    const args = [
      `--vits-model=${path.join(SHERPA_VOICES, modelDir, onnx)}`,
      `--vits-tokens=${path.join(SHERPA_VOICES, modelDir, 'tokens.txt')}`,
      `--vits-data-dir=${SHERPA_DATA}`,
      `--vits-length-scale=${(1 / Math.min(2, Math.max(0.5, rate ?? 1))).toFixed(3)}`,
      `--output-filename=${wavPath}`,
      text,
    ]
    const child = spawn(SHERPA_BIN, args, { windowsHide: true })
    let stderr = ''
    child.stderr.on('data', d => (stderr += d))
    child.on('error', reject)
    child.on('exit', code => {
      if (code === 0 && fs.existsSync(wavPath)) {
        pruneCache(cacheDir())
        resolve(wavPath)
      } else reject(new Error('sherpa exit ' + code + ': ' + stderr.slice(-300)))
    })
  })
}

function wavToDataUrl(wavPath) {
  return 'data:audio/wav;base64,' + fs.readFileSync(wavPath).toString('base64')
}

// ============ SAPI 兜底(常驻 PowerShell)============

/** @type {import('node:child_process').ChildProcess | null} */
let worker = null
/** @type {Map<number, {resolve: (v: any) => void, reject: (e: Error) => void}>} */
const pending = new Map()
const stateWaiters = new Set()
let seq = 0
let cachedSapiVoices = null

function ensureWorker() {
  if (worker && worker.exitCode === null && !worker.killed) return worker
  cachedSapiVoices = null
  worker = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', WORKER],
    { stdio: ['pipe', 'pipe', 'pipe'] }
  )
  worker.stdout.setEncoding('utf8')
  worker.stdout.on('data', chunk => {
    for (const line of chunk.split('\n')) {
      const text = line.trim()
      if (!text.startsWith('{')) continue
      let msg
      try {
        msg = JSON.parse(text)
      } catch {
        continue
      }
      if (msg.event === 'state') {
        for (const w of stateWaiters) w.resolve(msg.state)
        stateWaiters.clear()
        continue
      }
      const cb = pending.get(msg.id ?? 0)
      if (cb) {
        pending.delete(msg.id ?? 0)
        if (msg.event === 'error') cb.reject(new Error(msg.message || 'tts worker error'))
        else cb.resolve(msg)
      }
    }
  })
  worker.stderr.on('data', () => {})
  worker.on('exit', () => {
    const err = new Error('tts worker exited')
    for (const cb of pending.values()) cb.reject(err)
    pending.clear()
    for (const w of stateWaiters) w.reject(err)
    stateWaiters.clear()
    worker = null
  })
  return worker
}

function send(obj) {
  const w = ensureWorker()
  return new Promise((resolve, reject) => {
    const id = ++seq
    obj.id = id
    pending.set(id, { resolve, reject })
    w.stdin.write(JSON.stringify(obj) + '\n')
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id)
        reject(new Error('tts command timeout'))
      }
    }, 10000)
  })
}

function queryState() {
  const w = ensureWorker()
  return new Promise((resolve, reject) => {
    stateWaiters.add({ resolve, reject })
    w.stdin.write(JSON.stringify({ op: 'state' }) + '\n')
    setTimeout(() => {
      for (const it of stateWaiters) if (it.resolve === resolve) stateWaiters.delete(it)
    }, 3000)
  })
}

async function sapiVoices() {
  if (cachedSapiVoices) return cachedSapiVoices
  try {
    const msg = await send({ op: 'voices' })
    cachedSapiVoices = (msg.voices || []).map(v => ({ ...v, engine: 'sapi' }))
  } catch {
    cachedSapiVoices = []
  }
  return cachedSapiVoices
}

/** 语速换算:应用层 0.5~2.0 倍 → SAPI Rate -10~10 */
function toSapiRate(rate) {
  const r = Math.min(2, Math.max(0.5, rate ?? 1))
  return Math.round((r - 1) * 10)
}

async function speakSapi(text, opts) {
  const sapiList = await sapiVoices()
  // voice 可能是完整声色对象(含 name/engine),也可能是纯名称字符串
  const voiceName = opts.voice ? String(opts.voice.name || opts.voice) : ''
  const matched = voiceName && sapiList.some(v => v.name === voiceName) ? voiceName : ''
  const voice = matched || (sapiList.find(v => String(v.lang).startsWith('en')) || {}).name || ''
  await send({
    op: 'speak',
    text,
    voice,
    rate: toSapiRate(opts.rate),
    volume: Math.round(Math.min(1, Math.max(0, opts.volume ?? 1)) * 100),
  })
  const deadline = Date.now() + 60000
  let sawSpeaking = false
  while (Date.now() < deadline) {
    let state
    try {
      state = await queryState()
    } catch {
      return
    }
    if (state === 'Speaking') sawSpeaking = true
    else if (state === 'Ready' && sawSpeaking) return
    else if (state === 'Ready') {
      const again = await queryState().catch(() => 'Ready')
      if (again === 'Ready') return
      sawSpeaking = true
    }
    await new Promise(r => setTimeout(r, 200))
  }
}

// ============ 对外接口 ============

/** 全部可用声色:sherpa(神经)在前,SAPI 系统声色在后 */
async function voices() {
  const sherpa = listSherpaVoices()
  const sapi = await sapiVoices()
  return [...sherpa, ...sapi]
}

/**
 * 播放文本。返回 {audio}: sherpa 时为 WAV dataURL(渲染层自行播放),
 * SAPI 时为 null(主进程已同步播完)。
 */
async function speak(text, opts = {}) {
  if (text && opts.voice && opts.voice.engine === 'sherpa' && sherpaAvailable()) {
    const wav = await synthesizeSherpa(text, opts.voice.modelDir, opts.voice.onnx, opts.rate ?? 1)
    return { audio: wavToDataUrl(wav) }
  }
  // 兜底:按声色名或语言走 SAPI
  await speakSapi(text, opts)
  return { audio: null }
}

async function cancel() {
  if (worker) {
    try {
      await send({ op: 'cancel' })
    } catch {}
  }
}

/** 结束常驻进程(应用退出时调用) */
function dispose() {
  if (worker) {
    try {
      worker.kill()
    } catch {}
    worker = null
  }
}

module.exports = { voices, speak, cancel, dispose }

// CLI 自测:node tts.js
if (require.main === module) {
  ;(async () => {
    try {
      const list = await voices()
      console.log('声色:', JSON.stringify(list.map(v => ({ n: v.name, e: v.engine })), null, 0))
      const sherpaVoice = list.find(v => v.engine === 'sherpa')
      if (sherpaVoice) {
        const t0 = Date.now()
        const r = await speak('Hello, this is the neural voice test for Type Words.', { voice: sherpaVoice })
        console.log('sherpa speak', Date.now() - t0, 'ms, audio', r.audio ? r.audio.length + ' chars' : r.audio)
        const t1 = Date.now()
        await speak('Cached run should be much faster.', { voice: sherpaVoice })
        console.log('second speak', Date.now() - t1, 'ms')
      }
      process.exit(0)
    } catch (e) {
      console.error('失败:', e.message)
      process.exit(1)
    }
  })()
}
