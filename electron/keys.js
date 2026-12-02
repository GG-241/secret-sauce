// Protects remembered secret keys with the operating system's key storage (the
// macOS Keychain). When it is unavailable the key is not remembered at all.
export function keychainSealing(safeStorage) {
  const requireStorage = () => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('System key storage is unavailable.');
  };
  return {
    seal: (key) => {
      requireStorage();
      return safeStorage.encryptString(key.toString('base64'));
    },
    unseal: (stored) => {
      requireStorage();
      return Buffer.from(safeStorage.decryptString(stored), 'base64');
    },
  };
}
