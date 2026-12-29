import { parseCredential, protectedVault } from './credentials.mjs'
import { applyDelivery, connectionSchema, emptyLedger } from './notification.mjs'
import { recordActivity } from './estimate.mjs'
import { restore, save, forget, secretKey } from './store.mjs'
import { subscribe, subscriberError } from './subscriber.mjs'
import { presentBudget } from './view.mjs'

const provider = 'gemini'
const unavailable =
  'Cannot publish to Usage. Check that Orca supports plugin budgets and that no other Gemini publisher is active.'
const storageError = 'Cannot read or save budget data. Check private storage and retry.'
const secretError = 'Unlock OS-protected storage or import the subscriber credential again.'
const invalidMessage =
  'Ignored an invalid or unrelated report. Check the budget ID, billing account and monthly USD scope.'
const sourceChanged =
  'The authentication source changed. Review the account before enabling activity estimates again.'
const activityError = 'Activity estimates are unavailable. Check plugin permissions and storage.'
const json = (value) => JSON.parse(JSON.stringify(value))

function sameBudget(a, b) {
  return (
    a && ['project', 'subscription', 'billingAccount', 'budgetId'].every((key) => a[key] === b[key])
  )
}

export class BudgetService {
  state = null
  enabled = false
  tracking = false
  connected = false
  cursor = 0
  delay = 3000
  closed = false
  queue = Promise.resolve()

  constructor(orca, createSubscriber) {
    this.orca = orca
    this.createSubscriber = createSubscriber
  }

  // Only short state transitions enter this queue. A long pull never blocks a pause.
  serial(operation) {
    const result = this.queue.then(() => {
      if (!this.closed) return operation()
    })
    this.queue = result.catch(() => {})
    return result
  }

  start() {
    this.listener = this.orca.settings.onDidChange(() => {
      void this.serial(() => this.reconcile()).catch(() => this.warn(storageError))
    })
    this.handler = this.orca.panels.handle('budget', (input, { signal }) =>
      this.serial(async () => {
        if (signal.aborted) return
        try {
          const error = await this.manage(input, signal)
          return json({ ...this.snapshot(), actionError: error })
        } catch {
          return { ...this.snapshot(), actionError: storageError }
        }
      })
    )
    return this.serial(() => this.load())
  }

  async load() {
    this.stop()
    this.warning = undefined
    this.state = null
    this.error = undefined
    this.damaged = false
    try {
      this.state = await restore(this.orca.storage)
      await this.reconcile(true)
    } catch {
      this.stop()
      if (this.tracking) await this.publish({ status: 'off' })
      this.damaged = true
      this.error = storageError
      this.enabled = false
      this.tracking = false
      await this.refresh()
    }
  }

  snapshot() {
    const connection = this.state?.connection
    const view = presentBudget(
      { enabled: this.enabled, connection: { trackActivity: this.tracking } },
      this.state?.ledger ?? emptyLedger(),
      this.connected,
      this.error,
      Date.now()
    )
    return json({
      connection,
      enabled: this.enabled,
      tracking: this.tracking,
      view,
      warning: this.warning,
      damaged: this.damaged
    })
  }

  warn(message) {
    this.warning = message
    if (!this.closed) this.orca.panels.post('budget.changed', this.snapshot())
  }

  async publish(view) {
    try {
      const result = await this.orca.host.call('usage.publishBudget', json({ provider, ...view }))
      return result.ok === true
    } catch {
      return false
    }
  }

  async refresh() {
    if (this.closed) return
    const next = this.snapshot()
    if (!(await this.publish(next.view))) {
      this.warn(unavailable)
      this.published = false
    } else {
      this.published = this.enabled
      if (this.warning === unavailable) this.warning = undefined
      this.orca.panels.post('budget.changed', this.snapshot())
    }
    this.schedule()
  }

  schedule() {
    if (this.timer || this.closed || (!this.enabled && this.warning !== unavailable)) return
    this.timer = setTimeout(
      () => {
        this.timer = undefined
        void this.serial(async () => {
          await this.refresh()
          await this.poll()
        }).catch(() => this.warn(storageError))
      },
      this.tracking ? 15000 : 45000
    )
  }

  async reconcile(restart = false) {
    if (this.damaged) return
    const settings = await this.orca.settings.get()
    const enabled = Boolean(this.state && settings.enabled !== false)
    if (!settings.trackActivity) this.blocked = false
    const tracking = enabled && settings.trackActivity === true && !this.blocked
    const reset = restart || this.enabled !== enabled
    if (!reset && tracking === this.tracking) return
    clearTimeout(this.timer)
    this.timer = undefined
    if (reset) {
      this.stop()
      this.error = undefined
      this.delay = 3000
    }
    this.enabled = enabled
    if (this.tracking && !tracking) {
      if (enabled) await this.publish({ status: 'off' })
      this.cursor = 0
    }
    if (!settings.trackActivity) this.revision = undefined
    if (tracking && !this.tracking) this.warning = undefined
    this.tracking = tracking
    if (enabled && reset) this.launch()
    await this.refresh()
    if (tracking) await this.poll()
  }

