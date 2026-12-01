import type {
  AuditEvent,
  DataType,
  DriveRestorer,
  MailRestorer,
  SiteRestorer,
} from '@backup365/core';
import type { AtlasFactory, AtlasHandle } from './atlas-sdk.js';
import type { StorageConfig } from './config.js';
import { parseStorageConfig } from './config.js';
import type { AuthService } from './auth.js';
import {
  OIDC_CALLBACK_PATH,
  OidcService,
  entraEndpoints,
  type OidcConfig,
  type OidcEndpoints,
} from './oidc.js';
import { SimulatedOidcProvider } from './oidc-simulated.js';
import type { Role } from './sqlite/sqlite-account-store.js';
import type { SqlitePlanStore } from './sqlite/sqlite-plan-store.js';
import {
  FILES_DONE,
  FILES_PASS,
  MAIL_NIGHTS,
  MAIL_PASS,
  demoNights,
  directionRuns,
  secondPass,
  type NightClock,
} from './demo-nights.js';
import { deriveTotpKey } from './totp.js';

/**
 * Mode démo (`BACKUP365_DEMO=1`) : un faux SDK Atlas en mémoire et un jeu de données entièrement
 * fictives, pour voir la console (captures, tests de navigateur) sans S3 ni Microsoft 365. Tout
 * ce qui est inventé ici l'est dans le domaine réservé `exemple.fr` ; rien ne vient d'un tenant.
 */
export const DEMO_DOMAIN = 'exemple.fr';

export const DEMO_ACCOUNTS: readonly {
  username: string;
  role: Role;
  password: string;
  /** Boîtes autorisées d'un opérateur limité (issue #648) ; absent = aucune limite. */
  mailboxes?: readonly string[];
}[] = [
  { username: 'admin-demo', role: 'admin', password: 'demonstration-admin' },
  { username: 'operateur-demo', role: 'operator', password: 'demonstration-operateur' },
  {
    username: 'operateur-limite',
    role: 'operator',
    password: 'demonstration-limite',
    mailboxes: [`claire.durand@${DEMO_DOMAIN}`, `marc.lefevre@${DEMO_DOMAIN}`],
  },
];

/**
 * Clé de chiffrement des secrets de double authentification en démo : publique, comme les mots
 * de passe de démonstration (la démo n'a pas de phrase de chiffrement).
 */
export const DEMO_TOTP_KEY = deriveTotpKey('backup365-demonstration');

/** Compte du fournisseur Microsoft simulé de la démo (ADR 0015) ; il reçoit le rôle `operator`. */
export const DEMO_OIDC_USERNAME = `compte-microsoft@${DEMO_DOMAIN}`;
const DEMO_OIDC_GROUP = '00000000-0000-4000-8000-00000000d3a0';

/** Connexion Microsoft de la démo : fournisseur simulé en mémoire, aucun appel réseau. */
export function createDemoOidc(): { service: OidcService; provider: SimulatedOidcProvider } {
  const config: OidcConfig = {
    tenantId: '00000000-0000-4000-8000-000000000001',
    clientId: 'demo-client',
    clientSecret: 'demo-secret',
    redirectUri: `http://localhost${OIDC_CALLBACK_PATH}`,
    adminGroups: [],
    operatorGroups: [DEMO_OIDC_GROUP],
  };
  const endpoints: OidcEndpoints = {
    ...entraEndpoints(config.tenantId),
    // Le « fournisseur » est la console elle-même (route `demo-authorize`).
    authorization: '/api/auth/oidc/demo-authorize',
  };
  const provider = new SimulatedOidcProvider(config, endpoints, {
    oid: 'demo-oid-1',
    preferred_username: DEMO_OIDC_USERNAME,
    groups: [DEMO_OIDC_GROUP],
  });
  return { service: new OidcService(config, endpoints, provider.fetch), provider };
}

/** Valeurs de façade : le faux SDK ne les lit pas, elles n'ouvrent aucun stockage. */
export const DEMO_STORAGE: StorageConfig = {
  tenantId: 'demo',
  endpoint: 'http://demo.invalid',
  region: 'demo',
  accessKeyId: 'demo',
  secretAccessKey: 'demo',
  encryptionPassphrase: 'demonstration-fictive',
};

