import { writeFile } from 'node:fs/promises';
import { connect } from './e2e/driver.mjs';

const ui = await connect();
try {
  const firstPresenter = await ui.rendered('#current');
  await ui.click('#audience-toggle');
  await ui.switchTo('audience');
  const firstAudience = await ui.rendered('#slide');
  await ui.switchTo('presenter');
  await ui.click('#next-button');
  await ui.waitFor("return document.querySelector('#slide-progress')?.value === 2", 'page 2');
  await ui.rendered('#current', firstPresenter);
  await ui.switchTo('audience');
  await ui.rendered('#slide', firstAudience);
  console.log('Presenter and audience rendered both slides.');
} catch (error) {
  const screenshot = await ui.session('/screenshot').catch(() => null);
  if (screenshot) {
    await writeFile('e2e-failure.png', Buffer.from(screenshot, 'base64'));
    console.error('Screenshot: e2e-failure.png');
  }
  throw error;
} finally {
  await ui.close();
}
