#!/usr/bin/env node
// Stands in for llama-server. Text with "long" of more than 100 characters is refused, "crash" ends the process.
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'

const arg = (name) => process.argv[process.argv.indexOf(name) + 1]
if (arg('-m').includes('broken')) process.exit(3)
if (process.env.PID_FILE) writeFileSync(process.env.PID_FILE, String(process.pid))
createServer(async (request, response) => {
  if (request.url === '/health') return response.end('{}')
  let body = ''
  for await (const part of request) body += part
  const { input } = JSON.parse(body)
  if (input.includes('crash')) process.exit(1)
  if (input.some((text) => text.includes('long') && text.length > 100)) {
    response.statusCode = 400
    return response.end('{"error":{"message":"input is too large"}}')
  }
  // Out of order, and not normalised.
  const data = input.map((text, index) => ({ index, embedding: [text.length, 0, 0, 1] })).reverse()
  response.end(JSON.stringify({ data }))
}).listen(arg('--host'))
