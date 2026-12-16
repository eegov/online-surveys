import { expect, test } from '@playwright/test';

test('цвет страницы следует за системой до ручного выбора и сохраняется после перезагрузки', async ({
  page,
}) => {
  const root = page.locator('html');
  const dark = 'rgb(13, 17, 23)';
  const light = 'rgb(255, 255, 255)';
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  await expect(root).toHaveCSS('background-color', dark);
  // Цвет фона задаётся до запуска React. Дожидаемся первого кадра с переключателем,
  // чтобы Chromium успел зарегистрировать исходное состояние медиазапроса.
  await expect(page.getByRole('button', { name: 'Включить светлую тему' })).toBeVisible();
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(root).toHaveCSS('background-color', light);
  await page.getByRole('button', { name: 'Включить тёмную тему' }).press('Enter');
  await expect(root).toHaveCSS('background-color', dark);
  await page.reload();
  await expect(root).toHaveCSS('background-color', dark);
  await page.getByRole('button', { name: 'Включить светлую тему' }).click();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveCSS('background-color', light);
});
