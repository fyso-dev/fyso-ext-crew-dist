// Health check. `doctor.cjs ready` is the readiness probe: only the socket's refusal.
// Messages are English: the slot gives a check no language. No value of the environment is printed
// except public addresses.
'use strict'
const {spawnSync} = require('node:child_process')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const lib = require('./lib.cjs')

const status = options => new Promise(resolve => {
  const request = http.get({timeout:5000, ...options}, response => { response.resume(); resolve(response.statusCode) })
  request.on('timeout', () => request.destroy())
  request.on('error', () => resolve(null))
})

async function socket() {
  const code = await status({socketPath:process.env.FYSO_EXT_SOCKET, path:'/'})
  if (code === null) throw Error('Crew does not answer on its socket: check the ext-crew process (mise run logs)')
  if (code !== 403) throw Error(`Crew's socket answered ${code} to a request without identity; it must answer 403`)
  return 'Crew answers on its private socket and refuses requests without identity'
}

function origin() {
  const url = new URL(lib.webOrigin(lib.root(), process.env))
  if (url.protocol !== 'https:' && url.hostname !== 'localhost' && !url.hostname.endsWith('.localhost'))
    throw Error(`${url.origin} is not a secure browser origin, so Crew refuses to start: use an HTTPS provider extension, or a web_domain of localhost or ending in .localhost`)
  return `secure origin ${url.origin}`
}

// Asked with the environment Crew's agents get. Its output names the account, so none is printed.
function claude() {
  const found = String(process.env.PATH).split(path.delimiter).some(directory => {
    try { fs.accessSync(path.join(directory, 'claude'), fs.constants.X_OK); return true } catch { return false }
  })
  if (!found) throw Error('claude is not on PATH: install Claude Code and sign in (claude login)')
  const {stdout} = spawnSync('claude', ['auth','status'], {cwd:lib.root(), env:lib.baseEnv(), encoding:'utf8', timeout:15000, killSignal:'SIGKILL'})
  let loggedIn
  try { loggedIn = JSON.parse(stdout).loggedIn } catch {}
  if (loggedIn === false) throw Error('claude is not signed in: run claude login as the user that runs this project')
  if (loggedIn !== true) throw Error('could not check the Claude sign-in: run claude auth status, and update Claude Code if it has no such command')
  return 'claude is on PATH and signed in'
}

function node() {
  if (Number(process.versions.node.split('.')[0]) < 22) throw Error(`Crew needs Node 22 or later, found ${process.versions.node}`)
  return `Node ${process.versions.node}`
}

async function dagu() {
  const code = await status({host:'127.0.0.1', port:process.env.FYSO_DAGU_PORT, path:'/api/v1/health'})
  if (code === null || code >= 500) throw Error("the project's Dagu is not reachable: start the project (mise run up)")
  return "the project's Dagu is reachable"
}

function packaged() {
  const {version,commit} = lib.verifyPackage(lib.root()).manifest
  const revision = /^[a-f0-9]{40}$/.test(commit) ? ' (Crew ' + commit.slice(0,12) + ')' : ''
  return `package ${version} matches its digest` + revision
}

const allow = "mise run ext:update crew -- -d 'crew_agent_commands=node --test,npm test'"

/** What stage agents may run, as Crew itself reads .crew/workflow.json. */
async function agentCommands() {
  const root = lib.root(), crew = path.join(root, '.crew')
  if (!fs.existsSync(crew)) return
  const {readWorkflow} = await lib.crewModule(root, 'crew-ui/task-status.mjs')
  const {flowPolicy, taskWorkflowError} = await readWorkflow(crew)
  if (taskWorkflowError) throw Error(`.crew/workflow.json is invalid or unreadable; Crew says: ${taskWorkflowError}`)
  if (flowPolicy.agentCommands) return `stage agents may run: ${flowPolicy.agentCommands.join(', ')}`
  let flows
  try { flows = Object.keys(JSON.parse(fs.readFileSync(path.join(crew, 'flows.json'), 'utf8'))).length } catch {}
  if (flows) return `NOTICE: no command is allowed to stage agents, so they cannot run tests. A command you allow runs code the agent wrote, with all this user can do. To allow some: ${allow}`
}

async function run(checks) {
  for (const check of checks) {
    try {
      const result = await check()
      if (result) console.log(`crew: ${result}`)
    } catch (error) {
      console.error(`crew: ${error.message}`)
      process.exitCode = 1
    }
  }
}

const message = lib.unsupported()
if (message) {
  console.error(message)
  process.exitCode = 1
} else if (process.argv[2] === 'ready') run([socket])
else {
  if (process.env.FYSO_EXT_CREW_APPROVALS === '1')
    console.log('crew: browser approvals are on: any process of this user, agents included, can reach the socket and decide')
  run([packaged, node, origin, claude, socket, dagu, agentCommands])
}
