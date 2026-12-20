// The shared scratch container is never a thread's working directory.
export function workspacePath(project, thread) {
  if (project?.scratch) {
    if (project.unavailable || thread?.worktreeUnavailable || thread?.worktreeCleaned) return
    return thread?.worktreePath
  }
  return thread?.worktreePath || project?.path
}
