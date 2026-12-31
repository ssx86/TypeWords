import { onMounted, watchEffect } from 'vue'
import { useSettingStore } from '../stores/setting'
import { ref } from 'vue'

import { ENV, PronunciationApi, SoundFileOptions } from '../config/env'
import { Toast } from '@/base'

/**
 * 获取当前浏览器的 OS+浏览器 组合 key，用于 ttsVoiceMap 的索引
 * 返回如 "mac+chrome" / "windows+edge" / "ios+safari" 等固定组合
 */
export function getBrowserKey(): string {
  if (typeof navigator === 'undefined') return 'unknown+unknown'
  const ua = navigator.userAgent

  let os = 'unknown'
  if (/iPad|iPhone|iPod/.test(ua)) {
    os = 'ios'
  } else if (/Android/.test(ua)) {
    os = 'android'
  } else if (/Macintosh|Mac OS X/.test(ua)) {
    os = 'mac'
  } else if (/Windows/.test(ua)) {
    os = 'windows'
  } else if (/Linux/.test(ua)) {
    os = 'linux'
  }

  let browser = 'unknown'
  if (/Electron\//.test(ua)) {
    browser = 'electron'
  } else if (/Edg\//.test(ua)) {
    browser = 'edge'
  } else if (/OPR\/|Opera/.test(ua)) {
    browser = 'opera'
  } else if (/Chrome\//.test(ua)) {
    browser = 'chrome'
  } else if (/Firefox\//.test(ua)) {
    browser = 'firefox'
  } else if (/Safari\//.test(ua)) {
    browser = 'safari'
  }

  return `${os}+${browser}`
}

export function useSound(audioSrcList?: string[], audioFileLength?: number) {
  let audioList = ref<HTMLAudioElement[]>([])
  let audioLength = ref(1)
  let index = ref(0)

  onMounted(() => {
    if (audioSrcList) setAudio(audioSrcList, audioFileLength)
  })

  //这里同一个音频弄好几份是为了快速打字是，可同时发音
  function setAudio(audioSrcList2: string[], audioFileLength2?: number) {
    //@ts-ignore
    if (import.meta.server) return
    if (audioFileLength2) audioLength.value = audioFileLength2
    audioList.value = []
    for (let i = 0; i < audioLength.value; i++) {
      audioSrcList2.map(src => audioList.value.push(new Audio(ENV.RESOURCE_URL + src)))
    }
    index.value = 0
  }

  function play(volume: number = 100) {
    index.value++
    if (audioList.value.length > 1 && audioList.value.length !== audioLength.value) {
      let htmlAudioElement = audioList.value[index.value % audioList.value.length]
      if (htmlAudioElement) {
        htmlAudioElement.volume = volume / 100
        void htmlAudioElement.play().catch(() => {})
      }
    } else {
      let htmlAudioElement1 = audioList.value[index.value % audioLength.value]
      if (htmlAudioElement1) {
        htmlAudioElement1.volume = volume / 100
        void htmlAudioElement1.play().catch(() => {})
      }
    }
  }

  return { play, setAudio }
}

let keyboardPlayFn: ((volume: number) => void) | null = null
export function usePlayKeyboardAudio() {
  const settingStore = useSettingStore()

  if (!keyboardPlayFn) {
    const { play, setAudio } = useSound()

    watchEffect(() => {
      if (!settingStore.keyboardSound) return
      if (!SoundFileOptions.find(v => v.label === settingStore.keyboardSoundFile)) {
        settingStore.keyboardSoundFile = '机械键盘2'
      }
      let urlList = getAudioFileUrl(settingStore.keyboardSoundFile)
      setAudio(urlList, urlList.length === 1 ? 4 : 1)
    })

    keyboardPlayFn = play
  }

  function playAudio() {
    if (settingStore.keyboardSound) {
      keyboardPlayFn!(settingStore.keyboardSoundVolume)
    }
  }

  return playAudio
}

let playBeep = null
export function usePlayBeep() {
  const settingStore = useSettingStore()
  if (!playBeep) {
    const { play } = useSound([`/sound/beep.wav`], 1)
    playBeep = play
  }

  function playAudio() {
    if (settingStore.effectSound) {
      playBeep(settingStore.effectSoundVolume)
    }
  }

  return playAudio
}

export function usePlayCorrect() {
  const settingStore = useSettingStore()
  const { play } = useSound([`/sound/correct.wav`], 1)

  function playAudio() {
    if (settingStore.effectSound) {
      play(settingStore.effectSoundVolume)
    }
  }

  return playAudio
}

const activeWordPlayCountMap = new Map<string, number>()
let resetWordPlayCountTimer = -1

