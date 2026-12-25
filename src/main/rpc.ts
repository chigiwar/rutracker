import { join } from 'node:path'
import { type UtilityProcess, utilityProcess } from 'electron'

// Calls from main to a utility process: `serve` is the child's side, `Background` is main's.

type Methods = Record<string, (...args: any[]) => unknown>
type Request = { id: number; method: string; args: unknown[] }
type Message = { id: number; value: unknown } | { id: number; failed: true } | { event: unknown }

/** Answers main's calls in this utility process. */
export function serve(methods: Methods): void {
  process.parentPort.on('message', async ({ data }: { data: Request }) => {
    const { id, method, args } = data
    try {
      send({ id, value: await methods[method](...args) })
    } catch (e) {
      console.error(`${method} failed:`, e)
      send({ id, failed: true })
    }
  })
}

const send = (message: Message) => process.parentPort.postMessage(message)

/** Sends main something that is not an answer. */
export const sendEvent = (event: unknown) => send({ event })

/** A utility process, started by the first call, and again by the next one after it has exited. */
export class Background<M extends Methods> {
  private child: UtilityProcess | undefined
  private calls = new Map<number, PromiseWithResolvers<unknown>>()
  private lastId = 0
  private entry: string
  private args: string[]
  private onEvent: (event: unknown) => void
  private onExit: () => void

  /** `entry` is the name of a file next to the main bundle. */
  constructor(entry: string, args: string[] = [], onEvent: (event: unknown) => void = () => {}, onExit: () => void = () => {}) {
    this.entry = entry
    this.args = args
    this.onEvent = onEvent
    this.onExit = onExit
  }

  get isRunning(): boolean {
    return this.child !== undefined
  }

  /** Rejects if the method throws or the process exits first. */
  call<K extends keyof M & string>(method: K, ...args: Parameters<M[K]>): Promise<Awaited<ReturnType<M[K]>>> {
    this.child ??= this.start()
    const id = ++this.lastId
    const answer = Promise.withResolvers<unknown>()
    this.calls.set(id, answer)
    this.child.postMessage({ id, method, args } satisfies Request)
    return answer.promise as Promise<Awaited<ReturnType<M[K]>>>
  }

  kill(): void {
    this.child?.kill()
  }

  private start(): UtilityProcess {
    const child = utilityProcess.fork(join(__dirname, `${this.entry}.js`), this.args, { serviceName: this.entry })
    child.on('message', (message: Message) => {
      if ('event' in message) return this.onEvent(message.event)
      const answer = this.calls.get(message.id)
      this.calls.delete(message.id)
      if ('failed' in message) answer?.reject(new Error(`A call to ${this.entry} failed`))
      else answer?.resolve(message.value)
    })
    // A fatal V8 error; `exit` follows. Without a listener it would be thrown here in main.
    child.on('error', (type, location) => console.error(`${this.entry}: ${type} at ${location}`))
    child.on('exit', (code) => {
      this.child = undefined
      const unanswered = [...this.calls.values()]
      this.calls.clear()
      for (const answer of unanswered) answer.reject(new Error(`${this.entry} exited with code ${code}`))
      this.onExit()
    })
    return child
  }
}
