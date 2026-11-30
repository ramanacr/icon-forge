type Validate = {
  (value: unknown): boolean;
  errors?: Array<{ instancePath: string; message?: string }> | null;
};
export const projectSummary: Validate;
export const listIcons: Validate;
export const getIcon: Validate;
export const validateProject: Validate;
export const importSvg: Validate;
export const createIconFromPrimitives: Validate;
export const applySetStyle: Validate;
export const applyFix: Validate;
export const createVariant: Validate;
export const compileProfile: Validate;