export function resetActiveWordPlayCount(word: string) {
  if (!word) return
  activeWordPlayCountMap.delete(word.trim().toLowerCase())
}

let cachedWordAudio: HTMLAudioElement | null = null
let wordPlaybackGeneration = 0
let ttsPlaybackGeneration = 0

function getCachedWordAudio(): HTMLAudioElement | null {
  if (!cachedWordAudio && typeof Audio !== 'undefined') {
    cachedWordAudio = new Audio()
  }
  return cachedWordAudio
}

export function cancelWordPracticeAudio() {
  wordPlaybackGeneration++
  ttsPlaybackGeneration++
  if (typeof speechSynthesis !== 'undefined') {
    speechSynthesis.pause()
    speechSynthesis.cancel()
  }
  getDesktopTTS()?.cancel()?.catch(() => {})
  if (currentDesktopTTsAudio) {
    currentDesktopTTsAudio.onended = null
    currentDesktopTTsAudio.onerror = null
    currentDesktopTTsAudio.pause()
    currentDesktopTTsAudio = null
  }
  const wordAudio = getCachedWordAudio()
  if (wordAudio) {
    wordAudio.onended = null
    wordAudio.onerror = null
    wordAudio.pause()
    wordAudio.currentTime = 0
  }
}

export function usePlayWordAudio() {
  const settingStore = useSettingStore()

  onMounted(() => {
    // @ts-ignore SSR guard
    if (import.meta.server) return
    getCachedWordAudio()
  })

  function playAudio(word: string, handle: boolean = true, onEnd?: () => void, onPlay?: () => void) {
    const wordAudio = getCachedWordAudio()
    if (!word || !wordAudio) return
    cancelWordPracticeAudio()
    const generation = ++wordPlaybackGeneration
    let playbackRate = settingStore.wordSoundSpeed
    if (handle) {
      const key = word.trim().toLowerCase()
      const count = activeWordPlayCountMap.get(key) ?? 0
      if (count % 3 !== 0) {
        playbackRate = playbackRate * 0.75
        Toast.success('0.75倍速播放')
      } else {
        Toast.closeAll()
      }
      activeWordPlayCountMap.set(key, count + 1)

      //5秒后重置，以免隔了很久播放，还是0.75倍
      clearTimeout(resetWordPlayCountTimer)
      resetWordPlayCountTimer = setTimeout(() => {
        activeWordPlayCountMap.set(key, 0)
      }, 5000)
    }
    // console.log('playAudio-handle', handle, playbackRate)
    let url = `${PronunciationApi}${word}&type=2`
    if (settingStore.soundType === 'uk') {
      url = `${PronunciationApi}${word}&type=1`
    }
    let onended = () => {
      if (generation !== wordPlaybackGeneration) return
      onEnd?.()
    }
    wordAudio.onended = onended
    wordAudio.onplay = () => onPlay?.()
    wordAudio.onerror = () => {
      if (generation !== wordPlaybackGeneration) return
      const ttsPlay = useTTsPlayAudio()
      ttsPlay(word, { rate: playbackRate, onEnd: onended })
    }
    wordAudio.src = url
    wordAudio.volume = settingStore.wordSoundVolume / 100
    wordAudio.playbackRate = playbackRate
    void wordAudio.play()
  }

  return playAudio
}

function getVoicesAsync() {
  return new Promise(resolve => {
    const voices = speechSynthesis.getVoices()
    if (voices.length) return resolve(voices)

    speechSynthesis.onvoiceschanged = () => {
      resolve(speechSynthesis.getVoices())
    }
  })
}

export interface TTsPlayOptions {
  rate?: number
  volume?: number
  pitch?: number
  lang?: string
  onEnd?: () => void
}

/** 桌面版(Electron)TTS 桥;Web 环境为 null */
interface DesktopTTS {
  voices(): Promise<any[]>
  /** 返回 {audio}: 有值时为 WAV dataURL 需自行播放,为 null 表示主进程已播完 */
  speak(text: string, opts: any): Promise<{ audio: string | null } | void>
  cancel(): Promise<void>
}

function getDesktopTTS(): DesktopTTS | null {
  if (typeof window === 'undefined') return null
  //@ts-ignore
  return window.desktopTTS ?? null
}

/** 桌面 TTS 返回的 dataURL 音频,供取消时停止 */
let currentDesktopTTsAudio: HTMLAudioElement | null = null

