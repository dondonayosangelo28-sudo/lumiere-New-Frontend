import { useState, type ChangeEvent } from 'react'
import { Camera, ImageOff, Maximize2, Plus, Upload, X } from 'lucide-react'
import { Button, Input } from '../../components/ui/ui'
import Modal from '../../components/overlay/Modal'
import { compressImageToDataUrl, SAMPLE_PROOF_PHOTOS } from './ground-crew-model'

export type ReferencePhotoItem = {
  id: string
  url: string
  label: string
}

export function ReferencePhotos({
  photos,
  emptyLabel = 'No reference images attached to this item.',
}: {
  photos: ReferencePhotoItem[]
  emptyLabel?: string
}) {
  const [active, setActive] = useState<ReferencePhotoItem | null>(null)

  if (photos.length === 0) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-dashed border-line px-4 py-5 text-xs text-muted-foreground">
        <ImageOff size={15} className="shrink-0" aria-hidden />
        <span>{emptyLabel}</span>
      </div>
    )
  }

  return (
    <>
      <div className="gc-photo-grid">
        {photos.map((photo) => (
          <button
            key={photo.id}
            type="button"
            onClick={() => setActive(photo)}
            className="gc-photo-tile group text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg"
          >
            <img src={photo.url} alt={photo.label} />
            <span className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-1 bg-black/60 px-2 py-1 text-[11px] font-medium text-white backdrop-blur-xs">
              <span className="truncate">{photo.label}</span>
              <Maximize2 size={11} className="shrink-0 opacity-80 group-hover:opacity-100" aria-hidden />
            </span>
          </button>
        ))}
      </div>

      <Modal open={Boolean(active)} onClose={() => setActive(null)} title={active?.label || 'Reference photo'} panelClassName="max-w-2xl">
        {active && (
          <div className="space-y-3">
            <div className="overflow-hidden rounded-xl border border-line bg-elev">
              <img src={active.url} alt={active.label} className="max-h-[65dvh] w-full object-contain" />
            </div>
            <div className="flex justify-end">
              <Button type="button" variant="outline" onClick={() => setActive(null)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </>
  )
}

export function ProofUploadField({
  label = 'Photo evidence',
  value,
  onChange,
  disabled = false,
  placeholder = 'Paste photo URL, choose a sample, or upload an image…',
  allowClear = false,
}: {
  label?: string
  value: string
  onChange: (nextUrl: string) => void
  disabled?: boolean
  placeholder?: string
  allowClear?: boolean
}) {
  const [busy, setBusy] = useState(false)

  const handleFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setBusy(true)
    try {
      const dataUrl = await compressImageToDataUrl(file)
      onChange(dataUrl)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        {allowClear && value && !disabled && (
          <button
            type="button"
            onClick={() => onChange('')}
            className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
          >
            <X size={11} aria-hidden /> Clear
          </button>
        )}
      </div>

      {value && (
        <div className="flex items-center gap-3 rounded-lg border border-line bg-elev/40 p-2">
          <img
            src={value}
            alt="Selected evidence preview"
            className="size-12 shrink-0 rounded-md border border-line object-cover bg-elev"
          />
          <div className="min-w-0 flex-1 text-xs">
            <p className="font-medium text-foreground">Photo ready</p>
            <p className="truncate text-muted-foreground">
              {value.startsWith('data:') ? 'Uploaded image attachment' : value}
            </p>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label={label}
          value={value}
          disabled={disabled || busy}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="min-w-[200px] flex-1"
        />
        <label
          className={`inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-panel px-3 text-xs font-medium text-foreground transition-colors hover:bg-elev ${disabled || busy ? 'pointer-events-none opacity-50' : ''}`}
        >
          <Upload size={14} aria-hidden />
          <span>{busy ? 'Loading…' : 'Upload'}</span>
          <input
            type="file"
            accept="image/*"
            disabled={disabled || busy}
            onChange={handleFile}
            className="sr-only"
          />
        </label>
      </div>

      {!disabled && (
        <div className="flex flex-wrap gap-1.5">
          {SAMPLE_PROOF_PHOTOS.map((sample) => (
            <button
              key={sample.url}
              type="button"
              onClick={() => onChange(sample.url)}
              className="inline-flex items-center gap-1 rounded-full border border-line bg-elev/50 px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:border-fg/30 hover:text-foreground"
            >
              {value === sample.url ? <Camera size={11} aria-hidden /> : <Plus size={11} aria-hidden />}
              <span>{sample.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
