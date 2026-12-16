import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { bindProject, validateProject, sameDirectory } from '../project.js'

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'fish-project-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const docs = join(base, '访谈资料')
  const data = join(base, '陪伴')
  mkdirSync(docs)
  mkdirSync(join(data, '日记'), { recursive: true })
  return { base, docs, data, options: { protectedRoots: [data, join(base, '尚未创建', '工作数据')] } }
}

function refused(action, code) {
  assert.throws(action, error => {
    assert.match(error.code, /^WORK_PROJECT_(INVALID|PROTECTED|CHANGED)$/)
    if (code) assert.equal(error.code, code)
    assert.equal(error.message, error.code)
    assert.equal(error.cause, undefined)
    assert.equal(error.path, undefined)
    return true
  })
}

test('普通文档目录无需 Git，绑定只包含规范路径、目录名与字符串身份', t => {
  const { docs, options } = fixture(t)
  writeFileSync(join(docs, '记录.txt'), '资料留在项目内')
  const binding = bindProject(docs, options)
  const path = realpathSync.native(docs)
  const stat = statSync(path, { bigint: true })
  assert.deepEqual(binding, { path, name: basename(path), device: String(stat.dev), inode: String(stat.ino) })
  assert.equal(validateProject(JSON.parse(JSON.stringify(binding)), options), true)
})

test('拒绝相对路径、异常字符、文件、缺失目录、损坏的保护根和伪造绑定，错误不泄漏路径', t => {
  const { base, docs, options } = fixture(t)
  const file = join(base, '文件.txt')
  writeFileSync(file, '')
  for (const value of [null, {}, 0, '', '访谈资料', 'file://' + docs, '/', docs + '/..', docs + '\0', docs + '\n', file, join(base, '无此目录')]) {
    refused(() => bindProject(value, options))
  }
  for (const protectedRoots of [null, 'bad', [null], ['relative'], [docs + '\0']]) {
    refused(() => bindProject(docs, { protectedRoots }))
  }
  const binding = bindProject(docs, options)
  for (const invalid of [null, {}, [], { ...binding, name: '伪造' }, { ...binding, inode: Number(binding.inode) }, { ...binding, device: '0x0' }]) {
    refused(() => validateProject(invalid, options))
  }
})

test('相同、包含和被包含的路径均受保护，名称前缀相似的兄弟目录仍可选', t => {
  const { data, base, options } = fixture(t)
  const sibling = join(base, '陪伴文稿')
  mkdirSync(sibling)
  for (const dir of [data, base, join(data, '日记')]) {
    refused(() => bindProject(dir, options), 'WORK_PROJECT_PROTECTED')
  }
  assert.equal(validateProject(bindProject(sibling, options), options), true)
})

test('解析系统和自定义目录别名，保护符号链接两侧以及尚未创建的后缀', t => {
  const { base, docs, data, options } = fixture(t)
  const alias = join(base, '系统别名')
  symlinkSync(realpathSync.native(base), alias)
  const aliasedProject = join(alias, basename(docs))
  assert(sameDirectory(aliasedProject, docs))
  assert(!sameDirectory(aliasedProject, data))
  assert.deepEqual(bindProject(aliasedProject, options), bindProject(realpathSync.native(docs), options))
  refused(() => bindProject(join(alias, basename(data), '日记'), options), 'WORK_PROJECT_PROTECTED')
  const outside = join(base, '外部链接')
  symlinkSync(join(data, '日记'), outside)
  refused(() => bindProject(outside, options), 'WORK_PROJECT_PROTECTED')
  const inside = join(data, '指向普通目录')
  symlinkSync(docs, inside)
  refused(() => bindProject(inside, options), 'WORK_PROJECT_PROTECTED')
  refused(() => bindProject(data, { protectedRoots: [outside] }), 'WORK_PROJECT_PROTECTED')
  const pending = join(aliasedProject, '尚未创建', '数据库')
  refused(() => bindProject(docs, { protectedRoots: [pending] }), 'WORK_PROJECT_PROTECTED')
  const dangling = join(base, '失效链接')
  symlinkSync(join(base, '不存在'), dangling)
  refused(() => bindProject(docs, { protectedRoots: [join(dangling, '后缀')] }))
})

test('按 macOS 不区分大小写及 Unicode 等价的规则保守拦截缺失根', t => {
  const { base } = fixture(t)
  const directory = join(base, 'Café')
  mkdirSync(directory)
  const pending = join(realpathSync.native(base), 'CAFE\u0301', 'private')
  refused(() => bindProject(directory, { protectedRoots: [pending] }), 'WORK_PROJECT_PROTECTED')
})

test('复查时重新检查受保护范围、原目录被替换和路径重定向', t => {
  const { base, docs, data, options } = fixture(t)
  const binding = bindProject(docs, options)
  refused(() => validateProject(binding, { protectedRoots: [docs] }), 'WORK_PROJECT_PROTECTED')
  renameSync(docs, join(base, '旧项目'))
  refused(() => validateProject(binding, options))
  mkdirSync(docs)
  refused(() => validateProject(binding, options), 'WORK_PROJECT_CHANGED')
  renameSync(docs, join(base, '替换项目'))
  symlinkSync(data, docs)
  refused(() => validateProject(binding, options), 'WORK_PROJECT_PROTECTED')
})
