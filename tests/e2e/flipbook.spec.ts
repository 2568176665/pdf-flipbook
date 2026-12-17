import { expect, test, type Page } from '@playwright/test';
import {
  buildFailedPagePdf,
  buildMixedOrientationPdf,
  buildOddPagePdf,
  buildSamplePdf,
} from './helpers/createTestPdf';

const SAMPLE_PDF = buildSamplePdf(8);
const ODD_PDF = buildOddPagePdf();
const MIXED_ORIENTATION_PDF = buildMixedOrientationPdf(5);
const FAILED_PAGE_PDF = buildFailedPagePdf(5, 5);

async function setupFixturePdfRoute(page: Page) {
  await page.route('**/test-fixture.pdf', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/pdf',
      headers: {
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      },
      body: SAMPLE_PDF,
    });
  });
}

async function waitForViewerReady(page: Page, totalPages = 8) {
  await page.waitForSelector(`.fb-root[data-total-pages="${totalPages}"]`);
  await page.waitForSelector('.fb-loading-pill', { state: 'detached' });
  // Allow initial WebGL/CSS page texture upload and animation settle
  await page.waitForTimeout(450);
}

const DPRS = [1, 1.25, 1.5, 2] as const;
const THEMES = ['light', 'dark'] as const;

test.describe('Visual regression across fixed DPRs and themes', () => {
  for (const dpr of DPRS) {
    for (const theme of THEMES) {
      test(`WebGL2 spread screenshot at DPR=${dpr}, theme=${theme}`, async ({ browser }) => {
        const context = await browser.newContext({
          viewport: { width: 1280, height: 720 },
          deviceScaleFactor: dpr,
        });
        const page = await context.newPage();
        const errors: string[] = [];
        page.on('pageerror', (err) => errors.push(err.message));
        page.on('console', (msg) => {
          if (msg.type() === 'error') errors.push(msg.text());
        });

        await setupFixturePdfRoute(page);
        await page.goto(
          `/?pdf=/test-fixture.pdf&engine=webgl&theme=${theme}&page=2&duration=180&contact=0`,
        );
        await waitForViewerReady(page);

        await expect(page.locator('.fb-root')).toHaveAttribute('data-engine', 'webgl');
        await expect(page.locator('.fb-root')).toHaveAttribute('data-theme', theme);
        await expect(page.locator('.fb-root')).toHaveAttribute('data-page', '2');

        await expect(page).toHaveScreenshot(`webgl-dpr-${dpr}-${theme}.png`);
        expect(errors).toEqual([]);
        await context.close();
      });
    }
  }

  for (const theme of THEMES) {
    test(`CSS 3D fallback spread screenshot, theme=${theme}`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 720 },
        deviceScaleFactor: 1,
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (err) => errors.push(err.message));
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
      });

      await setupFixturePdfRoute(page);
      await page.goto(
        `/?pdf=/test-fixture.pdf&engine=css&theme=${theme}&duration=180&contact=0#page=2`,
      );
      await waitForViewerReady(page);

      await expect(page.locator('.fb-root')).toHaveAttribute('data-engine', 'css');
      await expect(page.locator('.fb-root')).toHaveAttribute('data-page', '2');
      await expect(page).toHaveScreenshot(`css-dpr-1-${theme}.png`);
      await page.getByRole('button', { name: 'More', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Search' }).click();
      await expect(page.locator('.fb-search-dialog')).toBeVisible();
      await expect(page.locator('.fb-popover-menu')).toBeHidden();
      expect(errors).toEqual([]);
      await context.close();
    });
  }
});

