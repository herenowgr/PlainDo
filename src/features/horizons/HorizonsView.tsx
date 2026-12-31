// SPDX-License-Identifier: MIT
import { ChevronRight, Minus, Plus } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { HorizonNode } from '../../application/horizonsView.ts';
import { BackButton } from '../../design/BackButton.tsx';
import { CompactDialog } from '../../design/CompactDialog.tsx';
import { Select } from '../../design/Select.tsx';
import './horizons.css';

export type HorizonsViewProps = {
  nodes: readonly HorizonNode[];
  desktop: boolean;
  initialFocusKey?: string;
  altitudeKeys?: ReadonlySet<string>;
  renderRecords: (keys: readonly string[]) => ReactNode;
  linkProject: (areaKey: string, projectKey: string) => Promise<boolean>;
};

const levels = { 2: 'Areas of Focus', 3: 'Goals', 4: 'Vision', 5: 'Purpose & Principles' };
const levelNames = { 2: 'Area', 3: 'Goal', 4: 'Vision', 5: 'Purpose' };
const highestFirst = [5, 4, 3, 2, 'invalid'] as const;
const views = ['Altitudes', 'Hierarchy', 'Mind map'] as const;
type View = typeof views[number];
const projectOption = (key: string) => `project:${key}`;
const rank = (level: HorizonNode['level']) => typeof level === 'number' ? level : level === 'project' ? 1 : 0;

function Level({ level }: { level: HorizonNode['level'] }) {
  if (typeof level === 'number') return <small className="horizon-level" data-horizon={level}>H{level} · {levelNames[level]}</small>;
  return <small className="horizon-level">{level === 'project' ? 'H1 · Project' : level === 'action' ? 'Action' : 'Invalid horizon'}</small>;
}

type Branches = {
  nodes: readonly HorizonNode[];
  childrenOf: (node: HorizonNode) => readonly HorizonNode[];
  isOpen: (node: HorizonNode) => boolean;
  setOpen: (node: HorizonNode, open: boolean) => void;
  focus: (node: HorizonNode) => void;
  current?: string;
};

