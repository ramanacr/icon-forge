import { COMMAND_SCHEMA } from '@iconforge/commands/schema';
import { installCommandSchema } from './queries.js';

/**
 * Side-effect entry: makes the `command.schemas` query answerable. The CLI and MCP server import it up front; the
 * browser loads it with a dynamic import only when the `iconforge://schemas/commands` resource is read.
 */
installCommandSchema(COMMAND_SCHEMA);

export const COMMAND_SCHEMAS_INSTALLED = true;
