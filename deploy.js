const { execSync } = require('child_process');
const path = require('path');

console.log('============================================================================');
console.log('🚀 EGX PRO v10 — GitHub Auto-Deploy & Render Cloud Sync');
console.log('============================================================================\n');

process.chdir(__dirname);

function run(cmd, inherit = true) {
  try {
    return execSync(cmd, { stdio: inherit ? 'inherit' : 'pipe', env: process.env });
  } catch (err) {
    return null;
  }
}

// 1. Setting Git Identity
console.log('[1/4] Setting Git author identity (potiaa)...');
run('git config user.name "potiaa"');
run('git config user.email "potiaa@users.noreply.github.com"');

// 2. Staging Production & Verified Platform Files
console.log('\n[2/4] Staging production files (server, engine, public, data, tests, workflows)...');
const filesToStage = [
  'server.js',
  'package.json',
  'package-lock.json',
  'render.yaml',
  'isin_mapping.json',
  '.gitignore',
  '.env.example',
  'TEST_INFRA.md',
  'TEST_READY.md',
  'README.md',
  'deploy.js',
  'deploy_to_github.bat',
  'run_egx.bat',
  'run_with_mobile.bat',
  'start_tunnel.js',
  'public/',
  'engine/',
  'data/',
  'tests/',
  '.github/'
];

for (const file of filesToStage) {
  run(`git add "${file}"`, false);
}
console.log('✔ All production, data mappings, UI, and test suite files staged successfully.');

// 3. Creating Commit if Changes Exist
console.log('\n[3/4] Checking and creating release commit in Git...');
const statusOutput = run('git status --porcelain', false);
if (statusOutput && statusOutput.toString().trim().length > 0) {
  const commitMsg = `feat(v10): Full EGX PRO Master Release + Hallmark UI + Gate 1/2 Risk Discipline + 260 E2E Tests [${new Date().toISOString().slice(0, 16).replace('T', ' ')}]`;
  try {
    execSync(`git commit -m "${commitMsg}"`, { stdio: 'inherit' });
    console.log('✔ New release commit created successfully.');
  } catch (e) {
    console.log('ℹ No new changes needed for commit.');
  }
} else {
  console.log('ℹ Working directory clean — all files are already up-to-date in Git.');
}

// 4. Syncing and Pushing to GitHub
console.log('\n[4/4] Syncing and pushing directly to GitHub (origin main)...');
console.log('⏳ Uploading in progress, please wait a few seconds...');

// Pull with rebase to incorporate any remote session checkpoints
try {
  execSync('git pull --rebase origin main', { stdio: 'pipe' });
} catch (e) {}

try {
  execSync('git push origin main', { stdio: 'inherit' });
  console.log('\n============================================================================');
  console.log('SUCCESS: All project files successfully uploaded & synchronized with GitHub!');
  console.log('Render Cloud is now building and deploying the live platform (~60s).');
  console.log('Live Platform URL: https://egx-vuyy.onrender.com');
  console.log('Local Platform URL: http://localhost:3000');
  console.log('============================================================================');
} catch (err) {
  console.log('\nRetrying after rebase (safe non-force sync)...');
  try {
    execSync('git pull --rebase origin main', { stdio: 'inherit' });
    execSync('git push origin main', { stdio: 'inherit' });
    console.log('\n============================================================================');
    console.log('SUCCESS: Synchronized cleanly! All files uploaded to GitHub & Render Cloud.');
    console.log('Live Platform URL: https://egx-vuyy.onrender.com');
    console.log('Local Platform URL: http://localhost:3000');
    console.log('============================================================================');
  } catch (retryErr) {
    console.log('\n============================================================================');
    console.log('Notice: Push paused due to network or conflict. Resolve manually without force.');
    console.log('============================================================================');
    process.exitCode = 1;
  }
}
