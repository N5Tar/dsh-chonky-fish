import assert from 'node:assert/strict'
import { test } from 'node:test'
import { splitVisualBlocks } from '../markdown/algorithms/visual-blocks.js'

const page = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8">
    <title>店铺经营看板</title>
    <style>
      :root { color-scheme: light; }

      * { box-sizing: border-box; }
    </style>
  </head>
  <body>
    <main><button>切换</button></main>
    <script>document.querySelector('button').onclick = () => 1</script>
  </body>
</html>`
const markdown = text => ({ type: 'markdown', text })
const visual = (html, title = '店铺经营看板', streaming = false) => ({ type: 'visual', html, title, streaming })

test('保留无围栏历史看板的原始文档、缩进、样式和脚本', () => {
  assert.deepEqual(splitVisualBlocks(page), [visual(page)])
  const other = '<HTML lang="en"><title>A &amp; B</title><body>第二页</body></HTML>'
  const text = '已生成。' + page + '\n\n**说明**\n' + other + '完毕。'
  assert.deepEqual(splitVisualBlocks(text), [
    markdown('已生成。'), visual(page), markdown('\n\n**说明**\n'), visual(other, 'A & B'), markdown('完毕。'),
  ])
})

test('属性、注释、脚本和文本框中的结束标签不截断页面', () => {
  const source = '<html><!--</html>--><head><title>数据</title><style>a:after{content:"</html>"}</style></head>' +
    '<body data-sample="</html>"><textarea></html></textarea>' +
    '<script>const source = `</html>`</script></body></html>'
  assert.deepEqual(splitVisualBlocks(source + '\n尾注'), [visual(source, '数据'), markdown('\n尾注')])
})

test('流式不展示 HTML 源码，完整页面闭合后可用，取消时只保留源码', () => {
  for (let end = '<!doctype html'.length; end < page.length; end++) {
    const partial = page.slice(0, end)
    const parts = splitVisualBlocks('看板' + partial, true)
    assert.deepEqual(parts[0], markdown('看板'))
    assert.equal(parts.length, 2)
    assert.equal(parts[1].streaming, true)
    assert.equal(parts[1].html, partial)
  }
  assert.deepEqual(splitVisualBlocks(page, true), [visual(page)])
  const interrupted = page.slice(0, page.indexOf('</script>')) + '\n~~~~\n</html>'
  const fallback = splitVisualBlocks(interrupted, false)
  assert.equal(fallback.length, 1)
  assert.deepEqual(fallback[0], markdown('\n\n~~~~~html\n' + interrupted + '\n~~~~~'))
})

test('HTML 围栏仅接受完整页面，fish-html 可标示单独可视化片段，标题优先取显式值', () => {
  const snippet = '<button>更多</button><script>let v = 1</script>\r\n'
  const source = '   ~~~~fish-html title="交互 看板"\r\n' + snippet + ' ~~~~~'
  assert.deepEqual(splitVisualBlocks(source), [visual(snippet, '交互 看板')])
  assert.deepEqual(splitVisualBlocks('```HTML\n' + page + '\n```'), [visual(page + '\n')])
  assert.deepEqual(splitVisualBlocks('~~~fish-html\n<b>示意</b>\n~~~'), [visual('<b>示意</b>\n', 'HTML 预览')])
  assert.equal(splitVisualBlocks('~~~html\n' + snippet + '~~~'), null)
  assert.equal(splitVisualBlocks('~~~html\n<html><body>未完成\n~~~'), null)
  assert.equal(splitVisualBlocks('~~~fish-html\n<script>未完成\n~~~'), null)
  assert.equal(splitVisualBlocks('~~~fish-html\n<!-- 备注 --><html><body>未完成\n~~~'), null)
  assert.equal(splitVisualBlocks('~~~html\n' + page + '<script>未完成\n~~~'), null)
})

test('整个围栏闭合后才执行，较短的结束围栏不会导致提前预览', () => {
  const partial = '````fish-html\n' + page + '\n```'
  assert.deepEqual(splitVisualBlocks(partial, true), [visual(page + '\n```', '店铺经营看板', true)])
  assert.equal(splitVisualBlocks(partial, false), null)
  const done = '````fish-html\n' + page + '\n````'
  assert.deepEqual(splitVisualBlocks(done, true), [visual(page + '\n')])
})

test('不将普通行内代码、其他语言代码块、注释、引文、缩进代码或 HTML 片段当成可执行页面', () => {
  const doc = '<html><body><button>代码</button></body></html>'
  for (const text of [
    '普通文本', '# 标题\n\n<details open><summary>数据</summary></details>', '如何使用 <html> 标签？',
    '请补上 <html> 和 </html> 标签', '首行标记是 <!doctype html>',
    '示例 <html> 如下\n~~~js\nconst line = "' + doc + '"\n~~~',
    '<title>普通片段</title><style>h1 { color: red }</style>', '示例 `' + doc + '`',
    '示例 ``\n' + doc + '\n``', '~~~markdown\n```fish-html\n' + page + '\n```\n~~~',
    '````js\nconst html = `' + page + '`\n````', '    ' + doc, '> ' + doc,
    '<!--' + page + '-->', '<pre><code>' + doc + '</code></pre>', '<span title="' + doc + '">示例</span>',
    '<script>let s = "' + doc + '"</script>', '\\' + doc,
  ]) assert.equal(splitVisualBlocks(text), null, text)
})

test('跳过前面的普通代码块，保留命中的每个页面及相邻 Markdown', () => {
  const start = '```js\nconst line = "<html>不执行</html>"\n```\n'
  assert.deepEqual(splitVisualBlocks(start + page + page), [markdown(start), visual(page), visual(page)])
  const reply = '处理完成。' + '```fish-html\n' + page + '\n```'
  assert.deepEqual(splitVisualBlocks(reply), [markdown('处理完成。'), visual(page + '\n')])
})

test('较长的未闭合标签和围栏可按源码回退', () => {
  const broken = '<html><body>' + '<script>test</script>'.repeat(4000) + '<script>' + '</html>'.repeat(4000)
  assert.equal(splitVisualBlocks(broken)[0].type, 'markdown')
  assert.equal(splitVisualBlocks('```sql\n' + '>'.repeat(80000) + page + '\n```'), null)
})
