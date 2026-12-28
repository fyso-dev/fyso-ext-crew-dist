// Explicit local observation. Crew itself verifies ownership, revision and record eligibility.
'use strict'
const lib = require('./lib.cjs')

lib.main(() => {
  const message = lib.unsupported()
  if (message) throw Error(message)
  const root = lib.root()
  lib.supervise(root, lib.ensurePackage(root), ['audit','--record'], lib.baseEnv())
})
