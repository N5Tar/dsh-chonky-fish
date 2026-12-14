import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { petBuildConfig } from '../native-plugin-config.mjs'

if (process.platform !== 'darwin') {
  console.log('SKIP sidebar file preview (macOS only)')
  process.exit(0)
}

const temp = mkdtempSync(join(realpathSync(tmpdir()), 'cf-preview-files-'))
const local = name => fileURLToPath(new URL(name, import.meta.url))
try {
  const binary = join(temp, 'preview-files')
  writeFileSync(join(temp, 'PetBuildConfig.h'), petBuildConfig())
  execFileSync('clang', [
    '-fobjc-arc', '-Wall', '-Wextra', '-Werror', '-mmacosx-version-min=14.0',
    '-framework', 'Foundation', '-framework', 'CoreGraphics', '-framework', 'ImageIO',
    '-I', temp, '-I', local('../Sources/Pet'), local('../Sources/Pet/WorkPreviewFiles.m'),
    local('../Sources/Pet/WorkPreviewOffice.m'), '-larchive', local('preview-files.m'), '-o', binary,
  ], { stdio: 'inherit' })
  // zips are synthetic documents generated only inside the temporary test root.
  execFileSync('python3', ['-', temp, String(DESKTOP.work.previewBytes)], {
    input: `
from pathlib import Path
from sys import argv
from zipfile import ZipFile, ZIP_DEFLATED
office = Path(argv[1]) / 'office'
office.mkdir()
def write(name, parts):
    with ZipFile(office / name, 'w', compression=ZIP_DEFLATED) as z:
        for key, xml in parts.items():
            z.writestr(key, xml)
word = 'word/document.xml'
sheet = 'xl/worksheets/sheet1.xml'
write('test.docx', {
    word: '<w:document xmlns:w="urn:w"><w:p><w:r><w:t>你好 &amp; 文档</w:t></w:r></w:p></w:document>',
    'word/vbaProject.bin': 'secret',
    '../escaped': 'ignore'
})
write('test.pptx', {
    'ppt/slides/slide10.xml': '<a:p xmlns:a="urn:a"><a:t>第二段</a:t></a:p>',
    'ppt/slides/slide2.xml': '<a:p xmlns:a="urn:a"><a:t>第一段</a:t></a:p>'
})
write('test.xlsx', {
    sheet: '<worksheet><row><c r="A1" t="s"><v>0</v></c><c r="C1"><f>private()</f><v>3.14</v></c></row></worksheet>',
    'xl/sharedStrings.xml': '<sst><si><r><t>共享</t></r><r><t>文本</t></r></si></sst>'
})
write('entities.docx', {
    word: '<!DOCTYPE t [<!ENTITY a SYSTEM "file:///never-open">]><t>&a;</t>'
})
write('malformed.docx', {word: '<t>bad</c>'})
write('wrong.xlsx', {sheet: '<worksheet><row><c t="s"><v>-1</v></c></row></worksheet>'})
write('oversize.docx', {word: '<t>' + 'z' * int(argv[2]) + '</t>'})
`,
  })
  execFileSync(binary, [temp], { stdio: 'inherit', timeout: 15000 })
} finally {
  rmSync(temp, { recursive: true, force: true })
}
