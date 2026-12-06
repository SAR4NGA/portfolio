import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

const distDir = path.resolve('dist')
const assetsDir = path.join(distDir, 'assets')

function walk(dir) {
  const entries = readdirSync(dir)
  const files = []
  for (const entry of entries) {
    const full = path.join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) files.push(...walk(full))
    else files.push(full)
  }
  return files
}

function readSecretValues() {
  const values = []
  for (const file of ['.env', 'worker/.dev.vars']) {
    try {
      const text = readFileSync(path.resolve(file), 'utf8')
      for (const line of text.split(/\r?\n/)) {
        const match = line.match(/^\s*(?:VITE_)?(?:GEMINI_API_KEY|OPENROUTER_API_KEY|GEMINI_API_KEY|OPENROUTER_API_KEY)\s*=\s*(.+)\s*$/)
        if (match) {
          const value = match[1].trim().replace(/^['"]|['"]$/g, '')
          if (value && !value.includes('your_') && value.length >= 12) values.push(value)
        }
      }
    } catch {
      // optional local file
    }
  }
  return [...new Set(values)]
}

const patterns = [
  { label: 'VITE_GEMINI_API_KEY reference', regex: /VITE_GEMINI_API_KEY/ },
  { label: 'VITE_OPENROUTER_API_KEY reference', regex: /VITE_OPENROUTER_API_KEY/ },
  { label: 'Google API key pattern', regex: /AIza[0-9A-Za-z\-_]{20,}/ },
  { label: 'OpenRouter key pattern', regex: /sk-or-v1-[0-9a-f]{20,}/ },
]

for (const secret of readSecretValues()) {
  patterns.push({ label: 'literal secret value from local env', regex: new RegExp(escapeRegExp(secret)) })
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

let files = []
try {
  files = walk(assetsDir).filter((file) => /\.(js|css|html|map)$/i.test(file))
} catch {
  console.error('[check-no-secrets] dist/assets not found. Run the build first.')
  process.exit(1)
}

const findings = []
for (const file of files) {
  const content = readFileSync(file, 'utf8')
  for (const pattern of patterns) {
    if (pattern.regex.test(content)) {
      findings.push(`${path.relative(process.cwd(), file)} -> ${pattern.label}`)
    }
  }
}

if (findings.length > 0) {
  console.error('[check-no-secrets] Potential secret exposure detected in build output:')
  for (const finding of findings) console.error(`- ${finding}`)
  process.exit(1)
}

console.log(`[check-no-secrets] OK (${files.length} files scanned)`)
