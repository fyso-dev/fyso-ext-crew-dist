// Lifecycle glue for the local, project-owned Crew service.
'use strict'
const {spawn, spawnSync} = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const lib = require('./lib.cjs')

function git(root, ...args) {
  return spawnSync('git', ['--no-optional-locks','-c','core.fsmonitor=false',...args], {
    cwd:root, env:{PATH:process.env.PATH, GIT_NO_LAZY_FETCH:'1', GIT_ALLOW_PROTOCOL:''},
    timeout:5000, maxBuffer:8*1024*1024, stdio:['ignore','pipe','ignore'],
  })
}

// The previous beta left no install marker before the first department. Require its package,
// exact default config and ignore prefix. A flow marker on its own can belong to a custom flow.
const previous = '5533f41c3fb4e2edc61d69e97844d0c12841a381526836460c5e1cf73aeba8ac'
function previousHome(root, state, before, standardFlow) {
  if (!fs.existsSync(path.join(root,'.data/ext/crew',previous,'crew.mjs'))) return false
  const original = {name:path.basename(root), framework:lib.verifyPackage(root).manifest.version, purpose:''}
  if (before !== JSON.stringify(original,null,2)+'\n') return false
  const ignore = path.join(state,'.gitignore')
  if (!fs.lstatSync(ignore,{throwIfNoEntry:false})?.isFile() ||
      !fs.readFileSync(ignore,'utf8').startsWith('*\n/history/\n/debug/\n')) return false
  return standardFlow || !['workflow.json','flows.json'].some(name => fs.existsSync(path.join(state,name)))
}

function prepareAudit(root, fresh, standardFlow = false) {
  const state = path.join(root,'.crew'), file = path.join(state,'config.json')
  const dir = fs.lstatSync(state), info = fs.lstatSync(file,{throwIfNoEntry:false})
  if (!dir.isDirectory() || dir.mode & 0o077 || dir.uid !== process.getuid() ||
      !info?.isFile() || info.mode & 0o077 || info.uid !== dir.uid || info.nlink !== 1) return
  const before = fs.readFileSync(file,'utf8')
  if (!fresh && !previousHome(root,state,before,standardFlow)) return
  const tracked = git(root,'ls-files','--','.crew')
  const visible = git(root,'ls-files','--others','--exclude-standard','--','.crew')
  if (tracked.status !== 0 || tracked.stdout.length || visible.status !== 0 || visible.stdout.length ||
      git(root,'check-ignore','-q','--','.crew/config.json').status !== 0) return
  const config = JSON.parse(before)
  if (config.audit !== undefined && (!config.audit || typeof config.audit !== 'object' || Array.isArray(config.audit) ||
      Object.hasOwn(config.audit,'binding') || Object.hasOwn(config.audit,'privateState'))) return
  config.audit = {...config.audit,privateState:true}
  const tmp = path.join(state,'.config-audit-' + process.pid)
  fs.writeFileSync(tmp, JSON.stringify(config,null,2)+'\n',{flag:'wx',mode:0o600})
  try {
    if (fs.readFileSync(file,'utf8') === before && fs.lstatSync(file).ino === info.ino) fs.renameSync(tmp,file)
  } finally { fs.rmSync(tmp,{force:true}) }
}

function recordAudit(root) {
  const file = path.join(root,'.crew/config.json')
  if (!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile()) return
  let config
  try { config = JSON.parse(fs.readFileSync(file,'utf8')) } catch { return }
  if (config?.audit?.privateState !== true || Object.hasOwn(config.audit,'binding')) return
  const result = spawnSync(process.execPath,[path.join(lib.ensurePackage(root),'crew.mjs'),'audit','--record','--json','--state-root',root],{
    cwd:root, env:lib.baseEnv(), stdio:['ignore','pipe','ignore'], encoding:'utf8', timeout:30000, maxBuffer:4*1024*1024,
  })
  let report
  try { report = JSON.parse(result.stdout) } catch {}
  if (result.status === 0 && report?.recorded === true) return console.log('crew: project audit saved. See Status in Crew.')
  if (report?.lastAttempt?.state === 'dirty' && report.attemptRecorded)
    return console.log('crew: project has local changes. Run mise run crew:audit after committing or restoring them.')
  console.error('Warning: crew could not save a complete project audit. Run mise run crew:audit for details.')
}

function revision(root) {
  const head = git(root,'rev-parse','--verify','HEAD^{commit}')
  if (head.status !== 0) throw Error('crew: no committed team revision')
  return head.stdout.toString().trim()
}

// Read committed bytes only. A saved team can reference a separate instructions file, whose
// contents must belong to the same commit. Never follow a checkout alias into runtime data.
function savedFile(root, file, sha) {
  const name = path.relative(root,file)
  if (!name || name.startsWith('../') || path.isAbsolute(name) || /^(?:\.git|\.data|\.crew)\//.test(name) ||
      fs.existsSync(path.join(root,'.data/bot-architect/.lock'))) return null
  const entry = git(root,'--literal-pathspecs','ls-tree','-z',sha,'--',name)
  if (entry.status !== 0 || !/^100(?:644|755) blob [a-f0-9]+\t/.test(entry.stdout.toString())) return null
  const info = fs.lstatSync(file,{throwIfNoEntry:false})
  if (!info?.isFile() || info.nlink !== 1 || info.size > 8*1024*1024 ||
      fs.realpathSync(file) !== path.join(fs.realpathSync(root),name)) return null
  const saved = git(root,'cat-file','blob',sha+':'+name)
  return saved.status === 0 && saved.stdout.equals(fs.readFileSync(file)) ? saved.stdout.toString('utf8') : null
}

// Panel apply writes team.yaml under the bot-architect lock, then commits it. Reuse the existing
// connection hook only for the committed file after that lock is released. One child at a time.
function watchDepartment(root) {
  const team = 'project/bots/team.yaml', file = path.join(root,team)
  let timer, child
  function schedule() {
    clearTimeout(timer)
    timer = setTimeout(refresh,500).unref()
  }
  let retries = 0
  function refresh() {
    if (child || fs.existsSync(path.join(root,'.data/bot-architect/.lock'))) return schedule()
    try {
      if (savedFile(root,file,revision(root)) === null) {
        if (++retries < 12) schedule()
        return
      }
      const env = {...lib.baseEnv(), FYSO_ROOT:root, FYSO_EXT_CREW_AGENT_COMMANDS:process.env.FYSO_EXT_CREW_AGENT_COMMANDS || ''}
      child = spawn(process.execPath,[path.join(__dirname,'connect.cjs'),'--committed-team'], {cwd:root,env,stdio:['ignore','inherit','inherit']})
      child.on('error', () => console.error('crew: could not launch role sync'))
      child.on('close', code => {
        child = null
        if (code !== 0 && ++retries < 3) schedule()
        else if (code !== 0) console.error('crew: role sync failed. Run mise run crew:sync-roles for details.')
      })
    } catch (error) {
      console.error('crew: could not check the saved department: '+error.code)
    }
  }
  fs.watchFile(file, {interval:500,persistent:false}, () => { retries = 0; schedule() })
  return () => {
    clearTimeout(timer)
    fs.unwatchFile(file)
    child?.kill('SIGTERM')
  }
}

module.exports = {prepareAudit, recordAudit, revision, savedFile, watchDepartment}