/** Stockage décrit dans le dossier de conformité de démonstration (issue #658). */
export const DEMO_COMPLIANCE_STORAGE = {
  location: 'Stockage de démonstration (aucune donnée réelle)',
  encrypted: true,
} as const;

/** `BACKUP365_DEMO=1` demandé ? Toute autre valeur (y compris absente) laisse le mode réel. */
export function isDemo(env: Record<string, string | undefined>): boolean {
  return env['BACKUP365_DEMO'] === '1';
}

/** Refuse le mode démo si une configuration de stockage réelle est présente (même partielle). */
export function assertNoRealStorage(env: Record<string, string | undefined>): void {
  let present: boolean;
  try {
    present = parseStorageConfig(env) !== undefined;
  } catch {
    present = true; // configuration partielle : des variables de stockage existent
  }
  const files = [
    'BACKUP365_S3_ACCESS_KEY_ID_FILE',
    'BACKUP365_S3_SECRET_ACCESS_KEY_FILE',
    'BACKUP365_ENCRYPTION_PASSPHRASE_FILE',
  ].some((name) => env[name]);
  if (present || files) {
    throw new Error(
      'BACKUP365_DEMO=1 refusé : une configuration de stockage réelle est présente (BACKUP365_S3_*, BACKUP365_TENANT_ID, BACKUP365_ENCRYPTION_PASSPHRASE)',
    );
  }
}

const HOUR = 3_600_000;
/**
 * Sauvegardes OneDrive fictives de la boîte `i`, la plus récente d'abord : la fin du passage du plan
 * des fichiers, nuit après nuit (issue #728). La dernière boîte n'a rien depuis trois nuits.
 */
function onedriveTimes(clock: NightClock, i: number): number[] {
  const first = i === DEMO_MAILBOXES.length - 1 ? 3 : 0;
  return [first, first + 1, first + 2].map((night) => clock(night, FILES_DONE));
}
/** Sauvegardes SharePoint fictives : le début du passage du plan des fichiers, les deux dernières nuits. */
const siteTimes = (clock: NightClock) => [0, 1].map((night) => clock(night, FILES_PASS));
/**
 * Taille du OneDrive de la boîte `i` et du site `i` : celle de leurs instantanés fictifs et de
 * l'exécution du plan des fichiers (Activités, Stockage).
 */
const onedriveBytes = (i: number) => 640_000_000 + i * 90_000_000;
const siteBytes = (i: number) => 1_200_000_000 + i * 150_000_000;

interface DemoMailbox {
  id: string;
  name: string;
}

export const DEMO_MAILBOXES: readonly DemoMailbox[] = [
  { id: `claire.durand@${DEMO_DOMAIN}`, name: 'Claire Durand' },
  { id: `marc.lefevre@${DEMO_DOMAIN}`, name: 'Marc Lefèvre' },
  { id: `sophie.bernard@${DEMO_DOMAIN}`, name: 'Sophie Bernard' },
  // Adresse longue (plus de 60 caractères) : elle doit se couper après le « @ », sans faire déborder le tableau.
  {
    id: `direction.administrative.rh@filiale-europe-centrale.${DEMO_DOMAIN}`,
    name: 'Direction administrative et financière',
  },
  // La dernière boîte reste Paul Moreau : c'est elle qui n'a pas été sauvegardée depuis trois jours.
  { id: `paul.moreau@${DEMO_DOMAIN}`, name: 'Paul Moreau' },
];

export const DEMO_SITES = [
  {
    id: 'site-equipe-commerciale',
    name: 'Équipe commerciale',
    url: `https://exemple.fr/sites/commercial`,
  },
  {
    id: 'site-ressources-humaines',
    name: 'Ressources humaines',
    url: `https://exemple.fr/sites/rh`,
  },
  { id: 'site-projet-atelier', name: 'Projet Atelier', url: `https://exemple.fr/sites/atelier` },
] as const;

