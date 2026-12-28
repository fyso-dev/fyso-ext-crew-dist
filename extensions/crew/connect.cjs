// Connection hook: the bots of the Crew department become Crew role files, the first install gets
// a delivery flow, and the answer crew_agent_commands reaches .crew/workflow.json. Idempotent. Crew
// owns the roles it generated (crew roles import).
'use strict'
const {spawnSync} = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const lib = require('./lib.cjs')
const hosted = require('./hosted.cjs')
const automatic = process.argv[2] === '--committed-team'
let revision
function unsaved() {
  throw Object.assign(Error('crew: team and instructions must match committed regular files. Finish the edit, then run mise run crew:sync-roles.'),{code:'UNSAVED'})
}

const department = 'Crew'
const names = {'crew developer':'developer', 'crew reviewer':'reviewer', 'crew qa':'qa'}
const slug = value => String(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
// What `crew roles import` refuses. One offending role rejects the whole import, so it is left out here.
const reserved = ['supervisor','operator','owner','tool-maker']
const stewards = ['crew-steward','crew-improve']
const limits = {roles:50, instructions:64 * 1024, document:1024 * 1024}
const control = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/
const text = value => String(value).replace(/\r\n?/g, '\n')
const documentOf = roles => JSON.stringify({version:1, source:'fyso', roles})
// The framework writes `{ file: ${FYSO_ROOT}/... }`, which is not YAML until the variable is replaced.
const rootVariable = '${FYSO_ROOT}', rootMarker = '__FYSO_PATH_ROOT__'

const flow = {delivery: [
  {status:'dev', agent:'developer', instruction:'Implement the task. Report the changed files and the verification evidence.'},
  {status:'review', agent:'reviewer', onRejected:'dev', maxReturns:2, instruction:'Review the change against the task. Reject with concrete findings.'},
  {status:'qa', agent:'qa', onRejected:'dev', maxReturns:2, instruction:'Verify the behavior by running it. Report the commands and results.'},
]}

const previousWorkflow = {
  labels: {planned:'Planned', dev:'Development', review:'Review', qa:'QA', waiting:'Waiting', blocked:'Blocked', done:'Done'},
  roles: {planned:'owner', dev:'developer', review:'reviewer', qa:'qa', waiting:'owner', blocked:'owner', done:'owner'},
  transitions: {
    planned:['dev','blocked','done'], dev:['review','waiting','blocked','done'], review:['qa','dev','waiting','blocked','done'],
    qa:['dev','waiting','blocked','done'], waiting:['dev','review','qa','blocked','done'], blocked:['planned','dev','review','qa','done'], done:[],
  },
  retry: {from:['review','qa'], to:'dev', limit:3, escalate:'blocked'},
}

// Manual status changes also have to pass review and QA. Waiting and blocked tasks resume at
// development or review, never beyond the missing review.
const workflow = {
  ...previousWorkflow,
  roles:Object.fromEntries(flow.delivery.map(({status,agent}) => [status,agent])),
  transitions:{
    unset:['planned','dev','blocked'], planned:['dev','blocked'], dev:['review','waiting','blocked'],
    review:['qa','dev','waiting','blocked'], qa:['dev','waiting','blocked','done'],
    waiting:['dev','review','blocked'], blocked:['planned','dev','review'], done:[],
  },
}

/** The soul as written, or the project file it names. */
function instructions(root, soul) {
  if (typeof soul?.file !== 'string') return soul
  if (revision) {
    const content = hosted.savedFile(root,path.resolve(root,soul.file),revision)
    if (content === null) unsaved()
    return content
  }
  const file = fs.realpathSync(path.resolve(root, soul.file))
  if (!file.startsWith(fs.realpathSync(root) + path.sep)) throw Error(`crew: a bot's instructions file is outside the project: ${soul.file}`)
  return fs.readFileSync(file, 'utf8')
}

/** team.yaml as the framework applies it: the root variable stands for the project's path. */
function readTeam(root, file) {
  const yaml = require(path.join(root, 'framework/scripts/which.cjs')).yaml()
  const content = revision ? hosted.savedFile(root,file,revision) : fs.readFileSync(file,'utf8')
  if (content === null) unsaved()
  const text = content.replaceAll(rootVariable, rootMarker)
  return yaml.parse(text, (key, value) => typeof value === 'string' ? value.replaceAll(rootMarker, () => root) : value)
}

/** The department's bots as roles, or null without the department. A bot Crew would refuse is left out. */
function departmentRoles(root) {
  const file = path.join(root, 'project/bots/team.yaml')
  if (!fs.existsSync(file)) return null
  const bots = (readTeam(root, file)?.bots ?? []).filter(bot => bot?.team === department).map(bot => {
    const own = names[String(bot.name).toLowerCase()]
    return {bot, own:Boolean(own), name:own ?? slug(bot.name)}
  })
  if (!bots.length) return null
  return accepted(root, bots)
}

/** Steward session names, which Crew reserves: its own and the project's `stewardSessions`. */
function stewardNames(root) {
  let configured
  try { configured = JSON.parse(fs.readFileSync(path.join(root, '.crew/config.json'), 'utf8')).stewardSessions } catch {}
  return [...stewards, ...(Array.isArray(configured) ? configured : [])].map(name => String(name).toLowerCase())
}

/** The roles one import can carry, in team order. Every bot left out is named with its reason. */
function accepted(root, bots) {
  const refused = [...reserved, ...stewardNames(root)]
  const roles = new Map(), left = new Map()
  const leave = (bot, reason) => left.set(reason, [...left.get(reason) ?? [], JSON.stringify(String(bot.name))])
  // The department's own three come first: before a bot that slugs to the same, and before the limits.
  for (const entry of [...bots].sort((a, b) => b.own - a.own)) {
    const {bot, name} = entry
    if (!name || name.length > 80 || refused.includes(name) || [...roles.values()].some(role => role.name === name)) {
      leave(bot, 'the role name is empty, too long, reserved or taken by another bot')
      continue
    }
    const description = text(bot.title || bot.description || bot.name)
    const role = {name, description, instructions: text(instructions(root, bot.soul) || description)}
    if (control.test(role.description) || control.test(role.instructions)) leave(bot, 'its text has control characters')
    else if (Buffer.byteLength(role.instructions) > limits.instructions) leave(bot, 'its instructions are over 64 KiB')
    else if (roles.size === limits.roles) leave(bot, `an import carries at most ${limits.roles} roles`)
    else if (Buffer.byteLength(documentOf([...roles.values(), role])) > limits.document) leave(bot, 'an import carries at most 1 MiB')
    else roles.set(entry, role)
  }
  for (const [reason, listed] of left) console.error(`Warning: crew made no role for ${listed.join(', ')}: ${reason}.`)
  return bots.filter(entry => roles.has(entry)).map(entry => roles.get(entry))
}

function importRoles(root, roles) {
  const result = spawnSync(process.execPath, [path.join(lib.ensurePackage(root), 'crew.mjs'), 'roles', 'import', '-', '--state-root', root], {
    cwd:root, env:lib.baseEnv(), encoding:'utf8', input:documentOf(roles), timeout:60000,
  })
  let report
  try { report = JSON.parse(result.stdout) } catch {}
  if (![0,3].includes(result.status) || !Array.isArray(report?.conflicts)) {
    throw Error(`crew: roles import failed (exit ${result.status}): ${String(result.stderr).trim().slice(0, 500)}`)
  }
  const count = key => report[key]?.length ?? 0
  console.log(`crew: roles created ${count('created')}, updated ${count('updated')}, unchanged ${count('unchanged')}, removed ${count('removed')}`)
  if (report.conflicts.length) {
    const conflicting = report.conflicts.map(entry => entry?.name ?? entry?.role ?? entry).join(', ')
    console.error(`Warning: crew kept these roles as they are, because a person wrote or edited them: ${conflicting}`)
  }
}

const serialize = data => JSON.stringify(data, null, 2) + '\n'
/** The commands this hook last wrote to workflow.json, or null when it has written none. */
const appliedFile = root => path.join(root, '.data/ext/crew/agent-commands.json')
function applied(root) {
  try { return JSON.parse(fs.readFileSync(appliedFile(root), 'utf8')) } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

function writeNew(file, data, exclusive = false) {
  const temporary = `${file}.${process.pid}`
  fs.writeFileSync(temporary, serialize(data), {mode:0o600, flag:'wx'})
  try {
    if (exclusive) fs.linkSync(temporary,file)
    else fs.renameSync(temporary, file)
  } finally { fs.rmSync(temporary,{force:true}) }
}

// Only replace the exact previous pair of generated files. The list of permitted commands must
// match the extension's own receipt, even on the first upgrade. Preserve edited or removed files.
function upgradeDelivery(root) {
  if (!fs.existsSync(path.join(root,'.data/ext/crew/flow-initialized'))) return
  const rules = path.join(root,'.crew/workflow.json'), flows = path.join(root,'.crew/flows.json')
  for (const file of [rules,flows]) {
    const stat = fs.lstatSync(file,{throwIfNoEntry:false})
    if (!stat?.isFile() || stat.nlink !== 1) return
  }
  const commands = applied(root)
  const withCommands = rules => commands ? {...rules,flowPolicy:{agentCommands:commands}} : rules
  const untouched = () => fs.readFileSync(flows,'utf8') === serialize(flow) &&
    fs.readFileSync(rules,'utf8') === serialize(withCommands(previousWorkflow))
  if (!untouched()) return
  hosted.prepareAudit(root,false,true)
  if (!untouched()) return
  writeNew(rules,withCommands(workflow))
  console.log('crew: upgraded the default workflow to require review and QA before closing')
}

/** Once per project: after it was written, a person may change or delete the flow. */
function firstFlow(root) {
  const marker = path.join(root, '.data/ext/crew/flow-initialized')
  if (fs.existsSync(marker)) return
  const crew = path.join(root, '.crew')
  const flows = path.join(crew, 'flows.json'), rules = path.join(crew, 'workflow.json')
  let created = false
  for (const file of [flows,rules]) {
    const info = fs.lstatSync(file,{throwIfNoEntry:false})
    if (info && (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid())) {
      console.error('Warning: crew needs regular, owner-controlled workflow.json and flows.json. Both paths were kept.')
      return
    }
  }
  if (!fs.existsSync(flows)) {
    if (!['developer','reviewer','qa'].every(role => fs.existsSync(path.join(crew, 'agents', `${role}.md`)))) return
    if (!fs.existsSync(rules)) {
      writeNew(rules, workflow, true)
      created = true
    }
    else {
      // Ours from a start that stopped halfway: as written, or with the commands applied since.
      const commands = applied(root)
      const ours = [workflow, ...(commands ? [{...workflow, flowPolicy:{agentCommands:commands}}] : [])]
      if (!ours.map(serialize).includes(fs.readFileSync(rules, 'utf8'))) {
        console.error("Warning: crew did not add the delivery flow: .crew/workflow.json is the project's own")
        return
      }
    }
    writeNew(flows, flow, true)
    console.log('crew: added the delivery flow (developer, reviewer, qa)')
  }
  fs.mkdirSync(path.dirname(marker), {recursive:true})
  fs.writeFileSync(marker, '')
  return created
}

/**
 * The answer crew_agent_commands becomes flowPolicy.agentCommands. A list that is no longer the one
 * written here is a person's: it is kept. A refusal is reported and never stops the start.
 */
async function agentCommands(root) {
  const wanted = String(process.env.FYSO_EXT_CREW_AGENT_COMMANDS ?? '').split(',').map(command => command.trim()).filter(Boolean)
  const last = applied(root)
  if (!wanted.length && !last) return
  const rules = path.join(root, '.crew/workflow.json')
  if (!fs.existsSync(rules)) {
    if (wanted.length) console.log('crew: the agent commands are not set yet: there is no .crew/workflow.json')
    return
  }
  if (wanted.length) {
    const {parseFlowPolicy} = await lib.crewModule(root, 'crew-ui/flow-policy.mjs')
    try { parseFlowPolicy({agentCommands:wanted}, []) } catch (error) {
      console.error(`Warning: crew did not apply crew_agent_commands and left .crew/workflow.json as it was: ${error.message}`)
      return
    }
  }
  const stat = fs.lstatSync(rules)
  if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid()) {
    console.error('Warning: crew did not apply crew_agent_commands: .crew/workflow.json must be a regular, owner-controlled file')
    return
  }
  let config, policy, original
  try {
    original = fs.readFileSync(rules,'utf8')
    config = JSON.parse(original)
    policy = {...config.flowPolicy}
  } catch {
    console.error('Warning: crew did not apply crew_agent_commands: .crew/workflow.json cannot be read as JSON')
    return
  }
  const same = (one, two) => JSON.stringify(one) === JSON.stringify(two)
  const current = policy.agentCommands
  if (same(current ?? [], wanted)) {
    // Matching an answer by coincidence does not transfer ownership of a manual grant.
    if (last && !same(current,last)) fs.rmSync(appliedFile(root), {force:true})
    return
  }
  if (last ? !same(current, last) : current !== undefined) {
    console.error(`Warning: crew kept flowPolicy.agentCommands of .crew/workflow.json, because a person set or changed it there: it has ${JSON.stringify(current ?? [])}, and the answer crew_agent_commands asks for ${JSON.stringify(wanted)}`)
    return
  }
  if (wanted.length) policy.agentCommands = wanted
  else delete policy.agentCommands
  const {flowPolicy, ...rest} = config
  if (fs.lstatSync(rules).ino !== stat.ino || fs.readFileSync(rules,'utf8') !== original) {
    console.error('Warning: .crew/workflow.json changed during role sync. Check it before running mise run crew:sync-roles.')
    return
  }
  writeNew(rules, Object.keys(policy).length ? {...config, flowPolicy:policy} : rest)
  console.log(wanted.length ? `crew: stage agents may run: ${wanted.join(', ')}` : 'crew: stage agents may no longer run any command')
  if (!wanted.length) return fs.rmSync(appliedFile(root), {force:true})
  fs.mkdirSync(path.dirname(appliedFile(root)), {recursive:true})
  writeNew(appliedFile(root), wanted)
}

function syncRoles(root,roles) {
  if (!roles) return console.log(`crew: no ${department} department in project/bots/team.yaml; roles left as they are`)
  // An empty import would remove the roles of an earlier one.
  if (!roles.length) return console.log('crew: no bot of the department can be a role; roles left as they are')
  if (revision && hosted.revision(root) !== revision) unsaved()
  importRoles(root, roles)
  return firstFlow(root)
}

// A live service may still have the old environment after an update. On the very first flow
// only, honor an explicit grant if the committed Copier answer confirms it.
function confirmedGrant(root) {
  const answer = process.env.FYSO_EXT_CREW_AGENT_COMMANDS
  if (!answer || hosted.revision(root) !== revision) return false
  const saved = hosted.savedFile(root,path.join(root,'.copier-answers.ext-crew.yml'),revision)
  if (!saved) return false
  const yaml = require(path.join(root,'framework/scripts/which.cjs')).yaml()
  return yaml.parse(saved)?.crew_agent_commands === answer
}

lib.main(async () => {
  const message = lib.unsupported()
  if (message) return console.log(message)
  const root = lib.root()
  if (!fs.existsSync(path.join(root, '.crew'))) return console.log('crew: not initialized yet; roles are imported on the next start')
  if (!fs.lstatSync(path.join(root,'.crew')).isDirectory()) throw Error('crew: .crew must be a directory')
  if (automatic || fs.existsSync(path.join(root,'.git'))) revision = hosted.revision(root)
  let roles
  try { roles = departmentRoles(root) }
  catch (error) {
    if (automatic || error.code !== 'UNSAVED') throw error
    console.error('Warning: ' + error.message)
    // Pending team edits do not delay a separately requested command policy change.
    await agentCommands(root)
    hosted.recordAudit(root)
    return
  }
  if (!automatic) upgradeDelivery(root)
  // After the flow, which may be what creates workflow.json; and also without the department.
  const created = syncRoles(root,roles)
  if (!automatic || (created && confirmedGrant(root))) await agentCommands(root)
  hosted.recordAudit(root)
})