test('WebGL keeps the landing sheet above the old page through the last frame', async ({ page }) => {
  await setupFixturePdfRoute(page);
  await page.clock.install();
  await page.goto('/?pdf=/test-fixture.pdf&engine=webgl&page=2&duration=705&contact=0');
  await waitForViewerReady(page);
  await expect(page.locator('.fb-root')).toHaveAttribute('data-engine', 'webgl');
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 500)));

  for (const key of ['ArrowRight', 'ArrowLeft']) {
    await page.keyboard.press(key);
    // 44 frames take 704 ms on Playwright's clock. Sample the solid part of
    // the PDF header just before and after the old sheet is hidden.
    await page.clock.runFor(704);
    const clip = { x: key === 'ArrowRight' ? 530 : 940, y: 72, width: 65, height: 40 };
    const landing = await page.screenshot({ clip });
    await page.clock.runFor(48);
    const settled = await page.screenshot({ clip });
    const changedPixels = await page.evaluate(async ({ landing, settled }) => {
      const ctx = document.createElement('canvas').getContext('2d')!;
      const readPixels = async (data: string) => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + data;
        await img.decode();
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, img.width, img.height).data;
      };
      const before = await readPixels(landing);
      const after = await readPixels(settled);
      let changed = 0;
      for (let i = 0; i < before.length; i += 4) {
        if (Math.abs(before[i]! - after[i]!) > 20) changed++;
      }
      return changed;
    }, { landing: landing.toString('base64'), settled: settled.toString('base64') });
    expect(changedPixels, key).toBe(0);
  }
});

test('thumbnail toggle stays in place and keeps the book painted during resize', async ({ page }) => {
  await setupFixturePdfRoute(page);
  await page.goto('/?pdf=/test-fixture.pdf&engine=webgl&page=4&contact=0');
  await waitForViewerReady(page);
  const toggle = page.getByRole('button', { name: 'Open thumbnails' });
  const original = await toggle.boundingBox();
  const samples = await page.evaluateHandle(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('.fb-webgl-canvas')!;
    const ctx = document.createElement('canvas').getContext('2d')!;
    const alpha: number[] = [];
    let width = canvas.width;
    new ResizeObserver(() => {
      if (canvas.width === width) return;
      width = canvas.width;
      ctx.clearRect(0, 0, 1, 1);
      ctx.drawImage(canvas, width * 0.6, canvas.height / 2, 1, 1, 0, 0, 1, 1);
      alpha.push(ctx.getImageData(0, 0, 1, 1).data[3]!);
    }).observe(canvas);
    return alpha;
  });
  const viewport = page.locator('.fb-stage-viewport');
  await toggle.click();
  await expect(viewport).toHaveCSS('width', '1060px');
  const opened = await samples.jsonValue();
  expect(opened.length).toBeGreaterThan(0);
  expect(Math.min(...opened)).toBe(255);
  await expect(page.locator('.fb-sidemenu-header')).toBeHidden();
  const close = page.getByRole('button', { name: 'Close thumbnails' });
  expect(await close.boundingBox()).toEqual(original);
  await close.click();
  await expect(viewport).toHaveCSS('width', '1280px');
  const all = await samples.jsonValue();
  expect(all.length).toBeGreaterThan(opened.length);
  expect(Math.min(...all)).toBe(255);
  await expect(toggle).toBeVisible();
});

test('mobile thumbnail panel leaves the same toolbar target available to close it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setupFixturePdfRoute(page);
  await page.goto('/?pdf=/test-fixture.pdf&engine=css&page=4');
  await waitForViewerReady(page);
  const toggle = page.getByRole('button', { name: 'Open thumbnails' });
  const original = await toggle.boundingBox();
  await toggle.click();
  const panel = page.getByRole('complementary', { name: 'Thumbnails' });
  await expect(panel).toBeVisible();
  const close = page.getByRole('button', { name: 'Close thumbnails' });
  expect(await close.boundingBox()).toEqual(original);
  const bounds = await panel.boundingBox();
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(original!.y);
  await close.click();
  await expect(panel).toBeHidden();
});

