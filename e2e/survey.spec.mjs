import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const title = 'Занятия для участников курса';
const format = 'Какой формат вам удобнее?';
const subjects = 'Какие темы вам интересны?';
const comment = 'Что добавить в программу?';
const feedback = 'Разбор командного проекта';
const ownFeedback = 'Пробный ответ автора';
const other = 'Работа с требованиями';
const screenshots = join(process.env.E2E_RUN, 'screenshots');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const link = (page, name) => page.getByRole('link', { name, exact: true });
const question = (page, n) => page.getByRole('group', { name: 'Вопрос ' + n, exact: true });

async function shot(page, name) {
  // На показе оставляем время прочитать результат каждого действия.
  if (process.env.E2E_DEMO === '1') await page.waitForTimeout(1400);
  const path = join(screenshots, name + '.png');
  await page.screenshot({ path, fullPage: true, animations: 'disabled' });
  await test.info().attach(name, { path, contentType: 'image/png' });
}

async function registerAndLogin(page, role) {
  const account = role === 'author' ? 'автор-курса' : 'участник-курса';
  const password = randomBytes(16).toString('hex') + 'Az7';
  async function fill() {
    await page.getByLabel('Логин', { exact: true }).fill(account);
    await page.getByLabel('Пароль', { exact: true }).fill(password);
  }
  await expect(page.getByRole('heading', { name: 'Регистрация', exact: true })).toBeVisible();
  await fill();
  await button(page, 'Зарегистрироваться').click();
  await expect(page.getByRole('heading', { name: 'Аккаунт создан' })).toBeVisible();
  await shot(page, role === 'author' ? '01-author-signup' : '09-respondent-signup');
  await link(page.getByRole('main'), 'Войти').click();
  await expect(page.getByRole('heading', { name: 'Вход', exact: true })).toBeVisible();
  await fill();
  await button(page, 'Войти').click();
  await expect(link(page, 'Создать опрос')).toBeVisible();
  await shot(page, role === 'author' ? '02-author-login' : '10-respondent-login');
}

async function addQuestion(page, n, text, type, options = []) {
  await button(page, 'Добавить вопрос').click();
  const group = question(page, n);
  await group.getByLabel('Текст вопроса').fill(text);
  await group.getByRole('combobox').selectOption(type);
  await group.getByLabel('Обязательный вопрос').check();
  for (const [index, option] of options.entries()) {
    await group.getByRole('textbox', { name: 'Вариант ' + (index + 1), exact: true }).fill(option);
  }
}

async function openSurvey(page, expectedStatus, reason) {
  const response = page.waitForResponse(
    (res) => res.request().method() === 'POST' && res.url().includes('/api/public/surveys/'),
  );
  await page.goto(surveyURL);
  const actual = await response;
  expect(actual.status()).toBe(expectedStatus);
  if (reason) {
    const body = await actual.json();
    expect(body.code).toBe(reason);
    expect(body).not.toHaveProperty('form');
    await expect(page.getByText(format, { exact: false })).toHaveCount(0);
  }
}

async function answer(page, own) {
  await page.getByRole('radio', { name: own ? 'Семинар' : 'Практикум' }).check();
  await page.getByRole('checkbox', { name: 'Проектирование' }).check();
  if (!own) {
    await page.getByRole('checkbox', { name: 'Другое' }).check();
    await page.getByLabel('Ваш вариант').fill(other);
  }
  await page.getByLabel('Ваш ответ').fill(own ? ownFeedback : feedback);
  await shot(page, own ? '15-author-test' : '11-choice');
  const sent = page.waitForResponse((res) => res.url().endsWith('/submissions'));
  await button(page, 'Отправить ответы').click();
  expect((await sent).status()).toBe(200);
  await expect(
    page.getByText(
      own ? 'Тест завершён. Ответы не вошли в статистику.' : 'Спасибо! Ваши ответы приняты.',
    ),
  ).toBeVisible();
  await shot(page, own ? '16-test-excluded' : '12-accepted');
}

async function checkResults(page) {
  const reach = page.getByRole('region', { name: 'Показатели охвата' });
  await expect(reach.locator('strong')).toHaveText(['1', '1', '1', /^0\s*%$/]);
  for (const [label, count, percent] of [
    ['Практикум', 1, 100],
    ['Семинар', 0, 0],
    ['Проектирование', 1, 50],
    ['Тестирование', 0, 0],
    ['Другое', 1, 50],
  ]) {
    const row = page.locator('dl > div').filter({ has: page.getByText(label, { exact: true }) });
    await expect(row.locator('dd span')).toHaveText(new RegExp('^' + count + '\\s'));
    await expect(row.locator('strong')).toHaveText(new RegExp('^' + percent + '\\s*%$'));
    expect(await row.locator('dd[aria-hidden] div').evaluate((el) => el.style.width)).toBe(
      percent + '%',
    );
  }
  await expect(page.getByText(other, { exact: true })).toBeVisible();
  await expect(page.getByText(feedback, { exact: true })).toBeVisible();
  await expect(page.getByText(ownFeedback, { exact: true })).toHaveCount(0);
}

