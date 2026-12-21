/** Metal and CPU share one pinned llama.cpp b13531 arm64 runtime. Model weights install separately. */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP } from '../../core/contracts/spec.js'

const here = dirname(fileURLToPath(import.meta.url))
const defaultCache = join(here, '.build-cache', 'jev-b13531')

const archive = 'llama-b13531-bin-macos-arm64.tar.gz'
const archiveUrl = 'https://github.com/ggml-org/llama.cpp/releases/download/b13531/' + archive
const archiveHash = '6b06182a4fe5e6008ec3739094bf34eac384a5552e4ca0b570734063b204cd66'

// Copy versioned upstream dylibs directly to their @rpath soname so Contents/Frameworks
// contains only regular verified files (no symlinks) ready for codesign --deep.
const dylibs = [
  ['llama-b13531/libggml-base.1.3.0.dylib', 'libggml-base.1.dylib', '52c1546c22eb2a3178412e5d9c28b274bdbb723181b626a1cae9d7b40fe6f49a'],
  ['llama-b13531/libggml-blas.1.3.0.dylib', 'libggml-blas.1.dylib', '9efcc513016dfb65996c12e273a3b1b601b1de63d9bfe42f882c24a605efbeca'],
  ['llama-b13531/libggml-cpu.1.3.0.dylib', 'libggml-cpu.1.dylib', 'aba4ffd66c8e370d6560f9ecc7848d511457028f873ac734dad5e5176b3f9021'],
  ['llama-b13531/libggml-metal.1.3.0.dylib', 'libggml-metal.1.dylib', '3c10e4d06b9288f4f4fbca4acda9bf9d2977700b53893a2fc7b9fb105ea9b803'],
  ['llama-b13531/libggml-rpc.1.3.0.dylib', 'libggml-rpc.1.dylib', '36e2ea47816ee35d75dd6c0b0833f9cfac814a4570c9876ff4bef3140a744a0e'],
  ['llama-b13531/libggml.1.3.0.dylib', 'libggml.1.dylib', 'ebac3289a44b9b2cb882515a84145490b7b6457c1a668bdaaae4a5d7621faf3a'],
  ['llama-b13531/libllama.1.2.0.dylib', 'libllama.1.dylib', '1e83be2209eff2773822b0ea21636d0344e1e453f4f538c84035d128a74293ed'],
]

const rawBase = 'https://raw.githubusercontent.com/ggml-org/llama.cpp/b13531/'
const headers = [
  ['llama.h', rawBase + 'include/llama.h', '0ff784ce6ad1d80eea7b65142923c446ed440708e15766f255585deb7557eb86'],
  ['ggml.h', rawBase + 'ggml/include/ggml.h', '08e576b8622d7b44f1c790ff0b64caa986c557e977c350a9e9df999ecd1ac159'],
  ['ggml-backend.h', rawBase + 'ggml/include/ggml-backend.h', '9c6ae50c00c698b4433166dc2e938863c84245a57ab2db4c99601466d8b80482'],
  ['ggml-alloc.h', rawBase + 'ggml/include/ggml-alloc.h', 'd759012aa9a7ec0bc9b23a690d17bb42d56d839b2131d7ac3e65d45f764eac84'],
  ['ggml-cpu.h', rawBase + 'ggml/include/ggml-cpu.h', '316279e004cdeb8e6ef78599acb602bf79a8abdf897fed9fd1914808c1518c6e'],
  ['ggml-opt.h', rawBase + 'ggml/include/ggml-opt.h', '3586de1bc8a934b5c72339e2b6937b0641e8f149b512231e666f67de0736eea2'],
  ['gguf.h', rawBase + 'ggml/include/gguf.h', '108cb431b4e2c04e1ff1f1f21a8588a019da7d1f24ceca610d0d1ff0e24769fa'],
]

const modelBase = 'https://huggingface.co/turion-ai/turion-jev-0.8b-GGUF/raw/1b4588254a215d6c2edc8fe33784615ed38cfcf9/'
const notices = [
  ['llama.cpp-LICENSE.txt', rawBase + 'LICENSE',
    '94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d'],
  ['Turion-Jev-LICENSE.txt', modelBase + 'LICENSE',
    'bbedc3fda3305820b977265f01b8619d87570a6739de3a5582c3464840f1e57a'],
  ['Turion-Jev-NOTICE.txt', modelBase + 'NOTICE',
    '5c68cab3c0fcaebce53b031db6f3b29fb58703a7bcfcd08648727c5209051ae2'],
]

