// Upstream's Claude stub, plus what the Lore tests need: the folder it runs in goes to
// <log>.folders.jsonl, a reply links a file, and a prompt with "edit-file" really edits a.txt.
const fs = require('node:fs')
const { join } = require('node:path')
const { randomUUID } = require('node:crypto')

const log = process.argv[2]
const note = (entry) =>
  fs.appendFileSync(
    `${log}.folders.jsonl`,
    `${JSON.stringify({ pid: process.pid, cwd: process.cwd(), args: process.argv.slice(3), ...entry })}\n`
  )
const write = process.stdout.write.bind(process.stdout)
let prompt = ''

function editFile(session_id) {
  const id = `toolu_${randomUUID()}`
  const file_path = join(process.cwd(), 'a.txt')
  fs.writeFileSync(file_path, 'edited by the agent\n')
  const frame = (type, content) =>
    write(
      `${JSON.stringify({
        type,
        uuid: randomUUID(),
        session_id,
        parent_tool_use_id: null,
        message: {
          id: randomUUID(),
          role: type,
          ...(type === 'assistant' ? { model: 'claude-fake' } : {}),
          content: [content]
        }
      })}\n`
    )
  frame('assistant', {
    type: 'tool_use',
    id,
    name: 'Edit',
    input: { file_path, old_string: 'one', new_string: 'edited by the agent' }
  })
  frame('user', { type: 'tool_result', tool_use_id: id, content: 'ok', is_error: false })
}

process.stdout.write = (chunk, ...rest) => {
  const text = String(chunk)
  if (text.includes('"isReplay":true')) {
    prompt = JSON.stringify(JSON.parse(text).message)
    note({ prompt })
  }
  if (text.includes('Stub reply.')) {
    const frame = JSON.parse(text)
    if (frame.type === 'assistant' && prompt.includes('edit-file')) {
      editFile(frame.session_id)
    }
    return write(
      text.replaceAll('Stub reply.', 'Stub reply. See [the note](only-in-copy.txt).'),
      ...rest
    )
  }
  return write(chunk, ...rest)
}
if (!process.argv.includes('--version') && !process.argv.includes('-v')) {
  note({})
}
require('../fixtures/structured-claude-stub.cjs')
