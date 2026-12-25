import type { WebMCP } from '@w3c/webmcp-polyfill'

interface Registration {
  execute: WebMCP.ToolExecuteCallback
}

class InsecureModelContext extends EventTarget {
  #registrations = new Map<WebMCP.Tool, Registration>()
  #ontoolchange: WebMCP.ModelContext['ontoolchange'] = null

  get ontoolchange() {
    return this.#ontoolchange
  }

  set ontoolchange(handler) {
    this.#ontoolchange = handler
  }

  waitForToolsUntil(promise: Promise<unknown>) {
    void promise.catch(() => {})
  }

  #changed() {
    const event = new Event('toolchange')
    this.dispatchEvent(event)
    if (typeof this.#ontoolchange === 'function') {
      this.#ontoolchange.call(this as unknown as WebMCP.ModelContext, event)
    }
  }

  async registerTool(tool: WebMCP.ModelContextTool, options: WebMCP.ModelContextRegisterToolOptions = {}): Promise<void> {
    if (typeof tool.name !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(tool.name)) {
      throw new DOMException('Tool names are 1 to 128 characters of ASCII alphanumerics, "_", "-" or "."', 'InvalidStateError')
    }
    if (typeof tool.description !== 'string' || !tool.description.trim()) {
      throw new DOMException('A tool description cannot be empty', 'InvalidStateError')
    }
    if (typeof tool.execute !== 'function') throw new TypeError('execute must be a function')
    for (const registered of this.#registrations.keys()) {
      if (registered.name === tool.name) {
        throw new DOMException(`A tool named ${tool.name} is already registered`, 'InvalidStateError')
      }
    }
    if (options.signal?.aborted) throw options.signal.reason ?? new DOMException('Aborted', 'AbortError')
    const publicTool: WebMCP.Tool = {
      name: tool.name,
      title: tool.title ?? '',
      description: tool.description,
      inputSchema: tool.inputSchema ?? null,
      outputSchema: tool.outputSchema ?? null,
      source: window,
      window,
      origin: window.location.origin,
      annotations: tool.annotations ? { ...tool.annotations } : null,
    }
    this.#registrations.set(publicTool, { execute: tool.execute })
    options.signal?.addEventListener('abort', () => {
      if (this.#registrations.delete(publicTool)) this.#changed()
    }, { once: true })
    this.#changed()
  }

  async getTools(): Promise<WebMCP.Tool[]> {
    return [...this.#registrations.keys()].sort((left, right) =>
      left.name === right.name ? 0 : left.name < right.name ? -1 : 1)
  }

  async executeTool(tool: WebMCP.Tool, inputObject: object = {}, options: WebMCP.ModelContextExecuteToolOptions = {}): Promise<string> {
    const registration = this.#registrations.get(tool)
    if (!registration) {
      throw new DOMException('The requested tool was not found or is not accessible.', 'NotFoundError')
    }
    const callerSignal = options.signal
    if (callerSignal?.aborted) {
      throw callerSignal.reason ?? new DOMException('Tool execution aborted.', 'AbortError')
    }
    const controller = new AbortController()
    return await new Promise<string>((resolve, reject) => {
      let settled = false
      const finish = (settle: () => void) => {
        if (settled) return
        settled = true
        callerSignal?.removeEventListener('abort', onAbort)
        settle()
      }
      const onAbort = () => {
        controller.abort(callerSignal?.reason)
        finish(() => reject(callerSignal?.reason ?? new DOMException('Tool execution aborted.', 'AbortError')))
      }
      callerSignal?.addEventListener('abort', onAbort, { once: true })
      Promise.resolve()
        .then(() => {
          controller.signal.throwIfAborted()
          return registration.execute(inputObject as Record<string, unknown>, { signal: controller.signal })
        })
        .then((value) => {
          if (settled) return
          let text: string | undefined
          try {
            text = JSON.stringify(value)
          } catch {
            // Cyclic references and BigInt cannot cross the JSON boundary.
          }
          if (text === undefined) {
            finish(() => reject(new DOMException('Tool result is not JSON serializable.', 'OperationError')))
          } else {
            finish(() => resolve(text))
          }
        }, (error) => finish(() => reject(error)))
    })
  }
}

/** Minimal imperative WebMCP context for HTTP/LAN pages where the standard API is unavailable. */
export function installInsecureWebMCP(): WebMCP.ModelContext | undefined {
  if (typeof document === 'undefined') return undefined
  if (document.modelContext) return document.modelContext
  const context = new InsecureModelContext() as unknown as WebMCP.ModelContext
  Object.defineProperty(document, 'modelContext', { configurable: true, enumerable: true, value: context })
  return context
}