test.describe('Rapid flipping, prefetch cancellation, and texture disposal', () => {
  test('rapidly flipping pages cancels obsolete prefetch renders and disposes textures cleanly', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    await setupFixturePdfRoute(page);
    // Tight 2 MB cache budget forces LRU eviction + GPU texture disposal across 8 pages
    await page.goto('/?pdf=/test-fixture.pdf&engine=webgl&budgetMb=2&duration=120&contact=0');
    await waitForViewerReady(page);

    // Rapid consecutive flips forward then backward
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(35);
    }
    await page.waitForTimeout(350);

    const forwardPage = await page.locator('.fb-root').getAttribute('data-page');
    expect(Number(forwardPage)).toBeGreaterThanOrEqual(5);

    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('ArrowLeft');
      await page.waitForTimeout(35);
    }
    await page.waitForTimeout(350);

    const statsAfterFlips = await page.evaluate(() => {
      const handle = (window as unknown as { __FLIPBOOK_HANDLE__?: { getCacheStats: () => unknown } })
        .__FLIPBOOK_HANDLE__;
      return handle?.getCacheStats() as { usedBytes: number; maxBudgetBytes: number } | undefined;
    });
    expect(statsAfterFlips).toBeDefined();
    expect(statsAfterFlips!.usedBytes).toBeLessThanOrEqual(statsAfterFlips!.maxBudgetBytes);

    // Dispose engine & release all WebGL textures and ImageBitmaps without errors
    const statsAfterDispose = await page.evaluate(() => {
      const handle = (
        window as unknown as {
          __FLIPBOOK_HANDLE__?: { dispose: () => void; getCacheStats: () => unknown };
        }
      ).__FLIPBOOK_HANDLE__;
      handle?.dispose();
      return handle?.getCacheStats() as { usedBytes: number; entryCount: number } | undefined;
    });

    expect(statsAfterDispose?.usedBytes).toBe(0);
    expect(statsAfterDispose?.entryCount).toBe(0);
    expect(errors).toEqual([]);
  });
});

test.describe('TextLayer, native dialog, and contact popover', () => {
  test('renders selectable PDF TextLayer and opens/closes native dialogs and popovers', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    await setupFixturePdfRoute(page);
    await page.goto('/?pdf=/test-fixture.pdf&engine=webgl&page=2&duration=120');
    await waitForViewerReady(page);

    // TextLayer should contain selectable PDF text for settled page 2
    await expect(page.locator('.textLayer').first()).toContainText(
      'Great-Will Flipbook Test Text - Page 2',
    );

    // Open and dismiss native Share <dialog>
    await page.getByRole('button', { name: 'Share' }).click();
    const shareDialog = page.locator('dialog.fb-dialog[open]');
    await expect(shareDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(shareDialog).toBeHidden();

    // Open and dismiss Contact popover
    await page.getByRole('button', { name: 'Contact Us' }).click();
    const contactPopup = page.locator('.fb-contact-popup:popover-open');
    await expect(contactPopup).toBeVisible();
    await expect(contactPopup.getByRole('link')).toHaveCount(5);
    await expect(contactPopup.locator('a > svg[aria-hidden="true"]')).toHaveCount(5);
    for (const [name, color] of Object.entries({
      WhatsApp: 'rgb(37, 211, 102)',
      LinkedIn: 'rgb(10, 102, 194)',
      Facebook: 'rgb(8, 102, 255)',
      YouTube: 'rgb(255, 0, 51)',
    })) {
      await expect(contactPopup.getByRole('link', { name }).locator('svg')).toHaveCSS('fill', color);
    }
    await expect(contactPopup.getByText('Official website')).toBeVisible();
    await page.getByRole('button', { name: 'Contact Us' }).click();
    await expect(contactPopup).toBeHidden();
    await page.getByRole('button', { name: 'Contact Us' }).click();
    await expect(contactPopup).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(contactPopup).toBeHidden();

    expect(errors).toEqual([]);
  });
});

for (const engine of ['css', 'webgl']) {
  test(`page gestures: ${engine} desktop cover click and spread drag`, async ({ page }) => {
    await setupFixturePdfRoute(page);
    await page.goto(`/?pdf=/test-fixture.pdf&engine=${engine}&duration=180&mode=double`);
    await waitForViewerReady(page);
    const root = page.locator('.fb-root');
    await page.mouse.click(555, 335);
    await expect(root).toHaveAttribute('data-page', '3');
    await expect(page.locator('.fb-pdf-page-overlay[data-page-number="2"]')).toBeVisible();
    await page.mouse.move(375, 355);
    await page.mouse.down();
    await page.mouse.move(680, 355, { steps: 8 });
    await page.mouse.up();
    await expect(root).toHaveAttribute('data-page', '1');
  });

  test(`page gestures: ${engine} mobile tap, swipe both ways and cancel`, async ({ browser }) => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await setupFixturePdfRoute(page);
    await page.goto(`/?pdf=/test-fixture.pdf&engine=${engine}&duration=180`);
    await waitForViewerReady(page);
    const root = page.locator('.fb-root');
    await expect(root).toHaveAttribute('data-page-mode', 'single');
    const touch = await page.context().newCDPSession(page);
    const swipe = async (from: number, to: number, cancel = false) => {
      for (let i = 0; i <= 6; i++) {
        await touch.send('Input.dispatchTouchEvent', {
          type: i ? 'touchMove' : 'touchStart',
          touchPoints: [{ x: from + (to - from) * i / 6, y: 392 }],
        });
      }
      await touch.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] });
    };
    const settled = async (n: number) => {
      await expect(root).toHaveAttribute('data-page', String(n));
      await expect(page.locator(`.fb-pdf-page-overlay[data-page-number="${n}"]`)).toBeVisible();
    };
    await page.touchscreen.tap(285, 392);
    await settled(2);
    await swipe(155, 32);
    await settled(3);
    await swipe(205, 350, true);
    await settled(3);
    await swipe(205, 350);
    await settled(2);
    await page.close();
  });
}

