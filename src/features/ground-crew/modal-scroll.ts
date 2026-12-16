let activeModalLocks = 0
let previousBodyOverflow = ""
let previousDocumentOverflow = ""

export function lockModalScroll() {
  const body = document.body
  const documentElement = document.documentElement

  if (activeModalLocks === 0) {
    previousBodyOverflow = body.style.overflow
    previousDocumentOverflow = documentElement.style.overflow
    body.style.overflow = "hidden"
    documentElement.style.overflow = "hidden"
  }

  activeModalLocks += 1
  let released = false

  return () => {
    if (released) return
    released = true
    activeModalLocks -= 1

    if (activeModalLocks === 0) {
      body.style.overflow = previousBodyOverflow
      documentElement.style.overflow = previousDocumentOverflow
    }
  }
}
