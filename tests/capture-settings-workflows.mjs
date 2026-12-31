import assert from 'node:assert/strict';
import test from 'node:test';

export function register(fixture, button) {
  const fakeToken = '501:INVENTED_FIXTURE_TOKEN';
  async function pairing(t, options = {}) {
    const output = [];
    const page = await fixture(t, 'telegram-pairing', 'android', async page => {
      const shared = await page.evaluate(() => JSON.stringify(window.fixture.result()));
      assert.equal([shared, await page.locator('body').innerText(), ...output].some(text => text.includes(fakeToken)), false);
    });
    page.on('console', message => output.push(message.text()));
    page.on('pageerror', error => output.push(error.message));
    await page.evaluate(options => window.fixture.start(options), options);
    await button(page, 'Connect Telegram').click();
    return page;
  }

  async function submitToken(page) {
    await page.getByLabel('Bot token').fill(fakeToken);
    await button(page, 'Continue').click();
  }

  const result = page => page.evaluate(() => window.fixture.result());
  const answer = (page, index, messages) => page.evaluate(([index, messages]) => window.fixture.answer(index, messages), [index, messages]);
  const poll = (page, count) => page.waitForFunction(count => window.fixture.state.polls.length === count, count);
  const ownerConfirmed = page => page.getByText('@invented_example_bot', { exact: true }).waitFor();

  for (const kind of ['text', 'voice']) {
    const faults = ['failed save', 'journal changed', 'journal changed before retry', 'lost Inbox answer', 'Inbox write failed', 'two presses', 'reopen', 'lost journal answer',
      ...(kind === 'voice' ? ['lost upload answer'] : ['leading priority'])];
    for (const fault of faults) {
      test(`Quick Capture ${kind}: ${fault}`, async t => {
        const page = await fixture(t, 'quick-capture', 'desktop');
        const inboxFailure = ['reopen', 'Inbox write failed', 'journal changed before retry'].includes(fault);
        await page.evaluate(fault => window.fixture.start(fault), inboxFailure ? 'Inbox write failed' : fault);
        const voice = kind === 'voice';
        const panel = voice ? page.getByRole('dialog') : page;
        if (voice) {
          await button(page, 'Record').click();
          await page.waitForFunction(() => {
            const timer = document.querySelector('[role="timer"]');
            return timer && timer.textContent !== '0:00';
          });
        } else {
          await page.getByRole('textbox', { name: 'Inbox' }).fill(fault === 'leading priority' ? '(A) Visit the observatory' : 'Visit the observatory');
        }
        const save = button(panel, 'Save to Inbox');
        if (fault === 'two presses') {
          await save.evaluate((element, voice) => {
            for (let press = 0; press < 2; press++) {
              if (voice) element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
              else element.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
            }
          }, voice);
        } else {
          await save.click();
        }
        if (inboxFailure || ['failed save', 'journal changed', 'lost Inbox answer', 'lost upload answer', 'lost journal answer'].includes(fault)) {
          await panel.getByRole('alert').waitFor();
          const afterFailure = await page.evaluate(() => window.fixture.state());
          assert.equal(afterFailure.pendingFault, undefined);
          if (!voice && fault === 'lost journal answer') {
            assert.equal(afterFailure.pending, 1);
            assert.equal(afterFailure.inbox, '');
            assert.equal(await page.getByRole('textbox', { name: 'Inbox' }).isEditable(), false);
          }
          if (inboxFailure) {
            assert.equal(afterFailure.inbox, '');
            assert.equal(afterFailure.fileWrites, voice ? 1 : 0);
            assert.equal(afterFailure.pending, 1);
          }
          if (fault === 'reopen') {
            if (voice) await button(panel, 'Close').click();
            await button(page, 'Close').click();
            await page.evaluate(() => window.fixture.reopen());
            await page.evaluate(() => window.fixture.sync());
          } else {
            if (fault === 'journal changed before retry') await page.evaluate(() => window.fixture.editOtherList());
            await button(panel, voice ? 'Try again' : /^(Retry|Save to Inbox)$/u).click();
          }
        }
        if (fault !== 'reopen') await page.getByRole('status').getByText('Saved to Inbox', { exact: true }).waitFor();
        const state = await page.evaluate(() => window.fixture.state());
        assert.equal(state.pending, 0);
        assert.equal(state.uploads, 0);
        assert.equal(state.inbox, state.local);
        assert.equal(state.listWrites, 1);
        assert.equal(state.todo.trim(), fault === 'journal changed before retry' ? 'Pack a telescope' : '');
        assert.equal(state.inbox.trim().split(/\r?\n/u).length, 1);
        assert.equal(state.fileWrites, voice ? 1 : 0);
        if (voice) {
          assert.equal(state.audio.length, 1);
          assert.equal(state.audio[0].unchanged, true);
          assert.ok(state.audio[0].bytes > 0);
          assert.ok(state.inbox.trim().endsWith('file:' + state.audio[0].path));
          if (fault !== 'reopen') assert.equal(state.drafts, 0);
        } else {
          assert.match(state.inbox.trim(), fault === 'leading priority' ? /^\(A\) \d{4}-\d{2}-\d{2} Visit the observatory$/u :
            /^\d{4}-\d{2}-\d{2} Visit the observatory$/u);
        }
        assert.deepEqual(state.closes, fault === 'reopen' ? [false] : [true]);
      });
    }
  }

  const note = 'Visit the observatory';
  async function failedCapture(t, fault, text = note) {
    const page = await fixture(t, 'quick-capture', 'desktop');
    await page.evaluate(fault => window.fixture.start(fault), fault);
    await page.getByRole('textbox', { name: 'Inbox' }).fill(text);
    await button(page, 'Save to Inbox').click();
    await page.getByRole('alert').waitFor();
    assert.equal((await page.getByRole('alert').innerText()).includes(note), false);
    return page;
  }

  test('Quick Capture text: hide draft in errors', async t => {
    await failedCapture(t, 'echo draft');
    await failedCapture(t, 'echo draft', `(A) ${note}`);
  });

  test('Quick Capture text: offline folder', async t => {
    const page = await failedCapture(t, 'offline');
    assert.equal(await page.evaluate(() => localStorage.getItem('plaindo.quickCapture')), null);
    await button(page, 'Close').click();
    await page.evaluate(() => window.fixture.reopen());
    const input = page.getByRole('textbox', { name: 'Inbox' });
    assert.equal(await input.inputValue(), '');
    assert.ok(await input.isEditable());
    await input.fill('Pack binoculars');
    await button(page, 'Save to Inbox').click();
    await page.getByRole('alert').waitFor();
    assert.equal((await page.evaluate(() => window.fixture.state())).inbox, '');
    await button(page, 'Close').click();
    await page.evaluate(() => window.fixture.reconnect());
    const state = await page.evaluate(() => window.fixture.state());
    assert.equal(state.pending, 0);
    assert.deepEqual(state.inbox.trim().split(/\r?\n/u).map(line => line.slice(11)).sort(), ['Pack binoculars', note]);
    assert.equal(await page.evaluate(() => window.fixture.journal().acceptedShares.length), 1);
  });

  for (const exit of ['Cancel', 'Escape', 'X', 'restart']) {
    test(`Quick Capture text: restore after ${exit}`, async t => {
      const page = await failedCapture(t, 'failed save');
      const input = page.getByRole('textbox', { name: 'Inbox' });
      if (exit === 'Escape') await input.press('Escape');
      if (exit === 'Cancel') await button(page, exit).click();
      if (exit !== 'X' && exit !== 'restart') {
        assert.deepEqual((await page.evaluate(() => window.fixture.state())).closes, [false]);
      }
      if (exit === 'restart') {
        await page.reload();
        await page.waitForFunction(() => window.fixture);
        await page.evaluate(() => window.fixture.start('locked'));
        await page.getByLabel('PlainDo passcode').waitFor();
        assert.equal(await input.count(), 0);
        await page.getByLabel('PlainDo passcode').fill('invented');
        await button(page, 'Unlock').click();
      } else {
        await page.evaluate(() => window.fixture.reopen());
      }
      assert.equal(await input.inputValue(), note);
      assert.ok(await input.isEditable());
      await input.fill('Revised note');
      await page.evaluate(() => window.fixture.reopen());
      assert.equal(await input.inputValue(), 'Revised note');
      await input.fill('');
      await page.evaluate(() => window.fixture.reopen());
      assert.equal(await input.inputValue(), '');
    });
  }

  test('Quick Capture text: Cancel discards ordinary input', async t => {
    const page = await fixture(t, 'quick-capture', 'desktop');
    await page.evaluate(() => window.fixture.start());
    await page.getByRole('textbox', { name: 'Inbox' }).fill(note);
    await button(page, 'Cancel').click();
    await page.evaluate(() => window.fixture.reopen());
    assert.equal(await page.getByRole('textbox', { name: 'Inbox' }).inputValue(), '');
  });

  for (const fault of ['lost journal answer', 'failed save']) {
    test(`Quick Capture text: unavailable journal after ${fault}`, async t => {
      const page = await failedCapture(t, fault);
      const journal = await page.evaluate(() => window.fixture.journal());
      await page.reload();
      await page.waitForFunction(() => window.fixture);
      await page.evaluate(journal => window.fixture.start('journal unavailable', journal), journal);
      await page.getByRole('alert').waitFor();
      const input = page.getByRole('textbox', { name: 'Inbox' });
      assert.equal(await input.count(), 0);
      assert.ok(await button(page, 'Close').isVisible());
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('plaindo.quickCapture')).text), note);
      await button(page, 'Retry').click();
      assert.equal(await input.inputValue(), fault === 'failed save' ? note : '');
      assert.ok(await input.isEditable());
      if (fault === 'failed save') {
        await button(page, 'Save to Inbox').click();
        await page.getByRole('status').waitFor();
      } else {
        await page.evaluate(() => window.fixture.sync());
      }
      assert.equal(await page.evaluate(() => localStorage.getItem('plaindo.quickCapture')), null);
      assert.equal((await page.evaluate(() => window.fixture.state())).inbox.trim().slice(11), note);
    });
  }

  for (const scenario of ['restart', 'move', 'complete']) {
    test(`Quick Capture text: lost journal reply then ${scenario}`, async t => {
      const page = await failedCapture(t, 'lost journal answer');
      if (scenario === 'restart') {
        const journal = await page.evaluate(() => window.fixture.journal());
        await page.reload();
        await page.waitForFunction(() => window.fixture);
        await page.evaluate(journal => window.fixture.start(undefined, journal), journal);
      } else {
        await page.evaluate(async scenario => {
          await window.fixture.sync();
          if (scenario === 'move') await window.fixture.moveInbox();
          else window.fixture.completeRemotely();
          await window.fixture.sync();
          window.fixture.reopen();
        }, scenario);
      }
      const input = page.getByRole('textbox', { name: 'Inbox' });
      assert.equal(await input.inputValue(), '');
      assert.ok(await input.isEditable());
      assert.equal(await page.evaluate(() => localStorage.getItem('plaindo.quickCapture')), null);
      await page.evaluate(() => window.fixture.sync());
      const state = await page.evaluate(() => window.fixture.state());
      assert.equal(state.pending, 0);
      assert.equal(state.local, state.inbox);
      if (scenario === 'move') {
        assert.equal(state.inbox, '');
        assert.ok(state.todo.includes(note));
      } else if (scenario === 'complete') {
        assert.match(state.inbox.trim(), /^x .*Visit the observatory$/u);
      } else {
        assert.equal(state.inbox.trim().split(/\r?\n/u).length, 1);
        await page.evaluate(() => window.fixture.reopen());
        assert.equal(await input.inputValue(), '');
        await input.fill(note);
        await button(page, 'Save to Inbox').click();
        await page.getByRole('status').waitFor();
        assert.equal((await page.evaluate(() => window.fixture.state())).inbox.trim().split(/\r?\n/u).length, 2);
      }
    });
  }

  for (const [reason, known] of [
    ['a shared owner', true],
    ['another bot', { 502: { owner: 42, claimed: [] } }],
    ['a damaged record', { 501: { owner: 42, claimed: null } }],
    ['unreadable storage', 'unreadable'],
  ]) {
    test(`Telegram requires pairing for ${reason}`, async t => {
      const page = await pairing(t, { known });
      await submitToken(page);
      await poll(page, 1);
      assert.deepEqual((await result(page)).owners, []);
      await answer(page, 0, [{ sender: 99, code: true }]);
      await ownerConfirmed(page);
      assert.deepEqual((await result(page)).owners, [99]);
    });
  }

  test('Telegram rejects a wrong token without linking or publishing', async t => {
    const page = await pairing(t, { wrong: true });
    await submitToken(page);
    await page.getByRole('alert').getByText(/did not accept this token/u).waitFor();
    assert.deepEqual((await result(page)).owners, []);
    assert.deepEqual((await result(page)).writes, []);
  });

  for (const publish of ['succeeds', 'fails', 'conflicts']) {
    test(`Telegram accepts the right private pairing message and owner publishing ${publish}`, async t => {
      const page = await pairing(t, { publish });
      await page.clock.install();
      await submitToken(page);
      await poll(page, 1);
      await answer(page, 0, [{ sender: 99 }, { sender: 99, code: true, chat: 88 }]);
      await page.clock.fastForward(3100);
      await poll(page, 2);
      assert.deepEqual((await result(page)).owners, []);
      await answer(page, 1, [{ sender: 99 }, { sender: 42, code: true }]);
      await ownerConfirmed(page);
      const attempts = publish === 'conflicts' ? 2 : 1;
      await page.waitForFunction(count => window.fixture.state.writes.length === count, attempts);
      const state = await result(page);
      assert.deepEqual(state.owners, [42]);
      assert.deepEqual(state.writes[0].condition, { create: true });
      assert.equal(state.writes[0].path, '.gtd/telegram.json');
      assert.deepEqual(JSON.parse(state.writes[0].text), { version: 1, bots: { 501: { owner: 42, claimed: [] } } });
      if (publish === 'conflicts') {
        assert.deepEqual(state.writes[1].condition, { etag: '"1"' });
        assert.equal(state.shared[777].owner, 101);
      }
      assert.equal(state.shared?.[501]?.owner, publish === 'fails' ? undefined : 42);
    });
  }

  test('Telegram waits the retry_after interval before polling again', async t => {
    const page = await pairing(t);
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 100));
    await submitToken(page);
    await poll(page, 1);
    await answer(page, 0, 'limit');
    await page.clock.runFor(6999);
    assert.equal((await result(page)).polls, 1);
    await page.clock.runFor(1);
    assert.equal((await result(page)).polls, 2);
  });

  for (const point of ['token form', 'getMe', 'stage', 'owner poll', 'unmount']) {
    test(`Telegram abandons pairing at ${point}`, async t => {
      const hold = ['getMe', 'stage'].includes(point) ? point : undefined;
      const page = await pairing(t, { hold });
      await page.clock.install();
      if (point !== 'token form') await submitToken(page);
      if (hold) await page.waitForFunction(() => window.fixture.waiting());
      if (point === 'owner poll' || point === 'unmount') await poll(page, 1);
      if (point === 'unmount') {
        await page.evaluate(() => window.fixture.close());
      } else {
        await button(page, 'Cancel setup').click();
        await button(page, 'Connect Telegram').waitFor();
      }
      if (hold) await page.evaluate(() => window.fixture.release());
      if (point === 'owner poll' || point === 'unmount') await answer(page, 0, [{ sender: 42, code: true }]);
      await page.clock.runFor(3100);
      const state = await result(page);
      assert.equal(state.cancelled, point !== 'unmount');
      assert.equal(state.polls, point === 'owner poll' || point === 'unmount' ? 1 : 0);
      assert.deepEqual(state.owners, []);
      assert.deepEqual(state.writes, []);
    });
  }

  test('Telegram does not publish to either collection when storage changes during native save', async t => {
    const page = await pairing(t, { hold: 'save' });
    await submitToken(page);
    await poll(page, 1);
    await answer(page, 0, [{ sender: 42, code: true }]);
    await page.waitForFunction(() => window.fixture.waiting() === 'save');
    await page.evaluate(() => { window.fixture.switchCollection(); window.fixture.release(); });
    await ownerConfirmed(page);
    const state = await result(page);
    assert.deepEqual(state.owners, [42]);
    assert.deepEqual(state.writes, []);
  });

  for (const [path, platform] of [
    ['Android screen', 'android'], ['Windows screen', 'desktop'], ['settings import', 'android'], ['settings import', 'desktop'],
  ]) {
    for (const fails of [false, true]) {
      test(`Snooze: ${path} (${platform}), native ${fails ? 'failure' : 'success'}`, async t => {
        const page = await fixture(t, 'capture-settings', platform);
        await page.evaluate(({ path, fails }) => window.fixture.snooze(path, fails), { path, fails });
        if (path === 'Android screen') {
          await button(page, /^Snooze time:/u).click();
          await button(page.getByRole('dialog'), '30 minutes').click();
        } else if (path === 'Windows screen') {
          await page.getByRole('combobox', { name: 'Snooze time' }).selectOption('30');
        }
        await page.waitForFunction(() => window.fixture.published.length === 1);
        const result = await page.evaluate(() => window.fixture.snoozeResult());
        assert.equal(result.local, '30');
        assert.deepEqual(result.published, platform === 'android' ? [{ action: 'snooze', minutes: 30, local: '30' }] :
          [{ action: 'preferences', actions: true, ticklers: false, calendar: false, tasks: true, snooze: 30, local: '30' }]);
        if (path === 'Android screen' && fails) {
          assert.equal(await page.getByRole('alert').textContent(), 'Could not update reminders. Try again.');
        } else {
          assert.equal(await page.getByRole('alert').count(), 0);
        }
      });
    }
  }

  test('View icon update preserves an unknown stored icon and matches its ETag', async t => {
    const page = await fixture(t, 'capture-settings');
    const result = await page.evaluate(() => window.fixture.icons(0, { other: 'FutureIcon' }));
    assert.deepEqual(result.writes, [{ path: '.gtd/windows-view-icons.json', condition: { etag: '"0"' },
      data: { other: 'FutureIcon', focus: 'Focus' } }]);
    assert.deepEqual(result.saved, { focus: 'Focus' });
    assert.deepEqual(result.final, { other: 'FutureIcon', focus: 'Focus' });
  });

  for (const conflicts of [0, 4, 5]) {
    test(`View icon conditional write with ${conflicts} conflicts`, async t => {
      const page = await fixture(t, 'capture-settings');
      const result = await page.evaluate(conflicts => window.fixture.icons(conflicts), conflicts);
      const attempts = Math.min(conflicts + 1, 5);
      assert.deepEqual(result.reads, Array(attempts).fill('.gtd/windows-view-icons.json'));
      assert.deepEqual(result.writes.map(({ path, condition }) => [path, condition]), Array.from({ length: attempts }, (_, i) =>
        ['.gtd/windows-view-icons.json', i === 0 ? { create: true } : { etag: `"${i}"` }]));
      assert.deepEqual(result.writes.at(-1).data, conflicts ? { other: 'Inbox', focus: 'Focus' } : { focus: 'Focus' });
      if (conflicts === 5) {
        assert.equal(result.error, 'View icons changed while saving. Try again.');
        assert.deepEqual(result.final, { other: 'Inbox' });
      } else {
        assert.equal(result.error, undefined);
        assert.deepEqual(result.saved, result.final);
        assert.equal(result.final.focus, 'Focus');
      }
    });
  }
}
