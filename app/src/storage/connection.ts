/** Cache one async connection but forget rejected attempts so a later call can retry. */
export function cachedConnection<T>(open: () => Promise<T>): () => Promise<T> {
  let connection: Promise<T> | undefined;
  return () => {
    if (!connection) {
      connection = Promise.resolve().then(open).catch((error) => {
        connection = undefined;
        throw error;
      });
    }
    return connection;
  };
}
