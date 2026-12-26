import { buildSync } from 'esbuild'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP } from '../../../../core/contracts/spec.js'

const source = path => fileURLToPath(new URL(path, import.meta.url))
const dataUri = rel => 'data:image/png;base64,' + readFileSync(source('../../../../assets/avatar/random/' + rel)).toString('base64')

export function welcomeFrames() {
  const w0 = dataUri('waving/00.png')
  const w1 = dataUri('waving/01.png')
  const w2 = dataUri('waving/02.png')
  const w3 = dataUri('waving/03.png')
  const i2 = dataUri('idle/02.png')
  const j2 = dataUri('jumping/02.png')
  return {
    wave: [w0, w1, w2, w3],
    idle: [w0, i2, w0],
    jump: [j2, w2, w3],
  }
}

export function buildWelcome(resources, bridge = '') {
  const spec = DESKTOP.welcome
  const dir = join(resources, spec.resources)
  mkdirSync(dir, { recursive: true })
  const frames = welcomeFrames()
  const framesBanner = `const __CF_W0=${JSON.stringify(frames.wave[0])},__CF_W1=${JSON.stringify(frames.wave[1])},__CF_W2=${JSON.stringify(frames.wave[2])},__CF_W3=${JSON.stringify(frames.wave[3])},__CF_I2=${JSON.stringify(frames.idle[1])},__CF_J2=${JSON.stringify(frames.jump[0])};const __WELCOME_FRAMES__={wave:[__CF_W0,__CF_W1,__CF_W2,__CF_W3],idle:[__CF_W0,__CF_I2,__CF_W0],jump:[__CF_J2,__CF_W2,__CF_W3]};`
  const bundle = buildSync({
    entryPoints: [source('./client.js')],
    banner: { js: (bridge ? bridge + '\n' : '') + framesBanner },
    bundle: true,
    write: false,
    format: 'iife',
    target: 'safari17',
    charset: 'utf8',
    minify: true,
    loader: { '.css': 'text' },
    define: { __WELCOME__: JSON.stringify(spec) },
  })
  writeFileSync(join(dir, spec.script), bundle.outputFiles[0].text)
}
