import { useEffect, useState } from 'react'

const THEME_STORAGE_KEY = 'lumiere.theme'

function readStoredTheme(initialDark: boolean): boolean {
  if (typeof window === 'undefined') return initialDark
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY)
    if (stored === 'dark') return true
    if (stored === 'light') return false
  } catch {
    // ignore storage access errors
  }
  return initialDark
}

export function useTheme(initialDark = true) {
  const [dark, setDark] = useState(() => readStoredTheme(initialDark))

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    if (meta) meta.content = dark ? '#0b0b0b' : '#f9fafb'
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, dark ? 'dark' : 'light')
    } catch {
      // ignore storage quota errors
    }
  }, [dark])

  return [dark, setDark] as const
}

