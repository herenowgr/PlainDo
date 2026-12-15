// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Checks the design guide's links: every relative href must point to an existing file,
// every #anchor must exist in the guide, and no line-number anchors (#L…) may remain.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const guides = ['docs/design_system/plaindo-design-system.html']
const problems = []

// The design guide lives in docs/, which is local material and not part of the
// public repository. Without it there is nothing to check.
const required = [...guides, 'docs/design_system/DESIGN_SYSTEM.md']
if (!required.every((file) => existsSync(resolve(root, file)))) {
  console.log('Design guide not found in docs/; skipping the check')
  process.exit(0)
}

for (const guide of guides) {
  const path = resolve(root, guide)
  const html = readFileSync(path, 'utf8')
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]))
  for (const [, href] of html.matchAll(/href="([^"]+)"/g)) {
    if (/^(https?:|mailto:|data:)/.test(href)) continue
    const [file, anchor] = href.split('#')
    if (anchor && /^L\d+/.test(anchor)) problems.push(`${guide}: line anchor ${href}`)
    if (!file) {
      if (anchor && !ids.has(decodeURIComponent(anchor))) problems.push(`${guide}: missing anchor #${anchor}`)
      continue
    }
    const target = resolve(dirname(path), decodeURIComponent(file))
    if (!existsSync(target)) problems.push(`${guide}: missing file ${href}`)
  }
  if (/'#L'\s*\+/.test(html)) problems.push(`${guide}: script still builds #L links`)
}

const designSystem = readFileSync(resolve(root, 'docs/design_system/DESIGN_SYSTEM.md'), 'utf8')
for (const [, id] of designSystem.matchAll(/\b(DS-[A-Z]+-\d+)\b/g)) {
  const html = readFileSync(resolve(root, guides[0]), 'utf8')
  if (!html.includes(`>${id}<`)) problems.push(`DESIGN_SYSTEM.md: rule ${id} missing from the guide`)
}

if (problems.length) {
  console.error([...new Set(problems)].join('\n'))
  process.exit(1)
}
console.log('Design guide links OK')