const MAILS_PER_MAILBOX = 25;
const SUBJECTS = [
  'Réunion de lundi',
  'Devis atelier à valider',
  'Compte rendu du comité',
  'Planning des congrès',
  'Facture de novembre',
  'Question sur le contrat',
  'Livraison reportée',
  'Invitation : point d’équipe',
  'Relance du dossier Moreau',
  'Offre de formation',
];
const SENDERS = [
  { name: 'Hélène Petit', address: `helene.petit@${DEMO_DOMAIN}` },
  { name: 'Julien Roux', address: `julien.roux@${DEMO_DOMAIN}` },
  { name: 'Service achats', address: `achats@${DEMO_DOMAIN}` },
  { name: 'Nadia Girard', address: `nadia.girard@${DEMO_DOMAIN}` },
];
const FOLDERS = ['inbox', 'archive', 'sent'];

interface DemoMail {
  objectId: string;
  subject: string;
  from: { name: string; address: string };
  folderId: string;
  receivedAt: string;
  sizeBytes: number;
  attachments: { name: string }[];
  body: string;
}

/** Le jeu de mails d'une boîte : déterministe, daté par rapport à `now`. */
function mailsOf(mailboxIndex: number, now: number): DemoMail[] {
  return Array.from({ length: MAILS_PER_MAILBOX }, (_, i) => {
    const n = mailboxIndex * MAILS_PER_MAILBOX + i;
    const sender = SENDERS[n % SENDERS.length]!;
    const subject = `${SUBJECTS[n % SUBJECTS.length]!} (${n + 1})`;
    const body = `Bonjour,\r\n\r\nCeci est un message fictif de démonstration n° ${n + 1}.\r\n\r\nCordialement,\r\n${sender.name}\r\n`;
    return {
      objectId: `msg-${mailboxIndex + 1}-${String(i + 1).padStart(3, '0')}`,
      subject,
      from: sender,
      folderId: FOLDERS[n % FOLDERS.length]!,
      receivedAt: new Date(now - (n + 3) * 5 * HOUR).toISOString(),
      sizeBytes: 2_000 + n * 137,
      attachments: n % 7 === 0 ? [{ name: 'document-fictif.pdf' }] : [],
      body,
    };
  });
}

