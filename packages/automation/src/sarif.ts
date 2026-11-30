import type { ProjectV1 } from '@iconforge/project-model';
import type { FixableDiagnostic } from './session.js';

const LEVEL = { error: 'error', warning: 'warning', info: 'note' } as const;

/** SARIF 2.1.0 log for GitHub code scanning: one run, one result per diagnostic, deterministic order. */
export function toSarif(project: ProjectV1, diagnostics: readonly FixableDiagnostic[],
  options: { artifactUri: string; toolVersion: string }): Record<string, unknown> {
  const names = new Map(project.icons.map(icon => [icon.id, icon.name]));
  const codes = [...new Set(diagnostics.map(diagnostic => diagnostic.code))].sort();
  const rules = codes.map(code => ({ id: code, name: code, shortDescription: { text: code },
    helpUri: 'https://iconforge.invalid/rules#' + code }));
  return {
    $schema: 'https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/schemas/sarif-schema-2.1.0.json',
    version: '2.1.0',
    runs: [{
      tool: { driver: { name: 'iconforge', version: options.toolVersion, rules } },
      artifacts: [{ location: { uri: options.artifactUri } }],
      results: diagnostics.map(diagnostic => {
        const iconId = diagnostic.location?.iconId;
        const iconName = iconId === undefined ? undefined : names.get(iconId);
        return {
          ruleId: diagnostic.code, ruleIndex: codes.indexOf(diagnostic.code), level: LEVEL[diagnostic.severity],
          message: { text: diagnostic.remediation ? `${diagnostic.message} ${diagnostic.remediation}` : diagnostic.message },
          locations: [{
            physicalLocation: { artifactLocation: { uri: options.artifactUri, index: 0 } },
            ...(iconName === undefined ? {} : { logicalLocations: [{ name: iconName, kind: 'object',
              fullyQualifiedName: diagnostic.location?.nodeId ? `${iconName}/${diagnostic.location.nodeId}` : iconName }] }),
          }],
          properties: { ...(iconId === undefined ? {} : { iconId }),
            ...(diagnostic.location?.nodeId === undefined ? {} : { nodeId: diagnostic.location.nodeId }),
            ...(diagnostic.location?.segmentIndex === undefined ? {} : { segmentIndex: diagnostic.location.segmentIndex }),
            fixable: diagnostic.fixable },
        };
      }),
    }],
  };
}
