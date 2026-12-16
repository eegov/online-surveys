import { expect, test } from '@playwright/test';

for (const path of ['login', 'register']) {
  test(`/${path} резервирует одну строку и расширяется для длинной ошибки`, async ({ page }) => {
    let message = 'Укажите логин; Укажите пароль.';
    await page.route('**/api/auth/' + path, (route) =>
      route.fulfill({ status: 400, json: { code: 'VALIDATION_ERROR', message } }),
    );
    const form = page.locator('form');
    const positions = () =>
      form
        .locator('input, button')
        .evaluateAll((fields) => fields.map((field) => field.getBoundingClientRect().top));
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/' + path);
      await page.getByLabel('Логин').fill('автор');
      await page.getByLabel('Пароль').fill('пример-пароля');
      const before = await positions();
      message = 'Укажите логин; Укажите пароль.';
      await form.getByRole('button').click();
      await expect(form.getByRole('alert')).toHaveText(['Укажите логин', 'Укажите пароль']);
      expect(await positions()).toEqual(before);
      const rows = () =>
        form.getByRole('alert').evaluateAll((alerts) =>
          alerts.map((alert) => {
            const box = alert.parentElement;
            return (
              box.getBoundingClientRect().height / parseFloat(getComputedStyle(box).lineHeight)
            );
          }),
        );
      expect(await rows()).toEqual([1, 1]);
      message = 'Пароль слишком длинный: используйте до 36 символов кириллицы или до 72 латинских';
      await form.getByRole('button').click();
      await expect(form.getByRole('alert')).toHaveText(/Сократите пароль/);
      expect((await rows())[0]).toBeGreaterThan(1);
      const after = await positions();
      expect(after.slice(0, 2)).toEqual(before.slice(0, 2));
      expect(after[2]).toBeGreaterThan(before[2]);
    }
  });
}
