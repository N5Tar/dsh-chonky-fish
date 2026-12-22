import { setGitProgramResolver } from '../../desktop/work/git-worktrees.js'
import { windowsGitTool } from './git.js'

setGitProgramResolver(windowsGitTool)
