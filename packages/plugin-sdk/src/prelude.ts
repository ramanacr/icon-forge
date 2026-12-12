import type { PluginManifestV1 } from './manifest.js';
import { PLUGIN_LIMITS } from './output.js';

/**
 * The script the sandbox runs before a plugin. It defines the one global a plugin sees, `iconforge`, from plain JSON passed in
 * as literals (no host function is exposed to the plugin), removes the clock and the random source so that a run is
 * repeatable, and keeps what the plugin reports in a closure that only `__iconforgeOutput()` reads back as JSON.
 *
 * The host checks that JSON again with `checkPluginOutput`, so nothing a plugin does to the globals can widen what it returns.
 */
export function sandboxPrelude(manifest: PluginManifestV1, projectJson: string): string {
  const limits = { diagnostics: PLUGIN_LIMITS.diagnostics, proposals: PLUGIN_LIMITS.proposals, logs: PLUGIN_LIMITS.logs };
  return `(function (projectJson, capabilities, limits, pluginId) {
  'use strict';
  var stringify = JSON.stringify, parse = JSON.parse, freeze = Object.freeze, keys = Object.keys, define = Object.defineProperty;
  var out = { diagnostics: [], proposals: [], logs: [] };
  var has = function (capability) { return capabilities.indexOf(capability) !== -1; };
  var deepFreeze = function (value) {
    if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
      freeze(value);
      var names = keys(value);
      for (var i = 0; i < names.length; i++) deepFreeze(value[names[i]]);
    }
    return value;
  };
  var copy = function (value, what) {
    var text = stringify(value);
    if (text === undefined) throw new TypeError(what + ' must be a plain object');
    return parse(text);
  };
  var need = function (capability) {
    if (!has(capability)) throw new Error('This plugin did not ask for the ' + capability + ' capability in its manifest');
  };
  var api = {
    sdkVersion: '0.1',
    pluginId: pluginId,
    capabilities: freeze(capabilities.slice()),
    report: function (diagnostic) {
      need('diagnostics.report');
      if (out.diagnostics.length >= limits.diagnostics) throw new RangeError('A plugin can report at most ' + limits.diagnostics + ' diagnostics');
      out.diagnostics.push(copy(diagnostic, 'A diagnostic'));
    },
    propose: function (command) {
      need('commands.propose');
      if (out.proposals.length >= limits.proposals) throw new RangeError('A plugin can propose at most ' + limits.proposals + ' commands');
      out.proposals.push(copy(command, 'A proposal'));
    },
    log: function () {
      if (out.logs.length >= limits.logs) return;
      out.logs.push({ message: Array.prototype.map.call(arguments, function (part) { return typeof part === 'string' ? part : stringify(part); }).join(' ') });
    }
  };
  if (has('project.read')) api.project = deepFreeze(parse(projectJson));
  define(globalThis, 'iconforge', { value: freeze(api), enumerable: true });
  define(globalThis, '__iconforgeOutput', { value: function () { return stringify(out); } });
  // A run must give the same result every time: no clock and no random numbers.
  delete globalThis.Date;
  define(Math, 'random', { value: function () { throw new Error('Math.random is not available to plugins, so that runs are repeatable'); } });
})(${JSON.stringify(projectJson)}, ${JSON.stringify(manifest.capabilities)}, ${JSON.stringify(limits)}, ${JSON.stringify(manifest.id)});
`;
}
