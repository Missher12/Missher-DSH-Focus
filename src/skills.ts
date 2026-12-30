import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Session } from '@deepseek-ai/dsh-session'
import type { SkillRegistration } from '@deepseek-ai/dsh-skill'
import type { ToolExecutionSuccess } from '@deepseek-ai/dsh-tools'

const version: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

const review = '交付前三遍校对。先用最新要求核对成果，再用证据核实结论，最后检查答复是否如实。'
export const planningGuidance = `DSH 执行增强 ${version}。按宿主规划模式只准备方案，说明范围、风险和验收方法，等待批准。${review}`
export const guidance = `DSH 执行增强 ${version}。默认单会话，遵循用户和项目约定。只要方案就不执行。小事直办，多步先用原生清单列成果和验收。旧清单不授权。同因两次换方法。${review}改后复验，达标即停，受阻说明。`

function loadSkill(name: string): SkillRegistration {
  const path = fileURLToPath(new URL(`../skills/${name}/SKILL.md`, import.meta.url))
  const text = readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
  const parsed = /^---\nname: ([^\n]+)\ndescription: ([^\n]+)\n---\n+([\s\S]+)$/.exec(text)
  if (!parsed || parsed[1] !== name || !parsed[3].trim()) throw new Error(`内置技能文档格式无效：${name}`)
  return {
    name, description: parsed[2], content: `版本：${version}。\n\n${parsed[3]}`, path, source: 'bundled',
    invocation: { modelInvocable: true, userInvocable: true },
    resourceBase: { kind: 'directory', path: dirname(path) },
  }
}

export const bundledSkills = [
  'dsh-focus-planning', 'dsh-focus-execution', 'dsh-focus-testing',
  'dsh-focus-debugging', 'dsh-focus-review', 'dsh-focus-delivery',
].map(loadSkill)

/** 只认可本版技能的完整正文，压缩后的短回执不能充当正文。 */
export function hasVisibleSkillBody(session: Session, result: ToolExecutionSuccess): boolean {
  const value = result.value
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const skill = bundledSkills.find(item => item.name === value.name && item.content === value.content)
  const rendered = result.content[0]
  if (!skill || result.content.length !== 1 || rendered?.type !== 'text' || !rendered.text.includes(skill.content)) return false
  const messages = session.deriveMessages()
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!
    const fromSkill = message.role === 'tool' && !message.isError
      || message.role === 'user' && message.source.kind === 'skill-invocation' && message.source.name === skill.name
    const previous = message.content[0]
    if (fromSkill && message.content.length === 1 && previous?.type === 'text' && previous.text === rendered.text) return true
  }
  return false
}
