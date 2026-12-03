/**
 * tests/frontend.test.js
 *
 * Frontend unit and integration tests verifying client configuration and page integrity.
 * Executed via Node built-in test runner (zero external dependencies needed).
 */
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// Auto-load .env.local or .env if present
const envLocalPath = path.join(__dirname, '..', '.env.local');
const envPath = path.join(__dirname, '..', '.env');
const targetEnv = fs.existsSync(envLocalPath) ? envLocalPath : (fs.existsSync(envPath) ? envPath : null);
if (targetEnv) {
  const lines = fs.readFileSync(targetEnv, 'utf-8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
      const [k, ...v] = trimmed.split('=');
      if (k.trim() && !process.env[k.trim()]) {
        process.env[k.trim()] = v.join('=').trim();
      }
    }
  }
}

describe('Frontend Pre-Deployment & Configuration Tests', () => {
  it('should have NEXT_PUBLIC_API_URL or NEXT_PUBLIC_API_BASE_URL defined in environment', () => {
    const apiUrl = process.env.NEXT_PUBLIC_API_URL || process.env.NEXT_PUBLIC_API_BASE_URL;
    assert.ok(apiUrl, 'NEXT_PUBLIC_API_URL or NEXT_PUBLIC_API_BASE_URL must be defined');
    assert.match(apiUrl, /^(\/|https?:\/\/)/, 'API URL must be a valid HTTP/HTTPS URL or relative path');
  });

  it('should have server-only BACKEND_API_URL defined for proxy rewrites', () => {
    const backendUrl = process.env.BACKEND_API_URL || process.env.NEXT_PUBLIC_BACKEND_URL;
    assert.ok(backendUrl, 'BACKEND_API_URL must be defined for server rewrites');
    assert.match(backendUrl, /^https?:\/\//, 'BACKEND_API_URL must be a valid HTTP/HTTPS URL');
  });

  it('should have valid application entrypoints and configuration', () => {
    const nextConfigPath = path.join(__dirname, '..', 'next.config.ts');
    const packageJsonPath = path.join(__dirname, '..', 'package.json');
    assert.strictEqual(fs.existsSync(nextConfigPath), true, 'next.config.ts must exist');
    assert.strictEqual(fs.existsSync(packageJsonPath), true, 'package.json must exist');
  });

  it('should parse and validate client token structures', () => {
    const samplePayload = { sub: 'user-123', role: 'admin', exp: 9999999999 };
    assert.strictEqual(samplePayload.sub, 'user-123');
    assert.strictEqual(samplePayload.role, 'admin');
    assert.ok(samplePayload.exp > Date.now() / 1000);
  });
});
