// The side menu keeps only the open page's group unfolded; these helpers open a group, or read every link.
export async function openMenuGroup(page, title) {
  const btn = page.getByRole('button', { name: `${title} menu group`, exact: true });
  if ((await btn.getAttribute('aria-expanded')) !== 'true') await btn.click();
  return page.locator('.nav-card', { has: btn });
}
/** Every menu link, group by group in menu order (opens each group in turn). */
export async function allMenuLinks(page) {
  await page.locator('.nav-card .nav-group').first().waitFor();
  const titles = (await page.locator('.nav-card:not(.nav-favs) .nav-group-label').allTextContents()).map((t) => t.trim());
  const out = [];
  for (const t of titles) {
    const card = await openMenuGroup(page, t);
    out.push(...(await card.getByRole('link').allInnerTexts()).map((x) => x.split('\n')[0].replace(/Alt.*$/, '').trim()));
  }
  return out;
}
