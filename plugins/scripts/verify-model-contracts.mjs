#!/usr/bin/env node
/**
 * Model capability contract verifier (H1).
 *
 * Modes:
 *   --audit  (default) admission-strict; coverage gaps reported, exit 0 if admission ok
 *   --strict           also fail on coverage_missing
 *   --json             machine-readable report on stdout
 *
 * Fail-closed usage:
 *   unknown flag / missing --specs-dir value / --audit + --strict → exit 2
 *   JSON mode: usage errors still emit pure JSON on stdout
 *
 * Malformed YAML / schema / registry / profile errors always exit 1.
 * Does not mutate runtime buildModelCatalog.
 * Does not call process.exit when imported (tests use parseArgs/runVerify).
 */
import { dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { verifyAutoServing } from './verify-auto-serving.mjs';
import { verifyCrossPluginModelAlignment } from './verify-cross-plugin-model-alignment.mjs';
import { getContractIndex } from '../plugins/omnimux/src/catalog/contract/index.js';
import { readBundledSnapshot } from '../plugins/omnimux/src/catalog/cloud/bundled.js';
import { usableSnapshotModels } from '../plugins/omnimux/src/catalog/cloud/view.js';
import { buildModelCatalog } from '../plugins/omnimux/src/catalog/list.js';
import { gatewayMembershipExemptionsList } from '../plugins/omnimux/src/catalog/serving/id-universe.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const contractEntry = join(root, 'plugins/omnimux/src/catalog/contract/index.js');
const thisFile = resolvePath(fileURLToPath(import.meta.url));

export const EXIT_OK = 0;
export const EXIT_FAIL = 1;
export const EXIT_USAGE = 2;

/**
 * Scan every projected model, operation, and effective_video variant in a built
 * catalog to verify option entries carry non-empty string labels.
 *
 * @param {object} catalog
 * @returns {object[]}
 */
export function verifyProjectedOptionLabels(catalog) {
  const issues = [];
  const models = Array.isArray(catalog?.models) ? catalog.models : [];
  const checkParameterMap = (modelId, prefix, parameters) => {
    if (!parameters || typeof parameters !== 'object') return;
    for (const [paramKey, paramDef] of Object.entries(parameters)) {
      if (!paramDef || typeof paramDef !== 'object' || !Array.isArray(paramDef.options)) continue;
      for (let i = 0; i < paramDef.options.length; i++) {
        const opt = paramDef.options[i];
        const hasLabel = opt !== null && typeof opt === 'object'
          && typeof opt.label === 'string' && opt.label.trim().length > 0;
        if (!hasLabel) {
          issues.push({
            level: 'error',
            code: 'projected_option_label_missing',
            modelId,
            path: `${prefix}.${paramKey}.options[${i}].label`,
            message: `Projected option in "${modelId}" (${prefix}.${paramKey}.options[${i}]) must carry a non-empty string label`,
          });
        }
      }
    }
  };

  for (const model of models) {
    if (!model || typeof model.id !== 'string') continue;
    checkParameterMap(model.id, 'parameters', model.parameters);
    for (const op of Array.isArray(model.operations) ? model.operations : []) {
      if (op?.id) {
        checkParameterMap(model.id, `operations.${op.id}.parameters`, op.parameters);
      }
    }
    for (const group of Array.isArray(model.channelGroups) ? model.channelGroups : []) {
      const groupId = group?.id ?? 'unknown';
      for (const op of Array.isArray(group?.effectiveOperations) ? group.effectiveOperations : []) {
        if (op?.id) {
          checkParameterMap(model.id, `channelGroups.${groupId}.effectiveOperations.${op.id}.parameters`, op.parameters);
        }
      }
    }
  }
  return issues;
}

/**
 * Scan model parameters to forbid hardcoded physical pixel dimensions (No-Concrete-Pixels Lint).
 * @param {object} index
 * @returns {object[]}
 */
export function verifyNoConcretePixels(index) {
  const issues = [];
  const pixelRegex = /^\d{3,5}x\d{3,5}$/i;
  const models = index?.all ? index.all() : (index?.byId ? Array.from(index.byId.values()) : []);
  for (const model of models) {
    if (!model.parameters || typeof model.parameters !== 'object') continue;
    for (const [paramKey, paramDef] of Object.entries(model.parameters)) {
      if (!paramDef || typeof paramDef !== 'object') continue;
      if (Array.isArray(paramDef.options)) {
        paramDef.options.forEach((opt, idx) => {
          const val = opt && typeof opt === 'object' && 'value' in opt ? opt.value : opt;
          if (typeof val === 'string' && pixelRegex.test(val.trim())) {
            issues.push({
              level: 'error',
              code: 'parameter_concrete_pixels_forbidden',
              modelId: model.id,
              path: `parameters.${paramKey}.options[${idx}].value`,
              file: model.sourceFile,
              message: `Physical pixel dimension "${val}" is forbidden in parameters.${paramKey}.options.value; use semantic tiers (e.g. 1K, 2K, 4K) instead`,
            });
          }
        });
      }
      if (typeof paramDef.defaultValue === 'string' && pixelRegex.test(paramDef.defaultValue.trim())) {
        issues.push({
          level: 'error',
          code: 'parameter_concrete_pixels_forbidden',
          modelId: model.id,
          path: `parameters.${paramKey}.defaultValue`,
          file: model.sourceFile,
          message: `Physical pixel dimension "${paramDef.defaultValue}" is forbidden in parameters.${paramKey}.defaultValue; use semantic tiers (e.g. 1K, 2K, 4K) instead`,
        });
      }
    }
  }
  return issues;
}

/**
 * Verify parameter dispatch closure for all live models against profile logicalFields (Parameter-Dispatch-Closure Lint).
 * @param {object} index
 * @param {object} profilesObj
 * @returns {object[]}
 */
export function verifyParameterDispatchClosure(index, profilesObj) {
  const issues = [];
  const profilesMap = new Map();
  const profilesList = Array.isArray(profilesObj?.profiles)
    ? profilesObj.profiles
    : Array.isArray(profilesObj)
      ? profilesObj
      : [];
  for (const p of profilesList) {
    if (p?.id) profilesMap.set(p.id, p);
  }

  const models = index?.all ? index.all() : (index?.byId ? Array.from(index.byId.values()) : []);
  for (const model of models) {
    const isModelLive = model.execution?.status === 'live';
    const liveOp = (model.operations ?? []).find((op) => op.execution?.status === 'live');
    if (!isModelLive && !liveOp) continue;

    const profileId = model.execution?.profileId || liveOp?.execution?.profileId;
    if (!profileId) continue;

    const profile = profilesMap.get(profileId);
    if (!profile) continue;

    const logicalFields = new Set(profile.logicalFields ?? []);
    if (!model.parameters || typeof model.parameters !== 'object') continue;

    for (const paramKey of Object.keys(model.parameters)) {
      if (!logicalFields.has(paramKey)) {
        issues.push({
          level: 'error',
          code: 'parameter_dispatch_closure_missing',
          modelId: model.id,
          path: `parameters.${paramKey}`,
          file: model.sourceFile,
          message: `Parameter "${paramKey}" declared by live model "${model.id}" is not registered in profile "${profileId}" logicalFields`,
        });
      }
    }
  }
  return issues;
}

/** Stable ascending comparator for model ids. */
function compareIds(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * @param {object[]} issues
 * @param {number} onSale
 * @param {number} contractListed
 * @param {string[]} missingContract
 * @param {string[]} exempt
 * @returns {object}
 */
function finishGateway(issues, onSale, contractListed, missingContract, exempt) {
  return {
    ok: issues.length === 0,
    exitCode: issues.length ? EXIT_FAIL : EXIT_OK,
    source: 'offline-bundled-snapshot',
    onlineVerified: false,
    onSale,
    contractListed,
    missingContract,
    exempt,
    issues,
  };
}

/**
 * Offline "contract listed ↔ gateway on sale" reconciliation (P1b truth split).
 *
 * `listedOperations` is the call-contract admission set: it says the hub can
 * call the model, not that the gateway sells it. The catalog's four lists are
 * already `on-sale ∩ contract`, so asserting "every catalog row is on sale"
 * against the same snapshot the catalog was built from is true by construction
 * — `verify-auto-serving.mjs` removed exactly that assertion as a tautology.
 * This gate pins the relationship the catalog *reports* instead:
 * `gateway.missingContract` must equal `bundled on-sale \ contract-listed`, with
 * the right-hand side recomputed here from the contract index (an independent
 * source), and a `gatewayMembershipExempt` waiver must not survive the snapshot
 * starting to sell that model.
 *
 * Fully offline: the bundled snapshot is a committed file, so no credential and
 * no network are involved.
 *
 * @param {{
 *   specsDir?: string,
 *   index?: object,
 *   bundled?: { snapshot?: object, code?: string },
 *   bundledDir?: string,
 *   catalog?: object,
 *   exemptions?: Array<{ modelId: string, reason: string }>,
 * }} [options]
 * @returns {{
 *   ok: boolean,
 *   exitCode: number,
 *   source: string,
 *   onlineVerified: boolean,
 *   onSale: number,
 *   contractListed: number,
 *   missingContract: string[],
 *   exempt: string[],
 *   issues: object[],
 * }}
 */
export function verifyGatewayMembership(options = {}) {
  const issues = [];
  const error = (code, message, modelId) => {
    const issue = { level: 'error', code: `gateway_${code}`, message };
    if (modelId) issue.modelId = modelId;
    issues.push(issue);
  };

  let index = options.index;
  if (!index) {
    try {
      index = getContractIndex(options.specsDir);
    } catch (err) {
      error('contract_index_unavailable', `Contract index unavailable: ${err?.message ?? err}`);
      return finishGateway(issues, 0, 0, [], []);
    }
  }

  const read = options.bundled ?? readBundledSnapshot(options.bundledDir);
  if (!read?.snapshot) {
    error('snapshot_unreadable', `Bundled gateway snapshot is not usable: ${read?.code ?? 'unknown'}`);
    return finishGateway(issues, 0, 0, [], []);
  }
  const onSale = new Set(usableSnapshotModels(read.snapshot).keys());
  if (onSale.size === 0) {
    error('snapshot_empty', 'Bundled gateway snapshot lists no sellable model');
    return finishGateway(issues, 0, 0, [], []);
  }

  const contractListed = new Set();
  const models = index?.all ? index.all() : [];
  for (const model of models) {
    const operations = Array.isArray(model?.operations) ? model.operations : [];
    for (const operation of operations) {
      if (operation?.listed === true) contractListed.add(model.id);
    }
  }
  // Gateway Contract v2: an executable operation is a callable contract even
  // when the local adapter profile is missing. adapterUnsupported is reported
  // separately by the catalog; this membership gate must not conflate the two.
  for (const snapshotModel of Array.isArray(read.snapshot?.models) ? read.snapshot.models : []) {
    const contract = snapshotModel?.contract;
    if (contract?.schemaVersion !== '2.0') continue;
    if ((Array.isArray(contract.operations) ? contract.operations : []).some((operation) => operation?.executable === true)) {
      contractListed.add(snapshotModel.id);
    }
  }

  let catalog = options.catalog;
  if (!catalog) {
    try {
      catalog = buildModelCatalog({ snapshot: read.snapshot });
    } catch (err) {
      error('catalog_unavailable', `Catalog could not be built from the bundled snapshot: ${err?.message ?? err}`);
      return finishGateway(issues, onSale.size, contractListed.size, [], []);
    }
  }
  const reported = Array.isArray(catalog?.gateway?.missingContract) ? catalog.gateway.missingContract : null;
  if (!reported) {
    error('catalog_summary_missing', 'Catalog does not expose gateway.missingContract');
    return finishGateway(issues, onSale.size, contractListed.size, [], []);
  }

  const expected = [];
  for (const id of onSale) {
    if (!contractListed.has(id)) expected.push(id);
  }
  expected.sort(compareIds);
  const reportedSorted = Array.from(reported).sort(compareIds);

  if (expected.join('\n') !== reportedSorted.join('\n')) {
    error(
      'missing_contract_drift',
      'catalog.gateway.missingContract must equal (bundled on-sale minus contract-listed): '
        + `expected [${expected.join(', ')}] but the catalog reported [${reportedSorted.join(', ')}]`,
    );
  }

  for (const id of reportedSorted) {
    if (!onSale.has(id)) {
      error(
        'missing_contract_not_on_sale',
        `Reported as missing a contract but the bundled snapshot does not sell it: ${id}`,
        id,
      );
    }
    if (contractListed.has(id)) {
      error(
        'missing_contract_all_contracted',
        `Reported as missing a contract but it has a listed operation: ${id}`,
        id,
      );
    }
  }

  const exemptions = options.exemptions ?? gatewayMembershipExemptionsList();
  const exemptIds = [];
  for (const row of Array.isArray(exemptions) ? exemptions : []) {
    const id = typeof row?.modelId === 'string' ? row.modelId : '';
    if (!id) continue;
    exemptIds.push(id);
    if (onSale.has(id)) {
      error(
        'exempt_now_sold',
        `gatewayMembershipExempt waiver for "${id}" is stale: the bundled snapshot now sells it, `
          + 'so the waiver must be removed from auto-serving-manifest.json',
        id,
      );
    }
  }

  return finishGateway(issues, onSale.size, contractListed.size, reportedSorted, exemptIds);
}

/**
 * @param {string[]} argv
 * @returns {{
 *   help?: boolean,
 *   mode: 'audit'|'strict',
 *   json: boolean,
 *   specsDir?: string,
 *   strict: boolean,
 *   usageError?: string,
 *   exitCode?: number,
 * }}
 */
export function parseArgs(argv = process.argv.slice(2)) {
  let mode = /** @type {'audit'|'strict'|null} */ (null);
  let json = false;
  /** @type {string|undefined} */
  let specsDir;
  /** @type {string|undefined} */
  let usageError;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--strict') {
      if (mode === 'audit') {
        usageError = 'conflicting flags: --audit and --strict are mutually exclusive';
        break;
      }
      mode = 'strict';
    } else if (a === '--audit') {
      if (mode === 'strict') {
        usageError = 'conflicting flags: --audit and --strict are mutually exclusive';
        break;
      }
      mode = 'audit';
    } else if (a === '--json') {
      json = true;
    } else if (a === '--specs-dir') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        usageError = '--specs-dir requires a path value';
        break;
      }
      specsDir = next;
      i++;
    } else if (a === '--help' || a === '-h') {
      return { help: true, mode: mode ?? 'audit', json, specsDir, strict: (mode ?? 'audit') === 'strict' };
    } else if (a.startsWith('-')) {
      usageError = `unknown flag: ${a}`;
      break;
    } else {
      usageError = `unexpected argument: ${a}`;
      break;
    }
  }

  if (usageError) {
    return {
      help: false,
      mode: mode ?? 'audit',
      json,
      specsDir,
      strict: (mode ?? 'audit') === 'strict',
      usageError,
      exitCode: EXIT_USAGE,
    };
  }

  const resolved = mode ?? 'audit';
  return {
    help: false,
    mode: resolved,
    json,
    specsDir,
    strict: resolved === 'strict',
  };
}

