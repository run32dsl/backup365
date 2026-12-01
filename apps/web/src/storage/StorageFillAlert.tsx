import { useEffect, useState } from 'react';
import {
  STORAGE_HASH,
  STORAGE_LABELS,
  fetchStorageAlert,
  levelTitle,
  saturationSentence,
  type StorageAlertView,
} from '../storage.js';
import { Alert, Button } from '../ui/index.js';

/** « Voir l’occupation du stockage » : ouvre la vue Sources › Stockage (#678). */
export function goToUsage(location: { hash: string } = window.location): void {
  location.hash = STORAGE_HASH;
}

/**
 * Alerte de remplissage de l'accueil, sous le `h1` : au seuil un avertissement, à 100 % une
 * erreur. L'administrateur a les chiffres et « Voir l’occupation du stockage » ; un opérateur une phrase
 * sans chiffre ni lien. Rien tant que la réponse n'est pas venue, ni si elle échoue.
 */
export function StorageFillAlertView({
  alert,
  admin,
}: {
  alert: StorageAlertView;
  admin: boolean;
}) {
  if (alert.level === null) return null;
  const full = alert.level === 'full';
  const tone = full ? 'error' : 'warning';
  if (!admin) {
    return (
      <Alert tone={tone}>
        {full ? STORAGE_LABELS.operatorFull : STORAGE_LABELS.operatorWarning}
      </Alert>
    );
  }
  const action = (
    <Button variant="secondary" onClick={() => goToUsage()}>
      {STORAGE_LABELS.seeUsage}
    </Button>
  );
  if (full) {
    return (
      <Alert tone="error" title={STORAGE_LABELS.fullTitle} action={action}>
        {STORAGE_LABELS.fullText}
      </Alert>
    );
  }
  return (
    <Alert tone="warning" title={levelTitle(alert.percent ?? 0)} action={action}>
      {saturationSentence(alert.saturation)}
    </Alert>
  );
}

/** Lit `GET /api/storage/alert` une fois, puis affiche l'alerte s'il y a lieu. */
export function StorageFillAlert({
  admin,
  fetcher = fetchStorageAlert,
}: {
  admin: boolean;
  fetcher?: typeof fetchStorageAlert;
}) {
  const [alert, setAlert] = useState<StorageAlertView | null>(null);
  useEffect(() => {
    let current = true;
    fetcher().then(
      (value) => {
        if (current) setAlert(value);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [fetcher]);
  return alert ? <StorageFillAlertView alert={alert} admin={admin} /> : null;
}
