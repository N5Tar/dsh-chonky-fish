import React from 'react'
import { fileIcon, syntheticFileNameForLanguageId } from './algorithms/t3/pierre-icons.ts'

// As in T3 Code, an untitled fence uses the language icon alone when one exists.
export function FileIcon({ path, language }) {
  const icon = fileIcon(path || syntheticFileNameForLanguageId(language))
  if (!icon || (!path && icon.token === 'default')) return <span className="truncate">{language}</span>
  return <svg aria-hidden="true" data-pierre-icon={icon.name} data-icon-token={icon.token}
    style={{ color: icon.color }} viewBox="0 0 16 16"><use href={'#' + icon.name} /></svg>
}
