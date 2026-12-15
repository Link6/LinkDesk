export function PingButton({ device, readings, hidden = false }) {
  const report = readings.report(device)
  const title = report.summary + (report.checking ? '' : '\n点击检测 ' + device.name)
  return (
    <button
      className="ping-button"
      hidden={hidden}
      data-id={device.id}
      data-level={report.level}
      aria-busy={report.checking}
      aria-disabled={report.checking}
      title={title}
      aria-label={title.replaceAll('\n', '，')}
      onClick={() => !report.checking && readings.measure(device.id)}
    >
      <svg className="icon">
        <use href="#pulse" />
      </svg>
      <span>{report.level === 'idle' ? '测延迟' : report.latest}</span>
    </button>
  )
}