/** 按语言选声色:优先用户配置,其次神经引擎+语言匹配,最后第一个 */
function pickDesktopVoice(voices: any[], savedName: string | undefined, lang: string) {
  if (savedName) {
    const saved = voices.find(v => v.name === savedName)
    if (saved) return saved
  }
  const target = (lang || 'en').toLowerCase()
  const matched = voices.find(v => String(v.lang || '').toLowerCase().startsWith(target))
  return matched ?? voices[0] ?? null
}

export function useTTsPlayAudio() {
  const settingStore = useSettingStore()

  function webSpeak(text: string, options: TTsPlayOptions, generation: number, onEnd: () => void) {
    if (typeof speechSynthesis === 'undefined') return onEnd()
    speechSynthesis.cancel() // 防止 Chrome 队列卡死
    let msg = new SpeechSynthesisUtterance(text)
    msg.rate = options.rate ?? settingStore.wordSoundSpeed
    msg.volume = options.volume ?? settingStore.wordSoundVolume / 100
    msg.pitch = options.pitch ?? 1
    msg.lang = options.lang ?? 'en-US'
    msg.onend = onEnd
    msg.onerror = onEnd
    getVoicesAsync().then((voices: any[]) => {
      if (generation !== ttsPlaybackGeneration) return
      // 优先使用用户在当前浏览器配置的声色
      const browserKey = getBrowserKey()
      const savedVoiceName = settingStore?.ttsVoiceMap?.find(v => v.key === browserKey)?.voice
      if (savedVoiceName) {
        const savedVoice = voices.find(v => v.name === savedVoiceName)
        if (savedVoice) {
          msg.voice = savedVoice
          speechSynthesis.speak(msg)
          return
        }
      }
      // 回退：优先找 Emma / US，否则取第一个英文声色
      let voiceList = voices.filter(v => v.lang === 'en-US')
      if (voiceList && voiceList.length) {
        msg.voice = voiceList.find(v => v.name.includes('US') || v.name.includes('Emma')) ?? voiceList[0]
      }
      speechSynthesis.speak(msg)
    })
  }

  /**
   * 桌面版(Electron)优先走神经引擎(sherpa-onnx,主进程返回 WAV 由渲染层播放),
   * 引擎缺失/失败时主进程回退 SAPI 同步播放;再失败回退 Web 原生 speechSynthesis。
   */
  async function desktopSpeak(text: string, options: TTsPlayOptions, generation: number, onEnd: () => void) {
    const desktop = getDesktopTTS()
    if (!desktop) return false
    const voices = await desktop.voices().catch(() => [])
    if (generation !== ttsPlaybackGeneration) return true
    const savedVoiceName = settingStore?.ttsVoiceMap?.find(v => v.key === getBrowserKey())?.voice
    const voice = pickDesktopVoice(voices, savedVoiceName, options.lang ?? 'en-US')
    const result = await desktop.speak(text, {
      voice,
      rate: options.rate ?? settingStore.wordSoundSpeed,
      volume: options.volume ?? settingStore.wordSoundVolume / 100,
    })
    if (generation !== ttsPlaybackGeneration) return true
    if (result && result.audio) {
      // 神经引擎:渲染层播放 dataURL 音频
      const audio = new Audio(result.audio)
      currentDesktopTTsAudio = audio
      audio.volume = Math.min(1, Math.max(0, options.volume ?? settingStore.wordSoundVolume / 100))
      audio.onended = () => {
        if (currentDesktopTTsAudio === audio) currentDesktopTTsAudio = null
        if (generation === ttsPlaybackGeneration) onEnd()
      }
      audio.onerror = audio.onended
      await audio.play().catch(() => onEnd())
      return true
    }
    // SAPI 路径:主进程已播完
    onEnd()
    return true
  }

  function play(text: string, options: TTsPlayOptions = {}) {
    if (!text) return
    const generation = ++ttsPlaybackGeneration
    const onEnd = () => {
      if (generation === ttsPlaybackGeneration) options.onEnd?.()
    }
    if (getDesktopTTS()) {
      desktopSpeak(text, options, generation, onEnd).then(handled => {
        if (!handled) webSpeak(text, options, generation, onEnd)
      }).catch(() => webSpeak(text, options, generation, onEnd))
      return
    }
    webSpeak(text, options, generation, onEnd)
  }

  return play
}

export function usePlayAudio(url: string) {
  void new Audio(url).play().catch(() => {})
}

export function getAudioFileUrl(name: string) {
  if (name === '机械键盘') {
    return [
      `/sound/key-sounds/jixie/机械0.mp3`,
      `/sound/key-sounds/jixie/机械1.mp3`,
      `/sound/key-sounds/jixie/机械2.mp3`,
      `/sound/key-sounds/jixie/机械3.mp3`,
    ]
  } else {
    return [`/sound/key-sounds/${name}.mp3`]
  }
}
