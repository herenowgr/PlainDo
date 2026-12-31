// SPDX-License-Identifier: MIT
import { Plus, ClipboardCheck, Folder, Hourglass, Inbox, Zap } from 'lucide-react';
import { homeListCounts } from '../../application/recordScreenData.ts';
import { samplePath } from '../../application/checklists.ts';
import { openWeeklyReviews } from '../../application/weeklyReview.ts';
import { collectionFiles } from '../../core/models/document.ts';
import { recordKey } from '../../core/rules/relationships.ts';
import { isAndroidApp } from '../../platform/androidApp.ts';
import { ViewLink } from './QueryScreens.tsx';
import { weeklyReview } from '../../core/models/weeklyReview.ts';
import { desktopViewIcon } from '../desktop/DesktopViewEditor.tsx';
import { list } from './page.ts';
import { listTitle, listIcons } from './listLabels.ts';
import type { CollectionShell } from './useCollectionShell.ts';

const primary = [
  { page: 'Next Actions', label: 'Next Actions', Icon: Zap },
  { page: 'inbox.txt', label: 'Inbox', Icon: listIcons['inbox.txt'] },
  { page: 'todo.txt', label: 'All Actions', Icon: listIcons['todo.txt'] },
  { page: 'projects.txt', label: 'Projects', Icon: listIcons['projects.txt'] },
] as const;
const otherLists = collectionFiles.filter((file) => !primary.some(({ page }) => page === file));

export function DesktopHome({ model }: { model: CollectionShell['home'] }) {
  const { reviewActive, records, today, actionAvailability, reviewRequest, actions, coverageForRow, openHomeList, count,
    navigate, setUncoveredProjectsOnly, checklists, launchReview, views } = model;
  const dueReview = !reviewActive
    ? openWeeklyReviews(records).find((row) => {
      const review = weeklyReview(row);
      return review?.path === samplePath && review.date <= today;
    }) : undefined;
  // The Home card follows Next Actions: the scheduled review is offered only while the shared Core rules leave it available.
  const dueReviewBlock = dueReview ? actionAvailability.get(recordKey(dueReview))?.reason : undefined;
  const availableDueReview = dueReviewBlock ? undefined : dueReview;
  const { homeProjectCount, homeOverdueCount, homeFollowUpCount } = homeListCounts(records, actions, today, coverageForRow);
  return (
    <section className="desktop-overview" aria-label="Collection overview">
      <button type="button" className="list-link" data-home-list="inbox.txt" data-event-drop-list="inbox.txt" onClick={() => openHomeList('inbox.txt')}>
        <span className="list-name"><Inbox aria-hidden size="1.1em" />Inbox</span><span className="desktop-overview-status">{count('inbox.txt')} to process</span>
      </button>
      <button type="button" className="list-link" data-home-list="Next Actions" data-event-drop-list="todo.txt" onClick={() => openHomeList('Next Actions')}>
        <span className="list-name"><Zap aria-hidden size="1.1em" />Next Actions</span><span className="desktop-overview-status">{count('Next Actions')} available</span>
      </button>
      {homeOverdueCount > 0 && <button type="button" className="list-link desktop-overdue"
        onClick={() => navigate({ ...list('Next Actions'), subset: 'overdue' })}>{homeOverdueCount} overdue</button>}
      {homeProjectCount > 0 && <button type="button" className="list-link" onClick={() => {
        setUncoveredProjectsOnly(true);
        navigate(list('projects.txt'));
      }}><span className="list-name"><Folder aria-hidden size="1.1em" />Projects</span>
        <span className="desktop-overview-status desktop-needs-step">{homeProjectCount} {homeProjectCount === 1 ? 'needs' : 'need'} a next step</span></button>}
      {homeFollowUpCount > 0 && <button type="button" className="list-link"
        onClick={() => navigate({ ...list('waitingfor.txt'), subset: 'follow-ups' })}>
        <span className="list-name"><Hourglass aria-hidden size="1.1em" />Waiting For</span>
        <span className="desktop-overview-status">{homeFollowUpCount} {homeFollowUpCount === 1 ? 'follow-up' : 'follow-ups'} today</span>
      </button>}
      {views.some(view => view.pinned) && <HomeViews model={model} desktop />}
      {checklists && <HomeReview model={model} onOpen={() => void launchReview(list('Home'), reviewRequest ? undefined : availableDueReview)} />}
    </section>
  );
}

