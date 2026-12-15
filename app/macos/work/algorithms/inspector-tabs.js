// Adapted from T3 Code's RightPanelTabs and rightPanelStore (see T3-LICENSE.txt).
export const isWebTab = tab => typeof tab?.url === 'string' && !tab.path && !tab.tree && !tab.terminal

// T3 reuses the lowest free number without reusing the PTY identity.
export function nextTerminalNumber(tabs) {
  const used = new Set(tabs.filter(t => t.terminal).map(t => t.number))
  let number = 1
  while (used.has(number)) number++
  return number
}

export function launcherIndex(index, count, key) {
  if (!count) return -1
  if (key === 'ArrowDown' || key === 'ArrowRight') return (index + 1) % count
  return (index <= 0 ? count : index) - 1
}

export function tabRange(tabs, anchor, end) {
  const a = tabs.indexOf(anchor), b = tabs.indexOf(end)
  return a < 0 || b < 0 || a === b ? [] : tabs.slice(Math.min(a, b), Math.max(a, b) + 1)
}

export function moveTabs(tabs, moving, target) {
  if (!tabs.includes(target) || moving.includes(target)) return tabs
  const group = tabs.filter(t => moving.includes(t))
  if (!group.length) return tabs
  const rest = tabs.filter(t => !moving.includes(t))
  const right = tabs.indexOf(group[0]) < tabs.indexOf(target)
  rest.splice(rest.indexOf(target) + Number(right), 0, ...group)
  return rest
}

export function afterClosing(tabs, active, removed) {
  const keep = tab => !removed.includes(tab)
  const next = tabs.filter(keep)
  const index = tabs.indexOf(active)
  const selected = keep(active) ? active : tabs.slice(index + 1).find(keep) ?? next.at(-1)
  return { tabs: next, active: selected }
}

// The other tabs make room for the entire selected range, including its trailing gap.
export function groupSorting(start, count, single) {
  if (count < 2) return single
  const end = start + count - 1
  return input => {
    const { activeIndex, index, overIndex, rects } = input
    if (activeIndex < start || activeIndex > end) return single(input)
    const first = rects[start], last = rects[end], second = rects[start + 1]
    if (!first || !last || !second) return null
    const stride = last.right - first.left + second.left - first.right
    const x = index > end && index <= overIndex ? -stride : index < start && index >= overIndex ? stride : 0
    return x ? { x, y: 0, scaleX: 1, scaleY: 1 } : null
  }
}

export function tabScroll(view, available) {
  const { clientWidth, scrollWidth, scrollLeft } = view
  return { overflow: scrollWidth > available + 1, left: scrollLeft > 1, right: scrollWidth > scrollLeft + clientWidth + 1 }
}

export const scrollStep = (width, direction) => direction * Math.max(120, width * .75)
export function wheelDistance({ ctrlKey, deltaX, deltaY, deltaMode }, width) {
  if (ctrlKey || Math.abs(deltaX) >= Math.abs(deltaY)) return 0
  return deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? width : 1)
}
