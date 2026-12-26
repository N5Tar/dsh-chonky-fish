import { callTool } from './turn-tool-client.js'
import { shellInstructions } from '../tool-socket.js'

function fail(error) {
  process.stderr.write(JSON.stringify({ error }) + '\n')
  process.exitCode = 1
}
async function main() {
  const [command, tool, extra] = process.argv.slice(2)
  if (!command || ['guide', 'help', '--help'].includes(command)) {
    console.log(shellInstructions('"$CHONKYFISH_ENV" check\n"$CHONKYFISH_ENV" install gh\nOnly GitHub CLI installation is supported. Requires owner confirmation.'))
    return
  }
  if (extra !== undefined || !(command === 'install' ? tool === 'gh' :
    ['check','list','diagnose','verify','jobs'].includes(command) && (!tool || ['git','gh'].includes(tool)))) {
    return fail('Expected check or install gh.')
  }
  const channel = process.env.CHONKYFISH_TASK_SOCKET
  if (!channel) return fail('FishEnv requires an authorized task connection.')
  await callTool('FishEnv', channel, command === 'install' ? 'env.install' : 'env.check', {}, fail)
}
main().catch(() => fail('FishEnv request failed. Check the current work turn.'))
