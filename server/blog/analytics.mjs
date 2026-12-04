import { constantEqual, tokenHash } from '../installation.mjs';

export const analyticsPath = '/admin/analytics';
export const analyticsPeriods = [7, 30];
const dayMs = 86400000;
export const utcDay = (time = Date.now()) => new Date(time).toISOString().slice(0, 10);
const regions = new Intl.DisplayNames(['fa'], { type: 'region', fallback: 'none' });
export const unknownCountry = 'ZZ';
const keyPattern = /^[A-Za-z0-9_-]{43}$/;
export const countryName = (code) => code === unknownCountry ? 'نامشخص' : regions.of(code) || 'نامشخص';

export function updateGeoKey(params) {
  if (params.get('disable') === 'on') return '';
  const key = params.get('geoKey') || '';
  if (!keyPattern.test(key)) throw new Error('Invalid geography key');
  return tokenHash(key);
}

export function viewCountry(headers, geoHash) {
  const key = headers['x-omini-geo-key'];
  const raw = headers['x-omini-country'];
  if (!geoHash || !keyPattern.test(key || '') || !constantEqual(tokenHash(key), geoHash)) return unknownCountry;
  const code = typeof raw === 'string' && /^[a-z]{2}$/i.test(raw) ? raw.toUpperCase() : '';
  return code && regions.of(code) ? code : unknownCountry;
}

const sumViews = (rows) => rows.reduce(({ fa, en }, row) => ({ fa: fa + row.fa, en: en + row.en }), { fa: 0, en: 0 });
export const viewTotal = ({ fa, en }) => fa + en;

export function viewReport(analytics, period, now = Date.now()) {
  const today = Date.parse(utcDay(now));
  const offset = (days) => utcDay(today + days * dayMs);
  const rows = new Map(analytics.days(offset(1 - 2 * Math.max(...analyticsPeriods)), offset(0)).map((row) => [row.day, row]));
  const day = (delta) => rows.get(offset(delta)) || { day: offset(delta), fa: 0, en: 0 };
  const periods = analyticsPeriods.map((length) => {
    const current = Array.from({ length }, (_, i) => day(i + 1 - length));
    const previous = Array.from({ length }, (_, i) => day(i + 1 - 2 * length));
    return { length, current, previous, totals: sumViews(current), previousTotals: sumViews(previous) };
  });
  return { today: day(0), yesterday: day(-1), periods, period, countries: analytics.countries(offset(1 - period), offset(0)), since: analytics.since() };
}

export function openViewAnalytics(db, version) {
  if (version < 9) {
    try {
      db.exec(`BEGIN IMMEDIATE;
        ALTER TABLE articles ADD COLUMN views_fa INTEGER NOT NULL DEFAULT 0 CHECK(views_fa >= 0);
        ALTER TABLE articles ADD COLUMN views_en INTEGER NOT NULL DEFAULT 0 CHECK(views_en >= 0);
        CREATE TABLE daily_article_views (
          day TEXT NOT NULL, country TEXT NOT NULL, fa INTEGER NOT NULL DEFAULT 0 CHECK(fa >= 0), en INTEGER NOT NULL DEFAULT 0 CHECK(en >= 0),
          PRIMARY KEY(day, country)
        ) STRICT, WITHOUT ROWID;
        INSERT INTO metadata(key,value) VALUES ('analyticsSince', json_quote(date('now')));
        PRAGMA user_version=9; COMMIT;`);
    } catch (error) { if (db.isTransaction) db.exec('ROLLBACK'); throw error; }
  }
  const article = db.prepare("UPDATE articles SET views=views+1, views_fa=views_fa+?, views_en=views_en+? WHERE id=? AND state='published' RETURNING views");
  const aggregate = db.prepare(`INSERT INTO daily_article_views (day,country,fa,en) VALUES (?,?,?,?)
    ON CONFLICT(day,country) DO UPDATE SET fa=fa+excluded.fa,en=en+excluded.en`);
  const days = db.prepare('SELECT day,SUM(fa) AS fa,SUM(en) AS en FROM daily_article_views WHERE day BETWEEN ? AND ? GROUP BY day ORDER BY day');
  const countries = db.prepare('SELECT country,SUM(fa) AS fa,SUM(en) AS en FROM daily_article_views WHERE day BETWEEN ? AND ? GROUP BY country ORDER BY SUM(fa+en) DESC,country');
  const since = db.prepare("SELECT json_extract(value,'$') AS day FROM metadata WHERE key='analyticsSince'");
  return {
    recordView(id, lang, country = unknownCountry, time = Date.now()) {
      if (lang !== 'fa' && lang !== 'en') throw new Error('Invalid article language');
      const date = utcDay(time), fa = Number(lang === 'fa'), en = 1 - fa;
      db.exec('BEGIN IMMEDIATE');
      try {
        const row = article.get(fa, en, id);
        if (row) aggregate.run(date, country, fa, en);
        db.exec('COMMIT');
        return row?.views;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    days: (start, end) => days.all(start, end),
    countries: (start, end) => countries.all(start, end),
    since: () => since.get().day,
  };
}
