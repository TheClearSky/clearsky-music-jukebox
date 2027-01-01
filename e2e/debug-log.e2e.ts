import { expect, test } from '@playwright/test';
import { device } from './helpers';

test('the debug log can be copied in Settings without a session', async ({ browser }) => {
  const d = await device(browser);
  await d.page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await d.page.locator('nav button, [role=tab]', { hasText: /^Settings/ }).filter({ visible: true }).first().click();
  const key = d.page.getByRole('button', { name: 'Copy debug log' }).filter({ visible: true });
  await key.scrollIntoViewIfNeeded();
  await key.click();
  await expect(d.page.getByText('Debug log copied')).toBeVisible();
  const text = await d.page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain('player log (');
  expect(text).toMatch(/ua: .*Chrome/);
  await key.screenshot({ path: 'e2e/.out/debug-log-key.png' });
  await d.page.screenshot({ path: 'e2e/.out/debug-log-settings.png' });
  expect(d.errors).toEqual([]);
});
