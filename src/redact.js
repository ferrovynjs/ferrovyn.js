export class Redactor {
  constructor(token) {
    const trimmed = String(token ?? '').trim();
    this.secrets = [];
    if (trimmed.length >= 8) this.secrets.push(trimmed);
    const dot = trimmed.indexOf('.');
    if (dot !== -1) {
      const secret = trimmed.slice(dot + 1);
      if (secret.length >= 8) this.secrets.push(secret);
    }
  }

  text(value) {
    let out = String(value ?? '');
    for (const secret of this.secrets) {
      if (out.includes(secret)) out = out.split(secret).join('[redacted]');
    }
    return out;
  }

  error(err) {
    err.message = this.text(err.message);
    return err;
  }
}
