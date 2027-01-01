import { getState, randomId, updateCoordinated } from './store'
import { AuthFlowError } from './types'

// Short simulated latency; also applies the one-shot network failure switch.
export async function respond<T>(
  fn: (operationId: string) => Promise<T> | T,
  ms = 450 + Math.random() * 350,
): Promise<T> {
  await new Promise((r) => setTimeout(r, ms))
  if (getState().failNextRequest) {
    await updateCoordinated((d) => void (d.failNextRequest = false))
    throw new AuthFlowError('NETWORK_ERROR')
  }
  return await fn(randomId('op'))
}

