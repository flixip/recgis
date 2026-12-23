#!/usr/bin/env node
/** 分层守门：只读那两页的编译闭包里不许出现 editor/。
 *
 * 为什么是脚本不是口头约定：这一层的价值全在"编译期就到不了"，一旦有人顺手
 * 从 SharedMap 或 Viewer 里 import 一个编辑面板，打出来的包就把整个工作台拖进去，
 * 而页面上看不出来——它只是变大了、而且"隐藏的界面"其实在里面。eslint 没装，
 * 就这么守着；BFS 记父指针，报错时能指出是哪条链引进来的。
 *
 * 退出码 1 = 破线，0 = 干净。`pnpm build` 与 `pnpm build:embed` 都先跑它。
 */
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { dirname, resolve, relative, join } from 'node:path'

const HERE = import.meta.dirname
const SRC = resolve(HERE, '..', 'src')

/** 只读入口：它们不许碰到 editor/（工作台自己的入口不在其中）
 *
 * plugin 是"削弱版工作台"：它能写（连目录、发服务、删服务），但写的是**能力面**，
 * 不是深度编辑（波段/分级/排版）。所以它同样不许拖进 editor/——那些面板只属于工作台。 */
const READONLY_ENTRIES = [
  'entries/share/main.tsx',
  'entries/embed/main.tsx',
  'entries/plugin/main.tsx',
]

/** 插件页是"削弱版工作台"：它能写（连目录、发服务、删服务），所以"可视化"那一页
 *  直接复用工作台的渲染表单是**有意的**——让它在插件里改波段/分级/图例，而不是
 *  再抄一份或者逼用户回工作台。只放行这几个纯表单件；只读页（share / embed）
 *  一份都不许。 */
const PLUGIN_ENTRY = 'entries/plugin/main.tsx'
const PLUGIN_IMPORT_ALLOW = new Set([
  'editor/info/RenderEditor.tsx',
  'editor/info/RampPicker.tsx',
  'editor/info/VectorVisualForm.tsx',
  'editor/VectorStyleFields.tsx',
  'editor/legend/LegendFields.tsx',
  'editor/legend/LegendPreview.tsx',
])

/** 这些目录内部互相 import 也不行：view/ 是纯渲染，不许反向依赖编辑器 */
const VIEW_DIR = 'view'

const EXTS = ['', '.ts', '.tsx', '.css', '/index.ts', '/index.tsx']

const rel = (abs) => relative(SRC, abs).replace(/\\/g, '/')

function resolveSpec(fromFile, spec) {
  const base = resolve(dirname(fromFile), spec)
  for (const ext of EXTS) {
    const cand = base + ext
    if (existsSync(cand) && statSync(cand).isFile()) return cand
  }
  return null
}

/** BFS，返回 { file: 父文件 }，用来拼出"谁把它引进来的" */
function graph(entry) {
  const start = resolve(SRC, entry)
  const parent = new Map([[start, null]])
  const queue = [start]
  while (queue.length) {
    const file = queue.shift()
    if (!/\.(ts|tsx)$/.test(file)) continue
    const text = readFileSync(file, 'utf8')
    const re = /(?:from\s+|import\s+)['"](\.[^'"]+)['"]/g
    let m
    while ((m = re.exec(text))) {
      const target = resolveSpec(file, m[1])
      if (target && !parent.has(target)) {
        parent.set(target, file)
        queue.push(target)
      }
    }
  }
  return parent
}

/** 从某个文件回溯到入口，拼成 "a -> b -> c" */
function chain(parent, file) {
  const path = []
  for (let at = file; at; at = parent.get(at)) path.unshift(rel(at))
  return path.join('\n      -> ')
}

const problems = []

for (const entry of READONLY_ENTRIES) {
  const full = resolve(SRC, entry)
  if (!existsSync(full)) {
    problems.push(`入口不存在：${entry}（改了目录就同步改这个脚本）`)
    continue
  }
  const parent = graph(entry)
  const allow = entry === PLUGIN_ENTRY ? PLUGIN_IMPORT_ALLOW : new Set()
  for (const file of parent.keys()) {
    const name = rel(file)
    if (!name.startsWith('editor/')) continue
    if (allow.has(name)) continue
    problems.push(`只读入口拖进了编辑层：${entry}\n      -> ${chain(parent, file)}`)
  }
}

/** view/ 自身反向依赖：任何 view 文件 import editor/ 都算破线 */
for (const file of walk(resolve(SRC, VIEW_DIR))) {
  if (!/\.(ts|tsx)$/.test(file)) continue
  const text = readFileSync(file, 'utf8')
  const re = /(?:from\s+|import\s+)['"](\.[^'"]+)['"]/g
  let m
  while ((m = re.exec(text))) {
    const target = resolveSpec(file, m[1])
    if (target && rel(target).startsWith('editor/')) {
      problems.push(`view/ 反向依赖编辑层：${rel(file)} -> ${rel(target)}`)
    }
  }
}

function walk(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

if (problems.length) {
  console.error('分层检查没过：')
  for (const problem of problems) console.error(`  · ${problem}`)
  process.exit(1)
}

console.log(`分层 OK：${READONLY_ENTRIES.join(' / ')} 的闭包里没有 editor/（插件页只放行渲染表单那几个文件）`)