import {
  ACCESS_LABELS,
  accessTotals,
  type AccessRow,
  type Dossier,
  type PlanSheet,
} from './compliance-dossier.js';

/** Pied du document et des fichiers (maquette de #658). */
export const PERSONAL_DATA_NOTICE =
  'Contient des données personnelles. Diffusion limitée aux personnes habilitées.';

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Valeur échappée pour le HTML (texte et attributs). */
export const escapeHtml = (value: string | number): string =>
  String(value).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]!);

/** `AAAA-MM-JJ` → `JJ/MM/AAAA`. */
export const dayFr = (day: string): string => day.split('-').reverse().join('/');

/** Espace fine insécable (milliers) et marque d'ordre des octets (CSV UTF-8 lu par les tableurs). */
const NNBSP = String.fromCharCode(0x202f);
const BOM = String.fromCharCode(0xfeff);

/** Date et heure UTC, `JJ/MM/AAAA HH:MM`. */
export const dateTimeFr = (iso: string): string =>
  `${dayFr(iso.slice(0, 10))} ${iso.slice(11, 16)}`;

/** Nombre avec espace fine insécable pour les milliers (« 1 284 »). */
const count = (n: number) => n.toLocaleString('fr-FR').replace(/\s/g, NNBSP);

const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n > 1 ? many : one}`;

/** Totaux par action, en clair. */
export function totalsSentence(rows: readonly AccessRow[]): string {
  const t = accessTotals(rows);
  return `${plural(t.consultation, 'consultation')}, ${plural(t.export, 'export')}, ${plural(t.restauration, 'restauration')}`;
}

/**
 * Entrées couvertes par le contrôle, désignées par leurs numéros : la même borne N que la section 4
 * du dossier et, sans écriture concurrente, le numéro de la trace de cette génération (#716).
 */
const entriesChecked = (n: number): string =>
  n === 1 ? 'entrée n° 1 contrôlée' : `entrées n° 1 à ${n} contrôlées`;

/** Phrase du contrôle d'intégrité, reprise par l'écran de résultat. */
export function integritySentence(d: Pick<Dossier, 'integrity'>): string {
  const v = d.integrity.verification;
  return v.ok
    ? `Journal d’audit intact : ${entriesChecked(v.entries)}.`
    : `Intégrité du journal non démontrée. Première anomalie : entrée n° ${v.brokenAt}.`;
}

const STYLE = `
:root{color-scheme:light dark;--fg:#111;--bg:#fff;--muted:#555;--line:#bbb;--ok:#0a6b2d;--warn:#8a4b00;--err:#b00020}
@media (prefers-color-scheme:dark){:root{--fg:#eee;--bg:#161616;--muted:#bbb;--line:#555;--ok:#6fd58f;--warn:#ffb85c;--err:#ff8a8a}}
*{box-sizing:border-box}
body{margin:0 auto;max-width:72rem;padding:1.5rem;font:16px/1.5 system-ui,sans-serif;color:var(--fg);background:var(--bg);overflow-wrap:anywhere}
h1{font-size:1.6rem;margin:0 0 .5rem}h2{font-size:1.25rem;margin:2rem 0 .75rem;border-bottom:1px solid var(--line)}
h3{font-size:1.05rem;margin:0 0 .5rem}
.meta{color:var(--muted);margin:.25rem 0}
.plan{border:1px solid var(--line);border-radius:6px;padding:1rem;margin:0 0 1rem;break-inside:avoid}
dl{display:grid;grid-template-columns:12rem 1fr;gap:.25rem 1rem;margin:0}dt{font-weight:600}dd{margin:0}
table{width:100%;border-collapse:collapse;font-size:.9rem}caption{text-align:left;font-weight:600;margin-bottom:.5rem}
th,td{border:1px solid var(--line);padding:.35rem .5rem;text-align:left;vertical-align:top;overflow-wrap:break-word}
td:nth-child(-n+2),td:nth-child(4){white-space:nowrap}
tr{break-inside:avoid}thead{display:table-header-group}
.muted{color:var(--muted)}.ok{color:var(--ok)}.warn{color:var(--warn)}.err{color:var(--err)}
.hash{font-family:ui-monospace,monospace;font-size:.85em;word-break:break-all}
footer{margin-top:2rem;padding-top:.75rem;border-top:1px solid var(--line);color:var(--muted)}
@media screen and (max-width:900px){
 body{padding:1rem}dl{grid-template-columns:1fr}dt{margin-top:.5rem}
 table,tbody,tr,td,caption{display:block;width:100%}thead{position:absolute;left:-9999px}
 tr{border:1px solid var(--line);border-radius:6px;margin:0 0 .75rem;padding:.5rem}
 td,td:nth-child(-n+2),td:nth-child(4){border:0;padding:.15rem 0;display:grid;grid-template-columns:7rem 1fr;gap:.5rem;white-space:normal}
 td::before{content:attr(data-label);font-weight:600;color:var(--fg)}
}
@page{size:A4;margin:15mm}
@media print{
 :root{--fg:#000;--bg:#fff;--muted:#333;--line:#888;--ok:#000;--warn:#000;--err:#000}
 body{max-width:none;padding:0;font-size:10.5pt}
 th,td{padding:.25rem .4rem}
}`;

function planBlock(p: PlanSheet): string {
  const row = (label: string, value: string, warn = false) =>
    `<dt>${escapeHtml(label)}</dt><dd${warn ? ' class="warn"' : ''}>${warn ? '<span aria-hidden="true">⚠ </span>' : ''}${escapeHtml(value)}</dd>`;
  return `<section class="plan"><h3>${escapeHtml(p.name)}</h3><dl>
${row('Sauvegardé', p.saved)}
${row('Fréquence', p.frequency)}
${row('Conservation', p.retention)}
${row('Justification', p.justification, !p.justified)}
${row('Stockage', p.storage)}
${row('Chiffrement', p.encryption)}
</dl></section>`;
}

const ACCESS_COLUMNS = ['N°', 'Date (UTC)', 'Qui', 'Action', 'Quoi', 'Motif'] as const;

function accessTable(rows: readonly AccessRow[]): string {
  if (rows.length === 0) {
    return '<p>Aucune consultation, aucun export ni aucune restauration sur cette période.</p>';
  }
  const head = ACCESS_COLUMNS.map((c) => `<th scope="col">${escapeHtml(c)}</th>`).join('');
  const body = rows
    .map((r) => {
      const cells = [
        String(r.seq),
        dateTimeFr(r.at),
        r.actor,
        ACCESS_LABELS[r.kind],
        r.what,
        r.reason,
      ];
      // Motif non demandé par la console (#720) : grisé, pour ne pas se lire comme un oubli.
      const muted = (i: number) =>
        i === cells.length - 1 && !r.reasonAsked ? ' class="muted"' : '';
      return `<tr>${cells.map((v, i) => `<td data-label="${escapeHtml(ACCESS_COLUMNS[i]!)}"${muted(i)}>${escapeHtml(v)}</td>`).join('')}</tr>`;
    })
    .join('\n');
  return `<table><caption>Consultations, exports et restaurations, du plus ancien au plus récent</caption>
<thead><tr>${head}</tr></thead><tbody>
${body}
</tbody></table>
<p>Totaux : ${escapeHtml(totalsSentence(rows))}.</p>`;
}

function integrityBlock(d: Dossier): string {
  const v = d.integrity.verification;
  const last = d.integrity.last;
  const hash = last
    ? `<p>Empreinte de l’entrée n° ${last.seq} : <span class="hash">${escapeHtml(last.hash)}</span></p>
<p>Conservez cette empreinte pour détecter plus tard une réécriture du journal.</p>`
    : '';
  if (v.ok) {
    return `<p class="ok"><span aria-hidden="true">✔ </span>Chaque entrée est liée à la précédente ; aucune anomalie.</p>
<p>Entrées contrôlées : n° 1 à ${v.entries}.</p>${hash}`;
  }
  return `<p class="err"><span aria-hidden="true">✖ </span>L’intégrité du journal n’est pas démontrée. Première anomalie : entrée n° ${v.brokenAt}.</p>
<p>Prévenez l’exploitant du serveur et le délégué à la protection des données.</p>${hash}`;
}

/** Dossier HTML imprimable : document autonome, sans script ni ressource externe. */
export function renderDossierHtml(d: Dossier): string {
  const missing = d.plans.filter((p) => !p.justified).length;
  const ok = d.integrity.verification.ok;
  const summary = [
    ok
      ? '<span class="ok"><span aria-hidden="true">✔ </span>Journal intact</span>'
      : '<span class="err"><span aria-hidden="true">✖ </span>Intégrité du journal non démontrée</span>',
    missing > 0
      ? `<span class="warn"><span aria-hidden="true">⚠ </span>${plural(missing, 'justification manquante', 'justifications manquantes')}</span>`
      : `${plural(d.plans.length, 'plan décrit', 'plans décrits')}`,
    `${plural(d.accesses.length, 'consultation, export ou restauration', 'consultations, exports et restaurations')}`,
  ].join(' · ');
  const plans =
    d.plans.length === 0
      ? '<p>Aucun plan de protection n’est configuré.</p>'
      : `<p>Les plans de protection sont décrits tels qu’ils sont au moment de la génération.</p>\n${d.plans.map(planBlock).join('\n')}`;
  const traceLine =
    d.trace === null
      ? ''
      : `\n<p class="meta">Cette génération est inscrite au journal d’audit (entrée n° ${d.trace}).</p>`;
  const title = `Dossier de conformité RGPD${d.demo ? ' · démonstration' : ''}`;
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body><header><h1>${escapeHtml(title)}</h1>
<p class="meta">Période : ${dayFr(d.period.from)} – ${dayFr(d.period.to)} (UTC) · Généré le ${escapeHtml(dateTimeFr(d.generatedAt))} UTC</p>
<p class="meta">Par : ${escapeHtml(d.actor)} · Motif : ${escapeHtml(d.reason)}</p>${traceLine}
<p class="meta">Aucun contenu de mail ni de fichier n’est inclus.</p></header>
<main>
<h2>1. Synthèse</h2><p>${summary}</p>
<h2>2. Plans de protection</h2>
${plans}
<h2>3. Consultations, exports et restaurations</h2>
${accessTable(d.accesses)}
<h2>4. Intégrité du journal</h2>
${integrityBlock(d)}
</main>
<footer><p>${PERSONAL_DATA_NOTICE}</p></footer>
</body></html>
`;
}

/**
 * Cellule CSV : une valeur qui commence par `=`, `+`, `-`, `@`, une tabulation ou un retour est
 * précédée d'une apostrophe (pas de formule dans un tableur) ; guillemets doublés, cellule entre
 * guillemets si elle contient `;`, un guillemet ou un saut de ligne.
 */
export function csvCell(value: string | number): string {
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Fichier CSV en UTF-8 (avec BOM, pour les tableurs), séparateur `;`, fins de ligne CRLF. */
export function toCsv(header: readonly string[], rows: readonly (string | number)[][]): string {
  return BOM + `${[header, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n')}\r\n`;
}

export function renderPlansCsv(d: Dossier): string {
  return toCsv(
    ['Plan', 'Sauvegardé', 'Fréquence', 'Conservation', 'Justification', 'Stockage', 'Chiffrement'],
    d.plans.map((p) => [
      p.name,
      p.saved,
      p.frequency,
      p.retention,
      p.justification,
      p.storage,
      p.encryption,
    ]),
  );
}

export function renderAccessCsv(d: Dossier): string {
  return toCsv(
    [...ACCESS_COLUMNS, 'Empreinte'],
    d.accesses.map((r) => [
      r.seq,
      dateTimeFr(r.at),
      r.actor,
      ACCESS_LABELS[r.kind],
      r.what,
      r.reason,
      r.hash,
    ]),
  );
}
