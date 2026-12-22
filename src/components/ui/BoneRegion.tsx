import type { ReactNode } from 'react'
import { Skeleton, type SkeletonProps } from 'boneyard-js/react'
import CapturedBones from '../boneyard/CapturedBones'

export interface BoneRegionProps {
  /** Capture name in `src/bones`. */
  name: string
  /** True while initial data or route module is pending. */
  loading: boolean
  /** When true, existing rendered content stays visible during background refreshes. */
  hasData?: boolean
  /** Single accessible status text announced for this region while loading. */
  statusLabel?: string
  /** Representative populated DOM used by `pnpm run bones:build` when real data is absent. */
  fixture?: ReactNode
  /** Optional fallback when bones have not been generated yet. */
  fallback?: ReactNode
  snapshotConfig?: SkeletonProps['snapshotConfig']
  className?: string
  select?: SkeletonProps['select']
  children?: ReactNode
}

/**
 * Shared Boneyard skeleton boundary.
 * Exposes one accessible `role="status"` announcement per loading region while
 * marking decorative bone overlays `aria-hidden="true"` and preserving existing
 * content during background refreshes.
 */
export function BoneRegion({
  name,
  loading,
  hasData = false,
  statusLabel = 'Loading content…',
  fixture,
  fallback,
  snapshotConfig,
  className,
  select = 'viewport',
  children,
}: BoneRegionProps) {
  const showSkeleton = loading && !hasData
  if ((window as Window & { __BONEYARD_BUILD?: boolean }).__BONEYARD_BUILD) {
    return (
      <div className={className}>
        <Skeleton
          name={name}
          loading={false}
          fixture={fixture}
          snapshotConfig={{
            ...snapshotConfig,
            excludeSelectors: ['.sr-only', ...(snapshotConfig?.excludeSelectors ?? [])],
          }}
        >
          {children}
        </Skeleton>
      </div>
    )
  }

  return (
    <div className={className}>
      <div role="status" aria-live="polite" className="sr-only">
        {showSkeleton ? statusLabel : ''}
      </div>
      <div className="relative" data-boneyard={name} aria-busy={showSkeleton || undefined}>
        <div data-boneyard-content="" hidden={showSkeleton}>{children}</div>
        {showSkeleton && <CapturedBones name={name} select={select} fallback={fallback} />}
      </div>
    </div>
  )
}

export default BoneRegion
