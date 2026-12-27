// Run with Node and an existing Playwright installation on NODE_PATH.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { chromium, webkit } = require('playwright');

const langs = ['pt-BR', 'es', 'en'];
const files = ['index', 'privacy', 'terms'];
// Keep the expected translations independent of the page's heading and link order.
const apps = { calastro: 'Calastro', 'mao-de-onze': 'Mão de Onze' };
const labels = {
  'pt-BR': ['Suporte', 'Privacidade', 'Termos'],
  es: ['Ayuda', 'Privacidad', 'Términos'],
  en: ['Support', 'Privacy', 'Terms'],
};
const header = langs.map(lang => `<a href="#${lang}">${lang}</a>`).join(' ');
const pages = new Map();
for (const [app, name] of Object.entries(apps)) {
  for (const [index, file] of files.entries()) {
    const path = `${app}/${file}.html`;
    const source = readFileSync(join(__dirname, '../..', path), 'utf8');
    assert.equal(source.match(/<script\b/gi)?.length, 1, `${path} needs exactly one script`);
    const [, script] = source.match(/<script>([\s\S]*?)<\/script>/);
    // Retain the actual styles, switcher, headings and navigation. Omit prose and contacts.
    const body = source.replace(/(<(p|small|h2)\b[^>]*>)[\s\S]*?(<\/\2>)/gi, '$1sample$3');
    assert.ok(!/mailto:|tel:|https?:\/\/|[\w.+-]+@[\w.-]+\.\w+/i.test(body), `${path} needs redaction`);
    pages.set(`https://source.invalid/${path}`, {
      body, name, file, title: lang => `${name}: ${labels[lang][index]}`,
    });

    const sections = langs.map(lang => {
      const nav = files.map(f => `<a href="${f}.html#${lang}">${f} ${lang}</a>`).join(' ');
      const heading = file === 'index' ? 'A &amp; B' : `A &amp; B: ${file} ${lang}`;
      return `<section id="${lang}" lang="${lang}"><nav>${nav}</nav><h1>${heading}</h1></section>`;
    }).join('');
    pages.set(`https://support.invalid/${path}`, {
      title: lang => `A & B: ${file} ${lang}`,
      body: `<!doctype html><html lang="pt-BR">
        <title>A &amp; B: ${file} pt-BR</title><header>${header}</header>
        <main>${sections}</main><script>${script}</script></html>`,
    });
  }
}

async function checkMarkup(page, { name, file, title }) {
  const path = new URL(page.url()).pathname;
  assert.equal(await page.locator('html[lang="pt-BR"] head title').count(), 1, `${path} default language`);
  assert.ok(await page.title() === title('pt-BR'), `${path} static title`);
  assert.equal(await page.locator('main section').count(), langs.length, `${path} sections`);
  for (const lang of langs) {
    const section = page.locator(`main section#${lang}[lang="${lang}"]`);
    assert.equal(await section.count(), 1, `${path} ${lang} section language`);
    assert.ok(await section.isVisible(), `${path} ${lang} visibility without JavaScript`);
    const heading = file === 'index' ? name : title(lang);
    assert.ok(await section.locator('h1').textContent() === heading, `${path} ${lang} heading`);
    const links = await section.locator('nav a').evaluateAll(nodes =>
      nodes.map(a => [a.getAttribute('href'), a.textContent]));
    assert.equal(links.length, files.length, `${path} ${lang} links`);
    for (const [i, [href, label]] of links.entries()) {
      assert.ok(href === `${files[i]}.html#${lang}`, `${path} ${lang} link ${i} destination`);
      assert.ok(label === labels[lang][i], `${path} ${lang} link ${i} label`);
    }
  }
}

for (const engine of [chromium, webkit]) {
  test(`${engine.name()} support page titles`, async t => {
    const browser = await engine.launch();
    t.after(() => browser.close());
    const failures = [];
    let checks = 0;
    for (const [locale, fallback] of [['en-US', null], ['es-MX', 'es'], ['pt-PT', 'pt-BR'], ['fr-FR', 'en']]) {
      const context = await browser.newContext({
        locale, javaScriptEnabled: !!fallback, offline: true, serviceWorkers: 'block',
      });
      const page = await context.newPage();
      page.on('pageerror', () => failures.push('script error'));
      await context.route('**/*', route => {
        const body = pages.get(route.request().url().split('#')[0])?.body;
        if (body) return route.fulfill({ body, contentType: 'text/html' });
        failures.push('unexpected request');
        return route.abort();
      });
      for (const [url, fixture] of pages) {
        async function check(lang, step, hash = '#' + lang) {
          const selected = fallback ? lang : 'pt-BR';
          assert.equal(new URL(page.url()).hash, hash);
          await page.locator(`html[lang="${selected}"] section#${lang}`).waitFor();
          assert.equal(await page.locator('section:visible').count(), fallback ? 1 : 3);
          if (await page.title() !== fixture.title(selected)) failures.push([url, locale, step]);
          checks++;
        }
        await page.goto(url + '#es');
        if (!fallback && fixture.name) await checkMarkup(page, fixture);
        await check('es', 'direct');
        for (const lang of ['pt-BR', 'en']) {
          await page.locator(`header a[href="#${lang}"]`).click();
          await page.locator(`section#${lang}:target`).waitFor();
          await check(lang, 'click-' + lang);
        }
        await page.goBack();
        await check('pt-BR', 'back');
        await page.goForward();
        await check('en', 'forward');
        await page.reload();
        await check('en', 'reload');
        await page.goto(url + '#unknown');
        await check(fallback || 'pt-BR', 'unknown', '#unknown');
        await page.goto(url);
        await page.reload();
        await check(fallback || 'pt-BR', 'missing', '');
        if (fixture.name) {
          await page.locator('header a[href="#es"]').press('Enter');
          await page.locator('section#es:target').waitFor();
          await check('es', 'keyboard-es');
        }
      }
      await context.close();
    }
    t.diagnostic(`${checks} states, ${failures.length} failures`);
    assert.deepEqual(failures, []);
  });
}