function Hierarchy(props: Branches) {
  return <ul className="horizons-tree">{props.nodes.map(node => {
    const children = props.childrenOf(node);
    const open = children.length > 0 && props.isOpen(node);
    const title = <><bdi>{node.title}</bdi> <Level level={node.level} /></>;
    const current = props.current === node.key ? true : undefined;
    const focus = <button type="button" className="text-button horizons-tree-focus" onClick={() => props.focus(node)} aria-current={current}>
      {title}
    </button>;
    return <li key={node.key}>
      <div className="horizons-tree-row">
        {children.length > 0 && <button type="button" className="text-button horizons-tree-toggle"
          aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${node.title}`}
          onClick={() => props.setOpen(node, !open)}><ChevronRight size={16} aria-hidden /></button>}
        {node.level === 'action' ? <div className="horizons-tree-leaf">{title}</div> : focus}
      </div>
      {open && <Hierarchy {...props} nodes={children} />}
    </li>;
  })}</ul>;
}

function Diagram(props: Branches) {
  return <ul className="horizons-diagram-children">{props.nodes.map(node => {
    const children = props.childrenOf(node);
    const open = children.length > 0 && props.isOpen(node);
    const current = props.current === node.key ? true : undefined;
    const wide = typeof node.level === 'number' && node.level > 2 &&
      !props.nodes.some(sibling => sibling !== node && typeof sibling.level === 'number' && sibling.level > 2);
    const title = <><Level level={node.level} /><bdi>{node.title}</bdi>
      {node.level === 2 && children.length > 0 && <small className="quiet-text">
        {children.length} {children.length === 1 ? 'project' : 'projects'}
      </small>}</>;
    return <li key={node.key}>
      <div className="horizons-card" data-current={current} data-wide={wide || undefined}>
        {node.level === 'action' ? <div className="horizons-card-title">{title}</div>
          : <button type="button" className="horizons-card-title" aria-current={current} onClick={() => props.focus(node)}>{title}</button>}
        {children.length > 0 && <button type="button" className="horizons-card-expand" aria-expanded={open}
          aria-label={`${open ? 'Collapse' : 'Expand'} ${node.title}`} onClick={() => props.setOpen(node, !open)}>
          {open ? <Minus size={16} aria-hidden /> : <Plus size={16} aria-hidden />}
        </button>}
      </div>
      {open && <Diagram {...props} nodes={children} />}
    </li>;
  })}</ul>;
}

function MindMap(props: Branches) {
  const map = useRef<HTMLDivElement>(null);
  const lines = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const frame = map.current;
    const canvas = lines.current;
    if (!frame || !canvas) return;
    const draw = () => {
      const bounds = frame.getBoundingClientRect();
      const scale = window.devicePixelRatio || 1;
      canvas.width = Math.ceil(bounds.width * scale);
      canvas.height = Math.ceil(bounds.height * scale);
      const ink = canvas.getContext('2d');
      if (!ink) return;
      ink.scale(scale, scale);
      ink.strokeStyle = getComputedStyle(frame).getPropertyValue('--field-border').trim();
      for (const branch of frame.querySelectorAll('li:has(> ul)')) {
        const parent = branch.firstElementChild!.getBoundingClientRect();
        const children = [...branch.lastElementChild!.children].map(child => child.firstElementChild!.getBoundingClientRect());
        const rows = new Map<number, DOMRect[]>();
        for (const child of children) {
          const top = Math.round(child.top);
          const row = rows.get(top);
          if (row) row.push(child);
          else rows.set(top, [child]);
        }
        const origin = parent.left + parent.width / 2 - bounds.left;
        const lane = Math.min(...children.map(child => child.left)) - bounds.left - 7;
        const buses = [...rows.keys()].map(top => top - bounds.top - 10);
        ink.beginPath();
        ink.moveTo(origin, parent.bottom - bounds.top);
        ink.lineTo(origin, buses[0]);
        // A shared vertical line keeps wrapped siblings connected to the same parent.
        if (rows.size > 1) {
          ink.lineTo(lane, buses[0]);
          ink.lineTo(lane, buses.at(-1)!);
        }
        [...rows.values()].forEach((row, index) => {
          const centers = row.map(child => child.left + child.width / 2 - bounds.left);
          const start = index > 0 ? lane : origin;
          ink.moveTo(Math.min(start, ...centers), buses[index]);
          ink.lineTo(Math.max(start, ...centers), buses[index]);
          centers.forEach((center, child) => {
            ink.moveTo(center, buses[index]);
            ink.lineTo(center, row[child].top - bounds.top);
          });
        });
        ink.stroke();
      }
    };
    draw();
    const resize = new ResizeObserver(draw);
    resize.observe(frame);
    return () => resize.disconnect();
  });
  return <div className="horizons-map" ref={map} aria-label="Horizons relationships">
    <canvas aria-hidden ref={lines} />
    <Diagram {...props} />
  </div>;
}

export function HorizonsView({ nodes, desktop, initialFocusKey = '', altitudeKeys, renderRecords, linkProject }: HorizonsViewProps) {
  const [view, setView] = useState<View>('Altitudes');
  const [focusKey, setFocusKey] = useState(initialFocusKey);
  const [filters, setFilters] = useState(false);
  const [review, setReview] = useState(false);
  const [scope, setScope] = useState(desktop ? 'all' : 'hide');
  const [actions, setActions] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [picker, setPicker] = useState(false);
  const [projectKey, setProjectKey] = useState('');
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState('');
  const viewRef = useRef<HTMLElement>(null);
  const linkButton = useRef<HTMLButtonElement>(null);
  const areaHeading = useRef<HTMLHeadingElement>(null);

  const byKey = useMemo(() => new Map(nodes.map(node => [node.key, node])), [nodes]);
  const children = useMemo(() => {
    const grouped = new Map<string, HorizonNode[]>();
    for (const node of nodes) {
      if (!node.parent) continue;
      const siblings = grouped.get(node.parent);
      if (siblings) siblings.push(node);
      else grouped.set(node.parent, [node]);
    }
    return grouped;
  }, [nodes]);
  const focused = byKey.get(focusKey);
  const parent = focused?.parent ? byKey.get(focused.parent) : undefined;
  const relationshipView = view !== 'Altitudes';
  const relationshipDetail = desktop && relationshipView;
  const detail = focused && !relationshipView;
  const projects = nodes.filter(node => node.level === 'project');
  const candidates = projects.filter(project => project.linkable !== false &&
    (!project.parent || byKey.get(project.parent)?.level !== 2));
  const direct = focused ? children.get(focused.key) ?? [] : [];
  const activeProjects = direct.filter(node => node.level === 'project');
  const projectActions = direct.filter(node => node.level === 'action');
  const descendants = focused ? new Set([focused.key]) : undefined;
  if (descendants && focused) {
    const pending = [focused.key];
    while (pending.length) {
      for (const node of children.get(pending.pop()!) ?? []) if (!descendants.has(node.key)) {
        descendants.add(node.key);
        pending.push(node.key);
      }
    }
  }
  const roots = focused ? [focused] : nodes.filter(node => node.level !== 'action' &&
    (!node.parent || !byKey.has(node.parent)) && (node.level !== 'project' || scope === 'all' || scope === projectOption(node.key)))
    .sort((left, right) => rank(right.level) - rank(left.level));
  const setOpen = (node: HorizonNode, open: boolean) => {
    setExpanded(previous => {
      const current = previous.get(node.key) ?? (typeof node.level === 'number' && node.level > 2);
      return current === open ? previous : new Map(previous).set(node.key, open);
    });
  };
  const focus = (node: HorizonNode, moveFocus = true) => {
    setFocusKey(node.key);
    setReview(false);
    setScope('all');
    setOpen(node, true);
    if (moveFocus) requestAnimationFrame(() => viewRef.current?.querySelector<HTMLElement>(
      '[data-horizons-focus-heading], .horizons-map button[aria-current="true"], .horizons-tree [aria-current="true"]',
    )?.focus({ preventScroll: true }));
  };
  const branches: Branches = {
    nodes: roots,
    childrenOf: node => (children.get(node.key) ?? []).filter(child => child.level === 'action' ? actions :
      child.level !== 'project' || scope === 'all' || scope === projectOption(child.key)),
    isOpen: node => expanded.get(node.key) ?? (typeof node.level === 'number' && node.level > 2),
    setOpen,
    focus,
    current: focused?.key,
  };

  function chooseView(next: View) {
    if (next === 'Altitudes' || view === 'Altitudes') {
      setReview(false);
      setActions(false);
      setScope(desktop || focused ? 'all' : 'hide');
    }
    setView(next);
    if (focused) requestAnimationFrame(() => viewRef.current?.querySelector(
      '[data-horizons-focus-heading], [aria-current="true"]',
    )?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  }

  function rowsWithFocus(records: readonly HorizonNode[], problems = false) {
    return records.map(node => <div className="horizons-record" key={node.key}>
      <div>{renderRecords([node.key])}{problems && node.review && <p className="horizons-review">{node.review}</p>}</div>
      {node.level !== 'invalid' && <button type="button" className="text-button horizons-open-detail" onClick={() => focus(node)}
        aria-label={`Focus ${node.title}`} title={`Focus ${node.title}`}><ChevronRight aria-hidden size={18} /></button>}
    </div>);
  }

  function actionControl() {
    return <label className="confirmation horizons-action-filter"><input type="checkbox" checked={actions} onChange={event => {
      setActions(event.currentTarget.checked);
      if (event.currentTarget.checked && scope === 'hide') setScope('all');
    }} /> Show Actions</label>;
  }

  function areaProjects() {
    return <section className="horizons-area">
      <div className="title-row section-action-heading">
        <h3 ref={areaHeading} tabIndex={-1}>Active projects</h3>
        <button type="button" className="text-button section-action" ref={linkButton} disabled={!candidates.length || focused?.linkable === false}
          onClick={() => { setProjectKey(''); setLinkError(''); setPicker(true); }}>Link existing project</button>
      </div>
      {!activeProjects.length ? <p className="horizons-review">No active projects</p>
        : view === 'Mind map' ? <details><summary>Project records</summary>{rowsWithFocus(activeProjects)}</details>
          : rowsWithFocus(activeProjects)}
    </section>;
  }

  async function saveLink() {
    if (!focused || linking || !candidates.some(project => project.key === projectKey)) return;
    setLinking(true);
    setLinkError('');
    try {
      if (!await linkProject(focused.key, projectKey)) {
        setLinkError('Could not link the project. Try again.');
        return;
      }
      setPicker(false);
      requestAnimationFrame(() => {
        const trigger = linkButton.current;
        (trigger?.disabled ? areaHeading.current : trigger)?.focus({ preventScroll: true });
      });
    } catch (error) {
      setLinkError(error instanceof Error ? error.message : 'Could not link the project. Try again.');
    } finally {
      setLinking(false);
    }
  }

  const altitudeNodes = altitudeKeys ? [...altitudeKeys].flatMap(key => {
    const node = byKey.get(key);
    return node ? [node] : [];
  }) : nodes;
  const hasHorizons = nodes.some(node => typeof node.level === 'number' || node.level === 'invalid');
  const altitudeGroups = highestFirst.map(level => ({
    level, records: altitudeNodes.filter(node => node.level === level),
  })).filter(group => group.records.length);
  const quickFilter = desktop ? 'desktop-quick-filter' : 'text-button mobile-quick-filter';
  const parentLink = parent && <div className="horizons-parent">
          <button type="button" className="text-button" onClick={() => focus(parent)}>{focused?.level === 'project' ? 'Area' : 'Parent horizon'} · <bdi>{parent.title}</bdi></button>
        </div>;
  const viewButtons = views.filter(mode => desktop || mode !== 'Mind map').map(mode => <button key={mode} type="button"
          className={quickFilter} aria-label={mode} aria-pressed={view === mode} onClick={() => chooseView(mode)}>{mode}</button>);
  const reviewNodes = nodes.filter(node => node.review);
  return <section className="horizons-view" ref={viewRef} data-desktop={desktop || undefined} aria-label="Horizons views">
    {detail ? <>
      <BackButton data-android-back onClick={() => setFocusKey('')}>Horizons of Focus</BackButton>
      <div className={`horizons-tools ${desktop ? 'desktop-filter-tools' : 'mobile-action-quick-filters'}`}>
        <div className="next-action-filter-row">{viewButtons}</div>
      </div>
      {parentLink}
      <h2 tabIndex={-1} data-horizons-focus-heading><bdi>{focused.title}</bdi></h2>
      <Level level={focused.level} />
    </> : <div className={`horizons-tools ${desktop ? 'desktop-filter-tools' : 'mobile-action-quick-filters'}`}>
      <div className="next-action-filter-row">
        {viewButtons}
        <button type="button" className={quickFilter} aria-expanded={filters} onClick={() => {
          if (filters) setReview(false);
          setFilters(!filters);
        }}>View options</button>
        {filters && <button type="button" className={quickFilter} aria-pressed={review}
          onClick={() => setReview(!review)}>Needs Review</button>}
      </div>
    </div>}
    {relationshipView && (filters || desktop) && <div className="horizons-filters">
      {relationshipDetail && <label>Focus<Select label="Focus" value={focused?.key ?? ''} onChange={key => {
        const next = byKey.get(key);
        if (next) focus(next, false);
        else { setFocusKey(''); setScope('all'); }
      }}>
        <option value="">All horizons</option>
        {nodes.filter(node => node.level !== 'action').map(node => <option key={node.key} value={node.key}>{node.title}</option>)}
      </Select></label>}
      {relationshipView && focused?.level !== 'project' && <label>Projects<Select label="Projects" value={scope} onChange={value => {
        setScope(value);
        if (value === 'hide') setActions(false);
      }}>
        <option value="hide">Hide projects</option>
        <option value="all">All active projects</option>
        {projects.filter(node => !descendants || descendants.has(node.key)).map(node =>
          <option key={node.key} value={projectOption(node.key)}>{node.title}</option>)}
      </Select></label>}
      {relationshipView && actionControl()}
    </div>}
    {focused && relationshipView && !desktop && <BackButton data-android-back onClick={() => setFocusKey('')}>Horizons of Focus</BackButton>}
    {review ? <section><h2>Needs Review</h2>{reviewNodes.length ? rowsWithFocus(reviewNodes, true) :
      <p className="quiet-text">No horizons or projects need review.</p>}</section>
      : focused || relationshipView ? <>
        {!detail && parentLink}
        {focused?.level === 2 && areaProjects()}
        {relationshipView && (roots.length
          ? view === 'Mind map' ? <MindMap {...branches} /> : <Hierarchy {...branches} />
          : <p className="quiet-text">No horizons to show.</p>)}
        {detail && focused.level !== 2 && focused.level !== 'project' && direct.length > 0 &&
          <section><h3>Child horizons</h3>{rowsWithFocus(direct)}</section>}
        {focused?.level === 'project' && <section className="horizons-area">
          {detail && actionControl()}
          {actions && (projectActions.length ? view === 'Mind map'
            ? <details><summary>Action records</summary>{renderRecords(projectActions.map(node => node.key))}</details>
            : <><h3>Actions</h3>{renderRecords(projectActions.map(node => node.key))}</>
            : <p className="quiet-text">No actions.</p>)}
        </section>}
      </> : <div className="groups">{altitudeGroups.length ? altitudeGroups.map(({ level, records }) => <section key={level}>
        <h2>{level === 'invalid' ? 'Invalid or missing horizon' : <>{levels[level]} <small className="horizon-level" data-horizon={level}>· H{level}</small></>}</h2>
        {rowsWithFocus(records)}
      </section>) : <p className="quiet-text">{hasHorizons ? 'No horizons match the filters.' : 'No horizons yet.'}</p>}</div>}
    {picker && focused?.level === 2 && <CompactDialog title="Link existing project" busy={linking}
      onCancel={() => setPicker(false)}>
      <p className="quiet-text">Area · <bdi>{focused.title}</bdi></p>
      <form className="editor" onSubmit={event => { event.preventDefault(); void saveLink(); }}>
        <label>Project<Select label="Project" value={projectKey} busy={linking} onChange={setProjectKey}>
          <option value="" disabled>Choose a project</option>
          {candidates.map(project => <option value={project.key} key={project.key}>{project.title}</option>)}
        </Select></label>
        {linkError && <p className="error" role="alert">{linkError}</p>}
        <div className="record-controls">
          <button type="button" className="text-button" disabled={linking} onClick={() => setPicker(false)}>Cancel</button>
          <button type="submit" className="primary" disabled={!projectKey || linking}>Link project</button>
        </div>
      </form>
    </CompactDialog>}
  </section>;
}
