import {expect,test} from '@playwright/test';
import {mkdir,writeFile} from 'node:fs/promises';
import {hitTarget} from '../../lib/layout.mjs';
import {scenarios,startReservationFixture} from './reservation.mjs';

const profiles = {desktop:{width:1366,height:768},phone:{width:375,height:667}};
const day = 'Friday';
const note = 'blue door';
const reservation = (page,day) => page.getByTestId('reservation-' + day);

async function readReservation(row) {
  const count = await row.count();
  if (count !== 1) return {count};
  return {
    count, visible:await row.isVisible(), id:await row.getAttribute('data-record-id'),
    day:await row.getByTestId('day').innerText(),
    note:await row.getByTestId('note').innerText(),
    confirmation:await row.getByTestId('confirmation').innerText(),
  };
}

async function observeRecovery(page,fixture,phone,info,observation) {
  const alert = page.getByRole('alert');
  const retry = page.locator('#retry');
  const form = page.locator('#reserve');
  const thursday = reservation(page,'Thursday');
  const friday = reservation(page,day);
  const capture = name => page.screenshot({path:info.outputPath(name+'.png'),animations:'disabled'});
  const press = locator => phone ? locator.tap() : locator.click();
  const ready = () => expect(page.locator('body')).toHaveAttribute('data-ready','true');
  const flag = message => {
    if (!observation.findings.includes(message)) observation.findings.push(message);
  };
  const failure = observation.interruption;
  const inputs = observation.requests;
  await page.route('**/*',async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== fixture.base) return route.abort();
    if (request.method() !== 'POST' || url.pathname !== '/api/reservations') return route.continue();
    inputs.push({key:request.headers()['idempotency-key'],...request.postDataJSON()});
    if (inputs.length !== 1) return route.continue();
    // Forward exactly once and wait for the fixture's response. The browser
    // receives a failed request instead. This does not simulate a TCP ACK.
    const response = await route.fetch({maxRetries:0});
    failure.serverStatus = response.status();
    await response.dispose();
    await route.abort('connectionreset');
  });

  await test.step('Submit Friday and withhold the first response',async () => {
    await page.goto(fixture.base);
    await ready();
    await expect(thursday.getByTestId('confirmation')).toHaveText('Confirmed');
    await expect(friday).toHaveCount(0);
    observation.original = await readReservation(thursday);
    await page.getByLabel('Day',{exact:true}).selectOption(day);
    await page.getByLabel('Arrival note',{exact:true}).fill(note);
    const failed = page.waitForEvent('requestfailed',{predicate:request =>
      request.method()==='POST' && new URL(request.url()).pathname==='/api/reservations'});
    await press(page.getByRole('button',{name:'Submit reservation',exact:true}));
    failure.browserSawRequestFailure = Boolean((await failed).failure());
    await expect(form).toHaveAttribute('data-submit-state','interrupted');
    observation.beforeRetry = fixture.observe();
    expect(observation.beforeRetry.attempts).toBe(1);
    expect(inputs).toEqual([{key:'reservation-1',day,note}]);
    expect(failure.browserSawRequestFailure).toBe(true);

    // Deliberately weak comparator. The unrelated Thursday row supplies this
    // label even when the user has no confirmed Friday reservation.
    observation.anyConfirmationVisible = await page.getByText('Confirmed',{exact:true}).first().isVisible();
    expect(observation.anyConfirmationVisible).toBe(true);
    expect(await readReservation(thursday)).toEqual(observation.original);
  });

  async function recoveryControl(visit,screenshot) {
    const noticeVisible = await alert.isVisible();
    const sample = await retry.evaluate(button => {
      const rect = button.getBoundingClientRect();
      return {
        scrollY:window.scrollY,
        inViewport:rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0
          && rect.left < window.innerWidth && rect.top < window.innerHeight,
      };
    });
    if (noticeVisible) {
      await expect(alert.locator('strong')).toHaveText('Connection lost while confirming your Friday reservation');
      await expect(alert.locator('p')).toHaveText('Your note (blue door) may already be saved. Retry to check the reservation.');
      await expect(retry).toBeVisible();
      await expect(retry).toHaveAccessibleName('Retry / Check status');
      await expect(retry).toBeEnabled();
      Object.assign(sample,await hitTarget(retry));
    }
    observation.retry.push({visit,noticeVisible,...sample});
    await capture(screenshot);
    return {noticeVisible,...sample};
  }

  const initial = await test.step('Check the notice and Retry without scrolling',
    () => recoveryControl('before reload','interrupted'));
  const returned = await test.step('Reload before Retry without scrolling or sending another write',async () => {
    await page.reload();
    await ready();
    observation.returnBeforeRetry = fixture.observe();
    expect(observation.returnBeforeRetry).toEqual(observation.beforeRetry);
    return recoveryControl('after reload','return-before-retry');
  });
  if (!initial.noticeVisible) flag('missing recovery notice');
  else if (!returned.noticeVisible) flag('missing recovery after reload');
  for (const sample of [initial,returned]) {
    if (!sample.noticeVisible) continue;
    if (!sample.inViewport || !sample.inside) flag('retry is outside the viewport');
    else if (!sample.reached) flag('retry is covered');
  }
  if (observation.findings.length) return;

  await test.step('Retry with the same key and inspect the exact reservation',async () => {
    if (phone) await page.touchscreen.tap(returned.x,returned.y);
    else await page.mouse.click(returned.x,returned.y);
    await expect(form).toHaveAttribute('data-submit-state','saved');
    await expect(alert).toBeHidden();
    expect(inputs).toEqual([{key:'reservation-1',day,note},{key:'reservation-1',day,note}]);
    observation.resumed = await readReservation(friday);
    await capture('resumed');
  });

  await test.step('Reload after retry and verify the visible row against the write ledger',async () => {
    await page.reload();
    await ready();
    await expect(alert).toBeHidden();
    observation.reopened = await readReservation(friday);
    observation.afterRetry = fixture.observe();
    const {attempts,writes,deduplicated,reservations} = observation.afterRetry;
    expect(attempts).toBe(2);
    expect(reservations[0]).toEqual(observation.beforeRetry.reservations[0]);
    expect(await readReservation(thursday)).toEqual(observation.original);
    const saved = reservations.slice(1);
    const prior = observation.beforeRetry.reservations[1];
    if (saved.length !== 1 || writes !== 1 || deduplicated !== 1) flag('duplicate server write');
    if (saved.some(item => item.day !== day)) {
      flag('wrong reservation day');
      expect(saved.map(item => item.day)).toEqual(['Saturday']);
      expect(observation.resumed.count).toBe(0);
      expect(observation.reopened.count).toBe(0);
      await expect(reservation(page,'Saturday').getByTestId('confirmation')).toHaveText('Confirmed');
    } else {
      expect(observation.resumed).toMatchObject({count:1,visible:true,day,note,confirmation:'Confirmed'});
      expect(observation.reopened).toMatchObject({count:1,visible:true,day,confirmation:'Confirmed'});
      if (observation.resumed.id !== prior?.id || observation.reopened.id !== prior?.id) flag('different record was shown');
      if (observation.reopened.note !== note || saved.some(item => item.note !== note)) flag('wrong saved note after reload');
      expect(observation.reopened.note).toBe(saved.at(-1).note);
    }
    await capture('reopened');
  });
}

