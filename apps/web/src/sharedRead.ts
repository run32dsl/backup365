/** Lectures en cours, par adresse. */
const inFlight = new Map<string, Promise<unknown>>();

/**
 * Lecture partagée tant qu'elle est en cours : un écran monté deux fois (StrictMode, effet rejoué)
 * n'envoie qu'une requête, donc le serveur n'inscrit qu'une entrée d'audit (#712). Une fois la
 * réponse reçue, la même lecture redemandée est une nouvelle action et repart au serveur.
 */
export function sharedRead<T>(url: string, read: () => Promise<T>): Promise<T> {
  const pending = inFlight.get(url);
  if (pending) return pending as Promise<T>;
  const started = read().finally(() => inFlight.delete(url));
  inFlight.set(url, started);
  return started;
}
