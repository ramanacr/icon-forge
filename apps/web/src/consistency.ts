import type { IconV1, ProjectV1, Severity } from '@iconforge/project-model';
import { CORNER_RADIUS_RULE, DEFAULT_PAINT_RULE, SAFE_AREA_RULE, STROKE_CAP_RULE, STROKE_JOIN_RULE, STROKE_WIDTH_RULE,
  validateIconRules } from '@iconforge/rules';

export { STROKE_WIDTH_RULE };

export interface IconConsistencyWarning {
  code: string;
  severity: Exclude<Severity, 'off'>;
  count: number;
  message: string;
}

/** Read-only summary of located rule diagnostics for the set overview. */
export function iconConsistencyWarnings(project: ProjectV1, icon: IconV1): IconConsistencyWarning[] {
  const diagnostics = validateIconRules(project, icon);
  return [STROKE_WIDTH_RULE, STROKE_CAP_RULE, STROKE_JOIN_RULE, CORNER_RADIUS_RULE, DEFAULT_PAINT_RULE, SAFE_AREA_RULE].flatMap(code => {
    const matches = diagnostics.filter(item => item.code === code);
    const count = matches.length;
    if (!count) return [];
    const message = code === STROKE_WIDTH_RULE
      ? `${count} stroke ${count === 1 ? 'width differs' : 'widths differ'} from set width ${project.designSystem.stroke.width}`
      : code === CORNER_RADIUS_RULE
        ? `${count} ${count === 1 ? 'rectangle differs' : 'rectangles differ'} from set corner radius ${project.designSystem.cornerRadius}`
        : code === DEFAULT_PAINT_RULE
          ? `${count} ${count === 1 ? 'paint differs' : 'paints differ'} from the default colour token`
          : code === STROKE_CAP_RULE || code === STROKE_JOIN_RULE
        ? `${count} stroke ${code === STROKE_CAP_RULE ? 'cap' : 'join'} ${count === 1 ? 'differs' : 'settings differ'} from set policy`
        : `${count} ${count === 1 ? 'shape crosses' : 'shapes cross'} the set safe area`;
    return [{ code, severity: matches[0]!.severity, count, message }];
  });
}
