import React, { useLayoutEffect, useRef, useState } from 'react'
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core'
import { restrictToHorizontalAxis, restrictToFirstScrollableAncestor } from '@dnd-kit/modifiers'
import { SortableContext, horizontalListSortingStrategy, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ChevronLeft, ChevronRight, Files, Globe, Maximize2, Minimize2, PanelRight, Plus, SquareTerminal, X } from 'lucide-react'
import { FileIcon } from './markdown/file-icon.jsx'
import { Tool, nameOf } from './inspector-tools.jsx'
import { groupSorting, isWebTab, launcherIndex, scrollStep, tabRange, tabScroll, wheelDistance } from './algorithms/inspector-tabs.js'

const surfaces = [
  { id: 'browser', name: '浏览器', key: 'B', Icon: Globe },
  { id: 'terminal', name: '终端', key: 'T', Icon: SquareTerminal },
  { id: 'files', name: '文件', key: 'F', Icon: Files },
]
const modifiers = [restrictToHorizontalAxis, restrictToFirstScrollableAncestor]
const blocked = () => document.querySelector('dialog:modal,body.show-nav,#modelMenu:not([hidden]),#branchMenu:not([hidden]),#workspaceMenu:not([hidden]),.dt-menu,.sidebar-popup:not([hidden])')

export function Launcher({ actions }) {
  const available = surfaces.filter(s => actions[s.id] && (s.id !== 'files' || (!actions.browser && !actions.terminal)))
  const [highlight, setHighlight] = useState(-1)
  const ref = useRef(null)
  useLayoutEffect(() => { ref.current.focus({ preventScroll: true }) }, [])
  useLayoutEffect(() => {
    function shortcut(e) {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat || e.isComposing ||
          e.target.closest?.('input,textarea,select,[contenteditable],[role=textbox]') || blocked()) return
      const action = available.find(s => e.key.toUpperCase() === s.key || (e.code === 'Key' + s.key && /[^\x00-\x7f]/.test(e.key)))
      if (action) { e.preventDefault(); e.stopPropagation(); actions[action.id]() }
    }
    window.addEventListener('keydown', shortcut, true)
    return () => window.removeEventListener('keydown', shortcut, true)
  })
  return <div className="inspector-launcher" tabIndex={0} ref={ref} aria-label="打开面板"
    onKeyDown={e => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return
      if (['ArrowDown','ArrowRight','ArrowUp','ArrowLeft'].includes(e.key)) {
        e.preventDefault()
        setHighlight(launcherIndex(highlight, available.length, e.key))
      } else if (e.key === 'Enter' && e.target === ref.current && available[highlight]) {
        e.preventDefault()
        actions[available[highlight].id]()
      }
    }}>
    <div><h3>打开面板</h3>
      {available.map(({ id, name, key, Icon }, i) =>
        <button type="button" key={id} data-surface={id} aria-keyshortcuts={key} data-highlighted={highlight === i}
          onMouseEnter={() => setHighlight(i)} onMouseLeave={() => setHighlight(-1)} onClick={actions[id]}>
          <Icon />{name}<kbd>{key}</kbd>
        </button>)}
    </div>
  </div>
}

