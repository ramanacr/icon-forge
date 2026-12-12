/// <reference path="../../../packages/plugin-sdk/iconforge-plugin.d.ts" />
// An example IconForge plugin (SDK 0.1). It reads the project, reports icons that have no tags and proposes one tag for
// each. Run it with:  iconforge plugin run examples/plugins/tag-check my-set.iconproj  (add --apply to tag them).
const icons = iconforge.project.icons;
let tagged = 0;
for (const icon of icons) {
  if (icon.tags.length > 0) { tagged++; continue; }
  const tag = typeof icon.category === 'string' && icon.category.trim() ? icon.category.trim().toLowerCase() : 'untagged';
  iconforge.report({ code: 'missing-tags', severity: 'warning', iconId: icon.id,
    message: `${icon.name} has no tags, so it is hard to find in search.` });
  iconforge.propose({ type: 'icon.updateMetadata', payload: { iconId: icon.id, patch: { tags: [tag] } },
    summary: `Tag ${icon.name} as "${tag}"` });
}
iconforge.log(`${tagged} of ${icons.length} icons already have tags`);