export function AndroidHome({ model }: { model: CollectionShell['home'] }) {
  const { openHomeList, count, calendar, navigate, checklists, launchReview, page } = model;
  return (
    <>
      <nav className="tiles" aria-label="Primary lists">
        {primary.map(({ page, label, Icon }) => (
          <button type="button" key={page} className={page === 'Next Actions' ? 'tile next' : 'tile'}
            data-home-list={page} onClick={() => openHomeList(page)}>
            <Icon className="tile-icon" aria-hidden size={20} />
            <span className="tile-label">{label}</span>
            <span className="tile-count">{count(page)}</span>
          </button>
        ))}
      </nav>
      {calendar?.((range) => navigate({ kind: 'search', from: { kind: 'calendarShortcut', range } }))}
      <HomeViews model={model} />
      <section aria-labelledby="remaining-lists">
        <h2 id="remaining-lists">Lists</h2>
        <ul className="records">
          {otherLists.map((file) => {
            const Icon = listIcons[file];
            return <li key={file}>
              <button className="list-link" data-home-list={file} onClick={() => openHomeList(file)}>
                <span className="list-name"><Icon className="tile-icon" aria-hidden size={20} />{listTitle(file)}</span>
              </button>
            </li>;
          })}
          {checklists && <li>
            <button className="list-link" data-home-list="checklists"
              onClick={() => isAndroidApp ? openHomeList('checklists') : navigate({ kind: 'checklists' })}>
              <span className="list-name"><ClipboardCheck className="tile-icon" aria-hidden size={20} />Checklists</span>
            </button>
          </li>}
        </ul>
      </section>
      {checklists && <HomeReview model={model} onOpen={() => void launchReview(page)} />}
    </>
  );
}

function HomeViews({ model, desktop = false }: { model: CollectionShell['home']; desktop?: boolean }) {
  const { views, navigate, matchRecords, desktopViewIcons } = model;
  const pinned = views.filter(view => view.pinned);
  if (!views.length) return <button type="button" className="text-button home-create-view" data-home-list="views"
    onClick={() => navigate({ kind: 'views', editing: true })}><Plus aria-hidden size={18} /> Create view</button>;
  return <section aria-labelledby={pinned.length ? 'my-views' : undefined}>
    <div className="title-row">
      {!!pinned.length && <h2 id="my-views">My Views</h2>}
      <button type="button" className="text-button" data-home-list="views" onClick={() => navigate({ kind: 'views' })}>Manage views</button>
    </div>
    {!!pinned.length && <ul className="records">
      {pinned.map(view => <li key={view.id}><ViewLink view={view} count={matchRecords(view.filters).length}
        icon={desktop ? desktopViewIcon(desktopViewIcons[view.id]) : undefined}
        onClick={() => navigate({ kind: 'views', id: view.id })} /></li>)}
    </ul>}
  </section>;
}

function HomeReview({ model, onOpen }: { model: CollectionShell['home']; onOpen: () => void }) {
  const { reviewBusy, desktopReview, reviewActive, lastReviewStep } = model;
  return <button type="button" className="list-link weekly-review-entry" data-home-list="weekly-review"
    aria-label={reviewActive ? 'Continue Weekly Review' : 'Start Weekly Review'}
    aria-description={reviewActive ? lastReviewStep : undefined}
    disabled={reviewBusy || !!desktopReview} onClick={onOpen}>
    <span>Weekly Review{reviewActive && lastReviewStep && <small>{lastReviewStep}</small>}</span>
    <span>{reviewActive ? 'Continue' : 'Start'}</span>
  </button>;
}
