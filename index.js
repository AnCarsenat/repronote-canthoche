// repronote extension « Menu de la cantine »: the canteen menu from a
// Cant'Hoche site (canthoche.fr for the Cité scolaire Hoche; the same app runs
// for other schools), read from its open-data JSON (/api/menus, licence: free
// reuse citing the source).
//
// Network: only `<site>/api/menus`, https only, no cookies, no referrer, at
// most once an hour per site (10 min after a failure), shared by every card.
// Nothing about the student is sent. The last answer is kept in localStorage
// so the menu shows offline.
//
// Why not a « Page web » embed: canthoche.fr forbids being framed by other
// sites (CSP frame-ancestors). Its JSON is public (Access-Control-Allow-Origin: *).
//
// repronote loads this module and calls setup(api) (see web/plugins/extensions.js
// in repronote): api.lib is repronote's web/lib.js (h(), dates…).

const DEFAULT_SITE = "https://canthoche.fr";
const CACHE_KEY = "repronote:canteen";
/** Menus change at most a few times a day: ask the site at most this often. */
const REFRESH_MS = 60 * 60_000;
/** After a failure (offline, site busy), wait this long before asking again: not at every re-render. */
const RETRY_MS = 10 * 60_000;
const TIMEOUT_MS = 10_000;
const HTTP_TOO_MANY_REQUESTS = 429;
/** After this hour, today's lunch is over: show the next day (dinner: later). */
const LUNCH_OVER_HOUR = 14;
const DINNER_OVER_HOUR = 20;

const MEALS = { dejeuner: "Déjeuner", diner: "Dîner" };
const COURSES = [
  ["entrees", "Entrée"],
  ["plats", "Plat"],
  ["accompagnements", "Accompagnement"],
  ["laitages", "Laitage"],
  ["desserts", "Dessert"],
];
/** Labels worth a tag, shortened (the full name is the tooltip). */
const LABEL_TAGS = { vegetarien: "végé", bio: "bio", fait_maison: "maison", qualite: "label", origine: "France" };
const VEGETARIAN = "vegetarien";

const STYLE = `
.cth { display: flex; flex-direction: column; gap: 8px; }
.cth-week { display: flex; gap: 4px; align-items: center; }
.cth-days { display: flex; gap: 4px; flex: 1; justify-content: center; flex-wrap: wrap; }
.cth-day { display: flex; flex-direction: column; align-items: center; min-width: 38px; padding: 3px 4px; border-radius: 10px; border: 1px solid var(--border); background: var(--card); color: var(--text); font: inherit; font-size: 0.72rem; line-height: 1.15; cursor: pointer; }
.cth-day strong { font-size: 0.95rem; }
.cth-day.on { background: var(--accent-soft); border-color: var(--accent); color: var(--accent); }
.cth-day.today:not(.on) { border-color: var(--accent); }
.cth-week .icon-btn:disabled { opacity: 0.3; cursor: default; }
.cth-title { text-align: center; font-weight: 600; margin: 0; }
.cth-meals { display: flex; justify-content: center; }
.cth-course { display: grid; grid-template-columns: 7.5em 1fr; gap: 2px 10px; padding: 6px 0; border-top: 1px solid var(--border); }
.cth-course:first-of-type { border-top: 0; }
.cth-course > span { color: var(--muted); font-size: 0.8rem; padding-top: 3px; }
.cth-course .cth-choice { font-size: 0.7rem; display: block; }
.cth-dishes { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 3px; }
.cth-dish { display: flex; align-items: flex-start; gap: 7px; }
.cth-name { flex: 1; min-width: 0; }
.cth-name .cth-tag { margin-left: 5px; }
.cth-dish.dim { opacity: 0.45; }
.cth-dot { flex: none; width: 9px; height: 9px; border-radius: 50%; margin-top: 0.42em; }
.cth-tag { font-size: 0.68rem; padding: 0 5px; white-space: nowrap; }
.cth-tag.veg { background: color-mix(in srgb, var(--good) 18%, transparent); color: var(--good); border-color: transparent; }
.cth-legend summary { cursor: pointer; }
.cth-legend ul { list-style: none; padding: 0; margin: 4px 0 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 2px 10px; }
.cth-legend li { display: flex; gap: 6px; align-items: center; }
.cth.compact .cth-course { grid-template-columns: 1fr; padding: 3px 0; }
.cth.compact .cth-course > span { display: none; }
@media (max-width: 420px) { .cth-course { grid-template-columns: 1fr; } }
`;

