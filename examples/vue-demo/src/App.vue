<script setup lang="ts">
import { computed, ref } from 'vue'
import { Activity, Box, Braces, Check, ChevronDown, Copy, Plug, SquareTerminal, X } from '@lucide/vue'
import Viewer from './Viewer.vue'
import { bridge, callCount, errorMessage, latest, registered, wireframe } from './state'

const dialog = ref<HTMLDialogElement>()
const statusText = computed(() => {
  const status = bridge.value
  switch (status.state) {
    case 'connected': return status.label + ' · 已同步 ' + status.toolCount + ' 个工具'
    case 'connecting': return '连接中'
    case 'reconnecting': return '正在重连'
    case 'replaced': return '此页面连接已更新'
    case 'error': return '连接失败'
    case 'closed': return '已断开'
  }
})
const mcpUrl = import.meta.env.DEV
  ? import.meta.env.APPMCP_DEV_MCP_URL
  : window.APP_CONFIG?.mcpUrl ?? new URL('/mcp', window.location.origin).toString()
const command = 'claude mcp add --transport http appmcp ' + mcpUrl
const copyFeedback = ref('')
async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    copyFeedback.value = '已复制'
  } catch {
    copyFeedback.value = '请手动复制'
  }
  setTimeout(() => { copyFeedback.value = '' }, 2000)
}
</script>

<template>
  <header class="bar">
    <div class="brand"><span class="mark"><Box /></span>AppMCP<span class="bar-title">模型工作台</span></div>
    <div class="connection">
      <span class="state" :data-state="bridge.state" role="status"><i></i>{{ statusText }}</span>
      <button class="connect" @click="dialog?.showModal()"><Plug />接入 Claude Code</button>
    </div>
  </header>
  <main>
    <Viewer />
    <aside aria-label="WebMCP 工具面板">
      <section class="tool-panel">
        <h2><Braces />页面工具<span class="counter">{{ registered.length }}</span></h2>
        <p v-if="errorMessage || bridge.state === 'error'" role="alert">{{ errorMessage || (bridge.state === 'error' && bridge.message) }}</p>
        <p v-else-if="bridge.state === 'replaced'">同一页面的另一条连接已生效。刷新可为此页面创建新的工具入口。</p>
        <p v-else-if="bridge.state === 'reconnecting'">等待 Adapter 上线，连接后自动同步。</p>
        <template v-if="bridge.state === 'connected'">
          <p v-for="tool in bridge.rejectedTools" :key="tool.name" role="alert">
            <code>{{ tool.name }}</code> 未同步到 MCP。{{ tool.reason }}
          </p>
        </template>
        <div class="definitions">
          <details v-for="tool in registered" :key="tool.name">
            <summary>
              <span><code>{{ tool.name }}</code>{{ tool.description }}</span><ChevronDown />
            </summary>
            <pre tabindex="0" :aria-label="tool.name + ' inputSchema'">{{ JSON.stringify(tool.inputSchema, null, 2) }}</pre>
          </details>
        </div>
        <p class="hint" v-if="wireframe">切回实体模式会注销 <code>model.get_mesh</code>。</p>
        <p class="hint" v-else>切换到线框模式即可注册 <code>model.get_mesh</code>。</p>
      </section>
      <section class="result-panel">
        <h2><Activity />执行结果<span class="calls" aria-live="polite">已调用 {{ callCount }} 次</span></h2>
        <template v-if="latest">
          <div class="last-call">
            <code>{{ latest.name }}</code>
            <time>{{ latest.time }}</time>
            <button aria-label="复制返回值" title="复制返回值" @click="copy(latest.result)">
              <Check v-if="copyFeedback === '已复制'" /><Copy v-else />
            </button>
          </div>
          <pre tabindex="0" aria-label="最近一次调用返回的 JSON">{{ latest.result }}</pre>
        </template>
        <div v-else class="empty">
          <SquareTerminal />
          <strong>等待工具调用</strong>
          <p>在 Claude Code 中询问“当前选中了哪个模型？”</p>
        </div>
      </section>
    </aside>
  </main>
  <dialog ref="dialog" aria-labelledby="guide">
    <h2 id="guide"><Plug />接入 Claude Code<button aria-label="关闭" @click="dialog?.close()"><X /></button></h2>
    <p>在运行 Claude Code 的机器上执行以下命令。默认地址适用于 Claude Code 与 Adapter 同机运行。</p>
    <pre tabindex="0" aria-label="Claude Code 配置命令">{{ command }}</pre>
    <p>保持页面打开。在 Claude Code 中运行 <code>/mcp</code> 查看带页面前缀的工具，再选择对应页面的 <code>...__get_current_model</code>。</p>
    <button class="connect" @click="copy(command)"><Copy />{{ copyFeedback || '复制命令' }}</button>
  </dialog>
</template>
