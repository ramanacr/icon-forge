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

interface ImportConversionLike { code: string; element: string; attribute: string; line?: number; column?: number; to?: string }

/** Plain text for one conversion: names, the position and the computed colour only (never a source value). */
function conversionText(item: ImportConversionLike): string {
  const where = `"${item.attribute}" on <${item.element}>`;
  return item.code === 'import.converted.gradient-to-flat'
    ? `Gradient in ${where} replaced with ${item.to && item.to !== 'none' ? `flat colour ${item.to.toUpperCase()}` : 'no paint'}; icons use flat colours. The original file is kept in the project.`
    : `Removed ${where}; it does not change how the icon looks.`;
}

/**
 * SARIF 2.1.0 log for one SVG import (ADR-028): one result per conversion, located in the SVG file. Conversions are
 * notes (dropped attributes) or warnings (gradients), never errors: the import succeeded.
 */
export function importSarif(conversions: readonly ImportConversionLike[], options: { artifactUri: string; toolVersion: string }): Record<string, unknown> {
  const codes = [...new Set(conversions.map(item => item.code))].sort();
  return {
    $schema: 'https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/schemas/sarif-schema-2.1.0.json',
    version: '2.1.0',
    runs: [{
      tool: { driver: { name: 'iconforge', version: options.toolVersion,
        rules: codes.map(code => ({ id: code, name: code, shortDescription: { text: code } })) } },
      artifacts: [{ location: { uri: options.artifactUri } }],
      results: conversions.map(item => ({ ruleId: item.code, ruleIndex: codes.indexOf(item.code),
        level: item.code === 'import.converted.gradient-to-flat' ? 'warning' : 'note', message: { text: conversionText(item) },
        locations: [{ physicalLocation: { artifactLocation: { uri: options.artifactUri, index: 0 },
          ...(item.line === undefined ? {} : { region: { startLine: item.line, ...(item.column === undefined ? {} : { startColumn: item.column }) } }) } }],
        properties: { element: item.element, attribute: item.attribute, ...(item.to === undefined ? {} : { to: item.to }) } })),
    }],
  };
}
