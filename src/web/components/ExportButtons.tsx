const exportDownloads = [
  { href: '/api/export/json', filename: 'workbench.json', label: '导出 JSON' },
  { href: '/api/export/markdown', filename: 'workbench.md', label: '导出 Markdown' },
] as const

export function ExportButtons() {
  return (
    <div className="export-buttons" aria-label="导出工作台">
      {exportDownloads.map((download) => (
        <a
          key={download.href}
          className="secondary-button export-button"
          href={download.href}
          download={download.filename}
        >
          {download.label}
        </a>
      ))}
    </div>
  )
}
