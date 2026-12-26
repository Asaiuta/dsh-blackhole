/** Forge requests are edit programs, not snapshots of the resulting file. */
export const isForgeFileTool = (name: string): boolean => name === 'ff_edit' || name === 'ff_file'

export function forgeFileRequests(name: string, args: Record<string, unknown>): Array<{ path: string; tool: string; content: string }> {
  const action = typeof args.action === 'string' ? args.action : name === 'ff_edit' ? 'edit' : ''
  const mutation = name === 'ff_edit' && action === 'edit'
    || name === 'ff_file' && ['create', 'remove', 'move', 'copy_code', 'move_code'].includes(action)
  if (!mutation) return []
  const paths = [args.path, ...(name === 'ff_file' ? [args.destination] : [])]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map(value => value.trim().replaceAll('\\', '/'))
  // Preserve every field, including line coordinates, empty replacements,
  // ticket/operation identities and CRLF inside JSON strings. This is a
  // request archive; a failed or ambiguous request is not evidence of a write.
  const content = 'Forge request only; consult its tool result for the outcome.\n' + JSON.stringify(args, null, 2)
  return [...new Set(paths)].map(path => ({ path, tool: name, content }))
}

/** Hide bodies only when the corresponding file drill-down actually exists. */
export function forgeRecallArguments(name: string, args: Record<string, unknown>): string {
  if (forgeFileRequests(name, args).length === 0) return JSON.stringify(args)
  return JSON.stringify(Object.fromEntries(Object.entries(args).map(([key, value]) => [key,
    ['steps', 'find', 'replaceWith', 'content'].includes(key) ? '[file content indexed separately]' : value,
  ])))
}
