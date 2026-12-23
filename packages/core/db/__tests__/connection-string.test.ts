import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { nodePostgresUrl } from '../connection-string';

describe('nodePostgresUrl', () => {
  it('takes out sslrootcert=system and keeps full TLS checking', () => {
    const url = nodePostgresUrl('postgresql://postgres:pw@db.example.test:5432/postgres?sslmode=verify-full&sslrootcert=system');
    expect(url).toBe('postgresql://postgres:pw@db.example.test:5432/postgres?sslmode=verify-full');
    // node-postgres then reads no file, and checks the certificate (rejectUnauthorized is not turned off).
    const { connectionParameters } = new pg.Client({ connectionString: url }) as unknown as { connectionParameters: { ssl: unknown } };
    expect(connectionParameters.ssl).toEqual({});
  });

  it('asks for verify-full when the URL gave only sslrootcert=system', () => {
    expect(nodePostgresUrl('postgres://u:p@db.example.test/madison?sslrootcert=system')).toBe(
      'postgres://u:p@db.example.test/madison?sslmode=verify-full',
    );
  });

  it('makes a weaker TLS mode verify-full, so that sslrootcert=system never turns the checks off', () => {
    for (const mode of ['disable', 'require', 'no-verify', 'prefer', 'verify-ca']) {
      const url = nodePostgresUrl(`postgres://u:p@db.example.test/madison?sslmode=${mode}&uselibpqcompat=true&sslrootcert=system`);
      expect(url).toBe('postgres://u:p@db.example.test/madison?sslmode=verify-full');
      const { connectionParameters } = new pg.Client({ connectionString: url }) as unknown as { connectionParameters: { ssl: unknown } };
      expect(connectionParameters.ssl).toEqual({});
    }
  });

  it('keeps a password with special characters', () => {
    const special = ['a', '@', 'b', '#', 'c', '/', 'd', ':'].join('');
    const url = nodePostgresUrl(`postgres://u:${encodeURIComponent(special)}@db.example.test/madison?sslrootcert=system`);
    const { connectionParameters } = new pg.Client({ connectionString: url }) as unknown as { connectionParameters: { password: string } };
    expect(connectionParameters.password).toBe(special);
  });

  it('leaves any other URL as it is, a root certificate file included', () => {
    for (const url of [
      'postgres://madison:madison@127.0.0.1:5432/madison',
      'postgres://u:p@db.example.test/madison?sslmode=require',
      'postgres://u:p@db.example.test/madison?sslrootcert=/etc/ssl/ca.pem',
      'not a url',
    ])
      expect(nodePostgresUrl(url)).toBe(url);
  });
});
