/**
 * 桌面版能力注入(仅 TTS,保持最小暴露面)
 * 渲染层通过 window.desktopTTS 判断与调用;不存在时走 Web 原生 speechSynthesis。
 */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktopTTS', {
  /** 声色列表 [{name, lang, gender}] */
  voices: () => ipcRenderer.invoke('tts:voices'),
  /** 播放文本,Promise 在播放结束时 resolve;失败 reject(渲染层自行回退) */
  speak: (text, opts) => ipcRenderer.invoke('tts:speak', text, opts),
  /** 停止当前播放 */
  cancel: () => ipcRenderer.invoke('tts:cancel'),
})
