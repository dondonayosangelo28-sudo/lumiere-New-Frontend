import { useState } from 'react'
import { Menu } from '@base-ui/react/menu'
import { Download, FileSpreadsheet, FileText } from 'lucide-react'
import { useCloseOnOverlay, useOverlayContainer } from '../overlay/OverlayLayer'
import { cx } from './ui'

/** Shared Export dropdown trigger and PDF/CSV menu matching the Lumière Export menu pattern. */
export default function ExportMenu({
  onExportPdf,
  onExportCsv,
  disabled = false,
  compact = false,
  label = 'Export',
}: {
  onExportPdf: () => void
  onExportCsv: () => void
  disabled?: boolean
  compact?: boolean
  label?: string
}) {
  const container = useOverlayContainer()
  const [open, setOpen] = useState(false)
  useCloseOnOverlay(() => setOpen(false))

  return (
    <Menu.Root open={open} onOpenChange={setOpen} modal={false}>
      <Menu.Trigger
        disabled={disabled}
        className={cx(
          'inline-flex items-center justify-center gap-2 rounded-full bg-invert font-semibold text-invert-fg transition-colors hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50',
          compact ? 'h-8 px-3 text-xs' : 'h-9 px-4 text-[13px]',
        )}
      >
        <Download size={compact ? 13 : 15} className="shrink-0" aria-hidden />
        <span>{label}</span>
      </Menu.Trigger>

      <Menu.Portal container={container}>
        <Menu.Positioner
          sideOffset={8}
          align="end"
          collisionPadding={8}
          className="pointer-events-auto z-[100] max-w-[calc(100vw-16px)]"
        >
          <Menu.Popup className="w-52 overflow-hidden rounded-2xl border border-border bg-card text-foreground shadow-2xl outline-none animate-pop">
            <Menu.Item
              onClick={onExportPdf}
              className="flex w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left outline-none transition-colors hover:bg-elev data-highlighted:bg-elev focus-visible:bg-elev"
            >
              <FileText size={18} className="shrink-0 text-emerald-500 dark:text-emerald-400" aria-hidden />
              <span>
                <span className="block text-[14px] font-semibold">Export as PDF</span>
                <span className="block text-[12px] text-muted-foreground">Download PDF</span>
              </span>
            </Menu.Item>
            <Menu.Item
              onClick={onExportCsv}
              className="flex w-full cursor-pointer items-center gap-3 border-t border-border px-4 py-2.5 text-left outline-none transition-colors hover:bg-elev data-highlighted:bg-elev focus-visible:bg-elev"
            >
              <FileSpreadsheet size={18} className="shrink-0 text-blue-500 dark:text-blue-400" aria-hidden />
              <span>
                <span className="block text-[14px] font-semibold">Export as CSV</span>
                <span className="block text-[12px] text-muted-foreground">Download CSV</span>
              </span>
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}
