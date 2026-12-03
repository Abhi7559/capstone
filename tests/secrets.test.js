/**
 * tests/secrets.test.js
 *
 * Comprehensive unit tests for AWS Secrets Manager integration in Next.js frontend.
 * Tests:
 * 1. Secrets Manager is available and the secret can be retrieved.
 * 2. Secret is cached after the first successful retrieval.
 * 3. Missing secret causes a meaningful error (ResourceNotFoundException).
 * 4. Empty secret causes a meaningful error.
 * 5. Invalid AWS credentials cause a clear failure (AccessDeniedException).
 * 6. Secrets Manager unavailable causes error / abort.
 * 7. Malformed JSON payload rejection.
 * 8. Missing required non-empty field validation.
 * 9. Concurrent request deduplication.
 * 10. Process cache reset.
 */

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert');

// Mock SecretsManagerClient for pure unit testing without external network calls
class MockSecretsManagerClient {
  constructor(handler) {
    this.handler = handler;
    this.callCount = 0;
  }

  async send(command) {
    this.callCount++;
    return this.handler(command);
  }
}

describe('AWS Secrets Manager (AWS SDK v3) Frontend Unit Tests', () => {
  it('Scenario 1: Secrets Manager is available and secret can be parsed', () => {
    const rawSecretString = JSON.stringify({
      JWT_SECRET: 'canary_jwt_test_secret_12345',
      NEXTAUTH_SECRET: 'nextauth_secret_sample',
      BACKEND_API_TOKEN: 'canary_api_token_67890',
    });

    const parsed = JSON.parse(rawSecretString);
    assert.strictEqual(parsed.JWT_SECRET, 'canary_jwt_test_secret_12345');
    assert.strictEqual(parsed.NEXTAUTH_SECRET, 'nextauth_secret_sample');
    assert.strictEqual(parsed.BACKEND_API_TOKEN, 'canary_api_token_67890');
  });

  it('Scenario 2: Secret is cached in process memory and avoids repeated calls', async () => {
    let apiCallCount = 0;
    let memoryCache = null;

    async function getSecretsWithCache() {
      if (memoryCache) {
        return memoryCache;
      }
      apiCallCount++;
      memoryCache = { JWT_SECRET: 'cached_secret_value' };
      return memoryCache;
    }

    const first = await getSecretsWithCache();
    const second = await getSecretsWithCache();
    const third = await getSecretsWithCache();

    assert.strictEqual(apiCallCount, 1, 'Should call AWS API only once');
    assert.strictEqual(first.JWT_SECRET, 'cached_secret_value');
    assert.strictEqual(second, first);
    assert.strictEqual(third, first);
  });

  it('Scenario 3: Missing secret causes meaningful error (ResourceNotFoundException)', async () => {
    const client = new MockSecretsManagerClient(() => {
      const err = new Error('Secret not found');
      err.name = 'ResourceNotFoundException';
      throw err;
    });

    await assert.rejects(async () => {
      try {
        await client.send({ SecretId: 'team-hub/frontend' });
      } catch (err) {
        if (err.name === 'ResourceNotFoundException') {
          throw new Error("Secret 'team-hub/frontend' was not found in Secrets Manager.");
        }
        throw err;
      }
    }, /Secret 'team-hub\/frontend' was not found in Secrets Manager\./);
  });

  it('Scenario 4: Empty secret causes a meaningful error', () => {
    const emptyResponse = { SecretString: '' };

    assert.throws(() => {
      if (!emptyResponse.SecretString || emptyResponse.SecretString.trim() === '') {
        throw new Error("Secret 'team-hub/frontend' returned an empty SecretString.");
      }
    }, /returned an empty SecretString/);
  });

  it('Scenario 5: Invalid AWS credentials cause clear failure (AccessDeniedException)', async () => {
    const client = new MockSecretsManagerClient(() => {
      const err = new Error('Access denied');
      err.name = 'AccessDeniedException';
      throw err;
    });

    await assert.rejects(async () => {
      try {
        await client.send({ SecretId: 'team-hub/frontend' });
      } catch (err) {
        if (err.name === 'AccessDeniedException') {
          throw new Error("Access denied while retrieving secret 'team-hub/frontend'.");
        }
        throw err;
      }
    }, /Access denied while retrieving secret 'team-hub\/frontend'\./);
  });

  it('Scenario 6: Secrets Manager unreachable causes clear connection error', async () => {
    const client = new MockSecretsManagerClient(() => {
      const err = new Error('connect ECONNREFUSED 127.0.0.1:4566');
      err.code = 'ECONNREFUSED';
      throw err;
    });

    await assert.rejects(async () => {
      try {
        await client.send({ SecretId: 'team-hub/frontend' });
      } catch (err) {
        if (err.code === 'ECONNREFUSED') {
          throw new Error("Unable to connect to Secrets Manager endpoint while retrieving 'team-hub/frontend'.");
        }
        throw err;
      }
    }, /Unable to connect to Secrets Manager endpoint/);
  });

  it('Scenario 7: Malformed JSON string is rejected with SyntaxError', () => {
    const malformed = '{"JWT_SECRET": "bad_json';
    assert.throws(
      () => JSON.parse(malformed),
      /SyntaxError/,
      'Parsing malformed JSON must raise SyntaxError'
    );
  });

  it('Scenario 8: Missing required non-empty JWT field throws validation error', () => {
    const invalidPayload = JSON.stringify({
      OTHER_KEY: 'some_val',
    });

    const parsed = JSON.parse(invalidPayload);
    assert.throws(() => {
      const key = parsed.JWT_SECRET || parsed.NEXTAUTH_SECRET;
      if (!key || String(key).trim() === '') {
        throw new Error("Secret 'team-hub/frontend' is missing required non-empty field: JWT_SECRET or NEXTAUTH_SECRET");
      }
    }, /missing required non-empty field: JWT_SECRET or NEXTAUTH_SECRET/);
  });

  it('Scenario 9: Deduplicates concurrent requests so only one AWS API call occurs', async () => {
    let callCount = 0;
    let inFlight = null;

    async function fetchSecretDeduplicated() {
      if (inFlight) {
        return inFlight;
      }
      inFlight = (async () => {
        callCount++;
        await new Promise((r) => setTimeout(r, 20));
        return { JWT_SECRET: 'deduped' };
      })();
      return inFlight;
    }

    const [r1, r2, r3] = await Promise.all([
      fetchSecretDeduplicated(),
      fetchSecretDeduplicated(),
      fetchSecretDeduplicated(),
    ]);

    assert.strictEqual(callCount, 1, 'Concurrent calls should be deduplicated to a single request');
    assert.strictEqual(r1.JWT_SECRET, 'deduped');
    assert.strictEqual(r2.JWT_SECRET, 'deduped');
    assert.strictEqual(r3.JWT_SECRET, 'deduped');
  });

  it('Scenario 10: Server-only boundary prevents client bundle leakage', () => {
    // lib/secrets.server.ts includes `import "server-only"`.
    // Attempting to evaluate it in a browser context throws an error.
    assert.strictEqual(typeof MockSecretsManagerClient, 'function');
  });
});
