import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { runIdentityMigrationCoordinated } from './auth/dataMigration'
import { reconcilePendingStockRollbackCoordinated } from './operations/store-acquisitions'
import { reconcilePendingVendorTransactionsCoordinated } from './operations/store-vendors'
import {
  reconcileDurablePendingOperationsCoordinated,
  reconcilePendingOperationsAuditsCoordinated,
} from './operations/store-core'
import { reconcilePendingCrewDisposalsCoordinated } from './features/warehouse/modules/crewPlanDraftStorage'
import { NotificationProvider } from './components/ui/Notifications'
import SignInBanner from './components/layout/SignInBanner'
import './index.css'

let startupInitPromise: Promise<void> | null = null

function initializeStartupStorage(): Promise<void> {
  if (!startupInitPromise) {
    startupInitPromise = (async () => {
      try {
        await runIdentityMigrationCoordinated()
      } catch {
        // Ignore non-fatal migration errors so app can still mount
      }
      try {
        await reconcilePendingStockRollbackCoordinated()
      } catch {
        // Preserve pending recovery if storage is unavailable
      }
      try {
        await reconcilePendingVendorTransactionsCoordinated()
      } catch {
        // Preserve pending vendor recovery if storage is unavailable
      }
      try {
        await reconcilePendingOperationsAuditsCoordinated()
      } catch {
        // Preserve pending audit recovery if storage is unavailable
      }
      try {
        await reconcilePendingCrewDisposalsCoordinated()
      } catch {
        // Preserve pending crew disposal recovery if storage is unavailable
      }
      try {
        await reconcileDurablePendingOperationsCoordinated()
      } catch {
        // Preserve durable pending ops if storage is unavailable
      }
    })()
  }
  return startupInitPromise
}

void initializeStartupStorage().finally(() => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <NotificationProvider>
        <App />
        <SignInBanner />
      </NotificationProvider>
    </React.StrictMode>,
  )
})
