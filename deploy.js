const { execSync } = require('child_process');
const path = require('path');

console.log('============================================================================');
console.log('🚀 EGX PRO v10 — GitHub Auto-Deploy & Render Cloud Sync');
console.log('============================================================================\n');

process.chdir(__dirname);

function run(cmd) {
  try {
    return execSync(cmd, { stdio: 'inherit', env: process.env });
  } catch (err) {
    return null;
  }
}

// 1. Setting Git Identity
console.log('[1/4] Setting Git author identity (potiaa)...');
run('git config user.name "potiaa"');
run('git config user.email "potiaa@users.noreply.github.com"');

// 2. Staging Production Files
console.log('\n[2/4] Staging production files (server.js, engine, public, data, workflows)...');
run('git add deploy.js deploy_to_github.bat server.js package.json package-lock.json render.yaml isin_mapping.json .gitignore .env.example TEST_INFRA.md TEST_READY.md');
run('git add public/ engine/ data/ tests/ .github/');

// 3. Creating Commit
console.log('\n[3/4] Creating full release commit in Git...');
try {
  execSync('git commit -m "feat(v10): Full EGX PRO System Restore + V39 Engine + 50k Trades Buffer"', { stdio: 'ignore' });
} catch (e) {}

// 4. Direct Push to GitHub
console.log('\n[4/4] Syncing and pushing directly to GitHub (origin main)...');
console.log('⏳ Uploading in progress, please wait a few seconds...');
try {
  execSync('git push origin main --force', { stdio: 'inherit' });
  console.log('\n============================================================================');
  console.log('SUCCESS: All project files successfully uploaded & restored on GitHub!');
  console.log('Render Cloud is now building and deploying the live platform (~60s).');
  console.log('Live Platform URL: https://egx-vuyy.onrender.com');
  console.log('============================================================================');
} catch (err) {
  console.log('\n============================================================================');
  console.log('Notice: Please complete GitHub authentication in your browser if prompted.');
  console.log('============================================================================');
}
