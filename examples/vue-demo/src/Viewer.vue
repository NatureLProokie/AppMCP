<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Box, Minus, Plus, RotateCcw, Scan, Triangle, Waypoints } from '@lucide/vue'
import { AmbientLight, DirectionalLight, Mesh, MeshPhongMaterial, PerspectiveCamera, Scene, WebGLRenderer } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { current, models, stats, wireframe } from './state'

const canvas = ref<HTMLCanvasElement>()
const thumbnails = ref<string[]>([])
const canRender = ref(true)
const scene = new Scene()
const camera = new PerspectiveCamera(34, 1, 0.1, 100)
const material = new MeshPhongMaterial({ shininess: 54, specular: 0x525252 })
const mesh = new Mesh(current.value.geometry, material)
const key = new DirectionalLight(0xfffaf0, 2.6)
key.position.set(-3, 6, 4)
const rim = new DirectionalLight(0xffefe2, 3.7)
rim.position.set(3, 2, -4)
scene.add(mesh, key, rim, new AmbientLight(0xfff5f4, 1.05))
let renderer: WebGLRenderer | undefined
let controls: OrbitControls | undefined
let resize: ResizeObserver | undefined

function show(model: typeof current.value, lines: boolean) {
  mesh.geometry = model.geometry
  const radius = mesh.geometry.boundingSphere!.radius
  mesh.scale.setScalar(1 / radius)
  material.color.set(model.color)
  material.wireframe = lines
  mesh.rotation.set(0.16, -0.32, -0.21)
}

function draw() {
  renderer?.render(scene, camera)
}

function layout() {
  if (!renderer || !canvas.value) return
  const { clientWidth: width, clientHeight: height } = canvas.value
  if (!width || !height) return
  camera.aspect = width / height
  camera.zoom = Math.min(1, camera.aspect)
  camera.updateProjectionMatrix()
  renderer.setSize(width, height, false)
  draw()
}

function zoom(inward: boolean) {
  if (inward) controls?.dollyIn(0.83)
  else controls?.dollyOut(0.83)
}

onMounted(() => {
  const element = canvas.value!
  const context = element.getContext('webgl2', { antialias: true, alpha: true })
  if (!context) {
    canRender.value = false
    return
  }
  renderer = new WebGLRenderer({ canvas: element, context, alpha: true, antialias: true })
  renderer.setSize(152, 152, false)
  camera.position.set(0, 0, 3.75)
  thumbnails.value = models.map((model) => {
    show(model, false)
    draw()
    return element.toDataURL()
  })
  camera.position.z = 4.35
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  controls = new OrbitControls(camera, element)
  controls.enablePan = false
  controls.minDistance = 1.7
  controls.maxDistance = 8
  controls.addEventListener('change', draw)
  show(current.value, wireframe.value)
  layout()
  resize = new ResizeObserver(layout)
  resize.observe(element)
})

watch([current, wireframe], () => {
  show(current.value, wireframe.value)
  draw()
})

onBeforeUnmount(() => {
  resize?.disconnect()
  controls?.dispose()
  for (const { geometry } of models) geometry.dispose()
  material.dispose()
  renderer?.dispose()
})
</script>

<template>
  <section class="viewer" aria-label="三维模型预览">
    <div class="stage">
      <canvas ref="canvas" :aria-label="current.name + '三维模型'" role="img"></canvas>
      <div v-if="!canRender" class="fallback">当前设备无法显示 WebGL 预览</div>
      <div class="stage-head">
        <div><h1>{{ current.name }}</h1><code>{{ current.id }}</code></div>
        <div class="mode" role="group" aria-label="显示模式">
          <button :aria-pressed="!wireframe" @click="wireframe = false"><Box />实体</button>
          <button :aria-pressed="wireframe" @click="wireframe = true"><Waypoints />线框</button>
        </div>
      </div>
      <div class="stage-foot">
        <div class="stats">
          <span><Scan />{{ stats.vertices.toLocaleString() }} 顶点</span>
          <span><Triangle />{{ stats.triangles.toLocaleString() }} 三角面</span>
        </div>
        <div v-if="canRender" class="camera" role="group" aria-label="视角控制">
          <button aria-label="缩小" title="缩小" @click="zoom(false)"><Minus /></button>
          <button aria-label="放大" title="放大" @click="zoom(true)"><Plus /></button>
          <button aria-label="重置视角" title="重置视角" @click="controls?.reset()"><RotateCcw /></button>
        </div>
      </div>
    </div>
    <div class="models" role="group" aria-label="切换当前模型">
      <button v-for="(model, index) of models" :key="model.id" :aria-pressed="current === model" @click="current = model">
        <img v-if="thumbnails[index]" :src="thumbnails[index]" width="64" height="64" alt="" />
        <Box v-else :color="model.color" />
        <span>{{ model.name }}<code>{{ model.id }}</code></span>
      </button>
    </div>
  </section>
</template>
