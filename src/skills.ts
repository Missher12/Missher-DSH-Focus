import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Session } from '@deepseek-ai/dsh-session'
import type { SkillRegistration } from '@deepseek-ai/dsh-skill'
import type { ToolExecutionSuccess } from '@deepseek-ai/dsh-tools'

const version: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

export const guidance = `DSH 执行增强 ${version}。遵循用户和项目约定。文件与验收明确的小改首轮并读必需文件，免列目录，改后跑指定检查。多步先定可验收成果，用原生清单推进，早查关键前提。续做先看现状，变更只重做和复验受影响项，沿用其余已通过检查。交付前三遍校对。先用最新要求核对成果，再用证据核实结论，最后检查答复是否如实。缺证据先查，不符就修，达标即停。复用可见技能和资料。故障先用已有证据，原因不明就复现，同因两次换方法。只要方案就给方案，旧清单仅供续做。`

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
  return session.deriveMessages().some(message => {
    const fromSkill = message.role === 'tool' && !message.isError
      || message.role === 'user' && message.source.kind === 'skill-invocation' && message.source.name === skill.name
    const previous = message.content[0]
    return fromSkill && message.content.length === 1 && previous?.type === 'text' && previous.text === rendered.text
  })
}
