import { readFileSync } from 'node:fs'
import { DESKTOP } from '../../../../core/contracts/spec.js'

const read = file => readFileSync(new URL('./markdown/' + file, import.meta.url), 'utf8')

// Both native hosts insert this before untrusted HTML in an opaque offline frame.
export function visualHead() {
  return '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<style>' + read(DESKTOP.files.visualTheme) + '</style>' +
    "<script data-limits='" + JSON.stringify(DESKTOP.work.visualPreview) + "'>" +
    read('algorithms/visual-bootstrap.js') + '</script>'
}
