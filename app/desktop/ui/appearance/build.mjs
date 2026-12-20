import { buildSync } from 'esbuild'
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP } from '../../../../core/contracts/spec.js'

const source = path => fileURLToPath(new URL(path, import.meta.url))
export function buildAppearance(resources, bridge = '') {
  const spec = DESKTOP.appearance
  const dir = join(resources, spec.resources)
  mkdirSync(dir, { recursive: true })
  const catalog = JSON.parse(readFileSync(source('../../../../assets/themes/catalog.json'), 'utf8'))
  for (const theme of catalog) {
    const filename = theme.id + '.webp'
    copyFileSync(source('../../../../assets/themes/' + filename), join(dir, filename))
  }
  buildSync({
    entryPoints: [source('./client.js')], outfile: join(dir, spec.script),
    ...(bridge && { banner: { js: bridge } }),
    bundle: true, format: 'iife', target: 'safari17', charset: 'utf8', minify: true,
    loader: { '.css': 'text' }, define: { __APPEARANCE__: JSON.stringify(spec) },
  })
}