  async poll() {
    if (!this.published || !this.tracking || this.closed) return
    try {
      const page = await this.orca.host.call('usage.readActivity', { provider, after: this.cursor })
      if (this.closed) return
      if (this.revision !== undefined && this.revision !== page.revision) {
        // Clear the host's short-lived subscription before displaying the non-tracking view.
        this.tracking = false
        this.blocked = true
        this.cursor = 0
        this.revision = undefined
        await this.publish({ status: 'off' })
        this.warning = sourceChanged
        try {
          await this.orca.settings.set('trackActivity', false)
          this.blocked = false
        } catch {
          this.warning += ' Could not save this change. Turn estimates off in Settings.'
        }
        try {
          this.state = await save(this.orca.storage, {
            ...this.state,
            ledger: { ...this.state.ledger, activity: [] }
          })
        } catch {
          this.warning += ' Could not clear the saved estimates. Disconnect to clear them.'
        }
        await this.refresh()
        return
      }
      this.revision = page.revision
      const ledger = recordActivity(this.state.ledger, page.events, Date.now())
      if (ledger !== this.state.ledger) {
        this.state = await save(this.orca.storage, { ...this.state, ledger })
        await this.refresh()
      }
      this.cursor = page.cursor
      if (this.warning === activityError) this.warn(undefined)
    } catch {
      this.warn(activityError)
    }
  }

  async manage(input, signal) {
    switch (input?.action) {
      case 'get':
        return
      case 'connect':
        return this.connect(input, signal)
      case 'retry':
        await this.load()
        return
      case 'enable':
      case 'disable':
        if (!this.state) return
        await this.orca.settings.set('enabled', input.action === 'enable')
        await this.reconcile()
        return
      case 'track':
        if (!this.enabled || typeof input.value !== 'boolean') return
        await this.orca.settings.set('trackActivity', input.value)
        await this.reconcile()
        return
      case 'disconnect':
        this.stop()
        clearTimeout(this.timer)
        this.timer = undefined
        this.enabled = this.tracking = false
        this.cursor = 0
        this.revision = undefined
        this.warning = this.error = undefined
        try {
          await this.orca.settings.set('enabled', false)
          await forget(this.orca)
          await this.orca.settings.set('trackActivity', false)
          this.state = null
          this.damaged = false
        } catch {
          this.error =
            'Could not finish removing the connection. Check storage and disconnect again.'
          this.damaged = true
        }
        await this.refresh()
        return
      default:
        return 'Unknown budget action.'
    }
  }

  async connect(input, signal) {
    if (this.damaged) return storageError
    const config = connectionSchema.safeParse({ ...input.connection, trackActivity: false })
    if (!config.success)
      return 'Check the project ID, subscription path, billing account and budget ID.'
    const credential = parseCredential(input.credential)
    if (!credential) return 'Choose an impersonated ADC or subscriber service account JSON file.'
    const previous = this.state
    const same = sameBudget(previous?.connection, config.data)
    const next = {
      ...previous,
      version: 1,
      connection: config.data,
      ledger: same ? previous.ledger : emptyLedger()
    }
    // Stage replacement credentials separately until the pointer and matching ledger commit together.
    if (previous && !previous.slot) next.slot = 1
    else delete next.slot
    const key = secretKey(next)
    try {
      const vault = await protectedVault(this.orca)
      signal.throwIfAborted()
      await vault.set(key, JSON.stringify(credential))
    } catch {
      return secretError
    }
    try {
      signal.throwIfAborted()
      if (!same) await this.orca.settings.set('trackActivity', false)
      this.state = await save(this.orca.storage, next)
    } catch {
      await this.orca.secrets.delete(key).catch(() => {})
      return storageError
    }
    this.stop()
    this.warning = undefined
    if (previous)
      await this.orca.secrets
        .delete(secretKey(previous))
        .catch(() =>
          this.warn(
            'Could not remove the previous credential. Disconnect to clear both credentials.'
          )
        )
    try {
      await this.orca.settings.set('enabled', true)
    } finally {
      await this.reconcile(true)
    }
  }

  stop() {
    clearTimeout(this.retry)
    this.controller?.abort()
    this.connected = false
  }

  launch() {
    if (!this.enabled || this.closed || (this.controller && !this.controller.signal.aborted)) return
    this.controller = new AbortController()
    void this.listen(this.controller.signal).catch(() => this.warn(storageError))
  }

  async listen(signal) {
    const state = this.state
    const { subscription } = state.connection
    let api
    let credential
    try {
      const vault = await protectedVault(this.orca)
      signal.throwIfAborted()
      credential = parseCredential(await vault.get(secretKey(state)))
      if (!credential) throw new Error('Missing credential')
      signal.throwIfAborted()
      api = await this.createSubscriber(subscription, credential, signal)
      signal.throwIfAborted()
      await subscribe(
        api,
        subscription,
        signal,
        () =>
          this.serial(async () => {
            if (signal.aborted) return
            this.connected = true
            this.error = undefined
            await this.refresh()
          }),
        (batch) => this.serial(() => this.receive(batch, signal))
      )
    } catch (error) {
      if (signal.aborted) return
      await this.serial(async () => {
        if (signal.aborted) return
        this.stop()
        this.error = credential ? subscriberError(error) : secretError
        this.retry = setTimeout(
          () => void this.serial(() => this.launch()),
          Math.round(this.delay * (0.8 + Math.random() * 0.2))
        )
        this.delay = Math.min(300000, this.delay * 2)
        await this.refresh()
      })
    } finally {
      await api?.close().catch(() => {})
    }
  }

  async receive(batch, signal) {
    if (signal.aborted) return
    let ledger = this.state.ledger
    let invalid = false
    for (const delivery of batch) {
      const next = delivery && applyDelivery(ledger, this.state.connection, delivery)
      if (next) ledger = next
      else invalid = true
    }
    if (ledger !== this.state.ledger) {
      try {
        this.state = await save(this.orca.storage, { ...this.state, ledger })
      } catch {
        throw Object.assign(new Error('Cannot save'), { code: 'storage' })
      }
    }
    this.error = invalid ? invalidMessage : undefined
    this.delay = 3000
    await this.refresh()
  }

  async close() {
    this.closed = true
    this.stop()
    clearTimeout(this.timer)
    this.listener.dispose()
    this.handler.dispose()
    await this.queue
  }
}