function Tab({ tab, active, selected, list, activate, keep, menu, close }) {
  const { listeners, setNodeRef, transform, transition, isDragging, isOver } = useSortable({ id: tab.key })
  const translation = CSS.Translate.toString(transform)
  const group = selected && isDragging ? translation : null
  useLayoutEffect(() => {
    if (!group) return
    const strip = list.current
    strip.style.setProperty('--tab-drag', group)
    return () => strip.style.removeProperty('--tab-drag')
  }, [group, list])
  const name = tab.path ? nameOf(tab.path) : tab.title || (tab.url ? new URL(tab.url).host : '浏览器')
  const middle = e => { if (e.button === 1) e.preventDefault() }
  return <div ref={setNodeRef} {...listeners} className="inspector-tab" data-tab-id={tab.key}
    data-active={active} data-range={selected} data-preview={!!tab.preview} data-dragging={isDragging} data-over={isOver || undefined}
    style={{ transform: translation, transition }} title={tab.path || tab.url || tab.cwd || name}
    onMouseDown={middle} onMouseUp={middle} onAuxClick={e => {
      if (e.button === 1) { e.preventDefault(); close() }
    }} onContextMenu={menu}>
    <button className="tab-close" type="button" aria-label={'关闭 ' + name} title={'关闭 ' + name}
      onClick={close}>
      {tab.path ? <FileIcon path={tab.path}/> : tab.tree ? <Files/> : tab.terminal ? <SquareTerminal/> : <Globe/>}
      <X className="tab-x"/>
    </button>
    <button className="tab-title" type="button" aria-pressed={active || selected}
      onClick={e => activate(e.shiftKey)} onDoubleClick={e => { if (tab.preview && !e.shiftKey) keep() }}>
      <span className="truncate" dir="auto">{name}</span>
    </button>
  </div>
}

