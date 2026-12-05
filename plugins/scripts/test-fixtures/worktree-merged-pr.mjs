import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function mockCleanupPr(bin, input) {
  const records = Array.isArray(input) ? input : [input]
  const rules = records.map(({ head, merge = head, branch = 'agent/plugin-feature', number = 2539, targetStatus = 0 }) => {
    const metadata = ['MERGED', branch, head, 'main', merge].join('\t')
    return `  'pr list --repo github.com/example/fixture --state merged --base main --head ${branch} '*) printf '%s\\t%s\\n' '${head}' '${number}' ;;
  'pr view ${number} --repo github.com/example/fixture '*) printf '%s\\n' '${metadata}'; exit ${targetStatus} ;;
  'pr view ${number} '*mergeCommit,url*) printf '%s\\t%s\\n' '${metadata}' "https://github.com/\${GH_REPO:-example/fixture}/pull/${number}" ;;
  'pr view ${number} '*) printf '%s\\n' '${metadata}' ;;`
  }).join('\n')
  const associations = records.flatMap(({ parallel = [] }) => parallel).map((entry) => entry.join('\t')).join('\n')
  const apiStatus = records.find((record) => record.apiStatus)?.apiStatus ?? 0
  writeFileSync(join(bin, 'gh'), `#!/bin/sh
case "$*" in
  *'--json state -q .state'*) printf '%s\\n' MERGED ;;
${rules}
  'pr list '*) exit 0 ;;
  api\\ *) printf '%s\\n' '${associations}'; exit ${apiStatus} ;;
  *) exit 70 ;;
esac
`, { mode: 0o755 })
}
