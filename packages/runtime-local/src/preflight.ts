import type { Buffer } from 'node:buffer'
import { StringDecoder } from 'node:string_decoder'
import { maxSkillBytes } from './workflow'

export interface PackageFinding {
  path: string
  line?: number
  code: 'credential' | 'skill' | 'dependencies' | 'metadata' | 'registry_path' | 'registry_limit'
  field?: string
  message: string
}

// Match explicit values, not declarations, environment references or template expressions.
const credential = /-----BEGIN (?:[A-Z0-9 ]{1,40} )?PRIVATE KEY-----|\b(?:(?:sk-|gh[pousr]_|github_pat_)[\w-]{20}|npm_[a-z0-9]{32})|\bBearer[ \t]{1,16}[\w.+/-]{16}|(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|_token|password)["']?[ \t]{0,16}[:=][ \t]{0,16}["']?[\w+/-]{12}/i

function lineBreaks(text: string) {
  let count = 0
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1))
    count++
  return count
}

// Inspect the same chunks we hash and copy. Keep a bounded overlap for matches
// crossing stream boundaries and report at most one credential location per file.
export function inspectFile(path: string, skill: boolean, findings: PackageFinding[]) {
  const decoder = new StringDecoder('utf8')
  let tail = ''
  let line = 1
  let bytes = 0
  let content = false
  let placeholder = false
  let flagged = false
  function scan(value: string) {
    const text = tail + value
    if (skill) {
      content ||= /\S/.test(value)
      placeholder ||= text.includes('此技能的专业步骤尚待作者补充。')
    }
    if (!flagged) {
      const match = credential.exec(text)
      if (match) {
        flagged = true
        findings.push({
          code: 'credential',
          path,
          line: line + lineBreaks(text.slice(0, match.index)),
          message: '疑似包含凭据或私钥，请移除明文，改用本机配置',
        })
      }
    }
    tail = text.slice(-128)
    line += lineBreaks(text.slice(0, -128))
  }
  return {
    write(chunk: Buffer) {
      bytes += chunk.length
      scan(decoder.write(chunk))
    },
    end() {
      scan(decoder.end())
      if (skill && (bytes > maxSkillBytes || !content || placeholder)) {
        findings.push({
          code: 'skill',
          path,
          message: bytes > maxSkillBytes
            ? '技能超过工作台读取上限 256 KiB，请精简指引'
            : '技能为空或仍含导入占位说明，请补齐或移除',
        })
      }
    },
  }
}
