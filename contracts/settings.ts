import type { DesktopConfig } from './viewer.ts'

export type Preferences = Record<'smartKeys' | 'autoStart' | 'fullscreen' | 'autoUpdate' | 'autoPing', boolean>
export type Settings = Omit<DesktopConfig, 'top' | 'bottom' | 'resolution'> & {
  scene: 'default' | 'office' | 'coding' | 'video' | 'travel' | 'watch'
  zoom: 'fit' | '100' | '125' | '150' | '200'
  glass: 'clear' | 'frosted' | 'contrast'
  smartKeys: boolean
  fullscreen: boolean
  mini: boolean
  virtualDisplay?: boolean
}
