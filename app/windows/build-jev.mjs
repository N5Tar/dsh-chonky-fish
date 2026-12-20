/** CPU and Vulkan share one pinned runtime. Model weights are installed separately. */
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readSync, renameSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

const archive = 'llama-b13531-bin-win-vulkan-x64.zip'
const archiveHash = '8ac87801c26d0da702e92618f57fa2907ee15dd194c3935743484632b045579d'
const gpu = 'ggml-vulkan.dll'
const gpuHash = 'b432655b7a003de4eb1960b8e3a9db69410252a651f39c318aff6fa6b1fb0cb7'
const cpus = ['alderlake', 'cannonlake', 'cascadelake', 'cooperlake', 'haswell', 'icelake', 'ivybridge',
  'piledriver', 'sandybridge', 'sapphirerapids', 'skylakex', 'sse42', 'x64', 'zen4']
const binaries = ['ggml.dll', 'ggml-base.dll', 'libomp.dll', 'llama.dll', ...cpus.map(cpu => 'ggml-cpu-' + cpu + '.dll')].sort()
// SHA256 of sorted (UTF-8 basename, raw 32-byte file digest) pairs. JevWorker also checks each hash at startup.
const bundleHash = 'a1414c154f886091f3e514bc91b446a1f37d3aca62f1e20e37f1cfa2d6415d76'
const model = 'https://huggingface.co/turion-ai/turion-jev-0.8b-GGUF/raw/1b4588254a215d6c2edc8fe33784615ed38cfcf9/'
const notices = [
  ['llama.cpp-LICENSE.txt', 'https://raw.githubusercontent.com/ggml-org/llama.cpp/b13531/LICENSE',
    '94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d'],
  ['LLVM-OpenMP-LICENSE.txt', 'https://raw.githubusercontent.com/llvm/llvm-project/llvmorg-18.1.8/openmp/LICENSE.TXT',
    'fdad1758a9e1f9d5a81e18879b3406772115edc92c24bfa36b70c654f325e8e4'],
  ['Turion-Jev-LICENSE.txt', model + 'LICENSE', 'bbedc3fda3305820b977265f01b8619d87570a6739de3a5582c3464840f1e57a'],
  ['Turion-Jev-NOTICE.txt', model + 'NOTICE', '5c68cab3c0fcaebce53b031db6f3b29fb58703a7bcfcd08648727c5209051ae2'],
]

function digest(path) {
  if (!lstatSync(path).isFile()) throw new Error('JEV 运行库只允许普通文件')
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  const fd = openSync(path, 'r')
  try {
    let n
    while ((n = readSync(fd, buffer))) hash.update(buffer.subarray(0, n))
    return hash.digest()
  } finally { closeSync(fd) }
}

function check(path, expected, name) {
  if (digest(path).toString('hex') !== expected) throw new Error('JEV 文件 SHA-256 校验失败 ' + name)
}

function cached(cache, name, url, expected) {
  const path = join(cache, name)
  if (existsSync(path)) {
    check(path, expected, name)
    return path
  }
  mkdirSync(cache, { recursive: true })
  const partial = path + '.' + randomUUID() + '.part'
  try {
    execFileSync(join(process.env.SystemRoot, 'System32/curl.exe'), [
      '--disable', '--fail', '--location', '--proto', '=https', '--proto-redir', '=https',
      '--retry', '2', '--connect-timeout', '25', '--max-time', '900',
      '--silent', '--show-error', '--output', partial, url,
    ], { windowsHide: true, stdio: 'inherit' })
    check(partial, expected, name)
    renameSync(partial, path)
    return path
  } finally { rmSync(partial, { force: true }) }
}

export function copyJevRuntime(resources, buildCache) {
  const cache = join(buildCache, 'jev-b13531')
  const out = join(resources, 'jev-cpu')
  const licenses = join(resources, 'notices')
  const dir = process.env.CHONKYFISH_JEV_CPU_DIR
  const noticeDir = process.env.CHONKYFISH_JEV_NOTICE_DIR
  mkdirSync(out, { recursive: true })
  mkdirSync(licenses, { recursive: true })
  const gpuDir = process.env.CHONKYFISH_JEV_GPU_DIR || (dir && existsSync(join(dir,gpu)) ? dir : undefined)
  if (dir) for (const name of binaries) copyFileSync(resolve(dir, name), join(out, name))
  if (gpuDir) copyFileSync(resolve(gpuDir, gpu), join(out, gpu))
  if (!dir || !gpuDir) {
    const needed = [...(dir ? [] : binaries), ...(gpuDir ? [] : [gpu])]
    const zip = cached(cache, archive, 'https://github.com/ggml-org/llama.cpp/releases/download/b13531/' + archive, archiveHash)
    execFileSync(join(process.env.SystemRoot, 'System32/tar.exe'), ['-xf', zip, '-C', out, ...needed],
      { windowsHide: true, stdio: 'inherit' })
  }
  check(join(out, gpu), gpuHash, gpu)
  const hash = createHash('sha256')
  for (const name of binaries) hash.update(name).update(digest(join(out, name)))
  if (hash.digest('hex') !== bundleHash) throw new Error('JEV CPU 运行库与 llama.cpp b13531 不一致')
  for (const [name, url, expected] of notices) {
    const source = noticeDir ? resolve(noticeDir, name) : cached(cache, name, url, expected)
    const dest = join(licenses, name)
    copyFileSync(source, dest)
    check(dest, expected, name)
  }
}
