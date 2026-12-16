import { useEffect, useState } from "react"
import { Camera, Plus, X } from "lucide-react"

function PhotoThumbnail({
  file,
  onRemove,
  disabled,
  onView,
}: {
  file: File
  onRemove: () => void
  disabled?: boolean
  onView?: () => void
}) {
  const [url, setUrl] = useState("")
  useEffect(() => {
    const nextUrl = URL.createObjectURL(file)
    setUrl(nextUrl)
    return () => URL.revokeObjectURL(nextUrl)
  }, [file])
  return (
    <div className="proof-thumbnail">
      {url &&
        (onView ? (
          <button
            type="button"
            className="proof-thumbnail-open"
            aria-label={`View ${file.name}`}
            onClick={onView}
          >
            <img src={url} alt="" />
          </button>
        ) : (
          <img src={url} alt={file.name} />
        ))}
      <button
        type="button"
        className="proof-thumbnail-remove"
        aria-label={`Remove ${file.name}`}
        disabled={disabled}
        onClick={onRemove}
      >
        <X size={13} />
      </button>
    </div>
  )
}

export function ProofUpload({
  id,
  title,
  files,
  onChange,
  disabled = false,
  maxFiles = 5,
  accept = "image/*",
  optionalLabel,
  counter,
  addLabel = "Add photos",
  disabledLabel,
  hint = "Choose at least 1 and no more than 5 images.",
  onView,
  className = "",
  onFilesSelected,
  compact = false,
  dynamicCounter = false,
}: {
  id: string
  title: string
  files: File[]
  onChange: (files: File[]) => void
  disabled?: boolean
  maxFiles?: number
  accept?: string
  optionalLabel?: string
  counter?: string
  addLabel?: string
  disabledLabel?: string
  hint?: string
  onView?: (index: number) => void
  className?: string
  onFilesSelected?: (files: File[]) => void
  compact?: boolean
  dynamicCounter?: boolean
}) {
  const [error, setError] = useState("")
  const atLimit = files.length >= maxFiles
  const handleSelection = (selected: File[]) => {
    if (onFilesSelected) {
      onFilesSelected(selected)
      return
    }
    if (selected.some((file) => !file.type.startsWith("image/"))) {
      setError("Choose image files only.")
      return
    }
    if (selected.some((file) => file.size > 8 * 1024 * 1024)) {
      setError("Only images up to 8 MB.")
      return
    }
    if (selected.length + files.length > maxFiles) {
      setError(`You can add up to ${maxFiles} photos.`)
      return
    }
    onChange([...files, ...selected])
    setError("")
  }
  const thumbnails = files.map((file, index) => (
    <PhotoThumbnail
      key={`${file.name}-${file.lastModified}-${index}`}
      file={file}
      disabled={disabled}
      onRemove={() => {
        onChange(files.filter((_, fileIndex) => fileIndex !== index))
        setError("")
      }}
      onView={onView ? () => onView(index) : undefined}
    />
  ))
  return (
    <div className={`proof-upload ${className}`}>
      <div className="proof-heading">
        <div className="proof-heading-label">
          <label htmlFor={id}>{title}</label>
          {optionalLabel && <span>{optionalLabel}</span>}
        </div>
        <span>
          {dynamicCounter
            ? `${files.length} of ${maxFiles}`
            : (counter ??
              (maxFiles === 5
                ? "1–5 images required"
                : `${maxFiles} images required`))}
        </span>
      </div>
      {dynamicCounter && files.length === 0 && (
        <p className="proof-requirement">
          {maxFiles === 5
            ? "1–5 images required"
            : `1–${maxFiles} images required`}
        </p>
      )}
      <input
        className="proof-input"
        id={id}
        type="file"
        accept={accept}
        multiple
        disabled={disabled || atLimit}
        onChange={(event) => {
          handleSelection(Array.from(event.target.files ?? []))
          event.target.value = ""
        }}
      />
      {compact ? (
        files.length === 0 ? (
          <label
            className={`proof-drop ${disabled ? "disabled" : ""}`}
            htmlFor={id}
            aria-disabled={disabled}
          >
            <Camera size={16} />
            <span>{addLabel}</span>
          </label>
        ) : (
          <div className="proof-photos">
            {thumbnails}
            {!atLimit && (
              <label
                className="proof-add-tile"
                htmlFor={id}
                aria-label={addLabel}
                aria-disabled={disabled}
              >
                <Plus size={16} aria-hidden="true" />
              </label>
            )}
          </div>
        )
      ) : (
        <>
          <label
            className={`proof-drop ${disabled || atLimit ? "disabled" : ""}`}
            htmlFor={id}
            aria-disabled={disabled || atLimit}
          >
            <Camera size={20} />
            <span>{atLimit && disabledLabel ? disabledLabel : addLabel}</span>
          </label>
          {files.length > 0 && (
            <div className="proof-photos">
              {thumbnails}
              {!counter && (
                <span className="proof-count">
                  {files.length} of {maxFiles}
                </span>
              )}
            </div>
          )}
        </>
      )}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      {hint && <p className="proof-hint">{hint}</p>}
    </div>
  )
}
