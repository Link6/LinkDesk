import { useDesktop } from '../../hooks/useDesktop.js'
import { statusOf } from '../devices/labels.js'

export function Session({ session, index, readings, notice }) {
  const { ariaKey, primaryKey, focusSession } = useDesktop()
  const status = statusOf(session)
  const report = readings.report(session)
  const label = report.level === 'stale' ? '已过期' : report.latest
  const title =
    [session.name, session.host, status, session.detail, index < 9 ? primaryKey + '+' + (index + 1) : '']
      .filter(Boolean)
      .join(' · ') +
    '\n' +
    report.summary
  return (
    <button
      className="session"
      data-id={session.id}
      data-status={session.status}
      title={title}
      aria-keyshortcuts={index < 9 ? ariaKey + '+' + (index + 1) : undefined}
      onClick={() => focusSession(session.id, notice)}
    >
      <i className="dot" />
      <span className="identity">
        <strong>{session.name}</strong>
        <small>
          <span className="session-status">{status}</span>
          <span className="session-ping" data-level={report.level}>
            {(session.ping?.backup ? '备用' : '主线') + ' TCP ' + label}
          </span>
        </small>
      </span>
      <svg className="icon">
        <use href="#enter" />
      </svg>
    </button>
  )
}
