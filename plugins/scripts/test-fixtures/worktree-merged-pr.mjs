import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function mockCleanupPr(bin, { head, merge = head, branch = 'agent/plugin-feature', number = 2539, parallel = [], apiStatus = 0, targetStatus = 0 }) {
  const metadata = ['MERGED', branch, head, 'main', merge].join('\t')
  const associations = parallel.map((entry) => entry.join('\t')).join('\n')
  writeFileSync(join(bin, 'gh'), `#!/bin/sh
case "$*" in
  *'--json state -q .state'*) printf '%s\\n' MERGED ;;
  'pr view ${number} --repo github.com/example/fixture '*) printf '%s\\n' '${metadata}'; exit ${targetStatus} ;;
  'pr view ${number} '*mergeCommit,url*) printf '%s\\t%s\\n' '${metadata}' "https://github.com/\${GH_REPO:-example/fixture}/pull/${number}" ;;
  'pr view ${number} '*) printf '%s\\n' '${metadata}' ;;
  api\\ *) printf '%s\\n' '${associations}'; exit ${apiStatus} ;;
  *) exit 70 ;;
esac
`, { mode: 0o755 })
}
