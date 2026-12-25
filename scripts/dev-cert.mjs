import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { X509Certificate } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Generate a local-only certificate and renew it before expiry. */
export function ensureDevCert() {
  const dir = fileURLToPath(new URL('../.local/certs/', import.meta.url))
  const keyPath = join(dir, 'dev-key.pem')
  const certPath = join(dir, 'dev-cert.pem')
  const sanPath = join(dir, 'san.txt')
  const configPath = join(dir, 'openssl.cnf')
  const san = 'DNS:localhost,IP:127.0.0.1'
  if (existsSync(keyPath) && existsSync(certPath) && existsSync(sanPath) && readFileSync(sanPath, 'utf8') === san) {
    const cert = new X509Certificate(readFileSync(certPath))
    if (Date.parse(cert.validTo) > Date.now() + 86_400_000) return { keyPath, certPath }
  }
  mkdirSync(dir, { recursive: true })
  writeFileSync(configPath, [
    '[req]',
    'distinguished_name = dn',
    'x509_extensions = v3_req',
    'prompt = no',
    '',
    '[dn]',
    'CN = AppMCP Dev',
    '',
    '[v3_req]',
    'subjectAltName = @alt_names',
    '',
    '[alt_names]',
    'DNS.1 = localhost',
    'IP.1 = 127.0.0.1',
    '',
  ].join('\n'))
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '30',
      '-keyout', keyPath, '-out', certPath,
      '-config', configPath,
    ], { stdio: 'ignore' })
  } catch (error) {
    throw new Error('Could not create the requested HTTPS certificate. Check the openssl executable.', { cause: error })
  }
  writeFileSync(sanPath, san)
  return { keyPath, certPath }
}
