import { canonicalJson, type ProjectV1 } from '@iconforge/project-model';
import { nodeArrayAt, type StructuralPatch } from '@iconforge/commands';

/** Apply the project-owned structural patch subset currently emitted by handlers. */
export function applyPatches(project: ProjectV1 | null, patches: readonly StructuralPatch[]): ProjectV1 | null {
  let current = project;
  for (const patch of patches) {
    if (patch.path[0] === 'icons' && patch.path.length >= 2) {
      if (current === null || !/^(0|[1-9]\d*)$/.test(patch.path[1]!)) throw new TypeError('patch.conflict');
      const index = Number(patch.path[1]);
      const icons = structuredClone(current.icons);
      if (patch.path.length === 2 && patch.op === 'insert') {
        if (index > icons.length) throw new TypeError('patch.conflict');
        icons.splice(index, 0, structuredClone(patch.value as ProjectV1['icons'][number]));
      } else if (patch.path.length === 2 && patch.op === 'remove') {
        if (index >= icons.length || canonicalJson(icons[index]) !== canonicalJson(patch.value)) throw new TypeError('patch.conflict');
        icons.splice(index, 1);
      } else if (patch.path.length === 3 && patch.path[2] === 'name' && patch.op === 'replace') {
        if (index >= icons.length || icons[index]!.name !== patch.before || typeof patch.after !== 'string') {
          throw new TypeError('patch.conflict');
        }
        icons[index] = { ...icons[index]!, name: patch.after };
      } else if (patch.path[2] === 'nodes' && patch.path.length >= 4) {
        if (index >= icons.length || !/^(0|[1-9]\d*)$/.test(patch.path.at(-1)!)) throw new TypeError('patch.conflict');
        const nodes = nodeArrayAt(icons[index]!, patch.path.slice(2, -1));
        const nodeIndex = Number(patch.path.at(-1));
        if (patch.op === 'insert') {
          if (nodeIndex > nodes.length) throw new TypeError('patch.conflict');
          nodes.splice(nodeIndex, 0, structuredClone(patch.value as ProjectV1['icons'][number]['nodes'][number]));
        } else if (patch.op === 'remove') {
          if (nodeIndex >= nodes.length || canonicalJson(nodes[nodeIndex]) !== canonicalJson(patch.value)) {
            throw new TypeError('patch.conflict');
          }
          nodes.splice(nodeIndex, 1);
        } else if (patch.op === 'replace') {
          if (nodeIndex >= nodes.length || canonicalJson(nodes[nodeIndex]) !== canonicalJson(patch.before)) {
            throw new TypeError('patch.conflict');
          }
          nodes[nodeIndex] = structuredClone(patch.after as ProjectV1['icons'][number]['nodes'][number]);
        } else {
          throw new TypeError('patch.op.unsupported');
        }
      } else if (patch.path.length === 3 && patch.path[2] === 'viewBox' && patch.op === 'replace') {
        if (index >= icons.length || canonicalJson(icons[index]!.viewBox) !== canonicalJson(patch.before)) throw new TypeError('patch.conflict');
        icons[index] = { ...icons[index]!, viewBox: structuredClone(patch.after as ProjectV1['icons'][number]['viewBox']) };
      } else if (patch.path.length === 3 && ['aliases', 'tags', 'accessibility', 'font', 'ruleOverrides', 'motion', 'done'].includes(patch.path[2]!)) {
        if (index >= icons.length) throw new TypeError('patch.conflict');
        const field = patch.path[2]! as 'aliases' | 'tags' | 'accessibility' | 'font' | 'ruleOverrides' | 'motion' | 'done';
        const icon = icons[index]!;
        const present = Object.hasOwn(icon, field);
        const value = icon[field];
        if (patch.op === 'replace') {
          if (!present || canonicalJson(value) !== canonicalJson(patch.before)) throw new TypeError('patch.conflict');
          icons[index] = { ...icon, [field]: structuredClone(patch.after) };
        } else if (patch.op === 'insert' && (field === 'font' || field === 'ruleOverrides' || field === 'motion' || field === 'done')) {
          if (present) throw new TypeError('patch.conflict');
          icons[index] = { ...icon, [field]: structuredClone(patch.value) };
        } else if (patch.op === 'remove' && (field === 'font' || field === 'ruleOverrides' || field === 'motion' || field === 'done')) {
          if (!present || canonicalJson(value) !== canonicalJson(patch.value)) throw new TypeError('patch.conflict');
          const { [field]: _removed, ...without } = icon;
          icons[index] = without;
        } else {
          throw new TypeError('patch.op.unsupported');
        }
      } else if (patch.path.length === 3 && patch.path[2] === 'recipeRef') {
        if (index >= icons.length) throw new TypeError('patch.conflict');
        const icon = icons[index]!;
        if (patch.op === 'insert') {
          if (icon.recipeRef !== undefined || typeof patch.value !== 'string') throw new TypeError('patch.conflict');
          icons[index] = { ...icon, recipeRef: patch.value };
        } else if (patch.op === 'remove') {
          if (icon.recipeRef !== patch.value) throw new TypeError('patch.conflict');
          const { recipeRef: _removed, ...withoutRef } = icon;
          icons[index] = withoutRef;
        } else if (patch.op === 'replace') {
          if (icon.recipeRef !== patch.before || typeof patch.after !== 'string') throw new TypeError('patch.conflict');
          icons[index] = { ...icon, recipeRef: patch.after };
        } else {
          throw new TypeError('patch.op.unsupported');
        }
      } else if (patch.path.length === 4 && patch.path[2] === 'variants' && /^(0|[1-9]\d*)$/.test(patch.path[3]!)) {
        if (index >= icons.length) throw new TypeError('patch.conflict');
        const variantIndex = Number(patch.path[3]);
        const variants = icons[index]!.variants;
        if (patch.op === 'insert') {
          if (variantIndex > variants.length) throw new TypeError('patch.conflict');
          variants.splice(variantIndex, 0, structuredClone(patch.value as ProjectV1['icons'][number]['variants'][number]));
        } else if (patch.op === 'remove') {
          if (variantIndex >= variants.length || canonicalJson(variants[variantIndex]) !== canonicalJson(patch.value)) {
            throw new TypeError('patch.conflict');
          }
          variants.splice(variantIndex, 1);
        } else if (patch.op === 'replace') {
          if (variantIndex >= variants.length || canonicalJson(variants[variantIndex]) !== canonicalJson(patch.before)) {
            throw new TypeError('patch.conflict');
          }
          variants[variantIndex] = structuredClone(patch.after as ProjectV1['icons'][number]['variants'][number]);
        } else {
          throw new TypeError('patch.op.unsupported');
        }
      } else {
        throw new TypeError('patch.path.unsupported');
      }
      current = { ...current, icons };
    } else if (patch.path[0] === 'provenance' && patch.path.length === 2) {
      if (current === null || !/^(0|[1-9]\d*)$/.test(patch.path[1]!)) throw new TypeError('patch.conflict');
      const index = Number(patch.path[1]);
      const provenance = structuredClone(current.provenance);
      if (patch.op === 'insert') {
        if (index > provenance.length) throw new TypeError('patch.conflict');
        provenance.splice(index, 0, structuredClone(patch.value as ProjectV1['provenance'][number]));
      } else if (patch.op === 'remove') {
        if (index >= provenance.length || canonicalJson(provenance[index]) !== canonicalJson(patch.value)) {
          throw new TypeError('patch.conflict');
        }
        provenance.splice(index, 1);
      } else {
        throw new TypeError('patch.op.unsupported');
      }
      current = { ...current, provenance };
    } else if (patch.path[0] === 'tokens' && patch.path.length === 2) {
      if (current === null || !/^(0|[1-9]\d*)$/.test(patch.path[1]!)) throw new TypeError('patch.conflict');
      const index = Number(patch.path[1]);
      const tokens = structuredClone(current.tokens);
      if (patch.op === 'insert') {
        if (index > tokens.length) throw new TypeError('patch.conflict');
        tokens.splice(index, 0, structuredClone(patch.value as ProjectV1['tokens'][number]));
      } else if (patch.op === 'remove') {
        if (index >= tokens.length || canonicalJson(tokens[index]) !== canonicalJson(patch.value)) throw new TypeError('patch.conflict');
        tokens.splice(index, 1);
      } else if (patch.op === 'replace') {
        if (index >= tokens.length || canonicalJson(tokens[index]) !== canonicalJson(patch.before)) throw new TypeError('patch.conflict');
        tokens[index] = structuredClone(patch.after as ProjectV1['tokens'][number]);
      } else {
        throw new TypeError('patch.op.unsupported');
      }
      current = { ...current, tokens };
    } else if (patch.path[0] === 'exportProfiles' && patch.path.length === 2) {
      if (current === null || !/^(0|[1-9]\d*)$/.test(patch.path[1]!)) throw new TypeError('patch.conflict');
      const index = Number(patch.path[1]);
      const profiles = structuredClone(current.exportProfiles);
      if (patch.op === 'insert') {
        if (index > profiles.length) throw new TypeError('patch.conflict');
        profiles.splice(index, 0, structuredClone(patch.value as ProjectV1['exportProfiles'][number]));
      } else if (patch.op === 'remove') {
        if (index >= profiles.length || canonicalJson(profiles[index]) !== canonicalJson(patch.value)) throw new TypeError('patch.conflict');
        profiles.splice(index, 1);
      } else if (patch.op === 'replace') {
        if (index >= profiles.length || canonicalJson(profiles[index]) !== canonicalJson(patch.before)) throw new TypeError('patch.conflict');
        profiles[index] = structuredClone(patch.after as ProjectV1['exportProfiles'][number]);
      } else {
        throw new TypeError('patch.op.unsupported');
      }
      current = { ...current, exportProfiles: profiles };
    } else if (patch.path[0] === 'components' && patch.path.length === 2) {
      if (current === null || !/^(0|[1-9]\d*)$/.test(patch.path[1]!)) throw new TypeError('patch.conflict');
      const index = Number(patch.path[1]);
      const components = structuredClone(current.components);
      if (patch.op === 'insert') {
        if (index > components.length) throw new TypeError('patch.conflict');
        components.splice(index, 0, structuredClone(patch.value as ProjectV1['components'][number]));
      } else if (patch.op === 'remove') {
        if (index >= components.length || canonicalJson(components[index]) !== canonicalJson(patch.value)) throw new TypeError('patch.conflict');
        components.splice(index, 1);
      } else if (patch.op === 'replace') {
        if (index >= components.length || canonicalJson(components[index]) !== canonicalJson(patch.before)) throw new TypeError('patch.conflict');
        components[index] = structuredClone(patch.after as ProjectV1['components'][number]);
      } else {
        throw new TypeError('patch.op.unsupported');
      }
      current = { ...current, components };
    } else if (patch.path.length === 1 && patch.path[0] === 'extensions') {
      if (current === null) throw new TypeError('patch.conflict');
      if (patch.op === 'insert') {
        if (current.extensions !== undefined) throw new TypeError('patch.conflict');
        current = { ...current, extensions: structuredClone(patch.value as NonNullable<ProjectV1['extensions']>) };
      } else if (patch.op === 'remove') {
        if (current.extensions === undefined || canonicalJson(current.extensions) !== canonicalJson(patch.value)) throw new TypeError('patch.conflict');
        const { extensions: _removed, ...withoutExtensions } = current;
        current = withoutExtensions;
      } else if (patch.op === 'replace') {
        if (current.extensions === undefined || canonicalJson(current.extensions) !== canonicalJson(patch.before)) throw new TypeError('patch.conflict');
        current = { ...current, extensions: structuredClone(patch.after as NonNullable<ProjectV1['extensions']>) };
      } else {
        throw new TypeError('patch.op.unsupported');
      }
    } else if (patch.op !== 'replace') {
      throw new TypeError('patch.op.unsupported');
    } else if (patch.path.length === 0) {
      if ((current === null) !== (patch.before === null)) throw new TypeError('patch.conflict');
      current = patch.after === null ? null : structuredClone(patch.after as ProjectV1);
    } else if (patch.path.length === 1 && patch.path[0] === 'name') {
      if (current === null || current.name !== patch.before || typeof patch.after !== 'string') {
        throw new TypeError('patch.conflict');
      }
      current = { ...current, name: patch.after };
    } else if (patch.path.length === 1 && patch.path[0] === 'designSystem') {
      if (current === null || canonicalJson(current.designSystem) !== canonicalJson(patch.before)) throw new TypeError('patch.conflict');
      current = { ...current, designSystem: structuredClone(patch.after as ProjectV1['designSystem']) };
    } else {
      throw new TypeError('patch.path.unsupported');
    }
  }
  return current;
}
