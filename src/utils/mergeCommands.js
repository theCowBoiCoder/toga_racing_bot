/**
 * Registering commands in bulk deletes any that are left out, so carry over those
 * registered by other programs that share this Discord app, such as the website.
 */
function mergeCommands(existing, own) {
  const key = (command) => `${command.type || 1}:${command.name}`;
  const ownKeys = new Set(own.map(key));
  return [...existing.filter((command) => !ownKeys.has(key(command))), ...own];
}

module.exports = { mergeCommands };