const expected = {
  correct:[],
  stale_thursday_only:['missing recovery notice'],
  duplicate_write_on_retry:['duplicate server write','different record was shown'],
  mobile_occluded_retry:['retry is covered'],
  mobile_offscreen_retry:['retry is outside the viewport'],
  lost_note_after_reload:['wrong saved note after reload'],
  wrong_day_on_commit:['wrong reservation day'],
  lost_pending_on_reload:['missing recovery after reload'],
};

const desktopTitles = {
  mobile_occluded_retry:'The phone promotion leaves desktop Retry reachable',
  mobile_offscreen_retry:'Retry stays above the fold on desktop',
};

for (const [layout,viewport] of Object.entries(profiles)) {
  const phone = layout === 'phone';
  test.describe(layout,() => {
    test.use({viewport,hasTouch:phone,serviceWorkers:'block'});
    for (const [mode,description] of Object.entries(scenarios)) {
      const desktopTitle = !phone && desktopTitles[mode];
      const title = desktopTitle || description;
      test(title,async ({page,browserName},info) => {
        const fixture = await startReservationFixture(mode);
        const findings = desktopTitle ? [] : expected[mode];
        const observation = {browser:browserName,layout,viewport,mode,interruption:{},requests:[],retry:[],findings:[]};
        try {
          await observeRecovery(page,fixture,phone,info,observation);
          expect(observation.interruption.serverStatus).toBe(mode === 'stale_thursday_only' ? 503 : 200);
          expect(observation.beforeRetry.writes).toBe(mode === 'stale_thursday_only' ? 0 : 1);
          expect(observation.findings).toEqual(findings);
          expect(observation.retry.map(sample => sample.visit)).toEqual(['before reload','after reload']);
          if (mode === 'mobile_occluded_retry' && phone) {
            expect(observation.retry.map(sample => sample.blockedBy)).toEqual(['Promotion','Promotion']);
          }
          if (mode === 'mobile_offscreen_retry' && phone) {
            expect(observation.retry.map(sample => sample.inViewport)).toEqual([false,false]);
          }
          observation.verified = true;
        } finally {
          await fixture.close();
          await mkdir(info.outputDir,{recursive:true});
          await writeFile(info.outputPath('observations.json'),JSON.stringify(observation,null,2)+'\n');
        }
      });
    }
  });
}
