import { useRef } from 'react'
import { normalizeInput } from '../../../../shared/input/input-tools.js'
import { inputKeyLabel } from './keys.js'

export function QuickActions({ prefs, actions, isMac, edit, toggle, invoke, update }) {
  const picker = useRef(null)
  const ids = prefs.quick
  function move(from, to) {
    const list = [...ids]
    list.splice(to, 0, ...list.splice(from, 1))
    void update({ quick: list })
  }
  return (
    <>
      <div className="it-gallery">
        {ids.map((id) => {
          const [name, codes] = actions[id]
          return (
            <button
              type="button"
              key={id}
              data-action={id}
              title={codes.map((code) => inputKeyLabel(code, isMac)).join(' + ')}
              onClick={() => invoke(id)}
            >
              {name}
            </button>
          )
        })}
      </div>
      <div className="it-line">
        <span className="it-result">{'与屏幕键盘共用 · ' + ids.length + ' / 8'}</span>
        <button type="button" onClick={toggle}>
          {edit ? '完成' : '编辑'}
        </button>
      </div>
      <div className="it-edit" hidden={!edit}>
        {edit &&
          ids.map((id, i) => {
            const name = actions[id][0]
            return (
              <div className="it-line" key={id}>
                <span>{name}</span>
                <button
                  type="button"
                  className="it-min"
                  disabled={!i}
                  title={'上移' + name}
                  aria-label={'上移' + name}
                  onClick={() => move(i, i - 1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="it-min"
                  disabled={i === ids.length - 1}
                  title={'下移' + name}
                  aria-label={'下移' + name}
                  onClick={() => move(i, i + 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="it-min"
                  title={'移除' + name}
                  aria-label={'移除' + name}
                  onClick={() => update({ quick: ids.filter((item) => item !== id) })}
                >
                  移除
                </button>
              </div>
            )
          })}
        <div className="it-line">
          {ids.length < 8 ? (
            <>
              <select ref={picker} aria-label="可添加的操作">
                {Object.entries(actions)
                  .filter(([id]) => !ids.includes(id))
                  .map(([id, [name]]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
              </select>
              <button type="button" className="it-primary" onClick={() => update({ quick: [...ids, picker.current.value] })}>
                添加
              </button>
            </>
          ) : (
            <span>移除一项后可添加新操作</span>
          )}
          <button type="button" onClick={() => update({ quick: normalizeInput({}, isMac).quick })}>
            恢复默认
          </button>
        </div>
      </div>
    </>
  )
}
