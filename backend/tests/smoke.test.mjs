// 后端接口冒烟测试（test 环境，UAT 法大大）
// 运行：node --test tests/smoke.test.mjs
// 零新依赖：使用 Node 22 内置 node:test + 全局 fetch；法大大 SDK 复用 backend/node_modules。
import { test, describe } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);

const BASE = process.env.API_BASE || 'http://127.0.0.1:3000';

async function post(apiPath, body) {
  const res = await fetch(BASE + apiPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* 非 JSON 响应 */
  }
  return { status: res.status, data };
}

// 从 backend/.env 读取法大大 UAT 配置（test 分支默认 UAT）
function loadUatConfig() {
  const envPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../.env',
  );
  let txt = '';
  try {
    txt = fs.readFileSync(envPath, 'utf8');
  } catch {
    txt = '';
  }
  const get = (k) => {
    const m = txt.match(new RegExp(`^${k}=(.+)$`, 'm'));
    return m ? m[1].trim() : '';
  };
  return {
    appId: get('FADADA_UAT_APP_ID') || '80005605',
    appSecret:
      get('FADADA_UAT_APP_SECRET') || 'REPLACE_WITH_ENV_SECRET',
    apiUrl:
      get('FADADA_UAT_API_URL') || 'https://uat-api.fadada.com/api/v5',
  };
}

describe('后端连通性与鉴权校验（test / UAT 环境）', () => {
  test('登录缺少 phone 应返回 500（已知 TypeORM undefined-where 缺陷回归断言）', async (t) => {
    const r = await post('/api/auth/login', {});
    if (r.status === 429) {
      t.skip('登录接口被限流(5/60s)，本轮跳过以避免误报');
      return;
    }
    // 不带 phone 时 authService.login(undefined, ...) 命中 TypeORM where:{phone:undefined} 分支，
    // 当前实现直接抛 500。此断言用于监控该缺陷是否仍存在；修复后应改为 400 校验错误。
    assert.strictEqual(
      r.status,
      500,
      `不带 phone 登录应返回 500（已知缺陷），实际 ${r.status}，body=${JSON.stringify(r.data)}`,
    );
  });

  test('登录错误密码应返回 401（正常校验分支）', async (t) => {
    const r = await post('/api/auth/login', {
      phone: '13800138000',
      password: 'REPLACE_WITH_ENV_SECRET',
    });
    if (r.status === 429) {
      t.skip('登录接口被限流(5/60s)，本轮跳过以避免误报');
      return;
    }
    assert.strictEqual(
      r.status,
      401,
      `错误密码应返回 401，实际 ${r.status}，body=${JSON.stringify(r.data)}`,
    );
  });

  test('C 端 client-login 错误密码应返回 401', async (t) => {
    const r = await post('/api/auth/client-login', {
      phone: '13800138000',
      password: 'REPLACE_WITH_ENV_SECRET',
    });
    if (r.status === 429) {
      t.skip('登录接口被限流(5/60s)，本轮跳过以避免误报');
      return;
    }
    assert.strictEqual(
      r.status,
      401,
      `C 端错误密码应返回 401，实际 ${r.status}，body=${JSON.stringify(r.data)}`,
    );
  });
});

describe('法大大 UAT 签署链路可用性（当前验证重点）', () => {
  test('UAT 凭证可换取 accessToken (code=100000)', async (t) => {
    // 清除可能被系统 HTTP 代理读取的环境变量，避免本地代理把 HTTPS 降级为 HTTP(400)
    for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) {
      delete process.env[k];
    }
    const { appId, appSecret, apiUrl } = loadUatConfig();
    assert.ok(appId, 'FADADA_UAT_APP_ID 缺失');
    assert.ok(appSecret, 'FADADA_UAT_APP_SECRET 缺失');

    const sdk = require('@fddnpm/fasc-openapi-node-sdk');
    const client = new sdk.serviceClient.Client({
      serverUrl: apiUrl,
      credential: { appId, appSecret },
    });
    let r;
    try {
      r = await client.getAccessToken();
    } catch (e) {
      const detail = String(e?.response?.data ?? e?.message ?? '');
      if (/plain HTTP request was sent to HTTPS port/i.test(detail)) {
        t.skip(
          '本地存在系统级 HTTP 代理，UAT 直连被降级为 HTTP(400)；该用例需在服务器侧或关闭本地代理后运行（服务器端实测返回 100000）。',
        );
        return;
      }
      throw e;
    }
    const data = r && r.data ? r.data : r;
    assert.strictEqual(
      data.code,
      '100000',
      `UAT 换取 token 失败，返回=${JSON.stringify(data)}`,
    );
    assert.ok(
      data.data && data.data.accessToken,
      `UAT 未返回 accessToken，body=${JSON.stringify(data)}`,
    );
  });
});

// 可选：受保护接口冒烟（默认跳过，设置 TEST_PHONE / TEST_PASSWORD 后启用）
describe('受保护接口（需有效测试账号，默认跳过）', () => {
  test('有效账号登录后可访问业务接口', async (t) => {
    const phone = process.env.TEST_PHONE;
    const password = process.env.TEST_PASSWORD;
    if (!phone || !password) {
      t.skip('未设置 TEST_PHONE / TEST_PASSWORD，跳过受保护接口测试');
      return;
    }
    const login = await post('/api/auth/login', { phone, password });
    assert.strictEqual(login.status, 200, `登录失败 ${login.status}`);
    assert.ok(login.data && login.data.access_token, '登录未返回 token');
  });
});
