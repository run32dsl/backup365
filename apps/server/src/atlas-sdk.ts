import { createAtlasInstance, type AtlasInstanceConfig } from '@wisecom/atlas-sdk';
import { AtlasSdkDriveBrowser, type AtlasDriveReader } from './atlas-drive.js';
import { AtlasSdkSiteBrowser, type AtlasSiteReader } from './atlas-site.js';
import { AtlasSdkCatalog, type AtlasCatalogOptions, type AtlasSdkReader } from './atlas-catalog.js';
import { AtlasSdkMailContentReader, type AtlasMessageReader } from './atlas-mail-content.js';
import { AtlasSdkSnapshotMailReader, type AtlasManifestReader } from './atlas-mail-index.js';
import type { StorageConfig } from './config.js';
import { StorageCheck, type AtlasStorageChecker } from './storage-check.js';
import type { AtlasStorageMeter } from './storage-meter.js';

/**
 * Valeurs factices pour `clientId` et `clientSecret` : le SDK les exige non vides, mais le mode
 * lecture seule ne contacte jamais Graph (docs/adr/0002). Ce ne sont pas des identifiants.
 */
export const NO_GRAPH_CLIENT_ID = 'backup365-read-only-no-graph';
export const NO_GRAPH_CLIENT_SECRET = 'backup365-read-only-no-graph';

/** Instance du SDK réduite à ce que la console lit, plus de quoi la libérer. */
export interface AtlasHandle extends AtlasSdkReader {
  outlook: AtlasSdkReader['outlook'] &
    AtlasMessageReader['outlook'] &
    AtlasManifestReader['outlook'];
  onedrive: AtlasSdkReader['onedrive'] & AtlasDriveReader['onedrive'];
  sharepoint: AtlasSdkReader['sharepoint'] & AtlasSiteReader['sharepoint'];
  /** Sonde du stockage (SDK 7.2.0, S3 seulement) ; facultative pour les faux. */
  checkStorage?: AtlasStorageChecker['checkStorage'];
  /** Recensement du stockage, lu aussi pour la mesure quotidienne (issue #659). */
  getStorageUsage: AtlasStorageMeter['getStorageUsage'];
  dispose(): Promise<void>;
}

/** Fabrique d'instance, remplaçable dans les tests pour éviter tout appel réseau. */
export type AtlasFactory = (config: AtlasInstanceConfig) => AtlasHandle;

/** Traduit la configuration de la console en configuration du SDK, sans identifiant Graph. */
export function toAtlasConfig(storage: StorageConfig): AtlasInstanceConfig {
  return {
    tenantId: storage.tenantId,
    clientId: NO_GRAPH_CLIENT_ID,
    clientSecret: NO_GRAPH_CLIENT_SECRET,
    s3Endpoint: storage.endpoint,
    s3Region: storage.region,
    s3AccessKey: storage.accessKeyId,
    s3SecretKey: storage.secretAccessKey,
    encryptionPassphrase: storage.encryptionPassphrase,
  };
}

/**
 * Construit le catalogue réel. N'appelle jamais `validate()` (qui exige Graph) ; la première
 * lecture révèle un stockage ou une phrase erronés, en 503.
 */
export function createAtlasCatalog(
  storage: StorageConfig,
  factory: AtlasFactory = createAtlasInstance,
  options: AtlasCatalogOptions = {},
): {
  catalog: AtlasSdkCatalog;
  content: AtlasSdkMailContentReader;
  reader: AtlasSdkSnapshotMailReader;
  drive: AtlasSdkDriveBrowser;
  site: AtlasSdkSiteBrowser;
  /** Absente si l'instance n'a pas `checkStorage`. */
  storageCheck?: StorageCheck;
  /** Recensement du stockage pour la mesure quotidienne (issue #659). */
  meter: AtlasStorageMeter;
  dispose: () => Promise<void>;
} {
  const atlas = factory(toAtlasConfig(storage));
  const checkStorage = atlas.checkStorage?.bind(atlas);
  return {
    ...(checkStorage ? { storageCheck: new StorageCheck({ checkStorage }) } : {}),
    catalog: new AtlasSdkCatalog(atlas, options),
    drive: new AtlasSdkDriveBrowser(atlas),
    site: new AtlasSdkSiteBrowser(atlas),
    content: new AtlasSdkMailContentReader(atlas),
    reader: new AtlasSdkSnapshotMailReader(atlas),
    meter: { getStorageUsage: (options) => atlas.getStorageUsage(options) },
    dispose: () => atlas.dispose(),
  };
}
