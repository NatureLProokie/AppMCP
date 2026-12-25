import { computed, ref, shallowRef } from 'vue'
import { IcosahedronGeometry, TorusKnotGeometry } from 'three'
import type { BridgeStatus } from '@appmcp/client'

export const models = [
  { id: 'trefoil', name: '三叶结', color: '#ff6d20', geometry: new TorusKnotGeometry(1, 0.37, 168, 32, 2, 3) },
  { id: 'crystal', name: '晶体', color: '#8584ff', geometry: new IcosahedronGeometry(1.3, 1) },
  { id: 'weave', name: '编织环', color: '#1fb7a1', geometry: new TorusKnotGeometry(1, 0.23, 240, 28, 3, 5) },
] as const

for (const model of models) {
  model.geometry.center()
  model.geometry.computeBoundingSphere()
}

// Filled with the bridge-assigned page identity after the first sync.
export const pageId = ref('pending')
export const current = shallowRef<(typeof models)[number]>(models[0])
export const wireframe = ref(false)
export const bridge = shallowRef<BridgeStatus>({ state: 'connecting' })
export const errorMessage = ref('')
export const registered = shallowRef<{ name: string; description: string; inputSchema: object | null }[]>([])
export const latest = shallowRef<{ name: string; time: string; result: string }>()
export const callCount = ref(0)

export const stats = computed(() => {
  const geometry = current.value.geometry
  const vertices = geometry.getAttribute('position').count
  return { vertices, triangles: (geometry.index?.count ?? vertices) / 3 }
})

export function snapshot() {
  const { id, name, color } = current.value
  return { model: { id, name, color, wireframe: wireframe.value }, pageId: pageId.value }
}

export function record(name: string, data: object) {
  const value = { ...data, callNumber: ++callCount.value }
  const time = new Date().toLocaleTimeString('zh-CN', { hour12: false })
  latest.value = { name, time, result: JSON.stringify(value, null, 2) }
  return value
}