export default function setup(api) {
  const { h, emptyState, startOfDay, addDays, formatDay, DAY } = api.lib;

  if (!document.getElementById("cth-style")) {
    document.head.append(h("style", { id: "cth-style" }, STYLE));
  }

  // ---- Fetching (one request per site per hour, shared by every card) ----

  const loaded = new Map(); // site origin -> { at, data, error }
  const inFlight = new Map(); // site origin -> Promise
  const redraws = new Map(); // widget id -> draw()

  function readCache(origin) {
    try {
      return JSON.parse(localStorage.getItem(CACHE_KEY) ?? "{}")[origin] ?? null;
    } catch {
      return null;
    }
  }
  function writeCache(origin, entry) {
    try {
      const all = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "{}");
      all[origin] = entry;
      localStorage.setItem(CACHE_KEY, JSON.stringify(all));
    } catch {
      // storage full or blocked: it will just be fetched again
    }
  }

  /** The site's origin, or null if it isn't an https address. */
  function siteOrigin(input) {
    const text = String(input ?? "").trim() || DEFAULT_SITE;
    try {
      const url = new URL(/^[a-z][\w+.-]*:/i.test(text) ? text : `https://${text}`);
      return url.protocol === "https:" ? url.origin : null;
    } catch {
      return null;
    }
  }

  function load(origin) {
    const entry = loaded.get(origin) ?? readCache(origin);
    if (entry) loaded.set(origin, entry);
    const fresh = entry && Date.now() - entry.at < (entry.error ? RETRY_MS : REFRESH_MS);
    if (fresh || inFlight.has(origin)) return;
    const p = fetch(`${origin}/api/menus`, { credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(TIMEOUT_MS) })
      .then((res) => {
        if (res.status === HTTP_TOO_MANY_REQUESTS) throw new Error("le site est très demandé, nouvel essai dans quelques minutes");
        if (!res.ok) throw new Error(`le site répond ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (!Array.isArray(data?.semaines)) throw new Error("réponse inattendue");
        const next = { at: Date.now(), data };
        loaded.set(origin, next);
        writeCache(origin, next);
      })
      .catch((err) => {
        // Keep the last menus we had; remember the error to say we're offline.
        const prev = loaded.get(origin);
        loaded.set(origin, { at: Date.now(), data: prev?.data ?? null, error: err.name === "TimeoutError" ? "pas de réponse" : err.message });
      })
      .finally(() => {
        inFlight.delete(origin);
        for (const draw of redraws.values()) draw();
      });
    inFlight.set(origin, p);
  }

  // ---- Reading the menus ----

  /** "2026-12-07" as a local date (not UTC midnight). */
  function parseDay(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ""));
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  }

  /** Days with at least one meal: [{ day, meals: { dejeuner?, diner? } }]. */
  function menuDays(data, wanted) {
    const days = [];
    for (const week of data?.semaines ?? []) {
      if (week?.publiee === false) continue;
      for (const d of week?.jours ?? []) {
        const day = parseDay(d?.date);
        const meals = Object.fromEntries(wanted.filter((m) => d?.[m] && typeof d[m] === "object").map((m) => [m, d[m]]));
        if (day && Object.keys(meals).length) days.push({ day, meals });
      }
    }
    return days.sort((a, b) => a.day - b.day);
  }

  /** Today until the meal is over, then the next day with a menu. */
  function defaultDay(days, meal, now) {
    const overHour = meal === "diner" ? DINNER_OVER_HOUR : LUNCH_OVER_HOUR;
    const from = now.getHours() >= overHour ? addDays(startOfDay(now), 1) : startOfDay(now);
    return (days.find((d) => d.day >= from) ?? days.at(-1))?.day ?? null;
  }

  /** With « both », the meal to open first: lunch until it's over, then dinner. */
  function defaultMeal(settings, now) {
    if (settings.meal !== "both") return settings.meal;
    return now.getHours() >= LUNCH_OVER_HOUR && now.getHours() < DINNER_OVER_HOUR ? "diner" : "dejeuner";
  }

  /** The meal shown: the one picked with the switch, else the default one, else whatever this day has. */
  function pickMeal(keys, picked, start) {
    if (keys.includes(picked)) return picked;
    if (keys.includes(start)) return start;
    return keys[0];
  }

  const safeColor = (c) => (/^#[0-9a-f]{6}$/i.test(String(c ?? "")) ? c : null);
  const isVegetarian = (d) => (d?.labels ?? []).some((l) => l?.type === VEGETARIAN);
  const mondayOf = (d) => addDays(startOfDay(d), -((d.getDay() + 6) % 7));

  function dayLabel(day, now) {
    const diff = Math.round((startOfDay(day) - startOfDay(now)) / DAY);
    const label = formatDay(day);
    if (diff === 0) return `Aujourd'hui · ${label}`;
    if (diff === 1) return `Demain · ${label}`;
    return label.charAt(0).toUpperCase() + label.slice(1);
  }

  // ---- Drawing ----

  function dish(d, settings) {
    const color = safeColor(d?.couleur);
    const veg = isVegetarian(d);
    const tags = settings.showLabels
      ? (d?.labels ?? []).filter((l) => LABEL_TAGS[l?.type]).map((l) =>
          h("span", { class: `tag cth-tag ${l.type === VEGETARIAN ? "veg" : ""}`, title: String(l.nom ?? "") }, LABEL_TAGS[l.type]))
      : [];
    const allergens = Array.isArray(d?.allergenes) && d.allergenes.length
      ? h("span", { class: "tag warn cth-tag", title: d.allergenes.map((a) => a?.nom ?? a).join(", ") }, "allergènes")
      : null;
    return h("li", { class: `cth-dish ${settings.vegetarian && !veg ? "dim" : ""}` },
      // The colour is the site's nutrition code; the category is in the tooltip and the legend (colour-blind mode).
      color ? h("span", { class: "cth-dot", style: { background: color }, title: String(d?.categorie_nutritionnelle ?? "") }) : null,
      // Name and tags in one block: a long name wraps next to its dot, not under it.
      h("span", { class: "cth-name" }, String(d?.nom ?? ""), tags, allergens));
  }

  function mealBlock(meal, settings) {
    const rows = COURSES.filter(([k]) => Array.isArray(meal?.[k]) && meal[k].length);
    if (!rows.length) return emptyState("Pas de menu.");
    return h("div", {}, rows.map(([k, label]) => h("div", { class: "cth-course" },
      h("span", {}, label, meal[k].length > 1 ? h("span", { class: "cth-choice" }, `${meal[k].length} au choix`) : null),
      h("ul", { class: "cth-dishes" }, meal[k].map((d) => dish(d, settings))))));
  }

  /** The nutrition colours used in this meal, named (the site's code). */
  // The id keeps it open when repronote rebuilds the home screen (every minute).
  function legend(meal, cardId) {
    const cats = new Map();
    for (const [k] of COURSES) for (const d of meal?.[k] ?? []) if (safeColor(d?.couleur)) cats.set(String(d.categorie_nutritionnelle ?? ""), d.couleur);
    if (!cats.size) return null;
    return h("details", { class: "cth-legend muted small", id: `cth-legend-${cardId}` },
      h("summary", {}, "Que veulent dire les couleurs ?"),
      h("ul", {}, [...cats].map(([name, color]) => h("li", {}, h("span", { class: "cth-dot", style: { background: color } }), name))));
  }

  function sourceLine(origin, data, entry) {
    const host = new URL(origin).hostname;
    const updated = Date.parse(data?.mis_a_jour_le ?? "");
    return h("p", { class: "muted small" },
      entry.error ? h("span", { class: "tag warn" }, `Hors ligne (${entry.error})`) : null,
      entry.error ? " " : null,
      "Source : ",
      h("a", { href: origin, target: "_blank", rel: "noreferrer noopener" }, host),
      Number.isFinite(updated) ? ` · menus du ${new Date(updated).toLocaleDateString("fr-FR")}` : "",
      data?.avertissement ? ` · ${String(data.avertissement)}` : "");
  }

  /** Day chips for the week of `shown` (only days with a menu), with arrows to the other weeks. */
  function weekStrip(days, shown, now, go) {
    const monday = mondayOf(shown.day).getTime();
    const ofWeek = days.filter((d) => mondayOf(d.day).getTime() === monday);
    const prevWeek = days.filter((d) => d.day.getTime() < monday).at(-1);
    const nextWeek = days.find((d) => d.day.getTime() >= monday + 7 * DAY);
    return h("div", { class: "cth-week" },
      h("button", { type: "button", class: "icon-btn", disabled: !prevWeek, "aria-label": "Semaine précédente", onclick: () => go(prevWeek) }, "‹"),
      h("div", { class: "cth-days", role: "tablist", "aria-label": "Jours" },
        ofWeek.map((d) => {
          const on = d === shown;
          const today = d.day.getTime() === startOfDay(now).getTime();
          return h("button", { type: "button", role: "tab", "aria-selected": String(on), class: `cth-day ${on ? "on" : ""} ${today ? "today" : ""}`,
            title: formatDay(d.day), onclick: () => go(d) },
            d.day.toLocaleDateString("fr-FR", { weekday: "short" }).replace(".", ""),
            h("strong", {}, String(d.day.getDate())));
        })),
      h("button", { type: "button", class: "icon-btn", disabled: !nextWeek, "aria-label": "Semaine suivante", onclick: () => go(nextWeek) }, "›"));
  }

  function mealSwitch(keys, current, choose) {
    if (keys.length < 2) return null;
    return h("div", { class: "cth-meals" },
      h("div", { class: "segmented", role: "radiogroup", "aria-label": "Repas" },
        keys.map((k) => h("button", { type: "button", class: `seg ${k === current ? "on" : ""}`, "aria-pressed": String(k === current), onclick: () => choose(k) }, MEALS[k]))));
  }

  const browsed = new Map(); // widget id -> { day: ms, base: ms, meal }

  const menu = {
    type: "menu",
    title: "Menu de la cantine",
    description: "Le menu de la cantine, jour par jour, avec les plats au choix, les labels (végé, bio, fait maison) et les couleurs nutritionnelles.",
    needs: [],
    defaults: { site: DEFAULT_SITE, meal: "dejeuner", showLabels: true, vegetarian: false, compact: false },
    settings: [
      { key: "meal", label: "Repas", type: "select", options: [
        { value: "dejeuner", label: "Déjeuner" },
        { value: "diner", label: "Dîner (internat)" },
        { value: "both", label: "Déjeuner et dîner" },
      ] },
      { key: "showLabels", label: "Afficher les labels (végé, bio, fait maison…)", type: "boolean" },
      { key: "vegetarian", label: "Mettre en avant les plats végétariens", type: "boolean" },
      { key: "compact", label: "Affichage compact", type: "boolean" },
      { key: "site", label: "Site des menus (Cant'Hoche)", type: "text", max: 200, placeholder: DEFAULT_SITE },
    ],

    render(_data, settings, ctx) {
      const id = ctx?.id ?? "preview";
      const origin = siteOrigin(settings.site);
      if (!origin) return emptyState("L'adresse du site des menus doit commencer par https://.");
      const box = h("div", { class: `cth ${settings.compact ? "compact" : ""}` });
      const wanted = settings.meal === "both" ? ["dejeuner", "diner"] : [settings.meal];

      const draw = () => {
        const entry = loaded.get(origin);
        if (!entry?.data) {
          box.replaceChildren(entry?.error ? emptyState(`Menus indisponibles : ${entry.error}.`) : emptyState("Chargement du menu…"));
          return;
        }
        const now = new Date();
        const days = menuDays(entry.data, wanted);
        const startMeal = defaultMeal(settings, now);
        const base = defaultDay(days, startMeal, now)?.getTime();
        if (base === undefined) {
          box.replaceChildren(emptyState("Pas de menu publié pour l'instant."), sourceLine(origin, entry.data, entry));
          return;
        }
        // A new day (or new settings) brings the card back to its own day.
        const picked = browsed.get(id)?.base === base ? browsed.get(id) : null;
        const shown = days.find((d) => d.day.getTime() === (picked?.day ?? base)) ?? days.find((d) => d.day.getTime() === base);
        const keys = wanted.filter((k) => shown.meals[k]);
        const meal = pickMeal(keys, picked?.meal, startMeal);
        const go = (d, m = meal) => {
          if (!d) return;
          if (d.day.getTime() === base && m === startMeal) browsed.delete(id);
          else browsed.set(id, { day: d.day.getTime(), base, meal: m });
          draw();
        };
        box.replaceChildren(...[
          weekStrip(days, shown, now, go),
          h("p", { class: "cth-title" }, dayLabel(shown.day, now), keys.length === 1 && settings.meal === "both" ? ` · ${MEALS[keys[0]]}` : ""),
          mealSwitch(keys, meal, (m) => go(shown, m)),
          mealBlock(shown.meals[meal], settings),
          settings.compact ? null : legend(shown.meals[meal], ctx?.id ?? "x"),
          sourceLine(origin, entry.data, entry),
        ].filter(Boolean));
      };
      redraws.set(id, () => box.isConnected && draw());
      load(origin);
      draw();
      return box;
    },
  };

  return { widgets: [menu] };
}