// Этапы одного опроса идут по порядку. У автора и участника разные cookie.
test.describe.configure({ mode: 'serial' });
let author, respondent, surveyURL;

test.beforeAll(async ({ browser, baseURL }) => {
  await mkdir(screenshots, { recursive: true });
  author = await browser.newPage({ baseURL, viewport: { width: 1152, height: 840 } });
  respondent = await browser.newPage({
    baseURL,
    viewport: { width: 390, height: 844 },
    isMobile: true,
  });
  await author.bringToFront();
});

test.afterAll(async () => {
  await Promise.all([author?.close(), respondent?.close()]);
});

test('Автор создаёт опрос с тремя типами вопросов и публикует его', async ({ baseURL }) => {
  await author.goto('/register');
  await registerAndLogin(author, 'author');
  await link(author, 'Создать опрос').click();
  await author.getByLabel('Название опроса').fill(title);
  await author.getByRole('radio', { name: 'Только для авторизованных' }).check();
  await author.getByRole('radio', { name: 'Один раз' }).check();
  await shot(author, '03-create');
  await button(author, 'Создать черновик').click();
  await addQuestion(author, 1, format, 'SINGLE_CHOICE', ['Практикум', 'Семинар']);
  await addQuestion(author, 2, subjects, 'MULTIPLE_CHOICE', ['Проектирование', 'Тестирование']);
  await question(author, 2)
    .getByLabel(/Другое/)
    .check();
  await addQuestion(author, 3, comment, 'TEXT');
  await button(author, 'Сохранить вопросы').click();
  await expect(author.getByText('Вопросы сохранены.')).toBeVisible();
  await shot(author, '04-saved');
  await link(author, 'К списку опросов').click();
  await expect(link(author, title)).toBeVisible();
  await shot(author, '05-list');
  await link(author, title).click();
  await expect(question(author, 1).getByLabel('Текст вопроса')).toHaveValue(format);
  await expect(question(author, 2).getByLabel(/Другое/)).toBeChecked();
  await expect(question(author, 3).getByRole('combobox')).toHaveValue('TEXT');
  await expect(author.getByRole('radio', { name: 'Только для авторизованных' })).toBeChecked();
  await expect(author.getByRole('radio', { name: 'Один раз' })).toBeChecked();
  await shot(author, '06-reopened');
  await button(author, 'Опубликовать опрос').click();
  surveyURL = await author.getByLabel('Ссылка для респондентов').inputValue();
  expect(surveyURL.startsWith(baseURL + '/s/')).toBeTruthy();
  await shot(author, '07-published');
});

test('Гость входит под отдельной учётной записью и отправляет ответы', async () => {
  await respondent.bringToFront();
  await openSurvey(respondent, 403, 'loginRequired');
  await expect(respondent.getByRole('heading', { name: /Чтобы пройти опрос/ })).toBeVisible();
  await shot(respondent, '08-login-required');
  await link(respondent.getByRole('main'), 'Войти').click();
  await link(respondent, 'Зарегистрироваться').click();
  await registerAndLogin(respondent, 'respondent');
  await openSurvey(respondent, 200);
  await answer(respondent, false);
});

test('Результаты учитывают участника и исключают тест автора', async () => {
  await author.bringToFront();
  await link(author, 'Мои опросы').click();
  const results = author.getByRole('link', { name: /Результаты опроса/ });
  await expect(results).toBeVisible();
  const row = author.getByRole('row').filter({ has: results });
  await expect(row.getByRole('cell', { name: '1', exact: true })).toBeVisible();
  await expect(row.getByRole('cell').filter({ has: results })).toHaveText('Результаты');
  await shot(author, '13-completed');
  await results.click();
  await checkResults(author);
  const resultsURL = author.url();
  await shot(author, '14-results');
  await openSurvey(author, 200);
  await expect(author.getByText(/Вы автор опроса/)).toBeVisible();
  await answer(author, true);
  await author.goto(resultsURL);
  await checkResults(author);
  await shot(author, '17-results-unchanged');
});

test('Лимит запрещает повтор, после закрытия опрос недоступен', async () => {
  await respondent.bringToFront();
  await openSurvey(respondent, 409, 'limitReached');
  await expect(
    respondent.getByRole('heading', { name: /Лимит прохождений исчерпан/ }),
  ).toBeVisible();
  await shot(respondent, '18-limit');
  await author.bringToFront();
  await link(author, 'Мои опросы').click();
  await link(author, title).click();
  await button(author, 'Закрыть приём ответов').click();
  await expect(button(author, 'Открыть приём снова')).toBeVisible();
  await respondent.bringToFront();
  await openSurvey(respondent, 409, 'closed');
  await expect(respondent.getByRole('heading', { name: 'Приём ответов закрыт' })).toBeVisible();
  await shot(respondent, '19-closed');
});