function printHelp(stream = process.stdout) {
  stream.write(`Usage: node scripts/verify-model-contracts.mjs [--audit|--strict] [--json] [--specs-dir <path>]

  --audit       Admission-strict + coverage audit (default; H1 CI)
  --strict      Also fail when runtime ids lack YAML (H2+)
  --json        Print full report JSON (usage errors also JSON)
  --specs-dir   Override specs directory (value required)
  --help, -h    Show help

  Exit codes:
    0  ok
    1  admission/coverage failure
    2  usage error (unknown flag, missing value, audit+strict)
`);
}

/**
 * @param {string} message
 * @param {boolean} json
 * @returns {{ exitCode: number, usageError: string, ok: false }}
 */
function usageFailure(message, json) {
  const payload = {
    ok: false,
    exitCode: EXIT_USAGE,
    code: 'cli_usage_error',
    usageError: message,
    message,
  };
  if (json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    process.stderr.write(`error: ${message}\n`);
    printHelp(process.stderr);
  }
  return { ...payload, help: false };
}

/**
 * @param {{
 *   mode?: string,
 *   strict?: boolean,
 *   json?: boolean,
 *   specsDir?: string,
 *   help?: boolean,
 *   usageError?: string,
 *   exitCode?: number,
 * }} opts
 * @param {{ verifyContracts?: Function, verifyAutoServing?: Function, verifyCrossPluginModelAlignment?: Function, verifyGatewayMembership?: Function }} [deps]
 */
