import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { API_DIR, ConfigError, loadConfig } from '../src/config.ts';

describe('loadConfig', () => {
  it('has development defaults, with paths relative to the api directory', () => {
    const config = loadConfig({});
    assert.equal(config.port, 0);
    assert.equal(config.pricingBin, undefined);
    assert.equal(config.shippingUrl, undefined);
    assert.equal(config.webDir, join(API_DIR, '..', 'web'));
    assert.equal(config.catalogPath, join(API_DIR, '..', 'contracts', 'catalog.json'));
    assert.equal(config.maxBodyBytes, 65_536);
    assert.ok(config.tokenSecret.length >= 32);
    assert.notEqual(loadConfig({}).tokenSecret, config.tokenSecret, 'a random secret per process');
  });

  it('reads the environment', () => {
    const config = loadConfig({
      PORT: '8080',
      PRICING_BIN: '../pricing/target/release/pricing',
      SHIPPING_URL: 'http://127.0.0.1:9090',
      WEB_DIR: '/srv/web',
      TOKEN_SECRET: 'prod-secret',
      SHIPPING_TIMEOUT_MS: ' 750 ',
    });
    assert.equal(config.port, 8080);
    assert.equal(config.pricingBin, join(API_DIR, '..', 'pricing', 'target', 'release', 'pricing'));
    assert.equal(config.shippingUrl, 'http://127.0.0.1:9090');
    assert.equal(config.webDir, '/srv/web');
    assert.equal(config.tokenSecret, 'prod-secret');
    assert.equal(config.shippingTimeoutMs, 750);
    assert.equal(loadConfig({ PRICING_BIN: 'pricing' }).pricingBin, 'pricing', 'a bare name is looked up on PATH');
  });

  it('rejects values it cannot use', () => {
    for (const env of [{ PORT: '65536' }, { PORT: 'http' }, { PORT: '-1' }, { PRICING_TIMEOUT_MS: '0' }, { SHIPPING_URL: 'localhost:9090/x y' }]) {
      assert.throws(() => loadConfig(env), ConfigError, JSON.stringify(env));
    }
  });
});
