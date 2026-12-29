import { BudgetService } from './service.mjs'

let service

export default function activate(orca) {
  service = new BudgetService(orca, async (...args) => {
    const { createSubscriber } = await import('./sdk.mjs')
    return createSubscriber(...args)
  })
  return service.start()
}

export async function deactivate() {
  await service?.close()
  service = undefined
}
