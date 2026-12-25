import './style.css'
import { createApp } from 'vue'
import { connectWebMCP, ensureWebMCP } from '@appmcp/client'
import App from './App.vue'
import { bridge, errorMessage, pageId } from './state'
import { registerTools } from './tools'

declare global {
  interface Window { APP_CONFIG?: { appMcpPath?: string; mcpUrl?: string } }
}

async function start() {
  const lifetime = new AbortController()
  const app = createApp(App)
  app.onUnmount(() => lifetime.abort())
  app.mount('#app')
  if (import.meta.hot) import.meta.hot.dispose(() => app.unmount())
  try {
    const context = ensureWebMCP()
    await registerTools(context, lifetime.signal)
    if (lifetime.signal.aborted) return
    const connection = connectWebMCP({
      context,
      path: import.meta.env.DEV ? import.meta.env.APPMCP_DEV_PATH : window.APP_CONFIG?.appMcpPath,
      label: new URLSearchParams(window.location.search).get('label')?.trim() || '三维模型工作台',
      onStatus(status) {
        bridge.value = status
        if (status.state === 'connected') pageId.value = status.pageId
      },
    })
    lifetime.signal.addEventListener('abort', connection.close, { once: true })
  } catch (error) {
    lifetime.abort()
    errorMessage.value = String(error)
    bridge.value = { state: 'error', message: String(error) }
  }
}

void start()
