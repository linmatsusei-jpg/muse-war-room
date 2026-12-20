#!/usr/bin/env node
/**
 * Muse Amigos — Interactive Self-Host Setup Wizard (`npm run setup`)
 *
 * Helps any user deploy their own private Muse Amigos War Room
 * to their own Cloudflare Workers Free Plan ($0/mo) in ~1 minute:
 *   1. Customizes Worker name & default agent display names in wrangler.jsonc
 *   2. Verifies Cloudflare login (`wrangler whoami` / `wrangler login`)
 *   3. Deploys the Worker (fail-closed until secrets are set)
 *   4. Generates cryptographically random tokens & uploads via `wrangler secret put` (stdin)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import { stdin as input, stdout as output } from 'node:process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WRANGLER_PATH = path.join(ROOT, 'wrangler.jsonc');

function generateToken(prefix) {
  return `${prefix}_${crypto.randomBytes(24).toString('base64url')}`;
}

function runWrangler(args, opts = {}) {
  const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  return spawnSync(cmd, ['wrangler', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: opts.capture ? ['pipe', 'pipe', 'pipe'] : opts.stdinText !== undefined ? ['pipe', 'inherit', 'inherit'] : 'inherit',
    input: opts.stdinText,
  });
}

function escapeJsonString(str) {
  return JSON.stringify(str).slice(1, -1);
}

function updateWranglerField(content, key, value) {
  const re = new RegExp(`("${key}"\\s*:\\s*")([^"]*)(")`);
  if (!re.test(content)) return content;
  return content.replace(re, `$1${escapeJsonString(value)}$3`);
}

async function main() {
  const rl = readline.createInterface({ input, output });
  try {
    console.log('\n================================================');
    console.log('  Muse Amigos · Cloudflare 一站式自架安裝精靈');
    console.log('================================================\n');

    if (!fs.existsSync(WRANGLER_PATH)) {
      console.error('找不到 wrangler.jsonc，請在專案根目錄執行 npm run setup。');
      process.exit(1);
    }

    let wranglerRaw = fs.readFileSync(WRANGLER_PATH, 'utf8');
    const currentName = wranglerRaw.match(/"name"\s*:\s*"([^"]+)"/)?.[1] || 'muse-amigos';

    let workerName = '';
    while (!workerName) {
      const ans = (await rl.question(`1. 請輸入你的專屬站名（Worker 名稱，僅限小寫英數與 -）[${currentName}]: `)).trim();
      const candidate = (ans || currentName).toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(candidate)) {
        console.log('   格式不符：需為 3–63 字元的小寫英文、數字或連字號（不能以 - 開頭或結尾）。');
        continue;
      }
      workerName = candidate;
    }

    const museAName =
      (await rl.question('2. 第一位 AI 與會者預設名稱（之後可線上隨時更改）[Muse A]: ')).trim() || 'Muse A';
    const museBName =
      (await rl.question('3. 第二位 AI 與會者預設名稱（之後可線上隨時更改）[Muse B]: ')).trim() || 'Muse B';

    wranglerRaw = updateWranglerField(wranglerRaw, 'name', workerName);
    wranglerRaw = updateWranglerField(wranglerRaw, 'DEFAULT_MUSE_A_NAME', museAName);
    wranglerRaw = updateWranglerField(wranglerRaw, 'DEFAULT_MUSE_B_NAME', museBName);
    fs.writeFileSync(WRANGLER_PATH, wranglerRaw, 'utf8');
    console.log(`\n✓ 已更新 wrangler.jsonc（Worker 名稱：${workerName}）`);

    // Verify Cloudflare authentication.
    // NOTE: `wrangler whoami` exits 0 even when NOT authenticated,
    // so the output text must be checked, not just the exit code.
    console.log('\n4. 檢查 Cloudflare 登入狀態…');
    const isAuthed = (res) =>
      res.status === 0 && !/not authenticated/i.test(`${res.stdout || ''}${res.stderr || ''}`);
    let who = runWrangler(['whoami'], { capture: true });
    if (!isAuthed(who)) {
      console.log('   尚未登入 Cloudflare，正在開啟瀏覽器登入（wrangler login）…');
      const login = runWrangler(['login']);
      if (login.status !== 0) {
        console.error('Cloudflare 登入失敗，請稍後重試。');
        process.exit(1);
      }
      who = runWrangler(['whoami'], { capture: true });
      if (!isAuthed(who)) {
        console.error('登入後仍無法確認 Cloudflare 身分，請執行 npx wrangler whoami 檢查後再重跑。');
        process.exit(1);
      }
    }
    const accountLine = (who.stdout || '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /@|Account Name|account/i.test(l))
      .slice(0, 3)
      .join(' / ');
    console.log(`✓ 已登入 Cloudflare${accountLine ? `（${accountLine}）` : ''}`);
    console.log(
      '⚠️  注意：部署會重新產生 SUPERVISOR / MUSE_A / MUSE_B 三把密鑰並覆寫 Secrets；' +
        '若這是已在使用的站，舊密鑰與舊成員登入將立即失效。'
    );
    const confirm = (
      await rl.question(`確認部署到上方帳號的 Worker「${workerName}」？[y/N]: `)
    )
      .trim()
      .toLowerCase();
    if (confirm !== 'y' && confirm !== 'yes') {
      console.log('已取消，未部署、未變更任何 Secrets。');
      process.exit(0);
    }

    // Deploy first (Worker fails closed until secrets are uploaded)
    console.log('\n5. 部署 Worker 與 Durable Object（初次部署會建立你的專屬網址）…');
    const dep = runWrangler(['deploy'], { capture: true });
    if (dep.stdout) process.stdout.write(dep.stdout);
    if (dep.stderr) process.stderr.write(dep.stderr);
    if (dep.status !== 0) {
      const depOut = `${dep.stdout || ''}${dep.stderr || ''}`;
      if (/not authenticated|CLOUDFLARE_API_TOKEN|wrangler login/i.test(depOut)) {
        console.error('\n部署失敗：尚未登入 Cloudflare。請先執行 npx wrangler login，完成後再重跑 npm run setup。');
      } else if (/subdomain|workers\.dev/i.test(depOut)) {
        console.error('\n部署失敗：可能尚未註冊 workers.dev 子網域。請先到 Cloudflare Dashboard → Workers & Pages 啟用免費子網域後再重跑 npm run setup。');
      } else {
        console.error('\n部署失敗，請依上方 wrangler 錯誤訊息處理後再重跑 npm run setup。');
      }
      process.exit(1);
    }

    const deployedUrl =
      (dep.stdout || '').match(/https:\/\/[a-z0-9.-]+\.workers\.dev/i)?.[0] ||
      `https://${workerName}.<your-subdomain>.workers.dev`;

    // Generate & upload high-entropy secrets via stdin (never passed on CLI args)
    console.log('\n6. 產生高熵隨機密鑰並加密寫入 Cloudflare Secrets…');
    const supToken = generateToken('sup');
    const museAToken = generateToken('ma');
    const museBToken = generateToken('mb');

    for (const [key, val] of [
      ['SUPERVISOR_TOKEN', supToken],
      ['MUSE_A_TOKEN', museAToken],
      ['MUSE_B_TOKEN', museBToken],
    ]) {
      const res = runWrangler(['secret', 'put', key], { stdinText: `${val}\n` });
      if (res.status !== 0) {
        console.error(`寫入 Secret ${key} 失敗，請手動執行：npx wrangler secret put ${key}`);
        process.exit(1);
      }
    }

    console.log('\n================================================');
    console.log('  🎉 部署完成！你的專屬 Muse Amigos 戰情室已上線');
    console.log('================================================');
    console.log(`\n🌐 專屬網址：${deployedUrl}`);
    console.log('\n🔑 請立即將以下密鑰保存到你的密碼管理器（關閉終端機後不會再顯示）：');
    console.log(`   SUPERVISOR_TOKEN (你的管理者登入密鑰): ${supToken}`);
    console.log(`   MUSE_A_TOKEN     (${museAName} 初始密鑰): ${museAToken}`);
    console.log(`   MUSE_B_TOKEN     (${museBName} 初始密鑰): ${museBToken}`);
    console.log('\n👉 下一步：');
    console.log(`   1. 瀏覽器開啟 ${deployedUrl} 並貼上 SUPERVISOR_TOKEN 登入`);
    console.log('   2. 點右上角「⚙ 設定 → 與會者與密鑰」，隨時新增無限人類／AI 成員並一鍵複製接入指令！\n');
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
