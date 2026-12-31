// SPDX-License-Identifier: MIT
import { ArrowLeft, ChevronRight } from 'lucide-react';
import { beginMoveToCalendar, calendarFieldLoss, calendarMoveListDestinations, eventDraftForRecord, listDraftForEvent,
  transferListDestinations } from '../../application/calendarTransfers.ts';
import { transferProjectChoices } from '../../application/transferProjects.ts';
import type { EventDraft } from '../../calendar/events.ts';
import { CalendarConnection } from '../calendar/CalendarHome.tsx';
import { EventEditor } from '../calendar/EventEditor.tsx';
import { canMoveRecordTo, editableFiles, listNames } from '../../application/recordEditor.ts';
import type { EditableFile } from '../../application/recordEditor.ts';
import { offsetDays } from '../../calendar/events.ts';
import { projectCalendarCollectionKey } from '../../platform/projectCalendarLinkJournal.ts';
import { isDesktop } from '../../platform/windows.ts';
import { DesktopCalendarMove, DesktopMove } from '../desktop/DesktopMove.tsx';
import { list, browse } from './page.ts';
import type { Page } from './page.ts';
import { listTitle } from './listLabels.ts';
import type { CollectionShell } from './useCollectionShell.ts';

function transferHint(page: Extract<Page, { kind: 'chooseMove' }>) {
  if (page.item.file !== 'somedaymaybe.txt') return;
  return page.copyItem ? 'The original stays in Someday / Maybe.' : 'The original leaves Someday / Maybe.';
}

export function AndroidMovePage({ model }: { model: CollectionShell['move'] }) {
  const { page, closeMoveChooser, navigate, journal, calendarState, openCalendarTransfer, canMoveToCalendar, moveConnect,
    setMoveConnect } = model;
  if (page.kind !== 'chooseMove') return null;
  return (
    <div>
      <button type="button" className="text-button" data-android-back onClick={() => closeMoveChooser(page)}><ArrowLeft aria-hidden size={18} /> Cancel</button>
      <h1 id="move-destination-heading" tabIndex={-1}>{page.copyItem ? 'Copy' : 'Move'}</h1>
      {transferHint(page) && <p>{transferHint(page)}</p>}
      <ul className="records destination-list">
        {editableFiles.filter((file) => file !== page.item.file && canMoveRecordTo(page.item.file, file)).map((destination) => (
          <li key={destination}>
            <button className="list-link" onClick={() => navigate({ ...page, kind: 'editor', destination })}>
              {listNames[destination]} <ChevronRight aria-hidden size={18} />
            </button>
          </li>
        ))}
        {!page.copyItem && !page.parentEditor && page.item.file !== 'projects.txt' && journal.webdav && calendarState &&
          <li><button className="list-link" type="button" onClick={(event) => openCalendarTransfer(page, event.currentTarget)}>
            <span>Calendar{!canMoveToCalendar && <small className="calendar-source-label">Connect one to move</small>}</span>
            <ChevronRight aria-hidden size={18} /></button></li>}
      </ul>
      {moveConnect && <CalendarConnection needsWritable trigger={moveConnect} onClose={() => setMoveConnect(undefined)}
        onDone={() => { setMoveConnect(undefined); navigate({ ...page, kind: 'moveToCalendar' }); }} />}
    </div>
  );
}

export function DesktopMovePage({ model }: { model: CollectionShell['move'] }) {
  const { page, closeMoveChooser, journal, calendarState, navigate, openCalendarTransfer, moveConnect, setMoveConnect } = model;
  if (page.kind !== 'chooseMove') return null;
  return (
    <DesktopMove<EditableFile | 'calendar'>
      copy={page.copyItem} hint={transferHint(page)}
      close={() => closeMoveChooser(page)}
      destinations={[
        ...editableFiles.filter((file) => canMoveRecordTo(page.item.file, file) && file !== page.item.file)
          .map((file) => ({ value: file, label: listTitle(file) })),
        ...(!page.copyItem && !page.parentEditor && page.item.file !== 'projects.txt' && journal.webdav && calendarState ? [{ value: 'calendar' as const, label: 'Calendar' }] : []),
      ]}
      choose={(destination, trigger) => {
        if (destination !== 'calendar') navigate({ ...page, kind: 'editor', destination,
          focusField: destination === 'ticklers.txt' && !page.item.record.metadata.some(({ key }) => key === 't') ? 't' : undefined });
        else openCalendarTransfer(page, trigger);
      }}>
      {moveConnect && <CalendarConnection needsWritable trigger={moveConnect} onClose={() => setMoveConnect(undefined)}
        onDone={() => { setMoveConnect(undefined); navigate({ ...page, kind: 'moveToCalendar' }); }} />}
    </DesktopMove>
  );
}