test('reading controls: jump while scrubbing and reset zoom', async ({ page }) => {
  await setupFixturePdfRoute(page);
  await page.goto('/?pdf=/test-fixture.pdf&engine=webgl&duration=180');
  await waitForViewerReady(page);
  const root = page.locator('.fb-root');
  const slider = page.getByRole('slider', { name: 'Browse pages' });
  const box = await slider.boundingBox();
  if (!box) throw new Error('Missing page slider');
  await page.mouse.move(box.x + 6, box.y + box.height / 2);
  await page.mouse.down();
  const indicator = page.locator('.fb-scrub-control output');
  await expect(indicator).toBeVisible();
  await expect(indicator).toHaveText('1 / 8');
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2);
  await expect(root).toHaveAttribute('data-page', '5');
  await expect(page.locator('.fb-pdf-page-overlay[data-page-number="5"]')).toBeVisible();
  await page.mouse.move(box.x + box.width - 6, box.y + box.height / 2, { steps: 7 });
  await expect(page.locator('.fb-page-label strong')).toHaveText('8');
  await expect(indicator).toHaveText('8 / 8');
  await expect(root).toHaveAttribute('data-page', '8');
  await page.mouse.up();
  await expect(indicator).toBeHidden();
  await slider.press('ArrowLeft');
  await expect(root).toHaveAttribute('data-page', '7');
  const input = page.getByLabel('Go to page');
  await input.fill('3');
  await input.press('Enter');
  await expect(root).toHaveAttribute('data-page', '3');
  await page.getByRole('button', { name: 'Enlarge page' }).click();
  await expect(root).toHaveClass(/fb-zoomed/);
  await page.getByRole('button', { name: 'Fit to screen' }).click();
  await expect(root).not.toHaveClass(/fb-zoomed/);
});

test('reading controls: small screen page and controls stay separate', async ({ browser }) => {
  const page = await browser.newPage({
    viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce',
  });
  await setupFixturePdfRoute(page);
  await page.goto('/?pdf=/test-fixture.pdf&engine=webgl&duration=2500');
  await waitForViewerReady(page);
  const sheet = page.locator('.fb-pdf-page-overlay');
  const bounds = await sheet.boundingBox();
  const contact = await page.getByRole('button', { name: 'Contact Us' }).boundingBox();
  const toolbar = await page.locator('.fb-toolbar').boundingBox();
  if (!bounds || !contact || !toolbar) throw new Error('Incomplete mobile controls');
  expect(bounds.width).toBeGreaterThan(280);
  expect(bounds.y + bounds.height).toBeLessThan(contact.y);
  expect(toolbar.x + toolbar.width).toBeLessThan(contact.x);
  await page.touchscreen.tap(255, 270);
  await expect(sheet).toHaveAttribute('data-page-number', '2', { timeout: 1000 });
  await page.getByRole('button', { name: 'More', exact: true }).tap();
  await expect(page.getByRole('menuitem', { name: 'Share' })).toBeVisible();
  await page.close();
});