function eml(mail: DemoMail, to: string): Uint8Array {
  const lines = [
    `From: "${mail.from.name}" <${mail.from.address}>`,
    `To: ${to}`,
    `Subject: =?UTF-8?B?${Buffer.from(mail.subject, 'utf8').toString('base64')}?=`,
    `Date: ${new Date(mail.receivedAt).toUTCString()}`,
    `Message-ID: <${mail.objectId}@${DEMO_DOMAIN}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(mail.body, 'utf8').toString('base64'),
    '',
  ];
  return Buffer.from(lines.join('\r\n'), 'utf8');
}

/** Arborescence OneDrive fictive, la même pour chaque compte (heures de modification : plus récent d'abord). */
const DEMO_DRIVE = [
  {
    parent: '/Documents/Budget',
    name: 'budget.xlsx',
    sizeBytes: 84_000,
    versionHours: [30, 130, 250],
  },
  { parent: '/Documents/Budget', name: 'previsions.xlsx', sizeBytes: 41_000, versionHours: [60] },
  {
    parent: '/Documents/Budget/2025',
    name: 'bilan-2025.xlsx',
    sizeBytes: 66_000,
    versionHours: [300],
  },
  { parent: '/Documents', name: 'notes.docx', sizeBytes: 12_000, versionHours: [90, 200] },
  { parent: '/Images', name: 'logo.png', sizeBytes: 23_000, versionHours: [500] },
] as const;

/** Bibliothèques fictives, les mêmes pour chaque site (`plan-b.pdf` échoue à la restauration). */
const DEMO_SITE_FILES = [
  { library: 'Documents partagés', parent: '/Plans 2024', name: 'plan-a.pdf', sizeBytes: 820_000 },
  { library: 'Documents partagés', parent: '/Plans 2024', name: 'plan-b.pdf', sizeBytes: 640_000 },
  { library: 'Documents partagés', parent: '/Plans 2024', name: 'notice.docx', sizeBytes: 31_000 },
  {
    library: 'Documents partagés',
    parent: '/Contrats',
    name: 'contrat-type.docx',
    sizeBytes: 52_000,
  },
  { library: 'Documents partagés', parent: '/', name: 'accueil.docx', sizeBytes: 18_000 },
  { library: 'Archives', parent: '/2023', name: 'rapport-annuel.pdf', sizeBytes: 1_900_000 },
] as const;

function siteEntries(now: number, backupAt: number) {
  return DEMO_SITE_FILES.map((f, i) => ({
    libraryName: f.library,
    fileName: f.name,
    parentPath: f.parent,
    sizeBytes: f.sizeBytes,
    lastModifiedAt: new Date(now - (40 + i * 20) * HOUR).toISOString(),
    backupAt: new Date(backupAt).toISOString(),
    changeType: 'updated',
  }));
}

function driveEntries(now: number, backupAt: number) {
  return DEMO_DRIVE.map((f) => ({
    fileName: f.name,
    parentPath: f.parent,
    sizeBytes: f.sizeBytes,
    lastModifiedAt: new Date(now - f.versionHours[0] * HOUR).toISOString(),
    backupAt: new Date(backupAt).toISOString(),
    changeType: 'updated',
  }));
}

/** Réussite de sauvegarde de messagerie d'une boîte : l'exécution et sa fin (ISO 8601). */
export interface DemoMailRun {
  runId: number;
  finishedAt: string;
}

/**
 * Réussites de messagerie enregistrées pour une boîte, d'où le faux SDK tire ses instantanés ;
 * `undefined` si aucun plan de messagerie ne couvre la boîte.
 */
export type DemoMailRuns = (mailboxId: string) => readonly DemoMailRun[] | undefined;

/**
 * Réussites, avec point de restauration, des plans qui sauvegardent la messagerie, lues dans le
 * magasin des plans : les exécutions semées et celles que la console lance ensuite (#730).
 */
export function demoMailRuns(plans: Pick<SqlitePlanStore, 'list' | 'listRuns'>): DemoMailRuns {
  return (mailboxId) => {
    const covering = plans
      .list()
      .filter(
        (p) =>
          p.dataTypes.includes('mail') && (p.scope === 'all' || p.selection.includes(mailboxId)),
      );
    if (covering.length === 0) return undefined;
    return covering
      .flatMap((p) => plans.listRuns(p.id, 10_000))
      .flatMap((r) =>
        r.itemId === mailboxId &&
        r.status === 'success' &&
        r.finishedAt !== null &&
        r.noSnapshotReason === null
          ? [{ runId: r.id, finishedAt: r.finishedAt }]
          : [],
      );
  };
}

/** Âge de l'instantané mail d'une boîte qu'aucun plan de messagerie ne couvre (issue #79). */
const PRE_HISTORY_DAYS = 120;

/**
 * Faux SDK Atlas : un instantané mail par réussite d'un plan de messagerie sur la boîte, daté de
 * la fin de l'exécution, ou un instantané ancien si aucun plan ne la couvre ; un instantané OneDrive
 * (périmé pour une boîte, ce qui allume une alerte sur le tableau de bord) et quelques sites
 * SharePoint. Aucun accès réseau ni disque.
 */
export function createDemoHandle(
  now: number = Date.now(),
  mailRuns: DemoMailRuns = () => undefined,
): AtlasHandle {
  const mailboxIndex = (snapshotId: string) => {
    const index = Number(/^snap-mail-(\d+)-/.exec(snapshotId)?.[1]) - 1;
    return Number.isInteger(index) && DEMO_MAILBOXES[index] ? index : undefined;
  };
  const clock = demoNights(now);
  // Seule une réussite d'un plan qui couvre la boîte crée un instantané : la page Sources date
  // chaque boîte par le début d'une exécution d'Activités (#730), et « Conservation » ne compte
  // que des points qu'Activités montre (#736). Une boîte qu'aucun plan de messagerie ne couvre
  // garde un instantané ancien, hors de toute conservation, pour avoir ses mails à indexer.
  const completeSince = clock(1, MAIL_PASS);
  const mailSnapshots = (i: number) => {
    const runs = mailRuns(DEMO_MAILBOXES[i]!.id);
    const all = (
      runs === undefined
        ? [{ id: '0', at: now - PRE_HISTORY_DAYS * 24 * HOUR }]
        : runs
            .map((r) => ({ id: `run${r.runId}`, at: Date.parse(r.finishedAt) }))
            .filter((s) => !Number.isNaN(s.at))
    ).sort((a, b) => b.at - a.at);
    // Les sauvegardes d'avant la veille de la première boîte, à l'historique long, n'ont que les
    // deux tiers des mails ; les autres boîtes sont complètes et ont tous leurs mails à indexer.
    return all.map((s) => ({
      snapshotId: `snap-mail-${i + 1}-${s.id}`,
      at: s.at,
      complete: s.id === '0' || i !== 0 || s.at >= completeSince,
      totalSizeBytes: (s.id === '0' ? 1_850_000_000 : 42_000_000) + i * 7_000_000,
    }));
  };
  return {
    outlook: {
      listMailboxes: () =>
        Promise.resolve(DEMO_MAILBOXES.map((m) => ({ ownerId: m.id, ownerEmail: m.id }))),
      listSnapshots: (ownerId) => {
        const i = DEMO_MAILBOXES.findIndex((m) => m.id === ownerId);
        return Promise.resolve(
          i < 0
            ? []
            : mailSnapshots(i).map((s) => ({
                snapshotId: s.snapshotId,
                createdAt: new Date(s.at),
                totalSizeBytes: s.totalSizeBytes,
              })),
        );
      },
      getSnapshotDetail: (snapshotId) => {
        const i = mailboxIndex(snapshotId);
        const snapshot =
          i === undefined ? undefined : mailSnapshots(i).find((s) => s.snapshotId === snapshotId);
        if (i === undefined || !snapshot) return Promise.resolve(undefined);
        const all = mailsOf(i, now);
        const entries = snapshot.complete ? all : all.slice(0, Math.floor(all.length * 0.66));
        return Promise.resolve({
          snapshotId,
          createdAt: new Date(snapshot.at),
          totalObjects: entries.length,
          entries: entries.map((m) => ({
            objectId: m.objectId,
            subject: m.subject,
            from: m.from,
            folderId: m.folderId,
            receivedAt: m.receivedAt,
            sizeBytes: m.sizeBytes,
            attachments: m.attachments,
          })),
        });
      },
      readMessage: (snapshotId, messageRef) => {
        const i = mailboxIndex(snapshotId);
        const mail =
          i === undefined ? undefined : mailsOf(i, now).find((m) => m.objectId === messageRef);
        if (i === undefined || !mail) return Promise.resolve(undefined);
        return Promise.resolve({
          raw: eml(mail, DEMO_MAILBOXES[i]!.id),
          attachments: mail.attachments.map((a) => ({
            name: a.name,
            contentType: 'application/pdf',
            sizeBytes: 12_000,
          })),
          payloadFormat: 'mime' as const,
        });
      },
    },
    onedrive: {
      listSnapshots: (ownerId) => {
        const i = DEMO_MAILBOXES.findIndex((m) => m.id === ownerId);
        if (i < 0) return Promise.resolve([]);
        // La dernière boîte n'a pas été sauvegardée depuis trois jours.
        return Promise.resolve(
          onedriveTimes(clock, i)
            .slice(0, 2)
            .map((at, k) => ({
              snapshotId: `snap-od-${i + 1}-${k + 1}`,
              createdAt: new Date(at),
              totalFiles: 120 + i * 40 - k * 5,
              totalSizeBytes: onedriveBytes(i),
              // Le plus ancien instantané n'a pas encore le dossier 2025.
              entries: driveEntries(now, at).filter(
                (e) => k === 0 || !e.parentPath.includes('2025'),
              ),
            })),
        );
      },
      listFileVersions: (ownerId, fileRef) => {
        const i = DEMO_MAILBOXES.findIndex((m) => m.id === ownerId);
        const file = DEMO_DRIVE.find((f) => `${f.parent}/${f.name}` === fileRef);
        if (i < 0 || !file) return Promise.resolve([]);
        const times = onedriveTimes(clock, i);
        // Une version par instantané, plus une version antérieure propre à Microsoft 365.
        return Promise.resolve(
          file.versionHours.map((hours, k) => ({
            snapshotId: `snap-od-${i + 1}-${Math.min(k + 1, 2)}`,
            backupAt: new Date(times[k]!).toISOString(),
            ...(k === 0 ? {} : { versionId: `v${k + 1}` }),
            sizeBytes: file.sizeBytes - k * 3_000,
            lastModifiedAt: new Date(now - hours * HOUR).toISOString(),
            changeType: 'updated',
          })),
        );
      },
    },
    sharepoint: {
      listSnapshots: (siteId) => {
        const i = DEMO_SITES.findIndex((s) => s.id === siteId);
        const site = DEMO_SITES[i];
        if (!site) return Promise.resolve([]);
        return Promise.resolve(
          siteTimes(clock).map((at, k) => ({
            siteUrl: site.url,
            siteDisplayName: site.name,
            snapshotId: `snap-sp-${i + 1}-${k + 1}`,
            createdAt: new Date(at),
            totalFiles: 300 + i * 90 - k * 10,
            totalSizeBytes: siteBytes(i),
            // Le plus ancien instantané n'a pas encore la bibliothèque Archives.
            entries: siteEntries(now, at).filter((e) => k === 0 || e.libraryName !== 'Archives'),
          })),
        );
      },
    },
    getStorageUsage: () =>
      Promise.resolve({
        complete: true,
        byOwner: DEMO_SITES.map((s) => ({ workload: 'sharepoint', ownerId: s.id })),
      }),
    // Bucket créé par Atlas : Object Lock activé, sans durée par défaut, donc rien de verrouillé (#652).
    checkStorage: () =>
      Promise.resolve({ conditionalWrites: { support: 'supported' }, objectLockEnabled: true }),
    dispose: () => Promise.resolve(),
  };
}

/** Fabrique à passer à `createAtlasCatalog` : ignore la configuration, renvoie le faux SDK. */
export function demoFactory(now: number = Date.now(), mailRuns?: DemoMailRuns): AtlasFactory {
  return () => createDemoHandle(now, mailRuns);
}

/**
 * Entrées de journal d'audit fictives, de la plus ancienne à la plus récente, réparties sur six
 * jours. Avec un plan, deux lancements manuels `plan.run` le visent, motif compris.
 */
export function demoAuditEvents(now: number, planId?: string): AuditEvent[] {
  const at = (hoursAgo: number) => new Date(now - Math.round(hoursAgo * HOUR)).toISOString();
  const run = (hoursAgo: number, reason: string): AuditEvent[] =>
    planId === undefined
      ? []
      : [
          {
            at: at(hoursAgo),
            actor: 'admin-demo',
            action: 'plan.run',
            resource: 'plan',
            target: planId,
            reason,
          },
        ];
  return [
    { at: at(150), actor: 'admin-demo', action: 'auth.login', resource: 'session' },
    {
      at: at(149),
      actor: 'admin-demo',
      action: 'account.create',
      resource: 'account',
      target: 'operateur-demo',
    },
    {
      at: at(148),
      actor: 'admin-demo',
      action: 'plan.create',
      resource: 'plan',
      ...(planId === undefined ? {} : { target: planId }),
    },
    ...run(147, 'Premier essai après création du plan'),
    { at: at(146), actor: 'admin-demo', action: 'auth.logout', resource: 'session' },
    { at: at(100), actor: 'operateur-demo', action: 'auth.login', resource: 'session' },
    {
      // Recherche sans boîte identifiée (entrée ancienne, ou filtre sur une boîte non indexée).
      // Seules des ressources que le serveur inscrit figurent ici : sinon le journal et le
      // dossier de conformité divergent (issue #722).
      at: at(99.8),
      actor: 'operateur-demo',
      action: 'list.view',
      resource: 'mail.search',
      count: 5,
    },
    {
      at: at(99.7),
      actor: 'operateur-demo',
      action: 'list.view',
      resource: 'mail.search',
      target: DEMO_MAILBOXES.at(-1)!.id,
      count: 25,
    },
    {
      at: at(99.6),
      actor: 'operateur-demo',
      action: 'list.view',
      resource: 'mail.search',
      target: '*',
      count: 10,
    },
    {
      at: at(99.5),
      actor: 'operateur-demo',
      action: 'list.view',
      resource: 'audit',
      count: 25,
    },
    {
      at: at(99.4),
      actor: 'operateur-demo',
      action: 'list.view',
      resource: 'audit',
      target: 'action=restore.request',
      count: 3,
    },
    {
      at: at(99.2),
      actor: 'operateur-demo',
      action: 'list.view',
      resource: 'sharepoint.items',
      target: `${DEMO_SITES[0].id}/Documents`,
      count: 10,
    },
    {
      at: at(99),
      actor: 'operateur-demo',
      action: 'item.open',
      resource: 'mail',
      target: `${DEMO_MAILBOXES[0]!.id}/msg-1-004`,
    },
    {
      at: at(98.5),
      actor: 'operateur-demo',
      action: 'item.export',
      resource: 'mail',
      target: `${DEMO_MAILBOXES[0]!.id}/msg-1-004`,
      reason: 'Ticket INC-10001',
    },
    { at: at(50), actor: 'anonymous', action: 'auth.login_failed', resource: 'session' },
    {
      at: at(49),
      actor: 'operateur-demo',
      action: 'access.denied',
      resource: 'accounts',
      reason: 'forbidden',
    },
    { at: at(2), actor: 'admin-demo', action: 'auth.login', resource: 'session' },
    ...run(1, 'Ticket INC-10002 : copie avant migration de la boîte'),
  ];
}

/**
 * Vrai si la base des comptes est vide ou ne contient que les comptes de démonstration : sinon le
 * dossier de données est réel, et y ajouter un administrateur au mot de passe public l'exposerait.
 */
export function onlyDemoAccounts(store: {
  count(): number;
  findByUsername(name: string): unknown;
}): boolean {
  // Le compte Microsoft simulé se crée à la première connexion de démonstration.
  const known = [...DEMO_ACCOUNTS.map((a) => a.username), DEMO_OIDC_USERNAME].filter((name) =>
    store.findByUsername(name),
  ).length;
  return store.count() === known;
}

/**
 * Crée les comptes de démonstration et l'historique d'audit, une seule fois (base encore vide).
 * Les mots de passe sont publics : le mode démo ne doit jamais servir de vraies données.
 */
export async function seedDemo(
  auth: AuthService,
  audit: { record(event: AuditEvent): Promise<void>; head(): unknown } | undefined,
  now: number = Date.now(),
  plans?: SqlitePlanStore,
): Promise<void> {
  if (plans && plans.list().length === 0) seedDemoPlans(plans, now);
  for (const { username, role, password, mailboxes } of DEMO_ACCOUNTS) {
    if (!auth.accounts.findByUsername(username)) {
      const account = auth.accounts.create({
        username,
        role,
        passwordHash: await auth.hash(password),
      });
      if (mailboxes) auth.accounts.setMailboxScope(account.id, mailboxes);
    }
  }
  if (audit && audit.head() === undefined) {
    for (const event of demoAuditEvents(now, plans?.list()[0]?.id)) await audit.record(event);
  }
}

/** Durée simulée d'une restauration de démonstration. */
export const DEMO_RESTORE_MS = 2000;

/**
 * Restaurateur factice : attend `delayMs`, puis réussit ; le dernier mail de chaque boîte
 * (`…-025`) échoue, pour montrer l'écran d'échec. Ne touche à aucune boîte.
 */
export function createDemoRestorer(delayMs: number = DEMO_RESTORE_MS): MailRestorer {
  return {
    restoreMessage: async (_snapshotId, messageRef) => {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return messageRef.endsWith(`-${String(MAILS_PER_MAILBOX).padStart(3, '0')}`)
        ? { restored: 0, errors: 1 }
        : { restored: 1, errors: 0 };
    },
  };
}

/**
 * Restaurateur OneDrive factice : attend `delayMs`, puis réussit ; `previsions.xlsx` échoue, pour
 * montrer l'écran d'échec. Ne touche à aucun OneDrive.
 */
export function createDemoDriveRestorer(delayMs: number = DEMO_RESTORE_MS): DriveRestorer {
  return {
    restore: async (req) => {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return req.path.endsWith('/previsions.xlsx')
        ? { restored: 0, errors: 1 }
        : { restored: 1, errors: 0 };
    },
  };
}

/**
 * Restaurateur SharePoint factice : attend `delayMs`, puis réussit (un fichier : 1 restauré ; plus
 * large : 3 restaurés, 1 conservé) ; `plan-b.pdf` échoue, pour montrer l'écran d'échec. Ne touche
 * à aucun site.
 */
export function createDemoSiteRestorer(delayMs: number = DEMO_RESTORE_MS): SiteRestorer {
  return {
    restore: async (req) => {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (req.path.endsWith('/plan-b.pdf')) return { restored: 0, skipped: 0, errors: 1 };
      return req.scope === 'item'
        ? { restored: 1, skipped: 0, errors: 0 }
        : { restored: 3, skipped: 1, errors: 0 };
    },
  };
}

/**
 * Trois plans de nuit fictifs et leurs exécutions des nuits passées (issue #728) : l'un conforme,
 * l'un en échec, le plan des fichiers en retard, pour peupler le tableau de bord.
 */
function seedDemoPlans(plans: SqlitePlanStore, now: number): void {
  const base = { rtoHours: null, gdprJustification: 'Démonstration : données fictives.' } as const;
  const dataTypes: DataType[] = ['mail'];
  const [first, second] = DEMO_MAILBOXES;
  const compliant = plans.create({
    ...base,
    dataTypes,
    name: 'Boîtes mail, quotidien',
    scope: 'selection',
    selection: [first!.id],
    rpoHours: 24,
    retentionDays: 90,
  });
  const failing = plans.create({
    ...base,
    dataTypes,
    name: 'Boîte direction, quotidien',
    scope: 'selection',
    selection: [second!.id],
    rpoHours: 24,
    retentionDays: 365,
    // Le stockage de démonstration ne verrouille rien : l'accueil l'avertit (#652).
    requireLock: true,
  });
  // Historique des nuits (page « Activités ») : réussites avec volume, des échecs et une
  // interruption, toutes dans la fenêtre de nuit et l'une après l'autre (voir `demo-nights.ts`).
  const clock = demoNights(now);
  const record = (
    planId: string,
    itemId: string,
    start: number,
    end: number,
    result: { error?: string; itemsSaved?: number; sourceBytes?: number },
  ) => {
    const id = plans.startRun(planId, itemId, new Date(start).toISOString());
    if (id === undefined) return;
    const finished = new Date(end).toISOString();
    if (result.error) plans.finishRun(id, 'failed', finished, result.error);
    else plans.finishRun(id, 'success', finished, undefined, result);
  };
  for (const { night, second: retry, minutes, ...result } of MAIL_NIGHTS) {
    const pass = clock(night, MAIL_PASS);
    const start = retry ? secondPass(pass) : pass;
    record(compliant.id, first!.id, start, start + minutes * 60_000, result);
  }
  for (const { start, end, ...result } of directionRuns(failing, clock, now)) {
    record(failing.id, second!.id, start, end, result);
  }
  // Le plan des fichiers a produit les sauvegardes OneDrive et SharePoint du faux SDK : une seule
  // exécution sur toutes ses sources (#598), lancée à l'heure des sites SharePoint et terminée à
  // celle des comptes OneDrive (la plus récente), pour que la page Sources, les plans et
  // Activités en tirent le même constat.
  const files = plans.create({
    ...base,
    dataTypes: ['onedrive', 'sharepoint'],
    name: 'OneDrive et SharePoint Services',
    scope: 'all',
    selection: [],
    rpoHours: 24,
    rtoHours: 72,
    retentionDays: 1095,
    gdprJustification: 'Besoin métier : archives de projets',
  });
  const started = new Date(clock(0, FILES_PASS)).toISOString();
  const done = new Date(clock(0, FILES_DONE)).toISOString();
  // Mêmes sources que le planificateur (`listPlanItems`), 5 × 30 + 3 × 56 = 318 éléments. Les
  // sites d'abord : la dernière ligne inscrite, qui date le plan, finit avec OneDrive.
  // Taille source : celle des instantanés, que le Stockage reprend (#724).
  const sources = [
    ...DEMO_SITES.map((s, i) => ({
      id: s.id,
      finished: started,
      itemsSaved: 56,
      sourceBytes: siteBytes(i),
    })),
    ...DEMO_MAILBOXES.map((m, i) => ({
      id: m.id,
      finished: done,
      itemsSaved: 30,
      sourceBytes: onedriveBytes(i),
    })),
  ];
  for (const source of sources) {
    const run = plans.startRun(files.id, source.id, started);
    if (run === undefined) continue;
    plans.finishRun(run, 'success', source.finished, undefined, {
      itemsSaved: source.itemsSaved,
      sourceBytes: source.sourceBytes,
    });
  }
}
