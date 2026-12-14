import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {test} from 'node:test';
import {chromium, expect} from '@playwright/test';
import {startDesk} from '../lib/desk.mjs';

test('the local console starts a recovery run, links evidence, and fits a phone viewport', async t => {
  const home = mkdtempSync(join(tmpdir(),'user-lab-desk-'));
  const desk = await startDesk({home});
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    desk.close();
    rmSync(home,{recursive:true,force:true});
  });
  const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const errors = [];
  page.on('pageerror',error => errors.push(error.message));
  await page.goto(desk.base);
  await expect(page.getByLabel('Application')).toHaveValue('example-learning.json');
  await page.getByLabel('Application').selectOption('example-retry.json');
  await expect(page.getByLabel('Test suite')).toHaveValue('journeys');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),390);
  await page.getByRole('button',{name:'Start run'}).tap();
  await expect(page.getByRole('link',{name:'Open report'})).toBeVisible({timeout:30000});
  await expect(page.getByRole('status')).toHaveText('Complete');
  await expect(page.getByRole('link',{name:'Practice pickup',exact:true})).toBeVisible();
  await page.getByRole('link',{name:'Open report'}).tap();
  await expect(page.getByRole('heading',{name:'Checks passed'})).toBeVisible();
  await expect(page.getByRole('button',{name:'All',exact:true})).toBeVisible();
  await expect(page.getByText('Recover a pickup note after an unavailable time slot').first()).toBeVisible();
  assert.deepEqual(errors,[]);
});

test('the console learns, displays a saved journey, and replays it without a provider', async t => {
  const home = mkdtempSync(join(tmpdir(),'user-lab-desk-'));
  const desk = await startDesk({home});
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    desk.close();
    rmSync(home,{recursive:true,force:true});
  });
  const page = await browser.newPage();
  await page.goto(desk.base);
  await expect(page.getByLabel('Application')).toHaveValue('example-learning.json');
  const exploration = page.getByRole('combobox',{name:'Exploration',exact:true});
  const reviewer = page.getByRole('combobox',{name:'Visual review',exact:true});
  await exploration.selectOption('consult');
  await expect(page.getByRole('checkbox',{name:/Gemini and Jev, plus OpenAI when they disagree/})).toBeVisible();
  await expect(page.getByRole('checkbox',{name:/I’m using synthetic data/})).not.toBeChecked();
  await reviewer.selectOption('jev');
  await expect(page.getByRole('checkbox',{name:/Visual review can send a screenshot to Jev/})).toBeVisible();
  await reviewer.selectOption('off');
  await exploration.selectOption('offline');
  await expect(page.getByRole('checkbox',{name:/I’m using synthetic data/})).toBeHidden();
  await page.getByRole('button',{name:'Start run'}).click();
  await expect(page.getByRole('link',{name:'Open report'})).toBeVisible({timeout:30000});
  await expect(page.getByLabel('Test suite').locator('option[value=replay]')).toBeEnabled();
  await page.getByLabel('Test suite').selectOption('replay');
  await expect(page.getByRole('combobox',{name:'Saved journey',exact:true})).toBeVisible();
  await expect(exploration).toBeHidden();
  await page.getByRole('button',{name:'Start run'}).click();
  await expect(page.getByText(/Replay a saved journey · 2 completed/)).toBeVisible({timeout:30000});
  await expect(page.getByRole('status')).toHaveText('Complete');
  await expect(page.getByRole('link',{name:'Open report'})).toBeVisible();
});