export function CalendarMovePage({ model }: { model: CollectionShell['move'] }) {
  const { today, calendarState, page, navigate, records, saveTransfer, storage } = model;
  function calendarMoveDraft(transfer: Extract<Page, { kind: 'moveToCalendar' }>) {
    const day = transfer.date ?? today;
    const draft = eventDraftForRecord(transfer.item, day, calendarState?.account?.defaultCalendar ?? '');
    if (transfer.time) {
      const [hour, minute] = transfer.time.split(':').map(Number);
      const end = hour * 60 + minute + 45;
      const endHour = Math.floor(end / 60) % 24;
      const endMinute = end % 60;
      draft.date = day;
      draft.endDate = end >= 24 * 60 ? offsetDays(day, 1) : day;
      draft.start = transfer.time;
      draft.end = `${String(endHour).padStart(2, '0')}:${String(endMinute).padStart(2, '0')}`;
    }
    return { ...draft, title: transfer.draft ?? transfer.item.record.description };
  }

  if (page.kind !== 'moveToCalendar' || !calendarState?.account) return null;
  const cancel = () => navigate(isDesktop ? browse(page.from, page.fromProject, page.returnTo) : { ...page, kind: 'chooseMove' });
  const fields = calendarFieldLoss(page.item);
  const choices = transferProjectChoices(records, page.item.record.projects);
  const eventEditor = <EventEditor account={calendarState.account} date={page.date ?? today}
    initialDraft={calendarMoveDraft(page)}
    onCancel={cancel} fieldLoss={isDesktop || fields.length ? fields : undefined} mobileTransfer={!isDesktop}
    transferProjects={{ choices, needsChoice: page.item.file === 'todo.txt' && choices.length > 1 }}
    onSave={() => navigate(list('Home'))} saveEvent={calendarState.sync.save}
    transfer={async (id, draft: EventDraft, selectedTag) => {
      const account = calendarState.sourceFor(draft.calendar)?.account;
      if (!account) throw new Error('Reconnect the calendar account before moving the record.');
      await saveTransfer((current) => beginMoveToCalendar(current, account, page.item, id, draft, true,
        current.webdav && { collection: projectCalendarCollectionKey(current.webdav.account, storage === 'folder'), selectedTag }));
    }}
  />;
  return isDesktop ? <DesktopCalendarMove close={cancel}>{eventEditor}</DesktopCalendarMove> : eventEditor;
}

export function CalendarDestination({ model }: { model: CollectionShell['move'] }) {
  const { page, navigate } = model;
  return <>
    {page.kind === 'chooseCalendarList' && <section>
      <button type="button" className="text-button" data-android-back onClick={() => navigate(page.returnTo ?? list('Home'))}><ArrowLeft aria-hidden size={18} /> Cancel</button>
      <h1>{page.copy ? 'Copy to list' : 'Move'}</h1>
      <ul className="records destination-list">
        {(page.copy ? transferListDestinations : calendarMoveListDestinations).map((destination) => <li key={destination}>
          <button type="button" className="list-link" onClick={() => navigate({
            kind: 'editor', from: 'Home', destination, draft: listDraftForEvent(page.event),
            returnTo: page.returnTo, calendarTransfer: { event: page.event, id: crypto.randomUUID(), copy: page.copy },
          })}>{listNames[destination]} <ChevronRight aria-hidden size={18} /></button>
        </li>)}
      </ul>
    </section>}
  </>;
}