function useTabScroll(viewport, outer, active, order) {
  const [scroll, setScroll] = useState({})
  useLayoutEffect(() => {
    const view = viewport.current, strip = outer.current
    const measure = () => {
      const next = tabScroll(view, strip.clientWidth)
      setScroll(old => old.overflow === next.overflow && old.left === next.left && old.right === next.right ? old : next)
    }
    const wheel = e => {
      const dx = wheelDistance(e, view.clientWidth)
      if (!dx) return
      const before = view.scrollLeft
      view.scrollLeft += dx
      if (view.scrollLeft !== before) e.preventDefault()
    }
    const resize = new ResizeObserver(measure)
    for (const node of [strip, view, view.firstElementChild]) resize.observe(node)
    view.addEventListener('scroll', measure, { passive: true })
    view.addEventListener('wheel', wheel, { passive: false })
    measure()
    return () => {
      resize.disconnect()
      view.removeEventListener('scroll', measure)
      view.removeEventListener('wheel', wheel)
    }
  }, [viewport, outer])
  useLayoutEffect(() => {
    viewport.current.querySelector('[data-active=true]')?.scrollIntoView({ inline:'nearest', block:'nearest' })
  }, [active, order, scroll.overflow, viewport])
  function step(direction) {
    const view = viewport.current
    view.scrollBy({ left: scrollStep(view.clientWidth, direction),
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }
  return scroll.overflow && <>
    <Tool label="向左滚动标签页" icon={ChevronLeft} disabled={!scroll.left} onClick={() => step(-1)} />
    <Tool label="向右滚动标签页" icon={ChevronRight} disabled={!scroll.right} onClick={() => step(1)} />
  </>
}

export function Tabs({ state, actions, select, remove, close, toggle, duplicate, keep, move }) {
  const { active, tabs, full } = state
  const viewport = useRef(null), outer = useRef(null), add = useRef(null)
  const [end, setEnd] = useState(null)
  const selected = tabRange(tabs, active, end)
  const ids = tabs.map(tab => tab.key)
  const arrows = useTabScroll(viewport, outer, active, ids.join('/'))
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))
  useLayoutEffect(() => { setEnd(null) }, [active])
  async function removeTabs(targets) {
    const live = targets.filter(t => t.terminal && !t.ended)
    if (live.length) {
      const ok = await window.webkit.messageHandlers.workTerminal.postMessage({
        action: 'confirmClose', count: live.length,
      }).catch(() => false)
      if (!ok || !viewport.current || !state.visible) return
    }
    setEnd(null)
    remove(targets, state)
  }
  async function menu(event, tab) {
    event.preventDefault()
    event.stopPropagation()
    const node = event.currentTarget
    const rect = node.getBoundingClientRect()
    const items = [], disabled = []
    if (tab) {
      if (tab.preview) items.push('keep')
      if (tab.path) items.push('copy')
      if (isWebTab(tab)) items.push('duplicate')
      items.push(selected.includes(tab) ? 'selected' : 'close', 'others', 'right', 'all')
      if (tabs.length < 2) disabled.push('others')
      if (tab === tabs.at(-1)) disabled.push('right')
    } else items.push(...surfaces.filter(s => actions[s.id]).map(s => s.id))
    const position = tab ? { x:event.clientX, y:event.clientY } : { x:rect.left, y:rect.bottom + 5 }
    const choice = await window.webkit.messageHandlers.workTabMenu.postMessage({
      action: 'menu', items, disabled, path: tab?.path || '', ...position,
    }).catch(() => '')
    if (!node.isConnected || !state.visible || !items.includes(choice) || disabled.includes(choice)) return
    if (!tab) return actions[choice]()
    if (!state.tabs.includes(tab)) return
    switch (choice) {
      case 'keep': return keep(tab)
      case 'duplicate': return duplicate(tab)
      case 'close': return removeTabs([tab])
      case 'selected': return removeTabs(selected)
      case 'others': return removeTabs(tabs.filter(t => t !== tab))
      case 'right': return removeTabs(tabs.slice(tabs.indexOf(tab) + 1))
      case 'all': return removeTabs(tabs)
    }
  }
  useLayoutEffect(() => {
    const keydown = e => {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.shiftKey || blocked()) return
      if (e.key === 'Escape' && selected.length) { e.preventDefault(); setEnd(null); return }
      if (!e.metaKey || e.repeat) return
      if (e.key.toLowerCase() === 't' && add.current) {
        e.preventDefault()
        add.current.scrollIntoView({ inline:'nearest', block:'nearest' })
        add.current.click()
      } else if (e.key.toLowerCase() === 'w' && active && e.target.closest?.('#inspector')) {
        e.preventDefault()
        removeTabs(selected.length ? selected : [active])
      }
    }
    document.addEventListener('keydown', keydown, true)
    return () => document.removeEventListener('keydown', keydown, true)
  })
  return <>
    <div className="tab-strip" ref={outer}>
      <div className="tab-viewport" ref={viewport}>
        <div className="tab-track" role="group" aria-label="侧栏标签页">
          <DndContext sensors={sensors} modifiers={modifiers} collisionDetection={closestCenter}
            onDragStart={({active}) => { if (!selected.some(t => t.key === active.id)) setEnd(null) }}
            onDragEnd={({active, over}) => {
              if (!viewport.current || !over) return
              const from = tabs.find(t => t.key === active.id)
              const target = tabs.find(t => t.key === over.id)
              if (from && target && from !== target) move(selected.includes(from) ? selected : [from], target)
            }}>
            <SortableContext items={ids} strategy={groupSorting(tabs.indexOf(selected[0]), selected.length, horizontalListSortingStrategy)}>
              {tabs.map(tab => <Tab key={tab.key} tab={tab} active={tab === active} selected={selected.includes(tab)}
                list={viewport} activate={shift => {
                  setEnd(shift && active !== tab ? tab : null)
                  if (!shift) select(tab)
                }} menu={e => menu(e, tab)} close={() => removeTabs([tab])} keep={() => keep(tab)} />)}
            </SortableContext>
          </DndContext>
          {Object.values(actions).some(Boolean) && <button type="button" className="tool-icon" title="新建标签页 (⌘T)" aria-label="新建标签页" aria-haspopup="menu"
            data-action="new" ref={add} onClick={e => menu(e)}><Plus/></button>}
        </div>
      </div>
      {arrows}
    </div>
    <Tool label={full ? '恢复并排' : '展开侧栏'} icon={full ? Minimize2 : Maximize2} data-action="expand" onClick={toggle} />
    <Tool label="关闭侧栏" icon={PanelRight} aria-pressed="true" onClick={close} />
  </>
}