function digest(path) {
  if (!lstatSync(path).isFile()) throw new Error('JEV 运行库只允许普通文件: ' + path)
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  const fd = openSync(path, 'r')
  try {
    let n
    while ((n = readSync(fd, buffer))) hash.update(buffer.subarray(0, n))
    return hash.digest('hex')
  } finally { closeSync(fd) }
}

function check(path, expected, name) {
  if (digest(path) !== expected) throw new Error('JEV 文件 SHA-256 校验失败: ' + name)
}

function cached(cache, name, url, expected) {
  const path = join(cache, name)
  if (existsSync(path)) {
    check(path, expected, name)
    return path
  }
  mkdirSync(dirname(path), { recursive: true })
  const partial = path + '.' + randomUUID() + '.part'
  try {
    execFileSync('/usr/bin/curl', [
      '--fail', '--location', '--proto', '=https', '--proto-redir', '=https',
      '--retry', '2', '--connect-timeout', '25', '--max-time', '900',
      '--silent', '--show-error', '--output', partial, url,
    ], { stdio: 'inherit' })
    check(partial, expected, name)
    renameSync(partial, path)
    return path
  } finally { rmSync(partial, { force: true }) }
}

export function buildWorkJev(macos, resources, contents, cache = defaultCache) {
  const frameworks = join(contents, 'Frameworks')
  const licenses = join(resources, 'notices')
  const headerDir = join(cache, 'headers')
  const localDir = process.env.CHONKYFISH_JEV_MACOS_DIR
  const noticeDir = process.env.CHONKYFISH_JEV_NOTICE_DIR

  mkdirSync(frameworks, { recursive: true })
  mkdirSync(licenses, { recursive: true })
  mkdirSync(headerDir, { recursive: true })

  if (localDir) {
    for (const [entry, target, expected] of dylibs) {
      const base = entry.split('/').pop()
      const src = existsSync(resolve(localDir, target)) ? resolve(localDir, target) : resolve(localDir, base)
      const dest = join(frameworks, target)
      copyFileSync(src, dest)
      check(dest, expected, target)
    }
  } else {
    const tarball = cached(cache, archive, archiveUrl, archiveHash)
    const extractDir = join(cache, 'extracted-' + randomUUID())
    mkdirSync(extractDir, { recursive: true })
    try {
      execFileSync('/usr/bin/tar', ['-xzf', tarball, '-C', extractDir, ...dylibs.map(([entry]) => entry)], { stdio: 'inherit' })
      for (const [entry, target, expected] of dylibs) {
        const dest = join(frameworks, target)
        copyFileSync(join(extractDir, entry), dest)
        check(dest, expected, target)
      }
    } finally { rmSync(extractDir, { recursive: true, force: true }) }
  }

  for (const [name, url, expected] of headers) {
    const localHeader = localDir && resolve(localDir, 'headers', name)
    if (localHeader && existsSync(localHeader)) {
      const dest = join(headerDir, name)
      copyFileSync(localHeader, dest)
      check(dest, expected, name)
    } else {
      cached(headerDir, name, url, expected)
    }
  }

  for (const [name, url, expected] of notices) {
    const source = noticeDir ? resolve(noticeDir, name) : cached(cache, name, url, expected)
    const dest = join(licenses, name)
    copyFileSync(source, dest)
    check(dest, expected, name)
  }

  const output = join(macos, DESKTOP.files.workJev)
  const compiled = spawnSync('clang++', [
    '-std=c++20',
    '-fobjc-arc',
    '-O2',
    '-Wall',
    '-Werror',
    '-mmacosx-version-min=14.0',
    '-arch', 'arm64',
    '-I', headerDir,
    '-I', join(here, 'Sources/WorkJev'),
    '-L', frameworks,
    '-lllama.1',
    '-lggml.1',
    '-lggml-base.1',
    '-Wl,-rpath,@executable_path/../Frameworks',
    '-framework', 'Foundation',
    '-framework', 'Metal',
    '-o', output,
    join(here, 'Sources/WorkJev/main.mm'),
  ], { encoding: 'utf8' })
  if (compiled.status !== 0) throw new Error(compiled.stderr || compiled.stdout || 'FishJev build failed')
  return output
}
