import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP } from '../../core/contracts/spec.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const read = path => readFileSync(path, 'utf8')

// Mac 的构建器用 POSIX 路径识别 esbuild 输入，在 Windows 会漏掉 npm 包。
// 保留生成的 T3、Ghostty 和字体声明，按锁文件补齐已安装依赖（含间接依赖）。
export function appendWindowsNotices(outputPath) {
  const path = join(dirname(outputPath), DESKTOP.files.workNotices)
  const original = read(path)
  const { packages } = JSON.parse(read(join(root, 'package-lock.json')))
  const additions = new Map()
  for (const key of Object.keys(packages).sort()) {
    if (!key.startsWith('node_modules/') || /node_modules\/(?:@types\/|@esbuild\/|esbuild$)/.test(key)) continue
    const dir = join(root, key)
    if (packages[key].optional && !existsSync(dir)) continue
    const { name, version } = JSON.parse(read(join(dir, 'package.json')))
    if (version !== packages[key].version) throw new Error('请安装锁文件指定的版本 ' + name)
    for (const file of readdirSync(dir).sort()) {
      if (!/^(?:licen[cs]e|notice)(?:\.(?:md|txt))?$/i.test(file)) continue
      const header = name + '@' + version + ' — ' + file + '\n\n'
      if (!original.includes(header)) additions.set(header, read(join(dir, file)))
    }
  }
  if (additions.size) appendFileSync(path, [...additions].map(([header, text]) => '\n\n' + header + text).join(''))
}
