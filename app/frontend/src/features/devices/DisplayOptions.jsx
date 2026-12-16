import { useEffect, useState } from 'react'
import { resolutionChoices } from '../../../../shared/device-options.cjs'
import { ResolutionSelect } from '../../components/ResolutionSelect.jsx'
import { capabilities } from './deviceDraft.ts'

function displaySizes() {
  const { screen, devicePixelRatio } = window
  return resolutionChoices(screen.width, screen.height, devicePixelRatio)
}

function VirtualResolution({ value, onChange }) {
  const [{ options, recommended }, setSizes] = useState(displaySizes)
  useEffect(() => {
    const refresh = () => setSizes(displaySizes())
    const screen = window.screen
    if (screen instanceof window.EventTarget) screen.addEventListener('change', refresh)
    window.addEventListener('resize', refresh)
    return () => {
      if (screen instanceof window.EventTarget) screen.removeEventListener('change', refresh)
      window.removeEventListener('resize', refresh)
    }
  }, [])
  return (
    <label>
      虚拟屏分辨率
      <ResolutionSelect id="device-resolution" value={value} onChange={onChange}
        options={options} recommended={recommended} />
    </label>
  )
}

export function DisplayOptions({ network, mode, options, changeOption, macHost }) {
  const { noAudio, noKeys } = capabilities(mode, macHost)
  const virtual = mode === 'ard' && options.virtualDisplay !== false
  const note = {
    ard: options.virtualDisplay !== false
      ? '连接期间会停用远端 Mac 的物理屏幕。可在工具栏调整虚拟屏分辨率。'
      : '共享 Mac 的原始画面。需要声音时请选择高性能虚拟屏幕。',
    'ard-high-performance': '使用虚拟屏幕及 Mac 音频。清晰度和流畅度取决于远端支持。',
    rdp: macHost
      ? '⌘C、⌘V 等常用组合键会转换为 Ctrl 组合，可在会话的「更多」中调整。'
      : '使用 PC 键位。画面与声音取决于远端的 RDP 设置。',
    vnc: '使用 PC 键位。通用 VNC 不传声音，剪贴板取决于服务端支持。'
  }[mode]

  return (
    <div id="display-panel" hidden={network}>
      <div className={virtual ? 'preferences-grid resolution-row' : undefined}>
        <label>
          使用场景
          <select id="scene" onChange={changeOption} value={options.scene || ''}>
            <option value="default">默认设置</option>
            <option value="office">日常办公</option>
            <option value="coding">编程开发</option>
            <option value="video">视频播放</option>
            <option value="travel">外出使用</option>
            <option value="watch">状态查看</option>
          </select>
        </label>
        {virtual && <VirtualResolution value={options.resolution} onChange={changeOption} />}
      </div>
      <div className="preferences-grid">
        <label>
          画面质量
          <select id="quality" onChange={changeOption} value={options.quality || ''}>
            <option value="auto">自动</option>
            <option value="sharp">清晰优先</option>
            <option value="smooth">流畅优先</option>
            <option value="save">节省流量</option>
          </select>
        </label>
        <label>
          画面缩放
          <select id="zoom" onChange={changeOption} value={options.zoom || ''}>
            <option value="fit">适应窗口</option>
            <option value="100">100%</option>
            <option value="125">125%</option>
            <option value="150">150%</option>
            <option value="200">200%</option>
          </select>
        </label>
        <label hidden={macHost}>
          键盘模式
          <select
            id="keyMode"
            onChange={changeOption}
            disabled={noKeys}
            value={noKeys ? 'native' : options.keyMode || ''}
          >
            <option value="office">办公</option>
            <option value="developer">编程</option>
            <option value="native">原生</option>
            <option value="custom">自定义</option>
          </select>
        </label>
        <label>
          剪贴板
          <select id="clipboard" onChange={changeOption} value={options.clipboard || ''}>
            <option value="auto">自动同步</option>
            <option value="manual">手动传送</option>
            <option value="off">关闭</option>
          </select>
        </label>
        <label className="option">
          <input type="checkbox" id="device-autoStart" onChange={changeOption} checked={!!options.autoStart} />
          自动开始
        </label>
        {mode === 'ard' && (
          <label className="option">
            <input type="checkbox" id="device-virtualDisplay" onChange={changeOption} checked={options.virtualDisplay !== false} />
            虚拟屏（实验性）
          </label>
        )}
        <label className="option" hidden={mode === 'ard'}>
          <input
            type="checkbox"
            id="device-audio"
            onChange={changeOption}
            disabled={noAudio}
            checked={!noAudio && !!options.audio}
          />
          远端声音
        </label>
        <label className="option">
          <input
            type="checkbox"
            id="device-fullscreen"
            onChange={changeOption}
            checked={!options.mini && !!options.fullscreen}
          />
          最大化窗口
        </label>
        <label className="option">
          <input type="checkbox" id="device-mini" onChange={changeOption} checked={!!options.mini} />
          迷你置顶
        </label>
      </div>
      <p id="options-note" className="note">
        {note}
      </p>
    </div>
  )
}
