import { adminCsrf, desk } from './admin.mjs';
import { analyticsPath, analyticsPeriods, countryName, viewTotal } from './analytics.mjs';
import { escape } from './escape.mjs';

const number = new Intl.NumberFormat('fa');
const percent = new Intl.NumberFormat('fa', { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const date = new Intl.DateTimeFormat('fa-IR', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const format = (n) => number.format(n);
const label = (day) => date.format(new Date(day));
const share = new Intl.NumberFormat('fa', { style: 'percent', maximumFractionDigits: 1 });
const totals = (row) => `فارسی ${format(row.fa)} · انگلیسی ${format(row.en)}`;

function chart({ length, current, previous, totals: counts, previousTotals }, since, id) {
  const total = viewTotal(counts), prior = viewTotal(previousTotals);
  const comparisonReady = previous[0].day >= since;
  const delta = !comparisonReady ? 'هنوز دادهٔ کافی برای مقایسهٔ کامل نیست.' : prior > 0
    ? `تغییر: ${percent.format((total - prior) / prior)} نسبت به بازهٔ قبل` : prior === total ? 'بدون تغییر' : 'بازهٔ قبل بازدیدی نداشت؛ درصد تغییر تعریف نمی‌شود.';
  const step = 600 / length;
  const max = Math.max(1, ...current.map(viewTotal), ...previous.map(viewTotal));
  const bar = (row, i, series) => {
    if (row.day < since) return '';
    const h = (viewTotal(row) / max) * 110;
    return `<rect class="analytics-${series}" x="${(i * step + step * (series === 'current' ? .14 : .52)).toFixed(2)}" y="${(120 - h).toFixed(2)}" width="${(step * .34).toFixed(2)}" height="${h.toFixed(2)}"><title>${label(row.day)}: ${format(viewTotal(row))} بازدید</title></rect>`;
  };
  const range = (rows) => `${label(rows[0].day)} تا ${label(rows.at(-1).day)}`;
  const cells = (row) => row.day < since ? '<td>—</td><td>—</td><td>—</td>' : `<td>${format(row.fa)}</td><td>${format(row.en)}</td><td>${format(viewTotal(row))}</td>`;
  return `<section class="desk-card analytics-section" aria-labelledby="${id}"><h2 id="${id}">${format(length)} روز اخیر در مقایسه با ${format(length)} روز قبل</h2>
    <dl class="analytics-summary"><div><dt>بازهٔ اخیر · ${range(current)}</dt><dd>${format(total)} بازدید</dd><dd>${totals(counts)}</dd></div><div><dt>بازهٔ قبل · ${range(previous)}</dt><dd>${previous.at(-1).day < since ? 'داده ثبت نشده' : `${format(prior)} بازدید`}</dd>${previous.at(-1).day < since ? '' : `<dd>${totals(previousTotals)}</dd>`}</div></dl>
    <p>${delta}</p><div class="analytics-legend"><span>بازهٔ اخیر</span><span>بازهٔ قبل</span></div>
    <svg class="analytics-chart" viewBox="0 0 600 130" role="img" aria-label="نمودار میله‌ای مجموع بازدید روزانه برای دو بازه؛ جزئیات در جدول زیر">
      <path d="M0 10H600 M0 65H600 M0 120H600" class="analytics-gridlines" fill="none" vector-effect="non-scaling-stroke"/>${current.map((row, i) => bar(row, i, 'current') + bar(previous[i], i, 'previous')).join('')}
    </svg><div class="analytics-axis" dir="ltr"><span>${label(current[0].day)}</span><span>${label(current.at(-1).day)}</span></div>
    <details${length === 7 ? ' open' : ''}><summary>جدول بازدید روزانهٔ این بازه</summary><div class="analytics-table"><table><thead><tr><th scope="col">روز</th><th scope="col">فارسی</th><th scope="col">انگلیسی</th><th scope="col">کل</th><th scope="col">کل در روز متناظر بازهٔ قبل</th></tr></thead><tbody data-analytics-days="${length}">${current.map((row, i) => `<tr><th scope="row"><time datetime="${row.day}">${label(row.day)}</time></th>${cells(row)}<td title="${label(previous[i].day)}">${previous[i].day < since ? '—' : format(viewTotal(previous[i]))}</td></tr>`).join('')}</tbody></table></div></details></section>`;
}

export function analyticsPage({ origin, csrf, report, geoEnabled, error, saved }) {
  const { today, yesterday, periods, period, countries, since } = report;
  const daily = (title, row) => `<div class="desk-card analytics-metric"><h2>${title}</h2><strong>${row.day < since ? '—' : format(viewTotal(row))}</strong><p>${row.day < since ? 'داده ثبت نشده' : totals(row)}</p></div>`;
  const countryTotal = countries.reduce((sum, row) => sum + viewTotal(row), 0);
  const countriesTable = countries.length ? `<div class="analytics-table"><table><thead><tr><th scope="col">کشور</th><th scope="col">فارسی</th><th scope="col">انگلیسی</th><th scope="col">کل</th><th scope="col">سهم</th></tr></thead><tbody>${countries.map((row) => `<tr><th scope="row">${escape(countryName(row.country))}${row.country === 'ZZ' ? '' : ` · <bdi>${escape(row.country)}</bdi>`}</th><td>${format(row.fa)}</td><td>${format(row.en)}</td><td>${format(viewTotal(row))}</td><td>${share.format(viewTotal(row) / countryTotal)}</td></tr>`).join('')}</tbody></table></div>` : '<p>در این بازه هنوز بازدیدی ثبت نشده است.</p>';
  return desk(origin, csrf, 'analytics', 'آمار بازدید', `فقط صفحه‌های مقالهٔ مجله · آغاز ثبت تفکیکی: ${label(since)} (${since}) · مرز روزها UTC است و امروز هنوز کامل نیست.`,
    `<div class="analytics-daily">${daily('امروز', today)}${daily('دیروز', yesterday)}</div>${periods.map((entry) => chart(entry, since, `period-${entry.length}`)).join('')}
    <section class="desk-card analytics-section" aria-labelledby="analytics-countries"><h2 id="analytics-countries">کشور بازدیدها</h2><nav class="mcp-nav" aria-label="بازهٔ گزارش کشورها">${analyticsPeriods.map((days) => `<a class="button ${days === period ? 'button-primary' : 'button-muted'} button-small" href="${analyticsPath}?period=${days}#analytics-countries"${days === period ? ' aria-current="true"' : ''}>${format(days)} روز اخیر</a>`).join('')}</nav><p>کشور تقریبی است و برای اتصال‌های VPN یا پراکسی ممکن است کشور خروجی را نشان دهد. بازدید بدون دادهٔ قابل‌اعتماد «نامشخص» است.</p>${countriesTable}
    <details${error ? ' open' : ''}><summary>تنظیم منبع کشور · ${geoEnabled ? 'کلید فعال' : 'غیرفعال'}</summary><p>پراکسی باید هدرهای <code dir="ltr">X-Omini-Country</code> و <code dir="ltr">X-Omini-Geo-Key</code> را خودش تنظیم و مقادیر ارسالی مرورگر را بازنویسی کند. برنامه فقط کد کشور را ذخیره می‌کند، نه IP.</p>${error ? `<p class="desk-notice is-error" role="alert">${escape(error)}</p>` : ''}<form method="post" action="${analyticsPath}/geo" class="desk-editor">${adminCsrf(csrf)}<label class="desk-field">کلید پراکسی (۴۳ نویسهٔ Base64url)<input type="password" name="geoKey" dir="ltr" minlength="43" maxlength="43" autocomplete="new-password"></label><div class="desk-tools"><button class="button button-primary button-small" type="submit">ذخیرهٔ کلید</button>${geoEnabled ? '<button class="button button-muted button-small" type="submit" name="disable" value="on">غیرفعال‌کردن منبع کشور</button>' : ''}</div></form></details>${saved ? '<p class="desk-notice" role="status">تنظیم منبع کشور ذخیره شد.</p>' : ''}</section>`);
}
