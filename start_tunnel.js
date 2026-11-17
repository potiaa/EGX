const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const cfPath = path.join(__dirname, 'cloudflared.exe');

console.log('====================================================');
console.log('⚡ جاري إنشاء رابط مباشر للموبايل بدون رفع وبدون GitHub...');
console.log('====================================================');

const cf = spawn(cfPath, ['tunnel', '--url', 'http://localhost:3000']);

let tunnelUrl = '';

function parseOutput(chunk) {
  const text = chunk.toString();
  const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
  if (match && !tunnelUrl) {
    tunnelUrl = match[0];
    
    // حفظ الرابط في ملف نصي يسهل نسخه
    fs.writeFileSync(path.join(__dirname, 'رابط_الموبايل.txt'), tunnelUrl, 'utf8');

    console.log('\n====================================================');
    console.log('🎉 تم إنشاء الرابط المباشر للموبايل بنجاح!');
    console.log('');
    console.log(`📱 رابط الموبايل (يعمل بالـ Mobile Data في أي مكان):`);
    console.log(`   👉 ${tunnelUrl}`);
    console.log('');
    console.log('💻 رابط الكمبيوتر المحلي:');
    console.log('   👉 http://localhost:3000');
    console.log('');
    console.log('✨ ميزة هذا الرابط:');
    console.log('   أي تعديل تقوم به على ملفات المشروع هنا يتعدل فوراً');
    console.log('   على الكمبيوتر والموبايل معاً في نفس اللحظة!');
    console.log('   تم حفظ الرابط أيضاً في ملف: رابط_الموبايل.txt');
    console.log('====================================================\n');
  }
}

cf.stdout.on('data', parseOutput);
cf.stderr.on('data', parseOutput);

cf.on('close', (code) => {
  console.log('انتهى نفق Cloudflare برمز:', code);
});

// إغلاق النفق عند إغلاق النافذة
process.on('SIGINT', () => {
  cf.kill();
  process.exit();
});