export async function runVerify(opts = {}, deps = {}) {
  if (opts.usageError || opts.exitCode === EXIT_USAGE) {
    return usageFailure(opts.usageError ?? 'invalid arguments', Boolean(opts.json));
  }

  if (opts.help) {
    printHelp();
    return { exitCode: EXIT_OK, help: true, ok: true };
  }

  const mod = deps.verifyContracts
    ? { verifyContracts: deps.verifyContracts }
    : await import(pathToFileURL(contractEntry).href);

  const contractReport = mod.verifyContracts({
    specsDir: opts.specsDir,
    strict: Boolean(opts.strict) || opts.mode === 'strict',
  });
  const autoServing = (deps.verifyAutoServing ?? verifyAutoServing)({ specsDir: opts.specsDir });
  const crossPlugin = (deps.verifyCrossPluginModelAlignment ?? verifyCrossPluginModelAlignment)({
    specsDir: opts.specsDir,
    strict: Boolean(opts.strict) || opts.mode === 'strict',
  });
  const gatewayMembership = (deps.verifyGatewayMembership ?? verifyGatewayMembership)({
    specsDir: opts.specsDir,
  });

  let extraGateIssues = [];
  try {
    const index = mod.getContractIndex ? mod.getContractIndex(opts.specsDir) : null;
    const profiles = mod.loadAdapterProfiles ? mod.loadAdapterProfiles() : null;
    if (index) {
      extraGateIssues.push(...verifyNoConcretePixels(index));
      if (profiles) {
        extraGateIssues.push(...verifyParameterDispatchClosure(index, profiles));
      }
    }
    if (!deps.verifyContracts) {
      const bundledRead = readBundledSnapshot();
      if (bundledRead?.snapshot) {
        const catalog = buildModelCatalog({
          ...(index ? { contractIndex: index } : {}),
          snapshot: bundledRead.snapshot,
        });
        extraGateIssues.push(...verifyProjectedOptionLabels(catalog));
      }
    }
  } catch (_e) {
    // contractReport already catches core errors
  }

  const hasGateError = extraGateIssues.some((i) => i.level === 'error');
  const mergedIssues = [
    ...(contractReport.issues ?? []),
    ...autoServing.issues,
    ...crossPlugin.issues,
    ...gatewayMembership.issues,
    ...extraGateIssues,
  ];
  const seenKeys = new Set();
  const dedupedIssues = [];
  for (const iss of mergedIssues) {
    const k = `${iss.code}|${iss.modelId ?? ''}|${iss.path ?? ''}|${iss.message}`;
    if (!seenKeys.has(k)) {
      seenKeys.add(k);
      dedupedIssues.push(iss);
    }
  }

  const isOverallOk = contractReport.ok && autoServing.ok && crossPlugin.ok && gatewayMembership.ok && !hasGateError;
  const resolvedExitCode = !isOverallOk ? EXIT_FAIL : (contractReport.exitCode ?? EXIT_OK);

  const report = {
    ...contractReport,
    ok: isOverallOk,
    exitCode: resolvedExitCode,
    autoServing,
    crossPlugin,
    gatewayMembership,
    issues: dedupedIssues,
  };

  const listedOperations = report.listedOperations ?? report.coverage?.listedOperations ?? [];
  const listedIds = report.listedIds ?? report.coverage?.listedIds ?? [];

  const schemaVersion = report.schemaVersion ?? '1.1';

  if (opts.json) {
    // Strip non-JSON-safe / oversized diagnostic noise for stable machine output.
    // Canonical schemaVersion only — never emit model-capability root `version`.
    const jsonReport = {
      ok: report.ok,
      mode: report.mode,
      schemaVersion,
      contentFingerprint: report.contentFingerprint,
      exitCode: report.exitCode,
      autoServing,
      crossPlugin,
      gatewayMembership,
      admission: {
        ok: report.admission?.ok,
        errorCount: report.admission?.errorCount ?? 0,
        warningCount: report.admission?.warningCount ?? 0,
        issues: (report.admission?.issues ?? []).filter((i) => i.level === 'error' || i.level === 'warning'),
      },
      coverage: {
        runtimeCount: report.coverage?.runtimeCount,
        contractCount: report.coverage?.contractCount,
        missingCount: report.coverage?.missingCount,
        extraCount: report.coverage?.extraCount,
        missingInYaml: report.coverage?.missingInYaml ?? [],
        extraInYaml: report.coverage?.extraInYaml ?? [],
        listedOperations: listedOperations,
        listedOperationCount: listedOperations.length,
        listedIds,
        listedModelIds: report.listedModelIds ?? report.coverage?.listedModelIds ?? listedIds,
      },
      dispositions: {
        total: report.dispositions?.total ?? 0,
        byDisposition: report.dispositions?.byDisposition ?? {},
        forbiddenListed: report.dispositions?.forbiddenListed ?? [],
        unresolvedDispositions: report.dispositions?.unresolvedDispositions ?? [],
      },
      defaultsByOperation: report.defaultsByOperation ?? {},
      listedOperations,
      listedIds,
      listedModelIds: report.listedModelIds ?? report.coverage?.listedModelIds ?? listedIds,
      issues: (report.issues ?? []).filter(
        (i) =>
          i.level === 'error' ||
          (i.level === 'warning' &&
            /^(coverage_|disposition_|defaults_|cordis_|evidence_)/.test(i.code ?? '')),
      ),
    };
    process.stdout.write(`${JSON.stringify(jsonReport, null, 2)}\n`);
  } else {
    const cov = report.coverage ?? {};
    const adm = report.admission ?? {};
    const disp = report.dispositions ?? {};
    if (crossPlugin.notice) {
      process.stdout.write(`${crossPlugin.notice}\n`);
    }
    process.stdout.write(
      [
        `model-contracts mode=${report.mode} ok=${report.ok}`,
        `auto-serving offline ok=${autoServing.ok} registered=${autoServing.registeredCount}`,
        `cross-plugin offline ok=${crossPlugin.ok} whitelistChecked=${crossPlugin.alignment?.whitelistModelsChecked ?? 0}`,
        `gateway-membership offline ok=${gatewayMembership.ok} onSale=${gatewayMembership.onSale} contractListed=${gatewayMembership.contractListed} missingContract=${gatewayMembership.missingContract.length}`,
        `schemaVersion=${schemaVersion}`,
        `fingerprint=${report.contentFingerprint}`,
        `admission errors=${adm.errorCount ?? 0} warnings=${adm.warningCount ?? 0}`,
        `coverage runtime=${cov.runtimeCount ?? 0} contract=${cov.contractCount ?? 0} missing=${cov.missingCount ?? 0} extra=${cov.extraCount ?? 0}`,
        `dispositions total=${disp.total ?? 0} unresolved=${(disp.unresolvedDispositions ?? []).length} forbiddenListed=${(disp.forbiddenListed ?? []).length}`,
        `listedOperations=${listedOperations.length}`,
        `listedIds=${listedIds.length} (any-op model summary only; prefer listedOperations)`,
      ].join('\n') + '\n',
    );
    const errors = (report.issues ?? []).filter((i) => i.level === 'error');
    for (const iss of errors.slice(0, 40)) {
      process.stderr.write(
        `[error] ${iss.code}${iss.modelId ? ` model=${iss.modelId}` : ''}${iss.operationId ? ` op=${iss.operationId}` : ''}${iss.file ? ` file=${iss.file}` : ''}${iss.path ? ` path=${iss.path}` : ''}: ${iss.message}\n`,
      );
    }
    if (errors.length > 40) {
      process.stderr.write(`... and ${errors.length - 40} more errors\n`);
    }
    if (!opts.strict && (cov.missingCount ?? 0) > 0) {
      process.stdout.write(
        `coverage gaps (audit only): ${(cov.missingInYaml ?? []).slice(0, 12).join(', ')}${(cov.missingCount ?? 0) > 12 ? '…' : ''}\n`,
      );
    }
  }

  return {
    ...report,
    listedOperations,
    listedIds,
    exitCode: report.exitCode ?? (report.ok ? EXIT_OK : EXIT_FAIL),
  };
}

/**
 * True when this file is the process entry (Node ≥20.11 `import.meta.main`,
 * with argv path fallback for older runtimes). Never true when imported by tests.
 * @returns {boolean}
 */
function isCliEntry() {
  if (import.meta.main === true) return true;
  if (import.meta.main === false) return false;
  if (!process.argv[1]) return false;
  try {
    const argvResolved = resolvePath(process.argv[1]);
    if (argvResolved === thisFile) return true;
    if (import.meta.url === pathToFileURL(argvResolved).href) return true;
  } catch {
    return false;
  }
  return false;
}

if (isCliEntry()) {
  const opts = parseArgs();
  const report = await runVerify(opts);
  // Only the CLI entry uses process.exit; imported tests call runVerify/parseArgs.
  process.exit(report.exitCode ?? EXIT_OK);
}