for (const engine of ['webgl', 'css']) {
  test(`wheel anchor: ${engine} retains the point under the cursor`, async ({ page }) => {
    await setupFixturePdfRoute(page);
    await page.goto(`/?pdf=/test-fixture.pdf&engine=${engine}&page=3`);
    await waitForViewerReady(page);
    const sheet = page.locator('.fb-pdf-page-overlay[data-page-number="3"]');
    const point = async () => {
      const box = await sheet.boundingBox();
      if (!box) throw new Error('Missing PDF layer');
      return { x: box.x + box.width * 0.65, y: box.y + box.height * 0.25 };
    };
    const anchor = await point();
    await page.mouse.move(anchor.x, anchor.y);
    for (const [delta, level] of [[-100, 125], [-100, 156], [100, 125], [100, 100]] as const) {
      await page.mouse.wheel(0, delta);
      await expect(page.locator('.fb-zoom-level')).toHaveText(level + '%');
      await expect(sheet).toBeVisible();
      const actual = await point();
      expect(Math.abs(actual.x - anchor.x)).toBeLessThan(1);
      expect(Math.abs(actual.y - anchor.y)).toBeLessThan(1);
    }
  });
}

test.describe('Offline PDF fixtures: odd pages, mixed orientations, failed rendering', () => {
  test('odd-page catalog settles on the final two-page spread', async ({ page }) => {
    await page.route('**/odd-fixture.pdf', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/pdf',
        headers: { 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' },
        body: ODD_PDF,
      });
    });
    await page.goto(
      '/?pdf=/odd-fixture.pdf&engine=css&mode=double&page=5&duration=80&contact=0',
    );
    await waitForViewerReady(page, 5);
    await expect(page.locator('.fb-root')).toHaveAttribute('data-page', '5');
    await expect(page.locator('.fb-pdf-page-overlay')).toHaveCount(2);
    await expect(page.locator('.fb-pdf-page-overlay[data-page-number="4"]')).toBeVisible();
    await expect(page.locator('.fb-pdf-page-overlay[data-page-number="5"]')).toBeVisible();
    await expect(page.locator('.fb-pdf-page-overlay[data-page-number="6"]')).toHaveCount(0);
  });

  test('mixed orientation pages share the fitted content rectangle for texture and text', async ({
    page,
  }) => {
    await page.route('**/mixed-fixture.pdf', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/pdf',
        headers: { 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' },
        body: MIXED_ORIENTATION_PDF,
      });
    });
    await page.goto(
      '/?pdf=/mixed-fixture.pdf&engine=css&mode=double&page=2&duration=80&contact=0',
    );
    await waitForViewerReady(page, 5);
    await expect(page.locator('.fb-root')).toHaveAttribute('data-page', '2');

    const landscape = page.locator('.fb-pdf-page-overlay[data-page-number="2"]');
    const portrait = page.locator('.fb-pdf-page-overlay[data-page-number="3"]');
    await expect(landscape.locator('.textLayer')).toContainText(
      'Great-Will Flipbook Test Text - Page 2',
    );
    await expect(portrait.locator('.textLayer')).toContainText(
      'Great-Will Flipbook Test Text - Page 3',
    );
    const landscapeBox = await landscape.boundingBox();
    const portraitBox = await portrait.boundingBox();
    if (!landscapeBox || !portraitBox) throw new Error('Missing mixed-orientation overlays');
    expect(Math.abs(landscapeBox.width / landscapeBox.height - 842 / 595)).toBeLessThan(0.04);
    expect(Math.abs(portraitBox.width / portraitBox.height - 595 / 842)).toBeLessThan(0.04);
  });

  test('damaged last page shows an error and offers a retry action', async ({ page }) => {
    await page.route('**/failed-fixture.pdf', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/pdf',
        headers: { 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' },
        body: FAILED_PAGE_PDF,
      });
    });
    await page.goto(
      '/?pdf=/failed-fixture.pdf&engine=css&mode=single&page=1&duration=80&contact=0',
    );
    await waitForViewerReady(page, 5);
    const pageInput = page.getByLabel('Go to page');
    await pageInput.fill('5');
    await pageInput.press('Enter');
    await expect(page.locator('.fb-root')).toHaveAttribute('data-page', '5');
    const alert = page.locator('[role="alert"]');
    await expect(alert).toContainText('Page 5 could not be rendered.');
    await page.getByRole('button', { name: 'Retry page' }).click();
    await expect(alert).toContainText('Page 5 could not be rendered.');
  });
});
