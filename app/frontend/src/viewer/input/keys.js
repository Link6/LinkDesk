export function inputKeyLabel(code, mac = false) {
  return (
    {
      ControlLeft: 'Ctrl',
      AltLeft: 'Alt',
      AltRight: mac ? '⌥' : 'AltGr',
      ShiftLeft: 'Shift',
      MetaLeft: mac ? '⌘' : 'Win',
      ArrowLeft: '←',
      ArrowRight: '→',
      ArrowUp: '↑',
      ArrowDown: '↓',
      Space: '空格',
      Equal: '=',
      Minus: '−',
      Semicolon: '分号',
      Slash: '/',
      Comma: ',',
      Period: '.'
    }[code] || code.replace(/^(Key|Digit)/, '')
  )
}

export const descriptions = {
  office: '左 Ctrl + C、V 等发送为 ⌘ 快捷键，右 Ctrl 保持原样。',
  native: '原样发送 Ctrl 组合。左右 Alt 对应 ⌥，Win 对应 ⌘。',
  developer: 'Ctrl + C 可中断终端。Ctrl + Shift + C、V、F 发送为 ⌘ + C、V、F。',
  custom: '仅转换下方规则。右 Ctrl 和右 Alt 保留原样。'
}
