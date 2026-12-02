export class VaultError extends Error {
  constructor(message, status = 400, code = undefined) {
    super(message);
    this.status = status;
    if (code) this.code = code;
  }
}
