import { readFileSync } from 'node:fs'

const refName = process.env.GITHUB_REF_NAME ?? process.argv[2]
if (!refName || !/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(refName)) {
  console.error('Provide a release tag such as v0.1.0, or set GITHUB_REF_NAME.')
  process.exit(1)
}
const expected = refName.slice(1)
const packages = [
  ['@appmcp/client', 'packages/webmcp-client/package.json'],
  ['@appmcp/adapter', 'packages/mcp-adapter/package.json'],
]
let failed = false
for (const [name, path] of packages) {
  const manifest = JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8'))
  if (manifest.name !== name) {
    console.error(`${path}: expected package name ${name}, found ${manifest.name}`)
    failed = true
  }
  if (manifest.version !== expected) {
    console.error(`${name}: version ${manifest.version} does not match tag ${refName}`)
    failed = true
  }
}
if (failed) process.exit(1)
console.log(`Release ${refName} matches both publishable packages.`)
