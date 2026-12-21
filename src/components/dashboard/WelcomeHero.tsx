import { useEffect, useState } from 'react'
import { Cloud, Moon, Sun } from 'lucide-react'
import { currentAccount } from '../../auth/session'
import { subscribe as subscribeAuth } from '../../auth/store'
import { Card } from '../ui/ui'

const defaultGreeting = (h: number) =>
  h < 5
    ? 'Time to reflect'
    : h < 12
      ? 'Good morning'
      : h < 18
        ? 'Good afternoon'
        : 'Nice to see you'

export function Hero({
  name,
  subtitle = 'Ready to make today productive! 🚀',
  getGreeting = defaultGreeting,
  mobileCompact = false,
}: {
  name?: string
  subtitle?: string
  getGreeting?: (hour: number) => string
  mobileCompact?: boolean
}) {
  const [t, setT] = useState(new Date())
  const [authFirstName, setAuthFirstName] = useState(() => currentAccount()?.firstName?.trim() || '')
  useEffect(() => {
    const id = setInterval(() => setT(new Date()), 1000)
    return () => clearInterval(id)
  }, [])
  useEffect(() => {
    setAuthFirstName(currentAccount()?.firstName?.trim() || '')
    return subscribeAuth(() => {
      setAuthFirstName(currentAccount()?.firstName?.trim() || '')
    })
  }, [])
  const resolvedName = name?.trim() || authFirstName || 'User'
  const h = t.getHours()
  const time = `${String(h % 12 || 12).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`
  const date = t.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  })
  const night = h < 6 || h >= 18
  const weatherIcon = (
    <span aria-hidden="true" className={mobileCompact ? 'relative size-10 shrink-0' : 'relative size-12'}>
      {night ? (
        <Moon size={mobileCompact ? 18 : 22} className="absolute left-0 top-0 text-[#3b82f6]" fill="currentColor" />
      ) : (
        <Sun size={mobileCompact ? 18 : 22} className="absolute left-0 top-0 text-amber-400" fill="currentColor" />
      )}
      <Cloud size={mobileCompact ? 30 : 36} className="absolute bottom-0 right-0 text-slate-300 dark:text-white" fill="white" />
    </span>
  )
  if (mobileCompact) {
    const shortDate = t.toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    })
    return (
      <Card className="dashboard-welcome relative overflow-hidden px-4 py-4">
        <div className="min-w-0">
          <h2 className="text-[1.6625rem] font-bold leading-9 tracking-tight text-foreground">
            {getGreeting(h)}, {resolvedName}
          </h2>
          <p className="mt-0.5 text-[0.83125rem] text-muted-foreground">{subtitle}</p>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <p className="flex items-baseline gap-1.5 text-[2.375rem] font-semibold leading-none tabular-nums text-foreground">
            {time}{' '}
            <span className="text-[0.83125rem] font-medium text-muted-foreground">
              {h < 12 ? 'AM' : 'PM'}
            </span>
          </p>
          <div className="flex items-center gap-2.5">
            {weatherIcon}
            <div className="min-w-0 text-left">
              <p className="text-[1.1875rem] font-semibold leading-tight text-foreground">26°C</p>
              <p className="text-[0.83125rem] text-muted-foreground">Partly cloudy</p>
            </div>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-foreground/10 pt-2 text-[0.83125rem]">
          <span className="font-semibold text-foreground">Quezon City</span>
          <span className="text-muted-foreground">{shortDate}</span>
        </div>
      </Card>
    )
  }
  return (
    <Card className="dashboard-welcome relative flex min-h-[210px] items-center overflow-hidden px-8 py-7">
      <div className="relative flex w-full flex-wrap items-center justify-between gap-6">
        <div>
          <h2 className="text-[28px] font-bold leading-9 text-foreground">
            {getGreeting(h)}, {resolvedName}
          </h2>
          <p className="text-[14px] text-muted-foreground">{subtitle}</p>
          <p className="mt-5 flex items-baseline gap-2 text-[48px] font-bold leading-none tabular-nums text-foreground">
            {time}{' '}
            <span className="text-[20px] font-medium text-muted-foreground">
              {h < 12 ? 'AM' : 'PM'}
            </span>
          </p>
        </div>
        <div className="text-right">
          <div className="flex items-center justify-end gap-3">
            {weatherIcon}
            <span className="text-[44px] font-bold leading-none text-foreground">26°C</span>
          </div>
          <p className="mt-2 text-[14px] text-muted-foreground">Partly Cloudy</p>
          <p className="mt-1 text-[14px] font-semibold text-muted-foreground">Quezon City</p>
          <p className="mt-0.5 text-[14px] text-muted-foreground">{date}</p>
        </div>
      </div>
    </Card>
  )
}
