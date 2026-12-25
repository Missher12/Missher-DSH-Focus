// 打包时生成离线说明。原始 README 和仓库插画不写回，失败或并行构建也不需要回滚。
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const dest = resolve(root, 'dist')
const npm = process.env.npm_execpath
if (!npm) throw Error('请用 npm run pack:offline 生成离线包')
mkdirSync(dest, { recursive: true })
const stage = mkdtempSync(join(dest, 'focus-'))
try {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const text = readFileSync(join(root, 'README.md'), 'utf8')
    .replace(/^!\[.*?\]\(docs\/images\/cover-v2\.png\)$/m, '**专注执行**　明确目标，按需调用技能，交付前三遍校对。')
    .replace(/^!\[.*?\]\(docs\/images\/usage-story\.png\)$/m, '整理资料时核对来源和计算。修改文稿时核对原文、改动与保留项。开发遇到失败时先复现，再修复并复跑原检查。')
    .replace(/^<sub>场景插画.*?<\/sub>\s*/m, '')
    .replace(/^!\[.*?\]\(docs\/images\/workflow-guide\.svg\)\s*/m, '')
    .replace(/^\[.*?\]\(docs\/images\/workflow-guide\.svg\)\s*/m, '')
    .replace('## 图解使用流程', '## 使用流程')
  if (/docs\/images\/|!\[[^\]]*\]\(|<img\b/i.test(text)) throw Error('离线说明仍有图片引用，请提供文字说明')
  for (const entry of ['package.json', ...manifest.files]) {
    if (entry !== 'README.md') cpSync(join(root, entry), join(stage, entry), {recursive:true})
  }
  writeFileSync(join(stage, 'README.md'), text)
  execFileSync(process.execPath, [npm, 'pack', '--ignore-scripts', '--pack-destination', dest],
    { cwd: stage, stdio: 'inherit' })
} finally {
  rmSync(stage, { recursive: true, force: true })
}
